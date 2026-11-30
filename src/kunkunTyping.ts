import { clamp, smoothstep } from './keyboard3d';

/** Short-lived posture cues. A tap supplies a time and a position on the rendered keyboard. */
export class KunkunTyping {
  private lastTap = -Infinity;
  private lastRelease = -Infinity;
  private quickIntervals = 0;
  private lookX = 0;
  private lookY = 0;
  gaze = 0;
  gazeX = 0;
  gazeY = 0;
  focus = 0;
  chinRest = 0;

  reset(): void {
    this.lastTap = -Infinity;
    this.lastRelease = -Infinity;
    this.quickIntervals = this.lookX = this.lookY = 0;
    this.gaze = this.gazeX = this.gazeY = this.focus = this.chinRest = 0;
  }

  tap(now: number, xFromCat: number, zFromBoardCenter: number): void {
    const gap = now - this.lastTap;
    // A chord arriving in a single frame is one beat, never a burst of typing.
    if (gap >= 0.04) {
      this.quickIntervals = gap <= 0.28 ? Math.min(5, this.quickIntervals + 1) : 0;
      this.lastTap = now;
    }
    this.lookX = clamp(xFromCat * 1.35, -0.96, 0.96);
    this.lookY = clamp(-0.72 + zFromBoardCenter * 0.42, -0.91, -0.54);
    this.chinRest = 0;
  }

  release(now: number): void {
    this.lastRelease = now;
  }

  update(now: number, idleSec: number, keyHeld: boolean, available: boolean): void {
    const age = now - this.lastTap;
    if (!Number.isFinite(age)) return;
    const attention = available ? 1 - smoothstep(0.42, 0.95, age) : 0;
    this.focus = attention * smoothstep(1, 4, this.quickIntervals);
    this.gaze = attention * (1 - this.focus * 0.68);
    this.gazeX = this.lookX * this.gaze;
    this.gazeY = this.lookY * this.gaze;
    const quiet = Math.min(age, idleSec, now - this.lastRelease);
    this.chinRest = available && !keyHeld ? smoothstep(3.8, 5.8, quiet) : 0;
    if (age >= 0.95) this.quickIntervals = this.lookX = this.lookY = 0;
  }
}
