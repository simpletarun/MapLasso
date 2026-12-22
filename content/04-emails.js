/* =========================================================================
 * Map Lasso — content/04-emails.js
 * Email finder. After an extraction, every lead that has a website gets its
 * site quietly fetched BY THE BACKGROUND SERVICE WORKER (bypasses CORS,
 * nothing opens on screen). The website + one contact page are scanned for
 * e-mail addresses and social links, which are merged into the results and
 * become CSV columns. Social-only "websites" (facebook pages) are never
 * fetched — they hold no emails.
 *
 * v2.1:
 *  - targets() is now PURE (a render-time getter must not write state; the
 *    "social page" email-status is computed in buildRows instead)
 *  - keepalive pings every 20 s so MV3 cannot idle-terminate the service
 *    worker mid-crawl and miscount sites as unreachable
 *  - a service-worker death (message port closed) is retried once instead
 *    of being recorded as "error"
 *  - total crawl time budget (default 15 min) so one crawl cannot hang
 *    the panel forever
 *  - optional permission: if website access was not granted yet, the crawl
 *    stops and the panel shows a one-click "Allow website access" button
 * ========================================================================= */
(function () {
  'use strict';
  if (!window.GML || window.__GML_EMAILS_LOADED) return;
  window.__GML_EMAILS_LOADED = true;

  const G = window.GML;
  const U = G.u;

  G.emails = {
    running: false,

    _send(msg) {
      return new Promise((resolve) => {
        try {
          chrome.runtime.sendMessage(msg, (resp) => {
            if (chrome.runtime.lastError) {
              resolve({ ok: false, error: chrome.runtime.lastError.message });
            } else {
              resolve(resp || { ok: false, error: 'no response from background' });
            }
          });
        } catch (e) {
          resolve({ ok: false, error: 'background service not available' });
        }
      });
    },

    // Websites still worth scanning (has website, no email yet). PURE — no
    // state changes here; call sites render freely.
    targets(list) {
      const all = list || (G.main ? G.main.resultsList() : []);
      return all.filter((r) =>
        r.website && !r.email && !(G.x && G.x.isSocialPageUrl(r.website)));
    },

    // Grant the optional all-site permission from the panel button (the
    // click's user activation propagates to the worker over messaging).
    async requestAccess() {
      const resp = await this._send({ type: 'gml-request-permission' });
      return !!(resp && resp.ok && resp.granted);
    },

    async run(list) {
      if (this.running) { G.ui.log('Email finder already running.', 'warn'); return; }
      const targets = this.targets(list);
      if (!targets.length) {
        G.ui.log('Email finder: nothing to scan (no websites without emails).', 'dim');
        return;
      }
      this.running = true;
      G.state.abortEmails = false;
      // a stopped extraction leaves G.state.abort=true forever; without this
      // reset the standalone “Find emails” button aborted on its first target
      if (!G.state.running) G.state.abort = false;
      const ownsLatch = !G.state.running;  // never unlock a live extraction
      if (ownsLatch) {
        G.ui.setRunning(true);
        // v2.4.4: the crawl can outlast a hidden tab too — same audible-tab
        // protection as the extraction (nested users are counted; a live
        // extraction already keeps the tab audible)
        G.keepAlive && G.keepAlive.start();
      }
      let found = 0, socialLinks = 0, failed = 0;
      const t0 = Date.now();
      const budgetMs = (G.cfg && G.cfg.EMAIL_TOTAL_BUDGET_MS) || 15 * 60 * 1000;
      let stoppedWhy = null;   // 'permission' | 'budget' | 'aborted' | null
      // keepalive: the round-trip itself resets the SW idle timer, so a
      // crawl cannot be terminated between two site fetches.
      // v2.5.0: the pings ride the WORKER-BACKED sleep — a page setInterval
      // is throttled to one firing per minute in a hidden tab, which let the
      // MV3 service worker idle-terminate between pings (every site then
      // paid a SW restart + retry). U.sleep is not visibility-throttled.
      let kaStop = false;
      (async () => {
        // v2.6.1: PING FIRST, then sleep. The old loop slept 20 s before the
        // first ping, so the SW idle clock ran unattended for the first 20 s
        // of every crawl (a cold service worker could be terminated right in
        // that window, before the first site fetch even answered).
        // kaStop is checked after every sleep and before every send, so the
        // loop can no longer outlive the crawl by up to one interval — the
        // worst case after a stop is the in-flight sleep resolving, seeing
        // kaStop and exiting without another ping.
        while (!kaStop) {
          this._send({ type: 'gml-keepalive' });
          await U.sleep(20000);
        }
      })();
      G.ui.log('Email finder: scanning ' + targets.length + ' website(s) — runs in the background, nothing opens on screen.');
      try {
        for (let i = 0; i < targets.length; i++) {
          if (G.state.abortEmails || G.state.abort) { stoppedWhy = 'aborted'; break; }
          if (Date.now() - t0 > budgetMs) {
            stoppedWhy = 'budget';
            G.ui.log('Email finder stopped at the ' + Math.round(budgetMs / 60000) +
              '-minute safety budget — click “Find emails” again to continue the rest.', 'warn');
            break;
          }
          const r = targets[i];
          // v2.5.1: the progress bar belongs to whoever owns the run latch —
          // an extraction in progress keeps its own progress/label; the crawl
          // used to overwrite it (and its final "Emails complete") on top of
          // a live extraction. Email progress stays visible in the log and
          // in the results rows either way.
          if (ownsLatch) {
            G.ui.setProgress((i / targets.length) * 100,
              'Emails ' + (i + 1) + '/' + targets.length + ' · ' + String(r.name || '').slice(0, 34));
          }
          let resp = await this._send({ type: 'gml-find-email', url: r.website });
          if (resp && resp.needPermission) { stoppedWhy = 'permission'; break; }
          if (!resp || !resp.ok) {
            // a terminated service worker surfaces as "message port closed" —
            // the SW restarts on the next message, so retry once before
            // declaring the site unreachable
            if (!resp || /message port|service worker|extension context/i.test(String(resp.error || ''))) {
              await U.sleep(900);
              resp = await this._send({ type: 'gml-find-email', url: r.website });
              if (resp && resp.needPermission) { stoppedWhy = 'permission'; break; }
            }
          }
          if (resp && resp.ok) {
            if (resp.email) {
              r.email = resp.email;
              r.emailStatus = 'found';
              found++;
              if (r.emails == null) r.emails = [];
            } else {
              r.emailStatus = 'not found';
            }
            if (resp.emails && resp.emails.length) r.emails = resp.emails.slice(0, 8);
            if (resp.socials) {
              for (const k of ['facebook', 'instagram', 'linkedin', 'twitter', 'youtube']) {
                if (resp.socials[k] && !r[k]) { r[k] = resp.socials[k]; socialLinks++; }
              }
            }
            r._emailAt = U.nowISO();
            // keep the CRM record's email fresh
            if (G.crm && G.crm._loaded) {
              const rec = G.crm.get(G.resultKey(r));
              if (rec && r.email && !rec.email) { rec.email = r.email; G.crm.saveSoon(); }
            }
            if (G.main && G.main.saveIncremental) G.main.saveIncremental();
            if (i % 5 === 4 || i === targets.length - 1) {
              // v2.6.2 (audit #9): guarded like every other G.main use in this
              // module — a partial/test injection without the orchestrator
              // must not crash the crawl at its periodic refresh
              if (G.main && G.main.resultsList) G.ui.showResults(G.main.resultsList());
            }
          } else {
            r.emailStatus = 'error';
            failed++;
            if (failed === 1 && resp && resp.error) {
              G.ui.log('Email finder problem: ' + resp.error, 'warn');
            }
          }
          // v2.6.3 (audit): the heartbeat used to ride the SUCCESS branch every
          // 5th site — unreachable/slow sites (up to MAX_PAGES_PER_SITE ×
          // PAGE_TIMEOUT_MS ≈ 36 s each) skipped it entirely, so the gap
          // between heartbeats could exceed the popup's 45 s freshness window
          // and the popup advertised the RUNNING crawl as "ready". Send a
          // heartbeat after EVERY site attempt, whatever the outcome: the
          // worst gap is now one site's fetch time, and the background also
          // touches the heartbeat after every page fetch (see background.js).
          if (G.main && G.main.sendHeartbeat) {
            G.main.sendHeartbeat('Emails ' + (i + 1) + '/' + targets.length);
          }
          await U.sleep(280 + Math.floor(Math.random() * 340));
        }
        if (stoppedWhy === 'permission') {
          G.ui.log('Email finder needs one-time “website access” permission to read business sites — nothing is sent anywhere. Click “Allow website access” below to enable it.', 'warn');
          if (G.ui.showPermBanner) G.ui.showPermBanner('emails');
        } else {
          // v2.6.2/#9 guarded the periodic refresh; v2.6.3 (audit) also guards
          // the FINAL refresh the same way — a partial/test injection with a
          // G.main lacking resultsList used to throw at the crawl's end
          if (G.main && G.main.resultsList) G.ui.showResults(G.main.resultsList());
          G.ui.log('Email finder done — ' + found + ' email(s), ' + socialLinks +
            ' social link(s)' + (failed ? ', ' + failed + ' unreachable site(s)' : '') +
            (stoppedWhy === 'aborted' ? ' — stopped early.' : '') + '.', 'ok');
        }
        // v2.5.0: an early stop no longer reports "Emails complete"
        // v2.5.1: the final progress line is gated on the latch as well —
        // never painted over a running extraction's own progress
        if (ownsLatch) {
          G.ui.setProgress(100,
            stoppedWhy === 'permission' ? 'Emails paused — permission needed'
              : stoppedWhy === 'budget' ? 'Emails paused — time budget reached'
                : stoppedWhy === 'aborted' ? 'Emails stopped early'
                  : 'Emails complete');
        }
        if (G.main && G.main.saveIncremental) G.main.saveIncremental();
      } finally {
        kaStop = true;
        this.running = false;
        // only release a latch this crawl took; a still-running extraction
        // owns the button/progress state. v2.6.3: this MUST happen before
        // the final heartbeat below — the v2.6.1 comment promised an honest
        // idle, but the latch was still held then (G.state.running true), so
        // the crawl's last heartbeat advertised "running" for up to the
        // popup's 45 s freshness window after the crawl had already ended.
        if (ownsLatch) {
          G.ui.setRunning(false);
          G.keepAlive && G.keepAlive.stop();
        }
        // v2.6.1: one FINAL heartbeat after the crawl ends. With the crawl's
        // heartbeat state now reporting "running" (see sendHeartbeat), the
        // popup must also be told when the crawl is OVER — otherwise it
        // could keep advertising the just-finished crawl for up to its
        // 45 s freshness window. this.running is false AND the latch (if
        // this crawl owned it) is released, so this heartbeat honestly
        // reports idle.
        if (G.main && G.main.sendHeartbeat) {
          G.main.sendHeartbeat(stoppedWhy === 'permission'
            ? 'Emails paused — permission needed'
            : stoppedWhy === 'budget' ? 'Emails paused — budget reached'
              : stoppedWhy === 'aborted' ? 'Emails stopped'
                : 'Emails done');
        }
      }
    }

    // v2.5.1: stop() removed as dead code — nothing ever called it; both
    // stop paths (the panel's Stop button and a fresh run) reset
    // G.state.abortEmails directly.
  };

  console.info('[Map Lasso] emails loaded');
})();
