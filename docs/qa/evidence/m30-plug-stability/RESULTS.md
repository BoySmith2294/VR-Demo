# ขั้น 30: plug stability (synthetic camera hand)

Run: `node docs/qa/evidence/m30-plug-stability/measure-plug.mjs 8`

Noise: hand shift σ 0.3 % of the frame, per-point σ 0.2 %, 1 missed frame in 12, 1 pinch misread as open in 40. 30 fps.
Noise floor: with no noise every number is 0. Decision rule: keep a stabilizer only if it cuts plug jitter by 25 % or more and adds under 50 ms to the time to plug in.

| | plug jitter (px at ~1 m) | plug jitter (mm) | false drops / min | time to plug (ms) | wrong tries |
| --- | --- | --- | --- | --- | --- |
| before (8eaa04e), 6 seeds | 8.24 (8.05..8.52) | 13.2 (12.9..13.7) | 45 (45..45) | 761 (733..767) | 0 |
| after (releaseFrames 2), 8 seeds | 3.02 (2.31..4.01) | 4.8 (3.7..6.4) | 0 (0..0) | 759 (733..767) | 0 |

Cause split (seed 1): noise only 2.3 px, 0 drops. Misread frames only: 60 drops/min. Missed frames only: 0, 0.
Root cause: the gesture engine ended a pinch on the first frame of another pose, so one misread frame dropped the plug.

Rejected prototypes (same measurement, 6 seeds, on top of releaseFrames 2):

| | plug jitter px | time to plug ms |
| --- | --- | --- |
| One Euro minCutoff 1.0..0.3, beta 10 | 3.10..3.17 | 761..767 |
| One Euro beta 3 | 3.79..3.89 (worse) | 789..806 |
| plug follow lerp 0.35 | 2.68 (-14 %) | 795 (+33) |
| plug follow lerp 0.2 | 2.17 (-30 %) | 883 (+122) |
