const STORAGE_KEYS = {
  QUEUE: 'tnt_scraper_queue',
  KNOWN_USERNAMES: 'tnt_known_usernames',
  KNOWN_UPDATED_AT: 'tnt_known_updated_at',
  AUTO_STATE: 'tnt_auto_state',
};

const DEFAULT_AUTO_STATE = {
  isRunning: false,
  isPausedCaptcha: false,
  hasStoppedWithQueue: false,
  listTabId: null,
  activeDetailTabId: null,
  activeImTabId: null,
  currentUsername: null,
  scrapedCountSession: 0,
  skippedCountSession: 0,
  statusMessage: 'Siap menjalankan Auto-Scrape',
};

function getStorage(keys) {
  return new Promise((resolve) => {
    chrome.storage.local.get(keys, (res) => resolve(res || {}));
  });
}

function setStorage(obj) {
  return new Promise((resolve) => {
    chrome.storage.local.set(obj, () => resolve());
  });
}

async function getAutoState() {
  const res = await getStorage([STORAGE_KEYS.AUTO_STATE]);
  return { ...DEFAULT_AUTO_STATE, ...(res[STORAGE_KEYS.AUTO_STATE] || {}) };
}

async function updateAutoState(patch) {
  const prev = await getAutoState();
  const next = { ...prev, ...patch };
  await setStorage({ [STORAGE_KEYS.AUTO_STATE]: next });
  if (next.listTabId) {
    chrome.tabs.sendMessage(next.listTabId, { action: 'STATE_UPDATED', state: next }).catch(() => {});
  }
  return next;
}

/**
 * Mencari tab aplikasi TNT yang sedang terbuka (Production atau Localhost)
 */
function findTntAppTab() {
  return new Promise((resolve) => {
    chrome.tabs.query(
      { url: ['*://campaign.tntkreatif.com/*', 'http://localhost:*/*'] },
      (tabs) => {
        if (tabs && tabs.length > 0) {
          // Prioritaskan tab yang sedang membuka /creator-pool/staging
          const stagingTab = tabs.find((t) => t.url && t.url.includes('/creator-pool/staging'));
          resolve(stagingTab || tabs[0]);
        } else {
          resolve(null);
        }
      }
    );
  });
}

/**
 * Menjalankan script di tab TNT untuk mengambil daftar Buku Catatan (knownUsernames) dari API / DOM Staging
 */
async function syncKnownUsernamesFromTntTab(openStagingIfNeeded = true) {
  let tab = await findTntAppTab();

  if (!tab && openStagingIfNeeded) {
    tab = await new Promise((resolve) => {
      chrome.tabs.create(
        { url: 'https://campaign.tntkreatif.com/creator-pool/staging', active: false },
        (newTab) => {
          const listener = (tabId, info) => {
            if (tabId === newTab.id && info.status === 'complete') {
              chrome.tabs.onUpdated.removeListener(listener);
              setTimeout(() => resolve(newTab), 1200);
            }
          };
          chrome.tabs.onUpdated.addListener(listener);
        }
      );
    });
  }

  if (!tab || !tab.id) {
    return {
      success: false,
      error: 'Tab aplikasi TNT belum terbuka. Buka halaman Staging Creator terlebih dahulu.',
    };
  }

  try {
    const injectionResults = await chrome.scripting.executeScript({
      target: { tabId: tab.id },
      func: async () => {
        try {
          const res = await fetch('/api/creator-staging', { credentials: 'include' });
          if (res.ok) {
            const data = await res.json();
            if (data && Array.isArray(data.usernames)) {
              localStorage.setItem('tnt_known_usernames', JSON.stringify(data.usernames));
              return {
                success: true,
                usernames: data.usernames,
                stagingCount: data.stagingCount || 0,
                poolCount: data.poolCount || 0,
              };
            }
          }
        } catch {
          // Fallback ke DOM atau localStorage jika fetch gagal
        }

        const scriptEl = document.getElementById('tnt-known-usernames-json');
        if (scriptEl && scriptEl.textContent) {
          try {
            const parsed = JSON.parse(scriptEl.textContent);
            if (Array.isArray(parsed.usernames)) {
              return { success: true, usernames: parsed.usernames };
            }
          } catch {}
        }

        const localRaw = localStorage.getItem('tnt_known_usernames');
        if (localRaw) {
          try {
            const arr = JSON.parse(localRaw);
            if (Array.isArray(arr)) {
              return { success: true, usernames: arr };
            }
          } catch {}
        }

        return {
          success: false,
          error: 'Pastikan Anda sudah login di aplikasi TNT (campaign.tntkreatif.com).',
        };
      },
    });

    const result = injectionResults?.[0]?.result;
    if (result && result.success && Array.isArray(result.usernames)) {
      const storage = await getStorage([STORAGE_KEYS.QUEUE]);
      const localQueue = storage[STORAGE_KEYS.QUEUE] || [];
      const queueUsernames = localQueue
        .map((c) => (c?.username ? String(c.username).trim().toLowerCase() : ''))
        .filter(Boolean);

      const merged = Array.from(
        new Set([
          ...result.usernames.map((u) => String(u).trim().toLowerCase()).filter(Boolean),
          ...queueUsernames,
        ])
      );

      const nowIso = new Date().toISOString();
      await setStorage({
        [STORAGE_KEYS.KNOWN_USERNAMES]: merged,
        [STORAGE_KEYS.KNOWN_UPDATED_AT]: nowIso,
      });

      return {
        success: true,
        count: merged.length,
        updatedAt: nowIso,
      };
    }

    return {
      success: false,
      error: result?.error || 'Gagal membaca Buku Catatan dari aplikasi TNT.',
    };
  } catch (err) {
    return {
      success: false,
      error: err?.message || 'Gagal menghubungi tab aplikasi TNT.',
    };
  }
}

/**
 * Mengirim antrean lokal (tnt_scraper_queue) ke halaman Staging Creator (/creator-pool/staging)
 */
async function pushQueueToStaging(customQueue) {
  const storage = await getStorage([STORAGE_KEYS.QUEUE]);
  const queue = Array.isArray(customQueue) ? customQueue : storage[STORAGE_KEYS.QUEUE] || [];

  if (!queue || queue.length === 0) {
    return { success: false, error: 'Antrean lokal kosong.' };
  }

  const targetStagingUrl = 'https://campaign.tntkreatif.com/creator-pool/staging';
  let tab = await findTntAppTab();

  const injectAndSubmit = async (targetTab) => {
    await chrome.tabs.update(targetTab.id, { active: true });
    if (targetTab.windowId) {
      await chrome.windows.update(targetTab.windowId, { focused: true }).catch(() => {});
    }

    await chrome.scripting.executeScript({
      target: { tabId: targetTab.id },
      func: async (batchItems) => {
        // Simpan ke localStorage bridge agar halaman /creator-pool/staging otomatis memproses
        localStorage.setItem('tnt_staging_incoming_batch', JSON.stringify(batchItems));
        if (window.location.pathname.startsWith('/creator-pool/staging')) {
          window.dispatchEvent(new CustomEvent('TNT_PUSH_TO_STAGING'));
        } else {
          window.location.href = '/creator-pool/staging';
        }
      },
      args: [queue],
    });
  };

  if (tab && tab.id) {
    await injectAndSubmit(tab);
  } else {
    await new Promise((resolve) => {
      chrome.tabs.create({ url: targetStagingUrl, active: true }, (newTab) => {
        const listener = (tabId, info) => {
          if (tabId === newTab.id && info.status === 'complete') {
            chrome.tabs.onUpdated.removeListener(listener);
            injectAndSubmit(newTab).then(resolve);
          }
        };
        chrome.tabs.onUpdated.addListener(listener);
      });
    });
  }

  // Simpan salinan cadangan terakhir agar data selalu aman
  await setStorage({
    tnt_last_sent_queue: queue,
    [STORAGE_KEYS.QUEUE]: [],
  });
  await updateAutoState({
    hasStoppedWithQueue: false,
    statusMessage: `🚀 ${queue.length} kreator berhasil dikirim ke Staging Creator!`,
  });

  return { success: true, count: queue.length };
}

/**
 * Mengambil daftar target scraping yang disiapkan dari TNT App (/api/creator-staging/targets)
 */
async function fetchScrapeTargetsFromTntTab(openTabIfNeeded = true) {
  let tab = await findTntAppTab();

  if (!tab && openTabIfNeeded) {
    tab = await new Promise((resolve) => {
      chrome.tabs.create(
        { url: 'https://campaign.tntkreatif.com/creator-pool', active: false },
        (newTab) => {
          const listener = (tabId, info) => {
            if (tabId === newTab.id && info.status === 'complete') {
              chrome.tabs.onUpdated.removeListener(listener);
              setTimeout(() => resolve(newTab), 1200);
            }
          };
          chrome.tabs.onUpdated.addListener(listener);
        }
      );
    });
  }

  if (!tab || !tab.id) {
    return {
      success: false,
      error: 'Tab aplikasi TNT belum terbuka. Buka halaman Creator Pool terlebih dahulu.',
    };
  }

  try {
    const injectionResults = await chrome.scripting.executeScript({
      target: { tabId: tab.id },
      func: async () => {
        try {
          const res = await fetch('/api/creator-staging/targets', { credentials: 'include' });
          if (res.ok) {
            const data = await res.json();
            return {
              success: true,
              targets: data?.targets || [],
              count: data?.count || 0,
            };
          }
          return { success: false, error: `HTTP ${res.status} saat menarik target.` };
        } catch (e) {
          return { success: false, error: e?.message || 'Gagal fetch target.' };
        }
      },
    });

    const result = injectionResults?.[0]?.result;
    if (result && result.success) {
      await setStorage({ tnt_scrape_targets: result.targets });
      return result;
    }
    return {
      success: false,
      error: result?.error || 'Gagal membaca target dari aplikasi TNT.',
    };
  } catch (err) {
    return {
      success: false,
      error: err?.message || 'Gagal menghubungi tab TNT.',
    };
  }
}

/**
 * Mengirim status penyelesaian target ke TNT App
 */
async function updateTargetStatusInTntTab(username, status = 'completed') {
  let tab = await findTntAppTab();
  if (!tab || !tab.id) return { success: false };

  try {
    const injectionResults = await chrome.scripting.executeScript({
      target: { tabId: tab.id },
      func: async (uname, stat) => {
        try {
          const res = await fetch('/api/creator-staging/targets', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            credentials: 'include',
            body: JSON.stringify({ action: 'complete', username: uname, status: stat }),
          });
          return { success: res.ok };
        } catch (e) {
          return { success: false, error: e?.message };
        }
      },
      args: [username, status],
    });
    return injectionResults?.[0]?.result || { success: false };
  } catch {
    return { success: false };
  }
}

/**
 * Mengosongkan seluruh antrean target scraping di storage ekstensi dan database TNT App
 */
async function clearScrapeTargetsInTntTab() {
  await setStorage({
    tnt_scrape_targets: [],
    tnt_active_target: null,
  });

  let tab = await findTntAppTab();
  if (!tab || !tab.id) return { success: true };

  try {
    await chrome.scripting.executeScript({
      target: { tabId: tab.id },
      func: async () => {
        try {
          await fetch('/api/creator-staging/targets', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            credentials: 'include',
            body: JSON.stringify({ action: 'clear' }),
          });
          return { success: true };
        } catch {
          return { success: false };
        }
      },
    });
  } catch (_) {}

  return { success: true };
}

chrome.runtime.onMessage.addListener((request, sender, sendResponse) => {
  (async () => {
    const action = request?.action;

    if (action === 'SYNC_KNOWN_USERNAMES') {
      const res = await syncKnownUsernamesFromTntTab(true);
      sendResponse(res);
      return;
    }

    if (action === 'CLEAR_KNOWN_USERNAMES') {
      await setStorage({
        [STORAGE_KEYS.KNOWN_USERNAMES]: [],
        [STORAGE_KEYS.KNOWN_UPDATED_AT]: null,
      });
      const nextState = await updateAutoState({
        skippedCountSession: 0,
        statusMessage: '🗑️ Buku Catatan berhasil dikosongkan (0 username).',
      });
      sendResponse({ success: true, count: 0, state: nextState });
      return;
    }

    if (action === 'PASSIVE_UPDATE_KNOWN_USERNAMES') {
      const incoming = Array.isArray(request.usernames) ? request.usernames : [];
      const storage = await getStorage([STORAGE_KEYS.QUEUE]);
      const queue = storage[STORAGE_KEYS.QUEUE] || [];
      const merged = Array.from(
        new Set(
          [
            ...incoming.map((u) => String(u).trim().toLowerCase()),
            ...queue.map((c) => String(c?.username || '').trim().toLowerCase()),
          ].filter(Boolean)
        )
      );
      await setStorage({
        [STORAGE_KEYS.KNOWN_USERNAMES]: merged,
        [STORAGE_KEYS.KNOWN_UPDATED_AT]: new Date().toISOString(),
      });
      sendResponse({ success: true, count: merged.length });
      return;
    }

    if (action === 'FETCH_SCRAPE_TARGETS') {
      const res = await fetchScrapeTargetsFromTntTab(false);
      sendResponse(res);
      return;
    }

    if (action === 'CLEAR_SCRAPE_TARGETS') {
      const res = await clearScrapeTargetsInTntTab();
      sendResponse(res);
      return;
    }

    if (action === 'UPDATE_TARGET_STATUS') {
      const res = await updateTargetStatusInTntTab(request.username, request.status || 'completed');
      sendResponse(res);
      return;
    }

    if (action === 'SET_ACTIVE_TARGET') {
      await setStorage({ tnt_active_target: request.target || null });
      sendResponse({ success: true });
      return;
    }

    if (action === 'GET_FULL_STATUS') {
      const storage = await getStorage([
        STORAGE_KEYS.AUTO_STATE,
        STORAGE_KEYS.QUEUE,
        STORAGE_KEYS.KNOWN_USERNAMES,
        STORAGE_KEYS.KNOWN_UPDATED_AT,
        'tnt_scrape_targets',
        'tnt_active_target',
      ]);
      sendResponse({
        state: { ...DEFAULT_AUTO_STATE, ...(storage[STORAGE_KEYS.AUTO_STATE] || {}) },
        queue: storage[STORAGE_KEYS.QUEUE] || [],
        knownCount: (storage[STORAGE_KEYS.KNOWN_USERNAMES] || []).length,
        knownUsernames: storage[STORAGE_KEYS.KNOWN_USERNAMES] || [],
        knownUpdatedAt: storage[STORAGE_KEYS.KNOWN_UPDATED_AT] || null,
        scrapeTargets: storage.tnt_scrape_targets || [],
        activeTarget: storage.tnt_active_target || null,
      });
      return;
    }

    if (action === 'START_AUTO_SCRAPE') {
      const listTabId = sender?.tab?.id || request.tabId || null;

      const newState = await updateAutoState({
        isRunning: true,
        isPausedCaptcha: false,
        hasStoppedWithQueue: false,
        listTabId,
        activeDetailTabId: null,
        currentUsername: null,
        scrapedCountSession: 0,
        skippedCountSession: 0,
        statusMessage: '▶️ Auto-Scrape berjalan... Memindai daftar kreator',
      });
      sendResponse({ success: true, state: newState });
      return;
    }

    if (action === 'STOP_AUTO_SCRAPE') {
      clearDetailWatchdog();
      const storage = await getStorage([STORAGE_KEYS.QUEUE]);
      const queueLen = (storage[STORAGE_KEYS.QUEUE] || []).length;
      const newState = await updateAutoState({
        isRunning: false,
        isPausedCaptcha: false,
        hasStoppedWithQueue: queueLen > 0,
        activeDetailTabId: null,
        currentUsername: null,
        statusMessage:
          queueLen > 0
            ? `⏹️ Scraping dihentikan. ${queueLen} kreator siap ditambahkan ke Staging.`
            : '⏹️ Scraping dihentikan.',
      });
      sendResponse({ success: true, state: newState, queueCount: queueLen });
      return;
    }

    if (action === 'RECORD_SKIPPED_DUPLICATE') {
      const prev = await getAutoState();
      const nextCount = (prev.skippedCountSession || 0) + (Number(request.count) || 1);
      const nextState = await updateAutoState({
        skippedCountSession: nextCount,
        statusMessage: `⏭️ Skip @${request.username || 'kreator'} (sudah ada di Buku Catatan)`,
      });
      sendResponse({ success: true, state: nextState });
      return;
    }

    if (action === 'CARD_CLICKED_WAITING_DETAIL') {
      const username = request.username || '';
      const nextState = await updateAutoState({
        currentUsername: username,
        statusMessage: `⏳ Membuka tab detail @${username}...`,
      });
      sendResponse({ success: true, state: nextState });
      return;
    }

    if (action === 'DETAIL_TAB_CAPTCHA_DETECTED') {
      applyLowRamRule(false).catch(() => {});
      const detailTabId = sender?.tab?.id || null;
      if (detailTabId) {
        chrome.tabs.update(detailTabId, { active: true }).catch(() => {});
      }
      const nextState = await updateAutoState({
        isPausedCaptcha: true,
        activeDetailTabId: detailTabId,
        statusMessage: '⏸️ CAPTCHA TERDETEKSI! Selesaikan puzzle di tab detail untuk lanjut otomatis.',
      });
      sendResponse({ success: true, state: nextState });
      return;
    }

    if (action === 'DETAIL_TAB_CAPTCHA_RESOLVED') {
      chrome.storage.local.get([LOW_RAM_STORAGE_KEY], (r) => {
        if (r?.[LOW_RAM_STORAGE_KEY]) applyLowRamRule(true).catch(() => {});
      });
      const nextState = await updateAutoState({
        isPausedCaptcha: false,
        statusMessage: '✅ Captcha selesai! Melanjutkan ekstraksi profil kreator...',
      });
      sendResponse({ success: true, state: nextState });
      return;
    }

    if (action === 'SET_LOW_RAM_MODE') {
      const enabled = Boolean(request.enabled);
      await new Promise((resolve) =>
        chrome.storage.local.set({ [LOW_RAM_STORAGE_KEY]: enabled }, resolve)
      );
      await applyLowRamRule(enabled);
      sendResponse({ success: true, enabled });
      return;
    }

    if (action === 'DETAIL_TAB_OPENED_IM') {
      clearDetailWatchdog();
      const detailTabId = sender?.tab?.id || null;
      await updateAutoState({
        activeDetailTabId: null,
        statusMessage: `💬 Membuka IM Chat room @${request.username}...`,
      });
      // Tutup tab detail sekarang karena IM tab baru sudah dibuka oleh TikTok!
      if (detailTabId) {
        chrome.tabs.remove(detailTabId).catch(() => {});
      }
      sendResponse({ success: true });
      return;
    }

    if (action === 'IM_TAB_ACTIVE') {
      const imTabId = sender?.tab?.id || null;
      await updateAutoState({
        activeImTabId: imTabId,
        statusMessage: `🔍 Membuka Contact Info @${request.username}...`,
      });
      sendResponse({ success: true });
      return;
    }

    if (action === 'TRIGGER_MAIN_WORLD_CLICK') {
      const tabId = sender?.tab?.id;
      if (tabId) {
        try {
          await chrome.scripting.executeScript({
            target: { tabId },
            world: 'MAIN',
            func: () => {
              const btn =
                document.querySelector('button[data-e2e="efbe2e11-4d42-b98a"]') ||
                document.querySelector('#workbench-container button');
              if (!btn) return false;

              // 1. Panggil langsung React onClick handler di Main World
              const reactPropsKey = Object.keys(btn).find(
                (k) => k.startsWith('__reactProps') || k.startsWith('__reactEventHandlers')
              );
              if (reactPropsKey && btn[reactPropsKey]?.onClick) {
                btn[reactPropsKey].onClick({ stopPropagation: () => {}, preventDefault: () => {} });
              }

              // 2. Dispatch sequence Pointer & Mouse lengkap di Main World
              const rect = btn.getBoundingClientRect();
              const opts = {
                bubbles: true,
                cancelable: true,
                composed: true,
                view: window,
                clientX: rect.left + 15,
                clientY: rect.top + 15,
                button: 0,
                buttons: 1,
              };
              btn.dispatchEvent(new PointerEvent('pointerdown', opts));
              btn.dispatchEvent(new MouseEvent('mousedown', opts));
              btn.dispatchEvent(new PointerEvent('pointerup', { ...opts, buttons: 0 }));
              btn.dispatchEvent(new MouseEvent('mouseup', { ...opts, buttons: 0 }));
              btn.dispatchEvent(new MouseEvent('click', { ...opts, buttons: 0 }));
              if (typeof btn.click === 'function') btn.click();
              return true;
            },
          });
        } catch (err) {
          console.error('Failed to trigger main world click:', err);
        }
      }
      sendResponse({ success: true });
      return;
    }

    if (action === 'SCRAPE_DETAIL_SUCCESS') {
      clearDetailWatchdog();
      const creator = request.payload;
      const detailTabId = sender?.tab?.id || null;

      if (!creator || !creator.username) {
        sendResponse({ success: false, error: 'Username kreator kosong.' });
        return;
      }

      const cleanUser = String(creator.username).trim().toLowerCase().replace(/^@/, '');
      creator.username = cleanUser;

      const storage = await getStorage([
        STORAGE_KEYS.QUEUE,
        STORAGE_KEYS.KNOWN_USERNAMES,
        STORAGE_KEYS.AUTO_STATE,
        'tnt_active_target',
      ]);

      const activeTarget = storage.tnt_active_target;
      if (activeTarget && typeof activeTarget === 'object') {
        if (activeTarget.campaign_name) creator.campaign_name = activeTarget.campaign_name;
        if (activeTarget.campaign_id) creator.campaign_id = activeTarget.campaign_id;
        if (!Array.isArray(creator.campaign_tags)) creator.campaign_tags = [];
        if (activeTarget.campaign_name && !creator.campaign_tags.includes(activeTarget.campaign_name)) {
          creator.campaign_tags.push(activeTarget.campaign_name);
        }
      }

      const queue = storage[STORAGE_KEYS.QUEUE] || [];
      const filteredQueue = queue.filter(
        (item) => String(item?.username || '').toLowerCase() !== cleanUser
      );
      filteredQueue.push(creator);

      const known = storage[STORAGE_KEYS.KNOWN_USERNAMES] || [];
      if (!known.includes(cleanUser)) {
        known.push(cleanUser);
      }

      await setStorage({
        [STORAGE_KEYS.QUEUE]: filteredQueue,
        [STORAGE_KEYS.KNOWN_USERNAMES]: known,
      });

      const prevState = { ...DEFAULT_AUTO_STATE, ...(storage[STORAGE_KEYS.AUTO_STATE] || {}) };
      const newScrapedCount = (prevState.scrapedCountSession || 0) + 1;

      const nextState = await updateAutoState({
        isPausedCaptcha: false,
        activeDetailTabId: null,
        activeImTabId: null,
        currentUsername: null,
        scrapedCountSession: newScrapedCount,
        statusMessage: `✅ Berhasil scrape @${cleanUser} (Total antrean: ${filteredQueue.length})`,
      });

      // Jika sedang dalam mode Auto-Scrape (atau diminta tutup tab), langsung tutup tab detail & lanjutkan tab Find Creators!
      if ((prevState.isRunning || request.closeTab) && detailTabId) {
        chrome.tabs.remove(detailTabId).catch(() => {});
      }

      if (prevState.isRunning && prevState.listTabId) {
        chrome.tabs.update(prevState.listTabId, { active: true }).catch(() => {});
        chrome.tabs
          .sendMessage(prevState.listTabId, {
            action: 'CONTINUE_NEXT_CARD',
            lastScrapedUsername: cleanUser,
            queueCount: filteredQueue.length,
          })
          .catch(() => {});
      }

      sendResponse({
        success: true,
        queueCount: filteredQueue.length,
        knownCount: known.length,
        state: nextState,
      });
      return;
    }

    if (action === 'APPEND_DEBUG_LOG') {
      const line = String(request.line || '').trim();
      if (line) {
        const storage = await getStorage(['tnt_debug_logs']);
        const logs = Array.isArray(storage.tnt_debug_logs) ? storage.tnt_debug_logs : [];
        logs.push(line);
        const trimmed = logs.length > 200 ? logs.slice(logs.length - 200) : logs;
        await setStorage({ tnt_debug_logs: trimmed });
      }
      sendResponse({ success: true });
      return;
    }

    if (action === 'CLEAR_DEBUG_LOGS') {
      await setStorage({ tnt_debug_logs: [] });
      sendResponse({ success: true });
      return;
    }

    if (action === 'PUSH_TO_STAGING' || action === 'IMPORT_ALL') {
      const res = await pushQueueToStaging(request.payload);
      sendResponse(res);
      return;
    }

    sendResponse({ success: false, error: 'Action tidak dikenali.' });
  })();

  return true;
});

// Watchdog Anti-Crash OOM (Out of Memory) untuk tab detail
let detailTabCrashWatchdog = null;

function resetDetailWatchdog(tabId) {
  if (detailTabCrashWatchdog) clearTimeout(detailTabCrashWatchdog);
  detailTabCrashWatchdog = setTimeout(async () => {
    const state = await getAutoState();
    if (state.isRunning && (state.activeDetailTabId || tabId)) {
      const deadTabId = state.activeDetailTabId || tabId;
      console.warn(`[TNT Scraper] Tab detail ${deadTabId} tidak merespons (kemungkinan OOM Crash). Menutup otomatis...`);
      if (deadTabId) {
        chrome.tabs.remove(deadTabId).catch(() => {});
      }
      await updateAutoState({
        activeDetailTabId: null,
        activeImTabId: null,
        currentUsername: null,
        statusMessage: `⚠️ Tab detail kreator crash/timeout (OOM). Menutup tab otomatis & lanjut antrean...`,
      });
      if (state.listTabId) {
        chrome.tabs.sendMessage(state.listTabId, { action: 'CONTINUE_NEXT_CARD' }).catch(() => {});
      }
    }
  }, 22000);
}

function clearDetailWatchdog() {
  if (detailTabCrashWatchdog) {
    clearTimeout(detailTabCrashWatchdog);
    detailTabCrashWatchdog = null;
  }
}

// Jika tab IM ditutup, atau jika tab detail ditutup tanpa membuka IM, langsung bebaskan Find Creators!
chrome.tabs.onRemoved.addListener(async (tabId) => {
  clearDetailWatchdog();
  const state = await getAutoState();
  if (state.isRunning) {
    const isImTabClosed = Boolean(state.activeImTabId && state.activeImTabId === tabId);
    const isDetailTabClosedWithoutIm = Boolean(!state.activeImTabId && state.activeDetailTabId === tabId);

    if (isImTabClosed || isDetailTabClosedWithoutIm) {
      await updateAutoState({
        activeDetailTabId: null,
        activeImTabId: null,
        currentUsername: null,
        isPausedCaptcha: false,
        statusMessage: 'Melanjutkan antrean kreator berikutnya...',
      });
      if (state.listTabId) {
        chrome.tabs.sendMessage(state.listTabId, { action: 'CONTINUE_NEXT_CARD' }).catch(() => {});
      }
    }
  }
});

// Deteksi saat tab baru terbuka dari klik kartu Find Creators
chrome.tabs.onCreated.addListener(async (tab) => {
  const state = await getAutoState();
  if (state.isRunning && !state.activeDetailTabId && tab.id !== state.listTabId) {
    await updateAutoState({ activeDetailTabId: tab.id });
    resetDetailWatchdog(tab.id);
  }
});

const LOW_RAM_RULE_ID = 9001;
const LOW_RAM_STORAGE_KEY = 'tnt_opt_low_ram';

async function applyLowRamRule(enabled) {
  if (!chrome.declarativeNetRequest?.updateDynamicRules) return;
  try {
    if (!enabled) {
      await chrome.declarativeNetRequest.updateDynamicRules({
        removeRuleIds: [LOW_RAM_RULE_ID],
      });
      return;
    }
    await chrome.declarativeNetRequest.updateDynamicRules({
      removeRuleIds: [LOW_RAM_RULE_ID],
      addRules: [
        {
          id: LOW_RAM_RULE_ID,
          priority: 1,
          action: { type: 'block' },
          condition: {
            resourceTypes: ['image', 'media'],
            initiatorDomains: [
              'affiliate-id.tokopedia.com',
              'affiliate.tiktok.com',
              'affiliate.tiktokshop.com',
              'partner.tiktokshop.com',
              'seller-id.tokopedia.com',
              'seller-id.tiktok.com',
              'seller.tiktok.com',
            ],
            excludedRequestDomains: [
              'captcha-sg.tiktokv.com',
              'captcha.tiktokv.com',
              'verification-va.tiktokv.com',
              'verify.snssdk.com',
            ],
          },
        },
      ],
    });
  } catch (err) {
    console.warn('[TNT] applyLowRamRule error:', err);
  }
}

// Saat ekstensi di-install / di-reload di chrome://extensions, otomatis re-inject content.js
// ke semua tab TikTok Partner Center yang sedang terbuka agar tidak terjadi "Extension context invalidated"
chrome.runtime.onInstalled.addListener(() => {
  chrome.storage.local.get([LOW_RAM_STORAGE_KEY], (r) => {
    applyLowRamRule(Boolean(r?.[LOW_RAM_STORAGE_KEY])).catch(() => {});
  });
  chrome.tabs.query(
    {
      url: [
        '*://partner.tiktokshop.com/*',
        '*://affiliate.tiktok.com/*',
        '*://affiliate.tiktokshop.com/*',
        '*://affiliate-id.tokopedia.com/*',
        '*://seller-id.tokopedia.com/*',
        '*://seller-id.tiktok.com/*',
        '*://seller.tiktok.com/*',
      ],
    },
    (tabs) => {
    for (const tab of tabs || []) {
      if (tab.id) {
        chrome.scripting
          .executeScript({
            target: { tabId: tab.id },
            files: ['content.js'],
          })
          .catch(() => {});
      }
    }
  });
});
