(() => {
  let stopCheckFlag = false;
  let lastActiveTargetPhone = null;
  let lastSnapshotSignature = '';
  let observerTimer = null;
  let inpageCollapsed = false;
  let inpageBaseUrl = 'https://campaign.tntkreatif.com';
  const inpageContextCache = {};
  const inpagePendingPhones = new Set();

  const INPAGE_STATUS_LABELS = {
    ditawari: 'Ditawari',
    mau_pending_listing: 'Mau / Pending Listing',
    follow_up_va: 'Follow Up VA',
    follow_up_alamat: 'Follow Up Alamat',
    follow_up_sampel: 'Follow Up Sampel',
    follow_up_vt: 'Follow Up 2 VT',
    follow_up_pembayaran: 'Follow Up Pembayaran',
    overdue: 'Overdue',
    selesai: 'Selesai',
    tidak_berminat: 'Ghosting / Tidak Berminat',
  };

  function escapeHtml(str) {
    return String(str || '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function ensureInpageStyles() {
    if (document.getElementById('tnt-wa-inpage-style')) return;
    const style = document.createElement('style');
    style.id = 'tnt-wa-inpage-style';
    style.textContent = `
      #tnt-wa-inpage-bar {
        background: #f8fafc;
        border-bottom: 1px solid #cbd5e1;
        padding: 7px 14px;
        font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
        font-size: 12px;
        color: #0f172a;
        z-index: 40;
        display: flex;
        flex-direction: column;
        gap: 5px;
        box-shadow: 0 1px 3px rgba(15, 23, 42, 0.06);
      }
      #tnt-wa-inpage-bar.collapsed {
        padding: 4px 14px;
      }
      .tnt-bar-row {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 8px;
        flex-wrap: wrap;
      }
      .tnt-bar-left, .tnt-bar-right {
        display: flex;
        align-items: center;
        gap: 6px;
        flex-wrap: wrap;
      }
      .tnt-pill {
        display: inline-flex;
        align-items: center;
        gap: 4px;
        padding: 2px 8px;
        border-radius: 999px;
        font-size: 11px;
        font-weight: 600;
        line-height: 1.4;
        white-space: nowrap;
      }
      .tnt-pill-user { background: #e0e7ff; color: #3730a3; text-decoration: none; }
      .tnt-pill-user:hover { background: #c7d2fe; }
      .tnt-pill-new { background: #f1f5f9; color: #475569; }
      .tnt-pill-dir-in { background: #fef3c7; color: #92400e; }
      .tnt-pill-dir-out { background: #dbeafe; color: #1e40af; }
      .tnt-pill-warn { background: #fee2e2; color: #991b1b; border: 1px solid #fecaca; }
      .tnt-pill-vt-chat { background: #dcfce7; color: #166534; border: 1px solid #bbf7d0; }
      .tnt-pill-tag { background: #ede9fe; color: #5b21b6; border: 1px solid #ddd6fe; }
      .tnt-pill-camp { background: #ffffff; color: #1e293b; border: 1px solid #cbd5e1; }
      .tnt-pill-camp.done { background: #ecfdf5; color: #065f46; border-color: #a7f3d0; }
      .tnt-pill-camp.pending { background: #fffbeb; color: #92400e; border-color: #fde68a; }
      .tnt-meta-txt { font-size: 11px; color: #64748b; }
      .tnt-bar-btn {
        border: 1px solid #cbd5e1;
        background: #fff;
        color: #334155;
        border-radius: 6px;
        padding: 2px 7px;
        font-size: 11px;
        font-weight: 600;
        cursor: pointer;
      }
      .tnt-bar-btn:hover { background: #f1f5f9; }
    `;
    document.head.appendChild(style);
  }

  function renderInpageBar(snap) {
    const mainEl = document.querySelector('#main');
    if (!mainEl) return;
    ensureInpageStyles();

    const phone = snap?.detectedPhone || lastActiveTargetPhone || null;
    let bar = document.getElementById('tnt-wa-inpage-bar');
    if (!bar) {
      bar = document.createElement('div');
      bar.id = 'tnt-wa-inpage-bar';
      const headerEl = mainEl.querySelector('header');
      if (headerEl && headerEl.parentNode === mainEl) {
        headerEl.insertAdjacentElement('afterend', bar);
      } else {
        mainEl.prepend(bar);
      }
    }

    if (!phone) {
      bar.innerHTML = `
        <div class="tnt-bar-row">
          <div class="tnt-bar-left">
            <span class="tnt-pill tnt-pill-new">TNT CRM</span>
            <span class="tnt-meta-txt">Nomor WA belum terdeteksi — pilih dari antrean Side Panel untuk tampilkan tag.</span>
          </div>
        </div>
      `;
      return;
    }

    const ctx = inpageContextCache[phone] || null;
    const isLoading = inpagePendingPhones.has(phone) && !ctx;

    // Identitas kreator
    let identityHtml = '';
    if (isLoading) {
      identityHtml = `<span class="tnt-pill tnt-pill-new">Memuat DB TNT (+${escapeHtml(phone)})...</span>`;
    } else if (ctx?.creator) {
      const cr = ctx.creator;
      const url = `${inpageBaseUrl}/creator-pool/${cr.id}`;
      const displayLabel = cr.display_name ? ` (${cr.display_name})` : '';
      identityHtml = `<a class="tnt-pill tnt-pill-user" href="${escapeHtml(url)}" target="_blank">@${escapeHtml(cr.username)}${escapeHtml(displayLabel)} ↗</a>`;
    } else if (ctx?.staging) {
      identityHtml = `<span class="tnt-pill tnt-pill-user">@${escapeHtml(ctx.staging.username)} (Staging)</span>`;
    } else {
      identityHtml = `<span class="tnt-pill tnt-pill-new">Kreator Baru (+${escapeHtml(phone)})</span>`;
    }

    // Arah chat & info PIC terakhir
    const lastDir = snap?.lastDirection || ctx?.last_wa_info?.direction || null;
    const dirHtml =
      lastDir === 'in'
        ? '<span class="tnt-pill tnt-pill-dir-in">Perlu Balas</span>'
        : lastDir === 'out'
          ? '<span class="tnt-pill tnt-pill-dir-out">Menunggu Kreator</span>'
          : '';

    const vtCountInChat = snap?.detectedTikTokLinks?.length || 0;
    const vtChatHtml =
      vtCountInChat > 0
        ? `<span class="tnt-pill tnt-pill-vt-chat">🎬 ${vtCountInChat} Link VT di Chat</span>`
        : '';

    const warnHtml =
      ctx?.has_blacklist_warning && ctx.blacklist_reasons?.length > 0
        ? `<span class="tnt-pill tnt-pill-warn" title="${escapeHtml(ctx.blacklist_reasons.join(' | '))}">⚠️ ${escapeHtml(ctx.blacklist_reasons[0])}</span>`
        : '';

    const lastPicTxt = ctx?.last_wa_info?.pic_name
      ? `<span class="tnt-meta-txt">PIC: ${escapeHtml(ctx.last_wa_info.pic_name)}${ctx.last_wa_info.wa_account ? ` (${escapeHtml(ctx.last_wa_info.wa_account)})` : ''}</span>`
      : '';

    // Baris 2: Tag WA + Campaign DB
    const tagPills = (ctx?.waTags || []).map((t) => {
      const stLabel = INPAGE_STATUS_LABELS[t.status_followup] || t.status_followup;
      const titleAttr = t.notes ? ` title="${escapeHtml(t.notes)}"` : '';
      return `<span class="tnt-pill tnt-pill-tag"${titleAttr}>🏷️ ${escapeHtml(t.campaign_nama)}: ${escapeHtml(stLabel)}</span>`;
    });

    const campPills = (ctx?.dbCampaigns || []).map((c) => {
      const target = Math.max(Number(c.qty_vt || 0), 2);
      const isDone = Number(c.videos_count || 0) >= target;
      const cls = isDone ? 'done' : c.approval === 'pending' ? 'pending' : '';
      return `<span class="tnt-pill tnt-pill-camp ${cls}">${escapeHtml(c.campaign_nama)} • ${c.videos_count}/${target} VT (${escapeHtml(c.approval)})</span>`;
    });

    const row2Items = [...tagPills, ...campPills];
    const row2Html =
      !inpageCollapsed && row2Items.length > 0
        ? `<div class="tnt-bar-row"><div class="tnt-bar-left">${row2Items.join('')}</div></div>`
        : '';

    bar.className = inpageCollapsed ? 'collapsed' : '';
    bar.innerHTML = `
      <div class="tnt-bar-row">
        <div class="tnt-bar-left">
          ${identityHtml}
          ${dirHtml}
          ${vtChatHtml}
          ${warnHtml}
          ${lastPicTxt}
        </div>
        <div class="tnt-bar-right">
          <button class="tnt-bar-btn" data-tnt-act="refresh" title="Refresh data dari DB TNT">↻</button>
          <button class="tnt-bar-btn" data-tnt-act="toggle" title="Tutup/buka detail baris tag">${inpageCollapsed ? '▾' : '▴'}</button>
        </div>
      </div>
      ${row2Html}
    `;

    bar.querySelector('[data-tnt-act="refresh"]')?.addEventListener('click', () => {
      delete inpageContextCache[phone];
      fetchInpageContext(phone, true);
    });
    bar.querySelector('[data-tnt-act="toggle"]')?.addEventListener('click', () => {
      inpageCollapsed = !inpageCollapsed;
      renderInpageBar(snap);
    });
  }

  function fetchInpageContext(phone, force = false) {
    if (!phone) return;
    if (!force && (inpageContextCache[phone] || inpagePendingPhones.has(phone))) return;
    inpagePendingPhones.add(phone);
    renderInpageBar(extractActiveChatSnapshot());
    chrome.runtime.sendMessage({ type: 'GET_INPAGE_CONTEXT', phone }, (res) => {
      inpagePendingPhones.delete(phone);
      if (res?.success) {
        if (res.baseUrl) inpageBaseUrl = res.baseUrl;
        if (res.context) inpageContextCache[phone] = res.context;
      }
      renderInpageBar(extractActiveChatSnapshot());
    });
  }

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

      if (snap.detectedPhone) {
        fetchInpageContext(snap.detectedPhone, false);
      }
      renderInpageBar(snap);

      const sig = `${snap.detectedPhone || ''}|${snap.headerTitle || ''}|${snap.inboundCount}|${snap.outboundCount}|${snap.lastMessagePreview || ''}|${(snap.detectedTikTokLinks || []).length}`;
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
        if (message.type === 'UPDATE_INPAGE_CONTEXT') {
          if (message.baseUrl) inpageBaseUrl = message.baseUrl;
          if (message.context?.phone_normalized) {
            inpageContextCache[message.context.phone_normalized] = message.context;
            lastActiveTargetPhone = message.context.phone_normalized;
          }
          renderInpageBar(extractActiveChatSnapshot());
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
