// The neutral runner (harness id api-text-v1): plays every seed of one private seed set with one model.
//   node neutral/run.mjs <set-id> <model-id> [--base http://127.0.0.1:8765] [--private DIR] [--provider stub]
//                        [--restart-after-infra-error "<reason>"]
// Serve the repo first (npm run serve). <model-id> is an id from neutral/models.json (the helloai.com ids).
//
// The rules every model gets, so the column on helloai.com cards means one thing:
// - The same system prompt and the same text board (observe().text), one single-turn request per decision.
//   No tools, no code, no search, no conversation history: each request sees only the current board.
// - The reasoning setting comes from models.json (helloai CLAUDE.md "Game scores" rules) and is recorded.
// - One attempt per seed, and the first attempt counts. A seed that was started is never replayed unless
//   --restart-after-infra-error gives a reason (an API outage, a crash), and that reason is published in the run.
// - An answer that is not a legal action gets the error back, at most twice. After the third bad answer the
//   runner plays the first legal placement and counts it in harness_stats.fallback_moves, which is published.
// - Every request and answer goes to a private transcript (neutral/.private/transcripts/).
import { chromium } from "playwright";
import { access, appendFile, mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { HARNESS_ID, loadBench, loadModels, opt, privateDir, readJson } from "./lib.mjs";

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

const set = await readJson(path.join(priv, "seed-sets", `${setId}.json`));
const bench = await loadBench(set.benchmark);
if (bench.game !== "block-drop") throw new Error("api-text-v1 has a prompt for block-drop only so far");
const model = (await loadModels()).find((m) => m.id === modelId);
if (!model) throw new Error(`${modelId} is not in neutral/models.json`);
const providerName = providerOverride || model.provider;
if (providerName !== "stub") {
  if (!model.api_model) throw new Error(`${model.id}: api_model is not set in neutral/models.json (confirm it from the provider's docs)`);
  if (!model.reasoning) throw new Error(`${model.id}: reasoning is not set in neutral/models.json`);
}
const provider = await import(`./providers/${providerName}.mjs`);
const reasoning = model.reasoning;

const SYSTEM = [
  "You are playing Block Drop, a falling-block puzzle, on play.helloai.com.",
  `Benchmark: ${bench.title}. ${bench.rules}`,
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

const browser = await chromium.launch();
const today = new Date().toISOString().slice(0, 10);
const results = [];
try {
  for (const seed of set.seeds) {
    const runFile = path.join(priv, "runs", setId, model.id, `${seed}.json`);
    const marker = path.join(priv, "attempts", setId, model.id, `${seed}.started`);
    const transcript = path.join(priv, "transcripts", setId, model.id, `${seed}.jsonl`);
    if (await exists(runFile)) { results.push((await readJson(runFile)).score); continue; }
    let restarts = [];
    if (await exists(marker)) {
      restarts = JSON.parse(await readFile(marker, "utf8")).restarts || [];
      if (!restartReason) throw new Error(`seed ${seed} was started and did not finish; the first attempt counts. Re-run only with --restart-after-infra-error "<reason>", which is published with the run.`);
      restarts.push({ date: today, reason: restartReason });
    }
    await mkdir(path.dirname(marker), { recursive: true });
    await writeFile(marker, JSON.stringify({ started: new Date().toISOString(), restarts }) + "\n");
    await mkdir(path.dirname(transcript), { recursive: true });

    const page = await browser.newPage();
    await page.goto(`${base}/games/${bench.game}/?agent=1&seed=${seed}&bench=${bench.bench}`);
    await page.waitForFunction(() => window.arcade && window.arcade.observe().ready);
    let obs = await page.evaluate(() => window.arcade.observe());
    const stats = { decisions: 0, invalid_responses: 0, refusals: 0, fallback_moves: 0 };
    while (!obs.over) {
      stats.decisions++;
      let action = null;
      let error = null;
      for (let tryNo = 0; tryNo < 3 && !action; tryNo++) {
        const p = prompt(obs, error);
        const answer = await provider.complete({ model, reasoning, system: SYSTEM, prompt: p, observation: obs });
        await appendFile(transcript, JSON.stringify({ decision: stats.decisions, try: tryNo + 1, prompt: p, ...answer }) + "\n");
        if (answer.stop_reason === "refusal") stats.refusals++;
        const parsed = parseAction(answer.text);
        if (parsed && legal(obs, parsed)) action = parsed;
        else {
          stats.invalid_responses++;
          error = parsed ? `"${parsed}" is not legal now` : "no action on the last line";
        }
      }
      if (!action) { action = obs.placements[0]; stats.fallback_moves++; }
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
        model: providerName === "stub" ? "stub" : model.api_model,
        provider: providerName,
        harness: `${HARNESS_ID}: tools/neutral/run.mjs, same prompt and text board for every model, one request per decision, no tools, no history`,
        harness_id: HARNESS_ID,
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
    console.log(`${model.name} seed ${seed}: score ${run.score} (${stats.invalid_responses} invalid, ${stats.fallback_moves} fallback moves)`);
  }
} finally {
  await browser.close();
}
console.log(`${model.name}: ${results.length}/${set.seeds.length} seeds done for ${setId}`);

async function exists(f) {
  try { await access(f); return true; } catch { return false; }
}
