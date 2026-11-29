// Anthropic adapter for the neutral runner (api-text-v1). One single-turn request per decision.
// The reasoning setting is sent as output_config.effort; thinking is left at the model default (adaptive).
// No server-side refusal fallback on purpose: a fallback would let a different model make the move.
// A refusal comes back as an empty answer, which the runner counts as an invalid response.
import Anthropic from "@anthropic-ai/sdk";

let client;

export async function complete({ model, reasoning, system, prompt }) {
  client ??= new Anthropic();
  const started = Date.now();
  const response = await client.messages.create({
    model: model.api_model,
    max_tokens: 16000,
    output_config: { effort: reasoning },
    system,
    messages: [{ role: "user", content: prompt }],
  });
  const text = response.stop_reason === "refusal"
    ? ""
    : response.content.filter((b) => b.type === "text").map((b) => b.text).join("\n");
  return {
    text,
    stop_reason: response.stop_reason,
    usage: response.usage,
    served_model: response.model,
    ms: Date.now() - started,
  };
}
