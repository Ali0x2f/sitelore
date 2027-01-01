// Shared settings for `web-ext lint | build | run` (npm run lint / build / start).
export default {
  ignoreFiles: [
    'firefox-shots',
    'tests', 'scripts', 'docs', '.github',
    'package.json', 'package-lock.json', 'web-ext-config.mjs', 'live-report.json', 'CHANGELOG.md', 'CONTRIBUTING.md',
  ],
  build: { overwriteDest: true, filename: 'sitelore-{version}.zip' },
};
