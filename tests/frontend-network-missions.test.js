// ด่านซ่อมเน็ต: the network level's mission mode (src/ui/network-level.js) over a fake stage that records its calls.
import { describe, expect, it } from 'vitest';
import { createNetworkLevel, NET_MENU_IDS } from '../src/ui/network-level.js';
import { MISSIONS, REASON_TEXT } from '../src/ui/net-missions.js';
import { PROGRESS_KEY } from '../src/ui/net-progress.js';

function fakeStage() {
  /** @type {any[][]} */ const calls = [];
  /** @type {any} */ let dropFn = null;
  /** @type {any} */ let reachFn = null;
  const rec = (/** @type {string} */ name) => (/** @type {any[]} */ ...a) => void calls.push([name, ...a]);
  const s = {
    calls,
    /** where the next endHold drops the carried item */
    dropAt: /** @type {any} */ (null),
    carried: /** @type {string | null} */ (null),
    last: (/** @type {string} */ name) => calls.filter((c) => c[0] === name).at(-1),
    all: (/** @type {string} */ name) => calls.filter((c) => c[0] === name),
    setObjective: rec('setObjective'),
    setHud: rec('setHud'),
    setTarget: rec('setTarget'),
    connect: rec('connect'),
    flashWrong: rec('flashWrong'),
    banner: rec('banner'),
    beginHold: () => true,
    endHold: rec('endHold'),
    letGo: () => {
      s.carried = null;
      calls.push(['letGo']);
    },
    onReach: (/** @type {any} */ f) => (reachFn = f),
    reset: rec('reset'),
    setPlugReady: rec('setPlugReady'),
    showMission: rec('showMission'),
    setNetState: rec('setNetState'),
    playPacket: rec('playPacket'),
    showInside: rec('showInside'),
    setStars: rec('setStars'),
    setPickables: rec('setPickables'),
    beginCarry: (/** @type {string} */ slot, /** @type {string} */ id) => {
      s.carried = id;
      calls.push(['beginCarry', slot, id]);
      return true;
    },
    onDrop: (/** @type {any} */ f) => (dropFn = f),
    /** the stage's side of the fingers opening while carrying */
    drop() {
      const id = s.carried;
      s.carried = null;
      return id ? dropFn(id, s.dropAt) : null;
    },
    reach: (/** @type {number} */ p) => reachFn(p),
  };
  s.endHold = (/** @type {string} */ slot) => {
    calls.push(['endHold', slot]);
    s.drop();
    return true;
  };
  return s;
}

async function setup(/** @type {any} */ storage = null) {
  const stage = fakeStage();
  /** @type {any[]} */ const cues = [];
  let t = 0;
  const clock = { set: (/** @type {number} */ v) => (t = v) };
  const level = createNetworkLevel({ scene: { setLevel() {} }, load: async () => /** @type {any} */ (stage), onCue: (c) => cues.push(c), now: () => t, storage });
  await level.enter();
  return { stage, level, cues, clock };
}
const ids = (/** @type {any} */ level) => level.menuItems().map((/** @type {any} */ i) => i.id);
/** go to mission n (1..5) */
const goto = (/** @type {any} */ level, /** @type {number} */ n) => {
  for (let i = 0; i < n; i++) level.menu('net_next');
};

describe('network level: missions', () => {
  it('net_next walks 0..5 and back, each mission shows its start state', async () => {
    const { stage, level } = await setup();
    expect(ids(level)).toEqual(['net_reset', 'net_next', 'net_exit']);
    for (const NET of ['net_send', 'net_hint', 'net_reset', 'net_next', 'net_exit']) expect(NET_MENU_IDS).toContain(NET);
    for (let i = 1; i <= 5; i++) {
      level.menu('net_next');
      expect(level.getState().mission).toBe(i);
      expect(stage.last('showMission')).toEqual(['showMission', MISSIONS[i - 1], MISSIONS[i - 1].start]);
      expect(ids(level)).toEqual(['net_send', 'net_hint', 'net_reset', 'net_next', 'net_exit']);
    }
    level.menu('net_next');
    expect(level.getState().mission).toBe(0);
    expect(stage.last('showMission')).toEqual(['showMission', null, null]);
    expect(stage.last('reset')).toBeDefined();
  });

  it('net_send plays the trace; twice in a row restarts, no action counted', async () => {
    const { stage, level } = await setup();
    goto(level, 2);
    const c = /** @type {any} */ (level.menu('net_send'));
    expect(c.kind).toBe('miss');
    expect(c.text).toContain('pc1');
    const p = stage.last('playPacket');
    expect(p[1].map((/** @type {any} */ h) => h.device)).toEqual(['pc1']);
    expect(p[2]).toEqual({ device: 'pc1', reason: 'no_gateway' });
    level.menu('net_send');
    expect(stage.all('playPacket')).toHaveLength(2);
    expect(level.getState().run.actions).toBe(0);
  });

  it('tap on a device shows the stop reason there', async () => {
    const { stage, level } = await setup();
    goto(level, 2);
    level.menu('net_send');
    const c = level.tap({ kind: 'device', id: 'pc1' });
    expect(c.text).toBe(REASON_TEXT.no_gateway);
    expect(stage.last('showInside')).toEqual(['showInside', 'pc1', REASON_TEXT.no_gateway]);
    expect(level.tap({ kind: 'device', id: 'srv1' }).text).toContain('192.168.30.5');
  });

  it('net_hint shows mission.hint and the run loses its time star', async () => {
    const { level } = await setup();
    goto(level, 2);
    expect(/** @type {any} */ (level.menu('net_hint')).text).toContain(MISSIONS[1].hint);
    expect(level.getState().run.hintUsed).toBe(true);
  });

  it('passing records the best in storage and shows it on re-entry', async () => {
    const map = new Map();
    const storage = { getItem: (/** @type {string} */ k) => map.get(k) ?? null, setItem: (/** @type {string} */ k, /** @type {string} */ v) => void map.set(k, v) };
    const { stage, level, cues, clock } = await setup(storage);
    goto(level, 2);
    expect(stage.last('setStars')).toEqual(['setStars', 0, null]);
    level.menu('net_send');
    clock.set(5000);
    // the gateway card onto pc1 (Task 6 carries it by hand; here straight through the drop the stage would report)
    expect(level.holdStart('Right', { kind: 'pickable', id: 'gw:192.168.10.1' })).toMatchObject({ kind: 'grab' });
    stage.dropAt = { device: 'pc1' };
    level.holdEnd('Right');
    expect(level.getState().run).toMatchObject({ passed: true, stars: 3 });
    expect(stage.last('banner')).toEqual(['banner', 'ซ่อมสำเร็จ', '★★★', true]);
    expect(cues.at(-1).kind).toBe('shoot');
    expect(JSON.parse(map.get(PROGRESS_KEY))).toEqual({ 'm2-gateway': { bestStars: 3, bestMs: 5000 } });
    expect(stage.last('setStars')).toEqual(['setStars', 3, 3]);
    level.menu('net_reset');
    expect(stage.last('setStars')).toEqual(['setStars', 0, 3]);
  });
});

describe('network level: repairs by hand', () => {
  /** pinch held on an item (or anywhere: null), carried, fingers open over `target` */
  const carry = (/** @type {any} */ t, /** @type {string | null} */ id, /** @type {any} */ target) => {
    const c = t.level.holdStart('Right', id ? { kind: 'pickable', id } : null);
    t.stage.dropAt = target;
    t.level.holdEnd('Right');
    return c;
  };

  it('carry the gateway card onto pc1 fixes m2 and gives stars', async () => {
    const t = await setup();
    goto(t.level, 2);
    const items = t.stage.last('setPickables')[1];
    expect(items.map((/** @type {any} */ i) => i.kind)).toEqual(['gateway_card', 'gateway_card', 'gateway_card']);
    expect(items.map((/** @type {any} */ i) => i.label)).toContain('Gateway 192.168.10.1');
    expect(carry(t, 'gw:192.168.10.1', { device: 'pc1' })).toMatchObject({ kind: 'grab' });
    expect(t.stage.last('beginCarry')).toEqual(['beginCarry', 'Right', 'gw:192.168.10.1']);
    expect(t.level.getState().run).toMatchObject({ passed: true, actions: 1 });
    expect(t.stage.last('setNetState')[1].devices.pc1.gateway).toBe('192.168.10.1');
    expect(t.level.holdStart('Right', null)).toBeNull(); // passed: nothing more to carry
  });

  it('drop outside or onto the same value: item goes back, no action', async () => {
    const t = await setup();
    goto(t.level, 2);
    carry(t, 'gw:192.168.10.1', null);
    carry(t, 'gw:192.168.10.254', { device: 'pc1' });
    carry(t, 'gw:192.168.10.1', { device: 'srv1' }); // not a fixable device
    expect(t.level.getState().run).toMatchObject({ actions: 0, passed: false });
    expect(t.stage.all('setNetState')).toHaveLength(0);
    expect(t.cues.filter((/** @type {any} */ c) => c.kind === 'miss')).toHaveLength(2); // the null target needs no cue: the stage shows it going back
  });

  it('cable onto a port fixes m1; VLAN tag onto the staff port fixes m3', async () => {
    const t = await setup();
    goto(t.level, 1);
    expect(t.stage.last('setPickables')[1]).toEqual([{ id: 'cable:pc1', kind: 'cable', label: 'สาย pc1' }]);
    carry(t, null, { device: 'sw1', port: 1 }); // pinch anywhere takes the first item
    expect(t.level.getState().run.passed).toBe(true);
    goto(t.level, 2);
    expect(t.level.getState().mission).toBe(3);
    const tags = t.stage.last('setPickables')[1];
    expect(tags.map((/** @type {any} */ i) => i.label)).toEqual(['VLAN 10', 'VLAN 20', 'VLAN 30']);
    expect(tags[0].color).toBe('#38bdf8');
    carry(t, 'vlan:10', { device: 'sw1', port: 4 });
    expect(t.level.getState().run.passed).toBe(true);
  });

  it('hand lost while carrying: stopAll lets go, nothing stays held', async () => {
    const t = await setup();
    goto(t.level, 2);
    t.level.holdStart('Right', { kind: 'pickable', id: 'gw:192.168.10.1' });
    expect(t.level.isBusy()).toBe(true);
    expect(t.level.stopAll()).toBe(true);
    expect(t.stage.last('letGo')).toBeDefined();
    expect(t.level.isBusy()).toBe(false);
    expect(t.level.holdEnd('Right')).toBe(false);
    expect(t.level.getState().run.actions).toBe(0);
  });

  it('exit mid-mission then enter: fresh run', async () => {
    const t = await setup();
    goto(t.level, 5);
    t.level.tap({ kind: 'rule', id: 'r1:0' });
    t.level.holdStart('Right', { kind: 'pickable', id: 'acl:r1:2' });
    t.level.exit();
    expect(t.level.isBusy()).toBe(false);
    expect(t.stage.last('letGo')).toBeDefined();
    await t.level.enter();
    expect(t.level.getState()).toMatchObject({ mission: 5, run: { actions: 0, passed: false } });
    expect(t.stage.last('showMission')).toEqual(['showMission', MISSIONS[4], MISSIONS[4].start]);
  });

  it('trunk chip tap toggles, rule tap flips, rule drag reorders', async () => {
    const t = await setup();
    goto(t.level, 4);
    expect(t.stage.last('setPickables')[1]).toEqual([]);
    expect(t.level.holdStart('Right', null)).toMatchObject({ kind: 'miss' });
    t.level.tap({ kind: 'chip', id: 'sw2:8:30' });
    expect(t.level.getState().run).toMatchObject({ actions: 1, passed: true });
    t.level.menu('net_next'); // m5
    const rules = t.stage.last('setPickables')[1];
    expect(rules.map((/** @type {any} */ i) => i.id)).toEqual(['acl:r1:0', 'acl:r1:1', 'acl:r1:2']);
    expect(rules[0]).toMatchObject({ kind: 'acl_rule', label: 'deny staff' });
    t.level.tap({ kind: 'rule', id: 'r1:0' });
    expect(t.stage.last('setNetState')[1].devices.r1.acl[0]).toEqual({ action: 'permit', src: 'staff' });
    t.level.tap({ kind: 'rule', id: 'r1:0' }); // back
    carry(t, 'acl:r1:2', { device: 'r1', index: 0 });
    expect(t.stage.last('setNetState')[1].devices.r1.acl.map((/** @type {any} */ r) => `${r.action} ${r.src}`)).toEqual(['deny guest', 'deny staff', 'permit any']);
    carry(t, 'acl:r1:1', { device: 'r1', index: 2 });
    expect(t.level.getState().run).toMatchObject({ passed: true, actions: 4 });
  });
});
