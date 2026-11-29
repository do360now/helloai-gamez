// Publishes one seed set once every model in neutral/models.json has played all of it.
//   node neutral/publish.mjs <set-id> [--private DIR] [--axis "spatial packing"] [--dry-run] [--without <model-id,...>]
// --without leaves out listed models that could not be run (no API access, CMC 2026-11-29). It is refused until
// NOT_RUN_WAIT_DAYS after the last run of the others, so the seeds stay private while a key may still arrive;
// the export then lists those models in not_played and helloai.com shows them as "not run".
// Writes, all at once:
//   data/seed-sets/<set-id>.json                        the seeds, now public
//   data/runs/<game>/<bench>/<set-id>/<model>-<seed>.json every run, replayable (verify.mjs checks them)
//   data/neutral/<set-id>.json                          per-model summary for helloai.com (scripts/import-play.mjs)
// Refuses when any model is missing a seed, or when any run came from the offline stub.
import { mkdir, readdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { HARNESS_ID, NOT_RUN_WAIT_DAYS, addDays, listOpt, loadBench, loadModels, median, opt, privateDir, readJson, root } from "./lib.mjs";

const args = process.argv.slice(2);
const [setId] = args;
if (!setId) {
  console.error("usage: node neutral/publish.mjs <set-id> [--dry-run]");
  process.exit(2);
}
const priv = privateDir(args);
const dryRun = args.includes("--dry-run");
const allowStub = args.includes("--allow-stub-for-tests");
const set = await readJson(path.join(priv, "seed-sets", `${setId}.json`));
if (set.purpose !== "card") {
  console.error(`not publishing ${setId}: its purpose is ${set.purpose ?? "(none)"}, and only card sets are published`);
  process.exit(1);
}
const bench = await loadBench(set.benchmark);
const without = listOpt(args, "--without");
const allModels = await loadModels();
for (const id of without) if (!allModels.some((m) => m.id === id)) throw new Error(`--without ${id}: not in neutral/models.json`);
const models = allModels.filter((m) => !without.includes(m.id));

const problems = [];
const byModel = {};
for (const m of models) {
  const dir = path.join(priv, "runs", setId, m.id);
  let names = [];
  try { names = await readdir(dir); } catch {}
  const runs = [];
  for (const seed of set.seeds) {
    if (!names.includes(`${seed}.json`)) { problems.push(`${m.id}: seed ${seed} not played`); continue; }
    const run = await readJson(path.join(dir, `${seed}.json`));
    if (run.player.provider === "stub" && !allowStub) problems.push(`${m.id}: seed ${seed} came from the offline stub`);
    if (run.player.harness_id !== HARNESS_ID) problems.push(`${m.id}: seed ${seed} is not ${HARNESS_ID}`);
    if (!run.player.reasoning && !allowStub) problems.push(`${m.id}: seed ${seed} has no reasoning setting recorded`);
    if (run.player.reasoning_source === "fallback_highest" && !run.player.fallback_reason) problems.push(`${m.id}: fallback_highest needs a fallback_reason`);
    runs.push(run);
  }
  byModel[m.id] = runs;
}
if (without.length && !problems.length) {
  const last = models.flatMap((m) => byModel[m.id].map((r) => r.date)).sort().at(-1);
  const today = new Date().toISOString().slice(0, 10);
  const until = addDays(last, NOT_RUN_WAIT_DAYS);
  if (today < until) problems.push(`--without ${without.join(",")}: the ${NOT_RUN_WAIT_DAYS}-day wait after ${last} ends ${until}; the seeds stay private until then`);
  for (const id of without) {
    let started = [];
    try { started = await readdir(path.join(priv, "runs", setId, id)); } catch {}
    if (started.length) problems.push(`--without ${id}: it has runs on ${setId}; finish them instead`);
  }
}
if (problems.length) {
  console.error(`not publishing ${setId}:\n- ${problems.join("\n- ")}`);
  process.exit(1);
}

const results = models.map((m) => {
  const runs = byModel[m.id];
  const scores = runs.map((r) => r.score);
  const med = median(scores);
  // The replay link opens the run whose score is closest to the median (lower seed on a tie).
  const rep = [...runs].sort((a, b) => Math.abs(a.score - med) - Math.abs(b.score - med) || a.seed - b.seed)[0];
  const p = rep.player;
  return {
    model_id: m.id,
    game_id: bench.game,
    harness_id: HARNESS_ID,
    seed_set: setId,
    seeds: set.seeds,
    n: runs.length,
    attempts_per_seed: 1,
    median: med,
    min: Math.min(...scores),
    max: Math.max(...scores),
    date: runs.map((r) => r.date).sort().at(-1),
    replay_url: `https://play.helloai.com/games/${bench.game}/?replay=data/runs/${bench.game}/${bench.bench}/${setId}/${m.id}-${rep.seed}.json`,
    reasoning: p.reasoning,
    reasoning_source: p.reasoning_source,
    ...(p.fallback_reason ? { fallback_reason: p.fallback_reason } : {}),
    ...(p.unavailable_config ? { unavailable_config: p.unavailable_config } : {}),
    restarts: runs.reduce((a, r) => a + (r.restarts?.length || 0), 0),
    truncated: runs.reduce((a, r) => a + (r.harness_stats?.truncated || 0), 0),
    decisions: runs.reduce((a, r) => a + (r.harness_stats?.decisions || 0), 0),
    stream_retries: runs.reduce((a, r) => a + (r.harness_stats?.stream_retries || 0), 0),
    fallback_moves: runs.reduce((a, r) => a + (r.harness_stats?.fallback_moves || 0), 0),
  };
});
const summary = {
  schema_version: 1,
  harness: { id: HARNESS_ID, title: "Neutral API runner, text board, no tools" },
  game: { id: bench.game, bench: bench.bench, title: bench.title, higher_is_better: true, axis: opt(args, "--axis", "spatial packing") },
  seed_set: setId,
  seeds: set.seeds,
  results,
  ...(without.length ? { not_played: without.map((id) => ({ model_id: id, reason: "no_api_access" })) } : {}),
};

// helloai.com refuses a result with more than 5% forced moves (PLAY_MAX_FALLBACK_SHARE in its data/play.ts).
// play.helloai.com still keeps every run, so this only warns.
for (const r of results) {
  if (r.decisions && r.fallback_moves / r.decisions > 0.05) {
    console.warn(`warning: ${r.model_id} has ${r.fallback_moves} forced moves of ${r.decisions}; helloai.com will refuse this result`);
  }
}
if (dryRun) {
  console.log(JSON.stringify(summary, null, 1));
  process.exit(0);
}
await mkdir(path.join(root, "data/seed-sets"), { recursive: true });
await writeFile(path.join(root, "data/seed-sets", `${setId}.json`), JSON.stringify({ id: setId, game: bench.game, bench: bench.bench, seeds: set.seeds }, null, 1) + "\n");
const runDir = path.join(root, "data/runs", bench.game, bench.bench, setId);
await mkdir(runDir, { recursive: true });
for (const m of models) {
  for (const run of byModel[m.id]) await writeFile(path.join(runDir, `${m.id}-${run.seed}.json`), JSON.stringify(run) + "\n");
}
await mkdir(path.join(root, "data/neutral"), { recursive: true });
await writeFile(path.join(root, "data/neutral", `${setId}.json`), JSON.stringify(summary, null, 1) + "\n");
console.log(`published ${setId}: ${models.length} models x ${set.seeds.length} seeds. Next: node verify.mjs, then import into helloai with scripts/import-play.mjs data/neutral/${setId}.json`);
