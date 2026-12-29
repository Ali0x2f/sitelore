// What each finding type means in plain words. Used by the Simple view, the Findings tab and the
// summary report, so the wording lives in one place. Pure data, no browser APIs.
const n = (count, one, many) => `${count} ${count === 1 ? one : many}`;

// name: heading in Expert view · say(count): one-line statement · why: what it means · todo: what to do
export const FINDING_INFO = {
  // ---- from the site's scripts, robots.txt and sitemap
  'js-endpoint': { name: 'Notable paths in scripts', say: (c) => `${n(c, 'address', 'addresses')} in the site’s code that no page used`, why: 'The code mentions admin, test or internal addresses that never appeared in real traffic. They can be leftovers, or features only some users see.', todo: 'If this is your site, check that these need a login. Otherwise treat them as leads, not as proof of a problem.' },
  secret: { name: 'Keys and secrets in scripts', say: (c) => `${n(c, 'key or token', 'keys or tokens')} in the public code`, why: 'Anyone who opens the page can read these. Some keys are meant to be public (maps, analytics), others are not.', todo: 'If this is your site, check each one and replace any that should have stayed private.' },
  'source-map': { name: 'Source maps', say: (c) => `Original source code may be readable (${n(c, 'source map', 'source maps')})`, why: 'Source maps turn the compressed code back into the original, with comments and file names.', todo: 'If this is your site, stop publishing source maps unless you want the code to be readable.' },
  robots: { name: 'robots.txt', say: () => 'The site asks search engines to stay out of some paths', why: 'robots.txt is a public list, so it also tells people where the less visible parts are.', todo: '' },
  sitemap: { name: 'Sitemap', say: () => 'The site publishes a list of its pages', why: 'The sitemap includes pages you have not visited.', todo: '' },
  // ---- probing
  'probe-hit': { name: 'Pages found by probing', say: (c) => `${n(c, 'unlinked address answers', 'unlinked addresses answer')}`, why: 'These addresses returned content when asked directly.', todo: 'Check whether each one is meant to be public.' },
  feed: { name: 'Feeds', say: (c) => `${n(c, 'feed', 'feeds')} you can subscribe to`, why: 'RSS, Atom or JSON feeds publish new content in a form that readers and tools understand.', todo: '' },
  // ---- hidden content
  'hidden-field': { name: 'Data sent but never shown', say: (c) => `The site sends data it never shows (${n(c, 'place', 'places')})`, why: 'Your browser receives fields that no page displays. That is often harmless, and sometimes reveals internal notes or other people’s details.', todo: 'Open the endpoint in Expert view to see the fields.' },
  'sensitive-field': { name: 'Sensitive fields in responses', say: (c) => `${n(c, 'response contains', 'responses contain')} passwords, tokens or keys`, why: 'Field names in the data suggest secrets. A login normally returns a token, but passwords and private keys should never be sent back.', todo: 'If this is your site, remove any field the page does not need.' },
  'unused-endpoint': { name: 'Known but never called', say: () => 'Some known addresses were never used while you browsed', why: 'They are mentioned in the code or in robots.txt only.', todo: 'Use more of the site, or look at them in Expert view.' },
  'sensitive-route': { name: 'Internal-looking routes in use', say: (c) => `The site uses ${n(c, 'address that looks', 'addresses that look')} internal`, why: 'Words like admin, debug or internal in an address that ordinary pages call.', todo: 'If this is your site, make sure these addresses check who is asking.' },
  'hidden-input': { name: 'Hidden form fields', say: (c) => `${n(c, 'form sends', 'forms send')} extra hidden values`, why: 'Most are normal safety tokens.', todo: '' },
  'html-comment': { name: 'Comments left in the page', say: (c) => `${n(c, 'developer note', 'developer notes')} left in the page`, why: 'Comments are invisible on the page but anyone can read them in its source.', todo: 'If this is your site, remove them when you publish.' },
  'hidden-link': { name: 'Hidden links', say: (c) => `${n(c, 'link', 'links')} on the page that you cannot see`, why: 'Usually collapsed menus. Sometimes pages that are not announced.', todo: '' },
  'hidden-element': { name: 'Hidden page content', say: () => 'Pages contain text that is not displayed', why: 'Mostly menus and pop-ups waiting to open.', todo: '' },
  'data-attribute-url': { name: 'Addresses in page attributes', say: (c) => `${n(c, 'address', 'addresses')} tucked into page elements`, why: 'Scripts read these to load more content.', todo: '' },
  headers: { name: 'Missing security headers', say: () => 'Some recommended safety settings are missing', why: 'Browsers support extra protections that a site switches on with headers. This site leaves some of them off.', todo: 'If this is your site, add the headers listed.' },
  trackers: { name: 'Tracking hosts', say: () => 'The site loads trackers', why: 'Other companies are told about your visit.', todo: 'Firefox’s strict tracking protection or a content blocker stops most of them.' },
  'graphql-introspection': { name: 'Open GraphQL schema', say: () => 'The site publishes the full plan of its data interface', why: 'GraphQL introspection is on, so anyone can list every query and field, including ones the pages never use.', todo: 'If this is your site, switch introspection off in production unless the API is meant to be public.' },
  'ai-lead': { name: 'AI leads', say: (c) => `${n(c, 'lead', 'leads')} suggested by the AI`, why: 'The AI pointed these out from the site’s structure. They can be wrong.', todo: 'Check them before relying on them.' },
  // ---- cookies and storage
  'storage:token-in-webstorage': { name: 'Login tokens readable by scripts', say: (c) => `${n(c, 'login token is', 'login tokens are')} readable by any script on the page`, why: 'If a bad script gets onto the page, it could copy the token and use your account.', todo: 'Log out when you are done. If this is your site, keep tokens in HttpOnly cookies.' },
  'storage:cookie-no-httponly': { name: 'Login cookies readable by scripts', say: (c) => `${n(c, 'login cookie is', 'login cookies are')} readable by scripts`, why: 'A cookie that keeps you logged in should be hidden from scripts, so a bad script cannot steal it.', todo: 'If this is your site, add the HttpOnly flag.' },
  'storage:cookie-no-secure': { name: 'Login cookies without Secure', say: (c) => `${n(c, 'login cookie', 'login cookies')} could travel unencrypted`, why: 'Without the Secure flag, the cookie may also be sent over plain http.', todo: 'If this is your site, add the Secure flag.' },
  'storage:cookie-samesite-none': { name: 'Login cookies sent cross-site', say: (c) => `${n(c, 'login cookie is', 'login cookies are')} also sent from other sites`, why: 'SameSite=None lets other sites trigger requests that carry your login.', todo: 'If this is your site, use SameSite=Lax where you can.' },
  'storage:long-tracking-cookie': { name: 'Long-lived tracking cookies', say: (c) => `${n(c, 'tracking cookie lasts', 'tracking cookies last')} more than a year`, why: 'It lets the site or its partners recognise you for a long time.', todo: 'Clear this site’s cookies, or let Firefox delete them when it closes.' },
  'storage:long-jwt': { name: 'Long-lived login tokens', say: (c) => `${n(c, 'login token stays', 'login tokens stay')} valid for over a month`, why: 'A stolen token would keep working for that long.', todo: 'If this is your site, shorten how long tokens last.' },
  'storage:jwt-no-exp': { name: 'Login tokens that never expire', say: (c) => `${n(c, 'login token has', 'login tokens have')} no end date`, why: 'A stolen token could work forever.', todo: 'If this is your site, set an expiry.' },
  'storage:jwt-alg-none': { name: 'Unsigned login tokens', say: (c) => `${n(c, 'login token is', 'login tokens are')} not signed`, why: 'The server may accept a forged token.', todo: 'If this is your site, fix this first.' },
  'storage:pii-in-storage': { name: 'Personal data in storage', say: (c) => `Your personal data is kept in the browser (${n(c, 'place', 'places')})`, why: 'Every script on the page can read it, including scripts from other companies.', todo: 'Clear this site’s data when you no longer use it.' },
  'storage:tracking-ids': { name: 'Tracking IDs', say: () => 'The site stores IDs that recognise your browser', why: 'Used to link your visits together.', todo: 'Clear this site’s cookies to reset them.' },
  'storage:feature-flags': { name: 'Feature flags', say: () => 'The site is testing features on you', why: 'Switches for experiments and unreleased features are stored in your browser.', todo: '' },
  // ---- behaviour
  'sketchy:local-network': { name: 'Contact with your local network', say: () => 'The page tries to reach devices on your own network', why: 'A public website almost never has a reason to do that. It is a way to scan your computer or router.', todo: 'Leave the site unless you know why it does this.' },
  'sketchy:pii-leak': { name: 'Personal data sent to others', say: (c) => `Your personal data goes to ${n(c, 'other company', 'other companies')}`, why: 'An email address, name or phone number was part of a request to someone else’s server.', todo: 'Avoid typing personal details here, or use an email alias.' },
  'sketchy:cryptominer': { name: 'Crypto mining', say: () => 'The site uses your computer to mine cryptocurrency', why: 'It loads a known mining script. That slows your computer and uses power.', todo: 'Leave the site.' },
  'sketchy:session-replay': { name: 'Session recording', say: () => 'Your visit may be recorded like a video', why: 'A recording service follows mouse movements, clicks and often typing, so the site can replay your visit.', todo: 'Do not type anything private. A content blocker stops these services.' },
  'sketchy:fingerprint-vendor': { name: 'Fingerprinting service', say: () => 'The site uses a service that recognises your device', why: 'It identifies your browser without cookies, so clearing cookies does not help. Shops and banks also use this against fraud.', todo: 'Firefox’s strict tracking protection blocks many of these.' },
  'sketchy:fingerprinting': { name: 'Browser fingerprinting', say: (c) => `${n(c, 'script builds', 'scripts build')} a fingerprint of your browser`, why: 'It combines small technical details into an ID that works without cookies.', todo: 'Firefox’s strict tracking protection limits this.' },
  'sketchy:webrtc': { name: 'WebRTC connection', say: () => 'A script opened a direct connection', why: 'Normal for calls and video chat. Elsewhere it can reveal your IP address, even behind some VPNs.', todo: '' },
  'sketchy:raw-ip': { name: 'Requests to bare IP addresses', say: (c) => `The page contacts ${n(c, 'server that has', 'servers that have')} no name`, why: 'Legitimate services nearly always use a domain name.', todo: 'Be careful with downloads and logins here.' },
  'sketchy:punycode': { name: 'Look-alike domains', say: () => 'The page contacts a domain that may imitate another', why: 'International characters can make a fake address look real.', todo: 'Check the address carefully before you log in.' },
  'sketchy:suspicious-tld': { name: 'Unusual domains', say: () => 'Some content comes from domains often used for abuse', why: 'This proves nothing on its own: honest sites use these endings too.', todo: '' },
  'sketchy:mixed-content': { name: 'Unencrypted requests', say: () => 'Some content is loaded without encryption', why: 'Others on your network could read or change it.', todo: 'Avoid this site on public Wi-Fi.' },
  'sketchy:cookie-sync': { name: 'Cookie syncing', say: () => 'Ad companies match their IDs for you', why: 'They pass you from one tracker to the next, so each learns what the others know.', todo: 'Firefox’s strict tracking protection stops this.' },
  'sketchy:redirect-chain': { name: 'Redirect chains', say: () => 'The page sent you through several other sites', why: 'Typical of affiliate links and tracking, sometimes of malicious ads.', todo: 'Type the address yourself next time.' },
  'sketchy:tracker-swarm': { name: 'Many trackers', say: () => 'The site uses an unusually large number of trackers', why: 'Your visit is reported to many companies at once.', todo: 'A content blocker helps here.' },
  'sketchy:sensitive-read': { name: 'Scripts reading sensitive fields', say: () => 'A script reads what you type into sensitive fields', why: 'Expected for the site’s own login, not for another company.', todo: 'Do not log in or pay here if another company does it.' },
  'sketchy:key-listener': { name: 'Keystroke listeners', say: () => 'Another company’s script listens to your typing', why: 'Used by session recorders, and sometimes by card skimmers.', todo: 'Do not type anything private.' },
  'sketchy:clipboard-read': { name: 'Clipboard reads', say: () => 'The page tried to read your clipboard', why: 'It could contain passwords or messages.', todo: 'Decline if Firefox asks.' },
  'sketchy:clipboard-write': { name: 'Clipboard changes', say: () => 'The page changed your clipboard without a click', why: 'A trick used to swap addresses or commands you copied.', todo: 'Check what you paste.' },
  'sketchy:popup': { name: 'Pop-ups', say: () => 'The page opened pop-ups on its own', why: 'Common with aggressive ads.', todo: '' },
  'sketchy:back-hijack': { name: 'Back-button trap', say: () => 'The page interferes with the Back button', why: 'It adds fake steps so that you stay.', todo: 'Hold the Back button to jump further back.' },
  'sketchy:permission-prompt': { name: 'Early permission requests', say: () => 'The page asks for permissions before you do anything', why: 'Pushy rather than dangerous.', todo: 'Say no unless you want it.' },
  'sketchy:exit-trap': { name: 'Leave-page traps', say: () => 'Another company’s script tries to keep you on the page', why: 'It reacts when you try to leave.', todo: '' },
  'sketchy:miner-pattern': { name: 'Third-party compiled code', say: () => 'Another company runs compiled code on the page', why: 'Video players, maps and bot checks do this, and so do crypto miners.', todo: 'Watch for high processor use.' },
  'sketchy:eval': { name: 'Code built at runtime', say: () => 'A script builds code while it runs', why: 'That makes it harder to check what it does.', todo: '' },
  'sketchy:autofill-trap': { name: 'Autofill traps', say: () => 'Invisible form fields may collect your autofill data', why: 'Your browser could fill in your phone or address without you seeing it.', todo: 'Type into forms here by hand instead of using autofill.' },
  'sketchy:hidden-iframe': { name: 'Invisible frames', say: (c) => `${n(c, 'invisible page is', 'invisible pages are')} loaded inside this one`, why: 'Mostly for tracking and ads.', todo: '' },
  'sketchy:overlay': { name: 'Invisible overlay', say: () => 'An invisible layer covers the page', why: 'It can catch clicks meant for something else.', todo: 'Be careful where you click.' },
  'sketchy:obfuscated-js': { name: 'Scrambled code', say: (c) => `${n(c, 'script is', 'scripts are')} deliberately hard to read`, why: 'Bot protection does this, and so does malware.', todo: '' },
  'sketchy:vulnerable-library': { name: 'Libraries with known vulnerabilities', say: (c) => `The site uses ${n(c, 'library', 'libraries')} with known security problems`, why: 'Weaknesses in these versions have been published. That does not prove the site can be attacked: it depends on how it uses them.', todo: 'If this is your site, update to the version shown. As a visitor you cannot fix this, so be a little more careful with what you enter here.' },
  'sketchy:anti-debug': { name: 'Blocks inspection', say: () => 'A script tries to stop people from inspecting it', why: 'Used by bot protection and by code that has something to hide.', todo: '' },
};

const FALLBACK = { say: null, why: '', todo: '' };

export function findingInfo(type) {
  const known = Object.hasOwn(FINDING_INFO, type) ? FINDING_INFO[type] : null;
  if (known) return known;
  const words = String(type || 'other').split(':').pop().replace(/[-_]+/g, ' ');
  return { ...FALLBACK, name: words.charAt(0).toUpperCase() + words.slice(1) };
}

export const SEVERITY_RANK = { high: 0, medium: 1, low: 2, info: 3 };
export const SEVERITY_LABEL = { high: 'Important', medium: 'Worth a look', low: 'Minor', info: 'Good to know' };

/** Expert tab where a finding can be examined. */
export function findingTab(f) {
  if (f.source === 'sketchy' || String(f.type).startsWith('sketchy:')) return 'sketchy';
  if (String(f.type).startsWith('storage:')) return 'storage';
  if (f.type === 'graphql-introspection') return 'graphql';
  return 'findings';
}
