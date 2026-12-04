// Turns one model's runs on a seed set into the result row publish writes (card and local exports share it).
import { HARNESS_ID, median } from "./lib.mjs";

export function cardResult(modelId, set, bench, runs) {
  const scores = runs.map((r) => r.score);
  const med = median(scores);
  // The replay link opens the run whose score is closest to the median (lower seed on a tie).
  const rep = [...runs].sort((a, b) => Math.abs(a.score - med) - Math.abs(b.score - med) || a.seed - b.seed)[0];
  const p = rep.player;
  const sum = (f) => runs.reduce((a, r) => a + (f(r) || 0), 0);
  return {
    model_id: modelId,
    game_id: bench.game,
    harness_id: HARNESS_ID,
    seed_set: set.id,
    seeds: set.seeds,
    n: runs.length,
    attempts_per_seed: 1,
    median: med,
    min: Math.min(...scores),
    max: Math.max(...scores),
    date: runs.map((r) => r.date).sort().at(-1),
    replay_url: `https://play.helloai.com/games/${bench.game}/?replay=data/runs/${bench.game}/${bench.bench}/${set.id}/${modelId}-${rep.seed}.json`,
    reasoning: p.reasoning,
    reasoning_source: p.reasoning_source,
    ...(p.fallback_reason ? { fallback_reason: p.fallback_reason } : {}),
    ...(p.unavailable_config ? { unavailable_config: p.unavailable_config } : {}),
    restarts: sum((r) => r.restarts?.length),
    truncated: sum((r) => r.harness_stats?.truncated),
    decisions: sum((r) => r.harness_stats?.decisions),
    stream_retries: sum((r) => r.harness_stats?.stream_retries),
    fallback_moves: sum((r) => r.harness_stats?.fallback_moves),
  };
}
