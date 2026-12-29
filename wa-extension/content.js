(() => {
  let stopCheckFlag = false;
  let lastActiveTargetPhone = null;
  let lastActiveOpenedHeader = null;
  let lastSnapshotSignature = '';
  let observerTimer = null;
  let chatListTimer = null;
  let inpageCollapsed = false;
  let inpageBaseUrl = 'https://campaign.tntkreatif.com';
  let inpageCampaigns = [];
  let chatListFilterCampaignId = localStorage.getItem('tnt_wa_chatlist_filter_camp') || '';
  let chatListFocusMode = localStorage.getItem('tnt_wa_chatlist_focus') === '1';
  let campaignsInitRequested = false;
  let inpageUiEnabled = true;
  let inpageContextCache = {};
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
        background: linear-gradient(180deg, #ffffff 0%, #f8fafc 100%);
        border-bottom: 1px solid #cbd5e1;
        padding: 9px 14px;
        font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
        font-size: 12px;
        color: #0f172a;
        z-index: 40;
        display: flex;
        flex-direction: column;
        gap: 7px;
        box-shadow: 0 2px 6px rgba(15, 23, 42, 0.06);
      }
      #tnt-wa-inpage-bar.collapsed {
        padding: 5px 14px;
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
      .tnt-avatar {
        width: 24px;
        height: 24px;
        border-radius: 999px;
        background: #4f46e5;
        color: #fff;
        font-size: 11px;
        font-weight: 700;
        display: inline-flex;
        align-items: center;
        justify-content: center;
        flex-shrink: 0;
        overflow: hidden;
      }
      .tnt-avatar img {
        width: 100%;
        height: 100%;
        object-fit: cover;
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
      .tnt-pill-vt-chat {
        background: #dcfce7;
        color: #166534;
        border: 1px solid #86efac;
        cursor: pointer;
      }
      .tnt-pill-vt-chat:hover { background: #bbf7d0; }
      .tnt-pill-tag { background: #ede9fe; color: #5b21b6; border: 1px solid #ddd6fe; }
      .tnt-camp-cards {
        display: flex;
        align-items: stretch;
        gap: 6px;
        flex-wrap: wrap;
        flex: 1;
        max-height: 96px;
        overflow-y: auto;
      }
      .tnt-camp-card {
        background: #ffffff;
        border: 1px solid #cbd5e1;
        border-radius: 7px;
        padding: 4px 8px;
        min-width: 140px;
        max-width: 205px;
        display: flex;
        flex-direction: column;
        gap: 2px;
      }
      .tnt-other-camps {
        display: flex;
        align-items: center;
        gap: 4px;
        flex-wrap: wrap;
      }
      .tnt-mini-status {
        display: inline-flex;
        align-items: center;
        gap: 3px;
        padding: 1px 6px;
        border-radius: 5px;
        font-size: 10px;
        font-weight: 600;
        border: 1px solid #e2e8f0;
        background: #f8fafc;
        color: #64748b;
        white-space: nowrap;
      }
      .tnt-mini-status.pending {
        background: #fffbeb;
        border-color: #fde68a;
        color: #92400e;
      }
      .tnt-mini-status.alternate {
        background: #f0f9ff;
        border-color: #bae6fd;
        color: #0369a1;
      }
      .tnt-mini-status.not_approved {
        background: #f1f5f9;
        border-color: #e2e8f0;
        color: #94a3b8;
      }
      .tnt-camp-card.done { border-color: #86efac; background: #f0fdf4; }
      .tnt-camp-card-top {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 6px;
        font-size: 10.5px;
        font-weight: 700;
        color: #1e293b;
      }
      .tnt-camp-name {
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
      }
      .tnt-camp-vt {
        font-size: 10px;
        font-weight: 700;
        color: #4f46e5;
        flex-shrink: 0;
      }
      .tnt-camp-card.done .tnt-camp-vt { color: #15803d; }
      .tnt-prog-track {
        width: 100%;
        height: 4px;
        background: #e2e8f0;
        border-radius: 999px;
        overflow: hidden;
      }
      .tnt-prog-fill {
        height: 100%;
        background: #4f46e5;
        border-radius: 999px;
      }
      .tnt-camp-card.done .tnt-prog-fill { background: #16a34a; }
      .tnt-camp-meta {
        font-size: 9.5px;
        color: #64748b;
        display: flex;
        justify-content: space-between;
      }
      .tnt-quick-tag-box {
        display: flex;
        align-items: center;
        gap: 5px;
        background: #f1f5f9;
        padding: 3px 6px;
        border-radius: 7px;
        border: 1px solid #e2e8f0;
      }
      .tnt-inpage-select {
        border: 1px solid #cbd5e1;
        border-radius: 5px;
        background: #fff;
        font-size: 11px;
        padding: 2px 5px;
        color: #0f172a;
        max-width: 145px;
      }
      .tnt-meta-txt { font-size: 11px; color: #64748b; }
      .tnt-bar-btn {
        border: 1px solid #cbd5e1;
        background: #fff;
        color: #334155;
        border-radius: 6px;
        padding: 3px 8px;
        font-size: 11px;
        font-weight: 600;
        cursor: pointer;
      }
      .tnt-bar-btn:hover { background: #f1f5f9; }
      .tnt-bar-btn.primary {
        background: #4f46e5;
        border-color: #4f46e5;
        color: #fff;
      }
      .tnt-bar-btn.primary:hover { background: #4338ca; }

      /* Quick Reply Strip di atas kotak ketik */
      #tnt-wa-quickreply-bar {
        display: flex;
        align-items: center;
        gap: 5px;
        padding: 5px 12px;
        background: #f8fafc;
        border-top: 1px solid #e2e8f0;
        overflow-x: auto;
        font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
        z-index: 30;
      }
      .tnt-qr-label {
        font-size: 10.5px;
        font-weight: 700;
        color: #64748b;
        white-space: nowrap;
        margin-right: 2px;
      }
      .tnt-qr-chip {
        border: 1px solid #cbd5e1;
        background: #fff;
        color: #1e293b;
        border-radius: 999px;
        padding: 3px 10px;
        font-size: 11px;
        font-weight: 600;
        cursor: pointer;
        white-space: nowrap;
        transition: all 0.12s ease;
      }
      .tnt-qr-chip:hover {
        background: #eef2ff;
        border-color: #6366f1;
        color: #3730a3;
      }

      /* Filter bar di atas daftar chat kiri (#pane-side) */
      #tnt-chatlist-filter-bar {
        display: flex;
        align-items: center;
        gap: 6px;
        padding: 6px 12px;
        background: #f8fafc;
        border-bottom: 1px solid #e2e8f0;
        font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
        font-size: 11px;
        color: #334155;
      }
      #tnt-chatlist-filter-bar select {
        flex: 1;
        min-width: 0;
        border: 1px solid #cbd5e1;
        border-radius: 6px;
        background: #fff;
        color: #0f172a;
        font-size: 11px;
        font-weight: 600;
        padding: 3px 6px;
      }
      .tnt-focus-toggle {
        display: inline-flex;
        align-items: center;
        gap: 4px;
        font-size: 10.5px;
        font-weight: 600;
        color: #475569;
        cursor: pointer;
        white-space: nowrap;
        user-select: none;
      }
      .tnt-row-dimmed {
        opacity: 0.42;
        transition: opacity 0.15s ease;
      }

      /* Badge Label Campaign ala WA Business di daftar chat kiri (#pane-side) */
      .tnt-chatlist-labels {
        display: flex;
        align-items: center;
        gap: 4px;
        flex-wrap: wrap;
        margin-top: 3px;
        padding-bottom: 1px;
      }
      .tnt-wa-label-pill {
        display: inline-flex;
        align-items: center;
        gap: 3px;
        padding: 1px 6px;
        border-radius: 4px;
        font-size: 9.5px;
        font-weight: 700;
        letter-spacing: 0.2px;
        text-transform: uppercase;
        line-height: 1.35;
        max-width: 150px;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
      }
      .tnt-chatlist-username {
        display: inline-block;
        margin-left: 5px;
        padding: 0 5px;
        border-radius: 4px;
        font-size: 10px;
        font-weight: 700;
        background: #e0e7ff;
        color: #3730a3;
        vertical-align: middle;
        max-width: 120px;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
      }
    `;
    document.head.appendChild(style);
  }

  function buildQuickReplyMessage(key, ctx, snap) {
    const nama = ctx?.creator?.display_name || ctx?.creator?.username || snap?.headerTitle || 'Kak';
    const firstCamp = ctx?.dbCampaigns?.[0]?.campaign_nama || 'campaign ini';
    const templates = {
      va: `Halo ${nama}, mau follow up untuk checkout & nomor VA ${firstCamp} ya kak. Kalau sudah checkout bisa langsung infoin agar segera diproses tim kami 🙏`,
      sampel: `Halo ${nama}, mau konfirmasi paket sampel ${firstCamp} apakah sudah diterima dengan baik kak? Kabari ya kalau sudah sampai 🙏`,
      vt_all: `Halo ${nama}, mengingatkan untuk setoran 2 link VT ${firstCamp} ya kak. Jika sudah upload, boleh langsung kirim link-nya di chat ini agar tim kami catat 🙏`,
      vt_one: `Halo ${nama}, terima kasih 1 VT ${firstCamp} sudah masuk! Ditunggu 1 link VT lagi ya kak, boleh langsung kirim di chat ini 🙏`,
      overdue: `Halo ${nama}, kami follow up terkait kelanjutan VT ${firstCamp} yang melewati batas waktu. Mohon kabarnya ya kak apabila ada kendala 🙏`,
    };
    return templates[key] || templates.vt_all;
  }

  function renderQuickReplyBar(ctx, snap) {
    const mainEl = document.querySelector('#main');
    if (!mainEl) return;
    const footerEl = mainEl.querySelector('footer');
    if (!footerEl) return;

    let qrBar = document.getElementById('tnt-wa-quickreply-bar');
    if (!qrBar) {
      qrBar = document.createElement('div');
      qrBar.id = 'tnt-wa-quickreply-bar';
      footerEl.insertAdjacentElement('beforebegin', qrBar);
    }

    const chips = [
      { key: 'va', label: '💳 Reminder VA' },
      { key: 'sampel', label: '📦 Cek Sampel/Resi' },
      { key: 'vt_all', label: '🎬 Tagih 2 VT' },
      { key: 'vt_one', label: '🎬 Kurang 1 VT' },
      { key: 'overdue', label: '⏰ Overdue' },
    ];

    qrBar.innerHTML = `
      <span class="tnt-qr-label">⚡ Template:</span>
      ${chips.map((c) => `<button class="tnt-qr-chip" data-tnt-qr="${c.key}">${c.label}</button>`).join('')}
    `;

    qrBar.querySelectorAll('[data-tnt-qr]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const key = btn.getAttribute('data-tnt-qr');
        const composeEl =
          document.querySelector('#main footer [contenteditable="true"][data-tab]') ||
          document.querySelector('footer [contenteditable="true"][data-lexical-editor="true"]') ||
          document.querySelector('footer [contenteditable="true"]');
        if (!composeEl) return;
        const msg = buildQuickReplyMessage(key, ctx, snap);
        await setEditableText(composeEl, msg);
      });
    });
  }

  function clearAllInpageUi() {
    document.getElementById('tnt-wa-inpage-bar')?.remove();
    document.getElementById('tnt-wa-quickreply-bar')?.remove();
    document.getElementById('tnt-chatlist-filter-bar')?.remove();
    document.querySelectorAll('.tnt-chatlist-labels, .tnt-chatlist-username').forEach((el) => el.remove());
    document.querySelectorAll('.tnt-row-dimmed').forEach((el) => el.classList.remove('tnt-row-dimmed'));
  }

  function renderInpageBar(snap) {
    if (!inpageUiEnabled) {
      clearAllInpageUi();
      return;
    }
    const mainEl = document.querySelector('#main');
    if (!mainEl) return;
    ensureInpageStyles();

    const phone = snap?.detectedPhone || null;
    const ctx = phone ? inpageContextCache[phone] || null : null;

    renderQuickReplyBar(ctx, snap);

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
            <span class="tnt-meta-txt">Nomor WA belum terdeteksi — pilih dari antrean Side Panel untuk tampilkan profil &amp; tag.</span>
          </div>
        </div>
      `;
      return;
    }

    const isLoading = inpagePendingPhones.has(phone) && !ctx;

    // Avatar + Identitas
    let avatarHtml = '';
    let identityHtml = '';
    if (isLoading) {
      identityHtml = `<span class="tnt-pill tnt-pill-new">Memuat DB TNT (+${escapeHtml(phone)})...</span>`;
    } else if (ctx?.creator) {
      const creatorsList = Array.isArray(ctx.creators) && ctx.creators.length > 0 ? ctx.creators : [ctx.creator];
      const cr = creatorsList[0];
      const initials = (cr.display_name || cr.username || 'K').slice(0, 2).toUpperCase();
      avatarHtml = cr.avatar_url
        ? `<span class="tnt-avatar"><img src="${escapeHtml(cr.avatar_url)}" alt="" /></span>`
        : `<span class="tnt-avatar">${escapeHtml(initials)}</span>`;
      identityHtml = creatorsList
        .map((acc) => {
          const url = `${inpageBaseUrl}/creator-pool/${acc.id}`;
          const displayLabel = creatorsList.length === 1 && acc.display_name ? ` (${acc.display_name})` : '';
          return `<a class="tnt-pill tnt-pill-user" href="${escapeHtml(url)}" target="_blank">@${escapeHtml(acc.username)}${escapeHtml(displayLabel)} ↗</a>`;
        })
        .join('');
    } else if (ctx?.staging) {
      identityHtml = `<span class="tnt-pill tnt-pill-user">@${escapeHtml(ctx.staging.username)} (Staging)</span>`;
    } else {
      identityHtml = `<span class="tnt-pill tnt-pill-new">Kreator Baru (+${escapeHtml(phone)})</span>`;
    }

    const lastDir = snap?.lastDirection || ctx?.last_wa_info?.direction || null;
    const dirHtml =
      lastDir === 'in'
        ? '<span class="tnt-pill tnt-pill-dir-in">Perlu Balas</span>'
        : lastDir === 'out'
          ? '<span class="tnt-pill tnt-pill-dir-out">Menunggu Kreator</span>'
          : '';

    const vtLinks = snap?.detectedTikTokLinks || [];
    const vtChatHtml =
      vtLinks.length > 0
        ? `<button class="tnt-pill tnt-pill-vt-chat" data-tnt-act="quick-save-vt" title="Klik untuk simpan link VT terbaru ke campaign yang dipilih">🎬 ${vtLinks.length} Link VT (Klik Simpan)</button>`
        : '';

    const warnHtml =
      ctx?.has_blacklist_warning && ctx.blacklist_reasons?.length > 0
        ? `<span class="tnt-pill tnt-pill-warn" title="${escapeHtml(ctx.blacklist_reasons.join(' | '))}">⚠️ ${escapeHtml(ctx.blacklist_reasons[0])}</span>`
        : '';

    const lastPicTxt = ctx?.last_wa_info?.pic_name
      ? `<span class="tnt-meta-txt">PIC: ${escapeHtml(ctx.last_wa_info.pic_name)}${ctx.last_wa_info.wa_account ? ` (${escapeHtml(ctx.last_wa_info.wa_account)})` : ''}</span>`
      : '';

    // Pisahkan Campaign Approved (kartu progress bar) vs Non-Approved (pill mini nama + status saja)
    const allCamps = ctx?.dbCampaigns || [];
    const approvedCamps = allCamps
      .filter((c) => c.approval === 'approved')
      .sort((a, b) => {
        const aDone = Number(a.videos_count || 0) >= Math.max(Number(a.qty_vt || 0), 2) ? 1 : 0;
        const bDone = Number(b.videos_count || 0) >= Math.max(Number(b.qty_vt || 0), 2) ? 1 : 0;
        return aDone - bDone;
      });
    const otherCamps = allCamps.filter((c) => c.approval !== 'approved');

    const hasMultiCreators = Array.isArray(ctx?.creators) && ctx.creators.length > 1;
    const formatCompactRp = (num) => {
      const n = Number(num || 0);
      if (!n || n <= 0) return '';
      if (n >= 1000000) return `Rp${(n / 1000000).toFixed(n % 1000000 === 0 ? 0 : 1)}jt`;
      if (n >= 1000) return `Rp${Math.round(n / 1000)}rb`;
      return `Rp${n}`;
    };
    const campCardsHtml = approvedCamps
      .map((c) => {
        const target = Math.max(Number(c.qty_vt || 0), 2);
        const count = Number(c.videos_count || 0);
        const pct = Math.min(100, Math.round((count / target) * 100));
        const isDone = count >= target;
        const unameMeta = hasMultiCreators && c.creator_username ? `@${c.creator_username}` : '';
        const pay = c.payment_summary || null;
        const feeTxt = Number(c.price || 0) > 0 ? formatCompactRp(c.price) : '';
        const firstProof = pay?.bukti_transfer_urls?.[0] || null;
        let payHtml = '';
        if (pay?.status === 'paid') {
          const paidLabel = pay.total_paid > 0 ? `Lunas ${formatCompactRp(pay.total_paid)}` : 'Lunas';
          payHtml = firstProof?.url
            ? `<a href="${escapeHtml(firstProof.url)}" target="_blank" style="color:#15803d;font-weight:700;text-decoration:none;" title="Klik untuk lihat bukti bayar">✅ ${escapeHtml(paidLabel)} • 🧾 Bukti ↗</a>`
            : `<span style="color:#15803d;font-weight:700;">✅ ${escapeHtml(paidLabel)}</span>`;
        } else if (pay?.status === 'in_progress') {
          payHtml = `<span style="color:#b45309;font-weight:700;">⏳ Proses ${formatCompactRp(pay.total_pending)}</span>`;
        } else if (feeTxt) {
          payHtml = `<span style="color:#64748b;">Fee ${escapeHtml(feeTxt)} • Blm Bayar</span>`;
        }
        return `
          <div class="tnt-camp-card ${isDone ? 'done' : ''}">
            <div class="tnt-camp-card-top">
              <span class="tnt-camp-name" title="${escapeHtml(c.campaign_nama)}">${escapeHtml(c.campaign_nama)}</span>
              <span class="tnt-camp-vt">${count}/${target} VT</span>
            </div>
            <div class="tnt-prog-track"><div class="tnt-prog-fill" style="width:${pct}%"></div></div>
            ${unameMeta || c.sample_progress || payHtml ? `<div class="tnt-camp-meta" style="gap:6px;flex-wrap:wrap;">${unameMeta ? `<span>${escapeHtml(unameMeta)}</span>` : ''}${payHtml}${c.sample_progress ? `<span>${escapeHtml(c.sample_progress)}</span>` : ''}</div>` : ''}
          </div>
        `;
      })
      .join('');

    const otherCampsHtml = otherCamps
      .map((c) => {
        const st = (c.approval || 'pending').toLowerCase();
        const uTag = hasMultiCreators && c.creator_username ? ` (@${c.creator_username})` : '';
        return `<span class="tnt-mini-status ${escapeHtml(st)}">${escapeHtml(c.campaign_nama)}${escapeHtml(uTag)} • ${escapeHtml(st)}</span>`;
      })
      .join('');

    const tagPillsHtml = (ctx?.waTags || [])
      .map((t) => {
        const stLabel = INPAGE_STATUS_LABELS[t.status_followup] || t.status_followup;
        const titleAttr = t.notes ? ` title="${escapeHtml(t.notes)}"` : '';
        return `<span class="tnt-pill tnt-pill-tag"${titleAttr}>🏷️ ${escapeHtml(t.campaign_nama)}: ${escapeHtml(stLabel)}</span>`;
      })
      .join('');

    // Quick Tagging Controls
    const tagCampaignList =
      inpageCampaigns.length > 0
        ? inpageCampaigns
        : (ctx?.dbCampaigns || []).map((c) => ({ id: c.campaign_id, nama: c.campaign_nama }));

    const campOptionsHtml = tagCampaignList
      .map((c) => `<option value="${c.id}">${escapeHtml(c.nama)}</option>`)
      .join('');

    const statusOptionsHtml = Object.entries(INPAGE_STATUS_LABELS)
      .map(([val, lbl]) => `<option value="${val}">${escapeHtml(lbl)}</option>`)
      .join('');

    const quickTagBoxHtml =
      tagCampaignList.length > 0
        ? `
        <div class="tnt-quick-tag-box">
          <select class="tnt-inpage-select" data-tnt-tag="campaign">
            <option value="">-- Campaign --</option>
            ${campOptionsHtml}
          </select>
          <select class="tnt-inpage-select" data-tnt-tag="status">
            ${statusOptionsHtml}
          </select>
          <button class="tnt-bar-btn primary" data-tnt-act="quick-tag">Simpan Tag</button>
        </div>`
        : '';

    const row2Html = !inpageCollapsed
      ? `
        ${campCardsHtml || tagPillsHtml ? `<div class="tnt-bar-row"><div class="tnt-camp-cards">${campCardsHtml}${tagPillsHtml}</div></div>` : ''}
        ${otherCampsHtml ? `<div class="tnt-bar-row"><div class="tnt-other-camps">${otherCampsHtml}</div></div>` : ''}
        ${quickTagBoxHtml ? `<div class="tnt-bar-row"><div class="tnt-bar-left">${quickTagBoxHtml}</div><span class="tnt-meta-txt" data-tnt-feedback></span></div>` : ''}
      `
      : '';

    bar.className = inpageCollapsed ? 'collapsed' : '';
    bar.innerHTML = `
      <div class="tnt-bar-row">
        <div class="tnt-bar-left">
          ${avatarHtml}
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

    // Pre-select campaign pertama dari dbCampaigns jika ada
    const campSel = bar.querySelector('[data-tnt-tag="campaign"]');
    if (campSel && ctx?.dbCampaigns?.[0]?.campaign_id) {
      campSel.value = String(ctx.dbCampaigns[0].campaign_id);
    }

    bar.querySelector('[data-tnt-act="refresh"]')?.addEventListener('click', () => {
      delete inpageContextCache[phone];
      fetchInpageContext(phone, true);
    });
    bar.querySelector('[data-tnt-act="toggle"]')?.addEventListener('click', () => {
      inpageCollapsed = !inpageCollapsed;
      renderInpageBar(snap);
    });
    bar.querySelector('[data-tnt-act="quick-tag"]')?.addEventListener('click', () => {
      const campaignId = Number(bar.querySelector('[data-tnt-tag="campaign"]')?.value || 0);
      const statusFollowup = bar.querySelector('[data-tnt-tag="status"]')?.value || 'follow_up_vt';
      const fb = bar.querySelector('[data-tnt-feedback]');
      if (!campaignId) {
        if (fb) fb.textContent = 'Pilih campaign dulu!';
        return;
      }
      if (fb) fb.textContent = 'Menyimpan...';
      chrome.runtime.sendMessage(
        {
          type: 'SAVE_WA_TAG',
          phone,
          campaignId,
          statusFollowup,
          lastChatDirection: snap?.lastDirection || null,
          lastChatAt: snap?.lastSentAtIso || null,
        },
        (res) => {
          if (res?.success) {
            if (res.context) inpageContextCache[phone] = res.context;
            renderInpageBar(extractActiveChatSnapshot());
            decorateChatListBadges();
          } else if (fb) {
            fb.textContent = res?.error || 'Gagal simpan';
          }
        }
      );
    });

    bar.querySelector('[data-tnt-act="quick-save-vt"]')?.addEventListener('click', () => {
      const latestVt = vtLinks[vtLinks.length - 1];
      if (!latestVt) return;
      const campaignId =
        Number(bar.querySelector('[data-tnt-tag="campaign"]')?.value || 0) ||
        ctx?.dbCampaigns?.find((c) => c.videos_count < Math.max(c.qty_vt, 2))?.campaign_id ||
        ctx?.dbCampaigns?.[0]?.campaign_id ||
        0;
      const fb = bar.querySelector('[data-tnt-feedback]');
      if (!campaignId) {
        if (fb) fb.textContent = 'Pilih campaign di dropdown dulu untuk simpan VT!';
        return;
      }
      if (fb) fb.textContent = 'Menyimpan VT...';
      chrome.runtime.sendMessage(
        {
          type: 'SAVE_TIKTOK_VT',
          campaignId,
          phone,
          linkVideo: latestVt.url,
        },
        (res) => {
          if (res?.success) {
            if (res.context) inpageContextCache[phone] = res.context;
            renderInpageBar(extractActiveChatSnapshot());
            decorateChatListBadges();
          } else if (fb) {
            fb.textContent = res?.error || 'Gagal simpan VT';
          }
        }
      );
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
        if (Array.isArray(res.campaigns) && res.campaigns.length > 0) inpageCampaigns = res.campaigns;
        if (res.context) inpageContextCache[phone] = res.context;
      }
      renderInpageBar(extractActiveChatSnapshot());
    });
  }

  const LABEL_PALETTE = [
    { bg: '#7c2d12', fg: '#ffedd5' }, // Coklat/Orange tua (mirip MACRO THE FACE)
    { bg: '#991b1b', fg: '#fee2e2' }, // Merah tua (mirip FELAUFEE)
    { bg: '#3f6212', fg: '#ecfccb' }, // Hijau zaitun (mirip THE FACE)
    { bg: '#1e40af', fg: '#dbeafe' }, // Biru tua
    { bg: '#6b21a8', fg: '#f3e8ff' }, // Ungu tua
    { bg: '#0f766e', fg: '#ccfbf1' }, // Teal tua
    { bg: '#854d0e', fg: '#fef9c3' }, // Amber tua
  ];

  function getLabelColor(name) {
    let hash = 0;
    const str = String(name || '');
    for (let i = 0; i < str.length; i++) {
      hash = (hash * 31 + str.charCodeAt(i)) >>> 0;
    }
    return LABEL_PALETTE[hash % LABEL_PALETTE.length];
  }

  function renderChatListFilterBar() {
    const paneSide = document.querySelector('#pane-side');
    if (!paneSide) return;
    ensureInpageStyles();

    // Kumpulkan daftar campaign dari inpageCampaigns + cache context jika belum lengkap
    const campMap = new Map();
    for (const c of inpageCampaigns) {
      campMap.set(String(c.id), c.nama);
    }
    for (const ctx of Object.values(inpageContextCache)) {
      for (const c of ctx?.dbCampaigns || []) {
        if (!campMap.has(String(c.campaign_id))) {
          campMap.set(String(c.campaign_id), c.campaign_nama);
        }
      }
      for (const t of ctx?.waTags || []) {
        if (!campMap.has(String(t.campaign_id))) {
          campMap.set(String(t.campaign_id), t.campaign_nama);
        }
      }
    }

    let filterBar = document.getElementById('tnt-chatlist-filter-bar');
    if (!filterBar) {
      filterBar = document.createElement('div');
      filterBar.id = 'tnt-chatlist-filter-bar';
      paneSide.insertAdjacentElement('beforebegin', filterBar);
    }

    const optionsHtml = Array.from(campMap.entries())
      .map(
        ([id, nama]) =>
          `<option value="${escapeHtml(id)}" ${String(id) === String(chatListFilterCampaignId) ? 'selected' : ''}>${escapeHtml(nama)}</option>`
      )
      .join('');

    const currentSig = `${campMap.size}|${chatListFilterCampaignId}|${chatListFocusMode}`;
    if (filterBar.getAttribute('data-sig') === currentSig) return;
    filterBar.setAttribute('data-sig', currentSig);

    filterBar.innerHTML = `
      <span style="font-weight:700;color:#4f46e5;white-space:nowrap;">🏷️ Filter:</span>
      <select id="tntChatListCampaignFilter">
        <option value="">Semua Campaign</option>
        ${optionsHtml}
      </select>
      <label class="tnt-focus-toggle" title="Redupkan chat yang tidak ikut campaign terpilih">
        <input type="checkbox" id="tntChatListFocusChk" ${chatListFocusMode ? 'checked' : ''} />
        Fokus
      </label>
    `;

    filterBar.querySelector('#tntChatListCampaignFilter')?.addEventListener('change', (e) => {
      chatListFilterCampaignId = e.target.value || '';
      localStorage.setItem('tnt_wa_chatlist_filter_camp', chatListFilterCampaignId);
      filterBar.removeAttribute('data-sig');
      decorateChatListBadges();
    });

    filterBar.querySelector('#tntChatListFocusChk')?.addEventListener('change', (e) => {
      chatListFocusMode = Boolean(e.target.checked);
      localStorage.setItem('tnt_wa_chatlist_focus', chatListFocusMode ? '1' : '0');
      filterBar.removeAttribute('data-sig');
      decorateChatListBadges();
    });
  }

  function decorateChatListBadges() {
    if (!inpageUiEnabled) return;
    const paneSide = document.querySelector('#pane-side');
    if (!paneSide) return;
    ensureInpageStyles();

    if (inpageCampaigns.length === 0 && !campaignsInitRequested) {
      campaignsInitRequested = true;
      chrome.runtime.sendMessage({ type: 'GET_INPAGE_CONTEXT', phone: '' }, (res) => {
        if (res?.success && Array.isArray(res.campaigns)) {
          inpageCampaigns = res.campaigns;
          renderChatListFilterBar();
        }
      });
    }

    renderChatListFilterBar();

    const rows = Array.from(
      paneSide.querySelectorAll('[role="listitem"], [data-testid="cell-frame-container"]')
    );
    const phonesToLookup = [];
    const filterCampId = Number(chatListFilterCampaignId || 0);

    for (const row of rows) {
      const titleEl =
        row.querySelector('[data-testid="cell-frame-title"]') ||
        row.querySelector('span[title][dir="auto"]') ||
        row.querySelector('span[title]');
      if (!titleEl) continue;

      let phone = row.getAttribute('data-tnt-phone');
      if (!phone) {
        const rawText = titleEl.getAttribute('title') || titleEl.textContent || '';
        const match = rawText.match(/(\+?\d[\d\s\-().]{7,20}\d)/);
        if (!match) {
          if (filterCampId > 0 && chatListFocusMode) row.classList.add('tnt-row-dimmed');
          else row.classList.remove('tnt-row-dimmed');
          continue;
        }
        phone = normalizePhone(match[1]);
        if (!phone) continue;
        row.setAttribute('data-tnt-phone', phone);
      }

      const ctx = inpageContextCache[phone];
      if (!ctx) {
        if (!inpagePendingPhones.has(phone)) {
          phonesToLookup.push(phone);
        }
        continue;
      }

      // Tampilkan alias visual @username di sebelah nomor WA pada daftar chat kiri
      const aliasUsername = ctx.creator?.username || ctx.staging?.username || null;
      const existingAlias = row.querySelector('.tnt-chatlist-username');
      if (aliasUsername) {
        let aliasEl = existingAlias;
        if (!aliasEl) {
          aliasEl = document.createElement('span');
          aliasEl.className = 'tnt-chatlist-username';
          titleEl.insertAdjacentElement('afterend', aliasEl);
        }
        const aliasTxt = `@${aliasUsername}`;
        if (aliasEl.textContent !== aliasTxt) {
          aliasEl.textContent = aliasTxt;
          aliasEl.title = ctx.creator?.display_name ? `${aliasTxt} (${ctx.creator.display_name})` : aliasTxt;
        }
      } else if (existingAlias) {
        existingAlias.remove();
      }

      // Kumpulkan label campaign: jika ada filter campaign, tampilkan HANYA campaign terpilih
      const labelItems = [];
      const seenNames = new Set();

      for (const t of ctx.waTags || []) {
        if (filterCampId > 0 && Number(t.campaign_id) !== filterCampId) continue;
        const key = String(t.campaign_nama || '').trim().toUpperCase();
        if (!key || seenNames.has(key)) continue;
        seenNames.add(key);
        labelItems.push({ name: t.campaign_nama, vtTxt: '' });
      }
      for (const c of ctx.dbCampaigns || []) {
        if (filterCampId > 0 && Number(c.campaign_id) !== filterCampId) continue;
        if (filterCampId === 0 && c.approval !== 'approved' && labelItems.length >= 2) continue;
        const key = String(c.campaign_nama || '').trim().toUpperCase();
        if (!key || seenNames.has(key)) continue;
        seenNames.add(key);
        const target = Math.max(Number(c.qty_vt || 0), 2);
        labelItems.push({
          name: c.campaign_nama,
          vtTxt: c.approval === 'approved' ? ` ${c.videos_count}/${target}` : '',
        });
      }

      if (filterCampId > 0 && chatListFocusMode && labelItems.length === 0) {
        row.classList.add('tnt-row-dimmed');
      } else {
        row.classList.remove('tnt-row-dimmed');
      }

      const existingLabelRow = row.querySelector('.tnt-chatlist-labels');
      if (labelItems.length === 0) {
        if (existingLabelRow) existingLabelRow.remove();
        continue;
      }

      // Cari container teks di bawah pesan terakhir (sejajar WA Business Labels)
      const secondaryEl =
        row.querySelector('[data-testid="cell-frame-secondary"]') ||
        row.querySelector('div[role="gridcell"] > div:nth-child(2)') ||
        titleEl.closest('div[role="gridcell"]')?.parentElement;

      const hostContainer = secondaryEl?.parentElement || titleEl.parentElement?.parentElement;
      if (!hostContainer) continue;

      let labelRow = existingLabelRow;
      if (!labelRow) {
        labelRow = document.createElement('div');
        labelRow.className = 'tnt-chatlist-labels';
        hostContainer.appendChild(labelRow);
      }

      const visibleLabels = labelItems.slice(0, 3);
      const extraCount = labelItems.length - visibleLabels.length;

      labelRow.innerHTML =
        visibleLabels
          .map((item) => {
            const col = getLabelColor(item.name);
            return `<span class="tnt-wa-label-pill" style="background:${col.bg};color:${col.fg}" title="${escapeHtml(item.name)}">${escapeHtml(item.name)}${escapeHtml(item.vtTxt)}</span>`;
          })
          .join('') +
        (extraCount > 0
          ? `<span class="tnt-wa-label-pill" style="background:#334155;color:#f8fafc">+${extraCount}</span>`
          : '');
    }

    if (phonesToLookup.length > 0) {
      const batch = Array.from(new Set(phonesToLookup)).slice(0, 40);
      batch.forEach((p) => inpagePendingPhones.add(p));
      chrome.runtime.sendMessage({ type: 'LOOKUP_INPAGE_BATCH', phones: batch }, (res) => {
        batch.forEach((p) => inpagePendingPhones.delete(p));
        if (res?.success && res.contexts) {
          Object.assign(inpageContextCache, res.contexts);
          decorateChatListBadges();
        }
      });
    }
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

  function getActiveHeaderTitle() {
    return (
      document.querySelector('[data-testid="conversation-info-header-chat-title"]')?.textContent?.trim() ||
      document.querySelector('#main header span[dir="auto"]')?.textContent?.trim() ||
      document.querySelector('#main header span[title]')?.getAttribute('title')?.trim() ||
      null
    );
  }

  function detectPhoneFromDom(headerTitle) {
    // 1. Cek header chat aktif (#main header)
    const headerSelectors = [
      '#main header [data-testid="conversation-info-header-chat-title"]',
      '#main header span[dir="auto"]',
      '#main header span[title]',
    ];

    for (const sel of headerSelectors) {
      const nodes = Array.from(document.querySelectorAll(sel));
      for (const el of nodes) {
        if (el.closest('#tnt-wa-inpage-bar')) continue;
        const raw = el.getAttribute?.('title') || el.textContent || '';
        const match = raw.match(/(\+?\d[\d\s\-().]{7,20}\d)/);
        if (match) {
          const norm = normalizePhone(match[1]);
          if (norm) return norm;
        }
      }
    }

    // 2. Cek atribut data-id pada bubble pesan di #main (mengandung <nomor>@c.us meski kontak sudah disave namanya!)
    const msgWithJid = document.querySelector('#main div[data-id*="@c.us"]');
    if (msgWithJid) {
      const dataId = msgWithJid.getAttribute('data-id') || '';
      const jidMatch = dataId.match(/(?:true|false)_(\d{9,15})@c\.us/i);
      if (jidMatch) {
        const norm = normalizePhone(jidMatch[1]);
        if (norm) return norm;
      }
    }

    // 3. Cek panel Info Kontak di kanan jika sedang terbuka
    const drawer = document.querySelector('[data-testid="contact-info-drawer"], div[aria-label="Info kontak"], div[aria-label="Contact info"]');
    if (drawer) {
      const spans = Array.from(drawer.querySelectorAll('span[dir="auto"], span.selectable-text'));
      for (const sp of spans) {
        const raw = sp.textContent || '';
        const match = raw.match(/(\+?\d[\d\s\-().]{7,20}\d)/);
        if (match) {
          const norm = normalizePhone(match[1]);
          if (norm) return norm;
        }
      }
    }

    // 4. Gunakan lastActiveTargetPhone HANYA jika header chat masih sama dengan chat yang dibuka dari Side Panel
    if (lastActiveTargetPhone && lastActiveOpenedHeader && headerTitle && headerTitle === lastActiveOpenedHeader) {
      return lastActiveTargetPhone;
    }

    if (headerTitle && lastActiveOpenedHeader && headerTitle !== lastActiveOpenedHeader) {
      lastActiveTargetPhone = null;
      lastActiveOpenedHeader = null;
    }

    return null;
  }

  function detectChatFlags(mainEl, headerTitle) {
    const headerText = (mainEl.querySelector('header')?.textContent || '').toLowerCase();
    const titleLower = String(headerTitle || '').toLowerCase();
    const isGroupChat = Boolean(
      mainEl.querySelector('div[data-id*="@g.us"]') ||
        headerText.includes('info grup') ||
        headerText.includes('group info')
    );
    const isSelfChat = Boolean(
      /\((anda|you)\)\s*$/i.test(titleLower) ||
        headerText.includes('kirim pesan ke diri sendiri') ||
        headerText.includes('message yourself')
    );
    return { isGroupChat, isSelfChat };
  }

  function extractActiveChatSnapshot() {
    const mainEl = document.querySelector('#main') || document.querySelector('main');
    if (!mainEl) {
      return { hasOpenChat: false };
    }

    const headerTitle = getActiveHeaderTitle();
    const { isGroupChat, isSelfChat } = detectChatFlags(mainEl, headerTitle);
    const detectedPhone = isGroupChat || isSelfChat ? null : detectPhoneFromDom(headerTitle);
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

    const inboundCount = allMessages.filter((m) => m.direction === 'in').length;
    const outboundCount = allMessages.filter((m) => m.direction === 'out').length;
    const lastMsg = allMessages[allMessages.length - 1] || null;
    const messagesForBackup = allMessages.slice(-150);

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
      isGroupChat,
      isSelfChat,
      headerTitle,
      detectedPhone,
      inboundCount,
      outboundCount,
      lastDirection: lastMsg?.direction || null,
      lastSentAtIso: lastMsg?.sentAtIso || null,
      lastSentAtRaw: lastMsg?.sentAtRaw || null,
      lastMessagePreview: lastMsg?.messageText?.slice(0, 120) || null,
      detectedTikTokLinks,
      messages: messagesForBackup,
    };
  }

  function findComposeBox() {
    return (
      document.querySelector('#main footer [contenteditable="true"][data-tab]') ||
      document.querySelector('#main footer [contenteditable="true"][data-lexical-editor="true"]') ||
      document.querySelector('footer [contenteditable="true"]')
    );
  }

  function findSendButton() {
    const direct =
      document.querySelector('#main footer button[aria-label="Send"]') ||
      document.querySelector('#main footer button[aria-label="Kirim"]') ||
      document.querySelector('#main footer button[data-tab="11"]');
    if (direct) return direct;
    const icon = document.querySelector('#main footer span[data-icon="send"], #main footer span[data-icon="wds-ic-send-filled"]');
    return icon ? icon.closest('button') : null;
  }

  function checkInvalidPhoneModal() {
    const modal = document.querySelector('[data-testid="popup-controls-ok"], div[role="dialog"]');
    if (!modal) return false;
    const txt = (modal.textContent || '').toLowerCase();
    if (
      txt.includes('invalid') ||
      txt.includes('tidak valid') ||
      txt.includes('not on whatsapp') ||
      txt.includes('tidak terdaftar')
    ) {
      const okBtn =
        document.querySelector('[data-testid="popup-controls-ok"]') ||
        modal.querySelector('button');
      if (okBtn) okBtn.click();
      return true;
    }
    return false;
  }

  async function sendMessageToActiveChat(text, autoSend = true) {
    const deadline = Date.now() + 10000;
    let composeEl = null;
    while (Date.now() < deadline) {
      if (checkInvalidPhoneModal()) {
        return { success: false, error: 'Nomor tidak terdaftar di WhatsApp.' };
      }
      composeEl = findComposeBox();
      if (composeEl) break;
      await sleep(300);
    }

    if (!composeEl) {
      return { success: false, error: 'Kolom ketik WA Web tidak muncul (timeout).' };
    }

    await setEditableText(composeEl, String(text || ''));
    await sleep(300);

    if (!autoSend) {
      return { success: true, sent: false };
    }

    const sendBtn = findSendButton();
    if (sendBtn) {
      sendBtn.click();
    } else {
      composeEl.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', keyCode: 13, which: 13, bubbles: true })
      );
    }
    await sleep(450);
    return { success: true, sent: true };
  }

  function findSearchInput() {
    const selectors = [
      '[data-testid="chat-list-search-container"] [contenteditable="true"]',
      '[data-testid="chat-list-search-container"] input',
      '#side input[type="text"]',
      '#side input[aria-label*="Cari"]',
      '#side input[aria-label*="Search"]',
      '#side input[placeholder*="Cari"]',
      '#side input[placeholder*="Search"]',
      '#side div[role="textbox"][contenteditable="true"]',
      '#side [data-lexical-editor="true"]',
    ];
    for (const sel of selectors) {
      const el = document.querySelector(sel);
      if (el && !el.closest('#main') && !el.closest('footer')) return el;
    }
    return null;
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

    // ContentEditable Lexical editor di WA Web:
    // execCommand('selectAll') + 'delete' + 'insertText' sudah memicu event input native Lexical.
    // Jangan dispatch InputEvent('input', { data: value }) lagi karena menyebabkan teks masuk 2x!
    document.execCommand('selectAll', false, null);
    document.execCommand('delete', false, null);
    if (value) {
      document.execCommand('insertText', false, value);
    }
  }

  async function searchAndInspectRow(phone) {
    const searchEl = findSearchInput();
    if (!searchEl) return { found: false, reason: 'search_not_found' };

    // Cari pakai 9-10 digit terakhir agar cocok dengan format 08... maupun +62 8...
    const searchQuery = phone.startsWith('62') ? phone.slice(2) : phone;
    await setEditableText(searchEl, searchQuery);
    await sleep(750);

    const rows = Array.from(
      document.querySelectorAll(
        '[data-testid="chat-list"] [data-testid="cell-frame-container"], #pane-side [data-testid="cell-frame-container"], #pane-side [role="listitem"], #pane-side [role="row"]'
      )
    );
    if (rows.length === 0) {
      return { found: false, row: null };
    }

    // Pastikan hasil pencarian benar-benar cocok dengan nomor (bukan chat pinned yang tidak terfilter)
    const tailDigits = phone.slice(-8);
    const matchedRow =
      rows.find((r) => (r.textContent || '').replace(/\D/g, '').includes(tailDigits)) ||
      (rows.length <= 2 ? rows[0] : null);
    if (!matchedRow) {
      return { found: false, row: null };
    }

    const firstRow = matchedRow;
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

  function findNewChatButton() {
    const direct =
      document.querySelector('[data-testid="new-chat-btn"]') ||
      document.querySelector('button[aria-label*="Obrolan baru"], button[aria-label*="New chat"]');
    if (direct) return direct;
    const titles = Array.from(document.querySelectorAll('svg title'));
    for (const t of titles) {
      if (t.textContent?.trim() === 'ic-add') {
        const btn = t.closest('button, [role="button"]');
        if (btn) return btn;
      }
    }
    return null;
  }

  function closeNewChatDrawer() {
    const backBtn =
      document.querySelector('[data-testid="back"]') ||
      document.querySelector('button[aria-label*="Kembali"], button[aria-label*="Back"]');
    if (backBtn) {
      backBtn.click();
      return;
    }
    const titles = Array.from(document.querySelectorAll('svg title'));
    for (const t of titles) {
      const txt = t.textContent?.trim() || '';
      if (txt === 'back' || txt === 'ic-arrow-back' || txt === 'arrow-back') {
        const btn = t.closest('button, [role="button"]');
        if (btn) {
          btn.click();
          return;
        }
      }
    }
  }

  async function openViaNewChatDrawer(phone) {
    const newChatBtn = findNewChatButton();
    if (!newChatBtn) return { supported: false };

    const prevSearchEl = findSearchInput();

    ['mousedown', 'mouseup', 'click'].forEach((evt) => {
      newChatBtn.dispatchEvent(new MouseEvent(evt, { bubbles: true, cancelable: true, view: window }));
    });
    await sleep(500);

    // Cari input pencarian di dalam panel Obrolan Baru (WAJIB di luar #main & footer, dan bukan search box #side lama)
    const findDrawerSearchInput = () => {
      const active = document.activeElement;
      if (
        active &&
        active !== prevSearchEl &&
        !active.closest('#main') &&
        !active.closest('footer') &&
        (active.tagName === 'INPUT' || active.getAttribute('contenteditable') === 'true')
      ) {
        return active;
      }
      const boxes = Array.from(
        document.querySelectorAll('#app div[role="textbox"][contenteditable="true"], #app input[type="text"], #app input[type="search"]')
      );
      for (const el of boxes) {
        if (el === prevSearchEl) continue;
        if (el.closest('#main') || el.closest('footer')) continue;
        const rect = el.getBoundingClientRect();
        if (rect.width > 40 && rect.height > 10) return el;
      }
      return null;
    };

    let inputEl = null;
    const waitInputDeadline = Date.now() + 1500;
    while (Date.now() < waitInputDeadline) {
      inputEl = findDrawerSearchInput();
      if (inputEl) break;
      await sleep(150);
    }
    if (!inputEl) {
      closeNewChatDrawer();
      return { supported: false };
    }

    await setEditableText(inputEl, `+${phone}`);
    const tailDigits = phone.slice(-8);
    const deadline = Date.now() + 4000;
    let matchedRow = null;

    while (Date.now() < deadline) {
      await sleep(300);
      const candidates = Array.from(
        document.querySelectorAll('[role="listitem"], [data-testid="cell-frame-container"], [role="button"]')
      );
      for (const el of candidates) {
        if (el.closest('#main')) continue;
        const txtDigits = (el.textContent || '').replace(/\D/g, '');
        if (txtDigits.includes(tailDigits)) {
          matchedRow = el;
          break;
        }
      }
      if (matchedRow) break;
    }

    if (!matchedRow) {
      closeNewChatDrawer();
      return { supported: true, found: false, error: 'Nomor tidak terdaftar di WhatsApp.' };
    }

    const clickTarget =
      matchedRow.querySelector('[role="gridcell"], [data-testid="cell-frame-title"]') || matchedRow;
    ['mousedown', 'mouseup', 'click'].forEach((evt) => {
      clickTarget.dispatchEvent(new MouseEvent(evt, { bubbles: true, cancelable: true, view: window }));
    });
    await sleep(550);
    lastActiveOpenedHeader = getActiveHeaderTitle();
    const snapshot = extractActiveChatSnapshot();
    return { supported: true, found: true, snapshot };
  }

  async function openChatByPhone(rawPhone) {
    const phone = normalizePhone(rawPhone);
    if (!phone) return { success: false, error: 'Nomor WhatsApp tidak valid.' };

    lastActiveTargetPhone = phone;
    lastActiveOpenedHeader = null;

    // 1. Coba buka cepat lewat Search Box jika sudah pernah ada riwayat chat (tanpa reload)
    const searchRes = await searchAndInspectRow(phone);
    if (searchRes.found && searchRes.row) {
      const targetEl = searchRes.row.querySelector('[role="gridcell"], [data-testid="cell-frame-title"]') || searchRes.row;
      ['mousedown', 'mouseup', 'click'].forEach((evt) => {
        targetEl.dispatchEvent(new MouseEvent(evt, { bubbles: true, cancelable: true, view: window }));
      });
      await sleep(350);
      await clearSearchBox();
      await sleep(500);
      lastActiveOpenedHeader = getActiveHeaderTitle();
      const snapshot = extractActiveChatSnapshot();
      return { success: true, method: 'search', phone, snapshot };
    }

    await clearSearchBox();

    // 2. Buka lewat drawer "Obrolan Baru" (tanpa reload tab WA Web!)
    const drawerRes = await openViaNewChatDrawer(phone);
    if (drawerRes.supported) {
      if (drawerRes.found) {
        return { success: true, method: 'new_chat_drawer', phone, snapshot: drawerRes.snapshot };
      }
      return { success: false, error: drawerRes.error || 'Nomor tidak terdaftar di WhatsApp.' };
    }

    // 3. Fallback terakhir jika tombol Obrolan Baru tidak ditemukan: navigasi URL
    return { success: true, method: 'needs_navigate', phone };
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
      if (snap.hasOpenChat) {
        if (snap.detectedPhone) {
          fetchInpageContext(snap.detectedPhone, false);
        }
        renderInpageBar(snap);

        const firstMsgId = snap.messages?.[0]?.waMessageId || '';
        const lastMsgId = snap.messages?.[snap.messages.length - 1]?.waMessageId || '';
        const sig = `${snap.detectedPhone || ''}|${snap.isGroupChat ? 'G' : snap.isSelfChat ? 'S' : 'P'}|${snap.headerTitle || ''}|${snap.messages?.length || 0}|${firstMsgId}|${lastMsgId}|${(snap.detectedTikTokLinks || []).length}`;
        if (sig !== lastSnapshotSignature) {
          lastSnapshotSignature = sig;
          chrome.runtime.sendMessage({
            type: 'WA_CHAT_UPDATED',
            snapshot: snap,
          }).catch(() => {});
        }
      }
    }, 650);

    clearTimeout(chatListTimer);
    chatListTimer = setTimeout(() => {
      decorateChatListBadges();
    }, 400);
  }

  const domObserver = new MutationObserver(() => {
    scheduleSnapshotBroadcast();
  });

  if (document.body) {
    chrome.storage.local.get(['tnt_wa_inpage_enabled'], (res) => {
      inpageUiEnabled = res?.tnt_wa_inpage_enabled !== false;
      if (inpageUiEnabled) {
        setTimeout(decorateChatListBadges, 1500);
      }
    });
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
        if (message.type === 'SET_INPAGE_UI_ENABLED') {
          inpageUiEnabled = message.enabled !== false;
          if (!inpageUiEnabled) {
            clearAllInpageUi();
          } else {
            renderInpageBar(extractActiveChatSnapshot());
            decorateChatListBadges();
          }
          sendResponse({ success: true, enabled: inpageUiEnabled });
          return;
        }
        if (message.type === 'REFRESH_INPAGE_CONTEXT') {
          if (message.baseUrl) inpageBaseUrl = message.baseUrl;
          inpageContextCache = {};
          const snap = extractActiveChatSnapshot();
          if (snap?.detectedPhone) {
            fetchInpageContext(snap.detectedPhone, true).then(() => renderInpageBar(snap));
          } else {
            renderInpageBar(snap);
          }
          decorateChatListBadges();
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
          const composeEl = findComposeBox();
          if (!composeEl) {
            sendResponse({ success: false, error: 'Kolom ketik pesan WA Web tidak ditemukan.' });
            return;
          }
          await setEditableText(composeEl, String(message.text || ''));
          sendResponse({ success: true });
          return;
        }
        if (message.type === 'SEND_MESSAGE_TO_ACTIVE_CHAT') {
          const res = await sendMessageToActiveChat(message.text || '', message.autoSend !== false);
          sendResponse(res);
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
