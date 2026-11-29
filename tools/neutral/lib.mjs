// Shared paths and helpers for the neutral runner (harness id api-text-v1).
import { readFile, readdir } from "node:fs/promises";
import { createHash } from "node:crypto";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const HARNESS_ID = "api-text-v1";
/**
 * A safety cap on output, not a shared budget: providers count it differently (Anthropic, Meta and Qwen count
 * thinking toward it, xAI counts visible output only, and Gemini's compatible endpoint takes none). What the
 * harness can claim is that the cap never bound: every model ran at its reasoning setting and no answer was
 * cut off. Cut-off answers are counted in harness_stats.truncated and published; helloai.com accepts a card
 * result only with zero. If the gate shows truncation, raise this cap (CMC 2026-11-29), do not lower one
 * model's thinking budget: that would change how the model plays.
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

/** helloai.com PLAY_NOT_RUN_WAIT_DAYS: a model with no API access may be left out only this long after the others finished. */
export const NOT_RUN_WAIT_DAYS = 30;

/** --without a,b -> ["a","b"]. */
export function listOpt(args, name) {
  const v = opt(args, name, "");
  return v ? v.split(",").map((s) => s.trim()).filter(Boolean) : [];
}

export function addDays(date, days) {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}
