#!/usr/bin/env bash
# Rebuild the rooftop props in games/rustwater-havoc/assets/sculta/ from the .sc sources here.
# Needs the sculta CLI (https://github.com/wrong-nebula/sculta, GPL-3.0-or-later), built from commit ef4024e (v0.4.6 plus 103 commits; pin whatever you rebuild with):
#   SCULTA=/path/to/sculta ./build.sh
# Build-time only: the CLI is never shipped, and the GLBs are plain geometry.
set -euo pipefail
cd "$(dirname "$0")"
S=${SCULTA:-sculta}
for src in crate.sc barrel.sc tower.sc fuel_tank.sculta scaffolding.sculta ruined_wall.sculta; do
  n=${src%.*}; "$S" eval --scene --out "../../../games/rustwater-havoc/assets/sculta/$n.glb" "$src" >/dev/null; echo "built $n.glb"
done
