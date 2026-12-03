// gate.mjs --local: one locally served model's trial seed. It fails on what would make a run invalid (unfinished,
// cut-off answers, another model answering). Forced moves over 5% only warn: for a local model that is part of
// the reading, and publish marks it did_not_qualify.
import { readFile, writeFile } from "node:fs/promises";
import { execFileSync } from "node:child_process";
import path from "node:path";
import { here, listOpt, loadModels, localHash, privateDir, readJson, registryFile } from "./lib.mjs";

const MAX_FALLBACK_SHARE = 0.05;

export async function gateLocal(setId, args) {
  const priv = privateDir(args);
  const registry = registryFile(args);
  const set = await readJson(path.join(priv, "seed-sets", `${setId}.json`));
  if (!set.local || set.purpose !== "gate") throw new Error(`${setId} is not a local gate set`);
  const only = listOpt(args, "--only");
  if (only.length !== 1) throw new Error("gate --local needs --only <model-id>");
  const [id] = only;
  const model = (await loadModels(registry)).find((m) => m.id === id);
  if (!model) throw new Error(`${id} is not in ${registry}`);

  const problems = [];
  let forced = 0, decisions = 0, truncated = 0, ms = 0;
  for (const seed of set.seeds) {
    const run = await readJson(path.join(priv, "runs", setId, id, `${seed}.json`)).catch(() => null);
    if (!run) { problems.push(`seed ${seed} not finished`); continue; }
    forced += run.harness_stats?.fallback_moves || 0;
    decisions += run.harness_stats?.decisions || 0;
    truncated += run.harness_stats?.truncated || 0;
    if (run.player.provider === "stub" && !args.includes("--allow-stub-for-tests")) problems.push("played by the offline stub");
    for (const s of run.player.served_models || []) {
      if (s !== model.api_model && !s.startsWith(`${model.api_model}-`) && s !== "stub") problems.push(`served by ${s}`);
    }
    const log = await readFile(path.join(priv, "transcripts", setId, id, `${seed}.jsonl`), "utf8").catch(() => "");
    for (const line of log.trim().split("\n").filter(Boolean)) {
      const e = JSON.parse(line);
      if (e.type === "answer") ms += e.ms ?? 0;
    }
  }
  if (truncated) problems.push(`${truncated} truncated answers`);
  if (decisions && forced / decisions > MAX_FALLBACK_SHARE) console.log(`warning ${id}: forced moves ${forced}/${decisions} over 5%; a full run would be marked did not qualify`);
  const perDecision = decisions ? ms / 1000 / decisions : 0;
  console.log(`${problems.length ? "FAIL" : "pass"} ${id}: forced ${forced}/${decisions}, truncated ${truncated}, ${perDecision.toFixed(1)} s per decision, projected ${((perDecision * 400) / 3600).toFixed(1)} h for 10 seeds (400 decisions)${problems.length ? ` -- ${problems.join("; ")}` : ""}`);

  const file = path.join(priv, "gate-pass-local.json");
  const record = await readJson(file).catch(() => ({ models: {} }));
  delete record.models[id];
  if (!problems.length) {
    let commit = null;
    try { commit = execFileSync("git", ["rev-parse", "HEAD"], { cwd: here, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim(); } catch {}
    record.models[id] = { date: new Date().toISOString().slice(0, 10), gate_set: setId, harness_hash: await localHash(registry, id), runner_commit: commit };
  }
  await writeFile(file, JSON.stringify(record, null, 1) + "\n");
  return problems.length ? 1 : 0;
}
