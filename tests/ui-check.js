/* Full-UI integration test for the sort control (audit bug 1), run in jsdom.
 * Loads the REAL content scripts, wires the real panel, then drives the real
 * #sortsel change event and reads back the rendered row order.
 * Run with:  node tests/ui-check.js
 * Needs jsdom (npm i jsdom) — skips with instructions when it is missing. */
'use strict';
const fs = require('fs');
const path = require('path');

let JSDOM;
const tryPaths = ['jsdom', '/tmp/jsdomtest/node_modules/jsdom'];
for (const p of tryPaths) {
  try { JSDOM = require(p).JSDOM; break; } catch (e) { /* next */ }
}
if (!JSDOM) {
  console.log('ui-check: jsdom not installed — skipped. Run `npm i jsdom` and retry.');
  process.exit(0);
}

const BASE = path.join(__dirname, '..');

// chrome stub (storage.local + runtime.onMessage etc.)
const _store = {};
const chrome = {
  storage: {
    local: {
      get(keys, cb) { const o = {}; for (const k of [].concat(keys)) if (k in _store) o[k] = _store[k]; cb(o); },
      set(obj, cb) { Object.assign(_store, obj); if (cb) cb(); }
    },
    session: { get(k, cb) { cb({}); }, set(o, cb) { if (cb) cb(); } }
  },
  runtime: {
    onMessage: { addListener() {} },
    getURL: (p) => 'chrome-extension://test/' + p,
    lastError: null,
    sendMessage: (msg, cb) => { if (cb) cb({ ok: true }); }
  },
  permissions: { getAll: () => ({ origins: [] }) }
};

const dom = new JSDOM('<!doctype html><html><body></body></html>', {
  url: 'https://www.google.com/maps/@30.79,75.47,15z',
  pretendToBeVisual: true,
  runScripts: 'outside-only'
});
const w = dom.window;

// jsdom gaps: constructable stylesheet (replaceSync) + canvas 2d context
w.CSSStyleSheet = class extends w.CSSStyleSheet { replaceSync() {} };
w.HTMLCanvasElement.prototype.getContext = function () {
  return new Proxy({}, { get: () => () => {} });
};
w.chrome = chrome;
w.chrome.storage.local.get = chrome.storage.local.get.bind(chrome.storage.local);
w.chrome.storage.local.set = chrome.storage.local.set.bind(chrome.storage.local);

const load = (f) => w.eval(fs.readFileSync(path.join(BASE, f), 'utf8'));
load('content/00-shared.js');
load('content/01-core.js');
load('content/02-ui.js');
load('content/03-crm.js');
load('content/04-emails.js');
load('content/05-main.js');

const G = w.GML;
const werr = [];
w.addEventListener('error', (e) => werr.push(String(e.error || e.message)));
const origErr = console.error;
console.error = (...a) => werr.push(a.map(String).join(' '));

// ---- seed results in a FIXED (non-sorted) insertion order
G.state.results = new Map();
const rows = [
  { name: 'Zeta Cafe', category: 'cafe', matchedQueries: ['cafe'], rating: 4.9, reviews: 10, lat: 30.79, lng: 75.47 },
  { name: 'Alpha Diner', category: 'diner', matchedQueries: ['diner'], rating: 3.0, reviews: 900, lat: 30.79, lng: 75.47 },
  { name: 'Mid Motel', category: 'atm', matchedQueries: ['atm'], rating: null, reviews: null, lat: 30.79, lng: 75.47 }
];
for (const r of rows) G.state.results.set('k-' + r.name, r);
// 05-main's boot() already ran G.ui.init() during load; just open the panel
G.ui.openPanel();
// no shape -> all rows listed/exportable
console.error = origErr;

const readOrder = () => Array.from(G.ui.el.results.querySelectorAll('.rrow .nm b'))
  .map((b) => b.textContent);

const assert = require('assert');
const results = [];
const test = (label, fn) => {
  try { fn(); results.push('PASS  ' + label); }
  catch (e) { results.push('FAIL  ' + label + ' :: ' + e.message); }
};

// ---- initial render (default = CATEGORY order: atm < cafe < diner)
G.ui.showResults(G.main.resultsList());
test('initial render shows category order', () => {
  assert.deepStrictEqual(readOrder(), ['Mid Motel', 'Zeta Cafe', 'Alpha Diner']);
});

// ---- drive the REAL sort select
const sel = G.ui.el.filterbar.querySelector('#sortsel');
test('sort select exists in the filter bar', () => {
  assert.ok(sel, '#sortsel missing');
});

const driveSort = (value, expect, label) => {
  // every render rebuilds the filter bar — re-query the LIVE select
  const live = G.ui.el.filterbar.querySelector('#sortsel');
  live.value = value;
  live.dispatchEvent(new w.Event('change', { bubbles: true }));
  const order = readOrder();
  assert.deepStrictEqual(order, expect, 'order=' + order.join('|'));
  results.push('PASS  ' + label);
};

test('sort select rendered with default selected', () => {
  assert.strictEqual(sel.value, 'default');
});
driveSort('name', ['Alpha Diner', 'Mid Motel', 'Zeta Cafe'], 'select change -> Name A-Z reorders rows');
driveSort('rating', ['Zeta Cafe', 'Alpha Diner', 'Mid Motel'], 'select change -> Top rated reorders rows');
driveSort('reviews', ['Alpha Diner', 'Zeta Cafe', 'Mid Motel'], 'select change -> Most reviewed reorders rows');
// newest: none of the rows is New and firstSeen ties -> the sort is stable
// and resultsList() rebuilds from the Map (insertion order), so ties render
// in insertion order: Zeta, Alpha, Mid
driveSort('newest', ['Zeta Cafe', 'Alpha Diner', 'Mid Motel'], 'select change -> Newest first (stable on ties)');
driveSort('default', ['Mid Motel', 'Zeta Cafe', 'Alpha Diner'], 'select change -> Category order reorders rows');

// v2.6.1 hardening: showResults must enforce the sort ITSELF, even when fed
// a deliberately unsorted list (fallback branches / no G.main)
{
  const shuffled = [rows[0], rows[2], rows[1]];   // Zeta, Mid, Alpha
  G.ui.showResults(shuffled);
  const order = readOrder();
  assert.deepStrictEqual(order, ['Mid Motel', 'Zeta Cafe', 'Alpha Diner'],
    'showResults sorts internally (default order from unsorted input)');
  results.push('PASS  showResults enforces sort from unsorted input');
}
// ...and with G.main absent (fallback path used by tests / partial injection)
{
  const mainBackup = G.main;
  G.main = undefined;
  G.state.sortBy = 'name';
  try {
    G.ui.showResults(rows.slice());
    const order = readOrder();
    assert.deepStrictEqual(order, ['Alpha Diner', 'Mid Motel', 'Zeta Cafe'],
      'fallback render without G.main still sorts by name');
    results.push('PASS  showResults sorts without G.main');
  } finally {
    G.main = mainBackup;
    G.state.sortBy = 'default';
    G.ui.showResults(G.main.resultsList());
  }
}

// ---- filter + sort combination (order must survive filtering)
{
  const live = G.ui.el.filterbar.querySelector('#sortsel');
  live.value = 'name';
  live.dispatchEvent(new w.Event('change', { bubbles: true }));
}
// mark one row with an email so the email filter keeps exactly one
rows[1].email = 'a@x.com';
G.ui.showResults(G.main.resultsList());
// capture the chip AFTER the render (every render rebuilds the filter bar)
const chipEmail = Array.from(G.ui.el.filterbar.querySelectorAll('.fchip')).find((c) => c.dataset.f === 'email');
chipEmail.dispatchEvent(new w.Event('click', { bubbles: true }));
test('filter keeps sorted order (email chip -> Alpha Diner)', () => {
  assert.deepStrictEqual(readOrder(), ['Alpha Diner']);
});
// back to all
const chipAll = Array.from(G.ui.el.filterbar.querySelectorAll('.fchip')).find((c) => c.dataset.f === 'all');
chipAll.dispatchEvent(new w.Event('click', { bubbles: true }));
test('returning to All keeps Name order', () => {
  assert.deepStrictEqual(readOrder(), ['Alpha Diner', 'Mid Motel', 'Zeta Cafe']);
});

// ---- export order must follow the sort (resultsList drives the exporters)
test('exportableList() order matches sortBy', () => {
  // sortBy is currently 'name'; exporters use exportableList() -> resultsList()
  // (Array.from: cross-realm arrays fail deepStrictEqual prototype checks)
  const order = Array.from(G.main.resultsList()).map((r) => r.name);
  assert.deepStrictEqual(order, ['Alpha Diner', 'Mid Motel', 'Zeta Cafe']);
});

test('no uncaught page errors during the whole flow', () => {
  assert.deepStrictEqual(werr, [], 'errors: ' + werr.join(' ; '));
});

// ---- v2.6.1: standalone email crawl heartbeat reports RUNNING (audit #3)
{
  const sent = [];
  chrome.runtime.sendMessage = (msg, cb) => {
    if (msg && msg.type === 'gml-heartbeat') sent.push(msg);
    if (cb) cb({ ok: true });
  };
  // simulate a standalone crawl: G.state.running is FALSE, the crawl holds
  // only its own latch
  G.state.running = false;
  G.emails.running = true;
  G.main.sendHeartbeat('Emails 3/10');
  assert.strictEqual(sent.length, 1, 'heartbeat sent');
  assert.strictEqual(sent[0].state, 'running',
    'heartbeat state is running while a standalone email crawl is active');
  // ...and idle again once the crawl ends
  G.emails.running = false;
  G.main.sendHeartbeat('Emails done');
  assert.strictEqual(sent[1].state, 'idle', 'heartbeat state is idle after the crawl');
  // the crawl's final heartbeat rides its finally block — verified by code
  // path; here we only assert the popup-facing state transitions
  chrome.runtime.sendMessage = (msg, cb) => { if (cb) cb({ ok: true }); };
  results.push('PASS  heartbeat reports running during a standalone email crawl');
}

// ---- v2.6.1: Clear results wipes rows AND storage, latch semantics kept
{
  G.state.results = new Map([
    ['k1', { name: 'Row One', lat: 30.79, lng: 75.47, matchedQueries: ['x'] }]
  ]);
  _store.gml_lastRun = { results: [{ name: 'stale' }] };
  _store.gml_runState = { state: 'running' };
  G.main.clearResults();
  assert.strictEqual(G.state.results.size, 0, 'rows wiped');
  assert.strictEqual(_store.gml_lastRun, null, 'gml_lastRun cleared (null write)');
  assert.strictEqual(_store.gml_runState.state, 'idle', 'run state -> idle');
  results.push('PASS  clear results wipes rows + storage');
  // with a run active: latch stays held (the unwinding loop owns it),
  // finalizeRun releases it without re-writing storage
  // v2.6.2: "run active" now means G.state.extractionActive — the flag the
  // clear branches on (a crawl holds the same latch but must NOT trip this)
  G.state.running = true;
  G.state.extractionActive = true;
  G.main.clearResults();
  assert.strictEqual(G.state.running, true,
    'latch NOT released by clear while a run is active (loop owns it)');
  const extractionLogs = G.ui._logLines.join(' ');
  assert.ok(extractionLogs.includes('Extraction stopped'),
    'clear during an EXTRACTION logs the extraction branch');
  G.state.extractionActive = false;
  G.state.running = false;   // simulate the loop's finalize short-circuit release
  results.push('PASS  clear keeps the run latch until finalize releases it');
}

// ---- v2.6.2: Clear during a STANDALONE email crawl must NOT poison the
// next extraction (audit #2). The crawl holds the UI latch (G.state.running
// true via setRunning) but is not an extraction: clearResults must take the
// email branch (right message, no clearedActiveRun leak) and skip the
// redundant heartbeat — the crawl's finally sends the honest final one.
{
  G.state.results = new Map([
    ['k1', { name: 'Row One', lat: 30.79, lng: 75.47, matchedQueries: ['x'] }]
  ]);
  const heartbeats = [];
  chrome.runtime.sendMessage = (msg, cb) => {
    if (msg && msg.type === 'gml-heartbeat') heartbeats.push(msg);
    if (cb) cb({ ok: true });
  };
  G.emails.running = true;
  G.ui.setRunning(true);              // what the real crawl run() does first
  const logCountBefore = G.ui._logLines.length;
  G.main.clearResults();
  assert.strictEqual(G.state.results.size, 0, 'rows wiped during a crawl clear');
  assert.strictEqual(G.state.running, true, 'crawl latch still held (the crawl owns it)');
  assert.strictEqual(G.state.extractionActive, false, 'no extraction was running');
  const crawlLogs = G.ui._logLines.slice(logCountBefore).join(' ');
  assert.ok(crawlLogs.includes('Email finder stopped'),
    'clear during a CRAWL logs the email branch');
  assert.ok(!crawlLogs.includes('Extraction stopped'),
    'no "Extraction stopped" mislabel for a crawl clear');
  assert.deepStrictEqual(heartbeats, [],
    'no heartbeat fired from the clear (the crawl finally sends the final one)');
  G.ui.setRunning(false);             // the crawl's finally releases its own latch
  G.emails.running = false;
  G.main.sendHeartbeat('Emails done');  // the finally's final heartbeat
  assert.strictEqual(heartbeats.length, 1, 'final heartbeat sent by the crawl end');
  assert.strictEqual(heartbeats[0].state, 'idle', 'final heartbeat honestly reports idle');
  results.push('PASS  clear during a standalone email crawl takes the email branch (no poisoning)');
}

/* =======================================================================
 * v2.6.3 — fourth audit pass + country-code default
 * ===================================================================== */

// ---- audit #1: "Show all" renders EVERY row (the old 500-row cap hid rows
// 501+ forever: the button vanished, the note dead-ended, no pagination)
{
  for (let i = 0; i < 505; i++) {
    G.state.results.set('k-bulk-' + i, {
      name: 'Bulk ' + i, category: 'cafe', matchedQueries: ['cafe'],
      lat: 30.79, lng: 75.47
    });
  }
  G.state.results.set('k-bulk-last', {
    name: 'Bulk LAST', category: 'cafe', matchedQueries: ['cafe'],
    lat: 30.79, lng: 75.47
  });
  G.ui.showResults(G.main.resultsList());
  const previewRows = G.ui.el.results.querySelectorAll('.rrow').length;
  test('preview cap renders 60 rows + Show all button (506 results)', () => {
    assert.strictEqual(previewRows, 60, 'preview rows: ' + previewRows);
    assert.ok(G.ui.el.results.querySelector('#btn-showall'), 'Show all button missing');
  });
  G.ui.el.results.querySelector('#btn-showall')
    .dispatchEvent(new w.Event('click', { bubbles: true }));
  const allRows = G.ui.el.results.querySelectorAll('.rrow').length;
  const names = Array.from(G.ui.el.results.querySelectorAll('.rrow .nm b'))
    .map((b) => b.textContent);
  test('"Show all" renders ALL rows — no silent 500 cap', () => {
    assert.strictEqual(allRows, 506, 'rows after Show all: ' + allRows);
    assert.ok(names.indexOf('Bulk LAST') !== -1, 'row 506 is inspectable in the panel');
    assert.ok(G.ui.el.shownote.textContent.indexOf('Showing all 506 rows') !== -1,
      'note says: ' + JSON.stringify(G.ui.el.shownote.textContent));
  });
  for (const k of Array.from(G.state.results.keys())) {
    if (/^k-bulk/.test(k)) G.state.results.delete(k);
  }
  G.ui._showAll = false;
  G.ui.showResults(G.main.resultsList());
}

// ---- country code: the box is ALWAYS blank by default; the effective code
// auto-detects (typed value > drawn area > browser locale)
{
  test('country-code box starts blank (no locale prefill)', () => {
    assert.strictEqual(G.ui.el.inCc.value, '',
      'box value: ' + JSON.stringify(G.ui.el.inCc.value));
  });
  G.ui.applySettings({ cc: '44', categories: ['cafe'], autoCats: false,
    deepScan: false, autoEmails: false, skipClosed: false, thoroughness: 'fast' });
  test('applySettings no longer restores a cc into the box', () => {
    assert.strictEqual(G.ui.el.inCc.value, '', 'box was filled from persisted settings');
    assert.strictEqual(G.ui.el.inCategories.value, 'cafe', 'other settings still restore');
  });
  const savedShape = G.state.shape;
  G.state.shape = null;
  test('blank box + no shape -> effective cc is the browser locale', () => {
    assert.strictEqual(G.ui.getSettings().cc, G.ui.localeCC,
      'got ' + JSON.stringify(G.ui.getSettings().cc) +
      ' vs locale ' + JSON.stringify(G.ui.localeCC));
  });
  // a shape over Punjab auto-detects +91 — and the box STAYS blank
  G.state.shape = { geo: [[[30.7, 75.4], [30.9, 75.4], [30.9, 75.6], [30.7, 75.6]]],
    meta: { center: { lat: 30.79, lng: 75.47 } } };
  test('blank box + India shape -> effective cc 91, box still blank', () => {
    assert.strictEqual(G.ui.getSettings().cc, '91', 'got ' + G.ui.getSettings().cc);
    assert.strictEqual(G.ui.el.inCc.value, '', 'auto-detect must not fill the box');
  });
  // ...and the centroid fallback for shapes without a meta.center — real
  // shape.geo is a FLAT array of {lat,lng} points (see finalizeRect/setShape)
  const centered = G.state.shape;
  G.state.shape = { geo: [
    { lat: 30.7, lng: 75.4 }, { lat: 30.9, lng: 75.4 },
    { lat: 30.9, lng: 75.6 }, { lat: 30.7, lng: 75.6 }
  ] };
  test('effective cc falls back to the shape centroid when meta.center is missing', () => {
    assert.strictEqual(G.ui.getSettings().cc, '91', 'got ' + G.ui.getSettings().cc);
  });
  G.state.shape = centered;
  G.state.results = new Map([
    ['k-wa', { name: 'Punjab Traders', category: 'cafe', matchedQueries: ['cafe'],
               phone: '098765 43210', lat: 30.79, lng: 75.47 }]
  ]);
  G.ui.showResults(G.main.resultsList());
  test('WhatsApp badge builds from the auto-detected cc (no typed code)', () => {
    const wa = G.ui.el.results.querySelector('.wabtn');
    assert.ok(wa, 'no WhatsApp badge rendered');
    assert.ok(wa.getAttribute('href').indexOf('wa.me/919876543210') !== -1,
      'bad href: ' + wa.getAttribute('href'));
  });
  G.ui.el.inCc.value = '44';
  test('a typed cc overrides the auto-detection', () => {
    assert.strictEqual(G.ui.getSettings().cc, '44');
  });
  G.ui.el.inCc.value = '';
  delete _store.gml_settings;
  G.ui.saveSettings();
  test('saveSettings persists NO cc key (session-only, blank default)', () => {
    assert.ok(_store.gml_settings && !('cc' in _store.gml_settings),
      'cc leaked into gml_settings');
  });
  G.state.shape = savedShape;
  G.state.results = new Map();
}

// ---- audit #5: Stop during a STANDALONE email crawl must not relabel the
// last COMPLETED extraction as 'stopped' (the crawl holds the same UI latch)
{
  _store.gml_lastRun = { schema: 2, results: [{ name: 'Finished Run', lat: 1, lng: 2 }],
    count: 1, totalFound: 7, runState: 'done' };
  _store.gml_runState = { state: 'done', at: Date.now() };
  G.state.results = new Map([['kx', { name: 'X', lat: 1, lng: 2, matchedQueries: ['x'] }]]);
  G.emails.running = true;
  G.ui.setRunning(true);            // exactly what a standalone crawl does
  G.state.extractionActive = false;
  G.ui.el.btnStop.dispatchEvent(new w.Event('click', { bubbles: true }));
  test('Stop during a standalone crawl keeps the finished run "done"', () => {
    assert.strictEqual(_store.gml_lastRun.runState, 'done',
      'gml_lastRun relabelled to: ' + _store.gml_lastRun.runState);
    assert.strictEqual(_store.gml_runState.state, 'done',
      'gml_runState relabelled to: ' + _store.gml_runState.state);
    assert.strictEqual(_store.gml_lastRun.totalFound, 7, 'snapshot was touched');
    assert.strictEqual(G.state.abortEmails, true, 'the crawl abort via abortEmails');
  });
  G.emails.running = false;
  G.ui.setRunning(false);
  G.state.abort = false;
  G.state.abortEmails = false;
}

// ...while stopping a REAL extraction still records 'stopped' + its rows
{
  G.state.running = true;
  G.state.extractionActive = true;
  G.emails.running = false;
  G.ui.el.btnStop.dispatchEvent(new w.Event('click', { bubbles: true }));
  test('Stop during an extraction still records runState "stopped"', () => {
    assert.strictEqual(_store.gml_lastRun.runState, 'stopped',
      'got ' + _store.gml_lastRun.runState);
    assert.strictEqual(_store.gml_runState.state, 'stopped');
    assert.strictEqual(_store.gml_lastRun.count, 1, 'in-flight rows must survive');
  });
  G.state.running = false;
  G.state.extractionActive = false;
  G.state.abort = false;
  G.state.abortEmails = false;
}

// ---- audits #2/#6 + #3: heartbeat after EVERY site + the crawl's FINAL
// refresh is guarded against a partial G.main (drive a REAL mini-crawl)
(async () => {
  const heartbeats = [];
  chrome.runtime.sendMessage = (msg, cb) => {
    if (msg && msg.type === 'gml-heartbeat') heartbeats.push(msg);
    const resp = (msg && msg.type === 'gml-find-email')
      ? { ok: true, email: 'found@site.com', emails: ['found@site.com'], socials: {} }
      : { ok: true };
    if (cb) cb(resp);
  };
  const mainBackup = G.main;
  const realHeartbeat = mainBackup.sendHeartbeat.bind(mainBackup);
  let loopHeartbeats = 0;
  G.main = {
    saveIncremental() {},
    // partial on purpose: NO resultsList (audit #3) — the crawl must still
    // complete; the heartbeat counter rides the real send for realism
    sendHeartbeat(label) {
      if (/^Emails \d+\//.test(label)) loopHeartbeats++;
      realHeartbeat(label);
    }
  };
  const crawlTargets = [
    { name: 'Site A', website: 'https://example.com/', lat: 1, lng: 2, matchedQueries: [] },
    { name: 'Site B', website: 'https://example.org/', lat: 1, lng: 2, matchedQueries: [] },
    { name: 'Site C', website: 'https://example.net/', lat: 1, lng: 2, matchedQueries: [] }
  ];
  const err = await G.emails.run(crawlTargets.slice()).then(() => null, (e) => e);
  test('crawl with a partial G.main completes (guarded final refresh)', () => {
    assert.strictEqual(err, null, 'crawl threw: ' + (err && err.stack));
    assert.strictEqual(G.emails.running, false, 'crawl latch released');
    assert.strictEqual(crawlTargets[0].email, 'found@site.com', 'email not merged');
  });
  test('heartbeat fires after EVERY site attempt (popup freshness)', () => {
    assert.strictEqual(loopHeartbeats, 3,
      'one heartbeat per site expected, got ' + loopHeartbeats);
    assert.ok(heartbeats.length >= 4, 'final heartbeat missing (got ' + heartbeats.length + ')');
    assert.strictEqual(heartbeats[heartbeats.length - 1].state, 'idle',
      'the crawl end heartbeat honestly reports idle');
  });
  G.main = mainBackup;
  chrome.runtime.sendMessage = (msg, cb) => { if (cb) cb({ ok: true }); };

  console.log(results.join('\n'));
  const fails = results.filter((r) => r.startsWith('FAIL')).length;
  console.log(fails ? '\n' + fails + ' FAILURE(S)' : '\nALL PASS (' + results.length + ' checks)');
  process.exit(fails ? 1 : 0);
})().catch((e) => {
  console.error('ui-check crashed:', e);
  process.exit(1);
});
