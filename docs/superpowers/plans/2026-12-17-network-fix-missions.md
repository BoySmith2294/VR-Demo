# ด่านซ่อมเน็ต (Network Fix Missions) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** เปลี่ยนด่านเครือข่ายจากรอบเสียบสายรอบเดียว เป็น 5 ภารกิจ "เครือข่ายเสีย → ส่งแพ็กเก็ตดูว่าหยุดที่ไหน → ดูข้างในอุปกรณ์ → ซ่อมด้วยมือ → ได้ดาว"

**Architecture:** ตัวจำลองเครือข่ายขนาดเล็กแบบ pure (`net-sim.js`) ให้ `trace` และ `applyAction`; ภารกิจเป็นข้อมูล (`net-missions.js`); การนับเวลา/action/ดาวและการเก็บผล (`net-progress.js`); `network-level.js` ต่อทั้งหมดเข้ากับท่ามือ; `network-stage.js` วาดอุปกรณ์ ลูกแพ็กเก็ต และการ์ดที่ลากได้ รอบเสียบสายเดิม (`network-game.js`) คงไว้เป็นภารกิจ 0

**Tech Stack:** JavaScript ESM, three 0.187, vitest 5 (`npm test` = `vitest run`), Node ≥ 20.19

**Spec:** `docs/superpowers/specs/2026-12-17-network-fix-missions-design.md`

## Global Constraints

- อินพุตมีแค่: หยิกสั้น (`tap`), หยิกค้าง (`holdStart`/`holdEnd`), ปุ่มเมนูของด่าน (`menuItems`/`menu`) — ไม่เพิ่มท่าใหม่
- ทุกอย่างวาดในโค้ด ไม่เพิ่มไฟล์โมเดล ฟอนต์ texture หรือ dependency; ไม่มี request ออกนอกเครื่อง
- ข้อความ UI ภาษาไทย ศัพท์เทคนิคเป็นอังกฤษ (VLAN, Gateway, ACL, Trunk); ข้อความการ์ด/คำใบ้ไม่เกิน 1 บรรทัด เรื่องภารกิจไม่เกิน 2 บรรทัด
- กติกาและ level เป็น pure ทดสอบใน node; stage ทดสอบใน node แบบ `document: null` เหมือน `tests/frontend-network.test.js`
- ภารกิจหนึ่งมีอุปกรณ์ในฉากไม่เกิน 5 ชิ้น
- ทุกอุปกรณ์และของที่หยิบได้เป็นเมช 3D ใน three.js (ไม่ใช่ภาพ 2D/HTML ซ้อนจอ); แผงลอยสไตล์ macOS กระจกใส น้ำเงิน-ขาว (`#0b1b33` ตัวอักษร, `#0060df` สีหลัก) ตามสเปก §5.5 — ถ้า `MeshPhysicalMaterial` ทำ fps < 30 บนมือถือ ใช้พื้นขาวโปร่งแทน
- สิ่งที่หยิบได้ "ลอยมาที่นิ้ว" และมีระยะ snap กว้างแบบสายในขั้น 30 (`NET.snapTarget` 0.045 m, `NET.releaseIn` 0.07 m)
- ดาว: ผ่าน = 1, เวลา ≤ `parMs` = +1 (ไม่ได้ถ้าใช้คำใบ้), action ≤ `parActions` = +1
- storage คีย์เดียว `vr-demo.netfix.v1` เก็บ `{ [missionId]: { bestStars, bestMs } }`

## Review Focus

1. ส่งแพ็กเก็ตซ้ำ ๆ หรือส่งระหว่างลูกแพ็กเก็ตยังวิ่งอยู่ → ไม่นับเป็น action, แอนิเมชันเก่าถูกยกเลิกแล้วเริ่มใหม่ (Task 6, Task 7)
2. วางการ์ด/ป้ายลงค่าที่เหมือนเดิม หรือวางนอกเป้า → ไม่นับ action, ของกลับที่เดิม (Task 2, Task 6)
3. `localStorage` ใช้ไม่ได้หรือมี JSON เสีย (iPhone โหมดส่วนตัว) → เล่นได้ปกติ แค่ไม่จำผล (Task 4)
4. มือหายระหว่างถือการ์ด หรือออกจากด่านกลางภารกิจ → การ์ดกลับที่, ไม่มีของค้างที่นิ้ว, กลับเข้ามาภารกิจเริ่มใหม่สะอาด (Task 6)
5. "ซ่อม" ด้วยการเปิดทุกอย่าง (ใส่ทุก VLAN ใน trunk, permit ทุกกฎ) → ภารกิจ 3 และ 5 ต้องไม่ผ่าน (Task 3)

---

### Task 1: ตัวจำลองเครือข่ายและ `trace`

**Files:**
- Create: `src/ui/net-sim.js`
- Test: `tests/net-sim.test.js`

**Interfaces:**
- Produces:
  ```js
  /** @typedef {{kind:'pc'|'server', ip:string, mask:number, gateway:string, group?:'staff'|'guest'}} Host  port name ของ host คือ 'eth0' */
  /** @typedef {{mode:'access', vlan:number} | {mode:'trunk', allowed:number[]}} SwitchPort */
  /** @typedef {{kind:'switch', ports: Record<number, SwitchPort>}} Switch */
  /** @typedef {{action:'permit'|'deny', src:'staff'|'guest'|'any'}} AclRule */
  /** @typedef {{kind:'router', ifaces: Record<string, {ip:string, mask:number}>, acl?: AclRule[]}} Router */
  /** @typedef {{devices: Record<string, Host|Switch|Router>, links: {a:[string, string|number], b:[string, string|number]}[]}} NetState */
  /** @typedef {'no_link'|'no_gateway'|'vlan_mismatch'|'trunk_not_allowed'|'no_route'|'acl_denied'|'no_path'} StopReason */
  /** @typedef {{device:string, port?:string|number}} Hop */
  /** @typedef {{ok:true, hops:Hop[]} | {ok:false, hops:Hop[], stop:{device:string, reason:StopReason}}} TraceResult */
  export function trace(state: NetState, from: string, to: string): TraceResult
  export function inSubnet(ip: string, net: string, mask: number): boolean
  ```

- [ ] **Step 1: Write the failing tests** — fixture `lan()` ใน test: `pc1` (192.168.10.11/24, gw .10.1, staff) — `sw1` port 1 access VLAN 10; `srv1` (192.168.30.5/24, gw .30.1) — `sw1` port 6 access VLAN 30; `r1` iface `v10` 192.168.10.1/24 — `sw1` port 7 access 10; `r1` iface `v30` 192.168.30.1/24 — `sw1` port 8 access 30
  - `it('reaches across the router')`: `trace(lan(),'pc1','srv1')` → `ok: true`, `hops.map(h=>h.device)` เท่ากับ `['pc1','sw1','r1','sw1','srv1']`
  - `it('no cable on the host')`: ลบลิงก์ของ pc1 → `stop` = `{device:'pc1', reason:'no_link'}`
  - `it('gateway nobody answers')`: pc1.gateway = '192.168.10.254' → `{device:'pc1', reason:'no_gateway'}`
  - `it('host port in the wrong VLAN')`: sw1 port 1 = access 20 → `{device:'sw1', reason:'vlan_mismatch'}`
  - `it('trunk does not carry the VLAN')`: ตั้ง `sw1`→`sw2` ผ่าน trunk port 8↔8 allowed `[10,20]`, srv1 อยู่ sw2 VLAN 30, router อยู่ sw1 → `{device:'sw2', reason:'trunk_not_allowed'}` (สวิตช์ที่ปฏิเสธเฟรมขาเข้า)
  - `it('ACL first match wins, empty list permits, non-empty list ends in implicit deny')`: r1.acl `[{deny,guest},{permit,any}]` — guest PC → `acl_denied` ที่ `r1`; staff PC → ok; acl `[{permit,'staff'}]` แล้ว guest → `acl_denied`
  - `it('no interface for the destination subnet')`: srv1 = 192.168.40.5 → `{device:'r1', reason:'no_route'}`

- [ ] **Step 2: Run** `npx vitest run tests/net-sim.test.js` — Expected: FAIL, cannot find module

- [ ] **Step 3: Implement `trace` และ `inSubnet` ใน `src/ui/net-sim.js`** ตามลำดับนี้ (เป็นอัลกอริทึมที่ test ไม่ได้บังคับรายละเอียด):
  ```
  host phase (ที่ from): ไม่มีลิงก์ที่ eth0 → no_link
    target = to.ip ถ้า inSubnet(to.ip, from.ip, mask) ไม่งั้น from.gateway
  l2(startDev, startPort, vlan|null, targetIp):  BFS บนลิงก์
    เข้าสวิตช์ทาง access port: vlan = port.vlan (ถ้าเฟรมมี vlan อยู่แล้วและไม่เท่ากัน → จด vlan_mismatch ที่สวิตช์นั้น)
    เข้าทาง trunk: vlan ต้องอยู่ใน allowed ไม่งั้นจด trunk_not_allowed ที่สวิตช์นั้น
    ออกจากสวิตช์: access port ที่ vlan เท่ากัน, trunk ที่ allowed มี vlan
    ปลายทาง = host ที่ ip == targetIp หรือ router iface ที่ ip == targetIp
    หาไม่เจอ: คืนเหตุผลที่จดไว้ตัวแรก ถ้ามี; ไม่งั้น host phase ไป gateway → no_gateway ที่ from, ไป host → no_path ที่สวิตช์สุดท้าย
    ถ้า target ต่ออยู่สวิตช์เดียวกันแต่คนละ vlan → vlan_mismatch ที่สวิตช์นั้น
  router phase: acl (ถ้ามีรายการ) จับกฎแรกที่ src ตรง group หรือ 'any'; ไม่มีกฎตรง → deny; deny → acl_denied
    หา iface ที่ inSubnet(to.ip) ไม่เจอ → no_route; แล้ว l2 จาก iface นั้นไป to.ip
  hops = เส้นทางจาก parent pointer ของ BFS ต่อกันทุกช่วง (อุปกรณ์ซ้ำติดกันรวมเป็นหนึ่ง)
  ```
  Router ไม่มี ACL ระหว่าง subnet ที่ไม่ได้ข้าม router (ภายใน VLAN เดียวกันไม่ผ่าน ACL)

- [ ] **Step 4: Run** `npx vitest run tests/net-sim.test.js` — Expected: 7 passed

- [ ] **Step 5: Commit** `git add src/ui/net-sim.js tests/net-sim.test.js && git commit -m "net-sim: small network model and trace"`

### Task 2: การกระทำซ่อม (`applyAction`) และตัวตรวจภารกิจ

**Files:**
- Modify: `src/ui/net-sim.js`
- Test: `tests/net-sim.test.js`

**Interfaces:**
- Consumes: `NetState`, `trace` (Task 1)
- Produces:
  ```js
  /** @typedef {{type:'plug', device:string, port:string|number, toDevice:string, toPort:string|number}
   *  | {type:'set_gateway', device:string, gateway:string}
   *  | {type:'set_access_vlan', device:string, port:number, vlan:number}
   *  | {type:'toggle_trunk_vlan', device:string, port:number, vlan:number}
   *  | {type:'move_acl', device:string, from:number, to:number}
   *  | {type:'flip_acl', device:string, index:number}} FixAction */
  /** @typedef {Partial<Record<FixAction['type'], string[]>>} Fixables  type → device ids ที่อนุญาต */
  export function applyAction(state: NetState, action: FixAction, fixables: Fixables):
    {ok:true, state:NetState, changed:boolean} | {ok:false, reason:'not_allowed'|'bad_target'}
  /** @typedef {{from:string, to:string, expect:'reach'|'blocked'}} Check */
  export function checkMission(state: NetState, checks: Check[]): {pass:boolean, results:{check:Check, trace:TraceResult, ok:boolean}[]}
  ```

- [ ] **Step 1: Write the failing tests**
  - `it('applyAction never mutates the input')`: `structuredClone` ก่อน เทียบ `toEqual` หลัง
  - `it('plug moves the cable end attached to device/port to toDevice/toPort')`: ย้ายปลายสาย pc1 จาก sw1:2 ไป sw1:1 → ลิงก์ใหม่เป็น `{a:['pc1','eth0'], b:['sw1',1]}`, `changed:true`; ไปพอร์ตที่มีสายอยู่แล้ว → `{ok:false, reason:'bad_target'}`
  - `it('same value is not a change')`: `set_gateway` เป็นค่าเดิม → `{ok:true, changed:false}`
  - `it('only fixables are allowed')`: `set_gateway` บน `srv1` เมื่อ fixables `{set_gateway:['pc1']}` → `{ok:false, reason:'not_allowed'}`
  - `it('move_acl / flip_acl / toggle_trunk_vlan')`: move 1→0 สลับลำดับ; flip permit↔deny; toggle เพิ่ม/เอาออกจาก allowed และเรียงเลขเสมอ
  - `it('checkMission needs every check')`: reach ผ่าน + blocked ไม่ผ่าน → `pass:false`; `results[i].ok` ตรงตามแต่ละอัน

- [ ] **Step 2: Run** `npx vitest run tests/net-sim.test.js` — Expected: FAIL (6 new)
- [ ] **Step 3: Implement `applyAction` และ `checkMission`** — clone ด้วย `structuredClone` แล้วแก้สำเนา; `blocked` ผ่านเมื่อ `trace.ok === false`
- [ ] **Step 4: Run** same — Expected: all pass
- [ ] **Step 5: Commit** `git commit -m "net-sim: fix actions and mission checks"`

### Task 3: ข้อมูลภารกิจ 1–5 และข้อความเหตุผล

**Files:**
- Create: `src/ui/net-missions.js`
- Test: `tests/net-missions.test.js`

**Interfaces:**
- Consumes: `NetState`, `Fixables`, `Check`, `StopReason`, `applyAction`, `checkMission`, `trace`
- Produces:
  ```js
  /** @typedef {{id:string, title:string, story:string, goal:string, start:NetState, checks:Check[], send:{from:string,to:string},
   *   parMs:number, parActions:number, fixables:Fixables, hint:string, layout:Record<string,{x:number,y:number}>}} Mission */
  export const MISSIONS: readonly Mission[]   // ids: 'm1-cable','m2-gateway','m3-vlan','m4-trunk','m5-acl'
  export const REASON_TEXT: Record<StopReason, string>  // หนึ่งบรรทัดภาษาไทย เช่น no_link: 'ไม่มีสายต่ออยู่ที่ช่องนี้'
  export function insideText(state: NetState, deviceId: string, stop?: {device:string, reason:StopReason}): string
  ```
  `layout` = ตำแหน่ง root-local ของอุปกรณ์ (x, y เมตร) ให้ stage วาง; `send` = คู่ที่ปุ่ม "ส่งแพ็กเก็ต" ใช้

- [ ] **Step 1: Write the failing tests**
  - `it('every mission starts broken')`: `checkMission(m.start, m.checks).pass === false` ทุกภารกิจ
  - `it('the intended fix passes within parActions')`: ในไฟล์ test มีตาราง `SOLUTIONS` ต่อ id (m1: plug pc1 ไปพอร์ต VLAN ที่ถูก; m2: set_gateway; m3: set_access_vlan พอร์ตพนักงาน; m4: toggle_trunk_vlan 30 บน trunk ขาเข้า; m5: move_acl 1→0) → ใช้ `applyAction` ทีละอัน, ทุกอันต้อง `ok`, ผลสุดท้าย `pass:true`, จำนวน ≤ `parActions`
  - `it('opening everything does not pass m3 and m5')`: m3 ตั้งพอร์ตแขกเป็น VLAN พนักงานด้วย → `pass:false`; m5 flip ทุกกฎเป็น permit → `pass:false`
  - `it('at most 5 devices, every device has a layout, texts are one line')`: `Object.keys(start.devices).length <= 5`; ไม่มี `\n` ใน `goal`, `hint`, `REASON_TEXT`; `story` ไม่เกิน 1 ตัว `\n`
  - `it('insideText names the stop reason at the stopped device, settings elsewhere')`: ที่ `stop.device` คืน `REASON_TEXT[reason]`; PC อื่นคืนสตริงที่มี IP และ Gateway; สวิตช์คืนสตริงที่มี VLAN ของพอร์ต

- [ ] **Step 2: Run** `npx vitest run tests/net-missions.test.js` — Expected: FAIL
- [ ] **Step 3: Write `src/ui/net-missions.js`** ตามตารางภารกิจในสเปก §5.2 (เรื่อง/ชื่อร่างตามสเปก ถ้อยคำเป็นของผู้สร้าง); `parMs` เริ่มต้น m1 60 000, m2 90 000, m3 120 000, m4 150 000, m5 180 000; `parActions` = จำนวน action ใน SOLUTIONS + 1 (ค่าเริ่ม ปรับหลังเล่นทดสอบ Task 9)
- [ ] **Step 4: Run** same — Expected: 5 passed
- [ ] **Step 5: Commit** `git commit -m "net-missions: five broken networks and reason texts"`

### Task 4: รอบภารกิจ ดาว และการเก็บผล

**Files:**
- Create: `src/ui/net-progress.js`
- Test: `tests/net-progress.test.js`

**Interfaces:**
- Consumes: `Mission`, `FixAction`, `applyAction`, `checkMission`, `trace`
- Produces:
  ```js
  export function createMissionRun(mission: Mission, opts?: {now?: () => number}): {
    state(): NetState,
    act(a: FixAction): {ok:boolean, changed:boolean, passed:boolean},  // นับ action เฉพาะ changed; เริ่มนาฬิกาที่ act แรกหรือ send แรก
    send(): TraceResult,                                               // ไม่นับ action
    useHint(): string,
    getState(): {actions:number, elapsedMs:number, hintUsed:boolean, passed:boolean, stars:0|1|2|3},
    reset(): void,
  }
  export function starsFor(r: {passed:boolean, elapsedMs:number, actions:number, hintUsed:boolean}, m: Mission): 0|1|2|3
  export const PROGRESS_KEY = 'vr-demo.netfix.v1'
  export function createProgressStore(storage: Pick<Storage,'getItem'|'setItem'> | null): {
    get(id: string): {bestStars:number, bestMs:number} | null,
    record(id: string, stars: number, ms: number): void,   // เก็บดาวสูงสุด และเวลาต่ำสุดในบรรดารอบที่ผ่าน
  }
  ```

- [ ] **Step 1: Write the failing tests**
  - `it('stars: pass, par time, par actions; hint drops the time star')`: ตารางกรณีของ `starsFor` 0/1/2/3
  - `it('clock stops when passed; send and unchanged acts do not count')`
  - `it('store keeps the best and survives bad storage')`: storage ปลอมที่ `getItem` คืน `'{oops'` → `get` คืน null ไม่ throw; storage ที่ `setItem` throw → `record` ไม่ throw; `null` storage ใช้ได้; record 2 ดาวแล้ว 1 ดาว → ยังเป็น 2, เวลาเก็บอันต่ำสุด
- [ ] **Step 2: Run** `npx vitest run tests/net-progress.test.js` — Expected: FAIL
- [ ] **Step 3: Implement** ใน `src/ui/net-progress.js`
- [ ] **Step 4: Run** same — Expected: pass
- [ ] **Step 5: Commit** `git commit -m "net-progress: mission run, stars, saved bests"`

### Task 5: สัญญา stage ใหม่ + โหมดภารกิจใน `network-level.js` (ส่งแพ็กเก็ต, ข้างในอุปกรณ์, เมนู)

**Files:**
- Modify: `src/ui/network-level.js`
- Test: `tests/frontend-network-missions.test.js` (ใหม่, ใช้ stage ปลอม)

**Interfaces:**
- Consumes: `MISSIONS`, `insideText`, `createMissionRun`, `createProgressStore`
- Produces (เพิ่มใน `NetStage` typedef; Task 7–8 ทำให้ stage จริงมีครบ):
  ```js
  showMission(m: Mission | null, state: NetState): void          // null = กลับไปรอบเสียบสาย (ภารกิจ 0)
  setNetState(state: NetState): void                              // วาดค่าใหม่หลัง act
  playPacket(hops: Hop[], stop?: {device:string}): void           // เรียกซ้ำ = ยกเลิกอันเก่าเริ่มใหม่
  showInside(deviceId: string, text: string): void
  setStars(stars: number, best: number | null): void
  ```
  เมนูของด่านเพิ่ม: `net_send` 'ส่งแพ็กเก็ต', `net_hint` 'คำใบ้', `net_next` 'ภารกิจถัดไป' (วน 0→1→…→5→0); `net_reset` เริ่มภารกิจปัจจุบันใหม่ — คง `NET_MENU_IDS` เป็น export และเพิ่ม id ใหม่เข้าไป
  `createNetworkLevel` รับ option ใหม่ `storage?: Pick<Storage,'getItem'|'setItem'> | null` (main.js ส่ง `globalThis.localStorage` ใน try/catch)
  `tap(h)` เมื่อ `h.kind === 'device'` → cue ข้อความจาก `insideText` และเรียก `stage.showInside`

- [ ] **Step 1: Write the failing tests** (stage ปลอมบันทึกการเรียกเป็น array)
  - `it('net_next walks 0..5 and back, each mission shows its start state')`
  - `it('net_send plays the trace; twice in a row restarts, no action counted')`
  - `it('tap on a device shows the stop reason there')`: m2 หลัง send, tap pc1 → `showInside('pc1', REASON_TEXT.no_gateway)`
  - `it('net_hint shows mission.hint and the run loses its time star')`
  - `it('passing records the best in storage and shows it on re-entry')`: storage ปลอมแบบ Map
  - `it('mission 0 is still the old plug round')`: test ใน `tests/frontend-network.test.js` เดิมทั้งหมดยังผ่านโดยไม่แก้
- [ ] **Step 2: Run** `npx vitest run tests/frontend-network-missions.test.js tests/frontend-network.test.js` — Expected: ใหม่ FAIL, เดิม PASS
- [ ] **Step 3: Implement** — ภารกิจ 0 เรียกโค้ดเดิมทั้งหมด; ภารกิจ ≥1 ใช้ `createMissionRun`; ผ่านแล้ว `stage.banner('ซ่อมสำเร็จ', '★'.repeat(stars), true)` + `store.record` + `stage.setStars`
- [ ] **Step 4: Run** same — Expected: all pass
- [ ] **Step 5: Commit** `git commit -m "network-level: mission mode, send packet, look inside"`

### Task 6: ซ่อมด้วยการหยิกค้าง (หยิบของ → วางที่เป้า)

**Files:**
- Modify: `src/ui/network-level.js`
- Test: `tests/frontend-network-missions.test.js`

**Interfaces:**
- Consumes: Task 5
- Produces (เพิ่มใน `NetStage`):
  ```js
  /** ของที่หยิบได้ของภารกิจนี้; kind: 'cable'|'gateway_card'|'vlan_tag'|'acl_rule' */
  setPickables(items: {id:string, kind:string, label:string, color?:string}[]): void
  beginCarry(slot: Slot, itemId: string): boolean      // ของลอยมาที่นิ้ว
  onDrop(fn: (itemId: string, target: {device:string, port?:string|number, index?:number} | null) => FixAction | null): void
  // stage เรียก fn เมื่อนิ้วเปิด; ได้ action กลับ → ของลงล็อก, ได้ null → ของกลับที่เดิม
  ```
  แปลง (item, target) → `FixAction` ใน level: cable→`plug`, gateway_card→`set_gateway` (ค่าบนการ์ด), vlan_tag→`set_access_vlan`, acl_rule→`move_acl` (`index` ใหม่) ; `tap` บน `kind:'chip'` → `toggle_trunk_vlan`, บน `kind:'rule'` → `flip_acl`
  `holdStart(slot, h)` ในภารกิจ ≥1: ถ้า `h` เป็นของหยิบได้ → หยิบชิ้นนั้น; ถ้าไม่ → ชิ้นแรกที่ยังไม่ลงล็อกในลำดับ `setPickables` (หยิกตรงไหนก็ได้แบบขั้น 30)

- [ ] **Step 1: Write the failing tests**
  - `it('carry the gateway card onto pc1 fixes m2 and gives stars')`
  - `it('drop outside or onto the same value: item goes back, no action')`
  - `it('hand lost while carrying: stopAll lets go, nothing stays held')`; `it('exit mid-mission then enter: fresh run')`
  - `it('trunk chip tap toggles, rule tap flips, rule drag reorders')`
- [ ] **Step 2: Run** `npx vitest run tests/frontend-network-missions.test.js` — Expected: FAIL (new)
- [ ] **Step 3: Implement** ใน `network-level.js`
- [ ] **Step 4: Run** same + `tests/frontend-network.test.js` — Expected: all pass
- [ ] **Step 5: Commit** `git commit -m "network-level: fix by carrying cards, tags and rules"`

### Task 7: Stage — อุปกรณ์ สาย และลูกแพ็กเก็ต

**Files:**
- Create: `src/adapters/network-devices.js` (สร้างเมช PC/เซิร์ฟเวอร์/สวิตช์/router จาก `NetState` + `layout`, สายเป็นเส้นโค้ง)
- Modify: `src/adapters/network-stage.js` (`showMission`, `setNetState`, `playPacket`, `showInside`, `setStars`; hover kind `'device'` id = device id)
- Test: `tests/frontend-network-stage-missions.test.js`

**Interfaces:**
- Consumes: สัญญาจาก Task 5
- Produces: `export function buildDevices(state: NetState, layout: Mission['layout']): {group: THREE.Group, anchor(deviceId: string): THREE.Vector3, dispose(): void}`; `export const PACKET_MS_PER_HOP = 350`

- [ ] **Step 1: Write the failing tests** (`document: null`, ใช้ `stageWorld()` แบบไฟล์เดิม)
  - `it('showMission builds one mesh per device at its layout, mission 0 shows the old switch only')`
  - `it('packet ball walks hop anchors in PACKET_MS_PER_HOP steps and stops red at stop.device')`: tick นาฬิกาปลอม แล้วเทียบตำแหน่งลูกกับ `anchor()`
  - `it('playPacket again cancels the running one')`
  - `it('ray over a device hovers {kind:device, id}')`
  - `it('showMission twice does not leak: geometries disposed')` (นับ `dispose` ของเมชเก่า)
- [ ] **Step 2: Run** `npx vitest run tests/frontend-network-stage-missions.test.js` — Expected: FAIL
- [ ] **Step 3: Implement** — ลูกแพ็กเก็ตเป็น `SphereGeometry` เรืองแสง `MeshBasicMaterial`; การ์ดข้างในอุปกรณ์ใช้ `makeCanvasPlane` เดิม
- [ ] **Step 4: Run** same + `tests/frontend-network.test.js` — Expected: pass
- [ ] **Step 5: Commit** `git commit -m "network-stage: devices, cables, packet ball"`

### Task 8: Stage — การ์ด ป้าย ชิป และกฎ ACL ที่หยิบได้

**Files:**
- Modify: `src/adapters/network-stage.js`, `src/adapters/network-devices.js`
- Test: `tests/frontend-network-stage-missions.test.js`

**Interfaces:**
- Consumes: `setPickables`, `beginCarry`, `onDrop` (Task 6); กลไกตามนิ้วของปลั๊กเดิม (เส้นจากตาผ่านจุดหยิก)
- Produces: hover kinds `'pickable'` (id = item id), `'chip'` (id = `${device}:${port}:${vlan}`), `'rule'` (id = `${device}:${index}`); เป้าวาง = อุปกรณ์/พอร์ต/ช่องกฎที่ใกล้สุดภายใน `NET.releaseIn`

- [ ] **Step 1: Write the failing tests**
  - `it('carried card follows the pinch and drops onto the nearest target within releaseIn')`
  - `it('onDrop null sends the item back over returnMs')`
  - `it('ACL rules sit as a vertical list; dropping between rows gives that index')`
- [ ] **Step 2: Run** same — Expected: FAIL (new)
- [ ] **Step 3: Implement**
- [ ] **Step 4: Run** `npm test` — Expected: ทั้งชุดผ่าน
- [ ] **Step 5: Commit** `git commit -m "network-stage: carry cards, tags, chips and ACL rules"`

### Task 9: ต่อเข้า main.js และตรวจบนเครื่องจริง

**Files:**
- Modify: `src/main.js` (ส่ง `storage` ให้ `createNetworkLevel`; เปลี่ยน `openText` ของด่านเครือข่ายเป็น 'ด่านซ่อมเน็ต: กด ส่งแพ็กเก็ต ดูว่าหยุดที่ไหน แล้วหยิกค้างหยิบของไปซ่อม'; label เมนู 'ด่านซ่อมเน็ต')
- Create: `docs/qa/evidence/m32-netfix/RESULTS.md`

- [ ] **Step 1:** `npm test` — Expected: ทั้งชุดผ่าน
- [ ] **Step 2:** `npm run build` — Expected: build สำเร็จ, ไฟล์ chunk ของ network stage แยกจาก main (lazy import ยังอยู่)
- [ ] **Step 3:** `npm run dev` แล้วเล่นภารกิจ 1–5 ด้วยมือจริงบนมือถือหนึ่งเครื่องและเดสก์ท็อปหนึ่งเครื่อง จดเวลา/จำนวน action ของคนทำเป็น และ fps ต่ำสุด ใน RESULTS.md
- [ ] **Step 4:** ปรับ `parMs` ≈ 1.5 × เวลาที่จด, `parActions` ตามที่เห็นใน `net-missions.js` แล้วรัน `npx vitest run tests/net-missions.test.js`
- [ ] **Step 5: Commit** `git commit -m "network level: mission mode on, QA evidence m32"`
