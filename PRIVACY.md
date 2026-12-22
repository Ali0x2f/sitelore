# SiteLore privacy policy

_Last updated: 2026-12-21_

SiteLore is a browser extension that records how websites you choose work (their requests, endpoints, JSON, cookies and storage) and keeps that information **on your device**. It has no server, no account and no telemetry. The developer receives nothing.

## What SiteLore stores, and where

Everything is stored locally in the extension's own browser storage (IndexedDB and `browser.storage.local`) and stays there until you delete it (dashboard → Delete) or remove the extension.

- **Sites you turn capture on for:** request metadata (URLs, methods, statuses, timings, sizes, header names and selected header values), response bodies of API-like requests (size-capped samples), inferred JSON shapes, page data (inline JSON, links, forms, comments), cookies and web storage entries, WebSocket messages if you enabled that option, findings and change history.
- **Any site where you open the popup:** the popup reads the current page once to list the technologies it uses. That result is shown and not stored, unless the site is being captured.
- **Settings and AI provider API keys:** in `browser.storage.local`. API keys are never included in exports.

Nothing is captured on sites you have not turned capture on for (unless you enable "Capture on every site" in Settings).

## When SiteLore connects to the network itself

1. **Technology fingerprint rules.** When technology detection is on (default), SiteLore downloads the open-source webappanalyzer rule files from `raw.githubusercontent.com` (or a location you set) and refreshes them weekly. Only the files are requested; nothing about you or the sites you visit is sent. You can turn this off in Settings.
2. **AI providers, only if you configure one.** AI is off by default. If you choose a provider (Ollama, DeepSeek, Gemini, OpenAI-compatible, Claude) and grant Firefox's "website content" data permission, SiteLore sends compact summaries of the captured site (endpoint templates, JSON shapes, selected redacted samples, findings, cookie/storage key names but never their values) to that provider when you click Analyze or use the chat. Authorization headers, cookies and token-like values are redacted first (on by default). The provider's own privacy policy applies to what it receives. A local provider such as Ollama keeps everything on your machine.
3. **Actions you start, against the site you are inspecting.** "Scan JS" fetches the site's own scripts, `robots.txt` and sitemap. "Probe" (off unless enabled in Settings) sends rate-limited same-origin GET requests. The GraphQL tab's "Fetch full schema" and "Run query" send a request to the site's own GraphQL endpoint after you confirm. These requests go only to the site being inspected and use your normal browser cookies for it, as visiting the site would.

## Exports

Exports (JSON, Markdown, OpenAPI, Postman) are files you download and share yourself. Cookie and storage values are masked in exports unless you allow them in Settings; token-like strings in WebSocket frames are masked; API keys are never exported.

## Contact

Questions or concerns: open an issue at https://github.com/Ali0x2f/sitelore/issues.
