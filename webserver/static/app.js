const dom = {
  configSummary: document.getElementById('config-summary'),
  benchList: document.getElementById('bench-list'),
  btnRefresh: document.getElementById('btn-refresh'),
  btnBuild: document.getElementById('btn-build'),
  btnSelectAll: document.getElementById('btn-select-all'),
  btnClearAll: document.getElementById('btn-clear-all'),
  btnRun: document.getElementById('btn-run'),
  optFilter: document.getElementById('opt-filter'),
  optTimeUnit: document.getElementById('opt-time-unit'),
  optRepetitions: document.getElementById('opt-repetitions'),
  optIterations: document.getElementById('opt-iterations'),
  optMinTime: document.getElementById('opt-min-time'),
  optThreads: document.getElementById('opt-threads'),
  resultsContainer: document.getElementById('results-container'),
  resultsTable: document.getElementById('results-table'),
  historyList: document.getElementById('history-list'),
  btnRefreshHistory: document.getElementById('btn-refresh-history'),
  chartCanvas: document.getElementById('chart-times'),
};

let discoveredBinaries = [];
let chartInstance = null;


function formatConfigSummary(cfg) {
  return `
    <div>
      <strong>Build dir:</strong> ${cfg.build_dir} &nbsp; 
      <strong>Bin dir:</strong> ${cfg.binary_dir} &nbsp; 
      <strong>Generator:</strong> ${cfg.cmake_generator} &nbsp; 
      <strong>Type:</strong> ${cfg.cmake_build_type}
    </div>
  `;
}

async function fetchJSON(url, options = {}) {
  const res = await fetch(url, options);
  if (!res.ok) {
    const text = await res.text();
    throw new Error(`${res.status} ${res.statusText} :: ${text}`);
  }
  return res.json();
}

function renderBenchList(binaries) {
  dom.benchList.innerHTML = '';
  binaries.forEach(bin => {
    const id = `bench-${bin.name}`;
    const el = document.createElement('div');
    el.className = 'bench-item';
    el.innerHTML = `
      <label style="display:flex;align-items:center;gap:8px;">
        <input type="checkbox" id="${id}" data-name="${bin.name}">
        <strong>${bin.name}</strong>
      </label>
      <div class="path">${bin.path}</div>
    `;
    dom.benchList.appendChild(el);
  });
}

function selectedBinaryNames() {
  const inputs = dom.benchList.querySelectorAll('input[type=checkbox]');
  const names = [];
  inputs.forEach(i => { if (i.checked) names.push(i.dataset.name); });
  return names;
}

function setAllSelections(checked) {
  const inputs = dom.benchList.querySelectorAll('input[type=checkbox]');
  inputs.forEach(i => { i.checked = checked; });
}

function collectRunOptions() {
  const valOrNull = v => (v === '' || v === null ? null : v);

  return {
    filter: valOrNull(dom.optFilter.value),
    time_unit: valOrNull(dom.optTimeUnit.value),
    repetitions: valOrNull(dom.optRepetitions.value ? parseInt(dom.optRepetitions.value, 10) : null),
    iterations: valOrNull(dom.optIterations.value ? parseInt(dom.optIterations.value, 10) : null),
    min_time: valOrNull(dom.optMinTime.value ? parseFloat(dom.optMinTime.value) : null),
    threads: valOrNull(dom.optThreads.value ? parseInt(dom.optThreads.value, 10) : null),
  };
}

function nanosToNice(value, unit) {
  // value is whatever GBM reports in the chosen unit; show consistently with suffix
  return { value, unit };
}

function extractFlatRows(resultPayload) {
  // resultPayload: { run_id, binaries: [ { binary, result: { benchmarks: [ ... ] } } ] }
  const rows = [];
  const runId = resultPayload.run_id;
  const binaries = resultPayload.binaries || [];
  binaries.forEach(b => {
    if (!b.result || !b.result.benchmarks) {
      if (b.error) {
        rows.push({
          run_id: runId,
          binary: b.binary,
          bench_name: '(error)',
          cpu_time: null,
          real_time: null,
          time_unit: null,
          error: b.error,
        });
      }
      return;
    }
    b.result.benchmarks.forEach(entry => {
      rows.push({
        run_id: runId,
        binary: b.binary,
        bench_name: entry.name || '(unnamed)',
        cpu_time: entry.cpu_time ?? null,
        real_time: entry.real_time ?? null,
        time_unit: entry.time_unit ?? null,
        iterations: entry.iterations ?? null,
        bytes_per_second: entry.bytes_per_second ?? null,
        items_per_second: entry.items_per_second ?? null,
        aggregate_name: entry.aggregate_name ?? null,
      });
    });
  });
  return rows;
}

function renderTable(rows) {
  if (rows.length === 0) {
    dom.resultsTable.innerHTML = '<em>No results yet.</em>';
    return;
  }
  const headers = ['Binary', 'Benchmark', 'Real time', 'CPU time', 'Unit', 'Iterations', 'Items/s', 'Bytes/s', 'Aggregate'];
  const htmlRows = rows.map(r => `
    <tr>
      <td>${r.binary}</td>
      <td>${r.bench_name}</td>
      <td>${r.real_time ?? ''}</td>
      <td>${r.cpu_time ?? ''}</td>
      <td>${r.time_unit ?? ''}</td>
      <td>${r.iterations ?? ''}</td>
      <td>${r.items_per_second ?? ''}</td>
      <td>${r.bytes_per_second ?? ''}</td>
      <td>${r.aggregate_name ?? ''}</td>
    </tr>
  `).join('');

  dom.resultsTable.innerHTML = `
    <table>
      <thead><tr>${headers.map(h => `<th>${h}</th>`).join('')}</tr></thead>
      <tbody>${htmlRows}</tbody>
    </table>
  `;
}

function renderChart(rows) {
  const ctx = dom.chartCanvas.getContext('2d');
  if (chartInstance) {
    chartInstance.destroy();
  }

  // Group by binary
  const labels = [];
  const values = [];
  rows.forEach(r => {
    labels.push(`${r.binary} :: ${r.bench_name}`);
    values.push(r.real_time ?? r.cpu_time ?? 0);
  });

  chartInstance = new Chart(ctx, {
    type: 'bar',
    data: {
      labels,
      datasets: [{
        label: 'Time (reported unit per GBM)',
        data: values,
      }]
    },
  });
}

async function refreshConfig() {
  const cfg = await fetchJSON('/api/config');
  dom.configSummary.innerHTML = formatConfigSummary(cfg);
}

async function refreshBenchmarks() {
  const data = await fetchJSON('/api/benchmarks');
  discoveredBinaries = data.binaries || [];
  renderBenchList(discoveredBinaries);
}

async function doBuildAll() {
  dom.btnBuild.disabled = true;
  dom.btnBuild.textContent = 'Building...';
  try {
    const res = await fetchJSON('/api/build', { method: 'POST' });
    alert((res.success ? 'Build OK' : 'Build FAILED') + '\n\n' + res.message.slice(-2000));
  } catch (e) {
    alert('Build error: ' + e.message);
  } finally {
    dom.btnBuild.disabled = false;
    dom.btnBuild.textContent = 'Build All';
    await refreshBenchmarks();
  }
}

async function runSelected() {
  const names = selectedBinaryNames();
  const run_options = collectRunOptions();

  dom.btnRun.disabled = true;
  dom.btnRun.textContent = 'Running...';

  try {
    const payload = await fetchJSON('/api/run', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ binary_names: names, run_options })
    });
    const rows = extractFlatRows(payload);
    renderTable(rows);
    renderChart(rows);
    await refreshHistory();
  } catch (e) {
    alert('Run error: ' + e.message);
  } finally {
    dom.btnRun.disabled = false;
    dom.btnRun.textContent = 'Run Selected';
  }
}

async function refreshHistory() {
  const data = await fetchJSON('/api/history');
  const history = data.history || [];
  dom.historyList.innerHTML = '';
  history.forEach(h => {
    const el = document.createElement('div');
    const ts = new Date(h.timestamp_unix * 1000).toLocaleString();
    const bins = (h.selected_binaries || []).join(', ');
    el.className = 'history-item';
    el.innerHTML = `
      <div class="info">
        <strong>${h.run_id}</strong> • ${ts}<br>
        <span>${bins}</span>
      </div>
      <div>
        <button data-runid="${h.run_id}" class="btn-load">Load</button>
      </div>
    `;
    dom.historyList.appendChild(el);
  });

  dom.historyList.querySelectorAll('.btn-load').forEach(btn => {
    btn.addEventListener('click', async () => {
      const runId = btn.dataset.runid;
      try {
        const res = await fetchJSON(`/api/results/${runId}`);
        const rows = extractFlatRows(res);
        renderTable(rows);
        renderChart(rows);
      } catch (e) {
        alert('Load error: ' + e.message);
      }
    });
  });
}

// Wire events
dom.btnRefresh.addEventListener('click', refreshBenchmarks);
dom.btnBuild.addEventListener('click', doBuildAll);
dom.btnSelectAll.addEventListener('click', () => setAllSelections(true));
dom.btnClearAll.addEventListener('click', () => setAllSelections(false));
dom.btnRun.addEventListener('click', runSelected);
dom.btnRefreshHistory.addEventListener('click', refreshHistory);

// Initial load
(async function init() {
  await refreshConfig();
  await refreshBenchmarks();
  await refreshHistory();
})();
