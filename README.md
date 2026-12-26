<div align="center">

<img src="docs/sitelore-logo.svg" alt="SiteLore: AI website knowledge base" width="200">

### 🕵️ Learn the hidden lore of any website: map every request, API endpoint and JSON payload into a local AI knowledge base.

**SiteLore** is a free, open-source **Firefox extension** for **API endpoint discovery**, **hidden parameter finding** and **website reconnaissance**.
It watches the traffic your browser already makes, reverse-engineers what every endpoint does with **AI (Ollama, DeepSeek, Gemini, OpenAI or Claude)**,
and surfaces what the page **doesn't show you**: unused fields, undocumented routes, feeds, source maps and leaked keys.

> **🔌 No AI required.** Out of the box SiteLore runs **100% locally**. It captures every request, organizes every endpoint, computes the stats, finds hidden content and flags sketchy behavior, all without a model. AI is an **optional** layer that adds plain-English explanations and chat.

[![Firefox](https://img.shields.io/badge/Firefox-Extension-FF7139?logo=firefoxbrowser&logoColor=white)](#-install-in-30-seconds)
[![AI optional](https://img.shields.io/badge/AI-optional-9ccf6b)](#-no-ai-no-problem)
[![License: MIT](https://img.shields.io/badge/License-MIT-8b5cf6.svg)](LICENSE)
[![PRs welcome](https://img.shields.io/badge/PRs-welcome-22d3ee.svg)](#-contributing)
[![Ollama](https://img.shields.io/badge/Ollama-local%20LLM-000?logo=ollama&logoColor=white)](#-ai-providers)
[![DeepSeek](https://img.shields.io/badge/DeepSeek-supported-4D6BFE)](#-ai-providers)
[![Gemini](https://img.shields.io/badge/Gemini-supported-8E75B2?logo=googlegemini&logoColor=white)](#-ai-providers)
[![Claude](https://img.shields.io/badge/Claude-supported-D97757?logo=anthropic&logoColor=white)](#-ai-providers)
[![No build step](https://img.shields.io/badge/build-none%2C%20plain%20JS-success)](#-architecture)
[![GitHub stars](https://img.shields.io/github/stars/Ali0x2f/sitelore?style=social)](https://github.com/Ali0x2f/sitelore/stargazers)

[Install](#-install-in-30-seconds) · [No AI needed](#-no-ai-no-problem) · [Features](#-features) · [How it works](#-how-it-works) · [AI providers](#-ai-providers) · [Use cases](#-use-cases) · [Roadmap](#-roadmap)

<img src="docs/screenshots/simple.png" alt="SiteLore Simple view: a plain-language verdict, what stands out and who the site shares data with" width="860">

<table>
<tr>
<td><img src="docs/screenshots/popup.png" alt="SiteLore popup: verdict, top findings and technologies at a glance" width="260"></td>
<td><img src="docs/screenshots/overview.png" alt="SiteLore Expert view: requests, endpoints, technologies and risk" width="560"></td>
</tr>
</table>

<sub>Screenshots use a fictional shop (<code>shop.example</code>). Regenerate them with <code>CHROME=/path/to/chrome npm run screenshots</code>.</sub>

<details>
<summary><b>More screenshots</b>: endpoints, findings, GraphQL, WebSocket messages, change history, storage, risk, settings</summary>

<img src="docs/screenshots/endpoints.png" alt="Endpoints table" width="860">
<img src="docs/screenshots/findings.png" alt="Findings grouped by type with explanations" width="860">
<img src="docs/screenshots/graphql.png" alt="GraphQL schema viewer with operations the site never calls" width="860">
<img src="docs/screenshots/sockets.png" alt="WebSocket message types and frame log" width="860">
<img src="docs/screenshots/history.png" alt="Change history timeline" width="860">
<img src="docs/screenshots/storage.png" alt="Cookies, localStorage and sessionStorage" width="860">
<img src="docs/screenshots/risk.png" alt="Sketchy behavior report" width="860">
<img src="docs/screenshots/settings.png" alt="Settings" width="860">
</details>

</div>

---

## ✨ Why SiteLore?

- 👁️ **Simple or Expert, one click apart.** The *Simple* view answers in plain words: is this site worrying, what stands out, who else hears about your visit. The *Expert* view has every request, endpoint and tool.
- 🔌 **Works without AI.** Everything except the explanations and chat runs locally. Add Ollama, DeepSeek, Gemini, OpenAI or Claude only if you want them.
- 🗂️ **Every endpoint organized.** A path tree grouped by API area, with hits, status mix, methods, sources, auth and JSON schemas, plus site-wide stats.
- 🧭 **See the whole site, not just JSON.** Every request is logged and classified: documents, XHR/fetch, GraphQL, websockets, scripts, images, fonts, beacons, trackers and redirects. You get a picture of the site's **architecture, tech stack, hosts and third parties**.
- 🧠 **AI explains every endpoint.** *"`GET /api/v2/orders/{id}` returns an order with line items for the order-history page; `customer.email` and `internal_notes` are never shown in the UI."*
- 🕵️ **Find what's hidden.** API fields that never render, endpoints only referenced in JS bundles, `robots.txt` secrets, sitemap pages you never visited, hidden inputs and links, HTML comments, RSS/Atom/JSON feeds, source maps and masked keys.
- 🛡️ **Catch sketchy behavior.** A 0–100 *sketchiness score* for every site, built from what its scripts actually do in your browser.
- 💸 **Light on tokens.** Raw traffic never goes to the AI. SiteLore sends deduplicated, **one-line schema sketches**, caches every answer and only re-analyzes endpoints that changed.
- 🔒 **Local-first and private.** Everything lives in your browser's IndexedDB. Run it 100% offline with **Ollama**. Secrets are redacted before any prompt leaves your machine.
- ⚡ **Zero build.** Plain JavaScript ES modules. Clone it, load it, done.

## 🛠 Install in 30 seconds

```bash
git clone https://github.com/Ali0x2f/sitelore.git
```

Requires **Firefox 140 or later** (desktop; 142+ on Android).

1. Open **`about:debugging#/runtime/this-firefox`** in Firefox.
2. Click **Load Temporary Add-on…** and pick `sitelore/manifest.json`.
3. Pin the SiteLore button and open any site. The popup shows **what the site is built with** right away; click **Capture & reload** to start recording it.

> Prefer the CLI? `npx web-ext run` from the repo folder starts a fresh Firefox with SiteLore loaded.

## 🧑‍💻 Usage

1. **Capture.** Open a site, click the toolbar button, choose **Capture & reload** and use the site for a moment.
2. **Read the summary.** *Open the summary* shows the **Simple view**: a verdict, what stands out and short answers about the site. Click any line for what it means and what you can do.
3. **Run a full check.** One button scans the site's scripts, `robots.txt` and sitemap, looks for hidden content, identifies technologies and re-checks the risk. No AI.
4. **Go deeper.** Switch to **Expert** for endpoints, requests, GraphQL, sockets, pages, findings, risk, storage and history. The single checks, the prober and AI are under *Tools*. SiteLore remembers which view you prefer.
5. **Export.** A readable summary, the full Markdown report, a JSON KB, an OpenAPI 3.1 spec or a Postman collection.
6. **Ask (optional).** With an AI provider set, *AI explain* shows a token estimate first, then describes new or changed endpoints; *Ask AI* answers questions about the site.

## 🚀 Features

| | Feature | What you get |
|---|---|---|
| 🌐 | **Full request capture** | Method, URL, type, status, size, timing, initiator, redirect chain, auth kind (bearer/cookie/api-key: names only, never values) |
| 🧩 | **Smart classification** | `api` · `graphql` (per operation name) · `auth` · `feed` · `websocket` · `tracker` · `document` · `script` · static assets |
| 🚨 | **Vulnerability alerts** | The toolbar icon is marked, and Firefox can notify you, as soon as a page loads a JavaScript library version with known vulnerabilities ([Retire.js](https://github.com/RetireJS/retire.js) list, compared on your device). [Details](docs/features.md#technology-detection-open-source) |
| 🏗️ | **Technology detection** | ~7,000 technologies with versions (CMS, frameworks, servers, CDNs, analytics, payments…) from the open-source [webappanalyzer](https://github.com/enthec/webappanalyzer) rules, matched locally against headers, cookies, script URLs, meta tags, JS globals and the DOM. [Details](docs/features.md#technology-detection-open-source) |
| 🧬 | **Endpoint templating** | `/users/123/posts?page=2` → `/users/{id}/posts?page`, plus UUIDs, ObjectIds, hashes, JWTs, slugs |
| 📐 | **Schema inference** | Merged JSON shapes across responses, optional/nullable keys, id-keyed maps collapsed, sensitive keys flagged |
| 🍪 | **Cookies & web storage** | Every cookie via the cookies API (HttpOnly, third-party and partitioned included), localStorage, sessionStorage and IndexedDB names; classified (session, auth token, JWT decoded locally, tracking ID, consent, feature flags, app state…), change tracking, security findings. Values stay local, masked in exports and never sent to AI |
| 🔌 | **WebSocket messages** | Opt-in capture of socket messages, folded into message types with JSON shapes (socket.io, GraphQL subscriptions, JSON-RPC, SignalR, STOMP, Phoenix, plain JSON) plus a searchable frame log |
| 🧬 | **GraphQL schema viewer** | Operations the site sends, a schema rebuilt from traffic or fetched by introspection, used vs. never-used fields, SDL download and a query builder |
| 📦 | **Inline data harvesting** | `__NEXT_DATA__`, `__NUXT__`, Apollo/Redux state, `ld+json`, `application/json` script tags |
| 🔎 | **JS bundle scanner** | Endpoint strings and template literals, masked secrets (AWS, Google, Stripe, GitHub, Slack, JWT…), source maps |
| 🤖 | **robots.txt & sitemap** | Disallowed paths become endpoints; sitemap templates you haven't visited are listed |
| 🛰️ | **Opt-in prober** | Same-origin, rate-limited `GET`s to discovered endpoints and well-known paths (`/swagger.json`, `/openapi.json`, `/feed`, `/.well-known/*`) |
| 🕵️ | **Hidden-content finder** | Fields never rendered, sensitive keys, unused or internal routes, hidden inputs and links, comments, `data-*` URLs, missing headers |
| 📜 | **Site history** | Every site is snapshotted when it goes quiet and diffed against the last snapshot: new endpoints, new response fields, 200 → 403/404 regressions, new JS builds deployed, tech, third-party, header, cookie and risk changes, on a timeline |
| 🛡️ | **Sketchy-behavior detector** | Fingerprinting, session replay, keystroke listeners, PII sent to third parties, local-network probing, miners, autofill traps, clipboard and back-button tricks, obfuscated code, plus a 0–100 score |
| 🧠 | **AI analysis** | Purpose, UI feature, entities, sensitive fields and hidden fields per endpoint, plus a site summary, feature map and leads |
| 💬 | **Ask the KB** | Chat with the knowledge base: *"Is there an admin API?"*, *"Which endpoint leaks emails?"*, *"Where are the feeds?"* |
| 🖥️ | **Clean dark UI** | A dark dashboard with restrained gold, dark-fantasy accents, an endpoint path tree, stats strips and fast filters |
| 📝 | **Plain-language summary** | A verdict, the findings ranked by importance with what they mean and what you can do, and short answers about sharing, storage, hidden content, data, technologies and changes. Built locally from rules, no AI |
| 📤 | **Export** | A one-page **summary**, the full KB as JSON (import it on another machine), a shareable **Markdown report**, an **OpenAPI 3.1 spec** or a **Postman collection** of the API SiteLore reconstructed |

## 🔌 No AI? No problem

SiteLore is a recon tool first and an AI tool second. With the default **AI: None** setting:

| Feature | Needs AI? |
|---|:-:|
| Capture every request, redirects, auth kinds, headers | ❌ |
| Endpoint map: templates, path tree, hits, statuses, methods, sources | ❌ |
| Site stats: request mix, hosts, third parties, tech stack, assets, cookies | ❌ |
| JSON schema inference and inline state harvesting | ❌ |
| JS scan, robots.txt, sitemap, prober | ❌ |
| Cookies, localStorage, sessionStorage capture and analysis | ❌ |
| Hidden-content finder | ❌ |
| Sketchy-behavior detector and score | ❌ |
| JSON / Markdown / OpenAPI 3.1 / Postman export | ❌ |
| Plain-English endpoint explanations and site summary | ✅ optional |
| "Ask the KB" chat | ✅ optional |

What the local endpoint map and stats look like (illustrative):

```text
› sitelore ~ https://shop.example                          ● local mode (no AI)
─────────────────────────────────◆─────────────────────────────────
 totals      endpoints 96 · hits 1,284 · json schemas 61 · third-party 14
 category    api 41 · graphql 7 · auth 5 · feed 2 · inline 9 · other 32
 responses   2xx 1,190 · 3xx 44 · 4xx 47 · 5xx 3
 auth seen   bearer 38 · cookie 52 · none 6

 ▸ /api/v2                 api  graphql        2xx·806 4xx·12     38 ep · 812 hits
     GET   /api/v2/products/{id}           api   312  200          {…}
     GET   /api/v2/products?page&sort      api   201  200          {…}
     POST  /api/v2/cart/items              api    44  201 422      {…}
 ▸ /graphql                graphql         2xx·188            7 ep · 188 hits
     POST  /graphql#GetProduct             graphql 96 200          {…}
 ▸ /auth                   auth            2xx·21 4xx·3       5 ep · 24 hits
```

## 🔧 How it works

```mermaid
flowchart LR
    A["🌐 Browser traffic<br/>webRequest + filterResponseData"] --> B["🧩 Classify<br/>api · graphql · auth · feed · tracker"]
    P["📄 Content script<br/>inline JSON · forms · comments · feeds"] --> B
    J["🔎 JS / robots / sitemap scan"] --> B
    B --> C["🧬 Template + dedupe<br/>/users/{id}"]
    C --> D["📐 Schema merge<br/>+ redaction"]
    D --> KB[("📚 IndexedDB<br/>knowledge base")]
    KB --> H["🕵 Hidden finder<br/>local heuristics"]
    KB --> X["💸 Compactor<br/>one-line sketches · batches · cache"]
    X --> L["🧠 LLM<br/>Ollama · DeepSeek · Gemini · OpenAI · Claude"]
    L --> KB
    H --> KB
    KB --> U["📊 Dashboard · 💬 Ask the KB · 📤 Export"]
```

## 🤖 AI providers

AI is **optional and off by default**. Pick a provider in **Settings**: **Ollama** (local, no key), **DeepSeek**, **Google Gemini**, **Anthropic Claude** or any **OpenAI-compatible** endpoint. Keys stay in your browser and are never exported.

SiteLore sends short, deduplicated schema sketches instead of raw traffic, caches answers and shows a token estimate before each run. See [default models and token savings](docs/ai.md).

## 📚 Learn more

- [Technology detection (open source)](docs/features.md#technology-detection-open-source): about 7,000 technologies with versions, matched locally
- [Site history](docs/features.md#site-history): what changed since your last visit
- [GraphQL schema viewer](docs/features.md#graphql-schema-viewer): operations, schema and the fields the site never uses
- [WebSocket message capture](docs/features.md#websocket-message-capture): messages folded into types with JSON shapes
- [OpenAPI & Postman export (reverse-engineered API docs)](docs/features.md#openapi--postman-export-reverse-engineered-api-docs): turn captured traffic into API docs
- [Sketchy-behavior detector](docs/features.md#sketchy-behavior-detector): what is checked and how the score works
- [AI providers](docs/ai.md#ai-providers) and [how SiteLore saves tokens](docs/ai.md#built-to-save-tokens)
- [Privacy policy](PRIVACY.md) and [changelog](CHANGELOG.md)

## 🪶 Light touch on pages

SiteLore only injects scripts into sites **you switched capture on for** (registered dynamically, nothing runs elsewhere). Response bodies are teed only for successful first-party text/API responses, never for streams (SSE, NDJSON, gRPC-web). The API-hooking watcher is opt-in. If a site still misbehaves, switch capture off for it and reload.

## 🎯 Use cases

- 🐞 **Bug bounty and pentest recon:** map the attack surface, spot IDOR-prone templates, unused endpoints, debug routes and over-fetching APIs.
- 🔁 **API reverse-engineering:** document a private API in minutes with schemas, auth, examples and an AI description.
- 📰 **Feed and content discovery:** find RSS/Atom/JSON feeds, sitemaps and pages that are reachable but not linked.
- 🔍 **OSINT and competitive research:** tech stack, third parties, trackers and infrastructure at a glance.
- 🧪 **Frontend and QA debugging:** see exactly which calls a page makes, how often and with what payload shape.
- 🛡️ **Privacy auditing:** list every tracker, beacon and third-party host a site talks to.

## ⚖️ Responsible use

SiteLore is **passive by default**: it records traffic your own browser already makes. *Full check* and *Scan scripts* fetch public bundles, `robots.txt` and the sitemap. **Probing is off by default** and, when enabled, sends only same-origin, rate-limited `GET` requests, skipping destructive-sounding paths (`logout`, `delete`, `reset`…).
Only use active features on sites **you own or are explicitly authorised to test** (e.g. within a bug bounty program's scope). You are responsible for how you use this tool.

## 🏛 Architecture

```
manifest.json              MV2, Firefox (needs webRequest.filterResponseData)
background/
  main.js                  message router, badge, Ollama Origin fix
  capture.js               webRequest listeners: all requests + teed text bodies
  pipeline.js              classify → template → dedupe → schema → buffered IndexedDB writes
  inline.js                content-script page data and inline JSON
  discover.js              JS scanner, robots/sitemap, opt-in prober, hidden-content finder
  sketchy.js               sketchy-behavior signals → findings + score
  analyzer.js              incremental, batched, budgeted, hierarchical AI analysis + chat
  llm/                     ollama · openai_compat (DeepSeek/OpenAI/…) · gemini · anthropic
  kb.js · settings.js      IndexedDB store, settings
lib/                       pure, unit-tested: classify, template, schema, compact, redact, jsextract, sketchy, report,
                           summary + findings (the Simple view's verdict and wording)
content/content.js         inline JSON, state globals, forms, comments, hidden links, feeds
content/watch.js           runtime API watcher (fingerprinting, input capture, clipboard, pop-ups…)
popup/ dashboard/ options/ UI (plain HTML/CSS/JS)
```

```bash
npm test        # node --test tests/*.test.mjs (pure modules)
npm run lint    # web-ext lint
npm run build   # package as .zip/.xpi
```

## 🗺 Roadmap

- [x] Capture every request + classification + tech fingerprinting
- [x] Inline JSON / state harvesting, schema inference, URL templating
- [x] Dashboard, request log, JSON/Markdown export
- [x] Multi-provider AI with token-saving pipeline
- [x] JS scanner, robots/sitemap, prober, hidden-content finder, KB chat
- [x] Sketchy-behavior detector with a sketchiness score
- [x] Cookies, localStorage, sessionStorage and IndexedDB capture
- [x] Site history: snapshots diffed into a change log
- [x] Open-source technology detection (webappanalyzer rules)
- [x] OpenAPI 3.1 / Postman export of the reconstructed API
- [x] WebSocket message capture with message types and shapes
- [x] GraphQL schema viewer: operations from traffic, introspection, used/unused fields, SDL, query builder
- [x] Simple view (plain-language summary) and Expert view
- [x] Alerts for JavaScript libraries with known vulnerabilities
- [ ] Chrome/Edge port (MV3 + DevTools network panel)
- [ ] Publish on addons.mozilla.org

## 🤝 Contributing

PRs and issues are welcome! See [CONTRIBUTING.md](CONTRIBUTING.md) for setup and ground rules. Good first issues: new tech fingerprints (`lib/classify.js`), secret patterns (`lib/jsextract.js`), well-known paths (`background/discover.js`) and new LLM providers (`background/llm/`).
Keep `lib/` pure and covered by `node --test`.

## ⭐ Star history

If SiteLore helped you find something cool, **give it a star**. It really helps others discover the project.

[![Star History Chart](https://api.star-history.com/svg?repos=Ali0x2f/sitelore&type=Date)](https://star-history.com/#Ali0x2f/sitelore&Date)

---

<div align="center">
<sub>MIT © Ali0x2f · <b>Keywords:</b> API endpoint discovery · hidden parameter finder · AI recon tool · bug bounty Firefox extension · website reverse engineering · JSON knowledge base · LLM web security · OSINT browser extension · RSS feed finder · browser fingerprinting detector · privacy audit tool</sub>
</div>
