// Shared paths and helpers for the neutral runner (harness id api-text-v1).
import { readFile, readdir } from "node:fs/promises";
import { createHash } from "node:crypto";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const HARNESS_ID = "api-text-v1";
/**
 * One output budget for every provider, thinking included (on the Claude API thinking tokens count toward
 * max_tokens). Large enough that a max-effort answer is not cut off before its action line; an answer that
 * is cut off anyway is counted in harness_stats.truncated.
 */
export const OUTPUT_BUDGET = 64000;
export const here = path.dirname(fileURLToPath(import.meta.url));
export const root = path.resolve(here, "../..");

export function opt(args, name, fallback) {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : fallback;
}

/** Unpublished seed sets, runs and transcripts live here until every listed model has played. Gitignored. */
export function privateDir(args) {
  return path.resolve(opt(args, "--private", path.join(here, ".private")));
}

export async function readJson(file) {
  return JSON.parse(await readFile(file, "utf8"));
}

export async function loadModels() {
  return (await readJson(path.join(here, "models.json"))).models;
}

export async function loadBench(id) {
  const benchmarks = await readJson(path.join(root, "data/benchmarks.json"));
  const bench = benchmarks.find((b) => b.id === id);
  if (!bench) throw new Error(`unknown benchmark ${id}`);
  return bench;
}

export function median(xs) {
  const s = [...xs].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

/**
 * Fingerprint of everything that decides how a model is played: models.json, the runner, lib and the
 * provider adapters. A gate pass is valid only for the fingerprint it was earned under.
 */
export async function harnessHash() {
  const files = ["models.json", "run.mjs", "lib.mjs", ...(await readdir(path.join(here, "providers"))).sort().map((f) => `providers/${f}`)];
  const h = createHash("sha256");
  for (const f of files) h.update(f).update("\0").update(await readFile(path.join(here, f))).update("\0");
  return h.digest("hex").slice(0, 16);
}
