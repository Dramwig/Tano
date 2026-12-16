// SPDX-License-Identifier: Apache-2.0
import {
  ArcElement,
  BarController,
  BarElement,
  CategoryScale,
  Chart,
  DoughnutController,
  Filler,
  Legend,
  LineController,
  LineElement,
  LinearScale,
  PieController,
  PointElement,
  RadarController,
  RadialLinearScale,
  ScatterController,
  Title,
  Tooltip,
  type ChartConfiguration,
} from 'chart.js';
import type { PluginJson, PluginResolvedTheme, TanoPluginViewApi } from '@tano.page/workbench/plugin-sdk';
import {
  CHART_TYPES,
  CHART_TYPE_LABELS,
  LEGEND_POSITIONS,
  parseChartYaml,
  patchChartYaml,
  type ChartPoint,
  type ChartSeriesSpec,
  type ChartSpec,
  type ChartType,
  type ChartValidationError,
  type LegendPosition,
  type ResolvedChartData,
} from '../schema';
import './chart-block.css';

Chart.register(
  BarController,
  LineController,
  PieController,
  DoughnutController,
  ScatterController,
  RadarController,
  BarElement,
  LineElement,
  PointElement,
  ArcElement,
  CategoryScale,
  LinearScale,
  RadialLinearScale,
  Filler,
  Legend,
  Title,
  Tooltip,
);

interface ResolvedSourceEntry {
  requestKey: string;
  status: 'ok' | 'error';
  data?: ResolvedChartData;
  error?: string;
  code?: string;
  warnings?: string[];
  meta?: {
    kind: 'table' | 'objects' | 'data-table';
    label?: string;
    loaded?: number;
    truncated?: boolean;
  };
  updatedAt: number;
}

interface CodeBlockViewState {
  kind?: string;
  fileId?: string;
  language?: string;
  source?: string;
  readonly?: boolean;
  data?: {
    revision?: number;
    datasets?: Record<string, ResolvedSourceEntry>;
  };
}

const FALLBACK_LIGHT = ['#2563eb', '#0d9488', '#ea580c', '#7c3aed', '#16a34a', '#dc2626', '#ca8a04', '#0891b2'];
const FALLBACK_DARK = ['#60a5fa', '#2dd4bf', '#fb923c', '#a78bfa', '#4ade80', '#f87171', '#facc15', '#38bdf8'];

function readThemePalette(theme: PluginResolvedTheme | null): {
  mode: 'light' | 'dark';
  paper: string;
  surface: string;
  text: string;
  muted: string;
  grid: string;
  series: string[];
  fontFamily: string;
} {
  const mode = theme?.mode === 'dark' ? 'dark' : 'light';
  const tokens = (theme?.tokens ?? {}) as Record<string, string | undefined>;
  const defaults = mode === 'dark' ? FALLBACK_DARK : FALLBACK_LIGHT;
  const tokenCandidates = [
    tokens['syntax-blue'],
    tokens['syntax-teal'],
    tokens['syntax-orange'],
    tokens['syntax-purple'],
    tokens['syntax-green'],
    tokens['syntax-red'],
    tokens['accent'],
  ].filter((v): v is string => typeof v === 'string' && /^#[0-9a-fA-F]{3,8}$/.test(v));

  const series: string[] = [];
  for (const c of [...tokenCandidates, ...defaults]) {
    if (!series.includes(c)) series.push(c);
  }

  const computedFont =
    (typeof document !== 'undefined' &&
      (getComputedStyle(document.documentElement).getPropertyValue('--font-ui').trim() ||
        getComputedStyle(document.body).fontFamily)) ||
    '-apple-system, BlinkMacSystemFont, "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", sans-serif';

  return {
    mode,
    paper: tokens['paper'] ?? (mode === 'dark' ? '#1c1f26' : '#ffffff'),
    surface: tokens['surface'] ?? (mode === 'dark' ? '#242933' : '#f7f8fa'),
    text: tokens['text'] ?? (mode === 'dark' ? '#e6e8ec' : '#1f2329'),
    muted: tokens['muted'] ?? tokens['text-secondary'] ?? (mode === 'dark' ? '#9ca3af' : '#646a73'),
    grid: tokens['line'] ?? (mode === 'dark' ? '#323846' : '#e5e7eb'),
    series,
    fontFamily: computedFont,
  };
}

function resolveColorToken(
  rawColor: string | undefined,
  index: number,
  theme: PluginResolvedTheme | null,
  palette: string[],
): string {
  if (rawColor) {
    const trimmed = rawColor.trim();
    if (trimmed.startsWith('#')) return trimmed;
    const tokenValue = (theme?.tokens as Record<string, string | undefined> | undefined)?.[trimmed];
    if (tokenValue && tokenValue.startsWith('#')) return tokenValue;
  }
  return palette[index % palette.length]!;
}

function hexWithAlpha(hex: string, alpha: number): string {
  const clean = hex.replace('#', '');
  if (clean.length === 3) {
    const r = parseInt(clean[0]! + clean[0]!, 16);
    const g = parseInt(clean[1]! + clean[1]!, 16);
    const b = parseInt(clean[2]! + clean[2]!, 16);
    return `rgba(${r}, ${g}, ${b}, ${alpha})`;
  }
  if (clean.length >= 6) {
    const r = parseInt(clean.slice(0, 2), 16);
    const g = parseInt(clean.slice(2, 4), 16);
    const b = parseInt(clean.slice(4, 6), 16);
    return `rgba(${r}, ${g}, ${b}, ${alpha})`;
  }
  return hex;
}

function computeRequestKey(fileId: string, spec: ChartSpec): string | null {
  if (spec.source?.table) {
    return `table:${fileId}:${JSON.stringify(spec.source.table)}`;
  }
  if (spec.source?.dataTable) {
    return `dataTable:${JSON.stringify(spec.source.dataTable)}`;
  }
  if (spec.source?.objects) {
    return `objects:${JSON.stringify(spec.source.objects)}`;
  }
  return null;
}

function parseSeriesDataInput(text: string, type: ChartType): (number | null)[] | ChartPoint[] {
  const tokens = text
    .split(/[,，\s]+/)
    .map((s) => s.trim())
    .filter(Boolean);
  if (type === 'scatter') {
    const pts: ChartPoint[] = [];
    tokens.forEach((tok, idx) => {
      const pair = tok.split(':');
      if (pair.length === 2) {
        const x = Number(pair[0]);
        const y = Number(pair[1]);
        if (Number.isFinite(x) && Number.isFinite(y)) pts.push({ x, y });
      } else {
        const y = Number(tok);
        if (Number.isFinite(y)) pts.push({ x: idx + 1, y });
      }
    });
    return pts;
  }
  return tokens.map((tok) => {
    if (tok === '-' || tok === 'null') return null;
    const n = Number(tok.replace(/%$/, ''));
    return Number.isFinite(n) ? n : null;
  });
}

function formatSeriesDataInput(data: ChartSeriesSpec['data'], type: ChartType): string {
  if (type === 'scatter') {
    return data
      .map((item) => {
        if (item && typeof item === 'object' && 'x' in item) return `${item.x}:${item.y}`;
        return String(item ?? '');
      })
      .join(', ');
  }
  return data.map((v) => (v === null || v === undefined ? '-' : String(v))).join(', ');
}

function sanitizeFileName(raw: string): string {
  return (raw || 'tano-chart').replace(/[\\/:*?"<>|]/g, '_').slice(0, 64) || 'tano-chart';
}

export default function mount(api: TanoPluginViewApi) {
  const host = document.querySelector('#app') ?? document.body;
  host.innerHTML = '';

  const root = document.createElement('section');
  root.className = 'chart-root';
  root.setAttribute('aria-label', '图表代码块');
  root.dataset.autpId = 'chart-root';

  const toolbar = document.createElement('header');
  toolbar.className = 'chart-toolbar';

  const heading = document.createElement('div');
  heading.className = 'chart-heading';
  const titleEl = document.createElement('h3');
  titleEl.className = 'chart-title';
  const badgeEl = document.createElement('span');
  badgeEl.className = 'chart-badge';
  heading.append(titleEl, badgeEl);

  const actions = document.createElement('div');
  actions.className = 'chart-actions';

  const refreshBtn = document.createElement('button');
  refreshBtn.type = 'button';
  refreshBtn.className = 'chart-btn';
  refreshBtn.textContent = '刷新';
  refreshBtn.title = '重新读取外部数据源';
  refreshBtn.dataset.autpId = 'chart-refresh-btn';
  refreshBtn.hidden = true;

  const exportBtn = document.createElement('button');
  exportBtn.type = 'button';
  exportBtn.className = 'chart-btn';
  exportBtn.textContent = '导出 PNG';
  exportBtn.title = '导出当前图表为 PNG 图片';
  exportBtn.dataset.autpId = 'chart-export-png-btn';

  const editBtn = document.createElement('button');
  editBtn.type = 'button';
  editBtn.className = 'chart-btn';
  editBtn.textContent = '编辑';
  editBtn.title = '可视化编辑图表配置（保留 YAML 注释与顺序）';
  editBtn.setAttribute('aria-expanded', 'false');
  editBtn.setAttribute('aria-pressed', 'false');
  editBtn.dataset.autpId = 'chart-edit-btn';

  actions.append(refreshBtn, exportBtn, editBtn);
  toolbar.append(heading, actions);

  const stage = document.createElement('div');
  stage.className = 'chart-stage';

  const canvasWrap = document.createElement('div');
  canvasWrap.className = 'chart-canvas-wrap';
  const canvas = document.createElement('canvas');
  canvas.setAttribute('role', 'img');
  canvas.setAttribute('aria-label', '图表画布');
  canvasWrap.append(canvas);

  const statusBox = document.createElement('div');
  statusBox.className = 'chart-status';
  statusBox.setAttribute('role', 'status');
  statusBox.hidden = true;

  const errorBox = document.createElement('div');
  errorBox.className = 'chart-error';
  errorBox.setAttribute('role', 'alert');
  errorBox.hidden = true;

  stage.append(canvasWrap, statusBox, errorBox);

  const warningsEl = document.createElement('div');
  warningsEl.className = 'chart-warnings';
  warningsEl.hidden = true;

  const editorPanel = document.createElement('form');
  editorPanel.className = 'chart-editor';
  editorPanel.setAttribute('aria-label', '编辑图表配置');
  editorPanel.dataset.autpId = 'chart-edit-form';
  editorPanel.hidden = true;

  root.append(toolbar, stage, warningsEl, editorPanel);
  host.append(root);

  let currentTheme: PluginResolvedTheme | null = null;
  try {
    currentTheme = api.theme();
  } catch {
    currentTheme = null;
  }

  let currentState: CodeBlockViewState = { fileId: '', source: '', readonly: false };
  let currentSpec: ChartSpec | null = null;
  let currentResolvedData: ResolvedChartData | null = null;
  let lastRequestedKey = '';
  let editing = false;
  let chartInstance: Chart | null = null;

  const destroyChart = () => {
    if (chartInstance) {
      chartInstance.destroy();
      chartInstance = null;
    }
  };

  const showErrors = (headingText: string, errors: ChartValidationError[]) => {
    destroyChart();
    canvasWrap.hidden = true;
    statusBox.hidden = true;
    errorBox.hidden = false;
    exportBtn.disabled = true;
    errorBox.innerHTML = '';

    const p = document.createElement('p');
    p.className = 'chart-error-title';
    p.textContent = headingText;
    errorBox.append(p);

    const ul = document.createElement('ul');
    ul.className = 'chart-error-list';
    for (const err of errors) {
      const li = document.createElement('li');
      li.className = 'chart-error-item';
      const lineDiv = document.createElement('div');
      if (err.line > 0) {
        const lineTag = document.createElement('span');
        lineTag.className = 'chart-error-line';
        lineTag.textContent = `第 ${err.line} 行`;
        lineDiv.append(lineTag);
      }
      lineDiv.append(document.createTextNode(err.message));
      li.append(lineDiv);
      if (err.snippet) {
        const code = document.createElement('code');
        code.className = 'chart-error-snippet';
        code.textContent = err.snippet;
        li.append(code);
      }
      ul.append(li);
    }
    errorBox.append(ul);
  };

  const showStatus = (message: string) => {
    destroyChart();
    canvasWrap.hidden = true;
    errorBox.hidden = true;
    statusBox.hidden = false;
    exportBtn.disabled = true;
    statusBox.textContent = message;
  };

  const renderChart = (spec: ChartSpec, data: ResolvedChartData) => {
    statusBox.hidden = true;
    errorBox.hidden = true;
    canvasWrap.hidden = false;
    exportBtn.disabled = false;
    currentResolvedData = data;

    const palette = readThemePalette(currentTheme);
    const isPieLike = spec.type === 'pie' || spec.type === 'doughnut';
    const isRadar = spec.type === 'radar';
    const isScatter = spec.type === 'scatter';
    const stacked = Boolean(spec.options?.stacked);
    const horizontal = spec.type === 'bar' && Boolean(spec.options?.horizontal);
    const legendPos = spec.options?.legend ?? 'bottom';
    const showLegend = legendPos !== 'none';

    const datasets = data.series.map((s, idx) => {
      const color = resolveColorToken(s.color, idx, currentTheme, palette.series);
      if (isPieLike) {
        const sliceColors = data.labels.map((_, i) => palette.series[i % palette.series.length]!);
        return {
          label: s.name,
          data: s.data as number[],
          backgroundColor: sliceColors,
          borderColor: palette.paper,
          borderWidth: 2,
        };
      }
      if (spec.type === 'line') {
        return {
          label: s.name,
          data: s.data as (number | null)[],
          borderColor: color,
          backgroundColor: spec.options?.fill ? hexWithAlpha(color, 0.18) : color,
          fill: Boolean(spec.options?.fill),
          tension: spec.options?.smooth ? 0.35 : 0.12,
          borderWidth: 2,
          pointRadius: 3.5,
          pointHoverRadius: 5,
        };
      }
      if (isRadar) {
        return {
          label: s.name,
          data: s.data as (number | null)[],
          borderColor: color,
          backgroundColor: hexWithAlpha(color, 0.2),
          borderWidth: 2,
          pointRadius: 3,
        };
      }
      if (isScatter) {
        return {
          label: s.name,
          data: s.data as ChartPoint[],
          backgroundColor: hexWithAlpha(color, 0.85),
          borderColor: color,
          pointRadius: 4.5,
          pointHoverRadius: 6,
        };
      }
      return {
        label: s.name,
        data: s.data as (number | null)[],
        backgroundColor: color,
        borderRadius: 4,
        maxBarThickness: 56,
      };
    });

    const scales =
      isPieLike
        ? undefined
        : isRadar
          ? {
              r: {
                beginAtZero: spec.options?.beginAtZero !== false,
                angleLines: { color: palette.grid },
                grid: { color: palette.grid },
                pointLabels: { color: palette.text, font: { family: palette.fontFamily, size: 11 } },
                ticks: { color: palette.muted, backdropColor: 'transparent', font: { family: palette.fontFamily, size: 10 } },
              },
            }
          : {
              x: {
                stacked,
                grid: { display: isScatter, color: palette.grid },
                ticks: { color: palette.muted, font: { family: palette.fontFamily, size: 11 } },
                title: spec.options?.xLabel
                  ? { display: true, text: spec.options.xLabel, color: palette.muted, font: { family: palette.fontFamily, size: 11 } }
                  : undefined,
              },
              y: {
                stacked,
                beginAtZero: spec.options?.beginAtZero !== false,
                grid: { color: palette.grid },
                ticks: {
                  color: palette.muted,
                  font: { family: palette.fontFamily, size: 11 },
                  callback: (val: string | number) => (data.unit ? `${val}${data.unit}` : val),
                },
                title: spec.options?.yLabel
                  ? { display: true, text: spec.options.yLabel, color: palette.muted, font: { family: palette.fontFamily, size: 11 } }
                  : undefined,
              },
            };

    const config: ChartConfiguration = {
      type: spec.type,
      data: {
        labels: isScatter ? undefined : data.labels,
        datasets: datasets as never,
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        animation: false,
        indexAxis: horizontal ? 'y' : 'x',
        color: palette.text,
        font: { family: palette.fontFamily },
        plugins: {
          legend: {
            display: showLegend,
            position: showLegend ? (legendPos as 'top' | 'bottom' | 'left' | 'right') : 'bottom',
            labels: {
              color: palette.text,
              boxWidth: 10,
              boxHeight: 10,
              padding: 12,
              font: { family: palette.fontFamily, size: 11 },
            },
          },
          tooltip: {
            backgroundColor: palette.surface,
            titleColor: palette.text,
            bodyColor: palette.text,
            borderColor: palette.grid,
            borderWidth: 1,
            titleFont: { family: palette.fontFamily },
            bodyFont: { family: palette.fontFamily },
          },
        },
        scales: scales as never,
      },
    };

    destroyChart();
    canvas.setAttribute(
      'aria-label',
      `${spec.title || CHART_TYPE_LABELS[spec.type]}，共 ${data.series.length} 个系列`,
    );
    chartInstance = new Chart(canvas, config);
  };

  const requestExternalData = (spec: ChartSpec, force = false) => {
    const fileId = currentState.fileId ?? '';
    const requestKey = computeRequestKey(fileId, spec);
    if (!requestKey || !spec.source) return;
    if (!force && lastRequestedKey === requestKey && currentState.data?.datasets?.[requestKey]) {
      return;
    }
    lastRequestedKey = requestKey;
    void api
      .postMessage({
        type: 'chart.resolve',
        requestKey,
        fileId,
        source: spec.source as unknown as PluginJson,
      })
      .catch(() => {});
  };

  const closeEditor = () => {
    editing = false;
    editorPanel.hidden = true;
    editBtn.setAttribute('aria-expanded', 'false');
    editBtn.setAttribute('aria-pressed', 'false');
  };

  const openEditor = () => {
    if (currentState.readonly || !currentSpec) return;
    editing = true;
    editorPanel.hidden = false;
    editBtn.setAttribute('aria-expanded', 'true');
    editBtn.setAttribute('aria-pressed', 'true');
    renderEditorForm(currentSpec);
  };

  const renderEditorForm = (spec: ChartSpec) => {
    editorPanel.innerHTML = '';
    const palette = readThemePalette(currentTheme);
    const isSourceMode = Boolean(spec.source);

    const grid = document.createElement('div');
    grid.className = 'chart-editor-grid';

    // Type select
    const typeField = document.createElement('div');
    typeField.className = 'chart-field';
    const typeLabel = document.createElement('label');
    typeLabel.htmlFor = 'chart-edit-type';
    typeLabel.textContent = '图表类型';
    const typeSelect = document.createElement('select');
    typeSelect.id = 'chart-edit-type';
    typeSelect.dataset.autpId = 'chart-field-type';
    for (const t of CHART_TYPES) {
      const opt = document.createElement('option');
      opt.value = t;
      opt.textContent = `${CHART_TYPE_LABELS[t]} (${t})`;
      if (t === spec.type) opt.selected = true;
      typeSelect.append(opt);
    }
    typeField.append(typeLabel, typeSelect);

    // Title input
    const titleField = document.createElement('div');
    titleField.className = 'chart-field';
    const titleLabel = document.createElement('label');
    titleLabel.htmlFor = 'chart-edit-title';
    titleLabel.textContent = '标题';
    const titleInput = document.createElement('input');
    titleInput.id = 'chart-edit-title';
    titleInput.type = 'text';
    titleInput.maxLength = 160;
    titleInput.placeholder = '可选图表标题';
    titleInput.value = spec.title ?? '';
    titleInput.dataset.autpId = 'chart-field-title';
    titleField.append(titleLabel, titleInput);

    // Legend select
    const legendField = document.createElement('div');
    legendField.className = 'chart-field';
    const legendLabel = document.createElement('label');
    legendLabel.htmlFor = 'chart-edit-legend';
    legendLabel.textContent = '图例位置';
    const legendSelect = document.createElement('select');
    legendSelect.id = 'chart-edit-legend';
    legendSelect.dataset.autpId = 'chart-field-legend';
    const legendLabels: Record<LegendPosition, string> = {
      bottom: '底部',
      top: '顶部',
      left: '左侧',
      right: '右侧',
      none: '隐藏',
    };
    for (const pos of LEGEND_POSITIONS) {
      const opt = document.createElement('option');
      opt.value = pos;
      opt.textContent = legendLabels[pos];
      if (pos === (spec.options?.legend ?? 'bottom')) opt.selected = true;
      legendSelect.append(opt);
    }
    legendField.append(legendLabel, legendSelect);

    // Stacked checkbox
    const stackedWrap = document.createElement('label');
    stackedWrap.className = 'chart-checkbox-row';
    const stackedInput = document.createElement('input');
    stackedInput.type = 'checkbox';
    stackedInput.checked = Boolean(spec.options?.stacked);
    stackedInput.dataset.autpId = 'chart-field-stacked';
    stackedWrap.append(stackedInput, document.createTextNode('堆叠显示（柱状/折线）'));

    grid.append(typeField, titleField, legendField, stackedWrap);
    editorPanel.append(grid);

    // Labels input (inline mode only)
    let labelsInput: HTMLInputElement | null = null;
    if (!isSourceMode && spec.type !== 'scatter') {
      const labelsField = document.createElement('div');
      labelsField.className = 'chart-field';
      const lLabel = document.createElement('label');
      lLabel.htmlFor = 'chart-edit-labels';
      lLabel.textContent = '分类标签（逗号分隔）';
      labelsInput = document.createElement('input');
      labelsInput.id = 'chart-edit-labels';
      labelsInput.type = 'text';
      labelsInput.value = (spec.labels ?? []).join(', ');
      labelsInput.dataset.autpId = 'chart-field-labels';
      labelsField.append(lLabel, labelsInput);
      editorPanel.append(labelsField);
    }

    // Series editor
    const seriesSection = document.createElement('div');
    seriesSection.className = 'chart-series-section';
    const seriesHead = document.createElement('div');
    seriesHead.className = 'chart-series-head';
    const seriesLabel = document.createElement('span');
    seriesLabel.className = 'chart-field-label';
    seriesLabel.textContent = isSourceMode ? '系列配色覆盖（保留动态数据源）' : '系列与颜色';
    const addSeriesBtn = document.createElement('button');
    addSeriesBtn.type = 'button';
    addSeriesBtn.className = 'chart-btn';
    addSeriesBtn.textContent = '+ 添加系列';
    addSeriesBtn.dataset.autpId = 'chart-add-series-btn';
    seriesHead.append(seriesLabel, addSeriesBtn);
    seriesSection.append(seriesHead);

    const seriesRowsContainer = document.createElement('div');
    seriesRowsContainer.className = 'chart-series-section';
    seriesSection.append(seriesRowsContainer);

    interface EditableSeriesRow {
      name: string;
      color: string;
      dataText: string;
    }

    const baseSeries =
      spec.series && spec.series.length > 0
        ? spec.series
        : (currentResolvedData?.series ?? []);

    const draftRows: EditableSeriesRow[] = baseSeries.map((s, idx) => ({
      name: s.name,
      color: resolveColorToken(s.color, idx, currentTheme, palette.series),
      dataText: formatSeriesDataInput(s.data, spec.type),
    }));

    const renderSeriesRows = () => {
      seriesRowsContainer.innerHTML = '';
      draftRows.forEach((row, idx) => {
        const line = document.createElement('div');
        line.className = isSourceMode ? 'chart-series-row is-source-mode' : 'chart-series-row';

        const colorInput = document.createElement('input');
        colorInput.type = 'color';
        colorInput.className = 'chart-color-input';
        colorInput.value = row.color.startsWith('#') && row.color.length === 7 ? row.color : palette.series[idx % palette.series.length]!;
        colorInput.setAttribute('aria-label', `系列 ${idx + 1} 颜色`);
        colorInput.dataset.autpId = `chart-series-color-${idx}`;
        colorInput.oninput = () => {
          row.color = colorInput.value;
        };

        const nameInput = document.createElement('input');
        nameInput.type = 'text';
        nameInput.value = row.name;
        nameInput.placeholder = `系列 ${idx + 1}`;
        nameInput.setAttribute('aria-label', `系列 ${idx + 1} 名称`);
        nameInput.dataset.autpId = `chart-series-name-${idx}`;
        nameInput.oninput = () => {
          row.name = nameInput.value;
        };

        line.append(colorInput, nameInput);

        if (!isSourceMode) {
          const dataInput = document.createElement('input');
          dataInput.type = 'text';
          dataInput.value = row.dataText;
          dataInput.placeholder = spec.type === 'scatter' ? '例如 1:2, 3:4' : '例如 12, 19, 3';
          dataInput.setAttribute('aria-label', `系列 ${idx + 1} 数值`);
          dataInput.dataset.autpId = `chart-series-data-${idx}`;
          dataInput.oninput = () => {
            row.dataText = dataInput.value;
          };
          line.append(dataInput);
        }

        const delBtn = document.createElement('button');
        delBtn.type = 'button';
        delBtn.className = 'chart-btn chart-btn-danger';
        delBtn.textContent = '删除';
        delBtn.disabled = !isSourceMode && draftRows.length <= 1;
        delBtn.dataset.autpId = `chart-series-delete-${idx}`;
        delBtn.onclick = () => {
          draftRows.splice(idx, 1);
          renderSeriesRows();
        };
        line.append(delBtn);

        seriesRowsContainer.append(line);
      });
    };

    addSeriesBtn.onclick = () => {
      const nextIdx = draftRows.length;
      draftRows.push({
        name: `系列 ${nextIdx + 1}`,
        color: palette.series[nextIdx % palette.series.length]!,
        dataText: isSourceMode ? '' : (spec.labels ?? ['1', '2', '3']).map(() => '10').join(', '),
      });
      renderSeriesRows();
    };

    renderSeriesRows();
    editorPanel.append(seriesSection);

    if (isSourceMode) {
      const note = document.createElement('p');
      note.className = 'chart-editor-note';
      note.textContent = '当前图表使用动态 source 数据源，保存后将保留原 source 配置及全部 YAML 注释。';
      editorPanel.append(note);
    }

    const formError = document.createElement('p');
    formError.className = 'chart-editor-error';
    formError.setAttribute('role', 'alert');
    formError.hidden = true;
    editorPanel.append(formError);

    const footer = document.createElement('div');
    footer.className = 'chart-editor-footer';

    const cancelBtn = document.createElement('button');
    cancelBtn.type = 'button';
    cancelBtn.className = 'chart-btn';
    cancelBtn.textContent = '取消';
    cancelBtn.dataset.autpId = 'chart-cancel-btn';
    cancelBtn.onclick = () => closeEditor();

    const saveBtn = document.createElement('button');
    saveBtn.type = 'button';
    saveBtn.className = 'chart-btn chart-btn-primary';
    saveBtn.textContent = '保存修改';
    saveBtn.dataset.autpId = 'chart-save-btn';

    footer.append(cancelBtn, saveBtn);
    editorPanel.append(footer);

    const submitSave = () => {
      const nextType = typeSelect.value as ChartType;
      const nextLabels =
        !isSourceMode && labelsInput
          ? labelsInput.value
              .split(/[,，]+/)
              .map((s) => s.trim())
              .filter(Boolean)
          : undefined;

      const nextSeries = draftRows.map((row, idx) => ({
        name: row.name.trim() || `系列 ${idx + 1}`,
        color: row.color,
        ...(!isSourceMode ? { data: parseSeriesDataInput(row.dataText, nextType) } : {}),
      }));

      const patched = patchChartYaml(currentState.source ?? '', {
        type: nextType,
        title: titleInput.value,
        ...(nextLabels ? { labels: nextLabels } : {}),
        ...(nextSeries.length > 0 ? { series: nextSeries } : {}),
        options: {
          legend: legendSelect.value as LegendPosition,
          stacked: stackedInput.checked,
        },
      });

      const recheck = parseChartYaml(patched);
      if (!recheck.ok) {
        formError.hidden = false;
        formError.textContent = `保存校验失败：${recheck.errors[0]!.message}`;
        return;
      }

      formError.hidden = true;
      void api.postMessage({ type: 'codeBlock.updateSource', source: patched }).catch(() => {});
      closeEditor();
    };

    saveBtn.onclick = submitSave;
    editorPanel.onsubmit = (event) => {
      event.preventDefault();
      submitSave();
    };
  };

  const applyViewState = () => {
    const readonly = Boolean(currentState.readonly);
    editBtn.hidden = readonly;
    if (readonly && editing) closeEditor();

    const parsed = parseChartYaml(currentState.source ?? '');
    if (!parsed.ok) {
      currentSpec = null;
      currentResolvedData = null;
      titleEl.textContent = '图表配置错误';
      badgeEl.textContent = '';
      refreshBtn.hidden = true;
      editBtn.disabled = true;
      warningsEl.hidden = true;
      showErrors('图表配置有误，请检查 YAML：', parsed.errors);
      return;
    }

    const spec = parsed.spec;
    currentSpec = spec;
    editBtn.disabled = false;
    titleEl.textContent = spec.title || CHART_TYPE_LABELS[spec.type];

    if (spec.source) {
      refreshBtn.hidden = false;
      const requestKey = computeRequestKey(currentState.fileId ?? '', spec);
      const entry = requestKey ? currentState.data?.datasets?.[requestKey] : undefined;

      if (!entry) {
        badgeEl.textContent = spec.source.table
          ? '读取表格中…'
          : spec.source.dataTable
            ? '读取数据表中…'
            : '查询对象中…';
        warningsEl.hidden = true;
        showStatus(
          spec.source.table
            ? '正在读取文档表格数据…'
            : spec.source.dataTable
              ? '正在查询工作区数据表…'
              : '正在聚合工作区对象数据…',
        );
        requestExternalData(spec);
        return;
      }

      // Ensure subscription is active even if another block populated the cache
      if (lastRequestedKey !== requestKey) {
        requestExternalData(spec, false);
      }

      if (entry.status === 'error') {
        badgeEl.textContent = spec.source.table
          ? '表格数据源'
          : spec.source.dataTable
            ? '数据表数据源'
            : '对象数据源';
        warningsEl.hidden = true;
        if (entry.code === 'PROVIDER_UNAVAILABLE' || entry.code === 'UNAVAILABLE') {
          showStatus(entry.error || '所需数据源模块当前未启用，请启用后重试。');
        } else {
          showErrors('数据源加载失败：', [{ line: 0, message: entry.error || '无法加载外部数据源' }]);
        }
        return;
      }

      const mergedSeries = (entry.data?.series ?? []).map((series, idx) => {
        const override = spec.series?.[idx];
        return {
          ...series,
          ...(override?.color ? { color: override.color } : {}),
          ...(override?.name && override.name !== `系列 ${idx + 1}` ? { name: override.name } : {}),
        };
      });
      const resolvedData: ResolvedChartData = {
        labels: entry.data?.labels ?? [],
        series: mergedSeries,
        ...(entry.data?.unit ? { unit: entry.data.unit } : {}),
      };

      badgeEl.textContent =
        entry.meta?.kind === 'table'
          ? `表格 · ${entry.meta.label ?? ''}`
          : entry.meta?.kind === 'data-table'
            ? `数据表 · ${entry.meta.label ?? ''} · ${entry.meta.loaded ?? 0} 行`
            : `对象 · ${entry.meta?.loaded ?? 0} 条`;

      const allWarnings = [...parsed.warnings, ...(entry.warnings ?? [])];
      if (allWarnings.length > 0) {
        warningsEl.hidden = false;
        warningsEl.textContent = allWarnings.join(' ');
      } else {
        warningsEl.hidden = true;
      }

      if (resolvedData.labels.length === 0 || resolvedData.series.length === 0) {
        showStatus('当前数据源暂无可绘制数据');
        return;
      }

      renderChart(spec, resolvedData);
      return;
    }

    // Inline data
    refreshBtn.hidden = true;
    lastRequestedKey = '';
    badgeEl.textContent = CHART_TYPE_LABELS[spec.type];
    if (parsed.warnings.length > 0) {
      warningsEl.hidden = false;
      warningsEl.textContent = parsed.warnings.join(' ');
    } else {
      warningsEl.hidden = true;
    }

    renderChart(spec, {
      labels: spec.labels ?? [],
      series: spec.series ?? [],
    });
  };

  editBtn.onclick = () => {
    if (editing) closeEditor();
    else openEditor();
  };

  refreshBtn.onclick = () => {
    if (currentSpec?.source) {
      showStatus('正在刷新数据源…');
      requestExternalData(currentSpec, true);
    }
  };

  exportBtn.onclick = () => {
    if (!chartInstance) return;
    const palette = readThemePalette(currentTheme);
    const outCanvas = document.createElement('canvas');
    outCanvas.width = canvas.width || 640;
    outCanvas.height = canvas.height || 360;
    const ctx = outCanvas.getContext('2d');
    if (!ctx) return;
    ctx.fillStyle = palette.paper;
    ctx.fillRect(0, 0, outCanvas.width, outCanvas.height);
    ctx.drawImage(canvas, 0, 0);
    const url = outCanvas.toDataURL('image/png');
    const link = document.createElement('a');
    link.href = url;
    link.download = `${sanitizeFileName(currentSpec?.title || 'chart')}.png`;
    document.body.append(link);
    link.click();
    link.remove();
    void api
      .postMessage({ type: 'chart.notify', message: '已导出图表 PNG 图片', tone: 'success' })
      .catch(() => {});
  };

  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key === 'Escape' && editing) {
      event.preventDefault();
      closeEditor();
    }
  };
  document.addEventListener('keydown', onKeyDown);

  const offState = api.onState((incoming) => {
    if (incoming && typeof incoming === 'object' && !Array.isArray(incoming)) {
      currentState = incoming as unknown as CodeBlockViewState;
      applyViewState();
    }
  });

  const offTheme = api.onTheme((nextTheme) => {
    currentTheme = nextTheme;
    if (currentSpec && currentResolvedData) {
      renderChart(currentSpec, currentResolvedData);
    }
  });

  addEventListener(
    'pagehide',
    () => {
      document.removeEventListener('keydown', onKeyDown);
      offState();
      offTheme();
      destroyChart();
    },
    { once: true },
  );
}
