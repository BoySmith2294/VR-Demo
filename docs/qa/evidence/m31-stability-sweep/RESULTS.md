# ขั้น 31: stability sweep of every hand-driven surface (synthetic camera hand)

Run: `node docs/qa/evidence/m31-stability-sweep/measure-all.mjs 5` (about 3 s). Tests: `tests/frontend-stability-sweep.test.js`.

Real pipeline, only the camera is synthetic: owner gate -> tracker (One Euro) -> command gestures -> VR scene -> controller -> levels.
Noise (an assumption, not measured on a camera): hand shift σ 0.3 % of the frame + per point σ 0.2 %, 1 missed frame in 12,
1 misread hand shape in 40 (pinch <-> open, point -> open), 1 left/right label flip in 50. 30 fps. 5 seeds, mean (min..max).
Noise floor: with every noise source off, every jitter number is 0.

Latency budget, set before any change: at most +50 ms on any action. Measured with the noise off.

## Before (8eaa04e) and after

| Surface | Number | Before | After |
| --- | --- | --- | --- |
| Box carried | drops / min | 24 (24..24) | 0 |
| Box carried, hand gone 133 ms every 2 s | drops / min | 24 | 0 |
| Menu bar carried | drops / min | 24 | 0 |
| Skeleton, one hand | hold taken and kept | no (flicker during the 350 ms hold) | yes, 0 frames dropped |
| Skeleton, two-hand zoom | frames not held (of 120) | 32 | 0 |
| LAN plug | drops / min | 45 | 0 |
| Aim at a box | hover changes / s | 5 (5..5) | 0 |
| Aim at a box | frames on the box | 91 % | 100 % |
| Target dot (ray hit point) | jitter px | 9.95 (5.13..13.55) | 3.56 (2.36..4.9) |
| Drawn hand, index fingertip | jitter px | 6.7 (6.32..6.95) | 2.95 (2.62..3.5) |
| Drawn hand, ray anchor | jitter px | 2.78 | 2.74 (unchanged) |
| Box carried | jitter px | 3.12 | 2.46 |
| Menu bar carried | jitter px | 3.12 | 2.68 |
| Skeleton, one hand / two hands | bone jitter px | 2.67 / 2.31 | 2.36 / 2.09 |
| LAN plug | jitter px | 8.27 (8.14..8.52) | 2.44 (2.06..3.02) |
| LAN plug | time to plug in ms | 760 | 727 |
| Quick pinch at a box (10) | shots landed | 10 | 10 |
| Finger poke on a button (5 visits) | presses | 5 | 5 |
| Open hand held still | false shots / grabs | 0 | 0 |
| Tracking | left/right swaps, new track ids, owner-gate rejects | 0, 0, 0 | 0, 0, 0 |

| Latency (noise off) | Before | After | Change |
| --- | --- | --- | --- |
| Hand moves: drawn fingertip at 90 % | 100 ms | 100 ms | 0 |
| Pinch closes -> pinch start | 67 ms | 67 ms | 0 |
| Pinch opens in one frame -> pinch end | 33 ms | 67 ms | +33 |
| Pinch opens over 3 frames -> pinch end | 67 ms | 100 ms | +33 |

## Root causes and fixes, in order of how much a player feels them

1. Held things fall out of the hand (boxes, menu bar, skeleton, plug). The gesture engine ended a gesture on the first frame of
   another pose, so one misread frame let go. Fix: `releaseFrames` (core engine, default 1 = old behaviour; 2 for the commands in
   `COMMAND_GESTURES`). The next pose counts its confirm frames meanwhile, so the next start is not delayed.
2. What the hand points at blinks (hover, target dot, drawn hand fading). Every missed camera frame cleared the hand in the scene,
   although the gestures already bridge a miss of up to `bridgeMs` (200 ms). Fix: the scene draws and aims with the frame the
   gestures saw (`getSeenFrame`), so a short miss keeps the last points.
3. The drawn hand flashes a wrong shape for a frame (also moves the pinch point, so the plug). The One Euro filter passed a
   one-frame shape jump through. Fix: the tracker holds a shape jump larger than `SHAPE_SPIKE` back one frame (the last shape moves
   with the wrist meanwhile); a real change goes in on the next frame. The gestures classify that frame on the camera's own points,
   so they do not wait for it.

## Rejected (same measurement)

| Option | Result | Why rejected |
| --- | --- | --- |
| One Euro minCutoff 0.7 / 0.5, beta 10 / 5 / 3 | fingertip 5.06..6.73 px, plug 2.97..3.8 px, dot up to 6 px | move lag 133..167 ms (+33..67), other numbers worse |
| Hold the shape jump only in the drawn frame (not in the tracker) | fingertip 4.98 px, plug 3.78 px | the filter had already taken the jump in; worse than fixing it at the filter input |
| Plug follows the fingers more softly (ขั้น 30, lerp 0.35 / 0.2) | plug -14 / -30 % | +33 / +122 ms to plug in |

## Not covered

- Calibration stability: not measured by this sweep.
- Hand lost longer than `bridgeMs` (200 ms): a held thing is let go, by design.
- All numbers come from synthetic hands with an assumed noise model, not from a camera.
