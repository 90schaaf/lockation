/** The settings file (export / import of a lock's configuration) – shared by the config page and the lock page. */
export const SETTINGS_FILE_NAME = 'lockation-config.json';

/** Save a settings file (the configuration without the disclaimer acceptance) in the browser. */
export function downloadSettingsFile(config: object, fileName = SETTINGS_FILE_NAME) {
  const blob = new Blob([JSON.stringify(config, null, 2)], { type: 'application/json' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = fileName;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}
