import { LAYER_RANK, type BoardObject } from '@mirro/shared';
import type { AwarenessUserState } from '../collab/yjsClient';
import type { SpatialIndex } from './spatialIndex';
import type { TextWrapCache } from './textCache';
import {
  getConnectorEndpoints,
  getHandlePositions,
  screenToWorld,
  type Camera,
  type Rect,
} from './types';

export interface RenderOptions {
  ctx: CanvasRenderingContext2D;
  width: number;
  height: number;
  camera: Camera;
  objectsById: Map<string, BoardObject>;
  spatialIndex: SpatialIndex;
  textCache: TextWrapCache;
  selectedIds: Set<string>;
  marqueeRect: Rect | null;
  connectorPreview?: { x1: number; y1: number; x2: number; y2: number } | null;
  placementPreview?: { type: BoardObject['type']; x: number; y: number; w: number; h: number } | null;
  remoteAwareness: Map<number, AwarenessUserState>;
  localClientId: number;
  editingId: string | null;
  theme?: 'light' | 'dark';
}

function drawOverflowBadge(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
): void {
  const bx = x + w - 22;
  const by = y + h - 18;
  drawRoundedRect(ctx, bx, by, 18, 14, 4);
  ctx.fillStyle = 'rgba(15, 23, 42, 0.72)';
  ctx.fill();
  ctx.font = '700 10px Inter, system-ui, sans-serif';
  ctx.fillStyle = '#ffffff';
  ctx.textBaseline = 'middle';
  ctx.textAlign = 'center';
  ctx.fillText('…', bx + 9, by + 6);
  ctx.textAlign = 'left';
}

function drawRoundedRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
): void {
  const radius = Math.max(0, Math.min(r, w / 2, h / 2));
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.arcTo(x + w, y, x + w, y + h, radius);
  ctx.arcTo(x + w, y + h, x, y + h, radius);
  ctx.arcTo(x, y + h, x, y, radius);
  ctx.arcTo(x, y, x + w, y, radius);
  ctx.closePath();
}

function drawDotGrid(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  camera: Camera,
  isDark: boolean,
): void {
  const spacing = camera.zoom < 0.4 ? 120 : 32;
  const step = spacing * camera.zoom;
  if (step < 10) return;

  const offsetX = ((camera.x % step) + step) % step;
  const offsetY = ((camera.y % step) + step) % step;

  ctx.fillStyle = isDark ? '#334155' : '#cbd5e1';
  const dotSize = camera.zoom < 0.6 ? 1 : 1.5;

  for (let x = offsetX; x < width; x += step) {
    for (let y = offsetY; y < height; y += step) {
      ctx.fillRect(x, y, dotSize, dotSize);
    }
  }
}

export function renderBoard(opts: RenderOptions): void {
  const {
    ctx,
    width,
    height,
    camera,
    objectsById,
    spatialIndex,
    textCache,
    selectedIds,
    marqueeRect,
    connectorPreview,
    placementPreview,
    remoteAwareness,
    localClientId,
    editingId,
    theme = 'light',
  } = opts;

  const isDark = theme === 'dark';

  ctx.clearRect(0, 0, width, height);
  ctx.fillStyle = isDark ? '#0f172a' : '#f8fafc';
  ctx.fillRect(0, 0, width, height);

  drawDotGrid(ctx, width, height, camera, isDark);

  // Viewport culling via rbush
  const topLeft = screenToWorld(0, 0, camera);
  const bottomRight = screenToWorld(width, height, camera);
  const visibleIds = new Set(
    spatialIndex.queryRect({
      x: topLeft.x,
      y: topLeft.y,
      w: bottomRight.x - topLeft.x,
      h: bottomRight.y - topLeft.y,
    }),
  );

  // Ensure bound connectors are included even if their stored x/y/w/h lags behind endpoints
  objectsById.forEach((obj) => {
    if (obj.type === 'connector' && (obj.fromId || obj.toId)) {
      visibleIds.add(obj.id);
    }
  });

  const visibleObjects: BoardObject[] = [];
  for (const id of visibleIds) {
    const obj = objectsById.get(id);
    if (obj) visibleObjects.push(obj);
  }

  visibleObjects.sort((a, b) => {
    const layerDiff = LAYER_RANK[a.type] - LAYER_RANK[b.type];
    if (layerDiff !== 0) return layerDiff;
    const zDiff = (a.zIndex ?? 0) - (b.zIndex ?? 0);
    if (zDiff !== 0) return zDiff;
    return a.id.localeCompare(b.id);
  });

  const lowDetail = camera.zoom < 0.35;

  ctx.save();
  ctx.translate(camera.x, camera.y);
  ctx.scale(camera.zoom, camera.zoom);

  for (const obj of visibleObjects) {
    const isEditing = editingId === obj.id;
    const rotRad = obj.type !== 'connector' && obj.rotation ? (obj.rotation * Math.PI) / 180 : 0;
    const rotCx = obj.x + obj.w / 2;
    const rotCy = obj.y + obj.h / 2;

    if (rotRad !== 0) {
      ctx.save();
      ctx.translate(rotCx, rotCy);
      ctx.rotate(rotRad);
      ctx.translate(-rotCx, -rotCy);
    }

    switch (obj.type) {
      case 'frame': {
        drawRoundedRect(ctx, obj.x, obj.y, obj.w, obj.h, 12);
        const isDefaultFrame = !obj.color || obj.color.toUpperCase() === '#F1F5F9';
        ctx.fillStyle = isDark && isDefaultFrame
          ? 'rgba(30, 41, 59, 0.65)'
          : (obj.color ?? 'rgba(241, 245, 249, 0.72)');
        ctx.fill();
        ctx.lineWidth = 1.5 / Math.max(camera.zoom, 0.25);
        ctx.strokeStyle = isDark ? '#475569' : '#94a3b8';
        ctx.stroke();

        if (!lowDetail && !isEditing && obj.text) {
          ctx.font = '600 14px Inter, system-ui, sans-serif';
          ctx.fillStyle = isDark && isDefaultFrame ? '#cbd5e1' : '#334155';
          ctx.textBaseline = 'top';
          ctx.fillText(obj.text, obj.x + 12, obj.y + 10, obj.w - 24);
        }
        break;
      }

      case 'sticky': {
        // Flat crisp offset shadow (NO shadowBlur — preserves 60 FPS at 2,000 objects)
        if (!lowDetail) {
          ctx.fillStyle = 'rgba(15, 23, 42, 0.08)';
          drawRoundedRect(ctx, obj.x + 3, obj.y + 4, obj.w, obj.h, 8);
          ctx.fill();
        }
        drawRoundedRect(ctx, obj.x, obj.y, obj.w, obj.h, 8);
        ctx.fillStyle = obj.color ?? '#FEF08A';
        ctx.fill();
        ctx.lineWidth = 1;
        ctx.strokeStyle = 'rgba(15, 23, 42, 0.12)';
        ctx.stroke();

        if (!lowDetail && !isEditing && obj.text) {
          const fontSize = 14;
          ctx.font = `500 ${fontSize}px Inter, system-ui, sans-serif`;
          ctx.fillStyle = '#1e293b';
          ctx.textBaseline = 'top';
          const lines = textCache.getWrappedLines(ctx, obj.id, obj.text, obj.w - 24, fontSize);
          const lineH = fontSize * 1.4;
          let ty = obj.y + 12;
          let overflowed = false;
          for (const line of lines) {
            if (ty + lineH > obj.y + obj.h - 8) {
              overflowed = true;
              break;
            }
            ctx.fillText(line, obj.x + 12, ty);
            ty += lineH;
          }
          if (overflowed) {
            drawOverflowBadge(ctx, obj.x, obj.y, obj.w, obj.h);
          }
        }
        break;
      }

      case 'rect': {
        drawRoundedRect(ctx, obj.x, obj.y, obj.w, obj.h, 8);
        ctx.fillStyle = obj.color ?? '#FFFFFF';
        ctx.fill();
        ctx.lineWidth = 1.5;
        ctx.strokeStyle = '#334155';
        ctx.stroke();

        if (!lowDetail && !isEditing && obj.text) {
          const fontSize = 14;
          ctx.font = `500 ${fontSize}px Inter, system-ui, sans-serif`;
          ctx.fillStyle = '#0f172a';
          ctx.textBaseline = 'middle';
          ctx.textAlign = 'center';
          const lines = textCache.getWrappedLines(ctx, obj.id, obj.text, obj.w - 20, fontSize);
          const lineH = fontSize * 1.35;
          const maxLines = Math.max(1, Math.floor((obj.h - 12) / lineH));
          const visibleLines = lines.slice(0, maxLines);
          const totalH = visibleLines.length * lineH;
          let ty = obj.y + (obj.h - totalH) / 2 + lineH / 2;
          const cx = obj.x + obj.w / 2;
          for (const line of visibleLines) {
            ctx.fillText(line, cx, ty);
            ty += lineH;
          }
          ctx.textAlign = 'left';
          if (lines.length > maxLines) {
            drawOverflowBadge(ctx, obj.x, obj.y, obj.w, obj.h);
          }
        }
        break;
      }

      case 'ellipse': {
        ctx.beginPath();
        ctx.ellipse(
          obj.x + obj.w / 2,
          obj.y + obj.h / 2,
          Math.abs(obj.w / 2),
          Math.abs(obj.h / 2),
          0,
          0,
          Math.PI * 2,
        );
        ctx.fillStyle = obj.color ?? '#DBEAFE';
        ctx.fill();
        ctx.lineWidth = 1.5;
        ctx.strokeStyle = '#2563eb';
        ctx.stroke();

        if (!lowDetail && !isEditing && obj.text) {
          const fontSize = 13;
          ctx.font = `500 ${fontSize}px Inter, system-ui, sans-serif`;
          ctx.fillStyle = '#1e3a8a';
          ctx.textBaseline = 'middle';
          ctx.textAlign = 'center';
          const lines = textCache.getWrappedLines(ctx, obj.id, obj.text, obj.w * 0.72, fontSize);
          const lineH = fontSize * 1.3;
          const totalH = lines.length * lineH;
          let ty = obj.y + (obj.h - totalH) / 2 + lineH / 2;
          const cx = obj.x + obj.w / 2;
          for (const line of lines) {
            ctx.fillText(line, cx, ty);
            ty += lineH;
          }
          ctx.textAlign = 'left';
        }
        break;
      }

      case 'text': {
        if (!lowDetail && !isEditing) {
          const fontSize = 18;
          ctx.font = `600 ${fontSize}px Inter, system-ui, sans-serif`;
          ctx.fillStyle = isDark ? '#f1f5f9' : '#0f172a';
          ctx.textBaseline = 'top';
          const lines = textCache.getWrappedLines(
            ctx,
            obj.id,
            obj.text || 'Text',
            obj.w,
            fontSize,
          );
          let ty = obj.y + 4;
          for (const line of lines) {
            ctx.fillText(line, obj.x, ty);
            ty += fontSize * 1.35;
          }
        }
        break;
      }

      case 'connector': {
        const { x1, y1, x2, y2 } = getConnectorEndpoints(obj, objectsById);
        const connColor =
          obj.color && !(isDark && obj.color === '#475569')
            ? obj.color
            : isDark
              ? '#cbd5e1'
              : '#475569';
        ctx.beginPath();
        ctx.moveTo(x1, y1);
        ctx.lineTo(x2, y2);
        ctx.strokeStyle = connColor;
        ctx.lineWidth = 2;
        ctx.stroke();

        if (!lowDetail) {
          const angle = Math.atan2(y2 - y1, x2 - x1);
          const headLen = 10;
          ctx.beginPath();
          ctx.moveTo(x2, y2);
          ctx.lineTo(
            x2 - headLen * Math.cos(angle - Math.PI / 6),
            y2 - headLen * Math.sin(angle - Math.PI / 6),
          );
          ctx.lineTo(
            x2 - headLen * Math.cos(angle + Math.PI / 6),
            y2 - headLen * Math.sin(angle + Math.PI / 6),
          );
          ctx.closePath();
          ctx.fillStyle = connColor;
          ctx.fill();

          if (obj.text) {
            const mx = (x1 + x2) / 2;
            const my = (y1 + y2) / 2;
            ctx.font = '500 12px Inter, system-ui, sans-serif';
            const tw = ctx.measureText(obj.text).width;
            ctx.fillStyle = isDark ? '#1e293b' : '#ffffff';
            ctx.fillRect(mx - tw / 2 - 4, my - 9, tw + 8, 18);
            ctx.fillStyle = isDark ? '#e2e8f0' : '#334155';
            ctx.textBaseline = 'middle';
            ctx.fillText(obj.text, mx - tw / 2, my);
          }
        }
        break;
      }
    }

    // Selection highlight
    if (selectedIds.has(obj.id) && obj.type === 'connector') {
      const { x1, y1, x2, y2 } = getConnectorEndpoints(obj, objectsById);
      ctx.save();
      ctx.strokeStyle = '#2563eb';
      ctx.lineWidth = 3 / Math.max(camera.zoom, 0.25);
      ctx.beginPath();
      ctx.moveTo(x1, y1);
      ctx.lineTo(x2, y2);
      ctx.stroke();

      const r = 5 / Math.max(camera.zoom, 0.25);
      for (const [px, py] of [
        [x1, y1],
        [x2, y2],
      ]) {
        ctx.beginPath();
        ctx.arc(px!, py!, r, 0, Math.PI * 2);
        ctx.fillStyle = '#ffffff';
        ctx.fill();
        ctx.lineWidth = 2 / Math.max(camera.zoom, 0.25);
        ctx.strokeStyle = '#2563eb';
        ctx.stroke();
      }
      ctx.restore();
    } else if (selectedIds.has(obj.id) && obj.type !== 'connector') {
      ctx.save();
      ctx.strokeStyle = '#2563eb';
      ctx.lineWidth = 2 / Math.max(camera.zoom, 0.25);
      ctx.strokeRect(obj.x - 2, obj.y - 2, obj.w + 4, obj.h + 4);

      if (selectedIds.size === 1) {
        const handleSize = 8 / Math.max(camera.zoom, 0.25);
        for (const h of getHandlePositions(obj)) {
          ctx.fillStyle = '#ffffff';
          ctx.strokeStyle = '#2563eb';
          ctx.lineWidth = 1.5 / Math.max(camera.zoom, 0.25);
          ctx.fillRect(h.x - handleSize / 2, h.y - handleSize / 2, handleSize, handleSize);
          ctx.strokeRect(h.x - handleSize / 2, h.y - handleSize / 2, handleSize, handleSize);
        }

        // Rotation handle centered above the top edge
        const stemLen = 24 / Math.max(camera.zoom, 0.25);
        const rx = obj.x + obj.w / 2;
        const ry = obj.y - stemLen;
        ctx.beginPath();
        ctx.moveTo(rx, obj.y);
        ctx.lineTo(rx, ry);
        ctx.strokeStyle = '#2563eb';
        ctx.lineWidth = 1.5 / Math.max(camera.zoom, 0.25);
        ctx.stroke();

        ctx.beginPath();
        ctx.arc(rx, ry, 5 / Math.max(camera.zoom, 0.25), 0, Math.PI * 2);
        ctx.fillStyle = '#ffffff';
        ctx.fill();
        ctx.stroke();
      }
      ctx.restore();
    }

    if (rotRad !== 0) {
      ctx.restore();
    }
  }

  // Marquee selection box
  if (marqueeRect) {
    ctx.fillStyle = 'rgba(37, 99, 235, 0.1)';
    ctx.strokeStyle = '#2563eb';
    ctx.lineWidth = 1 / Math.max(camera.zoom, 0.25);
    ctx.fillRect(marqueeRect.x, marqueeRect.y, marqueeRect.w, marqueeRect.h);
    ctx.strokeRect(marqueeRect.x, marqueeRect.y, marqueeRect.w, marqueeRect.h);
  }

  // Live ghost placement preview for sticky/rect/ellipse/text/frame tools
  if (placementPreview) {
    const { type, x, y, w, h } = placementPreview;
    ctx.save();
    ctx.setLineDash([6 / Math.max(camera.zoom, 0.25), 4 / Math.max(camera.zoom, 0.25)]);
    ctx.strokeStyle = '#2563eb';
    ctx.fillStyle = 'rgba(37, 99, 235, 0.12)';
    ctx.lineWidth = 2 / Math.max(camera.zoom, 0.25);

    if (type === 'ellipse') {
      ctx.beginPath();
      ctx.ellipse(x + w / 2, y + h / 2, w / 2, h / 2, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
    } else {
      drawRoundedRect(ctx, x, y, w, h, type === 'frame' ? 12 : 8);
      ctx.fill();
      ctx.stroke();
    }
    ctx.setLineDash([]);
    ctx.restore();
  }

  // Live preview arrow while drawing a connector
  if (connectorPreview) {
    const { x1, y1, x2, y2 } = connectorPreview;
    ctx.save();
    ctx.setLineDash([6 / Math.max(camera.zoom, 0.25), 4 / Math.max(camera.zoom, 0.25)]);
    ctx.beginPath();
    ctx.moveTo(x1, y1);
    ctx.lineTo(x2, y2);
    ctx.strokeStyle = '#2563eb';
    ctx.lineWidth = 2 / Math.max(camera.zoom, 0.25);
    ctx.stroke();
    ctx.setLineDash([]);

    const angle = Math.atan2(y2 - y1, x2 - x1);
    const headLen = 10 / Math.max(camera.zoom, 0.25);
    ctx.beginPath();
    ctx.moveTo(x2, y2);
    ctx.lineTo(
      x2 - headLen * Math.cos(angle - Math.PI / 6),
      y2 - headLen * Math.sin(angle - Math.PI / 6),
    );
    ctx.lineTo(
      x2 - headLen * Math.cos(angle + Math.PI / 6),
      y2 - headLen * Math.sin(angle + Math.PI / 6),
    );
    ctx.closePath();
    ctx.fillStyle = '#2563eb';
    ctx.fill();
    ctx.restore();
  }

  ctx.restore();

  // Remote live cursors (drawn in screen space so labels remain crisp at any zoom)
  remoteAwareness.forEach((state, clientId) => {
    if (clientId === localClientId || !state.cursor || !state.user) return;
    const sx = state.cursor.x * camera.zoom + camera.x;
    const sy = state.cursor.y * camera.zoom + camera.y;
    const color = state.user.color || '#2563eb';

    ctx.save();
    ctx.translate(sx, sy);
    ctx.beginPath();
    ctx.moveTo(0, 0);
    ctx.lineTo(0, 16);
    ctx.lineTo(5, 12);
    ctx.lineTo(12, 12);
    ctx.closePath();
    ctx.fillStyle = color;
    ctx.fill();
    ctx.strokeStyle = '#ffffff';
    ctx.lineWidth = 1.5;
    ctx.stroke();

    const label = state.user.name || 'User';
    ctx.font = '600 11px Inter, system-ui, sans-serif';
    const tw = ctx.measureText(label).width;
    drawRoundedRect(ctx, 10, 14, tw + 12, 20, 6);
    ctx.fillStyle = color;
    ctx.fill();
    ctx.fillStyle = '#ffffff';
    ctx.textBaseline = 'middle';
    ctx.fillText(label, 16, 24);
    ctx.restore();
  });
}
