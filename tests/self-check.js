/* Map Lasso — assert-based self-checks for the pure helpers.
 * Run with:  node tests/self-check.js
 * (No test framework: these are the ground-truth rules the extractor relies on.)
 */
'use strict';
const fs = require('fs');
const path = require('path');
const assert = require('assert');

global.window = global.window || {};
global.self = global;

// minimal chrome.storage stub so 03-crm.js can be exercised here
const _store = {};
global.chrome = {
  storage: {
    local: {
      get(keys, cb) {
        const o = {};
        for (const k of [].concat(keys)) if (k in _store) o[k] = _store[k];
        cb(o);
      },
      set(obj, cb) { Object.assign(_store, obj); if (cb) cb(); }
    }
  },
  runtime: {}
};

const load = (f) => new Function(fs.readFileSync(path.join(__dirname, '..', f), 'utf8'))();
load('content/00-shared.js');
load('content/01-core.js');
load('content/03-crm.js');

const X = window.GMLX;
const G = window.GML;

let n = 0;
const ok = (cond, msg) => { assert.ok(cond, msg); n++; };
const eq = (a, b, msg) => { assert.strictEqual(a, b, msg + ' (got ' + a + ')'); n++; };

/* ---- phone normalization (toll-free edge cases) ---- */
eq(X.normalizePhone('1800 123 4567', '91').e164, '+9118001234567', '1800 toll-free gets cc');
eq(X.normalizePhone('1860 123 4567', '91').e164, '+9118601234567', '1860 toll-free gets cc');
eq(X.normalizePhone('1800 123 4567', '1').e164, '+18001234567', '1800 in US left alone');
eq(X.normalizePhone('0091 98765 43210', '91').e164, '+919876543210', '00 prefix');
eq(X.normalizePhone('98765 43210', '').ok, false, 'bare national number without cc is refused');

/* ---- email ranking: multi-part public suffix must not count as base ---- */
const picked = X.pickEmail(['john@gmail.com', 'info@shop.co.uk'], 'https://shop.co.uk');
eq(picked, 'info@shop.co.uk', 'same .co.uk domain beats gmail');
eq(X.pickEmail(['a@other.co.uk', 'me@gmail.com'], 'https://myshop.co.uk'), 'me@gmail.com',
  'unrelated .co.uk address does not get the same-domain bonus');

/* ---- SSRF guard ---- */
const privateHosts = ['http://localhost/', 'http://localhost./', 'http://127.0.0.1/',
  'http://2130706433/', 'http://0x7f000001/', 'http://127.1/', 'http://[::1]/',
  'http://192.168.1.1/', 'http://printer/', 'http://nas.local/'];
for (const u of privateHosts) ok(X.isPrivateHost(u), 'private: ' + u);
const publicHosts = ['https://example.com/', 'https://shop.example.co.uk/',
  'https://sub.example.com/'];
for (const u of publicHosts) ok(!X.isPrivateHost(u), 'public: ' + u);

/* ---- full crawl-safety gate (v2.6.0) ---- */
eq(X.crawlBlockReason('https://example.com/'), null, 'public https site crawlable');
eq(X.crawlBlockReason('http://example.com/'), null, 'public http site crawlable');
eq(X.crawlBlockReason('https://example.com:443/'), null, 'explicit 443 is fine');
eq(X.crawlBlockReason('http://example.com:80/'), null, 'explicit 80 is fine');
eq(X.crawlBlockReason('http://example.com:8080/'), 'non-standard port', 'custom port refused');
eq(X.crawlBlockReason('https://example.com:9443/'), 'non-standard port', 'custom https port refused');
eq(X.crawlBlockReason('http://user@example.com/'), 'embedded credentials', 'userinfo refused');
eq(X.crawlBlockReason('ftp://example.com/'), 'not an http(s) url', 'ftp refused');
eq(X.crawlBlockReason('javascript:alert(1)'), 'not an http(s) url', 'javascript url refused');
eq(X.crawlBlockReason('http://127.0.0.1/'), 'private network address', 'loopback refused');
eq(X.crawlBlockReason('http://2130706433/'), 'private network address', 'integer IP literal refused');
eq(X.crawlBlockReason('http://printer/'), 'private network address', 'bare single-label host refused');
eq(X.crawlBlockReason('http://nas.local/'), 'private network address', '.local refused');
eq(X.crawlBlockReason('not a url'), 'not a valid url', 'garbage refused');
eq(X.crawlBlockReason(''), 'not a valid url', 'empty refused');

/* ---- v2.6.1 regression suite (second audit: sort order, email
 *        precedence tie, crawl overblock, heartbeat of a standalone
 *        email crawl) ---- */
{
  // 1. Email picker precedence: a generic provider must NEVER outrank (or
  //    tie with) the site's own base domain — the old +5/+3/+3 scoring made
  //    base-domain and generic TIE at +3 and the tie broke by discovery
  //    order, so contact@gmail.com beat info@example.com whenever it
  //    appeared first in the HTML.
  eq(X.pickEmail(['contact@gmail.com', 'info@example.com'], 'https://shop.example.com'),
    'info@example.com', 'base-domain mailbox beats a gmail even when listed second');
  eq(X.pickEmail(['info@example.com', 'contact@gmail.com'], 'https://shop.example.com'),
    'info@example.com', 'base-domain mailbox beats a gmail in discovery order too');
  eq(X.pickEmail(['hello@gmail.com', 'sales@shop.example.com'], 'https://shop.example.com'),
    'sales@shop.example.com', 'same-host mailbox wins over a good-local gmail');
  // a good local-part (+2) can no longer bridge the 20-point tier gap
  eq(X.pickEmail(['contact@gmail.com', 'officelist@example.com'], 'https://shop.example.com'),
    'officelist@example.com', 'GOOD_LOCAL cannot promote a generic provider above base domain');
  // no-reply is still usable as the last resort (documented)
  eq(X.pickEmail(['noreply@shop.example.com'], 'https://shop.example.com'),
    'noreply@shop.example.com', 'no-reply alone is still picked');
  eq(X.pickEmail(['noreply@shop.example.com', 'randompersonalbox@gmail.com'],
    'https://shop.example.com'), 'noreply@shop.example.com',
    'base-domain no-reply still outranks a generic provider (documented precedence)');

  // 2. Crawl gate no longer overblocks legitimate public sites (audit #4)
  //    while every private/special range stays refused.
  eq(X.crawlBlockReason('https://[2001:4860:4860::8888]/'), null,
    'public IPv6 literal site is crawlable');
  eq(X.crawlBlockReason('https://[2606:4700:4700::1111]/'), null,
    'another public IPv6 global-unicast literal is crawlable');
  eq(X.crawlBlockReason('http://8.8.8.8/'), null,
    'public IPv4 literal site is crawlable');
  eq(X.crawlBlockReason('https://xn--bcher-kva.de/'), null,
    'punycode/IDN host is crawlable');
  eq(X.crawlBlockReason('https://xn--e1afmkfd.xn--p1ai/'), null,
    'punycode TLD (IDN root, e.g. .рф) is crawlable');
  ok(!X.isPrivateHost('https://[2001:4860:4860::8888]/'), 'public IPv6 is not private');
  // ...and every private / special range still refuses:
  for (const u of ['https://[::1]/', 'https://[fc00::1]/', 'https://[fd12::1]/',
    'https://[fe80::1]/', 'https://[ff02::1]/', 'https://[::]/',
    'https://[2001:db8::1]/', 'https://[::ffff:192.168.1.1]/',
    'https://[::ffff:10.0.0.1]/']) {
    ok(X.isPrivateHost(u), 'still private: ' + u);
    eq(X.crawlBlockReason(u), 'private network address', 'gate refuses ' + u);
  }
  // a zone-id host (fe80::1%eth0) cannot parse as a URL at all — the gate's
  // first layer refuses it before the private-host layer is even asked
  eq(X.crawlBlockReason('https://[fe80::1%25eth0]/'), 'not a valid url',
    'zone-id host is refused as unparseable');
  for (const u of ['http://10.0.0.5/', 'http://172.16.0.9/', 'http://172.31.255.1/',
    'http://192.168.0.1/', 'http://169.254.1.1/', 'http://100.64.0.1/',
    'http://198.51.100.7/', 'http://203.0.113.9/', 'http://224.0.0.1/',
    'http://240.0.0.1/', 'http://0.1/']) {
    ok(X.isPrivateHost(u), 'still private v4: ' + u);
    eq(X.crawlBlockReason(u), 'private network address', 'gate refuses ' + u);
  }
  eq(X.crawlBlockReason('http://example.com:8443/'), 'non-standard port',
    'non-standard ports still refused');

  // 3. One shared sort comparator drives BOTH the panel render and the
  //    export order (audit #1): every option reorders, ties are stable and
  //    rows without matchedQueries/rating/reviews never throw.
  {
    const rows = [
      { name: 'Zeta Cafe', category: 'cafe', matchedQueries: ['cafe'], rating: 4.9, reviews: 10 },
      { name: 'Alpha Diner', category: 'diner', matchedQueries: ['diner'], rating: 3, reviews: 900 },
      { name: 'Mid Motel', category: 'atm', matchedQueries: ['atm'], rating: null, reviews: null }
    ];
    const orderOf = (by) => X.sortResultsBy(rows.slice(), by).map((r) => r.name);
    eq(orderOf('name').join('|'), 'Alpha Diner|Mid Motel|Zeta Cafe', 'sort name A-Z');
    eq(orderOf('rating').join('|'), 'Zeta Cafe|Alpha Diner|Mid Motel', 'sort top rated (missing last)');
    eq(orderOf('reviews').join('|'), 'Alpha Diner|Zeta Cafe|Mid Motel', 'sort most reviewed (missing last)');
    eq(orderOf('default').join('|'), 'Mid Motel|Zeta Cafe|Alpha Diner', 'sort category order');
    // 'newest': new leads first, then firstSeen desc
    const byNew = X.sortResultsBy([
      { name: 'A', firstSeen: '2026-01-01T00:00:00Z' },
      { name: 'B', isNew: true, firstSeen: '2026-01-01T00:00:00Z' },
      { name: 'C', firstSeen: '2026-03-01T00:00:00Z' }
    ], 'newest').map((r) => r.name);
    eq(byNew.join('|'), 'B|C|A', 'newest: isNew first, then firstSeen desc');
    // robustness: rows missing matchedQueries must not throw (the old inline
    // default comparator dereferenced matchedQueries[0] unguarded). A row
    // with no category at all sorts before any categorized row ('' < 'x').
    const messy = [{ name: 'B' }, { name: 'A', category: 'x' }];
    eq(X.sortResultsBy(messy, 'default').map((r) => r.name).join('|'), 'B|A',
      'rows without matchedQueries sort safely');
    ok(X.sortResultsBy([], 'name') != null, 'empty list sorts to empty');
  }
}

/* ---- CSV formula-injection guard ---- */
const f = G.csv.field;
const unq = (s) => (s.charAt(0) === '"' ? s.slice(1, -1).replace(/""/g, '"') : s);
ok(unq(f('=HYPERLINK("http://x")')).startsWith("'"), 'formula gets apostrophe');
ok(unq(f('\t=1+1')).startsWith("'"), 'leading tab before formula gets apostrophe');
ok(unq(f('\r=1+1')).startsWith("'"), 'leading CR before formula gets apostrophe');
eq(f('+91 98765 43210'), '+91 98765 43210', 'phone stays clean');
eq(f('-75.4705'), '-75.4705', 'negative number stays a number');

/* ---- early-stop: three consecutive all-outside pages from page 3 ---- */
ok(!G._earlyStop(2, 'stop-inshape', 9), 'never stops before page 3');
ok(!G._earlyStop(3, 'stop-inshape', 2), 'needs a streak of three');
ok(G._earlyStop(4, 'stop-inshape', 3), 'stops at a streak of three');
ok(G._earlyStop(0, 'stop', 0), "'stop' is immediate");

/* ---- place URL parsing ---- */
const p = G.parse.placeHref('https://www.google.com/maps/place/X/data=!4m2!3d12.9716!4d77.5946!1s0x0:0x0');
eq(p.lat, 12.9716, 'exact lat');
eq(p.lng, 77.5946, 'exact lng');
eq(p.placeId, '0x0:0x0', 'place id');
eq(G.map.parseViewFromUrl('https://www.google.com/maps/@12.97,77.59,15z').zoom, 15, 'url zoom');

/* ---- dedupe key: same name 1 km apart must not collapse ---- */
const k1 = G.resultKey({ name: 'Cafe A', lat: 12.9716, lng: 77.5946 });
const k2 = G.resultKey({ name: 'Cafe A', lat: 12.9816, lng: 77.5946 });
ok(k1 !== k2, 'name-keyed rows in different geo buckets are distinct');

/* ---- CSV: E.164 survives a spreadsheet round-trip ---- */
eq(G.csv.textPhone('+91987800243'), '="+91987800243"', 'E.164 gets a text wrapper');
eq(G.csv.field(G.csv.textPhone('+91987800243')), '"=""+91987800243"""',
  'the phone wrapper is quoted, not apostrophe-escaped');
eq(G.csv.field('-75.47058'), '-75.47058', 'negative coordinates stay numbers');
// the apostrophe-prefixed cell gets CSV-quoted when the value contains a
// quote — assert on the UNQUOTED cell content (this test forgot unq() and
// always failed in v2.3.0)
ok(unq(f('=HYPERLINK("x")')).charAt(0) === "'", 'formula injection still guarded');
ok(unq(f('+91abc')).charAt(0) === "'", 'non-phone plus values still guarded');

/* ---- address sanity: PIN district ---- */
eq(X.pinDistrict('Shop No. 5, Puda Market, Field Gunj, Ludhiana, Punjab 141008'), '141',
  'Ludhiana PIN district');
eq(X.pinDistrict('NH-5, Ludhiana Road, Satyewala, Firozpur, Punjab 152004'), '152',
  'Ferozepur PIN district');
eq(X.pinDistrict('Shop no. 44, Bazar Number 2'), '', 'no PIN -> no district');

/* ---- v2.3.1: spam-pin district split (the "extension went to Ludhiana" bug) ----
 * The user's real run: 58 Ferozepur (152xxx) rows, 7 Ludhiana (141xxx) spam
 * pins, 17 rows without a PIN. The 7 must be the drop set. */
{
  const rows = [];
  for (let i = 0; i < 58; i++) {
    rows.push({ name: 'Fzr ' + i, address: 'Bazar ' + i + ', Firozpur, Punjab 15200' + (i % 5) });
  }
  for (let i = 0; i < 7; i++) {
    rows.push({ name: 'Ldh ' + i, address: 'Field Gunj, Ludhiana, Punjab 141008' });
  }
  for (let i = 0; i < 17; i++) {
    rows.push({ name: 'NoPin ' + i, address: 'Shop no. ' + (i + 1) });
  }
  const ds = G.districtSplit(rows);
  eq(ds.district, '152', 'majority district is the area district');
  eq(ds.dropKeys.size, 7, 'exactly the 7 Ludhiana spam rows are dropped');
  // a small result set must NOT be judged (a shape can span districts)
  eq(G.districtSplit(rows.slice(0, 3)).dropKeys, null, '3 rows -> no verdict');
  // an unclear majority must NOT be judged
  const mixed = [
    { name: 'a', address: 'x, Firozpur, Punjab 152001' },
    { name: 'b', address: 'x, Firozpur, Punjab 152001' },
    { name: 'c', address: 'x, Ludhiana, Punjab 141008' },
    { name: 'd', address: 'x, Moga, Punjab 142001' }
  ];
  eq(G.districtSplit(mixed).dropKeys, null, 'no 60% majority -> no verdict');
}

/* ---- v2.3.1: calling-code auto-detection from the drawn area ---- */
eq(X.guessCcFromLatLon(30.92, 74.62), '91', 'Ferozepur shape center -> +91');
eq(X.guessCcFromLatLon(7.9, 80.7), '94', 'Sri Lanka -> +94 (before India box)');
eq(X.guessCcFromLatLon(23.8, 90.4), '880', 'Dhaka -> +880');
eq(X.guessCcFromLatLon(27.7, 85.3), '977', 'Kathmandu -> +977');
eq(X.guessCcFromLatLon(40.7, -74.0), '1', 'New York -> +1');
eq(X.guessCcFromLatLon(51.5, -0.1), '44', 'London -> +44');
eq(X.guessCcFromLatLon(48.85, 2.35), '33', 'Paris -> +33');
eq(X.guessCcFromLatLon(0, 0), '', 'middle of the ocean -> no guess');
eq(X.guessCcFromLatLon(null, 74.6), '', 'invalid input -> no guess');

/* ---- v2.3.1: card classifier — plus codes and street text are not categories ---- */
{
  const c = G.parse.classifyLines(['B town café & Restro', 'WJCV+GQC · Coffee shop', 'Closes 10 PM'],
    { name: 'B town café & Restro' });
  eq(c.category, 'Coffee shop', 'plus code never wins the category score');
  const t = G.parse.classifyLines(
    ['Shri Naivedyam Sweets & Bakers', 'GT Rd, near Pilot Chowk · Indian sweets shop'],
    { name: 'Shri Naivedyam Sweets & Bakers' });
  eq(t.category, 'Indian sweets shop', 'street descriptor never wins the category');
  ok(!t.types || !/Rd|Chowk/.test(t.types), 'street text stays out of the Types column');
}

/* ---- v2.3.2: classifier regression suite (real bug rows from the newest CSV) ---- */
{
  // bare house number must not win the category ("6" beat "Health and beauty shop")
  const g = G.parse.classifyLines(['Gulzar Clinic Shop', '6 · Health and beauty shop', '6, Firozpur, Punjab 152001'],
    { name: 'Gulzar Clinic Shop' });
  eq(g.category, 'Health and beauty shop', 'house number never wins the category');
  eq(g.address, '6, Firozpur, Punjab 152001', 'house number merges into the address');
  eq(g.types, null, 'house number stays out of Types');

  // a line with a postal PIN is ONE address line ("Cantonment Area" used to
  // become the Category of cards with no category at all)
  const s = G.parse.classifyLines(['Cantonment Area, Ferozepur Cantt, Firozpur, Punjab 152001', '7, Suzi Bazar'],
    { name: 'SHOP NO 69' });
  eq(s.category, null, 'PIN line fragments never become the category');
  eq(s.address, '7, Suzi Bazar, Cantonment Area, Ferozepur Cantt, Firozpur, Punjab 152001',
    'PIN line merges into the full address');

  // plus codes are captured — standalone AND fused into bigger fragments
  const b = G.parse.classifyLines(['WJCV+GQC · Coffee shop'], { name: 'B town café & Restro' });
  eq(b.plusCode, 'WJCV+GQC', 'standalone plus code captured');
  eq(b.category, 'Coffee shop', 'category survives plus-code extraction');
  const v = G.parse.classifyLines(['Chicken & Mutton Shop · WJJV+C3P, Malwal Road'], { name: 'Vijay meat shop' });
  eq(v.plusCode, 'WJJV+C3P', 'fused plus code captured');
  eq(v.category, 'Chicken & Mutton Shop', 'fused plus code never wins the category');
  eq(v.address, 'Malwal Road', 'street remainder of a fused fragment is address material');

  // status line "Closes soon · 5 PM" must land in Hours (not Types / Address)
  const d = G.parse.classifyLines(['Computer store', 'Closes soon · 5 PM', 'Opens 10 AM Mon'],
    { name: 'Dell Exclusive Store - Ferozpur' });
  eq(d.category, 'Computer store', 'category beats the status line');
  ok(d.hours && d.hours.indexOf('Closes soon') !== -1 && d.hours.indexOf('5 PM') !== -1,
    '"Closes soon · 5 PM" lands in Hours');
  ok(!d.types && !d.address, 'status fragments stay out of Types and Address');

  // street fragment after the fused business name
  const l = G.parse.classifyLines(['Fruit and vegetable store · WJP7+G8H Lakhwinder Fruit Shop, Jhoke Rd'],
    { name: 'Lakhwinder Fruit Shop' });
  eq(l.plusCode, 'WJP7+G8H', 'plus code captured from the fused name fragment');
  eq(l.category, 'Fruit and vegetable store', 'fused name fragment does not distort the category');
  ok(l.address && /Jhoke Rd/.test(l.address), 'street after the name is kept as address');

  // a bare phone line is a phone, not an address ("098779" contains 6 digits)
  const ph = G.parse.classifyLines(['098779 00243', 'Grocery store'], { name: '99 Store' });
  eq(ph.phone, '098779 00243', 'phone line stays a phone');
  ok(!ph.address, 'phone line never becomes the address');

  // social URL routing (Google's "website" link is often a social profile)
  eq(X.socialKindOfUrl('https://www.instagram.com/inder_mobile_shop'), 'instagram', 'instagram url kind');
  eq(X.socialKindOfUrl('https://www.facebook.com/pages/category/Bridal-Shop/X/'), 'facebook', 'facebook url kind');
  eq(X.socialKindOfUrl('https://x.com/shop'), 'twitter', 'x.com url kind');
  eq(X.socialKindOfUrl('https://www.youtube.com/@shop'), 'youtube', 'youtube url kind');
  eq(X.socialKindOfUrl('https://wa.me/919877900243'), 'whatsapp',
    'wa.me is a whatsapp chat link (v2.4.1 — no longer a silent no-kind)');
  eq(X.socialKindOfUrl('https://www.cremeborne.com/'), '', 'real site -> no kind');
}

/* ---- v2.3.3 regression suite (bugs proven on the Jagraon reference file,
 *        1,775 rows exported 2026-12-16) ---- */
{
  // 1. fused "phone, address" fragment: 741 rows had their phone buried in
  //    the Address column with the Phone cell left empty (ANIL KUMAR row)
  const j = G.parse.classifyLines(
    ['Open · Closes 8 PM · 094639 47850, Regal market, NEAR, JHANSI RANI CHOWNK'],
    { name: 'ANIL KUMAR GOBIND LIC OF INDIA' });
  eq(j.phone, '094639 47850', 'phone split out of a fused phone+address fragment');
  ok(j.address && j.address.indexOf('094639') === -1 && /Regal market/.test(j.address),
    'address keeps the street but not the phone');
  ok(j.hours && /Closes 8 PM/.test(j.hours), 'status line lands in Hours');
  ok(!j.types, 'no Types garbage from the fused fragment');

  // 2. review excerpts never become Types / Category (Kunika & Associates)
  const rv = G.parse.classifyLines(
    ['Chartered accountant', '"Got my ITR filed within 1 hour and smoothly."', '4.2(22)'],
    { name: 'Kunika & Associates (CA in Jagraon)' });
  eq(rv.category, 'Chartered accountant', 'review quote never wins the category');
  eq(rv.types, null, 'review quote never reaches Types');
  eq(rv.reviews, 22, 'review count still parsed');

  // 3. price range pills go to Price, service options stay in Types
  const pr = G.parse.classifyLines(
    ['₹800–1,000 · No-contact delivery', 'Bakery and Cake Shop'],
    { name: "CHAWLA BAKER'S" });
  eq(pr.price, '₹800–1,000', 'price range pill captured into Price');
  ok(!pr.types || pr.types.indexOf('₹') === -1, 'price range stays out of Types');
  ok(pr.types && pr.types.indexOf('No-contact delivery') !== -1, 'service option stays in Types');

  // 4. Category never echoes the business name (Nirmal And Sons row)
  const nm = G.parse.classifyLines(
    ['Nirmal And Sons · Auto parts store'], { name: 'Nirmal And Sons' });
  eq(nm.category, 'Auto parts store', 'name fragment never becomes the category');

  // 5. coded plot numbers are address material, not Types (PREM ACCOUNTANCY)
  const pl = G.parse.classifyLines(['B-V-879/1'], { name: 'PREM ACCOUNTANCY' });
  ok(pl.address && pl.address.indexOf('B-V-879/1') !== -1, 'plot code lands in Address');
  eq(pl.types, null, 'plot code stays out of Types');

  // 6. toll-free numbers keep the Phone value but NEVER get a wa.me link
  const tf = X.normalizePhone('1800 500 5555', '91');
  eq(tf.e164, '+9118005005555', 'toll-free keeps its internationalized phone');
  eq(tf.wa, '', 'toll-free gets no WhatsApp link');
  eq(tf.tollFree, true, 'toll-free flag set');
  eq(X.normalizePhone('1860 266 2666', '91').tollFree, true, '1860 helpline flagged');
  ok(!X.normalizePhone('98765 43210', '91').tollFree, 'normal mobile not flagged');
  // an Indian mobile starting 800 must NOT be treated as US toll-free
  ok(!X.normalizePhone('80001 23456', '91').tollFree &&
    X.normalizePhone('80001 23456', '91').wa === 'https://wa.me/918000123456',
    '800-prefixed Indian mobile stays WhatsApp-able');

  // 7. a bare E.164 reaching the CSV without textPhone() still survives Excel
  eq(G.csv.field('+918037896791'), '"=""+918037896791"""',
    'bare E.164 is wrapped Excel-proof (289 destroyed numbers in Jagraon)');
  eq(G.csv.field('+91 98765 43210'), '+91 98765 43210', 'spaceful phone stays plain text');
}

/* ---- v2.4.0 regression suite (bugs proven on leads_20261217-0113.xlsx,
 *        the 79-row Jagraon export) ---- */
{
  // 1. Unicode math-bold Google titles fold back to plain letters
  //    (Fairdeal Gallery row: 𝗙𝗮𝗶𝗿𝗱𝗲𝗮𝗹 … exported as code-point soup)
  eq(G.normalizeDisplayName('\u{1D5D9}\u{1D5EE}\u{1D5F6}\u{1D5FF}\u{1D5F1}\u{1D5F2}\u{1D5EE}\u{1D5F9} Gallery'),
    'Fairdeal Gallery', 'math-bold title NFKC-folds to plain letters');
  eq(G.normalizeDisplayName('Cafe\u200b Zero\u00a0Width'), 'Cafe Zero Width',
    'zero-width chars stripped, nbsp folded');
  eq(G.normalizeName('\u{1D5D9}\u{1D5EE}\u{1D5F6}\u{1D5FF}\u{1D5F1}\u{1D5F2}\u{1D5EE}\u{1D5F9} Store'),
    G.normalizeName('Fairdeal Store'), 'math-bold and plain names share one dedupe key');

  // 2. a LONE street word never wins the Category ("Near" was Calcutta
  //    Cloth House's Category)
  const near = G.parse.classifyLines(['Near', 'Clothing store'], { name: 'Calcutta Cloth House' });
  eq(near.category, 'Clothing store', 'lone "Near" never wins the category');
  ok(near.address && /Near/.test(near.address), '"Near" is kept as address material');

  // 3. road codes never win the Category ("SH51" was SHREE ROOP STORE's)
  const sh = G.parse.classifyLines(['SH51', 'Grocery store'], { name: 'SHREE ROOP STORE' });
  eq(sh.category, 'Grocery store', 'road code SH51 never wins the category');
  ok(sh.address && /SH51/.test(sh.address), 'SH51 lands in the address');

  // 4. an all-Title-Case locality line with no category noun is a place
  //    name ("Kukar Chounk" was Oberoi Fashion Shop's Category, "Agwar
  //    Lopon" was Sidana toy shop's)
  const loc1 = G.parse.classifyLines(['Kukar Chounk'], { name: 'Oberoi Fashion Shop' });
  eq(loc1.category, null, 'bare locality line -> no invented Category');
  ok(loc1.address && /Kukar Chounk/.test(loc1.address), 'locality kept as address');
  const loc2 = G.parse.classifyLines(['Kukar Chounk', 'Clothing store'],
    { name: 'Oberoi Fashion Shop' });
  eq(loc2.category, 'Clothing store', 'real category beats the locality line');
  const loc3 = G.parse.classifyLines(['Agwar Lopon', 'Toy store'], { name: 'Sidana toy shop' });
  eq(loc3.category, 'Toy store', 'village locality never wins over Toy store');

  // 5. real categories keep working through the new guards
  for (const [lines, want] of [
    [['Bakery and Cake Shop'], 'Bakery and Cake Shop'],
    [['Supermarket'], 'Supermarket'],
    [['Pet groomer'], 'Pet groomer'],
    [['Outlet mall'], 'Outlet mall'],
    [['Electronics wholesaler'], 'Electronics wholesaler'],
    [['Model Town', 'Clothing store'], 'Clothing store']
  ]) {
    const c = G.parse.classifyLines(lines, { name: 'X Shop' });
    eq(c.category, want, 'real category still wins: ' + lines.join(' | '));
  }

  // 6. a category that is verbatim INSIDE the row's own address is a
  //    locality that slipped through — demoted, never invented
  const dem = G.parse.classifyLines(
    ['Toy store', 'Toy store market, Jagraon, Punjab 142026'], { name: 'X' });
  eq(dem.category, null, 'category contained in its own address is demoted');
  ok(dem.types && /Toy store/.test(dem.types), 'demoted category moves to Types');

  // 7. native XLSX export — a real ZIP containing a real worksheet
  const xl = G.csv.toXLSX(['Name', 'Phone', 'Rating', 'Twitter/X'], [
    ['Café & Co <Shop>', '="+91987800243"', 4.6, 'https://x.com/shop'],
    ['Fairdeal \u{1D5D9}\u{1D5E5}', '', '', 'https://wa.me/91987800243']
  ]);
  ok(xl instanceof Uint8Array, 'toXLSX returns bytes');
  ok(xl[0] === 0x50 && xl[1] === 0x4B, 'bytes start with the PK zip magic');
  // minimal central-directory reader (STORE zip)
  const dv = new DataView(xl.buffer, xl.byteOffset, xl.byteLength);
  let eocd = -1;
  for (let i = xl.length - 22; i >= Math.max(0, xl.length - 65557); i--) {
    if (dv.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
  }
  ok(eocd >= 0, 'EOCD record present');
  const entryCount = dv.getUint16(eocd + 10, true);
  eq(entryCount, 6, 'six zip parts (content types, rels, workbook, rels, styles, sheet)');
  let off = dv.getUint32(eocd + 16, true);
  const entries = [];
  for (let i = 0; i < entryCount; i++) {
    assert.strictEqual(dv.getUint32(off, true), 0x02014b50, 'central dir signature');
    eq(dv.getUint16(off + 10, true), 0, 'method is STORE (0) for ' + i);
    const csize = dv.getUint32(off + 20, true);
    const namelen = dv.getUint16(off + 28, true);
    const extralen = dv.getUint16(off + 30, true);
    const crc = dv.getUint32(off + 16, true);
    const lho = dv.getUint32(off + 42, true);
    const name = new TextDecoder().decode(xl.subarray(off + 46, off + 46 + namelen));
    eq(dv.getUint32(lho, true), 0x04034b50, 'local header follows for ' + name);
    const lnamelen = dv.getUint16(lho + 26, true);
    const lextralen = dv.getUint16(lho + 28, true);
    const start = lho + 30 + lnamelen + lextralen;
    const data = xl.subarray(start, start + csize);
    eq(crc, G.csv._crc32(data), 'stored CRC matches the payload (' + name + ')');
    eq(dv.getUint32(off + 20, true), dv.getUint32(off + 24, true), 'compressed == stored size');
    entries.push({ name, data });
    off += 46 + namelen + extralen;
  }
  const byName = Object.fromEntries(entries.map((e) => [e.name, e.data]));
  for (const req of ['[Content_Types].xml', '_rels/.rels', 'xl/workbook.xml',
    'xl/_rels/workbook.xml.rels', 'xl/styles.xml', 'xl/worksheets/sheet1.xml']) {
    ok(byName[req] && byName[req].length > 0, 'zip part present: ' + req);
  }
  const sheetTxt = new TextDecoder().decode(byName['xl/worksheets/sheet1.xml']);
  ok(sheetTxt.includes('Café &amp; Co &lt;Shop&gt;'), 'XML-escaped string cell');
  ok(sheetTxt.includes('<v>4.6</v>'), 'numeric rating cell');
  ok(sheetTxt.includes('>+91987800243<'), 'phone is a PLAIN text cell (no ="…" wrapper)');
  ok(!sheetTxt.includes('=&quot;+91'), 'no CSV text-formula leaked into the xlsx');
  ok(sheetTxt.includes('s="1"'), 'header cells carry the bold style');
  ok(sheetTxt.includes('state="frozen"'), 'header row frozen');
  ok(sheetTxt.includes('Fairdeal \u{1D5D9}\u{1D5E5}'), 'non-phone strings are never NFKC-mangled here');
  const styleTxt = new TextDecoder().decode(byName['xl/styles.xml']);
  ok(styleTxt.includes('<b/>'), 'styles.xml defines the bold header font');
  const wbTxt = new TextDecoder().decode(byName['xl/workbook.xml']);
  ok(wbTxt.includes('name="Leads"'), 'workbook declares the Leads sheet');

  // 8. the escaper must leave '/' untouched — an unmapped character in the
  //    replace map stringifies as "undefined" (caught by a LibreOffice
  //    round-trip: every URL and "Twitter/X" died as "TwitterundefinedX")
  eq(G.csv._xlsxEsc('Twitter/X'), 'Twitter/X', 'slash is not escaped');
  eq(G.csv._xlsxEsc('a&b<c>"d"\'e'), 'a&amp;b&lt;c&gt;&quot;d&quot;&apos;e', 'xml specials escaped');
  ok(sheetTxt.includes('Twitter/X'), 'header keeps its slash');
  ok(sheetTxt.includes('https://wa.me/91987800243'), 'wa.me link intact in the sheet');
  ok(!sheetTxt.includes('undefined'), 'no "undefined" leak anywhere in the sheet');
}


/* ---- v2.5.0 regression suite (the deeper-bug-fix pass) ---- */
{
  // 1. a polygon EDGE crossing a search cell counts even when no rect corner
  //    lies inside the polygon and no polygon vertex lies inside the cell
  //    (the thin-slice case — leads near lasso edges were silently skipped,
  //    the cell was pruned as "pure waste")
  const band = [
    { lat: 0.35, lng: 2 }, { lat: 0.45, lng: 2 },
    { lat: 1.15, lng: -2 }, { lat: 1.05, lng: -2 }
  ];
  ok(G._cellTouchesPoly(0, 0, 1, 1, band) === true,
    'edge-crossing cell without corners/vertices inside is kept (thin slice)');
  ok(G._cellTouchesPoly(5, 5, 6, 6, band) === false,
    'a far-away cell is still pruned');
  // the classic detection paths keep working
  ok(G._cellTouchesPoly(0, 0, 1, 1, [
    { lat: 0.5, lng: 0.5 }, { lat: 0.6, lng: 0.5 }, { lat: 0.55, lng: 0.7 }]),
    'a polygon vertex inside the cell is kept');
  ok(G._cellTouchesPoly(-0.1, -0.1, 0.1, 0.1, [
    { lat: -0.5, lng: -0.5 }, { lat: -0.5, lng: 0.5 },
    { lat: 0.5, lng: 0.5 }, { lat: 0.5, lng: -0.5 }]),
    'a cell fully inside the polygon is kept (corners inside)');
}

// async part: the coordinate-resolution cache (defined here, runs from the
// final .then below so the printed assertion count stays correct)
function v250AsyncTests() {
  // 2. a transient coordinate-fetch failure must NOT be cached for the run —
  //    the old code cached null, freezing the failure so the card was later
  //    dropped as "no verifiable location"
  const realFetch = global.fetch;
  G._coordCache = new Map();
  G._placeFetchBudget = { count: 0, max: 100 };
  const goodUrl = 'https://www.google.com/maps/place/Good/data=!1s0xabc:0x123!3d9!4d9';
  const badUrl = 'https://www.google.com/maps/place/Bad/data=!1s0xbbb:0x456!3d9!4d9';
  global.fetch = async (url) => {
    if (String(url).indexOf('0xabc:0x123') !== -1) {
      return { text: async () => 'data=!1s0xabc:0x123!2sGood!3d12.9716!4d77.5946' };
    }
    throw new Error('transient network error');
  };
  const cands = [
    { url: goodUrl, lat: null, lng: null },
    { url: badUrl, lat: null, lng: null }
  ];
  return G.resolveCoords(cands, { max: 10 }).then((resolved) => {
    global.fetch = realFetch;
    eq(resolved, 1, 'one of two coordinate candidates resolved');
    eq(cands[0].lat, 12.9716, 'successful coordinates applied to the candidate');
    ok(G._coordCache.get(goodUrl), 'successful resolution is cached');
    ok(!G._coordCache.has(badUrl),
      'transient failure is NOT cached — the next resolveCoords retries it');
    G._coordCache = new Map();
    G._placeFetchBudget = null;
  });
}

/* ---- CRM: a status/notes edit on a record-less row must stick ---- */
G.crm._db = {};
G.crm._loaded = true;
G.state.results = new Map([['k1', { name: 'Cafe A', crmStatus: 'new' }]]);
G.crm.setStatus('k1', 'won');                    // async fn body runs synchronously
eq(G.crm.get('k1').status, 'won', 'status upserts a missing record');
eq(G.state.results.get('k1').crmStatus, 'won', 'live row mirrors the status');
G.crm.setNotes('k2', 'call back');
eq(G.crm.get('k2').notes, 'call back', 'note upserts a missing record');
G.crm.setStatus('k1', 'bogus').then((res) => {
  eq(res, false, 'unknown status is rejected');
  // v2.3.3: "First Seen" seeds from the row's discovery time — syncing 100
  // rows used to stamp every new record with the SAME Date.now() (all 1,775
  // Jagraon rows showed one identical First Seen, later than Extracted At)
  G.crm._db = {};
  const rows = [
    { name: 'Bakery B', _extractedAt: '2026-12-16T12:38:03.286Z' },
    { name: 'Cafe C', _extractedAt: '2026-12-16T15:30:30.578Z' }
  ];
  G.state.results = new Map(rows.map((r) => [G.resultKey(r), r]));
  return G.crm.sync(rows);
}).then(() => {
  eq(G.crm.get(G.resultKey({ name: 'Bakery B' })).firstSeen,
    Date.parse('2026-12-16T12:38:03.286Z'), 'First Seen = discovery time');
  ok(G.crm.get(G.resultKey({ name: 'Bakery B' })).firstSeen !==
    G.crm.get(G.resultKey({ name: 'Cafe C' })).firstSeen,
    'two rows discovered apart get distinct First Seen values');
  return v250AsyncTests();
}).then(() => {
  console.log('self-check: ' + n + ' assertions passed');
});

/* ---- v2.4.1 regression suite (bugs proven on leads_20261217-0144.xlsx,
 *        94 rows exported by the v2.4.0 build, audited 2026-12-17) ---- */
{
  // 1. WhatsApp chat deep links exported into the Website column
  //    (Calcutta Cloth House wa.link/ue2vwp; Moti General Store and
  //    Noor Pagri Centre api.whatsapp.com/send/?phone=…)
  eq(X.socialKindOfUrl('https://api.whatsapp.com/send/?phone=09417168118&text&type=phone_number&app_absent=0'),
    'whatsapp', 'api.whatsapp.com deep link kind');
  eq(X.socialKindOfUrl('https://wa.link/ue2vwp'), 'whatsapp', 'wa.link shortlink kind');
  eq(X.socialKindOfUrl('https://chat.whatsapp.com/AbCdEf123'), 'whatsapp', 'chat.whatsapp.com group link kind');
  eq(X.whatsappNumber('https://api.whatsapp.com/send/?phone=09417168118&text&type=phone_number&app_absent=0'),
    '09417168118', 'phone extracted from the api.whatsapp.com link');
  eq(X.whatsappNumber('https://wa.me/919877900243'), '919877900243', 'phone extracted from the wa.me path');
  eq(X.whatsappNumber('https://wa.link/ue2vwp'), '', 'wa.link shortlink is opaque (no invented number)');
  eq(X.whatsappNumber('https://www.cremeborne.com/'), '', 'a real site has no embedded number');
  // national trunk '0' in the embedded number resolves through normalizePhone
  eq(X.normalizePhone(X.whatsappNumber('https://api.whatsapp.com/send/?phone=09464600025&text&type=phone_number&app_absent=0'), '91').e164,
    '+919464600025', 'trunk-0 embedded number internationalizes correctly');

  // 2. the email finder must never fetch a WhatsApp chat link
  ok(X.isSocialPageUrl('https://wa.link/ue2vwp'), 'wa.link is skipped by the email finder');
  ok(X.isSocialPageUrl('https://api.whatsapp.com/send/?phone=09417168118'), 'api.whatsapp.com is skipped by the email finder');
  ok(!X.isSocialPageUrl('https://www.meebakers.com/'), 'real business site is still scanned');

  // 3. Google-provided social links kept tracking params / landing paths
  //    (Kamakshi's bake house ?cnvx=…; Navi Collection /profilecard/?igsh=…)
  eq(X.cleanSocialUrl('https://www.instagram.com/navi_collection_pb25/profilecard/?igsh=ZDQxbnVoZjRnNDM5'),
    'https://www.instagram.com/navi_collection_pb25', 'profilecard landing path + igsh stripped');
  eq(X.cleanSocialUrl('https://www.instagram.com/kamakshisbakehouse.jagraon?cnvx=MWd0NGgxMnQ4a25iMQ=='),
    'https://www.instagram.com/kamakshisbakehouse.jagraon', 'cnvx tracking stripped');
  eq(X.cleanSocialUrl('https://www.facebook.com/pages/category/Bridal-Shop/X/'),
    'https://www.facebook.com/pages/category/Bridal-Shop/X', 'facebook path kept, trailing slash trimmed');
  eq(X.cleanSocialUrl('https://www.instagram.com/chunk.sofheaven'),
    'https://www.instagram.com/chunk.sofheaven', 'already-clean link is unchanged');
  eq(X.cleanSocialUrl('https://www.facebook.com/profile.php?id=100063'),
    'https://www.facebook.com/profile.php?id=100063', 'query-is-identity links are never stripped');
  eq(X.cleanSocialUrl('https://www.youtube.com/watch?v=abc123'),
    'https://www.youtube.com/watch?v=abc123', 'watch links keep their video id');
  eq(X.cleanSocialUrl('https://www.cremeborne.com/'), 'https://www.cremeborne.com/', 'non-social URL untouched');
}

/* ---- v2.4.2 regression suite (bugs proven on "gyms in jagraon.xlsx" +
 *        leads_20261217-1854.xlsx, 77 rows exported by the v2.4.1 build,
 *        audited 2026-12-17) ---- */
{
  // 1. Google's section label "On the menu:" was Anmol's Vegetarian's whole
  //    Category cell (leads_20261217-1854.xlsx)
  const anmol = G.parse.classifyLines(
    ['On the menu:', 'fast food', '4.2(126)', 'Closes 10:30 PM'],
    { name: "Anmol's Vegetarian" });
  eq(anmol.category, 'fast food', '"On the menu:" label never becomes the Category');
  ok(!anmol.types || anmol.types.indexOf('menu') === -1, 'section label stays out of Types');

  // 2. the "Family-friendly" pill WAS the whole Category on two rows
  //    (Teji'S Kitchen & Restro, U.K PIZZA JAGRAON)
  const teji = G.parse.classifyLines(['Family-friendly'], { name: "Teji'S Kitchen & Restro" });
  eq(teji.category, null, 'Family-friendly pill never becomes the Category');
  ok(teji.types && teji.types.indexOf('Family-friendly') !== -1, 'Family-friendly pill lands in Types');

  // 3. "Drive-through" (catScore 5) beat the real category on The Crispy
  //    Hawkers — the real category ended up buried in Types
  const crispy = G.parse.classifyLines(
    ['Drive-through · No-contact delivery · Non Vegetarian Restaurant', '₹200–400'],
    { name: 'The Crispy Hawkers' });
  eq(crispy.category, 'Non Vegetarian Restaurant', 'drive-through pill never wins the category');
  ok(crispy.types && crispy.types.indexOf('Drive-through') !== -1 &&
    crispy.types.indexOf('No-contact delivery') !== -1, 'service pills stay in Types');

  // 3b. a real category containing "-friendly" survives the widened pill net
  eq(G.parse.classifyLines([['Pet-friendly cafe'][0]], { name: 'X' }).category, 'Pet-friendly cafe',
    'categories with -friendly words are still categories');

  // 4. nameSimilar strength (deep-scan page check + duplicate gate)
  eq(G.nameSimilar('Banger accessories', 'Banger accessories jagroan'), 2, 'contained names');
  eq(G.nameSimilar('Banger Accessories', 'banger accessories'), 2, 'case/punct-insensitive equality');
  ok(G.nameSimilar('Amol Jass Telecom', 'Snakkers') === 0, 'different businesses are not similar');
  ok(G.nameSimilar('BodyZone Gym', 'FitVerse Gym') === 0, 'one shared generic token is not similarity');
  eq(G.nameSimilar('Snakkers', 'Snakkers jagraon raikot road'), 2, 'branch suffix still contained');
  ok(G.nameSimilar('', 'Snakkers') === 0, 'empty name never matches');

  // 5. Phase A: a canonical-id duplicate folds into its owner, which keeps
  //    its own (correct) coordinates — the duplicate row exported the base
  //    listing's Place ID AND pinned itself 950 m away on an area anchor
  {
    const map = new Map();
    const base = { name: 'Banger accessories', placeId: '0xaaa:0x111', phone: '+918847200968',
      lat: 30.786927, lng: 75.474689, rating: 5, reviews: 3,
      address: 'ATTU WALA CHOWNK, Khaal Mohalla', matchedQueries: ['watch shop'] };
    const dupe = { name: 'Banger accessories jagroan', placeId: '0xbbb:0x222', phone: '+918847200968',
      lat: 30.792262, lng: 75.466967, rating: 5, reviews: 1, plusCode: 'QFPF+QV',
      matchedQueries: ['watch shop'], placeIdCanonical: '0xaaa:0x111' };
    map.set(G.resultKey(base), base);
    map.set(G.resultKey(dupe), dupe);
    const res = G.consolidateDuplicates(map, { cc: '91' });
    eq(res.merged, 1, 'canonical duplicate merged into its owner');
    eq(map.size, 1, 'one row survives');
    const survivor = map.get(G.resultKey(base));
    ok(survivor, 'the base listing survives');
    eq(survivor.lat, 30.786927, 'survivor keeps its own correct coordinates');
    eq(survivor.reviews, 3, 'survivor data intact');
    ok(survivor.matchedQueries.indexOf('watch shop') !== -1, 'matched queries survive the merge');
  }

  // 5b. Phase A: a FOREIGN canonical id (another business's id served
  //     through a cluster href — "Amol Jass Telecom" exported with Snakkers'
  //     id) is cleared, never exported, and the two businesses stay separate
  {
    const map = new Map();
    const amol = { name: 'Amol Jass Telecom', placeId: '0xamol:0x1', phone: '',
      placeIdCanonical: '0xsnak:0x2', lat: 30.797148, lng: 75.477602, matchedQueries: [] };
    const snak = { name: 'Snakkers', placeId: '0xsnak:0x2',
      lat: 30.793686, lng: 75.468172, matchedQueries: [] };
    map.set(G.resultKey(amol), amol);
    map.set(G.resultKey(snak), snak);
    const res = G.consolidateDuplicates(map, { cc: '91' });
    eq(res.merged, 0, 'different businesses never merge by canonical id');
    eq(res.cleared, 1, 'the foreign canonical id is cleared');
    eq(map.size, 2, 'both rows stay');
    ok(amol.placeIdCanonical === undefined, 'Amol exports its own Place ID again');
  }

  // 6. Phase B: same WhatsApp-ready phone + contained names merge even
  //    ~950 m apart (the duplicate's href can carry the base listing's
  //    area-anchor coordinates, which breaks a tight radius)
  {
    const map = new Map();
    const a = { name: 'Banger accessories', placeId: '0xaaa:0x1', phone: '+918847200968',
      lat: 30.786927, lng: 75.474689, matchedQueries: [] };
    const b = { name: 'Banger accessories jagroan', placeId: '0xbbb:0x2', phone: '+918847200968',
      lat: 30.792262, lng: 75.466967, plusCode: 'QFPF+QV', matchedQueries: ['watch shop'] };
    map.set(G.resultKey(a), a);
    map.set(G.resultKey(b), b);
    const res = G.consolidateDuplicates(map, { cc: '91' });
    eq(res.merged, 1, 'same-phone duplicate merged (contained names, 950 m)');
    eq(map.size, 1, 'one row survives');
    const survivor = map.get(G.resultKey(a));
    ok(survivor, 'the base listing (shorter name) survives');
    eq(survivor.lat, 30.786927, 'base listing coordinates survive');
    ok(survivor.matchedQueries.indexOf('watch shop') !== -1, 'matched queries merge');
  }

  // 7. Phase B guard rails — hard evidence (same phone) is never enough on
  //    its own, and similar names without a shared phone never merge
  {
    const mk = (name, phone, lat, lng, pid) => ({ name, phone, lat, lng, placeId: pid, matchedQueries: [] });
    const m1 = new Map([
      ['0x1:0x1', mk('Aman Readymade Emporium', '+919876543210', 30.79, 75.47, '0x1:0x1')],
      ['0x2:0x2', mk('City Fashion Corner', '+919876543210', 30.791, 75.471, '0x2:0x2')]
    ]);
    eq(G.consolidateDuplicates(m1, { cc: '91' }).merged, 0, 'same phone, different names: no merge');
    const m2 = new Map([
      ['0x3:0x3', mk('Snakkers', '+918000005701', 30.793686, 75.468172, '0x3:0x3')],
      ['0x4:0x4', mk('Snakkers jagraon raikot road', '+917340934334', 30.791794, 75.477342, '0x4:0x4')]
    ]);
    eq(G.consolidateDuplicates(m2, { cc: '91' }).merged, 0, 'contained names, different phones: no merge');
    const m3 = new Map([
      ['0x5:0x5', mk('Royal Gym', '+919888432931', 30.807, 75.484, '0x5:0x5')],
      ['0x6:0x6', mk('Royal Gym Moga', '+919888432931', 30.83, 75.52, '0x6:0x6')]
    ]);
    eq(G.consolidateDuplicates(m3, { cc: '91' }).merged, 0, 'same phone ~5 km apart: separate branches, no merge');
    const m4 = new Map([
      ['0x7:0x7', mk('Bank of India ATM', '1800 123 4567', 30.79, 75.47, '0x7:0x7')],
      ['0x8:0x8', mk('Bank of India branch', '1800 123 4567', 30.791, 75.471, '0x8:0x8')]
    ]);
    eq(G.consolidateDuplicates(m4, { cc: '91' }).merged, 0, 'toll-free phones never key a merge');
    // a worked-on CRM row wins over the base listing (identity continuity)
    const m5 = new Map();
    const base5 = { name: 'Banger accessories', placeId: '0xa1:0x1', phone: '+918847200968',
      lat: 30.786927, lng: 75.474689, matchedQueries: [] };
    const worked5 = { name: 'Banger accessories jagroan', placeId: '0xb1:0x2', phone: '+918847200968',
      lat: 30.786997, lng: 75.4747, crmStatus: 'contacted', notes: 'called Tuesday', matchedQueries: [] };
    m5.set(G.resultKey(base5), base5);
    m5.set(G.resultKey(worked5), worked5);
    G.consolidateDuplicates(m5, { cc: '91' });
    ok(m5.has(G.resultKey(worked5)), 'the CRM-worked row keeps its identity');
    eq(m5.size, 1, 'the duplicate is absorbed into the worked row');
  }
}

/* ---- v2.4.3 regression suite (bugs proven on the 2,174-row Ludhiana
 *        fast-scan export ldh.xlsx, audited 2026-12-17) ---- */
{
  // 1. Matched Searches carried the keyword whose feed the row surfaced in,
  //    not the keyword matching the business ("Petrol pump" -> "gas station",
  //    "Optician" -> "dermatologist", "Internet service provider" ->
  //    "appliance repair service", CPA -> "architect")
  const cats = G.DEFAULT_CATEGORIES;
  eq(G.relevantQueryFor('Dance school', cats), 'dance school', 'equality beats everything (dance school)');
  eq(G.relevantQueryFor('Internet service provider', cats), 'internet service provider', 'equality (ISP)');
  eq(G.relevantQueryFor('Petrol pump', cats), 'petrol pump', 'equality (petrol pump, now in the list)');
  eq(G.relevantQueryFor('Preschool', cats), 'preschool', 'equality (preschool, now in the list)');
  eq(G.relevantQueryFor('Certified public accountant', cats), 'accountant', 'token containment (CPA -> accountant)');
  eq(G.relevantQueryFor('Chartered accountant', cats), 'accountant', 'token containment (CA -> accountant)');
  eq(G.relevantQueryFor('Car rental agency', cats), 'car rental', 'keyword contained in the category');
  eq(G.relevantQueryFor('Security system supplier', cats), 'security system installer', '>=60% token overlap');
  eq(G.relevantQueryFor('Bakery and Cake Shop', cats), 'bakery', 'bakery keyword wins on bakery rows');
  eq(G.relevantQueryFor('Total Services', cats), null, 'no shared token -> no keyword (honest label kept)');
  eq(G.relevantQueryFor('SHARMA AND ASSOCIATES', []), null, 'no categories -> null');

  // promotion: an already-found keyword moves to the front, history is kept;
  // a keyword that matches the business type but NEVER surfaced the row is
  // NOT fabricated into the list (v2.5.1 — the old unshift-on-miss invented
  // "Matched Searches" entries)
  {
    const r1 = { name: 'The Dance Canvas', category: 'Dance school',
      matchedQueries: ['accountant'] };
    const r2 = { name: 'AMAN GARG & CO.', category: 'Certified public accountant',
      matchedQueries: ['architect', 'accountant'] };
    const r3 = { name: 'Bake Fresh', category: 'Bakery and Cake Shop',
      matchedQueries: ['bakery'] };
    const n = G.promoteRelevantQueries([r1, r2, r3], cats);
    eq(n, 1, 'only r2 was relabeled (r1 keeps its honest search, r3 already correct)');
    eq(r1.matchedQueries.join('; '), 'accountant',
      'a keyword that never found the row is not fabricated into Matched Searches');
    eq(r2.matchedQueries.join('; '), 'accountant; architect', 'CPA row puts accountant first, keeps architect');
    eq(r3.matchedQueries.join('; '), 'bakery', 'already-correct row untouched');
    // rows without a category are left alone (nothing to match against)
    const r4 = { name: 'X', category: null, matchedQueries: ['gas station'] };
    G.promoteRelevantQueries([r4], cats);
    eq(r4.matchedQueries.join('; '), 'gas station', 'category-less rows keep their search');
  }

  // 2. 29 rows exported coded house numbers ("620-R", "14/1", "37-D",
  //    "339/4A", "12/B", "2575/13") into Types while Address stayed empty
  {
    const c = G.parse.classifyLines(
      ['Certified public accountant', '620-R', '4.6 (11)'],
      { name: 'SUKHMINDER SINGH & CO' });
    eq(c.category, 'Certified public accountant', 'category survives the house number');
    eq(c.address, '620-R', 'coded house number becomes the Address');
    ok(!c.types || c.types.indexOf('620-R') === -1, 'house number is NOT in Types');
    eq(c.rating, 4.6, 'rating parsing unaffected');
    eq(c.reviews, 11, 'reviews parsing unaffected');

    const d = G.parse.classifyLines(['Cafe', '14/1', '4.2 (60)'], { name: 'B Ten' });
    eq(d.address, '14/1', 'slash house number -> Address');
    const e = G.parse.classifyLines(['Cafe', '37-D', '4.9 (5)'], { name: 'Brewbell' });
    eq(e.address, '37-D', 'letter-suffix house number -> Address');
    // ratings / reviews / prices must never be rerouted
    const f = G.parse.classifyLines(['Cafe', '4.2', '(60)'], { name: 'Cafe X' });
    eq(f.rating, 4.2, 'a decimal rating is still a rating');
    eq(f.reviews, 60, 'reviews still parse');
    ok(f.address === null || f.address === undefined, 'no phantom address from ratings');
  }
}

/* ---- v2.4.4 regression suite (bugs proven on the 1,411-row Jagraon
 *        fast-scan export jgn.xlsx, uploaded 2026-12-17, audited
 *        2026-12-18) ---- */
{
  const cats = G.DEFAULT_CATEGORIES;

  // 1. Google's listing RIBBON became the whole Category cell
  //    ("Jatinder Khalsa ji" -> Category "New", the real category sank into
  //    Types; "Bansal Electronics" -> Category "Old")
  const badge1 = G.parse.classifyLines(
    ['New', 'Air conditioning repair service', '5(1)', 'Opens 9 AM Sun'],
    { name: 'Jatinder Khalsa ji' });
  eq(badge1.category, 'Air conditioning repair service',
    '"New" ribbon never becomes the Category');
  ok(!badge1.types || badge1.types.indexOf('New') === -1,
    'the ribbon does not leak into Types either');
  const badge2 = G.parse.classifyLines(['Old', 'Electronics store'], { name: 'Bansal Electronics' });
  eq(badge2.category, 'Electronics store', '"Old" ribbon never becomes the Category');
  // real categories containing badge words are untouched
  eq(G.parse.classifyLines(['Newspaper advertising service'], { name: 'X' }).category,
    'Newspaper advertising service', 'a category containing a badge word survives');

  // 2. case-variant duplicate keywords in Matched Searches
  //    ("atm; bank; ATM" / "atm; ATM" on 19 ATM rows): the relabel step
  //    used to unshift the NORMALIZED keyword while the row already carried
  //    the run's own spelling
  eq(G.relevantQueryFor('ATM', cats), 'ATM', 'the RAW keyword is returned (ATM)');
  eq(G.relevantQueryFor('Dance school', cats), 'dance school', 'raw keyword for a lowercase list entry');
  {
    const r = { name: 'HDFC Bank ATM', category: 'ATM', matchedQueries: ['bank', 'ATM'] };
    G.promoteRelevantQueries([r], cats);
    eq(r.matchedQueries.join('; '), 'ATM; bank', 'no case-variant duplicate is added');
    const r2 = { name: 'SBI ATM', category: 'ATM', matchedQueries: ['ATM'] };
    const n2 = G.promoteRelevantQueries([r2], cats);
    eq(r2.matchedQueries.join('; '), 'ATM', 'already-correct row untouched');
    eq(n2, 0, 'untouched row is not counted as changed');
    // legacy damage from older builds is repaired in place: the promote step
    // unshifts the run's own spelling, then the case-dedupe collapses the rest
    const r3 = { name: 'Axis Bank ATM', category: 'ATM', matchedQueries: ['atm', 'bank', 'ATM'] };
    G.promoteRelevantQueries([r3], cats);
    eq(r3.matchedQueries.join('; '), 'ATM; bank', 'case-variant duplicates collapse, category keyword first');
    // mergeCandidate dedupes case-insensitively too (the stored ROW carries
    // the queries — mergeCandidate clones the candidate into the map)
    const map1 = new Map();
    const cand = { name: 'CANARA BANK ATM', placeId: '0xc1:0x9', searchCategory: 'ATM', matchedQueries: [] };
    G.mergeCandidate(map1, cand);
    cand.searchCategory = 'atm';
    G.mergeCandidate(map1, cand);
    eq(map1.get('0xc1:0x9').matchedQueries.join('; '), 'ATM', 'mergeCandidate never records "atm" twice');
  }

  // 3. no-phone near-duplicates exported as two rows ("Hair by Nitin" +
  //    "HAIR BY NITIN", same address, pins ~26 m apart, no phone at all)
  {
    const map = new Map();
    const a = { name: 'Hair by Nitin', placeId: '0xn1:0x1', phone: null,
      rating: 3, reviews: 2, hours: 'Open 24 hours',
      address: 'Car Parking, Shopping Plaza, near Sarvhitkari School',
      lat: 30.789207, lng: 75.473225, matchedQueries: ['barber shop'] };
    const b = { name: 'HAIR BY NITIN', placeId: '0xn2:0x2', phone: null,
      hours: 'Closes soon · 10 PM',
      address: 'Car Parking, Shopping Plaza, near Sarvhitkari School',
      lat: 30.788982, lng: 75.473305, matchedQueries: ['barber shop'] };
    map.set(G.resultKey(a), a);
    map.set(G.resultKey(b), b);
    const res = G.consolidateDuplicates(map, { cc: '91' });
    eq(res.merged, 1, 'no-phone duplicate 26 m apart merged');
    eq(map.size, 1, 'one row survives');
    const survivor = map.get(G.resultKey(a));
    ok(survivor, 'the richer row survives');
    eq(survivor.reviews, 2, 'survivor keeps its rating data');
    // guards: distance and phone rules
    const far = new Map([
      ['0xf1:0x1', { name: 'City Gym', placeId: '0xf1:0x1', lat: 30.79, lng: 75.47, matchedQueries: [] }],
      ['0xf2:0x2', { name: 'CITY GYM', placeId: '0xf2:0x2', lat: 30.791, lng: 75.471, matchedQueries: [] }]
    ]);
    eq(G.consolidateDuplicates(far, { cc: '91' }).merged, 0,
      'same name ~120 m apart: separate rows');
    const withPhones = new Map([
      ['0xp1:0x1', { name: 'Snakkers', phone: '+918000005701', lat: 30.79, lng: 75.47, matchedQueries: [] }],
      ['0xp2:0x2', { name: 'SNAKKERS', phone: '+917340934334', lat: 30.7901, lng: 75.4701, matchedQueries: [] }]
    ]);
    eq(G.consolidateDuplicates(withPhones, { cc: '91' }).merged, 0,
      'different phones (even close by): separate rows');
    const noAddrNoCoords = new Map([
      ['0xa1:0x1', { name: 'Book Corner', placeId: '0xa1:0x1', matchedQueries: [] }],
      ['0xa2:0x2', { name: 'BOOK CORNER', placeId: '0xa2:0x2', matchedQueries: [] }]
    ]);
    eq(G.consolidateDuplicates(noAddrNoCoords, { cc: '91' }).merged, 0,
      'no coords + no address: nothing proves a duplicate, no merge');
    const sameAddrNoCoords = new Map([
      ['0xb1:0x1', { name: 'Book Corner', placeId: '0xb1:0x1', address: 'Shop 5, Main Bazar, Jagraon', matchedQueries: [] }],
      ['0xb2:0x2', { name: 'BOOK CORNER', placeId: '0xb2:0x2', address: 'Main Bazar, Jagraon', matchedQueries: [] }]
    ]);
    eq(G.consolidateDuplicates(sameAddrNoCoords, { cc: '91' }).merged, 1,
      'no coords + matching address: merged');
  }
}

/* ---- v2.6.5 regression suite (relevance gate: the "school, college"
 *        Jagraon export carried banks / a hospital / the bare town card
 *        because Google pads keyword feeds with off-topic listings and the
 *        pipeline only gated on LOCATION) ---- */
{
  const K = ['school', 'college'];

  // 1. the exact rows the user complained about must be judged off-topic
  eq(X.cardMatchesKeywords('Bank of India', 'Bank', K), null,
    'bank in a school/college feed is off-topic');
  eq(X.cardMatchesKeywords('Kotak Mahindra Bank', 'Bank', K), null,
    'second bank is off-topic too (address said "College Road" — addresses are NOT matched)');
  eq(X.cardMatchesKeywords('Watts Hospital', 'Health consultant', K), null,
    'hospital is off-topic');
  eq(X.cardMatchesKeywords('Jagraon', null, K), null,
    'the bare town card is off-topic');
  eq(X.cardMatchesKeywords('Training Block', null, K), null,
    'generic unnamed place is off-topic');
  eq(X.cardMatchesKeywords('Guru Nanak Sacred Forest - Science College Jagraon', 'Park', null), null,
    'no keyword list → no match (the gate is a pass-through at the call site)');

  // 2. real schools / colleges must survive — including one-word categories
  //    where "school" is only a substring ("Preschool")
  eq(X.cardMatchesKeywords('EuroKids Preschool - Heera Bagh, Jagraon', 'Preschool', K), 'school',
    'preschool keeps the school keyword (substring rule)');
  eq(X.cardMatchesKeywords('ABC montessori school', 'Primary school', K), 'school',
    'primary school kept');
  eq(X.cardMatchesKeywords('Sanmati Govt. College of Science Education and Research', 'Government college', K), 'college',
    'government college kept');
  eq(X.cardMatchesKeywords('99 Institutes of Beauty & Wellness Jagraon', 'Beauty school', K), 'school',
    'beauty school kept');
  eq(X.cardMatchesKeywords('Lajpat Rai D.A.V College', 'College', K), 'college',
    'D.A.V college kept');
  eq(X.cardMatchesKeywords('Driving school', 'Driving school', K), 'school',
    'driving school kept (it IS a school)');

  // 3. education-adjacent but non-matching types are dropped for a
  //    "school, college" search (type more keywords to keep them)
  eq(X.cardMatchesKeywords('Commerce Career Academy', 'Educational institution', K), null,
    'academy / educational institution does not match school/college');
  eq(X.cardMatchesKeywords('The Tuition Hub (Tarun Verma)', 'Educational institution', K), null,
    'tuition center dropped for this keyword list');

  // 4. the match ladder — sibling words and partial token overlap must NOT
  //    cause false drops in other niches
  eq(X.cardMatchesKeywords('Anand Dental Clinic', 'Dental clinic', ['dentist']), 'dentist',
    'sibling category dental ↔ dentist is kept (prefix ≥ 4)');
  eq(X.cardMatchesKeywords('Bright Security Systems', 'Security system supplier',
    ['security system installer']), 'security system installer',
    '≥60% token overlap is kept');
  eq(X.cardMatchesKeywords('Burger Point', 'Fast food restaurant', ['fast food restaurant']), 'fast food restaurant',
    'exact category kept');
  eq(X.cardMatchesKeywords('City Opticals', 'Optical shop', ['optician']), 'optician',
    'optical ↔ optician kept');

  // 5. export fidelity: the RAW keyword spelling is returned, and a name
  //    mention ("…, college road") is a legitimate keep — Google itself
  //    surfaced that card under the college query
  eq(X.cardMatchesKeywords('Shiv Mandir, college road', null, K), 'college',
    'keyword mentioned in the NAME is a keep (raw spelling returned)');
  eq(X.cardMatchesKeywords('The SCHOOL Shop', 'Store', ['School']), 'School',
    'the RAW keyword casing is returned for the export');

  // 6. interplay with promoteRelevantQueries: a gated-in row found only by
  //    the OTHER keyword keeps its honest matchedQueries (no fabrication)
  {
    const row = { name: 'Jeevan Jot Nursing Institute', category: 'College',
      matchedQueries: ['school'] };
    G.promoteRelevantQueries([row], K);
    eq(row.matchedQueries.join('; '), 'school',
      'relevance gate does not fabricate Matched Searches either');
  }

  // 7. the orchestrator wiring exists: both card-entry points call the gate
  const mainSrc = fs.readFileSync(path.join(__dirname, '..', 'content', '05-main.js'), 'utf8');
  ok(/cardRelevant\(cand, categories\)/.test(mainSrc),
    'runExtraction gates the feed cards through cardRelevant');
  ok((mainSrc.match(/cardRelevant\(cand, categories\)/g) || []).length >= 2,
    'both the feed branch AND the single-match branch gate through cardRelevant');
  ok(/offTopic \+= offTopicHere/.test(mainSrc),
    'the per-search off-topic count feeds the run-level summary');
}

/* ---- v2.5.1 regression suite (the deeper-review fix pass) ---- */
{
  const cats = G.DEFAULT_CATEGORIES;

  // 1. promoteRelevantQueries never fabricates a "Matched Searches" entry
  {
    const rf = { name: 'The Dance Canvas', category: 'Dance school',
      matchedQueries: ['accountant'] };
    G.promoteRelevantQueries([rf], cats);
    eq(rf.matchedQueries.join('; '), 'accountant',
      'a best-matching keyword the row was never found by is NOT added');
    const rg = { name: 'Gadget Clinic', category: 'Mobile phone repair',
      matchedQueries: ['atm'] };
    G.promoteRelevantQueries([rg], ['mobile phone repair']);
    eq(rg.matchedQueries.join('; '), 'atm', 'no fabrication with a custom keyword list either');
  }

  // 2. mergeCandidate attaches placeId/url to an existing name-keyed record
  //    instead of creating a second row for the same business
  {
    const map = new Map();
    const first = { name: 'Banger accessories', lat: 30.786927, lng: 75.474689,
      searchCategory: 'watch shop' };
    G.mergeCandidate(map, first);
    const keyBefore = G.resultKey(first);
    const later = { name: 'Banger accessories', lat: 30.786927, lng: 75.474689,
      placeId: '0xaaa:0x111', url: '/maps/place/Banger/data=!1s0xaaa:0x111',
      phone: '+918847200968', searchCategory: 'watch shop' };
    G.mergeCandidate(map, later);
    eq(map.size, 1, 'same business under both key forms stays ONE row');
    const row = map.get(keyBefore);
    ok(row, 'the original name-keyed record survives (CRM key stays stable)');
    eq(row.placeId, '0xaaa:0x111', 'the place id is attached to the existing record');
    eq(row.phone, '+918847200968', 'missing fields still merge in');
    // a future candidate arriving under the placeId key folds into the same row
    G.mergeCandidate(map, { name: 'Banger accessories', lat: 30.786927, lng: 75.474689,
      placeId: '0xaaa:0x111', website: 'https://banger.example' });
    eq(map.size, 1, 'placeId-keyed candidates fold into the same row');
    eq(map.get(keyBefore).website, 'https://banger.example', 'website merged through the cross-key path');
  }
  // 2b. two genuinely different branches sharing a name ~1.4 km apart
  //     are NEVER folded by the cross-key scan
  {
    const map = new Map();
    G.mergeCandidate(map, { name: 'City Gym', lat: 30.786927, lng: 75.474689 });
    G.mergeCandidate(map, { name: 'City Gym', lat: 30.796927, lng: 75.484689 });
    eq(map.size, 2, 'same name ~1.4 km apart: two rows');
  }
  // 2c. two different real place ids never merge through the cross-key scan
  {
    const map = new Map();
    G.mergeCandidate(map, { name: 'Royal Gym', lat: 30.79, lng: 75.47, placeId: '0x1:0x1' });
    G.mergeCandidate(map, { name: 'Royal Gym', lat: 30.7901, lng: 75.4701, placeId: '0x2:0x2' });
    eq(map.size, 2, 'two different real place ids: two rows');
  }
  // 2d. after a cross-key attach the record's computed key drifts —
  //     consolidateDuplicates must still remove it by IDENTITY when it
  //     absorbs that row (the old resultKey-based delete left the duplicate)
  {
    const map = new Map();
    G.mergeCandidate(map, { name: 'Banger accessories', lat: 30.786927, lng: 75.474689,
      searchCategory: 'watch shop' });
    G.mergeCandidate(map, { name: 'Banger accessories', lat: 30.786927, lng: 75.474689,
      placeId: '0xaaa:0x111', phone: '+918847200968' });        // attach -> key drifts
    G.mergeCandidate(map, { name: 'Banger accessories jagroan', lat: 30.792262, lng: 75.466967,
      placeId: '0xbbb:0x222', phone: '+918847200968', crmStatus: 'contacted', notes: 'called' });
    const res = G.consolidateDuplicates(map, { cc: '91' });
    eq(res.merged, 1, 'same-phone duplicate merged');
    eq(map.size, 1, 'the absorbed (key-drifted) row is really gone from the map');
    const survivor = Array.from(map.values())[0];
    eq(survivor.crmStatus, 'contacted', 'the worked-on row survived');
    eq(survivor.placeId, '0xbbb:0x222', 'the survivor keeps its own place id');
    eq(survivor.matchedQueries.join('; '), 'watch shop', 'absorbed matched queries survive');
  }

  // 3. exports strip XML 1.0-illegal control characters (file corruption)
  eq(G.csv._xlsxEsc('Bad\u0000Name\u0007X\u001F'), 'BadNameX',
    'illegal control chars removed from xlsx cells');
  eq(G.csv._xlsxEsc('Keep\tTab\nLF\rCR'), 'Keep\tTab\nLF\rCR',
    'tab/CR/LF are legal XML text and stay');
  eq(G.csv.field('Junk\u0001\u0002Text'), 'JunkText', 'CSV cells lose illegal control chars');
  const xl2 = G.csv.toXLSX(['Name'], [['Caf\u0000e & Co <X>']]);
  ok(xl2 instanceof Uint8Array, 'toXLSX still builds with sanitized input');
  ok(new TextDecoder().decode(xl2).includes('Cafe &amp; Co &lt;X&gt;'),
    'the NUL was stripped inside the built workbook (end-to-end)');
}

/* ---- v2.6.2 regression suite (third audit: tunneling SSRF, clear/restore
   races, crawl enrichment, review-count + phone + email gates) ---- */
{
  // 1. 6to4 / Teredo IPv6 literals are judged by the IPv4 they actually
  //    deliver to (audit #1: a private target in a tunneling costume passed
  //    the crawl gate as a "public" global-unicast address).
  for (const u of ['http://[2002:c0a8:0101::1]/',              // 6to4 -> 192.168.1.1
    'http://[2002:7f00:0001::1]/',                             // 6to4 -> 127.0.0.1
    'http://[2002:a9fe:a9fe::1]/',                             // 6to4 -> 169.254.169.254
    'https://[2001:0000:4136:e378:8000:63bf:3fff:fdd2]/']) {   // Teredo -> 192.0.2.45
    ok(X.isPrivateHost(u), 'tunneling literal is private: ' + u);
    eq(X.crawlBlockReason(u), 'private network address', 'gate refuses ' + u);
  }
  // ...while a public embedded IPv4 stays crawlable and plain global IPv6
  // is unaffected by the new decode branches:
  eq(X.crawlBlockReason('https://[2002:0808:0808::]/'), null,
    '6to4 embedding a public IPv4 (8.8.8.8) is crawlable');
  ok(!X.isPrivateHost('https://[2002:0808:0808::]/'), '6to4 public embedded is not private');
  eq(X.crawlBlockReason('https://[2001:4860:4860::8888]/'), null,
    'plain global IPv6 unaffected by the tunneling decode');
  // malformed 6to4 (no embedded IPv4) fails closed
  eq(X.crawlBlockReason('http://[2002::1]/'), 'private network address',
    'malformed 6to4 (embedded 0.0.0.0) fails closed');

  // 2. a NANP number written "+1 860 …" with the country-code box empty is
  //    NOT India toll-free (audit #7: it lost its WhatsApp link)
  const nanp = X.normalizePhone('+1 860 555 1234', '');
  ok(!nanp.tollFree, '+1 860 with empty cc is NOT toll-free');
  eq(nanp.wa, 'https://wa.me/18605551234', '+1 860 keeps its WhatsApp link');
  ok(!X.normalizePhone('+1 861 555 1234', '').tollFree, '+1 861 is not toll-free either');
  eq(X.normalizePhone('+1 860 555 1234', '1').tollFree, false, 'same number with cc 1 unchanged');
  // India rules still hold under their own region signal
  eq(X.normalizePhone('1860 123 4567', '91').tollFree, true, 'India 1860 (cc 91) still toll-free');
  eq(X.normalizePhone('+91 1800 266 3333', '').tollFree, true, '+91 1800 still toll-free');
  eq(X.normalizePhone('+18002663333', '').tollFree, true, 'NANP 800 still toll-free by shape');
  ok(!X.normalizePhone('80001 23456', '91').tollFree &&
    X.normalizePhone('80001 23456', '91').wa === 'https://wa.me/918000123456',
    'Indian mobile starting 800 still not flagged (regression guard)');

  // 3. legitimate deep-subdomain business emails are kept (audit #8)
  eq(X.cleanEmail('owner@mail.dept.example.co.uk'), 'owner@mail.dept.example.co.uk',
    '5-label subdomain email accepted');
  eq(X.cleanEmail('a@b.c.d.example.com'), 'a@b.c.d.example.com', '6-label email accepted');
  eq(X.cleanEmail('x@a.b.c.d.e.f.com'), null, '7-label sentence-lookalike junk still rejected');

  // 4. the rating(reviews) branch must not lose the real review count to
  //    the next numeric line (audit #6)
  const card = G.parse.classifyLines(['4.6 (22)', '6', 'Health and beauty shop'],
    { name: 'X Shop' });
  eq(card.reviews, 22, 'real review count survives a following numeric line');
  eq(card.rating, 4.6, 'rating still parsed from the combined line');
  // the standalone "(1,234)" reviews form keeps working (existing flow)
  const sep = G.parse.classifyLines(['Cafe', '4.2', '(60)'], { name: 'Cafe X' });
  eq(sep.reviews, 60, 'standalone "(N)" reviews still parse');
  eq(X.GENERIC_PROVIDERS.has('gmail.com'), true,
    'GENERIC_PROVIDERS exported for the background crawler (audit #5)');
}

/* ---- v2.6.3 regression suite (fourth audit pass) ---- */
{
  // audit #4: the version fallback in 01-core.js must stay in lockstep with
  // the manifest — the panel footer showed 2.6.0 on a 2.6.2 build whenever
  // chrome.runtime.getManifest() was unavailable (tests / partial contexts).
  const manifest = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'manifest.json'), 'utf8'));
  eq(G.version, manifest.version,
    'G.version (test env = the fallback literal) matches manifest.json');
  const core = fs.readFileSync(path.join(__dirname, '..', 'content/01-core.js'), 'utf8');
  const m = /getManifest\(\)\.version; \} catch \(e\) \{ return '([\d.]+)'; \}/.exec(core);
  ok(m && m[1] === manifest.version,
    '01-core.js version fallback literal equals manifest.json version');

  // audits #2/#6: the background must keep a RUNNING heartbeat fresh during
  // long site fetches (one site can fetch 4 pages × 9 s) — and must never
  // fabricate a running state by itself.
  const bg = fs.readFileSync(path.join(__dirname, '..', 'background.js'), 'utf8');
  ok(/function touchHeartbeat\(\)/.test(bg), 'background defines touchHeartbeat()');
  ok((bg.match(/touchHeartbeat\(\)/g) || []).length >= 2,
    'touchHeartbeat() is invoked from scanPage (definition + call)');
  ok(/lastHeartbeat\.state !== 'running'/.test(bg),
    'touchHeartbeat refuses to touch an idle heartbeat (no fabricated state)');
}

/* ---- fresh-hunt regression suite (safe decode + 1861 prefixing) ---- */
{
  // 1. G.u.safeDecode: a user-typed category with a bare % ("100% juice")
  //    used to throw a URIError out of waitForFeed and abort every search
  //    of that category ("error: URI malformed" on each zone). The helper
  //    must never throw and must still decode valid escapes.
  eq(G.u.safeDecode('100% juice'), '100% juice', 'malformed % escape returned as-is (no throw)');
  eq(G.u.safeDecode('50%'), '50%', 'trailing bare % returned as-is');
  eq(G.u.safeDecode('caf%C3%A9'), 'caf\u00e9', 'valid escape still decodes');
  eq(G.u.safeDecode('a%2Fb'), 'a/b', 'encoded slash still decodes');
  eq(G.u.safeDecode('plain text'), 'plain text', 'plain text passes through');
  eq(G.u.safeDecode(null), 'null', 'null coerced to string');

  // 2. India-style 1861 toll-free: the PREFIXING rule must know every
  //    prefix the toll-free DETECTION rule knows. An 11-digit national
  //    "1861 …" with cc 91 used to stay unprefixed and exported as a
  //    bogus NANP E.164 (+1861…) WITH a WhatsApp link.
  const ind = X.normalizePhone('1861 234 5678', '91');
  eq(ind.e164, '+9118612345678', '11-digit India 1861 gets the +91 prefix');
  eq(ind.tollFree, true, 'India 1861 (cc 91) is detected toll-free');
  eq(ind.wa, '', 'India 1861 gets NO WhatsApp link');
  // 1800/1860 prefixing and the NANP guards are unchanged
  eq(X.normalizePhone('1800 123 4567', '91').e164, '+9118001234567', '1800 prefixing unchanged');
  eq(X.normalizePhone('1860 123 4567', '91').e164, '+9118601234567', '1860 prefixing unchanged');
  eq(X.normalizePhone('+1 861 555 1234', '1').e164, '+18615551234',
    'NANP +1 861 keeps its own E.164 (cc-1 guard intact)');
}
