(() => {
  let stopCheckFlag = false;
  let lastActiveTargetPhone = null;
  let lastSnapshotSignature = '';
  let observerTimer = null;

  function sleep(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }

  function normalizePhone(raw) {
    if (!raw || typeof raw !== 'string') return null;
    if (raw.toLowerCase().includes('@lid')) return null;
    const digits = raw.replace(/@(c\.us|s\.whatsapp\.net|g\.us)$/i, '').replace(/\D/g, '');
    if (!digits) return null;
    let normalized = digits;
    if (normalized.startsWith('0')) {
      normalized = '62' + normalized.slice(1);
    } else if (normalized.startsWith('8') && normalized.length >= 9 && normalized.length <= 13) {
      normalized = '62' + normalized;
    }
    if (normalized.length < 9 || normalized.length > 15) return null;
    return normalized;
  }

  function parsePrePlainText(attr) {
    // Format umum: "[13:23, 17/11/2026] Nama Pengirim: " atau "[1:23 PM, 11/17/2026] ..."
    if (!attr) return { sentAtIso: null, senderName: null };
    const match = attr.match(/^\[([^\]]+)\]\s*(.*?):\s*$/);
    if (!match) return { sentAtIso: null, senderName: null };

    const timeDatePart = match[1].trim();
    const senderName = match[2].trim() || null;

    // Coba parse "[HH:mm, DD/MM/YYYY]"
    const dmMatch = timeDatePart.match(/^(\d{1,2}):(\d{2})(?:\s*(AM|PM))?,\s*(\d{1,2})\/(\d{1,2})\/(\d{4})$/i);
    if (dmMatch) {
      let hours = parseInt(dmMatch[1], 10);
      const minutes = parseInt(dmMatch[2], 10);
      const ampm = dmMatch[3]?.toUpperCase();
      const p1 = parseInt(dmMatch[4], 10);
      const p2 = parseInt(dmMatch[5], 10);
      const year = parseInt(dmMatch[6], 10);

      if (ampm === 'PM' && hours < 12) hours += 12;
      if (ampm === 'AM' && hours === 12) hours = 0;

      // Default DD/MM/YYYY untuk Indonesia, fallback MM/DD/YYYY jika p2 > 12
      const day = p2 > 12 ? p2 : p1;
      const month = p2 > 12 ? p1 : p2;

      const dt = new Date(year, month - 1, day, hours, minutes, 0);
      if (!Number.isNaN(dt.getTime())) {
        return { sentAtIso: dt.toISOString(), senderName };
      }
    }

    return { sentAtIso: null, senderName };
  }

  function detectPhoneFromDom() {
    // 1. Cek subtitle/secondary title di Contact Info Drawer jika terbuka
    const infoSelectors = [
      '[data-testid="contact-info-secondary-title"]',
      '[data-testid="contact-info-subtitle selectable-text"]',
      '[data-testid="conversation-info-header-chat-title"]',
      '[data-testid="chat-subtitle"]',
    ];

    for (const sel of infoSelectors) {
      const el = document.querySelector(sel);
      if (el && el.textContent) {
        const match = el.textContent.match(/(\+?\d[\d\s\-().]{7,20}\d)/);
        if (match) {
          const norm = normalizePhone(match[1]);
          if (norm) return norm;
        }
      }
    }

    // 2. Cek parameter URL jika baru membuka ?phone=...
    const urlPhone = new URLSearchParams(window.location.search).get('phone');
    if (urlPhone) {
      const norm = normalizePhone(urlPhone);
      if (norm) return norm;
    }

    // 3. Fallback ke target nomor terakhir yang diklik dari antrean Side Panel
    return lastActiveTargetPhone;
  }

  function extractActiveChatSnapshot() {
    const mainEl = document.querySelector('#main') || document.querySelector('main');
    if (!mainEl) {
      return { hasOpenChat: false };
    }

    const headerTitle =
      document.querySelector('[data-testid="conversation-info-header-chat-title"]')?.textContent?.trim() ||
      null;

    const detectedPhone = detectPhoneFromDom();
    const rowNodes = Array.from(mainEl.querySelectorAll('div[data-id][data-testid^="conv-msg-"]'));

    const allMessages = [];
    for (const node of rowNodes) {
      const waMessageId = node.getAttribute('data-id') || node.getAttribute('data-testid') || '';
      if (!waMessageId) continue;

      const isOut = Boolean(
        node.querySelector('[data-testid="tail-out"]') ||
          node.querySelector('span[aria-label="You:"]') ||
          node.querySelector('span[aria-label="Anda:"]')
      );
      const direction = isOut ? 'out' : 'in';

      const preEl = node.querySelector('[data-pre-plain-text]');
      const sentAtRaw = preEl ? preEl.getAttribute('data-pre-plain-text') : null;
      const parsedMeta = parsePrePlainText(sentAtRaw);

      // Deteksi tipe media
      let messageType = 'text';
      if (node.querySelector('[data-testid="image-thumb"]')) messageType = 'image';
      else if (node.querySelector('[data-testid="video-thumb"], video')) messageType = 'video';
      else if (node.querySelector('[data-testid="audio-play"], audio')) messageType = 'audio';
      else if (node.querySelector('[data-testid="document-thumb"]')) messageType = 'document';

      // Kutipan reply jika ada
      const quotedEl = node.querySelector('[data-testid="quoted-message"]');
      const quotedMessageText = quotedEl?.textContent?.trim() || null;

      // Ambil teks utama pesan (hindari teks jam/status di ujung bubble)
      const textSpan =
        node.querySelector('.selectable-text.copyable-text span') ||
        node.querySelector('.copyable-text span[dir="ltr"], .copyable-text span[dir="auto"]') ||
        node.querySelector('.copyable-text');

      let messageText = textSpan?.textContent?.trim() || '';
      if (!messageText && messageType !== 'text') {
        const imgAlt = node.querySelector('img[alt]')?.getAttribute('alt')?.trim();
        messageText = imgAlt ? `[${messageType.toUpperCase()}] ${imgAlt}` : `[${messageType.toUpperCase()}]`;
      }
      if (!messageText) continue;

      allMessages.push({
        waMessageId,
        direction,
        senderName: parsedMeta.senderName || (isOut ? 'PIC' : headerTitle),
        messageText,
        quotedMessageText,
        messageType,
        sentAtIso: parsedMeta.sentAtIso,
        sentAtRaw,
      });
    }

    const inbound = allMessages.filter((m) => m.direction === 'in').slice(-10);
    const outbound = allMessages.filter((m) => m.direction === 'out').slice(-10);
    const lastMsg = allMessages[allMessages.length - 1] || null;

    // Ekstrak seluruh link TikTok dari bubble chat aktif (teks maupun anchor href)
    const tiktokLinkMap = new Map();
    const tiktokRegex = /https?:\/\/(?:[a-z0-9-]+\.)?tiktok\.com\/[^\s"'<>]+/gi;
    for (const m of allMessages) {
      const matches = m.messageText.match(tiktokRegex) || [];
      for (const rawUrl of matches) {
        const cleanUrl = rawUrl.replace(/[),.;!?]+$/, '');
        if (!tiktokLinkMap.has(cleanUrl)) {
          tiktokLinkMap.set(cleanUrl, {
            url: cleanUrl,
            direction: m.direction,
            messageText: m.messageText.slice(0, 140),
            sentAtRaw: m.sentAtRaw || null,
            waMessageId: m.waMessageId,
          });
        }
      }
    }
    const anchorNodes = Array.from(mainEl.querySelectorAll('a[href*="tiktok.com"]'));
    for (const a of anchorNodes) {
      const href = (a.getAttribute('href') || '').trim();
      if (!href) continue;
      const cleanUrl = href.replace(/[),.;!?]+$/, '');
      if (!tiktokLinkMap.has(cleanUrl)) {
        const row = a.closest('div[data-id][data-testid^="conv-msg-"]');
        const isOut = row
          ? Boolean(row.querySelector('[data-testid="tail-out"], span[aria-label="You:"], span[aria-label="Anda:"]'))
          : false;
        tiktokLinkMap.set(cleanUrl, {
          url: cleanUrl,
          direction: isOut ? 'out' : 'in',
          messageText: a.textContent?.trim()?.slice(0, 140) || cleanUrl,
          sentAtRaw: null,
          waMessageId: row?.getAttribute('data-id') || '',
        });
      }
    }
    const detectedTikTokLinks = Array.from(tiktokLinkMap.values());

    return {
      hasOpenChat: true,
      headerTitle,
      detectedPhone,
      inboundCount: inbound.length,
      outboundCount: outbound.length,
      lastDirection: lastMsg?.direction || null,
      lastSentAtIso: lastMsg?.sentAtIso || null,
      lastSentAtRaw: lastMsg?.sentAtRaw || null,
      lastMessagePreview: lastMsg?.messageText?.slice(0, 120) || null,
      detectedTikTokLinks,
      messages: [...inbound, ...outbound].sort((a, b) => {
        const ta = a.sentAtIso ? Date.parse(a.sentAtIso) : 0;
        const tb = b.sentAtIso ? Date.parse(b.sentAtIso) : 0;
        return ta - tb;
      }),
    };
  }

  function findSearchInput() {
    const container = document.querySelector('[data-testid="chat-list-search-container"]');
    if (!container) return null;
    return container.querySelector('[contenteditable="true"], input');
  }

  async function setEditableText(el, value) {
    el.focus();
    if (el.tagName === 'INPUT') {
      const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')?.set;
      if (setter) setter.call(el, value);
      else el.value = value;
      el.dispatchEvent(new Event('input', { bubbles: true }));
      return;
    }

    // ContentEditable Lexical/Draft editor di WA Web
    const sel = window.getSelection();
    const range = document.createRange();
    range.selectNodeContents(el);
    sel.removeAllRanges();
    sel.addRange(range);
    document.execCommand('delete', false, null);
    if (value) {
      document.execCommand('insertText', false, value);
    }
    el.dispatchEvent(new InputEvent('input', { bubbles: true, data: value || '' }));
  }

  async function searchAndInspectRow(phone) {
    const searchEl = findSearchInput();
    if (!searchEl) return { found: false, reason: 'search_not_found' };

    // Cari pakai 9-10 digit terakhir agar cocok dengan format 08... maupun +62 8...
    const searchQuery = phone.startsWith('62') ? phone.slice(2) : phone;
    await setEditableText(searchEl, searchQuery);
    await sleep(750);

    const rows = Array.from(document.querySelectorAll('[data-testid="chat-list"] [data-testid="cell-frame-container"]'));
    if (rows.length === 0) {
      return { found: false, row: null };
    }

    const firstRow = rows[0];
    const title = firstRow.querySelector('[data-testid="cell-frame-title"]')?.textContent?.trim() || null;
    const snippet = firstRow.querySelector('[data-testid="cell-frame-secondary"]')?.textContent?.trim() || null;
    const timestamp = firstRow.querySelector('[data-testid="chat-list-timestamp"]')?.textContent?.trim() || null;
    const hasUnread = Boolean(firstRow.querySelector('[data-testid="icon-unread-count"]'));

    return {
      found: true,
      row: firstRow,
      title,
      snippet,
      timestamp,
      hasUnread,
    };
  }

  async function clearSearchBox() {
    const searchEl = findSearchInput();
    if (searchEl) {
      await setEditableText(searchEl, '');
    }
  }

  async function openChatByPhone(rawPhone) {
    const phone = normalizePhone(rawPhone);
    if (!phone) return { success: false, error: 'Nomor WhatsApp tidak valid.' };

    lastActiveTargetPhone = phone;

    // 1. Coba buka cepat lewat Search Box jika sudah pernah ada riwayat chat (tanpa reload)
    const searchRes = await searchAndInspectRow(phone);
    if (searchRes.found && searchRes.row) {
      searchRes.row.click();
      await sleep(300);
      await clearSearchBox();
      await sleep(500);
      const snapshot = extractActiveChatSnapshot();
      return { success: true, method: 'search', phone, snapshot };
    }

    await clearSearchBox();

    // 2. Fallback untuk nomor baru (belum pernah chat): klik link compose WA Web
    const a = document.createElement('a');
    a.href = `https://web.whatsapp.com/send?phone=${phone}`;
    a.style.display = 'none';
    document.body.appendChild(a);
    a.click();
    a.remove();

    return { success: true, method: 'deep_link', phone };
  }

  async function runQueueCheckBatch(phones) {
    stopCheckFlag = false;
    for (let i = 0; i < phones.length; i++) {
      if (stopCheckFlag) break;
      const phone = normalizePhone(phones[i]);
      if (!phone) continue;

      const res = await searchAndInspectRow(phone);
      let status = 'no_chat';
      if (res.found) {
        status = res.hasUnread ? 'unread' : 'has_chat';
      }

      chrome.runtime.sendMessage({
        type: 'WA_QUEUE_CHECK_PROGRESS',
        phone,
        index: i,
        total: phones.length,
        waStatus: status,
        title: res.title || null,
        snippet: res.snippet || null,
        timestamp: res.timestamp || null,
      }).catch(() => {});

      await sleep(1100 + Math.floor(Math.random() * 650));
    }
    await clearSearchBox();
    chrome.runtime.sendMessage({
      type: 'WA_QUEUE_CHECK_PROGRESS',
      done: true,
      stopped: stopCheckFlag,
    }).catch(() => {});
  }

  function scheduleSnapshotBroadcast() {
    clearTimeout(observerTimer);
    observerTimer = setTimeout(() => {
      const snap = extractActiveChatSnapshot();
      if (!snap.hasOpenChat) return;

      const sig = `${snap.detectedPhone || ''}|${snap.headerTitle || ''}|${snap.inboundCount}|${snap.outboundCount}|${snap.lastMessagePreview || ''}`;
      if (sig === lastSnapshotSignature) return;
      lastSnapshotSignature = sig;

      chrome.runtime.sendMessage({
        type: 'WA_CHAT_UPDATED',
        snapshot: snap,
      }).catch(() => {});
    }, 650);
  }

  const domObserver = new MutationObserver(() => {
    scheduleSnapshotBroadcast();
  });

  if (document.body) {
    domObserver.observe(document.body, { childList: true, subtree: true });
  }

  chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
    (async () => {
      try {
        if (message.type === 'OPEN_CHAT_BY_PHONE') {
          const result = await openChatByPhone(message.phone);
          sendResponse(result);
          return;
        }
        if (message.type === 'READ_ACTIVE_CHAT') {
          const snap = extractActiveChatSnapshot();
          sendResponse({ success: true, snapshot: snap });
          return;
        }
        if (message.type === 'CHECK_QUEUE_BATCH') {
          runQueueCheckBatch(message.phones || []);
          sendResponse({ success: true, started: true });
          return;
        }
        if (message.type === 'STOP_CHECK_QUEUE') {
          stopCheckFlag = true;
          sendResponse({ success: true });
          return;
        }
        if (message.type === 'INSERT_DRAFT_TEXT') {
          const composeEl =
            document.querySelector('#main footer [contenteditable="true"][data-tab]') ||
            document.querySelector('footer [contenteditable="true"][data-lexical-editor="true"]') ||
            document.querySelector('footer [contenteditable="true"]');
          if (!composeEl) {
            sendResponse({ success: false, error: 'Kolom ketik pesan WA Web tidak ditemukan.' });
            return;
          }
          await setEditableText(composeEl, String(message.text || ''));
          sendResponse({ success: true });
          return;
        }
        sendResponse({ success: false, error: 'Perintah tidak dikenali.' });
      } catch (err) {
        sendResponse({ success: false, error: err?.message || 'Error di content script.' });
      }
    })();
    return true;
  });
})();
