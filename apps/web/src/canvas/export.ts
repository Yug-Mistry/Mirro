import { jsPDF } from 'jspdf';
import type { BoardObject } from '@mirro/shared';
import { renderBoard } from './renderer';
import { SpatialIndex } from './spatialIndex';
import { TextWrapCache } from './textCache';
import { getConnectorEndpoints } from './types';

const MAX_EXPORT_DIM = 4096;

function computeBounds(objects: BoardObject[]) {
  if (objects.length === 0) return { minX: 0, minY: 0, maxX: 800, maxY: 600 };
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const o of objects) {
    minX = Math.min(minX, o.x);
    minY = Math.min(minY, o.y);
    maxX = Math.max(maxX, o.x + o.w);
    maxY = Math.max(maxY, o.y + o.h);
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
  const bounds = computeBounds(objects);
  const worldW = Math.max(100, bounds.maxX - bounds.minX);
  const worldH = Math.max(100, bounds.maxY - bounds.minY);
  const scale = Math.min(2, MAX_EXPORT_DIM / worldW, MAX_EXPORT_DIM / worldH);

  const width = Math.max(1, Math.round(worldW * scale));
  const height = Math.max(1, Math.round(worldH * scale));

  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d')!;

  const byId = new Map(objects.map((o) => [o.id, o]));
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
  const bounds = computeBounds(objects);
  const width = Math.max(100, bounds.maxX - bounds.minX);
  const height = Math.max(100, bounds.maxY - bounds.minY);
  const byId = new Map(objects.map((o) => [o.id, o]));

  const parts: string[] = [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${bounds.minX} ${bounds.minY} ${width} ${height}" width="${width}" height="${height}">`,
    `<rect x="${bounds.minX}" y="${bounds.minY}" width="${width}" height="${height}" fill="#f8fafc"/>`,
  ];

  for (const obj of objects) {
    if (obj.type === 'frame') {
      parts.push(
        `<rect x="${obj.x}" y="${obj.y}" width="${obj.w}" height="${obj.h}" rx="12" fill="${escapeXml(obj.color ?? '#f1f5f9')}" stroke="#94a3b8" stroke-width="1.5"/>`,
        `<text x="${obj.x + 12}" y="${obj.y + 22}" font-family="Inter, sans-serif" font-size="14" font-weight="600" fill="#334155">${escapeXml(obj.text)}</text>`,
      );
    } else if (obj.type === 'sticky' || obj.type === 'rect') {
      parts.push(
        `<rect x="${obj.x}" y="${obj.y}" width="${obj.w}" height="${obj.h}" rx="8" fill="${escapeXml(obj.color ?? '#FEF08A')}" stroke="#334155" stroke-width="1"/>`,
        `<text x="${obj.x + 12}" y="${obj.y + 26}" font-family="Inter, sans-serif" font-size="14" fill="#0f172a">${escapeXml(obj.text)}</text>`,
      );
    } else if (obj.type === 'ellipse') {
      parts.push(
        `<ellipse cx="${obj.x + obj.w / 2}" cy="${obj.y + obj.h / 2}" rx="${obj.w / 2}" ry="${obj.h / 2}" fill="${escapeXml(obj.color ?? '#DBEAFE')}" stroke="#2563eb" stroke-width="1.5"/>`,
        `<text x="${obj.x + obj.w / 2}" y="${obj.y + obj.h / 2}" text-anchor="middle" dominant-baseline="middle" font-family="Inter, sans-serif" font-size="13" fill="#1e3a8a">${escapeXml(obj.text)}</text>`,
      );
    } else if (obj.type === 'text') {
      parts.push(
        `<text x="${obj.x}" y="${obj.y + 18}" font-family="Inter, sans-serif" font-size="18" font-weight="600" fill="#0f172a">${escapeXml(obj.text)}</text>`,
      );
    } else if (obj.type === 'connector') {
      const { x1, y1, x2, y2 } = getConnectorEndpoints(obj, byId);
      parts.push(
        `<line x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}" stroke="${escapeXml(obj.color ?? '#475569')}" stroke-width="2"/>`,
      );
    }
  }

  parts.push('</svg>');
  downloadBlob(new Blob([parts.join('\n')], { type: 'image/svg+xml;charset=utf-8' }), filename);
}
