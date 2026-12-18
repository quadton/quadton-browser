import type { ExtensionManifest } from '../types';

export const SAMPLE_EXTENSION_MANIFEST: ExtensionManifest = {
  manifestVersion: 1,
  id: 'sample.reading-tint',
  name: 'Reading Tint',
  version: '1.0.0',
  description: 'Adds a warm reading tint to pages. Toggle it from the toolbar.',
  permissions: ['commands', 'contentStyles', 'storage'],
  commands: [
    {
      id: 'toggle',
      title: 'Turn on reading tint',
      description: 'Switch the warm page tint on or off',
      icon: 'sun',
    },
  ],
};
