import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { getActiveLocale, setActiveLocale, t } from './i18n';
import { mountJournalPanel } from './taskJournal';

async function start() {
  const [settings, backendLocale] = await Promise.all([
    invoke<{language?: string}>('get_settings').catch(() => ({ language: 'auto' })),
    invoke<string>('get_resolved_locale').catch(() => ''),
  ]);
  function language(value?: string) {
    setActiveLocale(value, backendLocale);
    document.documentElement.lang = getActiveLocale();
    document.title = t('menu.journal_title');
  }
  language(settings.language);
  const panel = mountJournalPanel(document.getElementById('task-journal')!);
  await listen<{language?: string}>('kuro-settings', ({payload}) => {
    language(payload.language);
    panel.refreshLocale();
  });
}
void start();
