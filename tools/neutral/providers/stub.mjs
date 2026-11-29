// Offline stand-in used to test the runner end to end without an API key or any spend. It answers with
// the El-Tetris heuristic's choice. Runs it produces are marked provider "stub" and publish.mjs refuses them.
// STUB_CRASH_AT=<n> throws on the n-th call in this process, to test resuming a seed.
import * as heuristic from "../../agents/heuristic.mjs";

let calls = 0;

export async function complete({ observation }) {
  calls++;
  if (Number(process.env.STUB_CRASH_AT) === calls) throw new Error(`stub: simulated crash on call ${calls}`);
  return { text: `I will place it here.\n${heuristic.choose(observation)}`, stop_reason: "stub", usage: null, served_model: "stub", ms: 0 };
}
