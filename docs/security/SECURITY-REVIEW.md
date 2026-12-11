# Security Review: hand tracking app

## รอบตรวจซ้ำ ขั้น 6 (2026-12-11, หลังรอบแก้ขั้น 5)

**ผล: ปิดครบทั้ง S1, S2, S3, S4, S5, S7 และไม่พบช่องโหว่ใหม่ ส่วน S6 ยังเปิดอยู่ แต่เป็นระดับข้อมูลที่ตั้งใจให้เป็นแบบนี้**

วิธีตรวจ: `npm run build` ใหม่ (`dist/assets/index-CMoX4K00.js` ขนาด 946.52 kB) รัน `vite preview --port 4183` ของผมเอง และรัน `evidence/run.mjs` ซ้ำทุก scenario ใช้ CSP ที่ server ส่งจริง ไม่ได้ inject เพิ่ม ผลอยู่ใน `evidence/round2/r2-*.json`
สคริปต์รอบนี้เพิ่ม 3 อย่าง: ปิด Chrome ด้วย `taskkill /PID <pid ของตัวเอง> /T`, ทดสอบ pagehide ระหว่างรอ prompt, และทดสอบ S3 โดยให้ `requestVideoFrameCallback` throw หลัง `camera.start()` สำเร็จ

| # | ระดับเดิม | สถานะ | หลักฐานจากการรันจริง |
|---|---|---|---|
| S1 telemetry | สูง | **ปิด** | `r2-telemetry.json` (preview + header CSP, เปิดกล้อง 65 วินาที): `connect-src https://odml.pa.googleapis.com/v1/log` ถูกบล็อก ×2, request ทั้ง 7 ตัวเป็น `localhost:4183`, สถานะ "กำลังติดตาม (GPU)", console ไม่มี error · `r2-network.json` (เปิดหน้าทิ้งไว้ 75 วินาที): มีแต่ same-origin · `r2-metaonly.json` (serve `dist/` ด้วย static server ที่ไม่ส่ง header ใดๆ ใช้ meta CSP อย่างเดียว): ถูกบล็อกเหมือนกัน, request ภายนอก 0, กล้อง live, GPU ทำงาน |
| S2 ซ่อนแท็บระหว่างรอ prompt | กลาง | **ปิด** | `r2-lifecycle.json`: e (visibilitychange ระหว่าง getUserMedia ช้า 1.5 วินาที) ทุก track `ended` · f (pagehide ระหว่างรอ) track `ended` และไม่มี error ขึ้นให้ผู้ใช้ · โค้ด `src/ui/session.js` `handleHidden` ใช้เงื่อนไข `isHidden() && camera` |
| S3 error หลัง start | ต่ำ | **ปิด** (รันจริงแล้ว รอบก่อนแค่อ่านโค้ด) | `r2-lifecycle.json` g: track `ended`, `srcObject` null, ปุ่มหยุดถูกซ่อน, error "เปิดหรือใช้กล้องไม่ได้ ลองใหม่อีกครั้ง (injected scheduler failure)" · โค้ด `session.js` catch → `stop('CAMERA_STOPPED')` |
| S4 pin โมเดล | ต่ำ | **ปิด** | `scripts/setup-assets.mjs:19-25` URL `float16/1/` + `MODEL_SHA256 fbc2a300…07cde1` + `MODEL_BYTES 7819105`, ไม่ตรงแล้วล้ม (ผมอ่านโค้ด ส่วนการรันกรณี hash ไม่ตรงเป็นของ Platform รอบ 5 ผมไม่ได้รันซ้ำ) |
| S5 ไม่มี CSP/header | ต่ำ | **ปิด** | `curl -skI https://localhost:4183/` → `Content-Security-Policy` (มี `frame-ancestors 'none'`), `Permissions-Policy: camera=(self), microphone=(), geolocation=()`, `Referrer-Policy: no-referrer`, `X-Content-Type-Options: nosniff` · `dist/index.html` มี meta CSP + `referrer=no-referrer` และไม่มี inline script/style |
| S6 LAN / cert เซ็นเอง | ข้อมูล | ยังเปิด (ยอมรับได้) | `vite.config.js` `host: true` เหมือนเดิม ต้องใช้เพื่อทดสอบมือถือ |
| S7 ข้อความไม่ให้สิทธิ์ | ข้อมูล | **ปิด** | `r2-denied.json`: "ไม่ได้รับสิทธิ์ใช้กล้อง: เปิดสิทธิ์กล้องให้เว็บนี้ในการตั้งค่าของเบราว์เซอร์ … แล้วกด "เริ่มกล้อง" อีกครั้ง", 0 track · `r2-nonrear.json`: "แอปนี้ใช้กล้องหลังเท่านั้น…", track `ended` |

**ตรวจซ้ำแล้วยังผ่าน**
- ปุ่มหยุด, ซ่อนแท็บ, pagehide, track ended → `ended` และไม่เปิดเองเมื่อกลับมา (`r2-lifecycle.json` a–d)
- dev fallback ไม่อยู่ใน prod: bundle มี `y5=!1`, `allowNonRear:y5`, `dev:y5`, `__ht` 0 จุด, UI ไม่มี toggle DEV
- `src/` ไม่มี fetch/XHR/WebSocket/sendBeacon/IndexedDB/localStorage/toDataURL/toBlob/getImageData/MediaRecorder/innerHTML/eval (grep แล้วไม่พบ)
- bundle มี `WebSocket`, `sendBeacon`, `indexedDB`, `localStorage`, `sessionStorage`, `toBlob`, `MediaRecorder`, `eval(`, `new Function` = 0 จุด
- `npm audit` = 0 และ `npm audit --omit=dev` = 0
- ข้อความ privacy ใน `index.html:15` ตรงกับความจริงแล้ว (บอกว่า build จริงบล็อกด้วย CSP)

**ไม่พบเรื่องใหม่ระดับต่ำขึ้นไป มีข้อสังเกตระดับข้อมูล**
- ตอน dev (`npm run dev`) ไม่มี CSP จึงยังส่ง telemetry ได้ ซึ่ง README บอกไว้แล้ว ห้ามเอา dev server ไปให้ผู้ใช้จริงใช้
- meta CSP อยู่ก่อน `<meta charset>` แต่ charset ยังอยู่ที่ byte 540 ซึ่งอยู่ใน 1024 byte แรกตามที่ spec กำหนด จึงไม่มีผล
- host จริงควรส่ง header ชุดเดียวกับ preview เพราะ `frame-ancestors` ใช้ใน meta ไม่ได้ (ทดสอบ meta อย่างเดียวแล้ว บล็อก telemetry ได้ แต่ไม่กัน clickjacking)

**ยังไม่ได้ตรวจ**
- มือถือจริง, iOS Safari, Android Chrome, prompt สิทธิ์จริง (ใช้ Chrome headless, กล้องปลอม และ event ที่ยิงเอง) และ CSP บน Safari
- ยังไม่ได้กด toggle และ slider ทุกตัวของ UI ภายใต้ CSP (ตลอดการรันไม่มี violation อื่นนอกจาก telemetry)
- รอบนี้ใช้กล้องปลอมแบบ default ที่ไม่มีมือในภาพ การติดตามมือจริงภายใต้ CSP อ้างอิงผลของ Platform รอบ 5 (ผมไม่ได้รันซ้ำ)

**การปิด process**: ปิดเฉพาะของที่ผมเปิดเอง โดยระบุ PID: Chrome ของสคริปต์ (pid 8008, 20312, 18988, 25432, 14128, 3852 ปิดด้วย `/T` ตาม PID), preview 4183 (pid 20852) และ static server 4184 (pid 18616) ตรวจหลังปิดแล้ว ไม่เหลือ Chrome ที่ใช้โปรไฟล์ `ht-sec-*` และพอร์ต 4173/4183/4184 ไม่มีใครฟังอยู่ ไม่ได้แตะ chrome.exe ตัวอื่น

---

# รายงานรอบแรก (ขั้น 4)

- วันที่: 2026-12-11 · ผู้ตรวจ: Security Senior
- ขอบเขต: `app/` (อ่านอย่างเดียว ไม่ได้แก้โค้ด) + `dist/` จาก `npm run build` + รันจริงบน `vite preview` (https://localhost:4173) ด้วย Chrome headless ผ่าน CDP
- หลักฐานรันจริง: `docs/security/evidence/` (`run.mjs` คือสคริปต์ทดสอบ, `*.json` คือผลแต่ละ scenario) รันซ้ำได้: `node run.mjs "<chrome.exe>" https://localhost:4173/ <network|nonrear|denied|lifecycle|telemetry|csp> [waitMs]`
- ข้อจำกัดของสคริปต์: ใช้กล้องปลอมของ Chrome และใช้ hook ในหน้าเว็บเพื่อปลอม `facingMode=environment`, ปลอม `document.hidden`, ยิง `pagehide` และ `ended` เอง ไม่ใช่มือถือจริง

## สรุป

| # | ความรุนแรง | เรื่อง | สถานะ |
|---|---|---|---|
| S1 | **สูง** | MediaPipe ส่ง telemetry ไป `https://odml.pa.googleapis.com/v1/log` ทุก ~60 วินาทีตอนรัน | ยืนยันด้วยการรันจริง |
| S2 | **กลาง** | ซ่อนแท็บระหว่างรอ getUserMedia ทำให้กล้องเปิดค้างในแท็บที่ซ่อนอยู่ | ยืนยันด้วยการรันจริง |
| S3 | ต่ำ | ถ้าโค้ดหลัง `camera.start()` throw จะไม่ได้ stop stream | อ่านโค้ด ยังไม่ได้รัน |
| S4 | ต่ำ | ดาวน์โหลดโมเดลจาก URL `latest` โดยไม่ตรวจ sha256 | อ่านโค้ด |
| S5 | ต่ำ | ไม่มี CSP และ security header | ยืนยันด้วย `curl -I` |
| S6 | ข้อมูล | dev/preview server เปิดให้ทั้ง LAN เข้าถึง และใช้ cert ที่เซ็นเอง | อ่าน config |
| S7 | ข้อมูล | ข้อความตอนผู้ใช้ไม่ให้สิทธิ์กล้องแสดงชื่อ error ดิบ (`NotAllowedError`) | ยืนยันด้วยการรันจริง |

ผ่าน: ไม่มีโค้ดของแอปที่อัปโหลดหรือบันทึกภาพ, dev fallback กล้องหน้าไม่หลุดเข้า production, การปฏิเสธกล้องที่ไม่ใช่กล้องหลังทำงาน, ปุ่ม stop / ซ่อนแท็บ / pagehide / track ended ปิดกล้องครบ, `npm audit` 0 รายการ

---

## S1 (สูง) MediaPipe ส่ง telemetry ไปที่ Google ตอนรัน

**หลักฐาน**
- `evidence/network.json`: แค่เปิดหน้า โดยยังไม่เปิดกล้อง ที่ t≈61.3 วินาทีมี `OPTIONS` และ `POST https://odml.pa.googleapis.com/v1/log` นอกนั้นทุก request เป็น `https://localhost:4173` ทั้งหมด
- `evidence/telemetry.json`: ตอนเปิดกล้องและกำลังติดตาม POST ก็ยังเกิด, body ยาว 90 ตัวอักษร, header มี `x-goog-api-key`, `Referer`, `User-Agent`, `sec-ch-ua*`
- ใน bundle `dist/assets/index-*.js` (มาจาก `@mediapipe/tasks-vision` 1.3.0): ทุก task ที่สร้างจะมี logger (`new Yl(...)` → `new Wl(apiKey)`) ที่ `setInterval(flush, 6e4)` และ `close()` ก็เรียก flush ด้วย ส่ง `POST` แบบ `application/x-protobuf` พร้อม `x-goog-api-key` ไปที่ URL ข้างบน
- `node_modules/@mediapipe/tasks-vision/vision.d.ts`: ค้นคำว่า analytic/telemetry/usage แล้วไม่พบ option สำหรับปิด

**ผลกระทบ**
- ขัดกับข้อกำหนดที่ว่าตอนรันต้องไม่ติดต่อภายนอก และขัดกับข้อความบนหน้าจอ `index.html:15` ที่บอกว่า "ไม่ส่งออกไปที่ไหน"
- **ไม่ใช่ภาพกล้อง**: body มีขนาด 90 ตัวอักษร และโค้ดสร้าง payload (`Jl`) ใส่เฉพาะชนิด task, running mode, ตัวนับ และค่าเวลา latency แต่ Google ก็ยังได้ IP ของผู้ใช้, User-Agent, และ Referer ซึ่งมี origin ของเครื่อง dev (เช่น `https://192.168.1.106:5173/`)

**ข้อเสนอแก้**
1. ใส่ CSP `connect-src 'self'` (ดู §CSP) **ตรวจแล้วว่าใช้ได้**: `evidence/csp.json` ใส่ CSP ใน response ของเอกสาร แล้วไม่มี request ข้าม origin เลย, violation มีอย่างเดียวคือ `connect-src https://odml.pa.googleapis.com/v1/log`, แอปยังโหลด wasm/โมเดลได้และติดตามด้วย GPU ตามปกติ เมื่อ fetch ล้ม logger ของ MediaPipe ตั้ง `error` แล้วหยุด interval ไปเอง
2. ใส่ `<meta name="referrer" content="no-referrer">` เพื่อกันกรณีมี request หลุดออกไป
3. ห้าม patch โค้ด vendor แบบเงียบๆ ถ้าจะ patch ต้องให้ Dev Lead ตัดสินและบันทึกไว้
4. แก้ข้อความใน UI และ README ให้ตรงกับความจริงจนกว่าจะบล็อกได้

## S2 (กลาง) กล้องเปิดค้างในแท็บที่ซ่อน ถ้าซ่อนแท็บระหว่างรอ getUserMedia

**หลักฐาน**
- `src/main.js:311-316`: handler ของ `visibilitychange` และ `pagehide` จะ stop เฉพาะเมื่อ `running` เป็นจริง
- `src/main.js:273-275`: `running = true` ถูกตั้งหลัง `await camera.start()` เสร็จแล้ว ช่วงที่รอ prompt สิทธิ์หรือรออุปกรณ์เปิด `running` ยังเป็น false
- `evidence/lifecycle.json` ขั้น e (หน่วง getUserMedia 1.5 วินาที แล้วซ่อนแท็บระหว่างนั้น): `e_hiddenDuringPrompt_tracks` ตัวสุดท้ายเป็น `"live"`, `e_documentHidden: true` แปลว่ากล้องทำงานในขณะที่ผู้ใช้มองไม่เห็นหน้า และไม่มี event ไหนมาปิดจนกว่าจะสลับแท็บอีกรอบ

**ผลกระทบ**: ไฟกล้องติดอยู่โดยผู้ใช้ไม่ได้ดูหน้าแอป ผิดข้อกำหนดเรื่องปิดกล้องทุกทาง บนมือถือเกิดได้เมื่อผู้ใช้สลับแอประหว่าง prompt

**ข้อเสนอแก้ (ที่ต้นเหตุ)**: ให้เงื่อนไขอิงที่ "มีกล้องอยู่" ไม่ใช่ "กำลังรัน" เช่น `if (document.hidden && camera) stopCamera('CAMERA_STOPPED')` และทำแบบเดียวกันกับ `pagehide` `camera.stop()` เพิ่ม `generation` อยู่แล้ว ทำให้ getUserMedia ที่ค้างอยู่ปิด track ทันทีที่ได้ (`src/camera/index.js:142-146`) และเมื่อ start ล้ม `startCamera` จะเข้า catch ตามปกติ ควรเพิ่ม test สำหรับกรณีนี้

## S3 (ต่ำ) stream หลุดถ้ามี error หลัง camera.start() สำเร็จ

- `src/main.js:273-289`: ถ้า `ui.setCameraInfo`, `updateViewport` หรือ `scheduler.start()` throw หลังได้ stream แล้ว catch จะตั้ง `camera = null` แต่ไม่เรียก `camera.stop()` ทำให้ track ยัง live, ไม่มีทางปิดจาก UI, และ `running` ค้างเป็น true
- ยังไม่ได้รันจริง (โอกาสเกิดต่ำ)
- แก้: ใน catch เรียก `camera?.stop()` และตั้ง `running = false` ก่อนล้างค่า หรือเรียก `stopCamera('CAMERA_STOPPED')` ตรงๆ

## S4 (ต่ำ) โมเดลไม่ได้ pin เวอร์ชันและไม่ตรวจ hash

- `scripts/setup-assets.mjs:65-66` ดาวน์โหลดจาก `.../float16/latest/hand_landmarker.task`, `:110-124` ตรวจแค่ขนาด ≥1MB และมี zip header, `:152` log sha256 แต่ไม่เทียบกับค่าที่คาดไว้
- ความเสี่ยง: เป็นเรื่องตอน install ไม่ใช่ตอนรัน, ไฟล์อาจเปลี่ยนเงียบๆ เมื่อ Google อัปเดต `latest` (ผลแม่นยำเปลี่ยนโดยไม่มีใครรู้) หรือถูกแทนที่ระหว่างทาง (HTTPS ช่วยลดได้มาก)
- แก้: ล็อก URL เป็นเวอร์ชันที่ระบุ และใส่ `EXPECTED_SHA256` (ค่าที่ Platform บันทึกไว้คือ `fbc2a300…07cde1`, ขนาด 7,819,105 bytes) ถ้าไม่ตรงให้ fail ส่วน wasm คัดลอกจาก npm package ที่มี integrity ใน lockfile อยู่แล้ว

## S5 (ต่ำ) ไม่มี CSP / security header

- `curl -skI https://localhost:4173/` คืนแค่ `Vary`, `Content-Type`, `Cache-Control`, `Etag` ไม่มี CSP, `Permissions-Policy`, `X-Content-Type-Options`, `Referrer-Policy`
- `dist/index.html` ไม่มี meta CSP
- แก้: ดู §CSP ด้านล่าง

## S6 (ข้อมูล) dev/preview server เปิดให้ทั้ง LAN เข้าถึง

- `vite.config.js:9,13` `host: true` ทำให้ bind ทุก interface (log: `Network: https://192.168.1.106:4173/`) ต้องใช้เพื่อทดสอบมือถือ แต่ทุกเครื่องในวงเดียวกันเข้าถึงได้ รวมถึง dev server ที่เสิร์ฟ source
- cert ที่เซ็นเองทำให้ผู้ใช้ชินกับการกดผ่านคำเตือน
- ตรวจแล้ว: request ที่มี `Origin: https://evil.example` ไม่ได้ header `Access-Control-Allow-Origin` กลับมา
- แนะนำ: เปิด server เฉพาะบนเครือข่ายที่ไว้ใจได้ และปิดทันทีหลังทดสอบ ส่วน production ควรใช้ cert จริง

## S7 (ข้อมูล) ข้อความตอนไม่ให้สิทธิ์กล้อง

- `evidence/denied.json`: `error: "เปิดกล้องไม่ได้: NotAllowedError"`, ไม่มี track, `srcObject` เป็น null ด้านความปลอดภัยถูกต้อง แต่ผู้ใช้ไม่รู้ว่าต้องไปเปิดสิทธิ์ที่ไหน
- แนะนำ (UX): แปลงรหัส `PERMISSION_DENIED` เป็นข้อความแนะนำวิธีเปิดสิทธิ์ใน site settings ของเบราว์เซอร์ และห้ามขอสิทธิ์ซ้ำเองแบบอัตโนมัติ

---

## รายการที่ผ่าน (พร้อมหลักฐาน)

**ไม่อัปโหลดหรือบันทึกภาพ**
- ใน `src/` ทั้งหมด ไม่มี `fetch(`, `XMLHttpRequest`, `WebSocket`, `sendBeacon`, `indexedDB`, `localStorage`, `sessionStorage`, `toDataURL`, `toBlob`, `getImageData`, `MediaRecorder`, `captureStream`, `createObjectURL`, `innerHTML`, `eval` (ค้นด้วย grep แล้วไม่พบเลย)
- ใน `dist/assets/index-*.js`: `fetch(` 7 จุดเป็นของ loader และ logger ของ MediaPipe (S1), `toDataURL` 1 จุดเป็น `ImageUtils.getDataURL` ของ three.js ที่แอปไม่ได้เรียก, `readPixels`/`getImageData` อยู่ภายใน MediaPipe และ three ใช้ประมวลผลบน GPU ไม่ได้ส่งออก ส่วน `WebSocket`, `sendBeacon`, `indexedDB`, `localStorage`, `sessionStorage`, `toBlob`, `MediaRecorder`, `eval(`, `new Function` มี 0 จุด
- UI เขียนข้อความด้วย `textContent` ทั้งหมด (`src/ui/dashboard.js:30,211`) ข้อความ error จึงไม่เป็นช่อง XSS

**ไม่โหลดจาก CDN ตอนรัน** (ยกเว้น S1)
- `dist/index.html` อ้างแค่ `/assets/*`, wasm/โมเดลอยู่ที่ `dist/wasm`, `dist/models`, ใน bundle มี URL ภายนอกจริงอยู่ที่เดียวคือ `odml.pa.googleapis.com` ที่เหลือเป็น URL ในคอมเมนต์หรือ namespace
- `evidence/network.json`: ใน 75 วินาที request ทั้งหมดเป็น same-origin ยกเว้น telemetry

**สิทธิ์กล้อง**
- ขอเฉพาะ video, `audio: false` (`src/camera/index.js:129-138`), เช็ก `isSecureContext` ก่อน (`:119`), แปลง error ครบ (`:24-39`)
- denied → error, 0 track (`evidence/denied.json`)

**กล้องหลังเท่านั้น / dev fallback ไม่หลุดเข้า prod**
- `src/camera/index.js:153`, `src/main.js:116,260` บังคับด้วย `DEV &&`
- ใน bundle: `f5=!1` และ `createCameraEngine(..., {allowNonRear:f5})` แปลว่าค่าเป็น false ตายตัว, `__ht` 0 จุด, ข้อความ toggle DEV ยังอยู่ใน bundle แต่ไม่ถูกแสดงเพราะ `dev:f5` (dead code ไม่มีผล)
- รันจริง: `devToggle:false`, `devHandle:"undefined"`, กล้องปลอม (facingMode unknown) ถูกปฏิเสธ `"ไม่ใช่กล้องหลัง (facingMode = unknown)"`, track `ended`, `srcObject` null (`evidence/nonrear.json`)

**ปิดกล้องครบทุกทาง** (`evidence/lifecycle.json`)
- ปุ่มหยุด: live → `ended`
- ซ่อนแท็บ: `ended` และไม่เปิดใหม่เองเมื่อกลับมา (`b_autoRestartedAfterVisible: 0`)
- pagehide: `ended`
- track ended จากภายนอก: `ended`, `srcObject` null, มีข้อความ error
- ข้อยกเว้นคือ S2 (ระหว่างรอ prompt) และ S3 (error หลัง start)

**Dependencies**
- `npm audit` → `found 0 vulnerabilities`, `npm audit --omit=dev` → `found 0 vulnerabilities` (2026-12-11)
- `package-lock.json`: 65 แพ็กเกจ มี `integrity` ครบทุกตัว, ทุกตัวมาจาก `registry.npmjs.org`, มี install script ตัวเดียวคือ `fsevents` (optional เฉพาะ macOS), เวอร์ชันใน `package.json` เป็น exact ทั้งหมด
- `postinstall` ของโปรเจกต์ (`scripts/setup-assets.mjs`) ดาวน์โหลดจาก Google Storage ผ่าน HTTPS (S4)

---

## CSP ที่แนะนำ (production)

ตรวจกับ build จริงแล้วใน Chrome (`evidence/csp.json`): แอปโหลดได้, กล้อง+GPU ทำงาน, violation มีแค่ telemetry ที่ตั้งใจบล็อก

```
Content-Security-Policy:
  default-src 'none';
  script-src 'self' 'wasm-unsafe-eval';
  worker-src 'self' blob:;
  connect-src 'self';
  img-src 'self' data: blob:;
  style-src 'self';
  media-src 'self' blob: mediastream:;
  font-src 'self';
  manifest-src 'self';
  object-src 'none';
  base-uri 'none';
  form-action 'none';
  frame-ancestors 'none'
Permissions-Policy: camera=(self), microphone=(), geolocation=()
Referrer-Policy: no-referrer
X-Content-Type-Options: nosniff
```

- `'wasm-unsafe-eval'` ต้องมีเพื่อ compile wasm ของ MediaPipe ไม่ต้องใช้ `'unsafe-eval'`
- ส่งเป็น HTTP header ของ host จริง ถ้า host ตั้ง header ไม่ได้ ให้ใส่เป็น `<meta http-equiv>` เฉพาะตอน build (meta ไม่รองรับ `frame-ancestors`) **ห้ามใส่ตอน dev** เพราะ HMR ของ Vite ใช้ inline script และ websocket
- `worker-src` เผื่อไว้สำหรับงาน Web Worker ที่อาจทำในอนาคต ตอนนี้ยังไม่ได้ใช้

## สิ่งที่ตรวจไม่ได้หรือยังไม่ได้ตรวจ

- **มือถือจริง** (iOS Safari, Android Chrome): prompt สิทธิ์จริง, พฤติกรรมตอนสลับแอป/ล็อกจอ, bfcache, facingMode จริง ทั้งหมดทดสอบด้วย Chrome headless บนคอม และใช้ event ที่ยิงเอง
- เนื้อหา payload ของ telemetry ไม่ได้ decode protobuf: ที่บอกว่าไม่ใช่ภาพอนุมานจากขนาด 90 ตัวอักษรและจากโค้ดที่สร้าง payload
- ยังไม่ได้ค้นเอกสาร upstream ของ MediaPipe ว่ามีวิธีปิด telemetry อย่างเป็นทางการหรือไม่ (ค้นใน d.ts แล้วไม่พบ)
- CSP ทดสอบใน Chrome อย่างเดียว ยังไม่ได้ลอง Safari, และยังไม่ได้เปิดทุก panel หรือ toggle ของ UI ภายใต้ CSP
- S3 ยังไม่ได้จำลอง error จริง
- การถอนสิทธิ์กล้องจริงระหว่างใช้งาน (จำลองด้วย event `ended`)
- dev server (`npm run dev`) ตรวจเฉพาะ config ไม่ได้ทดสอบการเข้าถึงไฟล์ผ่าน `/@fs/` อย่างละเอียด
- ไม่มี CHARTER.md ที่ `Shared/dev-team/` จึงยึดตามคำสั่งงาน
