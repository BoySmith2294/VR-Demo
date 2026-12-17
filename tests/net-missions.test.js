// ด่านซ่อมเน็ต: the five broken networks (src/ui/net-missions.js) against the model (src/ui/net-sim.js).
import { describe, expect, it } from 'vitest';
import { MISSIONS, REASON_TEXT, insideText } from '../src/ui/net-missions.js';
import { applyAction, checkMission, trace } from '../src/ui/net-sim.js';

/** The intended fix of each mission. @type {Record<string, any[]>} */
const SOLUTIONS = {
  'm1-cable': [{ type: 'plug', device: 'pc1', port: 'eth0', toDevice: 'sw1', toPort: 1 }],
  'm2-gateway': [{ type: 'set_gateway', device: 'pc1', gateway: '192.168.10.1' }],
  'm3-vlan': [{ type: 'set_access_vlan', device: 'sw1', port: 4, vlan: 10 }],
  'm4-trunk': [{ type: 'toggle_trunk_vlan', device: 'sw2', port: 8, vlan: 30 }],
  'm5-acl': [
    { type: 'move_acl', device: 'r1', from: 2, to: 0 },
    { type: 'move_acl', device: 'r1', from: 1, to: 2 },
  ],
};
const byId = (/** @type {string} */ id) => /** @type {any} */ (MISSIONS.find((m) => m.id === id));

describe('net missions', () => {
  it('every mission starts broken', () => {
    expect(MISSIONS.map((m) => m.id)).toEqual(['m1-cable', 'm2-gateway', 'm3-vlan', 'm4-trunk', 'm5-acl']);
    for (const m of MISSIONS) expect(checkMission(m.start, m.checks).pass, m.id).toBe(false);
  });

  it('the intended fix passes within parActions', () => {
    for (const m of MISSIONS) {
      let s = m.start;
      for (const a of SOLUTIONS[m.id]) {
        const r = applyAction(s, a, m.fixables);
        expect(r, `${m.id} ${a.type}`).toMatchObject({ ok: true, changed: true });
        s = /** @type {any} */ (r).state;
      }
      expect(checkMission(s, m.checks).pass, m.id).toBe(true);
      expect(SOLUTIONS[m.id].length).toBeLessThanOrEqual(m.parActions);
    }
  });

  it('opening everything does not pass m3 and m5', () => {
    const m3 = byId('m3-vlan');
    let s = m3.start;
    for (const port of [4, 5]) s = /** @type {any} */ (applyAction(s, { type: 'set_access_vlan', device: 'sw1', port, vlan: 10 }, m3.fixables)).state;
    expect(checkMission(s, m3.checks).pass).toBe(false);
    const m5 = byId('m5-acl');
    s = m5.start;
    s.devices.r1.acl.forEach((/** @type {any} */ rule, /** @type {number} */ i) => {
      if (rule.action === 'deny') s = /** @type {any} */ (applyAction(s, { type: 'flip_acl', device: 'r1', index: i }, m5.fixables)).state;
    });
    expect(/** @type {any} */ (s.devices.r1).acl.every((/** @type {any} */ r) => r.action === 'permit')).toBe(true);
    expect(checkMission(s, m5.checks).pass).toBe(false);
  });

  it('at most 5 devices, every device has a layout, texts are one line', () => {
    for (const m of MISSIONS) {
      const ids = Object.keys(m.start.devices);
      expect(ids.length, m.id).toBeLessThanOrEqual(5);
      for (const id of ids) expect(m.layout[id], `${m.id} ${id}`).toBeDefined();
      for (const t of [m.goal, m.hint, m.title]) expect(t).not.toContain('\n');
      expect(m.story.split('\n').length).toBeLessThanOrEqual(2);
      expect(m.start.devices[m.send.from]).toBeDefined();
      expect(m.start.devices[m.send.to]).toBeDefined();
    }
    for (const t of Object.values(REASON_TEXT)) expect(t).not.toContain('\n');
  });

  it('insideText names the stop reason at the stopped device, settings elsewhere', () => {
    const m2 = byId('m2-gateway');
    const t = /** @type {any} */ (trace(m2.start, m2.send.from, m2.send.to));
    expect(t.stop).toEqual({ device: 'pc1', reason: 'no_gateway' });
    expect(insideText(m2.start, 'pc1', t.stop)).toBe(REASON_TEXT.no_gateway);
    const srv = insideText(m2.start, 'srv1', t.stop);
    expect(srv).toContain('192.168.30.5');
    expect(srv).toContain('Gateway');
    expect(insideText(m2.start, 'pc1')).toContain('192.168.10.254');
    expect(insideText(m2.start, 'sw1', t.stop)).toContain('VLAN 10');
  });
});
