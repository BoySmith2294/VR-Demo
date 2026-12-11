# Tracking Contract (ขั้น 1, ปรับขั้น 8 M1)

ผู้เขียน: Architect · วันที่: 2026-12-12 · สถานะ: v1.4 (ขั้น 9 โลก VR + มือเสมือน, กล้อง PICKED = กติกากล้องหลัง; tracking และชั้นท่าทาง §11 ไม่เปลี่ยน) จุดที่ยังไม่ยืนยันอยู่ §10

v1.4 (ขั้น 9, คำสั่งผู้ใช้ข้อความ 434, Dev Lead ล็อก 4 ข้อ): กล้อง PICKED ใช้กติกากล้องหลังทุกอย่าง **ไม่มี preview กระจกอีก** (`ViewportMapping.previewMirrored` เป็น `false` เสมอ, ตัดตารางกระจกตามชนิดกล้อง, §4.1, §5) · โหมดผู้ใช้เป็นโลก VR: ไม่แสดงภาพกล้อง (ยังป้อน MediaPipe) ภาพกล้องมีเฉพาะ `?debug=1`, มือเสมือนสร้างจาก 21 landmark, ความลึกประมาณจาก palmWidth และ z ใช้วาดเท่านั้น (§4.3) · §11.7 คำสั่งทำงานกับวัตถุ 3D ผ่าน ray จากมือเสมือน มือไม่ observed จางหายและไม่เล็ง · privacy เขียนชัดใน §1.1 · AUTO ที่ได้กล้องไม่ใช่กล้องหลัง เปิดต่อเองได้เฉพาะกรณีใน §7 · U10 เปลี่ยนเป็นทิศการหันกล้อง · tracking/gesture/config ไม่เปลี่ยน key หรือค่า
v1.3.1 (ขั้น 8 หลัง M2, Dev Lead ตัดสินข้อแย้ง 6 ข้อ): ท่า **start ได้เฉพาะ `TRACKED`** · LOW_CONFIDENCE ไม่ classify ไม่ยืนยัน ไม่เปลี่ยนท่า แต่ไม่ `end` ท่าที่ active (กติกา 1b) · `fistIndexReachMax` → `fistScoreMax` · hysteresis ของ fist/open_palm: `fistExitScoreMax`, `fistExitMinCurled`, `openExitMinExtended` (ปิด U13 ระดับ classifier) · `HandFeatures.tipReach` เป็น 5 ตัว · `Calibration` = shape ของ `calibration.js` (`{openPinchRatio, palmWidth, samples}`) และคาลิเบรตรับเฉพาะ `TRACKED` · `getMetrics` มีทั้งชุดสัญญาและชุด Dev Lead · ยืนยัน `confidence` (U12), ไม่ส่ง `refPalmWidth`, มือหลุด 1 เฟรม = `end`, วิธีวัด latency · เพิ่ม §11.7 กติกาฉาก v1
v1.3 (ขั้น 8 M1, Dev Lead ล็อก, D1 ยังไม่ตอบ ⇒ v1 = AR ผ่านกล้อง ไม่ใช่ WebXR): เพิ่มชั้นท่าทาง `src/core/gesture` (§11: `GestureEvent`, features, calibration, engine, กติกา 5 ข้อ) · กล้องมี 2 โหมด AUTO (กล้องหลังที่ยืนยันแล้ว) / PICKED (ผู้ใช้เลือก deviceId เช่นกล้อง USB ไม่บังคับกล้องหลัง) และ preview กระจกเฉพาะ PICKED ที่ไม่ใช่กล้องหลัง (§4.1, §7) · U10–U13 ใน §10
v1.2 (ขั้น 7, Dev Lead ตัดสิน): `src/core/output` มีจริงแล้วและ main ใช้ตัวจริง (เลิกใช้ตัวสำรอง) · พฤติกรรม output ที่ตัดสินแล้ว 5 ข้อ + ข้อกำหนดของผู้เรียก (§7.1) · `resolveConfig` โยน RangeError เมื่อ `filter.maxGapMs ≤ 0` · อ้าง T11 แทน D-1 · เจ้าของ orchestrator/metrics/output สรุปใน U9
v1.1 (ขั้น 5, Dev Lead ตัดสิน): wasmBasePath `/wasm` · `createHandTracker(cfg, deps)` · BAD_TIMESTAMP รวม ts ซ้ำ/ย้อน · `filter.maxGapMs` · นิยาม `ageMs` · handedness รอ T11 · ยกสมาชิกที่ Frontend เพิ่มเข้าสัญญา (§7)
โค้ดคู่กัน: `src/core/contract/` (ค่าคงที่, `DEFAULT_CONFIG`, JSDoc types, helper pure)
อ้างอิง API: `@mediapipe/tasks-vision` **1.3.0** (`vision.d.ts` ในแพ็กเกจ ตรวจเมื่อ 2026-12-11) · ANALYSIS.md · FRONTEND-PLAN-THREEJS.md

กติกาแก้สัญญา: เปลี่ยน **key / shape / ความหมาย** ต้องแก้ไฟล์นี้ + `src/core/contract/` ใน change เดียวกัน และแจ้ง Architect. เปลี่ยน **ค่า** ใน `DEFAULT_CONFIG` เจ้าของ section ทำได้เองหลังวัดผล

---

## 1. Pipeline และขอบเขต

```
Camera ─video─▶ Scheduler ─FrameTick─▶ Inference(detectForVideo + normalize) ─Detection[]─▶
HandTracker[ associate → checkPlausibility → LandmarkFilter → nextHandState ] ─TrackerResult─▶
MetricsCollector ─▶ Output.publish(TrackingFrame) ─▶ ThreeAdapter / Canvas2D / Dashboard
                                                  └─▶ GestureEngine.update ─GestureEvent[]─▶ ฉาก (v1.3, §11)
v1.4: ThreeAdapter = โลก VR + มือเสมือน (§4.3) · ภาพกล้องไม่ขึ้นจอในโหมดผู้ใช้ แต่ยังเข้า Inference ทุกเฟรมเหมือนเดิม
```

### 1.1 ความเป็นส่วนตัวของภาพกล้อง (v1.4, เขียนชัดตามที่ Dev Lead ล็อก)

| ข้อ | กติกา | ตรวจยังไง |
|---|---|---|
| P1 | ภาพกล้อง**ถูกประมวลผลในเครื่องทุกเฟรมเหมือนเดิม** แม้โหมดผู้ใช้จะไม่แสดงภาพ: การซ่อนภาพไม่ใช่การปิดกล้อง ไฟกล้องยังติดตลอดที่ติดตามมือ | DOM: `<video>` มองไม่เห็นแต่ `metrics.inferenceFps > 0` |
| P2 | ภาพ**ไม่ถูกบันทึก** (ไม่มี `MediaRecorder`, ไม่เขียนภาพลง `localStorage`/IndexedDB/ไฟล์) และ**ไม่ถูกอัปโหลด** (ไม่มี request ออกนอก origin; CSP production คงเดิม) สิ่งเดียวที่เก็บคือ `deviceId` ที่ผู้ใช้เลือก (§7) | ค้นโค้ดหา API บันทึก + log network ตอนรัน production: 0 request นอก origin |
| P3 | ข้อมูลที่ออกจากชั้น inference มีแค่ landmark/ป้ายมือ (`Detection`) ไม่มี pixel · ภาพกล้องย่อมุมจอมีเฉพาะ `?debug=1` และไม่ถูกจับภาพเก็บ | `TrackingFrame` ไม่มี field ภาพ (§2) |
| P4 | หยุด = ปิดทุก track (`CameraEngine.stop`) ไฟกล้องต้องดับ เหมือน v1.2 | test ที่มีอยู่ของ camera |

ข้อความที่ผู้ใช้เห็นต้องไม่ทำให้เข้าใจว่า "ไม่เห็นภาพ = กล้องไม่ทำงาน" (ถ้อยคำสุดท้ายรอ B2 ของ Security)

| ขอบเขต (boundary) | กติกา |
|---|---|
| MediaPipe | **มีแค่ `src/mediapipe` ที่ import `@mediapipe/tasks-vision`** ข้างล่างจากนั้นเห็นแค่ `Detection` |
| Validation ข้อมูลภายนอก | ตรวจ 2 จุดเท่านั้น: โครงสร้าง (ใน normalize) และความต่อเนื่องเวลา (หลัง associate) โมดูลถัดไปเชื่อ type ได้ |
| Config จาก UI | ผ่าน `resolveConfig()` เท่านั้น (key แปลก / type ผิด = throw) |
| Consumer | เห็นแค่ `TrackingFrame` ห้ามอ่าน state ภายใน tracker |
| ตัวต่อสาย (orchestrator) | `src/main.js` หรือ `src/core/pipeline.js`: เรียกตามลำดับข้างบน ต่อ 1 inference ที่เสร็จ = 1 `TrackingFrame` |

## 2. HandOutput

Discriminated union ด้วย `state`. ช่อง `left`/`right` ของ `TrackingFrame` **มีอยู่เสมอ** (ไม่เป็น null)

| field | TRACKED / LOW_CONFIDENCE (observed) | TEMPORARILY_LOST (held) | LOST |
|---|---|---|---|
| `trackId` | int > 0 | int > 0 (ตัวเดิม) | id ของ track ที่จบ หรือ `null` ถ้าช่องนี้ไม่เคยมี |
| `handedness` | `'Left'\|'Right'` = ช่องที่อยู่ | เหมือนกัน | เหมือนกัน |
| `state` | `TRACKED` / `LOW_CONFIDENCE` | `TEMPORARILY_LOST` | `LOST` |
| `isObserved` | `true` | `false` | `false` |
| `confidence` | 0..1 (ดู §2.1) | `0` | `0` |
| `landmarks` | 21 จุด กรอง One Euro แล้ว | 21 จุด **ค่าล่าสุดที่เห็น ค้างไว้ ไม่ทำนาย** | `[]` |
| `rawLandmarks` | 21 จุด ผ่าน validation ยังไม่กรอง | ค่าล่าสุด | `[]` |
| `worldLandmarks` | 21 จุด (ไม่กรองใน MVP) หรือ `null` | ค่าล่าสุด | `null` |
| `wrist` | `landmarks[0]` | ค่าล่าสุด | `null` |
| `palmCenter` | ค่าเฉลี่ย landmark 0,5,9,13,17 ของ `landmarks` | ค่าล่าสุด | `null` |
| `velocity` | ของ `palmCenter` (กรองแล้ว) หน่วย normalized/วินาที | ค่าล่าสุด (เก่า) | `null` |
| `lastSeenTimestamp` | = `frame.timestampMs` | เวลาที่เห็นครั้งล่าสุด | ของ track ที่จบ หรือ `null` |
| `ageMs` | `0` | `ts ของเฟรมปัจจุบัน − lastSeenTimestamp` | เหมือนกัน (ยังนับต่อจาก track ที่จบ) หรือ `null` ถ้าช่องไม่เคยมี track |

**`ageMs` = อายุของข้อมูล ไม่ใช่อายุของ track** (Dev Lead ตัดสิน ขั้น 5): วัดจาก `lastSeenTimestamp` ถึง `timestampMs` ของเฟรมที่กำลัง publish บอกว่า landmark ที่เห็นอยู่เก่าแค่ไหน observed = `0`, held โตขึ้นจนถึง `recoveryTimeoutMs` อายุ track (ตั้งแต่สร้าง id) **ไม่อยู่ในสัญญา** ถ้าต้องการให้เพิ่ม field ใหม่ ห้ามเปลี่ยนความหมาย `ageMs`

Invariants (ตรวจได้ด้วย `checkHandOutput(hand, slot)`):
1. `isObserved === (state ∈ {TRACKED, LOW_CONFIDENCE})`
2. ไม่ observed ⇒ `confidence === 0`
3. LOST ⇒ array ว่าง, จุดทั้งหมดเป็น `null` (วาดผิดก็ไม่มีอะไรขึ้นจอ)
4. ไม่ LOST ⇒ 21 จุด ค่า finite ทุกตัว, `wrist === landmarks[0]` (ค่าเท่ากัน)
5. `trackId` ไม่ถูกใช้ซ้ำในหนึ่ง session; ออกจาก LOST = id ใหม่เสมอ; กลับจาก TEMPORARILY_LOST = id เดิม
6. ห้ามได้ identity จาก index ของ array MediaPipe (`Detection.sourceIndex` ใช้ debug เท่านั้น)
7. ข้อมูลที่ held ต้องวาดแบบ held (จาง/เส้นประ) ห้ามดูเหมือนตรวจเจอ

### 2.1 `confidence` คืออะไร
- Web API ให้ score ต่อมือแค่ตัวเดียว: `handedness[i][0].score` (ความมั่นใจว่ามือซ้าย/ขวา) ไม่มี presence score ต่อมือใน `HandLandmarkerResult`
- สัญญานี้ใช้ค่านั้นเป็น `confidence` **ต่อมือ** และเรียกตรงๆ ว่าเป็น proxy: ต่ำตอนมือตะแคง มือไขว้ หรือแยกซ้ายขวาไม่ออก ซึ่งเป็นช่วงที่ identity เสี่ยงจริง
- **ห้าม**กระจายเป็นความมั่นใจรายจุด ไม่มี field ความมั่นใจรายจุดในสัญญา
- `NormalizedLandmark.visibility` / `presence` มีใน type แต่เอกสารไม่ได้รับรองว่าโมเดลมือกรอกค่า: ไม่ใช้

### 2.2 ทำไม output เป็น object ใหม่ทุกเฟรม
`publish()` freeze frame **ที่ส่งเข้ามาเลย ไม่ copy** (ลึกลงถึงมือ, array จุด, ทุกจุด, metrics) consumer เก็บอ้างอิงข้ามเฟรมได้ปลอดภัย ประมาณ 130 object เล็กต่อเฟรม การ reuse buffer (FRONTEND-PLAN ข้อ 8) ทำใน adapter เอง (Float32Array ของ Three) ไม่ทำในสัญญา ถ้าวัดแล้ว GC เป็นคอขวดจริงค่อยเปิดเรื่องใหม่

ผลที่ตามมาซึ่งเป็นข้อกำหนดของผู้เรียก (รายละเอียด §7.1):
- หลัง `publish(frame)` ห้ามแก้ `frame` หรือใช้ object เดิมซ้ำในเฟรมถัดไป (มันถูก freeze แล้ว) ต้องสร้าง object ใหม่ทุกครั้ง
- `publish()` อาจโยน error ออกมา (listener พัง) ผู้เรียกต้อง `try/catch` เอง

## 3. TrackingFrame และ metrics

```js
TrackingFrame = { frameId, timestampMs, frameWidth, frameHeight, left: HandOutput, right: HandOutput, metrics: PipelineMetrics }
```
- 1 frame ต่อ 1 inference ที่เสร็จ เฟรมที่ scheduler ข้ามไม่มี TrackingFrame และไม่มีการเปลี่ยน state
- ข้อยกเว้นเดียว: `tracker.reset()` แล้ว main publish ซ้ำเฟรมล่าสุดด้วย `frameId` **เดิม** เพื่อบอก consumer ว่ามือเป็น LOST ⇒ `publish()` ไม่บังคับให้ `frameId` เพิ่มขึ้นหรือต่างจากเดิม (§7.1)
- `left.handedness === 'Left'`, `right.handedness === 'Right'` เสมอ

`PipelineMetrics`: วัดจริงเท่านั้น **`null` = ข้อมูลยังไม่พอ** (UI แสดง "—") ห้ามเติมค่าประมาณ

| metric | นิยาม |
|---|---|
| `delegate` | delegate ที่สร้างได้จริง `GPU`/`CPU` |
| `inferenceMs`, `P50`, `P95` | เวลา `detectForVideo` (wall time), rolling `metrics.windowMs` |
| `inferenceFps` | inference ที่เสร็จต่อวินาที |
| `frameAgeMs` + `frameAgeSource` | เวลา publish − เวลาเฟรม; บอกว่าวัดจาก `capture` / `presentation` / `callback` (ค่าแรกที่เบราว์เซอร์มี) |
| `detectionRate` | สัดส่วน inference ที่มีมือผ่าน validation ≥ 1 |
| `handsDetected` | จำนวนมือที่รับในเฟรมนี้ |
| `jitterRawPx` / `jitterFilteredPx` | RMS การขยับเฟรมต่อเฟรมของ 21 จุด (px) วัดเฉพาะตอนความเร็วฝ่ามือดิบ < `stillSpeedFh` เทียบ 2 ค่าเพื่อดูผลของ filter |
| `filterOffsetPx` | ค่าเฉลี่ย \|filtered − raw\| (px) ตอน observed = ตัวแทน lag จากการกรอง |
| `framesSkippedBusy` / `framesSkippedIdle` | เฟรมที่ข้ามเพราะ inference ค้าง / เพราะ throttle ตอนไม่มีมือ |
| `relabels` | track ที่ยังมีชีวิตย้ายช่องซ้าย↔ขวา (proxy ของ ID switch #1) |
| `trackRestarts` | สร้าง trackId ใหม่ (proxy #2: มือเดิมได้ id ใหม่หลังหายนาน) |
| `rejectedObservations`, `timestampCorrections`, `inferenceErrors` | ตัวนับสะสม |

ID switch "จริง" ต้องมี ground truth: QA นับจากวิดีโอทดสอบด้วยตา ตัวเลขบนจอเป็น proxy และต้องเขียนว่า proxy
`RenderMetrics { renderFps, renderMsP95 }` ฝั่ง renderer วัดเอง ไม่อยู่ใน TrackingFrame

## 4. Coordinate และเวลา

### 4.1 พิกัด
| ข้อมูล | ระบบพิกัด |
|---|---|
| `landmarks`, `rawLandmarks`, `wrist`, `palmCenter` | x, y normalized 0..1 ของ**เฟรมที่ไม่ mirror** (ตรงกับที่ส่งเข้า `detectForVideo`), origin มุมซ้ายบน, y ชี้ลง. ค่าอาจเกิน 0..1 เล็กน้อยเมื่อจุดอยู่นอกภาพ (รับได้ถึง `validation.coordMargin`) |
| z ของ landmark | ความลึกเทียบกับข้อมือ (ข้อมือ ≈ 0) ค่าน้อย = ใกล้กล้อง ขนาดประมาณสเกลเดียวกับ x. **ไม่ใช่ระยะจากกล้อง** · v1.4: ใช้ได้แค่วาดรูปทรงมือเสมือน (§4.3) ห้ามใช้ตัดสินท่าหรือเลือกเป้า |
| `worldLandmarks` | เมตรโดยประมาณ origin ที่จุดกลางเรขาคณิตของมือ ใช้ดูรูปทรงมือ **ไม่ใช่ตำแหน่งในห้อง** |
| `velocity` | normalized units / วินาที (x,y,z) |
| ระยะทาง (association, validation, metrics) | **fh = frame heights**: `aspectDistance(a, b, frameWidth/frameHeight)` คูณ dx ด้วย aspect ให้ 1 หน่วยยาวเท่ากันทุกแกน ไม่ใช้ z |
| px ใน metrics | ระยะ fh × `frameHeight` |

ที่มา: z/world ตามเอกสาร MediaPipe Hand Landmarker guide ส่วน `vision.d.ts` ไม่ได้อธิบาย (ดู §10)

- **ไม่มี mirror ที่ไหนเลย (v1.4, Dev Lead ล็อก)**: ทุกโหมดกล้อง (AUTO, PICKED เช่น USB, DEV `allowNonRear`) ใช้กติกาเดียวกับกล้องหลัง: ภาพเข้า inference ไม่ mirror, Output/`GestureEvent` ไม่ mirror, ภาพ debug และฉากไม่ mirror · `ViewportMapping.previewMirrored` เป็น `false` เสมอ (ชนิดเป็น literal `false`) · ตาราง preview กระจกตามชนิดกล้องของ v1.3 **ยกเลิก** · ฉากห้ามพลิก `x → 1 − x` และห้ามสลับป้าย `handedness`/`GestureEvent.hand`
  - ผลที่ตรวจได้: จุดเฟรม `x = 0.3` อยู่ฝั่งซ้ายของโลก/จอ ทุกโหมดกล้อง
  - ผลต่อผู้ใช้: ภาพตรงทิศเมื่อกล้องหันไปทางเดียวกับที่ผู้ใช้มอง (U10) ถ้าหันกล้องเข้าหาตัว มือเสมือนจะขยับกลับทิศ ซ้าย/ขวา
- หมุนจอ / เปลี่ยนกล้อง: `frameWidth/frameHeight` เปลี่ยน ⇒ `tracker.reset('FRAME_RESIZED')` (ถ้า `tracking.resetOnFrameResize`) เพราะพิกัดเดิมใช้ต่อไม่ได้
- แมปลงจอ (`object-fit: cover`): `s = max(vw/fw, vh/fh)`, `px = (vw − fw·s)/2 + x·fw·s`, `py = (vh − fh·s)/2 + y·fh·s`; Three.js กลับแกน y (y ขึ้น) ที่ adapter

### 4.2 Timestamp
1. นาฬิกาเดียว: `performance.now()` domain หน่วย ms (`requestVideoFrameCallback` ให้ค่าใน domain เดียวกัน)
2. ค่าที่ส่ง `detectForVideo(video, timestampMs)` ต้อง**เพิ่มขึ้นเสมอ (strict)**: ผ่าน `nextMonotonicTimestamp(prev, candidate)` เท่านั้น (ไม่ finite ⇒ ทิ้งเฟรม; ไม่เพิ่ม ⇒ `prev + 1`, นับ `timestampCorrections`)
   - ฝั่ง validation: `REJECT_REASONS.BAD_TIMESTAMP` = timestamp (หรือค่าก่อนหน้า) ไม่ finite **หรือไม่เพิ่มขึ้นแบบ strict** เทียบค่าก่อนหน้า (ซ้ำ / ย้อน) ตรงกับ `src/core/validation`
3. ใช้ค่าเดียวกันทั้งสาย: `FrameTick.timestampMs` = `TrackingFrame.timestampMs` = `lastSeenTimestamp` = เวลาที่ filter ใช้คำนวณ dt
4. state machine ใช้เวลาเฟรม ไม่ใช้นาฬิกาตอนประมวลผล; แท็บถูกซ่อนนานแล้วกลับมา ⇒ gap > timeout ⇒ LOST เอง
   - One Euro: gap ระหว่างตัวอย่าง `> filter.maxGapMs` (300) ⇒ filter เริ่มใหม่จากตัวอย่างนี้ ไม่ลากค่าเก่าข้าม gap; `dt ≤ 0` ⇒ คืนค่าเดิม ไม่แตะ state
5. Landmarker ตัวเดิมใช้ต่อข้าม stop/start กล้องได้ เพราะเวลายังเพิ่มต่อเนื่อง

### 4.3 การแสดงผลโลก VR และมือเสมือน (v1.4, เจ้าของ Frontend)

ทั้งหมดนี้เป็น**ฝั่งแสดงผล** อ่าน `TrackingFrame` เท่านั้น ไม่มีอะไรไหลกลับเข้า tracker/gesture engine (engine เป็น pure อ่านแค่ `TrackingFrame` จึงกันไว้ด้วยโครงสร้างแล้ว)

| เรื่อง | กติกา |
|---|---|
| โหมดผู้ใช้ | เห็นเฉพาะโลก VR (Three.js สร้างด้วยโค้ด ไม่โหลด texture/โมเดล/ฟอนต์จากเน็ต) · `<video>` ไม่แสดง แต่ต้องยัง decode เฟรมและป้อน inference (ห้ามใช้ `display:none` ถ้าทำให้ `requestVideoFrameCallback` หยุด; ตรวจด้วย `inferenceFps > 0`) |
| `?debug=1` | ภาพกล้องย่อได้ ไม่ mirror (§4.1) |
| มือเสมือน | สร้างจาก `landmarks` 21 จุดของมือที่ `hasLandmarks` (ข้อต่อ + ท่อนิ้ว + ฝ่ามือ) ใช้ geometry/instance เดิม อัปเดตตำแหน่ง ไม่สร้างใหม่ทุกเฟรม · ออกแบบเอง ห้ามใช้ asset/โมเดล/โลโก้ของผู้ผลิตอื่น |
| แกน x, y | ภาพ normalized ไม่ mirror → โลก: x ไปขวา (ไม่พลิก), y กลับเป็นขึ้น · ใช้แบบเดียวกันทุกกล้อง |
| ความลึกของมือ (ระยะจากกล้องเสมือน) | **ค่าประมาณเพื่อแสดงผลเท่านั้น**: คำนวณจาก `palmWidth` (มือใหญ่ในภาพ = ใกล้) และกรองให้นิ่ง ต้องติดป้ายในโค้ดว่าเป็นค่าประมาณ · กล้องตัวเดียววัดระยะจริงไม่ได้ |
| z ราย landmark | ใช้ดัดรูปทรงนิ้วได้ ห้ามใช้ตัดสินท่า (กฎ 5, §11.3) และห้ามใช้เลือกเป้า |
| สถานะมือ | `TRACKED`/`LOW_CONFIDENCE` = แสดง (LOW_CONFIDENCE ทำให้ดูอ่อนลงได้) · `TEMPORARILY_LOST` = ค่อยๆ จางหาย ไม่ค้างกลางอากาศ และ**ไม่เล็ง** · `LOST` = ซ่อน |
| feedback บนมือ | ปลายโป้ง/ชี้เรืองตามระยะหยิก และสีมือตาม `getActive()` เป็นการแสดงผลล้วน ห้ามออกคำสั่งจากค่าเหล่านี้ (§11.7) |

## 5. Handedness กับกล้องหลัง

- ช่อง `left`/`right` = มือจริงของเจ้าของมือ (anatomical) **ไม่ใช่**ฝั่งของภาพ
- ข้อเท็จจริงที่ขัดกัน:
  - `vision.d.ts` 1.3.0: *"Left and Right handedness correspond to the subject's hands, not the viewer. Passing a horizontally mirrored image will invert these outputs."* ⇒ ภาพไม่ mirror (เราส่งแบบนี้) ป้ายควรถูกโดยไม่ต้องสลับ
  - เอกสาร MediaPipe Hands รุ่นเก่า + ANALYSIS.md: โมเดลถือว่าภาพ mirror ⇒ ต้องสลับ
- **ตัดสิน (ยืนยันซ้ำ ขั้น 5)**: คง `handedness.invertReported = false` ตาม `vision.d.ts` ของ tasks-vision **1.3.0** ที่ pin ไว้
  - **ยังไม่ยืนยันบนกล้องหลังจริง** ต้องผ่าน test T11 บนมือถือ = `docs/qa/PHONE-TEST-MATRIX.md` แถว **T11** ("ป้ายซ้าย/ขวา กับกล้องหลัง"; ในเมทริกซ์ไม่มีแถวชื่อ D-1 จึงอ้าง T11 ตรงๆ)
  - ผลเบื้องต้นบนเดสก์ท็อปของ Frontend ยังใช้แทน T11 ไม่ได้
  - ถ้า T11 ได้ป้ายกลับข้าง: แก้ค่าเดียว `invertReported = true` ผ่าน config (`resolveConfig`) และตอนรันเปลี่ยนได้ด้วย `inference.setNormalizeConfig(cfg.handedness, cfg.validation)` ไม่ต้องสร้าง landmarker ใหม่ ไม่ต้องแก้โค้ดโมดูลอื่น
- ใช้ที่ไหน: **normalize** ใน `src/mediapipe` เท่านั้น (`Detection.handedness` เป็นค่าที่แก้แล้ว) โมดูลอื่นห้ามสลับซ้ำ
- **Test T11 ทำบนโน้ตบุ๊กได้บางส่วน**: กล้องหน้า getUserMedia ก็ส่งเฟรมที่ไม่ mirror เหมือนกล้องหลัง และมือขวาที่หมุนยังไงก็เป็นมือขวา (chirality ไม่เปลี่ยนเมื่อหมุน) ⇒ ชูมือขวามือเดียว 5 วินาที, ดู `Detection.handedness` ดิบ ควรเป็น `Right` ≥ 90% ของเฟรม ทำซ้ำมือซ้าย (ผลนี้เป็น pre-check เท่านั้น ยังไม่แทน T11 บนมือถือกล้องหลัง ซึ่งต้องทำทั้งหันฝ่ามือและหลังมือเข้ากล้อง)
- **กล้อง PICKED (v1.4, Dev Lead ล็อก)**: ใช้กฎกล้องหลังเดียวกันทุกอย่าง: `invertReported` ค่าเดียวทั้งแอปตาม config เดิม, ไม่มีกระจก, mapping เดียวกัน · ผู้ใช้ต้องหันกล้อง USB ไปทางเดียวกับที่ตัวเองมอง (แบบกล้องหลัง) ไม่ใช่หันเข้าหาตัว (U10) · ห้ามสลับป้ายหรือพลิกภาพตามโหมดกล้อง · **ยังไม่ยืนยันบนกล้อง USB จริง** คู่กับ T11
- handedness เป็นสัญญาณอ่อน: association ใช้เป็นแค่ penalty และใช้ vote หลายเฟรม (`minVoteScore`, `relabelAfterFrames`) ไม่ใช้ป้ายเฟรมเดียวตัดสิน identity
- Invariant: แต่ละช่องมี track ได้ไม่เกิน 1; track ย้ายช่องได้เฉพาะผ่าน relabel (นับ `relabels`, trackId เดิม)

## 6. State machine

```mermaid
stateDiagram-v2
  [*] --> LOST
  LOST --> TRACKED: observed, conf ≥ exit, !ambiguous (id ใหม่)
  LOST --> LOW_CONFIDENCE: observed, อื่นๆ (id ใหม่)
  TRACKED --> LOW_CONFIDENCE: observed, conf < enter หรือ ambiguous
  LOW_CONFIDENCE --> TRACKED: observed, conf ≥ exit, !ambiguous
  TRACKED --> TEMPORARILY_LOST: ไม่ observed, gap < timeout
  LOW_CONFIDENCE --> TEMPORARILY_LOST: ไม่ observed, gap < timeout
  TEMPORARILY_LOST --> TRACKED: observed, conf ≥ exit, !ambiguous (id เดิม, reset filter)
  TEMPORARILY_LOST --> LOW_CONFIDENCE: observed, อื่นๆ (id เดิม, reset filter)
  TEMPORARILY_LOST --> LOST: gap ≥ timeout
  TRACKED --> LOST: gap ≥ timeout หรือ reset
  LOW_CONFIDENCE --> LOST: gap ≥ timeout หรือ reset
```

`nextHandState(prev, {observed, confidence, ambiguous, gapMs}, cfg.tracking) → {state, newTrack, resetFilter}` ประเมิน**ตามลำดับ**:

| # | เงื่อนไข | ผล |
|---|---|---|
| 0 | reset event (USER / CAMERA_STOPPED / FRAME_RESIZED / CONFIG_CHANGED) | ทุกช่อง → `LOST` (ผ่าน `tracker.reset`, ไม่ผ่านฟังก์ชันนี้) |
| 1 | `prev` ไม่ใช่ null/LOST และ `gapMs ≥ recoveryTimeoutMs` | ถือว่า `prev = LOST` (จบ track เดิม, event `ENDED`) แล้วไปข้อ 2 |
| 2 | `observed` และ `prev ∈ {null, LOST}` | `conf ≥ exit && !ambiguous ? TRACKED : LOW_CONFIDENCE`, `newTrack = true` |
| 3 | `observed` และ `prev = TEMPORARILY_LOST` | เหมือนข้อ 2 แต่ `newTrack = false`, `resetFilter = true` |
| 4 | `observed` และ `prev = TRACKED` | `conf < enter \|\| ambiguous ? LOW_CONFIDENCE : TRACKED` |
| 5 | `observed` และ `prev = LOW_CONFIDENCE` | `conf ≥ exit && !ambiguous ? TRACKED : LOW_CONFIDENCE` |
| 6 | ไม่ `observed` และ `prev ∈ {null, LOST}` | `LOST` |
| 7 | ไม่ `observed` อื่นๆ | `TEMPORARILY_LOST` (gap < timeout แน่นอนเพราะข้อ 1) |

- `observed` = มี detection จับคู่กับ track นี้ **และ** ผ่าน `checkPlausibility`. detection ที่ไม่ผ่าน ⇒ ทิ้งทั้งเฟรมนั้น (ไม่สร้าง track ใหม่จากมัน) นับ `rejectedObservations`
- ข้อ 3: reset filter ตอนกลับมา เพราะ dt ยาวทำให้ One Euro ลากค่าเก่า เกิด lag (ทางเลือกคือเดินต่อ ซึ่งผิดตำแหน่งช่วงสั้นๆ)
- `ALLOWED_TRANSITIONS` ใน `constants.js` คือตารางเดียวกัน ใช้ assert ใน test
- ค่าเริ่ม: `enter = 0.6`, `exit = 0.7`, `recoveryTimeoutMs = 300` ⇒ ทดสอบ occlusion 200ms ต้องได้ id เดิม; 1s ต้องได้ LOST แล้ว id ใหม่

## 7. Interface ของโมดูล

ชนิดเต็มอยู่ใน `src/core/contract/types.js` ตารางนี้คือ signature ที่ทีมต้อง export

ขั้น 5: สมาชิกที่ Frontend เพิ่ม (`getStream`, `getMode`, `fallbackReason`, `warmUp`, `setNormalizeConfig`, metrics `setConfig`/`reset`) มีผู้ใช้จริงใน main/test แล้ว จึงเป็นสัญญา ส่วน `window.__ht` (DEV เท่านั้น) **ไม่ใช่สัญญา**

| โมดูล | ที่อยู่ / เจ้าของ | Signature |
|---|---|---|
| Camera | `src/camera` · Frontend | v1.3: `createCameraEngine(video, cfg.camera, {deviceId?, allowNonRear?, env?})` + `listCameras() → Promise<{deviceId, label}[]>` (เฉพาะรายการที่มี deviceId; ไม่ throw, error ⇒ `[]`) · **AUTO** (`deviceId` ไม่มี/null): `facingMode: {ideal}` แล้วตรวจ `verifiedRear`; ไม่ผ่านและ `requireVerifiedRear` ⇒ `CameraError NOT_REAR` ที่มี `deviceId` ของกล้องที่ได้ (UI ใช้ preselect ให้ผู้ใช้กดซ้ำเอง) · **v1.4 เปิดต่อเองหลัง NOT_REAR** (main ทำ ไม่ใช่ camera engine) ได้ 2 กรณีเท่านั้น: (ก) มี `deviceId` ที่ผู้ใช้เคยเลือกเองและยังอยู่ใน `listCameras` ⇒ start ใหม่เป็น PICKED ด้วย id นั้น (ข) error มี `facingMode === 'unknown'` (เว็บแคม/USB บนคอมมักไม่รายงาน) ⇒ start ใหม่เป็น PICKED ด้วย `deviceId` ใน error · `facingMode === 'user'` (กล้องหน้ามือถือ) หรือ error ไม่มี `facingMode` ⇒ ห้ามเปิดเอง ใช้ preselect + ผู้ใช้กดเหมือนเดิม · เปิดเองได้ครั้งเดียวต่อการกดเริ่ม (ไม่วนลูป) · **PICKED** (`deviceId` จากที่ผู้ใช้เลือก): `deviceId: {exact}` ไม่บังคับกล้องหลัง · `allowNonRear` เฉพาะ DEV build · main จำ deviceId ที่เลือกใน `localStorage` (ค่า id อย่างเดียว ไม่มีภาพ) ถ้ากล้องนั้นหายจาก `listCameras` ⇒ กลับ AUTO · ส่วนที่เหลือเหมือนเดิม: `→ { start(): Promise<CameraInfo>, stop(): void, getInfo(): CameraInfo\|null, onChange(cb): unsubscribe, getStream(): MediaStream\|null }` · `getStream` สำหรับ test/DEV ตรวจว่า track หยุดจริง ห้ามส่งภาพออกนอกเครื่อง · `start` throw `CameraError{code}` · `verifiedRear = getSettings().facingMode === 'environment'` · `stop` หยุด**ทุก** track + `srcObject = null` idempotent |
| Scheduler | `src/core/scheduler` · Frontend | `createFrameScheduler(video, onFrame: (FrameTick) => Promise<void>, cfg.scheduler) → { start, stop, isRunning, setIdle(bool), getStats(), getMode(): 'requestVideoFrameCallback'\|'requestAnimationFrame' }` · inference ค้างได้ ≤ 1 · เฟรมที่มาตอนค้าง = ข้าม ไม่ต่อคิว · หยุดเมื่อ `document.hidden` |
| Inference | `src/mediapipe` · Frontend | `createInferenceEngine({...cfg.inference, handedness, validation}) → Promise<{ delegate, fallbackReason: string\|null, warmUp: {firstMs, secondMs}\|null, detect(source, timestampMs): Promise<InferenceOutput>, setOptions(opts): Promise<void>, setNormalizeConfig(handedness, validation): void, close(): void }>` · `fallbackReason` = ข้อความ error ของ GPU ตอนตกไป CPU · `warmUp` = เวลาจริงของ detectForVideo 2 ครั้งบน canvas เปล่า (ts 1, 2) ก่อนเปิดกล้อง · ภายใน: `FilesetResolver.forVisionTasks(wasmBasePath)`, `HandLandmarker.createFromOptions(fileset, { baseOptions: { modelAssetPath, delegate }, runningMode: 'VIDEO', numHands, minHandDetectionConfidence, minHandPresenceConfidence, minTrackingConfidence })`, `detectForVideo(source, timestampMs)` · normalize `landmarks` / `worldLandmarks` / `handedness` → `Detection[]` |
| Validation | `src/core/validation` · Data | `validateLandmarks(landmarks, cfg.validation) → ValidationResult` (โครงสร้าง) · `checkPlausibility(detection, trackSnapshot, timestampMs, aspect, cfg.validation) → ValidationResult` (เวลา: ระยะฝ่ามือ ≤ `minJumpAllowanceFh + maxPalmSpeedFh × gapวินาที`) |
| OneEuroFilter | `src/core/filter` · Data | `new OneEuroFilter({minCutoff, beta, dCutoff, maxGapMs?})` → `filter(value, timestampMs): number`, `reset()`, `setParams(p)` · `createLandmarkFilter(cfg.filter) → { apply(points21, timestampMs): Point3[] (array ใหม่), reset(), setParams(p) }` = 63 ตัวอิสระ · ตัวอย่างแรกผ่านตรง; `dt ≤ 0` หรือไม่ finite ⇒ คืนค่าเดิม ไม่แตะ state; `dt > maxGapMs` ⇒ เริ่มใหม่จากตัวอย่างนี้; `maxGapMs ≤ 0` ⇒ RangeError |
| Association | `src/core/association` · Backend | `associate(tracks: TrackSnapshot[], detections: Detection[], timestampMs, aspect, cfg.association) → { matches[{trackId, detectionIndex, cost}], unmatchedDetectionIndices, unmatchedTrackIds, ambiguous }` · pure · ลองทุก assignment (≤ 2×2) เลือก cost รวมต่ำสุด · ใช้ palm, wrist, ตำแหน่งทำนาย (velocity × dt ≤ `maxPredictMs`, **ใช้จับคู่เท่านั้น ห้ามออก output**), handedness penalty · gate `maxMatchDistanceFh` |
| TrackingState | `src/core/tracking` · Backend | `nextHandState(prev: HandState\|null, StateInput, cfg.tracking) → { state, newTrack, resetFilter }` · pure · ตาม §6 |
| Tracker / Recovery | `src/core/tracking` · Backend | `createHandTracker(cfg, { createLandmarkFilter, checkPlausibility }) → { update(detections, tick): TrackerResult, reset(reason, timestampMs): TrackerResult, setConfig(cfg) }` · deps ฉีดจาก orchestrator (ของจริงจาก `src/core/filter`, `src/core/validation`) tracker ไม่ import โมดูลของ Data เอง · ขาด dep ⇒ TypeError · `TrackerResult = { left, right, events: TrackEvent[] }` · update ถูกเรียกเรียงตามเวลา 1 ครั้งต่อ inference |
| Metrics | `src/core/metrics` · Frontend เขียนรอบนี้ (เจ้าของถาวร: Dev Lead ยืนยัน) | `createMetricsCollector(cfg.metrics) → { record({tick, inference, tracker, schedulerStats, delegate, publishTimeMs}): PipelineMetrics, reset(), setConfig(cfg.metrics) }` · นับจาก `events` ไม่อ่าน state ภายใน tracker · `reset` ล้าง window + ตัวนับ (main เรียกตอน reset แบบ USER) |
| Output | `src/core/output` · Backend | `createOutputApi() → { publish(frame): void, subscribe(cb): unsubscribe, getLatest(): TrackingFrame\|null }` · main ใช้ของจริงแล้ว (เลิกใช้ตัวสำรอง) · publish = ตรวจ slot → freeze ลึกในที่ (ไม่ copy) → เก็บ latest → เรียก listener sync ตามลำดับ · ทั้งพฤติกรรมและข้อกำหนดของผู้เรียกอยู่ใน §7.1 |
| Gesture (v1.3) | `src/core/gesture` · Data (features/calibration/config) + Backend (engine/index) | ดู §11 · `createGestureEngine(cfg, deps?) → { update(frame): readonly GestureEvent[], getActive(), setCalibration({openPinchRatio}\|null), reset(), getMetrics() }` · pure อ่านแค่ `TrackingFrame` · start เฉพาะ `TRACKED` (v1.3.1) |
| ThreeAdapter | `src/adapters` · Frontend | `createThreeAdapter({THREE, renderer, scene}) → { update(frame), setViewport(ViewportMapping), dispose() }` · observed = ทึบ, TEMPORARILY_LOST = จาง, LOST = ซ่อน · อ่านแค่ `TrackingFrame` · v1.4: โหมดผู้ใช้วาดเป็นมือเสมือนในโลก VR ตาม §4.3 (ชื่อ/ไฟล์ของตัววาดเป็นของ Frontend ไม่ล็อกในสัญญา) |

ประกอบ (orchestrator, ครั้งเดียว):
```js
const tracker = createHandTracker(cfg, { createLandmarkFilter, checkPlausibility });
```

ลำดับต่อ 1 tick:
```js
const out = await inference.detect(video, tick.timestampMs);          // throw ⇒ นับ inferenceErrors, GPU พัง ⇒ สร้างใหม่ด้วย CPU
const tr  = tracker.update(out.detections, tick);
scheduler.setIdle(tr.left.state === 'LOST' && tr.right.state === 'LOST');
const metrics = collector.record({ tick, inference: out, tracker: tr, schedulerStats: scheduler.getStats(), delegate: inference.delegate, publishTimeMs: performance.now() });
output.publish({ frameId: tick.frameId, timestampMs: tick.timestampMs, frameWidth: tick.frameWidth, frameHeight: tick.frameHeight, left: tr.left, right: tr.right, metrics });
// publish() อาจ throw (listener พัง / slot ผิด) ⇒ ต้องครอบ try/catch แล้วนับ/log ตาม §7.1 ห้ามให้ลูปตาย
```

### 7.1 Output API — พฤติกรรมจริงที่ตัดสินแล้ว (ขั้น 7)

Backend ทำ `src/core/output` ตามสัญญา แต่มีจุดที่โค้ดชัดกว่าข้อความเดิม 5 ข้อ Dev Lead รับทั้ง 5 ข้อ (ข้อ 3 มีข้อกำหนดเพิ่มของผู้เรียก) นี่คือสัญญา v1.2:

| # | พฤติกรรม | เหตุผล / ผลต่อผู้เรียก |
|---|---|---|
| 1 | **freeze ลึกในที่ ไม่ copy** — freeze ตัว object ที่ส่งเข้ามา (frame, left/right, array จุด, ทุกจุด, metrics) | ประหยัด copy ต่อเฟรม และรับประกันว่าเฟรมเก่าไม่เปลี่ยน · ผู้เรียกต้องสร้าง object ใหม่ทุกเฟรม ห้าม reuse object เดิม (จะ throw ตอน publish ครั้งถัดไปหรือแก้ไม่ได้) · การประกอบเฟรมใหม่จาก `{...latest}` ทำได้ถ้าค่าที่ reuse ถูก freeze อยู่แล้ว และมือ left/right เป็น object ใหม่จาก tracker |
| 2 | **slot ผิด ⇒ โยน `TypeError` และไม่ publish อะไรเลย** — `left.handedness !== 'Left'` หรือ `right.handedness !== 'Right'` หรือ slot หาย/null หรือ frame ไม่ใช่ object | กันวาดมือผิดข้างแบบเงียบๆ · `getLatest()` ยังเป็นเฟรมเดิมและ listener ไม่ถูกเรียก · เป็น bug ของ orchestrator ไม่ใช่ของผู้บริโภค ต้องแก้ที่ต้นเหตุ ห้ามกลืน |
| 3 | **listener ที่ throw ไม่หยุด listener ตัวอื่น** — เรียกครบทุกตัวตามลำดับก่อน แล้วจึงโยน error ต่อ: ตัวเดียวโยนตัวนั้นเลย, หลายตัวเป็น `AggregateError` (`errors` เรียงตามลำดับ listener) | ไม่มี error ถูกกลืน และไม่มี consumer คนเดียวทำให้คนอื่นพลาดเฟรม · เฟรมถูกลงทะเบียนเป็น latest แล้วแม้จะ throw · **ข้อกำหนดของผู้เรียก (Frontend): `main` ต้อง `try/catch` รอบ `publish()` ทั้งในลูปเฟรมและตอน reset แล้วนับ/log error ห้ามปล่อยให้ลูปประมวลผลตาย** (main ทำแล้ว: `publishErrors` + `console.error`) |
| 4 | **เรียก `publish()` จากใน listener ⇒ โยน `Error`** (ข้อความ `called from inside a listener`) | กันเฟรมสลับลำดับ/เรียกซ้อน · error นี้ไหลเข้าเส้นทางข้อ 3 คือ listener ตัวอื่นยังได้เฟรมนอก และตัว error ถูกโยนต่อหลัง dispatch จบ · เฟรมนอกยังเป็น latest |
| 5 | **ไม่บังคับ `frameId` เพิ่มขึ้นหรือต่างจากเดิม** | `resetTracking()` ใน main publish ซ้ำเฟรมล่าสุดด้วย `frameId` เดิมเพื่อประกาศ LOST · `frameId` ใช้ระบุ inference tick ไม่ใช่ลำดับการ publish · consumer ต้องไม่ใช้ `frameId` เป็นตัวนับ publish |

รายละเอียดอื่นที่ยังมีผล: `subscribe` คืน unsubscribe ที่เรียกซ้ำได้ · ไม่ replay เฟรมเก่า (ใช้ `getLatest()`) · ฟังก์ชันเดียวกัน subscribe สองครั้งยังถูกเรียกครั้งเดียวต่อเฟรม · listener ที่เพิ่มระหว่าง dispatch เริ่มรับเฟรมถัดไป, ที่ถอดระหว่าง dispatch ไม่ถูกเรียกในเฟรมนั้น · `subscribe(ไม่ใช่ฟังก์ชัน)` โยน `TypeError`

## 8. DEFAULT_CONFIG (สรุป ค่าเต็มใน `config.js`)

| section | key: ค่าเริ่ม | เจ้าของ |
|---|---|---|
| camera | facingMode `environment`, 1280×720 @30 (ideal), requireVerifiedRear `true` (มีผลเฉพาะโหมด AUTO; PICKED ข้าม §7) | Frontend |
| inference | wasmBasePath `/wasm`, modelAssetPath `/models/hand_landmarker.task` (ตาม layout `public/` ของ Platform, ในเครื่อง ไม่ใช้ CDN; สมมติ Vite base `/` ถ้า deploy ใต้ path ย่อยต้อง override ทั้งคู่), delegate `GPU`, allowCpuFallback `true`, numHands `2`, min* `0.5` (ค่า default ของ MediaPipe) | Frontend |
| scheduler | idleAfterMs `1000`, idleIntervalMs `66` | Frontend |
| handedness | invertReported `false` (§5, รอ T11 บนกล้องหลังจริง), minVoteScore `0.6`, relabelAfterFrames `10` | Backend |
| validation | coordMargin `0.5`, maxPalmSpeedFh `6`/s, minJumpAllowanceFh `0.15` | Data |
| association | maxMatchDistanceFh `0.35`, palm `1.0`, wrist `0.5`, handedness `0.15`, maxPredictMs `100`, ambiguityMarginFh `0.05` | Backend |
| filter | minCutoff `1.0` Hz, beta `10`, dCutoff `1.0` Hz (normalized units), maxGapMs `300` ms (gap ยาวกว่านี้ ⇒ filter เริ่มใหม่; **`resolveConfig` โยน `RangeError` ถ้า ≤ 0 หรือไม่ใช่ค่าที่ > 0** เพื่อไม่ให้ไปพังตอนสร้าง filter) | Data |
| tracking | lowConfidenceEnter `0.6`, lowConfidenceExit `0.7`, recoveryTimeoutMs `300`, resetOnFrameResize `true` | Backend |
| metrics | windowMs `2000`, stillSpeedFh `0.05`/s | Data |

ทุกค่าเป็น**จุดเริ่ม ยังไม่ได้วัด** `beta = 10` คิดจาก: มือขยับ ~0.5 หน่วย/วินาที ⇒ cutoff ≈ 6 Hz (ลื่นพอ), นิ่ง ⇒ ≈ 1 Hz (กันสั่น). Data ต้องปรับจาก `jitterFilteredPx` กับ `filterOffsetPx`

## 9. Helper ใน contract (pure, ไม่มี side effect)

`createEmptyHandOutput(handedness)` · `isObservedState(state)` · `hasLandmarks(hand)` · `isAllowedTransition(from, to)` · `checkHandOutput(value, slot?) → string[]` · `computePalmCenter(landmarks)` · `aspectDistance(a, b, aspect)` · `nextMonotonicTimestamp(prev, candidate)` · `resolveConfig(overrides)`

`resolveConfig` เป็น boundary: key แปลก/type ผิด ⇒ `TypeError`; ค่าที่ผ่าน type แต่ผิดช่วง ⇒ `RangeError` (ตอนนี้: `filter.maxGapMs` ต้อง > 0) ตรวจก่อนคืนค่า จึงไม่มี RangeError ตอนสร้าง filter ทีหลัง

## 10. ยังไม่ยืนยัน (ต้องพิสูจน์ ไม่ใช่สมมติ)

| # | เรื่อง | ทำไมไม่แน่ใจ | ตรวจยังไง / ใคร |
|---|---|---|---|
| U1 | handedness ต้องสลับหรือไม่ | d.ts 1.3.0 กับเอกสารเก่าขัดกัน (§5); ค่าปัจจุบัน `false` | PHONE-TEST-MATRIX แถว **T11** บนมือถือกล้องหลังจริง (ผู้ใช้/QA) ผลเดสก์ท็อปไม่นับ ถ้าผิด แก้ที่ config ค่าเดียว |
| U2 | `confidence` = handedness score ใช้แทนคุณภาพมือได้ดีแค่ไหน | API ไม่มี presence score ต่อมือ | QA ดูว่า LOW_CONFIDENCE เกิดตอนมือตะแคง/ไขว้จริงไหม |
| U3 | ความหมาย z และทิศแกน `worldLandmarks` | `vision.d.ts` ไม่อธิบาย ใช้ตามเอกสาร guide | Frontend log ค่าจริง ตอนทำ hand view |
| ~~U4~~ | `ageMs` = อายุของข้อมูล (ไม่ใช่อายุ track) | **ปิดแล้ว**: Dev Lead ตัดสินขั้น 5 (§2) | — |
| U5 | มือถือบางรุ่นไม่รายงาน `facingMode` | ถ้าไม่รายงาน `requireVerifiedRear` จะปฏิเสธกล้องหลังจริง | QA matrix: บันทึก `getSettings()` ทุกเครื่อง |
| U6 | `captureTime` ของ `requestVideoFrameCallback` บน iOS Safari | ไม่แน่ใจว่ามี จึงมี `frameAgeSource` บอกที่มา | Frontend log บนเครื่องจริง |
| U7 | ค่า filter / threshold ทั้งหมด | คิดจากเหตุผล ยังไม่ได้วัด | Data/Backend ปรับจาก metrics |
| U8 | One Euro บนแกน normalized แยก x/y ของภาพไม่จัตุรัส | x กับ y คนละสเกล px ทำให้ cutoff ต่างกันเล็กน้อย | Data ดู jitter แยกแกน ถ้าต่างชัดค่อยแก้ |
| ~~U9~~ | เจ้าของ orchestrator, MetricsCollector, Output | **ปิดแล้ว ขั้น 7**: Output = Backend (`src/core/output` มีจริง), MetricsCollector = Frontend (เจ้าของถาวรยืนยันใน §7), orchestrator = `src/main.js` ฝั่ง Frontend | — |
| U10 | **v1.4 (Dev Lead ล็อก)**: ผู้ใช้ต้องหันกล้อง USB ไปทางเดียวกับที่ตัวเองมอง (แบบกล้องหลัง) ไม่ใช่หันเข้าหาตัว ยังรอผลจริงคู่ T11 | ทดสอบแค่กล้องปลอมของ Chrome · ถ้าหันกล้องเข้าหาตัว ตำแหน่ง/ทิศขยับของมือเสมือนจะกลับซ้าย-ขวา (ไม่มีกระจกช่วยแล้ว §4.1) ส่วนป้ายมือตาม `vision.d.ts` ควรยังเป็นมือจริง (§5) แต่ยังไม่ได้พิสูจน์ | คู่กับ T11 บนกล้อง USB ที่หันไปทางเดียวกับผู้ใช้: (1) ชูมือขวา `GestureEvent.hand`/การ์ดเป็น `Right` ≥ 90% ของเฟรม ทำซ้ำมือซ้าย (2) ขยับมือไปขวา มือเสมือนไปขวา (ผู้ใช้/QA) ถ้ากล้องหลังถูกแต่ USB กลับข้าง (หรือกลับกัน) = สมมติฐาน §5 ผิด ต้องกลับมาที่ Architect |
| U11 | เกณฑ์ท่าทางทั้งหมด (`GestureConfig` ค่า, นิยาม `extended`, `palmWidth`) | ยังไม่มีข้อมูลมือจริง | Data วัดจาก landmark จริง/กล้อง USB แล้วปรับค่าใน `config.js` |
| U12 | `GestureEvent.confidence` ใช้ทำอะไรได้ | แหล่งเดียวที่มีคือ handedness score (§11.2) | **Dev Lead ตัดสินแล้ว (v1.3.1)**: v1 ห้ามใช้ตัดสินคำสั่ง แสดง/บันทึกเท่านั้น ที่ยังเปิดคือมันบอกคุณภาพมือได้จริงไหม (U2) |
| U13 | fist/open_palm กะพริบหรือไม่ | **v1.3.1**: Data เพิ่ม hysteresis แล้ว (§11.4) บนมือสังเคราะห์ สั่นรอบเส้นกำ 156 → 1 ครั้ง/300 เฟรม แต่ยังไม่ได้วัดกับมือจริง และยังไม่ได้วัดของหลุดมือระดับฉาก | M4 วัด "ของหลุดเพราะมือหาย"/"ของหลุดเพราะท่ากะพริบ" แยกกัน; QA วัดกับมือจริง |
| U14 | LOW_CONFIDENCE บนกล้องจริงเกิดบ่อยแค่ไหน (v1.3.1) | กติกา 1b ทำให้ช่วง LOW_CONFIDENCE เริ่มคำสั่งไม่ได้ และท่าที่ค้างอยู่ถูกแช่**ไม่มีเพดานเวลา** (ถือของขณะมือไขว้ 10 วิ = ไม่หลุดจนกว่าจะกลับ TRACKED หรือมือหาย) | QA/M4: นับ `suppressedLowConfidence` ต่อนาทีตอนมือไม่ไขว้ ถ้าสูงจนคำสั่งไม่ออก หรือของค้างนานผิดปกติ ⇒ กลับมาที่ Architect เปลี่ยนกติกา (เช่น เพดานเวลา) ไม่ใช่แก้ในฉาก |
| U15 | ความลึกจาก `palmWidth` ใช้เล็งเป้าในโลก 3D ได้ดีแค่ไหน (v1.4) | `palmWidth` เปลี่ยนตามการหมุน/ตะแคงฝ่ามือ ไม่ใช่แค่ระยะ ⇒ มือเสมือนอาจพุ่งเข้า-ออกเมื่อหมุนมือ และ ray ที่เริ่มจากมือขยับตาม | M9/QA: หมุนฝ่ามือ 0→60° ที่ระยะเดิม ดูว่าเป้าที่ hover เปลี่ยนไหม ถ้าเปลี่ยน ⇒ กลับมาที่ Architect (ทางเลือก: ray ไม่ขึ้นกับความลึก) ไม่ใช่แก้ด้วย z |
| U16 | โลก VR + มือเสมือนลื่นบนมือถือไหม (v1.4) | ฉาก 3D เต็มจอหนักกว่าเคอร์เซอร์บนภาพกล้อง และแย่ง GPU กับ MediaPipe | Frontend วัด `renderFps`/`renderMsP95` และ `inferenceFps` ก่อน-หลังบนคอม (ติดป้าย) · ผู้ใช้ทดสอบบนมือถือจริง |

## 11. ชั้นท่าทาง (Gesture layer, v1.3.1)

สถานะ: **ตรงโค้ด M2** (`src/core/gesture` ไฟล์เวลา 00:22–00:24 ของ 2026-12-12: hysteresis fist/open ของ Data และกติกา 1b ของ Backend) ชนิดเต็มอยู่ใน `types.js` หัวข้อ "Gesture layer" ค่าตัวเลขทุกตัวเป็นของ Data ใน `config.js` และต้องมี test รองรับ (PLAN-VR §7) สัญญานี้ล็อกแค่ key, shape, ความหมาย และลำดับ ตัวเลขทุกตัวที่อ้างในหัวข้อนี้มาจาก**มือสังเคราะห์** ไม่ใช่มือจริง

### 11.1 โมดูลและขอบเขต

| ไฟล์ใน `src/core/gesture` | เจ้าของ | export |
|---|---|---|
| `features.js` | Data | `computeHandFeatures`, `classifyPose` |
| `calibration.js` | Data | `createCalibrator` |
| `config.js` | Data | `DEFAULT_GESTURE_CONFIG` (frozen), `CALIBRATION_LIMITS`, `deriveConfig` |
| `engine.js` | Backend | `createGestureEngine` |
| `engine.js` (เพิ่ม) | Backend | `GESTURE_NAMES` (frozen `['pinch','fist','open_palm','fist_hold']`) |
| `index.js` | Backend | public entry: re-export ทั้ง 7 ตัวข้างบน (default deps ของ engine ต่อใน `engine.js` เอง) |

- **pure**: ไม่มี DOM, ไม่ import MediaPipe, ไม่อ่านนาฬิกา (`performance.now`/`Date`), ไม่มี storage/network. เวลาเดียวที่ใช้คือ `frame.timestampMs` (§4.2)
- import ได้เฉพาะ `src/core/contract` และไฟล์ในโมดูลเดียวกัน ผู้ใช้ภายนอก import ผ่าน `index.js` เท่านั้น
- input เดียวคือ `TrackingFrame` ที่ publish แล้ว (freeze แล้ว) ห้ามอ่าน state ภายใน tracker
- engine รับ `computeHandFeatures`/`classifyPose` ผ่าน `deps` ได้ (ค่า default มาจาก `features.js` ซึ่ง `engine.js` import เอง) เพื่อ test state machine ด้วย classifier ปลอมได้
- ชนิดของ cfg ที่ `engine.js` ใช้ควรเป็น `GestureConfig` จาก `contract/types.js` (v1.3.1 key ตรงกับ `config.js` แล้ว tsc ผ่านทั้งสองทาง) การสลับกลับเป็นงานของ Backend ไม่บังคับ

ต่อสาย (M4, Frontend ใน `src/main.js`, ตามคำสั่ง Dev Lead):
```js
const calibrator = createCalibrator({ durationMs: 3000 });
let engine = null;                                   // ก่อนคาลิเบรตเสร็จ/หมดเวลา ยังไม่ป้อน engine
function startEngine(result /* Calibration | null */) {
  engine = createGestureEngine(deriveConfig(DEFAULT_GESTURE_CONFIG, result ?? null));
}
output.subscribe((frame) => {
  if (!engine) {
    const step = calibrator.push(frame);
    if (step.phase === 'done') startEngine(step.result);   // หรือ timeout 10 วิ ⇒ startEngine(null)
    return;
  }
  try { for (const ev of engine.update(frame)) scene.onGesture(ev); }
  catch (e) { /* นับ error แบบเดียวกับ listener ของ publish §7.1 */ }
});
// ปุ่มรีเซ็ต: tracker reset + calibrator.reset() + engine = null ⇒ คาลิเบรตใหม่แล้วสร้าง engine ใหม่
```
- จะใช้ `engine.setCalibration(result)` กับ engine ตัวเดิมแทนการสร้างใหม่ก็ได้ ผลเท่ากัน (`setCalibration` = `deriveConfig(cfg ตอนสร้าง, result)`)
- `tracker.reset()` ไม่ต้องเรียก `engine.reset()`: main publish เฟรม LOST ซ้ำอยู่แล้ว (§3) engine จะออก `end` ให้ทุกท่าที่ค้างเอง ใช้ `engine.reset()` เฉพาะตอนทิ้งฉาก/เริ่ม session ใหม่ซึ่ง**ไม่ออก event** ผู้เรียกต้องล้างสถานะฉากเอง
- error จาก `update()` ไหลเข้าเส้นทาง listener ของ §7.1 (main จับและนับอยู่แล้ว)
- ค่าคาลิเบรตเก็บในหน่วยความจำของ session เท่านั้นใน v1 การบันทึกลง `localStorage` ต้องผ่าน Security ก่อน (เป็นแค่อัตราส่วน ไม่มีภาพ แต่ยังเป็นข้อมูลร่างกายผู้ใช้)

### 11.2 `GestureEvent`

```js
GestureEvent = Object.freeze({
  v: 1,
  name: 'pinch' | 'fist' | 'open_palm' | 'fist_hold',
  hand: 'Left' | 'Right',   // ช่องของ TrackingFrame = มือจริงของคน (§5) ไม่ใช่ฝั่งจอ ไม่สลับตามโหมดกล้อง (v1.4 ไม่มีกระจก)
  trackId: number,          // trackId ของช่องนั้นในเฟรมนั้น
  phase: 'start' | 'end',   // v1 ไม่มี 'hold' ต่อเฟรม; สถานะต่อเนื่องอ่านจาก engine.getActive()
  atMs: number,             // = frame.timestampMs ของเฟรมที่ทำให้เกิด event
  confidence: number,       // 0..1 ดูด้านล่าง
  source: 'observed',
})
```

- ทุก `start` มี `end` ตามมาพอดี 1 ครั้งที่ `(name, hand, trackId)` เดียวกัน (ยกเว้นเรียก `engine.reset()` ก่อน) ⇒ ฉากไม่มีทางค้างคำสั่ง
- `confidence` ของ `start` = ค่าต่ำสุดของ `HandOutput.confidence` (clamp 0..1) ในเฟรมยืนยันทั้ง `confirmFrames` เฟรม (ทุกเฟรมเป็น `TRACKED`); `end` และ `fist_hold` ใช้ค่าเดียวกับ `start` ของ fist/ท่านั้น. ที่มา: API ไม่มีคุณภาพรายจุด (§2.1) ค่าที่มีจริงมีแค่ handedness score ซึ่งเป็น proxy **v1 ห้ามใช้ `confidence` ตัดสินคำสั่ง** แสดง/บันทึกเท่านั้น (Dev Lead ตัดสินแล้ว, U12)
- `update()` คืน array frozen (ว่างได้) ลำดับในหนึ่งเฟรม: `Left` ก่อน `Right`; ในช่องเดียวกัน `end` ทั้งหมดก่อน `start`; `fist_hold:end` ก่อน `fist:end`

### 11.3 กติกา 5 ข้อ (ล็อกโดย Dev Lead) และความหมายที่ตรวจได้

| # | กติกา | ความหมายเชิงปฏิบัติ | test ที่ต้องมี (M2) |
|---|---|---|---|
| 1 | **observed เท่านั้น** | เฟรมที่ช่องนั้น `isObserved === false` (TEMPORARILY_LOST หรือ LOST) ไม่นับเข้ารอบยืนยัน ตัดรอบยืนยันทิ้ง และ `end` ทุกท่าที่ active ของช่องนั้นในเฟรมเดียวกัน · `source` เป็น `'observed'` เสมอ · **มือหายแม้ 1 เฟรม = `end` ทันที** (Dev Lead คงไว้ v1.3.1; M4 วัด "ของหลุดเพราะมือหาย" ถ้าบ่อยต้องเปลี่ยนกติกานี้ ไม่ใช่แก้ในฉาก) | มือ held/LOST ที่ landmark เป็นท่าหยิกชัดเจน ⇒ 0 `start`; หยิกอยู่แล้วมือเป็น TEMPORARILY_LOST ⇒ `end` เฟรมนั้น |
| 1b | **start เฉพาะ `TRACKED`** (v1.3.1, Dev Lead) | มือ observed แต่ `LOW_CONFIDENCE` (มือไขว้/ป้ายไม่แน่ใจ): ไม่เรียก `classifyPose` ไม่นับเฟรมยืนยัน (ตัดรอบที่นับอยู่) ไม่ `start` ไม่เปลี่ยนท่า ไม่ `start` `fist_hold` · ท่าที่ active อยู่**ไม่ `end`** แช่ไว้ตามเดิม · `prevPose` ตั้งเป็นท่าที่ active (หรือ `'none'`) ให้ hysteresis ต่อได้เมื่อกลับ `TRACKED` · trackId เปลี่ยนในเฟรม LOW_CONFIDENCE ยัง `end` ตามข้อ 4 · นับ `suppressedLowConfidence` · ไม่มีเพดานเวลาของการแช่ (U14) | LOW_CONFIDENCE หยิกชัด 60 เฟรม ⇒ 0 start; active → LOW_CONFIDENCE 30 เฟรม ⇒ ไม่ end, `getActive` เท่าเดิม; กลับ TRACKED ท่าเดิม ⇒ ไม่ start ซ้ำ; กลับ TRACKED ท่าอื่น ⇒ end เฟรมแรก แล้วยืนยันใหม่ 3 เฟรม TRACKED; fist ค้างผ่าน LOW_CONFIDENCE > 500 ms ⇒ `fist_hold` start ที่เฟรม TRACKED แรก |
| 2 | **อัตราส่วน ไม่ใช้พิกเซล** | ทุกเกณฑ์เทียบกับ `HandFeatures` ที่หารด้วย `palmWidth` ของเฟรมนั้น (ไม่ส่ง `refPalmWidth`, Dev Lead ตัดสินแล้ว) · ระยะทุกตัวผ่าน `aspectDistance(a, b, frame.frameWidth / frame.frameHeight)` · ห้ามคูณ `frameWidth`/`frameHeight` เป็น px ในเกณฑ์ | ย่อ/ขยาย landmark รอบข้อมือ ×0.5 และ ×2 และเปลี่ยนขนาดเฟรมที่ aspect เดิม ⇒ `classifyPose` ได้ผลเท่าเดิม; เปลี่ยน aspect 16:9↔4:3 กับมือรูปร่างเดียวกันในพิกัดจริง ⇒ ผลเท่าเดิม |
| 3 | **latch + cooldown 250 ms + ยืนยัน 3 เฟรม** | `start` ท่า P เมื่อ `classifyPose` ได้ P ติดกัน `confirmFrames` เฟรม **`TRACKED`** ของช่อง+trackId เดียวกัน · ช่องหนึ่ง active ได้ 1 ท่าพื้นฐาน (+ `fist_hold` ซ้อน fist) · **latch**: ค้าง P นานแค่ไหนก็ `start` ครั้งเดียว · `end` (ปล่อย) ที่เฟรมแรกที่ `classifyPose ≠ P` (hysteresis อยู่ใน `classifyPose` ผ่าน `prevPose`) และเฟรมนั้นนับเป็นเฟรมแรกของรอบยืนยันท่าใหม่ · **cooldown** ต่อ (ช่อง, ชื่อท่า): หลัง `end` ของ P ที่ `t` ห้าม `start` P ในช่องนั้นก่อน `t + cooldownMs`; รอบยืนยันที่ครบระหว่าง cooldown ไม่ทิ้ง แต่รอ แล้ว `start` ที่เฟรมแรกที่พ้น cooldown ถ้ายังเป็น P (นับ `cooldownBlocked` 1 ครั้งต่อรอบ) | ค้างหยิก 5 วิ ⇒ 1 start; สลับหยิก/ไม่หยิกทุกเฟรม ⇒ 0 start; เข้า-ออกเร็วกว่า cooldown ⇒ ไม่มี start ใหม่ก่อน `t+250`; 2 เฟรมแล้วหลุด ⇒ 0 start |
| 4 | **ผูก trackId, จบทันที** | engine เก็บสถานะต่อช่อง (`Left`/`Right`) พร้อม `trackId` · ถ้าช่องไม่ observed หรือ `trackId` ของช่องเปลี่ยน (รวม relabel ที่ track ย้ายช่อง) ⇒ `end` ทุกท่าของ trackId เดิมในเฟรมนั้น (`hand`/`trackId` ของ event = ค่าเดิม) แล้วเริ่มนับใหม่จากศูนย์สำหรับ trackId ใหม่ | trackId เปลี่ยนกลางหยิก ⇒ `end` ของ id เดิม + ต้องยืนยันใหม่ 3 เฟรม; มือหาย 1 เฟรม ⇒ `end` |
| 5 | **ห้ามใช้ z / `worldLandmarks`** | `computeHandFeatures` อ่านแค่ `x`,`y` ของ `HandOutput.landmarks` (U3 ยังไม่ยืนยัน) | ใส่ z/world แบบสุ่มหรือ `NaN` ⇒ ผลเท่าเดิม |

`fist_hold` (เมนู): `start` เมื่อ fist active อยู่และ `frame.timestampMs − fist.sinceMs ≥ fistHoldMs` (500) ครั้งเดียวต่อ fist หนึ่งรอบ และเฉพาะเฟรม `TRACKED` (ข้อ 1b) · จบพร้อม fist เสมอ · กติกา "ไม่เปิดเมนูขณะถือของ" เป็นของฉาก (§11.7) **ไม่ใช่ engine**: engine ออก `fist_hold` ตามท่าเสมอ ฉากเป็นผู้เลือกไม่ตอบ

อื่นๆ ของ engine:
- `createGestureEngine(cfg, deps?)`: ตรวจ cfg ด้วย `deriveConfig(cfg, null)` ผิด ⇒ throw ตอนสร้าง · `deps` ที่ไม่ใช่ function ⇒ `TypeError`
- `update(frame)`: `frame.timestampMs` ต้อง ≥ ค่าก่อน (เท่ากันได้ = เฟรม reset ที่ publish ซ้ำ §3) น้อยกว่า ⇒ `RangeError` · frame ผิดรูป หรือ `classifyPose` คืนค่านอกชุด ⇒ `TypeError`/`RangeError` ไม่กลืน · **atomic**: throw แล้ว state และ metrics ไม่เปลี่ยนเลย
- `getActive()` คืน frozen `{Left, Right}` ค่าละ `ActiveGesture | null` (`name`, `trackId`, `sinceMs`, `confidence`, `fistHold`) สะท้อนหลัง `update` ล่าสุด
- `setCalibration(c)`: รับ `{openPinchRatio} | null` (เช่น `step.result`) config = `deriveConfig(cfg ที่ส่งตอนสร้าง, c)` มีผลจาก `update` ถัดไป ท่าที่ active อยู่ไม่ถูกจบ (`null` = กลับค่าตอนสร้าง) · ค่าผิด ⇒ throw และคง config เดิม
- `reset()`: ล้างท่า, รอบยืนยัน, cooldown, timestamp ล่าสุด และ metrics **ไม่ออก event**
- `getMetrics()` (v1.3.1 = ทั้งสองชุดที่ Backend ทำ, frozen):

| key | ชุด | ความหมาย |
|---|---|---|
| `frames` | สัญญา | จำนวน `update` ที่สำเร็จ |
| `starts` | สัญญา | `{pinch, fist, open_palm, fist_hold}` จำนวน `start` ต่อชื่อ |
| `endsReleased` | สัญญา | `end` เพราะปล่อยท่าในเฟรม `TRACKED` (fist ที่มี `fist_hold` นับ 2) |
| `endsLost` | สัญญา | `end` เพราะมือไม่ observed หรือ trackId เปลี่ยน (นับแบบเดียวกัน) |
| `cooldownBlocked` | สัญญา | รอบยืนยันที่ครบระหว่าง cooldown (1 ครั้งต่อรอบ) |
| `suppressedByCooldown` | Dev Lead | ชื่อแฝงของ `cooldownBlocked` ค่าเท่ากันเสมอ |
| `suppressedNotObserved` | Dev Lead | ช่อง-เฟรมที่ไม่ observed แต่ยังมี landmark (held) · LOST ไม่นับ |
| `suppressedLowConfidence` | v1.3.1 | ช่อง-เฟรมที่ observed แต่ `LOW_CONFIDENCE` (ข้อ 1b) |
| `eventsEmitted` | Dev Lead | event ทั้งหมดที่ `update` คืน (start + end) |
| `lastConfirmDelayMs` | ทั้งสอง | `start.atMs` − เวลาเฟรมแรกของรอบยืนยัน · `null` ก่อนมี start |

### 11.4 Features, classifier, config

ตรงกับโค้ดของ Data (`features.js`, `config.js` เวลา 00:22 ของ 2026-12-12 รวม hysteresis U13)

- `computeHandFeatures(landmarks, {aspect, refPalmWidth?}) → frozen {palmWidth, pinchRatio, extended[5], extendedCount, tipReach[5]}` · `tipReach` มี 5 ตัวเสมอ (โป้ง..ก้อย) เป็น `NaN` ทั้ง 5 เมื่อมือเสื่อม
  - `palmWidth`: ขนาดมือของ**เฟรมนี้** หน่วย fh = `max(|5−17|, PALM_LENGTH_TO_WIDTH × |0−9|)` ประคองตอนฝ่ามือตะแคงอยู่แล้ว
  - `pinchRatio = aspectDistance(lm[4], lm[8]) / palmWidth` · มือเสื่อม (`palmWidth ≤ MIN_PALM_WIDTH_FH`) ⇒ `NaN` แล้ว `classifyPose` คืน `'none'`
  - `refPalmWidth`: ใน `features.js` ใช้**แทน** `palmWidth` เป็นตัวหาร ขนาด fh เปลี่ยนตามระยะห่างจากกล้อง ⇒ **engine และ calibrator ห้ามส่งค่านี้ใน v1** (ใช้ใน test เท่านั้น; Dev Lead ตัดสินแล้ว โค้ดปัจจุบันทั้งสองตัวไม่ส่ง)
  - `extended` ลำดับ โป้ง, ชี้, กลาง, นาง, ก้อย · `tipReach` = ระยะข้อมือ→ปลายนิ้ว ÷ `palmWidth` · เกณฑ์ "เหยียด" เป็นค่าคงที่อัตราส่วนใน `features.js`
  - input ผิดรูป (ไม่ใช่ 21 จุด, x/y ไม่ finite) ⇒ `TypeError`; `aspect` ไม่ > 0 ⇒ `RangeError` · engine ส่งแค่มือ observed ซึ่งผ่าน validation แล้ว จึงไม่ควรเจอ
- `classifyPose(features, prevPose, cfg) → 'pinch'|'fist'|'open_palm'|'none'`: deterministic · `prevPose` = ผลของฟังก์ชันนี้ในเฟรม `TRACKED` ก่อนหน้าของช่อง+trackId เดียวกัน (`'none'` ถ้า track ใหม่; หลังช่วง LOW_CONFIDENCE = ท่าที่ active หรือ `'none'`) · `fistScore = tipReach[1] + FIST_RELATIVE_WEIGHT × (tipReach[1] − mean(tipReach[2..4]))` (`FIST_RELATIVE_WEIGHT` = 1.5 ค่าคงที่ใน `features.js`) · ลำดับและ hysteresis ทุกท่า:

| ลำดับ | ท่า | เข้า (prev ไม่ใช่ท่านี้) | คงอยู่ (prev = ท่านี้) |
|---|---|---|---|
| 1 | fist (ตรวจก่อน เพราะกำมือทำให้โป้งชิดนิ้วชี้เหมือนหยิก) | ชี้–ก้อยงอครบ 4 และ `fistScore < fistScoreMax` | งอ ≥ `fistExitMinCurled` และ `fistScore < fistExitScoreMax` |
| 2 | pinch | `pinchRatio < pinchEnter` | `pinchRatio < pinchExit` |
| 3 | open_palm (ไม่นับโป้ง) | ชี้–ก้อยเหยียดครบ 4 | เหยียด ≥ `openExitMinExtended` |
| 4 | none | อื่นๆ (ชี้, กำครึ่ง, มือเสื่อม) | — |

  test ที่มีแล้ว: กำมือสังเคราะห์ไม่ออก `pinch` (รวม prev = fist/open_palm), หยิกไม่ออก `fist`, สั่นรอบเส้น fist/open 300 เฟรมสลับ ≤ 1 ครั้ง, เปลี่ยนท่าตั้งใจถึงท่าใหม่ใน ≤ 3 เฟรม
- `GestureConfig` (frozen, key ล็อก ค่าเป็นของ Data) ค่าปัจจุบัน:

| key | ค่า | ข้อบังคับ (`deriveConfig` ตรวจ) |
|---|---|---|
| `pinchEnter` / `pinchExit` | 0.22 / 0.32 | `pinchExit > pinchEnter` |
| `fistScoreMax` (แทน `fistIndexReachMax` ของ v1.3) | 1.72 | — |
| `fistExitScoreMax` | 1.9 | `≥ fistScoreMax` |
| `fistExitMinCurled` | 3 | จำนวนเต็ม 1..4 (4 = ไม่มี hysteresis ด้านนิ้ว) |
| `openExitMinExtended` | 3 | จำนวนเต็ม 1..4 |
| `confirmFrames` / `cooldownMs` / `fistHoldMs` | 3 / 250 / 500 | ค่าจากกติกา Dev Lead เปลี่ยนต้องผ่าน Dev Lead |
| `calibrationMs` / `calibrationMaxSpeed` / `calibrationMaxGapMs` | 3000 / 1.0 palmWidth/วิ / 100 ms | ใช้โดย calibrator (§11.5) |

  ทุก key ต้องเป็นตัวเลข finite ≥ 0 · `deriveConfig` ไม่แตะ key fist/open (ส่งต่อค่าเดิม)
- **hysteresis ทุกท่า (v1.3.1, ปิด U13 ระดับ classifier)**: บนมือสังเคราะห์ สั่นรอบเส้น fist 156 → 1 และรอบเส้น open_palm 146 → 1 ครั้งต่อ 300 เฟรม ข้อแลก: กำค้างแล้วเปลี่ยนเป็น pinch แบบนิ้วอื่นงอ อ่านได้ pinch 96.8% (ที่เหลือค้างเป็น fist) · ของหลุดมือระดับฉากและกับมือจริงยังไม่ได้วัด (U13)

### 11.5 คาลิเบรตอัตโนมัติ (แทนหน้าต่างปรับค่า)

ตรงกับ `calibration.js` ของ Data (v1.3.1 แทนร่าง v1.3 ที่ตามมือเดียวและรีเซ็ต progress)

- `createCalibrator({durationMs = calibrationMs, maxSpeed = calibrationMaxSpeed, maxGapMs = calibrationMaxGapMs}) → { push(frame) → frozen {phase, progress, result}, reset() }` · ค่าใดไม่ใช่ตัวเลข finite > 0 ⇒ `RangeError`
  - **มือที่ใช้ได้**: `isObserved` และ **`state === 'TRACKED'` เท่านั้น** (LOW_CONFIDENCE, held, LOST ไม่นับ เข้มกว่ากติกา observed ของ engine โดยตั้งใจ) · landmark 21 จุด · `classifyPose(features, null)` ด้วยค่าตั้งต้นได้ `open_palm` · ความเร็วฝ่ามือเทียบเฟรมก่อนของช่องเดียวกัน ≤ `maxSpeed` palmWidth/วินาที (เฟรมแรกของช่องจึงใช้แค่ตั้งต้นวัดความเร็ว) · นับได้ทั้งสองช่องรวมกัน ไม่ผูก trackId
  - เวลาที่นับ = `min(ts − ts ของเฟรมที่ใช้ได้ก่อนหน้า, maxGapMs)` เฉพาะระหว่างเฟรมที่ใช้ได้**ติดกัน**
  - `waiting`: เฟรม**นี้**ใช้ไม่ได้ · `progress` ไม่ลดลง (หยุดค้าง ไม่รีเซ็ต) มีแค่ `reset()` ที่ทำให้กลับ 0
  - `collecting`: เฟรมนี้ใช้ได้ `progress = เวลาที่นับ / durationMs`
  - `done`: ครบ `durationMs` ⇒ `result` = frozen `Calibration {openPinchRatio, palmWidth, samples}` (มัธยฐาน) · `push` หลังจากนั้นคืน step เดิมจน `reset()`
  - เฟรมที่ `timestampMs` ไม่ finite หรือไม่เพิ่มขึ้น ⇒ ไม่สนใจ state ไม่เปลี่ยน (เฟรม reset ที่ publish ซ้ำจึงถูกข้าม)
  - ผลจริงบนมือสังเคราะห์: เฟรมแรกได้ `waiting` เสมอ เวลาเริ่มนับจริงจากเฟรมที่ 3 (ช้ากว่า 3 วิราว 67 ms ที่ 30 fps)
- `Calibration` เก็บ**อัตราส่วน** (`openPinchRatio` = มัธยฐานของ `pinchRatio` ตอนแบมือ) ส่วน `palmWidth` (fh) เป็นข้อมูลประกอบ ห้ามใช้เป็นตัวหารในเฟรมหลัง
- `deriveConfig(base, cal)` (`config.js`): `cal === null` ⇒ คืน `base` ตัวเดิม · ไม่งั้นคืน config ใหม่ frozen ที่**ขันให้เข้มขึ้นเท่านั้น** (`pinchEnter`/`pinchExit` ไม่เกินค่า base) จาก `openPinchRatio` ภายใน `CALIBRATION_LIMITS` และ `pinchExit > pinchEnter` ยังจริง · key อื่นไม่เปลี่ยน · base/`openPinchRatio` ผิด ⇒ `RangeError`/`TypeError`

### 11.6 สิ่งที่ M2 ต้องพิสูจน์ก่อนปิด (นอกจากตาราง 11.3) — Backend/Data รายงานว่ามี test ครบแล้ว (v1.3.1)

- event ทุกตัวและ array ที่คืน frozen; `start`/`end` จับคู่ครบในลำดับสุ่ม 1,000 เฟรม (property test)
- มือไขว้/relabel จาก fixture เดิมของ Backend (crossing-occlusion) ⇒ ไม่มี `start` ค้างไม่มี `end`
- เฟรม reset ที่ `timestampMs` เท่าเดิม ⇒ ไม่ throw และจบทุกท่า; timestamp ย้อน ⇒ `RangeError`
- engine กับ calibrator ไม่อ่านนาฬิกา: ป้อนเฟรมเดิมซ้ำสองรอบได้ผลเหมือนกันทุกตัว
- **latency** (Dev Lead รับแล้ว v1.3.1): `atMs` เท่ากับเวลาเฟรมโดยนิยาม จึงวัด latency ไม่ได้ ให้ใช้ `lastConfirmDelayMs` (ช่วงยืนยัน) + `metrics.frameAgeMs` (กล้อง→publish) + เวลาฝั่งฉาก (`performance.now()` ตอนฉากทำคำสั่ง − เวลาที่ได้เฟรม) แทนเกณฑ์ p95 ≤ 150 ms ใน PLAN-VR §5 · มือสังเคราะห์ 30 fps: ช่วงยืนยัน 66.7 ms, noise 0.04 หยิกช้าสุด 100 ms (ยังไม่รวมกล้องและฉาก)

### 11.7 กติกาฉาก v1 (M4, ปรับ v1.4 เป็นโลก 3D; เจ้าของ Frontend; ไม่ใช่กติกาของ engine)

**v1.4 ตัวเล็ง**: "hover" และ "ตามเคอร์เซอร์" ข้างล่างหมายถึง **ray จากมือเสมือนของมือนั้น (§4.3) ไปยังวัตถุ 3D ชิ้นแรกที่โดน** · มือที่ไม่ observed (`TEMPORARILY_LOST`/`LOST`) จางหายและ**ไม่มี ray ไม่ hover ไม่เป็นตัวเล็ง** (ตรงกับกติกา 1 ที่ engine `end` ท่าอยู่แล้ว) · ray คำนวณจากตำแหน่งมือที่กรองแล้วและความลึกประมาณที่กรองแล้ว ห้ามใช้ z ราย landmark เลือกเป้า · ของที่หยิบลอยตามมือเสมือนในโลก 3D · กติกาตาราง event ไม่เปลี่ยน

engine ออก event ตามท่าเสมอ ฉากเป็นผู้ตัดสินว่าจะทำอะไร ฉากห้ามสร้างท่าเองจาก landmark และห้ามแก้ปัญหาของ engine ในฉาก (เช่น หน่วง `end` เพื่อกันของหลุด) ถ้ากติกาข้างล่างใช้ไม่ได้ ต้องกลับมาที่สัญญา

| event | ฉากทำ |
|---|---|
| `pinch:start` | เลือก/ยิงเป้าที่ hover อยู่ มีผลทันทีที่ `start` |
| `fist:start` | หยิบชิ้นที่ hover ให้ตามเคอร์เซอร์ตลอดที่ fist active (`getActive()`) |
| `open_palm:start` **หรือ** `fist:end` | ปล่อยของที่มือนั้นถืออยู่ (อันไหนมาก่อนใช้อันนั้น อีกอันไม่มีผลซ้ำ) · `fist:end` เพราะมือหายก็ปล่อย และนับเป็น "ของหลุดเพราะมือหาย" (`GestureEvent` ไม่มีเหตุผลของ `end`: ดูจากเฟรมเดียวกันว่าช่องนั้น `isObserved === false` หรือ `trackId` เปลี่ยน) |
| `fist_hold:start` | เปิด/ปิดเมนูลอย **เฉพาะเมื่อมือนั้นไม่ได้ถือของ** · ถือของอยู่ ⇒ ไม่ทำอะไร (ไม่เปิดเมนู ไม่ปล่อยของ) |
| `fist_hold:end` | ไม่มีผล (เมนูเปิดค้างจนกว่าจะเลือกหรือปิด) |
| เมนู | 2–3 ข้อ เลือกด้วย `pinch:start` ไม่มีสไลเดอร์/ค่าปรับ |

- ทุกคำสั่งต้องมี feedback ทันที: สี + เสียงสั้นสังเคราะห์ในเครื่อง + ข้อความสั้น (มือเปล่าไม่มีแรงสั่นตอบกลับ)
- มือ `Left`/`Right` ทำงานแยกกัน (ถือของได้มือละชิ้น) ใช้ `ev.hand` + `ev.trackId` ผูกของกับมือ ไม่ใช่ฝั่งจอ
- `confidence` ห้ามใช้ตัดสินคำสั่ง (U12)
- ช่วง LOW_CONFIDENCE ของที่ถืออยู่ค้างในมือ (ไม่มี `end`) ไม่มีเพดานเวลา (U14)
- v1.4: ไม่มีภาพกระจกแล้ว ฉากห้ามกลับแกน x และห้ามสลับป้ายมือ ทุกโหมดกล้อง (§4.1)
- metric ที่ฉากต้องเก็บ (แสดงเฉพาะ `?debug=1`): latency ต่อคำสั่ง p50/p95 และจำนวน "ของหลุดเพราะมือหาย" (ปล่อยจาก `fist:end` ในเฟรมที่มือนั้นไม่ observed หรือ trackId เปลี่ยน) เพื่อตัดสินกติกาข้อ 1 ต่อ
