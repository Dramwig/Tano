// SPDX-License-Identifier: Apache-2.0
import {
  parseChartYaml,
  validateChartSpecObject,
  type ChartPoint,
  type ChartSeriesSpec,
  type ChartSpec,
  type ResolvedChartData,
} from './schema';

export type RenderThemeMode = 'light' | 'dark';
export type RenderOutputFormat = 'svg' | 'png';

export interface ChartRenderPalette {
  background: string;
  surface: string;
  text: string;
  muted: string;
  grid: string;
  border: string;
  series: string[];
  fontFamily: string;
}

export const LIGHT_PALETTE: ChartRenderPalette = {
  background: '#ffffff',
  surface: '#f7f8fa',
  text: '#1f2329',
  muted: '#646a73',
  grid: '#e5e7eb',
  border: '#d1d5db',
  series: ['#2563eb', '#0d9488', '#ea580c', '#7c3aed', '#16a34a', '#dc2626', '#ca8a04', '#0891b2'],
  fontFamily:
    '-apple-system, BlinkMacSystemFont, "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", "Noto Sans CJK SC", sans-serif',
};

export const DARK_PALETTE: ChartRenderPalette = {
  background: '#1c1f26',
  surface: '#242933',
  text: '#e6e8ec',
  muted: '#9ca3af',
  grid: '#323846',
  border: '#3f4756',
  series: ['#60a5fa', '#2dd4bf', '#fb923c', '#a78bfa', '#4ade80', '#f87171', '#facc15', '#38bdf8'],
  fontFamily:
    '-apple-system, BlinkMacSystemFont, "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", "Noto Sans CJK SC", sans-serif',
};

export interface RenderOptions {
  width?: number;
  height?: number;
  theme?: RenderThemeMode;
  palette?: Partial<ChartRenderPalette>;
  maxBytes?: number;
}

export interface RenderChartRequest {
  spec?: unknown;
  yaml?: string;
  data?: {
    labels?: string[];
    series?: ChartSeriesSpec[];
    unit?: string;
  };
  format?: RenderOutputFormat;
  width?: number;
  height?: number;
  theme?: RenderThemeMode;
  maxBytes?: number;
}

export interface RenderChartResponse {
  format: RenderOutputFormat;
  mimeType: 'image/svg+xml' | 'image/png';
  width: number;
  height: number;
  base64: string;
  dataUrl: string;
  svg?: string;
  warnings: string[];
}

function escapeXml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function resolvePalette(theme: RenderThemeMode = 'light', override?: Partial<ChartRenderPalette>): ChartRenderPalette {
  const base = theme === 'dark' ? DARK_PALETTE : LIGHT_PALETTE;
  return {
    ...base,
    ...override,
    series: override?.series?.length ? override.series : base.series,
  };
}

function resolveSeriesColor(color: string | undefined, idx: number, palette: ChartRenderPalette): string {
  if (color && color.startsWith('#')) return color;
  return palette.series[idx % palette.series.length]!;
}

function isPointSeries(data: ChartSeriesSpec['data']): data is ChartPoint[] {
  return data.length > 0 && typeof data[0] === 'object' && data[0] !== null && 'x' in data[0];
}

function toNumericValues(data: ChartSeriesSpec['data']): (number | null)[] {
  if (isPointSeries(data)) return data.map((p) => p.y);
  return data as (number | null)[];
}

function formatTickValue(value: number, unit?: string): string {
  const rounded = Math.abs(value) >= 1000 ? Math.round(value) : Math.round(value * 100) / 100;
  const formatted = Number.isInteger(rounded) ? rounded.toLocaleString('en-US') : String(rounded);
  return unit ? `${formatted}${unit}` : formatted;
}

function computeNiceAxis(minVal: number, maxVal: number, beginAtZero: boolean): { min: number; max: number; ticks: number[] } {
  let lo = beginAtZero ? Math.min(0, minVal) : minVal;
  let hi = beginAtZero ? Math.max(0, maxVal) : maxVal;
  if (!Number.isFinite(lo) || !Number.isFinite(hi)) {
    lo = 0;
    hi = 10;
  }
  if (lo === hi) {
    hi = lo === 0 ? 10 : lo + Math.abs(lo) * 0.25;
  }
  const range = hi - lo;
  const roughStep = range / 4;
  const mag = 10 ** Math.floor(Math.log10(Math.abs(roughStep) || 1));
  const residual = roughStep / mag;
  const step = (residual <= 1.5 ? 1 : residual <= 3 ? 2 : residual <= 7 ? 5 : 10) * mag;
  const niceMin = Math.floor(lo / step) * step;
  const niceMax = Math.ceil(hi / step) * step;
  const ticks: number[] = [];
  for (let v = niceMin; v <= niceMax + step * 0.001; v += step) {
    ticks.push(Math.round(v * 1e6) / 1e6);
    if (ticks.length > 10) break;
  }
  return { min: niceMin, max: niceMax, ticks };
}

function clampSize(width?: number, height?: number): { width: number; height: number } {
  const w = Math.max(240, Math.min(1200, Math.round(Number(width) || 640)));
  const h = Math.max(160, Math.min(800, Math.round(Number(height) || 360)));
  return { width: w, height: h };
}

function toBase64Bytes(bytes: Uint8Array): string {
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

function utf8ToBase64(text: string): string {
  return toBase64Bytes(new TextEncoder().encode(text));
}

export function renderChartSvg(
  spec: ChartSpec,
  data: ResolvedChartData,
  opts: RenderOptions = {},
): string {
  const { width, height } = clampSize(opts.width, opts.height ?? spec.options?.height);
  const palette = resolvePalette(opts.theme, opts.palette);
  const legendPos = spec.options?.legend ?? 'bottom';
  const showLegend = legendPos !== 'none' && (spec.type === 'pie' || spec.type === 'doughnut' ? data.labels.length > 0 : data.series.length > 0);
  const hasTitle = Boolean(spec.title);

  const legendItems =
    spec.type === 'pie' || spec.type === 'doughnut'
      ? data.labels.map((label, i) => ({ label, color: palette.series[i % palette.series.length]! }))
      : data.series.map((s, i) => ({ label: s.name, color: resolveSeriesColor(s.color, i, palette) }));

  const padTop = hasTitle ? 48 : 24;
  const padBottom = showLegend && legendPos === 'bottom' ? 60 : 38;
  const padLeft = spec.type === 'pie' || spec.type === 'doughnut' || spec.type === 'radar' ? 24 : 58;
  const padRight = showLegend && legendPos === 'right' ? 128 : 24;
  const plotLeft = showLegend && legendPos === 'left' ? padLeft + 110 : padLeft;
  const plotTop = showLegend && legendPos === 'top' ? padTop + 24 : padTop;
  const plotWidth = Math.max(80, width - plotLeft - padRight);
  const plotHeight = Math.max(60, height - plotTop - padBottom);

  const parts: string[] = [];
  parts.push(
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" role="img" aria-label="${escapeXml(spec.title || `${spec.type} 图表`)}">`,
  );
  parts.push(
    `<style>text{font-family:${palette.fontFamily};fill:${palette.text};}.muted{fill:${palette.muted};font-size:11px;}.title{font-size:15px;font-weight:600;}.legend{font-size:11px;fill:${palette.text};}</style>`,
  );
  parts.push(`<rect width="${width}" height="${height}" rx="8" fill="${palette.background}"/>`);

  if (hasTitle && spec.title) {
    parts.push(`<text class="title" x="${width / 2}" y="28" text-anchor="middle">${escapeXml(spec.title)}</text>`);
  }

  const beginAtZero = spec.options?.beginAtZero !== false;
  const stacked = Boolean(spec.options?.stacked);

  if (spec.type === 'bar' || spec.type === 'line') {
    const categories = data.labels.length > 0 ? data.labels : [''];
    const numSeries = data.series.length;
    const allValues: number[] = [];

    if (stacked && numSeries > 0) {
      for (let i = 0; i < categories.length; i++) {
        let posSum = 0;
        let negSum = 0;
        for (const s of data.series) {
          const val = toNumericValues(s.data)[i];
          if (typeof val === 'number') {
            if (val >= 0) posSum += val;
            else negSum += val;
          }
        }
        allValues.push(posSum, negSum);
      }
    } else {
      for (const s of data.series) {
        for (const val of toNumericValues(s.data)) {
          if (typeof val === 'number') allValues.push(val);
        }
      }
    }

    const minVal = allValues.length ? Math.min(...allValues) : 0;
    const maxVal = allValues.length ? Math.max(...allValues) : 10;
    const axis = computeNiceAxis(minVal, maxVal, beginAtZero);
    const valSpan = axis.max - axis.min || 1;
    const toY = (v: number) => plotTop + plotHeight - ((v - axis.min) / valSpan) * plotHeight;

    // Horizontal grid & Y ticks
    for (const tick of axis.ticks) {
      const y = toY(tick);
      parts.push(`<line x1="${plotLeft}" y1="${y.toFixed(1)}" x2="${plotLeft + plotWidth}" y2="${y.toFixed(1)}" stroke="${palette.grid}" stroke-width="1"/>`);
      parts.push(
        `<text class="muted" x="${plotLeft - 8}" y="${(y + 4).toFixed(1)}" text-anchor="end">${escapeXml(formatTickValue(tick, data.unit))}</text>`,
      );
    }

    // Axes
    parts.push(`<line x1="${plotLeft}" y1="${plotTop + plotHeight}" x2="${plotLeft + plotWidth}" y2="${plotTop + plotHeight}" stroke="${palette.border}" stroke-width="1"/>`);

    const stepX = plotWidth / Math.max(1, categories.length);
    for (let i = 0; i < categories.length; i++) {
      const cx = plotLeft + stepX * (i + 0.5);
      const label = categories[i]!.length > 10 ? `${categories[i]!.slice(0, 9)}…` : categories[i]!;
      parts.push(
        `<text class="muted" x="${cx.toFixed(1)}" y="${(plotTop + plotHeight + 16).toFixed(1)}" text-anchor="middle">${escapeXml(label)}</text>`,
      );
    }

    if (spec.type === 'bar') {
      const zeroY = toY(Math.max(axis.min, Math.min(axis.max, 0)));
      if (stacked) {
        const barW = Math.max(8, Math.min(48, stepX * 0.6));
        const posBase = new Array<number>(categories.length).fill(0);
        const negBase = new Array<number>(categories.length).fill(0);
        data.series.forEach((s, si) => {
          const color = resolveSeriesColor(s.color, si, palette);
          const vals = toNumericValues(s.data);
          for (let i = 0; i < categories.length; i++) {
            const val = vals[i];
            if (typeof val !== 'number') continue;
            const x = plotLeft + stepX * (i + 0.5) - barW / 2;
            const base = val >= 0 ? posBase[i]! : negBase[i]!;
            const next = base + val;
            if (val >= 0) posBase[i] = next;
            else negBase[i] = next;
            const y1 = toY(base);
            const y2 = toY(next);
            const rectY = Math.min(y1, y2);
            const rectH = Math.max(1, Math.abs(y2 - y1));
            parts.push(`<rect x="${x.toFixed(1)}" y="${rectY.toFixed(1)}" width="${barW.toFixed(1)}" height="${rectH.toFixed(1)}" rx="2" fill="${color}"/>`);
          }
        });
      } else {
        const groupW = stepX * 0.72;
        const barW = Math.max(4, Math.min(36, (groupW - Math.max(0, numSeries - 1) * 3) / Math.max(1, numSeries)));
        const actualGroupW = barW * numSeries + Math.max(0, numSeries - 1) * 3;
        data.series.forEach((s, si) => {
          const color = resolveSeriesColor(s.color, si, palette);
          const vals = toNumericValues(s.data);
          for (let i = 0; i < categories.length; i++) {
            const val = vals[i];
            if (typeof val !== 'number') continue;
            const x = plotLeft + stepX * (i + 0.5) - actualGroupW / 2 + si * (barW + 3);
            const y = toY(val);
            const rectY = Math.min(zeroY, y);
            const rectH = Math.max(1, Math.abs(zeroY - y));
            parts.push(`<rect x="${x.toFixed(1)}" y="${rectY.toFixed(1)}" width="${barW.toFixed(1)}" height="${rectH.toFixed(1)}" rx="2" fill="${color}"/>`);
          }
        });
      }
    } else {
      // Line chart
      data.series.forEach((s, si) => {
        const color = resolveSeriesColor(s.color, si, palette);
        const vals = toNumericValues(s.data);
        const segments: Array<Array<{ x: number; y: number }>> = [];
        let currentSeg: Array<{ x: number; y: number }> = [];
        for (let i = 0; i < categories.length; i++) {
          const val = vals[i];
          if (typeof val === 'number') {
            currentSeg.push({ x: plotLeft + stepX * (i + 0.5), y: toY(val) });
          } else if (currentSeg.length > 0) {
            segments.push(currentSeg);
            currentSeg = [];
          }
        }
        if (currentSeg.length > 0) segments.push(currentSeg);

        for (const seg of segments) {
          if (seg.length >= 2) {
            const d = seg.map((p, idx) => `${idx === 0 ? 'M' : 'L'}${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(' ');
            if (spec.options?.fill) {
              const areaD = `${d} L${seg[seg.length - 1]!.x.toFixed(1)},${(plotTop + plotHeight).toFixed(1)} L${seg[0]!.x.toFixed(1)},${(plotTop + plotHeight).toFixed(1)} Z`;
              parts.push(`<path d="${areaD}" fill="${color}" fill-opacity="0.16"/>`);
            }
            parts.push(`<path d="${d}" fill="none" stroke="${color}" stroke-width="2.2" stroke-linejoin="round" stroke-linecap="round"/>`);
          }
          for (const pt of seg) {
            parts.push(`<circle cx="${pt.x.toFixed(1)}" cy="${pt.y.toFixed(1)}" r="3.5" fill="${color}" stroke="${palette.background}" stroke-width="1.5"/>`);
          }
        }
      });
    }
  } else if (spec.type === 'pie' || spec.type === 'doughnut') {
    const vals = data.series[0] ? toNumericValues(data.series[0].data) : [];
    const positive = vals.map((v) => (typeof v === 'number' && v > 0 ? v : 0));
    const total = positive.reduce((a, b) => a + b, 0);
    const cx = plotLeft + plotWidth / 2;
    const cy = plotTop + plotHeight / 2;
    const outerR = Math.max(24, Math.min(plotWidth, plotHeight) * 0.42);
    const innerR = spec.type === 'doughnut' ? outerR * 0.56 : 0;

    if (total <= 0) {
      parts.push(`<text class="muted" x="${cx}" y="${cy}" text-anchor="middle">暂无有效正数值数据</text>`);
    } else {
      let angle = -Math.PI / 2;
      positive.forEach((val, idx) => {
        if (val <= 0) return;
        const sweep = (val / total) * Math.PI * 2;
        const nextAngle = angle + sweep;
        const color = palette.series[idx % palette.series.length]!;
        if (sweep >= Math.PI * 1.9999) {
          parts.push(`<circle cx="${cx.toFixed(1)}" cy="${cy.toFixed(1)}" r="${outerR.toFixed(1)}" fill="${color}"/>`);
          if (innerR > 0) {
            parts.push(`<circle cx="${cx.toFixed(1)}" cy="${cy.toFixed(1)}" r="${innerR.toFixed(1)}" fill="${palette.background}"/>`);
          }
        } else {
          const x1 = cx + outerR * Math.cos(angle);
          const y1 = cy + outerR * Math.sin(angle);
          const x2 = cx + outerR * Math.cos(nextAngle);
          const y2 = cy + outerR * Math.sin(nextAngle);
          const largeArc = sweep > Math.PI ? 1 : 0;
          if (innerR > 0) {
            const ix1 = cx + innerR * Math.cos(nextAngle);
            const iy1 = cy + innerR * Math.sin(nextAngle);
            const ix2 = cx + innerR * Math.cos(angle);
            const iy2 = cy + innerR * Math.sin(angle);
            const d = `M${x1.toFixed(1)},${y1.toFixed(1)} A${outerR.toFixed(1)},${outerR.toFixed(1)} 0 ${largeArc},1 ${x2.toFixed(1)},${y2.toFixed(1)} L${ix1.toFixed(1)},${iy1.toFixed(1)} A${innerR.toFixed(1)},${innerR.toFixed(1)} 0 ${largeArc},0 ${ix2.toFixed(1)},${iy2.toFixed(1)} Z`;
            parts.push(`<path d="${d}" fill="${color}" stroke="${palette.background}" stroke-width="1.5"/>`);
          } else {
            const d = `M${cx.toFixed(1)},${cy.toFixed(1)} L${x1.toFixed(1)},${y1.toFixed(1)} A${outerR.toFixed(1)},${outerR.toFixed(1)} 0 ${largeArc},1 ${x2.toFixed(1)},${y2.toFixed(1)} Z`;
            parts.push(`<path d="${d}" fill="${color}" stroke="${palette.background}" stroke-width="1.5"/>`);
          }
        }
        angle = nextAngle;
      });
    }
  } else if (spec.type === 'scatter') {
    const allPts: ChartPoint[] = [];
    for (const s of data.series) {
      if (isPointSeries(s.data)) {
        allPts.push(...s.data);
      } else {
        s.data.forEach((v, idx) => {
          if (typeof v === 'number') allPts.push({ x: idx + 1, y: v });
        });
      }
    }
    const xAxis = computeNiceAxis(
      allPts.length ? Math.min(...allPts.map((p) => p.x)) : 0,
      allPts.length ? Math.max(...allPts.map((p) => p.x)) : 10,
      beginAtZero,
    );
    const yAxis = computeNiceAxis(
      allPts.length ? Math.min(...allPts.map((p) => p.y)) : 0,
      allPts.length ? Math.max(...allPts.map((p) => p.y)) : 10,
      beginAtZero,
    );
    const xSpan = xAxis.max - xAxis.min || 1;
    const ySpan = yAxis.max - yAxis.min || 1;
    const toX = (v: number) => plotLeft + ((v - xAxis.min) / xSpan) * plotWidth;
    const toY = (v: number) => plotTop + plotHeight - ((v - yAxis.min) / ySpan) * plotHeight;

    for (const tick of yAxis.ticks) {
      const y = toY(tick);
      parts.push(`<line x1="${plotLeft}" y1="${y.toFixed(1)}" x2="${plotLeft + plotWidth}" y2="${y.toFixed(1)}" stroke="${palette.grid}" stroke-width="1"/>`);
      parts.push(`<text class="muted" x="${plotLeft - 8}" y="${(y + 4).toFixed(1)}" text-anchor="end">${escapeXml(formatTickValue(tick))}</text>`);
    }
    for (const tick of xAxis.ticks) {
      const x = toX(tick);
      parts.push(`<line x1="${x.toFixed(1)}" y1="${plotTop}" x2="${x.toFixed(1)}" y2="${plotTop + plotHeight}" stroke="${palette.grid}" stroke-width="1"/>`);
      parts.push(`<text class="muted" x="${x.toFixed(1)}" y="${(plotTop + plotHeight + 16).toFixed(1)}" text-anchor="middle">${escapeXml(formatTickValue(tick))}</text>`);
    }

    data.series.forEach((s, si) => {
      const color = resolveSeriesColor(s.color, si, palette);
      const pts: ChartPoint[] = isPointSeries(s.data)
        ? s.data
        : s.data.flatMap((v, idx) => (typeof v === 'number' ? [{ x: idx + 1, y: v }] : []));
      for (const pt of pts) {
        parts.push(`<circle cx="${toX(pt.x).toFixed(1)}" cy="${toY(pt.y).toFixed(1)}" r="4.5" fill="${color}" fill-opacity="0.85" stroke="${palette.background}" stroke-width="1.2"/>`);
      }
    });
  } else if (spec.type === 'radar') {
    const categories = data.labels.length >= 3 ? data.labels : [...data.labels, '项1', '项2', '项3'].slice(0, 3);
    const n = categories.length;
    const cx = plotLeft + plotWidth / 2;
    const cy = plotTop + plotHeight / 2;
    const radius = Math.max(24, Math.min(plotWidth, plotHeight) * 0.38);
    const allVals = data.series.flatMap((s) => toNumericValues(s.data).filter((v): v is number => typeof v === 'number'));
    const maxVal = Math.max(1, ...allVals);

    // Concentric rings
    for (let ring = 1; ring <= 4; ring++) {
      const r = (radius * ring) / 4;
      const pts = Array.from({ length: n }, (_, i) => {
        const a = -Math.PI / 2 + (i * Math.PI * 2) / n;
        return `${(cx + r * Math.cos(a)).toFixed(1)},${(cy + r * Math.sin(a)).toFixed(1)}`;
      }).join(' ');
      parts.push(`<polygon points="${pts}" fill="none" stroke="${palette.grid}" stroke-width="1"/>`);
    }
    // Axes + labels
    for (let i = 0; i < n; i++) {
      const a = -Math.PI / 2 + (i * Math.PI * 2) / n;
      const x = cx + radius * Math.cos(a);
      const y = cy + radius * Math.sin(a);
      parts.push(`<line x1="${cx.toFixed(1)}" y1="${cy.toFixed(1)}" x2="${x.toFixed(1)}" y2="${y.toFixed(1)}" stroke="${palette.grid}" stroke-width="1"/>`);
      const lx = cx + (radius + 16) * Math.cos(a);
      const ly = cy + (radius + 16) * Math.sin(a) + 4;
      parts.push(`<text class="muted" x="${lx.toFixed(1)}" y="${ly.toFixed(1)}" text-anchor="middle">${escapeXml(categories[i]!)}</text>`);
    }
    // Data polygons
    data.series.forEach((s, si) => {
      const color = resolveSeriesColor(s.color, si, palette);
      const vals = toNumericValues(s.data);
      const pts = Array.from({ length: n }, (_, i) => {
        const val = Math.max(0, vals[i] ?? 0);
        const r = (val / maxVal) * radius;
        const a = -Math.PI / 2 + (i * Math.PI * 2) / n;
        return `${(cx + r * Math.cos(a)).toFixed(1)},${(cy + r * Math.sin(a)).toFixed(1)}`;
      }).join(' ');
      parts.push(`<polygon points="${pts}" fill="${color}" fill-opacity="0.2" stroke="${color}" stroke-width="2"/>`);
    });
  }

  // Legend
  if (showLegend && legendItems.length > 0) {
    if (legendPos === 'bottom' || legendPos === 'top') {
      const y = legendPos === 'bottom' ? height - 16 : padTop + 8;
      const itemW = Math.min(110, Math.max(60, (width - 40) / legendItems.length));
      const startX = (width - itemW * legendItems.length) / 2;
      legendItems.forEach((item, idx) => {
        const x = startX + idx * itemW;
        const text = item.label.length > 8 ? `${item.label.slice(0, 7)}…` : item.label;
        parts.push(`<rect x="${x.toFixed(1)}" y="${(y - 9).toFixed(1)}" width="10" height="10" rx="2" fill="${item.color}"/>`);
        parts.push(`<text class="legend" x="${(x + 14).toFixed(1)}" y="${y.toFixed(1)}">${escapeXml(text)}</text>`);
      });
    } else {
      const x = legendPos === 'right' ? width - 114 : 16;
      legendItems.slice(0, 10).forEach((item, idx) => {
        const y = plotTop + 14 + idx * 20;
        const text = item.label.length > 9 ? `${item.label.slice(0, 8)}…` : item.label;
        parts.push(`<rect x="${x}" y="${y - 9}" width="10" height="10" rx="2" fill="${item.color}"/>`);
        parts.push(`<text class="legend" x="${x + 14}" y="${y}">${escapeXml(text)}</text>`);
      });
    }
  }

  parts.push('</svg>');
  return parts.join('');
}

// ---- Headless PNG encoder (OffscreenCanvas primary + pure-JS RGBA deflate fallback) ----

function parseHexRgba(hex: string): [number, number, number, number] {
  const clean = hex.replace('#', '');
  if (clean.length === 3) {
    return [
      parseInt(clean[0]! + clean[0]!, 16),
      parseInt(clean[1]! + clean[1]!, 16),
      parseInt(clean[2]! + clean[2]!, 16),
      255,
    ];
  }
  if (clean.length >= 6) {
    return [
      parseInt(clean.slice(0, 2), 16),
      parseInt(clean.slice(2, 4), 16),
      parseInt(clean.slice(4, 6), 16),
      clean.length === 8 ? parseInt(clean.slice(6, 8), 16) : 255,
    ];
  }
  return [37, 99, 235, 255];
}

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(bytes: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) {
    c = CRC_TABLE[(c ^ bytes[i]!) & 0xff]! ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type: string, data: Uint8Array): Uint8Array {
  const out = new Uint8Array(12 + data.length);
  const view = new DataView(out.buffer);
  view.setUint32(0, data.length, false);
  for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
  out.set(data, 8);
  const crc = crc32(out.subarray(4, 8 + data.length));
  view.setUint32(8 + data.length, crc, false);
  return out;
}

async function compressZlib(raw: Uint8Array): Promise<Uint8Array> {
  if (typeof CompressionStream !== 'undefined' && typeof ReadableStream !== 'undefined') {
    try {
      const input = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(raw);
          controller.close();
        },
      });
      const reader = input.pipeThrough(new CompressionStream('deflate') as never).getReader();
      const chunks: Uint8Array[] = [];
      let total = 0;
      for (;;) {
        const { done, value } = (await reader.read()) as { done: boolean; value?: Uint8Array };
        if (done) break;
        if (value) {
          chunks.push(value);
          total += value.length;
        }
      }
      const out = new Uint8Array(total);
      let offset = 0;
      for (const chunk of chunks) {
        out.set(chunk, offset);
        offset += chunk.length;
      }
      return out;
    } catch {
      // Fall through to pure-JS stored-block zlib encoder
    }
  }
  // Uncompressed zlib stored blocks fallback
  const maxBlock = 65535;
  const blocks = Math.max(1, Math.ceil(raw.length / maxBlock));
  const out = new Uint8Array(2 + raw.length + blocks * 5 + 4);
  out[0] = 0x78;
  out[1] = 0x01;
  let pos = 2;
  for (let off = 0; off < raw.length || off === 0; off += maxBlock) {
    const end = Math.min(raw.length, off + maxBlock);
    const len = end - off;
    out[pos++] = end >= raw.length ? 1 : 0;
    out[pos++] = len & 0xff;
    out[pos++] = (len >>> 8) & 0xff;
    const nlen = ~len & 0xffff;
    out[pos++] = nlen & 0xff;
    out[pos++] = (nlen >>> 8) & 0xff;
    out.set(raw.subarray(off, end), pos);
    pos += len;
    if (end >= raw.length) break;
  }
  let s1 = 1;
  let s2 = 0;
  for (let i = 0; i < raw.length; i++) {
    s1 = (s1 + raw[i]!) % 65521;
    s2 = (s2 + s1) % 65521;
  }
  const adler = ((s2 << 16) | s1) >>> 0;
  const view = new DataView(out.buffer);
  view.setUint32(pos, adler, false);
  return out;
}

async function encodeRgbaToPng(width: number, height: number, rgba: Uint8Array): Promise<Uint8Array> {
  const raw = new Uint8Array(height * (1 + width * 4));
  for (let y = 0; y < height; y++) {
    const rowStart = y * (1 + width * 4);
    raw[rowStart] = 0;
    raw.set(rgba.subarray(y * width * 4, (y + 1) * width * 4), rowStart + 1);
  }
  const idatData = await compressZlib(raw);
  const ihdr = new Uint8Array(13);
  const ihdrView = new DataView(ihdr.buffer);
  ihdrView.setUint32(0, width, false);
  ihdrView.setUint32(4, height, false);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const sig = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const c1 = pngChunk('IHDR', ihdr);
  const c2 = pngChunk('IDAT', idatData);
  const c3 = pngChunk('IEND', new Uint8Array(0));
  const out = new Uint8Array(sig.length + c1.length + c2.length + c3.length);
  out.set(sig, 0);
  out.set(c1, sig.length);
  out.set(c2, sig.length + c1.length);
  out.set(c3, sig.length + c1.length + c2.length);
  return out;
}

function rasterizeChartRgba(
  spec: ChartSpec,
  data: ResolvedChartData,
  width: number,
  height: number,
  palette: ChartRenderPalette,
): Uint8Array {
  const rgba = new Uint8Array(width * height * 4);
  const bg = parseHexRgba(palette.background);
  for (let i = 0; i < width * height; i++) {
    rgba[i * 4] = bg[0];
    rgba[i * 4 + 1] = bg[1];
    rgba[i * 4 + 2] = bg[2];
    rgba[i * 4 + 3] = 255;
  }

  const setPx = (x: number, y: number, c: [number, number, number, number]) => {
    const ix = Math.round(x);
    const iy = Math.round(y);
    if (ix < 0 || ix >= width || iy < 0 || iy >= height) return;
    const off = (iy * width + ix) * 4;
    rgba[off] = c[0];
    rgba[off + 1] = c[1];
    rgba[off + 2] = c[2];
    rgba[off + 3] = 255;
  };

  const fillRect = (x: number, y: number, w: number, h: number, c: [number, number, number, number]) => {
    const x0 = Math.max(0, Math.floor(x));
    const y0 = Math.max(0, Math.floor(y));
    const x1 = Math.min(width, Math.ceil(x + w));
    const y1 = Math.min(height, Math.ceil(y + h));
    for (let py = y0; py < y1; py++) {
      for (let px = x0; px < x1; px++) {
        const off = (py * width + px) * 4;
        rgba[off] = c[0];
        rgba[off + 1] = c[1];
        rgba[off + 2] = c[2];
        rgba[off + 3] = 255;
      }
    }
  };

  const drawLine = (x0: number, y0: number, x1: number, y1: number, c: [number, number, number, number], thick = 2) => {
    const steps = Math.max(1, Math.ceil(Math.hypot(x1 - x0, y1 - y0)));
    for (let i = 0; i <= steps; i++) {
      const x = x0 + ((x1 - x0) * i) / steps;
      const y = y0 + ((y1 - y0) * i) / steps;
      for (let dy = -Math.floor(thick / 2); dy <= Math.floor(thick / 2); dy++) {
        for (let dx = -Math.floor(thick / 2); dx <= Math.floor(thick / 2); dx++) {
          setPx(x + dx, y + dy, c);
        }
      }
    }
  };

  const fillCircle = (cx: number, cy: number, r: number, c: [number, number, number, number]) => {
    const r2 = r * r;
    for (let dy = -Math.ceil(r); dy <= Math.ceil(r); dy++) {
      for (let dx = -Math.ceil(r); dx <= Math.ceil(r); dx++) {
        if (dx * dx + dy * dy <= r2) setPx(cx + dx, cy + dy, c);
      }
    }
  };

  const pad = 28;
  const plotW = width - pad * 2;
  const plotH = height - pad * 2;
  const gridColor = parseHexRgba(palette.grid);
  const borderColor = parseHexRgba(palette.border);

  if (spec.type === 'pie' || spec.type === 'doughnut') {
    const vals = data.series[0] ? toNumericValues(data.series[0].data).map((v) => (typeof v === 'number' && v > 0 ? v : 0)) : [];
    const total = vals.reduce((a, b) => a + b, 0);
    if (total > 0) {
      const cx = width / 2;
      const cy = height / 2;
      const outerR = Math.min(plotW, plotH) * 0.44;
      const innerR = spec.type === 'doughnut' ? outerR * 0.56 : 0;
      const cumAngles: Array<{ start: number; end: number; color: [number, number, number, number] }> = [];
      let a = -Math.PI / 2;
      vals.forEach((v, idx) => {
        if (v <= 0) return;
        const sweep = (v / total) * Math.PI * 2;
        cumAngles.push({ start: a, end: a + sweep, color: parseHexRgba(palette.series[idx % palette.series.length]!) });
        a += sweep;
      });
      for (let py = Math.floor(cy - outerR); py <= Math.ceil(cy + outerR); py++) {
        for (let px = Math.floor(cx - outerR); px <= Math.ceil(cx + outerR); px++) {
          const dist = Math.hypot(px - cx, py - cy);
          if (dist > outerR || dist < innerR) continue;
          let ang = Math.atan2(py - cy, px - cx);
          if (ang < -Math.PI / 2) ang += Math.PI * 2;
          const slice = cumAngles.find((s) => ang >= s.start && ang <= s.end);
          if (slice) setPx(px, py, slice.color);
        }
      }
    }
    return rgba;
  }

  // Grid & axes for Cartesian/radar
  for (let i = 0; i <= 4; i++) {
    const y = pad + (plotH * i) / 4;
    fillRect(pad, y, plotW, 1, i === 4 ? borderColor : gridColor);
  }

  const categories = data.labels.length > 0 ? data.labels : [''];
  const allVals = data.series.flatMap((s) => toNumericValues(s.data).filter((v): v is number => typeof v === 'number'));
  const axis = computeNiceAxis(allVals.length ? Math.min(...allVals) : 0, allVals.length ? Math.max(...allVals) : 10, true);
  const span = axis.max - axis.min || 1;
  const toY = (v: number) => pad + plotH - ((v - axis.min) / span) * plotH;
  const stepX = plotW / Math.max(1, categories.length);

  if (spec.type === 'bar') {
    const zeroY = toY(0);
    const numS = Math.max(1, data.series.length);
    const barW = Math.max(4, Math.min(32, (stepX * 0.7) / numS));
    data.series.forEach((s, si) => {
      const color = parseHexRgba(resolveSeriesColor(s.color, si, palette));
      toNumericValues(s.data).forEach((val, idx) => {
        if (typeof val !== 'number') return;
        const x = pad + stepX * (idx + 0.5) - (barW * numS) / 2 + si * barW;
        const y = toY(val);
        fillRect(x, Math.min(zeroY, y), Math.max(2, barW - 2), Math.max(1, Math.abs(zeroY - y)), color);
      });
    });
  } else {
    data.series.forEach((s, si) => {
      const color = parseHexRgba(resolveSeriesColor(s.color, si, palette));
      const vals = toNumericValues(s.data);
      let prev: { x: number; y: number } | null = null;
      vals.forEach((val, idx) => {
        if (typeof val !== 'number') {
          prev = null;
          return;
        }
        const pt = { x: pad + stepX * (idx + 0.5), y: toY(val) };
        if (prev && spec.type !== 'scatter') drawLine(prev.x, prev.y, pt.x, pt.y, color, 2);
        fillCircle(pt.x, pt.y, 4, color);
        prev = pt;
      });
    });
  }
  return rgba;
}

export async function renderChartPngBase64(
  spec: ChartSpec,
  data: ResolvedChartData,
  opts: RenderOptions = {},
): Promise<string> {
  const { width, height } = clampSize(opts.width, opts.height ?? spec.options?.height);
  const palette = resolvePalette(opts.theme, opts.palette);

  // Prefer OffscreenCanvas in browser Web Worker when available for crisp text + shapes
  if (typeof OffscreenCanvas !== 'undefined') {
    try {
      const canvas = new OffscreenCanvas(width, height);
      const ctx = canvas.getContext('2d');
      if (ctx) {
        ctx.fillStyle = palette.background;
        ctx.fillRect(0, 0, width, height);
        const rgba = rasterizeChartRgba(spec, data, width, height, palette);
        const imgData = ctx.createImageData(width, height);
        imgData.data.set(rgba);
        ctx.putImageData(imgData, 0, 0);
        if (spec.title) {
          ctx.fillStyle = palette.text;
          ctx.font = `600 14px ${palette.fontFamily}`;
          ctx.textAlign = 'center';
          ctx.fillText(spec.title, width / 2, 20);
        }
        const blob = await canvas.convertToBlob({ type: 'image/png' });
        const bytes = new Uint8Array(await blob.arrayBuffer());
        return toBase64Bytes(bytes);
      }
    } catch {
      // Fallback to pure-JS PNG encoder
    }
  }

  const rgba = rasterizeChartRgba(spec, data, width, height, palette);
  const pngBytes = await encodeRgbaToPng(width, height, rgba);
  return toBase64Bytes(pngBytes);
}

export async function renderChartArtifact(request: RenderChartRequest): Promise<RenderChartResponse> {
  const warnings: string[] = [];

  let parsed = request.yaml
    ? parseChartYaml(request.yaml)
    : validateChartSpecObject(request.spec);

  // Allow caller to supply external data alongside a spec that omits inline series/labels
  if (!parsed.ok && request.data && request.spec && typeof request.spec === 'object' && !Array.isArray(request.spec)) {
    parsed = validateChartSpecObject({
      ...(request.spec as Record<string, unknown>),
      ...(request.data.labels ? { labels: request.data.labels } : {}),
      ...(request.data.series ? { series: request.data.series } : {}),
    });
  }

  if (!parsed.ok) {
    const first = parsed.errors[0]!;
    throw new Error(`第 ${first.line} 行：${first.message}`);
  }
  warnings.push(...parsed.warnings);

  const spec = parsed.spec;
  const resolvedData: ResolvedChartData = {
    labels: request.data?.labels ?? spec.labels ?? [],
    series: request.data?.series ?? spec.series ?? [],
    ...(request.data?.unit ? { unit: request.data.unit } : {}),
  };

  if (resolvedData.series.length === 0) {
    throw new Error('缺少可渲染的系列数据（请提供 spec.series 或 data.series）');
  }

  const format: RenderOutputFormat = request.format === 'png' ? 'png' : 'svg';
  const theme: RenderThemeMode = request.theme === 'dark' ? 'dark' : 'light';
  const { width, height } = clampSize(request.width, request.height ?? spec.options?.height);

  if (format === 'svg') {
    const svg = renderChartSvg(spec, resolvedData, { width, height, theme });
    const base64 = utf8ToBase64(svg);
    return {
      format: 'svg',
      mimeType: 'image/svg+xml',
      width,
      height,
      svg,
      base64,
      dataUrl: `data:image/svg+xml;base64,${base64}`,
      warnings,
    };
  }

  let targetW = width;
  let targetH = height;
  let base64 = await renderChartPngBase64(spec, resolvedData, { width: targetW, height: targetH, theme });
  const maxBytes = request.maxBytes ?? 48_000;
  if (base64.length > maxBytes) {
    // Downscale once to stay well within sandbox RPC payload bounds
    targetW = Math.max(240, Math.round(targetW * 0.6));
    targetH = Math.max(160, Math.round(targetH * 0.6));
    base64 = await renderChartPngBase64(spec, resolvedData, { width: targetW, height: targetH, theme });
    warnings.push(`PNG 输出已自动缩放至 ${targetW}×${targetH} 以满足沙箱传输上限。`);
  }

  return {
    format: 'png',
    mimeType: 'image/png',
    width: targetW,
    height: targetH,
    base64,
    dataUrl: `data:image/png;base64,${base64}`,
    warnings,
  };
}
