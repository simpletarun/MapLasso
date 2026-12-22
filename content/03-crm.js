/* =========================================================================
 * Map Lasso — content/03-crm.js
 * Lead tracker (mini-CRM). A persistent database of every business ever
 * extracted (chrome.storage.local, key 'gml_leads'):
 *   - lead status: new / contacted / replied / won / lost
 *   - notes per lead
 *   - firstSeen / lastSeen timestamps
 *   - "isNew" flags: a business not in the DB before THIS run is marked new,
 *     so rescanning the same area later shows only businesses you don't have.
 * ========================================================================= */
(function () {
  'use strict';
  if (!window.GML || window.__GML_CRM_LOADED) return;
  window.__GML_CRM_LOADED = true;

  const G = window.GML;

  const MAX_RECORDS = G.cfg ? G.cfg.CRM_MAX_RECORDS : 12000; // safety cap for chrome.storage.local
  // Eviction priority: "new" leads go first, then "lost"; won / replied /
  // contacted records are protected (they carry real work — a won deal used
  // to be silently evicted purely because it was old).
  const EVICT_RANK = { new: 0, lost: 1, contacted: 2, replied: 3, won: 4 };

  G.crm = {
    STATUS: ['new', 'contacted', 'replied', 'won', 'lost'],
    LABELS: { new: 'New', contacted: 'Contacted', replied: 'Replied', won: 'Won', lost: 'Lost' },
    SCHEMA: 2,
    _db: {},
    _loaded: false,
    _saveTimer: null,

    async load() {
      if (!this._loaded) {
        const v = await G.store.get('gml_leads', null);
        this._db = (v && typeof v === 'object') ? v : {};
        this._loaded = true;
      }
      return this._db;
    },

    // Trim the DB when it grows past the cap: drop the LEAST valuable records
    // first (old "new" leads, then "lost"), never the worked-on ones.
    _trim() {
      const keys = Object.keys(this._db);
      if (keys.length <= MAX_RECORDS) return 0;
      keys.sort((a, b) => {
        const ra = EVICT_RANK[this._db[a].status] || 0;
        const rb = EVICT_RANK[this._db[b].status] || 0;
        if (ra !== rb) return ra - rb;                       // low rank first
        return (this._db[a].lastSeen || 0) - (this._db[b].lastSeen || 0); // oldest first
      });
      const excess = keys.slice(0, keys.length - MAX_RECORDS);
      for (const k of excess) delete this._db[k];
      return excess.length;
    },

    async save() {
      const evicted = this._trim();
      if (evicted > 0 && typeof console !== 'undefined' && console.warn) {
        console.warn('[Map Lasso] lead DB reached ' + MAX_RECORDS +
          ' records — pruned ' + evicted + ' old "new"/"lost" leads (worked-on leads kept).');
      }
      return G.store.set('gml_leads', this._db);
    },

    // Debounced write for high-frequency single-record changes (status /
    // notes pickers). Serializing the whole 12k-record DB on every change
    // caused jank; the timer flushes 400 ms after the last change.
    saveSoon() {
      if (this._saveTimer) clearTimeout(this._saveTimer);
      this._saveTimer = setTimeout(() => {
        this._saveTimer = null;
        this.save();
      }, 400);
    },

    get(key) { return this._db[key] || null; },
    count() { return Object.keys(this._db).length; },

    // Fetch or lazily create the record for a live row, so a status/notes
    // change always sticks: a restored snapshot row (applyTo is read-only) or
    // a row touched right after "Reset the lead tracker" has no record yet,
    // and the edit used to be silently dropped.
    _rec(key) {
      let rec = this._db[key];
      if (!rec) {
        const live = G.state.results.get(key);
        // v2.3.3: seed firstSeen from the row's real discovery time when we
        // have it (_extractedAt), not from the moment of this edit — every
        // record created in one pass used to share the same timestamp, and
        // "First Seen" in the CSV ended up LATER than "Extracted At"
        // (1,775 rows with one identical value in the Jagraon file).
        const seen = (live && live._extractedAt && Date.parse(live._extractedAt)) ||
          Date.now();
        rec = this._db[key] = {
          status: 'new', notes: '', firstSeen: seen, lastSeen: Date.now(),
          name: (live && live.name) || '', phone: (live && live.phone) || '',
          email: (live && live.email) || ''
        };
      }
      return rec;
    },

    async setStatus(key, status) {
      if (this.STATUS.indexOf(status) === -1) return false;
      const rec = this._rec(key);
      rec.status = status;
      rec.lastSeen = Date.now();
      this.saveSoon();
      const live = G.state.results.get(key);
      if (live) live.crmStatus = status;
      return true;
    },

    async setNotes(key, notes) {
      const rec = this._rec(key);
      rec.notes = String(notes || '').slice(0, 1000);
      this.saveSoon();
      const live = G.state.results.get(key);
      if (live) live.notes = rec.notes;
      return true;
    },

    /*
     * sync(list) — after every extraction / restore:
     *   - businesses never seen before  -> record created, r.isNew = true
     *   - already known                 -> lastSeen refreshed, r.isNew = false
     * Returns { newCount, total }.
     */
    async sync(list) {
      await this.load();
      const now = Date.now();
      let newCount = 0;
      for (const r of (list || [])) {
        const k = G.resultKey(r);
        let rec = this._db[k];
        if (!rec) {
          // v2.3.3: "First Seen" is the lead's DISCOVERY time — seed it from
          // the row's extraction timestamp when available. Seeding with the
          // sync moment made every new record share one identical timestamp
          // (all 1,775 Jagraon rows showed the same First Seen, later than
          // their own Extracted At — logically impossible).
          rec = this._db[k] = {
            status: 'new', notes: '',
            firstSeen: (r._extractedAt && Date.parse(r._extractedAt)) || now,
            lastSeen: now,
            name: r.name || '', phone: r.phone || '', email: r.email || ''
          };
          r.isNew = true;
          newCount++;
        } else {
          rec.lastSeen = now;
          if (r.name) rec.name = r.name;
          if (r.phone) rec.phone = r.phone;
          if (r.email && !rec.email) rec.email = r.email;
          r.isNew = false;
        }
        r.crmStatus = rec.status || 'new';
        r.notes = rec.notes || '';
        r.firstSeen = rec.firstSeen;
      }
      await this.save();
      return { newCount, total: (list || []).length };
    },

    // Attach CRM fields WITHOUT creating records (for re-renders).
    applyTo(list) {
      for (const r of (list || [])) {
        const rec = this._db[G.resultKey(r)];
        if (rec) {
          r.crmStatus = rec.status || 'new';
          r.notes = rec.notes || '';
          r.firstSeen = rec.firstSeen;
          r.isNew = false;
        } else {
          r.crmStatus = r.crmStatus || 'new';
          r.isNew = true;
        }
      }
      return list || [];
    },

    // Forget everything (status/notes are lost; extraction data is not).
    async reset() {
      this._db = {};
      if (this._saveTimer) { clearTimeout(this._saveTimer); this._saveTimer = null; }
      await this.save();
    }
  };

  // flush any pending debounced write if the page goes away right after a
  // status/notes change
  try {
    document.addEventListener('pagehide', () => {
      if (G.crm._saveTimer) {
        clearTimeout(G.crm._saveTimer);
        G.crm._saveTimer = null;
        G.crm.save();
      }
    });
  } catch (e) { /* no document (unit tests) */ }

  console.info('[Map Lasso] crm loaded');
})();
