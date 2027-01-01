<div align="center">

<img src="docs/sitelore-logo.svg" alt="SiteLore" width="260">

**See what websites do while you use them.**

A free, open-source Firefox extension that shows who tracks you, blocks them if you want, explains a site in plain words,
and gives developers a complete map of its requests, API, speed and security. Everything runs on your device.

[![CI](https://github.com/Ali0x2f/sitelore/actions/workflows/ci.yml/badge.svg)](https://github.com/Ali0x2f/sitelore/actions/workflows/ci.yml)
[![Firefox 140+](https://img.shields.io/badge/Firefox-140%2B-0b6066?logo=firefoxbrowser&logoColor=white)](#install)
[![License: MIT](https://img.shields.io/badge/license-MIT-0b6066.svg)](LICENSE)

[Install](#install) · [What you get](#what-you-get) · [Features](#features) · [Privacy](#privacy) · [For developers of SiteLore](#architecture) · [Roadmap](#roadmap)

<img src="docs/screenshots/summary.png" alt="The Summary: a verdict in plain words, what was found, who hears about your visit and what the site is built with" width="860">

</div>

## What you get

**If you just browse**

- Click the button on any page to see which companies track you there. One switch blocks them, on this site or on every site.
- Get a verdict in plain words: is this site worrying, why, and what you can do about it.
- See which companies meet you on several of your sites, what a site keeps in your browser, and delete it.
- Be told when a site runs software with known weaknesses.

**If you run a website**

- *Speed* says why a page is slow and what would help most, with the files and numbers behind it.
- *Security* checks headers, cookies, tokens and libraries, and gives you the missing settings for nginx, Apache, Caddy, Cloudflare, Netlify, Express or Next.js. It also drafts a content security policy from real traffic.
- *Changes* shows what is different since the last visit: new addresses, removed fields, new versions, new trackers.

**If you write software or test it**

- Every request, API endpoint, GraphQL operation and live message, grouped, with data shapes merged across calls.
- Copy any request as curl, JavaScript, Python or PowerShell. Export TypeScript types, OpenAPI 3.1, Postman, HAR, JSON or Markdown.
- Find what pages do not show: unused endpoints, fields that never render, source maps, feeds, keys in scripts.
- `Ctrl+K` finds any site, address, technology or finding.

<table>
<tr>
<td><img src="docs/screenshots/popup.png" alt="The popup: verdict, risk, trackers with a switch to block them, and findings" width="260"></td>
<td><img src="docs/screenshots/home.png" alt="Your sites: every recorded site and the companies that meet you on several of them" width="560"></td>
</tr>
</table>

<details>
<summary>More screenshots</summary>

<img src="docs/screenshots/speed.png" alt="Speed: why a page is slow, what would help and a timeline of its requests" width="860">
<img src="docs/screenshots/security.png" alt="Security: checks with evidence, settings to copy and a drafted content security policy" width="860">
<img src="docs/screenshots/traffic.png" alt="Traffic: every address the site talks to, with methods, counts and results" width="860">
<img src="docs/screenshots/graphql.png" alt="GraphQL: the schema, with operations the site never uses" width="860">
<img src="docs/screenshots/messages.png" alt="Live messages by type, with a log" width="860">
<img src="docs/screenshots/storage.png" alt="Storage: cookies and other data kept in the browser" width="860">
<img src="docs/screenshots/changes.png" alt="Changes between visits" width="860">
<img src="docs/screenshots/settings.png" alt="Settings" width="860">

</details>

<sub>The screenshots show a fictional shop (<code>shop.example</code>).</sub>

## Install

SiteLore needs Firefox 140 or later (142 on Android). It is not on addons.mozilla.org yet, so for now:

1. Download or clone this repository: `git clone https://github.com/Ali0x2f/sitelore.git`
2. Open `about:debugging#/runtime/this-firefox`, click **Load Temporary Add-on** and pick `manifest.json`.
3. Open any website and click the SiteLore button.

Firefox removes temporary add-ons when it closes. `npx web-ext run` starts a separate Firefox with SiteLore loaded.

## How to use it

1. **Look.** The popup works on every page: trackers, vulnerable libraries and what the site is built with.
2. **Record.** Choose *Record and reload* in the popup and use the site for a moment. Only sites you switch on are recorded.
3. **Read.** The dashboard opens with the Summary. *Check* scans the site's scripts, `robots.txt` and sitemap and works out the risk.
4. **Go deeper.** *Traffic*, *Storage*, *Speed*, *Security* and *Changes* hold the details. *Export* turns them into files.

## Features

| Area | What it does |
|---|---|
| **Tracker protection** | Names the companies behind a page's requests and blocks known trackers, per site or everywhere. Services that pages need are left alone. |
| **Summary** | A verdict with a 0 to 100 risk score, findings by importance with meaning, advice and evidence. Rules on your device, no AI. |
| **Your sites** | All recorded sites, companies that can link your visits, a search across every site, and a comparison of two. |
| **Speed** | Suggestions with estimated savings, a timeline of the page load, the slowest addresses, size by kind and company. |
| **Security** | Transport, headers, framing, cookies, tokens, libraries and CORS, each with evidence and a fix to copy. |
| **Requests and API** | Every request classified; addresses folded into templates such as `/users/{id}`; data shapes merged over all calls. |
| **GraphQL** | Operations from traffic, the schema rebuilt or fetched on request, used and unused fields, a query builder. [Details](docs/features.md#graphql-schema-viewer) |
| **Live messages** | WebSocket messages folded into types: plain JSON, socket.io, GraphQL subscriptions, JSON-RPC, SignalR, STOMP, Phoenix. Opt-in. [Details](docs/features.md#websocket-message-capture) |
| **Technologies** | About 7,000, with versions, from the open-source [webappanalyzer](https://github.com/enthec/webappanalyzer) rules. [Details](docs/features.md#technology-detection-open-source) |
| **Vulnerability alerts** | Marks the toolbar icon and can notify you when a page loads a library version with known vulnerabilities ([Retire.js](https://github.com/RetireJS/retire.js) list, compared on your device). |
| **Behaviour** | Fingerprinting, session recording, keystroke listeners, personal data sent to others, local-network probing, miners, autofill traps and more. [Details](docs/features.md#sketchy-behavior-detector) |
| **Storage** | Cookies, localStorage, sessionStorage and IndexedDB names, classified, with JWTs decoded on your device. |
| **Changes** | Each site is compared with its last snapshot when it goes quiet. [Details](docs/features.md#site-history) |
| **Export** | Readable summary, Markdown report, JSON (can be imported again), OpenAPI 3.1, Postman, HAR, TypeScript. Secrets are masked. |
| **AI (optional)** | Plain-English notes on endpoints and a chat about the site, with Ollama on your computer, DeepSeek, Gemini, Claude or any OpenAI-compatible service. Off by default. [Details](docs/ai.md) |

## Privacy

- Nothing about you or the sites you visit is sent to us or anyone else. There is no server and no telemetry.
- Private windows are never recorded.
- SiteLore downloads public lists (technologies, logos, known vulnerabilities) from GitHub. You can switch that off.
- If you choose an AI provider, SiteLore sends it short descriptions of a site's data with secrets removed, after showing an estimate.
- Exports mask passwords, tokens and personal fields.

The full text is in the [privacy policy](PRIVACY.md).

## Responsible use

SiteLore records traffic that your own browser makes anyway. *Check* also fetches the site's scripts, `robots.txt` and sitemap. Probing is off by default; switched on, it sends only slow, same-site `GET` requests and skips addresses that sound destructive. Use active features only on sites you own or are allowed to test.

## Architecture

Plain JavaScript modules, no build step, no runtime dependencies.

```
background/   listeners, the pipeline into IndexedDB, checks, protection, message handlers (main.js)
lib/          pure logic without browser APIs, unit-tested
content/      scripts for recorded pages: page data, opt-in behaviour watch and live messages
popup/  dashboard/  options/  welcome/  ui/      the interface
scripts/      end-to-end simulation, tests in a real Firefox, screenshots
```

```mermaid
flowchart LR
    A["Requests"] --> B["Classify"]
    P["Page data"] --> B
    J["Scripts, robots.txt, sitemap"] --> B
    B --> C["Fold into templates"] --> D["Merge data shapes"] --> KB[("IndexedDB<br/>on your device")]
    KB --> U["Popup, dashboard, exports"]
    KB -. optional .-> L["AI provider"]
```

```bash
npm ci
npm run check      # unit tests, end-to-end simulation, lint
npm run firefox    # the add-on in a real Firefox: FIREFOX=/path/to/firefox
npm run build      # the package
```

## Roadmap

- [ ] Publish on addons.mozilla.org
- [ ] Chrome and Edge

What has been done is in the [changelog](CHANGELOG.md).

## Contributing

Issues and pull requests are welcome, see [CONTRIBUTING.md](CONTRIBUTING.md). Good places to start: company names (`lib/companies.js`), secret patterns (`lib/jsextract.js`) and wording (`lib/findings.js`).

MIT © Ali0x2f
