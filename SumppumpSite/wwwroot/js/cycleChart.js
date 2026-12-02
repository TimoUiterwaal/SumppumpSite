// The two charts on the Pump cycles page. Cycles.razor calls these through JS interop.
// Chart.js and its date adapter are loaded by App.razor.

let gapChart = null;
let pumpChart = null;
let dotnet = null;
let unit = 'gal';
let avgGap = null;
let C = {};

function readColors(el) {
  const s = getComputedStyle(el), v = n => s.getPropertyValue(n).trim();
  C = { ink: v('--ink'), ink2: v('--ink-2'), muted: v('--muted'), grid: v('--grid'),
        axis: v('--axis'), surface: v('--surface'), series: v('--series') };
}
const fmtTime = ms => new Date(ms).toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
const fmtHours = h => h < 1 ? `${Math.round(h * 60)} min` : h < 48 ? `${h.toFixed(1)} h` : `${(h / 24).toFixed(1)} days`;
const fmtAmount = v => `${v.toFixed(1)} ${unit}`;

// Dashed line at the average gap.
const avgLine = {
  id: 'avgLine',
  beforeDatasetsDraw(c) {
    if (avgGap == null || !c.data.datasets[0].data.length) return;
    const py = Math.round(c.scales.y.getPixelForValue(avgGap)) + 0.5, { left, right, top, bottom } = c.chartArea, g = c.ctx;
    if (py < top || py > bottom) return;
    g.save();
    g.strokeStyle = C.muted; g.lineWidth = 1; g.setLineDash([4, 4]);
    g.beginPath(); g.moveTo(left, py); g.lineTo(right, py); g.stroke();
    g.setLineDash([]);
    g.font = '12px system-ui, sans-serif'; g.textAlign = 'right'; g.textBaseline = 'bottom';
    g.fillStyle = C.ink2;
    g.fillText(`Average · ${fmtHours(avgGap)}`, right - 6, py - 4);
    g.restore();
  },
};

function baseOptions(yTitle) {
  return {
    animation: false,
    maintainAspectRatio: false,
    parsing: false,
    normalized: true,
    interaction: { mode: 'nearest', intersect: false, axis: 'x' },
    scales: {
      x: {
        type: 'time',
        time: { displayFormats: { hour: 'h a', day: 'MMM d' } },
        ticks: { maxRotation: 0, autoSkipPadding: 18, color: C.muted },
        grid: { display: false },
        border: { color: C.axis },
      },
      y: {
        beginAtZero: true,
        title: { display: true, text: yTitle, color: C.muted },
        ticks: { maxTicksLimit: 6, color: C.muted },
        grid: { color: C.grid },
        border: { color: C.axis },
      },
    },
    plugins: {
      legend: { display: false },
      tooltip: {
        displayColors: false,
        backgroundColor: C.surface, titleColor: C.ink, bodyColor: C.ink2,
        borderColor: C.axis, borderWidth: 1, padding: 10,
      },
    },
  };
}

export function create(gapCanvas, pumpCanvas, dotnetRef) {
  dispose();
  dotnet = dotnetRef;
  readColors(gapCanvas);

  const g = baseOptions('hours');
  g.plugins.tooltip.callbacks = {
    title: items => items.length ? `Run at ${fmtTime(items[0].raw.x)}` : '',
    label: item => `${fmtHours(item.raw.y)} since the run before`,
    afterLabel: item => `Pumped out ${fmtAmount(item.raw.p)}`,
  };
  gapChart = new Chart(gapCanvas, {
    type: 'line',
    data: { datasets: [{
      data: [], borderWidth: 1.5, borderColor: C.series, backgroundColor: C.series,
      pointRadius: 3, pointHoverRadius: 6, pointBorderColor: C.surface, pointBorderWidth: 1,
      pointHoverBorderColor: C.surface, pointHoverBorderWidth: 2, tension: 0,
    }] },
    options: g,
    plugins: [avgLine],
  });

  const p = baseOptions('');
  p.plugins.tooltip.callbacks = {
    title: items => items.length ? items[0].raw.label : '',
    label: item => `${fmtAmount(item.raw.y)} in ${item.raw.n} run${item.raw.n === 1 ? '' : 's'}`,
  };
  p.scales.x.offset = false;
  pumpChart = new Chart(pumpCanvas, {
    type: 'bar',
    data: { datasets: [{ data: [], backgroundColor: C.series, borderRadius: 3, maxBarThickness: 28,
      barPercentage: 0.8, categoryPercentage: 1 }] },
    options: p,
  });

  document.addEventListener('visibilitychange', onVisibility);
}

function setWindowOn(c, start, end) {
  const x = c.options.scales.x;
  x.min = start; x.max = end;
  x.time.unit = end - start > 2.5 * 86400e3 ? 'day' : false;
}

// Slides the gap chart to a new window without resending the data. (The bar chart's buckets
// only change on the hour, and the page sends everything again then.)
export function setWindow(start, end) {
  if (!gapChart) return;
  setWindowOn(gapChart, start, end);
  gapChart.update('none');
}

// ts: run times (Unix ms); gaps: hours since the run before (null if unknown); pumped: amount per run.
// bucket: 'hour' or 'day' for the bar chart, in the browser's time zone.
export function setData(start, end, bucket, ts, gaps, pumped, unitLabel, avgGapHours) {
  if (!gapChart) return;
  unit = unitLabel;
  avgGap = avgGapHours ?? null;

  const pts = [];
  for (let i = 0; i < ts.length; i++)
    if (gaps[i] != null) pts.push({ x: ts[i], y: gaps[i], p: pumped[i] });
  const ds = gapChart.data.datasets[0];
  ds.data = pts;
  ds.pointRadius = pts.length > 400 ? 1.5 : 3;
  setWindowOn(gapChart, start, end);
  gapChart.update('none');

  // One bar per hour or day, including empty ones, so quiet stretches show as zero.
  const floor = t => { const d = new Date(t); bucket === 'hour' ? d.setMinutes(0, 0, 0) : d.setHours(0, 0, 0, 0); return d; };
  const next = d => { const n = new Date(d); bucket === 'hour' ? n.setHours(n.getHours() + 1) : n.setDate(n.getDate() + 1); return n; };
  const bars = new Map();
  for (let d = floor(start); d.getTime() <= end; d = next(d)) {
    const from = d.getTime(), to = next(d).getTime();
    const label = bucket === 'hour'
      ? `${d.toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric' })}–${new Date(to).toLocaleTimeString([], { hour: 'numeric' })}`
      : d.toLocaleDateString([], { weekday: 'short', month: 'short', day: 'numeric' });
    bars.set(from, { x: (from + to) / 2, y: 0, n: 0, label });
  }
  for (let i = 0; i < ts.length; i++) {
    const b = bars.get(floor(ts[i]).getTime());
    if (b) { b.y += pumped[i]; b.n++; }
  }
  pumpChart.data.datasets[0].data = [...bars.values()];
  pumpChart.options.scales.y.title.text = unit === 'gal' ? 'gallons' : 'inches';
  // Bars are centred on their hour/day, so let the axis reach the edges of the first and last one.
  const vals = [...bars.values()];
  const half = vals.length ? (next(floor(start)).getTime() - floor(start).getTime()) / 2 : 0;
  setWindowOn(pumpChart, vals.length ? vals[0].x - half : start, vals.length ? vals[vals.length - 1].x + half : end);
  pumpChart.update('none');
}

function onVisibility() {
  if (dotnet) dotnet.invokeMethodAsync('OnVisibilityChange', document.hidden);
}
export function isHidden() { return document.hidden; }
export function timeZone() {
  try { return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'; } catch { return 'UTC'; }
}

export function loadHours() {
  try { const v = Number(localStorage.getItem('sump.cycleHours')); return v > 0 ? v : null; } catch { return null; }
}
export function saveHours(h) {
  try { localStorage.setItem('sump.cycleHours', String(h)); } catch { }
}

export function dispose() {
  document.removeEventListener('visibilitychange', onVisibility);
  gapChart?.destroy();
  pumpChart?.destroy();
  gapChart = pumpChart = null;
  dotnet = null;
}
