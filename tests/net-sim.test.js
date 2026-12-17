// ด่านซ่อมเน็ต: the small network model (src/ui/net-sim.js). Pure, node only.
import { describe, expect, it } from 'vitest';
import { trace, inSubnet, applyAction, checkMission } from '../src/ui/net-sim.js';

/** pc1 and srv1 on one switch in VLAN 10 / 30, the router on two access ports (one per VLAN). */
function lan() {
  return {
    devices: {
      pc1: { kind: 'pc', ip: '192.168.10.11', mask: 24, gateway: '192.168.10.1', group: 'staff' },
      srv1: { kind: 'server', ip: '192.168.30.5', mask: 24, gateway: '192.168.30.1' },
      sw1: {
        kind: 'switch',
        ports: { 1: { mode: 'access', vlan: 10 }, 2: { mode: 'access', vlan: 10 }, 6: { mode: 'access', vlan: 30 }, 7: { mode: 'access', vlan: 10 }, 8: { mode: 'access', vlan: 30 } },
      },
      r1: { kind: 'router', ifaces: { v10: { ip: '192.168.10.1', mask: 24 }, v30: { ip: '192.168.30.1', mask: 24 } } },
    },
    links: [
      { a: ['pc1', 'eth0'], b: ['sw1', 1] },
      { a: ['srv1', 'eth0'], b: ['sw1', 6] },
      { a: ['r1', 'v10'], b: ['sw1', 7] },
      { a: ['r1', 'v30'], b: ['sw1', 8] },
    ],
  };
}
const names = (/** @type {any} */ r) => r.hops.map((/** @type {any} */ h) => h.device);

describe('net-sim trace', () => {
  it('reaches across the router', () => {
    const r = trace(lan(), 'pc1', 'srv1');
    expect(r.ok).toBe(true);
    expect(names(r)).toEqual(['pc1', 'sw1', 'r1', 'sw1', 'srv1']);
  });

  it('no cable on the host', () => {
    const s = lan();
    s.links = s.links.filter((l) => l.a[0] !== 'pc1');
    expect(trace(s, 'pc1', 'srv1')).toMatchObject({ ok: false, stop: { device: 'pc1', reason: 'no_link' } });
  });

  it('gateway nobody answers', () => {
    const s = lan();
    s.devices.pc1.gateway = '192.168.10.254';
    expect(trace(s, 'pc1', 'srv1')).toMatchObject({ ok: false, stop: { device: 'pc1', reason: 'no_gateway' } });
  });

  it('host port in the wrong VLAN', () => {
    const s = lan();
    s.devices.sw1.ports[1] = { mode: 'access', vlan: 20 };
    expect(trace(s, 'pc1', 'srv1')).toMatchObject({ ok: false, stop: { device: 'sw1', reason: 'vlan_mismatch' } });
  });

  it('trunk does not carry the VLAN', () => {
    const s = lan();
    /** @type {any} */ (s.devices).sw2 = { kind: 'switch', ports: { 6: { mode: 'access', vlan: 30 }, 8: { mode: 'trunk', allowed: [10, 20] } } };
    s.devices.sw1.ports[3] = { mode: 'access', vlan: 30 };
    s.devices.sw1.ports[8] = { mode: 'trunk', allowed: [10, 20] };
    s.links = [
      { a: ['pc1', 'eth0'], b: ['sw1', 1] },
      { a: ['r1', 'v10'], b: ['sw1', 7] },
      { a: ['r1', 'v30'], b: ['sw1', 3] },
      { a: ['sw1', 8], b: ['sw2', 8] },
      { a: ['srv1', 'eth0'], b: ['sw2', 6] },
    ];
    expect(trace(s, 'pc1', 'srv1')).toMatchObject({ ok: false, stop: { device: 'sw2', reason: 'trunk_not_allowed' } });
    s.devices.sw2.ports[8] = { mode: 'trunk', allowed: [10, 20, 30] };
    expect(names(trace(s, 'pc1', 'srv1'))).toEqual(['pc1', 'sw1', 'r1', 'sw1', 'sw2', 'srv1']);
  });

  it('ACL first match wins, empty list permits, non-empty list ends in implicit deny', () => {
    const s = lan();
    /** @type {any} */ (s.devices.r1).acl = [];
    expect(trace(s, 'pc1', 'srv1').ok).toBe(true);
    /** @type {any} */ (s.devices.r1).acl = [{ action: 'deny', src: 'guest' }, { action: 'permit', src: 'any' }];
    expect(trace(s, 'pc1', 'srv1').ok).toBe(true); // staff
    /** @type {any} */ (s.devices.pc1).group = 'guest';
    expect(trace(s, 'pc1', 'srv1')).toMatchObject({ ok: false, stop: { device: 'r1', reason: 'acl_denied' } });
    /** @type {any} */ (s.devices.r1).acl = [{ action: 'permit', src: 'staff' }];
    expect(trace(s, 'pc1', 'srv1')).toMatchObject({ ok: false, stop: { device: 'r1', reason: 'acl_denied' } });
  });

  it('no interface for the destination subnet', () => {
    const s = lan();
    s.devices.srv1.ip = '192.168.40.5';
    expect(trace(s, 'pc1', 'srv1')).toMatchObject({ ok: false, stop: { device: 'r1', reason: 'no_route' } });
  });

  it('inSubnet masks both sides', () => {
    expect(inSubnet('192.168.10.200', '192.168.10.1', 24)).toBe(true);
    expect(inSubnet('192.168.11.2', '192.168.10.1', 24)).toBe(false);
    expect(inSubnet('10.1.2.3', '10.0.0.0', 8)).toBe(true);
  });
});

describe('net-sim fix actions and checks', () => {
  /** lan() with pc1 on port 2 (VLAN 10 too), an ACL and a trunk to play with. */
  function play() {
    const s = /** @type {any} */ (lan());
    s.links[0] = { a: ['pc1', 'eth0'], b: ['sw1', 2] };
    s.devices.r1.acl = [{ action: 'deny', src: 'staff' }, { action: 'permit', src: 'any' }];
    s.devices.sw1.ports[5] = { mode: 'trunk', allowed: [20, 10] };
    return s;
  }
  const all = { plug: ['pc1'], set_gateway: ['pc1'], set_access_vlan: ['sw1'], toggle_trunk_vlan: ['sw1'], move_acl: ['r1'], flip_acl: ['r1'] };

  it('applyAction never mutates the input', () => {
    const s = play();
    const before = structuredClone(s);
    applyAction(s, { type: 'plug', device: 'pc1', port: 'eth0', toDevice: 'sw1', toPort: 1 }, all);
    applyAction(s, { type: 'set_gateway', device: 'pc1', gateway: '1.2.3.4' }, all);
    applyAction(s, { type: 'move_acl', device: 'r1', from: 1, to: 0 }, all);
    applyAction(s, { type: 'toggle_trunk_vlan', device: 'sw1', port: 5, vlan: 30 }, all);
    expect(s).toEqual(before);
  });

  it('plug moves the cable end attached to device/port to toDevice/toPort', () => {
    const r = /** @type {any} */ (applyAction(play(), { type: 'plug', device: 'pc1', port: 'eth0', toDevice: 'sw1', toPort: 1 }, all));
    expect(r).toMatchObject({ ok: true, changed: true });
    expect(r.state.links[0]).toEqual({ a: ['pc1', 'eth0'], b: ['sw1', 1] });
    expect(applyAction(play(), { type: 'plug', device: 'pc1', port: 'eth0', toDevice: 'sw1', toPort: 6 }, all)).toEqual({ ok: false, reason: 'bad_target' });
  });

  it('same value is not a change', () => {
    expect(applyAction(play(), { type: 'set_gateway', device: 'pc1', gateway: '192.168.10.1' }, all)).toMatchObject({ ok: true, changed: false });
    expect(applyAction(play(), { type: 'plug', device: 'pc1', port: 'eth0', toDevice: 'sw1', toPort: 2 }, all)).toMatchObject({ ok: true, changed: false });
    expect(applyAction(play(), { type: 'set_access_vlan', device: 'sw1', port: 1, vlan: 10 }, all)).toMatchObject({ ok: true, changed: false });
  });

  it('only fixables are allowed', () => {
    expect(applyAction(play(), { type: 'set_gateway', device: 'srv1', gateway: '1.1.1.1' }, { set_gateway: ['pc1'] })).toEqual({ ok: false, reason: 'not_allowed' });
    expect(applyAction(play(), { type: 'flip_acl', device: 'r1', index: 0 }, { set_gateway: ['pc1'] })).toEqual({ ok: false, reason: 'not_allowed' });
  });

  it('move_acl / flip_acl / toggle_trunk_vlan', () => {
    const m = /** @type {any} */ (applyAction(play(), { type: 'move_acl', device: 'r1', from: 1, to: 0 }, all));
    expect(m.state.devices.r1.acl).toEqual([{ action: 'permit', src: 'any' }, { action: 'deny', src: 'staff' }]);
    expect(applyAction(play(), { type: 'move_acl', device: 'r1', from: 0, to: 5 }, all)).toEqual({ ok: false, reason: 'bad_target' });
    const f = /** @type {any} */ (applyAction(play(), { type: 'flip_acl', device: 'r1', index: 0 }, all));
    expect(f.state.devices.r1.acl[0]).toEqual({ action: 'permit', src: 'staff' });
    const on = /** @type {any} */ (applyAction(play(), { type: 'toggle_trunk_vlan', device: 'sw1', port: 5, vlan: 30 }, all));
    expect(on.state.devices.sw1.ports[5].allowed).toEqual([10, 20, 30]);
    const off = /** @type {any} */ (applyAction(on.state, { type: 'toggle_trunk_vlan', device: 'sw1', port: 5, vlan: 20 }, all));
    expect(off.state.devices.sw1.ports[5].allowed).toEqual([10, 30]);
    expect(applyAction(play(), { type: 'toggle_trunk_vlan', device: 'sw1', port: 1, vlan: 30 }, all)).toEqual({ ok: false, reason: 'bad_target' });
  });

  it('checkMission needs every check', () => {
    const s = lan();
    /** @type {any[]} */
    const checks = [
      { from: 'pc1', to: 'srv1', expect: 'reach' },
      { from: 'srv1', to: 'pc1', expect: 'blocked' },
    ];
    const r = checkMission(s, checks);
    expect(r.pass).toBe(false);
    expect(r.results.map((x) => x.ok)).toEqual([true, false]);
    /** @type {any} */ (s.devices.r1).acl = [{ action: 'deny', src: 'any' }];
    expect(checkMission(s, [checks[1]]).pass).toBe(true);
  });
});
