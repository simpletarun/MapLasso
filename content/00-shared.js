/* =========================================================================
 * Map Lasso — content/00-shared.js
 * Pure helpers shared by EVERY extension context: content scripts and the
 * background service worker.
 *   - normalizePhone(): WhatsApp-ready E.164 numbers (+ country code)
 *   - findEmails() / pickEmail(): email extraction + ranking from HTML
 *   - findSocials(): Facebook / Instagram / LinkedIn / X / YouTube links
 * UMD-ish: attaches to `window` in pages, `self` in service workers.
 * No DOM, no chrome.* APIs — fully unit-testable in plain Node.
 * ========================================================================= */
(function (root) {
  'use strict';
  if (!root) return;
  if (root.GMLX) return; // re-injection is a no-op
  const X = (root.GMLX = {});

  /* ======================= phone normalization ========================= */
  /*
   * normalizePhone('+91 98765 43210', '91')   -> '+919876543210'
   * normalizePhone('0091 98765 43210', '91')  -> '+919876543210'
   * normalizePhone('01612 240 081', '91')     -> '+911612240081' (trunk 0)
   * normalizePhone('98765 43210', '91')       -> '+919876543210' (10-digit)
   * normalizePhone('1800 123 4567', '91')     -> e164 '+9118001234567' (toll-free)
   *                                               BUT wa:'' + tollFree:true —
   *                                               WhatsApp cannot reach helplines
   * normalizePhone('415-555-0199', '1')       -> '+14155550199'
   * normalizePhone('+852 5000 0000', '91')    -> '+85250000000'  (kept)
   * normalizePhone('98765 43210', '')         -> { ok:false }  (v2.2: no country
   *   code means we CANNOT safely internationalize a bare national number —
   *   returning ok:false keeps the raw phone in the Phone column instead of
   *   guessing a prefix. The old `|| '91'` default gave every US/UK user
   *   plausible-looking but wrong WhatsApp links.)
   * Junk/too-short strings -> { ok:false }.
   *
   * v2.3.3: toll-free numbers (India 1800/1860/1861, US 800/833/844/855/866/
   * 877/888) keep their internationalized Phone value but NEVER get a
   * wa.me link — 22 of the 1,775 rows in the Jagraon reference file carried
   * useless wa.me/9118004107711-style links for bank ATMs / helplines.
   */
  X.normalizePhone = function (raw, cc) {
    const out = { raw: raw || '', ok: false, e164: '', digits: '', wa: '' };
    if (!raw) return out;
    cc = String(cc == null ? '' : cc).replace(/\D/g, '');
    const s = String(raw).trim();
    if (!/[+\d]/.test(s)) return out;
    let digits = s.replace(/\D/g, '');
    if (!digits) return out;
    const hasPlus = /^\s*\+/.test(s);
    if (/^\s*00/.test(s)) {
      digits = digits.replace(/^0+/, '');        // 00 international prefix
    } else if (!hasPlus) {
      // national formats need the country code — without one we refuse
      // instead of inventing a prefix
      if (!cc) return out;
      if (digits.charAt(0) === '0') {
        digits = cc + digits.replace(/^0+/, ''); // national trunk '0'
      } else if (digits.length === 10) {
        digits = cc + digits;                    // bare national number
      } else if (digits.length === 11 &&
        /^18(00|60|61)/.test(digits) && cc !== '1') {
        digits = cc + digits;                    // India-style toll-free (1800/1860/1861)
      }
    }
    if (digits.length < 10 || digits.length > 15) return out;
    if (/^(\d)\1+$/.test(digits)) return out;    // 9999999999-style junk
    out.digits = digits;
    out.e164 = '+' + digits;
    out.ok = true;
    // Toll-free numbers can never open a WhatsApp chat. Detect them on the
    // NATIONAL part — and only under the REGION the number actually belongs
    // to. v2.6.2: the India rule (1800 / 1860 / 1861) used to run on the raw
    // digits even when no region was known, so a NANP number written
    // "+1 860 555 1234" (Connecticut) matched "/^1(800|860|861)/" and lost its
    // WhatsApp link. Region is resolved FIRST (explicit cc > +91 by shape >
    // NANP by shape), then each rule is gated on it:
    //   India (91):    NSN 1800 / 1860 / 1861 (11-digit NSN, cannot collide
    //                  with 10-digit mobiles);
    //   NANP (1):      800/833/844/855/866/877/888 — an E.164 number shaped
    //                  "1 + 10 digits" is NANP by definition, so a "plus with
    //                  an empty country-code box" is recognised by shape too;
    //   anything else: no toll-free guess (an Indian mobile "80001 23456"
    //                  starts with 800 as well — that is why NANP needs cc 1
    //                  or the explicit 1+10 shape).
    // The e164 stays valid for the Phone column; the WhatsApp columns are
    // left empty by the caller when wa is ''.
    let nat = digits, region = '';
    if (cc && digits.indexOf(cc) === 0) {
      nat = digits.slice(cc.length);
      region = cc;
    } else if (digits.length >= 12 && digits.indexOf('91') === 0) {
      nat = digits.slice(2);
      region = '91';
    } else if (digits.length === 11 && digits.charAt(0) === '1') {
      nat = digits.slice(1);      // "+1 4xx …" with the cc box empty
      region = '1';
    }
    out.tollFree = (region === '91' && /^1(800|860|861)/.test(nat)) ||
      (region === '1' && /^8(00|33|44|55|66|77|88)/.test(nat));
    out.wa = out.tollFree ? '' : 'https://wa.me/' + digits;
    return out;
  };

  /* ====================== address sanity ============================== */
  /* First 3 digits of the 6-digit postal PIN at the end of an address
   * (India: the sorting district, 141xxx = Ludhiana, 152xxx = Ferozepur).
   * Used to spot Google listings whose address belongs to another district
   * while the listing itself is pinned inside the drawn area. Returns ''
   * when the address carries no 6-digit PIN. */
  X.pinDistrict = function (address) {
    const all = String(address || '').match(/\b\d{6}\b/g);
    return all && all.length ? all[all.length - 1].slice(0, 3) : '';
  };

  /* ================ country code from the drawn area ================== */
  /* Calling-code auto-detection from the SHAPE's center. When the user
   * leaves the country-code box empty, a bare national number used to stay
   * un-internationalized (WhatsApp Phone column empty) — v2.2 traded a
   * wrong hardcoded +91 for an honest blank. The honest blank still
   * frustrated users in exactly ONE situation: their browser locale carries
   * no region (plain "en"), so the box starts empty. The drawn area IS the
   * missing context: a shape drawn over Punjab is India, so +91 is a fact
   * from the data, not a guess.
   * Rough country bounding boxes (deg, [minLat, maxLat, minLng, maxLng, cc]).
   * ORDER MATTERS: smaller countries are listed before large neighbors whose
   * box overlaps them (Sri Lanka before India, Bangladesh/Nepal before
   * China, India before Pakistan so Punjab-on-the-border resolves to +91,
   * Pakistan before Afghanistan). Border-zone points can resolve to the
   * neighboring country - this is a DEFAULT HINT that lands visibly in the
   * country-code box, where it can be corrected. */
  X.CC_BBOX = [
    // small / specific boxes first
    [5.7, 9.9, 79.5, 82.0, '94'],      // Sri Lanka
    [20.5, 26.8, 88.0, 92.8, '880'],   // Bangladesh
    [26.3, 30.6, 80.0, 88.3, '977'],   // Nepal
    [25.0, 28.4, 96.0, 101.2, '95'],   // Myanmar
    [1.1, 1.6, 103.6, 104.2, '65'],    // Singapore
    [22.1, 22.6, 113.8, 114.5, '852'], // Hong Kong
    [21.8, 25.5, 118.0, 122.2, '886'], // Taiwan (before Japan/China)
    [33.0, 34.8, 35.0, 36.7, '961'],   // Lebanon (before Syria)
    [29.4, 33.4, 34.2, 35.9, '972'],   // Israel (before Jordan)
    [29.2, 32.7, 34.9, 39.4, '962'],   // Jordan
    [25.5, 26.7, 50.9, 52.1, '973'],   // Bahrain
    [24.6, 25.2, 51.4, 52.0, '974'],   // Qatar
    [28.5, 30.6, 46.4, 48.6, '965'],   // Kuwait
    [22.6, 26.2, 51.4, 56.6, '971'],   // UAE
    // regional / large boxes
    [6.5, 35.8, 68.0, 97.5, '91'],     // India (before PK: Punjab border -> 91)
    [23.5, 37.2, 60.5, 74.9, '92'],    // Pakistan
    [29.3, 38.6, 60.5, 75.2, '93'],    // Afghanistan
    [18.0, 53.6, 73.4, 135.0, '86'],   // China
    [24.0, 45.6, 122.9, 146.0, '81'],  // Japan
    [33.1, 43.0, 124.4, 131.9, '82'],  // South Korea
    [10.5, 28.6, 92.0, 101.2, '66'],   // Thailand
    [8.2, 23.4, 102.0, 110.0, '84'],   // Vietnam
    [4.5, 18.6, 116.0, 126.7, '63'],   // Philippines
    [-11.0, 6.1, 94.9, 141.1, '62'],   // Indonesia
    [-44.0, -10.5, 112.9, 153.9, '61'],// Australia
    [-34.0, 5.5, -74.1, -32.3, '55'],  // Brazil
    [14.4, 32.8, -118.6, -86.6, '52'], // Mexico
    [-55.0, -21.7, -73.7, -53.5, '54'],// Argentina
    [-56.0, -17.4, -109.5, -66.3, '56'],// Chile
    [-18.6, 0.0, -82.0, -68.6, '51'],  // Peru
    [-4.3, 12.4, -73.6, -59.7, '58'],  // Venezuela
    [18.8, 49.5, -179.9, -66.9, '1'],  // USA
    [42.0, 83.2, -141.0, -52.6, '1'],  // Canada
    [49.9, 61.0, -8.6, 1.9, '44'],     // United Kingdom
    [49.8, 51.6, 2.2, 6.5, '352'],     // Luxembourg (before FR/DE/BE)
    [50.7, 53.8, 3.3, 7.3, '31'],      // Netherlands (before DE)
    [50.6, 51.6, 2.5, 6.5, '32'],      // Belgium (before France)
    [41.3, 51.2, -5.0, 9.7, '33'],     // France
    [47.1, 55.2, 5.8, 15.1, '49'],     // Germany
    [49.8, 51.1, 9.4, 15.2, '48'],     // Poland
    [36.8, 42.2, -9.7, -6.2, '351'],   // Portugal (before Spain)
    [27.5, 29.6, -18.2, -13.3, '34'],  // Canary Islands (ES)
    [35.8, 47.2, -9.6, 4.5, '34'],     // Spain
    [36.6, 47.2, 6.6, 18.6, '39'],     // Italy
    [46.4, 49.1, 9.4, 17.2, '43'],     // Austria
    [45.8, 48.0, 5.9, 11.0, '41'],     // Switzerland
    [-35.0, -22.0, 16.4, 33.0, '27'],  // South Africa
    [4.2, 13.9, 2.6, 14.7, '234'],     // Nigeria
    [21.9, 31.8, 24.6, 37.0, '20'],    // Egypt
    [22.0, 32.2, 34.4, 43.5, '966'],   // Saudi Arabia
    [24.6, 40.1, 25.1, 44.6, '964'],   // Iraq (after Saudi: overlap is Saudi soil)
    [32.2, 37.4, 35.6, 42.5, '963'],   // Syria
    [36.4, 42.2, 25.6, 45.0, '90'],    // Turkiye
    [41.1, 81.9, 19.3, 169.7, '7'],    // Russia
    [44.3, 52.4, 22.1, 40.3, '380'],   // Ukraine
    [34.8, 41.0, 19.2, 28.3, '30'],    // Greece
    [54.5, 58.1, 8.1, 15.2, '45'],     // Denmark
    [59.4, 66.0, 14.0, 25.0, '358'],   // Finland (before Sweden/Norway)
    [55.0, 69.2, 10.5, 24.3, '46'],    // Sweden
    [57.9, 71.3, 4.4, 31.3, '47'],     // Norway
    [48.4, 51.1, 12.0, 22.9, '420'],   // Czechia
    [43.4, 48.4, 20.2, 29.8, '40'],    // Romania
    [40.8, 42.5, 20.3, 23.1, '389'],   // N. Macedonia (before Serbia)
    [42.3, 46.7, 13.5, 19.5, '385'],   // Croatia (before Slovenia)
    [45.3, 47.0, 13.3, 16.7, '386'],   // Slovenia
    [41.8, 46.3, 18.8, 23.1, '381'],   // Serbia
    [39.6, 42.8, 19.2, 21.2, '355'],   // Albania
    [4.5, 11.3, -3.5, 1.5, '233']      // Ghana
  ];

  /* lat/lng -> calling code, or '' when no box matches. Small/specific
   * boxes are listed FIRST, so an overlap resolves to the smaller country
   * (Sri Lanka -> 94 even though it sits inside India's box; Kashmir on the
   * IN/PK overlap resolves to 91 — India's box is listed first there). */
  X.guessCcFromLatLon = function (lat, lng) {
    lat = Number(lat); lng = Number(lng);
    if (!Number.isFinite(lat) || !Number.isFinite(lng)) return '';
    // normalize longitude into [-180,180) so ±180-adjacent boxes match
    lng = ((((lng + 180) % 360) + 360) % 360) - 180;
    for (const box of X.CC_BBOX) {
      const minLat = Math.min(box[0], box[1]), maxLat = Math.max(box[0], box[1]);
      const minLng = Math.min(box[2], box[3]), maxLng = Math.max(box[2], box[3]);
      if (lat >= minLat && lat <= maxLat && lng >= minLng && lng <= maxLng) {
        return box[4];
      }
    }
    return '';
  };

  /* ======================= email extraction ============================ */
  const BAD_TLD = new Set(['png', 'jpg', 'jpeg', 'gif', 'webp', 'svg', 'ico', 'bmp',
    'avif', 'heic', 'css', 'js', 'mjs', 'json', 'xml', 'rss', 'woff', 'woff2',
    'ttf', 'otf', 'eot', 'mp3', 'mp4', 'webm', 'pdf', 'zip', 'rar', 'gz', '7z',
    'wasm', 'map', 'ts', 'tsx', 'jsx']);
  const BAD_DOMAIN = new Set(['sentry.io', 'sentry-next.wixpress.com', 'example.com',
    'example.org', 'example.net', 'domain.com', 'yourdomain.com', 'yourdomain.tld',
    'email.com', 'test.com', 'email.tld', 'mysite.com', 'website.com', 'abc.com',
    'site.com', 'name@domain', 'user.com', 'noreply.com', 'no-reply.com']);
  const NOREPLY_RX = /^(no[-_.]?reply|donotreply|do-not-reply|postmaster|mailer-daemon|spam)/i;
  const EMAIL_RX = /[A-Za-z0-9._%+-]{1,64}@[A-Za-z0-9.-]{2,}\.[A-Za-z]{2,24}/g;

  X.decodeEntities = function (s) {
    return String(s || '')
      .replace(/\\u0040/gi, '@')
      .replace(/&#x([0-9a-fA-F]+);/g, function (_, h) {
        try { return String.fromCharCode(parseInt(h, 16)); } catch (e) { return ''; }
      })
      .replace(/&#(\d+);/g, function (_, d) {
        try { return String.fromCharCode(parseInt(d, 10)); } catch (e) { return ''; }
      })
      .replace(/&amp;/g, '&').replace(/&nbsp;/g, ' ');
  };

  X.cleanEmail = function (e) {
    e = String(e || '').trim().toLowerCase();
    e = e.replace(/^[.;:,(<\['"]+/, '').replace(/[.;:,)>\]'"]+$/, '');
    if (!e || e.length > 90) return null;
    if (!/^[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,24}$/.test(e)) return null;
    const at = e.indexOf('@');
    const local = e.slice(0, at), domain = e.slice(at + 1);
    if (!local || !domain) return null;
    if (BAD_TLD.has(domain.split('.').pop())) return null;
    if (domain === 'sentry.io' || domain.slice(-10) === '.sentry.io') return null;
    if (BAD_DOMAIN.has(domain)) return null;
    // v2.6.2: 4 labels was too tight — legitimate businesses live on deeper
    // subdomains (owner@mail.dept.example.co.uk has 5 labels). The cap exists
    // to reject sentence-lookalike junk from EMAIL_RX, and 6 labels still
    // bounds that; every label is separately validated by the regex above.
    if (domain.split('.').length > 6) return null;
    return e;
  };

  /*
   * findEmails(html) -> array of unique, cleaned, lowercase emails.
   * mailto: links are read first (most intentional), then the visible text
   * (script/style stripped, entities + \u0040 escapes decoded).
   */
  X.findEmails = function (html, cap) {
    cap = cap || 24;
    const out = [];
    const seen = new Set();
    const push = function (e) {
      const c = X.cleanEmail(X.decodeEntities(e));
      if (c && !seen.has(c)) { seen.add(c); out.push(c); }
    };
    if (!html) return out;
    const mailto = String(html).match(/mailto:([^"'?>\s&]+)/gi) || [];
    for (let i = 0; i < mailto.length; i++) push(mailto[i].slice(7).split('?')[0]);
    const text = X.decodeEntities(String(html)
      .replace(/<script[\s\S]*?<\/script>/gi, ' ')
      .replace(/<style[\s\S]*?<\/style>/gi, ' ')
      .replace(/<!--[\s\S]*?-->/g, ' ')
      .replace(/<[^>]+>/g, ' '));
    const plain = text.match(EMAIL_RX) || [];
    for (let i = 0; i < plain.length; i++) push(plain[i]);
    return out.slice(0, cap);
  };

  const GENERIC_PROVIDERS = new Set(['gmail.com', 'googlemail.com', 'outlook.com',
    'hotmail.com', 'live.com', 'yahoo.com', 'yahoo.in', 'ymail.com', 'rediffmail.com',
    'protonmail.com', 'proton.me', 'icloud.com', 'me.com', 'aol.com', 'msn.com',
    'yandex.com', 'yandex.ru', 'mail.com', 'zoho.com', 'gmx.com']);
  // v2.6.2: exported for the background email crawler — it must also fetch a
  // contact/about page when a site only yields GENERIC mailboxes (a better
  // business-domain address often lives there; see background.js).
  X.GENERIC_PROVIDERS = GENERIC_PROVIDERS;
  // Two-label public suffixes — host.split('.').slice(-2) turns "co.uk" into a
  // "base domain" and gives the same-domain bonus to every .co.uk address.
  const MULTI_SUFFIX = new Set(['co.uk', 'org.uk', 'ac.uk', 'gov.uk', 'me.uk',
    'co.in', 'net.in', 'org.in', 'co.jp', 'ne.jp', 'or.jp', 'com.au', 'net.au',
    'org.au', 'co.nz', 'co.za', 'com.br', 'com.mx', 'com.ar', 'com.co', 'co.id',
    'com.sg', 'com.hk', 'com.tr', 'co.th', 'com.vn', 'com.ph', 'com.pk', 'com.bd',
    'com.my', 'com.ng', 'com.eg', 'com.pe', 'com.cl', 'co.kr', 'co.il']);
  const GOOD_LOCAL = /^(info|contact|hello|hi|sales|enquiry|enquiries|inquiry|inquiries|office|admin|booking|bookings|support|team|connect|reach|hello\.|reachus|contactus)/i;

  /*
   * pickEmail(emails, siteUrl) -> the best email for lead-gen:
   *   same-domain > site's base domain > generic provider (gmail…) > the rest;
   *   no-reply addresses are penalised but still usable as a last resort.
   *
   * v2.6.1: the tiers are now well SEPARATED (60 / 40 / 20 / 0). The old flat
   * +5 / +3 / +3 made a generic provider TIE with the site's base domain —
   * for shop.example.com, contact@gmail.com (+3 generic +2 good-local) and
   * info@example.com (+3 base +2 good-local) scored the same and the tie was
   * broken by discovery order, so whichever address happened to appear first
   * in the HTML won, contradicting the documented precedence above. The
   * modifiers (good local-part +2, no-reply -3, long local-part -1) are all
   * smaller than the 20-point tier gap, so no modifier can ever outrank the
   * documented same-domain > base-domain > generic order again.
   */
  X.pickEmail = function (emails, siteUrl) {
    if (!emails || !emails.length) return null;
    let host = '';
    try {
      host = new URL(siteUrl).hostname.replace(/^www\./i, '');
    } catch (e) { /* ignore */ }
    let base = '';
    if (host) {
      const labels = host.split('.');
      const suffix = labels.slice(-2).join('.');
      const keep = (labels.length >= 3 && MULTI_SUFFIX.has(suffix)) ? 3 : 2;
      base = labels.length > keep ? labels.slice(-keep).join('.') : host;
    }
    const scored = [];
    for (let i = 0; i < emails.length; i++) {
      const e = emails[i];
      const at = e.indexOf('@');
      const local = e.slice(0, at), domain = e.slice(at + 1);
      let s = 0;
      if (host && domain === host) s += 60;          // tier 1: the site's own host
      else if (base && (domain === base || domain.slice(-(base.length + 1)) === '.' + base)) s += 40;  // tier 2: base domain
      else if (GENERIC_PROVIDERS.has(domain)) s += 20; // tier 3: generic provider
      // (tier 0: any other domain)
      if (NOREPLY_RX.test(local)) s -= 3;
      if (GOOD_LOCAL.test(local)) s += 2;
      if (local.length > 20) s -= 1;
      scored.push({ e: e, s: s, i: i });
    }
    scored.sort(function (a, b) { return (b.s - a.s) || (a.i - b.i); });
    return scored[0].e;
  };

  /* ======================= social extraction =========================== */
  const SOCIAL_RX = {
    facebook: /https?:\/\/(?:[a-z]{2,3}-[a-z]{2,3}\.|www\.|m\.|web\.|touch\.)?(?:facebook\.com|fb\.me|fb\.com)\/[^\s"'<>)\\]+/gi,
    instagram: /https?:\/\/(?:www\.)?instagram\.com\/[^\s"'<>)\\]+/gi,
    linkedin: /https?:\/\/(?:[a-z]{2,3}\.)?linkedin\.com\/[^\s"'<>)\\]+/gi,
    twitter: /https?:\/\/(?:www\.)?(?:twitter|x)\.com\/[^\s"'<>)\\]+/gi,
    youtube: /https?:\/\/(?:www\.)?youtube\.com\/[^\s"'<>)\\]+/gi
  };
  const SOCIAL_BAD_HEADS = {
    facebook: ['sharer.php', 'share.php', 'sharer', 'share', 'plugins', 'l.php',
      'login', 'intent', 'hashtag', 'policies', 'help', 'watch', 'groups',
      'events', 'notes', 'permalink', 'story.php', 'photo', 'video.php',
      'profile.php', 'pages', 'pg', 'business', 'about', 'legal', 'privacy',
      'terms', 'settings', 'recover', 'reg', '2008', 'ajax', 'dialog'],
    instagram: ['p', 'reel', 'reels', 'explore', 'stories', 'tv', 'accounts',
      'about', 'legal', 'invites', 'direct'],
    twitter: ['intent', 'share', 'search', 'home', 'hashtag', 'i', 'settings',
      'login', 'signup', 'compose', 'messages', 'follow', 'hashtag'],
    youtube: ['watch', 'playlist', 'results', 'feed', 'shorts', 'embed', 'attribution_link']
  };

  X._firstSocial = function (html, key) {
    const found = String(html || '').match(SOCIAL_RX[key]) || [];
    for (let i = 0; i < found.length; i++) {
      const raw = found[i].replace(/[.,;:)\]]+$/, '');
      let path = '';
      try {
        const u = new URL(raw);
        u.search = ''; u.hash = '';
        path = u.pathname;
      } catch (e) { continue; }
      const seg = path.split('/').filter(Boolean).map(function (s) {
        try { return decodeURIComponent(s); } catch (e) { return s; }
      });
      if (!seg.length) continue;                    // bare host = share button
      const head = seg[0].toLowerCase();
      const bad = SOCIAL_BAD_HEADS[key] || [];
      if (bad.indexOf(head) !== -1) continue;
      let out;
      try {
        const u = new URL(raw);
        u.search = ''; u.hash = '';
        out = u.toString().replace(/\/$/, '');
      } catch (e) { continue; }
      // long query-less paths with deep nesting are usually content, not pages
      if (seg.length > 3) continue;
      return out;
    }
    return null;
  };

  X._firstLinkedin = function (html) {
    const found = String(html || '').match(SOCIAL_RX.linkedin) || [];
    for (let i = 0; i < found.length; i++) {
      const raw = found[i].replace(/[.,;:)\]]+$/, '');
      try {
        const u = new URL(raw);
        u.search = ''; u.hash = '';
        const seg = u.pathname.split('/').filter(Boolean).map(function (s) {
          try { return decodeURIComponent(s); } catch (e) { return s; }
        });
        if (seg.length >= 2) {
          const head = (seg[0] || '').toLowerCase();
          if (head === 'company' || head === 'school' || head === 'in') {
            return u.toString().replace(/\/$/, '');
          }
        }
      } catch (e) { /* ignore */ }
    }
    return null;
  };

  X._firstYoutube = function (html) {
    const found = String(html || '').match(SOCIAL_RX.youtube) || [];
    for (let i = 0; i < found.length; i++) {
      const raw = found[i].replace(/[.,;:)\]]+$/, '');
      try {
        const u = new URL(raw);
        u.search = ''; u.hash = '';
        const seg = u.pathname.split('/').filter(Boolean);
        if (!seg.length) continue;
        const head = (seg[0] || '').toLowerCase();
        if (head.charAt(0) === '@' || head === 'channel' || head === 'c' || head === 'user') {
          return u.toString().replace(/\/$/, '');
        }
      } catch (e) { /* ignore */ }
    }
    return null;
  };

  /*
   * findSocials(html) -> { facebook, instagram, linkedin, twitter, youtube }
   * (missing keys omitted). Share buttons, login links and post permalinks
   * are filtered out — only real page/channel links are kept.
   */
  X.findSocials = function (html) {
    const out = {};
    if (!html) return out;
    const fb = X._firstSocial(html, 'facebook');
    if (fb) out.facebook = fb;
    const ig = X._firstSocial(html, 'instagram');
    if (ig) out.instagram = ig;
    const li = X._firstLinkedin(html);
    if (li) out.linkedin = li;
    const tw = X._firstSocial(html, 'twitter');
    if (tw) out.twitter = tw;
    const yt = X._firstYoutube(html);
    if (yt) out.youtube = yt;
    return out;
  };

  /* Which social network a URL belongs to ('facebook' | 'instagram' |
   * 'linkedin' | 'twitter' | 'youtube' | 'whatsapp'), or '' when it is not
   * a social page. Google's "website" link on a listing is often the
   * business's social profile — exporting it into the Website column while
   * the Facebook / Instagram columns stay empty loses the link type (5 rows
   * in the reference CSV had instagram URLs in Website and empty social
   * columns).
   * v2.4.1: WhatsApp chat links count too — 3 rows in the 94-row Jagraon
   * xlsx (leads_20261217-0144) exported api.whatsapp.com/send and wa.link
   * URLs into the Website column. 'whatsapp' tells buildRows to move the
   * link's embedded number into the WhatsApp columns and clear Website. */
  X.socialKindOfUrl = function (url) {
    let host = '';
    try { host = new URL(String(url || '')).hostname.toLowerCase(); }
    catch (e) { host = String(url || '').toLowerCase(); }
    if (/(^|\.)(facebook\.com|fb\.me|fb\.com)$/.test(host)) return 'facebook';
    if (/(^|\.)instagram\.com$/.test(host)) return 'instagram';
    if (/(^|\.)linkedin\.com$/.test(host)) return 'linkedin';
    if (/(^|\.)(twitter\.com|x\.com)$/.test(host)) return 'twitter';
    if (/(^|\.)youtube\.com$/.test(host) || /^youtu\.be$/.test(host)) return 'youtube';
    if (/(^|\.)whatsapp\.com$/.test(host) || /^wa\.me$/.test(host) ||
        /^wa\.link$/.test(host)) return 'whatsapp';
    return '';
  };

  /* The phone number embedded in a WhatsApp chat link, or '' when the link
   * carries none (wa.link/<code> shortlinks are opaque — resolving them
   * would need a network redirect we refuse to make for every row).
   *   wa.me/919877900243                                   -> '919877900243'
   *   api.whatsapp.com/send/?phone=09417168118&text&type=… -> '09417168118'
   *   wa.link/ue2vwp                                       -> ''
   * The national trunk '0' and the country code are applied later by
   * normalizePhone (09417168118 + cc 91 -> +919417168118). */
  X.whatsappNumber = function (url) {
    let u = null;
    try { u = new URL(String(url || '').trim()); } catch (e) { return ''; }
    const h = u.hostname.toLowerCase();
    if (!/(^|\.)whatsapp\.com$/.test(h) && !/^wa\.me$/.test(h) &&
        !/^wa\.link$/.test(h)) return '';
    const q = (u.searchParams.get('phone') || '').replace(/\D/g, '');
    if (q && q.length >= 7 && q.length <= 15) return q;
    const m = u.pathname.match(/^\/(\d{7,15})\/?$/);   // wa.me/<digits>
    return m ? m[1] : '';
  };

  /* Clean a social profile URL that came from Google's listing data (the
   * "website" field) so it matches what findSocials would have produced
   * from website HTML: tracking query strings (?igsh=, ?cnvx=, ?fbclid=,
   * ?utm_*) are stripped and Instagram's /profilecard/ landing path is cut
   * back to the plain profile URL. 2 rows in the Jagraon xlsx exported
   * instagram.com/<user>/profilecard/?igsh=… and
   * instagram.com/<user>?cnvx=… verbatim.
   * URLs whose QUERY is the identity (facebook profile.php?id=…,
   * youtube watch?v=…) are returned unchanged — stripping it would destroy
   * the link. Non-social URLs pass through untouched. */
  X.cleanSocialUrl = function (url) {
    const s = String(url || '').trim();
    if (!s) return s;
    const kind = X.socialKindOfUrl(s);
    if (!kind || kind === 'whatsapp') return s;
    let u = null;
    try { u = new URL(s); } catch (e) { return s; }
    if (/profile\.php$/.test(u.pathname.toLowerCase()) ||
        /(^|\/)watch$/.test(u.pathname.toLowerCase())) return s;
    u.search = ''; u.hash = '';
    const JUNK_SEG = { profilecard: 1 };
    let seg = u.pathname.split('/').filter(Boolean);
    while (seg.length && JUNK_SEG[seg[seg.length - 1].toLowerCase()]) seg.pop();
    u.pathname = seg.length ? '/' + seg.join('/') : '/';
    return u.toString().replace(/\/$/, '');
  };

  /* Hosts that ARE social pages — never email-scanned (they hold no emails).
   * v2.4.1: wa.link added — the email finder used to fetch the Calcutta
   * Cloth House row's wa.link/ue2vwp shortlink (a redirect service with no
   * emails) because it was not recognised as a WhatsApp host. */
  X.isSocialPageUrl = function (url) {
    let host = String(url || '');
    try { host = new URL(url).hostname; } catch (e) { /* keep raw string */ }
    return /(^|\.)(facebook\.com|fb\.me|fb\.com|instagram\.com|linkedin\.com|twitter\.com|x\.com|youtube\.com|wa\.me|whatsapp\.com|wa\.link|t\.me|pinterest\.[a-z.]+|tiktok\.com)$/i
      .test(host);
  };

  /* ------------------------- crawler constants -------------------------- */
  // Single source for the background service worker's crawl tuning (the SW
  // cannot load 01-core.js, so these live in the shared module).
  X.cfg = {
    PAGE_TIMEOUT_MS: 9000,     // per-page fetch timeout (was 11 s)
    MAX_PAGES_PER_SITE: 4,      // home page + up to 3 contact/about fallbacks
    CACHE_MAX: 400,             // email cache bound (LRU)
    SITE_BYTES_CAP: 1500000    // ~1.5 MB per page
  };

  /* Parse an IPv4 address written in ANY notation Chrome resolves — dotted
   * decimal, hex (0x7f.0.0.1), octal (0177.0.0.1) or a single 32-bit
   * integer (2130706433 = 127.0.0.1). Returns the numeric address, or null
   * when the host is not an IP at all. */
  X.parseIPv4 = function (host) {
    const h = String(host || '').toLowerCase();
    if (!h || !/^[\dx.a-f]+$/.test(h)) return null;
    const parts = h.split('.');
    if (parts.length > 4) return null;
    const vals = [];
    for (const p of parts) {
      if (p === '') return null;
      let v;
      if (p.slice(0, 2) === '0x') v = parseInt(p, 16);
      else if (p.length > 1 && p.charAt(0) === '0') v = parseInt(p, 8);
      else if (/^\d+$/.test(p)) v = parseInt(p, 10);
      else return null;
      if (!Number.isFinite(v) || v < 0) return null;
      vals.push(v);
    }
    if (parts.length === 1) return (vals[0] <= 0xFFFFFFFF) ? (vals[0] >>> 0) : null;
    // inet_aton also accepts a.b (b = 24-bit) and a.b.c (c = 16-bit); Chrome
    // resolves them, so they must be treated as IP literals too.
    if (parts.length === 2) {
      if (vals[0] > 0xFF || vals[1] > 0xFFFFFF) return null;
      return (((vals[0] << 24) | vals[1]) >>> 0);
    }
    if (parts.length === 3) {
      if (vals[0] > 0xFF || vals[1] > 0xFF || vals[2] > 0xFFFF) return null;
      return (((vals[0] << 24) | (vals[1] << 16) | vals[2]) >>> 0);
    }
    for (const v of vals) if (v > 255) return null;
    return (((vals[0] << 24) | (vals[1] << 16) | (vals[2] << 8) | vals[3]) >>> 0);
  };

  /* v2.6.1 — public IPv4 check on the NUMERIC address (all parseIPv4
   * notations resolve to this). Refuses every IANA special-purpose range so
   * a literal like http://8.8.8.8/ may be crawled while
   * http://192.168.1.1/, http://10.x, http://100.64.x (CGNAT),
   * http://169.254.x (link-local), http://127.x and the TEST-NET /
   * benchmark / documentation / multicast / reserved blocks never can.
   * (v2.6.0 refused every IPv4 literal outright; public business sites on
   * bare IPs were over-blocked alongside the private ones.) */
  const V4_REFUSALS = [
    ['0.0.0.0', 8],        // "this network" (incl. 0.0.0.0)
    ['10.0.0.0', 8],       // RFC1918 private
    ['100.64.0.0', 10],    // CGNAT shared address space
    ['127.0.0.0', 8],      // loopback
    ['169.254.0.0', 16],   // link-local (APIPA)
    ['172.16.0.0', 12],    // RFC1918 private
    ['192.0.0.0', 24],     // IETF protocol assignments
    ['192.0.2.0', 24],     // TEST-NET-1
    ['192.88.99.0', 24],   // 6to4 relay anycast (deprecated)
    ['192.168.0.0', 16],   // RFC1918 private
    ['198.18.0.0', 15],    // network benchmark
    ['198.51.100.0', 24],  // TEST-NET-2
    ['203.0.113.0', 24],   // TEST-NET-3
    ['224.0.0.0', 4],      // multicast
    ['240.0.0.0', 4]       // reserved (incl. broadcast)
  ].map(function (p) { return [X.parseIPv4(p[0]), p[1]]; });
  X.isPublicIPv4 = function (num) {
    if (typeof num !== 'number' || !Number.isFinite(num)) return false;
    for (let i = 0; i < V4_REFUSALS.length; i++) {
      const bits = V4_REFUSALS[i][1];
      const mask = (bits === 0) ? 0 : ((0xFFFFFFFF << (32 - bits)) >>> 0);
      if (((num >>> 0) & mask) === ((V4_REFUSALS[i][0] >>> 0) & mask)) return false;
    }
    return true;
  };

  /* v2.6.1 — public IPv6 check (brackets already stripped). Only GLOBAL
   * unicast space may be fetched: 2000::/3 minus the documentation range
   * 2001:db8::/32. Refuses the unspecified address (::), loopback (::1),
   * link-local fe80::/10, unique-local fc00::/7, multicast ff00::/8, any
   * zone-id form (fe80::1%eth0) and every IPv4-mapped/-compatible literal
   * (judged by the embedded IPv4's own ranges — ::ffff:192.168.1.1 is
   * private even though the outer address looks public).
   * v2.6.2: TUNNELING formats are decoded the same way instead of being
   * taken at face value — a 6to4 literal (2002:<32-bit IPv4>::/48, RFC 3056)
   * reaches the EMBEDDED IPv4, and a Teredo literal (2001:0000::/32, RFC
   * 4380) reaches the DE-OBFUSCATED client IPv4 — so [2002:c0a8:0101::1]
   * (= 192.168.1.1) or an RFC-doc Teredo address can no longer dress a
   * private/internal target up as a public global-unicast one. Judged by
   * the embedded address's own ranges, exactly like the mapped forms.
   * Unparseable input is treated as NOT public (fail closed). */
  X.isPublicIPv6 = function (raw) {
    let h = String(raw || '').toLowerCase().trim().replace(/^\[/, '').replace(/\]$/, '');
    if (!h || h.indexOf(':') === -1) return false;
    if (h.indexOf('%') !== -1) return false;              // zone id
    // embedded IPv4 tail (::ffff:10.0.0.1, 64:ff9b::10.0.0.1 …):
    // decide by the embedded IPv4's own range
    const m4 = h.match(/:(\d{1,3}(?:\.\d{1,3}){3})$/);
    if (m4) {
      const v4 = X.parseIPv4(m4[1]);
      return (v4 != null) ? X.isPublicIPv4(v4) : false;
    }
    const dc = h.split('::');
    if (dc.length > 2) return false;
    const head = dc[0] ? dc[0].split(':') : [];
    const tail = (dc.length === 2 && dc[1]) ? dc[1].split(':') : [];
    const words = [];
    for (let i = 0; i < head.length; i++) {
      if (!/^[0-9a-f]{1,4}$/.test(head[i])) return false;
      words.push(parseInt(head[i], 16));
    }
    const tailWords = [];
    for (let i = 0; i < tail.length; i++) {
      if (!/^[0-9a-f]{1,4}$/.test(tail[i])) return false;
      tailWords.push(parseInt(tail[i], 16));
    }
    if (dc.length === 1) {
      if (words.length !== 8) return false;               // full form
    } else {
      if (words.length + tailWords.length > 7) return false; // :: must cover ≥1 group
      while (words.length + tailWords.length < 8) words.push(0);
    }
    for (let i = 0; i < tailWords.length; i++) words.push(tailWords[i]);
    if (words.length !== 8) return false;
    // v2.6.2: 6to4 (RFC 3056) — 2002:<IPv4 in hextets 2-3>::/48. The host
    // actually reached is the embedded IPv4, so judge THAT (a malformed
    // 6to4 without a full embedded address decodes to 0.0.0.0 and fails
    // closed).
    if (words[0] === 0x2002) {
      const v4 = (((words[1] << 16) | words[2]) >>> 0);
      return X.isPublicIPv4(v4);
    }
    // v2.6.2: Teredo (RFC 4380) — 2001:0000:<server IPv4 (hextets 3-4)>:
    // <flags>:<obfuscated port>:<obfuscated client IPv4 (hextets 7-8)>.
    // The client IPv4 travels XOR-0xFFFF-obfuscated; de-obfuscate and judge
    // BOTH endpoints (either one private -> refuse, fail closed).
    if (words[0] === 0x2001 && words[1] === 0x0000) {
      const server = (((words[2] << 16) | words[3]) >>> 0);
      const client = ((((words[6] ^ 0xFFFF) << 16) | (words[7] ^ 0xFFFF)) >>> 0);
      return X.isPublicIPv4(client) && X.isPublicIPv4(server);
    }
    let allZero = true;
    for (let i = 0; i < 8; i++) if (words[i] !== 0) { allZero = false; break; }
    if (allZero) return false;                            // :: unspecified
    if (words[6] === 0 && words[7] === 1 && allZeroExceptLast(words)) return false; // ::1
    const w0 = words[0];
    if ((w0 & 0xffc0) === 0xfe80) return false;           // fe80::/10 link-local
    if ((w0 & 0xfe00) === 0xfc00) return false;           // fc00::/7 unique-local
    if ((w0 & 0xff00) === 0xff00) return false;           // ff00::/8 multicast
    if ((w0 & 0xe000) !== 0x2000) return false;           // global unicast = 2000::/3
    if (w0 === 0x2001 && words[1] === 0x0db8) return false; // 2001:db8::/32 docs
    return true;
  };
  function allZeroExceptLast(words) {
    for (let i = 0; i < 7; i++) if (words[i] !== 0) return false;
    return true;
  }

  /* Private / link-local / internal hostnames the crawler must never fetch
   * (SSRF-style guard). A business website is a public dotted domain or a
   * public IP literal, so localhost, every PRIVATE-range IP literal (all
   * inet_aton notations, private IPv6) and bare single-label hostnames are
   * refused — a Maps listing pointing at http://localhost:8080/ or
   * http://192.168.1.1/ must not make the extension probe the user's machine.
   * v2.2: Chrome happily resolves http://2130706433/, http://0x7f000001/ and
   * http://127.1/, so a plain dotted-decimal check is bypassable.
   * v2.6.1: PUBLIC IP literals (v4 and v6) are no longer refused wholesale —
   * legitimate business sites hosted on a bare public address (or a public
   * IPv6 literal such as [2001:4860:4860::8888]) were never crawled, a
   * safety overblock. Only the special-purpose ranges above stay refused.
   * v2.6.2: tunneling literals (6to4 / Teredo) are judged by the IPv4 they
   * actually deliver to — see isPublicIPv6 above — so a private target in a
   * 6to4/Teredo costume is refused like the mapped forms are. */
  X.isPrivateHost = function (url) {
    let host = '';
    try { host = new URL(url).hostname; } catch (e) { return false; }
    if (!host) return false;
    // "localhost." / "127.0.0.1." are the same host as the dot-less form
    let h = host.toLowerCase().replace(/\.+$/, '');
    if (h.charAt(0) === '[') h = h.replace(/^\[/, '').replace(/\]$/, '');
    if (h.indexOf(':') !== -1) return !X.isPublicIPv6(h);  // IPv6 literal
    const v4 = X.parseIPv4(h);
    if (v4 != null) return !X.isPublicIPv4(v4);            // IPv4 literal (all notations)
    if (h === 'localhost' || /\.(localhost|local|internal|lan|home|corp|intranet|localdomain)$/i.test(h)) return true;
    if (h.indexOf('.') === -1) return true;   // bare internal hostname
    return false;
  };

  /* v2.6.0 — the full crawl-safety gate for the email finder (pure,
   * unit-tested). Returns null when the URL may be crawled, or a short
   * reason string when it must be refused. Layers:
   *   - http(s) only — no ftp:, javascript:, data: …;
   *   - no embedded credentials (https://user@host/ hides the real target);
   *   - never a private / internal host (isPrivateHost above: every PRIVATE
   *     IP-literal notation, localhost, link-local suffixes, bare labels);
   *   - standard web ports only (80 / 443). Chrome match patterns ignore
   *     ports, so the granted "all sites" permission would otherwise let a
   *     crafted Maps listing point the crawl at ANY local service port
   *     (http://router.example.lan:8080/ style probes);
   *   - public-looking hostname only: dotted, alphabetic or PUNYCODE TLD.
   * v2.6.1: public IP literals (v4 + v6) that passed the private-host layer
   * are accepted (they have no TLD), and internationalised domains are no
   * longer over-blocked — a punycode TLD (xn--…, e.g. .рф -> xn--p1ai) used
   * to fail the alphabetic-TLD regex and every IDN site was refused as
   * "not a public domain".
   * RESIDUAL RISK (documented in README + PRIVACY.md): DNS rebinding — a
   * public NAME resolving to an internal IP passes every string-level
   * check. Plain MV3 fetch() offers no pin-before-fetch hook, so this
   * cannot be fully closed client-side; the optional permission and the
   * explicit user action remain the outer gate. */
  X.crawlBlockReason = function (url) {
    let u;
    try { u = new URL(String(url || '')); } catch (e) { return 'not a valid url'; }
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return 'not an http(s) url';
    if (u.username || u.password) return 'embedded credentials';
    if (X.isPrivateHost(u.href)) return 'private network address';
    if (u.port && u.port !== '80' && u.port !== '443') return 'non-standard port';
    const host = u.hostname.toLowerCase().replace(/\.+$/, '');
    // a PUBLIC IP literal that survived the private-host layer is crawlable
    let bare = host;
    if (bare.charAt(0) === '[') bare = bare.slice(1, -1);
    if (bare.indexOf(':') !== -1 || X.parseIPv4(bare) != null) return null;
    const parts = host.split('.');
    if (parts.length < 2) return 'not a public domain';
    const tld = parts[parts.length - 1];
    // alphabetic TLD (de, uk, com …) OR a punycode TLD (xn--…: IDN roots)
    if (!(/^[a-z]{2,}$/i.test(tld) || /^xn--[a-z0-9-]{2,}$/i.test(tld))) {
      return 'not a public domain';
    }
    return null;
  };

  /* v2.6.5 — relevance gate for feed cards. Google pads EVERY keyword feed
   * with off-topic listings (proven on the user's "school, college" Jagraon
   * export: "Bank of India" and "Kotak Mahindra Bank" surfaced in the
   * college feed because the branches sit on College Road, "Watts Hospital"
   * and the bare "Jagraon" town card too). A card is kept only when it
   * matches at least one of the run's OWN keywords by name, category or
   * types — the same signal the export's Matched Searches column carries.
   * Match ladder (per keyword × per field), first hit wins and returns the
   * RAW keyword (export fidelity — the user's own spelling is exported):
   *   1 — plain substring ("Preschool" contains "school", "Government
   *       college" contains "college"); needs ≥3 chars so 2-char keywords
   *       cannot run loose inside long words
   *   2 — full token containment either way ("accountant" ↔ "Certified
   *       public accountant")
   *   3 — ≥60% of the smaller token set shared ("security system installer"
   *       ↔ "Security system supplier")
   *   4 — sibling words: common prefix ≥ 4 on tokens of length ≥ 4
   *       ("dentist" ↔ "Dental clinic", "optician" ↔ "Optical shop")
   * Pure: no state, safe for the service worker and the test harness.
   * Returns the matching keyword or null (null ⇒ the card is off-topic). */
  X.cardMatchesKeywords = function (name, category, keywords, types) {
    const norm = (s) => String(s || '').normalize('NFKC').normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '').toLowerCase();
    const toks = (s) => norm(s).split(/[^a-z0-9]+/).filter(Boolean);
    const tyRaw = Array.isArray(types) ? types.join(' ') : types;
    const fields = [
      { raw: norm(name), t: toks(name) },
      { raw: norm(category), t: toks(category) },
      { raw: norm(tyRaw), t: toks(tyRaw) }
    ];
    const list = keywords || [];
    for (let i = 0; i < list.length; i++) {
      const kwRaw = list[i];
      const kw = norm(kwRaw);
      if (!kw) continue;
      const kt = kw.split(/[^a-z0-9]+/).filter(Boolean);
      for (const f of fields) {
        if (!f.raw) continue;
        // 1) plain substring (≥3 chars — see above)
        if (kw.length >= 3 && f.raw.indexOf(kw) !== -1) return kwRaw;
        if (!kt.length || !f.t.length) continue;
        // 2) full token containment either way
        const fs = new Set(f.t);
        const ktIn = kt.every((w) => fs.has(w));
        const fIn = f.t.every((w) => kt.indexOf(w) !== -1);
        if (ktIn || fIn) return kwRaw;
        // 3) ≥60% of the smaller token set shared
        let inter = 0;
        for (const w of f.t) if (kt.indexOf(w) !== -1) inter++;
        const smaller = Math.min(f.t.length, kt.length);
        if (smaller && inter / smaller >= 0.6) return kwRaw;
        // 4) sibling words (shared prefix ≥ 4, tokens ≥ 4 long)
        for (const w of kt) {
          if (w.length < 4) continue;
          for (const t of f.t) {
            if (t.length < 4) continue;
            let p = 0;
            while (p < t.length && p < w.length && t[p] === w[p]) p++;
            if (p >= 4) return kwRaw;
          }
        }
      }
    }
    return null;
  };

  /* v2.6.1 — the ONE result-order comparator, shared by the orchestrator's
   * resultsList() (which feeds the exporters) and the panel's showResults()
   * (which renders the preview). Sorting in BOTH places keeps the visible
   * list, the 60-row preview cap and the CSV/XLSX row order in lock-step no
   * matter which caller passes which list — previously only resultsList()
   * sorted, so any caller that handed showResults a raw/unsorted array (the
   * fallback branches feed this._lastList, and G.main may be absent in
   * tests) silently bypassed the user's sort choice.
   * Sorts IN PLACE and returns the same array (callers pass a fresh array
   * from resultsList(), or .slice() a kept reference).
   *   'default' — Matched Searches / category order, name as the tie-break
   *   'name'    — Name A→Z
   *   'rating'  — Top rated (missing rating last, name as the tie-break)
   *   'reviews' — Most reviewed (missing reviews last, name as the tie-break)
   *   'newest'  — New leads first, then newest firstSeen (ISO strings
   *               compare chronologically as text)
   */
  X.sortResultsBy = function (list, sortBy) {
    const by = String(sortBy || 'default');
    const nm = (r) => String((r && r.name) || '');
    // matchedQueries[0] is the keyword that surfaced the row (guarded: rows
    // created outside mergeCandidate may not carry the array)
    const cat = (r) => {
      const mq = r && r.matchedQueries;
      const first = (mq && mq.length) ? mq[0] : '';
      return String(first || (r && r.category) || '').toLowerCase();
    };
    if (by === 'name') {
      list.sort((a, b) => nm(a).localeCompare(nm(b)));
    } else if (by === 'rating' || by === 'reviews') {
      list.sort((a, b) =>
        (((b && b[by] == null) ? -1 : (b && b[by])) - ((a && a[by] == null) ? -1 : (a && a[by]))) ||
        nm(a).localeCompare(nm(b)));
    } else if (by === 'newest') {
      list.sort((a, b) => ((b && b.isNew ? 1 : 0) - (a && a.isNew ? 1 : 0)) ||
        String((b && b.firstSeen) || '').localeCompare(String((a && a.firstSeen) || '')));
    } else {
      list.sort((a, b) => {
        const ca = cat(a), cb = cat(b);
        if (ca !== cb) return ca < cb ? -1 : 1;
        return nm(a).localeCompare(nm(b));
      });
    }
    return list;
  };

  if (typeof console !== 'undefined' && console.info) {
    console.info('[Map Lasso] shared module loaded');
  }
})(typeof window !== 'undefined' ? window : self);
