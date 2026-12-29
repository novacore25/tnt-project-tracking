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
  autoBackupStatusByPhone: {},
  contextsByPhone: {},
  resolvedVtCache: {},
  vtCart: [],
  showDbMessages: false,
  blastTemplates: [
    {
      id: 'tpl_1',
      active: true,
      text: '{Halo|Hai} kak {username}, mengingatkan untuk follow up {campaign} ya kak. Ditunggu kabarnya 🙏',
    },
    {
      id: 'tpl_2',
      active: true,
      text: '{Permisi|Halo} kak {username}, mau follow up kelanjutan {campaign} (kurang {sisa_vt} VT lagi). Boleh kabari ya kak 🙏',
    },
  ],
  blastVarOverrides: {},
  blastActiveTextareaIdx: 0,
  blastStatusByPhone: {},
  blastRunning: false,
  blastPaused: false,
  blastStopRequested: false,
  miniExcelRows: [
    { username: '', phone: '' },
    { username: '', phone: '' },
    { username: '', phone: '' },
  ],
  inpageUiEnabled: true,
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
    let phone = null;
    let labelName = '';

    // 1. Jika hasil copy-paste tabel (Tab / Pipe / Koma / >= 2 spasi), pisahkan kolom dulu agar angka di username (mis. Siska285) tidak menyatu dengan nomor WA
    const cols = line.split(/\t|\||,|(?:\s{2,})/).map((s) => s.trim()).filter(Boolean);
    if (cols.length >= 2) {
      const phoneColIdx = cols.findIndex((c) => !/[a-zA-Z]/.test(c) && Boolean(normalizePhone(c)));
      if (phoneColIdx !== -1) {
        phone = normalizePhone(cols[phoneColIdx]);
        labelName = cols
          .filter((_, idx) => idx !== phoneColIdx)
          .join(' ')
          .replace(/\s+/g, ' ')
          .trim();
      }
    }

    // 2. Fallback untuk 1 baris bebas (mis. "Budi 08123456789")
    if (!phone) {
      const m = line.match(/(?:^|[^a-zA-Z0-9_])(\+?\d[\d \-().]{7,20}\d)(?=$|[^a-zA-Z0-9_])/);
      if (!m) continue;
      phone = normalizePhone(m[1]);
      if (!phone) continue;
      labelName = line
        .replace(m[1], ' ')
        .replace(/[\t|,:-]+/g, ' ')
        .replace(/\s+/g, ' ')
        .trim();
    }

    if (!phone || seen.has(phone)) continue;
    seen.add(phone);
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

const EXT_BUILD_DATE = '29 Des 2026';

function compareSemver(a, b) {
  const pa = String(a || '0.0.0').split('.').map((n) => parseInt(n, 10) || 0);
  const pb = String(b || '0.0.0').split('.').map((n) => parseInt(n, 10) || 0);
  for (let i = 0; i < 3; i++) {
    if ((pa[i] || 0) < (pb[i] || 0)) return -1;
    if ((pa[i] || 0) > (pb[i] || 0)) return 1;
  }
  return 0;
}

function renderConnectionBanner() {
  const dot = el('connDot');
  const userText = el('connUserText');
  const targetBadge = el('connTargetBadge');
  const waBadge = el('connWaBadge');
  const versionBadge = el('connVersionBadge');
  const updateNotice = el('bannerUpdateNotice');
  const quickWaBar = el('quickWaLabelBar');
  const loginRow = el('bannerLoginRow');

  const localVer = chrome?.runtime?.getManifest?.()?.version || '1.5.0';
  const latestVer = state.latestExtensionVersion || null;
  const isOutdated = Boolean(latestVer && compareSemver(localVer, latestVer) < 0);

  if (versionBadge) {
    versionBadge.textContent = `v${localVer} • ${EXT_BUILD_DATE}`;
    versionBadge.classList.toggle('outdated', isOutdated);
  }
  if (updateNotice) {
    if (isOutdated) {
      updateNotice.textContent = `⚠️ Update baru v${latestVer} tersedia! Klik UPDATE-EXT.bat lalu Reload ekstensi di chrome://extensions.`;
      updateNotice.classList.remove('hidden');
    } else {
      updateNotice.classList.add('hidden');
    }
  }
  if (quickWaBar) {
    const needsWaLabel = Boolean(state.connectedUser && !state.config.waAccountLabel);
    quickWaBar.classList.toggle('hidden', !needsWaLabel);
  }

  const user = state.connectedUser || state.config.cachedUser;
  const hostLabel = state.config.baseUrl.replace(/^https?:\/\//, '');
  targetBadge.textContent = `TNT DB (${hostLabel})`;
  waBadge.textContent = state.config.waAccountLabel
    ? `WA: ${state.config.waAccountLabel}`
    : 'WA: Belum Diisi';

  if (state.connectedUser) {
    dot.className = 'status-dot connected';
    userText.textContent = `Login: ${state.connectedUser.nama} (${state.connectedUser.email})`;
    if (loginRow) loginRow.classList.add('hidden');
  } else if (user) {
    dot.className = 'status-dot';
    userText.textContent = `Cache: ${user.nama} (${user.email}) — Verifikasi...`;
    if (loginRow) loginRow.classList.remove('hidden');
  } else {
    dot.className = 'status-dot error';
    userText.textContent = 'Belum terhubung — Login Google TNT atau isi Token PIC di ⚙️';
    if (loginRow) loginRow.classList.remove('hidden');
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

  const blastAutoTagSel = el('selectBlastAutoTagCampaign');
  if (blastAutoTagSel) {
    const prevVal = blastAutoTagSel.value;
    blastAutoTagSel.innerHTML = '<option value="">-- Tidak Auto-Tag --</option>';
    for (const c of state.campaigns) {
      const opt = document.createElement('option');
      opt.value = String(c.id);
      opt.textContent = `${c.nama}${c.brand_nama ? ` (${c.brand_nama})` : ''}`;
      blastAutoTagSel.appendChild(opt);
    }
    if (prevVal) blastAutoTagSel.value = prevVal;
  }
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

  if (typeof renderBlastQueueList === 'function') {
    renderBlastQueueList();
    renderBlastVarsAndPreview();
  }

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

  // Indikator pasif Auto-Backup Chat (Opsi A: hanya nomor terdaftar DB TNT)
  const backupBadge = el('autoBackupBadge');
  if (backupBadge) {
    const bState = phone ? state.autoBackupStatusByPhone[phone] : null;
    if (snap?.isGroupChat) {
      backupBadge.className = 'auto-backup-pill skipped';
      backupBadge.textContent = '⏭ Chat Grup';
      backupBadge.title = 'Chat grup tidak ikut di-backup ke server TNT.';
    } else if (snap?.isSelfChat) {
      backupBadge.className = 'auto-backup-pill skipped';
      backupBadge.textContent = '⏭ Chat Pribadi';
      backupBadge.title = 'Chat ke diri sendiri tidak ikut di-backup.';
    } else if (!phone) {
      backupBadge.className = 'auto-backup-pill';
      backupBadge.textContent = '☁️ Auto-Backup';
      backupBadge.title = 'Histori chat kreator DB TNT otomatis di-backup ke server saat chat dibuka.';
    } else if (bState?.status === 'skipped_unknown') {
      backupBadge.className = 'auto-backup-pill skipped';
      backupBadge.textContent = '🔒 Belum di DB TNT';
      backupBadge.title = 'Nomor belum terdaftar di DB TNT — dilewati demi privasi. Setelah masuk DB/di-tag, buka lagi chat untuk auto-backup.';
    } else if (bState?.status === 'synced' || bState?.status === 'up_to_date') {
      backupBadge.className = 'auto-backup-pill synced';
      backupBadge.textContent = bState.inserted > 0 ? `✓ Ter-backup (+${bState.inserted})` : '✓ Ter-backup';
      backupBadge.title = 'Histori chat otomatis tersimpan permanen di server TNT.';
    } else if (ctx?.creator || ctx?.staging || (ctx?.waTags && ctx.waTags.length > 0)) {
      backupBadge.className = 'auto-backup-pill synced';
      backupBadge.textContent = '☁️ Auto-Backup Aktif';
      backupBadge.title = 'Nomor terdaftar di DB TNT — histori chat otomatis tersimpan ke server.';
    } else {
      backupBadge.className = 'auto-backup-pill';
      backupBadge.textContent = '☁️ Auto-Backup';
      backupBadge.title = 'Histori chat kreator DB TNT otomatis di-backup ke server saat chat dibuka.';
    }
  }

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
  const formatRp = (num) => {
    const n = Number(num || 0);
    if (!n || n <= 0) return 'Rp 0';
    return `Rp ${n.toLocaleString('id-ID')}`;
  };
  if (!phone) {
    dbBox.innerHTML = '<div class="empty-state small">Pilih nomor atau buka chat untuk mencocokkan ke Database TNT.</div>';
  } else if (ctx?.creator) {
    const creatorsList = Array.isArray(ctx.creators) && ctx.creators.length > 0 ? ctx.creators : [ctx.creator];
    const hasMulti = creatorsList.length > 1;
    const campaignsHtml =
      ctx.dbCampaigns && ctx.dbCampaigns.length > 0
        ? ctx.dbCampaigns
            .map((c) => {
              const pay = c.payment_summary || null;
              const feeStr = Number(c.price || 0) > 0 ? formatRp(c.price) : null;
              const proofs = Array.isArray(pay?.bukti_transfer_urls) ? pay.bukti_transfer_urls : [];
              let payBadgeHtml = '';
              if (pay?.status === 'paid') {
                const paidTxt = pay.total_paid > 0 ? `Lunas (${formatRp(pay.total_paid)})` : 'Lunas';
                payBadgeHtml = `<span class="pay-badge paid">✅ ${escapeHtml(paidTxt)}</span>`;
              } else if (pay?.status === 'in_progress') {
                payBadgeHtml = `<span class="pay-badge pending">⏳ Diajukan (${escapeHtml(formatRp(pay.total_pending))})</span>`;
              } else {
                payBadgeHtml = `<span class="pay-badge unpaid">⚪ Belum Bayar</span>`;
              }
              const proofsHtml = proofs
                .map(
                  (p, idx) =>
                    `<a href="${escapeHtml(p.url)}" target="_blank" class="pay-proof-link" title="${escapeHtml(p.label || 'Bukti Transfer')}">🧾 Bukti${proofs.length > 1 ? ` #${idx + 1}` : ''} ↗</a>`
                )
                .join('');
              return `
          <div class="db-chip">
            <div class="db-chip-top">
              <span>${escapeHtml(c.campaign_nama)}</span>
              <span class="approval-badge ${escapeHtml(c.approval)}">${escapeHtml(c.approval)}</span>
            </div>
            <div class="db-chip-meta">
              ${hasMulti && c.creator_username ? `<strong>@${escapeHtml(c.creator_username)}</strong> • ` : ''}${c.brand_nama ? `${escapeHtml(c.brand_nama)} • ` : ''}VT: ${c.videos_count}/${c.qty_vt}${feeStr ? ` • Fee: <strong>${escapeHtml(feeStr)}</strong>` : ''}
              ${c.sample_progress ? ` • Sampel: ${escapeHtml(c.sample_progress)}` : ''}
            </div>
            <div class="db-chip-pay">
              ${payBadgeHtml}
              ${proofsHtml}
            </div>
          </div>`;
            })
            .join('')
        : '<div class="empty-state small">Terdaftar di Creator Pool, belum masuk listing campaign.</div>';

    const creatorsHeaderHtml = creatorsList
      .map((cr) => {
        const profileUrl = `${state.config.baseUrl}/creator-pool/${cr.id}`;
        return `
          <div class="creator-header-row" style="margin-bottom:4px;">
            <div class="creator-name-block">
              <div class="creator-username">@${escapeHtml(cr.username)}</div>
              <div class="creator-display">${escapeHtml(cr.display_name || cr.nama_asli || 'Tanpa nama tampil')}</div>
            </div>
            <a href="${escapeHtml(profileUrl)}" target="_blank" class="link-btn">Profil TNT ↗</a>
          </div>
        `;
      })
      .join('');

    dbBox.innerHTML = `
      ${creatorsHeaderHtml}
      <div class="db-campaigns-title">Pernah Ikut Campaign (DB TNT)${hasMulti ? ` (${creatorsList.length} Akun di Nomor Ini)` : ''}</div>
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

  // Setelah tag tersimpan ke DB, langsung picu auto-backup agar kreator baru pun langsung ter-backup
  if (
    state.activeChatSnapshot?.hasOpenChat &&
    !state.activeChatSnapshot.isGroupChat &&
    !state.activeChatSnapshot.isSelfChat &&
    state.activeChatSnapshot.messages?.length > 0
  ) {
    syncActiveChatToDb(state.activePhone, state.activeChatSnapshot).catch(() => {});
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
    state.latestExtensionVersion = res.latestExtensionVersion || null;
    state.latestReleaseDate = res.latestReleaseDate || null;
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
    if (state.config.activePairingCode) {
      setPairingButtonsVisible(true);
      startSidepanelPairingWatch(state.config.activePairingCode);
    }
  }

  const cartRes = await sendBg({ type: 'GET_VT_CART' });
  if (cartRes.success && Array.isArray(cartRes.items)) {
    state.vtCart = cartRes.items;
  }

  const tplRes = await sendBg({ type: 'GET_BLAST_TEMPLATES' });
  if (tplRes.success && Array.isArray(tplRes.templates) && tplRes.templates.length > 0) {
    state.blastTemplates = tplRes.templates;
  }

  const inpageRes = await sendBg({ type: 'GET_INPAGE_ENABLED' });
  if (inpageRes.success) {
    state.inpageUiEnabled = inpageRes.enabled !== false;
  }
  renderInpageUiToggle();

  renderConnectionBanner();
  renderMiniExcelTable();
  renderQueue();
  renderActiveContext();
  renderBlastTab();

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

function renderInpageUiToggle() {
  const btn = el('btnToggleInpageUi');
  if (!btn) return;
  btn.textContent = state.inpageUiEnabled ? 'UI WA: ON' : 'UI WA: OFF';
  btn.className = `meta-pill meta-toggle ${state.inpageUiEnabled ? 'on' : 'off'}`;
}

el('btnToggleInpageUi').addEventListener('click', async () => {
  const next = !state.inpageUiEnabled;
  const res = await sendBg({ type: 'SET_INPAGE_ENABLED', enabled: next });
  if (res.success) {
    state.inpageUiEnabled = next;
    renderInpageUiToggle();
  }
});

// Event Listeners
async function triggerGoogleLogin() {
  await sendBg({ type: 'OPEN_TNT_LOGIN' });
  showAlert(
    'settingsAlert',
    'Tab login campaign.tntkreatif.com dibuka. Setelah login Google selesai, ekstensi akan otomatis terhubung.',
    true
  );
}

let pairingCreateInFlight = false;
let sidepanelPairingTimer = null;

function stopSidepanelPairingWatch() {
  if (sidepanelPairingTimer) {
    clearInterval(sidepanelPairingTimer);
    sidepanelPairingTimer = null;
  }
}

function setPairingButtonsVisible(visible) {
  el('btnCheckPairingBanner')?.classList.toggle('hidden', !visible);
  el('btnCheckPairingSettings')?.classList.toggle('hidden', !visible);
}

function applyAuthSuccess(data, picToken) {
  if (!data?.user) return;
  stopSidepanelPairingWatch();
  setPairingButtonsVisible(false);
  state.config.activePairingCode = '';
  state.connectedUser = data.user;
  state.campaigns = data.campaigns || [];
  state.queueCampaigns = data.queueCampaigns || [];
  if (data.latestExtensionVersion) {
    state.latestExtensionVersion = data.latestExtensionVersion;
  }
  if (picToken) {
    state.config.picToken = picToken;
    const inp = el('inputPicToken');
    if (inp) inp.value = picToken;
  }
  renderConnectionBanner();
  populateCampaignSelects();
  showAlert('settingsAlert', `Berhasil terhubung sebagai ${state.connectedUser.nama}!`, true);
  if (state.activePhone) {
    refreshPhonesLookup([state.activePhone]).then(() => renderActiveContext());
  }
}

async function triggerCheckPairingNow(btnEl) {
  const orig = btnEl?.textContent || '';
  if (btnEl) {
    btnEl.disabled = true;
    btnEl.textContent = '⏳ Mengecek...';
  }
  try {
    const res = await sendBg({ type: 'CHECK_PAIRING_STATUS', code: state.config.activePairingCode || '' });
    if (res?.status === 'approved' && res?.data?.user) {
      applyAuthSuccess(res.data, res.picToken);
      return;
    }
    if (res?.status === 'pending') {
      showAlert('settingsAlert', 'Link masih menunggu persetujuan. Klik "Hubungkan Ekstensi WA" di tab browser yang lain.', false);
    } else if (res?.status === 'expired') {
      setPairingButtonsVisible(false);
      state.config.activePairingCode = '';
      showAlert('settingsAlert', 'Link login sudah kedaluwarsa. Klik "Salin Link Login" lagi.', false);
    } else if (res?.status === 'none') {
      setPairingButtonsVisible(false);
      showAlert('settingsAlert', 'Belum ada link login aktif. Klik "Salin Link Login" terlebih dahulu.', false);
    } else if (!res?.success) {
      showAlert('settingsAlert', res?.error || 'Gagal mengecek status link login.', false);
    }
  } finally {
    if (btnEl) {
      btnEl.disabled = false;
      btnEl.textContent = orig;
    }
  }
}

function startSidepanelPairingWatch(code) {
  stopSidepanelPairingWatch();
  const startedAt = Date.now();
  sidepanelPairingTimer = setInterval(async () => {
    if (Date.now() - startedAt > 10 * 60 * 1000) {
      stopSidepanelPairingWatch();
      return;
    }
    const res = await sendBg({ type: 'CHECK_PAIRING_STATUS', code });
    if (res?.status === 'approved' && res?.data?.user) {
      applyAuthSuccess(res.data, res.picToken);
    } else if (res?.status === 'expired') {
      stopSidepanelPairingWatch();
    } else if (res?.status === 'consumed') {
      await verifyConnection();
      stopSidepanelPairingWatch();
    }
  }, 2000);
}

async function triggerCopyLoginLink(btnEl) {
  if (pairingCreateInFlight) return;
  pairingCreateInFlight = true;
  const orig = btnEl?.textContent || '';
  if (btnEl) {
    btnEl.disabled = true;
    btnEl.textContent = '⏳ Membuat link...';
  }
  try {
    const res = await sendBg({ type: 'CREATE_PAIRING_LINK' });
    if (!res?.success || !res?.loginUrl) {
      showAlert('settingsAlert', res?.error || 'Gagal membuat link login.', false);
      return;
    }
    await navigator.clipboard.writeText(res.loginUrl);
    if (btnEl) btnEl.textContent = '✅ Link Disalin!';
    const userText = el('connUserText');
    if (userText && !state.connectedUser) {
      userText.textContent = 'Link disalin! Paste di profil Chrome lain & klik Hubungkan...';
    }
    showAlert(
      'settingsAlert',
      'Link login disalin! Paste & buka di profil Chrome yang login akun Google TNT, lalu klik Hubungkan.',
      true
    );
    state.config.activePairingCode = res.code;
    setPairingButtonsVisible(true);
    startSidepanelPairingWatch(res.code);
    setTimeout(() => {
      if (btnEl) btnEl.textContent = orig;
    }, 3500);
  } catch (err) {
    showAlert('settingsAlert', err?.message || 'Gagal menyalin link login.', false);
    if (btnEl) btnEl.textContent = orig;
  } finally {
    pairingCreateInFlight = false;
    if (btnEl) btnEl.disabled = false;
  }
}

el('btnGoogleLoginBanner')?.addEventListener('click', triggerGoogleLogin);
el('btnGoogleLoginSettings')?.addEventListener('click', triggerGoogleLogin);
el('btnCopyLoginBanner')?.addEventListener('click', (e) => triggerCopyLoginLink(e.currentTarget));
el('btnCopyLoginSettings')?.addEventListener('click', (e) => triggerCopyLoginLink(e.currentTarget));
el('btnCheckPairingBanner')?.addEventListener('click', (e) => triggerCheckPairingNow(e.currentTarget));
el('btnCheckPairingSettings')?.addEventListener('click', (e) => triggerCheckPairingNow(e.currentTarget));

el('btnLogoutExtension')?.addEventListener('click', async () => {
  await sendBg({ type: 'LOGOUT_TNT' });
  state.connectedUser = null;
  state.config.cachedUser = null;
  state.config.picToken = '';
  state.campaigns = [];
  state.queueCampaigns = [];
  if (el('inputPicToken')) el('inputPicToken').value = '';
  renderConnectionBanner();
  populateCampaignSelects();
  renderActiveContext();
  showAlert('settingsAlert', 'Akun diputus. Silakan Login Google atau Salin Link Login untuk menghubungkan akun lain.', true);
});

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

function renderMiniExcelTable() {
  const tbody = el('miniExcelBody');
  if (!tbody) return;
  if (!Array.isArray(state.miniExcelRows) || state.miniExcelRows.length === 0) {
    state.miniExcelRows = [{ username: '', phone: '' }];
  }

  tbody.innerHTML = '';
  state.miniExcelRows.forEach((row, idx) => {
    const tr = document.createElement('tr');
    tr.innerHTML = `
      <td class="mini-excel-idx">${idx + 1}</td>
      <td><input type="text" class="mini-excel-input" data-col="username" placeholder="@username..." value="${escapeHtml(row.username || '')}" /></td>
      <td><input type="text" class="mini-excel-input" data-col="phone" placeholder="0812..." value="${escapeHtml(row.phone || '')}" /></td>
      <td><button type="button" class="mini-excel-del" title="Hapus baris">×</button></td>
    `;

    const uInput = tr.querySelector('[data-col="username"]');
    const pInput = tr.querySelector('[data-col="phone"]');

    uInput.addEventListener('input', (e) => {
      state.miniExcelRows[idx].username = e.target.value;
    });
    pInput.addEventListener('input', (e) => {
      state.miniExcelRows[idx].phone = e.target.value;
    });

    const handleCellPaste = (colName) => (e) => {
      const pasted = e.clipboardData?.getData('text') || '';
      if (!pasted.includes('\n') && !pasted.includes('\t')) return;
      e.preventDefault();
      const lines = pasted.split(/\r?\n/).map((l) => l.trimEnd()).filter(Boolean);
      lines.forEach((line, offset) => {
        const targetIdx = idx + offset;
        while (state.miniExcelRows.length <= targetIdx) {
          state.miniExcelRows.push({ username: '', phone: '' });
        }
        if (line.includes('\t')) {
          const parts = line.split('\t').map((s) => s.trim());
          state.miniExcelRows[targetIdx].username = parts[0] || '';
          state.miniExcelRows[targetIdx].phone = parts[1] || '';
        } else {
          state.miniExcelRows[targetIdx][colName] = line.trim();
        }
      });
      renderMiniExcelTable();
    };

    uInput.addEventListener('paste', handleCellPaste('username'));
    pInput.addEventListener('paste', handleCellPaste('phone'));

    tr.querySelector('.mini-excel-del').addEventListener('click', () => {
      state.miniExcelRows.splice(idx, 1);
      renderMiniExcelTable();
    });

    tbody.appendChild(tr);
  });
}

el('inputPasteNumbers').addEventListener('input', () => {
  const raw = el('inputPasteNumbers').value.trim();
  if (!raw) return;
  const parsed = parseBulkInput(raw);
  if (parsed.length > 0) {
    state.miniExcelRows = parsed.map((p) => ({
      username: p.labelName || '',
      phone: p.phone,
    }));
    renderMiniExcelTable();
  }
});

el('btnAddExcelRow').addEventListener('click', () => {
  state.miniExcelRows.push({ username: '', phone: '' });
  renderMiniExcelTable();
});

el('btnLoadPaste').addEventListener('click', async () => {
  const seen = new Set();
  const parsed = [];
  for (const r of state.miniExcelRows) {
    const phone = normalizePhone(r.phone);
    if (!phone || seen.has(phone)) continue;
    seen.add(phone);
    const uname = (r.username || '').trim();
    parsed.push({
      phone,
      labelName: uname.length >= 1 ? uname : null,
      waStatus: null,
      waSnippet: null,
      waTimestamp: null,
    });
  }

  if (parsed.length === 0) {
    showAlert('tagAlert', 'Tidak ada nomor WA valid di tabel. Isi kolom No. WhatsApp terlebih dahulu.', false);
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

// ==========================================
// TAB BLAST WA (MULTI-TEMPLATE & BATCH)
// ==========================================

function switchMainMode(mode) {
  const isBlast = mode === 'blast';
  el('navModeFollowup').classList.toggle('active', !isBlast);
  el('navModeBlast').classList.toggle('active', isBlast);
  el('viewFollowup').classList.toggle('hidden', isBlast);
  el('viewBlast').classList.toggle('hidden', !isBlast);
  if (isBlast) {
    renderBlastTab();
  }
}

el('navModeFollowup').addEventListener('click', () => switchMainMode('followup'));
el('navModeBlast').addEventListener('click', () => switchMainMode('blast'));
el('btnBlastGoToQueue').addEventListener('click', () => switchMainMode('followup'));

function extractDetectedVariables() {
  const vars = new Set();
  const active = state.blastTemplates.filter((t) => t.active && t.text.trim());
  const regex = /\{([^{}|]+)\}/g;
  for (const tpl of active) {
    let m;
    while ((m = regex.exec(tpl.text)) !== null) {
      const key = m[1].trim();
      if (key) vars.add(key);
    }
  }
  return Array.from(vars);
}

function getActiveCampaignDisplayName() {
  if (state.blastVarOverrides.campaign !== undefined && state.blastVarOverrides.campaign !== '') {
    return state.blastVarOverrides.campaign;
  }
  const activeCamp = state.campaigns.find((c) => Number(c.id) === Number(state.activeQueueCampaignId));
  return activeCamp?.nama || 'campaign ini';
}

function resolveSpintax(text) {
  return text.replace(/\{([^{}]*\|[^{}]*)\}/g, (_, inner) => {
    const parts = inner.split('|').map((s) => s.trim()).filter(Boolean);
    if (parts.length === 0) return '';
    return parts[Math.floor(Math.random() * parts.length)];
  });
}

function renderBlastMessage(templateText, item) {
  const ctx = item ? state.contextsByPhone[item.phone] : null;
  const rawUsername = ctx?.creator?.username || ctx?.staging?.username || '';
  const usernameVal = rawUsername
    ? `@${rawUsername.replace(/^@+/, '')}`
    : item?.labelName || 'Kak';
  const namaVal =
    ctx?.creator?.display_name ||
    ctx?.creator?.nama_asli ||
    item?.labelName ||
    rawUsername ||
    'Kak';
  const targetVt = Math.max(Number(item?.qtyVt || 2), 1);
  const doneVt = Number(item?.videosCount || 0);
  const sisaVt = Math.max(0, targetVt - doneVt);

  const builtIn = {
    username: usernameVal,
    nama: namaVal,
    campaign: getActiveCampaignDisplayName(),
    sisa_vt: String(sisaVt > 0 ? sisaVt : targetVt),
  };

  let out = resolveSpintax(String(templateText || ''));
  out = out.replace(/\{([^{}|]+)\}/g, (_, rawKey) => {
    const key = rawKey.trim();
    if (state.blastVarOverrides[key] !== undefined && state.blastVarOverrides[key] !== '') {
      return state.blastVarOverrides[key];
    }
    if (Object.prototype.hasOwnProperty.call(builtIn, key)) {
      return builtIn[key];
    }
    return `{${key}}`;
  });
  return out;
}

function saveBlastTemplatesToStorage() {
  sendBg({ type: 'SAVE_BLAST_TEMPLATES', templates: state.blastTemplates }).catch(() => {});
}

function renderBlastVarsAndPreview() {
  const varsContainer = el('blastVarsInputs');
  const varsBox = el('blastVarsBox');
  const detected = extractDetectedVariables();

  // Tampilkan override untuk {campaign} dan variabel custom apa pun (selain username/nama/sisa_vt yang otomatis)
  const editableVars = detected.filter((v) => v !== 'username' && v !== 'nama' && v !== 'sisa_vt');
  if (editableVars.length === 0) {
    varsBox.classList.add('hidden');
  } else {
    varsBox.classList.remove('hidden');
    varsContainer.innerHTML = '';
    for (const vKey of editableVars) {
      const labelTxt =
        vKey === 'campaign'
          ? 'Nama Produk / Campaign untuk {campaign}'
          : `Nilai untuk {${vKey}}`;
      const defaultPlaceholder =
        vKey === 'campaign'
          ? getActiveCampaignDisplayName()
          : `Isi nilai {${vKey}}...`;

      const row = document.createElement('label');
      row.className = 'field-label';
      row.innerHTML = `
        <span>${escapeHtml(labelTxt)}</span>
        <input type="text" data-var-key="${escapeHtml(vKey)}" value="${escapeHtml(state.blastVarOverrides[vKey] ?? (vKey === 'campaign' ? getActiveCampaignDisplayName() : ''))}" placeholder="${escapeHtml(defaultPlaceholder)}" />
      `;
      row.querySelector('input').addEventListener('input', (e) => {
        state.blastVarOverrides[vKey] = e.target.value;
        renderBlastPreviewOnly();
      });
      varsContainer.appendChild(row);
    }
  }

  renderBlastPreviewOnly();
}

function renderBlastPreviewOnly() {
  const previewEl = el('blastPreviewText');
  const activeTpls = state.blastTemplates.filter((t) => t.active && t.text.trim());
  if (activeTpls.length === 0) {
    previewEl.textContent = 'Isi minimal 1 template aktif untuk melihat preview.';
    return;
  }
  const firstItem = state.queue[0] || { phone: '6281234567890', labelName: 'kreator_contoh', qtyVt: 2, videosCount: 0 };
  previewEl.textContent = renderBlastMessage(activeTpls[0].text, firstItem);
}

function renderBlastTemplates() {
  const listEl = el('blastTemplatesList');
  listEl.innerHTML = '';

  state.blastTemplates.forEach((tpl, idx) => {
    const card = document.createElement('div');
    card.className = 'blast-tpl-card';
    card.innerHTML = `
      <div class="blast-tpl-head">
        <label class="chk-inline">
          <input type="checkbox" data-act="toggle" ${tpl.active ? 'checked' : ''} />
          <span>Template #${idx + 1}</span>
        </label>
        ${state.blastTemplates.length > 1 ? '<button class="text-btn danger" data-act="del">Hapus</button>' : ''}
      </div>
      <textarea data-act="edit" placeholder="Tulis template pesan...">${escapeHtml(tpl.text)}</textarea>
    `;

    const ta = card.querySelector('textarea');
    ta.addEventListener('focus', () => {
      state.blastActiveTextareaIdx = idx;
    });
    ta.addEventListener('input', (e) => {
      state.blastTemplates[idx].text = e.target.value;
      saveBlastTemplatesToStorage();
      renderBlastVarsAndPreview();
    });

    card.querySelector('[data-act="toggle"]').addEventListener('change', (e) => {
      state.blastTemplates[idx].active = Boolean(e.target.checked);
      saveBlastTemplatesToStorage();
      renderBlastVarsAndPreview();
    });

    const delBtn = card.querySelector('[data-act="del"]');
    if (delBtn) {
      delBtn.addEventListener('click', () => {
        state.blastTemplates.splice(idx, 1);
        if (state.blastActiveTextareaIdx >= state.blastTemplates.length) {
          state.blastActiveTextareaIdx = Math.max(0, state.blastTemplates.length - 1);
        }
        saveBlastTemplatesToStorage();
        renderBlastTemplates();
        renderBlastVarsAndPreview();
      });
    }

    listEl.appendChild(card);
  });

  renderBlastVarsAndPreview();
}

function renderBlastQueueList() {
  const countBadge = el('blastTargetCountBadge');
  const summaryTxt = el('blastTargetSummaryText');
  const listEl = el('blastQueueList');

  const total = state.queue.length;
  const sentCount = state.queue.filter((q) => state.blastStatusByPhone[q.phone]?.status === 'sent').length;
  countBadge.textContent = `${total} Nomor`;

  if (total === 0) {
    summaryTxt.textContent = 'Belum ada nomor di antrean. Tarik dari Campaign TNT atau Paste Nomor di tab Antrean.';
    listEl.innerHTML = '<div class="empty-state small">Antrean kosong.</div>';
    return;
  }

  summaryTxt.textContent = `${total} nomor siap blast (${sentCount} terkirim). Template aktif akan diacak otomatis ke tiap kreator.`;
  listEl.innerHTML = '';

  state.queue.forEach((item) => {
    const ctx = state.contextsByPhone[item.phone];
    const uname = ctx?.creator?.username || ctx?.staging?.username || null;
    const st = state.blastStatusByPhone[item.phone] || { status: 'pending', note: '' };

    let pill = '<span class="wa-pill no_chat">Menunggu</span>';
    if (st.status === 'sent') pill = '<span class="wa-pill has_chat">✅ Terkirim</span>';
    else if (st.status === 'error') pill = `<span class="wa-pill unread" title="${escapeHtml(st.note || '')}">❌ Gagal</span>`;
    else if (st.status === 'sending') pill = '<span class="wa-pill has_chat">⏳ Mengirim...</span>';

    const row = document.createElement('div');
    row.className = 'queue-item';
    row.innerHTML = `
      <div class="queue-item-main">
        <div class="queue-item-top">
          <span class="q-phone">${escapeHtml(item.phone)}</span>
          ${uname ? `<span class="q-username">@${escapeHtml(uname)}</span>` : ''}
        </div>
        <div class="q-sub">${escapeHtml(st.note || item.labelName || '-')}</div>
      </div>
      <div class="queue-item-right">${pill}</div>
    `;
    listEl.appendChild(row);
  });
}

function renderBlastTab() {
  renderBlastTemplates();
  renderBlastQueueList();
}

el('btnAddBlastTemplate').addEventListener('click', () => {
  state.blastTemplates.push({
    id: `tpl_${Date.now()}`,
    active: true,
    text: 'Halo kak {username}, follow up {campaign} ya kak 🙏',
  });
  state.blastActiveTextareaIdx = state.blastTemplates.length - 1;
  saveBlastTemplatesToStorage();
  renderBlastTemplates();
});

el('blastVarChips').querySelectorAll('[data-ins]').forEach((btn) => {
  btn.addEventListener('click', () => {
    const token = btn.getAttribute('data-ins') || '';
    const textareas = el('blastTemplatesList').querySelectorAll('textarea');
    const ta = textareas[state.blastActiveTextareaIdx] || textareas[0];
    if (!ta) return;
    const idx = Array.from(textareas).indexOf(ta);
    const start = ta.selectionStart ?? ta.value.length;
    const end = ta.selectionEnd ?? ta.value.length;
    const nextVal = ta.value.slice(0, start) + token + ta.value.slice(end);
    ta.value = nextVal;
    if (state.blastTemplates[idx]) {
      state.blastTemplates[idx].text = nextVal;
      saveBlastTemplatesToStorage();
      renderBlastVarsAndPreview();
    }
    ta.focus();
    ta.setSelectionRange(start + token.length, start + token.length);
  });
});

el('btnBlastResetStatus').addEventListener('click', () => {
  if (state.blastRunning) return;
  state.blastStatusByPhone = {};
  renderBlastQueueList();
  el('blastProgressWrap').classList.add('hidden');
});

async function sleepWithBlastControls(seconds, labelPrefix) {
  const totalMs = Math.max(0, Math.round(seconds * 1000));
  const stepMs = 250;
  let elapsed = 0;
  while (elapsed < totalMs) {
    if (state.blastStopRequested) return false;
    while (state.blastPaused) {
      if (state.blastStopRequested) return false;
      el('blastProgressText').textContent = `⏸️ Dijeda — ${labelPrefix}`;
      await new Promise((r) => setTimeout(r, 300));
    }
    const remSec = Math.ceil((totalMs - elapsed) / 1000);
    el('blastProgressText').textContent = `${labelPrefix} (${remSec}s)...`;
    await new Promise((r) => setTimeout(r, stepMs));
    elapsed += stepMs;
  }
  return true;
}

function setBlastRunningUi(running) {
  el('btnStartBlast').classList.toggle('hidden', running);
  el('btnPauseBlast').classList.toggle('hidden', !running);
  el('btnStopBlast').classList.toggle('hidden', !running);
}

el('btnPauseBlast').addEventListener('click', () => {
  state.blastPaused = !state.blastPaused;
  el('btnPauseBlast').textContent = state.blastPaused ? '▶ Lanjut' : '⏸️ Pause';
});

function formatNowTime() {
  const d = new Date();
  return [d.getHours(), d.getMinutes(), d.getSeconds()]
    .map((n) => String(n).padStart(2, '0'))
    .join(':');
}

function appendBlastLog(text, level = 'info') {
  const box = el('blastLogBox');
  if (!box) return;
  const line = document.createElement('div');
  line.className = `blast-log-line ${level}`;
  line.textContent = `[${formatNowTime()}] ${text}`;
  box.appendChild(line);
  box.scrollTop = box.scrollHeight;
}

el('btnClearBlastLog')?.addEventListener('click', () => {
  const box = el('blastLogBox');
  if (box) box.innerHTML = '<div class="blast-log-line info">Log dibersihkan.</div>';
});

el('btnCopyBlastLog')?.addEventListener('click', () => {
  const box = el('blastLogBox');
  if (!box) return;
  const txt = Array.from(box.querySelectorAll('.blast-log-line'))
    .map((n) => n.textContent)
    .join('\n');
  navigator.clipboard?.writeText(txt).then(() => {
    showAlert('blastAlert', 'Log blast disalin ke clipboard.', true);
  }).catch(() => {});
});

el('btnStopBlast').addEventListener('click', () => {
  state.blastStopRequested = true;
  state.blastPaused = false;
  appendBlastLog('Permintaan STOP diterima. Menghentikan blast...', 'warn');
});

el('btnStartBlast').addEventListener('click', async () => {
  const activeTpls = state.blastTemplates.filter((t) => t.active && t.text.trim());
  if (activeTpls.length === 0) {
    showAlert('blastAlert', 'Aktifkan dan isi minimal 1 template pesan.', false);
    appendBlastLog('Gagal mulai: belum ada template aktif yang terisi.', 'err');
    return;
  }

  const targets = state.queue.filter((q) => state.blastStatusByPhone[q.phone]?.status !== 'sent');
  if (targets.length === 0) {
    showAlert('blastAlert', 'Tidak ada nomor pending di antrean (atau klik Reset Status).', false);
    appendBlastLog('Gagal mulai: antrean kosong atau semua nomor sudah berstatus terkirim.', 'err');
    return;
  }

  const delayMin = Math.max(1, Number(el('inputBlastDelayMin').value || 4));
  const delayMax = Math.max(delayMin, Number(el('inputBlastDelayMax').value || delayMin));
  const batchSize = Math.max(1, Number(el('inputBlastBatchSize').value || 10));
  const batchDelay = Math.max(0, Number(el('inputBlastBatchDelay').value || 60));
  const autoSend = el('selectBlastSendMode').value === 'auto';
  const autoTagCampId = Number(el('selectBlastAutoTagCampaign').value || 0);
  const autoTagStatus = el('selectBlastAutoTagStatus').value;

  state.blastRunning = true;
  state.blastPaused = false;
  state.blastStopRequested = false;
  el('btnPauseBlast').textContent = '⏸️ Pause';
  setBlastRunningUi(true);
  el('blastProgressWrap').classList.remove('hidden');

  appendBlastLog(
    `Mulai blast: ${targets.length} nomor | Mode: ${autoSend ? 'Auto-Send' : 'Draft'} | Jeda: ${delayMin}-${delayMax}d | Batch: ${batchSize} (jeda ${batchDelay}d)`,
    'info'
  );
  if (autoTagCampId > 0 && !state.connectedUser) {
    appendBlastLog(
      'Peringatan: Auto-Tag dipilih tetapi TNT DB belum terhubung (Login Google / Token PIC). Pesan tetap dikirim, namun auto-tag ke DB akan gagal sampai terhubung.',
      'warn'
    );
  }

  const totalBatches = Math.ceil(targets.length / batchSize);
  let sentInBatch = 0;
  let processed = 0;
  let okCount = 0;
  let failCount = 0;

  for (let i = 0; i < targets.length; i++) {
    if (state.blastStopRequested) break;
    while (state.blastPaused) {
      if (state.blastStopRequested) break;
      el('blastProgressText').textContent = '⏸️ Blast dijeda...';
      await new Promise((r) => setTimeout(r, 300));
    }
    if (state.blastStopRequested) break;

    const item = targets[i];
    const currentBatch = Math.floor(i / batchSize) + 1;
    const ctx = state.contextsByPhone[item.phone];
    const uname = ctx?.creator?.username || ctx?.staging?.username || item.labelName || '';
    const who = uname ? `${item.phone} (@${uname})` : item.phone;

    state.blastStatusByPhone[item.phone] = { status: 'sending', note: 'Membuka chat...' };
    renderBlastQueueList();

    el('blastProgressText').textContent = `Batch ${currentBatch}/${totalBatches} • Mengirim ${i + 1}/${targets.length} (${item.phone})...`;

    const chosenTpl = activeTpls[Math.floor(Math.random() * activeTpls.length)];
    const finalMsg = renderBlastMessage(chosenTpl.text, item);

    const res = await sendBg({
      type: 'WA_BLAST_SEND_STEP',
      phone: item.phone,
      text: finalMsg,
      autoSend,
    });

    processed++;
    el('blastProgressFill').style.width = `${Math.round((processed / targets.length) * 100)}%`;

    if (res?.success) {
      okCount++;
      const methodNote = res.openMethod ? ` [${res.openMethod}]` : '';
      state.blastStatusByPhone[item.phone] = {
        status: 'sent',
        note: autoSend ? `Terkirim (${chosenTpl.id})${methodNote}` : `Draft terisi${methodNote}`,
      };
      appendBlastLog(
        `✅ ${who} — ${autoSend ? 'Terkirim' : 'Draft terisi'} (tpl ${chosenTpl.id}${methodNote})`,
        'ok'
      );
      if (autoSend && autoTagCampId > 0) {
        const tagRes = await sendBg({
          type: 'SAVE_WA_TAG',
          phone: item.phone,
          campaignId: autoTagCampId,
          statusFollowup: autoTagStatus,
          waAccount: state.config.waAccountLabel || 'WA Web',
          lastChatDirection: 'out',
          lastChatAt: new Date().toISOString(),
        }).catch((err) => ({ success: false, error: err?.message || 'Error network' }));
        if (!tagRes?.success) {
          appendBlastLog(
            `⚠️ Auto-tag gagal untuk ${who}: ${tagRes?.error || 'Belum login TNT DB / koneksi gagal'}`,
            'warn'
          );
        }
      }
    } else {
      failCount++;
      const errDetail = res?.error || 'Gagal kirim (penyebab tidak diketahui dari WA Web)';
      const methodTag = res?.openMethod ? ` [via ${res.openMethod}]` : '';
      state.blastStatusByPhone[item.phone] = {
        status: 'error',
        note: errDetail,
      };
      appendBlastLog(`❌ ${who} — GAGAL${methodTag}: ${errDetail}`, 'err');
    }
    renderBlastQueueList();

    sentInBatch++;
    const hasMore = i < targets.length - 1;
    if (!hasMore || state.blastStopRequested) break;

    if (sentInBatch >= batchSize && batchDelay > 0) {
      sentInBatch = 0;
      appendBlastLog(`⏸️ Jeda antar batch ${currentBatch}/${totalBatches} selama ${batchDelay} detik...`, 'info');
      const ok = await sleepWithBlastControls(
        batchDelay,
        `Jeda Batch ${currentBatch}/${totalBatches}`
      );
      if (!ok) break;
    } else {
      const randSec = delayMin + Math.random() * (delayMax - delayMin);
      const ok = await sleepWithBlastControls(
        randSec,
        `Jeda chat berikutnya (${i + 1}/${targets.length})`
      );
      if (!ok) break;
    }
  }

  const stopped = state.blastStopRequested;
  state.blastRunning = false;
  state.blastPaused = false;
  state.blastStopRequested = false;
  setBlastRunningUi(false);
  el('blastProgressText').textContent = stopped
    ? `⏹️ Blast dihentikan (${processed}/${targets.length} diproses: ${okCount} berhasil, ${failCount} gagal).`
    : `✅ Selesai! ${processed}/${targets.length} diproses (${okCount} berhasil, ${failCount} gagal).`;
  appendBlastLog(
    `${stopped ? '⏹️ Blast dihentikan' : '🎉 Blast selesai'}: ${okCount} berhasil, ${failCount} gagal dari ${targets.length} target.`,
    failCount > 0 ? 'warn' : 'ok'
  );
});

el('btnClearQueue').addEventListener('click', () => {
  state.queue = [];
  state.queueIndex = -1;
  state.miniExcelRows = [
    { username: '', phone: '' },
    { username: '', phone: '' },
    { username: '', phone: '' },
  ];
  el('inputPasteNumbers').value = '';
  renderMiniExcelTable();
  renderQueue();
});

el('btnPrev').addEventListener('click', () => {
  if (state.queueIndex > 0) openQueueIndex(state.queueIndex - 1);
});

el('btnNext').addEventListener('click', () => {
  if (state.queueIndex < state.queue.length - 1) openQueueIndex(state.queueIndex + 1);
});

el('btnSaveQuickWaLabel')?.addEventListener('click', async () => {
  const val = (el('inputQuickWaLabel')?.value || '').trim();
  if (!val) return;
  await sendBg({ type: 'SAVE_CONFIG', waAccountLabel: val });
  state.config.waAccountLabel = val;
  if (el('inputWaAccount')) el('inputWaAccount').value = val;
  renderConnectionBanner();
});

el('btnCheckQueue').addEventListener('click', async () => {
  if (state.queue.length === 0) return;
  if (
    state.queue.length > 30 &&
    !window.confirm(
      `Cek status chat WA untuk ${state.queue.length} nomor? Proses ini akan memindai kotak pencarian WA Web satu per satu.`
    )
  ) {
    return;
  }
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

el('btnSaveTag').addEventListener('click', () => handleSaveTag(false));
el('btnSaveAndNext').addEventListener('click', () => handleSaveTag(true));

// Listen event real-time dari content.js (via background.js)
chrome.runtime.onMessage.addListener((msg) => {
  if (msg.type === 'TNT_AUTH_UPDATED' && msg.data?.user) {
    applyAuthSuccess(msg.data, msg.picToken);
    return;
  }

  if (msg.type === 'WA_AUTO_BACKUP_STATUS' && msg.phone) {
    state.autoBackupStatusByPhone[msg.phone] = {
      status: msg.status,
      inserted: Number(msg.inserted || 0),
      updatedAt: Date.now(),
    };
    if (msg.context) {
      state.contextsByPhone[msg.phone] = msg.context;
    }
    if (state.activePhone === msg.phone) {
      renderActiveContext();
      renderQueue();
    }
    return;
  }

  if (msg.type === 'WA_CHAT_UPDATED' && msg.snapshot) {
    state.activeChatSnapshot = msg.snapshot;
    state.activeHeaderTitle = msg.snapshot.headerTitle;
    if (msg.snapshot.isGroupChat || msg.snapshot.isSelfChat) {
      state.activePhone = null;
      renderActiveContext();
      return;
    }
    const phone = msg.snapshot.detectedPhone || state.activePhone;
    if (phone) {
      state.activePhone = phone;
      refreshPhonesLookup([phone]).then(() => {
        renderActiveContext();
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

chrome.storage.onChanged.addListener((changes, areaName) => {
  if (areaName !== 'local') return;
  if (changes.tnt_wa_pic_token?.newValue && changes.tnt_wa_pic_token.newValue !== state.config.picToken) {
    state.config.picToken = changes.tnt_wa_pic_token.newValue;
    const inp = el('inputPicToken');
    if (inp) inp.value = state.config.picToken;
    verifyConnection();
  }
});

init();
