import { invoke } from '@tauri-apps/api/core';
import type { AgentCompanionEvent } from './agentCompanion';
import { t } from './i18n';

const THREAD_ID = /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i;
const STORAGE_KEY = 'kurocat.codex.approval-notes.v1';
type Note = { id: string; title: string; ts: number };

export class CodexPaper {
  private readonly notes = new Map<string, Note>();
  private readonly lastEvent = new Map<string, number>();
  private selected = '';
  private privateMode = false;
  private positionTimer = 0;
  private lastRect = '';
  private readonly open: HTMLButtonElement;
  private readonly next: HTMLButtonElement;

  constructor(
    private readonly root: HTMLElement,
    private readonly anchor: () => { x: number; y: number } | null,
  ) {
    this.open = root.querySelector<HTMLButtonElement>('[data-paper-open]')!;
    this.next = root.querySelector<HTMLButtonElement>('[data-paper-next]')!;
    try {
      const saved = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? 'null');
      const rows: unknown = Array.isArray(saved) ? saved : saved?.notes;
      if (Array.isArray(rows)) {
        for (const row of rows) {
          if (row && THREAD_ID.test(row.id) && typeof row.title === 'string' && Number.isFinite(row.ts)) {
            this.notes.set(row.id, { id: row.id, title: row.title.slice(0, 64), ts: row.ts });
            this.lastEvent.set(row.id, row.ts);
          }
        }
      }
      if (Array.isArray(saved?.recent)) {
        for (const entry of saved.recent.slice(-256)) {
          if (!Array.isArray(entry)) continue;
          const [id, ts] = entry;
          if (typeof id === 'string' && THREAD_ID.test(id) && Number.isFinite(ts)) {
            this.lastEvent.set(id, Math.max(this.lastEvent.get(id) ?? 0, ts));
          }
        }
      }
    } catch { /* Storage can be unavailable in private webviews. */ }
    this.open.addEventListener('click', () => {
      const id = this.selected;
      if (!this.notes.has(id)) return;
      void invoke('open_codex_thread', { threadId: id }).then(() => {
        if (this.selected === id) this.render();
      }).catch(() => {
        if (this.selected === id) {
          this.open.textContent = t('menu.paper_retry');
          this.open.title = t('menu.paper_retry');
        }
      });
    });
    this.next.addEventListener('click', () => {
      const ids = [...this.notes.keys()];
      this.selected = ids[(ids.indexOf(this.selected) + 1) % ids.length] ?? '';
      this.render();
    });
    this.render();
  }

  observe(ev: AgentCompanionEvent): void {
    const id = ev.session?.trim().toLowerCase();
    if (ev.kind !== 'status' || ev.source?.trim().toLowerCase() !== 'codex' || !id || !THREAD_ID.test(id)) return;
    const ts = ev.ts || Date.now();
    if (ts < (this.lastEvent.get(id) ?? 0)) return;
    if (ev.status === 'waiting' && this.notes.get(id)?.ts === ts) return;
    this.lastEvent.delete(id);
    this.lastEvent.set(id, ts);
    if (this.lastEvent.size > 256) this.lastEvent.delete(this.lastEvent.keys().next().value!);
    if (ev.status === 'waiting') {
      const previous = this.notes.get(id);
      const note = { id, title: previous?.title ?? '', ts };
      this.notes.set(id, note);
      this.save();
      this.render();
      if (!note.title) {
        void invoke<string | null>('codex_thread_title', { threadId: id }).then(title => {
          if (!title || this.notes.get(id) !== note) return;
          note.title = title;
          this.save();
          this.render();
        }).catch(() => {});
      }
    } else if (['working', 'thinking', 'done', 'idle', 'error'].includes(ev.status ?? '') && this.notes.delete(id)) {
      this.save();
      this.render();
    }
  }

  setPrivacy(active: boolean): void {
    this.privateMode = active;
    this.render();
  }

  private save(): void {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify({
        notes: [...this.notes.values()],
        recent: [...this.lastEvent.entries()],
      }));
    } catch { /* optional */ }
  }

  render(): void {
    const ids = [...this.notes.keys()];
    if (!this.notes.has(this.selected)) this.selected = ids[0] ?? '';
    const note = this.notes.get(this.selected);
    this.root.hidden = !note || this.privateMode;
    if (this.root.hidden || !note) {
      window.clearInterval(this.positionTimer);
      this.positionTimer = 0;
      this.syncRect(null);
      return;
    }
    const title = note.title || t('menu.paper_unnamed', { id: note.id.slice(-5) });
    this.open.textContent = title;
    this.open.title = t('menu.paper_open', { title });
    this.open.setAttribute('aria-label', this.open.title);
    this.next.hidden = ids.length < 2;
    this.next.textContent = `${ids.indexOf(this.selected) + 1}/${ids.length} ›`;
    this.next.title = t('menu.paper_next');
    this.next.setAttribute('aria-label', this.next.title);
    this.place();
    if (!this.positionTimer) this.positionTimer = window.setInterval(() => this.place(), 100);
  }

  private place(): void {
    const point = this.anchor() ?? { x: 0.52, y: 0.45 };
    const stage = this.root.parentElement!;
    const w = stage.clientWidth, h = stage.clientHeight;
    const x = Math.min(Math.max(1, point.x * w - 7), Math.max(1, w - this.root.offsetWidth - 3));
    const y = Math.min(Math.max(0, point.y * h + 3), Math.max(0, h - this.root.offsetHeight));
    this.root.style.left = `${Math.round(x)}px`;
    this.root.style.top = `${Math.round(y)}px`;
    const rect = this.root.getBoundingClientRect();
    this.syncRect([rect.left, rect.top, rect.right, rect.bottom].map(Math.round));
  }

  private syncRect(rect: number[] | null): void {
    const key = JSON.stringify(rect);
    if (key === this.lastRect) return;
    this.lastRect = key;
    void invoke('set_codex_paper_rect', { rect }).catch(() => {});
  }
}
