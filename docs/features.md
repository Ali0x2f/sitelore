# SiteLore features in detail

[← Back to the README](../README.md)

## Tracker protection

The popup counts, for every open page, which other companies it contacted and which of them are known for tracking. This works on any page, recorded or not, and lives in memory only.

- **Block trackers on this site** cancels their requests before they leave the browser. **Settings → Tracker protection** does it on every site, with a list of exceptions.
- **What is blocked:** known advertising and visit-measuring services, from SiteLore's own list and the lists built into Firefox. Some addresses are blocked only in part: the Facebook pixel is, signing in with Facebook is not.
- **What is not:** payments, sign-in, captchas, consent dialogs, video, shared files, styles and fonts. Chat, feature switches and error reports (Intercom, LaunchDarkly, Sentry and similar) are shown as trackers but left alone, because pages break without them.
- **It is per address.** `www.example.com` and `m.example.com` are two sites. Requests made by a service worker are neither counted nor blocked.
- **It is not a full content blocker.** It has no cosmetic filters and no filter-list subscriptions. It works next to one: requests another add-on stopped are not counted as sent.
- **Delete what this site stored** removes the site's cookies, in every container, and its saved items in open tabs. Databases and caches stay; the message says how to delete those in Firefox.

## Your sites

The dashboard starts with every recorded site: risk, companies that track, vulnerable libraries, requests, space used and last visit.

- **Who follows you** lists companies present on more than one of your sites. They could link your visits; it does not show that they did. A company's own sites are left out.
- **Search every site** finds a domain, part of an address, a technology, a company, a finding or a field name.
- **Compare two sites** puts risk, trackers, technologies and headers side by side.

## Speed

Needs a recorded page load. Each load can be picked from a list.

- **What would help** ranks suggestions by what they would save: large images and scripts, missing compression, files the browser may not keep, repeated and redirected requests, slow answers, heavy third parties, failures. Each opens to the files and numbers behind it. Savings are estimates.
- **What loaded when** draws every request on a time axis, split into waiting and receiving.
- The newest 4,000 requests are looked at. *Look for newer page loads* reads them again.

## Security

Fourteen checks on what the browser saw: encryption, HSTS, content security policy, framing, file types, referrer, camera and location, login cookies, logins in local storage, libraries, source maps, CORS, scripts from other companies and version numbers in headers.

- Each check opens to what it means, **what was seen** and **how to fix it**.
- **Settings to copy** writes only the headers that are missing or weak, for nginx, Apache, Caddy, Cloudflare Pages or Netlify, Express and Next.js. Read them and try them on a test system first.
- **A policy from real traffic** lists what your pages were seen loading. It is a *Report-Only* policy, so browsers report what it would stop and stop nothing. Trackers can be left out.
- Headers come from the last page you loaded. This is a look from the outside, not a security audit.

## Tools for developers

- **Copy as code.** The details of an address show its newest request as curl, JavaScript `fetch`, Python `requests` or PowerShell. Logins become placeholders such as `YOUR_TOKEN`, and secrets in addresses and bodies are masked.
- **TypeScript types** for one address in its details, or for the whole site in the Export menu. They are worked out from the answers seen, so a field is optional when it was missing at least once.
- **HAR export** for the network tools of browsers and other analysers. Bodies that were kept are included with secrets masked; cookies and request headers are left out.
- **Quick search** with `Ctrl+K` or `/` (`Cmd+K` on a Mac) finds sections, sites, addresses, technologies, findings, pages, cookies and settings. `?` lists all shortcuts.

## What recording cannot do

- **A download that breaks off looks complete to the page.** To read text and JSON answers, SiteLore passes them through a Firefox filter. If the connection is lost halfway, Firefox does not tell the page, so its script gets the first part without an error. This only concerns recorded sites; the request list shows the failure.
- **Answers a service worker gives by itself cannot be seen.** The request is listed without a status. What the worker asks the network for is recorded as usual.

## Technology detection (open source)

SiteLore identifies the technologies a site uses (CMS, JavaScript frameworks, web servers, CDNs, analytics, tag managers, payment providers, A/B testing tools and more, with versions when they can be read) using the **[webappanalyzer](https://github.com/enthec/webappanalyzer)** fingerprint rules: an open-source (**GPL-3.0**), community-maintained fork of the rules Wappalyzer published before it went closed-source.

- **Not bundled.** SiteLore stays MIT. The rules are downloaded by your browser from the webappanalyzer repository the first time they are needed (about 3.5 MB, nothing about you or your sites is sent) and refreshed weekly. You can point SiteLore at a fork or a self-hosted copy in Settings, or turn detection off.
- **Quick glance in the popup, on any site.** Click the SiteLore button: SiteLore reads the open page once (read-only), plus its response headers and cookies, and names the main technologies. Open the line to see all of them by category (CMS, frameworks, server, CDN, analytics…) with versions. Nothing is stored for sites you aren't capturing.
- **Logos** come from the same repository. The common ones (about 330, 1 MB) are downloaded once as a fixed set, so the download says nothing about the sites you visit. Others show a letter, unless you allow SiteLore to fetch them as they are found (Settings).
- **Vulnerable versions are tagged.** JavaScript libraries are compared with the open-source [Retire.js](https://github.com/RetireJS/retire.js) database (Apache-2.0, about 50 of the detected technologies). The whole list is downloaded and compared on your device. Click a technology in the Summary for the advisories and the fixed version. A tag means the version is affected, not that the site can be attacked. No tag does not mean safe: servers, CMSs and plugins are not covered, and many sites hide their versions.
- **Vulnerable libraries are findings too.** On captured sites they appear in the Summary, its text export, the history and the Markdown and JSON exports, with the version that fixes them. They add at most 8 points to the risk score: an outdated library is a weakness, not bad behaviour.
- **Vulnerability alerts, right away.** When a page has loaded, SiteLore checks its JavaScript libraries. If a version has known vulnerabilities, the toolbar icon gets a coloured `!` and, from high severity up, Firefox shows a notification (once per site until Firefox restarts). In Settings you choose which sites are checked, the severity for the icon and for notifications, and how often to repeat; the popup can mute a site. Results stay in memory, and private windows never show notifications.
- **A second look for late libraries.** Tag managers and lazy loading add libraries after the page has loaded, so the alert checks once more 5 seconds later. The delay can be changed or turned off.
- **Matched locally** against what SiteLore already sees on captured sites: document response headers, cookies, script URLs, XHR hosts and page URLs, plus a read-only page probe (meta tags, JS globals, DOM selectors, HTML).
- **Wappalyzer-compatible engine** (`lib/techdb.js`): versions (`\;version:\1`), confidence, `implies`, `requires`, `requiresCategory` and `excludes`, with bounded quantifiers to avoid ReDoS.
- A small set of built-in rules still works offline if the rules can't be downloaded.

## Site history

SiteLore keeps a history for every captured site. When a site goes quiet (45 s without new traffic, at most every 10 minutes) or when you click **Checkpoint now**, it takes a compact snapshot (endpoint templates and response key paths, statuses, tech, third parties, security headers, cookie and storage keys, bundle names, findings, risk score) and compares it with the previous one.

| Change | Example |
|---|---|
| New endpoints | `GET /api/v2/admin/stats` (interesting paths are called out) |
| New response fields | `GET /api/user/{id}` + `password_hash` (sensitive names raise the severity) |
| Status regressions | `GET /api/feed: 200 → 404` *(removed or renamed?)* · `200 → 403` *(now needs auth)* |
| New build deployed | `main.3f9a1c.js → main.77aa00.js` (same bundle, new hash) |
| Stack and third parties | `+ Next.js`, `2 new third-party hosts` |
| Security headers | `content-security-policy removed` |
| Cookies and storage | `1 new cookie/storage key: _ga (tracking-id)` |
| Risk | `Risk score 12 → 41 (sketchy)` |

The first snapshot is a single **baseline** entry. *Changes* (something known is now different) are kept apart from *discoveries* (seen for the first time). History is included in JSON exports and in the Markdown report.

## GraphQL schema viewer

**Traffic → GraphQL** shows the API behind sites that use GraphQL: what the site's UI sends, and, when the server allows it, everything else it could send.

- **From traffic, no extra requests:** every operation the site sent (name, type, root fields, variables, persisted-query hashes), parsed with a built-in GraphQL parser that handles fragments, aliases, batches and truncated bodies.
- **Schema rebuilt from traffic** when introspection is off: the queries plus the JSON shapes of the answers give the part of the schema the site uses, with real type names from `__typename` (guessed names are marked).
- **Full schema on request:** *Fetch full schema* sends one introspection query to the site's own endpoint (with your cookies, after you confirm). An open schema is recorded as a finding.
- **Used vs. never used:** every root field and type field is marked as used by the site or not. *Never used by the site* lists the operations the UI didn't call while you browsed (admin tools, old features, other users' features), with names like `admin`, `role`, `token`, `delete` or `export` flagged.
- **Browse and search** queries, mutations, subscriptions and types with clickable type links, arguments, defaults, enums and deprecations; **download the schema as SDL**.
- **Query builder:** *Build query* writes a ready-to-run operation with variables and fields filled in; copy it, copy it as `curl`, or run it. Only **queries** can be run from SiteLore; mutations are copy-only. Requests only go to the site's own domain; optional extra headers (for APIs that need a token) are kept in the tab and never stored.

## WebSocket message capture

Firefox only shows extensions the WebSocket *handshake*, never the messages. Turn on **Live messages** (Settings, or the button under **Traffic → Live messages**) and SiteLore records the messages on captured sites' sockets: chat, live prices, notifications, multiplayer state, GraphQL subscriptions.

- **Message types, not a wall of frames.** Each frame is classified by protocol and type, and thousands of frames fold into a short table with a merged JSON shape per type: `⬇ trade ×4,210 {price:num,size:num,side?:str}`, `⬆ subscribe ×3`.
- **Protocols understood:** plain JSON (`type`/`event`/`action`/`op`… fields), socket.io / engine.io, GraphQL over WebSocket (graphql-ws and subscriptions-transport-ws, with operation names), JSON-RPC, SignalR, STOMP and Phoenix channels. Binary frames are decoded when they are UTF-8, otherwise counted by size.
- **Frame log** with sent/received filter, type filter and search; click a frame to pretty-print it. The last 5,000 frames per site are kept; busy sockets keep content for 25 frames a second per socket and count the rest.
- **Read-only.** It hooks `WebSocket.prototype` (`send`, `onmessage`, `addEventListener`) and adds its own listener. Messages are never changed, delayed or blocked; `EventTarget` and the constructor are left alone. It is off by default because it runs inside the page. Sockets opened inside web workers can't be seen.
- Message types feed the AI endpoint summaries and the Markdown report; exported frames have tokens masked.

## OpenAPI & Postman export (reverse-engineered API docs)

**Export → OpenAPI 3.1 spec** turns what SiteLore saw into an API description you can open in Swagger UI, Redoc, Insomnia, Bruno or Postman, or feed to code generators and API scanners. **Export → Postman collection** gives the same routes as ready-to-send requests (v2.1, with `{{baseUrl}}`, `{{token}}` and example values).

| From SiteLore | In the spec |
|---|---|
| URL templates (`/users/{id}`, `?page&q`) | paths, typed path parameters with real examples, query parameters |
| Response JSON merged across calls | JSON Schema: types, nullable, formats (uuid, date-time, email, uri), `required` = present every time (seen at least twice) |
| Request bodies | `requestBody`, JSON or form-encoded |
| Status codes seen | responses, with a redacted, shortened sample as the example |
| Authorization / cookies / API-key headers | `securitySchemes` (bearer, basic, session cookie by name, API-key header) |
| Same route on several hosts (prod, staging, `api.`) | one operation with several `servers` |
| GraphQL | one operation listing the operation names seen |
| AI explanations (if enabled) | summary and description |
| Routes found only in JavaScript | included, marked `x-sitelore.observed: false` (method assumed GET when the code doesn't show it) |

Sensitive fields keep their type but never their values: no examples for passwords, tokens, emails, phone numbers or IPs, and secrets in samples are masked. Third-party endpoints (analytics, ads) are left out. The export is checked against the official OpenAPI 3.1 and Postman v2.1 schemas.

## Sketchy-behavior detector

Network, DOM, cookie and code checks run on every captured site. The optional **deep runtime watch** (off by default, enable it in Settings) starts at `document_start` in every frame. It wraps sensitive browser APIs with Firefox's `exportFunction`, so it **works even under strict CSPs** and **never blocks or changes the page**. It records *which script* called *what*, and combines that with network and DOM signals:

| Category | What it catches |
|---|---|
| 🧬 **Fingerprinting** | Canvas readback on small canvases, WebGL `UNMASKED_RENDERER`, `OfflineAudioContext`, font probing (`measureText` floods), navigator enumeration, `getBattery`, WebRTC IP leaks, known fingerprinting vendors. Flagged only when **combined** per script |
| 🎯 **Tracking & PII leaks** | Emails or personal fields in requests to third parties (masked), cookie-sync redirect chains, tracker swarms |
| ⌨️ **Keylogging & input capture** | Session-replay vendors, third-party keystroke listeners, third-party scripts reading password/email/card fields, **hidden autofill-harvesting inputs** |
| 🌐 **Network abuse** | Public pages probing `localhost`/LAN (port scanning), crypto-miners (known pools and the WASM + CPU-core pattern), raw-IP and punycode hosts, abuse-prone TLDs, invisible third-party iframes, mixed content |
| 🎭 **Manipulation** | Pop-ups without a click, back-button hijacking (`pushState` floods), clipboard reads and silent writes, permission prompts on load, transparent click-jacking overlays, multi-site redirect chains |
| 🧩 **Code tricks** | Obfuscated bundles (obfuscator.io `_0x…`, packers, JSFuck, escaped strings), anti-debugging `debugger` loops, third-party `eval`. Plain minified code is **not** flagged |

Every finding has a severity. The score caps each category so one noisy area can't dominate: Low · Some tracking · Be careful · Be very careful. The score shows in the popup, the Summary, with the points per area under *How the risk adds up*, and the findings feed the AI's site summary.
