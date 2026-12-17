import { useEffect, useState } from 'react';
import { signOut } from '../lib/auth';
import {
  discardConflictCopy, exportBytes, flushNow, getConflictCopies, getSyncInfo, importBytes, resetLocal, restoreConflictCopy,
  mergeConflictCopy, wipeAll,
} from '../lib/sqlite';
import { useT } from '../hooks/useT';
import type { ConflictCopy } from '../lib/localBackup';
import { setLang, type Lang } from '../lib/i18n';
import { THEMES, themeColor, type ThemeMode } from '../lib/locale';

const ACCENTS: Array<{ key: string; labelKey: string; swatch: string }> = [
  { key: 'lime',   labelKey: 'settings.accentLime', swatch: '#a3e635' },
  { key: 'rose',   labelKey: 'settings.accentRose', swatch: '#f472b6' },
  { key: 'red',    labelKey: 'settings.accentRed', swatch: '#f87171' },
  { key: 'sky',    labelKey: 'settings.accentSky', swatch: '#7dd3fc' },
  { key: 'violet', labelKey: 'settings.accentViolet', swatch: '#c4b5fd' },
  { key: 'mono',   labelKey: 'settings.accentMono', swatch: '#888888' },
];

interface BeforeInstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>;
}

export default function SettingsView() {
  const { t, lang } = useT();
  const [theme, setTheme] = useState<ThemeMode>('dark');
  const [accent, setAccent] = useState<string>('lime');
  const [installEvent, setInstallEvent] = useState<BeforeInstallPromptEvent | null>(null);
  const [isInstalled, setIsInstalled] = useState(false);
  const [ua, setUa] = useState<{ ios: boolean; android: boolean }>({ ios: false, android: false });
  const [importing, setImporting] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [wiping, setWiping] = useState(false);
  const [conflicts, setConflicts] = useState<ConflictCopy[]>([]);
  const [restoring, setRestoring] = useState(false);

  useEffect(() => {
    const refresh = () => { void getConflictCopies().then(setConflicts); };
    refresh();
    window.addEventListener('gymlog:sync-conflict', refresh);
    return () => window.removeEventListener('gymlog:sync-conflict', refresh);
  }, []);

  useEffect(() => {
    const stored = document.documentElement.getAttribute('data-theme') as ThemeMode | null;
    const resolved = stored && THEMES.includes(stored) ? stored : 'dark';
    setTheme(resolved);
    setAccent(document.documentElement.getAttribute('data-accent') || 'lime');

    const standalone =
      window.matchMedia('(display-mode: standalone)').matches ||
      (window.navigator as any).standalone === true;
    setIsInstalled(standalone);

    const u = navigator.userAgent;
    setUa({ ios: /iPhone|iPad|iPod/i.test(u), android: /Android/i.test(u) });

    const onPrompt = (e: Event) => {
      e.preventDefault();
      setInstallEvent(e as BeforeInstallPromptEvent);
    };
    window.addEventListener('beforeinstallprompt', onPrompt);
    return () => window.removeEventListener('beforeinstallprompt', onPrompt);
  }, []);

  function cycleTheme() {
    const idx = THEMES.indexOf(theme);
    const next = THEMES[(idx + 1) % THEMES.length];
    document.documentElement.setAttribute('data-theme', next);
    try {
      localStorage.setItem('theme', next);
      const meta = document.getElementById('meta-theme-color');
      if (meta) meta.setAttribute('content', themeColor(next));
    } catch {}
    setTheme(next);
  }

  function themeLabel(mode: ThemeMode) {
    if (mode === 'light') return t('settings.themeLight');
    if (mode === 'amoled') return t('settings.themeAmoled');
    return t('settings.themeDark');
  }

  function setAccentColor(next: string) {
    if (next === 'lime') document.documentElement.removeAttribute('data-accent');
    else document.documentElement.setAttribute('data-accent', next);
    try { localStorage.setItem('accent', next); } catch {}
    setAccent(next);
  }

  async function promptInstall() {
    if (!installEvent) return;
    await installEvent.prompt();
    const { outcome } = await installEvent.userChoice;
    if (outcome === 'accepted') setIsInstalled(true);
    setInstallEvent(null);
  }

  async function handleImport(file: File) {
    // Importing replaces the whole database (here and on Drive).
    if (!window.confirm(t('settings.importConfirm', { name: file.name }))) return;
    setImporting(true);
    try {
      const bytes = new Uint8Array(await file.arrayBuffer());
      await importBytes(bytes); // already persists + pushes to Drive
      window.location.assign('/');
    } catch (e: any) {
      // Log the full error to the console so it's easy to ask the user to
      // read us back what happened (fits on a phone too).
      console.error('[import] failed', e);
      const detail = e?.message ?? String(e) ?? t('common.errorImport');
      alert(detail);
      setImporting(false);
    }
  }

  function downloadBytes(bytes: Uint8Array, name: string) {
    const blob = new Blob([bytes as BlobPart], { type: 'application/vnd.sqlite3' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = name;
    document.body.appendChild(a);
    a.click();
    setTimeout(() => {
      a.remove();
      URL.revokeObjectURL(url);
    }, 0);
  }

  async function handleMergeConflict(id: string) {
    if (!confirm(t('settings.conflictMergeConfirm'))) return;
    setRestoring(true);
    try {
      const r = await mergeConflictCopy(id);
      if (r) alert(t('settings.conflictMerged', { sets: r.sets, exercises: r.exercises }));
    } catch (e: any) {
      alert(e?.message ?? String(e));
    } finally {
      setRestoring(false);
    }
  }

  async function handleRestoreConflict(id: string) {
    if (!confirm(t('settings.conflictRestoreConfirm'))) return;
    setRestoring(true);
    try {
      await restoreConflictCopy(id);
      window.location.reload();
    } catch (e: any) {
      alert(e?.message ?? String(e));
      setRestoring(false);
    }
  }

  function handleExport() {
    setExporting(true);
    try {
      const stamp = new Date().toISOString().slice(0, 10);
      downloadBytes(exportBytes(), `gymlog-${stamp}.fitnotes`);
    } catch (e: any) {
      alert(e?.message ?? t('common.errorExport'));
    } finally {
      setExporting(false);
    }
  }

  async function logout() {
    // Signing out wipes the local copy: push pending edits first, and warn
    // if they still couldn't reach Drive.
    try { await flushNow(); } catch {}
    const { state } = getSyncInfo();
    if ((state === 'dirty' || state === 'error' || state === 'syncing' || state === 'offline')
      && !window.confirm(t('settings.logoutUnsynced'))) return;
    await signOut();
    await resetLocal();
    window.location.replace('/login');
  }

  async function wipeDrive() {
    if (!window.confirm(t('settings.wipeDriveConfirm'))) return;
    setWiping(true);
    try {
      await wipeAll();
      // A fresh load seeds a brand-new empty DB. Push the user to the home
      // so the flow feels clean.
      window.location.replace('/');
    } catch (e: any) {
      alert(e?.message ?? t('common.error'));
      setWiping(false);
    }
  }

  function pickLang(next: Lang) {
    setLang(next);
  }

  return (
    <>
      <div className="mb-4">
        <a href="/profile" className="mb-2 inline-flex items-center gap-1 text-sm text-muted transition hover:text-fg">
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="m15 18-6-6 6-6" /></svg>
          {t('nav.profile')}
        </a>
        <h1 className="text-3xl font-semibold tracking-tight">{t('settings.title')}</h1>
      </div>

      {/* Appearance */}
      <section className="card mb-4 p-4">
        <div className="section-title mb-3">{t('settings.appearance')}</div>

        <button
          type="button"
          onClick={cycleTheme}
          className="flex w-full items-center justify-between rounded-lg px-2 py-2 text-sm transition hover:bg-elevated"
        >
          <span className="flex items-center gap-2.5">
            {theme === 'light' ? (
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><circle cx="12" cy="12" r="4" /><path d="M12 2v2" /><path d="M12 20v2" /><path d="m4.93 4.93 1.41 1.41" /><path d="m17.66 17.66 1.41 1.41" /><path d="M2 12h2" /><path d="M20 12h2" /><path d="m6.34 17.66-1.41 1.41" /><path d="m19.07 4.93-1.41 1.41" /></svg>
            ) : theme === 'amoled' ? (
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><rect x="3" y="3" width="18" height="18" rx="2" /><path d="M9 9h6v6H9z" /></svg>
            ) : (
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M12 3a6 6 0 0 0 9 9 9 9 0 1 1-9-9Z" /></svg>
            )}
            {t('settings.theme')}
          </span>
          <span className="text-muted">{themeLabel(theme)}</span>
        </button>

        <div className="mt-3 border-t border-border pt-3">
          <div className="mb-2 px-2 text-xs text-muted">{t('settings.accent')}</div>
          <div className="flex flex-wrap gap-2 px-2">
            {ACCENTS.map((a) => {
              const isActive = accent === a.key;
              return (
                <button
                  key={a.key}
                  type="button"
                  onClick={() => setAccentColor(a.key)}
                  title={t(a.labelKey)}
                  aria-label={t(a.labelKey)}
                  className={`grid h-9 w-9 shrink-0 place-items-center rounded-full transition ${isActive ? 'ring-2 ring-fg ring-offset-2 ring-offset-card' : 'opacity-70 hover:opacity-100'}`}
                  style={{ background: a.swatch }}
                >
                  {isActive && (
                    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="#000" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round"><polyline points="20 6 9 17 4 12" /></svg>
                  )}
                </button>
              );
            })}
          </div>
        </div>

        <div className="mt-3 border-t border-border pt-3">
          <div className="mb-2 px-2 text-xs text-muted">{t('settings.language')}</div>
          <div className="flex gap-2 px-2">
            {(['es', 'en'] as const).map((code) => {
              const active = lang === code;
              return (
                <button
                  key={code}
                  type="button"
                  onClick={() => pickLang(code)}
                  className={`flex-1 rounded-lg border px-3 py-2 text-sm font-medium transition ${
                    active
                      ? 'border-accent/60 bg-accent/15 text-fg'
                      : 'border-border bg-elevated/60 text-muted hover:border-strong hover:bg-elevated hover:text-fg'
                  }`}
                >
                  {code === 'es' ? '🇪🇸 Español' : '🇬🇧 English'}
                </button>
              );
            })}
          </div>
        </div>
      </section>

      {/* Install */}
      {!isInstalled && (
        <section className="card mb-4 p-4">
          <div className="section-title mb-2">{t('settings.install')}</div>
          {installEvent ? (
            <>
              <p className="mb-3 text-sm text-muted">{t('settings.installBlurb')}</p>
              <button
                type="button"
                onClick={promptInstall}
                className="btn-accent flex w-full items-center justify-center gap-2 rounded-lg px-4 py-2.5 text-sm"
              >
                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
                  <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
                  <polyline points="7 10 12 15 17 10" />
                  <line x1="12" x2="12" y1="15" y2="3" />
                </svg>
                {t('settings.installCta')}
              </button>
            </>
          ) : ua.ios ? (
            <ol className="flex flex-col gap-2 text-sm text-muted">
              <li>{t('settings.installIos1')}</li>
              <li>{t('settings.installIos2')}</li>
              <li>{t('settings.installIos3')}</li>
            </ol>
          ) : ua.android ? (
            <ol className="flex flex-col gap-2 text-sm text-muted">
              <li>{t('settings.installAndroid1')}</li>
              <li>{t('settings.installAndroid2')}</li>
            </ol>
          ) : (
            <ol className="flex flex-col gap-2 text-sm text-muted">
              <li>{t('settings.installDesktop1')}</li>
              <li>{t('settings.installDesktop2')}</li>
            </ol>
          )}
        </section>
      )}

      {/* Local copies set aside by sync conflicts */}
      {conflicts.length > 0 && (
        <section id="sync-conflict" className="card mb-4 border-amber-400/40 bg-amber-400/5 p-4">
          <div className="section-title mb-2 text-amber-400">{t('settings.conflictTitle')}</div>
          <div className="flex flex-col gap-4">
            {conflicts.map((c) => (
              <div key={c.id}>
                <p className="mb-3 text-sm text-muted">
                  {t('settings.conflictBlurb', { date: new Date(c.at).toLocaleString() })}
                </p>
                <div className="grid grid-cols-2 gap-2">
                  <button
                    type="button"
                    onClick={() => { void handleMergeConflict(c.id); }}
                    disabled={restoring}
                    className="btn-accent col-span-2 rounded-lg px-3 py-2.5 text-sm font-semibold transition disabled:opacity-40"
                  >
                    {t('settings.conflictMerge')}
                  </button>
                  <button
                    type="button"
                    onClick={() => { void handleRestoreConflict(c.id); }}
                    disabled={restoring}
                    className="col-span-2 rounded-lg border border-border bg-elevated/60 px-3 py-2.5 text-sm font-medium transition hover:bg-elevated disabled:opacity-40"
                  >
                    {t('settings.conflictRestore')}
                  </button>
                  <button
                    type="button"
                    onClick={() => downloadBytes(c.bytes, `gymlog-conflicto-${new Date(c.at).toISOString().slice(0, 10)}.fitnotes`)}
                    className="rounded-lg border border-border bg-elevated/60 px-3 py-2.5 text-sm font-medium transition hover:bg-elevated"
                  >
                    {t('settings.conflictDownload')}
                  </button>
                  <button
                    type="button"
                    onClick={() => { void discardConflictCopy(c.id); }}
                    className="rounded-lg border border-border bg-elevated/60 px-3 py-2.5 text-sm font-medium text-muted transition hover:bg-elevated"
                  >
                    {t('settings.conflictDiscard')}
                  </button>
                </div>
              </div>
            ))}
          </div>
        </section>
      )}

      {/* Backup */}
      <section className="card mb-4 p-4">
        <div className="section-title mb-2">{t('settings.backup')}</div>
        <p className="mb-3 text-sm text-muted">{t('settings.backupBlurb')}</p>
        <label className={`mb-2 flex w-full cursor-pointer items-center justify-center gap-2 rounded-lg border border-dashed border-border bg-elevated/40 px-4 py-2.5 text-sm font-medium transition hover:border-strong ${importing ? 'opacity-60 pointer-events-none' : ''}`}>
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
            <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
            <polyline points="17 8 12 3 7 8" />
            <line x1="12" x2="12" y1="3" y2="15" />
          </svg>
          {importing ? t('settings.importing') : t('settings.import')}
          <input
            type="file"
            accept=".fitnotes,.db,.sqlite,application/x-sqlite3"
            className="hidden"
            onChange={(e) => {
              const f = e.target.files?.[0];
              if (f) handleImport(f);
            }}
          />
        </label>
        <button
          type="button"
          onClick={handleExport}
          disabled={exporting}
          className="flex w-full items-center justify-center gap-2 rounded-lg border border-border bg-elevated/60 px-4 py-2.5 text-sm font-medium transition hover:border-strong hover:bg-elevated disabled:opacity-40"
        >
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
            <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
            <polyline points="7 10 12 15 17 10" />
            <line x1="12" x2="12" y1="15" y2="3" />
          </svg>
          {exporting ? t('settings.exporting') : t('settings.export')}
        </button>
      </section>

      {/* Danger zone */}
      <section className="card mb-4 border-danger/30 bg-danger/5 p-4">
        <div className="section-title mb-2 text-danger">{t('settings.danger')}</div>
        <p className="mb-3 text-sm text-muted">{t('settings.wipeDriveBlurb')}</p>
        <button
          type="button"
          onClick={wipeDrive}
          disabled={wiping}
          className="flex w-full items-center justify-center gap-2 rounded-lg border border-danger/40 bg-danger/10 px-4 py-2.5 text-sm font-medium text-danger transition hover:bg-danger/20 disabled:opacity-40"
        >
          <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
            <path d="M3 6h18" />
            <path d="M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2" />
            <path d="M19 6 18 20a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6" />
            <path d="M10 11v6" />
            <path d="M14 11v6" />
          </svg>
          {wiping ? t('settings.wiping') : t('settings.wipeDrive')}
        </button>
      </section>

      <button
        type="button"
        onClick={logout}
        className="flex w-full items-center justify-center gap-2 rounded-xl border border-danger/40 bg-danger/10 px-4 py-3 text-sm font-medium text-danger transition hover:bg-danger/20"
      >
        <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
          <path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4" />
          <polyline points="16 17 21 12 16 7" />
          <line x1="21" x2="9" y1="12" y2="12" />
        </svg>
        {t('settings.signOut')}
      </button>
    </>
  );
}
