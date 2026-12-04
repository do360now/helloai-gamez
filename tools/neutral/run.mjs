// The neutral runner (harness id api-text-v1): plays every seed of one private seed set with one model.
//   node neutral/run.mjs <set-id> <model-id> [--base http://127.0.0.1:8765] [--private DIR] [--provider stub]
//                        [--restart-after-infra-error "<reason>"] [--local] [--registry FILE] [--out DIR]
// --local plays a locally served model (neutral/models-local.json) on a local seed set, under the same rules.
// Serve the repo first (npm run serve). <model-id> is an id from neutral/models.json (the helloai.com ids).
//
// The rules every model gets, so the column on helloai.com cards means one thing:
// - The same system prompt and the same text board (observe().text), one single-turn request per decision.
//   No tools, no code, no search, no conversation history: each request sees only the current board.
// - A safety cap on output (OUTPUT_BUDGET, counted differently per provider; recorded per run) that should
//   never bind: cut-off answers are counted in harness_stats.truncated. Each provider's default sampling.
// - The reasoning setting comes from models.json (helloai CLAUDE.md "Game scores" rules) and is recorded.
// - One attempt per seed, and the first attempt counts. Transient API errors (429, 5xx, network) are retried
//   inside the provider adapter, where the game does not move. If a seed still stops (a crash, a killed
//   process), --restart-after-infra-error "<reason>" RESUMES it: the accepted actions in the transcript are
//   re-applied and play continues from the next decision, so no decision is ever re-sampled. The reason is published.
// - An answer that is not a legal action gets the error back, at most twice. After the third bad answer the
//   runner plays the first legal placement and counts it in harness_stats.fallback_moves, which is published.
//   Answers cut off by the output budget are counted separately in harness_stats.truncated. A stream that broke
//   after part of an answer is asked again (nothing was applied); each such partial is logged and counted in
//   harness_stats.stream_retries, because the model sampled that decision more than once.
// - The model that actually served each answer is recorded; a seed stops if it is not the listed model.
// - Every request and answer goes to a private transcript (neutral/.private/transcripts/).
import { chromium } from "playwright";
import { access, appendFile, mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { HARNESS_ID, OUTPUT_BUDGET, harnessHash, loadBench, loadModels, localHash, opt, outRoot, privateDir, readJson, registryFile } from "./lib.mjs";

const args = process.argv.slice(2);
const [setId, modelId] = args;
if (!setId || !modelId) {
  console.error("usage: node neutral/run.mjs <set-id> <model-id> [--provider stub]");
  process.exit(2);
}
const base = opt(args, "--base", "http://127.0.0.1:8765");
const priv = privateDir(args);
const restartReason = opt(args, "--restart-after-infra-error", null);
const providerOverride = opt(args, "--provider", null);

const local = args.includes("--local");
const registry = registryFile(args);
const publishedFile = path.join(outRoot(args), "data/seed-sets", `${setId}.json`);
const published = (await exists(publishedFile)) ? await readJson(publishedFile) : null;
let set = await readJson(path.join(priv, "seed-sets", `${setId}.json`)).catch((err) => {
  if (local && published?.local && err.code === "ENOENT") return null;
  throw err;
});
set ??= { ...published, purpose: "card", benchmark: `${published.game}/${published.bench}` };
if (local && !set.local) throw new Error(`${setId} is not a local seed set (make one with seed-set.mjs --local)`);
if (!local && set.local) throw new Error(`${setId} is a local seed set; play it with --local`);
const bench = await loadBench(set.benchmark);
if (bench.game !== "block-drop") throw new Error("api-text-v1 has a prompt for block-drop only so far");
const model = (await loadModels(registry)).find((m) => m.id === modelId);
if (!model) throw new Error(`${modelId} is not in neutral/models.json`);
const providerName = providerOverride || model.provider;
const isStub = providerName === "stub";
if (!isStub) {
  if (!model.api_model) throw new Error(`${model.id}: api_model is not set in neutral/models.json (confirm it from the provider's docs)`);
  if (!model.reasoning) throw new Error(`${model.id}: reasoning is not set in neutral/models.json`);
}
// A published card set's seeds and replays are public: no model may play it afterwards (the 20261022 problem).
// A model that missed a set (not run) needs a fresh set for everyone. A local set is reused on purpose, so that
// later local models can be compared; publish.mjs marks the ones released after it became public.
if (published && !(local && published.local)) {
  throw new Error(`${setId} is published (data/seed-sets/${setId}.json); its seeds are public. A late model needs a fresh seed set for every model.`);
}
if (published && published.seeds.join() !== set.seeds.join()) throw new Error(`${setId}: the private and published seeds differ`);
// A card set with a real provider needs a passing gate earned under this exact runner and models.json.
if (!isStub && set.purpose !== "gate" && local) {
  const pass = (await readJson(path.join(priv, "gate-pass-local.json")).catch(() => null))?.models?.[model.id];
  const hash = await localHash(registry, model.id);
  if (!pass) throw new Error(`no local gate pass for ${model.id}: run a gate set first (seed-set.mjs --local --gate, run.mjs, gate.mjs)`);
  if (pass.harness_hash !== hash) throw new Error(`the gate pass for ${model.id} (${pass.date}, ${pass.harness_hash}) is for another runner or registry entry (now ${hash}); run a new gate`);
} else if (!isStub && set.purpose !== "gate") {
  const pass = await readJson(path.join(priv, "gate-pass.json")).catch(() => null);
  const hash = await harnessHash();
  if (!pass) throw new Error(`no gate pass: run a gate set first (seed-set.mjs --gate, run.mjs, gate.mjs)`);
  if (pass.stub) throw new Error("the gate pass came from an offline stub test; run a real gate");
  if (pass.harness_hash !== hash) throw new Error(`the gate pass (${pass.date}, ${pass.harness_hash}) is for another runner or models.json (now ${hash}); run a new gate`);
  if (Array.isArray(pass.models) && !pass.models.includes(model.id)) throw new Error(`the gate pass does not cover ${model.id}; run a gate that includes it`);
}
const provider = await import(`./providers/${providerName}.mjs`);
const reasoning = model.reasoning;

// Written here, not taken from data/benchmarks.json: that text names the public benchmark seed, and these
// runs are on a private seed set.
const SYSTEM = [
  "You are playing Block Drop, a falling-block puzzle.",
  "The game lasts 40 pieces. Highest score wins; if the stack reaches the top the game ends early.",
  "There is no gravity and no clock: the game waits for your decision on every piece.",
  "Scoring: 100 / 300 / 500 / 800 points for clearing 1 / 2 / 3 / 4 lines at once, times the level; the level goes up every 10 lines. A hard drop also scores 2 points per row fallen.",
  "Each turn you see the board as text and choose one action for the current piece:",
  "- `place R C`: rotate clockwise to rotation R (0 to 3), move so the piece's leftmost cell is in column C, and hard drop.",
  "- `hold`: swap the current piece with the held piece (once per piece).",
  "Think as much as you like. End your answer with exactly one action on its own last line, for example `place 1 4`.",
].join("\n");

const ACTION = /^(place [0-3] \d{1,2}|hold)$/;
function parseAction(text) {
  const lines = String(text || "").trim().split(/\r?\n/).map((l) => l.trim().replace(/^`+|`+$/g, "").trim());
  for (let i = lines.length - 1; i >= 0; i--) if (ACTION.test(lines[i])) return lines[i];
  return null;
}
function legal(obs, action) {
  if (action === "hold") return obs.canHold !== false;
  return obs.placements.includes(action);
}
function prompt(obs, error) {
  const lines = [obs.text, "", `Legal placements: ${obs.placements.join(", ")}`, `Hold available: ${obs.canHold !== false ? "yes" : "no"}`];
  if (error) lines.push("", `Your previous answer was not used: ${error}. Answer again with one legal action on the last line.`);
  return lines.join("\n");
}
/** The provider may report a dated or suffixed id; anything else is a different model. */
function servedOk(served) {
  if (isStub) return true;
  if (model.served_model_pattern) return new RegExp(model.served_model_pattern).test(served || "");
  return served === model.api_model || (typeof served === "string" && served.startsWith(`${model.api_model}-`));
}

const browser = await chromium.launch();
const today = new Date().toISOString().slice(0, 10);
const results = [];
try {
  for (const seed of set.seeds) {
    const runFile = path.join(priv, "runs", setId, model.id, `${seed}.json`);
    const marker = path.join(priv, "attempts", setId, model.id, `${seed}.started`);
    const transcript = path.join(priv, "transcripts", setId, model.id, `${seed}.jsonl`);
    if (await exists(runFile)) { results.push((await readJson(runFile)).score); continue; }

    // Resume state from the transcript when this seed was started before.
    let restarts = [];
    let log = [];
    if (await exists(marker)) {
      restarts = JSON.parse(await readFile(marker, "utf8")).restarts || [];
      if (!restartReason) throw new Error(`seed ${seed} was started and did not finish. Resume it with --restart-after-infra-error "<reason>"; the reason is published with the run.`);
      restarts.push({ date: today, reason: restartReason });
      if (await exists(transcript)) log = (await readFile(transcript, "utf8")).trim().split("\n").filter(Boolean).map((l) => JSON.parse(l));
    }
    await mkdir(path.dirname(marker), { recursive: true });
    await writeFile(marker, JSON.stringify({ started: new Date().toISOString(), restarts }) + "\n");
    await mkdir(path.dirname(transcript), { recursive: true });

    const page = await browser.newPage();
    await page.goto(`${base}/games/${bench.game}/?agent=1&seed=${seed}&bench=${bench.bench}`);
    await page.waitForFunction(() => window.arcade && window.arcade.observe().ready);
    let obs = await page.evaluate(() => window.arcade.observe());

    const stats = { decisions: 0, invalid_responses: 0, truncated: 0, refusals: 0, fallback_moves: 0, resumed_decisions: 0, stream_retries: 0 };
    const servedModels = new Set();
    // Re-apply every decision the model already made; count what the transcript recorded.
    const accepted = log.filter((e) => e.type === "accepted");
    for (const e of log.filter((x) => x.type === "answer")) {
      if (e.served_model) servedModels.add(e.served_model);
      if (e.truncated) stats.truncated++;
      if (e.stop_reason === "refusal") stats.refusals++;
      if (!e.valid) stats.invalid_responses++;
      stats.stream_retries += e.discarded_partials?.length || 0;
    }
    for (const e of accepted) {
      obs = await page.evaluate((a) => window.arcade.act(a), e.action);
      if (!obs.ok) throw new Error(`resume: ${e.action}: ${obs.error}`);
      stats.decisions++;
      stats.resumed_decisions++;
      if (e.fallback) stats.fallback_moves++;
    }
    // Answers already given for the decision that was in progress when the seed stopped.
    const pending = log.filter((e) => e.type === "answer" && e.decision === accepted.length + 1);

    while (!obs.over) {
      stats.decisions++;
      const decision = stats.decisions;
      let action = null;
      let error = null;
      const earlier = decision === accepted.length + 1 ? pending : [];
      let tryNo = earlier.length;
      if (earlier.length) error = earlier.at(-1).error ?? null;
      for (; tryNo < 3 && !action; tryNo++) {
        const p = prompt(obs, error);
        const answer = await provider.complete({ model, reasoning, system: SYSTEM, prompt: p, observation: obs, maxTokens: OUTPUT_BUDGET });
        if (answer.served_model) servedModels.add(answer.served_model);
        stats.stream_retries += answer.discarded_partials?.length || 0;
        if (!servedOk(answer.served_model)) {
          await appendFile(transcript, JSON.stringify({ type: "answer", decision, try: tryNo + 1, prompt: p, ...answer, valid: false, error: "served by another model" }) + "\n");
          throw new Error(`${model.id}: answer served by ${answer.served_model}, not ${model.api_model}; seed ${seed} stopped`);
        }
        const truncated = answer.stop_reason === "max_tokens" || answer.stop_reason === "length";
        const parsed = truncated ? null : parseAction(answer.text);
        const valid = !!parsed && legal(obs, parsed);
        if (!valid) {
          error = truncated
            ? `the answer was cut off at the ${OUTPUT_BUDGET}-token output budget`
            : parsed ? `"${parsed}" is not legal now` : "no action on the last line";
        }
        await appendFile(transcript, JSON.stringify({ type: "answer", decision, try: tryNo + 1, prompt: p, ...answer, truncated, valid, error: valid ? null : error }) + "\n");
        if (truncated) stats.truncated++;
        if (answer.stop_reason === "refusal") stats.refusals++;
        if (valid) action = parsed;
        else stats.invalid_responses++;
      }
      const fallback = !action;
      if (fallback) { action = obs.placements[0]; stats.fallback_moves++; }
      await appendFile(transcript, JSON.stringify({ type: "accepted", decision, action, fallback }) + "\n");
      obs = await page.evaluate((a) => window.arcade.act(a), action);
      if (!obs.ok) throw new Error(`${action}: ${obs.error}`);
    }
    const run = await page.evaluate(() => window.arcade.run());
    await page.close();
    const record = {
      protocol: run.protocol, game: run.game, bench: run.bench, seed: run.seed, mode: run.mode,
      seed_set: setId,
      player: {
        id: `neutral-${model.id}`,
        name: model.name,
        kind: "llm",
        model: isStub ? "stub" : model.api_model,
        served_models: [...servedModels].sort(),
        provider: providerName,
        ...(local ? { weights: model.weights, released: model.released } : {}),
        harness: `${HARNESS_ID}: tools/neutral/run.mjs, same prompt and text board for every model, one request per decision, no tools, no history, output safety cap ${model.max_tokens_param === null ? "provider default" : `${OUTPUT_BUDGET} (${model.max_tokens_param})`} with truncated answers counted, provider-default sampling`,
        harness_id: HARNESS_ID,
        output_budget: model.max_tokens_param === null ? null : OUTPUT_BUDGET,
        output_budget_param: model.max_tokens_param === undefined ? null : model.max_tokens_param,
        sampling: "provider-default",
        reasoning,
        reasoning_source: model.reasoning_source,
        ...(model.fallback_reason ? { fallback_reason: model.fallback_reason } : {}),
        ...(model.unavailable_config ? { unavailable_config: model.unavailable_config } : {}),
      },
      attempt: 1,
      restarts,
      date: today,
      score: run.score,
      stats: run.stats,
      // Harness counters, kept out of `stats` because verify.mjs compares `stats` with the replayed game.
      harness_stats: stats,
      actions: run.actions,
    };
    await mkdir(path.dirname(runFile), { recursive: true });
    await writeFile(runFile, JSON.stringify(record) + "\n");
    results.push(run.score);
    console.log(`${model.name} seed ${seed}: score ${run.score} (${stats.invalid_responses} invalid, ${stats.truncated} truncated, ${stats.fallback_moves} fallback moves${stats.resumed_decisions ? `, resumed after ${stats.resumed_decisions} decisions` : ""})`);
  }
} finally {
  await browser.close();
}
console.log(`${model.name}: ${results.length}/${set.seeds.length} seeds done for ${setId}`);

async function exists(f) {
  try { await access(f); return true; } catch { return false; }
}
