// ด่านซ่อมเน็ต: the five broken networks, as data (spec §5.2), and the one-line Thai texts of the "inside the device" card.
// Every mission starts broken; checks judge the network by where packets go (net-sim.js), so "opening everything" fails
// missions 3 and 5 (they also ask that guests stay out).
// Switches use the same port plan as the plug round: 1–3 VLAN 10, 4–5 VLAN 20, 6–7 VLAN 30, 8 Trunk.

/** @typedef {import('./net-sim.js').NetState} NetState */
/** @typedef {import('./net-sim.js').Fixables} Fixables */
/** @typedef {import('./net-sim.js').Check} Check */
/** @typedef {import('./net-sim.js').StopReason} StopReason */
/** @typedef {{id:string, title:string, story:string, goal:string, start:NetState, checks:Check[], send:{from:string,to:string},
 *   parMs:number, parActions:number, fixables:Fixables, hint:string, layout:Record<string,{x:number,y:number}>}} Mission */

/** A switch with the usual port plan; `over` changes single ports. @param {Record<number, any>} [over] */
function sw(over = {}) {
  /** @type {Record<number, any>} */
  const ports = {};
  for (let n = 1; n <= 8; n++) ports[n] = n === 8 ? { mode: 'trunk', allowed: [10, 20, 30] } : { mode: 'access', vlan: n <= 3 ? 10 : n <= 5 ? 20 : 30 };
  return { kind: /** @type {const} */ ('switch'), ports: { ...ports, ...over } };
}
/** @param {string} ip @param {string} gateway @param {'staff'|'guest'} [group] */
const pc = (ip, gateway, group) => ({ kind: /** @type {const} */ ('pc'), ip, mask: 24, gateway, ...(group ? { group } : {}) });
/** @param {string} ip @param {string} gateway */
const server = (ip, gateway) => ({ kind: /** @type {const} */ ('server'), ip, mask: 24, gateway });
/** @param {string} a @param {string|number} pa @param {string} b @param {string|number} pb */
const link = (a, pa, b, pb) => ({ a: /** @type {[string, string|number]} */ ([a, pa]), b: /** @type {[string, string|number]} */ ([b, pb]) });

/** @type {readonly Mission[]} */
export const MISSIONS = Object.freeze([
  {
    id: 'm1-cable',
    title: 'สายหลุดพอร์ต',
    story: 'มีคนย้ายโต๊ะแล้วเสียบสาย PC กลับผิดช่อง\nPC กับเซิร์ฟเวอร์อยู่ VLAN 10 (สีฟ้า)',
    goal: 'PC ต้องเปิดไฟล์บนเซิร์ฟเวอร์ได้',
    start: {
      devices: { pc1: pc('192.168.10.11', '192.168.10.1', 'staff'), sw1: sw(), srv1: server('192.168.10.5', '192.168.10.1') },
      links: [link('pc1', 'eth0', 'sw1', 4), link('srv1', 'eth0', 'sw1', 2)],
    },
    checks: [{ from: 'pc1', to: 'srv1', expect: 'reach' }],
    send: { from: 'pc1', to: 'srv1' },
    parMs: 60_000,
    parActions: 2,
    fixables: { plug: ['pc1'] },
    hint: 'Port 4 เป็น VLAN 20 ย้ายสาย PC ไปพอร์ตสีฟ้า (1–3)',
    layout: { pc1: { x: -0.62, y: 1.38 }, sw1: { x: 0, y: 1.52 }, srv1: { x: 0.62, y: 1.38 } },
  },
  {
    id: 'm2-gateway',
    title: 'ประตูออกผิดบ้าน',
    story: 'PC อยู่วง 192.168.10.x แต่เซิร์ฟเวอร์อยู่วง 30.x\nข้ามวงต้องส่งผ่าน Gateway (router)',
    goal: 'PC ต้องคุยกับเซิร์ฟเวอร์ข้ามวงได้',
    start: {
      devices: {
        pc1: pc('192.168.10.11', '192.168.10.254', 'staff'),
        sw1: sw(),
        r1: { kind: 'router', ifaces: { v10: { ip: '192.168.10.1', mask: 24 }, v30: { ip: '192.168.30.1', mask: 24 } } },
        srv1: server('192.168.30.5', '192.168.30.1'),
      },
      links: [link('pc1', 'eth0', 'sw1', 1), link('r1', 'v10', 'sw1', 3), link('r1', 'v30', 'sw1', 7), link('srv1', 'eth0', 'sw1', 6)],
    },
    checks: [{ from: 'pc1', to: 'srv1', expect: 'reach' }],
    send: { from: 'pc1', to: 'srv1' },
    parMs: 90_000,
    parActions: 2,
    fixables: { set_gateway: ['pc1'] },
    hint: 'Gateway ของ PC ต้องเป็น IP ของ router ในวงเดียวกัน',
    layout: { pc1: { x: -0.62, y: 1.38 }, sw1: { x: 0, y: 1.52 }, r1: { x: 0.05, y: 1.78 }, srv1: { x: 0.62, y: 1.38 } },
  },
  {
    id: 'm3-vlan',
    title: 'พนักงานหลงห้องแขก',
    story: 'พอร์ตโต๊ะพนักงานถูกตั้งเป็น VLAN แขก\nแขกต้องยังเข้าเซิร์ฟเวอร์ไม่ได้',
    goal: 'พนักงานเข้าเซิร์ฟเวอร์ได้ แขกเข้าไม่ได้',
    start: {
      devices: {
        staff: pc('192.168.10.12', '192.168.10.1', 'staff'),
        guest: pc('192.168.10.21', '192.168.10.1', 'guest'),
        sw1: sw(),
        srv1: server('192.168.10.5', '192.168.10.1'),
      },
      links: [link('staff', 'eth0', 'sw1', 4), link('guest', 'eth0', 'sw1', 5), link('srv1', 'eth0', 'sw1', 2)],
    },
    checks: [
      { from: 'staff', to: 'srv1', expect: 'reach' },
      { from: 'guest', to: 'srv1', expect: 'blocked' },
    ],
    send: { from: 'staff', to: 'srv1' },
    parMs: 120_000,
    parActions: 2,
    fixables: { set_access_vlan: ['sw1'] },
    hint: 'แปะป้าย VLAN 10 ที่พอร์ตของพนักงานเท่านั้น',
    layout: { staff: { x: -0.62, y: 1.45 }, guest: { x: -0.62, y: 1.18 }, sw1: { x: 0, y: 1.52 }, srv1: { x: 0.62, y: 1.38 } },
  },
  {
    id: 'm4-trunk',
    title: 'ท่อรวมไม่ส่งสีม่วง',
    story: 'สวิตช์สองตัวต่อกันด้วย Trunk\nแต่ฝั่งเซิร์ฟเวอร์ไม่ยอมรับ VLAN 30',
    goal: 'PC ใน VLAN 30 ต้องถึงเซิร์ฟเวอร์อีกฝั่ง',
    start: {
      devices: {
        pc1: pc('192.168.30.11', '192.168.30.1', 'staff'),
        sw1: sw(),
        sw2: sw({ 8: { mode: 'trunk', allowed: [10, 20] } }),
        srv1: server('192.168.30.5', '192.168.30.1'),
      },
      links: [link('pc1', 'eth0', 'sw1', 6), link('sw1', 8, 'sw2', 8), link('srv1', 'eth0', 'sw2', 6)],
    },
    checks: [{ from: 'pc1', to: 'srv1', expect: 'reach' }],
    send: { from: 'pc1', to: 'srv1' },
    parMs: 150_000,
    parActions: 2,
    fixables: { toggle_trunk_vlan: ['sw1', 'sw2'] },
    hint: 'ดูชิปสีบน Trunk ของสวิตช์ที่แพ็กเก็ตหยุด แล้วเปิด VLAN 30',
    layout: { pc1: { x: -0.66, y: 1.38 }, sw1: { x: -0.22, y: 1.52 }, sw2: { x: 0.3, y: 1.52 }, srv1: { x: 0.7, y: 1.38 } },
  },
  {
    id: 'm5-acl',
    title: 'ด่านตรวจจับผิดคน',
    story: 'router ตรวจกฎจากบนลงล่าง ใช้กฎแรกที่ตรง\nตอนนี้พนักงานโดนกั้น แต่แขกผ่าน',
    goal: 'พนักงานเข้าเซิร์ฟเวอร์ได้ แขกเข้าไม่ได้',
    start: {
      devices: {
        staff: pc('192.168.10.11', '192.168.10.1', 'staff'),
        guest: pc('192.168.20.11', '192.168.20.1', 'guest'),
        sw1: sw(),
        r1: {
          kind: 'router',
          ifaces: { v10: { ip: '192.168.10.1', mask: 24 }, v20: { ip: '192.168.20.1', mask: 24 }, v30: { ip: '192.168.30.1', mask: 24 } },
          acl: [
            { action: 'deny', src: 'staff' },
            { action: 'permit', src: 'any' },
            { action: 'deny', src: 'guest' },
          ],
        },
        srv1: server('192.168.30.5', '192.168.30.1'),
      },
      links: [
        link('staff', 'eth0', 'sw1', 1),
        link('guest', 'eth0', 'sw1', 4),
        link('r1', 'v10', 'sw1', 3),
        link('r1', 'v20', 'sw1', 5),
        link('r1', 'v30', 'sw1', 7),
        link('srv1', 'eth0', 'sw1', 6),
      ],
    },
    checks: [
      { from: 'staff', to: 'srv1', expect: 'reach' },
      { from: 'guest', to: 'srv1', expect: 'blocked' },
    ],
    send: { from: 'staff', to: 'srv1' },
    parMs: 180_000,
    parActions: 3,
    fixables: { move_acl: ['r1'], flip_acl: ['r1'] },
    hint: 'กฎที่กั้นแขกต้องอยู่บนสุด และกฎ deny staff ต้องอยู่ใต้ permit any',
    layout: { staff: { x: -0.62, y: 1.45 }, guest: { x: -0.62, y: 1.18 }, sw1: { x: 0, y: 1.52 }, r1: { x: 0.05, y: 1.78 }, srv1: { x: 0.62, y: 1.38 } },
  },
]);

/** @type {Readonly<Record<StopReason, string>>} */
export const REASON_TEXT = Object.freeze({
  no_link: 'ไม่มีสายต่ออยู่ที่ช่องนี้',
  no_gateway: 'Gateway ที่ตั้งไว้ไม่มีใครตอบ ออกนอกวงไม่ได้',
  vlan_mismatch: 'ปลายทางอยู่คนละ VLAN สวิตช์ไม่ส่งข้ามให้',
  trunk_not_allowed: 'Trunk ขาเข้านี้ไม่อนุญาต VLAN ของแพ็กเก็ต',
  no_route: 'router ไม่มีขาที่ต่อกับวงของปลายทาง',
  acl_denied: 'กฎ ACL ข้อแรกที่ตรงสั่ง deny',
  no_path: 'หาทางไปปลายทางไม่เจอ',
});

/**
 * One line for the "inside the device" card: why the packet stopped here, or this device's settings.
 * @param {NetState} state @param {string} deviceId @param {{device:string, reason:StopReason}} [stop]
 */
export function insideText(state, deviceId, stop) {
  if (stop && stop.device === deviceId) return REASON_TEXT[stop.reason];
  const d = /** @type {any} */ (state.devices[deviceId]);
  if (!d) return '';
  if (d.kind === 'switch') {
    const used = new Set(state.links.flatMap((l) => [l.a, l.b]).filter((e) => e[0] === deviceId).map((e) => Number(e[1])));
    return [...used]
      .sort((a, b) => a - b)
      .map((n) => {
        const p = d.ports[n];
        return p.mode === 'access' ? `P${n} VLAN ${p.vlan}` : `P${n} Trunk ${p.allowed.join(',')}`;
      })
      .join(' · ');
  }
  if (d.kind === 'router') {
    const ifs = Object.entries(d.ifaces).map(([n, i]) => `${n} ${/** @type {any} */ (i).ip}`);
    const acl = d.acl?.length ? ` · ACL ${d.acl.map((/** @type {any} */ r) => `${r.action} ${r.src}`).join(' → ')}` : '';
    return ifs.join(' · ') + acl;
  }
  return `${d.ip}/${d.mask} · Gateway ${d.gateway}`;
}
