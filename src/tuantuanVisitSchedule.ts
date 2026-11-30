import type { AgentCompanionEvent } from './agentCompanion';

const LONG_TASK_MS = 3 * 60_000;
const COOLDOWN_MS = 25 * 60_000;
const EXPIRE_MS = 12 * 60 * 60_000;

interface VisitSession {
  started: number | null;
  lastSeen: number;
  lastEvent: number;
}

/** One completion per observed work cycle; parallel sessions share a visitor cooldown. */
export class TuantuanVisitSchedule {
  private readonly sessions = new Map<string, VisitSession>();
  private lastVisit = -Infinity;

  noteVisit(now = Date.now()): void {
    this.lastVisit = now;
  }

  observe(event: AgentCompanionEvent, now = Date.now(), random = Math.random): boolean {
    if (event.kind !== 'status' || !event.status) return false;
    for (const [key, session] of this.sessions) {
      if (now - session.lastSeen > EXPIRE_MS) this.sessions.delete(key);
    }
    const key = JSON.stringify([event.source || '', event.session || '']);
    const previous = this.sessions.get(key);
    const stamp = event.ts && Number.isFinite(event.ts) ? event.ts : now;
    if (previous && stamp < previous.lastEvent) return false;
    const state = previous ?? { started: null, lastSeen: now, lastEvent: stamp };
    state.lastSeen = now;
    state.lastEvent = stamp;
    this.sessions.set(key, state);

    if (event.status === 'working' || event.status === 'thinking') {
      state.started ??= now;
      return false;
    }
    if (event.status === 'waiting') return false;
    if (!['done', 'idle', 'error'].includes(event.status)) return false;
    const started = state.started;
    state.started = null;
    if (event.status !== 'done' || started === null || now - started < LONG_TASK_MS) return false;
    if (now - this.lastVisit < COOLDOWN_MS || random() >= 0.35) return false;
    this.noteVisit(now);
    return true;
  }
}
