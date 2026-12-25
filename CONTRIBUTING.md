# Contributing to SiteLore

Bug reports, ideas and pull requests are welcome. For anything large, open an issue first so we can agree on the approach.

## Set up

You need Node 20 or later and Firefox 140 or later. There is no build step.

```bash
git clone https://github.com/Ali0x2f/sitelore.git
cd sitelore
npm ci
npm start          # opens a fresh Firefox with SiteLore loaded
```

You can also load it by hand: open `about:debugging#/runtime/this-firefox`, click **Load Temporary Add-on…** and pick `manifest.json`.

## Good places to start

| I want to add… | Look at |
|---|---|
| A built-in technology fingerprint | `RULES` in `lib/classify.js` |
| A secret pattern for the script scanner | `SECRET_PATTERNS` in `lib/jsextract.js` |
| A well-known path for the prober | `WELL_KNOWN` in `background/discover.js` |
| An AI provider | `PROVIDERS` in `background/llm/index.js` |

The [architecture section](README.md#-architecture) of the README explains what each folder does.

## Ground rules

- **Keep `lib/` pure.** No browser APIs, network or storage there, and cover new code with a test in `tests/`.
- **Plain JavaScript only.** No bundler, no minified code, no runtime dependencies. The source is what users install.
- **Private by default.** Nothing may leave the browser unless the user asks for it, and secrets are masked in exports and redacted from AI prompts. If you change what is stored or sent, update `PRIVACY.md`.
- **Leave pages alone.** Code that runs inside a page must not change how the site behaves. Anything that hooks page APIs is opt-in.
- **Only test sites you are allowed to test.** Use made-up data such as `shop.example` in tests and screenshots.

## Before you open a pull request

```bash
npm run check      # unit tests, end-to-end simulation and lint
```

All the checks:

```bash
npm install        # dev dependencies: fake-indexeddb, linkedom, web-ext
npm test           # unit tests for the pure modules
npm run e2e        # runs the real background code against synthetic traffic in Node
npm run live       # runs it against real public websites (homepage, scripts, robots.txt, sitemap)
npm run lint       # web-ext lint (addons.mozilla.org rules)
FIREFOX=/path/to/firefox npm run firefox   # real Firefox, headless, over WebDriver BiDi: local test site
                                           # (JSON, GraphQL, WebSocket) + public sites with capture off vs on
```

If you touched capture or content scripts, also run the real-browser test:

```bash
FIREFOX=/path/to/firefox npm run firefox
```

Keep each pull request to one change, and add a screenshot if the interface looks different.

## Reporting bugs

Use the bug report form. **Remove tokens, cookies and personal data** from anything you attach: exports mask what they can recognise, but not everything.
