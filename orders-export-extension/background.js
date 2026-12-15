chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (msg.type === 'VERIFY_VPS_SESSION') {
    const baseUrl = String(msg.baseUrl || 'https://campaign.tntkreatif.com').replace(/\/+$/, '');
    const picToken = String(msg.picToken || '').trim();
    const headers = {};
    if (picToken) headers['Authorization'] = `Bearer ${picToken}`;
    fetch(`${baseUrl}/api/wa-extension/me`, {
      method: 'GET',
      headers,
      credentials: picToken ? 'omit' : 'include',
    })
      .then((r) => r.json().then((d) => ({ ok: r.ok, d })))
      .then(({ ok, d }) => sendResponse(ok && d?.success ? { success: true, user: d.user } : { success: false, error: d?.error }))
      .catch(() => sendResponse({ success: false }));
    return true;
  }

  if (msg.type === 'WAIT_FOR_DOWNLOAD_DONE') {
    const timeoutMs = Number(msg.timeoutMs || 45000);
    let targetDownloadId = null;
    let settled = false;

    const cleanup = () => {
      chrome.downloads.onCreated.removeListener(onCreated);
      chrome.downloads.onChanged.removeListener(onChanged);
      clearTimeout(timer);
    };

    const finish = (payload) => {
      if (settled) return;
      settled = true;
      cleanup();
      sendResponse(payload);
    };

    const onCreated = (item) => {
      if (targetDownloadId === null) {
        targetDownloadId = item.id;
      }
    };

    const onChanged = (delta) => {
      if (targetDownloadId !== null && delta.id !== targetDownloadId) return;
      if (delta.state?.current === 'complete') {
        finish({ success: true, state: 'complete' });
      } else if (delta.state?.current === 'interrupted') {
        finish({ success: false, state: 'interrupted', error: 'Download dibatalkan/gagal.' });
      }
    };

    chrome.downloads.onCreated.addListener(onCreated);
    chrome.downloads.onChanged.addListener(onChanged);

    const timer = setTimeout(() => {
      finish({ success: true, state: 'timeout' });
    }, timeoutMs);

    return true;
  }

  if (msg.type === 'INTERCEPT_AND_UPLOAD_TO_VPS') {
    const timeoutMs = Number(msg.timeoutMs || 30000);
    const baseUrl = String(msg.baseUrl || 'https://campaign.tntkreatif.com').replace(/\/+$/, '');
    const picToken = String(msg.picToken || '').trim();
    const fallbackName = String(msg.fileName || 'affiliate_orders.csv');

    let settled = false;
    const cleanup = () => {
      chrome.downloads.onCreated.removeListener(onCreated);
      clearTimeout(timer);
    };
    const finish = (payload) => {
      if (settled) return;
      settled = true;
      cleanup();
      sendResponse(payload);
    };

    const onCreated = async (item) => {
      const dlUrl = item.finalUrl || item.url;
      if (!dlUrl) return;
      cleanup();

      // Batalkan dialog Save As lokal agar tidak perlu klik Save manual
      chrome.downloads.cancel(item.id).catch(() => {});
      chrome.downloads.erase({ id: item.id }).catch(() => {});

      try {
        const csvResp = await fetch(dlUrl);
        if (!csvResp.ok) {
          finish({ success: false, error: `Gagal unduh CSV (${csvResp.status})` });
          return;
        }
        const csvText = await csvResp.text();
        const rawName = (item.filename || '').split(/[\\/]/).pop() || fallbackName;

        const headers = { 'Content-Type': 'application/json' };
        if (picToken) headers['Authorization'] = `Bearer ${picToken}`;

        const vpsResp = await fetch(`${baseUrl}/api/orders-export/ingest`, {
          method: 'POST',
          headers,
          credentials: picToken ? 'omit' : 'include',
          body: JSON.stringify({
            fileName: rawName,
            csvText,
            source: 'orders-export-extension',
          }),
        });
        const vpsData = await vpsResp.json().catch(() => ({}));
        if (!vpsResp.ok || !vpsData?.success) {
          finish({ success: false, error: vpsData?.error || `HTTP ${vpsResp.status}` });
          return;
        }
        finish({ success: true, result: vpsData.result });
      } catch (err) {
        finish({ success: false, error: err?.message || 'Gagal upload ke VPS.' });
      }
    };

    chrome.downloads.onCreated.addListener(onCreated);
    const timer = setTimeout(() => {
      finish({ success: false, error: 'Timeout menunggu URL download dari TikTok.' });
    }, timeoutMs);

    return true;
  }
});
