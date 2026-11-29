// Shared paths and helpers for the neutral runner (harness id api-text-v1).
import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const HARNESS_ID = "api-text-v1";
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
