# Association และ Tracking: วิธีทำงานและข้อจำกัด

เจ้าของ: Backend. โค้ด: `src/core/association`, `src/core/tracking`. สัญญาอ้างอิง: `CONTRACT.md` §6, §7.

## 1. วิธีจับคู่ (associate)

ทุกเฟรมจับคู่ detection 0–2 ตัวกับ track ที่ยังมีชีวิต 0–2 ตัว โดยไม่ใช้ลำดับ array ของ MediaPipe เลย

1. **ทำนายตำแหน่ง**: palm center และ wrist ของ track ถูกเลื่อนด้วย velocity × min(gap, `maxPredictMs` = 100 ms) ใช้เพื่อจับคู่เท่านั้น ไม่ออกไปที่ output
2. **cost เรขาคณิต** (หน่วย fh ผ่าน `aspectDistance`): `(palmWeight·dPalm + wristWeight·dWrist) / (palmWeight + wristWeight)`
3. **gate**: คู่ที่ cost เรขาคณิต > `maxMatchDistanceFh` (0.35) จับคู่ไม่ได้ gate ใช้เฉพาะเรขาคณิต ป้ายมือจึงยับยั้งคู่ที่ใกล้จริงไม่ได้
4. **handedness เป็น prior**: ป้ายไม่ตรงกับ slot ของ track บวก `handednessWeight × score` (0.15 × score)
   - **ข้อยกเว้น**: detection ที่อยู่ใน gate ของ track 2 ตัวขึ้นไป (มือซ้อน/ใกล้กัน) ไม่ใช้ป้ายเลย เพราะตรงนี้ป้ายของ MediaPipe เชื่อถือได้น้อยที่สุด ให้การทำนายตำแหน่งตัดสินอย่างเดียว
   - ป้ายยังมีผลเมื่อ detection หลายตัวแย่ง track เดียว, ตอนวางมือใหม่ลง slot, และการ vote relabel
5. **ประเมินทุก assignment** (ทั้ง 2 permutation และแบบจับคู่บางส่วน) แล้วเลือกผลรวมต่ำสุด: `Σ cost คู่ + unmatchedCost × (track ที่ไม่ได้คู่ + detection ที่ไม่ได้คู่)` โดย `unmatchedCost = (gate + handednessWeight) / 2` คู่ใดก็ตามที่อยู่ใน gate จึงถูกกว่าการปล่อยทั้งสองฝั่งว่าง
6. **ไม่ขึ้นกับลำดับ array**: เรียง detection ตามตำแหน่ง palm แล้ว wrist (ไม่ใช่ `sourceIndex`) และเรียง track ตาม trackId ก่อนไล่ ถ้า cost เท่ากันเป๊ะ ผลจึงเหมือนเดิมทุกลำดับ input
7. **ambiguous**: มี assignment อื่นที่จำนวนคู่เท่ากันแต่คู่ต่างกัน และแพงกว่าไม่ถึง `ambiguityMarginFh` (0.05) tracker จะใส่ LOW_CONFIDENCE และไม่นับ vote ป้ายในเฟรมนั้น

## 2. Tracking (state machine และ output)

- ตาราง §6 ทุกกฎ: TRACKED / LOW_CONFIDENCE (hysteresis 0.6 / 0.7) / TEMPORARILY_LOST / LOST
- `recoveryTimeoutMs` (ค่าเริ่ม 300) ปรับได้ทั้งตอนสร้างและผ่าน `setConfig` gap ≥ timeout คือ LOST (รวมขอบ)
- กลับมาจาก TEMPORARILY_LOST = trackId เดิม + `filter.reset()`; กลับจาก LOST = trackId ใหม่
- ช่วง held: `isObserved=false`, `confidence=0`, ค่าเดิมค้างไว้ (ไม่ extrapolate), `ageMs = ts − lastSeenTimestamp`
- velocity = Δ palm center ที่ผ่าน filter / Δt จากเฟรมที่เห็นล่าสุด (track ใหม่ = 0)
- filter และ plausibility check รับเข้ามาทาง dependency: `createHandTracker(cfg, { createLandmarkFilter, checkPlausibility })` tracker ไม่สร้าง One Euro Filter เอง
- เฟรมเปลี่ยนขนาด + `resetOnFrameResize` จบทุก track ด้วยเหตุผล FRAME_RESIZED

## 3. การนับ ID switch

- `createIdSwitchCounter()` / `countIdSwitches()` นับแบบ CLEAR-MOT: มือจริง (ground truth) ถูกแสดงด้วย trackId ต่างจากครั้งก่อนที่เห็น ต้องมี ground truth จึงใช้ได้ใน test / QA ไม่ใช่ในแอปจริง
- ในแอปจริงมีแค่ตัวแทน: event `RELABELED` และ `CREATED` (trackRestarts) ซึ่งไม่เท่ากับ ID switch จริง

## 4. ข้อจำกัด

| # | ข้อจำกัด | ผลที่เกิด |
|---|---|---|
| 1 | ไม่มี appearance model (สี, รูปทรงมือ) ใช้แค่ตำแหน่ง + เวลา + ป้าย | หายเกิน timeout = ID ใหม่เสมอ (ตามออกแบบ) และถ้ามือสองข้างสลับที่กันระหว่างที่หายไป จะจับคู่ผิด |
| 2 | การทำนายเป็นความเร็วคงที่ จำกัด 100 ms | มือไขว้แล้ว **เปลี่ยนทิศตรงจุดซ้อน** หรือซ้อนกันนิ่งนาน การทำนายผิดได้ และเพราะไม่ใช้ป้ายในจุดซ้อน (ข้อ 1.4) จะไม่มีอะไรมาช่วย |
| 3 | MediaPipe มักรวม/ทิ้งมือที่ซ้อนกันเหลือ detection เดียว | มือที่ถูกทิ้งเป็น TEMPORARILY_LOST ถ้าซ้อนนานเกิน timeout จะได้ ID ใหม่ |
| 4 | ป้าย handedness ใช้แค่เป็น prior และไม่ใช้ตอนมือซ้อน | ป้ายที่ผิดทั้ง session (กล้องหลัง) ไม่ทำ identity สลับ แต่ความหมายของ slot ซ้าย/ขวาจะผิดจนกว่าจะตั้ง `invertReported` ให้ถูก (U1 ในสัญญา) |
| 5 | ถ้ามือใหม่เข้ามาครั้งแรกด้วยป้ายผิดที่มั่นใจ | ถูกวางผิด slot แล้วค่อยย้าย (RELABELED) หลัง `relabelAfterFrames` (10) เฟรมที่ป้ายตรงกัน |
| 6 | gate คงที่ 0.35 fh ไม่ปรับตามขนาดมือ, ความเร็ว หรือความยาว gap | มือที่ห่างจากตำแหน่งทำนายเกิน 0.35 fh ในเฟรมเดียว (เร่งหรือเปลี่ยนทิศเร็ว, fps ตก) หลุด gate และอาจได้ ID ใหม่; นอกจากนี้ plausibility ของ Data ปฏิเสธ palm ที่เร็วเกินราว 6 fh/s (REJECTED แล้ว held); มือเล็ก/ไกลกล้อง gate อาจหลวมเกินไป |
| 7 | detection นอก gate ที่ slot ไม่ว่าง จะแทนที่ track ใน slot นั้นได้เฉพาะเมื่อ track นั้นไม่ได้รับ observation ในเฟรมนี้ | มือที่สามเข้ามาตอนมี 2 track ที่เห็นอยู่ ถูกทิ้ง (สูงสุด 2 track) |
| 8 | confidence มาจาก handedness score ของ MediaPipe (ไม่มี score ของ landmark ต่อเฟรม) | LOW_CONFIDENCE สะท้อนความมั่นใจของป้าย ไม่ใช่คุณภาพ landmark โดยตรง |
| 9 | ใช้แค่ x, y (z ไม่ใช้ใน cost) | มือซ้อนกันคนละความลึกแยกด้วยระยะไม่ได้ |
| 10 | velocity มาจากค่าที่ผ่าน filter แล้ว | filter ที่หน่วงมาก (beta ต่ำ) ทำให้การทำนายช้ากว่ามือจริง ตอนมือไขว้เร็ว |
| 11 | น้ำหนักทุกค่า (palm 1.0, wrist 0.5, handedness 0.15, gate 0.35, margin 0.05) ยังไม่ได้วัดกับวิดีโอจริง | ทดสอบด้วยข้อมูลสังเคราะห์เท่านั้น ต้องจูนกับวิดีโอจริงก่อนเชื่อตัวเลข |

## 5. หลักฐานจาก test (ข้อมูลสังเคราะห์)

- มือไขว้ 0.6 หน่วย/วินาทีต่อข้าง, ป้ายสุ่มทั้งซ้ายขวาตอนใกล้กัน (score 0.5–0.65), ลำดับ array สุ่ม, มือหลังหายไป 3 เฟรม: ก่อนเพิ่มข้อยกเว้นข้อ 1.4 เกิด ID switch ใน 166–176 จาก 200 seed; หลังเพิ่ม 0 จาก 200 seed (ทั้ง fake filter และ One Euro Filter + plausibility ของ Data) สคริปต์วัดนี้ไม่ได้อยู่ใน repo มีแค่เคสเดียวใน `tests/tracker.test.js`
- ยังไม่ได้ทดสอบกับกล้องจริงหรือวิดีโอจริง
