// ด่านซ่อมเน็ต: a small network model, pure (no three.js), tested in node.
// Deliberately coarse (spec §5.1): no ARP or MAC tables; a router forwards only between subnets it is directly on.
//   trace(state, from, to)  -> the hops a packet takes and, when it does not arrive, where it stops and why
// A host's only port is 'eth0'; a router's ports are its interface names; a switch's ports are numbers.

/** @typedef {{kind:'pc'|'server', ip:string, mask:number, gateway:string, group?:'staff'|'guest'}} Host */
/** @typedef {{mode:'access', vlan:number} | {mode:'trunk', allowed:number[]}} SwitchPort */
/** @typedef {{kind:'switch', ports: Record<number, SwitchPort>}} Switch */
/** @typedef {{action:'permit'|'deny', src:'staff'|'guest'|'any'}} AclRule */
/** @typedef {{kind:'router', ifaces: Record<string, {ip:string, mask:number}>, acl?: AclRule[]}} Router */
/** @typedef {{devices: Record<string, Host|Switch|Router>, links: {a:[string, string|number], b:[string, string|number]}[]}} NetState */
/** @typedef {'no_link'|'no_gateway'|'vlan_mismatch'|'trunk_not_allowed'|'no_route'|'acl_denied'|'no_path'} StopReason */
/** @typedef {{device:string, port?:string|number}} Hop */
/** @typedef {{ok:true, hops:Hop[]} | {ok:false, hops:Hop[], stop:{device:string, reason:StopReason}}} TraceResult */

/** @param {string} ip */
const ipNum = (ip) => ip.split('.').reduce((n, o) => n * 256 + Number(o), 0);

/** Same subnet: `ip` and `net` agree on the first `mask` bits. @param {string} ip @param {string} net @param {number} mask */
export function inSubnet(ip, net, mask) {
  const div = 2 ** (32 - mask);
  return Math.floor(ipNum(ip) / div) === Math.floor(ipNum(net) / div);
}

/** The other end of the cable at device/port, or null. @param {NetState} s @param {string} dev @param {string|number} port */
function peer(s, dev, port) {
  for (const l of s.links) {
    if (l.a[0] === dev && String(l.a[1]) === String(port)) return l.b;
    if (l.b[0] === dev && String(l.b[1]) === String(port)) return l.a;
  }
  return null;
}

/** Does device/port own this ip (a host, or that router interface)? @param {NetState} s @param {string} dev @param {string|number} port @param {string} ip */
function owns(s, dev, port, ip) {
  const d = /** @type {any} */ (s.devices[dev]);
  if (!d) return false;
  if (d.kind === 'router') return d.ifaces[port]?.ip === ip;
  return d.kind !== 'switch' && d.ip === ip;
}

/**
 * Layer 2: from the cable at startDev/startPort, find who owns targetIp. Breadth first over (device, port, vlan).
 * Access ports tag untagged frames; trunks check the VLAN on the way in (the receiving switch refuses it).
 * @param {NetState} s @param {string} startDev @param {string|number} startPort @param {string} targetIp
 * @returns {{ok:true, hops:Hop[], end:{device:string, port:string|number}} | {ok:false, hops:Hop[], device:string|null, reason:StopReason|null}}
 */
function l2(s, startDev, startPort, targetIp) {
  /** @typedef {{dev:string, port:string|number, vlan:number|null, parent:any}} Node */
  /** @param {Node} n */
  const path = (n) => {
    /** @type {Hop[]} */ const out = [];
    for (let x = n; x; x = x.parent) out.unshift({ device: x.dev, port: x.port });
    return out;
  };
  const first = peer(s, startDev, startPort);
  /** @type {Node} */
  const origin = { dev: startDev, port: startPort, vlan: null, parent: null };
  if (!first) return { ok: false, hops: path(origin), device: null, reason: null };
  /** @type {Node[]} */
  const queue = [{ dev: first[0], port: first[1], vlan: null, parent: origin }];
  const seen = new Set();
  /** @type {{node: Node, reason: StopReason} | null} */
  let noted = null;
  /** @type {Node | null} */
  let lastSwitch = null;
  const note = (/** @type {Node} */ node, /** @type {StopReason} */ reason) => (noted = noted ?? { node, reason });
  while (queue.length) {
    const n = /** @type {Node} */ (queue.shift());
    const key = `${n.dev}|${n.port}|${n.vlan}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const d = /** @type {any} */ (s.devices[n.dev]);
    if (!d) continue;
    if (d.kind !== 'switch') {
      if (owns(s, n.dev, n.port, targetIp)) return { ok: true, hops: path(n), end: { device: n.dev, port: n.port } };
      continue;
    }
    lastSwitch = n;
    const inPort = d.ports[n.port];
    if (!inPort) continue;
    let vlan;
    if (inPort.mode === 'access') {
      if (n.vlan !== null && n.vlan !== inPort.vlan) {
        note(n, 'vlan_mismatch');
        continue;
      }
      vlan = inPort.vlan;
    } else {
      if (n.vlan === null) continue; // untagged into a trunk: no native VLAN in this model
      if (!inPort.allowed.includes(n.vlan)) {
        note(n, 'trunk_not_allowed');
        continue;
      }
      vlan = n.vlan;
    }
    for (const [p, cfg] of Object.entries(d.ports)) {
      if (String(p) === String(n.port)) continue;
      const other = peer(s, n.dev, p);
      if (!other) continue;
      const c = /** @type {SwitchPort} */ (cfg);
      if (c.mode === 'access' && c.vlan !== vlan) {
        // the one we look for is on this switch, but in another VLAN
        if (owns(s, other[0], other[1], targetIp)) note(n, 'vlan_mismatch');
        continue;
      }
      const tagged = c.mode === 'trunk';
      queue.push({ dev: other[0], port: other[1], vlan: tagged ? vlan : null, parent: n });
    }
  }
  const at = /** @type {Node | null} */ (noted ? /** @type {any} */ (noted).node : lastSwitch);
  return { ok: false, hops: at ? path(at) : path(origin), device: at ? at.dev : null, reason: noted ? /** @type {any} */ (noted).reason : null };
}

/** Consecutive hops on the same device become one. @param {Hop[]} hops */
function merge(hops) {
  return hops.filter((h, i) => i === 0 || hops[i - 1].device !== h.device);
}

/**
 * Where a packet from `from` to `to` goes, and where it stops.
 * @param {NetState} state @param {string} from @param {string} to @returns {TraceResult}
 */
export function trace(state, from, to) {
  const src = /** @type {Host} */ (state.devices[from]);
  const dst = /** @type {Host} */ (state.devices[to]);
  /** @param {Hop[]} hops @param {string} device @param {StopReason} reason @returns {TraceResult} */
  const stop = (hops, device, reason) => ({ ok: false, hops: merge(hops), stop: { device, reason } });
  if (!peer(state, from, 'eth0')) return stop([{ device: from, port: 'eth0' }], from, 'no_link');
  const local = inSubnet(dst.ip, src.ip, src.mask);
  const leg1 = l2(state, from, 'eth0', local ? dst.ip : src.gateway);
  if (!leg1.ok) {
    if (leg1.reason) return stop(leg1.hops, /** @type {string} */ (leg1.device), leg1.reason);
    if (!local) return stop([{ device: from, port: 'eth0' }], from, 'no_gateway');
    return stop(leg1.hops, leg1.device ?? from, 'no_path');
  }
  if (local) return { ok: true, hops: merge(leg1.hops) };
  // router phase
  const rId = leg1.end.device;
  const r = /** @type {Router} */ (state.devices[rId]);
  if (r.acl && r.acl.length) {
    const rule = r.acl.find((x) => x.src === 'any' || x.src === src.group);
    if (!rule || rule.action === 'deny') return stop(leg1.hops, rId, 'acl_denied');
  }
  const out = Object.entries(r.ifaces).find(([, i]) => inSubnet(dst.ip, i.ip, i.mask));
  if (!out) return stop(leg1.hops, rId, 'no_route');
  const leg2 = l2(state, rId, out[0], dst.ip);
  const hops = [...leg1.hops, ...leg2.hops];
  if (leg2.ok) return { ok: true, hops: merge(hops) };
  return stop(hops, leg2.device ?? rId, leg2.reason ?? 'no_path');
}
