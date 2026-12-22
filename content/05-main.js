/* =========================================================================
 * Map Lasso — content/05-main.js
 * Orchestrator: wires UI events, runs the category-by-category zone search,
 * filters results to the drawn shape, optional deep scan, email finder,
 * lead-CRM sync, CSV export (filter-aware), chrome message handling,
 * persistence.
 * (Successor of the v1.x content/03-main.js.)
 * ========================================================================= */
(function () {
  'use strict';
  if (!window.GML || window.__GML_MAIN_LOADED) return;
  window.__GML_MAIN_LOADED = true;

  const G = window.GML;
  const U = G.u;
  const X = window.GMLX;   // shared pure helpers (v2.6.1: sortResultsBy)

  const CSV_HEADERS = [
    'Name', 'Category', 'Types', 'Rating', 'Reviews',
    'Price', 'Status', 'Lead Status', 'New Lead', 'Address', 'Phone',
    'WhatsApp Phone', 'WhatsApp Link', 'Email', 'Email Status',
    'Facebook', 'Instagram', 'LinkedIn', 'Twitter/X', 'YouTube', 'Website',
    'Hours', 'Plus Code', 'Place ID', 'Latitude', 'Longitude',
    'Distance From Center (m)', 'Google Maps URL', 'Matched Searches',
    'Notes', 'First Seen', 'Extracted At'
  ];

  const MAX_RESULTS = G.cfg.MAX_RESULTS;
  const MAX_PER_CATEGORY = G.cfg.MAX_PER_CATEGORY;
  const SNAPSHOT_MIN_INTERVAL_MS = G.cfg.SNAPSHOT_MIN_INTERVAL_MS;
  const THOROUGH_OPTS = G.THOROUGH_OPTS;

  if (G.state && G.state.resultFilter == null) G.state.resultFilter = 'all';

  /* ------------------------------ helpers ----------------------------- */
  // Read the anchors of the CURRENT feed page and count how many lie inside
  // the drawn shape — used to stop scrolling feeds that have drifted away.
  function inShapeCountOfFeed(feed) {
    let n = 0, located = 0;
    for (const a of G.map.feedItemAnchors(feed)) {
      const p = G.parse.placeHref(a.getAttribute('href'));
      if (!p) continue;
      if (p.lat != null) {
        located++;                 // only cards with exact coords count as
        if (inShape(p.lat, p.lng)) n++;  // evidence (inside OR outside)
      }
    }
    return { inShape: n, located };
  }

  // A plain keyword search with exactly ONE match navigates straight to that
  // place page (no feed). Read it as a single candidate so a niche category
  // does not silently lose its only business.
  function placePageCandidate() {
    try {
      const p = G.parse.placeHref(location.href);
      const d = G.parse.readDetailPanel() || {};
      let name = '';
      const h1 = document.querySelector('h1');
      if (h1) name = G.u.strip(h1.textContent);
      if (!name) {
        const m = G.u.safeDecode(location.pathname).match(/\/maps\/place\/([^/@]+)/);
        if (m) name = m[1].replace(/\+/g, ' ');
      }
      if (!name) return null;
      return {
        name: name,
        searchCategory: null,
        category: null, types: null, rating: null, reviews: null, price: null,
        address: d.address || null, phone: d.phone || null,
        website: d.website || null, status: d.status || 'Operational', hours: null,
        plusCode: d.plusCode || null,
        lat: p ? p.lat : null, lng: p ? p.lng : null,
        coordSrc: p ? p.coordSrc : 'none',
        placeId: p ? p.placeId : null,
        url: location.href,
        matchedQueries: []
      };
    } catch (e) { return null; }
  }

  // Drop a coordinate pin at the cell, close the panel, and set the zoom so
  // the zone fills the screen — the state in which a PLAIN keyword search
  // returns local (viewport-biased) results.
  async function navigateCell(cell) {
    const ok = await G.map.navToPoint(cell.lat, cell.lng);
    if (!ok || G.state.abort) return false;
    G.map.closeLeftPanel();
    // jittered settle (bot-detectability: a fixed 400 ms cadence is a clean
    // fingerprint)
    await U.sleep(350 + Math.floor(Math.random() * 200));
    const zoom = G.map.fittingZoom(cell.spanM || 1400, cell.lat);
    let zoomed = await G.map.zoomTo(zoom);
    if (!zoomed && !G.state.abort) {
      zoomed = await G.map.zoomTo(zoom);   // one retry — searching a wrong
    }                                      // zoom loses local coverage
    return zoomed || G.state.abort;
  }

  function resultsList() {
    // v2.5.0: quality-dropped rows are FLAGGED on the row (see
    // dropClosedRows / dropForeignDistrictRows), not deleted, so the current
    // in-memory dataset stays reversible when settings change mid-session.
    // Hidden here: foreign-district rows always, closed rows while
    // "skip closed businesses" is on.
    let hideClosed = false;
    try { hideClosed = !!G.ui.getSettings().skipClosed; } catch (e) { /* tests */ }
    const arr = [];
    for (const r of G.state.results.values()) {
      if (r._foreignDistrict) continue;
      // v2.6.0 (view/export parity): the VIEW now hides by the same closed
      // predicate the EXPORT uses. Previously only the persisted flag was
      // checked here, so a row whose closed status arrived mid-run (or a
      // toggle flipped mid-session) stayed visible in the panel while
      // exportableList() — which filters by the REAL status — silently
      // dropped it from the CSV/XLSX. One predicate drives both now.
      if (hideClosed && (r._skipClosed || isClosed(r))) continue;
      arr.push(r);
    }
    // v2.6.1: the comparator lives in the shared module (X.sortResultsBy) —
    // one source for BOTH the export order (this function feeds the
    // exporters) and the panel render (showResults enforces the same order
    // itself now, see 02-ui.js), so the list the user sees and the file the
    // user downloads can never disagree about the chosen sort again.
    return X.sortResultsBy(arr, G.state.sortBy || 'default');
  }

  function shapeCenter() {
    const s = G.state.shape;
    if (!s) return null;
    return s.meta && s.meta.center ? s.meta.center : G.geo.centroid(s.geo);
  }

  function filterList(list) {
    // single shared implementation (02-ui._filterList) — v2.0 had two
    // slightly-different copies that could drift
    const f = G.state.resultFilter || 'all';
    if (f === 'all') return list;
    return G.ui._filterList(list, f, G.ui.getSettings().cc);
  }

  function buildRows(list, set) {
    const ts = U.nowISO();
    const c = shapeCenter();
    // v2.5.1: the caller's settings object is CLONED — the cc-guess below
    // used to write back into the passed object; that was only safe because
    // every current caller happened to pass a fresh object.
    set = Object.assign({}, set || G.ui.getSettings());
    // country code: explicit setting > drawn-area detection > browser locale.
    // An empty cc used to leave EVERY phone un-internationalized in the CSV.
    if (!set.cc) {
      const guess = (c && G.x && G.x.guessCcFromLatLon)
        ? G.x.guessCcFromLatLon(c.lat, c.lng) : '';
      set.cc = guess || G.ui.localeCC || '';
    }
    return list.map((r) => {
      const wa = (r.phone && G.x) ? G.x.normalizePhone(r.phone, set.cc) : { ok: false, e164: '', wa: '' };
      // v2.4.1: hoisted into variables — a WhatsApp chat deep link on the
      // listing (see below) can override these with the number Google
      // itself says WhatsApp can reach.
      let waPhone = (wa.ok && wa.wa) ? wa.e164 : '';
      let waLink = wa.wa || '';
      // "social page" status for social-only websites is COMPUTED here —
      // targets() used to write it as a side effect of a render-time getter
      const emailStatus = r.emailStatus ||
        ((r.website && G.x && G.x.isSocialPageUrl(r.website)) ? 'social page' : '');
      // Google's "website" link is often the business's Facebook / Instagram
      // page. Exporting it into the Website column while Facebook/Instagram
      // stay empty loses the link type (5 rows in the reference CSV carried
      // instagram/facebook URLs in Website with both social columns empty).
      // Route it into its own column; Website keeps real sites only.
      //
      // v2.4.1 (leads_20261217-0144.xlsx audit, 94 rows):
      //  - WhatsApp chat deep links (wa.me / api.whatsapp.com/send /
      //    wa.link) landed in the Website column on 3 rows. They are not
      //    websites: the embedded ?phone= number — when present — is the
      //    number Google itself says WhatsApp can reach, so it feeds the
      //    WhatsApp columns (overriding the voice phone when they differ);
      //    Website is cleared. wa.link/<code> shortlinks are opaque, so the
      //    phone-derived wa.me link stays as the WhatsApp link there.
      //  - Google-provided social links kept tracking params (?igsh=,
      //    ?cnvx=) and Instagram's /profilecard/ landing path on 2 rows —
      //    they now go through the same cleaning findSocials applies.
      let website = r.website || '';
      let facebook = r.facebook || '', instagram = r.instagram || '';
      let linkedin = r.linkedin || '', twitter = r.twitter || '';
      let youtube = r.youtube || '';
      // v2.4.1: social links captured from the listing itself (deep scan /
      // detail panel) also arrive raw — Kamakshi's bake house exported
      // instagram?cnvx=…, Navi Collection instagram/…/profilecard/?igsh=…
      // from the Instagram COLUMN, not through Website routing. Clean
      // every stored social URL; identity-query and non-social URLs pass
      // through unchanged.
      if (G.x && G.x.cleanSocialUrl) {
        facebook = facebook ? G.x.cleanSocialUrl(facebook) : '';
        instagram = instagram ? G.x.cleanSocialUrl(instagram) : '';
        linkedin = linkedin ? G.x.cleanSocialUrl(linkedin) : '';
        twitter = twitter ? G.x.cleanSocialUrl(twitter) : '';
        youtube = youtube ? G.x.cleanSocialUrl(youtube) : '';
      }
      if (website && G.x && G.x.socialKindOfUrl) {
        const kind = G.x.socialKindOfUrl(website);
        if (kind === 'whatsapp') {
          const wn = G.x.whatsappNumber ? G.x.whatsappNumber(website) : '';
          if (wn && G.x.normalizePhone) {
            const nw = G.x.normalizePhone(wn, set.cc);
            if (nw.ok && nw.wa && nw.e164 !== wa.e164) {
              waPhone = nw.e164;
              waLink = nw.wa;
            }
          }
          website = '';
        } else {
          const cleaned = G.x.cleanSocialUrl ? G.x.cleanSocialUrl(website) : website;
          if (cleaned && kind === 'facebook' && !facebook) { facebook = cleaned; website = ''; }
          else if (cleaned && kind === 'instagram' && !instagram) { instagram = cleaned; website = ''; }
          else if (cleaned && kind === 'linkedin' && !linkedin) { linkedin = cleaned; website = ''; }
          else if (cleaned && kind === 'twitter' && !twitter) { twitter = cleaned; website = ''; }
          else if (cleaned && kind === 'youtube' && !youtube) { youtube = cleaned; website = ''; }
        }
      }
      return [
        r.name,
        // v2.4.0: the search keyword fallback ("shops") no longer fills the
        // Category cell — a keyword is not a category, and Matched Searches
        // already carries it. Cards with no real category export an honest
        // empty cell now (4 rows in the Jagraon xlsx had Category "shops").
        r.category || '',
        r.types || '',
        r.rating != null ? r.rating : '',
        r.reviews != null ? r.reviews : '',
        r.price || '',
        r.status || 'Operational',
        G.crm && G.crm.LABELS[r.crmStatus] ? G.crm.LABELS[r.crmStatus] : (r.crmStatus || 'New'),
        r.isNew ? 'Yes' : 'No',
        r.address || '',
        // Phone in international format (+country code) whenever we can
        // derive it — the raw national number ("098779 00243") the user
        // saw had no country code at all. Falls back to the raw value when
        // normalization refuses (junk / foreign without a known cc).
        r.phone ? (wa.ok ? G.csv.textPhone(wa.e164) : r.phone) : '',
        // WhatsApp Phone / Link stay EMPTY for toll-free numbers (1800/1860
        // helplines — 22 junk wa.me links for bank ATMs in the Jagraon file):
        // wa.wa is '' for them, so it gates both columns. v2.4.1: a listing
        // whose "website" is a WhatsApp chat link overrides both with the
        // link's own number when it differs from the voice phone.
        waPhone ? G.csv.textPhone(waPhone) : '',
        waLink,
        r.email || '',
        emailStatus,
        facebook,
        instagram,
        linkedin,
        twitter,
        youtube,
        website,
        r.hours || '',
        r.plusCode || '',
        // v2.4.0: when a deep-scan visit revealed the canonical feature id
        // (feed cards rendered from a dense-area cluster can carry a shared
        // cluster id — 4 Jagraon rows shared 0x39109d9aaaaaaacf), export the
        // canonical one so the Place ID column is resolvable.
        r.placeIdCanonical || r.placeId || '',
        r.lat != null ? Number(r.lat.toFixed(6)) : '',
        r.lng != null ? Number(r.lng.toFixed(6)) : '',
        (c && r.lat != null) ? Math.round(G.geo.haversineM(c, { lat: r.lat, lng: r.lng })) : '',
        G.csv.mapsUrl(r.url),
        (r.matchedQueries || []).join('; '),
        r.notes || '',
        r.firstSeen ? new Date(r.firstSeen).toISOString() : '',
        r._extractedAt || ts
      ];
    });
  }

  // Rows to export: with a drawn shape, strictly inside it (defense in
  // depth). With NO shape (cleared/undone away) the visible rows are still
  // exported — "Nothing to export" while rows sat on screen was confusing
  // and contradicted the panel.
  function exportableList() {
    let all = resultsList();
    if (G.ui.getSettings().skipClosed) all = all.filter((r) => !isClosed(r));
    if (!G.state.shape) return all;
    all = all.filter((r) => inShape(r.lat, r.lng));
    // Last line of defence against spam pins: a row whose postal-PIN
    // district is not the area's own majority district is never exported,
    // even if it sits on screen.
    const ds = G.districtSplit(all);
    if (ds.dropKeys) all = all.filter((r) => !ds.dropKeys.has(G.resultKey(r)));
    return all;
  }

  function exportSuffix() {
    return (G.state.resultFilter && G.state.resultFilter !== 'all' ? '_' + G.state.resultFilter : '');
  }

  // Shared export preamble: filter + scope + the two log lines. Returns
  // { list, set } or null when there is nothing to export.
  function prepareExport() {
    const set = G.ui.getSettings();
    const list = filterList(exportableList());
    if (!list.length) {
      G.ui.log('Nothing to export — run an extraction first (or relax the filter).', 'err');
      return null;
    }
    if (!G.state.shape) {
      G.ui.log('No area drawn — exporting all ' + list.length + ' row(s) from the last run.', 'dim');
    }
    return { list, set };
  }

  async function exportCSV() {
    const ctx = prepareExport();
    if (!ctx) return;
    const csv = G.csv.toCSV(CSV_HEADERS, buildRows(ctx.list, ctx.set));
    const fname = 'leads_' + U.nowStamp() + exportSuffix() + '.csv';
    // v2.6.0: "downloaded" is only logged when the browser REALLY took the
    // file — download() now reports success/failure instead of swallowing
    // both the anchor failure and the fallback's data-URL limits.
    const saved = await G.csv.download(fname, csv, 'text/csv');
    if (saved) {
      G.ui.log('CSV downloaded: ' + fname + ' (' + ctx.list.length + ' rows)', 'ok');
    } else {
      G.ui.log('Download FAILED: ' + fname + ' — the browser refused the file. Try exporting a smaller selection.', 'err');
    }
  }

  /* v2.4.0: native Excel export. The user's CSV→xlsx converter evaluated
   * the =" +91…" text formulas and stored every phone as a NUMBER — the
   * country code and + sign were lost in leads_20261217-0113.xlsx (69
   * rows). A real .xlsx keeps phones as text cells; no conversion can
   * mangle them. Same filter / scope / rows as the CSV. */
  async function exportXLSX() {
    const ctx = prepareExport();
    if (!ctx) return;
    const xlsx = G.csv.toXLSX(CSV_HEADERS, buildRows(ctx.list, ctx.set));
    const fname = 'leads_' + U.nowStamp() + exportSuffix() + '.xlsx';
    // v2.6.0: honest success reporting (same as the CSV path)
    const saved = await G.csv.download(fname, xlsx,
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    if (saved) {
      G.ui.log('Excel downloaded: ' + fname + ' (' + ctx.list.length + ' rows)', 'ok');
    } else {
      G.ui.log('Download FAILED: ' + fname + ' — the browser refused the file. Try exporting a smaller selection.', 'err');
    }
  }

  /* ------------------------ push to Sheets ---------------------------- */
  // (v2.3: removed — the whole Google Sheets / webhook push feature is gone.
  // Export is CSV only now.)

  function inShape(lat, lng) {
    const s = G.state.shape;
    if (!s) return false;
    if (lat == null || lng == null) return false;
    return G.geo.pointInGeoPolygon(lat, lng, s.geo);
  }

  /*
   * Keep only results whose coordinates really lie inside the current shape.
   * Used (a) when a snapshot is restored after a page refresh, and (b) when
   * the user draws a NEW shape over existing results — stale/outside rows
   * are dropped so the panel and CSV always match what is actually inside
   * the drawn area. Returns the number of dropped rows.
   */
  function refilterResultsAgainstShape() {
    if (!G.state.shape) return 0;
    let dropped = 0;
    for (const r of Array.from(G.state.results.values())) {
      if (!inShape(r.lat, r.lng)) {
        G.state.results.delete(G.resultKey(r));
        dropped++;
      }
    }
    return dropped;
  }

  // "Skip closed businesses" must hold for rows saved before the setting was
  // on, rows restored from a snapshot, and rows whose closed status only
  // showed up on their place page. Both permanent and temporary count.
  // v2.5.0: matching rows are FLAGGED (_skipClosed) instead of deleted from
  // G.state.results — the old in-place delete made the setting destructive
  // for the whole in-memory dataset (toggling it off could not bring rows
  // back without a re-run). Flagged rows are hidden by resultsList() while
  // the setting is on, and never exported (exportableList filters too).
  const isClosed = (r) => /closed/i.test((r && r.status) || '');

  function dropClosedRows() {
    let n = 0;
    for (const r of Array.from(G.state.results.values())) {
      if (isClosed(r) && !r._skipClosed) { r._skipClosed = true; n++; }
    }
    return n;
  }

  /* Spam pins ("…, Ludhiana, Punjab 141008" listings pinned inside a
   * Ferozepur shape) are dropped by the majority-PIN-district split in
   * G.districtSplit (01-core.js, pure + unit-tested). v2.3.1: thresholds
   * loosened from 8 rows / 70% to 4 rows / 60% — a small run ("shops" in a
   * small town returned ~80 rows, 7 of them Ludhiana 141xxx spam) was
   * exactly the case the old bar let through.
   * v2.5.0: dropped rows are FLAGGED (_foreignDistrict) instead of deleted
   * — same visible behaviour, but the raw rows survive in memory and the
   * verdict can be recomputed if the dataset changes. */
  function dropForeignDistrictRows() {
    const ds = G.districtSplit(resultsList());
    if (!ds.dropKeys || !ds.dropKeys.size) return { dropped: 0, district: '' };
    let dropped = 0;
    for (const r of Array.from(G.state.results.values())) {
      if (ds.dropKeys.has(G.resultKey(r)) && !r._foreignDistrict) {
        r._foreignDistrict = true;
        dropped++;
      }
    }
    return { dropped, district: ds.district };
  }

  function resolveCategories(set) {
    const raw = (set.categories && set.categories.length) ? set.categories
      : (set.autoCats ? G.DEFAULT_CATEGORIES.slice() : []);
    // v2.4.4: case-insensitive dedupe — a saved list holding both "atm" and
    // "ATM" (or defaults + a typed copy) ran the SAME search twice and the
    // jgn.xlsx export then carried "atm; bank; ATM" on 19 rows. First
    // spelling wins; the run stays a fast scan, one search per keyword.
    const seen = new Set();
    const out = [];
    for (const c of raw) {
      const k = String(c).toLowerCase();
      if (seen.has(k)) continue;
      seen.add(k);
      out.push(c);
    }
    return out;
  }

  /* v2.6.5 (relevance gate): Google pads every keyword feed with off-topic
   * listings — proven on the user's "school, college" Jagraon export, where
   * "Bank of India" / "Kotak Mahindra Bank" surfaced in the college feed
   * because the branches sit on College Road, alongside "Watts Hospital",
   * a park and the bare "Jagraon" town card. A feed card is kept only when
   * it matches at least one of the run's OWN keywords by name / category /
   * types (see X.cardMatchesKeywords in 00-shared.js). With no keyword list
   * (guarded elsewhere) or in a test build without the shared module the
   * gate is a pass-through. */
  function cardRelevant(cand, keywords) {
    if (!keywords || !keywords.length) return true;
    if (!G.x || typeof G.x.cardMatchesKeywords !== 'function') return true;
    return !!G.x.cardMatchesKeywords(cand && cand.name, cand && cand.category,
      keywords, cand && cand.types);
  }

  /* ------------------------- main pipeline -------------------------- */
  /*
   * Snapshots are saved INCREMENTALLY (throttled) while the run is going,
   * so a refresh / stop / crash at any moment keeps every business found
   * so far. `gml_runState` records whether a run was in progress when the
   * page went away, so the next load can tell the user what happened and
   * keep the export buttons available.
   *
   * v2.1 DATA-LOSS GUARD: a snapshot is only written once the run has its
   * FIRST result. Starting a run used to overwrite gml_lastRun with a
   * 0-row snapshot immediately — an instantly-stopped or failed run then
   * destroyed the previous run's data.
   */
  let lastSnapshotAt = 0;
  let runHadResults = false;   // this run already produced at least one row
  let previousSnap = null;     // snapshot as it was BEFORE this run started
  let runFinalState = 'done';  // 'running' during a run, then 'done'/'stopped';
                               // post-run email/detail saves must not downgrade it
  let runInitDone = true;      // false between Start and the previous-snapshot
                               // read — saves must not race that read
  // v2.6.0 (clear race): every run start AND every "Clear results" click bumps
  // runToken. A run captures its own token at start; a snapshot read that was
  // in flight when Clear ran resolves with the PRE-CLEAR snapshot — the token
  // check below makes that stale read a no-op instead of letting a 0-result
  // finalize resurrect the rows the user just wiped.
  let runToken = 0;
  let curRunToken = 0;         // the generation this run's saves belong to
  function runIsCurrent() { return curRunToken === runToken; }
  // v2.6.1 (clear-during-run): set when "Clear results" aborted an ACTIVE
  // run. finalizeRun then releases the UI latch only — every storage write
  // (empty 'stopped' snapshot, 'stopped' run-state, CRM sync of 0 rows, the
  // auto email crawl) is SKIPPED, because the clear itself already wrote the
  // authoritative terminal state (gml_lastRun=null, runState 'idle') and
  // writing again afterwards could only repaint or resurrect state.
  let clearedActiveRun = false;

  function snapshotWithMeta(extra) {
    const snap = snapshot();
    snap.schema = 2;
    snap.totalFound = (typeof extra.totalFound === 'number') ? extra.totalFound : snap.count;
    snap.runState = extra.runState || null;          // 'running' | 'stopped' | 'done' | 'interrupted'
    snap.progressLabel = extra.progressLabel || null;
    return snap;
  }

  // Write the snapshot ONLY if this run has produced results (data-loss
  // guard) — or if there is no previous snapshot to protect.
  // v2.5.0: also not writable while the previous-snapshot read is still
  // pending (a Stop click in that window used to be able to write a 0-row
  // snapshot over unread previous data).
  function snapshotIsWritable() {
    if (!runInitDone) return false;
    if (runHadResults) return true;
    if (previousSnap && previousSnap.results && previousSnap.results.length) return false;
    return true; // nothing to protect
  }

  async function saveSnapshotIncremental(totalFound, progressLabel) {
    if (!snapshotIsWritable()) return;
    // v2.6.0: a generation whose run was cleared mid-flight may not keep
    // writing 'running' state over the cleared storage
    if (!runIsCurrent()) return;
    const now = Date.now();
    if (now - lastSnapshotAt < SNAPSHOT_MIN_INTERVAL_MS) return;
    lastSnapshotAt = now;
    try {
      await G.store.set('gml_lastRun', snapshotWithMeta({
        totalFound, runState: runFinalState, progressLabel
      }));
      let runId = null;
      try { runId = sessionStorage.getItem('gml_runId'); } catch (e) { /* ignore */ }
      await G.store.set('gml_runState', {
        state: 'running', heartbeat: now, runId,
        tabUrl: location.href.slice(0, 120)
      });
      // v2.4.4: background heartbeat — rides the snapshot cadence (~every
      // search), keeping the service worker warm and the popup informed
      sendHeartbeat(progressLabel);
    } catch (e) { /* storage unavailable — next save will retry */ }
  }

  // exposed for the email finder (04-emails.js) so it can save progress too.
  // It must NOT relabel a finished run as 'running', or the next page load
  // shows "Last run was interrupted" for a run that completed normally.
  function saveIncrementalNow() {
    // v2.5.1: the throttle reset happens only when the write can actually
    // happen — a protected (no-result) run no longer resets the throttle
    // timer as a side effect of being refused.
    // v2.6.0: a cleared run generation may not write either (see runToken).
    if (!snapshotIsWritable() || !runIsCurrent()) return Promise.resolve(true);
    lastSnapshotAt = 0;
    return G.store.set('gml_lastRun', snapshotWithMeta({
      totalFound: G.state._totalFound || 0,
      runState: runFinalState
    }));
  }

  /* v2.4.4 — fire-and-forget heartbeat to the background service worker.
   * The worker stays warm during long runs and REMEMBERS that a run is
   * alive (state + counters), so the popup can show real background
   * progress even when the user switched to a NON-Maps tab (the popup
   * cannot reach the hidden Maps tab directly from there).
   * Fire-and-forget: never awaited, never blocks the scan loop. */
  function sendHeartbeat(label) {
    try {
      // v2.6.1: a STANDALONE email crawl ("Find emails & social links" run by
      // itself, or after an extraction finished) never sets G.state.running —
      // it only holds the UI latch (G.emails.running). The heartbeat used to
      // derive its state from G.state.running alone, so a live crawl reported
      // "idle" to the background/popup and under-reported the phase. Both
      // owners count now.
      const crawling = !!(G.emails && G.emails.running);
      const running = !!G.state.running || crawling;
      chrome.runtime.sendMessage({
        type: 'gml-heartbeat',
        at: Date.now(),
        state: running ? 'running' : 'idle',
        found: G.state._totalFound || 0,
        // v2.5.0: the KEPT count matches the panel (quality-flagged rows are
        // hidden) instead of the raw map size
        kept: resultsList().length,
        label: String(label || '').slice(0, 120),
        tabUrl: location.href.slice(0, 120)
      }, () => { void chrome.runtime.lastError; });
    } catch (e) { /* tests / no extension context */ }
  }

  function clearRunId() {
    try { sessionStorage.removeItem('gml_runId'); } catch (e) { /* ignore */ }
  }

  async function runExtraction() {
    if (G.state.running) return;
    const shape = G.state.shape;
    if (!shape) { G.ui.log('Draw an area first (step 1).', 'err'); return; }
    const settings = G.ui.getSettings();
    // v2.3.1: an empty country-code box no longer leaves every phone without
    // a country code — the drawn area tells us the country.
    // v2.6.3: the box stays BLANK now. The effective code (explicit box
    // value > drawn-area detection > browser locale) is resolved in ONE
    // place, G.ui.getSettings(), and this run normalizes with it — nothing
    // is written back into the box and nothing is persisted (the old code
    // filled the box visibly, which the user does not want). A dim log line
    // only INFORMS the detection when the box is blank.
    const boxCc = (G.ui.el.inCc && G.ui.el.inCc.value)
      ? G.ui.el.inCc.value.replace(/\D/g, '') : '';
    if (!boxCc && settings.cc) {
      G.ui.log('Phone country code +' + settings.cc + ' auto-detected for this run (the box stays blank — type a code to override).', 'dim');
    }
    const categories = resolveCategories(settings);
    if (!categories.length) {
      G.ui.log('No categories: type a list or tick “Scan all common categories”.', 'err');
      return;
    }
    // v2.4.3: the run's own keyword list — used to rank Matched Searches so
    // the keyword that matches each row's real business type is exported first
    G.state.runCategories = categories.slice();
    const view = G.map.getView();
    if (!G.map.viewUsable(view) && !window.__GML_TEST_MODE) {
      G.ui.log('Cannot read the map position — pan/zoom the map once, then try again.', 'err');
      return;
    }

    G.state.abort = false;
    G.state.abortEmails = false;
    G.state.results = new Map();
    G.state._totalFound = 0;   // v2.5.0: a stale counter from an earlier
                               // run/restore used to leak into heartbeats
                               // and snapshots until the first search
    G.state.resultFilter = 'all';
    // v2.4.4: keep this tab "audible" for the whole run — Chrome exempts
    // audio-playing tabs from intensive timer throttling and Memory-Saver
    // discarding, so a run genuinely survives long hidden periods
    G.keepAlive && G.keepAlive.start();
    G.state.sortBy = G.state.sortBy || 'default';
    const initialUrl = location.href;
    lastSnapshotAt = 0;
    runHadResults = false;
    runFinalState = 'running';
    previousSnap = null;
    runInitDone = false;
    // v2.6.2: mark the EXTRACTION (not a standalone email crawl) as the run
    // that owns the latch — clearResults branches on this, so a "Clear
    // results" during a crawl can no longer leak clearedActiveRun into the
    // next extraction's finalize (see clearResults below).
    G.state.extractionActive = true;
    // v2.6.0: this run's storage generation (see runToken above)
    const myToken = ++runToken;
    curRunToken = myToken;
    let stopped = false;
    // Everything that can throw (setRunning, storage, computeCells) is inside
    // the try so the finally always releases the running latch.
    try {
      G.ui.setRunning(true);
      G.ui.saveSettings();
      // data-loss guard: remember what was saved BEFORE this run — if this run
      // produces nothing, the previous snapshot stays untouched
      previousSnap = await G.store.get('gml_lastRun', null);
      // v2.6.0 (clear race): if "Clear results" ran while this read was in
      // flight, the resolved value is the PRE-CLEAR snapshot — assigning it
      // would let a 0-result finalize bring the cleared rows back. Stale
      // reads are discarded.
      if (myToken !== runToken) previousSnap = null;
      runInitDone = true;
      try {
        sessionStorage.setItem('gml_runId', 'run_' + Date.now() + '_' + Math.random().toString(36).slice(2, 8));
      } catch (e) { /* ignore */ }
      await G.store.set('gml_runState', { state: 'running', heartbeat: Date.now(), runId: null });
      // NOTE: gml_lastRun is NOT written here anymore (v2.0 wrote a 0-row
      // snapshot at 'starting', destroying the previous run's data)

      const tOpts = THOROUGH_OPTS[settings.thoroughness] || THOROUGH_OPTS.fast;
      const cells = G.computeCells(shape.geo, tOpts);
      const totalSearches = cells.length * categories.length;
      let doneSearches = 0, totalFound = 0, totalInArea = 0, prevFirstHref = null;
      // per-category tally (v2.1): one broad keyword cannot starve the rest —
      // when a category reaches its cap its REMAINING zones are skipped but
      // every other category keeps running
      const perCat = new Map();
      // global place-page fetch budget resets per run
      G._placeFetchBudget = { count: 0, max: G.cfg.PLACE_FETCH_BUDGET };
      let noLocationSkipped = 0;
      let offTopic = 0;   // v2.6.5: cards dropped for not matching ANY run keyword
      let blocked = false;
      let cappedOut = false;

      G.ui.log('Starting: ' + categories.length + ' categories × ' + cells.length +
        ' zone(s) — ' + totalSearches + ' searches (' + (settings.thoroughness || 'fast') + ')', 'ok');
      G.ui.log('Only businesses physically inside your drawn shape are kept. Google’s own left panel may list others during the scan — those are always discarded.', 'dim');
      // v2.6.5 (relevance gate): tell the user the feed-padding fix is on
      G.ui.log('Off-topic cards Google pads its feeds with are discarded automatically — a kept business always matches one of your keywords by name or category.', 'dim');
      G.ui.setStatTotals(0, 0);

      searchLoop:
      for (let ci = 0; ci < cells.length; ci++) {
        const cell = cells[ci];
        // put the map on this zone: pin + close panel + zoom to the zone.
        // If the map cannot be moved there, SKIP the zone — searching from
        // wherever the map happens to be would contaminate this zone's
        // results (v2.0 logged a warning and searched the wrong view).
        const navigated = await navigateCell(cell);
        if (G.state.abort) { stopped = true; break searchLoop; }
        if (!navigated) {
          G.ui.log('Zone ' + (ci + 1) + '/' + cells.length +
            ' — could not move the map there, skipped.', 'warn');
          doneSearches += categories.length;
          continue;
        }

        for (let ki = 0; ki < categories.length; ki++) {
          if (G.state.abort) { stopped = true; break searchLoop; }
          const cat = categories[ki];
          if (perCat.get(cat) >= MAX_PER_CATEGORY) {
            doneSearches++;
            continue;  // this category is exhausted — others keep going
          }
          if (G.state.results.size >= MAX_RESULTS) {
            cappedOut = true;
            break searchLoop;   // global cap: stop STARTING new searches
          }
          const label = 'Zone ' + (ci + 1) + '/' + cells.length + ' · ' + cat +
            ' (' + (doneSearches + 1) + '/' + totalSearches + ')';
          G.ui.setProgress((doneSearches / totalSearches) * 100, label);

          let n = 0;
          try {
            // If a previous sparse search made Google move the map away from
            // the zone, walk the view back before searching.
            const drift = G.map.viewDriftM(cell.lat, cell.lng);
            const tolerance = Math.max(900, (cell.spanM || 1400) * 1.6);
            if (!window.__GML_TEST_MODE && Number.isFinite(drift) && drift > tolerance) {
              await navigateCell(cell);
            }

            // PLAIN keyword search — no "near …" suffix. With the map parked
            // on the zone this is what makes Google return LOCAL businesses
            // instead of prominent ones from across the region.
            await G.map.setQuery(cat);
            if (G.state.abort) { stopped = true; break searchLoop; }
            G.map.submitSearch();
            const wait = await G.map.waitForFeed(cat, prevFirstHref, 12000);
            if (wait.aborted) { stopped = true; break searchLoop; }
            if (!wait.feed) {
              prevFirstHref = wait.firstHref || prevFirstHref;
              // A single match for the query opens its place page directly (no
              // feed). Absorb that business instead of reporting "no results".
              if (wait.place) {
                const cand = placePageCandidate();
                // v2.6.5 (relevance gate): a single-match place page counts as
                // a card too — drop it the same way when it matches no keyword
                if (cand && !cardRelevant(cand, categories)) {
                  offTopic++;
                  G.ui.log('· ' + cat + ' — single match off-topic (does not match your keywords), discarded', 'dim');
                } else if (cand && !(settings.skipClosed && isClosed(cand))) {
                  cand.searchCategory = cat;
                  totalFound++;
                  // v2.6.2: a clear mid-run bumped the generation — this
                  // winding-down loop must not merge rows into the NEW (empty)
                  // map the clear installed, or wiped rows resurrect in memory
                  if (runIsCurrent() && cand.lat != null && cand.lng != null && inShape(cand.lat, cand.lng)) {
                    cand._extractedAt = U.nowISO();
                    G.mergeCandidate(G.state.results, cand);
                    runHadResults = true;
                    // v2.6.0: the per-category cap counts KEPT in-area rows
                    // (see the main branch below)
                    perCat.set(cat, (perCat.get(cat) || 0) + 1);
                  }
                  totalInArea = G.state.results.size;
                  // v2.6.2: stale-generation counter/UI updates are no-ops too
                  if (runIsCurrent()) {
                    G.ui.setStatTotals(totalFound - totalInArea, totalInArea);
                    G.state._totalFound = totalFound;
                  }
                  G.ui.log('· ' + cat + ' — ' + (cand.lat == null
                    ? 'single match has no verifiable location'
                    : inShape(cand.lat, cand.lng)
                      ? '1 kept in your area (single match)'
                      : 'single match outside your area'), 'dim');
                  await saveSnapshotIncremental(totalFound,
                    'Zone ' + (ci + 1) + '/' + cells.length + ' · ' + cat);
                }
              }
              // v2.1: an "empty" feed can actually be a CAPTCHA / rate-limit
              // / consent wall — detect it so the run stops loudly instead
              // of silently under-collecting
              if (G.detectBlockPage()) {
                blocked = true;
                G.ui.log('Google is showing a CAPTCHA / consent screen — extraction paused. Solve it in this tab, then run again.', 'err');
                break searchLoop;
              }
              if (wait.timeout) G.ui.log('· ' + cat + ' — timed out, skipped', 'dim');
              else G.ui.log('· ' + cat + ' — no results', 'dim');
            } else {
              prevFirstHref = wait.firstHref;
              const feed = wait.feed;

              // radius-scaled scroll budget + stop only when the feed has
              // CLEARLY and PERSISTENTLY left the drawn area. Google often
              // ranks far-away prominent results FIRST — quitting after a
              // couple of far pages lost local shops (coverage regression
              // seen live: 11 found where 29 exist). Require 3 consecutive
              // all-outside checks from page 3 on before giving up.
              // v2.1: cards WITHOUT coordinates no longer count as
              // "outside" evidence — a feed full of coordinate-less cards
              // used to trigger a premature stop and lose local shops.
              const maxPages = U.clamp(
                Math.ceil((cell.spanM || 1400) / 350) + 2, 4, 12);
              n = await G.map.scrollFeedFully(feed, G.cfg.FEED_MAX_ITEMS, null, {
                maxPages,
                wantMore: (page) => {
                  const t = inShapeCountOfFeed(feed);
                  if (t.located === 0) return 'go';        // no evidence — keep scrolling (cap protects)
                  // From page 3 on, only THREE consecutive all-outside pages
                  // stop the scroll. Returning 'stop' here ended it at two,
                  // which the v2.2 notes promised to fix.
                  return t.inShape === 0 ? 'stop-inshape' : 'go';
                }
              });
              if (G.state.abort) { stopped = true; break searchLoop; }

              // 1) collect every card of this search (relevance-gated).
              // v2.6.5: the off-topic padding cards Google mixes into sparse
              // feeds are dropped HERE, before they can consume the resolve-
              // coords budget, the per-category cap or the results map.
              const cands = [];
              let offTopicHere = 0;
              for (const anchor of G.map.feedItemAnchors(feed)) {
                const cand = G.parse.cardFromElement(anchor);
                if (!cand || !cand.name) continue;
                cand.searchCategory = cat;
                totalFound++;
                if (!cardRelevant(cand, categories)) { offTopicHere++; continue; }
                if (settings.skipClosed && isClosed(cand)) continue;
                cands.push(cand);
              }
              offTopic += offTopicHere;
              // (v2.6.0: the per-category cap used to be incremented with the
              // RAW candidate count here — BEFORE the shape/coordinate filter.
              // Google pads sparse feeds with far-away listings, so
              // out-of-area padding could exhaust MAX_PER_CATEGORY while zones
              // with real matches were still unsearched. The cap now counts
              // kept in-area rows only, after step 3 below.)

              // 2) cards without exact coordinates: fetch the real location
              // from the place page — never fabricate one
              const missing = cands.filter((c) => c.lat == null);
              if (missing.length) {
                try { await G.resolveCoords(cands, { max: 400 }); } catch (e) { /* keep going */ }
              }
              if (G.state.abort) { stopped = true; break searchLoop; }

              // 3) strict filter: keep ONLY businesses with a verified real
              // position inside the drawn shape
              let inArea = 0, skipped = 0;
              for (const cand of cands) {
                if (cand.lat == null || cand.lng == null || !inShape(cand.lat, cand.lng)) {
                  if (cand.lat == null) skipped++;
                  continue;
                }
                inArea++;
                cand._extractedAt = U.nowISO();
                // v2.6.2: never merge into the map a mid-run clear installed
                // (see the single-match branch above)
                if (runIsCurrent()) G.mergeCandidate(G.state.results, cand);
              }
              totalInArea = G.state.results.size;
              noLocationSkipped += skipped;
              // v2.6.0: cap counts KEPT rows, not raw candidates
              perCat.set(cat, (perCat.get(cat) || 0) + inArea);
              if (inArea > 0) runHadResults = true;   // data-loss guard latch
              G.ui.log('· ' + cat + ' — ' + inArea + ' kept in your area' +
                ((n - inArea) > 0 ? ' · ' + (n - inArea) + ' outside discarded' : '') +
                (offTopicHere ? ' · ' + offTopicHere + ' off-topic discarded' : '') +
                (skipped ? ' · ' + skipped + ' unverifiable' : ''));
              // v2.6.2: stale-generation counter/UI updates are no-ops
              if (runIsCurrent()) {
                G.ui.setStatTotals(totalFound - totalInArea, totalInArea);
                G.state._totalFound = totalFound;
              }
              // incremental save so a refresh/stop keeps everything found so far
              await saveSnapshotIncremental(totalFound,
                'Zone ' + (ci + 1) + '/' + cells.length + ' · ' + cat);
            }
          } catch (err) {
            G.ui.log('· ' + cat + ' — error: ' + (err && err.message || err), 'err');
          }
          doneSearches++;
          G.ui.setProgress((doneSearches / totalSearches) * 100,
            'Zone ' + (ci + 1) + '/' + cells.length + ' · done: ' + doneSearches + '/' + totalSearches);
        }
      }

      let list = resultsList();
      // v2.6.0 (Stop honoured past the loop): the loop-local `stopped` flag was
      // the only stop signal after the search loop — a Stop click during the
      // deep scan / closed-status check / finalize was ignored, so a stopped
      // run could still print "Extraction finished", write runState 'done' and
      // even launch the auto email crawl. `stoppedNow` re-reads the live flag.
      const stoppedNow = stopped || G.state.abort;
      // v2.4.3: Google pads sparse-category feeds with other business types
      // (the Ludhiana fast-scan export labeled opticians "dermatologist",
      // ISPs "appliance repair service", petrol pumps "gas station"…). The
      // keyword that matches each row's OWN category moves to the front of
      // Matched Searches; the search that surfaced the row stays recorded.
      if (list.length) {
        const beforeMs = list.map((r) => (r.matchedQueries || []).join('; '));
        G.promoteRelevantQueries(list, categories);
        const relabeled = list.filter((r, i) =>
          (r.matchedQueries || []).join('; ') !== beforeMs[i]).length;
        if (relabeled) {
          G.ui.log('Matched Searches: ' + relabeled + ' row(s) relabeled with the category keyword that matches their business type (Google mixes other business types into sparse searches).', 'dim');
        }
      }
      if (settings.deepScan && list.length && !stoppedNow) {
        await deepScan(list);
      }

      // v2.4.2: fold Google's duplicate listings into one row (same place
      // feature id, or same WhatsApp-ready phone + same name) and clear any
      // foreign feature id that reached a row through a cluster href —
      // BEFORE the final shape/status passes build the export.
      list = resultsList();
      if (list.length) {
        const cons = G.consolidateDuplicates(G.state.results, { cc: settings.cc });
        if (cons.merged) {
          G.ui.log('Merged ' + cons.merged + ' duplicate listing(s) Google keeps as separate rows (same phone / same place feature).', 'dim');
        }
        if (cons.cleared) {
          G.ui.log('Cleared ' + cons.cleared + ' foreign Place ID(s) that belonged to another business.', 'warn');
        }
      }

      // Final safety pass: after merging from many searches, re-check every
      // entry against the shape. Only businesses with a real position inside
      // the drawn area may appear in the results/CSV.
      list = resultsList();
      const before = list.length;
      for (const r of list) {
        if (r.lat == null || r.lng == null || !inShape(r.lat, r.lng)) {
          if (r.lat == null) noLocationSkipped++;
          G.state.results.delete(G.resultKey(r));
        }
      }
      const dropped = before - resultsList().length;
      if (dropped > 0) G.ui.log('Final check: removed ' + dropped + ' entr' +
        (dropped === 1 ? 'y' : 'ies') + ' outside your shape.', 'dim');

      // "Skip closed businesses" must hold even when Google hides the closed
      // label on the feed card — the definitive status only exists on the
      // place page. Open every still-unverified business once (same real-DOM
      // mechanism as the deep scan); rows Google marks closed are dropped
      // right after, rows confirmed live are flagged so the next run skips
      // them. (v2.3.1: 9 temporarily-closed shops landed in the user's CSV
      // with the box ticked — all because their cards carried no status.)
      list = resultsList();
      if (settings.skipClosed && list.length && !stoppedNow) {
        await verifyClosedStatuses(list);
      }

      // Closed rows can appear after the shape pass (deep-scan place pages
      // reveal the status) — skip both permanent and temporary when asked.
      if (settings.skipClosed) {
        const closed = dropClosedRows();
        if (closed) G.ui.log('Removed ' + closed + ' business(es) Google marks as closed.', 'dim');
      }
      // Listings whose registered address belongs to another district (Google
      // duplicate/spam pins) are not leads from this area.
      const foreign = dropForeignDistrictRows();
      if (foreign.dropped) {
        G.ui.log('Removed ' + foreign.dropped + ' listing(s) whose address PIN is outside the area (' +
          foreign.district + 'xxx) — Google lists another city on them.', 'warn');
      }

      if (noLocationSkipped > 0) {
        G.ui.log(noLocationSkipped + ' business card(s) had no verifiable location and were NOT included (no fake data).', 'dim');
      }
      // v2.6.5 (relevance gate): run-level summary of the dropped padding
      if (offTopic > 0) {
        G.ui.log(offTopic + ' off-topic card(s) Google mixed into the feeds were NOT kept — they matched none of your keywords by name or category.', 'dim');
      }
      if (cappedOut) {
        G.ui.log('Result cap reached (' + MAX_RESULTS + ' businesses) — the run stopped early and later categories/zones were not searched. Narrow the shape or category list for full coverage.', 'warn');
      }
      if (stoppedNow && !clearedActiveRun) G.ui.log('Stopped by user.', 'ok');
      const finalCount = resultsList().length;
      // v2.6.0: "Extraction finished" is only claimed when the run really
      // finished — a stopped run already said "Stopped by user." above
      if (!stoppedNow && !blocked) {
        if (finalCount === 0) {
          G.ui.log('Extraction finished — 0 businesses inside your area. That is the real result: nothing inside the shape matched these categories. Try a bigger shape or more categories.', 'ok');
        } else {
          G.ui.log('Extraction finished — ' + finalCount + ' businesses inside your area.', 'ok');
        }
      }
    } catch (err) {
      G.ui.log('Fatal error: ' + (err && err.message || err), 'err');
      console.error('[Map Lasso]', err);
    } finally {
      G.state.running = false;
      G.state.extractionActive = false;
      // v2.6.0: pass the REAL stop state (loop flag OR the live abort flag) —
      // finalizeRun must never mislabel a stopped run as 'done' nor auto-run
      // the email crawl after the user pressed Stop
      await finalizeRun(initialUrl, stopped || G.state.abort, settings);
    }
  }

  /* ------------------------- deep scan (detail) ----------------------- */
  // Read one business's detail panel. Searches its exact name; Google may
  // either open a results feed (click the matching card) or navigate
  // straight to the place page — both are handled.
  async function deepScanOne(r) {
    if (G.state.abort) return false;
    const prePath = location.pathname;
    await G.map.setQuery('"' + r.name + '"');
    if (G.state.abort) return false;
    G.map.submitSearch();

    // Wait for the SPA to actually navigate away from the previous search —
    // the old results feed stays visible during the transition and reading
    // it would attribute the wrong business's data to this one.
    let feed = null, onPlace = false, urlChangedAt = 0;
    let t0 = Date.now();
    while (Date.now() - t0 < 12000) {
      await U.sleep(300);
      if (G.state.abort) return false;
      if (!urlChangedAt && location.pathname !== prePath) urlChangedAt = Date.now();
      if (urlChangedAt) {
        if (/\/maps\/place\//.test(location.pathname)) { onPlace = true; break; }
        if (Date.now() - urlChangedAt > 800) {
          const f = G.map.getFeed();
          if (f && G.map.feedItemAnchors(f).length) { feed = f; break; }
        }
      }
    }
    if (!feed && !onPlace) return false;

    // How the place we are about to read was matched to this record:
    //   'id'     — the record's own place id appeared in the card href —
    //              the same business by definition, no further checks;
    //   'coords' | 'name' | 'first' — softer matches that MUST be confirmed
    //              by the opened page's own name below.
    // A direct navigation to a place page (single match for the quoted name
    // search) counts as a name match: Google resolved the query to a place,
    // and the page slug must still look like the business name.
    let matchedBy = onPlace ? 'name' : 'first';

    if (!onPlace) {
      // find the matching card: by placeId, else by coords, else by name,
      // else first — every weaker match demands page-name confirmation below
      const anchors = G.map.feedItemAnchors(feed);
      let target = null;
      if (r.placeId) {
        for (const a of anchors) {
          if ((a.getAttribute('href') || '').indexOf(r.placeId) !== -1) { target = a; matchedBy = 'id'; break; }
        }
      }
      if (!target) {
        for (const a of anchors) {
          const p = G.parse.placeHref(a.getAttribute('href'));
          if (p && r.lat != null && Math.abs(p.lat - r.lat) < 0.002 &&
            Math.abs(p.lng - r.lng) < 0.002) { target = a; matchedBy = 'coords'; break; }
        }
      }
      if (!target) {
        // v2.4.2: name match on the card's aria-label before the blind
        // first-card fallback — the first card of a name search is not
        // always the business ("Banger accessories jagroan" deep-scanned
        // the "Banger accessories" card and exported its Place ID).
        for (const a of anchors) {
          const label = G.normalizeName(a.getAttribute('aria-label') || '');
          if (label && G.nameSimilar(r.name, label)) { target = a; matchedBy = 'name'; break; }
        }
      }
      if (!target && anchors.length) target = anchors[0];
      if (!target) return false;
      target.click();
      // wait for the detail panel to open
      let ready = false;
      t0 = Date.now();
      while (Date.now() - t0 < 7000) {
        await U.sleep(300);
        if (document.querySelector('[data-item-id="address"], button[data-item-id^="phone"], a[data-item-id="authority"]')) { ready = true; break; }
        if (/\/maps\/place\//.test(location.pathname)) { ready = true; break; }
      }
      if (!ready) return false;
    }

    await U.sleep(500); // let the panel settle

    // v2.4.2: verify the opened place page really is THIS business by name
    // similarity (normalized equality / token containment / ≥60% shared
    // tokens) on BOTH the URL slug and the page h1. The old 12-character
    // prefix check passed "Banger accessories" for "Banger accessories
    // jagroan" — same first 12 chars — and poisoned the Place ID column.
    let pageVerified = false;
    try {
      const path = G.u.safeDecode(location.pathname).replace(/\+/g, ' ');
      const pathName = path.replace(/^\/maps\/place\//, '').replace(/\/.*$/, '');
      const h1 = document.querySelector('h1');
      const h1t = h1 ? G.u.strip(h1.textContent) : '';
      pageVerified = !!(pathName && G.nameSimilar(r.name, pathName)) ||
        !!(h1t && G.nameSimilar(r.name, h1t));
    } catch (e) { /* ignore */ }
    // A card matched by the record's OWN place id is the same business by
    // definition. Every softer match must be confirmed by the page's own
    // name: several listings can share one area-anchor coordinate pair
    // (coords match), the top result of a name search can be a different
    // business (name / first-card match), and the opened panel would then
    // overwrite this row's phone / website / address with THEIR data.
    if (matchedBy !== 'id' && !pageVerified) return false;

    // v2.4.0: the canonical feature id of THIS place page. Feed cards
    // rendered from a dense-area cluster can carry a shared cluster id in
    // their href (4 Jagraon rows exported placeId 0x39109d9aaaaaaacf:…, 2
    // rows 0x3a27af07389cb377:… — ids that belong to no single listing).
    // The page's own URL carries the true !1s0x…:0x… pair; remember it for
    // the exported Place ID column WITHOUT re-keying the results map (the
    // CRM is keyed by the original id — re-keying would orphan statuses).
    try {
      if (/\/maps\/place\//.test(location.pathname)) {
        const m = location.href.match(/!1s(0x[0-9a-f]+:0x[0-9a-f]+)/i);
        if (m && m[1] && m[1].toLowerCase() !== String(r.placeId || '').toLowerCase()) {
          // v2.4.2 guard: never adopt an id that ALREADY belongs to another
          // record. Google's cluster hrefs / listing consolidation can serve
          // this business's page under another listing's feature id
          // ("Amol Jass Telecom" opened with Snakkers' feature id) —
          // adopting it exported one business's id into another business's
          // Place ID cell. The foreign id is skipped here; if it really is
          // a duplicate of that other record, consolidateDuplicates() folds
          // the rows together by the same-phone rule instead.
          let owned = false;
          const cid = m[1].toLowerCase();
          for (const o of G.state.results.values()) {
            if (o !== r && String(o.placeId || '').toLowerCase() === cid) { owned = true; break; }
          }
          if (!owned) r.placeIdCanonical = m[1];
        }
      }
    } catch (e) { /* ignore */ }

    const d = G.parse.readDetailPanel();
    if (d) {
      // The panel WAS read, so closedStatus() ran against the real place
      // page. An empty d.status here means the page shows no closed label —
      // the business is verified LIVE and the "skip closed" verify pass
      // must not re-open it.
      r._statusVerified = true;
      if (d.status) {
        r.status = d.status;          // closed only on the place page
        r._extractedAt = U.nowISO();
      }
    }
    if (!d || (!d.phone && !d.website && !d.address)) return false;
    // place panel values are authoritative
    if (d.phone) r.phone = d.phone;
    if (d.website) r.website = d.website;
    if (d.address) r.address = d.address;
    if (d.plusCode) r.plusCode = d.plusCode;
    r._extractedAt = U.nowISO();
    return true;
  }

  async function deepScan(list) {
    // rows are scanned MOST-INCOMPLETE-FIRST instead of list order — the
    // businesses missing a phone (the primary WhatsApp field) get the deep
    // scan first. (v2.3: the limit is fixed at DEEP_SCAN_DEFAULT — the
    // configurable input was removed from the panel.)
    const limit = G.cfg.DEEP_SCAN_DEFAULT;
    const need = list.filter((r) => (!r.phone || !r.website || !r.address))
      .sort((a, b) => (((!b.phone) ? 2 : 0) + ((!b.website) ? 1 : 0)) -
                       (((!a.phone) ? 2 : 0) + ((!a.website) ? 1 : 0)) ||
        ((b.reviews || 0) - (a.reviews || 0)));
    const n = Math.min(need.length, limit);
    if (need.length > limit) {
      G.ui.log('Deep scan limited to ' + limit + ' businesses (most incomplete first — those missing a phone go first).', 'dim');
    }
    if (!n) return;
    G.ui.log('Deep scan: opening ' + n + ' businesses for missing phone / website…');
    let filled = 0;
    let aborted = false;
    for (let i = 0; i < n; i++) {
      if (G.state.abort) { aborted = true; break; }
      const r = need[i];
      G.ui.setProgress((i / n) * 100, 'Deep scan ' + (i + 1) + '/' + n + ' · ' + r.name);
      // v2.6.0: heartbeat EVERY iteration — a long deep-scan pass used to go
      // silent for minutes, letting the popup/boot freshness check mark a
      // still-working run as stale/interrupted
      sendHeartbeat('Deep scan ' + (i + 1) + '/' + n + ' · ' + r.name);
      try {
        if (await deepScanOne(r)) {
          filled++;
          lastSnapshotAt = 0;
          // v2.6.0: no 'running'-state write once Stop was pressed — the old
          // unconditional write could overwrite the Stop click's own terminal
          // marker before finalizeRun got a chance to run
          if (!G.state.abort && snapshotIsWritable()) {
            G.store.set('gml_lastRun', snapshotWithMeta({
              totalFound: G.state._totalFound || 0, runState: 'running'
            }));
          }
        }
      } catch (e) {
        // ignore and continue with next business
      }
    }
    // v2.5.1: an aborted deep scan no longer reports "done/complete"
    // v2.6.0: re-check the live flag — an abort DURING the last row must not
    // read as "done" (it was only checked at the top of each iteration)
    if (aborted || G.state.abort) aborted = true;
    if (aborted) {
      G.ui.log('Deep scan stopped early — enriched ' + filled + '/' + n + ' businesses.', 'warn');
      G.ui.setProgress(100, 'Deep scan stopped');
    } else {
      G.ui.log('Deep scan done — enriched ' + filled + '/' + n + ' businesses.');
      G.ui.setProgress(100, 'Deep scan complete');
    }
    // v2.6.0: an aborted pass writes NOTHING — finalizeRun owns the terminal
    // state; the old unconditional save here hardcoded runState:'running'
    // even after the user had pressed Stop
    if (!aborted && snapshotIsWritable()) {
      G.store.set('gml_lastRun', snapshotWithMeta({
        totalFound: G.state._totalFound || 0, runState: 'running'
      }));
    }
  }

  /* Status verification for "Skip closed businesses" (v2.3.1).
   * Feed cards often do NOT carry the closed label — a temporarily closed
   * shop whose card shows no status used to pass every filter and land in
   * the CSV with the box ticked. The definitive status only exists on the
   * place page, so open each still-unverified business (real DOM, same
   * mechanism as the deep scan) and let deepScanOne read the closed label.
   * Rows confirmed live get _statusVerified and are never re-opened.
   * Capped at G.cfg.STATUS_VERIFY_MAX rows, most-reviewed first. */
  async function verifyClosedStatuses(list) {
    const need = list.filter((r) => !isClosed(r) && !r._statusVerified)
      .sort((a, b) => (b.reviews || 0) - (a.reviews || 0));
    if (!need.length) return;
    const n = Math.min(need.length, G.cfg.STATUS_VERIFY_MAX);
    if (need.length > n) {
      G.ui.log('Closed-status check limited to ' + n + ' businesses (most reviewed first).', 'dim');
    }
    G.ui.log('Checking open/closed status on ' + n + ' place page(s) — this adds a few minutes, but makes the closed filter reliable.');
    let opened = 0;
    let aborted = false;
    for (let i = 0; i < n; i++) {
      if (G.state.abort) { aborted = true; break; }
      const r = need[i];
      G.ui.setProgress((i / n) * 100, 'Status check ' + (i + 1) + '/' + n + ' · ' + r.name);
      // v2.6.0: heartbeat every iteration (same reason as the deep scan)
      sendHeartbeat('Status check ' + (i + 1) + '/' + n + ' · ' + r.name);
      try {
        if (await deepScanOne(r)) opened++;
        // incremental save so a refresh keeps the verified/enriched rows
        lastSnapshotAt = 0;
        // v2.6.0: skip the 'running'-state write once Stop was pressed
        if (!G.state.abort && snapshotIsWritable()) {
          G.store.set('gml_lastRun', snapshotWithMeta({
            totalFound: G.state._totalFound || 0, runState: 'running'
          }));
        }
      } catch (e) { /* keep going with the next business */ }
    }
    // v2.5.1: an aborted status check no longer reports "done"
    // v2.6.0: an abort during the LAST row must not read as "done"
    if (aborted || G.state.abort) aborted = true;
    if (aborted) {
      G.ui.log('Status check stopped early — opened ' + opened + '/' + n + ' place pages.', 'warn');
    } else {
      G.ui.log('Status check done — opened ' + opened + '/' + n + ' place pages.');
    }
  }

  /* ------------------------------ finish ------------------------------- */
  function snapshot() {
    const list = resultsList();
    // v2.5.1: the persisted rows are the FULL in-memory dataset (quality-
    // flagged rows included), not just the visible ones. The old
    // resultsList()-based snapshot silently dropped _skipClosed /
    // _foreignDistrict rows on every save, so toggling "skip closed" off
    // could not recover rows after a save and foreign-district rows vanished
    // from storage entirely. Flags are persisted with their rows;
    // resultsList() re-hides them per the CURRENT settings after a restore.
    // `count` stays the visible-row count — it feeds the panel/stat totals.
    const rows = [];
    for (const r of G.state.results.values()) {
      const o = {};
      // v2.1: crmStatus / notes / firstSeen are IN the snapshot now, so a
      // restored lead keeps its status and notes even if the CRM record
      // was pruned from the 12k-record lead database
      for (const k of ['name', 'category', 'categoryFallback', 'types', 'rating', 'reviews', 'price',
        'status', 'address', 'phone', 'website', 'lat', 'lng', 'url', 'matchedQueries',
        'placeId', 'placeIdCanonical', 'plusCode', 'hours', 'email', 'emailStatus', 'emails',
        'facebook', 'instagram', 'linkedin', 'twitter', 'youtube', '_extractedAt', '_emailAt',
        'isNew', 'crmStatus', 'notes', 'firstSeen']) {
        if (r[k] !== null && r[k] !== undefined && r[k] !== '') o[k] = r[k];
      }
      if (r._skipClosed) o._skipClosed = true;
      if (r._foreignDistrict) o._foreignDistrict = true;
      if (r._statusVerified) o._statusVerified = true;
      rows.push(o);
    }
    return {
      ts: U.nowISO(),
      schema: 2,
      shape: G.state.shape,
      count: list.length,
      // v2.4.3: the run's keyword list — lets a restored snapshot re-apply
      // the Matched Searches ranking without re-running anything
      runCategories: (G.state.runCategories && G.state.runCategories.length)
        ? G.state.runCategories.slice() : null,
      results: rows
    };
  }

  // restore the map view the user had before extraction
  async function restoreMapView(initialUrl) {
    const cur = location.href;
    if (initialUrl && cur !== initialUrl && !window.__GML_TEST_MODE) {
      await G.store.set('gml_showResults', true);
      G.ui.log('Restoring your map view…');
      await U.sleep(600);
      location.href = initialUrl;
    }
  }

  async function finalizeRun(initialUrl, stopped, settings) {
    // v2.6.1 (clear-during-run): the user cleared the results WHILE this run
    // was active. The clear already wiped rows + storage and recorded the
    // terminal state — finalize must only release the latch/UI now. The old
    // path still synced the CRM with 0 rows, wrote an EMPTY 'stopped'
    // snapshot over the clear (re-labelling storage after the fact) and
    // painted misleading "Stopped — partial results kept" progress.
    if (clearedActiveRun) {
      clearedActiveRun = false;
      runFinalState = 'done';
      G.state.running = false;
      G.keepAlive && G.keepAlive.stop();
      sendHeartbeat('Results cleared');
      // v2.6.2: the winding-down loop may still have touched state after the
      // clear (counter/UI updates are now generation-guarded, but the clear
      // must OWN the terminal memory state regardless) — re-wipe and repaint
      // so in-memory rows/counters can never outlive the cleared storage.
      G.state.results = new Map();
      G.state._totalFound = 0;
      G.ui.setStatTotals(0, 0);
      G.ui.showResults([]);
      G.ui.setRunning(false);
      G.ui.setProgress(100, 'Results cleared');
      await restoreMapView(initialUrl);
      return;
    }
    runFinalState = stopped ? 'stopped' : 'done';
    // v2.4.4: the run is over — release the audible-tab keepalive and tell
    // the service worker (the popup then stops advertising a live run)
    G.keepAlive && G.keepAlive.stop();
    sendHeartbeat(stopped ? 'Stopped by user' : 'Done');
    // v2.5.1 hardening: if the run died BEFORE the previous-snapshot read
    // completed (a fatal error between Start and that read), read it NOW —
    // nothing was written to gml_lastRun while runInitDone was false, so
    // what is on disk IS the previous run's snapshot and the 0-result guard
    // below still protects it instead of overwriting it with 0 rows.
    if (!runInitDone) {
      try {
        const snapNow = await G.store.get('gml_lastRun', null);
        if (!runHadResults && !previousSnap) previousSnap = snapNow;
      } catch (e) { /* storage unavailable — nothing more we can do */ }
      runInitDone = true;
    }
    // v2.1 data-loss guard: a run with NO results must not overwrite the
    // previous run's snapshot (a crash / empty run used to destroy the last
    // good data). previousSnap is what was on disk before this run started.
    // v2.5.0 (bug fix): the guard used to keep the previous snapshot on DISK
    // only — the in-memory list stayed empty, so the panel, counters and
    // export buttons showed 0 rows until a reload. The preserved rows are now
    // RESTORED into the live panel so the UI always matches what is on disk.
    if (!runHadResults && previousSnap && previousSnap.results && previousSnap.results.length) {
      await restoreLastRun(previousSnap);
      // v2.6.1: a "Clear results" clicked while the restore above was awaiting
      // must win — the clear already wiped rows + storage; restoring the
      // previous-run state over it (or re-labelling gml_runState here) would
      // repaint the wipe. Bail with the clear's own terminal UI instead.
      // v2.6.2: the restore's in-memory changes are also undone — the map it
      // re-filled and the counters it set are wiped back to the cleared state
      // so nothing the user cleared survives in memory/export.
      if (!runIsCurrent()) {
        clearRunId();
        G.state.results = new Map();
        G.state._totalFound = 0;
        G.ui.setStatTotals(0, 0);
        G.ui.showResults([]);
        G.ui.setRunning(false);
        G.ui.setProgress(100, 'Results cleared');
        await restoreMapView(initialUrl);
        return;
      }
      // the in-memory dataset is the previous run's own rows again — later
      // incremental saves (email enrichment) may safely persist them
      if (G.state.results.size) runHadResults = true;
      G.state._totalFound = (typeof previousSnap.totalFound === 'number')
        ? previousSnap.totalFound : G.state.results.size;
      // v2.6.0 (bug fix): the preserved-run marker now records THIS run's
      // TERMINAL state. The old write copied previousSnap.runState, so a
      // preserved snapshot whose own runState was 'running'/'interrupted'
      // kept advertising an active/interrupted run on disk after this run
      // had already ended (popup/boot showed a stale running state).
      // The old state is kept only as metadata.
      await G.store.set('gml_runState', {
        state: runFinalState,        // 'stopped' | 'done' — always terminal
        at: Date.now(),
        previousState: (typeof previousSnap.runState === 'string' && previousSnap.runState)
          ? previousSnap.runState : null
      });
      clearRunId();
      G.ui.setRunning(false);
      G.ui.setProgress(100, stopped ? 'Stopped — previous results kept' : 'Previous results kept');
      G.ui.log('This run found 0 businesses — the previous results (' +
        previousSnap.results.length + ' rows) are back in the panel. Use “Clear results” if you want them gone.', 'ok');
      await restoreMapView(initialUrl);
      return;
    }
    // UI first, then ONE authoritative snapshot write AFTER the CRM sync.
    G.ui.setRunning(false);
    G.ui.setProgress(100, stopped ? 'Stopped — partial results kept' : 'Done');

    // Lead CRM: remember every extracted business; flag new ones.
    // v2.6.0 (write ordering): the CRM sync stamps isNew / crmStatus / notes /
    // firstSeen onto the rows. The old order wrote gml_lastRun FIRST, synced
    // the CRM and wrote again — a refresh/crash between the two writes
    // persisted the PRE-sync snapshot and lost this run's "New" flags.
    // The snapshot is now built and written ONCE, after the sync.
    try {
      if (G.crm) {
        const crmRes = await G.crm.sync(resultsList());
        if (crmRes.newCount > 0 && crmRes.total > 0) {
          G.ui.log('Lead tracker: ' + crmRes.newCount + ' of ' + crmRes.total +
            ' are NEW leads (first time seen). Use the “New” filter to see only them.', 'ok');
        }
      }
    } catch (e) { /* CRM is best-effort */ }

    // v2.6.1: the run latch is released BEFORE this finalizer runs (see
    // runExtraction's finally), so a "Clear results" clicked while the CRM
    // sync above was awaiting would not set clearedActiveRun — it would wipe
    // rows + storage while this finalizer is mid-flight. The generation check
    // makes the snapshot/runState writes below no-ops after such a clear: the
    // clear's own writes stay the single terminal record.
    if (runIsCurrent()) {
      const snap = snapshotWithMeta({
        totalFound: G.state._totalFound || 0,
        runState: stopped ? 'stopped' : 'done'
      });
      await G.store.set('gml_lastRun', snap);
      await G.store.set('gml_runState', { state: stopped ? 'stopped' : 'done', at: Date.now() });
      const total = snap.totalFound != null ? snap.totalFound : snap.count;
      G.ui.setStatTotals(Math.max(0, total - snap.count), snap.count);
    }
    clearRunId();

    G.ui.showResults(resultsList());

    // Optional: email + social finder on all websites found.
    // v2.6.0: `stopped` is the run's REAL stop state now (see runExtraction),
    // so a user Stop is honoured here — the crawl no longer starts after one.
    if (settings && settings.autoEmails && !stopped && resultsList().length) {
      await U.sleep(600);
      await G.emails.run(resultsList());
    }

    await restoreMapView(initialUrl);
  }

  /* ------------------------------- init -------------------------------- */
  function wireUI() {
    G.ui.el.btnStart.addEventListener('click', () => runExtraction());
    G.ui.el.btnStop.addEventListener('click', () => {
      G.state.abort = true;
      G.state.abortEmails = true;
      G.ui.log('Stopping…', 'warn');
      // save immediately so an instant refresh after Stop cannot race the save.
      // v2.5.0: the write happens ONLY when it cannot mislabel storage:
      //  - run init (previous-snapshot read) still pending -> write nothing,
      //    finalizeRun records the end state;
      //  - previous snapshot protected (this run has 0 results) -> keep the
      //    PRESERVED snapshot's run state instead of a bare 'stopped' that
      //    describes a lastRun the storage does not hold.
      // v2.6.0: the storage writes also require a LIVE run. The Stop button
      // is still visible while a standalone email crawl runs (no extraction
      // in flight) — relabelling a finished run's snapshot as 'stopped'
      // there was wrong; aborting the crawl is all that is needed.
      // v2.6.3 (audit): the crawl HOLDS the same UI latch, so the old
      // `!G.state.running` check never fired for it — G.ui.setRunning(true)
      // (02-ui.js) sets G.state.running, the guard fell through to the
      // snapshot branch and gml_lastRun/gml_runState were relabelled
      // 'stopped' over a run that actually finished normally. Branch on the
      // crawl's OWN latch first: a crawl is running and no extraction loop
      // is unwinding -> abort it and write NOTHING (the crawl's finally
      // releases the latch and sends the honest final heartbeat).
      lastSnapshotAt = 0;
      if (G.emails && G.emails.running && !G.state.extractionActive) {
        // standalone email crawl: stop via abortEmails only — the last
        // completed extraction's storage stays exactly as it was
      } else if (!G.state.running) {
        // no extraction to finalize — the crawl stops via abortEmails
      } else if (!runInitDone) {
        // too early — nothing on disk may be relabelled yet
      } else if (snapshotIsWritable()) {
        G.store.set('gml_lastRun', snapshotWithMeta({
          totalFound: G.state._totalFound || 0, runState: 'stopped'
        }));
        G.store.set('gml_runState', { state: 'stopped', at: Date.now() });
      } else {
        G.store.set('gml_runState', {
          state: (typeof (previousSnap && previousSnap.runState) === 'string' &&
            previousSnap.runState) || 'done',
          at: Date.now()
        });
      }
      clearRunId();
      sendHeartbeat('Stopping…');
    });
    G.ui.el.btnCsv.addEventListener('click', exportCSV);
    G.ui.el.btnXlsx.addEventListener('click', exportXLSX);
    G.ui.el.btnEmails.addEventListener('click', () => G.emails.run(resultsList()));
  }

  async function restoreLastRun(snap) {
    if (!snap || !snap.results) return;
    // v2.6.2 (boot restore race): the boot path reads gml_lastRun ASYNCHRONOUSLY
    // and used to repaint unconditionally — a run started before the read
    // resolved (reload + quick Start) had its fresh dataset wiped by the late
    // restore. Never restore over a LIVE run (or a stale generation: a clear
    // bumped runToken, and the previous snapshot must not come back).
    if (G.state.running || !runIsCurrent()) return;
    G.state.results = new Map();
    for (const r of snap.results) {
      r.matchedQueries = r.matchedQueries || [];
      G.state.results.set(G.resultKey(r), r);
    }
    // v2.4.3: re-apply the Matched Searches ranking for snapshots saved by
    // older builds (their keyword list came back with the snapshot)
    if (snap.runCategories && snap.runCategories.length) {
      G.state.runCategories = snap.runCategories.slice();
      const promoted = G.promoteRelevantQueries(Array.from(G.state.results.values()),
        snap.runCategories);
      if (promoted) {
        G.ui.log('Matched Searches: ' + promoted + ' restored row(s) relabeled with the keyword matching their business type.', 'dim');
      }
    }
    // "New lead" flags are a property of the RUN that found them — a page
    // refresh must not erase them. Remember which leads were new in the
    // snapshot and re-apply after the CRM sync.
    const snapNew = new Set();
    for (const r of snap.results) if (r.isNew) snapNew.add(G.resultKey(r));
    const snapRowCount = snap.results.length;
    if (snap.shape && !G.state.shape) {
      G.state.shape = snap.shape;
      G.ui.undoStack.push(snap.shape);
      // keep new shape ids above the restored one (ids used to collide after
      // a restore — restored id 1 vs freshly drawn id 1)
      if (snap.shape.id) G.ui.shapeCounter = Math.max(G.ui.shapeCounter, snap.shape.id);
      G.ui.updateShapeStatus();
      // v2.5.1: finish the steps setShape()/undo()/clearShape() all do — the
      // restore only ran updateShapeStatus(), so the ETA line and the debug
      // mirror stayed stale and the overlay could keep its old render until
      // the user redrew. (render()'s own 400 ms watcher catches the new
      // shape id; the explicit requestRender() makes it immediate.)
      G.ui.updateEstimate();
      G.ui.overlay.requestRender();
      G.ui.syncDebug();
    }
    // Safety: re-check every restored business against the restored shape.
    // Drops rows saved by older versions that fabricated coordinates
    // (viewport fallback) and anything that is genuinely outside the shape.
    const dropped = refilterResultsAgainstShape();
    if (dropped > 0) {
      G.ui.log('Dropped ' + dropped + ' restored row' + (dropped === 1 ? '' : 's') +
        ' that lie outside your area (no fake data kept).', 'warn');
    }
    // v2.4.2: consolidate duplicates + clear foreign Place IDs from older
    // builds' snapshots too, so restored results export clean.
    const cons = G.consolidateDuplicates(G.state.results,
      { cc: G.ui.getSettings().cc });
    if (cons.merged) {
      G.ui.log('Merged ' + cons.merged + ' duplicate listing(s) from the restored results (same phone / same place feature).', 'dim');
    }
    if (cons.cleared) {
      G.ui.log('Cleared ' + cons.cleared + ' foreign Place ID(s) from the restored results.', 'warn');
    }
    // A snapshot written before the "skip closed" / address sanity passes
    // must not bring closed or foreign-address rows back into the CSV.
    if (G.ui.getSettings().skipClosed) dropClosedRows();
    const foreign = dropForeignDistrictRows();
    if (foreign.dropped) {
      G.ui.log('Dropped ' + foreign.dropped + ' restored row(s) whose address PIN is outside the area (' +
        foreign.district + 'xxx).', 'warn');
    }
    let list = resultsList();
    // attach CRM status/notes WITHOUT re-running sync(): sync() refreshes every
    // lastSeen and rewrites the whole lead DB on every page load, which
    // scrambles the "oldest first" eviction order. applyTo() is read-only.
    try { if (G.crm) { await G.crm.load(); G.crm.applyTo(list); } } catch (e) { /* best-effort */ }
    // v2.6.2: re-check after the awaits — a run may have STARTED while the
    // CRM load was in flight; its dataset must not be painted over.
    if (G.state.running || !runIsCurrent()) return;
    for (const r of list) {
      if (snapNew.has(G.resultKey(r))) r.isNew = true;   // keep the run's flags
    }
    if (list.length) {
      G.ui.showResults(list);
      const tf = snap.totalFound != null ? snap.totalFound : list.length;
      G.ui.setStatTotals(Math.max(0, tf - list.length), list.length);
      // v2.5.0: keep the run counter in sync too — a later heartbeat/snapshot
      // must not report a stale totalFound from before the restore
      G.state._totalFound = tf;
    } else {
      // v2.5.1: EVERY restored row was filtered out (outside the restored
      // shape / quality-flagged) — the saved snapshot's stale counters must
      // not survive into later heartbeats/saves.
      G.state._totalFound = 0;
      G.ui.setStatTotals(0, 0);
    }
    const d = snap.ts ? new Date(snap.ts) : null;
    const when = d ? d.toLocaleString() : 'earlier';
    const kept = list.length;
    let note;
    if (snap.runState === 'interrupted' || snap.runState === 'running') {
      note = 'Last run was interrupted at ' + when + ' — ' + kept + ' kept';
    } else {
      note = 'Last run: ' + kept + ' leads (' + when + ')';
    }
    G.ui.setLastRunNote(note);
    if (kept > 0) {
      G.ui.log('Restored last run: ' + kept + ' businesses inside your area — export buttons are ready.', 'ok');
    } else if (snapRowCount) {
      G.ui.log('Last run (' + when + ') had ' + snapRowCount + ' rows, but none of them are inside the restored area.', 'warn');
    }
  }

  function init() {
    if (G.state.initialized) return;
    G.state.initialized = true;

    // expose the shared API used by the panel + email finder
    // (v2.5.1: the unused filterList exposure removed — the internal helper
    // stays for prepareExport; nothing ever called G.main.filterList)
    G.main = {
      resultsList: resultsList,
      exportCSV: exportCSV,
      exportXLSX: exportXLSX,
      saveIncremental: saveIncrementalNow,
      sendHeartbeat: sendHeartbeat,
      clearResults: clearResults
    };

    // v2.1: "Clear results" — wipes the current result list + snapshot. The
    // lead tracker (statuses/notes) is NOT touched; use "Reset lead tracker"
    // in the help section for that.
    function clearResults() {
      // v2.6.0 (clear race): a run (or a standalone email crawl) may be using
      // the results list / storage RIGHT NOW. Stop it first, invalidate any
      // pending pre-init snapshot read and block the old generation's saves,
      // then wipe. Previously a Clear clicked while a run was STARTING let
      // the pending `gml_lastRun` read assign the pre-clear snapshot to
      // previousSnap — a 0-result finalize then RESURRECTED the rows the
      // user had just wiped, and the loop kept merging rows after the clear.
      // v2.6.1: the run latch is NOT released here and G.state.running stays
      // true — the still-unwinding loop owns it (releasing early would
      // re-enable Start while the loop had not reached its finally yet).
      // finalizeRun sees clearedActiveRun and only releases the latch,
      // without writing any storage of its own.
      runToken++;                       // stale reads/writes become no-ops
      // v2.6.2 (audit #2): branch on WHO owns the latch, not on the latch
      // itself. A standalone email crawl holds the same UI latch
      // (setRunning -> G.state.running true) but its finally never touches
      // clearedActiveRun — the old G.state.running check set the flag during
      // a crawl clear, and the flag then made the NEXT extraction's
      // finalizeRun return early (no snapshot / CRM / runState write).
      // G.state.extractionActive is true only while the extraction loop is
      // actually unwinding (set in runExtraction, cleared in its finally).
      if (G.state.extractionActive) {
        clearedActiveRun = true;
        G.state.abort = true;           // the loop breaks at its next check
        G.ui.log('Extraction stopped — results cleared.', 'warn');
      } else if (G.emails && G.emails.running) {
        // a standalone email crawl is aborted too; its finally releases the
        // latch and sends the crawl's final heartbeat itself (which reports
        // idle honestly once the crawl has wound down)
        G.ui.log('Email finder stopped — results cleared.', 'warn');
      }
      G.state.abortEmails = true;       // stop an in-flight email crawl too
      G.state.results = new Map();
      G.state.resultFilter = 'all';
      // v2.5.1: stale run metadata (counters, run-categories, run-guard
      // latches, storage run-state, session run id) used to leak into later
      // saves/heartbeats/status after a clear — reset it all alongside the
      // rows. snapshotIsWritable() is left TRUE on purpose: after an explicit
      // clear, a later incremental save may persist an intentionally empty
      // snapshot.
      G.state._totalFound = 0;
      G.state.runCategories = null;
      lastSnapshotAt = 0;
      runHadResults = false;
      runFinalState = 'done';
      previousSnap = null;
      runInitDone = true;
      G.store.set('gml_lastRun', null);
      G.store.set('gml_showResults', false);
      G.store.set('gml_runState', { state: 'idle', at: Date.now() });
      clearRunId();
      // v2.6.2: while an email crawl is winding down, its finally sends the
      // authoritative final heartbeat (its running flag is already false by
      // then) — a heartbeat here would honestly report "running" (the crawl
      // still holds the latch) right after the user cleared.
      if (!(G.emails && G.emails.running)) sendHeartbeat('Results cleared');
      G.ui.showResults([]);
      G.ui.setLastRunNote('');
      G.ui.setStatTotals(0, 0);
      G.ui.log('Results cleared. (Lead statuses and notes are kept in the tracker.)', 'ok');
    }

    const boot = () => {
      try { G.ui.init(); } catch (e) { console.error('[Map Lasso] UI init failed', e); return; }
      try { wireUI(); } catch (e) { console.error('[Map Lasso] wiring failed', e); }

      // restore settings + last results (always — keeps export available after
      // a refresh, a stop, or an interrupted run)
      // v2.6.2 (audit #3): capture the storage generation BEFORE the async
      // reads — if a run starts (or a clear lands) while they are in flight,
      // the stale snapshot must not repaint the newer state (the restore
      // guards below re-check, this closes the call-site window too)
      const bootToken = runToken;
      G.store.get('gml_settings', null).then((s) => { if (s) G.ui.applySettings(s); })
        .then(() => G.crm.load())
        .then(() => {
          G.store.get('gml_lastRun', null).then((snap) => {
            G.store.get('gml_runState', null).then((st) => {
              // st = {state, heartbeat, runId} | string (legacy) | null
              const stState = st && typeof st === 'object' ? st.state : st;
              const heartbeat = st && typeof st === 'object' ? st.heartbeat : 0;
              const runId = st && typeof st === 'object' ? st.runId : null;
              let ownRunId = null;
              try { ownRunId = sessionStorage.getItem('gml_runId'); } catch (e) { /* ignore */ }
              const staleRun = !heartbeat || (Date.now() - heartbeat) > 15000;
              if (stState === 'running' && (staleRun || (runId && ownRunId === runId))) {
                // THIS tab's run died with the page (refresh), or no tab kept the
                // run alive — mark the run interrupted and keep its results
                if (snap) snap.runState = 'interrupted';
                G.store.set('gml_runState', { state: 'interrupted', at: Date.now() });
                clearRunId();
              }
              if (snap && snap.results && !G.state.running && runToken === bootToken) {
                // (restoreLastRun re-checks running/runToken internally too —
                // this guard just skips the call outright when a run started
                // or a clear landed while the storage reads were in flight)
                restoreLastRun(snap);
              }
              // v2.1: the panel no longer pops open on EVERY maps page load
              // just because saved results exist. It opens when (a) the panel
              // was open when the page went away, or (b) a run just finished
              // and the page reloaded to restore the map view. Otherwise the
              // floating pill is the entry point.
              G.store.get('gml_showResults', false).then((flag) => {
                G.store.get('gml_panelOpen', false).then((panelOpen) => {
                  if (flag || panelOpen) {
                    G.ui.openPanel();
                    G.store.set('gml_showResults', false);
                  }
                });
              });
            });
          });
        })
        .catch((e) => console.warn('[Map Lasso] restore failed', e));

      // when the user draws a NEW shape (or undo/clear removes it), keep the
      // results list consistent with the shape
      G.onShapeChange = function () {
        if (!G.state.shape) {
          // shape removed: rows stay visible and exportable (export-all)
          G.ui.showResults(resultsList());
          G.ui.log('Area removed — all rows stay listed and exports now include every one of them.', 'dim');
          return;
        }
        const dropped = refilterResultsAgainstShape();
        if (dropped > 0) {
          G.ui.showResults(resultsList());
          G.ui.log('New shape drawn — removed ' + dropped + ' previous result' +
            (dropped === 1 ? '' : 's') + ' outside the new area.', 'warn');
        }
      };

      // listen to panel opening to refresh last-run note
      G.onPanelOpen = () => { /* panel already renders notes */ };

      // v2.4.3: reassure the user — switching tabs does NOT stop a run any
      // more (worker-backed timers + scroll events keep the loop at full
      // speed in a hidden tab). One dim note per hidden period, no spam.
      let _notedHidden = false;
      document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'hidden') {
          if (G.state.running && !_notedHidden) {
            _notedHidden = true;
            G.ui.log('You switched tabs — the extraction keeps running in the background without stopping.', 'dim');
          }
        } else {
          _notedHidden = false;
        }
      });
    };

    if (document.readyState === 'loading') {
      document.addEventListener('DOMContentLoaded', boot, { once: true });
    } else {
      boot();
    }

    // messages from popup / background
    try {
      chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
        if (!msg || !msg.type) return;
        if (msg.type === 'gml-toggle-panel') {
          G.ui.toggle();
          sendResponse({ ok: true, open: G.ui.open });
        } else if (msg.type === 'gml-open-panel') {
          G.ui.openPanel();
          sendResponse({ ok: true });
        } else if (msg.type === 'gml-status') {
          sendResponse({
            ok: true,
            running: G.state.running,
            hasShape: !!G.state.shape,
            // v2.5.0: visible rows (quality-flagged rows are hidden), not the
            // raw map size
            results: resultsList().length,
            version: G.version
          });
        }
      });
    } catch (e) { /* not in extension context (tests) */ }

    console.info('[Map Lasso] main loaded');
  }

  init();
})();
