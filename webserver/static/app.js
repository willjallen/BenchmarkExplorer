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
  resultChips: document.getElementById('result-chips'),
  btnClearFilters: document.getElementById('btn-clear-filters'),
  chartType: document.getElementById('chart-type'),
  chartMetric: document.getElementById('chart-metric'),
  chartLogScale: document.getElementById('chart-log-scale'),
  chartHorizontal: document.getElementById('chart-horizontal'),
  chartCanvas: document.getElementById('chart-times'),
};

const state = {
  config: null,
  benchmarkGroups: [],
  discoveredBinaries: [],
  currentRows: [],
  filteredRows: [],
  chipDefinitions: [],
  activeFilters: new Set(),
};

let chartInstance = null;

function safeStorageGet(key) {
  try {
    return window.localStorage.getItem(key);
  } catch (err) {
    return null;
  }
}

function safeStorageSet(key, value) {
  try {
    window.localStorage.setItem(key, value);
  } catch (err) {
    /* ignore */
  }
}

const chartPreferences = {
  type: safeStorageGet('benchhub.chartType') || 'bar',
  metric: safeStorageGet('benchhub.chartMetric') || 'real_time',
  log: safeStorageGet('benchhub.chartLog') === '1',
  horizontal: safeStorageGet('benchhub.chartHorizontal') === '1',
};

if (!['bar', 'line'].includes(chartPreferences.type)) {
  chartPreferences.type = 'bar';
}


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

function formatNumber(value) {
  if (value === null || value === undefined || Number.isNaN(value)) {
    return '';
  }
  const abs = Math.abs(value);
  const options = abs >= 1000 || abs === 0
    ? { maximumFractionDigits: 2 }
    : { maximumFractionDigits: 4 };
  return Number(value).toLocaleString(undefined, options);
}

function metricLabel(key) {
  if (!key) return '';
  const mapping = {
    real_time: 'Real Time',
    cpu_time: 'CPU Time',
    items_per_second: 'Items / s',
    bytes_per_second: 'Bytes / s',
  };
  if (mapping[key]) return mapping[key];
  return key.replace(/([a-z])([A-Z])/g, '$1 $2').replace(/[_\-]+/g, ' ').replace(/^./, c => c.toUpperCase());
}

function getMetricValue(row, metricKey) {
  if (!row) return null;
  if (Object.prototype.hasOwnProperty.call(row, metricKey)) {
    return row[metricKey];
  }
  if (row.metrics && Object.prototype.hasOwnProperty.call(row.metrics, metricKey)) {
    return row.metrics[metricKey];
  }
  return null;
}

async function fetchJSON(url, options = {}) {
  const res = await fetch(url, options);
  if (!res.ok) {
    const text = await res.text();
    throw new Error(`${res.status} ${res.statusText} :: ${text}`);
  }
  return res.json();
}

function humanize(str) {
  return (str || '')
    .replace(/[_\-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/\b\w/g, c => c.toUpperCase());
}

function resolveGroupMeta(bin) {
  const groups = Array.isArray(bin.groups) ? bin.groups : [];
  if (groups.length > 0) {
    const primary = groups[0] || {};
    return {
      key: primary.key || primary.title || bin.name,
      title: primary.title || humanize(primary.key || ''),
    };
  }

  const fromConfig = state.benchmarkGroups.find(g => g.members.includes(bin.name));
  if (fromConfig) {
    return { key: fromConfig.key, title: fromConfig.title };
  }

  return { key: 'ungrouped', title: 'Ungrouped' };
}

function resolveGroupMetaForName(name) {
  const bin = state.discoveredBinaries.find(b => b.name === name);
  return bin ? resolveGroupMeta(bin) : null;
}

function renderBenchList(binaries) {
  const prevSelection = new Set(selectedBinaryNames());
  const total = Array.isArray(binaries) ? binaries.length : 0;
  dom.benchList.innerHTML = '';

  if (total === 0) {
    const empty = document.createElement('div');
    empty.className = 'empty-group';
    empty.textContent = 'No benchmarks discovered yet. Build the project to populate this list.';
    dom.benchList.appendChild(empty);
    return;
  }

  const configOrder = new Map();
  state.benchmarkGroups.forEach((g, idx) => configOrder.set(g.key, idx));

  const grouped = new Map();
  binaries.forEach(bin => {
    const meta = resolveGroupMeta(bin);
    if (!grouped.has(meta.key)) {
      grouped.set(meta.key, { key: meta.key, title: meta.title, bins: [] });
    }
    grouped.get(meta.key).bins.push(bin);
  });

  const sortedGroups = Array.from(grouped.values())
    .filter(group => group.bins.length > 0 || grouped.size === 1)
    .sort((a, b) => {
      const aOrder = configOrder.has(a.key) ? configOrder.get(a.key) : Number.MAX_SAFE_INTEGER;
      const bOrder = configOrder.has(b.key) ? configOrder.get(b.key) : Number.MAX_SAFE_INTEGER;
      if (aOrder !== bOrder) return aOrder - bOrder;
      return a.title.localeCompare(b.title);
    });

  sortedGroups.forEach(group => {
    const details = document.createElement('details');
    details.className = 'bench-group';
    details.open = group.key === 'ungrouped' || group.bins.length <= 6;

    const summary = document.createElement('summary');
    summary.innerHTML = `
      <span class="group-title">${group.title}</span>
      <span class="group-count">${group.bins.length}</span>
    `;
    details.appendChild(summary);

    const items = document.createElement('div');
    items.className = 'bench-group-items';

    group.bins.sort((a, b) => a.name.localeCompare(b.name)).forEach(bin => {
      const id = `bench-${bin.name}`;
      const item = document.createElement('label');
      item.className = 'bench-item';
      item.innerHTML = `
        <div class="bench-item-row">
          <input type="checkbox" id="${id}" data-name="${bin.name}">
          <div class="bench-item-meta">
            <strong>${bin.name}</strong>
            <span class="path">${bin.path}</span>
          </div>
        </div>
      `;

      const checkbox = item.querySelector('input[type=checkbox]');
      checkbox.checked = prevSelection.has(bin.name);
      items.appendChild(item);
    });

    details.appendChild(items);
    dom.benchList.appendChild(details);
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
      const baseFields = {
        run_name: true,
        run_type: true,
        family_index: true,
        per_family_instance_index: true,
        repetitions: true,
        repetition_index: true,
        counters: true,
      };

      const extraMetrics = {};
      Object.entries(entry).forEach(([key, value]) => {
        if (key in baseFields) return;
        if ([
          'name',
          'iterations',
          'real_time',
          'cpu_time',
          'time_unit',
          'aggregate_name',
          'bytes_per_second',
          'items_per_second',
          'threads',
        ].includes(key)) {
          return;
        }
        if (typeof value === 'number' && Number.isFinite(value)) {
          extraMetrics[key] = value;
        }
      });

      rows.push({
        run_id: runId,
        binary: b.binary,
        bench_name: entry.name || '(unnamed)',
        cpu_time: entry.cpu_time ?? null,
        real_time: entry.real_time ?? null,
        time_unit: entry.time_unit ?? null,
        iterations: entry.iterations ?? null,
        threads: entry.threads ?? null,
        bytes_per_second: entry.bytes_per_second ?? null,
        items_per_second: entry.items_per_second ?? null,
        aggregate_name: entry.aggregate_name ?? null,
        metrics: extraMetrics,
      });
    });
  });
  return rows;
}

function renderTable(rows) {
  if (rows.length === 0) {
    const message = state.activeFilters.size > 0
      ? '<em>No results match the active filters.</em>'
      : '<em>No results yet.</em>';
    dom.resultsTable.innerHTML = message;
    return;
  }
  const headers = ['Binary', 'Benchmark', 'Real time', 'CPU time', 'Unit', 'Threads', 'Iterations', 'Items/s', 'Bytes/s', 'Aggregate'];
  const htmlRows = rows.map(r => `
    <tr>
      <td>${r.binary}</td>
      <td>${r.bench_name}</td>
      <td>${formatNumber(r.real_time)}</td>
      <td>${formatNumber(r.cpu_time)}</td>
      <td>${r.time_unit ?? ''}</td>
      <td>${r.threads ?? ''}</td>
      <td>${r.iterations ?? ''}</td>
      <td>${formatNumber(r.items_per_second)}</td>
      <td>${formatNumber(r.bytes_per_second)}</td>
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
  if (!dom.chartCanvas) {
    return;
  }

  const ctx = dom.chartCanvas.getContext('2d');
  if (!ctx) {
    return;
  }

  if (chartInstance) {
    chartInstance.destroy();
    chartInstance = null;
  }

  const chartType = chartPreferences.type || 'bar';
  const metricKey = chartPreferences.metric || 'real_time';
  const useHorizontal = chartPreferences.horizontal && chartType === 'bar';
  const useLogScale = Boolean(chartPreferences.log);

  const labels = [];
  const values = [];
  rows.forEach((row, index) => {
    const value = getMetricValue(row, metricKey);
    if (value === null || value === undefined) {
      return;
    }
    if (useLogScale && value <= 0) {
      return;
    }
    labels.push(`${row.binary} :: ${row.bench_name}`);
    values.push(value);
  });

  if (labels.length === 0) {
    return;
  }

  const datasetLabel = metricLabel(metricKey);
  const data = {
    labels,
    datasets: [
      {
        label: datasetLabel,
        data: values,
        backgroundColor: chartType === 'bar' ? '#6fd3ff55' : '#6fd3ff',
        borderColor: '#6fd3ff',
        borderWidth: chartType === 'line' ? 2 : 1,
        tension: chartType === 'line' ? 0.25 : 0,
        fill: false,
        pointRadius: chartType === 'line' ? 4 : 3,
      }
    ],
  };

  const primaryAxis = useHorizontal ? 'x' : 'y';
  const options = {
    responsive: true,
    maintainAspectRatio: false,
    indexAxis: useHorizontal ? 'y' : 'x',
    plugins: {
      legend: { display: true },
      tooltip: {
        callbacks: {
          label(context) {
            const val = context.parsed[primaryAxis] ?? context.parsed;
            return `${datasetLabel}: ${formatNumber(val)}`;
          },
        },
      },
    },
    scales: {
      x: {
        ticks: { color: '#a3b0bf' },
        grid: { color: 'rgba(255,255,255,0.05)' },
      },
      y: {
        ticks: { color: '#a3b0bf' },
        grid: { color: 'rgba(255,255,255,0.05)' },
      },
    },
  };

  if (useLogScale) {
    options.scales[primaryAxis].type = 'logarithmic';
    const positiveValues = values.filter(v => v > 0);
    if (positiveValues.length > 0) {
      options.scales[primaryAxis].min = Math.min(...positiveValues);
    }
  }

  if (chartType === 'line') {
    options.scales.x.ticks.autoSkip = false;
  }

  chartInstance = new Chart(ctx, {
    type: chartType,
    data,
    options,
  });
}

function chipLabel(category, rawValue) {
  const humanValue = (rawValue || '')
    .toString()
    .replace(/([a-z])([A-Z])/g, '$1 $2')
    .replace(/[_\-]+/g, ' ')
    .trim();

  switch (category) {
    case 'binary':
      return `Binary · ${humanValue}`;
    case 'group':
      return `Group · ${humanValue}`;
    case 'family':
      return `Family · ${humanValue}`;
    case 'scenario':
      return `Scenario · ${humanValue}`;
    case 'param':
      return `Param · ${humanValue}`;
    case 'unit':
      return `Unit · ${humanValue}`;
    case 'threads':
      return `Threads · ${humanValue}`;
    case 'aggregate':
      return `Aggregate · ${humanValue}`;
    case 'opt':
      return `Option · ${humanValue}`;
    case 'ctx':
      return `Env · ${humanValue}`;
    default:
      return `${category} · ${humanValue}`;
  }
}

function decorateRowsWithMetadata(rows, payload) {
  const options = payload.options || (payload.metadata ? payload.metadata.run_options : {}) || {};
  const optionTags = [];
  Object.entries(options).forEach(([key, value]) => {
    if (value === null || value === undefined || value === '') {
      return;
    }
    optionTags.push(`opt:${key}=${value}`);
  });

  const contextTags = new Set();
  const firstContext = (payload.binaries || [])
    .map(b => b.result && b.result.context)
    .find(Boolean);
  if (firstContext) {
    if (typeof firstContext.num_cpus === 'number') {
      contextTags.add(`ctx:num_cpus=${firstContext.num_cpus}`);
    }
    if (typeof firstContext.mhz_per_cpu === 'number') {
      contextTags.add(`ctx:mhz=${Math.round(firstContext.mhz_per_cpu)}`);
    }
    if (typeof firstContext.cpu_scaling_enabled === 'boolean') {
      contextTags.add(`ctx:cpu_scaling=${firstContext.cpu_scaling_enabled ? 'on' : 'off'}`);
    }
    if (firstContext.library_version) {
      contextTags.add(`ctx:lib=${firstContext.library_version}`);
    }
    if (firstContext.library_build_type) {
      contextTags.add(`ctx:build=${firstContext.library_build_type}`);
    }
  }

  rows.forEach(row => {
    const tags = new Set([...optionTags, ...contextTags]);
    tags.add(`binary:${row.binary}`);

    const group = resolveGroupMetaForName(row.binary);
    if (group) {
      tags.add(`group:${group.title}`);
    }

    const benchName = row.bench_name || '';
    const parts = benchName.split('/');
    if (parts.length > 0 && parts[0]) {
      tags.add(`family:${parts[0]}`);
    }
    if (parts.length > 1) {
      const scenario = parts.slice(1).join('/');
      if (scenario) {
        tags.add(`scenario:${scenario}`);
        scenario.split(/[_\-]/g).forEach(token => {
          const trimmed = token.trim();
          if (trimmed.length > 1) {
            tags.add(`param:${trimmed}`);
          }
        });
      }
    }

    if (row.time_unit) {
      tags.add(`unit:${row.time_unit}`);
    }
    if (row.aggregate_name) {
      tags.add(`aggregate:${row.aggregate_name}`);
    }
    if (row.threads !== null && row.threads !== undefined) {
      tags.add(`threads:${row.threads}`);
    }

    row._tags = Array.from(tags);
  });
}

function buildChipDefinitions(rows) {
  const seen = new Map();
  rows.forEach(row => {
    (row._tags || []).forEach(tag => {
      if (!tag) {
        return;
      }
      if (!seen.has(tag)) {
        const [category, value] = tag.split(':', 2);
        seen.set(tag, {
          key: tag,
          category,
          value,
          label: chipLabel(category, value),
        });
      }
    });
  });

  const validKeys = new Set(seen.keys());
  state.activeFilters.forEach(tag => {
    if (!validKeys.has(tag)) {
      state.activeFilters.delete(tag);
    }
  });

  const categoryOrder = new Map([
    ['group', 0],
    ['binary', 1],
    ['family', 2],
    ['scenario', 3],
    ['param', 4],
    ['unit', 5],
    ['threads', 6],
    ['aggregate', 7],
    ['opt', 8],
    ['ctx', 9],
  ]);

  const defaultRank = categoryOrder.size + 1;
  state.chipDefinitions = Array.from(seen.values()).sort((a, b) => {
    const aRank = categoryOrder.has(a.category) ? categoryOrder.get(a.category) : defaultRank;
    const bRank = categoryOrder.has(b.category) ? categoryOrder.get(b.category) : defaultRank;
    if (aRank !== bRank) {
      return aRank - bRank;
    }
    if (a.category !== b.category) {
      return a.category.localeCompare(b.category);
    }
    return a.label.localeCompare(b.label);
  });
}

function renderChips() {
  if (!dom.resultChips) {
    return;
  }

  dom.resultChips.innerHTML = '';
  if (state.chipDefinitions.length === 0) {
    dom.resultChips.innerHTML = '<span class="chip-muted">Run a benchmark to unlock filters.</span>';
    if (dom.btnClearFilters) {
      dom.btnClearFilters.disabled = true;
    }
    return;
  }

  state.chipDefinitions.forEach(chip => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = `chip${state.activeFilters.has(chip.key) ? ' active' : ''}`;
    btn.textContent = chip.label;
    btn.addEventListener('click', () => toggleFilter(chip.key));
    dom.resultChips.appendChild(btn);
  });

  if (dom.btnClearFilters) {
    dom.btnClearFilters.disabled = state.activeFilters.size === 0;
  }
}

function toggleFilter(tag) {
  if (state.activeFilters.has(tag)) {
    state.activeFilters.delete(tag);
  } else {
    state.activeFilters.add(tag);
  }
  applyFilters();
}

function clearFilters() {
  state.activeFilters.clear();
  applyFilters();
}

function collectAvailableMetrics(rows) {
  const priority = new Map([
    ['real_time', 0],
    ['cpu_time', 1],
    ['items_per_second', 2],
    ['bytes_per_second', 3],
  ]);

  const seen = new Set();
  const metrics = [];

  function consider(key) {
    if (!key || seen.has(key)) {
      return;
    }
    const hasValue = rows.some(row => {
      const v = getMetricValue(row, key);
      return typeof v === 'number' && Number.isFinite(v);
    });
    if (!hasValue) {
      return;
    }
    seen.add(key);
    metrics.push({ key, order: priority.has(key) ? priority.get(key) : 100 + key.length, label: metricLabel(key) });
  }

  ['real_time', 'cpu_time', 'items_per_second', 'bytes_per_second'].forEach(consider);
  rows.forEach(row => {
    if (row.metrics) {
      Object.keys(row.metrics).forEach(consider);
    }
  });

  metrics.sort((a, b) => {
    if (a.order !== b.order) {
      return a.order - b.order;
    }
    return a.label.localeCompare(b.label);
  });

  return metrics;
}

function populateMetricOptions(rows) {
  if (!dom.chartMetric) {
    return;
  }
  const metrics = collectAvailableMetrics(rows);
  if (metrics.length === 0) {
    metrics.push({ key: 'real_time', label: metricLabel('real_time') });
  }

  dom.chartMetric.innerHTML = '';
  metrics.forEach(metric => {
    const opt = document.createElement('option');
    opt.value = metric.key;
    opt.textContent = metric.label;
    dom.chartMetric.appendChild(opt);
  });

  const firstMetric = metrics[0]?.key || 'real_time';
  if (!metrics.some(m => m.key === chartPreferences.metric)) {
    chartPreferences.metric = firstMetric;
    safeStorageSet('benchhub.chartMetric', chartPreferences.metric);
  }

  dom.chartMetric.value = chartPreferences.metric;
}

function updateChartControlState() {
  if (!dom.chartType || !dom.chartHorizontal) {
    return;
  }
  const isBar = chartPreferences.type === 'bar';
  dom.chartHorizontal.disabled = !isBar;
  if (!isBar) {
    chartPreferences.horizontal = false;
    dom.chartHorizontal.checked = false;
    safeStorageSet('benchhub.chartHorizontal', '0');
  }
}

function applyFilters() {
  if (!state.currentRows || state.currentRows.length === 0) {
    state.filteredRows = [];
    renderTable([]);
    renderChart([]);
    renderChips();
    return;
  }

  const active = Array.from(state.activeFilters);
  const rows = state.currentRows;
  const filtered = active.length === 0
    ? rows.slice()
    : rows.filter(row => {
        const tags = row._tags || [];
        return active.every(tag => tags.includes(tag));
      });

  state.filteredRows = filtered;
  renderTable(filtered);
  renderChart(filtered);
  renderChips();
}

function ingestResultPayload(payload) {
  const rows = extractFlatRows(payload);
  decorateRowsWithMetadata(rows, payload);
  state.currentRows = rows;
  state.activeFilters.clear();
  populateMetricOptions(rows);
  buildChipDefinitions(rows);
  applyFilters();
}

async function refreshConfig() {
  const cfg = await fetchJSON('/api/config');
  state.config = cfg;
  state.benchmarkGroups = Array.isArray(cfg.benchmark_groups) ? cfg.benchmark_groups : [];
  dom.configSummary.innerHTML = formatConfigSummary(cfg);
}

async function refreshBenchmarks() {
  const data = await fetchJSON('/api/benchmarks');
  state.discoveredBinaries = data.binaries || [];
  renderBenchList(state.discoveredBinaries);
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
    ingestResultPayload(payload);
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
        ingestResultPayload(res);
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

if (dom.btnClearFilters) {
  dom.btnClearFilters.addEventListener('click', clearFilters);
}

if (dom.chartType) {
  dom.chartType.value = chartPreferences.type;
  dom.chartType.addEventListener('change', () => {
    chartPreferences.type = dom.chartType.value;
    safeStorageSet('benchhub.chartType', chartPreferences.type);
    updateChartControlState();
    applyFilters();
  });
}

if (dom.chartMetric) {
  dom.chartMetric.value = chartPreferences.metric;
  dom.chartMetric.addEventListener('change', () => {
    chartPreferences.metric = dom.chartMetric.value;
    safeStorageSet('benchhub.chartMetric', chartPreferences.metric);
    applyFilters();
  });
}

if (dom.chartLogScale) {
  dom.chartLogScale.checked = chartPreferences.log;
  dom.chartLogScale.addEventListener('change', () => {
    chartPreferences.log = dom.chartLogScale.checked;
    safeStorageSet('benchhub.chartLog', chartPreferences.log ? '1' : '0');
    applyFilters();
  });
}

if (dom.chartHorizontal) {
  dom.chartHorizontal.checked = chartPreferences.horizontal && chartPreferences.type === 'bar';
  dom.chartHorizontal.addEventListener('change', () => {
    chartPreferences.horizontal = dom.chartHorizontal.checked;
    safeStorageSet('benchhub.chartHorizontal', chartPreferences.horizontal ? '1' : '0');
    applyFilters();
  });
}

updateChartControlState();

// Initial load
(async function init() {
  await refreshConfig();
  await refreshBenchmarks();
  await refreshHistory();
  renderChips();
})();
