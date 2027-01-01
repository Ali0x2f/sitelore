# Changelog

## 0.6.1 — 2027-01-01

This version fixes what a long test in Firefox 140 and 162 found. Please update.

### Privacy
- **Exports could contain the value of a cookie.** When a cookie gave a technology away, its value was kept as the evidence and written to JSON and Markdown exports. Values are no longer kept, and updating removes stored ones. **Check files you exported with an earlier version before you share them.**
- **More secrets are masked:** passwords in fields such as `user[password]`, secrets inside JSON text, XML and GraphQL queries, and the codes in invitation and password reset links. Ordinary words such as "author" are no longer masked.
- **An imported file can no longer add to or overwrite another site's records,** and a damaged one no longer breaks the dashboard.

### Recording
- **Recording no longer changes what a page can do.** "Deep behaviour watch" could break pages that call browser functions in unusual ways. Service workers and quoted character sets are handled as well.
- **Copied code repeats the request as it was sent,** with its repeated parameters, its body and its long numbers. Different addresses are no longer folded into one, and HAR and OpenAPI files follow their format.

### Tracker protection
- **Trackers are blocked from the first request after Firefox starts.** Before, the restored tabs could reach some of them.
- The popup stays with the site it shows. When the page moves to another site it starts again, so a button never acts on the wrong one. Each window has its own badge.
- Requests that Firefox stopped or moved to https by itself are no longer counted as sent.

### True statements
- Companies that were never reached are not listed as hearing about your visit, and a moved file is no longer called "ad companies matching their IDs".
- "Built with" no longer lists what other companies' servers run on, or the same technology under two names.
- Sizes that a server does not tell are shown as not known instead of 0 B, and are not compared.
- *Changes* ignores random values in a content security policy that are new on every load.
- *Security* says "Not seen yet" when storage was never read, and says so when the page answered with an error.
- *Speed* no longer blames a page for files loaded twice by "Record and reload", or for a missing icon that only the browser asked for.

### Dashboard and settings
- Menus stay inside the window, and keyboard focus stays where it was after an action.
- The start page notices the first recorded site by itself.
- Settings save only what you changed, so two open windows no longer undo each other, and numbers and addresses are checked.
- Better support for high contrast themes.

## 0.6.0 — 2026-12-31

### New
- **Tracker protection.** The popup shows which companies track you on any page, recorded or not, and one switch blocks them on that site. Settings can block them on every site. Off by default. Sign-in, payments, chat and error reports are left alone, and blocked requests never count against the site.
- **Delete what a site stored.** The popup counts the site's cookies and saved items and deletes them after you confirm.
- **Your sites.** The dashboard starts with all recorded sites and the companies that can link your visits between them. It searches every site for a domain, address, technology or field name, compares two sites, and deletes sites you have not visited for 90 days.
- **Speed.** What a page load consists of, how long it takes and what would make it faster, with evidence and estimated savings. Also a timeline of every request, the slowest addresses, and size by kind and company.
- **Security.** Checks on encryption, headers, cookies, libraries and more, each with what was seen and how to fix it. It writes the missing settings for nginx, Apache, Caddy, Cloudflare, Netlify, Express and Next.js, and drafts a content security policy from real traffic, as a trial version first.
- **Quick search.** `Ctrl+K` finds sites, sections, addresses, technologies and findings.
- **Copy a request as code:** curl, JavaScript, Python or PowerShell. Logins are replaced by placeholders.
- **TypeScript types and HAR** in the Export menu.
- **Keyboard shortcuts.** Press `?` in the dashboard for the list.
- **A welcome page** opens once after installation and explains the first steps.

### Changed
- **A new look:** a new icon, one accent colour, a header that stays the same on every page, settings with a side navigation, and a risk scale instead of a bare number.
- The Facebook pixel (`facebook.com/tr`) counts as a tracker in recordings too.
- The README is written for three readers: people who browse, people who run a website, and people who write software.

### Fixed
- **A login token could be kept in the records.** When a site sends an `Authorization` header that is only a token, without a word such as `Bearer` before it, SiteLore stored it, in lower case, as the kind of login. It showed in the details of an address, in exports and in what is sent to an AI provider if you set one up. Only the kind of login is kept now, and updating removes stored ones. **Check files you exported earlier before you share them.**
- **Sizes of responses.** They were always 0 B, because Firefox does not give extensions the real number. SiteLore now takes them from the server's answer, the data it reads, and the page's own measurements. Requests recorded earlier stay without a size.

## 0.5.0 — 2026-12-29

### Changed
- **A new, plainer look.** System font, thin lines and native controls, light or dark like your system. Colour is only used for problems.
- **One Summary instead of the Simple and Expert views.** It has the verdict, every finding with its evidence, who hears about your visit and what the site is built with. The Overview, Findings and Risk tabs are part of it now. The site list is a menu at the top, and the single checks, import and delete are under *More…*.
- **Three sections for the rest:** *Traffic* (addresses, API, GraphQL, live messages, pages, trackers and every request, with one search), *Storage* and *Changes*. Links to the old tabs still work. The list view, the category menu and the boxes with statistics are gone.
- **A shorter popup.** It shows the verdict, the risk, each problem once with vulnerable libraries first, and one main button. "Built with" is one line that opens into the full list.
- Plain words instead of the fantasy ones, and no more banners across the page.

### Fixed
- **Private windows are never recorded.** If you allowed SiteLore in private windows, requests, cookies and pages of a captured site were also saved from there. Vulnerability alerts still work in private windows, in memory only. What earlier versions recorded stays until you delete the site.
- **Exports mask secrets in web addresses everywhere.** A token in an address could show up unmasked in the evidence of a technology or finding, in the JSON and Markdown exports. Check files you exported with an earlier version before you share them.
- Deleting a site now also deletes the AI answers stored about it.
- Libraries with known vulnerabilities now appear in the site history, as the 0.4.0 notes wrongly said they already did, and so does the moment they are gone.
- Technologies in container tabs are detected with that container's cookies.
- Requests are recorded even when a JSON response has a field called `constructor` or `toString`. They were lost before.
- When saving fails, for example because the disk is full, new activity is kept and saved later, and the popup says so. It was lost before.
- An import that fails leaves the site as it was. It could delete the old copy before.
- Technologies that a site stopped using are removed from the list, with their vulnerability warning, after every page they were on has loaded twice without them.

## 0.4.0 — 2026-12-29

### New
- **Known vulnerabilities on captured sites are now findings.** They appear in the popup's top findings, the Simple view and its one-page summary, the Risk tab, the history, and the Markdown and JSON exports, with the version that fixes them. The Markdown report lists the advisories.
- **A second look for libraries that load late.** The vulnerability alert checks a page once more, 5 seconds after it has loaded. Settings has the delay, or turns it off.

### Changed
- Libraries with known vulnerabilities add up to 8 of 100 points to the risk score, so some sites score slightly higher than before.

## 0.3.0 — 2026-12-26

### New
- **Vulnerability alerts.** When a page runs a JavaScript library version with known vulnerabilities, the toolbar icon is marked and Firefox can show a notification. Settings has which sites are checked, the severity for the icon and for notifications, and how often to repeat; sites can be muted from the popup. Every site is checked by default, on your device, and nothing about the page is stored or sent.
- **Vulnerable versions are tagged** in the popup and the Technologies card. Click a technology in Expert view for the advisories and the version that fixes them. Covers 50 JavaScript libraries from the open-source Retire.js list, not servers or CMSs.
- **Technology logos** in the popup, the Technologies card and the technology details.
- New `notifications` permission, used only for these alerts.

### Faster
- Technology detection takes about a quarter of the time on large pages, with the same results.
- With capture off everywhere, Firefox no longer waits for SiteLore on every response.
- Response samples are saved in one database write per batch, and tabs in the background no longer re-read their storage every 15 seconds.

### Changed
- Turning capture off for the last captured site drops requests that are still in progress.

### Fixed
- The address of a plugin (`/1.19.5/jquery.validate.js`) could be read as the version of jQuery itself. The version a library reports now comes first.
- Lodash was not detected from the page's own `_` object.
- Text copied from a page (HTML comments, hidden elements, odd paths) could break the layout of the Markdown report or make it load an image from that site. It is now escaped in every section.

### Project
- Shorter README, with the details in `docs/features.md` and `docs/ai.md`. New contributing guide, issue forms and pull request template.
- `npm test` works on Node 22 and later; CI runs on Node 20, 22 and 24. `web-ext` upgraded to version 10.

## 0.2.0 — 2026-12-23

### New
- **Simple view**: a verdict, what stands out (with why it matters and what you can do) and short answers about sharing, storage, hidden content, data, technologies and changes. Built locally, no AI. Can be saved as a one-page summary.
- **Expert view**: everything as before, with grouped tabs, counts, a Tools menu, a filterable findings list and links from findings to endpoints. The last view you used is remembered; Settings has the default.
- **Full check**: one button for the script scan, hidden content, technologies and risk.
- Capture switch in the dashboard; links to a site and view (`#site/tab`), with working Back button; rows and cards usable from the keyboard; layout for narrow windows.
- Popup shows the verdict and top findings. Settings are grouped by topic, show unsaved changes and list captured sites.

### Fixed
- Request headers typed in the GraphQL tab, filters and the open details panel stayed when switching to another site.
- Recorded data could be lost or mixed up after a browser restart, while importing, or when deleting a site during capture.
- Redirects lost their hops, and long-running streams were never recorded.
- Exports masked cookie and storage values but not passwords, tokens and personal fields in stored JSON. Fields named like passwords, PINs or card numbers are now blanked before a request body is stored.
- The prober reported pages that do not exist on sites that answer 200 to everything.
- False alarms: CSRF tokens reported as login tokens, first-party paths taken for trackers, ordinary hosts taken for local-network addresses.
- "Copy as curl" broke on quotes and could run part of a URL as a shell command.
- The dashboard lost focus while filtering, closed open groups on live updates, kept showing a deleted site and hid errors from failed actions.
- "AI explain" in the popup ran without showing the cost first. It now lives in the dashboard, with the estimate.

## 0.1.0 — first public release (development preview)

SiteLore maps every request, API endpoint and JSON payload a website uses into a local knowledge base in your browser. It works without AI; AI is an optional layer that explains endpoints.

### Capture and mapping
- Every request on the sites you choose: method, status, timing, size, redirects, auth kinds, notable headers, first/third party.
- Endpoint map: URL templates (`/users/{id}?page`), hits, statuses, content types, request and response JSON shapes merged across calls, GraphQL operations.
- Inline page data: `__NEXT_DATA__`, JSON-LD, state blobs, feeds, forms, comments.
- Cookies (HttpOnly, partitioned and third-party included), localStorage, sessionStorage and IndexedDB names, classified (session, auth token, JWT, tracking ID, consent, flags…) with change tracking. Values stay local and are masked in exports.
- WebSocket messages (opt-in): protocol and message types with JSON shapes, plus a frame log.

### Discovery
- JS bundle scan, robots.txt and sitemap; opt-in same-origin prober.
- Hidden-content finder: unused endpoints, unseen fields, feeds, source maps, secrets-like strings, non-production hosts.
- Sketchy-behavior detector with a risk score (fingerprinting, clipboard, pop-ups, autofill traps, invisible frames, overlays…).
- GraphQL schema viewer: operations from traffic, a schema rebuilt from traffic or fetched by introspection on request, used vs. never-used fields, SDL download and a query builder (queries only).

### Insight
- Technology detection with the open-source webappanalyzer rules (downloaded, not bundled), with versions; a quick glance in the popup on any site.
- Site history: snapshots diffed into a change log (endpoints, fields, statuses, deploys, scripts, tech, headers, storage, risk).
- Optional AI (Ollama, DeepSeek, Gemini, OpenAI-compatible, Claude) with token-saving compaction, batching, caching and a cost estimate before each run; "Ask the KB" chat.

### Export
- Knowledge base JSON (re-importable), Markdown report, OpenAPI 3.1 spec and Postman v2.1 collection.

### Known limits
- Firefox only (Manifest V2 `filterResponseData` is needed to read response bodies). Firefox 140+, Firefox for Android 142+.
- Sockets opened inside web workers are not captured.
- Development preview: expect rough edges; please report issues on GitHub.
