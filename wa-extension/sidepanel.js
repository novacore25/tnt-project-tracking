const STATUS_LABELS = {
  ditawari: 'Ditawari',
  mau_pending_listing: 'Mau / Pending Listing',
  follow_up_va: 'Follow Up VA / Checkout',
  follow_up_alamat: 'Follow Up Alamat',
  follow_up_sampel: 'Follow Up Sampel / Resi',
  follow_up_vt: 'Follow Up 2 VT',
  follow_up_pembayaran: 'Follow Up Pembayaran',
  overdue: 'Overdue / Kendala',
  selesai: 'Selesai',
  tidak_berminat: 'Tidak Berminat / Ghosting',
};

const state = {
  config: {
    baseUrl: 'https://campaign.tntkreatif.com',
    picToken: '',
    cachedUser: null,
    waAccountLabel: '',
  },
  connectedUser: null,
  campaigns: [],
  queueCampaigns: [],
  activeQueueCampaignId: null,
  queue: [], // { phone, labelName, campaignCreatorId, qtyVt, videosCount, claimedByName, waStatus, waSnippet, waTimestamp }
  queueIndex: -1,
  activePhone: null,
  activeHeaderTitle: null,
  activeContext: null,
  activeChatSnapshot: null,
  contextsByPhone: {},
  resolvedVtCache: {},
  vtCart: [],
  showDbMessages: false,
};

const el = (id) => document.getElementById(id);

function sendBg(payload) {
  return new Promise((resolve) => {
    chrome.runtime.sendMessage(payload, (res) => {
      resolve(res || { success: false, error: 'Tidak ada respons dari background.' });
    });
  });
}

function normalizePhone(raw) {
  if (!raw || typeof raw !== 'string') return null;
  if (raw.toLowerCase().includes('@lid')) return null;
  let digits = raw.replace(/@(c\.us|s\.whatsapp\.net|g\.us)$/i, '').replace(/\D/g, '');
  if (!digits) return null;
  if (digits.startsWith('0')) digits = '62' + digits.slice(1);
  else if (digits.startsWith('8') && digits.length >= 9 && digits.length <= 13) digits = '62' + digits;
  if (digits.length < 9 || digits.length > 15) return null;
  return digits;
}

function parseBulkInput(text) {
  const seen = new Set();
  const out = [];
  const lines = String(text || '')
    .split(/\r?\n/)
    .flatMap((l) => {
      const parts = l.split(';').map((s) => s.trim()).filter(Boolean);
      return parts.length > 1 ? parts : [l.trim()];
    })
    .filter(Boolean);

  for (const line of lines) {
    const m = line.match(/(\+?\d[\d\s\-().]{7,20}\d)/);
    if (!m) continue;
    const phone = normalizePhone(m[1]);
    if (!phone || seen.has(phone)) continue;
    seen.add(phone);
    const labelName = line
      .replace(m[0], ' ')
      .replace(/[\t|,:-]+/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
    out.push({
      phone,
      labelName: labelName.length >= 2 ? labelName : null,
      waStatus: null,
      waSnippet: null,
      waTimestamp: null,
    });
  }
  return out;
}

function showAlert(targetId, message, isOk) {
  const box = el(targetId);
  box.textContent = message;
  box.className = `alert ${isOk ? 'ok' : 'err'}`;
  box.classList.remove('hidden');
  setTimeout(() => box.classList.add('hidden'), 4500);
}

function escapeHtml(str) {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function renderConnectionBanner() {
  const dot = el('connDot');
  const userText = el('connUserText');
  const targetBadge = el('connTargetBadge');
  const waBadge = el('connWaBadge');

  const user = state.connectedUser || state.config.cachedUser;
  const hostLabel = state.config.baseUrl.replace(/^https?:\/\//, '');
  targetBadge.textContent = `TNT DB (${hostLabel})`;
  waBadge.textContent = state.config.waAccountLabel
    ? `WA: ${state.config.waAccountLabel}`
    : 'WA: Belum Diisi';

  if (state.connectedUser) {
    dot.className = 'status-dot connected';
    userText.textContent = `Login: ${state.connectedUser.nama} (${state.connectedUser.email})`;
  } else if (user) {
    dot.className = 'status-dot';
    userText.textContent = `Cache: ${user.nama} (${user.email}) — Verifikasi...`;
  } else {
    dot.className = 'status-dot error';
    userText.textContent = 'Belum terhubung — isi Token PIC di ⚙️ Pengaturan';
  }
}

function populateCampaignSelects() {
  const tagSelect = el('selectTagCampaign');
  const queueSelect = el('selectQueueCampaign');

  const currentTagVal = tagSelect.value;
  const currentQueueVal = queueSelect.value;

  tagSelect.innerHTML = '<option value="">-- Pilih Campaign --</option>';
  for (const c of state.campaigns) {
    const opt = document.createElement('option');
    opt.value = String(c.id);
    opt.textContent = `${c.nama}${c.brand_nama ? ` (${c.brand_nama})` : ''}${c.status === 'selesai' ? ' [Selesai]' : ''}`;
    tagSelect.appendChild(opt);
  }
  if (currentTagVal) tagSelect.value = currentTagVal;

  queueSelect.innerHTML = '<option value="">-- Pilih Campaign TNT --</option>';
  for (const c of state.queueCampaigns) {
    const opt = document.createElement('option');
    opt.value = String(c.id);
    opt.textContent = `${c.nama}${c.brand_nama ? ` (${c.brand_nama})` : ''}`;
    queueSelect.appendChild(opt);
  }
  if (currentQueueVal) queueSelect.value = currentQueueVal;
}

function renderQueue() {
  const listEl = el('queueList');
  const badgeEl = el('queueProgressBadge');
  const btnPrev = el('btnPrev');
  const btnNext = el('btnNext');
  const btnCheck = el('btnCheckQueue');

  const total = state.queue.length;
  const current = state.queueIndex >= 0 ? state.queueIndex + 1 : 0;
  badgeEl.textContent = `${current} / ${total}`;

  btnPrev.disabled = total === 0 || state.queueIndex <= 0;
  btnNext.disabled = total === 0 || state.queueIndex >= total - 1;
  btnCheck.disabled = total === 0;

  if (total === 0) {
    listEl.innerHTML = '<div class="empty-state">Belum ada antrean. Paste nomor atau tarik dari Campaign TNT.</div>';
    return;
  }

  listEl.innerHTML = '';
  state.queue.forEach((item, idx) => {
    const ctx = state.contextsByPhone[item.phone] || null;
    const creator = ctx?.creator || null;
    const dbCount = ctx?.dbCampaigns?.length || 0;
    const waTagCount = ctx?.waTags?.length || 0;

    const div = document.createElement('div');
    div.className = `queue-item ${idx === state.queueIndex ? 'active' : ''}`;

    let waPillHtml = '';
    if (item.waStatus === 'unread') waPillHtml = '<span class="wa-pill unread">Perlu Balas</span>';
    else if (item.waStatus === 'has_chat') waPillHtml = '<span class="wa-pill has_chat">Ada Chat</span>';
    else if (item.waStatus === 'no_chat') waPillHtml = '<span class="wa-pill no_chat">Belum Chat</span>';

    const subParts = [];
    if (creator?.display_name) subParts.push(creator.display_name);
    else if (item.labelName) subParts.push(item.labelName);
    if (dbCount > 0) subParts.push(`${dbCount} campaign DB`);
    if (item.waSnippet) subParts.push(item.waSnippet);

    let vtPillHtml = '';
    if (typeof item.videosCount === 'number' && typeof item.qtyVt === 'number' && item.qtyVt > 0) {
      const cls = item.videosCount >= item.qtyVt ? 'done' : item.videosCount > 0 ? 'partial' : 'zero';
      vtPillHtml = `<span class="vt-pill ${cls}">${item.videosCount}/${item.qtyVt} VT</span>`;
    }
    const claimPillHtml = item.claimedByName
      ? `<span class="claim-pill" title="Dikunci oleh ${escapeHtml(item.claimedByName)}">🔒 ${escapeHtml(item.claimedByName.split(' ')[0])}</span>`
      : '';

    div.innerHTML = `
      <div class="queue-item-main">
        <div class="queue-item-top">
          <span class="q-phone">${escapeHtml(item.phone)}</span>
          ${creator ? `<span class="q-username">@${escapeHtml(creator.username)}</span>` : ''}
          ${vtPillHtml}
          ${claimPillHtml}
        </div>
        <div class="q-sub">${escapeHtml(subParts.join(' • ') || 'Belum ada info')}</div>
      </div>
      <div class="queue-item-right">
        ${waPillHtml}
        ${waTagCount > 0 ? `<span class="tag-count-mini">${waTagCount} Tag WA</span>` : ''}
      </div>
    `;

    div.addEventListener('click', () => openQueueIndex(idx));
    listEl.appendChild(div);
  });
}

function renderActiveContext() {
  const titleEl = el('activeTitle');
  const phoneEl = el('activePhoneText');
  const statusBar = el('chatStatusBar');
  const dirPill = el('chatDirectionPill');
  const syncInfo = el('chatSyncInfo');
  const dbBox = el('dbCreatorBox');
  const tagsList = el('waTagsList');
  const tagCountEl = el('waTagCount');

  const phone = state.activePhone;
  const ctx = phone ? state.contextsByPhone[phone] || state.activeContext : null;
  const snap = state.activeChatSnapshot;

  titleEl.textContent =
    ctx?.creator?.display_name ||
    ctx?.creator?.username ||
    snap?.headerTitle ||
    'Chat Aktif';

  phoneEl.textContent = phone ? `+${phone}` : 'Klik nomor di antrean atau buka chat di WA Web';

  // Status chat bar
  if (snap?.hasOpenChat || (ctx?.recentMessages && ctx.recentMessages.length > 0)) {
    statusBar.classList.remove('hidden');
    const lastDir = snap?.lastDirection || ctx?.recentMessages?.[ctx.recentMessages.length - 1]?.direction;
    if (lastDir === 'in') {
      dirPill.className = 'pill pill-in';
      dirPill.textContent = 'Perlu Kita Balas (Kreator Terakhir)';
    } else if (lastDir === 'out') {
      dirPill.className = 'pill pill-out';
      dirPill.textContent = 'Menunggu Balasan Kreator';
    } else {
      dirPill.className = 'pill pill-none';
      dirPill.textContent = 'Belum Ada Pesan';
    }

    const inCnt = snap?.inboundCount ?? ctx?.recentMessages?.filter((m) => m.direction === 'in').length ?? 0;
    const outCnt = snap?.outboundCount ?? ctx?.recentMessages?.filter((m) => m.direction === 'out').length ?? 0;
    syncInfo.textContent = `Chat: ${inCnt} masuk / ${outCnt} keluar`;
  } else {
    statusBar.classList.add('hidden');
  }

  // Warning Blacklist / Ghosting
  const blacklistEl = el('blacklistBanner');
  if (ctx?.has_blacklist_warning && Array.isArray(ctx.blacklist_reasons) && ctx.blacklist_reasons.length > 0) {
    blacklistEl.classList.remove('hidden');
    blacklistEl.innerHTML = `⚠️ <strong>Perhatian Kreator:</strong> ${escapeHtml(ctx.blacklist_reasons.slice(0, 2).join(' • '))}`;
  } else {
    blacklistEl.classList.add('hidden');
    blacklistEl.innerHTML = '';
  }

  // Info WA Terakhir Lintas Akun + Histori DB
  const lastWaBar = el('lastWaBanner');
  const lastWaText = el('lastWaText');
  const dbMsgBox = el('dbMessagesBox');
  const recentMsgs = ctx?.recentMessages || [];

  if (ctx?.last_wa_info || recentMsgs.length > 0) {
    lastWaBar.classList.remove('hidden');
    const info = ctx?.last_wa_info;
    const picPart = info?.pic_name ? `PIC: ${info.pic_name}` : 'PIC: -';
    const waPart = info?.wa_account ? `via ${info.wa_account}` : '';
    lastWaText.textContent = `Terakhir ${picPart} ${waPart}`.trim();
    el('btnToggleDbMessages').textContent = state.showDbMessages ? 'Tutup Histori DB' : `Histori DB (${recentMsgs.length})`;

    if (state.showDbMessages && recentMsgs.length > 0) {
      dbMsgBox.classList.remove('hidden');
      dbMsgBox.innerHTML = recentMsgs
        .map(
          (m) => `
        <div class="db-msg-item ${m.direction === 'out' ? 'out' : 'in'}">
          <div class="db-msg-meta">${m.direction === 'out' ? 'PIC' : 'Kreator'} • ${escapeHtml(m.wa_account || '')} ${m.sent_at_raw ? `• ${escapeHtml(m.sent_at_raw)}` : ''}</div>
          <div>${escapeHtml(m.message_text)}</div>
        </div>`
        )
        .join('');
    } else {
      dbMsgBox.classList.add('hidden');
    }
  } else {
    lastWaBar.classList.add('hidden');
    dbMsgBox.classList.add('hidden');
  }

  // DB Creator Match Box
  if (!phone) {
    dbBox.innerHTML = '<div class="empty-state small">Pilih nomor atau buka chat untuk mencocokkan ke Database TNT.</div>';
  } else if (ctx?.creator) {
    const cr = ctx.creator;
    const profileUrl = `${state.config.baseUrl}/creator-pool/${cr.id}`;
    const campaignsHtml =
      ctx.dbCampaigns && ctx.dbCampaigns.length > 0
        ? ctx.dbCampaigns
            .map(
              (c) => `
          <div class="db-chip">
            <div class="db-chip-top">
              <span>${escapeHtml(c.campaign_nama)}</span>
              <span class="approval-badge ${escapeHtml(c.approval)}">${escapeHtml(c.approval)}</span>
            </div>
            <div class="db-chip-meta">
              ${c.brand_nama ? `${escapeHtml(c.brand_nama)} • ` : ''}VT: ${c.videos_count}/${c.qty_vt}
              ${c.sample_progress ? ` • Sampel: ${escapeHtml(c.sample_progress)}` : ''}
            </div>
          </div>`
            )
            .join('')
        : '<div class="empty-state small">Terdaftar di Creator Pool, belum masuk listing campaign.</div>';

    dbBox.innerHTML = `
      <div class="creator-header-row">
        <div class="creator-name-block">
          <div class="creator-username">@${escapeHtml(cr.username)}</div>
          <div class="creator-display">${escapeHtml(cr.display_name || cr.nama_asli || 'Tanpa nama tampil')}</div>
        </div>
        <a href="${escapeHtml(profileUrl)}" target="_blank" class="link-btn">Profil TNT ↗</a>
      </div>
      <div class="db-campaigns-title">Pernah Ikut Campaign (DB TNT)</div>
      <div class="db-campaign-chips">${campaignsHtml}</div>
    `;
  } else if (ctx?.staging) {
    dbBox.innerHTML = `
      <div class="creator-header-row">
        <div class="creator-name-block">
          <div class="creator-username">@${escapeHtml(ctx.staging.username)} (Staging)</div>
          <div class="creator-display">${escapeHtml(ctx.staging.display_name || 'Belum dipromosikan ke Creator Pool')}</div>
        </div>
      </div>
    `;
  } else {
    dbBox.innerHTML = '<div class="empty-state small">Kreator Baru — nomor ini belum terdaftar di Database TNT.</div>';
  }

  // WA Tags List
  const waTags = ctx?.waTags || [];
  tagCountEl.textContent = `${waTags.length} tag`;

  if (waTags.length === 0) {
    tagsList.innerHTML = '<div class="empty-state small">Belum ada tag WA untuk nomor ini.</div>';
  } else {
    tagsList.innerHTML = '';
    for (const tag of waTags) {
      const card = document.createElement('div');
      card.className = 'wa-tag-card';
      const statusLabel = STATUS_LABELS[tag.status_followup] || tag.status_followup;
      const updatedShort = tag.updated_at ? new Date(tag.updated_at).toLocaleString('id-ID', { dateStyle: 'short', timeStyle: 'short' }) : '';

      card.innerHTML = `
        <div class="wa-tag-top">
          <div>
            <div class="wa-tag-campaign">${escapeHtml(tag.campaign_nama)}</div>
            <span class="wa-tag-status">${escapeHtml(statusLabel)}</span>
          </div>
          <button class="text-btn danger" data-del-id="${tag.id}" title="Hapus Tag">Hapus</button>
        </div>
        ${tag.notes ? `<div class="wa-tag-notes">${escapeHtml(tag.notes)}</div>` : ''}
        <div class="wa-tag-meta">
          PIC: ${escapeHtml(tag.last_pic_name || '-')} • WA: ${escapeHtml(tag.last_wa_account || '-')} ${updatedShort ? `• ${updatedShort}` : ''}
        </div>
      `;

      const delBtn = card.querySelector('[data-del-id]');
      delBtn.addEventListener('click', async () => {
        const res = await sendBg({ type: 'DELETE_WA_TAG', id: tag.id });
        if (res.success && state.activePhone) {
          await refreshPhonesLookup([state.activePhone]);
          renderQueue();
          renderActiveContext();
        }
      });

      tagsList.appendChild(card);
    }
  }

  renderDetectedVtLinks();
  renderVtCartBar();
}

function getSuggestedCampaignIdForVt(resolvedInfo, ctx) {
  const dbCamps = ctx?.dbCampaigns || [];
  // 1. Cocokkan product_id dari organic_videos jika ada
  if (resolvedInfo?.matched_product_campaign_ids?.length > 0) {
    const prodMatch = dbCamps.find((c) => resolvedInfo.matched_product_campaign_ids.includes(c.campaign_id));
    if (prodMatch) return String(prodMatch.campaign_id);
    return String(resolvedInfo.matched_product_campaign_ids[0]);
  }
  // 2. Prioritaskan campaign aktif di antrean jika kreator ikut & belum lengkap (< qty_vt)
  if (state.activeQueueCampaignId) {
    const activeMatch = dbCamps.find(
      (c) => c.campaign_id === Number(state.activeQueueCampaignId) && c.videos_count < Math.max(c.qty_vt, 2)
    );
    if (activeMatch) return String(activeMatch.campaign_id);
  }
  // 3. Campaign kreator mana pun yang belum lengkap
  const incomplete = dbCamps.find((c) => c.videos_count < Math.max(c.qty_vt, 2));
  if (incomplete) return String(incomplete.campaign_id);
  if (state.activeQueueCampaignId) return String(state.activeQueueCampaignId);
  if (dbCamps[0]) return String(dbCamps[0].campaign_id);
  return '';
}

function renderVtCartBar() {
  const bar = el('vtCartBar');
  const txt = el('vtCartCountText');
  if (state.vtCart.length === 0) {
    bar.classList.add('hidden');
    return;
  }
  bar.classList.remove('hidden');
  txt.textContent = `${state.vtCart.length} link di keranjang CSV`;
}

async function resolveVtInfo(rawUrl) {
  if (state.resolvedVtCache[rawUrl]) return;
  state.resolvedVtCache[rawUrl] = { loading: true };
  renderDetectedVtLinks();
  const res = await sendBg({ type: 'RESOLVE_TIKTOK_VT', url: rawUrl });
  if (res.success && res.info) {
    state.resolvedVtCache[rawUrl] = { loading: false, data: res.info };
  } else {
    state.resolvedVtCache[rawUrl] = { loading: false, error: res.error || 'Gagal cek info' };
  }
  renderDetectedVtLinks();
}

function renderDetectedVtLinks() {
  const listEl = el('detectedVtList');
  const countEl = el('vtLinksCount');
  const links = state.activeChatSnapshot?.detectedTikTokLinks || [];
  const ctx = state.activePhone ? state.contextsByPhone[state.activePhone] : null;

  countEl.textContent = `${links.length} link`;
  if (links.length === 0) {
    listEl.innerHTML = '<div class="empty-state small">Belum ada link TikTok terdeteksi di chat ini.</div>';
    return;
  }

  listEl.innerHTML = '';
  const candidateCampaigns =
    ctx?.dbCampaigns && ctx.dbCampaigns.length > 0
      ? ctx.dbCampaigns.map((c) => ({
          id: c.campaign_id,
          label: `${c.campaign_nama} (${c.videos_count}/${Math.max(c.qty_vt, 2)} VT)`,
          campaign_creator_id: c.campaign_creator_id,
        }))
      : state.campaigns.map((c) => ({
          id: c.id,
          label: `${c.nama}${c.brand_nama ? ` (${c.brand_nama})` : ''}`,
          campaign_creator_id: null,
        }));

  for (const linkItem of links) {
    const cached = state.resolvedVtCache[linkItem.url];
    const info = cached?.data || null;
    const defaultCampaignId = getSuggestedCampaignIdForVt(info, ctx);

    const card = document.createElement('div');
    card.className = 'vt-card';

    const existingBadge =
      info?.existing_videos?.length > 0
        ? `<div class="vt-badge-dup">✓ Sudah masuk: ${escapeHtml(info.existing_videos.map((v) => v.campaign_nama).join(', '))}</div>`
        : '';

    const suggestBadge =
      info?.matched_product_campaign_ids?.length > 0
        ? `<div class="vt-badge-suggest">🎯 Cocok Product ID keranjang kuning</div>`
        : '';

    const optionsHtml = candidateCampaigns
      .map(
        (c) =>
          `<option value="${c.id}" ${String(c.id) === defaultCampaignId ? 'selected' : ''}>${escapeHtml(c.label)}</option>`
      )
      .join('');

    card.innerHTML = `
      <div class="vt-card-top">
        ${info?.thumbnail_url ? `<img class="vt-thumb" src="${escapeHtml(info.thumbnail_url)}" alt="" />` : ''}
        <div class="vt-card-info">
          <a href="${escapeHtml(info?.resolved_url || linkItem.url)}" target="_blank" class="vt-url">${escapeHtml(linkItem.url)}</a>
          ${info?.title ? `<div class="vt-caption">${escapeHtml(info.title)}</div>` : ''}
          ${cached?.loading ? '<div class="hint-text">Mengurai link &amp; caption...</div>' : ''}
          ${existingBadge}
          ${suggestBadge}
        </div>
        <button class="btn btn-xs btn-outline" data-act="resolve">${info ? '↻' : 'Cek Info'}</button>
      </div>
      <div class="btn-row">
        <select class="flex-1" data-role="vt-campaign">
          <option value="">-- Pilih Campaign --</option>
          ${optionsHtml}
        </select>
        <button class="btn btn-xs btn-emerald" data-act="save">Simpan VT</button>
        <button class="btn btn-xs btn-outline" data-act="cart" title="Masukkan ke keranjang export CSV">+ CSV</button>
      </div>
    `;

    card.querySelector('[data-act="resolve"]').addEventListener('click', () => resolveVtInfo(linkItem.url));

    card.querySelector('[data-act="save"]').addEventListener('click', async () => {
      const selectEl = card.querySelector('[data-role="vt-campaign"]');
      const campaignId = Number(selectEl.value || 0);
      if (!campaignId) {
        showAlert('tagAlert', 'Pilih campaign tujuan VT terlebih dahulu.', false);
        return;
      }
      const matched = candidateCampaigns.find((c) => Number(c.id) === campaignId);
      const res = await sendBg({
        type: 'SAVE_TIKTOK_VT',
        campaignId,
        campaignCreatorId: matched?.campaign_creator_id || null,
        phone: state.activePhone,
        linkVideo: info?.resolved_url || linkItem.url,
        contentUid: info?.content_uid || null,
      });

      if (!res.success) {
        showAlert('tagAlert', res.error || 'Gagal menyimpan link VT.', false);
        return;
      }

      if (res.context && state.activePhone) {
        state.contextsByPhone[state.activePhone] = res.context;
      }
      // Perbarui angka VT di antrean lokal bila cocok
      if (state.activePhone && typeof res.videos_count === 'number') {
        const qItem = state.queue.find((q) => q.phone === state.activePhone);
        if (qItem && Number(state.activeQueueCampaignId) === campaignId) {
          qItem.videosCount = res.videos_count;
        }
      }
      delete state.resolvedVtCache[linkItem.url];
      await resolveVtInfo(linkItem.url);
      renderQueue();
      renderActiveContext();
      showAlert(
        'tagAlert',
        res.alreadyExists ? 'Link VT sudah ada di campaign tersebut.' : 'Link VT berhasil disimpan ke campaign!',
        true
      );
    });

    card.querySelector('[data-act="cart"]').addEventListener('click', async () => {
      const selectEl = card.querySelector('[data-role="vt-campaign"]');
      const campaignId = Number(selectEl.value || 0);
      const matched = candidateCampaigns.find((c) => Number(c.id) === campaignId);
      const targetUrl = info?.resolved_url || linkItem.url;
      if (state.vtCart.some((c) => c.link_video === targetUrl && Number(c.campaign_id) === campaignId)) {
        showAlert('tagAlert', 'Link ini sudah ada di keranjang CSV.', false);
        return;
      }
      state.vtCart.push({
        phone: state.activePhone || '',
        username: ctx?.creator?.username || '',
        campaign_id: campaignId || '',
        campaign_nama: matched?.label || '',
        link_video: targetUrl,
        content_uid: info?.content_uid || '',
      });
      await sendBg({ type: 'SAVE_VT_CART', items: state.vtCart });
      renderVtCartBar();
      showAlert('tagAlert', 'Link ditambahkan ke keranjang CSV.', true);
    });

    listEl.appendChild(card);
  }
}

async function refreshPhonesLookup(phones) {
  if (!phones || phones.length === 0) return;
  const res = await sendBg({ type: 'LOOKUP_PHONES', phones });
  if (res.success && res.contexts) {
    Object.assign(state.contextsByPhone, res.contexts);
  }
}

async function syncActiveChatToDb(phone, snapshot) {
  if (!phone || !snapshot?.hasOpenChat || !Array.isArray(snapshot.messages) || snapshot.messages.length === 0) {
    return;
  }
  const res = await sendBg({
    type: 'SYNC_WA_MESSAGES',
    phone,
    waAccount: state.config.waAccountLabel || 'WA Web',
    messages: snapshot.messages,
  });
  if (res.success && res.context) {
    state.contextsByPhone[phone] = res.context;
    renderActiveContext();
    renderQueue();
  }
}

async function openQueueIndex(idx) {
  if (idx < 0 || idx >= state.queue.length) return;
  state.queueIndex = idx;
  const item = state.queue[idx];
  state.activePhone = item.phone;
  renderQueue();
  renderActiveContext();

  const openRes = await sendBg({ type: 'WA_OPEN_CHAT', phone: item.phone });
  if (!openRes.success) {
    showAlert('tagAlert', openRes.error || 'Gagal membuka chat WA.', false);
    return;
  }

  if (openRes.snapshot?.hasOpenChat) {
    state.activeChatSnapshot = openRes.snapshot;
    renderActiveContext();
    await syncActiveChatToDb(item.phone, openRes.snapshot);
  }
}

async function handleSaveTag(andNext = false) {
  if (!state.activePhone) {
    showAlert('tagAlert', 'Pilih nomor atau buka chat terlebih dahulu.', false);
    return;
  }
  const campaignId = Number(el('selectTagCampaign').value || 0);
  const statusFollowup = el('selectTagStatus').value;
  const notes = el('inputTagNotes').value.trim();

  if (!campaignId) {
    showAlert('tagAlert', 'Pilih campaign terlebih dahulu.', false);
    return;
  }

  // Auto-sync chat ringan saat menyimpan tag agar histori selalu ter-update
  if (state.activeChatSnapshot?.hasOpenChat && state.activeChatSnapshot.messages?.length > 0) {
    syncActiveChatToDb(state.activePhone, state.activeChatSnapshot).catch(() => {});
  }

  const res = await sendBg({
    type: 'SAVE_WA_TAG',
    phone: state.activePhone,
    campaignId,
    statusFollowup,
    notes,
    waAccount: state.config.waAccountLabel || 'WA Web',
    lastChatDirection: state.activeChatSnapshot?.lastDirection || null,
    lastChatAt: state.activeChatSnapshot?.lastSentAtIso || null,
  });

  if (!res.success) {
    showAlert('tagAlert', res.error || 'Gagal menyimpan tag.', false);
    return;
  }

  if (res.context) {
    state.contextsByPhone[state.activePhone] = res.context;
  } else {
    await refreshPhonesLookup([state.activePhone]);
  }

  el('inputTagNotes').value = '';
  renderQueue();
  renderActiveContext();
  showAlert('tagAlert', 'Tag tersimpan ke DB TNT.', true);

  if (andNext && state.queueIndex < state.queue.length - 1) {
    await openQueueIndex(state.queueIndex + 1);
  }
}

async function verifyConnection() {
  const res = await sendBg({ type: 'VERIFY_ME' });
  if (res.success) {
    state.connectedUser = res.user;
    state.campaigns = res.campaigns || [];
    state.queueCampaigns = res.queueCampaigns || [];
    renderConnectionBanner();
    populateCampaignSelects();
    return { success: true };
  } else {
    state.connectedUser = null;
    renderConnectionBanner();
    return { success: false, error: res.error };
  }
}

async function init() {
  const cfgRes = await sendBg({ type: 'GET_CONFIG' });
  if (cfgRes.success && cfgRes.config) {
    state.config = cfgRes.config;
    el('inputWaAccount').value = state.config.waAccountLabel || '';
    el('inputPicToken').value = state.config.picToken || '';
    el('inputBaseUrl').value = state.config.baseUrl || 'https://campaign.tntkreatif.com';
  }

  const cartRes = await sendBg({ type: 'GET_VT_CART' });
  if (cartRes.success && Array.isArray(cartRes.items)) {
    state.vtCart = cartRes.items;
  }

  renderConnectionBanner();
  renderQueue();
  renderActiveContext();

  await verifyConnection();

  // Baca chat yang kebetulan sudah terbuka di WA Web
  const chatRes = await sendBg({ type: 'WA_READ_ACTIVE_CHAT' });
  if (chatRes.success && chatRes.snapshot?.hasOpenChat) {
    state.activeChatSnapshot = chatRes.snapshot;
    state.activeHeaderTitle = chatRes.snapshot.headerTitle;
    if (chatRes.snapshot.detectedPhone) {
      state.activePhone = chatRes.snapshot.detectedPhone;
      await refreshPhonesLookup([state.activePhone]);
    }
    renderActiveContext();
  }
}

// Event Listeners
el('btnToggleSettings').addEventListener('click', () => {
  el('settingsPanel').classList.toggle('hidden');
});

el('btnCloseSettings').addEventListener('click', () => {
  el('settingsPanel').classList.add('hidden');
});

el('btnSaveSettings').addEventListener('click', async () => {
  const baseUrl = el('inputBaseUrl').value;
  const picToken = el('inputPicToken').value;
  const waAccountLabel = el('inputWaAccount').value;

  await sendBg({
    type: 'SAVE_CONFIG',
    baseUrl,
    picToken,
    waAccountLabel,
  });

  state.config.baseUrl = baseUrl;
  state.config.picToken = picToken;
  state.config.waAccountLabel = waAccountLabel.trim();

  const ver = await verifyConnection();
  if (ver.success) {
    showAlert('settingsAlert', `Terkoneksi sebagai ${state.connectedUser.nama}!`, true);
  } else {
    showAlert('settingsAlert', ver.error || 'Gagal terhubung ke TNT.', false);
  }
});

// Segmented Tabs
el('tabPaste').addEventListener('click', () => {
  el('tabPaste').classList.add('active');
  el('tabCampaign').classList.remove('active');
  el('panePaste').classList.remove('hidden');
  el('paneCampaign').classList.add('hidden');
});

el('tabCampaign').addEventListener('click', () => {
  el('tabCampaign').classList.add('active');
  el('tabPaste').classList.remove('active');
  el('paneCampaign').classList.remove('hidden');
  el('panePaste').classList.add('hidden');
});

el('btnLoadPaste').addEventListener('click', async () => {
  const parsed = parseBulkInput(el('inputPasteNumbers').value);
  if (parsed.length === 0) {
    showAlert('tagAlert', 'Tidak ada nomor WA valid yang terdeteksi.', false);
    return;
  }
  state.queue = parsed;
  state.queueIndex = 0;
  renderQueue();
  await refreshPhonesLookup(parsed.map((i) => i.phone));
  renderQueue();
  await openQueueIndex(0);
});

async function loadCampaignQueue() {
  const campaignId = el('selectQueueCampaign').value;
  const approval = el('selectQueueApproval').value;
  const vtFilter = el('selectQueueVtFilter').value;
  const claimMode = el('selectQueueClaimMode').value;
  const cooldownHours = el('selectQueueCooldown').value;
  const tagStatusFilter = el('selectQueueTagStatus').value;
  const replyFilter = el('chkQueueNeedsReply').checked ? 'needs_reply' : 'all';
  if (!campaignId) {
    showAlert('tagAlert', 'Pilih campaign terlebih dahulu.', false);
    return;
  }

  state.activeQueueCampaignId = Number(campaignId);

  const res = await sendBg({
    type: 'FETCH_CAMPAIGN_QUEUE',
    campaignId,
    approval,
    vtFilter,
    claimMode,
    cooldownHours,
    tagStatusFilter,
    replyFilter,
  });

  if (!res.success) {
    showAlert('tagAlert', res.error || 'Gagal memuat list campaign.', false);
    return;
  }

  const withPhone = (res.items || []).filter((i) => Boolean(i.phone_normalized));
  state.queue = withPhone.map((i) => {
    if (i.context) state.contextsByPhone[i.phone_normalized] = i.context;
    return {
      phone: i.phone_normalized,
      labelName: i.display_name || i.username,
      campaignCreatorId: i.campaign_creator_id,
      qtyVt: i.qty_vt,
      videosCount: i.videos_count,
      claimedByName: i.wa_claimed_by_name,
      waStatus: null,
      waSnippet: null,
      waTimestamp: null,
    };
  });

  state.queueIndex = state.queue.length > 0 ? 0 : -1;
  renderQueue();
  if (state.queue.length > 0) {
    await openQueueIndex(0);
  } else {
    showAlert('tagAlert', 'Tidak ada kreator yang cocok dengan filter antrean.', false);
  }
}

el('btnLoadCampaignQueue').addEventListener('click', loadCampaignQueue);

el('btnClaimBatch').addEventListener('click', async () => {
  const campaignId = Number(el('selectQueueCampaign').value || 0);
  if (!campaignId) {
    showAlert('tagAlert', 'Pilih campaign terlebih dahulu.', false);
    return;
  }
  const res = await sendBg({
    type: 'CLAIM_CAMPAIGN_QUEUE',
    action: 'claim',
    campaignId,
    limit: 20,
    approval: el('selectQueueApproval').value,
    vtFilter: el('selectQueueVtFilter').value,
    cooldownHours: Number(el('selectQueueCooldown').value || 0),
    tagStatusFilter: el('selectQueueTagStatus').value,
    replyFilter: el('chkQueueNeedsReply').checked ? 'needs_reply' : 'all',
  });
  if (!res.success) {
    showAlert('tagAlert', res.error || 'Gagal mengunci antrean.', false);
    return;
  }
  const count = res.claimedIds?.length || 0;
  if (count === 0) {
    showAlert('tagAlert', 'Tidak ada antrean kosong yang bisa dikunci.', false);
    return;
  }
  el('selectQueueClaimMode').value = 'mine';
  showAlert('tagAlert', `${count} antrean dikunci untuk Anda selama 4 jam.`, true);
  await loadCampaignQueue();
});

el('btnReleaseClaim').addEventListener('click', async () => {
  const campaignId = Number(el('selectQueueCampaign').value || 0);
  if (!campaignId) return;
  const res = await sendBg({
    type: 'CLAIM_CAMPAIGN_QUEUE',
    action: 'release',
    campaignId,
  });
  if (res.success) {
    showAlert('tagAlert', `${res.releasedCount || 0} kunci antrean dilepas.`, true);
    if (el('selectQueueClaimMode').value === 'mine') {
      el('selectQueueClaimMode').value = 'all';
    }
    await loadCampaignQueue();
  }
});

el('btnToggleDbMessages').addEventListener('click', () => {
  state.showDbMessages = !state.showDbMessages;
  renderActiveContext();
});

el('btnInsertQuickReply').addEventListener('click', async () => {
  const key = el('selectQuickReply').value;
  const ctx = state.activePhone ? state.contextsByPhone[state.activePhone] : null;
  const nama = ctx?.creator?.display_name || ctx?.creator?.username || state.activeChatSnapshot?.headerTitle || 'Kak';
  const activeCamp = state.campaigns.find((c) => Number(c.id) === Number(state.activeQueueCampaignId));
  const campName = activeCamp?.nama || 'campaign ini';

  const templates = {
    va: `Halo ${nama}, mau follow up untuk checkout & nomor VA ${campName} ya kak. Kalau sudah checkout bisa langsung infoin agar segera diproses tim kami 🙏`,
    sampel: `Halo ${nama}, mau konfirmasi paket sampel ${campName} apakah sudah diterima dengan baik kak? Kabari ya kalau sudah sampai 🙏`,
    vt_all: `Halo ${nama}, mengingatkan untuk setoran 2 link VT ${campName} ya kak. Jika sudah upload, boleh langsung kirim link-nya di chat ini agar tim kami catat 🙏`,
    vt_one: `Halo ${nama}, terima kasih 1 VT ${campName} sudah masuk! Ditunggu 1 link VT lagi ya kak, boleh langsung kirim di chat ini 🙏`,
    overdue: `Halo ${nama}, kami follow up terkait kelanjutan VT ${campName} yang melewati batas waktu. Mohon kabarnya ya kak apabila ada kendala 🙏`,
  };
  const text = templates[key] || templates.vt_all;
  const res = await sendBg({ type: 'WA_INSERT_DRAFT', text });
  if (!res.success) {
    showAlert('tagAlert', res.error || 'Gagal mengisi pesan ke WA Web.', false);
  }
});

el('btnExportVtCart').addEventListener('click', () => {
  if (state.vtCart.length === 0) return;
  const headers = ['phone', 'username', 'campaign_id', 'campaign_nama', 'link_video', 'content_uid'];
  const csvEscape = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;
  const rows = [
    headers.join(','),
    ...state.vtCart.map((r) => headers.map((h) => csvEscape(r[h])).join(',')),
  ];
  const blob = new Blob([rows.join('\n')], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `vt-collected-${new Date().toISOString().slice(0, 10)}.csv`;
  a.click();
  URL.revokeObjectURL(url);
});

el('btnClearVtCart').addEventListener('click', async () => {
  state.vtCart = [];
  await sendBg({ type: 'SAVE_VT_CART', items: [] });
  renderVtCartBar();
});

async function handleSearchCreator() {
  const q = el('inputSearchCreator').value.trim();
  const box = el('searchCreatorResults');
  if (q.length < 2) {
    box.classList.add('hidden');
    box.innerHTML = '';
    return;
  }

  box.classList.remove('hidden');
  box.innerHTML = '<div class="empty-state small">Mencari kreator...</div>';

  const res = await sendBg({ type: 'SEARCH_CREATORS', query: q });
  if (!res.success) {
    box.innerHTML = `<div class="empty-state small">${escapeHtml(res.error || 'Gagal mencari.')}</div>`;
    return;
  }

  const items = res.items || [];
  if (items.length === 0) {
    box.innerHTML = '<div class="empty-state small">Tidak ditemukan kreator dengan kata kunci tersebut.</div>';
    return;
  }

  box.innerHTML = '';
  for (const item of items) {
    const row = document.createElement('div');
    row.className = 'search-result-item';
    const hasPhone = Boolean(item.phone_normalized);
    row.innerHTML = `
      <div style="min-width:0;flex:1;">
        <div style="font-weight:700;color:#1d4ed8;">@${escapeHtml(item.username)} ${item.source === 'staging' ? '<span style="color:#64748b;font-weight:500;">(Staging)</span>' : ''}</div>
        <div style="color:#475569;font-size:10.5px;">${escapeHtml(item.display_name || '-')} • ${hasPhone ? `+${escapeHtml(item.phone_normalized)}` : 'Tanpa WA'}</div>
      </div>
      ${hasPhone ? '<button class="btn btn-xs btn-emerald">Buka Chat</button>' : '<span class="hint-text">No WA</span>'}
    `;
    const btn = row.querySelector('button');
    if (btn) {
      btn.addEventListener('click', async () => {
        state.activePhone = item.phone_normalized;
        await refreshPhonesLookup([item.phone_normalized]);
        renderActiveContext();
        await sendBg({ type: 'WA_OPEN_CHAT', phone: item.phone_normalized });
      });
    }
    box.appendChild(row);
  }
}

el('btnSearchCreator').addEventListener('click', handleSearchCreator);
el('inputSearchCreator').addEventListener('keydown', (e) => {
  if (e.key === 'Enter') handleSearchCreator();
});

el('btnClearQueue').addEventListener('click', () => {
  state.queue = [];
  state.queueIndex = -1;
  renderQueue();
});

el('btnPrev').addEventListener('click', () => {
  if (state.queueIndex > 0) openQueueIndex(state.queueIndex - 1);
});

el('btnNext').addEventListener('click', () => {
  if (state.queueIndex < state.queue.length - 1) openQueueIndex(state.queueIndex + 1);
});

el('btnCheckQueue').addEventListener('click', async () => {
  if (state.queue.length === 0) return;
  el('checkProgressRow').classList.remove('hidden');
  el('checkProgressText').textContent = `Mengecek 0 / ${state.queue.length}...`;
  await sendBg({
    type: 'WA_CHECK_QUEUE_BATCH',
    phones: state.queue.map((i) => i.phone),
  });
});

el('btnStopCheck').addEventListener('click', async () => {
  await sendBg({ type: 'WA_STOP_CHECK_QUEUE' });
});

el('btnManualSyncChat').addEventListener('click', async () => {
  const res = await sendBg({ type: 'WA_READ_ACTIVE_CHAT' });
  if (res.success && res.snapshot?.hasOpenChat) {
    state.activeChatSnapshot = res.snapshot;
    const targetPhone = res.snapshot.detectedPhone || state.activePhone;
    if (targetPhone) {
      state.activePhone = targetPhone;
      await syncActiveChatToDb(targetPhone, res.snapshot);
      showAlert('tagAlert', 'Chat berhasil disinkronkan ke DB TNT.', true);
    } else {
      showAlert('tagAlert', 'Nomor WA tidak terdeteksi di header. Pilih dari antrean.', false);
    }
  }
});

el('btnSaveTag').addEventListener('click', () => handleSaveTag(false));
el('btnSaveAndNext').addEventListener('click', () => handleSaveTag(true));

// Listen event real-time dari content.js (via background.js)
chrome.runtime.onMessage.addListener((msg) => {
  if (msg.type === 'WA_CHAT_UPDATED' && msg.snapshot) {
    state.activeChatSnapshot = msg.snapshot;
    state.activeHeaderTitle = msg.snapshot.headerTitle;
    const phone = msg.snapshot.detectedPhone || state.activePhone;
    if (phone) {
      state.activePhone = phone;
      refreshPhonesLookup([phone]).then(() => {
        renderActiveContext();
        syncActiveChatToDb(phone, msg.snapshot);
      });
    } else {
      renderActiveContext();
    }
  }

  if (msg.type === 'WA_QUEUE_CHECK_PROGRESS') {
    if (msg.done) {
      el('checkProgressRow').classList.add('hidden');
      renderQueue();
      return;
    }
    el('checkProgressText').textContent = `Mengecek ${msg.index + 1} / ${msg.total}...`;
    const found = state.queue.find((q) => q.phone === msg.phone);
    if (found) {
      found.waStatus = msg.waStatus;
      found.waSnippet = msg.snippet;
      found.waTimestamp = msg.timestamp;
      renderQueue();
    }
  }
});

init();
