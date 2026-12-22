/* =========================================================================
 * Map Lasso — Google Maps Lead Extractor
 * content/01-core.js — namespace, utils, geo math, parsers, CSV, storage,
 *                      Google Maps DOM helpers
 * =========================================================================
 * This file is loaded second (after 00-shared.js). It defines the window.GML
 * namespace shared by 02-ui.js, 03-crm.js, 04-emails.js and 05-main.js.
 * Re-injection is a no-op.
 * ========================================================================= */
(function () {
  'use strict';
  if (window.__GML_CORE_LOADED) return;
  window.__GML_CORE_LOADED = true;

  const G = (window.GML = window.GML || {});
  // single source of truth for the version is the manifest (popup/panel read it
  // through here); the literal is only a fallback for non-extension test runs.
  // v2.6.3 (audit): the fallback had drifted to '2.6.0' while the manifest
  // moved on — tests/self-check.js now asserts the two stay in lockstep.
  G.version = (() => {
    try { return chrome.runtime.getManifest().version; } catch (e) { return '2.6.5'; }
  })();
  // pure helpers shared with the service worker (00-shared.js)
  G.x = window.GMLX || null;

  /* ------------------------------ config ------------------------------ */
  // Every magic number that used to be scattered across files, in one place.
  G.cfg = {
    MAX_RESULTS: 2500,          // global soft cap — stops STARTING new searches
    MAX_PER_CATEGORY: 400,      // per-category cap so one broad keyword cannot
                                 // starve the niche categories
    DEEP_SCAN_DEFAULT: 150,     // rows opened for missing phone/website (setting)
    STATUS_VERIFY_MAX: 120,     // rows opened ONLY to confirm open/closed status
                                // when "skip closed businesses" is on (a card
                                // often hides the closed label; the place page
                                // never does)
    PLACE_FETCH_BUDGET: 1500,   // max place-page fetches per run (global)
    PLACE_FETCH_TIMEOUT_MS: 15000,
    COORD_CACHE_MAX: 2000,      // bounded coordinate cache (was unbounded)
    FEED_MAX_ITEMS: 240,
    SEARCH_SEC_EST: 8.5,        // used by the ETA line (searches only)
    NAV_SEC_EST: 1.2,          // per-search navigation overhead estimate
    DEEP_SCAN_SEC_EST: 9,       // per deep-scanned business (worst-ish case)
    EMAIL_TOTAL_BUDGET_MS: 15 * 60 * 1000, // hard stop for one email crawl
    CRM_MAX_RECORDS: 12000,
    SNAPSHOT_MIN_INTERVAL_MS: 4000
  };
  G.THOROUGH_OPTS = {
    fast: { targetM: 1150, maxCells: 9 },
    balanced: { targetM: 1150, maxCells: 16 },
    deep: { targetM: 850, maxCells: 36 }
  };

  /* ------------------------- i18n helpers ------------------------------ */
  /* Google Maps UI labels are localized. Detecting automation targets by
   * English aria-labels/text only ("Close", "Zoom in", "permanently
   * closed", "no results"…) silently degraded the whole pipeline — close
   * panel never fired, zoom failed, closed businesses kept, empty feeds
   * misdetected — on every non-English Maps. These tables carry the
   * equivalents for the major Maps locales plus structural fallbacks. */
  G.i18n = {
    close: ['close', 'close panel', 'close side panel', 'schließen', 'schliessen',
      'fermer', 'fermer le panneau', 'cerrar', 'cerrar panel', 'cerrar panel lateral',
      'chiudi', 'fechar', 'fechar painel', 'zavřít', 'zavrit', 'zamknij',
      'zamknij panel', 'stäng', 'stäng panel', 'lukk', 'sulje', 'κλείσιμο',
      'закрыть', '閉じる', '닫기', 'đóng', 'বন্ধ করুন', 'बंद करें', 'बंद करीए',
      'بند کریں', 'بستن', 'kapat', 'kapatın', 'tutup', 'ปิด', '关闭', '關閉'],
    zoomIn: ['zoom in', 'vergrößern', 'vergroessern', 'agrandir', 'zoom avant',
      'acercar', 'ampliar', 'ingrandisci', 'avvicina', 'aproximar',
      'powiększ', 'przybliż', 'приблизить', '拡大', 'ज़ूम इन करें', 'ज़ूम इन',
      'ज़ूम बढ़ाएँ', '확대', 'phóng to', 'yakınlaştır', '放大'],
    zoomOut: ['zoom out', 'verkleinern', 'réduire', 'zoom arrière', 'alejar',
      'reducir', 'riduci', 'allontana', 'afastar', 'zmniejsz', 'oddal',
      'уменьшить', '縮小', 'ज़ूम आउट करें', 'ज़ूम आउट', 'ज़ूम घटाएँ', '축소',
      'thu nhỏ', 'uzaklaştır', '缩小'],
    closedPerm: ['permanently closed', 'dauerhaft geschlossen',
      'définitivement fermé', 'cerrado definitivamente', 'cerrado permanentemente',
      'chiuso definitivamente', 'definitivamente fechado', 'definitief gesloten',
      'zavřeno natrvalo', 'trwale zamknięte', 'навсегда закрыто', 'закрыто навсегда',
      '恒久的に閉業', '永久休業', '永久営業停止', 'स्थायी रूप से बंद', 'بصورة دائم بند',
      'kalıcı olarak kapalı', '永久停业', '永久關閉', '영구 폐업',
      'đã đóng cửa vĩnh viễn', 'ปิดตัวลงถาวร'],
    closedTemp: ['temporarily closed', 'vorübergehend geschlossen',
      'temporairement fermé', 'cerrado temporalmente', 'chiuso temporaneamente',
      'temporariamente fechado', 'tijdelijk gesloten', 'dočasně zavřeno',
      'czasowo zamknięte', 'временно закрыто', '一時休業', '임시 휴업',
      'अस्थायी रूप से बंद', 'geçici olarak kapalı', 'tạm thời đóng cửa',
      '暂停营业', '暫停營業'],
    noResults: ['no results', 'no result', "didn't match", 'did not match',
      'cannot find', 'try different', 'no matches', 'keine ergebnisse',
      'keine suchergebnisse', 'nichts gefunden', 'aucun résultat',
      'no se encontraron resultados', 'ningún resultado', 'nessun risultato',
      'nenhum resultado', 'geen resultaten', 'ingen träffar', 'ei tuloksia',
      'brak wyników', 'ничего не найдено', 'результатов нет',
      '一致する情報が見つかりません', '検索結果が見つかりません', '検索に一致する結果がありません',
      '검색 결과가 없습니다', 'कोई परिणाम नहीं', '没有结果', 'tidak ada hasil',
      'ไม่พบผลลัพธ์', 'không có kết quả'],
    endOfList: ['end of the list', "you've reached the end", 'reached the end',
      'ende der liste', 'listende', 'fin de la liste', 'final de la lista',
      "fine dell'elenco", 'fim da lista', 'einde van de lijst', 'koniec listy',
      'конец списка', 'リストの最後です', '목록의 끝입니다']
  };
  const i18nHas = (list, text) => {
    if (!text) return false;
    const t = String(text).toLowerCase();
    for (const w of list) if (t.indexOf(w) !== -1) return true;
    return false;
  };
  // exact (whole-label) match, for close/zoom buttons
  const i18nExact = (list, label) =>
    list.indexOf(String(label || '').toLowerCase().trim()) !== -1;

  /* ------------------------------ state ------------------------------- */
  G.state = {
    shape: null,          // {type:'lasso'|'circle'|'rect', geo:[{lat,lng}...], meta:{...}}
    tool: 'none',         // none | lasso | circle | rect
    running: false,       // extraction in progress
    // v2.6.2: TRUE only while the EXTRACTION loop itself is unwinding. A
    // standalone email crawl holds the same UI latch (setRunning) but must
    // NOT be treated as an active extraction by "Clear results" — treating
    // it so leaked the clearedActiveRun flag into the NEXT extraction and
    // made its finalize skip all persistence (see 05-main.js clearResults).
    extractionActive: false,
    abort: false,
    results: new Map(),   // placeId -> result object
    initialized: false
  };

  /* ------------------------------ utils ------------------------------- */
  /* v2.4.3 — throttle-proof sleeps. The whole scan loop polls with
   * G.u.sleep(250–750 ms). Chrome throttles PAGE timers in a hidden tab
   * (nested chains to ≥1 s, and after ~5 min hidden down to ONE FIRING PER
   * MINUTE) — switching tabs made the run look dead. A Web Worker's timers
   * are NOT visibility-throttled, so the ticker below keeps every polling
   * loop at its real cadence while the user works in another tab. Falls
   * back to plain setTimeout when Worker/blob URLs are unavailable (tests,
   * strict CSP), and every sleep carries a page-timer backstop so a dead
   * worker can never hang the run — it would only slow it. v2.4.4: a second
   * ticker source (extension-URL worker file) covers environments that
   * block blob workers, and a dead worker is detected + retired instead of
   * silently degrading every sleep. */
  let _ticker = null, _tickerFailed = false, _tickerSeq = 0, _tickerMisses = 0;
  const TICKER_SRC = 'onmessage=function(e){var d=e.data;' +
    'setTimeout(function(){postMessage(d.id);},d.ms|0);};';
  const _makeTicker = () => {
    // 1st choice: a blob-URL worker (no extra file; Google Maps' CSP is
    // report-only, so blob workers are allowed there).
    try {
      return new Worker(URL.createObjectURL(
        new Blob([TICKER_SRC], { type: 'text/javascript' })));
    } catch (e) { /* blob blocked -> fall through */ }
    // 2nd choice: a REAL worker file shipped with the extension (declared in
    // web_accessible_resources). If a page / future Chrome CSP blocks blob:
    // workers in content scripts, the extension-URL worker still keeps the
    // throttle-proof pacing alive in a hidden tab.
    try {
      if (typeof chrome !== 'undefined' && chrome.runtime && chrome.runtime.getURL) {
        return new Worker(chrome.runtime.getURL('ticker-worker.js'));
      }
    } catch (e) { /* extension worker unavailable -> fall through */ }
    return null;
  };
  const _initTicker = () => {
    if (_ticker || _tickerFailed) return;
    _ticker = _makeTicker();
    if (!_ticker) _tickerFailed = true;   // no Worker at all — setTimeout path
  };
  const _workerSleep = (ms) => new Promise((resolve) => {
    let settled = false, onMsg = null, backstop = null;
    const finish = (viaWorker) => {
      if (settled) return;
      settled = true;
      try { if (_ticker) _ticker.removeEventListener('message', onMsg); } catch (e) { /* gone */ }
      if (backstop != null) clearTimeout(backstop);
      // worker health: when the WORKER never answers (the page-timer backstop
      // had to fire) three sleeps in a row, the worker is dead — tear it down
      // so later sleeps stop paying the +1500 ms grace and fall back to plain
      // page timers (visible tabs are not throttled anyway).
      if (viaWorker) _tickerMisses = 0;
      else if (++_tickerMisses >= 3 && _ticker) {
        try { _ticker.terminate(); } catch (e) { /* already gone */ }
        _ticker = null;
        _tickerFailed = true;
      }
      resolve();
    };
    const id = ++_tickerSeq;
    onMsg = (e) => { if (e.data === id) finish(true); };
    backstop = setTimeout(() => finish(false), ms + 1500);   // dead-worker backstop
    _ticker.addEventListener('message', onMsg);
    _ticker.postMessage({ id, ms });
  });
  G.u = {
    sleep: (ms) => {
      ms = Math.max(0, Number(ms) || 0);
      _initTicker();
      return _ticker ? _workerSleep(ms) : new Promise((r) => setTimeout(r, ms));
    },
    nowISO: () => new Date().toISOString(),
    clamp: (v, lo, hi) => Math.min(hi, Math.max(lo, v)),
    fmtInt: (n) => Number(n || 0).toLocaleString('en-US'),
    esc: (s) => String(s == null ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;'),
    strip: (s) => String(s || '').replace(/\s+/g, ' ').trim(),
    nowStamp: () => {
      const d = new Date();
      const p = (n) => String(n).padStart(2, '0');
      return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}`;
    },
    /* decodeURIComponent that never throws: a malformed escape (a user-typed
     * category like "100% juice" — a bare % is not a valid escape) used to
     * throw a URIError out of waitForFeed and abort that category's search
     * with "error: URI malformed" on every zone. Undecodable input is
     * returned as-is; percent-decoding is only ever a best-effort cosmetic
     * step (Maps writes readable text into its URLs). */
    safeDecode: (s) => {
      try { return decodeURIComponent(String(s)); } catch (e) { return String(s); }
    }
  };

  /* v2.4.4 — audible-tab keepalive. The worker ticker fixed the run's own
   * pacing, but a HIDDEN Google Maps tab is still subject to Chrome's
   * intensive throttling and, after a long hidden period, to Memory-Saver
   * TAB DISCARDING (the whole page unloads = the run is dead). Chrome
   * exempts tabs that are PLAYING AUDIO from both. A near-inaudible tone
   * (45 Hz sine at 0.1 % gain — below laptop-speaker perception) keeps the
   * tab in the audible state for the whole run: the user never hears it,
   * Chrome never throttles or discards it. Started by the Start button
   * (a user gesture satisfies the autoplay policy), stopped when the run
   * ends. Nested users are counted — the extraction and the email crawl
   * can overlap. */
  G.keepAlive = {
    _users: 0, _ctx: null, _osc: null, _gain: null,
    start() {
      this._users++;
      if (this._ctx) {
        try { if (this._ctx.resume) this._ctx.resume(); } catch (e) { /* ignore */ }
        return;
      }
      try {
        const AC = window.AudioContext || window.webkitAudioContext;
        if (!AC) return;                       // no WebAudio — keepAlive is a no-op
        const ctx = new AC();
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = 'sine';
        osc.frequency.value = 45;              // deep hum, effectively inaudible
        gain.gain.value = 0.001;               // 0.1 % — Chrome still counts audio
        osc.connect(gain);
        gain.connect(ctx.destination);
        osc.start();
        if (ctx.resume) ctx.resume();
        this._ctx = ctx; this._osc = osc; this._gain = gain;
      } catch (e) { this.stop(true); }
    },
    stop(force) {
      if (!force && this._users > 0) this._users--;
      if (this._users > 0) return;
      try { if (this._osc) this._osc.stop(); } catch (e) { /* already stopped */ }
      try { if (this._ctx) this._ctx.close(); } catch (e) { /* already closed */ }
      this._ctx = null; this._osc = null; this._gain = null;
      if (force) this._users = 0;
    }
  };

  /* ------------------------------- geo -------------------------------- */
  const DEG = Math.PI / 180;
  const R_EARTH = 6378137; // meters (Google uses a sphere of this radius)

  const Gg = (G.geo = {});

  // Web-Mercator normalization: lat/lng -> {x,y} in [0,1]
  Gg.project = function (lat, lng) {
    const s = Math.sin(G.u.clamp(lat, -85.05112878, 85.05112878) * DEG);
    return {
      x: (lng / 360) + 0.5,
      y: 0.5 - (Math.log((1 + s) / (1 - s)) / (4 * Math.PI))
    };
  };

  Gg.unproject = function (x, y) {
    const lng = (x - 0.5) * 360;
    const n = Math.PI * (1 - 2 * y);
    const lat = Math.atan(Math.sinh(n)) / DEG;
    return { lat, lng };
  };

  // view = {lat,lng,zoom,w,h} — screen px (CSS, origin top-left of window) -> lat/lng
  Gg.screenToLatLng = function (px, py, view) {
    const ws = 256 * Math.pow(2, view.zoom);
    const c = Gg.project(view.lat, view.lng);
    const wx = c.x + (px - view.w / 2) / ws;
    const wy = c.y + (py - view.h / 2) / ws;
    return Gg.unproject(wx, wy);
  };

  Gg.latLngToScreen = function (lat, lng, view) {
    const ws = 256 * Math.pow(2, view.zoom);
    const c = Gg.project(view.lat, view.lng);
    const p = Gg.project(lat, lng);
    return {
      x: (p.x - c.x) * ws + view.w / 2,
      y: (p.y - c.y) * ws + view.h / 2
    };
  };

  Gg.haversineM = function (a, b) {
    const dLat = (b.lat - a.lat) * DEG;
    const dLng = (b.lng - a.lng) * DEG;
    const s = Math.sin(dLat / 2) ** 2 +
      Math.cos(a.lat * DEG) * Math.cos(b.lat * DEG) * Math.sin(dLng / 2) ** 2;
    return 2 * R_EARTH * Math.asin(Math.sqrt(s));
  };

  Gg.destination = function (lat, lng, bearingDeg, distM) {
    const d = distM / R_EARTH;
    const br = bearingDeg * DEG;
    const la = lat * DEG, lo = lng * DEG;
    const la2 = Math.asin(Math.sin(la) * Math.cos(d) + Math.cos(la) * Math.sin(d) * Math.cos(br));
    const lo2 = lo + Math.atan2(Math.sin(br) * Math.sin(d) * Math.cos(la),
      Math.cos(d) - Math.sin(la) * Math.sin(la2));
    return { lat: la2 / DEG, lng: lo2 / DEG };
  };

  Gg.circleToGeoPolygon = function (lat, lng, rM, n) {
    n = n || 64;
    const pts = [];
    for (let i = 0; i < n; i++) {
      pts.push(Gg.destination(lat, lng, (i / n) * 360, rM));
    }
    return pts;
  };

  /* Unwrap a polygon's longitudes by CONTINUITY: a shape that crosses the
   * antimeridian has an edge whose |Δlng| jumps > 180° (e.g. +179 → -179).
   * Only then do we walk the ring shifting each vertex onto the previous
   * one's branch; a legitimately wide (>180°) but contiguous polygon is
   * left alone. Returns the polygon unchanged when no wrap is detected. */
  Gg.unwrapLngs = function (poly) {
    const n = poly.length;
    if (!n) return poly;
    let jumped = false;
    for (let i = 0; i < n; i++) {
      const a = poly[i].lng, b = poly[(i + 1) % n].lng;
      if (Math.abs(b - a) > 180) { jumped = true; break; }
    }
    if (!jumped) return poly;
    const out = [{ lat: poly[0].lat, lng: poly[0].lng }];
    let prev = poly[0].lng;
    for (let i = 1; i < n; i++) {
      let l = poly[i].lng;
      while (l - prev > 180) l -= 360;
      while (prev - l > 180) l += 360;
      out.push({ lat: poly[i].lat, lng: l });
      prev = l;
    }
    // A ring that TRULY wraps the antimeridian still CLOSES consistently
    // after the continuity walk (last vertex within 180° of the first). A
    // legitimately wide (>180° span) polygon does not — its "unwrapped" ring
    // drifts a full 360° — so for those we keep the raw longitudes.
    if (Math.abs(out[n - 1].lng - out[0].lng) > 180) return poly;
    return out;
  };

  /* Ray-casting point in polygon (geo points, last point auto-closed).
   * Antimeridian-safe: when the polygon wraps ±180° its longitudes are
   * unwrapped by continuity and the point is normalized into the same
   * window, so a shape crossing the date line classifies correctly. */
  Gg.pointInGeoPolygon = function (lat, lng, poly) {
    if (!poly || !poly.length) return false;
    const pts = Gg.unwrapLngs(poly);
    if (pts !== poly) {
      // polygon wraps the antimeridian: normalize the point into its window
      let minL = Infinity, maxL = -Infinity;
      for (const p of pts) { if (p.lng < minL) minL = p.lng; if (p.lng > maxL) maxL = p.lng; }
      while (lng - maxL > 180) lng -= 360;
      while (minL - lng > 180) lng += 360;
    }
    let inside = false;
    for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
      const xi = pts[i].lng, yi = pts[i].lat;
      const xj = pts[j].lng, yj = pts[j].lat;
      const intersect = ((yi > lat) !== (yj > lat)) &&
        (lng < (xj - xi) * (lat - yi) / (yj - yi) + xi);
      if (intersect) inside = !inside;
    }
    return inside;
  };

  Gg.polygonAreaKm2 = function (poly) {
    if (!poly || poly.length < 3) return 0;
    const latC = poly.reduce((s, p) => s + p.lat, 0) / poly.length;
    const mx = 111320 * Math.cos(latC * DEG); // meters per lng degree
    const my = 110574;                        // meters per lat degree
    let a = 0;
    for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
      const x1 = poly[j].lng * mx, y1 = poly[j].lat * my;
      const x2 = poly[i].lng * mx, y2 = poly[i].lat * my;
      a += (x1 * y2 - x2 * y1);
    }
    return Math.abs(a / 2) / 1e6;
  };

  /* Antimeridian-safe bbox: longitudes are unwrapped BY CONTINUITY (see
   * unwrapLngs), so a shape crossing ±180° gets a contiguous min/max
   * instead of a bbox that spans the whole globe — while a legitimately
   * wide contiguous polygon keeps its true bbox. minLng/maxLng may exceed
   * ±180; callers that need a valid URL wrap with wrapLng(). */
  Gg.wrapLng = (lng) => ((((lng + 180) % 360) + 360) % 360) - 180;
  Gg.bbox = function (poly) {
    const b = { minLat: 90, maxLat: -90, minLng: 180, maxLng: -180 };
    Gg.unwrapLngs(poly).forEach((p) => {
      b.minLat = Math.min(b.minLat, p.lat); b.maxLat = Math.max(b.maxLat, p.lat);
      b.minLng = Math.min(b.minLng, p.lng); b.maxLng = Math.max(b.maxLng, p.lng);
    });
    return b;
  };

  Gg.centroid = function (poly) {
    const c = poly.reduce((s, p) => ({ lat: s.lat + p.lat, lng: s.lng + p.lng }),
      { lat: 0, lng: 0 });
    return { lat: c.lat / poly.length, lng: c.lng / poly.length };
  };

  // Ramer–Douglas–Peucker on screen pts, epsilon in px
  Gg.rdp = function (pts, eps) {
    if (!pts || pts.length < 3) return pts ? pts.slice() : [];
    const keep = new Array(pts.length).fill(false);
    keep[0] = keep[pts.length - 1] = true;
    const stack = [[0, pts.length - 1]];
    while (stack.length) {
      const [s, e] = stack.pop();
      let maxD = 0, idx = -1;
      for (let i = s + 1; i < e; i++) {
        const d = Gg._segDist(pts[i], pts[s], pts[e]);
        if (d > maxD) { maxD = d; idx = i; }
      }
      if (maxD > eps && idx > 0) {
        keep[idx] = true;
        stack.push([s, idx], [idx, e]);
      }
    }
    return pts.filter((_, i) => keep[i]);
  };
  Gg._segDist = function (p, a, b) {
    const dx = b.x - a.x, dy = b.y - a.y;
    const l2 = dx * dx + dy * dy;
    if (l2 === 0) return Math.hypot(p.x - a.x, p.y - a.y);
    let t = ((p.x - a.x) * dx + (p.y - a.y) * dy) / l2;
    t = G.u.clamp(t, 0, 1);
    return Math.hypot(p.x - (a.x + t * dx), p.y - (a.y + t * dy));
  };

  /* --------------------------- map view ------------------------------- */
  const Gm = (G.map = {});

  /* Parse /@lat,lng[,zoom(z|m)] from a maps URL.
   * v2.1 fallback: URLs without an @…z token (directions, some place pages,
   * /search/ results) still usually carry the place's own "!3dLAT!4dLNG"
   * pair — use it as the center with a z17 assumption so the tool can draw
   * instead of refusing. Street-view and embed URLs remain unusable. */
  Gm.parseViewFromUrl = function (url) {
    url = String(url || '');
    const m = url.match(/@(-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?)(?:,(\d+(?:\.\d+)?)(z|m))?/);
    if (!m) {
      // no @lat,lng token — try the place's own !3d!4d pair (center, ~z17)
      const pm = url.match(/!3d(-?\d+(?:\.\d+)?)!4d(-?\d+(?:\.\d+)?)/);
      if (!pm) return null;
      const plat = parseFloat(pm[1]), plng = parseFloat(pm[2]);
      if (Math.abs(plat) > 90 || Math.abs(plng) > 180) return null;
      return { lat: plat, lng: plng, zoom: 17, src: 'url-place' };
    }
    const out = {
      lat: parseFloat(m[1]),
      lng: parseFloat(m[2]),
      zoom: null,
      src: 'url'
    };
    if (m[4] === 'z') {
      out.zoom = parseFloat(m[3]);
    } else if (m[4] === 'm') {
      // "Nm" form: N = approx meters for the map viewport height (rare, very high zoom)
      const meters = parseFloat(m[3]);
      const h = window.innerHeight || 800;
      const mpp = meters / h;
      const zoom = Math.log2((156543.03392 * Math.cos(out.lat * DEG)) / mpp);
      out.zoom = G.u.clamp(zoom, 3, 21);
    }
    return out;
  };

  // Current view (center/zoom from URL unless a test override is present).
  Gm.getView = function () {
    const v = (window.__GML_TEST_MODE && window.__GML_TEST_VIEW)
      ? {
        lat: window.__GML_TEST_VIEW.lat,
        lng: window.__GML_TEST_VIEW.lng,
        zoom: window.__GML_TEST_VIEW.zoom,
        src: 'test'
      }
      : Gm.parseViewFromUrl(location.href);
    const view = v || { lat: null, lng: null, zoom: null, src: 'none' };
    view.w = window.innerWidth;
    view.h = window.innerHeight;
    return view;
  };

  Gm.viewUsable = function (v) {
    return !!(v && Number.isFinite(v.lat) && Number.isFinite(v.lng) && Number.isFinite(v.zoom));
  };

  // The URL view (center/zoom) updates only AFTER pan/zoom animations settle
  // (~500-800 ms). Reading it mid-animation returns stale values, which used
  // to misplace drawn shapes badly. This waits until two reads 400 ms apart
  // agree (or times out and returns the freshest read with stable=false).
  // Verified against ground truth: @center maps exactly to the window center
  // and zoom is exact Web-Mercator (256 px tiles), for every device pixel
  // ratio, with or without side panels.
  Gm.settledView = async function (timeoutMs) {
    timeoutMs = timeoutMs || 3000;
    // test override (mock harness): view is provided, never animates
    if (window.__GML_TEST_MODE && window.__GML_TEST_VIEW) {
      const v = Object.assign({}, window.__GML_TEST_VIEW, { src: 'test' });
      v.w = window.innerWidth; v.h = window.innerHeight;
      return { view: v, stable: true };
    }
    const t0 = Date.now();
    let last = Gm.parseViewFromUrl(location.href);
    while (Date.now() - t0 < timeoutMs) {
      await G.u.sleep(400);
      const cur = Gm.parseViewFromUrl(location.href);
      const same = (a, b) => (!a && !b) || (a && b &&
        a.lat === b.lat && a.lng === b.lng && a.zoom === b.zoom);
      if (same(last, cur)) {
        const v = cur || last;
        if (v) { v.w = window.innerWidth; v.h = window.innerHeight; }
        return { view: v, stable: true };
      }
      last = cur;
    }
    if (last) { last.w = window.innerWidth; last.h = window.innerHeight; }
    return { view: last, stable: false };
  };

  Gm.searchInput = function () {
    return document.querySelector('input[name="q"][role="combobox"]') ||
      document.querySelector('#searchboxinput') ||
      document.querySelector('input[name="q"]') ||
      document.querySelector('textarea[name="q"]') ||
      document.querySelector('textarea#searchboxinput');
  };

  // Wait for the search box to appear (it renders late on slow loads).
  Gm.waitForSearchInput = async function (timeoutMs) {
    timeoutMs = timeoutMs || 10000;
    const t0 = Date.now();
    let el = Gm.searchInput();
    while (!el && Date.now() - t0 < timeoutMs) {
      await G.u.sleep(300);
      el = Gm.searchInput();
    }
    return el;
  };

  Gm.searchButton = function () {
    return document.querySelector('#searchbox-searchbutton');
  };

  /* --------------------------- block detection ------------------------ */
  /* CAPTCHA / rate-limit / consent-wall detection. A blocked page looks
   * exactly like "no results" to the feed wait, which used to silently
   * under-collect. Accepts a document (default: the real one) so it is
   * unit-testable with a stub. */
  G.detectBlockPage = function (doc) {
    doc = doc || (typeof document !== 'undefined' ? document : null);
    if (!doc) return false;
    try {
      if (doc.querySelector('iframe[src*="recaptcha"]')) return true;
      if (doc.querySelector('iframe[src*="consent.google.com"]')) return true;
      if (doc.querySelector('form[action*="consent"]')) return true;
      if (doc.querySelector('#captcha-form, #captcha, [id*="captcha" i]')) return true;
      const txt = (doc.body && doc.body.textContent) || '';
      if (/unusual traffic|not a robot|are you a (person|robot)|verify (you|that you)/i.test(txt)) return true;
      if (/before you continue to google|accept all|reject all/i.test(txt) &&
        doc.querySelector('form#consent, form[action*="consent"]')) return true;
    } catch (e) { /* ignore */ }
    return false;
  };

  // Dismiss Google's left panel (place card / results feed header) so the
  // full map canvas is visible. Used after the coordinate "pin drop" step.
  // v2.1: tightened — an aria-label that merely CONTAINS "Close" used to
  // match unrelated dialogs (consent prompts etc.) and silently dismiss them.
  // v2.2: the exact-label match is now multilingual ("Schließen", "Fermer",
  // "Cerrar"…) — on a localized Maps the English-only match never fired and
  // the panel stayed open, breaking the viewport-search flow.
  Gm.closeLeftPanel = function () {
    try {
      // 1. Maps' own close-panel jsaction (language-independent), if present
      const js = document.querySelector('button[jsaction*="closePanel"]');
      if (js && !js.closest('form')) { js.click(); return true; }
      // 2. exact localized "Close"-family labels (the place card's ✕), never
      // inside a form
      const cands = Array.from(document.querySelectorAll('button[aria-label]'))
        .filter((b) => !b.closest('form') && i18nExact(G.i18n.close, b.getAttribute('aria-label')));
      // prefer one that lives inside the left half of the screen (the panel)
      for (const b of cands) {
        const r = b.getBoundingClientRect();
        if (r.width > 0 && r.left < window.innerWidth * 0.45) { b.click(); return true; }
      }
      if (cands.length) { cands[0].click(); return true; }
    } catch (e) { /* ignore */ }
    return false;
  };

  /* ---------------------------------------------------------------------
   * Viewport-search navigation (the v1.3.0 accuracy fix).
   *
   * Old behaviour (v1.x): type "cafe near 30.79,75.47". Google ranks those
   * results by prominence across the whole region, so the feed filled with
   * far-away businesses while small local shops inside the drawn circle were
   * often MISSING — the user saw "everything except my area". It also made
   * Google zoom out to fit the far-away pins, sending the map flying.
   *
   * New behaviour: for every search zone we (1) drop a coordinate pin right
   * in the zone (this makes Maps treat that point as the search location),
   * (2) close the panel, (3) zoom so the zone fills most of the screen, then
   * (4) run a PLAIN keyword search ("cafe", not "cafe near ..."). Maps then
   * returns businesses around the current view — local results first, which
   * the strict shape filter trims to exactly the drawn area.
   * --------------------------------------------------------------------- */

  // Navigate the map to a lat/lng point by typing the coordinates (drops a
  // pin, ~z17). Resolves when the URL shows a place/search path.
  // Observes G.state.abort so Stop stays responsive.
  Gm.navToPoint = async function (lat, lng, timeoutMs) {
    timeoutMs = timeoutMs || 11000;
    const prePath = location.pathname;
    await Gm.setQuery(lat.toFixed(6) + ',' + lng.toFixed(6));
    if (G.state.abort) return false;
    Gm.submitSearch();
    const t0 = Date.now();
    while (Date.now() - t0 < timeoutMs) {
      await G.u.sleep(300);
      if (G.state.abort) return false;
      const p = location.pathname;
      if (p !== prePath && /\/maps\/(place|search)\//.test(p)) {
        // let the pin + panel settle a moment
        await G.u.sleep(700);
        return true;
      }
    }
    return false;
  };

  // Find the zoom +/- button. aria-labels are localized ("Vergrößern",
  // "Acercar"…), so try the language-independent jsaction hook first, then
  // the localized label tables. Returns null when neither exists.
  Gm._zoomButton = function (dir) {
    try {
      const js = document.querySelector('button[jsaction*="zoom.' + dir + '"]');
      if (js) return js;
    } catch (e) { /* ignore */ }
    const want = dir === 'in' ? G.i18n.zoomIn : G.i18n.zoomOut;
    try {
      const btns = document.querySelectorAll('button[aria-label]');
      for (const b of btns) {
        const label = (b.getAttribute('aria-label') || '').toLowerCase().trim();
        if (label && want.indexOf(label) !== -1) return b;
      }
    } catch (e) { /* ignore */ }
    return null;
  };

  // Step the map zoom to `z` with the +/- buttons, following the URL zoom.
  // v2.2: after a pinch / ctrl-wheel zoom the URL can carry a FRACTIONAL zoom
  // (16.79z). Comparing v.zoom === targetZ then never became true, both
  // retries failed, navigateCell returned false and EVERY zone was skipped
  // — a run that ends with 0 leads. Zoom levels are compared rounded now.
  Gm.zoomTo = async function (targetZ, maxSteps) {
    maxSteps = maxSteps || 8;
    const same = (a, b) => Math.round(a) === Math.round(b);
    for (let i = 0; i < maxSteps; i++) {
      if (G.state.abort) return false;
      const v = Gm.parseViewFromUrl(location.href);
      if (!v || v.zoom == null) return false;
      if (same(v.zoom, targetZ)) return true;
      const dir = v.zoom < targetZ ? 'in' : 'out';
      const before = location.href;
      const clicked = await new Promise((resolve) => {
        try {
          const b = Gm._zoomButton(dir);
          if (!b) return resolve(false);
          b.click();
          resolve(true);
        } catch (e) { resolve(false); }
      });
      if (!clicked) return false;
      // wait until the URL zoom actually changes (or ~1.4 s)
      const t0 = Date.now();
      while (Date.now() - t0 < 1400) {
        await G.u.sleep(180);
        if (location.href !== before) {
          const nv = Gm.parseViewFromUrl(location.href);
          if (nv && nv.zoom != null && Math.round(nv.zoom) !== Math.round(v.zoom)) break;
        }
      }
    }
    const v = Gm.parseViewFromUrl(location.href);
    return !!(v && v.zoom != null && same(v.zoom, targetZ));
  };

  // Distance in meters between the current view center and a point.
  Gm.viewDriftM = function (lat, lng) {
    const v = Gm.parseViewFromUrl(location.href);
    if (!v) return Infinity;
    return Gg.haversineM({ lat: v.lat, lng: v.lng }, { lat, lng });
  };

  // Zoom level where a span of `spanMeters` fills ~68% of the smaller
  // viewport dimension — the "zone fills the screen" view for local search.
  // Tighter views make Google rank nearby small shops higher (a tiny cafe
  // with 8 reviews surfaces at z17 but drowns at z14).
  Gm.fittingZoom = function (spanMeters, lat) {
    const w = window.innerWidth || 1280, h = window.innerHeight || 800;
    const target = Math.min(w, h) * 0.68;             // px the span should use
    const mpp = spanMeters / Math.max(120, target);   // meters per px wanted
    const zoom = Math.log2((156543.03392 * Math.cos((lat || 0) * DEG)) / mpp);
    return G.u.clamp(Math.round(zoom), 13, 17);
  };

  Gm.setQuery = async function (text) {
    const input = await Gm.waitForSearchInput(10000);
    if (!input) throw new Error('Google Maps search box not found');
    input.focus();
    const proto = (input.tagName === 'TEXTAREA')
      ? window.HTMLTextAreaElement.prototype
      : window.HTMLInputElement.prototype;
    const setter = Object.getOwnPropertyDescriptor(proto, 'value').set;
    setter.call(input, text);
    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.dispatchEvent(new Event('change', { bubbles: true }));
    return input;
  };

  Gm.submitSearch = function () {
    // remember the path from BEFORE the click — the search navigation may
    // complete before waitForFeed starts, and then it could no longer see
    // the transition happen (racy on fast connections)
    Gm._preSearchPath = location.pathname;
    const btn = Gm.searchButton();
    if (btn) {
      btn.click();
      return true;
    }
    const input = Gm.searchInput();
    if (input) {
      input.dispatchEvent(new KeyboardEvent('keydown', {
        key: 'Enter', code: 'Enter', keyCode: 13, which: 13,
        bubbles: true, cancelable: true
      }));
      return true;
    }
    throw new Error('Cannot submit search — no search box');
  };

  Gm.getFeed = function () {
    return document.querySelector('div[role="feed"]');
  };

  // Wait for a fresh results feed.
  // Success = (A) the URL now shows THIS query's path and a feed with place
  // cards exists, or (B) the feed shows a first place link different from
  // the previous search, or (C) the URL path changed and a grace period
  // passed (covers identical-first-result searches and Google rewriting the
  // query in the URL).
  Gm.waitForFeed = async function (query, prevFirstHref, timeoutMs) {
    timeoutMs = timeoutMs || 9000;
    // reference path: what the URL was BEFORE the search was submitted
    // (recorded by submitSearch). Falls back to the current path when a
    // search was not submitted through submitSearch.
    const prePath = (Gm._preSearchPath != null) ? Gm._preSearchPath : location.pathname;
    Gm._preSearchPath = null;
    const t0 = Date.now();
    let urlChangedAt = 0;
    // normalized query token we expect to see in the URL after this search
    // (safeDecode: the query is USER INPUT — a bare % in "100% juice" must
    // not throw a URIError that aborts this category's search on every zone)
    const qNorm = G.u.safeDecode(String(query || ''))
      .replace(/\+/g, ' ').toLowerCase().trim();
    const pathHasQuery = () => {
      try {
        const p = decodeURIComponent(location.pathname).replace(/\+/g, ' ').toLowerCase();
        return !qNorm || p.indexOf(qNorm) !== -1;
      } catch (e) { return true; }
    };
    // If the navigation already completed before we got here (fast SPA), the
    // path already carries this query — count that as "changed".
    if (pathHasQuery()) urlChangedAt = Date.now();
    while (Date.now() - t0 < timeoutMs) {
      await G.u.sleep(250);
      if (G.state.abort) return { feed: null, firstHref: null, empty: true, aborted: true };
      if (!urlChangedAt && location.pathname !== prePath) urlChangedAt = Date.now();
      const elapsedSinceChange = urlChangedAt ? Date.now() - urlChangedAt : 0;
      // A single-match query navigates straight to the place page. Check this
      // BEFORE reading the feed: the previous search's feed often still sits
      // in the DOM and would otherwise be accepted as this search's results.
      if (urlChangedAt && /\/maps\/place\//.test(location.pathname) &&
        Date.now() - urlChangedAt > 800) {
        return { feed: null, firstHref: null, empty: true, place: true };
      }
      const feed = Gm.getFeed();
      if (feed) {
        const anchors = Gm.feedItemAnchors(feed);
        // Never accept a feed before the URL has navigated — the previous
        // search's feed is still in the DOM during the transition, and
        // reading it attributes the wrong businesses to this search.
        if (anchors.length && urlChangedAt) {
          const firstHref = anchors[0].getAttribute('href');
          // Definitive proof the NEW feed arrived: its first card changed.
          if (prevFirstHref && firstHref !== prevFirstHref) {
            return { feed, firstHref };
          }
          // Otherwise wait out the DOM swap window (~2 s after the URL
          // changes the old cards are replaced with this search's results).
          if (pathHasQuery() && elapsedSinceChange > 2200) {
            return { feed, firstHref };
          }
          if (!pathHasQuery() && elapsedSinceChange > 2500) {
            return { feed, firstHref };
          }
        } else {
          const txt = feed.textContent || '';
          // v2.2: the no-results phrase is localized — an all-German/French/
          // Japanese feed used to scroll to the timeout instead of stopping
          if (i18nHas(G.i18n.noResults, txt) && urlChangedAt && elapsedSinceChange > 1500) {
            return { feed: null, firstHref: null, empty: true };
          }
        }
      } else if (urlChangedAt && /\/maps\/(contrib|dir)\//.test(location.pathname) &&
        Date.now() - urlChangedAt > 800) {
        // navigation to a non-place detail page (no feed, nothing to read)
        return { feed: null, firstHref: null, empty: true };
      } else if (urlChangedAt && elapsedSinceChange > 3000) {
        return { feed: null, firstHref: null, empty: true };
      }
    }
    return { feed: null, firstHref: null, empty: true, timeout: true };
  };

  Gm.feedItemAnchors = function (feed) {
    if (!feed) return [];
    const anchors = feed.querySelectorAll('a[href*="/maps/place/"]');
    const out = [];
    const seen = new Set();
    for (const a of anchors) {
      const href = a.getAttribute('href');
      if (!href || seen.has(href)) continue;
      // skip sponsored / ad cards: they are paid placements, not organic
      // results, and (rarely) can point outside the searched area
      try {
        if (a.closest('[data-ad], [data-ad-status]')) continue;
      } catch (e) { /* ignore */ }
      seen.add(href);
      out.push(a);
    }
    return out;
  };

  /* Pure early-stop decision for scrollFeedFully (unit-tested).
   * Google ranks far-away prominent businesses FIRST — a feed whose first
   * pages are all outside the shape is NOT proof it has drifted away. The
   * rule: verdicts only start counting from page 3, and it takes THREE
   * consecutive all-outside checks to stop. (v2.1 claimed this but broke at
   * a streak of 2 counted from page 0 — two all-outside pages ended the
   * scroll before the "page 3" gate ever applied, losing local shops in
   * dense zones.) */
  G._earlyStop = function (page, verdict, streak) {
    if (verdict === 'stop') return true;
    // streak is already the count of consecutive all-outside pages including
    // this one (the caller increments before calling) — stop at three.
    if (page >= 3 && verdict === 'stop-inshape') return streak >= 3;
    return false;
  };

  // Scroll the feed to trigger lazy loading until stable / end / cap reached.
  // opts: { maxItems, maxPages, wantMore } — wantMore(pagesRead, itemsNow)
  // may return false to stop early (used to stop scrolling zones whose feed
  // has drifted away from the drawn area — no point loading far-away pages).
  Gm.scrollFeedFully = async function (feed, maxItems, onCount, opts) {
    opts = opts || {};
    maxItems = maxItems || opts.maxItems || 240;
    const maxPages = opts.maxPages || 24;
    const scroller = Gm._findScroller(feed);
    let last = -1, stable = 0, page = 0, inShapeStreak = 0;
    while (page < maxPages) {
      if (G.state.abort) break;
      const n = Gm.feedItemAnchors(feed).length;
      if (typeof onCount === 'function') onCount(n);
      if (n >= maxItems) break;
      if (n === last) {
        stable++;
        if (stable >= 3) break;   // nothing new loaded twice in a row
      } else { stable = 0; last = n; }
      if (typeof opts.wantMore === 'function') {
        const verdict = opts.wantMore(page, n);
        if (verdict === 'stop-inshape' && page >= 3) inShapeStreak++;
        else inShapeStreak = 0;
        if (G._earlyStop(page, verdict, inShapeStreak)) break;
      }
      if (scroller) {
        scroller.scrollTop = scroller.scrollHeight;
        try {
          const lastChild = scroller.lastElementChild ||
            scroller.querySelector(':scope > *:last-child');
          if (lastChild && lastChild.scrollIntoView) lastChild.scrollIntoView();
        } catch (e) { /* ignore */ }
        // v2.4.3: a HIDDEN tab never runs IntersectionObserver callbacks, so
        // Google's feed lazy-loader did not react to the programmatic scroll
        // and stopped growing the list ("switch tab → the scan stalls"). A
        // dispatched scroll event still reaches Maps' own scroll listeners
        // while the tab is hidden.
        try { scroller.dispatchEvent(new Event('scroll', { bubbles: true })); }
        catch (e) { /* ignore */ }
      } else {
        feed.scrollTop = feed.scrollHeight;
        try { feed.dispatchEvent(new Event('scroll', { bubbles: true })); }
        catch (e) { /* ignore */ }
      }
      page++;
      // jittered delay (bot-detectability: fixed 550 ms every page is a
      // clean fingerprint; 450-750 ms randomized is not)
      await G.u.sleep(450 + Math.floor(Math.random() * 300));
      // Google signals end of list (phrase is localized)
      const txt = feed.textContent || '';
      if (i18nHas(G.i18n.endOfList, txt) && stable >= 1) break;
    }
    return Gm.feedItemAnchors(feed).length;
  };

  Gm._findScroller = function (el) {
    let n = el;
    while (n && n !== document.body) {
      if (n.scrollHeight - n.clientHeight > 30) {
        const st = getComputedStyle(n);
        if (/(auto|scroll)/.test(st.overflowY)) return n;
      }
      n = n.parentElement;
    }
    return null;
  };

  /* --------------------------- parsers -------------------------------- */
  const Gp = (G.parse = {});

  // Parse a place URL. Coordinates are taken ONLY from the exact
  // "!3dLAT!4dLNG" pair (the place's real position). If a card has no such
  // pair we return lat/lng = null — we NEVER invent coordinates from the
  // surrounding @viewport (that fabricated data put businesses from outside
  // the drawn area into results, which was the #1 accuracy complaint).
  Gp.placeHref = function (href) {
    if (!href || href.indexOf('/maps/place/') === -1) return null;
    const out = { url: href, placeId: null, lat: null, lng: null, coordSrc: 'none' };
    const rx = /!3d(-?\d+(?:\.\d+)?)!4d(-?\d+(?:\.\d+)?)/g;
    let m, last = null;
    while ((m = rx.exec(href))) last = m; // the trailing pair is the place location
    if (last) {
      const lat = parseFloat(last[1]), lng = parseFloat(last[2]);
      if (Math.abs(lat) <= 90 && Math.abs(lng) <= 180 && (lat !== 0 || lng !== 0)) {
        out.lat = lat; out.lng = lng; out.coordSrc = 'exact';
      }
    }
    m = href.match(/!1s(0x[0-9a-fA-F]+(?::|%3A)0x[0-9a-fA-F]+|ChIJ[^!]+)/);
    if (m) out.placeId = m[1].replace('%3A', ':');
    else {
      // generic id token (e.g. "!1sAbCdEfGh12…" on some country domains);
      // the old regex had a stray trailing ']' so this NEVER matched.
      m = href.match(/!1s([A-Za-z0-9_:%.-]{8,})/);
      if (m) out.placeId = m[1];
    }
    if (out.lat === null && !out.placeId) return null;
    return out;
  };

  /*
   * Resolve missing coordinates by fetching the place page (same origin).
   * The place page embeds the real "!3d..!4d.." position — but the document
   * can contain SEVERAL such pairs (viewport, "people also search for",
   * ad links …). Taking the wrong one fabricated coordinates inside the
   * user's drawn area and let far-away businesses leak into results
   * (the #1 accuracy bug).
   *
   * Fix: only accept a pair that is anchored to THIS place — i.e. it sits in
   * the same URL/data blob that carries the place's own id (`!1sPLACEID`).
   * If no anchored pair is found we return null (business excluded — an
   * honest "no location" instead of a possibly-wrong point).
   */
  G.resolveCoords = async function (cands, opts) {
    opts = opts || {};
    const max = opts.max || 400;
    const need = cands.filter((c) => c && c.lat == null && c.url);
    if (!need.length) return 0;
    if (!G._coordCache) G._coordCache = new Map();
    const cache = G._coordCache;
    // GLOBAL per-run budget: the per-call "max" used to reset on every call,
    // so a big run could fire thousands of place-page fetches.
    if (!G._placeFetchBudget) G._placeFetchBudget = { count: 0, max: G.cfg.PLACE_FETCH_BUDGET };
    const budget = G._placeFetchBudget;
    let fetched = 0;
    let resolved = 0;
    const queue = need.filter((c) => !cache.has(c.url));
    const CONC = 3;
    let idx = 0;
    let budgetLogged = false;

    // Extract the place id ("0x…:0x…" or "ChIJ…") from a card href.
    const placeIdOf = (href) => {
      const m = String(href || '').match(/!1s(0x[0-9a-fA-F]+(?::|%3A)0x[0-9a-fA-F]+|ChIJ[^!]+)/);
      return m ? m[1].replace('%3A', ':') : null;
    };
    // Find coordinates that are anchored to the place's own data blob: a pair
    // that either (a) sits after the place's own `!1sPLACEID` id within the
    // same blob, or (b) directly follows the `!8m2` marker — the place's exact
    // position field on a place page. A bare pair with no anchor is NEVER
    // trusted: it can be the viewport or a recommended-place link, and
    // fabricating it there is what once let far-away businesses leak in.
    const anchoredCoordsOf = (html, placeId) => {
      const rx = /!3d(-?\d+(?:\.\d+)?)!4d(-?\d+(?:\.\d+)?)/g;
      let m, hit = null;
      while ((m = rx.exec(html))) {
        const lat = parseFloat(m[1]), lng = parseFloat(m[2]);
        if (!(Math.abs(lat) <= 90 && Math.abs(lng) <= 180 && (lat !== 0 || lng !== 0))) continue;
        // look back for the nearest !1s… id within this URL blob
        const back = html.slice(Math.max(0, m.index - 600), m.index);
        const ids = back.match(/!1s(0x[0-9a-fA-F]+(?::|%3A)0x[0-9a-fA-F]+|ChIJ[^!]+)/g) || [];
        const lastId = ids.length ? ids[ids.length - 1].slice(3).replace('%3A', ':') : null;
        if (placeId && lastId === placeId) return { lat, lng };       // exact anchor
        if (!placeId && /!8m2!?$/.test(back.slice(-12))) hit = hit || { lat, lng }; // !8m2-anchored
      }
      return hit;
    };

    async function worker() {
      while (idx < queue.length) {
        if (fetched >= max || budget.count >= budget.max) {
          if (budget.count >= budget.max && !budgetLogged) {
            budgetLogged = true;
            console.warn('[Map Lasso] place-page fetch budget reached (' +
              budget.max + ') — remaining unverifiable cards are skipped');
          }
          return;
        }
        const c = queue[idx++];
        fetched++;
        budget.count++;
        let hit = null;
        // one retry on a failed fetch — a transient network error used to be
        // cached as null permanently
        for (let attempt = 0; attempt < 2 && hit === null; attempt++) {
          if (attempt) await G.u.sleep(500);
          try {
            // v2.4.3: the abort timer runs on the worker-backed sleep — a
            // plain setTimeout is throttled to 1/minute in a hidden tab,
            // which stalled each place-page fetch for up to a minute
            const ctl = new AbortController();
            G.u.sleep(G.cfg.PLACE_FETCH_TIMEOUT_MS)
              .then(() => { try { ctl.abort(); } catch (e) { /* settled */ } });
            const res = await fetch(c.url, {
              credentials: 'same-origin',
              signal: ctl.signal
            });
            const html = await res.text();
            hit = anchoredCoordsOf(html, placeIdOf(c.url));
            break;
          } catch (e) {
            if (G.state.abort) break;
          }
        }
        // bounded LRU-ish cache (was unbounded — grew with every URL ever seen)
        // v2.5.0: ONLY successful resolutions are cached. Caching a null used
        // to freeze a transient fetch failure for the whole run — the card
        // was then dropped as "no verifiable location" even though a retry
        // one search later would have succeeded.
        if (hit) {
          cache.set(c.url, hit);
          if (cache.size > G.cfg.COORD_CACHE_MAX) {
            cache.delete(cache.keys().next().value);
          }
        }
      }
    }
    await Promise.all(Array.from({ length: CONC }, worker));
    for (const c of need) {
      const hit = cache.get(c.url);
      if (hit) {
        c.lat = hit.lat; c.lng = hit.lng; c.coordSrc = 'fetched';
        resolved++;
      }
    }
    return resolved;
  };

  const DOMAIN_RX = /^(https?:\/\/)?[\w-]+(\.[\w-]+){1,3}(\/\S*)?$/;

  // Placeholder "website" strings that appear on cards — building a URL from
  // them used to fabricate "https://menu" / "https://n-a" style links.
  const NOT_A_SITE = new Set(['n/a', 'n-a', 'na', 'none', 'null', 'nil', '-','—',
    'menu', 'call', 'order', 'book', 'booking', 'website', 'link', 'www',
    'home', 'page', 'site', 'web', 'url', 'available', 'not available',
    'no website', 'unknown', 'dot', 'com', 'here', 'visit', 'shop now', 'apply']);

  // Words that appear as action buttons on cards (multi-language-ish).
  const BUTTON_WORDS = new Set([
    'website', 'directions', 'save', 'call', 'order', 'menu', 'book',
    'sign in', 'start', 'start order', 'delivery', 'takeaway', 'dine-in',
    'reserve', 'learn more', 'apply', 'see more', 'more', 'copy',
    'share', 'nearby', 'phone', 'address', 'hours', 'updated', 'temporarily closed',
    'permanently closed', 'open', 'closed', 'opens', 'closes', 'see results',
    'send to phone', 'call now', 'chat', 'message', 'see photos', 'photos', 'videos',
    'products', 'services', 'about', 'reviews', 'overview', 'update', 'claim',
    'open now', 'closed now', 'in-store shopping', 'in-store pickup', 'curbside pickup',
    'no reviews', 'no website', 'no phone', 'no address', 'no results'
  ]);

  // Google's attribute pills describe HOW the business serves ("On-site
  // services", "No-contact delivery", "Online appointments", "₹ range"…).
  // They are short Title-Case phrases and used to OUT-SCORE the real
  // category — "No-contact delivery" (catScore 4) beat "Bakery and Cake
  // Shop" (3) on a real Jagraon card. Pills belong in Types, never Category.
  // v2.4.2 (leads_20261217-1854.xlsx audit): "Drive-through" (catScore 5)
  // beat "Non Vegetarian Restaurant" (4) on The Crispy Hawkers, and the
  // "Family-friendly" pill WAS the whole Category cell on two more rows —
  // drive-through/thru, no-contact pickup, contactless, outdoor seating and
  // every "X-friendly" pill are service options too.
  const SERVICE_OPTION_RX = /^(?:on-?site\s+services|online\s+(?:appointments|estimates|care|delivery)|in-?store\s+(?:shopping|pick-?up)|no-?contact\s+(?:delivery|pick-?up)|contactless\s+(?:delivery|pick-?up)|curbside\s+pick-?up|takeaway|dine-?in|drive[- ]?thr(?:o)?u(?:gh)?|has\s+wifi|outdoor\s+seating|wheelchair(?:[-_ ]accessible|\s+accessible\s+\w+)?|good\s+for\s+(?:kids|groups|families)|[a-z]+-friendly|lgbtq\+?\s*friendly|identifies\s+as\s+[a-z\s]+|appointment\s+(?:required|needed)|walk-?ins\s+welcome|accepts?\s+(?:credit\s+cards|reservations|walk-?ins)|requires\s+\w+)$/i;

  // Google's card / panel SECTION LABELS render as plain text on some cards
  // ("On the menu:" — Anmol's Vegetarian exported Category="On the menu:").
  // They are neither a category nor a service option: drop them outright.
  // Anchored ^…$ so a real category that CONTAINS one of these words
  // ("Men's clothing store") is untouched.
  const UI_LABEL_RX = /^(?:on\s+the\s+menu|from\s+the\s+business|what\s+people\s+say|popular\s+times|questions(?:\s*&?\s*answers)?|answers|owner\s+answers|leave\s+a\s+review|write\s+a\s+review|reviews?|about|services?|service\s+options|options|highlights|amenities|accessibility|health\s*[&]\s*safety|health\s+and\s+safety|planning|payments|crowd|offerings|get\s+a\s+quote|sponsored|ad(vertisement)?s?|hours|location|contact|links|update\s+results|see\s+results|more\s+results|related\s+results)$/i;

  // v2.4.4 (jgn.xlsx audit, 1,411 rows): Google's listing RIBBONS are lone
  // Title-Case words rendered next to / under the name. "New" (Jatinder
  // Khalsa ji) and "Old" (Bansal Electronics) out-scored the real
  // multi-word category — catScore("New") = 5 beats
  // catScore("Air conditioning repair service") = 1 — so the Category cell
  // exported the ribbon and the real category sank into Types. Ribbons are
  // UI chrome, not data: skipped outright (not Types, not Address).
  // Exact-match only, so a real category CONTAINING these words
  // ("Newspaper advertiser") is never touched.
  const BADGE_WORDS = new Set(['new', 'old', 'trending', 'popular', 'featured',
    'sponsored', 'advertisement', 'ads', 'ad', 'hot', 'claimed', 'updated']);

  const looksPhone = (s) => {
    const t = s.trim();
    if (!/^[+(\d][\d\s().\-]+$/.test(t)) return false; // only phone chars
    const digits = t.replace(/[^\d]/g, '');
    if (digits.length < 7 || digits.length > 14) return false;
    // bare digit runs (ids, zips) must be long to count as phones
    if (!/[\s().\-+]/.test(t) && digits.length < 9) return false;
    return true;
  };
  const looksDomain = (s) => {
    const t = s.trim();
    if (t.length > 60 || /\s/.test(t)) return false;
    if (/^(www\.)?(google|gstatic|googleusercontent)\./i.test(t)) return false;
    if (NOT_A_SITE.has(t.toLowerCase())) return false;
    return DOMAIN_RX.test(t) && /\.[a-z]{2,}/i.test(t);
  };
  const looksHours = (s) => {
    const t = s.trim();
    if (t.includes('⋅') || t.includes('· ·')) return true;
    // standalone clock fragment ("5 PM", "9:30 AM") — Google renders
    // "Closes soon · 5 PM" as separate fragments and the bare "5 PM" used
    // to end up as the row's ADDRESS (real CSV bug, Dell Exclusive Store)
    if (/^\d{1,2}(:\d{2})?\s*(am|pm)\.?$/i.test(t)) return true;
    return /\b(open|closed|opens|closes|24 hours|open 24 hours|temporarily closed|permanently closed)\b/i.test(t)
      && /\d|hour|24|closed|soon/i.test(t);
  };
  const looksClosed = (s) => /permanently closed|temporarily closed/i.test(s);

  // Junk chars trimmed from card text edges: separators, zero-width/invisible
  // chars and Google's inline icon glyphs (private use area U+E000–U+F8FF).
  const JUNK_RX_SRC = '[\\s\\u00a0\\u200b-\\u200f\\ufeff\\ue000-\\uf8ff' +
    '\\u00b7\\u2022\\u2027\\u2219\\u22c5\\u30fb·⋅•]';
  const TRIM_JUNK_START = new RegExp('^' + JUNK_RX_SRC + '+');
  const TRIM_JUNK_END = new RegExp(JUNK_RX_SRC + '+$');
  const SEPARATOR_JUNK_ONLY = new RegExp('^' + JUNK_RX_SRC + '*$');
  const trimJunk = (s) => String(s == null ? '' : s)
    .replace(TRIM_JUNK_START, '').replace(TRIM_JUNK_END, '').trim();

  // street-only line like "991 Oak St" (no city / comma — common in the
  // current Google Maps card layout)
  const looksStreetOnly = (s) => {
    const t = s.trim();
    if (t.includes(',') || t.length > 40) return false;
    if (!/^\d+[\s-]+[A-Za-z]/.test(t)) return false;
    const words = t.split(/\s+/);
    if (words.length < 2 || words.length > 5) return false;
    return /[A-Za-z]/.test(words[words.length - 1]);
  };

  // Plus-code fragment ("WJCV+GQC", "WM92+99") — a location grid code, never
  // a category. A card that renders the plus code before the category used
  // to make it WIN the category score (short + Title-Case beats "Coffee
  // shop") and the CSV's Category column literally said "WJCV+GQC".
  const PLUS_CODE_RX = /^[A-Z0-9]{2,5}\+[A-Z0-9]{2,4}$/;
  // Unanchored variant: plus codes ride INSIDE bigger fragments
  // ("WJJV+C3P, Malwal Road", "WJP7+G8H <name>, Jhoke Rd") — the code is
  // pulled out (only plus-code source when no deep scan runs) and the rest
  // keeps being classified.
  const PLUS_ANY_RX = /[A-Z0-9]{2,5}\+[A-Z0-9]{2,4}/;

  // Street / landmark descriptor that belongs to the address, not the
  // category or Types column ("Church Rd, Cantonment Area", "GT Rd, near
  // Pilot Chowk", "Shop No 58 Bazar No 3"). These fragments used to flood
  // the CSV's Types column as pseudo-categories.
  const STREET_WORDS_RX = /\b(rd|road|st|street|chowk|bazar|bazaar|market|colony|nagar|mandi|marg|gali|lane|plaza|complex|emporio|opp\b|opposite|near|behind|beside|cantt|cantonment|area|sector|block|phase|basti|enclave|adda|chungi|octroi|sadar|vihar|gate|bridge|mandir|masjid|gurdwara|temple|church|highway|tower|chambers|bhawan|bhavan)\b/i;
  // State / country tail of an address ("…, Punjab 152001") — a bare
  // "Punjab" fragment must never become the Category either.
  const AREA_WORDS_RX = /\b(punjab|haryana|himachal|uttarakhand|rajasthan|gujarat|maharashtra|karnataka|kerala|bihar|odisha|assam|jharkhand|chhattisgarh|delhi|india)\b/i;
  const looksAddressFragment = (frag) =>
    /^\d+\s*[A-Za-z,]/.test(frag) ||          // "131A, Church Rd…", "7, Firozpur…"
    /\bno\.?\s*\d+\b/i.test(frag) ||          // "Shop No 58", "Chungi no.8"
    /\b\d{6}\b/.test(frag) ||                 // "…, Punjab 152001"
    AREA_WORDS_RX.test(frag) ||
    // coded plot / ward / khasra numbers ("B-V-879/1", "No364/7") — real
    // Jagraon rows carried them in the Types column
    /^[A-Za-z][A-Za-z-]*\d[A-Za-z\d-]*(?:[/\-][A-Za-z\d-]+)+$/.test(frag.trim()) ||
    // v2.4.3: coded HOUSE numbers that START with digits ("620-R", "14/1",
    // "37-D", "339/4A", "12/B", "2575/13", bare "84") — 29 Ludhiana rows
    // exported them into the Types column while Address stayed empty. A
    // short digits(+letter/digit suffix) fragment with no category noun is
    // address material. Deliberately rejects ratings ("4.6" has a dot),
    // PINs (6 digits), hours and prices.
    /^\d{1,5}(?:\s?[-/]\s?[A-Za-z\d]{1,4})?$/.test(frag.trim()) ||
    (STREET_WORDS_RX.test(frag) && frag.split(/\s+/).length >= 2);

  // How "category-like" a fragment is. Real categories are short Title Case
  // phrases ("Coffee shop"); editorial descriptions are long sentences
  // ("Hip cafe for gourmet coffee & pastries").
  const catScore = (frag) => {
    const words = frag.split(/\s+/);
    let s = 0;
    if (words.length <= 3) s += 3;
    else if (words.length === 4) s += 1;
    else s -= 2;
    if (frag.length <= 24) s += 1;
    else if (frag.length > 32) s -= 1;
    const capped = words.filter((w) => /^[A-Z]/.test(w)).length;
    if (words.length && (capped / words.length) >= 0.6) s += 1;
    return s;
  };

  /* v2.4.0 — locality vs. category discrimination (proven on the 79-row
   * Jagraon xlsx: Category cells held "Near", "SH51", "Kukar Chounk" and
   * "Agwar Lopon"). Google shows the NEIGHBOURHOOD line ("Kukar Chounk",
   * "Agwar Lopon") under the name on cards that carry no category at all;
   * sub-addresses like "Near" and road codes like "SH51" leaked through the
   * older guards. Real Google categories end in a TYPE NOUN (shop, store,
   * clinic, restaurant …) or sit in the extension's own category list —
   * locality names are proper nouns with no type noun. */
  const CATEGORY_NOUN_RX = /\b(shop|store|mall|market|salon|spa|studio|clinic|hospital|pharmacy|chemists?|restaurant|hotel|cafe|café|bakery|bakeries|gym|fitness|school|academy|institute|college|university|library|museum|park|cinema|theatre|theater|agency|office|services?|centre|center|court|club|bar|lounge|dhaba|lodge|hostel|resort|bank|atms?|temple|church|mosque|gurdwara|kitchen|house|home|hub|point|garage|workshop|repair|repairs|tailor|tailors|barber|laundry|courier|travels?|turf|groomer|grooming|vet|veterinary|dentist|doctor|physician|physio|optician|diagnostic|labs?|laboratory|warehouse|depot|showroom|emporium|boutique|palace|hall|gallery|dining|food|estate|parlour|parlor|nursery|pump|rentals?|catering|consultant|consultancy|works|farm|dairy|supermarket|wholesaler|wholesale|retailer|distributor|supplier|cafe|atelier)\b/i;
  // "SH51", "NH-5", "MDR3" — state/national/district road codes are
  // sub-address text, never a category ("SH51" was SHREE ROOP STORE's
  // Category in the Jagraon file).
  const isRoadCode = (frag) => /^[A-Za-z]{1,4}\s?-?\s?\d{1,3}[A-Za-z]?$/.test(frag.trim());
  // A LONE street word ("Near" — Calcutta Cloth House's Category in the
  // Jagraon file) — looksAddressFragment only judges multi-word fragments.
  const isLoneStreetWord = (frag) =>
    frag.split(/\s+/).length === 1 && STREET_WORDS_RX.test(frag);
  // All-Title-Case multi-word fragment with no category noun and no match in
  // the extension's own category vocabulary — a neighbourhood / place name
  // ("Kukar Chounk", "Agwar Lopon"), i.e. address material.
  const looksLikeLocality = (frag) => {
    if (CATEGORY_NOUN_RX.test(frag)) return false;
    const vocab = (G.DEFAULT_CATEGORIES || []).map((c) => c.toLowerCase());
    if (vocab.indexOf(frag.toLowerCase()) !== -1) return false;
    const words = frag.split(/\s+/).filter((w) => /[A-Za-z]/.test(w));
    if (words.length < 2 || words.length > 4) return false;
    return words.every((w) => /^[A-Z0-9]/.test(w));
  };

  // Classify the text lines of a result card into structured fields.
  // v2.3.2: plus codes are CAPTURED (out.plusCode) even when they ride
  // inside bigger fragments; a line carrying a postal PIN is treated as one
  // address line instead of being split into category candidates; bare
  // house numbers ("6") and street fragments are address material; "Closes
  // soon · 5 PM" lands in Hours. Every rule below is driven by a real bug
  // row in the user's reference CSV.
  Gp.classifyLines = function (linesRaw, opts) {
    opts = opts || {};
    const nameLc = (opts.name || '').trim().toLowerCase();
    const out = {
      rating: null, reviews: null, category: null, types: null, price: null,
      address: null, phone: null, website: null, websiteText: null,
      status: 'Operational', hours: null, plusCode: null, extra: [],
      _addrParts: []
    };
    const lines = (linesRaw || []).map((l) => G.u.strip(l)).filter(Boolean)
      .filter((l) => !nameLc || l.toLowerCase() !== nameLc);
    const fragPool = [];
    for (const line of lines) {
      if (looksClosed(line)) {
        out.status = /permanently/i.test(line) ? 'Permanently closed' : 'Temporarily closed';
        continue;
      }
      // A line that ENDS with a postal PIN (and is not a phone number) is an
      // ADDRESS line — keep it whole. Splitting "Cantonment Area, Ferozepur
      // Cantt, Firozpur, Punjab 152001" into fragments used to put
      // "Cantonment Area" into the Category column of cards that have no
      // category at all (SHOP NO 69, Shop no.19).
      // v2.3.3: the test used to be "contains any 6-digit run" — a card
      // status line like "Open · Closes 8 PM · 094639 47850, Regal market…"
      // carries the 6-digit run "094639" INSIDE the phone and was diverted
      // wholesale into the Address cell, phone and all. A real PIN sits at
      // the END of the line, so anchor the rule there.
      if (/(?:^|\s)\d{6}[\s,.]*$/.test(line) && !looksPhone(line)) {
        out._addrParts.push(line);
        continue;
      }
      for (let frag of line.split(/\s·\s|\s⋅\s|\u00b7/)) {
        frag = trimJunk(frag);
        // v2.4.2: Google renders section labels with a trailing colon
        // ("On the menu:") — strip it so the label matches UI_LABEL_RX
        // instead of sliding into the category candidates
        frag = frag.replace(/[\u003a\uff1a]\s*$/, '').trim();
        if (!frag) continue;
        // A fragment that IS the business name (fused "Name · Category" line)
        // used to out-score the real category and echo the name into the
        // Category column ("Nirmal And Sons" -> Category "Nirmal And Sons",
        // 5 rows in the Jagraon file).
        if (nameLc && frag.toLowerCase() === nameLc) continue;
        // Review excerpts shown on the card ("Got my ITR filed within 1 hour
        // and smoothly.") are neither a category nor a service option — they
        // flooded the Types column (358 cells in the Jagraon file).
        if (/^[\u201c"'].+[\u201d"']$/.test(frag) ||
          (/^[A-Za-z][^.!?]{24,}[.!?]$/.test(frag) && frag.split(/\s+/).length >= 5)) {
          continue;
        }
        // Plus codes travel inside bigger fragments too ("WJJV+C3P, Malwal
        // Road") — pull the code out and keep classifying the remainder.
        if (PLUS_ANY_RX.test(frag)) {
          if (!out.plusCode) out.plusCode = (frag.match(PLUS_ANY_RX) || [])[0];
          frag = trimJunk(frag.replace(PLUS_ANY_RX, ' ')
            .replace(/^[\s,.·⋅-]+/, '').replace(/[\s,.·⋅-]+$/, ''));
          if (!frag) continue;
        }
        // A fused fragment that STARTS with the business name ("Lakhwinder
        // Fruit Shop, Jhoke Rd") loses the name; the rest is street text.
        if (nameLc && frag.length > nameLc.length &&
          frag.toLowerCase().startsWith(nameLc) &&
          /[\s,.·⋅]/.test(frag.charAt(nameLc.length))) {
          frag = trimJunk(frag.slice(nameLc.length).replace(/^[\s,.·⋅-]+/, ''));
          if (!frag) continue;
        }
        // v2.3.3: a fused "phone, address" fragment ("094639 47850, Regal
        // market, NEAR, JHANSI RANI CHOWNK") failed looksPhone because of
        // the letters and was swallowed whole by the address rules — the
        // Phone column stayed empty (741 lost phones in the Jagraon file).
        // Split the phone head off; the remainder classifies on its own.
        if (frag.includes(',')) {
          let guard = 0;
          while (guard++ < 3) {
            const cut = frag.indexOf(',');
            if (cut === -1) break;
            const head = trimJunk(frag.slice(0, cut));
            const tail = trimJunk(frag.slice(cut + 1));
            if (!head || !looksPhone(head)) break;
            fragPool.push(head);
            frag = tail;
          }
          frag = trimJunk(frag);
          if (!frag) continue;
        }
        fragPool.push(frag);
      }
    }
    const used = new Set();
    const catCandidates = [];
    for (const frag of fragPool) {
      if (!frag || frag === '·' || frag === '⋅' ||
        BUTTON_WORDS.has(frag.toLowerCase()) || UI_LABEL_RX.test(frag) ||
        BADGE_WORDS.has(frag.toLowerCase())) continue;
      // rating + reviews like "4.6(1,234)" / "4,6" / "4.6" / "(1,234)"
      const rr = frag.match(/^(\d+[.,]\d+)\s*\(?\s*([\d.,]+)\s*\)?$/);
      if (!used.has('rating') && rr) {
        out.rating = parseFloat(rr[1].replace(',', '.'));
        // v2.6.2: mark reviews USED here too — the standalone-number rule
        // below ran when reviews was unset, so a card like
        // "4.6 (22)" + a following numeric line ("6" of a street address)
        // OVERWROTE the real review count with the next line's number.
        const rv = parseInt(rr[2].replace(/[.,\s]/g, ''), 10);
        if (rv > 0) { out.reviews = rv; used.add('reviews'); }
        used.add('rating'); continue;
      }
      const rOnly = frag.match(/^(\d+[.,]\d+)$/);
      if (!used.has('rating') && rOnly) {
        out.rating = parseFloat(rOnly[1].replace(',', '.'));
        used.add('rating'); continue;
      }
      const revOnly = frag.match(/^\(?\s*([\d][\d.,]*)\s*\)?$/);
      if (!used.has('reviews') && revOnly && out.rating !== null) {
        out.reviews = parseInt(revOnly[1].replace(/[.,\s]/g, ''), 10) || null;
        used.add('reviews'); continue;
      }
      // price band $..$$$$ or ₹.. etc (currency symbol repeated)
      if (/^[$₹£€¥]{1,4}$/.test(frag)) { out.price = frag; used.add('price'); continue; }
      // v2.3.3: price RANGE pills ("₹800–1,000", "₹1–200") used to flood the
      // Types column (106 cells in the Jagraon file) — route them to Price.
      if (/^[$₹£€¥]?\s?\d[\d,]*(?:\.\d+)?\s*[-\u2013]\s*[$₹£€¥]?\s?\d[\d,]*(?:\.\d+)?$/.test(frag)) {
        if (!used.has('price')) { out.price = frag; used.add('price'); }
        continue;
      }
      if (looksHours(frag)) { out.hours = out.hours ? (out.hours + ' · ' + frag) : frag; continue; }
      if (looksPhone(frag)) { out.phone = frag; continue; }
      if (looksDomain(frag)) { out.websiteText = frag; continue; }
      // address heuristics: full comma address, or street-only line
      if (!used.has('address') && /[a-zA-Z]/.test(frag) && !looksDomain(frag)) {
        if (frag.includes(',')) {
          const addrScore =
            (/\d+[\s,]+[A-Za-z]/.test(frag) ? 2 : 0) +      // street number
            (/\b[A-Z]{2}\s+\d{5}\b/.test(frag) ? 3 : 0) +  // US state+zip
            (/\d{4,5}\s*[A-Za-z]{2,}/.test(frag) ? 2 : 0) +
            (frag.split(',').length >= 2 ? 1 : 0);
          if (addrScore >= 2) { out.address = frag; used.add('address'); continue; }
        } else if (looksStreetOnly(frag)) {
          out.address = frag; used.add('address'); continue;
        }
      }
      // Bare house numbers ("6", "07") and street / landmark fragments are
      // ADDRESS material — remembered for the final address merge. They used
      // to win the category score ("6" beat "Health and beauty shop") or
      // flood the Types column ("7", "Church Rd").
      if (/^\d+[\s,.]*$/.test(frag) || looksAddressFragment(frag)) {
        out._addrParts.push(frag);
        continue;
      }
      // attribute pills ("On-site services", "No-contact delivery") are
      // Types material, never the Category (see SERVICE_OPTION_RX above)
      if (SERVICE_OPTION_RX.test(frag)) {
        if (frag.length <= 48 && !out.extra.includes(frag)) out.extra.push(frag);
        continue;
      }
      // category fallback: short alpha text (never plus codes or street
      // descriptors — those belong to Plus Code / Address).
      // v2.4.0 guards — road codes ("SH51"), lone street words ("Near")
      // and all-Title-Case locality lines ("Kukar Chounk", "Agwar Lopon")
      // are place/position text, not categories: they become address
      // material instead of the Category cell.
      if (!catCandidates.some((c) => c.frag === frag) && frag.length <= 48 && /^[^()]+$/.test(frag) &&
        !/\d{3,}/.test(frag) && !PLUS_CODE_RX.test(frag) && !looksAddressFragment(frag)) {
        if (isRoadCode(frag) || isLoneStreetWord(frag) || looksLikeLocality(frag)) {
          out._addrParts.push(frag);
          continue;
        }
        catCandidates.push({ frag, score: catScore(frag) });
        continue;
      }
      if (frag.length <= 48 && !PLUS_CODE_RX.test(frag) && !looksAddressFragment(frag)) {
        out.extra.push(frag);
      }
    }
    if (catCandidates.length) {
      // highest score wins; ties -> earliest in card
      catCandidates.forEach((c, i) => { c.i = i; });
      catCandidates.sort((a, b) => (b.score - a.score) || (a.i - b.i));
      out.category = catCandidates[0].frag;
      for (const c of catCandidates.slice(1)) {
        if (!out.extra.includes(c.frag)) out.extra.push(c.frag);
      }
    }
    // Merge the address parts (house numbers, street fragments, PIN lines)
    // into one address string, dropping parts the string already contains.
    // "7, Suzi Bazar" + "Cantonment Area, Ferozepur Cantt, Firozpur, Punjab
    // 152001" becomes the FULL address instead of losing the second line.
    if (out._addrParts.length) {
      let addr = out.address || '';
      for (let part of out._addrParts) {
        part = trimJunk(String(part).replace(/,+$/, ''));
        if (!part) continue;
        if (!addr) { addr = part; continue; }
        const al = addr.toLowerCase(), pl = part.toLowerCase();
        if (al.indexOf(pl) !== -1) continue;                    // already there
        if (pl.indexOf(al) !== -1) { addr = part; continue; }   // richer form
        addr += ', ' + part;
      }
      out.address = addr || null;
      out._addrParts = [];
    }
    // v2.4.0: a category that is contained VERBATIM in the row's own address
    // is a locality that slipped past the guards (Google shows the
    // neighbourhood both as the sub-title line and inside the address) —
    // demote it to Types, never invent a Category from address text.
    if (out.category && out.address &&
      out.address.toLowerCase().indexOf(out.category.toLowerCase()) !== -1) {
      if (!out.extra.includes(out.category)) out.extra.push(out.category);
      out.category = null;
    }
    if (out.extra.length) out.types = out.extra.slice(0, 4).join(' · ');
    return out;
  };

  // Extract visible text lines from a feed card, grouped by block element,
  // skipping everything inside links/buttons (action labels, websites).
  // Text parts inside one block are joined with " · " so the classifier can
  // split them into fragments (Google renders separators as aria-hidden
  // spans, and a detached clone's innerText degrades to textContent).
  Gp.extractCardLines = function (item) {
    const SKIP_TAGS = { A: 1, BUTTON: 1, IMG: 1, SVG: 1, SCRIPT: 1, STYLE: 1, NOSCRIPT: 1 };
    const BLOCK_TAGS = { DIV: 1, P: 1, LI: 1, H1: 1, H2: 1, H3: 1, H4: 1, H5: 1, H6: 1, SECTION: 1 };
    const lines = [];
    const order = [];
    const map = new Map(); // block element -> text parts
    const blockOf = (el) => {
      let n = el;
      while (n && n !== item) {
        if (BLOCK_TAGS[n.tagName]) return n;
        n = n.parentElement;
      }
      return item;
    };
    const walker = document.createTreeWalker(item, NodeFilter.SHOW_TEXT, {
      acceptNode: (node) => {
        let n = node.parentElement;
        while (n && n !== item) {
          if (SKIP_TAGS[n.tagName]) return NodeFilter.FILTER_REJECT;
          n = n.parentElement;
        }
        if (node.parentElement && SKIP_TAGS[node.parentElement.tagName]) return NodeFilter.FILTER_REJECT;
        return NodeFilter.FILTER_ACCEPT;
      }
    });
    // text that is only separators / invisible characters / icon glyphs
    let node;
    while ((node = walker.nextNode())) {
      const t = trimJunk((node.textContent || '').replace(/\s+/g, ' '));
      if (!t || SEPARATOR_JUNK_ONLY.test(t)) continue;
      const block = blockOf(node.parentElement);
      if (!map.has(block)) { map.set(block, []); order.push(block); }
      map.get(block).push(t);
    }
    for (const b of order) {
      const line = trimJunk(map.get(b).join(' · ').replace(/\s+/g, ' ').trim()
        .replace(/\s*·\s*·\s*/g, ' · '));
      if (line && line !== '·') lines.push(line);
    }
    return lines;
  };

  // Extract a candidate from one feed card element.
  Gp.cardFromElement = function (anchor) {
    try {
      const href = anchor.getAttribute('href');
      const p = Gp.placeHref(href);
      if (!p) return null;
      const item = anchor.closest('div[role="feed"] > div') || anchor.parentElement || anchor;

      // name: aria-label of the place link, else heading-like child
      let name = (anchor.getAttribute('aria-label') || '').trim();
      if (!name) {
        const h = item.querySelector('.fontHeadlineSmall, [role="heading"], h2, h3');
        name = h ? G.u.strip(h.textContent) : '';
      }
      if (!name) {
        const altImg = item.querySelector('img[alt]');
        const alt = altImg ? G.u.strip(altImg.getAttribute('alt')) : '';
        if (alt && alt.length > 2 && !/^(photo|logo)/i.test(alt)) name = alt;
      }
      // NFKC: math-bold Google titles ("\u{1D5D9}\u{1D5E5}\u{1D5E6}\u{1D5E1}\u{1D5E2}\u{1D5E4}\u{1D5EA} …") must
      // not enter the export / dedupe as unreadable code points
      name = G.normalizeDisplayName(name);
      if (!name) return null;

      const lines = Gp.extractCardLines(item);
      const c = Gp.classifyLines(lines, { name });

      // direct attributes beat text heuristics
      let website = null;
      try {
        const w = item.querySelector('a[data-item-id^="authority"]');
        if (w) {
          const wh = w.getAttribute('href') || '';
          if (/^https?:\/\//i.test(wh) && !/google\./i.test(wh)) website = wh;
          else if (!c.websiteText) c.websiteText = G.u.strip(w.textContent);
        }
      } catch (e) { /* ignore */ }
      if (!website && c.websiteText) {
        // only build a URL from something that actually looks like a domain —
        // "menu", "call", "N/A" etc. must NOT become https://menu
        if (/^https?:\/\//i.test(c.websiteText)) website = c.websiteText;
        else if (looksDomain(c.websiteText)) website = 'https://' + c.websiteText;
      }
      let phone = null;
      try {
        const tel = item.querySelector('a[href^="tel:"], a[data-item-id^="phone"]');
        if (tel) {
          const th = tel.getAttribute('href') || '';
          if (th.startsWith('tel:')) phone = th.replace(/^tel:/, '').trim();
          else if (tel.getAttribute('data-item-id') && tel.getAttribute('data-item-id').startsWith('phone')) {
            phone = G.u.strip(tel.textContent);
          }
        }
      } catch (e) { /* ignore */ }
      if (!phone && c.phone) phone = c.phone;
      const phoneAria = item.querySelector('[aria-label^="Phone:"]');
      if (!phone && phoneAria) {
        const t = (phoneAria.getAttribute('aria-label') || '').replace(/^Phone:\s*/i, '');
        if (looksPhone(t)) phone = t;
      }

      return {
        name,
        searchCategory: null,        // filled by orchestrator
        category: c.category || null,
        types: c.types || null,
        rating: c.rating,
        reviews: c.reviews,
        price: c.price || null,
        address: c.address || null,
        phone: phone || null,
        website: website || null,
        status: c.status,
        hours: c.hours || null,
        plusCode: c.plusCode || null,   // feed-card plus code (v2.3.2)
        lat: p.lat, lng: p.lng, coordSrc: p.coordSrc,
        placeId: p.placeId || null,   // never fabricate "name:…" ids here
        url: p.url,
        matchedQueries: []
      };
    } catch (e) {
      return null;
    }
  };

  // Read structured data from an open place detail panel.
  Gp.readDetailPanel = function () {
    const out = {};
    const q = (sel) => document.querySelector(sel);
    try {
      const addr = q('button[data-item-id="address"], [data-item-id="address"]');
      if (addr) {
        let t = G.u.strip(addr.getAttribute('aria-label') || addr.textContent || '');
        t = t.replace(/^address:\s*/i, '');
        if (t) out.address = t;
      }
      const ph = q('button[data-item-id^="phone:"], button[data-item-id="phone"], [data-item-id^="phone"]');
      if (ph) {
        let t = G.u.strip(ph.getAttribute('aria-label') || ph.textContent || '');
        t = t.replace(/^phone:\s*/i, '');
        if (looksPhone(t)) out.phone = t;
      }
      const web = q('a[data-item-id="authority"], a[data-item-id^="authority"]');
      if (web) {
        const wh = web.getAttribute('href') || '';
        if (/^https?:\/\//i.test(wh) && !/google\./i.test(wh)) out.website = wh;
      }
      const oloc = q('[data-item-id="oloc"]');
      if (oloc) {
        let t = G.u.strip(oloc.getAttribute('aria-label') || oloc.textContent || '');
        t = t.replace(/^plus code:\s*/i, '');
        const m = t.match(/[A-Z0-9]{4}\+[A-Z0-9]{2,3}/);
        if (m) t = m[0];
        if (t) out.plusCode = t;
      }
      // A business that only reveals "Permanently closed" on its place page
      // (not on the feed card) must still be skipped by the closed filter.
      out.status = Gp.closedStatus() || null;
    } catch (e) { /* ignore */ }
    return out;
  };

  /* Closed label of the open place page ("Permanently/Temporarily closed").
   * Only read on a /maps/place/ URL: on a search page the same phrases can
   * belong to OTHER cards in the feed, which would wrongly drop a live shop. */
  Gp.closedStatus = function () {
    if (!/\/maps\/place\//.test(location.pathname)) return '';
    const scope = document.querySelector('[role="main"]');
    if (!scope) return '';
    for (const el of scope.querySelectorAll('span, div')) {
      const t = G.u.strip(el.textContent).toLowerCase();
      if (!t || t.length > 40) continue;
      if (i18nExact(G.i18n.closedPerm, t)) return 'Permanently closed';
      if (i18nExact(G.i18n.closedTemp, t)) return 'Temporarily closed';
    }
    return '';
  };

  /* ------------------------------ CSV --------------------------------- */
  G.csv = {
    /* CSV-cell escaping. Besides quoting, neutralize spreadsheet formula
     * injection: a cell starting with = + - @ can execute in Excel/Sheets
     * (e.g. a business named "-1+1" or "=HYPERLINK(...)").
     * Exemptions so data columns stay usable:
     *   - pure numbers ("-75.47058") — Excel parses them as numbers
     *   - phone-like values ("+91 98765 43210") — digits/spaces/punctuation
     *     only, never a formula; E.164 WhatsApp numbers must stay clean */
    field: function (v) {
      if (v === null || v === undefined) return '';
      let s = String(v);
      if (s === 'null' || s === 'undefined') s = '';
      // v2.5.1: control characters other than tab/CR/LF are junk from scraped
      // text and corrupt the cell in Excel/Sheets — strip them. CR/LF stay:
      // they are legal inside a quoted CSV field and carry meaning.
      if (/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/.test(s)) {
        s = s.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '');
      }
      // Excel/Sheets ignore leading whitespace (space, tab, CR, LF) before a
      // formula, so inspect the value after stripping it.
      const lead = s.replace(/^[\s]+/, '');
      // trusted text wrapper from textPhone(): a bare "+919…" is parsed as a
      // NUMBER by Excel/Sheets and re-saved as 9.19878E+11 (country code and
      // digits lost); ="…" evaluates back to the exact string.
      if (/^="\+\d{6,15}"$/.test(lead)) return '"' + s.replace(/"/g, '""') + '"';
      // v2.3.3: a BARE E.164 value that reaches the CSV without the
      // textPhone() wrapper (future code paths, manual edits) must still be
      // wrapped — Excel evaluates "+918037896791" as arithmetic and 289
      // numbers in the Jagraon file died as 9.18038E+11.
      if (/^\+\d{10,15}$/.test(lead)) s = '="' + s + '"';
      const pureNumber = /^[-+]?\d+(\.\d+)?$/.test(lead);
      const phoneLike = /^\+\d[\d\s().-]*$/.test(lead);
      const formula = /^[=+@]/.test(lead) ||
        (/^-/.test(lead) && !/^-?\d+(\.\d+)?$/.test(lead));
      if (!pureNumber && !phoneLike && formula) {
        s = "'" + s; // leading apostrophe: Excel/Sheets render it as text
      }
      if (/[",\r\n]/.test(s)) s = '"' + s.replace(/"/g, '""') + '"';
      return s;
    },
    /* A bare E.164 value ("+91987800243") is parsed as a NUMBER by Excel and
     * Google Sheets and later re-saved as "9.19878E+11" — the country code
     * and most digits vanish. Wrap it in a text formula the spreadsheets
     * evaluate back to the exact string. */
    textPhone: function (e164) {
      return e164 ? '="' + String(e164) + '"' : '';
    },
    /* A card href is a RELATIVE "/maps/place/…" path — in Excel/Sheets that
     * is a dead link. Always export a clickable absolute URL. */
    mapsUrl: function (href) {
      const s = String(href || '');
      if (!s) return '';
      if (/^https?:\/\//i.test(s)) return s;
      return 'https://www.google.com' + (s.charAt(0) === '/' ? s : '/' + s);
    },
    toCSV: function (headers, rows) {
      const q = G.csv.field;
      const lines = [headers.map(q).join(',')];
      for (const r of rows) lines.push(r.map(q).join(','));
      return '\uFEFF' + lines.join('\r\n') + '\r\n';
    },

    /* ------------------------------ XLSX --------------------------------
     * Native Excel (.xlsx) export — the user-facing answer to the phone
     * corruption their converter produced (leads_20261217-0113.xlsx stored
     * every phone as a NUMBER: the CSV's =\"+91…\" text formulas got
     * evaluated on the way to xlsx and the leading + was lost forever). A
     * real xlsx keeps phones as TEXT cells — no formula trick needed and no
     * conversion round-trip can mangle them.
     *
     * Zero dependencies: a minimal OpenXML writer (inline strings — no
     * sharedStrings part) inside a STORE-method ZIP. STORE keeps the writer
     * tiny (no DEFLATE); lead sheets are far below the size where
     * compression would matter. Excel / Sheets / LibreOffice all open it.
     * ------------------------------------------------------------------ */
    _crcTable: null,
    _crc32: function (u8) {
      if (!G.csv._crcTable) {
        const t = new Uint32Array(256);
        for (let n = 0; n < 256; n++) {
          let c = n;
          for (let k = 0; k < 8; k++) c = (c & 1) ? (0xEDB88320 ^ (c >>> 1)) : (c >>> 1);
          t[n] = c >>> 0;
        }
        G.csv._crcTable = t;
      }
      let c = 0xFFFFFFFF;
      for (let i = 0; i < u8.length; i++) c = G.csv._crcTable[(c ^ u8[i]) & 0xFF] ^ (c >>> 8);
      return (c ^ 0xFFFFFFFF) >>> 0;
    },
    /* ZIP container with STORE entries. files: [{ name, data: Uint8Array }]
     * -> one Uint8Array (local headers + data, central directory, EOCD). */
    _zip: function (files) {
      const enc = new TextEncoder();
      const parts = [], central = [];
      let offset = 0;
      // fixed DOS timestamp (2026-01-01) — zips store local time, and a
      // constant keeps the bytes deterministic for the self-check
      const dosDate = ((2026 - 1980) << 9) | (1 << 5) | 1, dosTime = 0;
      for (const f of files) {
        const name = enc.encode(f.name);
        const data = f.data;
        const crc = G.csv._crc32(data);
        const h = new Uint8Array(30 + name.length);
        const hv = new DataView(h.buffer);
        hv.setUint32(0, 0x04034b50, true);   // local file header signature
        hv.setUint16(4, 20, true);           // version needed: 2.0
        hv.setUint16(6, 0x0800, true);       // flags: UTF-8 file names
        hv.setUint16(8, 0, true);            // method: STORE
        hv.setUint16(10, dosTime, true);
        hv.setUint16(12, dosDate, true);
        hv.setUint32(14, crc, true);
        hv.setUint32(18, data.length, true); // compressed size
        hv.setUint32(22, data.length, true); // uncompressed size
        hv.setUint16(26, name.length, true);
        hv.setUint16(28, 0, true);           // extra length
        h.set(name, 30);
        parts.push(h, data);
        const c = new Uint8Array(46 + name.length);
        const cv = new DataView(c.buffer);
        cv.setUint32(0, 0x02014b50, true);   // central directory signature
        cv.setUint16(4, 20, true);           // version made by
        cv.setUint16(6, 20, true);           // version needed
        cv.setUint16(8, 0x0800, true);
        cv.setUint16(10, 0, true);           // method: STORE
        cv.setUint16(12, dosTime, true);
        cv.setUint16(14, dosDate, true);
        cv.setUint32(16, crc, true);
        cv.setUint32(20, data.length, true);
        cv.setUint32(24, data.length, true);
        cv.setUint16(28, name.length, true);
        // extra / comment / disk / internal attrs stay zero
        cv.setUint32(38, 0, true);           // external attributes
        cv.setUint32(42, offset, true);      // local header offset
        c.set(name, 46);
        central.push(c);
        offset += h.length + data.length;
      }
      let cdSize = 0;
      for (const c of central) cdSize += c.length;
      const end = new Uint8Array(22);
      const ev = new DataView(end.buffer);
      ev.setUint32(0, 0x06054b50, true);     // EOCD signature
      ev.setUint16(8, central.length, true); // entries on this disk
      ev.setUint16(10, central.length, true);// entries total
      ev.setUint32(12, cdSize, true);
      ev.setUint32(16, offset, true);        // central directory offset
      const out = new Uint8Array(offset + cdSize + 22);
      let pos = 0;
      for (const p of parts) { out.set(p, pos); pos += p.length; }
      for (const c of central) { out.set(c, pos); pos += c.length; }
      out.set(end, pos);
      return out;
    },
    _xlsxEsc: function (s) {
      // NOTE: '/' must NOT be in this set — it needs no escaping inside XML
      // text nodes, and an unmapped character would stringify as "undefined"
      // v2.5.1: XML 1.0-illegal control characters (NUL, 0x01-0x08, 0x0B,
      // 0x0C, 0x0E-0x1F) are stripped first — a scraped name/address carrying
      // one made the whole workbook unreadable ("invalid XML"). Tab, CR and
      // LF are legal XML text and stay.
      return String(s)
        .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '')
        .replace(/[&<>"']/g, (c) => (
          { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' }[c]));
    },
    _xlsxColName: function (i) { // 0 -> A, 26 -> AA …
      let s = '';
      i++;
      while (i > 0) {
        const m = (i - 1) % 26;
        s = String.fromCharCode(65 + m) + s;
        i = Math.floor((i - 1) / 26);
      }
      return s;
    },
    /* headers: string[]; rows: (string|number|null)[][]. Returns a
     * Uint8Array .xlsx workbook with one sheet ("Leads"), a frozen bold
     * header row and auto-sized columns. Phones arrive as the CSV
     * textPhone() wrapper (\"=\"+91…\") and are UNWRAPPED into plain text
     * cells — an xlsx cell's type is declared, not guessed, so Excel has
     * nothing to evaluate. */
    toXLSX: function (headers, rows) {
      const esc = G.csv._xlsxEsc, colName = G.csv._xlsxColName;
      // column widths from the header + a sample of rows (clamped 8..42)
      const widths = headers.map((h) => String(h == null ? '' : h).length);
      const sample = Math.min(rows.length, 300);
      for (let r = 0; r < sample; r++) {
        const row = rows[r];
        for (let i = 0; i < headers.length && i < row.length; i++) {
          if (row[i] == null) continue;
          const L = String(row[i]).length;
          if (L > widths[i]) widths[i] = L;
        }
      }
      const colsXml = widths.map((w, i) =>
        '<col min="' + (i + 1) + '" max="' + (i + 1) + '" width="' +
        Math.min(Math.max(w + 2, 8), 42) + '" customWidth="1"/>').join('');
      // header row: style s="1" = bold (see styles.xml)
      let headerCells = '';
      for (let i = 0; i < headers.length; i++) {
        headerCells += '<c r="' + colName(i) + '1" s="1" t="inlineStr"><is><t xml:space="preserve">' +
          esc(headers[i] == null ? '' : headers[i]) + '</t></is></c>';
      }
      const rowXmls = ['<row r="1" ht="20" customHeight="1">' + headerCells + '</row>'];
      for (let rIdx = 0; rIdx < rows.length; rIdx++) {
        const rNo = rIdx + 2;
        const row = rows[rIdx];
        let cells = '';
        for (let i = 0; i < row.length; i++) {
          const v = row[i];
          if (v === null || v === undefined || v === '') continue;
          const ref = colName(i) + rNo;
          if (typeof v === 'number' && Number.isFinite(v)) {
            cells += '<c r="' + ref + '"><v>' + v + '</v></c>';
          } else {
            let s = String(v);
            // unwrap the CSV-only textPhone() wrapper into a real text cell
            const m = s.match(/^="([\s\S]+)"$/);
            if (m && /^\+?\d+$/.test(m[1])) s = m[1];
            cells += '<c r="' + ref + '" t="inlineStr"><is><t xml:space="preserve">' +
              esc(s) + '</t></is></c>';
          }
        }
        rowXmls.push('<row r="' + rNo + '">' + cells + '</row>');
      }
      const XML_DECL = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>';
      const NS_MAIN = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
      const sheet = XML_DECL +
        '<worksheet xmlns="' + NS_MAIN + '">' +
        '<sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" ' +
        'activePane="bottomLeft" state="frozen"/></sheetView></sheetViews>' +
        '<sheetFormatPr defaultRowHeight="15"/>' +
        '<cols>' + colsXml + '</cols>' +
        '<sheetData>' + rowXmls.join('') + '</sheetData>' +
        '</worksheet>';
      const styles = XML_DECL +
        '<styleSheet xmlns="' + NS_MAIN + '">' +
        '<fonts count="2"><font><sz val="11"/><name val="Calibri"/></font>' +
        '<font><b/><sz val="11"/><name val="Calibri"/></font></fonts>' +
        '<fills count="2"><fill><patternFill patternType="none"/></fill>' +
        '<fill><patternFill patternType="gray125"/></fill></fills>' +
        '<borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>' +
        '<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>' +
        '<cellXfs count="2"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>' +
        '<xf numFmtId="0" fontId="1" fillId="0" borderId="0" xfId="0" applyFont="1"/></cellXfs>' +
        '<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles>' +
        '</styleSheet>';
      const workbook = XML_DECL +
        '<workbook xmlns="' + NS_MAIN + '" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">' +
        '<sheets><sheet name="Leads" sheetId="1" r:id="rId1"/></sheets></workbook>';
      const wbRels = XML_DECL +
        '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
        '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>' +
        '<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>' +
        '</Relationships>';
      const rels = XML_DECL +
        '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
        '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>' +
        '</Relationships>';
      const contentTypes = XML_DECL +
        '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
        '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
        '<Default Extension="xml" ContentType="application/xml"/>' +
        '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>' +
        '<Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>' +
        '<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>' +
        '</Types>';
      const enc = new TextEncoder();
      return G.csv._zip([
        { name: '[Content_Types].xml', data: enc.encode(contentTypes) },
        { name: '_rels/.rels', data: enc.encode(rels) },
        { name: 'xl/workbook.xml', data: enc.encode(workbook) },
        { name: 'xl/_rels/workbook.xml.rels', data: enc.encode(wbRels) },
        { name: 'xl/styles.xml', data: enc.encode(styles) },
        { name: 'xl/worksheets/sheet1.xml', data: enc.encode(sheet) }
      ]);
    },

    /* download() accepts a String (UTF-8 text) or a Uint8Array (binary,
     * e.g. the xlsx workbook from toXLSX).
     * v2.6.0: returns a Promise<boolean> that is TRUE only when the file was
     * actually handed to the browser — anchor click dispatched, or the
     * background downloads API confirmed the id. The old fire-and-forget
     * form swallowed fallback failures (including the data-URL size limits)
     * and made the exporters print "downloaded" unconditionally. */
    download: function (filename, data, mime) {
      mime = mime || 'text/csv';
      const isBin = data instanceof Uint8Array;
      const tryAnchor = () => {
        try {
          const blob = new Blob([data], { type: isBin ? mime : mime + ';charset=utf-8' });
          const url = URL.createObjectURL(blob);
          const a = document.createElement('a');
          a.href = url; a.download = filename;
          a.style.display = 'none';
          document.documentElement.appendChild(a);
          a.click();
          setTimeout(() => { URL.revokeObjectURL(url); a.remove(); }, 8000);
          return true;
        } catch (e) { return false; }
      };
      return new Promise((resolve) => {
        if (tryAnchor()) { resolve(true); return; }
        // fallback: background downloads API with a data URL — only for
        // payloads small enough to fit a data: URL (huge exports would
        // silently fail the browser's URL length limit)
        try {
          let b64;
          if (isBin) {
            if (data.length > 4 * 1024 * 1024) {
              throw new Error('File too large for the fallback download path');
            }
            let s = '';
            for (let i = 0; i < data.length; i += 0x8000) {
              s += String.fromCharCode.apply(null, data.subarray(i, i + 0x8000));
            }
            b64 = btoa(s);
          } else {
            if (data.length > 2 * 1024 * 1024) {
              throw new Error('CSV too large for the fallback download path');
            }
            b64 = btoa(unescape(encodeURIComponent(data)));
          }
          chrome.runtime.sendMessage(
            { type: 'gml-download', url: 'data:' + mime + ';base64,' + b64, filename },
            (resp) => {
              if (chrome.runtime.lastError) {
                console.warn('MapLasso:', chrome.runtime.lastError.message);
                resolve(false);
                return;
              }
              resolve(!!(resp && resp.ok));
            }
          );
        } catch (e) {
          console.warn('Map Lasso: download failed', e);
          resolve(false);
        }
      });
    }
  };

  /* ---------------------------- storage ------------------------------- */
  /* Storage writes used to swallow failures silently (quota exceeded lost
   * snapshots/CRM records with no warning). set() now reports failure and
   * a one-per-minute visible error is surfaced through G.store.onError. */
  G.store = {
    onError: null,           // set by the UI (02-ui) to surface failures
    _lastErrAt: 0,
    _fail(msg) {
      const now = Date.now();
      if (this.onError && now - this._lastErrAt > 60000) {
        this._lastErrAt = now;
        try { this.onError(msg); } catch (e) { /* ignore */ }
      }
    },
    get: function (key, def) {
      return new Promise((resolve) => {
        try {
          chrome.storage.local.get([key], (o) => {
            if (chrome.runtime.lastError) {
              G.store._fail('Storage read failed: ' + chrome.runtime.lastError.message);
              resolve(def);
              return;
            }
            const v = (o && Object.prototype.hasOwnProperty.call(o, key)) ? o[key] : def;
            resolve(v);
          });
        } catch (e) { resolve(def); }
      });
    },
    set: function (key, val) {
      return new Promise((resolve) => {
        try {
          chrome.storage.local.set({ [key]: val }, () => {
            if (chrome.runtime.lastError) {
              G.store._fail('Storage write failed: ' + chrome.runtime.lastError.message +
                ' — your last extraction may not survive a refresh.');
              resolve(false);
            } else {
              resolve(true);
            }
          });
        } catch (e) {
          G.store._fail('Storage unavailable: ' + (e && e.message));
          resolve(false);
        }
      });
    }
  };

  /* ------------------------- orchestration helpers -------------------- */
  // Niche categories first — the generic "shop"/"store" catch-alls are the
  // noisiest searches and used to eat the result budget before plumber or
  // accountant ever got a turn. (v2.1: they run LAST.)
  // v2.3: expanded from 69 to 126 categories (food, health, professional,
  // home services, retail, education, auto, lodging, events, misc services).
  G.DEFAULT_CATEGORIES = [
    // — food & drink —
    'restaurant', 'cafe', 'coffee shop', 'fast food restaurant', 'bar', 'bakery',
    'sweet shop', 'ice cream shop', 'juice bar', 'juice shop', 'night club',
    'butcher shop', 'liquor store',
    // — grocery & everyday —
    'grocery store', 'supermarket', 'convenience store', 'pharmacy',
    // — health & medical —
    'hospital', 'medical clinic', 'dental clinic', 'dentist', 'doctor',
    'physiotherapist',
    'chiropractor', 'optician', 'dermatologist', 'pediatrician',
    'diagnostic center',
    // — beauty, wellness & fitness —
    'hair salon', 'barber shop', 'beauty salon', 'spa', 'nail salon',
    'tattoo studio', 'massage therapist', 'gym', 'yoga studio',
    'dance school', 'martial arts school',
    // — professional services —
    'bank', 'ATM', 'real estate agency', 'property management company',
    'law firm', 'insurance agency', 'accountant', 'architect',
    'interior designer', 'marketing agency', 'employment agency',
    'translation service', 'web design agency', 'travel agency',
    // — home services & trades —
    'plumber', 'electrician', 'roofing contractor', 'hvac contractor',
    'painter', 'carpenter', 'locksmith', 'handyman',
    'general contractor', 'landscaping service', 'cleaning service',
    'pest control service', 'solar panel installer', 'security system installer',
    'internet service provider', 'appliance repair service',
    'computer repair service',
    // — retail —
    'hardware store', 'furniture store', 'clothing store', 'boutique',
    'jewelry store', 'shoe store', 'gift shop', 'toy store',
    'sporting goods store', 'bicycle shop', 'cosmetics store',
    'department store', 'thrift store', 'electronics store',
    'mobile phone shop', 'pet store', 'book store', 'florist',
    'auto parts store', 'tire shop',
    // — auto —
    'car repair', 'auto repair shop', 'car dealer', 'used car dealer', 'car wash',
    'car detailing service', 'motorcycle dealer', 'bike repair shop',
    'gas station', 'petrol pump', 'car rental', 'taxi service',
    // — education —
    'school', 'play school', 'preschool', 'coaching center', 'driving school',
    'music school', 'music instructor', 'college', 'university',
    'education center',
    // — lodging & events —
    'hotel', 'motel', 'hostel', 'guest house', 'resort',
    'banquet hall', 'event planner', 'event management company',
    'wedding planner', 'catering service', 'swimming pool',
    // — animals —
    'veterinarian',
    // — other services —
    'printing service', 'photographer', 'laundromat', 'dry cleaner',
    'moving company', 'storage facility', 'courier service',
    'security guard service', 'tailor',
    // Ludhiana fast-scan audit (v2.4.3): high-volume Google categories the
    // list had no keyword for — their rows were labeled with whatever spare
    // search happened to surface them
    'air conditioning repair service', 'waterproofing service',
    'cell phone store',
    // generic catch-alls LAST so they cannot starve the niche categories
    'shop', 'store'
  ];

  /* Proper segment-intersection test in lat/lng space (inclusive: collinear
   * overlaps count). Used by _cellTouchesPoly so a polygon EDGE that slices
   * through a search cell counts even when no corner/vertex lies inside. */
  G._segmentsIntersect = function (a, b, c, d) {
    // orientation of ordered triple (p,q,r): 0 collinear, 1 cw, 2 ccw
    const orient = (p, q, r) => {
      const v = (q.lng - p.lng) * (r.lat - p.lat) - (q.lat - p.lat) * (r.lng - p.lng);
      if (Math.abs(v) < 1e-12) return 0;
      return v > 0 ? 1 : 2;
    };
    const onSeg = (p, q, r) =>   // r collinear with pq and inside its bbox
      r.lat >= Math.min(p.lat, q.lat) - 1e-12 && r.lat <= Math.max(p.lat, q.lat) + 1e-12 &&
      r.lng >= Math.min(p.lng, q.lng) - 1e-12 && r.lng <= Math.max(p.lng, q.lng) + 1e-12;
    const o1 = orient(a, b, c), o2 = orient(a, b, d);
    const o3 = orient(c, d, a), o4 = orient(c, d, b);
    if (o1 !== o2 && o3 !== o4) return true;         // proper crossing
    if (o1 === 0 && onSeg(a, b, c)) return true;     // c on segment ab
    if (o2 === 0 && onSeg(a, b, d)) return true;     // d on segment ab
    if (o3 === 0 && onSeg(c, d, a)) return true;     // a on segment cd
    if (o4 === 0 && onSeg(c, d, b)) return true;     // b on segment cd
    return false;
  };

  /* Does a lat/lng rectangle (cell) touch the drawn polygon at all?
   * (any rect corner inside the polygon, any polygon vertex inside the rect,
   * OR any polygon edge crossing any cell edge). Cells that don't intersect
   * are pure waste: each is a full ~8.5 s search whose results the shape
   * filter throws away anyway.
   * v2.5.0: the corner/vertex checks alone MISSED the thin-slice case — a
   * polygon edge crossing the cell with no corner or vertex inside (leads
   * near lasso edges were silently skipped). Polygon edges are now tested
   * against the four cell edges too. Antimeridian shapes: all vertices are
   * shifted by whole 360° steps into the cell's longitude window first; a
   * torn (impossible >180°-edge) shift falls back to the raw polygon. */
  G._cellTouchesPoly = function (minLat, minLng, maxLat, maxLng, poly) {
    if (!poly || !poly.length) return false;
    // shift every vertex by whole 360° steps into the window around the cell
    // so antimeridian shapes and unwrapped cells line up consistently
    const midLng = (minLng + maxLng) / 2;
    const shifted = poly.map((p) => {
      let lng = p.lng;
      while (lng - midLng > 180) lng -= 360;
      while (midLng - lng > 180) lng += 360;
      return { lat: p.lat, lng };
    });
    // torn shift (an edge would span >180° — never true for a drawn shape):
    // fall back to the raw polygon, the old behaviour for this exotic case
    let torn = false;
    for (let i = 0; i < shifted.length; i++) {
      const a = shifted[i].lng, b = shifted[(i + 1) % shifted.length].lng;
      if (Math.abs(b - a) > 180) { torn = true; break; }
    }
    const pts = torn ? poly : shifted;
    // 1. any rect corner inside the polygon
    const corners = [
      { lat: minLat, lng: minLng }, { lat: minLat, lng: maxLng },
      { lat: maxLat, lng: minLng }, { lat: maxLat, lng: maxLng }
    ];
    for (const c of corners) {
      if (Gg.pointInGeoPolygon(c.lat, c.lng, pts)) return true;
    }
    // 2. any polygon vertex inside the rect
    for (const p of pts) {
      if (p.lat >= minLat && p.lat <= maxLat && p.lng >= minLng && p.lng <= maxLng) {
        return true;
      }
    }
    // 3. any polygon edge crossing any cell edge (the thin-slice case)
    const cellEdges = [
      [corners[0], corners[1]], [corners[2], corners[3]],   // bottom, top
      [corners[0], corners[2]], [corners[1], corners[3]]    // left, right
    ];
    for (let i = 0; i < pts.length; i++) {
      const a = pts[i], b = pts[(i + 1) % pts.length];
      for (const [c, d] of cellEdges) {
        if (G._segmentsIntersect(a, b, c, d)) return true;
      }
    }
    return false;
  };

  // Split the shape bbox into search cells (Google ranks results by distance
  // to the searched point, so large areas need several search points).
  // Spacing ~1150 m keeps each cell's "near" radius short enough for the
  // ~120-result feed cap even in dense city centers.
  // v2.1:
  //   - cells are CLIPPED to the drawn polygon: for a lasso or circle, many
  //     bbox cells used to sit fully outside the shape — each a wasted search
  //   - maxCells is now a REAL cap: the old sqrt rescale floored both axes,
  //     so a tall/thin shape could still produce nx=1 × ny=36 cells
  // opts: { targetM, maxCells } — the thoroughness presets map to
  //   fast: {1150, 9}, balanced: {1150, 16}, deep: {850, 36}
  // Legacy call style G.computeCells(geo, 16) is still supported.
  G.computeCells = function (geoPoly, opts) {
    if (typeof opts === 'number') opts = { maxCells: opts };   // legacy arg
    opts = opts || {};
    const maxCells = opts.maxCells || 16;
    const target = opts.targetM || 1150;
    const b = Gg.bbox(geoPoly);
    const c = Gg.centroid(geoPoly);
    const spanLat = (b.maxLat - b.minLat) * 111320;       // meters
    const spanLng = (b.maxLng - b.minLng) * 111320 * Math.cos(c.lat * DEG);
    let nx = Math.max(1, Math.ceil(spanLng / target));
    let ny = Math.max(1, Math.ceil(spanLat / target));
    if (nx * ny > maxCells) {
      const s = Math.sqrt(maxCells / (nx * ny));
      nx = Math.max(1, Math.floor(nx * s));
      ny = Math.max(1, Math.floor(ny * s));
    }
    // real cap: shrink the LARGER axis until nx*ny fits (the sqrt rescale
    // floors both axes, which can still overshoot for tall/thin shapes)
    while (nx * ny > maxCells) {
      if (nx >= ny && nx > 1) nx--;
      else if (ny > 1) ny--;
      else break;
    }
    const cellSpanM = Math.max(spanLat / ny, spanLng / nx) * 1.15;
    const cellH = (b.maxLat - b.minLat) / ny;
    const cellW = (b.maxLng - b.minLng) / nx;
    const cells = [];
    for (let iy = 0; iy < ny; iy++) {
      for (let ix = 0; ix < nx; ix++) {
        // skip cells that do not touch the drawn shape at all
        if (!G._cellTouchesPoly(b.minLat + iy * cellH, b.minLng + ix * cellW,
          b.minLat + (iy + 1) * cellH, b.minLng + (ix + 1) * cellW, geoPoly)) {
          continue;
        }
        cells.push({
          lat: ny === 1 ? c.lat : b.minLat + ((iy + 0.5) * cellH),
          // wrap unwrapped longitudes (antimeridian shapes) back into ±180
          lng: nx === 1 ? Gg.wrapLng(c.lng) : Gg.wrapLng(b.minLng + ((ix + 0.5) * cellW)),
          spanM: cellSpanM
        });
      }
    }
    // degenerate grid (everything clipped away by numeric edge cases) —
    // never return zero cells for a valid polygon
    if (!cells.length && geoPoly && geoPoly.length) {
      cells.push({ lat: c.lat, lng: Gg.wrapLng(c.lng), spanM: Math.max(cellSpanM, target) });
    }
    return cells;
  };

  // Display-name cleanup. Google increasingly styles listing titles with
  // Unicode MATHEMATICAL ALPHANumerics ("\u{1D5D9}\u{1D5E5}\u{1D5E6}\u{1D5E1}\u{1D5E2}\u{1D5E4}\u{1D5EA} …" —
  // the Fairdeal Gallery row of the 2026-12-16 Jagraon export). Those
  // letterforms break search/dedupe/CRM matching and look broken in the
  // export. Unicode NFKC folds them back to plain ASCII letters; zero-width
  // joiners and stray control chars are stripped too.
  G.normalizeDisplayName = function (name) {
    return String(name || '')
      .replace(/[\u200b-\u200f\u2060\uFEFF]/g, '')
      .normalize('NFKC')
      .replace(/\s+/g, ' ')
      .trim();
  };

  // Name canonicalization for dedupe: lowercase + strip diacritics
  // ("Café" and "Cafe" are the same business name). NFKC first so the
  // math-bold titles above collapse to the same key as their plain form.
  G.normalizeName = function (name) {
    return String(name || '').normalize('NFKC').normalize('NFD').replace(/[\u0300-\u036f]/g, '')
      .toLowerCase().replace(/\s+/g, ' ').trim();
  };

  /* Canonical dedupe key for a result.
   * 1. real placeId wins;
   * 2. name-keyed fallback ALSO carries a ~1 km geo bucket, so two
   *    different shops that happen to share a name (two branches of a chain,
   *    same-named businesses in different zones) no longer collapse into a
   *    single row.
   * Rows keyed by name keep the legacy "name:" prefix so old CRM records
   * can still be recognized by their geo-less form when they have no coords. */
  G.resultKey = function (r) {
    if (r.placeId) return r.placeId;
    const n = 'name:' + G.normalizeName(r.name);
    if (r.lat != null && r.lng != null) {
      return n + '@' + Number(r.lat).toFixed(2) + ',' + Number(r.lng).toFixed(2);
    }
    return n;
  };

  /* Majority postal-PIN district split — the anti-spam-pin filter ("…,
   * Ludhiana, Punjab 141008" listings pinned inside a Ferozepur shape).
   * Rows carrying a DIFFERENT district's PIN than the clear majority are
   * Google duplicate/spam listings whose registered address belongs to
   * another city while the pin sits inside the drawn area; rows without a
   * PIN keep the benefit of the doubt.
   * Pure (unit-tested): returns { district, dropKeys } — dropKeys is null
   * when the evidence is too thin to judge (fewer than 4 PINed rows, or
   * the majority is under 60%: a shape can legitimately span districts). */
  G.districtSplit = function (list) {
    const counts = new Map();
    let withPin = 0;
    for (const r of list) {
      const d = G.x && G.x.pinDistrict(r.address);
      if (!d) continue;
      withPin++;
      counts.set(d, (counts.get(d) || 0) + 1);
    }
    if (withPin < 4) return { district: '', dropKeys: null };
    let mode = '', best = 0;
    for (const [d, n] of counts) if (n > best) { best = n; mode = d; }
    if (best / withPin < 0.6) return { district: '', dropKeys: null };
    const dropKeys = new Set();
    for (const r of list) {
      const d = G.x && G.x.pinDistrict(r.address);
      if (d && d !== mode) dropKeys.add(G.resultKey(r));
    }
    return { district: mode, dropKeys };
  };

  // Merge a candidate into the global result map (dedupe by placeId).
  // v2.5.1: the dedupe key is placeId ELSE name+geo-bucket, so the SAME
  // business can arrive under BOTH key forms (first seen without a place id,
  // its real id surfacing later from a place-page href / deep-scan visit).
  // A blind insert here created a SECOND row for one business and left the
  // name-keyed record permanently without its placeId / url. Before
  // inserting, an existing record that is provably the same business
  // (identical normalized name AND pins within ~220 m, never two DIFFERENT
  // real place ids — separate-id duplicates remain consolidateDuplicates()'s
  // call) absorbs the candidate instead, and placeId / url are merged into
  // the survivor like any other missing field. The map key is NOT re-keyed
  // (the CRM is keyed by the original key — re-keying would orphan
  // statuses/notes).
  G.mergeCandidate = function (map, cand) {
    const key = G.resultKey(cand);
    let r = map.get(key);
    if (!r && cand.name && cand.lat != null && cand.lng != null) {
      const nName = G.normalizeName(cand.name);
      if (nName) {
        for (const other of map.values()) {
          if (!other.name || other.lat == null || other.lng == null) continue;
          if ((other._nname || (other._nname = G.normalizeName(other.name))) !== nName) continue;
          if (Math.abs(other.lat - cand.lat) >= 0.002 ||
            Math.abs(other.lng - cand.lng) >= 0.002) continue;
          if (cand.placeId && other.placeId &&
            String(cand.placeId).toLowerCase() !== String(other.placeId).toLowerCase()) continue;
          r = other;
          break;
        }
      }
    }
    if (!r) {
      r = Object.assign({}, cand, { matchedQueries: [] });
      r._nname = G.normalizeName(cand.name || '');   // cached for the scan above
      map.set(key, r);
    } else {
      // merge missing fields (placeId + url included — v2.5.1)
      for (const f of ['category', 'types', 'address', 'phone', 'website', 'rating',
        'reviews', 'price', 'hours', 'status', 'plusCode', 'lat', 'lng', 'coordSrc',
        'placeId', 'url']) {
        if ((r[f] === null || r[f] === undefined) && cand[f]) r[f] = cand[f];
      }
      if (r.status === 'Operational' && cand.status && cand.status !== 'Operational') r.status = cand.status;
    }
    const q = cand.searchCategory;
    // v2.4.4: case-insensitive dedupe — the same search keyword in two
    // letter casings ("atm" from a typed list + "ATM" from the defaults)
    // must not be recorded twice for one row
    if (q && !r.matchedQueries.some((m) => String(m).toLowerCase() === String(q).toLowerCase())) {
      r.matchedQueries.push(q);
    }
    // remember a query-derived category as fallback only (real card category
    // may arrive later from another search and must win)
    if (!r.category && q && !r.categoryFallback) r.categoryFallback = q;
    return r;
  };

  /* v2.4.3 — which of the run's own search keywords REALLY matches this row?
   * Google pads sparse-category feeds with other business types (proven on
   * the 2,174-row Ludhiana fast-scan export: 69 "Petrol pump" listings were
   * labeled "gas station" because they surfaced in the gas-station search's
   * feed; opticians were labeled "dermatologist"; ISPs "appliance repair
   * service"; accountants "architect"…). The card's own category is the
   * truth about the business; this pure scorer finds the keyword that
   * matches it best so the export can put that keyword first.
   * Returns the best keyword or null. Strength order:
   *   3 — normalized equality ("Dance school" ↔ "dance school");
   *   2 — full token containment either way ("Certified public accountant"
   *       contains "accountant"; "car rental" is contained in
   *       "Car rental agency");
   *   1 — ≥60% of the smaller token set shared ("Security system supplier"
   *       vs "security system installer"). */
  G.relevantQueryFor = function (category, categories) {
    const cat = G.normalizeName(category || '');
    if (!cat || !categories || !categories.length) return null;
    const catToks = cat.split(' ');
    // the generic catch-alls carry almost no meaning inside a longer
    // category ("Motorcycle shop" contains "shop", "Cell phone store"
    // contains "store") — they only count as EXACT matches
    const GENERIC_RX = /^(shop|store)$/;
    let best = null;
    for (const raw of categories) {
      const q = G.normalizeName(raw);
      if (!q) continue;
      let s = 0;
      if (q === cat) s = 3;
      else if (!GENERIC_RX.test(q)) {
        const qToks = q.split(' ');
        const qs = new Set(qToks);
        const cs = new Set(catToks);
        let inter = 0;
        for (const t of catToks) if (qs.has(t)) inter++;
        const qInCat = qToks.every((t) => cs.has(t));
        const catInQ = catToks.every((t) => qs.has(t));
        if (qInCat || catInQ) s = 2;
        else {
          const smaller = Math.min(qToks.length, catToks.length);
          if (smaller && (inter / smaller) >= 0.6) s = 1;
        }
      }
      if (s && (!best || s > best.s)) best = { q: raw, s };
      // ^ v2.4.4: the RAW keyword is returned, not its normalized form.
      // The normalized form created case-variant duplicates in the export:
      // a row found by the "ATM" search (DEFAULT_CATEGORIES holds "ATM")
      // already carried "ATM" in matchedQueries; unshifting the normalized
      // "atm" added a SECOND keyword that differs only by case — the
      // jgn.xlsx export shows "atm; bank; ATM" / "atm; ATM" on 19 ATM rows.
      if (best && best.s === 3) break;   // cannot do better than equality
    }
    return best ? best.q : null;
  };

  /* v2.4.3 — put the keyword that matches the row's own business type FIRST
   * in matchedQueries (keeping every query that actually found the row).
   * Pure row transform; returns the number of rows changed. */
  G.promoteRelevantQueries = function (list, categories) {
    if (!list || !list.length || !categories || !categories.length) return 0;
    let n = 0;
    for (const r of list) {
      if (!r.matchedQueries) r.matchedQueries = [];
      const best = G.relevantQueryFor(r.category, categories);
      // v2.5.1: reorder ONLY a keyword the row was actually found by. The old
      // unshift-on-miss fabricated a "Matched Searches" entry that never
      // surfaced the row — contradicting "keeping every query that actually
      // found the row". A row whose real keyword never ran keeps its honest
      // search list (the Category cell already carries the true business
      // type, so nothing is lost).
      if (best) {
        const at = r.matchedQueries.indexOf(best);
        if (at > 0) {
          r.matchedQueries.splice(at, 1);
          r.matchedQueries.unshift(best);
          n++;
        }
      }
      // the catch-all searches run LAST and their keyword carries almost no
      // meaning — sink it so it never heads the exported Matched Searches
      // ("shop; motorcycle dealer" -> "motorcycle dealer; shop")
      const g = r.matchedQueries.filter((q) => /^(shop|store)$/i.test(q));
      if (g.length && g.length < r.matchedQueries.length) {
        const rest = r.matchedQueries.filter((q) => !/^(shop|store)$/i.test(q));
        r.matchedQueries = rest.concat(g);
        n++;
      }
      // v2.4.4: collapse case-variant duplicates left by OLDER builds or by
      // mixed keyword lists ("atm; bank; ATM", "atm; ATM" — 19 rows in the
      // jgn.xlsx export). First occurrence wins, order is preserved.
      if (r.matchedQueries.length > 1) {
        const seenLc = new Set();
        const kept = [];
        for (const q of r.matchedQueries) {
          const k = String(q).toLowerCase();
          if (seenLc.has(k)) continue;
          seenLc.add(k);
          kept.push(q);
        }
        if (kept.length !== r.matchedQueries.length) {
          r.matchedQueries = kept;
          n++;
        }
      }
    }
    return n;
  };

  /* v2.4.2 — fuzzy same-business name test. Google duplicates differ from
   * the base listing by place suffixes ("Banger accessories" vs "Banger
   * accessories jagroan"), punctuation or word order; different businesses
   * share almost no name tokens. Returns a STRENGTH, not a boolean:
   *   2 — normalized names equal, or one name's token set is fully
   *       contained in the other's (containment = strongest evidence);
   *   1 — ≥60% of the longer name's tokens are shared (similar);
   *   0 — different businesses.
   * Never used on its own: consolidateDuplicates() and the deep-scan page
   * check only act when a HARD signal (same place feature id / same phone)
   * sits underneath. */
  G.nameSimilar = function (a, b) {
    a = G.normalizeName(a);
    b = G.normalizeName(b);
    if (!a || !b) return 0;
    if (a === b) return 2;
    const toks = (s) => new Set(s.split(' ').filter(Boolean));
    const ta = toks(a), tb = toks(b);
    if (!ta.size || !tb.size) return 0;
    let inter = 0;
    ta.forEach((w) => { if (tb.has(w)) inter++; });
    const smaller = Math.min(ta.size, tb.size);
    const bigger = Math.max(ta.size, tb.size);
    if (inter >= smaller) return 2;          // containment
    return (inter / bigger) >= 0.6 ? 1 : 0;
  };

  /* v2.4.2 — consolidate Google's duplicate listings (proven on
   * leads_20261217-1854.xlsx, 63 rows, Jagraon):
   *
   * Phase A — canonical-feature duplicates. The deep scan found some place
   *   pages carry ANOTHER record's feature id ("Banger accessories jagroan"
   *   exported with Banger accessories' id in the Place ID column). When
   *   the names agree, the two rows are one listing: absorb the duplicate
   *   into the owner. When the names disagree, the id is FOREIGN — Google
   *   served this business's page under another listing's feature id
   *   through a cluster href ("Amol Jass Telecom" exported with Snakkers'
   *   id) — clear it so the row exports its OWN id.
   * Phase B — same-phone duplicates. Google keeps duplicate listings
   *   (same phone, same address, name + suffix) as separate place ids; two
   *   rows with the same WhatsApp-ready phone and a similar name are one
   *   business when their pins are within 400 m, or within 1.5 km when the
   *   names are containment-level ("banger accessories" ⊂ "banger
   *   accessories jagroan" — the duplicate's href can carry the base
   *   listing's area-anchor coordinates, which breaks a tight radius).
   *   "Snakkers" vs "Snakkers jagraon raikot road" stays two rows —
   *   different phones, genuinely different branches.
   *
   * Pure + unit-tested. Mutates the passed Map (absorbed rows are deleted).
   * Returns { merged, cleared } for the log line. */
  G.consolidateDuplicates = function (map, opts) {
    opts = opts || {};
    const cc = opts.cc || '';
    const FIELDS = ['category', 'categoryFallback', 'types', 'address', 'phone',
      'website', 'hours', 'plusCode', 'rating', 'reviews', 'price', 'email',
      'emailStatus', 'facebook', 'instagram', 'linkedin', 'twitter', 'youtube',
      'notes', 'crmStatus', 'firstSeen'];
    const has = (r, f) => r[f] !== null && r[f] !== undefined && r[f] !== '';
    const richness = (r) => FIELDS.reduce((n, f) => n + (has(r, f) ? 1 : 0), 0) +
      (r.lat != null ? 1 : 0);
    const distOf = (a, b) =>
      (a.lat == null || a.lng == null || b.lat == null || b.lng == null) ? null :
      G.geo.haversineM({ lat: a.lat, lng: a.lng }, { lat: b.lat, lng: b.lng });
    const e164Of = (r) => {
      if (!r.phone || !G.x) return '';
      const p = G.x.normalizePhone(r.phone, cc);
      return (p && p.ok && !p.tollFree) ? p.e164 : '';
    };
    // Survivor preference: a row the user already worked on (CRM status /
    // notes) keeps its identity; then the BASE listing (Google duplicates
    // append place qualifiers to the original name — "… jagroan"), then the
    // richer row, then reviews, then the row with a real place id.
    const better = (a, b) => {
      const worked = (r) => ((r.crmStatus && r.crmStatus !== 'new') || has(r, 'notes')) ? 1 : 0;
      if (worked(a) !== worked(b)) return worked(a) > worked(b) ? a : b;
      if (G.nameSimilar(a.name, b.name) === 2 && a.name && b.name &&
        a.name.length !== b.name.length) {
        return a.name.length < b.name.length ? a : b;
      }
      const ra = richness(a), rb = richness(b);
      if (ra !== rb) return ra > rb ? a : b;
      if ((a.reviews || 0) !== (b.reviews || 0)) return (a.reviews || 0) > (b.reviews || 0) ? a : b;
      if (!a.placeId !== !b.placeId) return a.placeId ? a : b;
      return a;
    };
    // v2.5.1: rows absorbed during this pass, tracked by IDENTITY. The old
    // `map.has(G.resultKey(r))` membership guard missed two real cases: a
    // record whose key DRIFTED mid-run (a cross-key placeId attach, or a bare
    // name-keyed row that received coordinates — its computed key no longer
    // matches its actual map key) and, symmetrically, `map.delete(resultKey())`
    // then failed to remove such a row, leaving the duplicate in the map.
    const absorbed = new Set();
    const absorb = (keep, gone) => {
      for (const f of FIELDS) {
        if (!has(keep, f) && has(gone, f)) keep[f] = gone[f];
      }
      if ((keep.lat == null || keep.lng == null) && gone.lat != null) {
        keep.lat = gone.lat; keep.lng = gone.lng;
        keep.coordSrc = gone.coordSrc || keep.coordSrc;
      }
      if (!keep.url && gone.url) keep.url = gone.url;
      if (!keep.placeId && gone.placeId) keep.placeId = gone.placeId;
      if (!keep.placeIdCanonical && gone.placeIdCanonical) keep.placeIdCanonical = gone.placeIdCanonical;
      if (gone._extractedAt && (!keep._extractedAt || gone._extractedAt < keep._extractedAt)) {
        keep._extractedAt = gone._extractedAt;
      }
      if (!keep.matchedQueries) keep.matchedQueries = [];
      for (const q of (gone.matchedQueries || [])) {
        if (keep.matchedQueries.indexOf(q) === -1) keep.matchedQueries.push(q);
      }
      // delete the absorbed row by IDENTITY (its computed key may have drifted)
      for (const [k, v] of map) {
        if (v === gone) { map.delete(k); break; }
      }
      absorbed.add(gone);
      return 1;
    };

    let merged = 0, cleared = 0;

    // ---- Phase A: canonical-feature duplicates / foreign ids ----
    for (const r of Array.from(map.values())) {
      const cid = r.placeIdCanonical;
      if (!cid || cid === r.placeId) continue;
      if (absorbed.has(r)) continue;                   // already absorbed
      let owner = null;
      for (const o of map.values()) {
        if (o !== r && (o.placeId === cid || o.placeIdCanonical === cid)) { owner = o; break; }
      }
      if (!owner) continue;                            // resolvable id we don't hold — keep it
      if (G.nameSimilar(r.name, owner.name)) {
        merged += absorb(better(r, owner) === r ? r : owner,
          better(r, owner) === r ? owner : r);
      } else {
        delete r.placeIdCanonical;                     // foreign id — never export it
        cleared++;
      }
    }

    // ---- Phase B: same-phone duplicates ----
    const groups = new Map();
    for (const r of map.values()) {
      const p = e164Of(r);
      if (!p) continue;
      if (!groups.has(p)) groups.set(p, []);
      groups.get(p).push(r);
    }
    for (const members of groups.values()) {
      if (members.length < 2) continue;
      for (let i = 0; i < members.length; i++) {
        for (let j = i + 1; j < members.length; j++) {
          const a = members[i], b = members[j];
          if (a === b) continue;
          if (absorbed.has(a) || absorbed.has(b)) continue;
          const s = G.nameSimilar(a.name, b.name);
          if (!s) continue;
          const d = distOf(a, b);
          const ok = (d == null) ? s === 2               // no coords: containment names only
            : (d <= 400) ? true                          // same spot: similar names suffice
            : (d <= 1500 && s === 2);                    // same town: only contained names
          if (!ok) continue;
          const keep = better(a, b), gone = keep === a ? b : a;
          merged += absorb(keep, gone);
        }
      }
    }

    // ---- Phase B2 (v2.4.4): no-phone near-duplicates ----
    // Google keeps duplicate listings under SEPARATE place ids even when
    // NEITHER carries a phone — the jgn.xlsx export (1,411 rows) had
    // "Hair by Nitin" and "HAIR BY NITIN": same address, pins ~26 m apart,
    // two exported rows for one shop. Phase B can never see these (both
    // e164 phones are empty, so there is no phone to group by). Merge when
    // the names match at strength 2 AND both rows have NO WhatsApp-ready
    // phone AND (pins within 30 m, or no coords at all + one address
    // contained in the other). Real branches sit farther apart or carry
    // their own phones — the Snakkers rule stays untouched — and the
    // short window keeps same-named ATMs of one bank at a crossing
    // (typically 100 m+) as separate rows.
    const noPhoneGroups = new Map();
    for (const r of map.values()) {
      if (e164Of(r)) continue;                 // has a usable phone -> Phase B
      const k = G.normalizeName(r.name);
      if (!k) continue;
      if (!noPhoneGroups.has(k)) noPhoneGroups.set(k, []);
      noPhoneGroups.get(k).push(r);
    }
    for (const members of noPhoneGroups.values()) {
      if (members.length < 2) continue;
      for (let i = 0; i < members.length; i++) {
        for (let j = i + 1; j < members.length; j++) {
          const a = members[i], b = members[j];
          if (a === b) continue;
          if (absorbed.has(a) || absorbed.has(b)) continue;
          if (G.nameSimilar(a.name, b.name) !== 2) continue;   // defensive
          const d = distOf(a, b);
          let ok = false;
          if (d != null) {
            ok = d <= 30;
          } else {
            const aa = String(a.address || ''), bb = String(b.address || '');
            if (aa && bb) {
              const al = aa.toLowerCase(), bl = bb.toLowerCase();
              ok = al.indexOf(bl) !== -1 || bl.indexOf(al) !== -1;
            }
          }
          if (!ok) continue;
          const keep = better(a, b), gone = keep === a ? b : a;
          merged += absorb(keep, gone);
        }
      }
    }
    return { merged, cleared };
  };

  console.info('[Map Lasso] core loaded v' + G.version);
})();
