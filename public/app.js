const SHARD_COLORS = ['#c84b31', '#15803d', '#b45309'];
const SHARD_DARK_COLORS = ['#ea6a4e', '#34d399', '#f59e0b'];
const SHARD_PORTS = [5433, 5434, 5435];
const PAGE_SIZE = 15;

const state = {
  customers: [],
  products: [],
  numShards: 3,
  shardFilter: 'all',
  searchQuery: '',
  currentPage: 1,
};

function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function formatNumber(n) {
  return Number(n || 0).toLocaleString('id-ID');
}

function formatRupiah(n) {
  return 'Rp ' + Number(n || 0).toLocaleString('id-ID');
}

function getInitials(name) {
  const parts = String(name || '?').trim().split(/\s+/);
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase();
}

function shardBadgeHtml(shardIdx) {
  const idx = Number(shardIdx) || 0;
  const color = SHARD_COLORS[idx % SHARD_COLORS.length];
  return `<span class="shard-badge shard-${idx % 3} mono"><span class="dot-mini" style="background:${color}"></span>Shard ${idx}</span>`;
}

/* Navigation & Operation Tabs */
function setActiveNav(linkEl) {
  document.querySelectorAll('.side-link').forEach((el) => el.classList.remove('active'));
  if (linkEl) linkEl.classList.add('active');
}

function switchOpTab(tab) {
  const isTransfer = tab === 'transfer';
  document.getElementById('tabTransfer').classList.toggle('hidden', !isTransfer);
  document.getElementById('tabAddCust').classList.toggle('hidden', isTransfer);
  document.getElementById('tabBtnTransfer').classList.toggle('active', isTransfer);
  document.getElementById('tabBtnAddCust').classList.toggle('active', !isTransfer);
  document.getElementById('opTabChip').textContent = isTransfer ? '2PC Atomic' : 'Auto-Hash';
}

/* Status & Feedback Helpers */
function setClusterStatus(isOnline, detailText) {
  const el = document.getElementById('clusterStatus');
  const txt = document.getElementById('clusterStatusText');
  el.classList.remove('online', 'offline');
  el.classList.add(isOnline ? 'online' : 'offline');
  txt.textContent = detailText;
}

function showToast(title, body, ok = true) {
  const container = document.getElementById('toastContainer');
  const toast = document.createElement('div');
  toast.className = `toast ${ok ? 'ok' : 'err'}`;
  toast.innerHTML = `
    <div class="toast-title">${escapeHtml(title)}</div>
    ${body ? `<div class="toast-body">${escapeHtml(body)}</div>` : ''}
  `;
  container.appendChild(toast);
  setTimeout(() => {
    toast.style.opacity = '0';
    toast.style.transform = 'translateY(8px)';
    toast.style.transition = 'opacity 180ms ease, transform 180ms ease';
    setTimeout(() => toast.remove(), 200);
  }, 3600);
}

function addLog(method, msg, { ok = true, ms = null } = {}) {
  const logEl = document.getElementById('log');
  const time = new Date().toLocaleTimeString('id-ID', { hour12: false });
  const entry = document.createElement('div');
  entry.className = `log-entry ${ok ? 'ok' : 'err'}`;
  entry.innerHTML = `
    <span class="log-time">${time}</span>
    <span class="log-method ${escapeHtml(method)}">${escapeHtml(method)}</span>
    <span class="log-msg">${escapeHtml(msg)}</span>
    ${ms !== null ? `<span class="log-ms">${ms} ms</span>` : ''}
  `;
  logEl.prepend(entry);

  while (logEl.children.length > 80) {
    logEl.lastElementChild.remove();
  }
}

function clearLogs() {
  document.getElementById('log').innerHTML = '';
  addLog('INFO', 'Log dibersihkan. Siap menerima aktivitas baru.');
}

async function api(url, opts = {}) {
  const started = performance.now();
  const response = await fetch(url, opts);
  const elapsed = Math.round(performance.now() - started);
  let data;
  try {
    data = await response.json();
  } catch {
    data = {};
  }
  if (!response.ok) {
    const err = new Error(data.error || `HTTP ${response.status}`);
    err.ms = elapsed;
    throw err;
  }
  return { data, ms: elapsed };
}

function setButtonLoading(btnId, isLoading, loadingLabel) {
  const btn = document.getElementById(btnId);
  if (!btn) return;
  if (isLoading) {
    btn.dataset.origText = btn.textContent;
    btn.disabled = true;
    if (loadingLabel) btn.textContent = loadingLabel;
  } else {
    btn.disabled = false;
    if (btn.dataset.origText) btn.textContent = btn.dataset.origText;
  }
}

/* 1. Stats & Sidebar Shard Topology */
async function loadStats() {
  try {
    const [stRes, balRes] = await Promise.all([api('/stats'), api('/total-balance')]);
    const st = stRes.data;
    const bal = balRes.data;

    state.numShards = st.num_shards || 1;
    const activePorts = SHARD_PORTS.slice(0, state.numShards);

    document.getElementById('sTotal').textContent = formatNumber(st.total_customers);
    document.getElementById('sBalance').textContent = formatNumber(bal.total);
    document.getElementById('sShards').textContent = `${state.numShards} Node`;
    document.getElementById('sPorts').textContent = `Port: ${activePorts.join(', ')}`;
    document.getElementById('prodRepBadge').textContent = `Replicated ×${state.numShards}`;

    setClusterStatus(true, `Klaster Aktif (${state.numShards} Shard)`);

    renderDistributionBar(st.distribution, st.total_customers);
    renderShardSidebar(st.distribution, bal.per_shard || [], st.total_customers);
  } catch (e) {
    setClusterStatus(false, 'Klaster Tidak Terjangkau');
    addLog('GET', `/stats atau /total-balance gagal: ${e.message}`, { ok: false, ms: e.ms ?? null });
  }
}

function renderDistributionBar(distribution, total) {
  const barEl = document.getElementById('distBar');
  const legendEl = document.getElementById('distLegend');
  const entries = Object.entries(distribution || {});

  if (!entries.length) {
    barEl.innerHTML = '';
    legendEl.textContent = 'Belum ada data shard.';
    return;
  }

  barEl.innerHTML = entries
    .map(([key, count], idx) => {
      const pct = total > 0 ? (count / total) * 100 : 100 / entries.length;
      const color = SHARD_COLORS[idx % SHARD_COLORS.length];
      return `<div class="dist-seg" style="width:${pct.toFixed(1)}%;background:${color}" title="${key}: ${count} (${pct.toFixed(1)}%)"></div>`;
    })
    .join('');

  legendEl.innerHTML = entries
    .map(([_key, count], idx) => {
      const color = SHARD_COLORS[idx % SHARD_COLORS.length];
      const pct = total > 0 ? Math.round((count / total) * 100) : 0;
      return `<span class="dist-legend-item"><span class="dot-mini" style="background:${color}"></span>S${idx}: <strong class="mono">${formatNumber(count)}</strong> (${pct}%)</span>`;
    })
    .join('');
}

function renderShardSidebar(distribution, perShardBalances, totalCustomers) {
  const strip = document.getElementById('shardStrip');
  const entries = Object.entries(distribution || {});

  strip.innerHTML = entries
    .map(([_key, count], idx) => {
      const color = SHARD_DARK_COLORS[idx % SHARD_DARK_COLORS.length];
      const pct = totalCustomers > 0 ? ((count / totalCustomers) * 100).toFixed(1) : '0.0';
      const shardBal = perShardBalances[idx] ?? 0;
      const port = SHARD_PORTS[idx] ?? (5433 + idx);

      return `
        <div class="side-shard-card">
          <div class="side-shard-top">
            <span class="side-shard-name mono">
              <span class="dot-mini" style="background:${color}"></span>
              Shard ${idx}
            </span>
            <span class="side-shard-port mono">:${port}</span>
          </div>
          <div class="side-shard-stats">
            <span><strong class="mono">${formatNumber(count)}</strong> akun (${pct}%)</span>
            <span>Saldo <strong class="mono">${formatNumber(shardBal)}</strong></span>
          </div>
          <div class="side-track">
            <div class="side-fill" style="width:${pct}%;background:${color}"></div>
          </div>
        </div>
      `;
    })
    .join('');
}

/* 2. Single-Shard Customer Lookup */
async function findCustomer(customId) {
  const inputEl = document.getElementById('findId');
  if (customId !== undefined) {
    inputEl.value = customId;
  }
  const id = inputEl.value.trim();
  if (!id) return;

  const box = document.getElementById('findResult');
  setButtonLoading('btnFind', true, 'Mencari...');

  try {
    const { data: c, ms } = await api(`/customers/${encodeURIComponent(id)}`);
    box.className = 'result-box has-data';
    box.innerHTML = `
      <div class="spotlight-top">
        <div class="spotlight-user">
          <div class="avatar">${escapeHtml(getInitials(c.name))}</div>
          <div>
            <div style="font-weight:700;font-size:0.93rem;">${escapeHtml(c.name)}</div>
            <div class="mono" style="font-size:0.74rem;color:var(--text-secondary)">ID #${escapeHtml(c.id)} · ${escapeHtml(c.region)}</div>
          </div>
        </div>
        <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">
          ${shardBadgeHtml(c.shard)}
          <span class="chip mono">${ms} ms</span>
        </div>
      </div>
      <div class="spotlight-bottom">
        <div>
          <div style="font-size:0.7rem;color:var(--text-muted)">Saldo Akun</div>
          <div class="spotlight-bal mono">${formatNumber(c.balance)}</div>
        </div>
        <div style="display:flex;gap:6px;">
          <button type="button" class="btn btn-secondary btn-sm" onclick="prefillTransfer('from', ${Number(c.id)})">Dari Ini</button>
          <button type="button" class="btn btn-secondary btn-sm" onclick="prefillTransfer('to', ${Number(c.id)})">Ke Ini</button>
        </div>
      </div>
    `;
    addLog('GET', `/customers/${id} → ditemukan di Shard ${c.shard} (${c.name})`, { ok: true, ms });
  } catch (e) {
    box.className = 'result-box is-error';
    box.innerHTML = `<div style="color:var(--err);font-size:0.84rem;text-align:center;font-weight:600;">${escapeHtml(e.message)}</div>`;
    addLog('GET', `/customers/${id} gagal: ${e.message}`, { ok: false, ms: e.ms ?? null });
  } finally {
    setButtonLoading('btnFind', false);
  }
}

/* 3. Two-Phase Commit Transfer */
function swapTransferIds() {
  const fromEl = document.getElementById('trFrom');
  const toEl = document.getElementById('trTo');
  const tmp = fromEl.value;
  fromEl.value = toEl.value;
  toEl.value = tmp;
}

function prefillTransfer(role, customerId) {
  switchOpTab('transfer');
  const targetId = role === 'from' ? 'trFrom' : 'trTo';
  const el = document.getElementById(targetId);
  el.value = customerId;
  el.focus();
  showToast('Form Transfer Diisi', `ID #${customerId} diatur sebagai ${role === 'from' ? 'pengirim' : 'penerima'}.`);
}

async function doTransfer() {
  const from = Number(document.getElementById('trFrom').value);
  const to = Number(document.getElementById('trTo').value);
  const amount = Number(document.getElementById('trAmt').value);
  const receiptEl = document.getElementById('txReceipt');

  if (!from || !to || amount <= 0) {
    showToast('Input Tidak Valid', 'Pastikan ID pengirim, penerima, dan nominal > 0.', false);
    return;
  }

  setButtonLoading('btnTransfer', true, 'Memproses 2PC...');
  try {
    const { data: res, ms } = await api('/transfer', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ from, to, amount }),
    });

    const shardsText = (res.shards_involved || []).map((s) => `Shard ${s}`).join(' → ');
    receiptEl.classList.remove('hidden');
    receiptEl.innerHTML = `
      <div class="tx-receipt-head">
        <span>2PC ${escapeHtml(res.status || 'COMMITTED')}</span>
        <span class="mono">${ms} ms</span>
      </div>
      <div>
        ID <strong>#${escapeHtml(from)}</strong> → ID <strong>#${escapeHtml(to)}</strong> sebesar <strong class="mono">${formatNumber(amount)}</strong>
      </div>
      <div class="mono" style="font-size:0.71rem;color:var(--text-secondary)">
        Route: ${escapeHtml(shardsText)} · TxID: ${escapeHtml(res.txId || '-')}
      </div>
    `;

    addLog('POST', `/transfer 2PC COMMITTED: #${from} → #${to} (${formatNumber(amount)}) [${shardsText}]`, { ok: true, ms });
    showToast('Transfer 2PC Berhasil', `Saldo ${formatNumber(amount)} ditransfer dari #${from} ke #${to}.`);

    await Promise.all([loadStats(), loadCustomers()]);
  } catch (e) {
    receiptEl.classList.add('hidden');
    addLog('POST', `/transfer gagal (ROLLBACK): ${e.message}`, { ok: false, ms: e.ms ?? null });
    showToast('Transfer Dibatalkan (Rollback)', e.message, false);
  } finally {
    setButtonLoading('btnTransfer', false);
  }
}

/* 4. Add New Customer */
function suggestNextCustomerId() {
  const maxId = state.customers.reduce((acc, c) => Math.max(acc, Number(c.id) || 0), 0);
  const nextId = maxId + 1;
  const input = document.getElementById('cId');
  input.value = nextId;
  input.focus();
}

async function addCustomer() {
  const id = Number(document.getElementById('cId').value);
  const name = document.getElementById('cName').value.trim();
  const region = document.getElementById('cRegion').value.trim();
  const balance = Number(document.getElementById('cBal').value);

  if (!id || !name || !region) {
    showToast('Data Belum Lengkap', 'Lengkapi ID, nama, dan wilayah pelanggan.', false);
    return;
  }

  setButtonLoading('btnAddCust', true, 'Menyimpan...');
  try {
    const { data: res, ms } = await api('/customers', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id, name, region, balance }),
    });

    addLog('POST', `/customers #${res.id} (${res.name}) → disimpan ke Shard ${res.shard}`, { ok: true, ms });
    showToast('Pelanggan Ditambahkan', `${res.name} (#${res.id}) masuk ke Shard ${res.shard}.`);

    document.getElementById('cId').value = '';
    document.getElementById('cName').value = '';
    await Promise.all([loadStats(), loadCustomers()]);
  } catch (e) {
    addLog('POST', `/customers gagal: ${e.message}`, { ok: false, ms: e.ms ?? null });
    showToast('Gagal Menambah Pelanggan', e.message, false);
  } finally {
    setButtonLoading('btnAddCust', false);
  }
}

/* 5. Replicated Products */
async function loadProducts() {
  const tbody = document.getElementById('prodBody');
  try {
    const { data: rows, ms } = await api('/products');
    state.products = rows;

    if (!rows.length) {
      tbody.innerHTML = '<tr><td colspan="3" class="empty-row">Belum ada produk tersimpan.</td></tr>';
    } else {
      tbody.innerHTML = rows
        .map(
          (p) => `
          <tr>
            <td class="mono" style="color:var(--text-secondary)">#${escapeHtml(p.id)}</td>
            <td style="font-weight:600">${escapeHtml(p.name)}</td>
            <td class="mono" style="text-align:right;font-weight:700;color:var(--warn)">${formatRupiah(p.price)}</td>
          </tr>
        `
        )
        .join('');
    }
    addLog('GET', `/products (failover read) berhasil — ${rows.length} produk`, { ok: true, ms });
  } catch (e) {
    tbody.innerHTML = `<tr><td colspan="3" class="empty-row" style="color:var(--err)">${escapeHtml(e.message)}</td></tr>`;
    addLog('GET', `/products gagal: ${e.message}`, { ok: false, ms: e.ms ?? null });
  }
}

async function addProduct() {
  const id = Number(document.getElementById('pId').value);
  const name = document.getElementById('pName').value.trim();
  const price = Number(document.getElementById('pPrice').value);

  if (!id || !name || Number.isNaN(price)) {
    showToast('Data Produk Belum Lengkap', 'Isi ID, nama produk, dan harga.', false);
    return;
  }

  setButtonLoading('btnAddProd', true, 'Replikasi 2PC...');
  try {
    const { ms } = await api('/products', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id, name, price }),
    });

    addLog('POST', `/products (2PC full replication) berhasil: ${name} (${formatRupiah(price)})`, { ok: true, ms });
    showToast('Produk Direplikasi', `${name} tersimpan ke seluruh ${state.numShards} shard.`);

    document.getElementById('pId').value = '';
    document.getElementById('pName').value = '';
    document.getElementById('pPrice').value = '';
    await loadProducts();
  } catch (e) {
    addLog('POST', `/products gagal: ${e.message}`, { ok: false, ms: e.ms ?? null });
    showToast('Gagal Menambah Produk', e.message, false);
  } finally {
    setButtonLoading('btnAddProd', false);
  }
}

/* 6. Scatter-Gather Customer Table */
async function loadCustomers() {
  const tbody = document.getElementById('custBody');
  try {
    const { data: rows, ms } = await api('/customers');
    state.customers = rows;
    renderShardFilterPills();
    renderCustomerTable();
    addLog('GET', `/customers (scatter-gather) berhasil — ${rows.length} baris digabung`, { ok: true, ms });
  } catch (e) {
    tbody.innerHTML = `<tr><td colspan="6" class="empty-row" style="color:var(--err)">${escapeHtml(e.message)}</td></tr>`;
    addLog('GET', `/customers gagal: ${e.message}`, { ok: false, ms: e.ms ?? null });
  }
}

function renderShardFilterPills() {
  const container = document.getElementById('shardFilterPills');
  const counts = {};
  state.customers.forEach((c) => {
    counts[c.shard] = (counts[c.shard] || 0) + 1;
  });

  const shards = Array.from({ length: state.numShards }, (_, i) => i);
  const allActive = state.shardFilter === 'all' ? 'active' : '';

  container.innerHTML =
    `<button type="button" class="filter-pill ${allActive}" onclick="setShardFilter('all')">Semua (${state.customers.length})</button>` +
    shards
      .map((s) => {
        const active = String(state.shardFilter) === String(s) ? 'active' : '';
        return `<button type="button" class="filter-pill ${active}" onclick="setShardFilter('${s}')">Shard ${s} (${counts[s] || 0})</button>`;
      })
      .join('');
}

function setShardFilter(shard) {
  state.shardFilter = shard;
  state.currentPage = 1;
  renderShardFilterPills();
  renderCustomerTable();
}

function handleFilterChange() {
  state.searchQuery = document.getElementById('custSearch').value.trim().toLowerCase();
  state.currentPage = 1;
  renderCustomerTable();
}

function getFilteredCustomers() {
  return state.customers.filter((c) => {
    if (state.shardFilter !== 'all' && String(c.shard) !== String(state.shardFilter)) {
      return false;
    }
    if (state.searchQuery) {
      const haystack = `${c.id} ${c.name} ${c.region}`.toLowerCase();
      return haystack.includes(state.searchQuery);
    }
    return true;
  });
}

function changePage(delta) {
  const filtered = getFilteredCustomers();
  const totalPages = Math.max(1, Math.ceil(filtered.length / PAGE_SIZE));
  state.currentPage = Math.min(Math.max(1, state.currentPage + delta), totalPages);
  renderCustomerTable();
}

function renderCustomerTable() {
  const tbody = document.getElementById('custBody');
  const filtered = getFilteredCustomers();
  const total = filtered.length;
  const totalPages = Math.max(1, Math.ceil(total / PAGE_SIZE));
  if (state.currentPage > totalPages) state.currentPage = totalPages;

  const start = (state.currentPage - 1) * PAGE_SIZE;
  const pageItems = filtered.slice(start, start + PAGE_SIZE);

  if (!pageItems.length) {
    tbody.innerHTML = '<tr><td colspan="6" class="empty-row">Tidak ada pelanggan yang cocok dengan filter saat ini.</td></tr>';
  } else {
    tbody.innerHTML = pageItems
      .map(
        (c) => `
        <tr>
          <td class="mono" style="color:var(--text-secondary)">#${escapeHtml(c.id)}</td>
          <td>
            <div class="user-cell">
              <span class="avatar avatar-sm">${escapeHtml(getInitials(c.name))}</span>
              <span>${escapeHtml(c.name)}</span>
            </div>
          </td>
          <td><span class="region-pill">${escapeHtml(c.region)}</span></td>
          <td class="mono" style="font-weight:700">${formatNumber(c.balance)}</td>
          <td>${shardBadgeHtml(c.shard)}</td>
          <td>
            <div class="row-actions">
              <button type="button" class="btn btn-ghost btn-sm" onclick="inspectCustomer(${Number(c.id)})">Detail</button>
              <button type="button" class="btn btn-ghost btn-sm" onclick="prefillTransfer('from', ${Number(c.id)})">Dari</button>
              <button type="button" class="btn btn-ghost btn-sm" onclick="prefillTransfer('to', ${Number(c.id)})">Ke</button>
            </div>
          </td>
        </tr>
      `
      )
      .join('');
  }

  const fromIdx = total === 0 ? 0 : start + 1;
  const toIdx = Math.min(start + PAGE_SIZE, total);
  document.getElementById('custCountInfo').textContent = `Menampilkan ${fromIdx}–${toIdx} dari ${formatNumber(total)} pelanggan`;
  document.getElementById('pageIndicator').textContent = `${state.currentPage} / ${totalPages}`;
  document.getElementById('btnPrevPage').disabled = state.currentPage <= 1;
  document.getElementById('btnNextPage').disabled = state.currentPage >= totalPages;
}

function inspectCustomer(id) {
  findCustomer(id);
  document.getElementById('findResult').scrollIntoView({ behavior: 'smooth', block: 'nearest' });
}

/* Bootstrap & Global Refresh */
async function loadAll() {
  const icon = document.getElementById('refreshIcon');
  const btn = document.getElementById('btnRefreshAll');
  icon.classList.add('spin');
  btn.disabled = true;
  try {
    await Promise.all([loadStats(), loadProducts(), loadCustomers()]);
  } finally {
    icon.classList.remove('spin');
    btn.disabled = false;
  }
}

addLog('INFO', 'ShopDist DDBMS Console siap. Memuat data klaster...');
loadAll();
