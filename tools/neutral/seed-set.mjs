// Creates a fresh, unpublished seed set for one benchmark.
//   node neutral/seed-set.mjs <benchmark-id> <set-id> [--n 10] [--gate] [--local] [--private DIR]
// --gate makes a throwaway gate set (purpose "gate", usually --n 1): played before a paid set, never published.
// Without it the set is a card set (purpose "card"), which run.mjs plays only after a passing gate.
// --local makes a set for locally served models (neutral/models-local.json). Unlike a card set it is reused by
// later local models after publication.
// The seeds stay in neutral/.private/seed-sets/ (gitignored) until publish.mjs releases them, after every
// listed model has played the whole set. Never reuse a published seed (20261022 leaked and is retired).
import { randomInt } from "node:crypto";
import { mkdir, writeFile, access } from "node:fs/promises";
import path from "node:path";
import { loadBench, opt, privateDir } from "./lib.mjs";

const args = process.argv.slice(2);
const [benchId, setId] = args;
if (!benchId || !/^[a-z0-9-]+$/.test(setId || "")) {
  console.error("usage: node neutral/seed-set.mjs <benchmark-id> <set-id> [--n 10]");
  process.exit(2);
}
const bench = await loadBench(benchId);
const n = Number(opt(args, "--n", "10"));
const RETIRED = new Set([bench.seed, 20261022]);
const seeds = new Set();
while (seeds.size < n) {
  const s = randomInt(0, 4294967296);
  if (!RETIRED.has(s)) seeds.add(s);
}
const file = path.join(privateDir(args), "seed-sets", `${setId}.json`);
try {
  await access(file);
  console.error(`${file} exists; a seed set is never regenerated`);
  process.exit(1);
} catch {}
await mkdir(path.dirname(file), { recursive: true });
await writeFile(file, JSON.stringify({ id: setId, purpose: args.includes("--gate") ? "gate" : "card", ...(args.includes("--local") ? { local: true } : {}), benchmark: bench.id, game: bench.game, bench: bench.bench, seeds: [...seeds], created: new Date().toISOString().slice(0, 10) }, null, 1) + "\n");
console.log(`seed set ${setId}: ${n} seeds for ${bench.id} -> ${file} (private)`);
