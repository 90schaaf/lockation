import { parseConfigLenient, type LockationConfig } from '@lockation/core';
import { useState } from 'preact/hooks';
import { downloadSettingsFile, SETTINGS_FILE_NAME } from '../../lib/settings-file.js';
import { issueLabel } from '../issues.js';
import type { TabProps } from '../shared.js';

const ICON = { width: 18, height: 18, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', 'stroke-width': 2.2, 'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'aria-hidden': true } as const;
/** Arrow down into a tray – save the settings as a file. */
const ExportIcon = () => (
  <svg {...ICON}>
    <path d="M12 3v12M7 10l5 5 5-5M4 17v3h16v-3" />
  </svg>
);
/** Arrow up out of a tray – load a settings file. */
const ImportIcon = () => (
  <svg {...ICON}>
    <path d="M12 15V3M7 8l5-5 5 5M4 17v3h16v-3" />
  </svg>
);

/** The settings file – two icons in the settings page header (no tab of its own); an import keeps the disclaimer acceptance. */
export function SettingsFileBar({ config, edit }: Pick<TabProps, 'config' | 'edit'>) {
  return (
    <SettingsFile
      config={config}
      onImport={(next) => edit((d) => {
        const keep = d.disclaimer;
        for (const k of Object.keys(d)) delete (d as Record<string, unknown>)[k];
        Object.assign(d, next, { disclaimer: keep });
      })}
    />
  );
}

/** Export the whole configuration as a JSON file, or import one (validated; the disclaimer acceptance is kept). */
export function SettingsFile({ config, onImport }: { config: LockationConfig; onImport: (c: LockationConfig) => void }) {
  const [msg, setMsg] = useState<{ ok: boolean; text: string }>();
  const download = () => {
    const { disclaimer: _d, ...rest } = config;
    downloadSettingsFile(rest);
    setMsg({ ok: true, text: `Exported ${SETTINGS_FILE_NAME}.` });
  };
  const upload = async (file: File | undefined) => {
    if (!file) return;
    const res = importConfigText(await file.text());
    if (res.ok) {
      onImport(res.config);
      setMsg(
        res.warning
          ? { ok: false, text: `Imported "${file.name}" – ${res.warning}. Fix and save.` }
          : { ok: true, text: `Imported "${file.name}" – check the tabs and save.` },
      );
    } else setMsg({ ok: false, text: res.error });
  };
  // Two icons in the page header; the text is in the tooltip (and read out by screen readers).
  return (
    <span class="file-icons" data-testid="settings-file">
      <button class="icon" onClick={download} data-testid="export-config" aria-label="Export settings" title="Export settings – all settings as a file, to reuse them for another lock">
        <ExportIcon />
      </button>
      <label class="btn icon" aria-label="Import settings" title="Import settings – replaces the current settings (not saved until you save)">
        <ImportIcon />
        <input type="file" accept="application/json,.json" style={{ display: 'none' }} data-testid="import-config" onChange={(e) => void upload((e.target as HTMLInputElement).files?.[0])} />
      </label>
      {msg && (
        <span class={`file-msg small ${msg.ok ? '' : 'error'}`} role="status" data-testid="settings-file-msg">
          {msg.text}{' '}
          <button class="link small" aria-label="close" onClick={() => setMsg(undefined)}>✕</button>
        </span>
      )}
    </span>
  );
}

/**
 * Parse an exported settings file (v1 files are migrated). Invalid values do not block the import: they are loaded as
 * they are (missing ones get their defaults) and shown as problems on the fields – `warning` says how many.
 */
export function importConfigText(text: string): { ok: true; config: LockationConfig; warning?: string } | { ok: false; error: string } {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return { ok: false, error: 'This is not a valid settings file (not JSON).' };
  }
  const res = parseConfigLenient(raw);
  if (!res.ok) {
    const first = res.issues.slice(0, 3).map((i) => `${issueLabel(i.path, undefined) || i.path}: ${i.message}`).join('; ');
    return { ok: false, error: `This is not a valid settings file (${first}).` };
  }
  const n = res.issues.length;
  const parts = [
    n ? `${n} setting${n === 1 ? ' needs' : 's need'} fixing (marked in the tabs)` : '',
    res.dropped.length ? `${res.dropped.length} unreadable value${res.dropped.length === 1 ? ' was' : 's were'} reset to the default (${res.dropped.slice(0, 3).map((p) => issueLabel(p, undefined) || p).join(', ')})` : '',
  ].filter(Boolean);
  return { ok: true, config: res.config, ...(parts.length ? { warning: parts.join('; ') } : {}) };
}
