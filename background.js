/* Map Lasso — background.js (service worker, MV3)
 * - email finder: fetches business websites (needs the OPTIONAL all-sites
 *   host permission, requested ON DEMAND from the panel — the extension
 *   no longer asks for all-sites access at install time)
 * - fallback downloads (data URLs) if the in-page download is blocked
 * - Ctrl+Shift+L command: toggle panel on the active maps tab
 * - ensure content scripts are injected into already-open maps tabs
 * - keepalive pings so an in-flight crawl doesn't idle out the worker
 */
'use strict';

importScripts('content/00-shared.js');
const X = self.GMLX || {};
const CRAWL = X.cfg || { PAGE_TIMEOUT_MS: 9000, MAX_PAGES_PER_SITE: 2, CACHE_MAX: 400, SITE_BYTES_CAP: 1500000 };

const MAPS_RX = /^https:\/\/(www\.)?(google\.[a-z.]+\/maps|maps\.google\.[a-z.]+)/i;
const CONTENT_FILES = [
  'content/00-shared.js', 'content/01-core.js', 'content/02-ui.js',
  'content/03-crm.js', 'content/04-emails.js', 'content/05-main.js'
];

/* v2.4.4 — run heartbeat. The content script pings the worker every few
 * seconds during a run (fire-and-forget). The LAST heartbeat is kept here
 * and mirrored into chrome.storage.session so the popup can prove "the
 * extraction is still running in the background" even when the user is on
 * a NON-Maps tab (the popup cannot message a hidden inactive tab directly). */
let lastHeartbeat = null;
try {
  chrome.storage.session.get(['gml_heartbeat'], (o) => {
    if (chrome.runtime.lastError) return;
    if (o && o.gml_heartbeat) lastHeartbeat = o.gml_heartbeat;
  });
} catch (e) { /* storage.session unavailable */ }

/* v2.6.3 — keep a RUNNING heartbeat fresh during long site fetches.
 * One site can take up to MAX_PAGES_PER_SITE × PAGE_TIMEOUT_MS (≈36 s) and
 * the popup only believes a heartbeat younger than 45 s, so a slow crawl
 * used to flip the popup back to "ready" mid-crawl. While a run/crawl has
 * already advertised itself as running, every finished page fetch refreshes
 * ONLY the timestamp — the state/label stay whatever the content script
 * last reported, so this never fabricates a running state that is not
 * there (an idle heartbeat is never touched). */
function touchHeartbeat() {
  if (!lastHeartbeat || lastHeartbeat.state !== 'running') return;
  lastHeartbeat.at = Date.now();
  try {
    chrome.storage.session.set({ gml_heartbeat: lastHeartbeat }, () => { void chrome.runtime.lastError; });
  } catch (e) { /* storage.session unavailable */ }
}

// The origin set this build requests on demand. Test builds that pre-grant
// localhost in host_permissions work too (see hasOriginAccess below).
const OPTIONAL_ORIGINS = ['http://*/*', 'https://*/*'];

async function ensureInjected(tabId) {
  try {
    const ping = await chrome.tabs.sendMessage(tabId, { type: 'gml-status' });
    if (ping && ping.ok) return ping;
  } catch (e) { /* no receiver -> inject */ }
  await chrome.scripting.executeScript({ target: { tabId }, files: CONTENT_FILES });
  // v2.5.1: the injected bundle registers its message listener only once it
  // evaluates (and the tab may still be busy) — returning immediately made
  // the very next toggle/status message race the not-yet-ready receiver and
  // get lost (the Ctrl+Shift+L shortcut did nothing on a fresh Maps tab).
  // Poll until the content script answers (≈2 s budget), mirroring the
  // popup's inject-then-re-ping flow.
  for (let i = 0; i < 12; i++) {
    await new Promise((r) => setTimeout(r, 150));
    try {
      const p = await chrome.tabs.sendMessage(tabId, { type: 'gml-status' });
      if (p && p.ok) return p;
    } catch (e) { /* not ready yet — keep polling */ }
  }
  return null;
}

chrome.runtime.onInstalled.addListener(async () => {
  try {
    // v2.2: also pick up ALREADY-OPEN tabs on the localized Google Maps
    // domains (maps.google.de, google.co.in/maps …) — not just www.google.com/maps
    const tabs = await chrome.tabs.query({});
    for (const t of tabs) {
      if (!t.id || !MAPS_RX.test(t.url || '')) continue;
      try { await ensureInjected(t.id); } catch (e) {
        /* without host permissions executeScript into an ALREADY-OPEN tab
         * is not allowed — the tab picks the content script up on its next
         * navigation; nothing to do here. */
      }
    }
  } catch (e) { /* ignore */ }
});

chrome.commands?.onCommand.addListener(async (command) => {
  if (command !== 'toggle-panel') return;
  try {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (!tab || !MAPS_RX.test(tab.url || '')) return;
    await ensureInjected(tab.id);
    await chrome.tabs.sendMessage(tab.id, { type: 'gml-toggle-panel' }, () => {
      void chrome.runtime.lastError;
    });
  } catch (e) { /* ignore */ }
});

/* --------------------------------------------------------------------- */
/* Optional host permissions                                             */
/* --------------------------------------------------------------------- */
/* The manifest no longer holds the all-sites host permission — the "read all
 * sites" install warning is gone. Website access is granted on demand (one Chrome prompt)
 * from the panel button; until then every external fetch reports
 * { needPermission: true } instead of silently failing with a CORS error. */

function patternToRx(pattern) {
  // match-pattern -> RegExp: '*' -> anything, everything else literal
  const esc = pattern.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '__S__');
  return new RegExp('^' + esc.replace(/__S__/g, '.*') + '$', 'i');
}

async function hasOriginAccess(url) {
  let origin;
  try {
    const u = new URL(url);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return false;
    origin = u.origin + '/*';
  } catch (e) { return false; }
  try {
    const all = await chrome.permissions.getAll();
    const origins = (all && all.origins) || [];
    for (const p of origins) {
      if (p === '<all_urls>' || p === origin) return true;
      if (patternToRx(p).test(origin)) return true;
    }
  } catch (e) { /* permissions API unavailable */ }
  return false;
}

/* --------------------------------------------------------------------- */
/* Email finder                                                          */
/* --------------------------------------------------------------------- */
const emailCache = new Map(); // normalized website URL -> result (LRU, bounded)

function cacheKey(rawUrl) {
  try {
    const u = new URL(rawUrl);
    u.hash = '';
    if ((u.protocol === 'http:' && u.port === '80') ||
      (u.protocol === 'https:' && u.port === '443')) u.port = '';
    return u.toString();
  } catch (e) { return rawUrl; }
}

function cacheGet(key) {
  if (!emailCache.has(key)) return undefined;
  const v = emailCache.get(key);
  emailCache.delete(key);
  emailCache.set(key, v);   // refresh position (true LRU, not insertion-order)
  return v;
}
function cacheSet(key, val) {
  if (emailCache.has(key)) emailCache.delete(key);
  emailCache.set(key, val);
  while (emailCache.size > CRAWL.CACHE_MAX) {
    emailCache.delete(emailCache.keys().next().value);
  }
}

/* Decode a response body honouring the declared charset (Content-Type
 * header, else a <meta charset> in the first bytes) — Latin-1 / Shift-JIS
 * business sites used to garble into mojibake emails. */
function decodeBuf(buf, contentType) {
  let charset = '';
  const m = /charset=([\w-]+)/i.exec(String(contentType || ''));
  if (m) charset = m[1];
  if (!charset) {
    const head = new TextDecoder('utf-8', { fatal: false }).decode(buf.slice(0, 4096));
    const mm = /<meta[^>]+charset=["']?([\w-]+)/i.exec(head);
    if (mm) charset = mm[1];
  }
  try {
    return new TextDecoder(charset || 'utf-8', { fatal: false }).decode(buf);
  } catch (e) {
    return new TextDecoder('utf-8', { fatal: false }).decode(buf);
  }
}

async function fetchText(url, timeoutMs) {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), timeoutMs || CRAWL.PAGE_TIMEOUT_MS);
  try {
    const res = await fetch(url, {
      redirect: 'follow',
      signal: ctl.signal,
      credentials: 'omit',
      headers: { 'Accept': 'text/html,application/xhtml+xml,*/*;q=0.8' }
    });
    if (!res.ok) return null;
    // SSRF guard on the FINAL URL too: the first-URL check cannot see
    // redirects, and a public site can 30x into a private network
    // (http://192.168.1.1/). A service worker cannot read a manual-redirect
    // Location header (opaqueredirect), so we verify where we actually
    // landed before reading a single byte.
    // v2.6.0: the FULL crawl gate (private host, non-standard port,
    // embedded credentials) is re-applied to the landing URL — a redirect
    // into e.g. http://internal-host:8080/ is refused here as well.
    const landedWhy = X.crawlBlockReason ? X.crawlBlockReason(res.url || url) : null;
    if (landedWhy || (X.isPrivateHost && X.isPrivateHost(res.url || url))) return null;
    // v2.2: never download more than the cap — the old code buffered the
    // ENTIRE body with arrayBuffer() first and sliced afterwards, so a huge
    // "website" could spike memory and kill the MV3 worker mid-crawl.
    const cl = parseInt(res.headers.get('content-length') || '0', 10);
    if (cl > CRAWL.SITE_BYTES_CAP) return null; // politely refuse oversized bodies
    const reader = (res.body && typeof res.body.getReader === 'function') ? res.body.getReader() : null;
    if (!reader) {
      const buf = await res.arrayBuffer();
      const bytes = buf.byteLength > CRAWL.SITE_BYTES_CAP ? buf.slice(0, CRAWL.SITE_BYTES_CAP) : buf;
      return decodeBuf(bytes, res.headers.get('content-type'));
    }
    const parts = [];
    let total = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      const room = CRAWL.SITE_BYTES_CAP - total;
      if (value.byteLength >= room) {
        if (room > 0) parts.push(value.slice(0, room));
        total = CRAWL.SITE_BYTES_CAP;
        try { await reader.cancel(); } catch (e) { /* already closed */ }
        break; // cap reached — stop downloading
      }
      parts.push(value);
      total += value.byteLength;
    }
    const buf = new Uint8Array(total);
    let off = 0;
    for (const p of parts) { buf.set(p, off); off += p.byteLength; }
    return decodeBuf(buf, res.headers.get('content-type'));
  } catch (e) {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

async function findEmailForSite(rawUrl) {
  // v2.6.0: one shared, unit-tested crawl-safety gate (content/00-shared.js)
  // — protocol, embedded credentials, private hosts, NON-STANDARD PORTS and
  // non-public hostnames are all refused before any fetch. The old check was
  // hostname-string only, and Chrome match patterns ignore ports, so the
  // granted "all sites" permission let a crafted listing point the crawl at
  // any local service port. (Documented residual risk: DNS rebinding — a
  // public name resolving to an internal IP cannot be detected with plain
  // MV3 fetch; see README/PRIVACY.md.)
  if (X.crawlBlockReason) {
    const why = X.crawlBlockReason(rawUrl);
    if (why) return { ok: false, error: why + ' — skipped' };
  } else if (X.isPrivateHost && X.isPrivateHost(rawUrl)) {
    return { ok: false, error: 'private network address skipped' };
  }
  // optional-permission gate (no silent CORS failures)
  if (!(await hasOriginAccess(rawUrl))) {
    return { ok: false, needPermission: true, error: 'Website access not granted yet' };
  }
  // the crawl gate above already validated the URL — parse it for use below
  let u;
  try { u = new URL(rawUrl); } catch (e) { return { ok: false, error: 'bad url' }; }
  const key = cacheKey(rawUrl);
  const cached = cacheGet(key);
  if (cached !== undefined) return cached;

  // Fetch order: the website URL ITSELF first (that is the business's page —
  // never the bare origin, which can be a parked page or something else),
  // then ONE contact/about page that actually exists. The fallbacks matter:
  // many sites have /contact-us or /about instead of /contact, and the old
  // code broke after /contact so those were never read.
  const base = u.toString().replace(/\/?$/, '/'); // trailing slash -> relative paths resolve inside
  const tried = [];
  const socials = {};
  let emails = [];
  let pages = 0;
  const maxPages = CRAWL.MAX_PAGES_PER_SITE || 4;

  async function scanPage(pageUrl) {
    if (pages >= maxPages) return false;
    pages++;
    const html = await fetchText(pageUrl, CRAWL.PAGE_TIMEOUT_MS);
    touchHeartbeat();   // v2.6.3: a page fetch can take 9 s — keep the popup fresh
    try { tried.push(new URL(pageUrl).pathname); } catch (e) { tried.push(pageUrl); }
    if (!html) return false;
    // v2.6.2: merge socials from EVERY fetched page — the old merge ran only
    // while `socials` was still empty, so any social found on the homepage
    // blocked later finds (a contact page fetched for the missing-email case
    // below could add nothing). First hit per network wins; later pages only
    // fill the gaps.
    const soc = X.findSocials ? X.findSocials(html) : {};
    for (const k of Object.keys(soc)) if (!socials[k]) socials[k] = soc[k];
    const found = X.findEmails ? X.findEmails(html) : [];
    for (const e of found) if (emails.indexOf(e) === -1) emails.push(e);
    return true;
  }

  await scanPage(u.toString());
  // v2.6.2: the contact/about fallback used to run only when the homepage
  // yielded NO email at all — a site whose homepage shows a GENERIC mailbox
  // (gmail / hotmail / yahoo …) never had its contact or about page read,
  // and that is exactly where the real business-domain address usually
  // lives. Run the fallback when there is no email OR every address found so
  // far is a generic provider (pickEmail prefers a base-domain mailbox, so a
  // better address still wins the ranking afterwards). The one-page cap and
  // the crawl budget keep this a fast scan.
  const generic = X.GENERIC_PROVIDERS || null;
  const ownedEmail = emails.some((e) => {
    const at = e.indexOf('@');
    const d = at === -1 ? '' : e.slice(at + 1);
    return !(generic && generic.has(d));
  });
  if (!ownedEmail) {
    for (const p of ['contact', 'contact-us', 'about']) {
      let pageUrl;
      try { pageUrl = new URL(p, base).toString(); } catch (e) { continue; }
      // stop at the first contact/about page that exists (one is enough)
      if (await scanPage(pageUrl)) break;
    }
  }

  const email = X.pickEmail ? (X.pickEmail(emails, rawUrl) || null) : null;
  const out = { ok: true, email: email, emails: emails.slice(0, 8), socials: socials, tried: tried };
  cacheSet(key, out);
  return out;
}

/* --------------------------------------------------------------------- */
/* message router                                                        */
/* --------------------------------------------------------------------- */
chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (!msg || !msg.type) return false;
  if (msg.type === 'gml-download') {
    try {
      chrome.downloads.download(
        { url: msg.url, filename: msg.filename, saveAs: false },
        (id) => sendResponse({ ok: !!id, id: id || null })
      );
    } catch (e) {
      sendResponse({ ok: false, error: String(e) });
    }
    return true; // async response
  }
  if (msg.type === 'gml-find-email') {
    findEmailForSite(msg.url)
      .then(sendResponse)
      .catch((e) => sendResponse({ ok: false, error: String((e && e.message) || e) }));
    return true; // async response
  }
  if (msg.type === 'gml-request-permission') {
    // must run during a user gesture — content-script clicks propagate
    // their activation through runtime.sendMessage (Chrome 102+)
    chrome.permissions.request({ origins: OPTIONAL_ORIGINS })
      .then((granted) => sendResponse({ ok: true, granted: !!granted }))
      .catch((e) => sendResponse({ ok: false, error: String((e && e.message) || e) }));
    return true;
  }
  if (msg.type === 'gml-keepalive') {
    // answered (cheap) — the round-trip itself resets the SW idle timer so
    // a long crawl cannot be terminated mid-fetch
    sendResponse({ ok: true });
    return false;
  }
  if (msg.type === 'gml-heartbeat') {
    // v2.4.4: remember the run state for the popup (also survives SW
    // restarts through chrome.storage.session)
    lastHeartbeat = {
      at: (typeof msg.at === 'number') ? msg.at : Date.now(),
      state: String(msg.state || 'running'),
      found: (typeof msg.found === 'number') ? msg.found : 0,
      kept: (typeof msg.kept === 'number') ? msg.kept : 0,
      label: String(msg.label || ''),
      tabUrl: String(msg.tabUrl || '')
    };
    try { chrome.storage.session.set({ gml_heartbeat: lastHeartbeat }, () => { void chrome.runtime.lastError; }); }
    catch (e) { /* storage.session unavailable */ }
    sendResponse({ ok: true });
    return false;
  }
  if (msg.type === 'gml-get-heartbeat') {
    sendResponse({ ok: true, heartbeat: lastHeartbeat });
    return false;
  }
  return false;
});
