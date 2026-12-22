/* Map Lasso — popup.js
 * Ensures the content script is injected into the active tab (even if the
 * tab was opened before the extension was installed), then toggles the panel.
 */
(function () {
  'use strict';
  const statusEl = document.getElementById('status');
  const openBtn = document.getElementById('open-panel');

  // single source of truth: the manifest version
  try {
    const ver = chrome.runtime.getManifest().version;
    document.getElementById('ver-line').textContent =
      'Google Maps lead extractor · v' + ver;
  } catch (e) { /* ignore */ }

  const MAPS_RX = /^https:\/\/(www\.)?(google\.[a-z.]+\/maps|maps\.google\.[a-z.]+)/i;
  const CONTENT_FILES = [
    'content/00-shared.js', 'content/01-core.js', 'content/02-ui.js',
    'content/03-crm.js', 'content/04-emails.js', 'content/05-main.js'
  ];

  function setStatus(cls, text) {
    statusEl.className = cls;
    statusEl.textContent = text;
  }

  function pingTab(tabId) {
    return new Promise((resolve) => {
      try {
        chrome.tabs.sendMessage(tabId, { type: 'gml-status' }, (resp) => {
          if (chrome.runtime.lastError) resolve(null);
          else resolve(resp || null);
        });
      } catch (e) { resolve(null); }
    });
  }

  async function ensureInjected(tabId) {
    // Ask the tab first; if no content script answers, inject it.
    const ping = await pingTab(tabId);
    if (ping && ping.ok) return ping;
    await chrome.scripting.executeScript({
      target: { tabId },
      files: CONTENT_FILES
    });
    // v2.6.0: the injected bundle registers its message listener only once it
    // evaluates (and the tab may still be busy) — a single 350 ms tick missed
    // fresh tabs, so the first "Open panel" click could do nothing. Poll like
    // the background shortcut does (12 × 150 ms ≈ 2 s budget).
    for (let i = 0; i < 12; i++) {
      await new Promise((r) => setTimeout(r, 150));
      const resp = await pingTab(tabId);
      if (resp && resp.ok) return resp;
    }
    return null;
  }

  openBtn.addEventListener('click', async () => {
    openBtn.disabled = true;
    setStatus('wait', 'Opening Map Lasso…');
    try {
      const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
      if (!tab || !MAPS_RX.test(tab.url || '')) {
        setStatus('bad', 'This tab is not a Google Maps page. Open Google Maps first, then click again.');
        openBtn.disabled = false;
        return;
      }
      const resp = await ensureInjected(tab.id);
      if (!resp || !resp.ok) {
        setStatus('bad', 'Could not load into this tab — refresh the Google Maps tab once and try again.');
        openBtn.disabled = false;
        return;
      }
      await chrome.tabs.sendMessage(tab.id, { type: 'gml-open-panel' }, () => {
        void chrome.runtime.lastError; // tab closed etc.
      });
      window.close();
    } catch (e) {
      setStatus('bad', 'Error: ' + (e && e.message ? e.message : e));
      openBtn.disabled = false;
    }
  });

  // v2.4.4: an extraction keeps RUNNING in the background after the user
  // switches tabs. The service worker stores the run's heartbeat, so the
  // popup can show real progress even when the ACTIVE tab is NOT Google
  // Maps (where the popup can no longer reach the hidden Maps tab).
  async function heartbeatInfo() {
    return new Promise((resolve) => {
      try {
        chrome.runtime.sendMessage({ type: 'gml-get-heartbeat' }, (resp) => {
          if (chrome.runtime.lastError) resolve(null);
          else resolve((resp && resp.heartbeat) || null);
        });
      } catch (e) { resolve(null); }
    });
  }

  (async () => {
    const hb = await heartbeatInfo();
    // fresh = the run pinged within the last 45 s (heartbeat cadence is a
    // few seconds during a run)
    const running = !!(hb && hb.state === 'running' &&
      (Date.now() - (hb.at || 0)) < 45000);
    try {
      const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
      if (!tab) { setStatus('bad', 'No active tab.'); return; }
      if (!MAPS_RX.test(tab.url || '')) {
        setStatus(running ? 'ok' : 'bad', running
          ? 'Extraction still RUNNING in the background — ' + (hb.kept || 0) +
            ' lead(s) kept so far. It continues without you watching; come back to the Google Maps tab any time.'
          : 'Not a Google Maps tab. Open https://www.google.com/maps and click the extension again.');
        return;
      }
      setStatus('ok', running
        ? 'Google Maps tab — extraction still RUNNING in the background (' +
          (hb.kept || 0) + ' lead(s) kept). Switching tabs does not stop it.'
        : 'Google Maps tab detected — ready.');
      openBtn.disabled = false;
    } catch (e) {
      setStatus('bad', 'Error: ' + (e && e.message ? e.message : e));
    }
  })();
})();
