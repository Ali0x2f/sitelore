# Publishing on addons.mozilla.org (AMO)

Everything to paste into the AMO submission form, plus notes for the reviewer.

## Steps

1. `npm ci && npm run check && npm run build`: creates `web-ext-artifacts/sitelore-0.6.0.zip`.
2. Go to https://addons.mozilla.org/developers/addon/submit/distribution and sign in.
3. Choose **On this site** (listed) and upload the zip.
4. Source code: SiteLore has **no build step, no bundler, no minification**. Answer **No** to "Do you need to submit source code?" (the package *is* the source). If a reviewer asks, point them to this repository and tag.
5. Fill in the listing with the text below, add screenshots (`docs/screenshots/`: popup, summary, home, speed, security, traffic, graphql, messages, storage, changes; regenerate with `CHROME=… npm run screenshots`), set the privacy policy (paste `PRIVACY.md`).
6. Paste the reviewer notes below into **Notes to Reviewer**.
7. After approval, download the signed `.xpi` from AMO and attach it to the GitHub release.

Self-distribution instead: `npx web-ext sign --channel unlisted --api-key … --api-secret …` (keys from https://addons.mozilla.org/developers/addon/api/key/) returns a signed `.xpi` without a public listing.

## Listing

**Name:** SiteLore

**Summary** (250 characters max):
> See who tracks you, block them, and understand any website in plain words. For developers: every request, API and GraphQL operation, page speed and security checks with fixes to copy. Everything stays on your device.

**Categories:** Privacy & Security · Web Development

**Tags:** privacy, tracker blocker, security, developer tools, performance, api, graphql, websocket, openapi, cookies

**Support site:** https://github.com/Ali0x2f/sitelore/issues · **Homepage:** https://github.com/Ali0x2f/sitelore

**License:** MIT

**Description:**

> SiteLore shows what websites do while you use them. Everything runs on your device, and nothing is sent anywhere unless you set up an AI provider yourself.
>
> **If you just browse**
> • Click the button on any page to see which companies track you there, and block them with one switch, on that site or everywhere
> • Read a verdict in plain words: is this site worrying, why, and what you can do about it
> • See which companies can link your visits across your sites, and delete what a site stored
> • Be told when a site runs software with known weaknesses
>
> **If you run a website**
> • Speed: what makes a page slow, what would help most and a timeline of every request
> • Security: checks on encryption, headers, cookies and libraries, with settings to copy for nginx, Apache, Caddy, Cloudflare, Netlify, Express and Next.js, and a content security policy drafted from real traffic
> • What changed since your last visit: new addresses, removed fields, new versions, new trackers
>
> **If you write or test software, there is much more.**
>
> **What it maps**
> • Every request: endpoints grouped into URL templates (/users/{id}), statuses, auth kinds, hosts and third parties
> • JSON shapes of requests and responses, merged across calls, plus inline page data (__NEXT_DATA__, JSON-LD, state)
> • Cookies, localStorage, sessionStorage and IndexedDB, classified (session, auth token, JWT, tracking ID, consent…), values kept local
> • WebSocket messages (optional), folded into message types: socket.io, GraphQL subscriptions, JSON-RPC, SignalR, STOMP and more
> • The technology stack with versions (open-source webappanalyzer rules), at a glance in the toolbar popup
> • JavaScript libraries with known vulnerabilities (Retire.js list, compared on your device): the toolbar icon is marked and Firefox can notify you. Configurable, and it can be turned off
>
> **What it finds**
> • Endpoints referenced in JavaScript, robots.txt and the sitemap but never called
> • Fields the API returns but the page never shows, feeds, source maps, secret-looking strings, staging hosts
> • GraphQL operations, the schema (from traffic or by introspection on request) and the fields the UI never uses
> • Sketchy behavior: fingerprinting, clipboard reads, pop-ups, autofill traps, invisible frames, with a risk score
>
> **Exports**: readable summary, Markdown report, JSON, OpenAPI 3.1, Postman, HAR and TypeScript types. Any request can be copied as curl, JavaScript, Python or PowerShell.
>
> **AI is optional.** Plug in Ollama (local), DeepSeek, Gemini, an OpenAI-compatible endpoint or Claude to get plain-English explanations of each endpoint and a site summary. SiteLore compacts and caches what it sends to keep token use low, and shows the estimated cost before each run.
>
> Only use SiteLore's active features (JS scan, probe, GraphQL requests) on sites you own or are allowed to test.

## Notes to reviewer

> **No build step.** The package is the source: plain ES modules, no bundler, no minified or obfuscated code. Repository: https://github.com/Ali0x2f/sitelore (tag v0.6.0). Run `npm ci && npm test && npm run e2e` to execute the unit tests and an end-to-end simulation of the background code.
>
> **Permissions**
> • `webRequest` + `webRequestBlocking`: to observe requests on sites the user switched capture on for, and to keep the last page's response headers per tab in memory (never stored) for the popup's technology glance. `webRequestBlocking` has two uses. `filterResponseData` copies response bodies of API-like requests on recorded sites; the data is passed through unchanged. And **tracker blocking, off by default**: when the user switches it on for a site (popup) or for every site (Settings), requests to known trackers are cancelled in `background/protect.js`. The rules are in the package (`lib/protect.js`, `lib/classify.js`, `lib/companies.js`) and use Firefox's own `urlClassification`; no filter list is downloaded. The blocking listener is only registered while blocking is on somewhere, apart from the moment at startup until the settings are read. Requests are never redirected or modified. The one header change is on SiteLore's own calls to a local Ollama server (the `Origin` header is removed, because Ollama rejects extension origins).
> • To tell the user who tracks a page, `background/protect.js` counts per open tab which other companies are contacted. This is in memory only and never stored.
> • `<all_urls>`: the user picks which sites to capture from the popup (off for every site by default); host access is needed for webRequest and for content scripts on those sites. Content scripts are registered dynamically only for captured sites (`browser.contentScripts.register`); the vulnerability check described below runs on every site unless the user limits it.
> • `cookies`: lists the captured site's cookies for the storage analysis (values stay local), and deletes the current site's cookies when the user clicks "Delete what this site stored" and confirms.
> • `tabs`: current tab URL for the popup, and the "Record and reload" button.
> • `notifications`: tells the user when a page runs a library version with known vulnerabilities (configurable, can be turned off).
> • `storage`, `unlimitedStorage`: the local knowledge base (IndexedDB) can grow large on busy sites.
>
> **Remote data, not remote code.** Technology detection downloads the open-source webappanalyzer rule files (JSON, GPL-3.0) from raw.githubusercontent.com. They contain technology names, categories and regular-expression patterns that the bundled engine (`lib/techdb.js`) matches against headers, URLs and page HTML. Technology logos (SVG and PNG) come from the same repository, are stored as data and only shown through `<img>`, where scripts in an SVG do not run. The Retire.js vulnerability list (JSON, Apache-2.0) comes from raw.githubusercontent.com too; only its version ranges, IDs, summaries and links are used. Nothing downloaded is executed; patterns are compiled with bounded quantifiers to avoid ReDoS. The feature can be turned off in Settings.
>
> **Page interaction.** On captured sites, `content/content.js` reads the page (inline JSON, links, forms, meta tags) without changing it. Two opt-in settings, off by default, hook page APIs with `exportFunction`: "Deep behaviour watch" (`content/watch.js`) counts calls to fingerprinting-related APIs, and "Live messages (WebSocket)" (`content/wscapture.js`) reads WebSocket messages. Both call the original functions unchanged. For vulnerability alerts (on by default, can be limited to captured sites or turned off) the same read-only probe runs once per page load, and once more a few seconds later, in a reduced form: it reads library version globals, script addresses and a few selectors, no page text or HTML, and keeps the result in memory only. The popup runs a one-time read-only probe (`content/techprobe.js`) in the active tab to list its technologies.
>
> **Network requests SiteLore makes itself**: the rule files, logos and vulnerability list above; AI providers only if the user configures one and grants the optional `websiteContent` data-collection permission (prompted when saving settings); and user-initiated requests to the inspected site (script scan as part of "Check", opt-in probe, GraphQL introspection/query after a confirm dialog, mutations are never sent).
>
> **Private windows:** nothing from them is stored, even on sites the user records. If the user allows SiteLore there, the popup, tracker blocking and the vulnerability alerts work from memory only, and the blocking switch cannot be changed there because that would save the address.
>
> **Data collection:** `data_collection_permissions.required: ["none"]`, `optional: ["websiteContent"]` (AI only). No telemetry, no developer server.
>
> **First run:** a welcome page (`welcome/`, part of the package) opens once after installation.
>
> **To test:** open any site → SiteLore popup, which names the trackers of the page; switch "Block trackers on this site" on and reload to see them blocked. Then → "Record and reload" → browse → open the popup again and click its main button for the dashboard, then "Check"; the tabs below the header have the details. The popup's "Built with" section works on any page without capture.
