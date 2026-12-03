// --local mode of the neutral runner, played offline: a static server for the games and a fake
// OpenAI-compatible endpoint standing in for llama-server.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { createServer } from "node:http";
import { createServer as netServer } from "node:net";
import { mkdir, mkdtemp, readFile, readdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { complete } from "../neutral/providers/openai-compat.mjs";

const tools = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const root = path.resolve(tools, "..");
process.env.LOCAL_API_KEY = "local";

let games, base, api, apiUrl;
const requests = [];
let reply; // (body) => {content, reasoning, finish, model}

const freePort = () => new Promise((resolve) => {
  const s = netServer().listen(0, "127.0.0.1", () => { const { port } = s.address(); s.close(() => resolve(port)); });
});

before(async () => {
  const port = await freePort();
  games = spawn("python3", ["-m", "http.server", String(port), "--bind", "127.0.0.1", "--directory", root], { stdio: "ignore" });
  base = `http://127.0.0.1:${port}`;
  for (let i = 0; i < 100; i++) {
    if (await fetch(`${base}/data/benchmarks.json`).then((r) => r.ok, () => false)) break;
    await new Promise((r) => setTimeout(r, 50));
  }
  api = createServer((req, res) => {
    let data = "";
    req.on("data", (c) => (data += c));
    req.on("end", () => {
      const body = JSON.parse(data);
      requests.push(body);
      const r = { content: "place 0 0", reasoning: "", finish: "stop", model: body.model, ...reply?.(body) };
      const send = (o) => res.write(`data: ${JSON.stringify(o)}\n\n`);
      res.writeHead(200, { "content-type": "text/event-stream" });
      if (r.reasoning) send({ model: r.model, choices: [{ delta: { reasoning_content: r.reasoning } }] });
      if (r.content) send({ model: r.model, choices: [{ delta: { content: r.content } }] });
      send({ model: r.model, choices: [{ delta: {}, finish_reason: r.finish }] });
      send({ model: r.model, choices: [], usage: { prompt_tokens: 100, completion_tokens: 7 } });
      res.end("data: [DONE]\n\n");
    });
  });
  await new Promise((r) => api.listen(0, "127.0.0.1", r));
  apiUrl = `http://127.0.0.1:${api.address().port}/v1`;
});

after(() => { games.kill(); api.close(); });

const entry = (over = {}) => ({
  id: "fake", name: "Fake model", provider: "openai-compat", base_url: apiUrl, key_env: "LOCAL_API_KEY", api_model: "fake-model",
  reasoning: "thinking on", reasoning_source: "local_highest", reasoning_param: null,
  extra_body: { chat_template_kwargs: { enable_thinking: true } }, max_tokens_param: "max_tokens", released: "2026-11-06",
  weights: { repo: "x/y", revision: "abc", quant: "Q8_0", sha256: "0", llama_tag: "b10639", context: 32768, gpu_layout: "two cards" },
  ...over,
});

async function world(models = [entry()]) {
  const dir = await mkdtemp(path.join(tmpdir(), "neutral-"));
  const w = { dir, priv: path.join(dir, "private"), out: path.join(dir, "out"), registry: path.join(dir, "models.json") };
  await mkdir(w.out, { recursive: true });
  await writeFile(w.registry, JSON.stringify({ models }));
  w.local = ["--local", "--registry", w.registry, "--private", w.priv, "--out", w.out];
  return w;
}

function script(name, args) {
  return new Promise((resolve) => {
    execFile("node", [path.join(tools, "neutral", name), ...args], { cwd: tools, env: process.env, maxBuffer: 1 << 26 },
      (err, stdout, stderr) => resolve({ code: err ? err.code ?? 1 : 0, stdout, stderr }));
  });
}
async function ok(name, args) {
  const r = await script(name, args);
  assert.equal(r.code, 0, `${name} ${args.join(" ")}\n${r.stdout}\n${r.stderr}`);
  return r;
}
const json = async (f) => JSON.parse(await readFile(f, "utf8"));
const privateSet = (w, id) => json(path.join(w.priv, "seed-sets", `${id}.json`));
async function gateSet(w, id = "gate-x") {
  await ok("seed-set.mjs", ["block-drop/sprint-40", id, "--gate", "--n", "1", ...w.local]);
  return (await privateSet(w, id)).seeds[0];
}
const play = (w, id, extra = []) => script("run.mjs", [id, "fake", "--base", base, ...w.local, ...extra]);
const runOf = (w, id, seed) => json(path.join(w.priv, "runs", id, "fake", `${seed}.json`));
const answers = async (w, id, seed) => (await readFile(path.join(w.priv, "transcripts", id, "fake", `${seed}.jsonl`), "utf8"))
  .trim().split("\n").map((l) => JSON.parse(l)).filter((e) => e.type === "answer");

test("seed-set --local marks the set local", async () => {
  const w = await world();
  await ok("seed-set.mjs", ["block-drop/sprint-40", "local-a", ...w.local]);
  const set = await privateSet(w, "local-a");
  assert.equal(set.local, true);
  assert.equal(set.seeds.length, 10);
});

test("openai-compat sends extra_body and omits reasoning_effort when reasoning_param is null", async () => {
  reply = () => ({ reasoning: "hmm" });
  requests.length = 0;
  const a = await complete({ model: entry(), reasoning: "thinking on", system: "s", prompt: "p", maxTokens: 10 });
  assert.equal(requests[0].chat_template_kwargs.enable_thinking, true);
  assert.ok(!("reasoning_effort" in requests[0]));
  assert.equal(requests[0].model, "fake-model");
  assert.equal(a.reasoning_text, "hmm");
  assert.equal(a.text, "place 0 0");
});

test("extra_body cannot override model, messages or stream", async () => {
  reply = null;
  requests.length = 0;
  await complete({ model: entry({ extra_body: { model: "other", messages: [], stream: false } }), reasoning: "x", system: "s", prompt: "p", maxTokens: 10 });
  assert.equal(requests[0].model, "fake-model");
  assert.equal(requests[0].messages.length, 2);
  assert.equal(requests[0].stream, true);
});

test("reasoning-only reply is invalid, keeps reasoning in the transcript, ends in forced moves", async () => {
  reply = () => ({ reasoning: "I think place 0 0", content: "" });
  const w = await world();
  const seed = await gateSet(w);
  const r = await play(w, "gate-x");
  assert.equal(r.code, 0, r.stderr);
  const run = await runOf(w, "gate-x", seed);
  assert.ok(run.harness_stats.decisions > 0);
  assert.equal(run.harness_stats.fallback_moves, run.harness_stats.decisions);
  const [first] = await answers(w, "gate-x", seed);
  assert.match(first.reasoning_text, /place 0 0/);
  assert.equal(first.valid, false);
  assert.equal(run.player.released, "2026-11-06");
  assert.equal(run.player.weights.quant, "Q8_0");
});

test("finish_reason length counts as truncated even with an action in content", async () => {
  reply = () => ({ finish: "length" });
  const w = await world();
  const seed = await gateSet(w);
  const r = await play(w, "gate-x");
  assert.equal(r.code, 0, r.stderr);
  assert.ok((await runOf(w, "gate-x", seed)).harness_stats.truncated > 0);
});

test("a different served model stops the seed", async () => {
  reply = () => ({ model: "gpt-oss-20b" });
  const w = await world();
  await gateSet(w);
  const r = await play(w, "gate-x");
  assert.notEqual(r.code, 0);
  assert.match(r.stderr, /served by/);
});

async function publishedSet(w, id, set) {
  await mkdir(path.join(w.out, "data/seed-sets"), { recursive: true });
  await writeFile(path.join(w.out, "data/seed-sets", `${id}.json`), JSON.stringify(set));
}

test("without --local a published set is still refused", async () => {
  const w = await world();
  await ok("seed-set.mjs", ["block-drop/sprint-40", "card-a", "--n", "1", "--private", w.priv]);
  const { seeds } = await privateSet(w, "card-a");
  await publishedSet(w, "card-a", { id: "card-a", game: "block-drop", bench: "sprint-40", seeds });
  const r = await script("run.mjs", ["card-a", "claude", "--provider", "stub", "--base", base, "--private", w.priv, "--out", w.out]);
  assert.notEqual(r.code, 0);
  assert.match(r.stderr, /is published/);
});

test("--local refuses a card seed set, and card mode refuses a local one", async () => {
  const w = await world();
  await ok("seed-set.mjs", ["block-drop/sprint-40", "card-b", "--n", "1", "--private", w.priv]);
  await ok("seed-set.mjs", ["block-drop/sprint-40", "local-b", "--n", "1", ...w.local]);
  const a = await play(w, "card-b", ["--provider", "stub"]);
  assert.notEqual(a.code, 0);
  assert.match(a.stderr, /not a local seed set/);
  const b = await script("run.mjs", ["local-b", "claude", "--provider", "stub", "--base", base, "--private", w.priv, "--out", w.out]);
  assert.notEqual(b.code, 0);
  assert.match(b.stderr, /is a local seed set/);
});

test("a published local set can be played again from its published copy", async () => {
  const w = await world();
  await publishedSet(w, "local-p", { id: "local-p", game: "block-drop", bench: "sprint-40", seeds: [7], local: true, published: "2026-12-03" });
  const r = await play(w, "local-p", ["--provider", "stub"]);
  assert.equal(r.code, 0, r.stderr);
  assert.deepEqual(await readdir(path.join(w.priv, "runs", "local-p", "fake")), ["7.json"]);
});

test("a real local run on a ten-seed set needs a gate pass for that model", async () => {
  reply = null;
  const w = await world();
  await ok("seed-set.mjs", ["block-drop/sprint-40", "local-c", "--n", "1", ...w.local]);
  const r = await play(w, "local-c");
  assert.notEqual(r.code, 0);
  assert.match(r.stderr, /no local gate pass for fake/);
});

test("--registry without --local is refused", async () => {
  const w = await world();
  await ok("seed-set.mjs", ["block-drop/sprint-40", "card-c", "--n", "1", "--private", w.priv]);
  const r = await script("run.mjs", ["card-c", "fake", "--registry", w.registry, "--private", w.priv, "--provider", "stub", "--base", base]);
  assert.notEqual(r.code, 0);
  assert.match(r.stderr, /--registry needs --local/);
});
