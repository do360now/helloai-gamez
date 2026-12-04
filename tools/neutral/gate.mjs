// Gate before a paid seed set: every model plays one throwaway seed with the real runner, then this checks it.
//   node neutral/seed-set.mjs block-drop/sprint-40 gate-<date> --n 1
//   node neutral/run.mjs gate-<date> <model-id>        (once per model)
//   node neutral/gate.mjs gate-<date> [--private DIR]
// Passes only when every model in neutral/models.json finished the seed with forced moves at or under 5%
// (helloai.com's PLAY_MAX_FALLBACK_SHARE), no truncated answers, and only its listed model serving. It also sums
// token usage from the transcripts: x10 seeds is the per-model input to the cost estimate CMC approves.
// With --local --only <model-id> it gates one locally served model instead (local-gate.mjs).
// A gate set is never published (publish.mjs is not run on it) and its seed is never reused.
import { readFile, writeFile } from "node:fs/promises";
import { execFileSync } from "node:child_process";
import path from "node:path";
import { harnessHash, here, listOpt, loadModels, privateDir, readJson } from "./lib.mjs";
import { gateLocal } from "./local-gate.mjs";

const MAX_FALLBACK_SHARE = 0.05;
const args = process.argv.slice(2);
const [setId] = args;
if (!setId) {
  console.error("usage: node neutral/gate.mjs <gate-set-id>");
  process.exit(2);
}
// Local models are gated one at a time, under their own rules and pass file.
if (args.includes("--local")) process.exit(await gateLocal(setId, args));
const priv = privateDir(args);
const set = await readJson(path.join(priv, "seed-sets", `${setId}.json`));
const allowStub = args.includes("--allow-stub-for-tests");
if (set.purpose !== "gate") {
  console.error(`${setId} is not a gate set (purpose ${set.purpose ?? "(none)"})`);
  process.exit(2);
}
let failed = 0;
// --without <ids>: models with no API access are left out of the gate; the pass records which models it covers.
const without = listOpt(args, "--without");
const covered = (await loadModels()).filter((m) => !without.includes(m.id));
for (const m of covered) {
  const problems = [];
  const usage = { input_tokens: 0, output_tokens: 0, requests: 0 };
  let forced = 0, decisions = 0, truncated = 0, refusals = 0;
  const served = new Set();
  for (const seed of set.seeds) {
    let run = null;
    try { run = await readJson(path.join(priv, "runs", setId, m.id, `${seed}.json`)); } catch {}
    if (!run) { problems.push(`seed ${seed} not finished`); continue; }
    const h = run.harness_stats || {};
    forced += h.fallback_moves || 0; decisions += h.decisions || 0; truncated += h.truncated || 0; refusals += h.refusals || 0;
    for (const s of run.player.served_models || []) served.add(s);
    if (run.player.provider === "stub" && !allowStub) problems.push("played by the offline stub");
    let lines = [];
    try { lines = (await readFile(path.join(priv, "transcripts", setId, m.id, `${seed}.jsonl`), "utf8")).trim().split("\n"); } catch {}
    for (const l of lines) {
      const e = JSON.parse(l);
      if (e.type !== "answer") continue;
      usage.requests++;
      usage.input_tokens += e.usage?.input_tokens ?? e.usage?.prompt_tokens ?? 0;
      usage.output_tokens += e.usage?.output_tokens ?? e.usage?.completion_tokens ?? 0;
    }
  }
  if (decisions && forced / decisions > MAX_FALLBACK_SHARE) problems.push(`forced moves ${forced}/${decisions} over 5%`);
  if (truncated) problems.push(`${truncated} truncated answers`);
  if (problems.length) failed++;
  console.log(`${problems.length ? "FAIL" : "pass"} ${m.id}: forced ${forced}/${decisions}, truncated ${truncated}, refusals ${refusals}, served ${[...served].join(",") || "-"}, ` +
    `${usage.requests} requests, ${usage.input_tokens} in / ${usage.output_tokens} out tokens per ${set.seeds.length} seed(s)${problems.length ? ` -- ${problems.join("; ")}` : ""}`);
}
if (!failed) {
  let commit = null;
  try { commit = execFileSync("git", ["rev-parse", "HEAD"], { cwd: here, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim(); } catch {}
  const pass = { date: new Date().toISOString().slice(0, 10), gate_set: setId, harness_hash: await harnessHash(), runner_commit: commit, stub: allowStub, models: covered.map((m) => m.id) };
  await writeFile(path.join(priv, "gate-pass.json"), JSON.stringify(pass, null, 1) + "\n");
}
console.log(failed ? `gate failed for ${failed} model(s): do not start the paid set` : "gate passed (gate-pass.json written): multiply each model's tokens by 10 seeds and its prices for the cost to approve");
process.exit(failed ? 1 : 0);
