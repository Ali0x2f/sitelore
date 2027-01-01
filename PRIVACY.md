# SiteLore privacy policy

_Last updated: 2026-12-31_

SiteLore is a browser extension that records how websites you choose work (their requests, endpoints, JSON, cookies and storage) and keeps that information **on your device**. It has no server, no account and no telemetry. The developer receives nothing.

## What SiteLore stores, and where

Everything is stored locally in the extension's own browser storage (IndexedDB and `browser.storage.local`) and stays there until you delete it (dashboard → More… → Delete this site’s data) or remove the extension.

- **Sites you turn capture on for:** request metadata (URLs, methods, statuses, timings, sizes, header names and selected header values), response bodies of API-like requests (size-capped samples), inferred JSON shapes, page data (visible text, inline JSON, links, forms, comments), cookies and web storage entries, WebSocket messages if you enabled that option, findings and change history. In request bodies, fields named like a password, PIN or card number are blanked before they are stored, also in the second field that repeats a password and in JSON, XML or a query inside another field; a secret sent under an unusual name cannot be recognised.
- **Who tracks the pages in your open tabs:** SiteLore counts which other companies each open page contacts, so that the popup can tell you. This count is kept in memory only, is dropped when the tab closes or Firefox restarts, and is never stored or sent. It also works in private windows.
- **Sites where you block trackers, or allow them:** their addresses are saved in the settings, because SiteLore has to recognise them. This choice cannot be changed from a private window. It stays when you delete a site's records; you can remove it in Settings.
- **Any site where you open the popup:** the popup reads the current page once to list the technologies it uses. That result is shown and not stored, unless the site is being captured.
- **Private windows are never recorded**, even on sites you turned capture on for.
- **Every page you visit, for vulnerability alerts (on by default):** when a page has loaded, and once more a few seconds later, SiteLore reads which known JavaScript libraries it uses and their versions, and compares them on your device. It does not read the page's text. The result is kept in memory for the open tab only and is never stored or sent. Notifications name the site and are handed to your system's notification center, except in private windows. Sites you mute are saved in the settings. You can limit this to sites you capture, or turn it off, in Settings.
- **Settings and AI provider API keys:** in `browser.storage.local`. API keys are never included in exports.

Nothing is captured on sites you have not turned capture on for (unless you enable "Capture every site I visit" in Settings).

## Blocking and deleting

Tracker blocking is off until you switch it on, for one site or for every site. SiteLore then cancels requests to known trackers before they leave your browser. The decision is made on your device, from a list in the extension and the lists built into Firefox.

"Delete what this site stored" in the popup deletes the site's cookies, in every container, and its saved items in open tabs, after you confirm. It does not delete databases and caches, and says so.

## When SiteLore connects to the network itself

1. **Technology fingerprint rules.** When technology detection is on (default), SiteLore downloads the open-source webappanalyzer rule files from `raw.githubusercontent.com` (or a location you set) and refreshes them weekly. It also downloads one fixed set of technology logos, once; the set is the same for everyone and does not depend on the sites you visit. To mark versions with known vulnerabilities, it downloads the complete Retire.js database from the same host, at most once a day when a page or the popup needs it, and compares versions on your device. Only the files are requested; nothing about you or the sites you visit is sent. You can turn this off in Settings. If you switch on "Logos of less common technologies" (off by default), the logo of each further technology is downloaded when it is first found, which lets the server see the technology's name but not the site.
2. **AI providers, only if you configure one.** AI is off by default. If you choose a provider (Ollama, DeepSeek, Gemini, OpenAI-compatible, Claude) and grant Firefox's "website content" data permission, SiteLore sends compact summaries of the captured site (endpoint templates, JSON shapes, selected redacted samples, findings, cookie/storage key names but never their values) to that provider when you click "AI explain" or use the chat. Authorization headers, cookies and token-like values are redacted first (on by default). The provider's own privacy policy applies to what it receives. A local provider such as Ollama keeps everything on your machine.
3. **Actions you start, against the site you are inspecting.** "Check" and "Only scan the scripts" fetch the site's own scripts, `robots.txt` and sitemap. "Try addresses never used" (off unless enabled in Settings) sends rate-limited same-origin GET requests. The GraphQL tab's "Fetch full schema" and "Run query" send a request to the site's own GraphQL endpoint after you confirm. These requests go to the site being inspected (scripts may sit on its CDN). Script scans and probes are sent without your cookies; the two GraphQL actions use your normal cookies for the site, as its own pages would.

## Exports

Exports (JSON, Markdown, OpenAPI, Postman, HAR, TypeScript) are files you download and share yourself. Cookie and storage values are masked in exports unless you allow them in Settings; in stored requests, responses and WebSocket messages, sensitive fields (passwords, tokens, emails, phone numbers…) and token-like strings are masked, as are the values of hidden form fields and meta tags that hold a token, and the last part of addresses such as `/invite/…` or `/reset/…`. What a technology was recognised by is exported without cookie values. The JSON file holds at most the newest 5,000 requests and 1,000 live messages of a site. AI provider keys are never exported. Masking works by names and patterns, and exports include addresses and visible text of the pages you visited, so read a file before you share it.

## Contact

Questions or concerns: open an issue at https://github.com/Ali0x2f/sitelore/issues.
