// publish.mjs --local: releases one or more locally served models' runs on a local seed set. Unlike a card set,
// the set stays playable after publication; later models are added to the same export, and one released after the
// seeds became public is marked. Nothing is written under data/neutral/, which helloai.com card import reads.
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { HARNESS_ID, listOpt, loadBench, median, opt, outRoot, privateDir, readJson } from "./lib.mjs";
import { cardResult } from "./results.mjs";

const MAX_FALLBACK_SHARE = 0.05;
const BASELINES = ["baseline-el-tetris", "baseline-random"];

export async function publishLocal(setId, args) {
  const priv = privateDir(args);
  const out = outRoot(args);
  const only = listOpt(args, "--only");
  if (!only.length) throw new Error("publish --local needs --only <model-id,...>");
  const set = await readJson(path.join(priv, "seed-sets", `${setId}.json`));
  if (!set.local || set.purpose !== "card") throw new Error(`not publishing ${setId}: it is not a local ten-seed set`);
  const bench = await loadBench(set.benchmark);
  const seedFile = path.join(out, "data/seed-sets", `${setId}.json`);
  const exportFile = path.join(out, "data/neutral-local", `${setId}.json`);
  const maybe = (f) => readJson(f).catch((e) => { if (e.code === "ENOENT") return null; throw e; });
  const seedsPublished = await maybe(seedFile);
  const previous = await maybe(exportFile);
  const published = seedsPublished?.published ?? new Date().toISOString().slice(0, 10);

  const problems = [];
  async function runsOf(id) {
    const runs = [];
    for (const seed of set.seeds) {
      const run = await maybe(path.join(priv, "runs", setId, id, `${seed}.json`));
      if (!run) { problems.push(`${id}: seed ${seed} not played`); continue; }
      runs.push(run);
    }
    return runs;
  }
  const models = [];
  for (const id of only) {
    if (previous?.results.some((r) => r.model_id === id)) { problems.push(`${id}: already published on ${setId}; one attempt per seed`); continue; }
    const runs = await runsOf(id);
    for (const run of runs) {
      if (run.player.provider === "stub" && !args.includes("--allow-stub-for-tests")) problems.push(`${id}: seed ${run.seed} came from the offline stub`);
      if (run.player.harness_id !== HARNESS_ID) problems.push(`${id}: seed ${run.seed} is not ${HARNESS_ID}`);
    }
    models.push({ id, runs });
  }
  const baselines = [];
  if (!previous) {
    for (const id of BASELINES) baselines.push({ id, runs: await runsOf(id) });
  }
  if (problems.length) throw new Error(`not publishing ${setId}:\n- ${problems.join("\n- ")}\n(baselines: node neutral/baselines.mjs ${setId} --local)`);

  const results = [];
  for (const { id, runs } of models) {
    let input = 0, output = 0, ms = 0, invalid = 0;
    for (const seed of set.seeds) {
      const log = await readFile(path.join(priv, "transcripts", setId, id, `${seed}.jsonl`), "utf8");
      for (const e of log.trim().split("\n").map((l) => JSON.parse(l))) {
        if (e.type !== "answer") continue;
        input += e.usage?.input_tokens ?? e.usage?.prompt_tokens ?? 0;
        output += e.usage?.output_tokens ?? e.usage?.completion_tokens ?? 0;
        ms += e.ms ?? 0;
        if (!e.valid) invalid++;
      }
    }
    const row = cardResult(id, set, bench, runs);
    const { released, weights } = runs[0].player;
    results.push({
      ...row,
      name: runs[0].player.name,
      released,
      released_after_set_publication: released > published,
      did_not_qualify: row.fallback_moves / row.decisions > MAX_FALLBACK_SHARE,
      invalid_responses: invalid,
      input_tokens: input,
      output_tokens: output,
      wall_seconds: Math.round(ms / 1000),
      weights,
    });
  }
  const summary = {
    schema_version: 1,
    harness: { id: HARNESS_ID, title: "Neutral runner, text board, no tools, locally served models" },
    game: { id: bench.game, bench: bench.bench, title: bench.title, higher_is_better: true, axis: opt(args, "--axis", "spatial packing") },
    seed_set: setId,
    seeds: set.seeds,
    published,
    results: [...(previous?.results ?? []), ...results],
    baselines: previous?.baselines ?? baselines.map(({ id, runs }) => {
      const scores = runs.map((r) => r.score);
      return { id, name: runs[0].player.name, n: runs.length, median: median(scores), min: Math.min(...scores), max: Math.max(...scores), scores };
    }),
  };
  if (args.includes("--dry-run")) {
    console.log(JSON.stringify(summary, null, 1));
    return;
  }
  await mkdir(path.dirname(seedFile), { recursive: true });
  await writeFile(seedFile, JSON.stringify({ id: setId, game: bench.game, bench: bench.bench, seeds: set.seeds, local: true, published }, null, 1) + "\n");
  const runDir = path.join(out, "data/runs", bench.game, bench.bench, setId);
  await mkdir(runDir, { recursive: true });
  for (const { id, runs } of [...models, ...baselines]) {
    for (const run of runs) await writeFile(path.join(runDir, `${id}-${run.seed}.json`), JSON.stringify(run) + "\n");
  }
  await mkdir(path.dirname(exportFile), { recursive: true });
  await writeFile(exportFile, JSON.stringify(summary, null, 1) + "\n");
  console.log(`published ${setId}: ${only.join(", ")} -> ${exportFile}. Next: node verify.mjs. Pushing the repo makes the seeds and runs public.`);
}
