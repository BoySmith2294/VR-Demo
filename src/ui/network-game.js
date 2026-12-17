// ด่านเครือข่าย: เสียบสาย LAN (ขั้น 29). The rules, pure (no three.js), tested in node.
//   - a round is a list of tasks; each asks for one port of the switch (Port 1 -> VLAN 10, ...)
//   - plugging the cable into the asked port completes the task: +XP_PER_PORT
//   - another port is a mistake: no points, the cable goes back, the task stays
//   - the clock runs from the first task to the last one; a round can be played again (reset)

/** @typedef {{port: number, vlan: string, color: string}} Task */

export const PORT_COUNT = 8;
export const XP_PER_PORT = 100;
/** VLAN colours: the strip under each port on the switch and the task text use the same ones. */
export const VLANS = Object.freeze({
  'VLAN 10': '#38bdf8',
  'VLAN 20': '#f59e0b',
  'VLAN 30': '#a78bfa',
  Trunk: '#34d399',
});
/** The round: which port carries which VLAN. Port 8 is the uplink (trunk) to the router. */
export const TASKS = Object.freeze(
  /** @type {Task[]} */ ([
    { port: 1, vlan: 'VLAN 10', color: VLANS['VLAN 10'] },
    { port: 4, vlan: 'VLAN 20', color: VLANS['VLAN 20'] },
    { port: 6, vlan: 'VLAN 30', color: VLANS['VLAN 30'] },
    { port: 8, vlan: 'Trunk', color: VLANS.Trunk },
  ]),
);

/** VLAN of each port (1..PORT_COUNT), as printed on the switch. @param {number} port */
export function vlanOfPort(port) {
  if (port === 8) return 'Trunk';
  if (port <= 3) return 'VLAN 10';
  if (port <= 5) return 'VLAN 20';
  return 'VLAN 30';
}

/** "mm:ss" @param {number} ms */
export function formatClock(ms) {
  const s = Math.max(0, Math.floor(ms / 1000));
  return `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
}

/**
 * @param {{tasks?: ReadonlyArray<Task>, now?: () => number}} [opts]
 */
export function createNetworkGame(opts = {}) {
  const tasks = opts.tasks ?? TASKS;
  const now = opts.now ?? (() => (typeof performance !== 'undefined' ? performance.now() : Date.now()));
  let index = 0;
  let xp = 0;
  let mistakes = 0;
  /** @type {number | null} */
  let startedAt = null;
  /** @type {number | null} */
  let endedAt = null;
  /** @type {Set<number>} */
  const connected = new Set();

  const done = () => index >= tasks.length;

  return {
    /** The task asked now, or null when the round is over. */
    current: () => (done() ? null : tasks[index]),
    tasks: () => tasks.slice(),
    /** Ports with a cable in them. */
    connected: () => [...connected].sort((a, b) => a - b),
    isConnected: (/** @type {number} */ port) => connected.has(port),
    /** The clock starts when the player first takes the cable. */
    start() {
      if (startedAt === null) startedAt = now();
    },
    /**
     * The cable reached `port`. ok = it was the asked one (the task is done).
     * @param {number} port
     * @returns {{ok: true, task: Task, xp: number, done: boolean} | {ok: false, reason: 'wrong'|'taken'|'over', asked: Task | null}}
     */
    plug(port) {
      if (done()) return { ok: false, reason: 'over', asked: null };
      const asked = tasks[index];
      if (connected.has(port)) return { ok: false, reason: 'taken', asked };
      if (port !== asked.port) {
        mistakes += 1;
        return { ok: false, reason: 'wrong', asked };
      }
      if (startedAt === null) startedAt = now();
      connected.add(port);
      xp += XP_PER_PORT;
      index += 1;
      if (done()) endedAt = now();
      return { ok: true, task: asked, xp: XP_PER_PORT, done: done() };
    },
    /** Time on the clock, ms (stops at the end of the round). */
    elapsed() {
      if (startedAt === null) return 0;
      return (endedAt ?? now()) - startedAt;
    },
    getState: () => ({
      index,
      total: tasks.length,
      xp,
      mistakes,
      done: done(),
      connected: [...connected].sort((a, b) => a - b),
      asked: done() ? null : tasks[index].port,
      started: startedAt !== null,
    }),
    /** A new round: all cables out, clock and score back to zero. */
    reset() {
      index = 0;
      xp = 0;
      mistakes = 0;
      startedAt = endedAt = null;
      connected.clear();
    },
  };
}
