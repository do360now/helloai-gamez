// One live decision per model, to check a provider before any paid run and to price that run.
//   node neutral/smoke.mjs [model-id ...] [--base http://127.0.0.1:8765]
// Plays the first piece of a throwaway seed (never one from a seed set) and prints what the provider returned:
// the served model and whether it passes the served-model check, the stop reason, token usage, time, and the
// parsed action. No run is recorded. Cost estimate: usage of this one request x about 45 requests per seed
// (40 pieces, some holds and re-asks) x 10 seeds, per model; check the provider's prices for the rate.
import { chromium } from "playwright";
import { randomInt } from "node:crypto";
import { OUTPUT_BUDGET, loadModels, opt } from "./lib.mjs";

const args = process.argv.slice(2);
const base = opt(args, "--base", "http://127.0.0.1:8765");
const wanted = args.filter((a, i) => !a.startsWith("--") && args[i - 1] !== "--base");
const models = (await loadModels()).filter((m) => !wanted.length || wanted.includes(m.id));

const browser = await chromium.launch();
const page = await browser.newPage();
const seed = randomInt(0, 4294967296);
await page.goto(`${base}/games/block-drop/?agent=1&seed=${seed}&bench=sprint-40`);
await page.waitForFunction(() => window.arcade && window.arcade.observe().ready);
const obs = await page.evaluate(() => window.arcade.observe());
await browser.close();

const system = "You are playing Block Drop, a falling-block puzzle. End your answer with exactly one action on its own last line, `place R C` or `hold`.";
const prompt = `${obs.text}\n\nLegal placements: ${obs.placements.join(", ")}`;
for (const m of models) {
  if (!m.api_model || !m.reasoning) { console.log(`${m.id}: skipped (api_model or reasoning not set)`); continue; }
  try {
    const provider = await import(`./providers/${m.provider}.mjs`);
    const a = await provider.complete({ model: m, reasoning: m.reasoning, system, prompt, observation: obs, maxTokens: OUTPUT_BUDGET });
    const served = a.served_model === m.api_model || (a.served_model || "").startsWith(`${m.api_model}-`)
      || (m.served_model_pattern && new RegExp(m.served_model_pattern).test(a.served_model || ""));
    const last = String(a.text || "").trim().split("\n").at(-1);
    console.log(JSON.stringify({ model: m.id, reasoning: m.reasoning, served_model: a.served_model, served_check: served ? "ok" : "FAIL", stop_reason: a.stop_reason, usage: a.usage, ms: a.ms, last_line: last }));
  } catch (err) {
    console.log(`${m.id}: ERROR ${err.message}`);
  }
}
console.log("Also confirm in the provider's console or docs that the reasoning setting was applied, not ignored: usage alone may not show it.");
