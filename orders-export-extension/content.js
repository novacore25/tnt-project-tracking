(() => {
  const STATE_KEY = 'tnt_orders_export_state';
  let stopFlag = false;
  let isRunning = false;

  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  function clickEl(el) {
    if (!el) return false;
    ['mousedown', 'mouseup', 'click'].forEach((evt) => {
      el.dispatchEvent(new MouseEvent(evt, { bubbles: true, cancelable: true, view: window }));
    });
    return true;
  }

  function isVisible(el) {
    if (!el) return false;
    const style = window.getComputedStyle(el);
    return style.display !== 'none' && style.visibility !== 'hidden' && el.offsetParent !== null;
  }

  function saveState(patch) {
    chrome.storage.local.get([STATE_KEY], (res) => {
      const prev = res[STATE_KEY] || { running: false, statusText: '', current: 0, total: 0, logs: [] };
      const next = { ...prev, ...patch };
      if (Array.isArray(next.logs) && next.logs.length > 80) {
        next.logs = next.logs.slice(-80);
      }
      chrome.storage.local.set({ [STATE_KEY]: next });
      chrome.runtime.sendMessage({ type: 'EXPORT_STATE_UPDATED', state: next }).catch(() => {});
    });
  }

  function appendLog(msg, kind = 'info', extraPatch = {}) {
    chrome.storage.local.get([STATE_KEY], (res) => {
      const prev = res[STATE_KEY] || { running: true, statusText: '', current: 0, total: 0, logs: [] };
      const logs = [...(prev.logs || []), { msg, kind, ts: Date.now() }].slice(-80);
      const next = { ...prev, ...extraPatch, logs };
      chrome.storage.local.set({ [STATE_KEY]: next });
      chrome.runtime.sendMessage({ type: 'EXPORT_STATE_UPDATED', state: next }).catch(() => {});
    });
  }

  function findButtonByText(root, text) {
    const btns = Array.from((root || document).querySelectorAll('button'));
    return btns.find((b) => (b.textContent || '').trim().toLowerCase() === text.toLowerCase()) || null;
  }

  function getExportOrdersDrawer() {
    const d = document.querySelector('div[data-e2e="90a816e2-b4c6-a86c"]');
    if (d && !d.classList.contains('arco-drawer-wrapper-hide')) return d;
    return null;
  }

  function getExportedHistoryDrawer() {
    const d = document.querySelector('div[data-e2e="ba972d21-a650-0517"]');
    if (d && !d.classList.contains('arco-drawer-wrapper-hide')) return d;
    return null;
  }

  async function closeAnyOpenDrawer() {
    const drawers = [getExportOrdersDrawer(), getExportedHistoryDrawer()].filter(Boolean);
    for (const d of drawers) {
      const closeBtn =
        d.querySelector('.arco-drawer-close-icon') ||
        d.querySelector('span[aria-label="Close"]') ||
        d.querySelector('.arco-drawer-header .arco-icon-hover');
      if (closeBtn) {
        clickEl(closeBtn);
      } else {
        const mask = d.querySelector('.arco-drawer-mask');
        if (mask) clickEl(mask);
      }
    }
    await sleep(450);
  }

  async function openExportOrdersDrawer() {
    if (getExportOrdersDrawer()) return getExportOrdersDrawer();
    const btn =
      document.querySelector('button[data-e2e="e62fc1ef-e5b9-6511"]') ||
      findButtonByText(document, 'Export orders');
    if (!btn) throw new Error('Tombol "Export orders" tidak ditemukan.');
    clickEl(btn);

    const deadline = Date.now() + 5000;
    while (Date.now() < deadline) {
      const d = getExportOrdersDrawer();
      if (d) return d;
      await sleep(200);
    }
    throw new Error('Drawer "Export orders" tidak terbuka.');
  }

  async function openExportedHistoryDrawer() {
    const btn =
      document.querySelector('button[data-e2e="d9060df3-b177-7d54"]') ||
      findButtonByText(document, 'Exported');
    if (!btn) throw new Error('Tombol "Exported" tidak ditemukan.');
    clickEl(btn);

    const deadline = Date.now() + 5000;
    while (Date.now() < deadline) {
      const d = getExportedHistoryDrawer();
      if (d) return d;
      await sleep(200);
    }
    throw new Error('Drawer "Exported" tidak terbuka.');
  }

  async function selectArcoFieldOption(drawer, fieldLabel, optionText) {
    const form = drawer.querySelector('form[data-e2e="7144efdf-7031-3ec0"]') || drawer;
    const formItems = Array.from(form.querySelectorAll('.arco-form-item'));
    const targetItem = formItems.find((item) => {
      const lbl = item.querySelector('label, .arco-form-label-item');
      return (lbl?.textContent || '').trim().toLowerCase().includes(fieldLabel.toLowerCase());
    });

    if (!targetItem) {
      throw new Error(`Field "${fieldLabel}" tidak ditemukan di form.`);
    }

    const selectTrigger =
      targetItem.querySelector('.arco-select-view') ||
      targetItem.querySelector('[role="combobox"]') ||
      targetItem.querySelector('.arco-select');

    if (!selectTrigger) {
      throw new Error(`Dropdown "${fieldLabel}" tidak ditemukan.`);
    }

    clickEl(selectTrigger);
    await sleep(300);

    const deadline = Date.now() + 3000;
    let chosen = null;
    while (Date.now() < deadline) {
      const popups = Array.from(document.querySelectorAll('.arco-select-popup, [role="listbox"]')).filter(isVisible);
      for (const pop of popups) {
        const opts = Array.from(pop.querySelectorAll('.arco-select-option, [role="option"], li'));
        const match = opts.find((o) => (o.textContent || '').trim().toLowerCase() === optionText.toLowerCase());
        if (match) {
          chosen = match;
          break;
        }
      }
      if (chosen) break;
      await sleep(150);
    }

    if (!chosen) {
      throw new Error(`Opsi "${optionText}" pada "${fieldLabel}" tidak ditemukan.`);
    }

    clickEl(chosen);
    await sleep(350);
  }

  async function selectExportFormat(drawer, format) {
    const sel =
      format === 'Excel'
        ? 'label[data-e2e="0d1d30e5-a637-0653"]'
        : 'label[data-e2e="dc3686d5-f690-2425"]';
    const radio =
      drawer.querySelector(sel) ||
      Array.from(drawer.querySelectorAll('label.arco-radio')).find(
        (l) => (l.textContent || '').trim().toLowerCase() === format.toLowerCase()
      );
    if (radio) {
      clickEl(radio);
      await sleep(200);
    }
  }

  function readExportedOrdersCount(drawer) {
    const txt = drawer?.textContent || '';
    const match = txt.match(/Exported orders:\s*([\d.,]+)/i);
    if (!match) return null;
    const digits = match[1].replace(/[.,]/g, '');
    const num = parseInt(digits, 10);
    return Number.isFinite(num) ? num : null;
  }

  async function ensureExportedPageSize50(histDrawer) {
    const optContainer = histDrawer.querySelector('.arco-pagination-option[aria-label="Page size"], .arco-pagination-option');
    if (!optContainer) return;
    const view = optContainer.querySelector('.arco-select-view');
    const curVal = (view?.getAttribute('title') || view?.textContent || '').trim();
    if (curVal === '50/page') return;

    if (!view) return;
    clickEl(view);
    await sleep(300);

    const deadline = Date.now() + 2500;
    let opt50 = null;
    while (Date.now() < deadline) {
      const options = Array.from(document.querySelectorAll('.arco-select-popup li[role="option"], .arco-pagination-option li[role="option"]')).filter(isVisible);
      opt50 = options.find((o) => (o.textContent || '').trim() === '50/page') || null;
      if (opt50) break;
      await sleep(150);
    }

    if (opt50) {
      clickEl(opt50);
      await sleep(1000);
    }
  }

  async function runAutoExport({ statuses, contentTypes, format, dest = 'local', picToken = '', baseUrl = 'https://campaign.tntkreatif.com' }) {
    if (isRunning) return;
    isRunning = true;
    stopFlag = false;

    const combos = [];
    for (const st of statuses) {
      for (const ct of contentTypes) {
        combos.push({ status: st, contentType: ct });
      }
    }

    saveState({
      running: true,
      statusText: `Memulai Fase 1: Cek ${combos.length} kombinasi...`,
      current: 0,
      total: combos.length,
      logs: [],
    });

    let triggeredCount = 0;

    try {
      await closeAnyOpenDrawer();

      for (let i = 0; i < combos.length; i++) {
        if (stopFlag) break;
        const { status, contentType } = combos[i];

        saveState({
          statusText: `Fase 1 (${i + 1}/${combos.length}): ${status} × ${contentType}`,
          current: i,
          total: combos.length,
        });

        const drawer = await openExportOrdersDrawer();
        await selectExportFormat(drawer, format);
        await selectArcoFieldOption(drawer, 'Order status', status);
        await selectArcoFieldOption(drawer, 'Content type', contentType);

        // Tunggu angka "Exported orders: N" selesai diperbarui oleh server TikTok
        await sleep(750);
        const count = readExportedOrdersCount(drawer);

        if (count === 0) {
          appendLog(`⏭️ ${status} × ${contentType} → 0 orders (Skip)`, 'skip', { current: i + 1 });
          continue;
        }

        const exportBtn = findButtonByText(drawer, 'Export');
        if (!exportBtn) {
          appendLog(`❌ ${status} × ${contentType} → Tombol Export tidak ditemukan`, 'err', { current: i + 1 });
          continue;
        }

        clickEl(exportBtn);
        triggeredCount++;
        appendLog(
          `✅ ${status} × ${contentType} → ${count ?? '?'} orders (Exported #${triggeredCount})`,
          'ok',
          { current: i + 1 }
        );

        await sleep(900);
        await closeAnyOpenDrawer();
        await sleep(400);
      }

      if (stopFlag) {
        appendLog('⏹️ Dihentikan oleh user.', 'err', { running: false, statusText: 'Dihentikan' });
        isRunning = false;
        return;
      }

      if (triggeredCount === 0) {
        appendLog('ℹ️ Semua kombinasi bernilai 0 orders. Tidak ada file untuk di-download.', 'skip', {
          running: false,
          statusText: 'Selesai (0 file)',
        });
        isRunning = false;
        return;
      }

      // FASE 2: Tutup-buka drawer Exported sampai semua file selesai diproses, lalu Download
      appendLog(`⏳ Fase 2: Menunggu ${triggeredCount} file selesai diproses TikTok...`, 'info', {
        statusText: `Fase 2: Menunggu ${triggeredCount} file siap download...`,
      });

      await closeAnyOpenDrawer();
      await sleep(3000);

      const pollDeadline = Date.now() + 5 * 60 * 1000;
      let readyToDownload = false;

      while (Date.now() < pollDeadline && !stopFlag) {
        const histDrawer = await openExportedHistoryDrawer();
        await sleep(1200);

        if (triggeredCount > 10) {
          await ensureExportedPageSize50(histDrawer);
        }

        const rows = Array.from(histDrawer.querySelectorAll('tbody tr, .arco-table-tr')).filter((r) =>
          (r.textContent || '').includes('affiliate_orders_')
        );
        const targetRows = rows.slice(0, triggeredCount);
        const downloadBtns = targetRows
          .map((r) => findButtonByText(r, 'Download'))
          .filter(Boolean);

        const stillExporting = targetRows.some((r) =>
          (r.textContent || '').toLowerCase().includes('exporting')
        );

        if (targetRows.length >= triggeredCount && downloadBtns.length >= triggeredCount && !stillExporting) {
          readyToDownload = true;
          const isVps = dest === 'vps';
          saveState({
            statusText: isVps
              ? `Auto-Upload ${downloadBtns.length} file ke VPS...`
              : `Mengunduh ${downloadBtns.length} file (satu per satu)...`,
          });

          for (let dIdx = 0; dIdx < downloadBtns.length; dIdx++) {
            if (stopFlag) break;
            const rowTxt = (targetRows[dIdx]?.textContent || '').trim();
            const fileMatch = rowTxt.match(/(affiliate_orders_[^\s]+\.csv)/i);
            const guessedName = fileMatch ? fileMatch[1] : `affiliate_orders_${dIdx + 1}.csv`;

            if (isVps) {
              saveState({ statusText: `Sync ke VPS ${dIdx + 1}/${downloadBtns.length}...` });
              const upPromise = chrome.runtime.sendMessage({
                type: 'INTERCEPT_AND_UPLOAD_TO_VPS',
                baseUrl,
                picToken,
                fileName: guessedName,
                timeoutMs: 35000,
              });
              await sleep(150);
              clickEl(downloadBtns[dIdx]);
              const upRes = await upPromise.catch((e) => ({ success: false, error: e?.message }));
              if (upRes?.success && upRes.result) {
                const r = upRes.result;
                appendLog(
                  `☁️ VPS Sync ${dIdx + 1}/${downloadBtns.length}: +${r.insertedCount} baru, ${r.updatedCount} update, ${r.unmappedCount} unmapped`,
                  r.errorCount > 0 ? 'err' : 'ok'
                );
              } else {
                appendLog(`❌ Gagal VPS ${dIdx + 1}/${downloadBtns.length}: ${upRes?.error || 'Error'}`, 'err');
              }
            } else {
              saveState({ statusText: `Menunggu save file ${dIdx + 1}/${downloadBtns.length}...` });
              const waitPromise = chrome.runtime.sendMessage({
                type: 'WAIT_FOR_DOWNLOAD_DONE',
                timeoutMs: 45000,
              });
              await sleep(150);
              clickEl(downloadBtns[dIdx]);
              const dlRes = await waitPromise.catch(() => ({ success: true }));
              if (dlRes?.state === 'interrupted') {
                appendLog(`⚠️ File ${dIdx + 1}/${downloadBtns.length} dibatalkan`, 'err');
              } else {
                appendLog(`⬇️ Download file ${dIdx + 1}/${downloadBtns.length} selesai`, 'ok');
              }
            }
            await sleep(350);
          }
          break;
        }

        saveState({
          statusText: `Menunggu proses: ${downloadBtns.length}/${triggeredCount} siap...`,
        });
        await closeAnyOpenDrawer();
        await sleep(4500);
      }

      if (stopFlag) {
        appendLog('⏹️ Dihentikan saat menunggu download.', 'err', { running: false, statusText: 'Dihentikan' });
      } else if (readyToDownload) {
        appendLog(`🎉 Selesai! ${triggeredCount} file CSV/Excel berhasil di-download.`, 'ok', {
          running: false,
          statusText: `Selesai (${triggeredCount} file)`,
        });
      } else {
        appendLog('⚠️ Timeout menunggu status Exporting selesai. Cek manual tab Exported.', 'err', {
          running: false,
          statusText: 'Timeout menunggu file',
        });
      }
    } catch (err) {
      appendLog(`❌ Error: ${err?.message || 'Gagal menjalankan export'}`, 'err', {
        running: false,
        statusText: 'Error',
      });
    } finally {
      isRunning = false;
    }
  }

  chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    if (msg.type === 'START_ORDERS_EXPORT') {
      runAutoExport({
        statuses: msg.statuses || [],
        contentTypes: msg.contentTypes || [],
        format: msg.format || 'CSV',
        dest: msg.dest || 'local',
        picToken: msg.picToken || '',
        baseUrl: msg.baseUrl || 'https://campaign.tntkreatif.com',
      });
      sendResponse({ success: true });
      return true;
    }
    if (msg.type === 'STOP_ORDERS_EXPORT') {
      stopFlag = true;
      sendResponse({ success: true });
      return true;
    }
  });
})();
