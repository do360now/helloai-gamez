// Chat-completions adapter for providers that expose an OpenAI-compatible endpoint.
// Per-provider fields come from models.json, read from each provider's own docs (docs_checked) and not yet
// tried live (live_checked). `max_tokens_param: null` sends no output cap (the provider documents none on
// this endpoint); a missing key falls back to `max_completion_tokens`.
// Streams (server-sent events), so no provider applies a lower non-streaming output limit (Gemini documents
// one) and a long reasoning answer is not held to a single response timeout. Usage comes from the last chunk
// (stream_options.include_usage).
// Transient errors (429, 5xx, network, a stream that breaks) are retried here with backoff; the game does not
// move meanwhile, so a retry is not a second attempt. Any other HTTP error stops the seed.
const RETRIES = 8;

export async function complete({ model, reasoning, system, prompt, maxTokens }) {
  if (!model.base_url) throw new Error(`${model.id}: base_url is not set in neutral/models.json`);
  const key = process.env[model.key_env];
  if (!key) throw new Error(`${model.id}: ${model.key_env} is not set`);
  const body = JSON.stringify({
    // Per-model extras from the registry (for example chat_template_kwargs); they cannot replace the fields below.
    ...model.extra_body,
    model: model.api_model,
    messages: [{ role: "system", content: system }, { role: "user", content: prompt }],
    // reasoning_param null: the setting is carried by extra_body (or the server), so no parameter is sent.
    ...(model.reasoning_param === null ? {} : { [model.reasoning_param || "reasoning_effort"]: reasoning }),
    ...(model.max_tokens_param === null ? {} : { [model.max_tokens_param || "max_completion_tokens"]: maxTokens }),
    stream: true,
    stream_options: { include_usage: true },
  });
  const started = Date.now();
  // Partial answers from streams that broke: the decision is asked again (nothing was applied), so the
  // model samples it more than once. Returned so the runner logs them and counts harness_stats.stream_retries.
  const discarded = [];
  for (let attempt = 0; ; attempt++) {
    let res;
    try {
      res = await fetch(`${model.base_url.replace(/\/$/, "")}/chat/completions`, {
        method: "POST",
        headers: { "content-type": "application/json", accept: "text/event-stream", authorization: `Bearer ${key}` },
        body,
        signal: AbortSignal.timeout(30 * 60 * 1000),
      });
    } catch (err) {
      if (attempt < RETRIES) { await backoff(attempt, null); continue; }
      throw err;
    }
    if (res.status === 429 || res.status >= 500) {
      if (attempt < RETRIES) { await backoff(attempt, res.headers.get("retry-after")); continue; }
    }
    if (!res.ok) throw new Error(`${model.id}: HTTP ${res.status} ${(await res.text()).slice(0, 300)}`);
    const partial = { text: "" };
    try {
      return { ...(await readStream(res, partial)), ms: Date.now() - started, discarded_partials: discarded };
    } catch (err) {
      // A stream that breaks before it finishes is a network failure: nothing was applied, so retry.
      discarded.push({ text: partial.text, error: String(err.message || err).slice(0, 200) });
      if (attempt < RETRIES) { await backoff(attempt, null); continue; }
      throw err;
    }
  }
}

/** Reads an OpenAI-style SSE stream: content deltas, the finish reason, the model, and usage. */
export async function readStream(res, partial = { text: "" }) {
  const decoder = new TextDecoder();
  let buffer = "", text = "", reasoning_text = "", stop_reason = null, served_model = null, usage = null, done = false;
  for await (const chunk of res.body) {
    buffer += decoder.decode(chunk, { stream: true });
    let nl;
    while ((nl = buffer.indexOf("\n")) >= 0) {
      const line = buffer.slice(0, nl).trim();
      buffer = buffer.slice(nl + 1);
      if (!line.startsWith("data:")) continue;
      const data = line.slice(5).trim();
      if (data === "[DONE]") { done = true; continue; }
      const json = JSON.parse(data);
      if (json.error) throw new Error(`stream error: ${JSON.stringify(json.error).slice(0, 300)}`);
      if (json.model) served_model = json.model;
      if (json.usage) usage = json.usage;
      const choice = json.choices?.[0];
      // Kept for the transcript only; the action is parsed from content.
      if (choice?.delta?.reasoning_content) reasoning_text += choice.delta.reasoning_content;
      if (choice?.delta?.content) { text += choice.delta.content; partial.text = text; }
      if (choice?.finish_reason) stop_reason = choice.finish_reason;
    }
  }
  if (!done && stop_reason === null) throw new Error("stream ended before a finish reason");
  return { text, reasoning_text, stop_reason, usage, served_model };
}

function backoff(attempt, retryAfter) {
  const s = Number(retryAfter);
  const ms = Number.isFinite(s) && s > 0 ? s * 1000 : Math.min(60000, 1000 * 2 ** attempt) * (0.5 + Math.random() / 2);
  return new Promise((r) => setTimeout(r, ms));
}
