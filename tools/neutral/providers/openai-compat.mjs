// Chat-completions adapter for providers that expose an OpenAI-compatible endpoint.
// UNVERIFIED: the base URL, the model id and the name of the reasoning parameter differ per provider and
// must be confirmed from each provider's own docs before a paid run (models.json "verified": false).
// The reasoning setting is sent as `reasoning_effort` unless models.json gives `reasoning_param`.
export async function complete({ model, reasoning, system, prompt }) {
  if (!model.base_url) throw new Error(`${model.id}: base_url is not set in neutral/models.json`);
  const key = process.env[model.key_env];
  if (!key) throw new Error(`${model.id}: ${model.key_env} is not set`);
  const started = Date.now();
  const body = {
    model: model.api_model,
    messages: [{ role: "system", content: system }, { role: "user", content: prompt }],
    [model.reasoning_param || "reasoning_effort"]: reasoning,
  };
  const res = await fetch(`${model.base_url.replace(/\/$/, "")}/chat/completions`, {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${key}` },
    body: JSON.stringify(body),
  });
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
