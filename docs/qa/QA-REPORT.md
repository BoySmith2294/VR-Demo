# QA ขั้น 6: ตรวจซ้ำหลังรอบแก้ (2026-12-11)

**ผล: QA เซ็นผ่านสำหรับเดสก์ท็อป · มือถือยังรอผู้ใช้ทดสอบ**

- **ขอบเขตของลายเซ็น:** Chrome 159 แบบ headless บน Windows กับวิดีโอสังเคราะห์จากภาพมือนิ่ง ไม่ใช่กล้องจริง และไม่ใช่เบราว์เซอร์อื่น
- **เหตุผลที่ผ่าน:** B1 และ B2 แก้แล้ว, `main.js` ใช้ output API ของ Backend จริง, test/build ผ่าน, กรณีหลักบนคอมผ่านครบ
- **ข้อที่ยังเปิดอยู่ (ไม่บล็อกเดสก์ท็อป):** B3 ด้านล่าง ควรแก้ก่อนหรือเฝ้าดูตอนทดสอบมือถือ

> **ปิดงานขั้น 7 (Dev Lead, 2026-12-11): B3 แก้แล้วและตรวจซ้ำแล้ว**
> - Frontend เพิ่มการตรวจจับ context loss ของ MediaPipe (`VisionTaskOptions.canvas` เฉพาะ GPU) และของ Three.js, กู้คืนเองด้วย `src/ui/recovery.js` (rebuild stage + inference, single-flight, retry ได้), ระหว่างกู้คืนขึ้น "กำลังกู้คืนกราฟิก…" และรีเซ็ตมือเป็น LOST
> - Dev Lead รันซ้ำบน dev server ด้วยกล้องสังเคราะห์: หลุด context 2 ครั้งติด กลับมา TRACKED ทั้งคู่, กล้องยัง live, `publishErrors = 0`, ไม่มี exception ในหน้า
> - ตัวเลขล่าสุดหลังรอบนี้: `npm test` 13 ไฟล์ 211/211, `npm run build` ผ่าน (35 modules, JS 949.67 kB / gzip 252.00)
> - ลายเซ็นเดสก์ท็อปข้างต้นยังใช้ได้; มือถือและ Safari ยังรอผู้ใช้ทดสอบตามเดิม

## 6.1 ผลรันคำสั่ง (สำเนาสะอาดใหม่)

| คำสั่ง | ผล | หลักฐาน |
|---|---|---|
| `npm ci` | exit 0, 39 packages, 0 vulnerabilities, โมเดล sha256 ตรง | [07](evidence/07-npm-ci.log) |
| `npm test` | exit 0, 11 ไฟล์ 193/193 | [08](evidence/08-npm-test.log) |
| `npm run build` | exit 0, 34 modules, JS 946.52 kB (gzip 251.03) | [09](evidence/09-npm-build.log) |
| `npm run dev -- --port 5183 --strictPort` | HTTPS 200 | [10](evidence/10-npm-run-dev.log), [12](evidence/12-server-checks.log) |
| `npm run preview -- --port 4193 --strictPort` | HTTPS 200 (หน้า, โมเดล, wasm) มี CSP header | [11](evidence/11-npm-run-preview.log), [12](evidence/12-server-checks.log) |

ใช้พอร์ต 5183/4193 เพื่อไม่ชนกับคนที่ตรวจพร้อมกัน · `src`, `tests`, `scripts` และไฟล์ตั้งค่าตรงกับสำเนาที่ตรวจจนจบรอบ

## 6.2 ข้อที่เคยพบ

### B1 การ์ดค้างหลังหยุดกล้อง: แก้แล้ว

| ทางที่กล้องหยุด | build จริง | dev |
|---|---|---|
| กด "หยุดกล้อง" | 16/16 | 16/16 |
| ซ่อนแท็บ (จำลอง event) | 4/4 | 4/4 |
| กล้องถูกปิดจากภายนอก (จำลอง) | 4/4 | 4/4 |

เกณฑ์ผ่านต่อรอบ: การ์ดทั้งสอง "ไม่พบ", track `ended`, `srcObject` ว่าง · หลักฐาน: [b1-gpu.json](evidence/desktop-recheck/desktop-recheck-b1-gpu.json)

หมายเหตุ: ใน [desktop-recheck.json](evidence/desktop-recheck/desktop-recheck.json) ค่า `B1.*` เป็น 0 เพราะสคริปต์รอบแรกตั้งเกณฑ์ผิด (บังคับให้ Track ID เป็น "—") ข้อมูลรายรอบในไฟล์นั้นการ์ดขึ้น "ไม่พบ" ครบ ใช้ตัวเลขจาก b1-gpu.json · การ์ด "ไม่พบ" ยังแสดง ID และอายุข้อมูลล่าสุด (ไม่นับเป็นบั๊ก)

### B2 สถิติไป Google: ถูกบล็อกใน build จริง

- 75 วินาที: CSP บล็อก `POST …/v1/log` 2 ครั้ง, คำขอออกนอกเครื่อง 0, แอปติดตามต่อได้
- `npm run dev` **ยังพยายามส่ง** (CSP ใส่เฉพาะ build) ห้ามใช้ dev ทดสอบบนมือถือ

### Output API: ใช้ของ Backend จริง

- เฟรมที่ publish ถูก freeze ลึกถึง `metrics` ทั้ง build จริงและ dev (ตัวสำรองใน `main.js` freeze แค่ชั้นนอก)
- ข้อความ error ของ `src/core/output` อยู่ใน bundle
- ตัวสำรองยังอยู่ใน `main.js` บรรทัด 28-49: ถ้าไฟล์จริงถูกย้าย build จะใช้ตัวสำรองโดยไม่แจ้ง ควรลบแล้ว import ตรง (เล็กน้อย) · Frontend

## 6.3 สิ่งที่พบใหม่

### B3: กราฟิกถูกรีเซ็ตแล้วจับมือไม่ได้อีก โดยไม่แจ้งอะไร (ระดับกลาง) · Frontend

- **ทำซ้ำ (จำลอง):** ขณะจับมืออยู่ สั่ง `WEBGL_lose_context.loseContext()` บน canvas ของ MediaPipe
- **คาด:** สลับไป CPU หรือแจ้งผู้ใช้ (คอมเมนต์ที่ `fallbackToCpu` ใน `main.js` ระบุกรณีนี้)
- **ได้:** สถานะยังเป็น "กำลังติดตาม (GPU)", การ์ด "ไม่พบ" ตลอด, error 0 · หยุด/เริ่มกล้องไม่ช่วย · โหลดหน้าใหม่จึงหาย
- **ความถี่:** 2/2 รอบบน build จริง
- **ต้นเหตุที่สันนิษฐาน:** `detectForVideo` ไม่ throw ตอน context หาย `fallbackToCpu` จึงไม่ถูกเรียก
- **หลักฐาน:** [ภาพ](evidence/desktop-recheck/desktop-gl-context-lost.png), [ข้อมูล](evidence/desktop-recheck/desktop-recheck-b1-gpu.json) → `E3`
- **ยังไม่รู้:** เกิดบนมือถือจริงบ่อยแค่ไหน (เพิ่มจุดสังเกตไว้ใน T12)

### เอกสารไม่ตรงโค้ด (เล็กน้อย) · Backend / Dev Lead

`docs/CONTRACT.md` บรรทัด 192, 241 และ `src/core/contract/types.js` บรรทัด 374 ยังเขียนว่าไม่มี `src/core/output`

## 6.4 ช่องว่าง test

| # | สถานะ | ที่ยังเหลือ |
|---|---|---|
| G1 ตัวประสานใน `main.js` | ปิดบางส่วน: `session.test.js` ครอบหยุด, ซ่อนแท็บ, รอสิทธิ์กล้อง, ล้มหลังเปิดกล้อง | การต่อสาย reset→publish, เปลี่ยนขนาดเฟรม, inference error, GPU→CPU ระหว่างทำงาน ไม่มี unit test (ข้อสุดท้ายคือ B3) |
| G2 CPU fallback ตอนเริ่ม | ไม่มี unit test · จำลองบนคอมผ่าน | เพิ่ม test |
| G3 `dashboard.js`, `skeleton2d.js`, Three.js | มีแค่กฎการรีเฟรช (`handKey`, `shouldRefresh`) | ตัว `update()` จริง, `skeleton2d`, adapter Three.js |
| G4 มือไขว้ที่ถูกบังเกิน 300ms | **ปิดแล้ว** (`tracker-crossing-occlusion.test.js`) | - |

## 6.5 กรณีอื่นบนคอม (ไม่ใช่มือถือ)

| กรณี | ผล |
|---|---|
| ปฏิเสธสิทธิ์กล้อง | ผ่าน: ข้อความไทยบอกวิธีเปิดสิทธิ์ |
| กล้องที่ไม่ใช่กล้องหลัง | ผ่าน: ปฏิเสธและปิด track, ไม่มีปุ่ม DEV |
| สองมือ 75 วินาที (build จริง) | ผ่าน: ID คงที่, เจอมือ 100%, 30.2 FPS, p50/p95 9.4/10.4 ms, GPU |
| เหลือมือเดียว | ผ่าน |
| บัง 200ms × 3 / 1s × 3 | ผ่าน: ID เดิม / ไม่พบแล้วได้ ID ใหม่ |
| ไขว้ไม่บัง × 3 / บังสนิท × 3 | ผ่าน: ป้ายไม่สลับ (มือที่ถูกบังเกิน 300ms ได้ ID ใหม่) |
| ซ่อนแท็บหรือกดหยุดระหว่างรออนุญาตกล้อง | ผ่าน: ไม่มี track ค้าง |
| ขนาดเฟรมเปลี่ยน 1280×720 → 960×540 (จำลองหมุนจอ) | ผ่าน: ID ใหม่, จับต่อได้, ไม่มี error |
| GPU เริ่มไม่ได้ (จำลอง) | ผ่าน: ใช้ CPU, p50/p95 45.3/54.3 ms |

ถ้าเบราว์เซอร์ไม่มี WebGL เลย แอปขึ้น "โหลดโมเดลไม่ได้" (ใช้ CPU ก็ไม่ได้)

สคริปต์ทำซ้ำ: [desktop-recheck.mjs](evidence/desktop-recheck/desktop-recheck.mjs), [b1-gpu](evidence/desktop-recheck/desktop-recheck-b1-gpu.mjs), [cpu](evidence/desktop-recheck/desktop-recheck-cpu.mjs) · `node <สคริปต์> <โฟลเดอร์ผล> https://localhost:5183/ https://localhost:4193/`

## 6.6 ยังไม่ได้ตรวจ

- มือถือ Android/iOS ทุกข้อ รวมป้ายซ้าย/ขวา (D-1) → [PHONE-TEST-MATRIX.md](PHONE-TEST-MATRIX.md) (ปรับให้ตรงโค้ดล่าสุดแล้ว ช่องผลยังว่าง)
- กล้องจริง, แสงน้อย, ขยับเร็ว, หมุนจอจริง, ใช้งาน 10 นาที
- การเปิดจากมือถือผ่าน LAN, เบราว์เซอร์แบบมีหน้าจอ

---

*ด้านล่างคือรายงานรอบก่อนแก้ (ขั้น 4) เก็บไว้เป็นประวัติ สถานะปัจจุบันดูด้านบน*

# QA ขั้น 4: Hand Tracking MVP (2026-12-11)

**สรุป:** คำสั่ง build/test ผ่านครบ แต่ยังไม่ควรเซ็นผ่าน: มีบั๊กหน้าจอ 1 ข้อ, การส่งสถิติไป Google 1 ข้อ และยังไม่ได้ทดสอบบนมือถือจริง

## 1. ผลรันคำสั่ง

รันบนสำเนาสะอาดของโปรเจกต์ (ไม่มี `node_modules`, `dist`, โมเดล, wasm) ไม่ได้ลบ `node_modules` ในโฟลเดอร์กลางเพราะคนอื่นใช้อยู่ · Windows 11, Node 24.21.0, npm 12.2.0

| คำสั่ง | ผล | หลักฐาน |
|---|---|---|
| `npm ci` | exit 0, 39 packages, 0 vulnerabilities, โหลดโมเดล 7,819,105 bytes | [01](evidence/01-npm-ci.log) |
| `npm test` (ของเดิม) | exit 0, 7 ไฟล์ 147/147 | [02](evidence/02-npm-test.log) |
| `npm test` (+ test ของ QA) | exit 0, 8 ไฟล์ 150/150 | [06](evidence/06-npm-test-with-qa-gaps.log) |
| `npm run build` | exit 0, JS 943.14 kB (gzip 250.04) | [03](evidence/03-npm-build.log) |
| `npm run dev` | HTTPS :5173 ตอบ 200 (หน้า, โมเดล, wasm) | [04](evidence/04-npm-run-dev.log), [05](evidence/05-dev-server-checks.log) |

## 2. สิ่งที่พบ

### B1: การ์ดมือค้าง "ติดตามอยู่" หลังกดหยุดกล้อง (ระดับกลาง) · Frontend

- **ทำซ้ำ:** เริ่มกล้อง → รอให้ขึ้น "ติดตามอยู่" → กด "หยุดกล้อง"
- **คาด:** การ์ดขึ้น "ไม่พบ" · **ได้:** การ์ดค้าง "ติดตามอยู่" พร้อม ID และความมั่นใจเดิม ทั้งที่สถานะบนสุดเป็น "พร้อม"
- **ความถี่:** 15/16 รอบ (dev 8/8, build จริง 7/8) · กล้องปิดจริง (track `ended`) และข้อมูลภายในเป็น `LOST` ผิดเฉพาะหน้าจอ
- **ต้นเหตุ:** `resetTracking()` ใน `src/main.js` publish เฟรมสุดท้าย แต่ `dashboard.update()` จำกัด 6 ครั้ง/วินาที และไม่ได้ส่ง `force` เฟรมนั้นจึงถูกทิ้ง และไม่มีเฟรมถัดไปอีก
- **หลักฐาน:** [ภาพ](evidence/desktop/desktop-after-stop-stale-cards.png), [ข้อมูลรายรอบ](evidence/desktop/desktop-e2e-followup.json)

### B2: MediaPipe ส่งสถิติการใช้งานไป Google (ต้องตัดสินใจ) · Security + Dev Lead, โค้ดของ Frontend

- แอป build จริงพยายาม `POST https://odml.pa.googleapis.com/v1/log` (body 90 bytes) ที่ 59 วินาทีหลังเริ่มกล้อง
- เบราว์เซอร์ทดสอบปิด DNS ภายนอกไว้ จึง**ไม่มีข้อมูลออกจริง** และไม่ได้ถอดเนื้อใน body
- README ของ `@mediapipe/tasks-vision` 1.3.0 ระบุว่าส่ง metrics ด้านประสิทธิภาพ/การใช้งาน ไม่ส่งภาพ และให้เจ้าของแอปขอความยินยอมจากผู้ใช้ · แอปยังไม่มีข้อความนี้ · ไม่พบตัวเลือกปิดใน bundle
- เมื่อคำขอถูกบล็อก แอปยังติดตามต่อได้ (30 FPS, error 0) ทางเลือกที่**ยังไม่ได้ลอง:** CSP `connect-src 'self'`
- หลักฐาน: [desktop-e2e.json](evidence/desktop/desktop-e2e.json) → `B.externalRequests`

### อื่นๆ

- `src/core/output` (Backend ตาม CONTRACT) ยังไม่มี แอปใช้ตัวสำรองใน `main.js`
- ข้อความปฏิเสธสิทธิ์เป็น "เปิดกล้องไม่ได้: NotAllowedError" ไม่บอกวิธีเปิดสิทธิ์กลับ (เล็กน้อย) · Frontend

## 3. ความครอบคลุมของ unit test

| ข้อกำหนด | สถานะ | เจ้าของ |
|---|---|---|
| One Euro Filter | มี (jitter, lag, reset, เวลาเสีย, เปลี่ยนค่า) | Data |
| Association | มี (สลับลำดับ, gate, handedness, กำกวม) | Backend |
| มือไขว้ | มี (ข้อมูลสังเคราะห์) | Backend |
| Occlusion ชั่วคราว | มี 200ms/1s มือเดียว · QA เพิ่มสองมือ 200ms | Backend |
| Recovery timeout | มี (ขอบ 300ms, ปรับค่าได้) | Backend |
| Invalid landmarks | มีรายโมดูล · QA เพิ่มทางต่อเนื่อง normalize → tracker | Data, Frontend |
| Timestamp | มี (ซ้ำ, ย้อน, NaN) | Data, Frontend, Backend |

test ที่ QA เพิ่ม: [`tests/qa-gaps.test.js`](../../tests/qa-gaps.test.js) (รวมค่า jitter/filter offset บน dashboard ที่เดิมตรวจแค่กรณี "ไม่มีข้อมูล")

### ช่องว่างที่ยังเหลือ

| # | ไม่มี test | ผู้รับผิดชอบ |
|---|---|---|
| G1 | ตัวประสานใน `main.js`: หยุด→รีเซ็ต→หน้าจอ (B1 หลุดตรงนี้), ซ่อนแท็บ, เปลี่ยนขนาดเฟรม, inference error, GPU→CPU ระหว่างทำงาน | Frontend |
| G2 | `src/mediapipe/index.js`: fallback เป็น CPU ตอนเริ่ม | Frontend |
| G3 | `dashboard.js`, `skeleton2d.js`, adapter Three.js | Frontend |
| G4 | มือไขว้ที่มือหนึ่งถูกบังเกิน 300ms (ตรวจบนคอมแล้ว ยังไม่มี unit test) | Backend |

## 4. ผลทดสอบบนคอม (ไม่ใช่มือถือ)

**ข้อจำกัด:** เครื่องนี้ไม่พบกล้องจริง ใช้ Chrome 159 แบบ headless กับวิดีโอที่สร้างจากภาพมือนิ่งซึ่ง AI สร้าง และปลอม `facingMode=environment` · โมเดลและ pipeline เป็นของจริง แต่ภาพไม่มีเบลอ แสง หรือมุมมือแบบของจริง

| กรณี | ผล |
|---|---|
| ปฏิเสธสิทธิ์กล้อง (build จริง) | ผ่าน: ขึ้นข้อความ error ไม่มี track ค้าง |
| กล้องที่ไม่ใช่กล้องหลัง (build จริง) | ผ่าน: ปฏิเสธและปิด track, ไม่มีปุ่ม DEV และ `__ht` |
| สองมือ 75 วินาที (build จริง) | ผ่าน: ID คงที่, เจอมือ 100%, 30.2 FPS, p50/p95 10.5/11.3 ms, GPU |
| เหลือมือเดียว | ผ่าน: มือที่หายเป็น หายชั่วคราว → ไม่พบ อีกมือไม่เปลี่ยน |
| บัง 200ms × 3 | ผ่าน: ID เดิม |
| บัง 1s × 3 | ผ่าน: ไม่พบ → ID ใหม่ |
| ไขว้ไม่บังกัน × 3 | ผ่าน: ป้ายและ ID ตามมือเดิม |
| ไขว้บังกันสนิท × 3 | ผ่าน: ป้ายไม่สลับ, มือที่ถูกบังได้ ID ใหม่ (หายเกิน 300ms) |
| สลับแท็บ | ผ่าน: ปิด track เอง |
| หยุดกล้อง | กล้องปิดจริง **แต่หน้าจอไม่ผ่าน (B1)** |
| ป้ายซ้าย/ขวา | มือฝั่งซ้ายของภาพได้ "ขวา" ตรงกับที่ประเมินจากรูปมือ เป็นสัญญาณประกอบเท่านั้น ไม่ใช่ผล D-1 |

สคริปต์ทำซ้ำ: [desktop-e2e.mjs](evidence/desktop/desktop-e2e.mjs), [followup](evidence/desktop/desktop-e2e-followup.mjs) (`node <สคริปต์> <โฟลเดอร์ผล> https://localhost:5173 https://localhost:4183` โดยเปิด dev และ preview ไว้ก่อน)

## 5. ยังไม่ได้ตรวจ

- มือถือ Android/iOS ทุกข้อ → [PHONE-TEST-MATRIX.md](PHONE-TEST-MATRIX.md) (ผู้ใช้ทดสอบเอง)
- กล้องจริง, แสงน้อย, ขยับเร็ว, หมุนจอ, ใช้งาน 10 นาที, GPU→CPU fallback บนเครื่องจริง
- การเปิดจากมือถือผ่าน LAN
