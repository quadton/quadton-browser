// Sample TypeScript extension. The app build compiles this module to a
// JavaScript chunk; the sandboxed Web Worker loads it and calls activate().
// It has no DOM, network or OS access. Only the permission-checked API is in scope.

import type { QuadtonExtensionApi } from '../api';

const TINT_CSS = `
html, body { background-color: #fff4d6 !important; }
body { color: #2b1d00 !important; }
a { color: #8a4b00 !important; }
`;

export default async function activate(quadton: QuadtonExtensionApi): Promise<void> {
  let enabled = false;

  const apply = (): void => {
    quadton.contentStyles.set(enabled ? TINT_CSS : '');
    quadton.commands.setState('toggle', {
      active: enabled,
      title: enabled ? 'Turn off reading tint' : 'Turn on reading tint',
    });
  };

  quadton.commands.onCommand('toggle', async () => {
    enabled = !enabled;
    await quadton.storage.set('enabled', enabled);
    apply();
  });

  try {
    enabled = (await quadton.storage.get('enabled')) === true;
  } catch {
    enabled = false;
  }
  apply();
}
