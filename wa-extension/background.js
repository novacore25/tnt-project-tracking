const STORAGE_KEYS = {
  BASE_URL: 'tnt_wa_base_url',
  PIC_TOKEN: 'tnt_wa_pic_token',
  CACHED_USER: 'tnt_wa_cached_user',
  WA_ACCOUNT_LABEL: 'tnt_wa_account_label',
  QUEUE: 'tnt_wa_queue',
  QUEUE_INDEX: 'tnt_wa_queue_index',
  VT_CART: 'tnt_wa_vt_cart',
  CAMPAIGNS: 'tnt_wa_campaigns',
  BLAST_TEMPLATES: 'tnt_wa_blast_templates',
  INPAGE_ENABLED: 'tnt_wa_inpage_enabled',
  ACTIVE_PAIRING_CODE: 'tnt_wa_active_pairing_code',
  SKIP_SESSION_AUTH: 'tnt_wa_skip_session_auth',
};

const DEFAULT_BASE_URL = 'https://campaign.tntkreatif.com';

// Cache auto-backup chat di background (berjalan otomatis meski Side Panel ditutup)
const syncedMsgIdsByPhone = new Map(); // phone -> Set<waMessageId>
const unknownPhoneSkipUntil = new Map(); // phone -> epoch ms (skip 3 menit jika belum ada di DB TNT)
const backupInFlightPhones = new Set();

function markPhonePotentiallyRegistered(phone) {
  if (!phone) return;
  unknownPhoneSkipUntil.delete(String(phone));
}

async function runBackgroundAutoBackup(snapshot) {
  if (!snapshot?.hasOpenChat || snapshot.isGroupChat || snapshot.isSelfChat) return;
  const phone = String(snapshot.detectedPhone || '').trim();
  const messages = Array.isArray(snapshot.messages) ? snapshot.messages : [];
  if (!phone || messages.length === 0) return;
  if (backupInFlightPhones.has(phone)) return;

  const cfg = await getConfig();
  if (!cfg.picToken && cfg.skipSessionAuth) return;

  const skipUntil = unknownPhoneSkipUntil.get(phone) || 0;
  if (Date.now() < skipUntil) {
    chrome.runtime
      .sendMessage({
        type: 'WA_AUTO_BACKUP_STATUS',
        phone,
        status: 'skipped_unknown',
      })
      .catch(() => {});
    return;
  }

  let sentSet = syncedMsgIdsByPhone.get(phone);
  if (!sentSet) {
    sentSet = new Set();
    syncedMsgIdsByPhone.set(phone, sentSet);
  }

  const unsentMessages = messages.filter((m) => m?.waMessageId && !sentSet.has(m.waMessageId));
  if (unsentMessages.length === 0) {
    chrome.runtime
      .sendMessage({
        type: 'WA_AUTO_BACKUP_STATUS',
        phone,
        status: 'up_to_date',
      })
      .catch(() => {});
    return;
  }

  backupInFlightPhones.add(phone);
  try {
    const data = await apiFetch('/api/wa-extension/messages', {
      method: 'POST',
      body: JSON.stringify({
        phone,
        waAccount: cfg.waAccountLabel || 'WA Web',
        messages: unsentMessages,
        onlyRegistered: true,
      }),
    });

    if (data?.skipped && data?.reason === 'not_in_tnt_db') {
      unknownPhoneSkipUntil.set(phone, Date.now() + 3 * 60 * 1000);
      chrome.runtime
        .sendMessage({
          type: 'WA_AUTO_BACKUP_STATUS',
          phone,
          status: 'skipped_unknown',
        })
        .catch(() => {});
      return;
    }

    for (const m of unsentMessages) {
      if (m?.waMessageId) sentSet.add(m.waMessageId);
    }
    // Jaga agar Set tidak membengkak tanpa batas
    if (sentSet.size > 600) {
      const keep = Array.from(sentSet).slice(-400);
      syncedMsgIdsByPhone.set(phone, new Set(keep));
    }

    if (data?.context) {
      sendToWhatsAppTab({
        type: 'UPDATE_INPAGE_CONTEXT',
        context: data.context,
        baseUrl: cfg.baseUrl,
      }).catch(() => {});
    }

    chrome.runtime
      .sendMessage({
        type: 'WA_AUTO_BACKUP_STATUS',
        phone,
        status: 'synced',
        inserted: Number(data?.inserted || 0),
        totalInBatch: unsentMessages.length,
        context: data?.context || null,
      })
      .catch(() => {});
  } catch {
    // Abaikan error sementara (mis. belum login / offline), akan dicoba lagi saat chat dibuka ulang
  } finally {
    backupInFlightPhones.delete(phone);
  }
}

// Buka Side Panel otomatis saat ikon ekstensi diklik
if (chrome.sidePanel && chrome.sidePanel.setPanelBehavior) {
  chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true }).catch(() => {});
}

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

async function getConfig() {
  const res = await getStorage([
    STORAGE_KEYS.BASE_URL,
    STORAGE_KEYS.PIC_TOKEN,
    STORAGE_KEYS.CACHED_USER,
    STORAGE_KEYS.WA_ACCOUNT_LABEL,
    STORAGE_KEYS.SKIP_SESSION_AUTH,
    STORAGE_KEYS.ACTIVE_PAIRING_CODE,
  ]);
  return {
    baseUrl: (res[STORAGE_KEYS.BASE_URL] || DEFAULT_BASE_URL).replace(/\/+$/, ''),
    picToken: (res[STORAGE_KEYS.PIC_TOKEN] || '').trim(),
    cachedUser: res[STORAGE_KEYS.CACHED_USER] || null,
    waAccountLabel: (res[STORAGE_KEYS.WA_ACCOUNT_LABEL] || '').trim(),
    skipSessionAuth: Boolean(res[STORAGE_KEYS.SKIP_SESSION_AUTH]),
    activePairingCode: (res[STORAGE_KEYS.ACTIVE_PAIRING_CODE] || '').trim(),
  };
}

async function apiFetch(path, options = {}) {
  const { baseUrl, picToken, skipSessionAuth } = await getConfig();
  if (!picToken && skipSessionAuth) {
    const err = new Error('Akun diputus. Silakan Login Google atau Salin Link Login.');
    err.status = 401;
    throw err;
  }
  const headers = {
    'Content-Type': 'application/json',
    ...(options.headers || {}),
  };
  if (picToken) {
    headers['Authorization'] = `Bearer ${picToken}`;
  }

  const response = await fetch(`${baseUrl}${path}`, {
    ...options,
    headers,
    credentials: picToken ? 'omit' : 'include',
  });

  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    const err = new Error(data?.error || `HTTP ${response.status}`);
    err.status = response.status;
    throw err;
  }
  return data;
}

async function findWhatsAppTab() {
  const tabs = await chrome.tabs.query({ url: ['https://web.whatsapp.com/*'] });
  if (!tabs || tabs.length === 0) return null;
  const activeTab = tabs.find((t) => t.active);
  return activeTab || tabs[0];
}

async function sendToWhatsAppTab(payload) {
  const tab = await findWhatsAppTab();
  if (!tab || !tab.id) {
    return { success: false, error: 'Tab WhatsApp Web (web.whatsapp.com) belum terbuka.' };
  }
  try {
    const res = await chrome.tabs.sendMessage(tab.id, payload);
    return res || { success: true };
  } catch (err) {
    return {
      success: false,
      error: 'Gagal berkomunikasi dengan WhatsApp Web. Coba refresh tab web.whatsapp.com.',
    };
  }
}

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  (async () => {
    try {
      switch (message.type) {
        case 'GET_CONFIG': {
          const cfg = await getConfig();
          sendResponse({ success: true, config: cfg });
          return;
        }

        case 'SAVE_CONFIG': {
          const patch = {};
          if (typeof message.baseUrl === 'string') {
            patch[STORAGE_KEYS.BASE_URL] = message.baseUrl.trim().replace(/\/+$/, '') || DEFAULT_BASE_URL;
          }
          if (typeof message.picToken === 'string') {
            patch[STORAGE_KEYS.PIC_TOKEN] = message.picToken.trim();
            if (message.picToken.trim()) {
              patch[STORAGE_KEYS.SKIP_SESSION_AUTH] = false;
            }
          }
          if (typeof message.waAccountLabel === 'string') {
            patch[STORAGE_KEYS.WA_ACCOUNT_LABEL] = message.waAccountLabel.trim();
          }
          await setStorage(patch);
          sendResponse({ success: true });
          return;
        }

        case 'VERIFY_ME': {
          const data = await apiFetch('/api/wa-extension/me', { method: 'GET' });
          await setStorage({
            [STORAGE_KEYS.CACHED_USER]: data.user || null,
            [STORAGE_KEYS.CAMPAIGNS]: Array.isArray(data.campaigns) ? data.campaigns : [],
          });
          sendToWhatsAppTab({
            type: 'REFRESH_INPAGE_CONTEXT',
            baseUrl: (await getConfig()).baseUrl,
          }).catch(() => {});
          sendResponse(data);
          return;
        }

        case 'OPEN_TNT_LOGIN': {
          await setStorage({ [STORAGE_KEYS.SKIP_SESSION_AUTH]: false });
          const { baseUrl } = await getConfig();
          const loginUrl = `${baseUrl}/login`;
          const existing = await chrome.tabs.query({ url: [`${baseUrl}/*`] });
          const targetTab = existing.find((t) => t.id);
          if (targetTab && targetTab.id) {
            await chrome.tabs.update(targetTab.id, { active: true, url: loginUrl });
          } else {
            await chrome.tabs.create({ url: loginUrl, active: true });
          }
          sendResponse({ success: true, url: loginUrl });
          return;
        }

        case 'CREATE_PAIRING_LINK': {
          const { baseUrl } = await getConfig();
          const resp = await fetch(`${baseUrl}/api/wa-extension/pairing/create`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
          });
          const data = await resp.json().catch(() => ({}));
          if (!resp.ok || !data?.success || !data?.code || !data?.loginUrl) {
            sendResponse({ success: false, error: data?.error || `HTTP ${resp.status}` });
            return;
          }
          await setStorage({ [STORAGE_KEYS.ACTIVE_PAIRING_CODE]: data.code });
          startPairingPoll(baseUrl, data.code);
          sendResponse({ success: true, code: data.code, loginUrl: data.loginUrl });
          return;
        }

        case 'CHECK_PAIRING_STATUS': {
          const { baseUrl } = await getConfig();
          const stStore = await getStorage([STORAGE_KEYS.ACTIVE_PAIRING_CODE]);
          const code = (message.code || stStore[STORAGE_KEYS.ACTIVE_PAIRING_CODE] || '').trim();
          if (!code) {
            sendResponse({ success: true, status: 'none' });
            return;
          }
          const result = await checkPairingOnce(baseUrl, code);
          sendResponse(result);
          return;
        }

        case 'LOGOUT_TNT': {
          stopPairingPoll();
          const { baseUrl } = await getConfig();
          await setStorage({
            [STORAGE_KEYS.PIC_TOKEN]: '',
            [STORAGE_KEYS.CACHED_USER]: null,
            [STORAGE_KEYS.CAMPAIGNS]: [],
            [STORAGE_KEYS.ACTIVE_PAIRING_CODE]: '',
            [STORAGE_KEYS.SKIP_SESSION_AUTH]: true,
          });
          sendToWhatsAppTab({
            type: 'REFRESH_INPAGE_CONTEXT',
            baseUrl,
          }).catch(() => {});
          sendResponse({ success: true });
          return;
        }

        case 'LOOKUP_PHONES': {
          const cfg = await getConfig();
          const data = await apiFetch('/api/wa-extension/lookup', {
            method: 'POST',
            body: JSON.stringify({ phones: message.phones || [] }),
          });
          const firstCtx = data?.contexts ? Object.values(data.contexts)[0] : null;
          if (firstCtx && Array.isArray(message.phones) && message.phones.length === 1) {
            sendToWhatsAppTab({
              type: 'UPDATE_INPAGE_CONTEXT',
              context: firstCtx,
              baseUrl: cfg.baseUrl,
            }).catch(() => {});
          }
          sendResponse(data);
          return;
        }

        case 'GET_INPAGE_CONTEXT': {
          const cfg = await getConfig();
          const st = await getStorage([STORAGE_KEYS.CAMPAIGNS]);
          let campaigns = Array.isArray(st[STORAGE_KEYS.CAMPAIGNS]) ? st[STORAGE_KEYS.CAMPAIGNS] : [];
          if (campaigns.length === 0) {
            try {
              const meData = await apiFetch('/api/wa-extension/me', { method: 'GET' });
              campaigns = Array.isArray(meData.campaigns) ? meData.campaigns : [];
              await setStorage({
                [STORAGE_KEYS.CACHED_USER]: meData.user || null,
                [STORAGE_KEYS.CAMPAIGNS]: campaigns,
              });
            } catch {
              // Abaikan jika belum ada token
            }
          }
          const phone = String(message.phone || '').trim();
          if (!phone) {
            sendResponse({ success: true, context: null, baseUrl: cfg.baseUrl, campaigns });
            return;
          }
          const data = await apiFetch('/api/wa-extension/lookup', {
            method: 'POST',
            body: JSON.stringify({ phones: [phone] }),
          });
          const context = data?.contexts ? Object.values(data.contexts)[0] || null : null;
          sendResponse({ success: true, context, baseUrl: cfg.baseUrl, campaigns });
          return;
        }

        case 'LOOKUP_INPAGE_BATCH': {
          const phones = Array.isArray(message.phones) ? message.phones.slice(0, 50) : [];
          if (phones.length === 0) {
            sendResponse({ success: true, contexts: {} });
            return;
          }
          const data = await apiFetch('/api/wa-extension/lookup', {
            method: 'POST',
            body: JSON.stringify({ phones }),
          });
          sendResponse(data);
          return;
        }

        case 'FETCH_CAMPAIGN_QUEUE': {
          const qs = new URLSearchParams({
            campaignId: String(message.campaignId || ''),
            approval: String(message.approval || 'all'),
            vtFilter: String(message.vtFilter || 'all'),
            claimMode: String(message.claimMode || 'all'),
            cooldownHours: String(message.cooldownHours || 0),
            tagStatusFilter: String(message.tagStatusFilter || 'all'),
            replyFilter: String(message.replyFilter || 'all'),
          });
          const data = await apiFetch(`/api/wa-extension/campaign-queue?${qs.toString()}`, {
            method: 'GET',
          });
          sendResponse(data);
          return;
        }

        case 'SEARCH_CREATORS': {
          const qs = new URLSearchParams({ q: String(message.query || '') });
          const data = await apiFetch(`/api/wa-extension/search?${qs.toString()}`, {
            method: 'GET',
          });
          sendResponse(data);
          return;
        }

        case 'CLAIM_CAMPAIGN_QUEUE': {
          const data = await apiFetch('/api/wa-extension/claim', {
            method: 'POST',
            body: JSON.stringify({
              action: message.action || 'claim',
              campaignId: message.campaignId,
              limit: message.limit,
              approval: message.approval,
              vtFilter: message.vtFilter,
              cooldownHours: message.cooldownHours,
              tagStatusFilter: message.tagStatusFilter,
              replyFilter: message.replyFilter,
              campaignCreatorIds: message.campaignCreatorIds,
            }),
          });
          sendResponse(data);
          return;
        }

        case 'RESOLVE_TIKTOK_VT': {
          const data = await apiFetch('/api/wa-extension/resolve-vt', {
            method: 'POST',
            body: JSON.stringify({ url: message.url }),
          });
          sendResponse(data);
          return;
        }

        case 'SAVE_TIKTOK_VT': {
          const cfg = await getConfig();
          const data = await apiFetch('/api/wa-extension/save-vt', {
            method: 'POST',
            body: JSON.stringify({
              campaignId: message.campaignId,
              campaignCreatorId: message.campaignCreatorId || null,
              phone: message.phone || null,
              linkVideo: message.linkVideo,
              contentUid: message.contentUid || null,
            }),
          });
          if (data?.context) {
            sendToWhatsAppTab({
              type: 'UPDATE_INPAGE_CONTEXT',
              context: data.context,
              baseUrl: cfg.baseUrl,
            }).catch(() => {});
          }
          sendResponse(data);
          return;
        }

        case 'GET_VT_CART': {
          const res = await getStorage([STORAGE_KEYS.VT_CART]);
          sendResponse({ success: true, items: Array.isArray(res[STORAGE_KEYS.VT_CART]) ? res[STORAGE_KEYS.VT_CART] : [] });
          return;
        }

        case 'SAVE_VT_CART': {
          await setStorage({ [STORAGE_KEYS.VT_CART]: Array.isArray(message.items) ? message.items : [] });
          sendResponse({ success: true });
          return;
        }

        case 'WA_INSERT_DRAFT': {
          const res = await sendToWhatsAppTab({
            type: 'INSERT_DRAFT_TEXT',
            text: message.text || '',
          });
          sendResponse(res);
          return;
        }

        case 'SAVE_WA_TAG': {
          const cfg = await getConfig();
          markPhonePotentiallyRegistered(message.phone);
          const data = await apiFetch('/api/wa-extension/tags', {
            method: 'POST',
            body: JSON.stringify({
              phone: message.phone,
              campaignId: message.campaignId,
              statusFollowup: message.statusFollowup,
              notes: message.notes,
              waAccount: message.waAccount || cfg.waAccountLabel || 'WA Web',
              lastChatDirection: message.lastChatDirection || null,
              lastChatAt: message.lastChatAt || null,
            }),
          });
          if (data?.context) {
            sendToWhatsAppTab({
              type: 'UPDATE_INPAGE_CONTEXT',
              context: data.context,
              baseUrl: cfg.baseUrl,
            }).catch(() => {});
          }
          sendResponse(data);
          return;
        }

        case 'DELETE_WA_TAG': {
          const qs = new URLSearchParams();
          if (message.id) qs.set('id', String(message.id));
          if (message.phone) qs.set('phone', String(message.phone));
          if (message.campaignId) qs.set('campaignId', String(message.campaignId));
          const data = await apiFetch(`/api/wa-extension/tags?${qs.toString()}`, {
            method: 'DELETE',
          });
          sendResponse(data);
          return;
        }

        case 'SYNC_WA_MESSAGES': {
          const cfg = await getConfig();
          const data = await apiFetch('/api/wa-extension/messages', {
            method: 'POST',
            body: JSON.stringify({
              phone: message.phone,
              waAccount: message.waAccount || cfg.waAccountLabel || 'WA Web',
              messages: message.messages || [],
              onlyRegistered: message.onlyRegistered !== false,
            }),
          });
          if (!data?.skipped && message.phone && Array.isArray(message.messages)) {
            let sentSet = syncedMsgIdsByPhone.get(message.phone);
            if (!sentSet) {
              sentSet = new Set();
              syncedMsgIdsByPhone.set(message.phone, sentSet);
            }
            for (const m of message.messages) {
              if (m?.waMessageId) sentSet.add(m.waMessageId);
            }
          }
          sendResponse(data);
          return;
        }

        case 'GET_BLAST_TEMPLATES': {
          const res = await getStorage([STORAGE_KEYS.BLAST_TEMPLATES]);
          sendResponse({
            success: true,
            templates: Array.isArray(res[STORAGE_KEYS.BLAST_TEMPLATES]) ? res[STORAGE_KEYS.BLAST_TEMPLATES] : [],
          });
          return;
        }

        case 'SAVE_BLAST_TEMPLATES': {
          await setStorage({
            [STORAGE_KEYS.BLAST_TEMPLATES]: Array.isArray(message.templates) ? message.templates : [],
          });
          sendResponse({ success: true });
          return;
        }

        case 'GET_INPAGE_ENABLED': {
          const res = await getStorage([STORAGE_KEYS.INPAGE_ENABLED]);
          const enabled = res[STORAGE_KEYS.INPAGE_ENABLED] !== false;
          sendResponse({ success: true, enabled });
          return;
        }

        case 'SET_INPAGE_ENABLED': {
          const enabled = message.enabled !== false;
          await setStorage({ [STORAGE_KEYS.INPAGE_ENABLED]: enabled });
          sendToWhatsAppTab({ type: 'SET_INPAGE_UI_ENABLED', enabled }).catch(() => {});
          sendResponse({ success: true, enabled });
          return;
        }

        case 'WA_BLAST_SEND_STEP': {
          const tab = await findWhatsAppTab();
          if (!tab || !tab.id) {
            sendResponse({ success: false, error: 'Tab WhatsApp Web (web.whatsapp.com) belum terbuka.' });
            return;
          }

          const openRes = await sendToWhatsAppTab({
            type: 'OPEN_CHAT_BY_PHONE',
            phone: message.phone,
          });

          if (!openRes?.success) {
            sendResponse(openRes || { success: false, error: 'Gagal membuka chat.' });
            return;
          }

          if (openRes.method === 'needs_navigate' && openRes.phone) {
            await chrome.tabs.update(tab.id, {
              url: `https://web.whatsapp.com/send?phone=${encodeURIComponent(openRes.phone)}`,
            });

            // Tunggu tab selesai load dan content script siap menerima pesan
            const deadline = Date.now() + 20000;
            let sendRes = null;
            while (Date.now() < deadline) {
              await new Promise((r) => setTimeout(r, 900));
              try {
                const tInfo = await chrome.tabs.get(tab.id);
                if (tInfo.status !== 'complete') continue;
                sendRes = await chrome.tabs.sendMessage(tab.id, {
                  type: 'SEND_MESSAGE_TO_ACTIVE_CHAT',
                  text: message.text || '',
                  autoSend: message.autoSend !== false,
                });
                if (sendRes) break;
              } catch {
                // Content script belum siap setelah reload, coba lagi
              }
            }
            if (sendRes && typeof sendRes === 'object') {
              sendRes.openMethod = 'url_navigate';
            }
            sendResponse(
              sendRes || {
                success: false,
                error: 'Timeout 20 detik menunggu WA Web selesai memuat chat (pastikan WA Web sudah login & nomor terdaftar).',
                openMethod: 'url_navigate',
              }
            );
            return;
          }

          const sendRes = await sendToWhatsAppTab({
            type: 'SEND_MESSAGE_TO_ACTIVE_CHAT',
            text: message.text || '',
            autoSend: message.autoSend !== false,
          });
          if (sendRes && typeof sendRes === 'object') {
            sendRes.openMethod = openRes.method || 'inpage';
          }
          sendResponse(sendRes);
          return;
        }

        case 'WA_OPEN_CHAT': {
          const res = await sendToWhatsAppTab({
            type: 'OPEN_CHAT_BY_PHONE',
            phone: message.phone,
          });
          if (res?.success && res?.method === 'needs_navigate' && res?.phone) {
            const tab = await findWhatsAppTab();
            if (tab && tab.id) {
              await chrome.tabs.update(tab.id, {
                url: `https://web.whatsapp.com/send?phone=${encodeURIComponent(res.phone)}`,
              });
            }
          }
          if (res?.success && res?.snapshot?.hasOpenChat) {
            const snapForBackup = {
              ...res.snapshot,
              detectedPhone: res.snapshot.detectedPhone || res.phone || message.phone || null,
            };
            runBackgroundAutoBackup(snapForBackup).catch(() => {});
          }
          sendResponse(res);
          return;
        }

        case 'WA_READ_ACTIVE_CHAT': {
          const res = await sendToWhatsAppTab({ type: 'READ_ACTIVE_CHAT' });
          sendResponse(res);
          return;
        }

        case 'WA_CHECK_QUEUE_BATCH': {
          const res = await sendToWhatsAppTab({
            type: 'CHECK_QUEUE_BATCH',
            phones: message.phones || [],
          });
          sendResponse(res);
          return;
        }

        case 'WA_STOP_CHECK_QUEUE': {
          const res = await sendToWhatsAppTab({ type: 'STOP_CHECK_QUEUE' });
          sendResponse(res);
          return;
        }

        case 'WA_CHAT_UPDATED': {
          // Auto-backup otomatis di background (Opsi A: hanya nomor terdaftar di DB TNT, skip grup & self-chat)
          if (message.snapshot) {
            runBackgroundAutoBackup(message.snapshot).catch(() => {});
          }
          // Teruskan event dari content script ke side panel yang terbuka
          chrome.runtime.sendMessage(message).catch(() => {});
          sendResponse({ ok: true });
          return;
        }

        case 'WA_QUEUE_CHECK_PROGRESS': {
          // Teruskan event dari content script ke side panel yang terbuka
          chrome.runtime.sendMessage(message).catch(() => {});
          sendResponse({ ok: true });
          return;
        }

        default:
          sendResponse({ success: false, error: 'Aksi tidak dikenal.' });
      }
    } catch (err) {
      sendResponse({
        success: false,
        error: err?.message || 'Terjadi kesalahan.',
        status: err?.status || 500,
      });
    }
  })();

  return true;
});

let activePairingTimer = null;
let pairingCheckInFlight = false;

function stopPairingPoll() {
  if (activePairingTimer) {
    clearInterval(activePairingTimer);
    activePairingTimer = null;
  }
}

async function checkPairingOnce(baseUrl, code) {
  if (!code || pairingCheckInFlight) return { success: true, status: 'pending' };
  pairingCheckInFlight = true;
  try {
    const resp = await fetch(
      `${baseUrl}/api/wa-extension/pairing/status?code=${encodeURIComponent(code)}`,
      { method: 'GET', cache: 'no-store' }
    );
    const st = await resp.json().catch(() => ({}));
    if (!resp.ok || !st?.success) {
      return { success: false, error: st?.error || `HTTP ${resp.status}` };
    }
    if (st.status === 'expired' || st.status === 'consumed') {
      stopPairingPoll();
      await setStorage({ [STORAGE_KEYS.ACTIVE_PAIRING_CODE]: '' });
      return { success: true, status: st.status };
    }
    if (st.status === 'approved' && st.token) {
      stopPairingPoll();
      await setStorage({
        [STORAGE_KEYS.PIC_TOKEN]: st.token,
        [STORAGE_KEYS.SKIP_SESSION_AUTH]: false,
      });
      const meData = await apiFetch('/api/wa-extension/me', { method: 'GET' });
      await setStorage({
        [STORAGE_KEYS.ACTIVE_PAIRING_CODE]: '',
        [STORAGE_KEYS.CACHED_USER]: meData.user || null,
        [STORAGE_KEYS.CAMPAIGNS]: Array.isArray(meData.campaigns) ? meData.campaigns : [],
      });
      fetch(`${baseUrl}/api/wa-extension/pairing/status`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ code }),
      }).catch(() => {});
      chrome.runtime
        .sendMessage({
          type: 'TNT_AUTH_UPDATED',
          data: meData,
          picToken: st.token,
        })
        .catch(() => {});
      sendToWhatsAppTab({
        type: 'REFRESH_INPAGE_CONTEXT',
        baseUrl,
      }).catch(() => {});
      return { success: true, status: 'approved', data: meData, picToken: st.token };
    }
    return { success: true, status: st.status || 'pending' };
  } catch (err) {
    return { success: false, error: err?.message || 'Gagal memeriksa status pairing.' };
  } finally {
    pairingCheckInFlight = false;
  }
}

function startPairingPoll(baseUrl, code) {
  stopPairingPoll();
  const startedAt = Date.now();
  activePairingTimer = setInterval(async () => {
    if (Date.now() - startedAt > 10 * 60 * 1000) {
      stopPairingPoll();
      return;
    }
    await checkPairingOnce(baseUrl, code);
  }, 2500);
}

// Auto-detect ketika user selesai login Google di campaign.tntkreatif.com (atau localhost)
chrome.tabs.onUpdated.addListener((_tabId, changeInfo, tab) => {
  if (changeInfo.status !== 'complete' || !tab?.url) return;
  const url = tab.url;
  if (
    !url.startsWith('https://campaign.tntkreatif.com') &&
    !url.startsWith('http://localhost:')
  ) {
    return;
  }
  if (url.includes('/login')) return;

  (async () => {
    try {
      const cfg = await getConfig();
      if (!url.startsWith(cfg.baseUrl)) return;
      const data = await apiFetch('/api/wa-extension/me', { method: 'GET' });
      if (data?.success && data?.user) {
        await setStorage({
          [STORAGE_KEYS.CACHED_USER]: data.user,
          [STORAGE_KEYS.CAMPAIGNS]: Array.isArray(data.campaigns) ? data.campaigns : [],
        });
        chrome.runtime
          .sendMessage({
            type: 'TNT_AUTH_UPDATED',
            data,
          })
          .catch(() => {});
        sendToWhatsAppTab({
          type: 'REFRESH_INPAGE_CONTEXT',
          baseUrl: cfg.baseUrl,
        }).catch(() => {});
      }
    } catch {
      // Abaikan jika belum terautentikasi
    }
  })();
});
