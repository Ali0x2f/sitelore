# SiteLore features in detail

[← Back to the README](../README.md)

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

The **GraphQL** tab shows the API behind sites that use GraphQL: what the site's UI sends, and, when the server allows it, everything else it could send.

- **From traffic, no extra requests:** every operation the site sent (name, type, root fields, variables, persisted-query hashes), parsed with a built-in GraphQL parser that handles fragments, aliases, batches and truncated bodies.
- **Schema rebuilt from traffic** when introspection is off: the queries plus the JSON shapes of the answers give the part of the schema the site uses, with real type names from `__typename` (guessed names are marked).
- **Full schema on request:** *Fetch full schema* sends one introspection query to the site's own endpoint (with your cookies, after you confirm). An open schema is recorded as a finding.
- **Used vs. never used:** every root field and type field is marked as used by the site or not. *Never used by the site* lists the operations the UI didn't call while you browsed (admin tools, old features, other users' features), with names like `admin`, `role`, `token`, `delete` or `export` flagged.
- **Browse and search** queries, mutations, subscriptions and types with clickable type links, arguments, defaults, enums and deprecations; **download the schema as SDL**.
- **Query builder:** *Build query* writes a ready-to-run operation with variables and fields filled in; copy it, copy it as `curl`, or run it. Only **queries** can be run from SiteLore; mutations are copy-only. Requests only go to the site's own domain; optional extra headers (for APIs that need a token) are kept in the tab and never stored.

## WebSocket message capture

Firefox only shows extensions the WebSocket *handshake*, never the messages. Turn on **WebSocket capture** (Settings, or the button in the dashboard's **Sockets** tab) and SiteLore records the messages on captured sites' sockets: chat, live prices, notifications, multiplayer state, GraphQL subscriptions.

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
