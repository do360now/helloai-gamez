// Chat-completions adapter for providers that expose an OpenAI-compatible endpoint.
// UNVERIFIED: the base URL, the model id, the name of the reasoning parameter and the name of the output-cap
// parameter differ per provider and must be confirmed from each provider's own docs before a paid run
// (models.json "verified": false). Defaults: `reasoning_effort` and `max_tokens`; override with
// models.json `reasoning_param` / `max_tokens_param`.
// Transient errors (429, 5xx, network) are retried here with backoff; the game does not move meanwhile, so a
// retry is not a second attempt. Any other HTTP error stops the seed.
const RETRIES = 8;

export async function complete({ model, reasoning, system, prompt, maxTokens }) {
  if (!model.base_url) throw new Error(`${model.id}: base_url is not set in neutral/models.json`);
  const key = process.env[model.key_env];
  if (!key) throw new Error(`${model.id}: ${model.key_env} is not set`);
  const body = JSON.stringify({
    model: model.api_model,
    messages: [{ role: "system", content: system }, { role: "user", content: prompt }],
    [model.reasoning_param || "reasoning_effort"]: reasoning,
    [model.max_tokens_param || "max_tokens"]: maxTokens,
  });
  const started = Date.now();
  for (let attempt = 0; ; attempt++) {
    let res;
    try {
      res = await fetch(`${model.base_url.replace(/\/$/, "")}/chat/completions`, {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${key}` },
        body,
        signal: AbortSignal.timeout(15 * 60 * 1000),
      });
    } catch (err) {
      if (attempt < RETRIES) { await backoff(attempt, null); continue; }
      throw err;
    }
    if (res.status === 429 || res.status >= 500) {
      if (attempt < RETRIES) { await backoff(attempt, res.headers.get("retry-after")); continue; }
    }
    if (!res.ok) throw new Error(`${model.id}: HTTP ${res.status} ${(await res.text()).slice(0, 300)}`);
    const json = await res.json();
    const choice = json.choices?.[0];
    return {
      text: choice?.message?.content ?? "",
      stop_reason: choice?.finish_reason ?? null,
      usage: json.usage ?? null,
      served_model: json.model ?? null,
      ms: Date.now() - started,
    };
  }
}

function backoff(attempt, retryAfter) {
  const s = Number(retryAfter);
  const ms = Number.isFinite(s) && s > 0 ? s * 1000 : Math.min(60000, 1000 * 2 ** attempt) * (0.5 + Math.random() / 2);
  return new Promise((r) => setTimeout(r, ms));
}
