const STATE_KEY = 'tnt_orders_export_state';
const CFG_KEY = 'tnt_orders_export_cfg';
const el = (id) => document.getElementById(id);

function syncDestUi() {
  const dest = document.querySelector('input[name="dest"]:checked')?.value || 'vps';
  el('vpsConfigBox').style.display = dest === 'vps' ? 'flex' : 'none';
  if (dest === 'vps') {
    const csvRadio = document.querySelector('input[name="fmt"][value="CSV"]');
    if (csvRadio) csvRadio.checked = true;
  }
}

document.querySelectorAll('input[name="dest"]').forEach((r) => {
  r.addEventListener('change', syncDestUi);
});

async function checkVpsAuth() {
  const statusEl = el('vpsAuthStatus');
  if (!statusEl) return;
  statusEl.textContent = 'Memeriksa sesi login TNT...';
  statusEl.style.color = '#64748b';
  const res = await chrome.runtime.sendMessage({
    type: 'VERIFY_VPS_SESSION',
    baseUrl: el('selectBaseUrl').value,
    picToken: el('inputPicToken').value.trim(),
  }).catch(() => ({ success: false }));

  if (res?.success && res.user) {
    statusEl.textContent = `🟢 Login otomatis: ${res.user.nama} (${res.user.email})`;
    statusEl.style.color = '#15803d';
  } else {
    statusEl.textContent = '🟡 Belum terdeteksi sesi login — login ke TNT atau isi Token PIC';
    statusEl.style.color = '#b45309';
  }
}

el('inputPicToken').addEventListener('change', checkVpsAuth);
el('selectBaseUrl').addEventListener('change', checkVpsAuth);

chrome.storage.local.get([CFG_KEY], (res) => {
  const cfg = res[CFG_KEY] || {};
  if (cfg.picToken) el('inputPicToken').value = cfg.picToken;
  if (cfg.baseUrl) el('selectBaseUrl').value = cfg.baseUrl;
  if (cfg.dest) {
    const r = document.querySelector(`input[name="dest"][value="${cfg.dest}"]`);
    if (r) r.checked = true;
  }
  syncDestUi();
  checkVpsAuth();
});

function renderState(st) {
  if (!st) return;
  const running = Boolean(st.running);
  el('btnStart').classList.toggle('hidden', running);
  el('btnStop').classList.toggle('hidden', !running);

  el('statusText').textContent = st.statusText || 'Siap dijalankan';
  const cur = Number(st.current || 0);
  const tot = Number(st.total || 0);
  el('progressBadge').textContent = `${cur} / ${tot}`;
  const pct = tot > 0 ? Math.min(100, Math.round((cur / tot) * 100)) : 0;
  el('progFill').style.width = `${pct}%`;

  const logBox = el('logBox');
  logBox.innerHTML = '';
  for (const item of st.logs || []) {
    const div = document.createElement('div');
    div.className = `log-item ${item.kind || 'info'}`;
    div.textContent = item.msg;
    logBox.appendChild(div);
  }
  logBox.scrollTop = logBox.scrollHeight;
}

async function getActiveTikTokTab() {
  const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
  return tabs[0] || null;
}

el('btnStart').addEventListener('click', async () => {
  const tab = await getActiveTikTokTab();
  if (!tab || !tab.id) return;

  const statuses = Array.from(el('statusCheckboxes').querySelectorAll('input:checked')).map((i) => i.value);
  const contentTypes = Array.from(el('contentCheckboxes').querySelectorAll('input:checked')).map((i) => i.value);
  const dest = document.querySelector('input[name="dest"]:checked')?.value || 'vps';
  const format = dest === 'vps' ? 'CSV' : (document.querySelector('input[name="fmt"]:checked')?.value || 'CSV');
  const picToken = el('inputPicToken').value.trim();
  const baseUrl = el('selectBaseUrl').value;

  chrome.storage.local.set({ [CFG_KEY]: { dest, picToken, baseUrl } });

  if (statuses.length === 0 || contentTypes.length === 0) {
    renderState({
      running: false,
      statusText: 'Pilih minimal 1 Status & 1 Content Type',
      current: 0,
      total: 0,
      logs: [{ msg: 'Pilih minimal 1 Order Status dan 1 Content Type.', kind: 'err' }],
    });
    return;
  }

  try {
    await chrome.tabs.sendMessage(tab.id, {
      type: 'START_ORDERS_EXPORT',
      statuses,
      contentTypes,
      format,
      dest,
      picToken,
      baseUrl,
    });
  } catch {
    renderState({
      running: false,
      statusText: 'Tab belum siap',
      current: 0,
      total: 0,
      logs: [{ msg: 'Buka halaman Earnings TikTok Partner Center & refresh tab terlebih dahulu.', kind: 'err' }],
    });
  }
});

el('btnStop').addEventListener('click', async () => {
  const tab = await getActiveTikTokTab();
  if (tab && tab.id) {
    chrome.tabs.sendMessage(tab.id, { type: 'STOP_ORDERS_EXPORT' }).catch(() => {});
  }
});

chrome.runtime.onMessage.addListener((msg) => {
  if (msg.type === 'EXPORT_STATE_UPDATED' && msg.state) {
    renderState(msg.state);
  }
});

chrome.storage.local.get([STATE_KEY], (res) => {
  if (res[STATE_KEY]) {
    renderState(res[STATE_KEY]);
  }
});
