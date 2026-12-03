// Plays the two offline baselines (El-Tetris heuristic, random placer) on every seed of a local seed set, so
// model scores on that set have a floor and a reference.
//   node neutral/baselines.mjs <set-id> --local [--base http://127.0.0.1:8765] [--private DIR] [--out DIR]
// Serve the repo first (npm run serve). Runs land beside the model runs in the private directory.
import { chromium } from "playwright";
import { mkdir, writeFile, access } from "node:fs/promises";
import path from "node:path";
import * as heuristic from "../agents/heuristic.mjs";
import * as random from "../agents/random.mjs";
import { opt, outRoot, privateDir, readJson } from "./lib.mjs";

const args = process.argv.slice(2);
const [setId] = args;
if (!setId || !args.includes("--local")) {
  console.error("usage: node neutral/baselines.mjs <set-id> --local");
  process.exit(2);
}
const base = opt(args, "--base", "http://127.0.0.1:8765");
const priv = privateDir(args);
const set = await readJson(path.join(priv, "seed-sets", `${setId}.json`))
  .catch(() => readJson(path.join(outRoot(args), "data/seed-sets", `${setId}.json`)));
if (!set.local) throw new Error(`${setId} is not a local seed set`);

const browser = await chromium.launch();
try {
  for (const agent of [heuristic, random]) {
    for (const seed of set.seeds) {
      const file = path.join(priv, "runs", setId, agent.player.id, `${seed}.json`);
      if (await access(file).then(() => true, () => false)) continue;
      const page = await browser.newPage();
      await page.goto(`${base}/games/${set.game}/?agent=1&seed=${seed}&bench=${set.bench}`);
      await page.waitForFunction(() => window.arcade && window.arcade.observe().ready);
      let obs = await page.evaluate(() => window.arcade.observe());
      while (!obs.over) {
        const action = await agent.choose(obs);
        obs = await page.evaluate((a) => window.arcade.act(a), action);
        if (!obs.ok) throw new Error(`${action}: ${obs.error}`);
      }
      const run = await page.evaluate(() => window.arcade.run());
      await page.close();
      await mkdir(path.dirname(file), { recursive: true });
      await writeFile(file, JSON.stringify({
        protocol: run.protocol, game: run.game, bench: run.bench, seed: run.seed, mode: run.mode, seed_set: setId,
        player: agent.player, date: new Date().toISOString().slice(0, 10), score: run.score, stats: run.stats, actions: run.actions,
      }) + "\n");
      console.log(`${agent.player.name} seed ${seed}: score ${run.score}`);
    }
  }
} finally {
  await browser.close();
}
