import { jsPDF } from 'jspdf';
import { LAYER_RANK, type BoardObject } from '@mirro/shared';
import { renderBoard } from './renderer';
import { SpatialIndex } from './spatialIndex';
import { TextWrapCache } from './textCache';
import { getConnectorEndpoints } from './types';

const MAX_EXPORT_DIM = 4096;

function computeBounds(objects: BoardObject[], byId: Map<string, BoardObject>) {
  if (objects.length === 0) return { minX: 0, minY: 0, maxX: 800, maxY: 600 };
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const o of objects) {
    if (o.type === 'connector') {
      const { x1, y1, x2, y2 } = getConnectorEndpoints(o, byId);
      minX = Math.min(minX, x1, x2);
      minY = Math.min(minY, y1, y2);
      maxX = Math.max(maxX, x1, x2);
      maxY = Math.max(maxY, y1, y2);
      continue;
    }

    if (o.rotation) {
      const cx = o.x + o.w / 2;
      const cy = o.y + o.h / 2;
      const rad = (o.rotation * Math.PI) / 180;
      const cos = Math.cos(rad);
      const sin = Math.sin(rad);
      for (const [px, py] of [
        [o.x, o.y],
        [o.x + o.w, o.y],
        [o.x + o.w, o.y + o.h],
        [o.x, o.y + o.h],
      ]) {
        const dx = px! - cx;
        const dy = py! - cy;
        const rx = cx + dx * cos - dy * sin;
        const ry = cy + dx * sin + dy * cos;
        minX = Math.min(minX, rx);
        minY = Math.min(minY, ry);
        maxX = Math.max(maxX, rx);
        maxY = Math.max(maxY, ry);
      }
      continue;
    }

    const x1 = Math.min(o.x, o.x + o.w);
    const y1 = Math.min(o.y, o.y + o.h);
    const x2 = Math.max(o.x, o.x + o.w);
    const y2 = Math.max(o.y, o.y + o.h);
    minX = Math.min(minX, x1);
    minY = Math.min(minY, y1);
    maxX = Math.max(maxX, x2);
    maxY = Math.max(maxY, y2);
  }
  const pad = 48;
  return { minX: minX - pad, minY: minY - pad, maxX: maxX + pad, maxY: maxY + pad };
}

function downloadBlob(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** Clamped offscreen PNG export (max 4096x4096 to avoid OOM on 2,000-object boards). */
function renderToOffscreenCanvas(objects: BoardObject[]): HTMLCanvasElement {
  const byId = new Map(objects.map((o) => [o.id, o]));
  const bounds = computeBounds(objects, byId);
  const worldW = Math.max(100, bounds.maxX - bounds.minX);
  const worldH = Math.max(100, bounds.maxY - bounds.minY);
  const scale = Math.min(2, MAX_EXPORT_DIM / worldW, MAX_EXPORT_DIM / worldH);

  const width = Math.max(1, Math.round(worldW * scale));
  const height = Math.max(1, Math.round(worldH * scale));

  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d')!;

  const index = new SpatialIndex();
  index.loadAll(objects);

  renderBoard({
    ctx,
    width,
    height,
    camera: { x: -bounds.minX * scale, y: -bounds.minY * scale, zoom: scale },
    objectsById: byId,
    spatialIndex: index,
    textCache: new TextWrapCache(),
    selectedIds: new Set(),
    marqueeRect: null,
    remoteAwareness: new Map(),
    localClientId: -1,
    editingId: null,
  });

  return canvas;
}

export function exportPng(objects: BoardObject[], filename = 'mirro-board.png'): void {
  const canvas = renderToOffscreenCanvas(objects);
  canvas.toBlob((blob) => {
    if (blob) downloadBlob(blob, filename);
  }, 'image/png');
}

export function exportPdf(objects: BoardObject[], filename = 'mirro-board.pdf'): void {
  const canvas = renderToOffscreenCanvas(objects);
  const dataUrl = canvas.toDataURL('image/png');
  const orientation = canvas.width >= canvas.height ? 'landscape' : 'portrait';
  const pdf = new jsPDF({
    orientation,
    unit: 'px',
    format: [canvas.width, canvas.height],
  });
  pdf.addImage(dataUrl, 'PNG', 0, 0, canvas.width, canvas.height);
  pdf.save(filename);
}

function escapeXml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

export function exportSvg(objects: BoardObject[], filename = 'mirro-board.svg'): void {
  const byId = new Map(objects.map((o) => [o.id, o]));
  // Compute accurate bounds including bound connector endpoints
  const sorted = [...objects].sort((a, b) => {
    const layerDiff = LAYER_RANK[a.type] - LAYER_RANK[b.type];
    if (layerDiff !== 0) return layerDiff;
    const zDiff = (a.zIndex ?? 0) - (b.zIndex ?? 0);
    if (zDiff !== 0) return zDiff;
    return a.id.localeCompare(b.id);
  });

  const bounds = computeBounds(sorted, byId);
  const width = Math.max(100, bounds.maxX - bounds.minX);
  const height = Math.max(100, bounds.maxY - bounds.minY);

  const parts: string[] = [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${bounds.minX} ${bounds.minY} ${width} ${height}" width="${width}" height="${height}">`,
    `<defs>`,
    `  <marker id="mirro-arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">`,
    `    <path d="M 0 0 L 10 5 L 0 10 z" fill="#475569"/>`,
    `  </marker>`,
    `</defs>`,
    `<rect x="${bounds.minX}" y="${bounds.minY}" width="${width}" height="${height}" fill="#f8fafc"/>`,
  ];

  for (const obj of sorted) {
    const rot = obj.type !== 'connector' && obj.rotation ? obj.rotation : 0;
    const cx = obj.x + obj.w / 2;
    const cy = obj.y + obj.h / 2;
    if (rot) parts.push(`<g transform="rotate(${rot} ${cx} ${cy})">`);

    if (obj.type === 'frame') {
      parts.push(
        `<rect x="${obj.x}" y="${obj.y}" width="${obj.w}" height="${obj.h}" rx="12" fill="${escapeXml(obj.color ?? '#f1f5f9')}" stroke="#94a3b8" stroke-width="1.5"/>`,
        `<text x="${obj.x + 12}" y="${obj.y + 22}" font-family="Inter, sans-serif" font-size="14" font-weight="600" fill="#334155">${escapeXml(obj.text)}</text>`,
      );
    } else if (obj.type === 'sticky' || obj.type === 'rect') {
      const fallbackFill = obj.type === 'sticky' ? '#FEF08A' : '#FFFFFF';
      parts.push(
        `<rect x="${obj.x}" y="${obj.y}" width="${obj.w}" height="${obj.h}" rx="8" fill="${escapeXml(obj.color ?? fallbackFill)}" stroke="#334155" stroke-width="1"/>`,
        `<text x="${obj.x + 12}" y="${obj.y + 26}" font-family="Inter, sans-serif" font-size="14" fill="#0f172a">${escapeXml(obj.text)}</text>`,
      );
    } else if (obj.type === 'ellipse') {
      parts.push(
        `<ellipse cx="${obj.x + obj.w / 2}" cy="${obj.y + obj.h / 2}" rx="${Math.abs(obj.w / 2)}" ry="${Math.abs(obj.h / 2)}" fill="${escapeXml(obj.color ?? '#DBEAFE')}" stroke="#2563eb" stroke-width="1.5"/>`,
        `<text x="${obj.x + obj.w / 2}" y="${obj.y + obj.h / 2}" text-anchor="middle" dominant-baseline="middle" font-family="Inter, sans-serif" font-size="13" fill="#1e3a8a">${escapeXml(obj.text)}</text>`,
      );
    } else if (obj.type === 'text') {
      parts.push(
        `<text x="${obj.x}" y="${obj.y + 18}" font-family="Inter, sans-serif" font-size="18" font-weight="600" fill="#0f172a">${escapeXml(obj.text)}</text>`,
      );
    } else if (obj.type === 'connector') {
      const { x1, y1, x2, y2 } = getConnectorEndpoints(obj, byId);
      parts.push(
        `<line x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}" stroke="${escapeXml(obj.color ?? '#475569')}" stroke-width="2" marker-end="url(#mirro-arrow)"/>`,
      );
    }

    if (rot) parts.push(`</g>`);
  }

  parts.push('</svg>');
  downloadBlob(new Blob([parts.join('\n')], { type: 'image/svg+xml;charset=utf-8' }), filename);
}
