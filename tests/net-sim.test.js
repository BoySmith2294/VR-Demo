// ด่านซ่อมเน็ต: the small network model (src/ui/net-sim.js). Pure, node only.
import { describe, expect, it } from 'vitest';
import { trace, inSubnet } from '../src/ui/net-sim.js';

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
