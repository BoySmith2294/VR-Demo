// JSDoc type definitions of the tracking contract. No runtime code.
// Usage: /** @typedef {import('../contract/types.js').HandOutput} HandOutput */
// Prose rules (coordinates, handedness, timestamps, states) live in docs/CONTRACT.md.

/** @typedef {import('./config.js').AppConfig} AppConfig */

// ───────────────────────── Primitives ─────────────────────────

/**
 * A 3D point. Space depends on the field:
 * - image landmarks: x,y normalized 0..1 of the UNMIRRORED frame, origin top-left, y down;
 *   z = depth relative to the wrist, same rough scale as x (NOT distance from camera).
 * - world landmarks: approximate meters, origin at the hand's geometric center.
 * @typedef {{x: number, y: number, z: number}} Point3
 */

/** @typedef {'Left' | 'Right'} Handedness  Subject's anatomical hand, after the rear-camera rule. */
/** @typedef {'TRACKED' | 'LOW_CONFIDENCE' | 'TEMPORARILY_LOST' | 'LOST'} HandState */
/** @typedef {'TRACKED' | 'LOW_CONFIDENCE'} ObservedState */
/**
 * BAD_TIMESTAMP = timestamp (or the previous one) is non-finite, OR not strictly increasing vs the previous
 * timestamp (duplicate or going back). See REJECT_REASONS in constants.js.
 * @typedef {'NON_FINITE' | 'WRONG_COUNT' | 'OUT_OF_RANGE' | 'IMPLAUSIBLE_JUMP' | 'BAD_TIMESTAMP'} RejectReason
 */
/** @typedef {'USER' | 'CAMERA_STOPPED' | 'FRAME_RESIZED' | 'CONFIG_CHANGED' | 'GRAPHICS_LOST'} ResetReason */
/** @typedef {'GPU' | 'CPU'} Delegate */

// ───────────────────────── Output (public API) ─────────────────────────

/**
 * Fields shared by every HandOutput variant.
 * @typedef {Object} HandOutputBase
 * @property {Handedness} handedness  Slot of this object; constant for TrackingFrame.left/right.
 * @property {number|null} trackId  Positive integer, never reused in a session. null = slot never had a track.
 * @property {number|null} lastSeenTimestamp  Frame timestampMs of the last ACCEPTED observation; null if never.
 * @property {number|null} ageMs  DATA age, not track age: (timestampMs of the CURRENT frame) - lastSeenTimestamp.
 *   0 when observed this frame; grows while TEMPORARILY_LOST; keeps growing in LOST if the slot had a track;
 *   null if the slot never had a track. Track lifetime is NOT exposed.
 */

/**
 * Hand observed in THIS frame (state TRACKED or LOW_CONFIDENCE).
 * @typedef {HandOutputBase & {
 *   state: ObservedState,
 *   isObserved: true,
 *   confidence: number,
 *   landmarks: Point3[],
 *   rawLandmarks: Point3[],
 *   worldLandmarks: Point3[] | null,
 *   gesture?: {name: string, score: number} | null,
 *   wrist: Point3,
 *   palmCenter: Point3,
 *   velocity: Point3,
 * }} HandOutputObserved
 * confidence: handedness Category.score of the matched detection, 0..1 (per HAND, never per landmark).
 * landmarks: 21 One-Euro-filtered image landmarks. rawLandmarks: 21 validated, unfiltered.
 * worldLandmarks: 21 model world landmarks (unfiltered in MVP) or null if the model gave none.
 * wrist = landmarks[0]; palmCenter = mean of PALM_LANDMARKS of `landmarks`.
 * velocity: of filtered palmCenter, normalized units per second.
 */

/**
 * Hand NOT observed in this frame but within recoveryTimeoutMs: last observed data is HELD
 * (no extrapolation). Must be drawn as held (faded/dashed), never as detected.
 * @typedef {HandOutputBase & {
 *   state: 'TEMPORARILY_LOST',
 *   isObserved: false,
 *   confidence: 0,
 *   landmarks: Point3[],
 *   rawLandmarks: Point3[],
 *   worldLandmarks: Point3[] | null,
 *   wrist: Point3,
 *   palmCenter: Point3,
 *   velocity: Point3,
 * }} HandOutputHeld
 * velocity = last observed velocity (stale; for display only).
 */

/**
 * No live track in this slot. Nothing to render: arrays are EMPTY, points are null.
 * trackId/lastSeenTimestamp keep the ended track's values (null if the slot never had one).
 * @typedef {HandOutputBase & {
 *   state: 'LOST',
 *   isObserved: false,
 *   confidence: 0,
 *   landmarks: [],
 *   rawLandmarks: [],
 *   worldLandmarks: null,
 *   wrist: null,
 *   palmCenter: null,
 *   velocity: null,
 * }} HandOutputLost
 */

/** @typedef {HandOutputObserved | HandOutputHeld | HandOutputLost} HandOutput  Discriminated by `state`. */

/**
 * One published result per completed inference. Immutable once published (deep-frozen in place by publish()).
 * @typedef {Object} TrackingFrame
 * @property {number} frameId  Identifies the inference tick; publish() does NOT require it to increase
 *   (main republishes the latest frame with the same frameId after tracker.reset).
 * @property {number} timestampMs  Same value that was passed to detectForVideo.
 * @property {number} frameWidth  Source frame size in px (video.videoWidth at tick).
 * @property {number} frameHeight
 * @property {HandOutput} left   Always present. left.handedness === 'Left'.
 * @property {HandOutput} right  Always present. right.handedness === 'Right'.
 * @property {PipelineMetrics} metrics
 */

/**
 * Measured values only. null = not enough samples yet (UI shows "—"), never a guess.
 * Rolling values use config.metrics.windowMs; counters are cumulative since last reset.
 * @typedef {Object} PipelineMetrics
 * @property {Delegate|null} delegate  Delegate actually in use.
 * @property {number|null} inferenceMs  Last detectForVideo duration.
 * @property {number|null} inferenceMsP50
 * @property {number|null} inferenceMsP95
 * @property {number|null} inferenceFps  Completed inferences per second.
 * @property {number|null} frameAgeMs  Publish time - frame time (see frameAgeSource).
 * @property {'capture'|'presentation'|'callback'|null} frameAgeSource  Which timestamp frameAgeMs is measured from.
 * @property {number|null} detectionRate  Fraction of inferences with >= 1 accepted hand.
 * @property {0|1|2} handsDetected  Accepted detections in this frame.
 * @property {number|null} jitterRawPx  RMS frame-to-frame landmark displacement (px) of raw landmarks while still.
 * @property {number|null} jitterFilteredPx  Same for filtered landmarks; raw vs filtered shows filter effect.
 * @property {number|null} filterOffsetPx  Mean |filtered - raw| (px) over observed frames; proxy for smoothing lag.
 * @property {number} framesSkippedBusy  Frames skipped because an inference was in flight.
 * @property {number} framesSkippedIdle  Frames skipped by idle throttling.
 * @property {number} relabels  Live track changed handedness slot (identity-switch proxy #1).
 * @property {number} trackRestarts  New trackId created in a slot (identity-break proxy #2).
 * @property {number} rejectedObservations  Detections dropped by validation.
 * @property {number} timestampCorrections  Non-increasing frame timestamps that were bumped.
 * @property {number} inferenceErrors  detect() calls that threw.
 */

/**
 * Reported by the renderer itself (UI/Three), not by the pipeline.
 * @typedef {Object} RenderMetrics
 * @property {number|null} renderFps
 * @property {number|null} renderMsP95
 */

// ───────────────────────── Internal pipeline data ─────────────────────────

/**
 * One scheduled inference.
 * @typedef {Object} FrameTick
 * @property {number} frameId  Increasing integer.
 * @property {number} timestampMs  performance.now() domain, STRICTLY increasing (see nextMonotonicTimestamp).
 * @property {number|null} sourceTimeMs  Best available frame time in performance.now() domain, for frameAgeMs.
 * @property {'capture'|'presentation'|'callback'} sourceTimeKind
 * @property {number} frameWidth
 * @property {number} frameHeight
 */

/**
 * One hand from MediaPipe after normalization + structural validation. MediaPipe-free shape.
 * @typedef {Object} Detection
 * @property {number} sourceIndex  Index in the MediaPipe arrays. DEBUG ONLY: never used for identity.
 * @property {Point3[]} landmarks  21 image landmarks (unmirrored, as reported).
 * @property {Point3[] | null} worldLandmarks  21 or null.
 * @property {Handedness | null} handedness  After invertReported rule; null if the label was missing/unknown.
 * @property {number} handednessScore  Category.score of the top handedness category, 0..1 (0 if missing).
 * @property {Point3} wrist  landmarks[0].
 * @property {Point3} palmCenter  computePalmCenter(landmarks).
 * @property {{name: string, score: number} | null} [gesture]  Top pose of MediaPipe's pretrained gesture classifier
 *   (None, Closed_Fist, Open_Palm, Pointing_Up, Thumb_Down, Thumb_Up, Victory, ILoveYou), score 0..1; null if none.
 */

/**
 * What the tracker needs to know about a live track, read-only, for association.
 * @typedef {Object} TrackSnapshot
 * @property {number} trackId
 * @property {Handedness} handedness  Current slot.
 * @property {HandState} state  Never 'LOST' (LOST tracks are not associated).
 * @property {Point3} palmCenter  Last observed, filtered.
 * @property {Point3} wrist  Last observed, filtered.
 * @property {Point3} velocity  Normalized units/s.
 * @property {number} lastSeenTimestamp
 */

/**
 * @typedef {Object} AssociationMatch
 * @property {number} trackId
 * @property {number} detectionIndex  Index into the detections array passed to associate().
 * @property {number} cost  In fh (aspect-corrected), lower is better.
 */

/**
 * @typedef {Object} AssociationResult
 * @property {AssociationMatch[]} matches  Each trackId and each detectionIndex at most once.
 * @property {number[]} unmatchedDetectionIndices
 * @property {number[]} unmatchedTrackIds
 * @property {boolean} ambiguous  Best and second-best assignment within ambiguityMarginFh (e.g. crossing).
 */

/**
 * @typedef {{ok: true} | {ok: false, reason: RejectReason, detail?: string}} ValidationResult
 */

/**
 * Input to the per-slot state transition (see CONTRACT.md §6).
 * @typedef {Object} StateInput
 * @property {boolean} observed  A detection was matched to this track AND passed temporal validation.
 * @property {number} confidence  Matched detection's handednessScore; ignored when !observed.
 * @property {boolean} ambiguous  AssociationResult.ambiguous.
 * @property {number|null} gapMs  frame.timestampMs - lastSeenTimestamp; null if no track.
 */

/**
 * @typedef {Object} StateTransition
 * @property {HandState} state
 * @property {boolean} newTrack  Allocate a new trackId (entry from LOST / no track).
 * @property {boolean} resetFilter  Reset this track's landmark filters before filtering this frame.
 */

/**
 * @typedef {Object} TrackEvent
 * @property {'CREATED'|'STATE_CHANGED'|'RELABELED'|'ENDED'|'REJECTED'} type
 * @property {number} trackId
 * @property {number} timestampMs
 * @property {HandState} [from]
 * @property {HandState} [to]
 * @property {Handedness} [slot]
 * @property {RejectReason | ResetReason} [reason]
 */

/**
 * @typedef {Object} TrackerResult
 * @property {HandOutput} left
 * @property {HandOutput} right
 * @property {TrackEvent[]} events  Everything that happened in this update, for metrics/debug.
 */

// ───────────────────────── Module interfaces ─────────────────────────
// Each owner exports a factory returning the interface below. Signatures are contract.

/**
 * @typedef {Object} CameraInfo
 * @property {string|null} deviceId
 * @property {string} label  May be '' before permission.
 * @property {'environment'|'user'|'unknown'} facingMode  From track.getSettings(); 'unknown' if not reported.
 * @property {boolean} verifiedRear  facingMode === 'environment'.
 * @property {number} width  Actual track settings, not the requested constraint.
 * @property {number} height
 * @property {number|null} frameRate
 */

/**
 * @typedef {Error & {code: 'NOT_SUPPORTED'|'INSECURE_CONTEXT'|'PERMISSION_DENIED'|'NOT_FOUND'|'NOT_REAR'|'IN_USE'|'UNKNOWN'}} CameraError
 */

/**
 * Options of createCameraEngine (v1.3). Two modes, decided by deviceId:
 * - deviceId null/absent = AUTO: facingMode {ideal: cfg.facingMode}; if cfg.requireVerifiedRear and the track is
 *   not verifiedRear -> CameraError NOT_REAR (carries `deviceId` of the camera it got, for an explicit retry).
 * - deviceId set = PICKED: the user chose this camera from listCameras(); opened with {deviceId: {exact}} and NOT
 *   required to be rear (USB webcam). Never set by code on the user's behalf except: preselect after NOT_REAR, or
 *   (v1.4) the one automatic reopen after NOT_REAR allowed by CameraNotRearError.facingMode / a remembered pick.
 *   v1.4: PICKED follows the rear-camera rule in everything (no mirroring, same labels, same mapping).
 * allowNonRear: DEV builds only (main passes import.meta.env.DEV && ...); production must never set it.
 * @typedef {Object} CameraEngineOptions
 * @property {string|null} [deviceId]
 * @property {boolean} [allowNonRear]
 * @property {{navigator: Navigator, isSecureContext: boolean}} [env]  Test injection.
 */

/**
 * listCameras(env?): Promise<CameraChoice[]>. Only entries with a non-empty deviceId (ids and labels appear after
 * camera permission). Never throws: unsupported / error -> [].
 * @typedef {Object} CameraChoice
 * @property {string} deviceId
 * @property {string} label  Browser label, or a generated Thai label if the browser gives none.
 */

/**
 * v1.4 facingMode (optional, same values as CameraInfo.facingMode minus 'environment'): lets main decide whether it
 * may reopen on its own after NOT_REAR (CONTRACT.md §7): remembered user pick, or facingMode === 'unknown'
 * (desktop webcam/USB) -> restart as PICKED once per start click. 'user' (phone front camera) or absent -> no
 * automatic reopen; preselect and wait for the user's click.
 * @typedef {CameraError & {code: 'NOT_REAR', deviceId: string|null, facingMode?: 'user'|'unknown'}} CameraNotRearError
 */

/**
 * Camera Engine (src/camera, owner Frontend).
 * Factory: createCameraEngine(video: HTMLVideoElement, cfg: AppConfig['camera'], options?: CameraEngineOptions): CameraEngine
 * Frames given to inference are NEVER mirrored, in both modes, and (v1.4) neither is any preview or scene.
 * Privacy (CONTRACT.md §1.1): in user mode the video is hidden but still decoded and fed to inference every frame;
 * frames are processed on this device only, never recorded (no MediaRecorder / storage) and never uploaded.
 * @typedef {Object} CameraEngine
 * @property {() => Promise<CameraInfo>} start  Call from a user gesture. Rejects with CameraError. Idempotent while running.
 * @property {() => void} stop  Stops EVERY MediaStreamTrack, clears video.srcObject. Idempotent. Camera light must go off.
 * @property {() => CameraInfo | null} getInfo
 * @property {(listener: (info: CameraInfo | null, reason: 'started'|'stopped'|'ended'|'resized') => void) => () => void} onChange  Returns unsubscribe.
 * @property {() => MediaStream | null} getStream  Live stream or null after stop. For tests/DEV verification
 *   (e.g. track.readyState === 'ended' after stop). Must NOT leave the device; never send frames anywhere.
 */

/**
 * Frame Scheduler (src/core/scheduler, owner Frontend).
 * Factory: createFrameScheduler(video: HTMLVideoElement, onFrame: (tick: FrameTick) => Promise<void>, cfg: AppConfig['scheduler']): FrameScheduler
 * Rules: requestVideoFrameCallback, fallback requestAnimationFrame; never more than ONE onFrame in flight;
 * a frame arriving while busy is skipped (counted), never queued; stops on document hidden.
 * @typedef {Object} FrameScheduler
 * @property {() => void} start
 * @property {() => void} stop
 * @property {() => boolean} isRunning
 * @property {(idle: boolean) => void} setIdle  Tracker reports "no hands"; scheduler throttles to idleIntervalMs.
 * @property {() => {framesSkippedBusy: number, framesSkippedIdle: number, timestampCorrections: number}} getStats
 * @property {() => 'requestVideoFrameCallback' | 'requestAnimationFrame'} getMode  Frame source actually in use (dashboard).
 */

/**
 * @typedef {Object} InferenceOutput
 * @property {number} timestampMs  Echo of the input timestamp.
 * @property {number} inferenceMs  Wall time of detectForVideo.
 * @property {Detection[]} detections  0..numHands, already normalized + structurally validated.
 * @property {RejectReason[]} rejected  Structural rejects in this frame.
 */

/**
 * Inference Engine (src/mediapipe, owner Frontend). The ONLY module that imports @mediapipe/tasks-vision.
 * Factory: createInferenceEngine(cfg: AppConfig['inference'] & {handedness: AppConfig['handedness'], validation: AppConfig['validation']}): Promise<InferenceEngine>
 *   = FilesetResolver.forVisionTasks(wasmBasePath) + HandLandmarker.createFromOptions(fileset,
 *     {baseOptions: {modelAssetPath, delegate}, runningMode: 'VIDEO', numHands, minHandDetectionConfidence,
 *      minHandPresenceConfidence, minTrackingConfidence}); on GPU failure and allowCpuFallback -> retry with 'CPU'.
 * detect() calls landmarker.detectForVideo(source, timestampMs) then normalizes the HandLandmarkerResult
 * (landmarks / worldLandmarks / handedness) into Detection[]. Async so a Worker variant can share the interface.
 * @typedef {Object} InferenceEngine
 * @property {Delegate} delegate  Delegate actually created.
 * @property {string|null} fallbackReason  null, or the GPU error message when it fell back to CPU (dashboard).
 * @property {{firstMs: number, secondMs: number} | null} warmUp  Duration of 2 warm-up detectForVideo calls on a blank
 *   canvas (timestamps 1 and 2, below every real frame timestamp), run before the camera starts. Measured, not estimated.
 * @property {(source: HTMLVideoElement | ImageBitmap | VideoFrame, timestampMs: number) => Promise<InferenceOutput>} detect
 * @property {(options: Partial<Pick<AppConfig['inference'], 'numHands'|'minHandDetectionConfidence'|'minHandPresenceConfidence'|'minTrackingConfidence'>>) => Promise<void>} setOptions
 * @property {(handedness: AppConfig['handedness'], validation: AppConfig['validation']) => void} setNormalizeConfig
 *   Normalization config (invertReported, validateLandmarks margins) applies from the next detect(). This is how
 *   handedness.invertReported stays adjustable at runtime without recreating the landmarker.
 * @property {() => void} close
 */

/**
 * Validation (src/core/validation, owner Data). Pure functions.
 * - validateLandmarks(landmarks: unknown, cfg: AppConfig['validation']): ValidationResult
 *     21 points, all finite, x/y within [-coordMargin, 1+coordMargin]. Used by normalization (structural).
 * - checkPlausibility(detection: Detection, track: TrackSnapshot, timestampMs: number, aspect: number, cfg: AppConfig['validation']): ValidationResult
 *     palm displacement (fh) <= minJumpAllowanceFh + maxPalmSpeedFh * gapSeconds. Used after association (temporal).
 * @typedef {Object} ValidationApi
 * @property {(landmarks: unknown, cfg: AppConfig['validation']) => ValidationResult} validateLandmarks
 * @property {(detection: Detection, track: TrackSnapshot, timestampMs: number, aspect: number, cfg: AppConfig['validation']) => ValidationResult} checkPlausibility
 */

/**
 * One Euro Filter (src/core/filter, owner Data).
 * Scalar: new OneEuroFilter(params: AppConfig['filter'])  (maxGapMs optional there, default DEFAULT_MAX_GAP_MS = 300)
 * @typedef {Object} OneEuroFilterLike
 * @property {(value: number, timestampMs: number) => number} filter  First sample passes through. dt<=0 or non-finite -> returns last output unchanged, state untouched.
 *   dt > maxGapMs -> restart from this sample (same as reset() + first sample). Never returns NaN once a finite value was seen.
 * @property {() => void} reset
 * @property {(params: Partial<AppConfig['filter']>) => void} setParams  Takes effect on next sample, no reset.
 */

/**
 * Landmark filter = 63 independent OneEuroFilters (21 landmarks x x/y/z).
 * Factory: createLandmarkFilter(params: AppConfig['filter']): LandmarkFilter
 * @typedef {Object} LandmarkFilter
 * @property {(points: Point3[], timestampMs: number) => Point3[]} apply  Returns NEW array of 21 points; input untouched.
 * @property {() => void} reset
 * @property {(params: Partial<AppConfig['filter']>) => void} setParams
 */

/**
 * Hand Association (src/core/association, owner Backend). Pure.
 * associate(tracks: ReadonlyArray<TrackSnapshot>, detections: ReadonlyArray<Detection>, timestampMs: number, aspect: number, cfg: AppConfig['association']): AssociationResult
 * Must evaluate all assignments (<= 2x2) and pick the min total cost; distances via aspectDistance().
 * @typedef {(tracks: ReadonlyArray<TrackSnapshot>, detections: ReadonlyArray<Detection>, timestampMs: number, aspect: number, cfg: AppConfig['association']) => AssociationResult} AssociateFn
 */

/**
 * Tracking State (src/core/tracking, owner Backend). Pure.
 * nextHandState(prev: HandState | null, input: StateInput, cfg: AppConfig['tracking']): StateTransition
 * prev null = slot has no track. Must follow the decision table in CONTRACT.md §6 and ALLOWED_TRANSITIONS.
 * @typedef {(prev: HandState | null, input: StateInput, cfg: AppConfig['tracking']) => StateTransition} NextHandStateFn
 */

/**
 * Hand Tracker = association + temporal validation + filter + state + recovery (src/core/tracking, owner Backend).
 * Factory: createHandTracker(cfg: AppConfig, deps: HandTrackerDeps): HandTracker
 *   = createHandTracker(cfg, { createLandmarkFilter, checkPlausibility }). Throws TypeError if a dep is missing.
 *   Deps are injected so the tracker never imports Data's filter/validation; the orchestrator (main) passes the real ones.
 * @typedef {Object} HandTracker
 * @property {(detections: ReadonlyArray<Detection>, tick: FrameTick) => TrackerResult} update  Called once per completed inference, in timestamp order.
 * @property {(reason: ResetReason, timestampMs: number) => TrackerResult} reset  All slots -> LOST, filters reset.
 * @property {(cfg: AppConfig) => void} setConfig  Filter/timeout changes apply next update without reset.
 */

/**
 * @typedef {Object} HandTrackerDeps
 * @property {(params: AppConfig['filter']) => LandmarkFilter} createLandmarkFilter  From src/core/filter.
 * @property {ValidationApi['checkPlausibility']} checkPlausibility  From src/core/validation.
 */

/**
 * Metrics Collector (src/core/metrics; written by Frontend in this round, ownership still for Dev Lead to confirm).
 * Factory: createMetricsCollector(cfg: AppConfig['metrics']): MetricsCollector
 * @typedef {Object} MetricsCollector
 * @property {(sample: {tick: FrameTick, inference: InferenceOutput | null, tracker: TrackerResult, schedulerStats: ReturnType<FrameScheduler['getStats']>, delegate: Delegate | null, publishTimeMs: number}) => PipelineMetrics} record
 * @property {() => void} reset  Clears rolling windows and counters (main calls it on a USER reset).
 * @property {(cfg: AppConfig['metrics']) => void} setConfig  windowMs/stillSpeedFh apply from the next record().
 */

/**
 * Output API (src/core/output, owner Backend). Implemented and used by main.js.
 *
 * Factory: createOutputApi(): OutputApi
 *
 * publish(frame):
 *   - validates the slot guarantee first (left.handedness 'Left', right.handedness 'Right', both
 *     present); a frame that breaks it throws TypeError and nothing is published;
 *   - deep-freezes the frame IN PLACE (frame, hands, point arrays, each point, metrics) and does not
 *     copy it, so the caller must not reuse or mutate that object afterwards;
 *   - stores it as getLatest(), then calls listeners synchronously in subscribe order;
 *   - a throwing listener does not stop the others: every listener still receives the frame, then
 *     the errors are rethrown (one error as is, several as an AggregateError);
 *   - publish() called from inside a listener throws Error (it would reorder frames), and the outer
 *     frame still reaches every listener;
 *   - does not require frameId to increase or differ; republishing the latest frame is allowed.
 *
 * CALLER RULE (§7.1): publish() may throw. The orchestrator must wrap it in try/catch so a bad
 * consumer cannot kill the processing loop or a reset; count the failure and report it (main.js
 * counts it and logs to console).
 *
 * subscribe(listener): returns an idempotent unsubscribe. No replay of past frames; use getLatest().
 *   Subscribing the same function twice still calls it once per frame. A listener added during
 *   dispatch starts from the next frame; one removed during dispatch is not called for this frame.
 *
 * getLatest(): the last successfully published frame, or null before the first publish.
 *
 * @typedef {Object} OutputApi
 * @property {(frame: TrackingFrame) => void} publish  Validates, deep-freezes in place, stores, notifies; may rethrow listener errors.
 * @property {(listener: (frame: TrackingFrame) => void) => () => void} subscribe  Returns idempotent unsubscribe.
 * @property {() => TrackingFrame | null} getLatest
 */

/**
 * @typedef {Object} ViewportMapping
 * @property {number} frameWidth
 * @property {number} frameHeight
 * @property {number} viewWidth  CSS px of the preview element.
 * @property {number} viewHeight
 * @property {'cover'|'contain'} fit  Must equal the <video> object-fit.
 * @property {false} previewMirrored  v1.4: always false. Every camera mode (AUTO, PICKED e.g. USB, DEV allowNonRear)
 *   follows the rear-camera rule: nothing is mirrored anywhere and adapters never flip x. Frame x = 0.3 lands on
 *   the left of the world/screen. Handedness labels are never swapped by camera mode (CONTRACT.md §4.1, §5).
 */

/**
 * Display-only depth of a virtual hand (v1.4, CONTRACT.md §4.3). Estimated from palmWidth (bigger in the image =
 * nearer) and smoothed; a single camera cannot measure real distance. Used to place the virtual hand and its aim
 * ray only. Never an input to the gesture engine, the tracker or pose decisions; landmark z likewise only shapes
 * the drawn fingers and is never used to pick a target.
 * @typedef {number} DisplayDepthEstimate
 */

/**
 * Three.js Adapter (src/adapters, owner Frontend). Consumes TrackingFrame only; no MediaPipe, no tracker internals.
 * Factory: createThreeAdapter(deps: {THREE: any, renderer: any, scene: any}): ThreeAdapter
 * @typedef {Object} ThreeAdapter
 * @property {(frame: TrackingFrame) => void} update  Draws observed solid, TEMPORARILY_LOST faded/dashed, LOST hidden.
 * @property {(mapping: ViewportMapping) => void} setViewport
 * @property {() => void} dispose  Disposes geometry/material it created.
 */

// ───────────────────────── Gesture layer (v1.3.1, CONTRACT.md §11) ─────────────────────────
// v1.3.1: synced to the M2 code (features/config/calibration by Data, engine by Backend) and Dev Lead's rulings.
// src/core/gesture: pure, no DOM, no MediaPipe, no clock. Reads TrackingFrame only.
// Owners: Data = features.js, calibration.js, config.js (thresholds + feature geometry).
//         Backend = engine.js (state machine), index.js (public entry + wiring).

/** @typedef {'pinch' | 'fist' | 'open_palm'} GesturePose  Instant pose of one frame; exclusive per hand. */
/** @typedef {GesturePose | 'none'} PoseResult  classifyPose output. */
/** @typedef {GesturePose | 'fist_hold'} GestureName  fist_hold = fist held continuously >= fistHoldMs. */

/**
 * One command edge. Frozen. v1 emits only 'start' and 'end' (no per-frame 'hold'); continuous state is
 * read from GestureEngine.getActive().
 * @typedef {Object} GestureEvent
 * @property {1} v
 * @property {GestureName} name
 * @property {Handedness} hand  TrackingFrame slot of the hand at this frame (anatomical, never mirrored).
 * @property {number} trackId  trackId of that slot; every 'start' has exactly one later 'end' with the same
 *   (name, hand, trackId), unless engine.reset() is called first.
 * @property {'start' | 'end'} phase
 * @property {number} atMs  = timestampMs of the TrackingFrame passed to update() that produced it.
 * @property {number} confidence  0..1. Copied from the 'start'; see CONTRACT.md §11.2 for its source.
 * @property {'observed'} source  Only TRACKED hands can start a gesture (v1.3.1); 'end' may come from any state.
 */

/**
 * Per-frame geometric features of one hand. Frozen. All lengths are aspect-corrected (aspectDistance, fh) and
 * every ratio is unitless; x,y only (z and worldLandmarks are never read).
 * Factory: computeHandFeatures(landmarks: ReadonlyArray<Point3>, opts: {aspect: number, refPalmWidth?: number}): HandFeatures
 *   aspect = frame.frameWidth / frame.frameHeight. landmarks = HandOutput.landmarks (21, filtered).
 * @typedef {Object} HandFeatures
 * @property {number} palmWidth  Hand-size divisor of THIS frame, fh. Data: max(|5-17|, PALM_LENGTH_TO_WIDTH * |0-9|)
 *   so an edge-on palm does not collapse it.
 * @property {number} pinchRatio  aspectDistance(lm[4], lm[8]) / palmWidth. NaN when the hand is degenerate
 *   (palmWidth <= MIN_PALM_WIDTH_FH); classifyPose then returns 'none'.
 * @property {readonly [boolean, boolean, boolean, boolean, boolean]} extended  Thumb, index, middle, ring, pinky.
 * @property {number} extendedCount  Number of true in `extended`, 0..5.
 * @property {readonly [number, number, number, number, number]} tipReach  |wrist - tip| / palmWidth for thumb, index,
 *   middle, ring, pinky (always 5 entries; all NaN when degenerate). classifyPose uses it for the fist score.
 * refPalmWidth: Data's features.js uses it INSTEAD of palmWidth as the pinchRatio divisor. Absolute fh sizes change
 *   with distance to the camera, so the engine and the calibrator MUST NOT pass it in v1 (tests only; Dev Lead ruling).
 */

/**
 * Thresholds and timing of the gesture layer. Frozen. Keys are contract; VALUES are owned by Data
 * (DEFAULT_GESTURE_CONFIG in src/core/gesture/config.js) and must be backed by a test.
 * Comparisons are strict (<) for ratios, >= for finger counts. Every pose has hysteresis through prevPose (v1.3.1, U13).
 * fistScore = tipReach[1] + FIST_RELATIVE_WEIGHT * (tipReach[1] - mean(tipReach[2..4])), FIST_RELATIVE_WEIGHT in features.js.
 * All keys are required, finite and >= 0; createGestureEngine/deriveConfig throw on a bad config.
 * @typedef {Object} GestureConfig
 * @property {number} pinchEnter  pinchRatio < this -> pinch (when prevPose !== 'pinch').
 * @property {number} pinchExit   pinch stays while pinchRatio < this (prevPose === 'pinch'). Must be > pinchEnter.
 * @property {number} fistScoreMax  fist = index..pinky all 4 curled AND fistScore < this (prevPose !== 'fist').
 * @property {number} fistExitScoreMax  prevPose === 'fist': stays fist while fistScore < this. Must be >= fistScoreMax.
 * @property {number} fistExitMinCurled  prevPose === 'fist': this many of index..pinky curled is enough. Integer 1..4.
 * @property {number} openExitMinExtended  prevPose === 'open_palm': this many of index..pinky extended is enough. Integer 1..4.
 * @property {number} confirmFrames  Consecutive observed frames, same slot + trackId, same pose, before 'start' (3).
 * @property {number} cooldownMs  After an 'end' of name N on a slot, N cannot start on that slot before end.atMs + cooldownMs (250).
 * @property {number} fistHoldMs  fist_hold starts when frame.timestampMs - fistStart.atMs >= this (500).
 * @property {number} calibrationMs  Open, still palm time the calibrator needs.
 * @property {number} calibrationMaxSpeed  Palm speed (palmWidths/s) above which a frame is not "still".
 * @property {number} calibrationMaxGapMs  Time credited between two valid calibration frames is capped at this.
 */

/**
 * classifyPose(features: HandFeatures, prevPose: PoseResult, cfg: GestureConfig): PoseResult
 * Pure, deterministic. prevPose = this function's result for the previous TRACKED frame of the same slot and
 * trackId ('none' for a new track; after LOW_CONFIDENCE frames = the active gesture, or 'none'). Fixed priority
 * (features.js); each pose has a looser "stay" test when prevPose is that pose:
 *   1. fist      enter: 4 curled AND fistScore < fistScoreMax
 *                stay:  >= fistExitMinCurled curled AND fistScore < fistExitScoreMax
 *                (checked first: in a fist the thumb tip lies next to the index, which looks like a pinch)
 *   2. pinch     enter: pinchRatio < pinchEnter      stay: pinchRatio < pinchExit
 *   3. open_palm enter: 4 of index..pinky extended    stay: >= openExitMinExtended extended (thumb never counted)
 *   4. none (pointing, half-closed, degenerate)
 * @typedef {(features: HandFeatures, prevPose: PoseResult, cfg: GestureConfig) => PoseResult} ClassifyPoseFn
 */

/**
 * Result of auto-calibration (open palm held still). Frozen. Ratios only: absolute fh sizes change with distance
 * from the camera, so palmWidth is informational and must not be used as a divisor for later frames.
 * v1.3.1: shape = Data's calibration.js (no v / hand / trackId / durationMs; both slots are pooled).
 * @typedef {Object} Calibration
 * @property {number} openPinchRatio  Median pinchRatio of usable open-hand frames; the per-user baseline for deriveConfig.
 * @property {number} palmWidth  Median HandFeatures.palmWidth, fh. Informational only.
 * @property {number} samples  Hand-frames used (> 0; a frame with two usable hands adds 2).
 */

/**
 * @typedef {Object} CalibrationStep
 * @property {'waiting' | 'collecting' | 'done'} phase  waiting = THIS frame was not usable (or no frame yet).
 * @property {number} progress  0..1 of durationMs collected. Never decreases: an unusable frame pauses it (also in
 *   'waiting'); only reset() sets it back to 0. 1 when done.
 * @property {Readonly<Calibration> | null} result  Non-null iff phase === 'done'.
 */

/**
 * Factory: createCalibrator(opts?: {durationMs?: number, maxSpeed?: number, maxGapMs?: number}): Calibrator
 *   Defaults = DEFAULT_GESTURE_CONFIG.calibrationMs (3000) / calibrationMaxSpeed / calibrationMaxGapMs. Each must be
 *   a finite number > 0, else RangeError.
 * push(frame): a hand is usable only if isObserved && state === 'TRACKED' (LOW_CONFIDENCE, held, LOST never count),
 *   21 landmarks, classifyPose(features, null) === 'open_palm' with DEFAULT thresholds, and palm speed
 *   <= maxSpeed palmWidths/s against the previous frame of the same slot (so the first usable frame of a slot only
 *   primes the speed check). Either slot counts. Time credited = min(ts - previous usable frame ts, maxGapMs) and
 *   only between two consecutive usable frames. Frames with a non-finite or non-increasing timestampMs are ignored
 *   (state unchanged; a republished reset frame is therefore skipped). After 'done' every push returns the same frozen
 *   step until reset(). Uses frame.timestampMs only (no clock).
 * @typedef {Object} Calibrator
 * @property {(frame: TrackingFrame) => CalibrationStep} push
 * @property {() => void} reset
 */

/**
 * deriveConfig(base: GestureConfig, calibration: CalibrationInput | null): GestureConfig  (src/core/gesture/config.js)
 * Pure. Validates base first (every key, pinchExit > pinchEnter, fistExitScoreMax >= fistScoreMax, finger counts
 * integer 1..4). null/undefined -> returns `base` itself. Otherwise a new frozen config whose pinchEnter/pinchExit are
 * derived from calibration.openPinchRatio, only ever tightened, inside CALIBRATION_LIMITS; pinchExit > pinchEnter
 * still holds; every other key (fist/open hysteresis included) is copied unchanged.
 * Invalid base or openPinchRatio -> RangeError/TypeError.
 * @typedef {(base: GestureConfig, calibration: CalibrationInput | null | undefined) => Readonly<GestureConfig>} DeriveConfigFn
 */

/** @typedef {Pick<Calibration, 'openPinchRatio'>} CalibrationInput  The only field deriveConfig / setCalibration read. */

/**
 * @typedef {Object} ActiveGesture
 * @property {GesturePose} name
 * @property {number} trackId
 * @property {number} sinceMs  atMs of its 'start'.
 * @property {number} confidence  Same as its 'start'.
 * @property {boolean} fistHold  true iff name === 'fist' and fist_hold has started.
 */

/**
 * Counters since create/reset. Frozen snapshot. v1.3.1 = both sets Backend ships: contract set (§11.3) + Dev Lead set.
 * @typedef {Object} GestureMetrics
 * @property {number} frames  Successful update() calls.
 * @property {Readonly<Record<GestureName, number>>} starts  'start' count per name.
 * @property {number} endsReleased  Ends because the pose was released on a TRACKED frame (same trackId). fist_hold+fist = 2.
 * @property {number} endsLost  Ends because the hand was not observed or the slot's trackId changed. fist_hold+fist = 2.
 * @property {number} cooldownBlocked  Confirm runs that completed inside cooldownMs (counted once per run).
 * @property {number} suppressedByCooldown  Alias of cooldownBlocked (Dev Lead name). Always equal.
 * @property {number} suppressedNotObserved  Slot-frames not observed that still carried landmarks (held). LOST is not counted.
 * @property {number} suppressedLowConfidence  Slot-frames observed but LOW_CONFIDENCE (not classified, nothing may start).
 * @property {number} eventsEmitted  All events returned by update() (start + end).
 * @property {number|null} lastConfirmDelayMs  start.atMs - timestampMs of the first frame of its confirm run; null before
 *   any start. Latency of a command = lastConfirmDelayMs + PipelineMetrics.frameAgeMs + scene time (CONTRACT §11.6).
 */

/**
 * @typedef {Object} GestureEngineDeps
 * @property {ComputeHandFeaturesFn} [computeHandFeatures]  Default: Data's features.js.
 * @property {ClassifyPoseFn} [classifyPose]  Default: Data's features.js.
 */

/**
 * Gesture Engine (src/core/gesture/engine.js, owner Backend). Pure state machine over TrackingFrame.
 * Factory: createGestureEngine(cfg: GestureConfig, deps?: GestureEngineDeps): GestureEngine
 * Rules (CONTRACT.md §11.3): observed only; ratios only; latch + cooldown + confirmFrames; keyed by slot+trackId,
 * 'end' in the same update when the hand is not observed or the trackId changes; never reads z / worldLandmarks.
 * v1.3.1 rule 1b: only state === 'TRACKED' is classified, confirms and starts. LOW_CONFIDENCE (observed) cuts the
 * confirm run and FREEZES an active gesture (no end, no change, no fist_hold start); a trackId change still ends.
 * Order inside one update(): Left then Right; per slot all 'end' before any 'start'; fist_hold 'end' before fist 'end'.
 * update() is atomic: if it throws, engine state and metrics are unchanged. createGestureEngine throws on a bad cfg.
 * @typedef {Object} GestureEngine
 * @property {(frame: TrackingFrame) => ReadonlyArray<GestureEvent>} update  Frozen array (may be empty).
 *   frame.timestampMs must be >= the previous one (equal is allowed: republished reset frame); smaller -> RangeError.
 * @property {() => Readonly<{Left: ActiveGesture | null, Right: ActiveGesture | null}>} getActive  Frozen.
 * @property {(calibration: CalibrationInput | null) => void} setCalibration  cfg := deriveConfig(createCfg, calibration),
 *   from the next update(); active gestures are kept; throws on a bad calibration and keeps the previous cfg.
 * @property {() => void} reset  Clears active gestures, confirm runs, cooldowns, metrics. Emits NO events.
 * @property {() => GestureMetrics} getMetrics
 */

/**
 * computeHandFeatures signature (see HandFeatures).
 * @typedef {(landmarks: ReadonlyArray<Point3>, opts: {aspect: number, refPalmWidth?: number}) => HandFeatures} ComputeHandFeaturesFn
 */

export {};
