import './taskJournal.css';
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { getActiveLocale, t } from './i18n';

type Entry = {
  id: string; status: 'done' | 'error'; source: string; threadId: string | null; ts: number; unread: boolean;
};
type Snapshot = { entries: Entry[]; unreadCount: number };
const threadIdPattern = /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i;

function snapshotReader(apply: (snapshot: Snapshot) => void, failed?: () => void) {
  let revision = 0;
  const refresh = async () => {
    const current = ++revision;
    try {
      const snapshot = await invoke<Snapshot>('list_task_journal');
      if (revision === current) apply(snapshot);
    } catch {
      if (revision === current) failed?.();
    }
  };
  void listen('kuro-task-journal', refresh).then(refresh, refresh);
  window.addEventListener('focus', refresh);
  return refresh;
}

function notebook(): HTMLElement {
  const cover = document.createElement('span');
  cover.className = 'task-journal-book';
  cover.setAttribute('aria-hidden', 'true');
  return cover;
}

export function mountJournalLauncher(stage: HTMLElement) {
  const button = document.createElement('button');
  button.id = 'task-journal-launcher';
  button.type = 'button';
  button.setAttribute('aria-haspopup', 'dialog');
  const dot = document.createElement('span');
  dot.dataset.journalUnread = '';
  dot.setAttribute('aria-hidden', 'true');
  dot.hidden = true;
  button.append(notebook(), dot);
  stage.append(button);
  let privacy = false, visible = true, unread = false;
  let lastRect = '';
  function syncRect() {
    const box = button.getBoundingClientRect();
    const rect = button.hidden || !box.width ? null :
      [Math.floor(box.left), Math.floor(box.top), Math.ceil(box.right), Math.ceil(box.bottom)];
    const key = JSON.stringify(rect);
    if (key === lastRect) return;
    lastRect = key;
    void invoke('set_task_journal_rect', { rect }).catch(() => { if (lastRect === key) lastRect = ''; });
  }
  function render() {
    button.hidden = privacy || !visible;
    dot.hidden = !unread;
    button.setAttribute('aria-label', t(unread ? 'menu.journal_unread' : 'menu.journal_title'));
    button.title = button.getAttribute('aria-label')!;
    syncRect();
  }
  button.addEventListener('click', () => {
    if (!button.hidden) void invoke('open_task_journal').catch(() => {});
  });
  const ro = new ResizeObserver(syncRect);
  ro.observe(stage);
  const stageLayout = new MutationObserver(syncRect);
  stageLayout.observe(document.documentElement, { attributes: true, attributeFilter: ['style'] });
  const refresh = snapshotReader((snapshot) => { unread = snapshot.unreadCount > 0; render(); });
  render();
  return {
    setPrivacy(active: boolean) { privacy = active; render(); if (!active) void refresh(); },
    setVisible(active: boolean) { visible = active; render(); },
    refreshLocale: render,
    render,
  };
}

function targetThread(entry: Entry): string | null {
  if (entry.source.toLowerCase() !== 'codex' || !entry.threadId || !threadIdPattern.test(entry.threadId)) return null;
  return entry.threadId;
}

export function mountJournalPanel(root: HTMLElement) {
  root.classList.add('task-journal-page');
  // Only static markup is assigned as HTML. Agent-provided strings always use textContent.
  root.innerHTML = `
    <section id="task-journal-panel" aria-labelledby="task-journal-title">
      <header class="task-journal-header">
        <h1 id="task-journal-title"></h1>
        <button type="button" id="task-journal-close">×</button>
      </header>
      <div id="task-journal-scroll" tabindex="0" role="region" aria-labelledby="task-journal-title">
        <ul id="task-journal-list"></ul>
        <p id="task-journal-empty" hidden></p>
      </div>
      <div class="task-journal-notice" role="status" hidden><span></span><button type="button" hidden></button></div>
    </section>`;
  const find = <T extends HTMLElement>(selector: string) => root.querySelector<T>(selector)!;
  const panel = find('#task-journal-panel');
  const list = find<HTMLUListElement>('#task-journal-list');
  const scroller = find('#task-journal-scroll');
  const empty = find('#task-journal-empty');
  const notice = find('.task-journal-notice');
  const retry = find<HTMLButtonElement>('.task-journal-notice button');
  const close = find<HTMLButtonElement>('#task-journal-close');
  const title = find<HTMLHeadingElement>('#task-journal-title');
  title.before(notebook());

  let privateMode = false, snapshot: Snapshot | null = null, readFrame = 0;
  let rowSignature = '', opening = false, dayTimer = 0;
  const requestedTitles = new Map<string, Promise<string | null>>();
  const reading = new Set<string>();
  const closing = () => invoke('close_task_journal').catch(() => {});
  close.addEventListener('click', closing);
  window.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && !e.isComposing) { e.preventDefault(); void closing(); }
  });

  function message(key: string, allowRetry = false) {
    find('.task-journal-notice span').textContent = key ? t(key) : '';
    retry.hidden = !allowRetry;
    notice.hidden = !key;
  }
  function queueRead() {
    if (readFrame || privateMode || document.hidden || !document.hasFocus()) return;
    readFrame = requestAnimationFrame(() => {
      readFrame = 0;
      if (!snapshot || privateMode || document.hidden || !document.hasFocus()) return;
      const viewport = scroller.getBoundingClientRect();
      const ids = [...list.querySelectorAll<HTMLElement>('[data-journal-entry]')].filter((node) => {
        const id = node.dataset.journalEntry!;
        if (reading.has(id) || !snapshot!.entries.some((entry) => entry.id === id && entry.unread)) return false;
        const box = node.getBoundingClientRect();
        return Math.min(box.bottom, viewport.bottom) - Math.max(box.top, viewport.top) >= Math.min(20,box.height);
      }).map((node) => node.dataset.journalEntry!);
      if (!ids.length) return;
      ids.forEach((id) => reading.add(id));
      void invoke<Snapshot>('mark_task_journal_read', { ids }).then(() => refresh()).finally(() => {
        ids.forEach((id) => reading.delete(id));
      }).catch(() => {});
    });
  }

  function row(entry: Entry): HTMLLIElement {
    const li = document.createElement('li');
    li.dataset.journalEntry = entry.id;
    const threadId = targetThread(entry);
    const item = document.createElement(threadId ? 'button' : 'div');
    item.className = 'task-journal-item';
    const meta = document.createElement('div');
    meta.className = 'task-journal-meta';
    const clock = document.createElement('time');
    const date = new Date(entry.ts);
    clock.dateTime = date.toISOString();
    clock.textContent = new Intl.DateTimeFormat(getActiveLocale(), { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(date);
    const state = document.createElement('span');
    state.dataset.journalStatus = entry.status;
    state.textContent = t(entry.status === 'error' ? 'menu.journal_error' : 'menu.journal_done');
    meta.append(clock, state);
    const name = document.createElement('span');
    name.className = 'task-journal-entry-title';
    const setName = (value: string) => {
      name.textContent = value;
      if (threadId) item.title = t('menu.paper_open', { title: value });
    };
    setName(threadId ? t('menu.journal_thread_fallback', { id: threadId.slice(-6) }) :
      entry.source ? t('menu.journal_task', { source: entry.source }) : t('menu.journal_task_unnamed'));
    item.append(meta, name);
    li.append(item);
    if (threadId && item instanceof HTMLButtonElement) {
      item.type = 'button';
      item.dataset.journalOpen = '';
      let pending = requestedTitles.get(threadId);
      if (!pending) {
        pending = invoke<string | null>('codex_thread_title', { threadId }).catch(() => null);
        requestedTitles.set(threadId, pending);
      }
      void pending.then((value) => { if (!privateMode && value && li.isConnected) { setName(value); queueRead(); } });
      item.addEventListener('click', async () => {
        if (privateMode || opening) return;
        opening = true;
        try {
          await invoke('open_codex_thread', { threadId });
          await closing();
        } catch {
          if (!privateMode) message('menu.journal_open_failed');
        } finally {
          opening = false;
        }
      });
    }
    return li;
  }

  function render() {
    if (privateMode || !snapshot) return;
    const today = new Date();
    const entries = snapshot.entries;
    const signature = JSON.stringify([getActiveLocale(), today.toDateString(), entries.map(e => [e.id,e.ts,e.status,e.source,e.threadId])]);
    if (signature !== rowSignature) {
      const focusId = (document.activeElement as HTMLElement | null)?.closest<HTMLElement>('[data-journal-entry]')?.dataset.journalEntry;
      const scrollTop = scroller.scrollTop;
      const fragment = document.createDocumentFragment();
      let previousDay = '';
      for (const entry of entries) {
        const day = new Date(entry.ts);
        if (day.toDateString() !== previousDay) {
          previousDay = day.toDateString();
          const label = document.createElement('li');
          label.className = 'task-journal-date';
          const heading = document.createElement('h2');
          const date = new Intl.DateTimeFormat(getActiveLocale(), {
            year: day.getFullYear() === today.getFullYear() ? undefined : 'numeric', month: 'long', day: 'numeric',
          }).format(day);
          heading.textContent = previousDay === today.toDateString() ? t('menu.journal_today') + ' · ' + date : date;
          label.append(heading);
          fragment.append(label);
        }
        fragment.append(row(entry));
      }
      list.replaceChildren(fragment);
      rowSignature = signature;
      scroller.scrollTop = scrollTop;
      if (focusId) {
        const oldRow = [...list.children].find(el => (el as HTMLElement).dataset.journalEntry === focusId);
        (oldRow?.querySelector('button') ?? scroller).focus({ preventScroll: true });
      }
    }
    empty.hidden = entries.length !== 0;
    queueRead();
  }
  const refresh = snapshotReader((value) => {
    if (privateMode) return;
    snapshot = value;
    if (!retry.hidden) message('');
    render();
  }, () => { if (!privateMode) message('menu.journal_load_failed',true); });
  retry.addEventListener('click', () => { void refresh(); });
  scroller.addEventListener('scroll', queueRead, { passive: true });
  document.addEventListener('visibilitychange', () => { if (!document.hidden) void refresh(); });
  const resize = new ResizeObserver(queueRead);
  resize.observe(scroller);

  function setPrivacy(active: boolean) {
    privateMode = active;
    panel.hidden = active;
    if (active) {
      list.replaceChildren();
      requestedTitles.clear();
      rowSignature = '';
      snapshot = null;
      message('');
      void closing();
    } else void refresh();
  }
  void listen<boolean>('kuro-privacy', event => setPrivacy(event.payload)).catch(() => {});
  function rollover() {
    window.clearTimeout(dayTimer);
    const next = new Date();
    next.setHours(24,0,0,0);
    dayTimer = window.setTimeout(() => { render(); void refresh(); rollover(); },next.getTime()-Date.now()+100);
  }
  function refreshLocale() {
    title.textContent = t('menu.journal_title');
    close.title = t('menu.journal_close');
    close.setAttribute('aria-label', close.title);
    empty.textContent = t('menu.journal_empty');
    retry.textContent = t('menu.journal_retry');
    render();
  }
  refreshLocale();
  rollover();
  return { setPrivacy, refreshLocale, render };
}
