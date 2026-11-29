// Offline stand-in used to test the runner end to end without an API key or any spend. It answers with
// the El-Tetris heuristic's choice. Runs it produces are marked provider "stub" and publish.mjs refuses them.
import * as heuristic from "../../agents/heuristic.mjs";

export async function complete({ observation }) {
  return { text: `I will place it here.\n${heuristic.choose(observation)}`, stop_reason: "stub", usage: null, served_model: "stub", ms: 0 };
}
