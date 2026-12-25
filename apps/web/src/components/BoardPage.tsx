import { useCallback, useEffect, useRef, useState } from 'react';
import {
  DEFAULT_OBJECT_COLOR,
  DEFAULT_OBJECT_SIZE,
  LAYER_RANK,
  type BoardObject,
  type BoardObjectType,
} from '@mirro/shared';
import { api, type ApiUser } from '../api/client';
import { exportPdf, exportPng, exportSvg } from '../canvas/export';
import { renderBoard } from '../canvas/renderer';
import { SpatialIndex } from '../canvas/spatialIndex';
import { buildRetroTemplate, buildUserJourneyTemplate } from '../canvas/templates';
import { TextWrapCache } from '../canvas/textCache';
import {
  getConnectorEndpoints,
  getHandlePositions,
  getRotationHandlePos,
  screenToWorld,
  toLocalPoint,
  worldToScreen,
  type Camera,
  type Rect,
  type ResizeHandle,
  type Tool,
} from '../canvas/types';
import {
  MirroCollabClient,
  type AwarenessUserState,
  type ConnectionStatus,
} from '../collab/yjsClient';
import { SideDrawers, type DrawerTab } from './SideDrawers';

function distToSegment(
  px: number,
  py: number,
  x1: number,
  y1: number,
  x2: number,
  y2: number,
): number {
  const dx = x2 - x1;
  const dy = y2 - y1;
  const lenSq = dx * dx + dy * dy;
  if (lenSq === 0) return Math.hypot(px - x1, py - y1);
  const t = Math.max(0, Math.min(1, ((px - x1) * dx + (py - y1) * dy) / lenSq));
  return Math.hypot(px - (x1 + t * dx), py - (y1 + t * dy));
}

const STICKY_COLORS = ['#FEF08A', '#BBF7D0', '#DBEAFE', '#FECACA', '#E9D5FF', '#FED7AA', '#FFFFFF'];

const TOOL_BUTTONS: Array<{ tool: Tool; label: string; key: string }> = [
  { tool: 'select', label: 'Select', key: 'V' },
  { tool: 'hand', label: 'Hand', key: 'H' },
  { tool: 'sticky', label: 'Sticky', key: 'S' },
  { tool: 'rect', label: 'Rect', key: 'R' },
  { tool: 'ellipse', label: 'Ellipse', key: 'O' },
  { tool: 'text', label: 'Text', key: 'T' },
  { tool: 'connector', label: 'Arrow', key: 'C' },
  { tool: 'frame', label: 'Frame', key: 'F' },
];

type InteractionState =
  | { kind: 'idle' }
  | { kind: 'pan'; startX: number; startY: number; camX: number; camY: number }
  | {
      kind: 'drag';
      ids: string[];
      startWorldX: number;
      startWorldY: number;
      startPositions: Map<string, { x: number; y: number }>;
      pendingDx: number;
      pendingDy: number;
    }
  | {
      kind: 'resize';
      id: string;
      handle: ResizeHandle;
      startWorldX: number;
      startWorldY: number;
      startRect: Rect;
    }
  | { kind: 'rotate'; id: string; cx: number; cy: number }
  | {
      kind: 'connector_end';
      id: string;
      end: 'start' | 'end';
      anchorX: number;
      anchorY: number;
    }
  | { kind: 'marquee'; startWorldX: number; startWorldY: number }
  | { kind: 'connect'; fromId: string | null; startX: number; startY: number };

interface BoardPageProps {
  boardId: string;
  token: string;
  user: ApiUser;
  onBack: () => void;
}

export function BoardPage({ boardId, token, user, onBack }: BoardPageProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const collabRef = useRef<MirroCollabClient | null>(null);
  const objectsByIdRef = useRef(new Map<string, BoardObject>());
  const spatialIndexRef = useRef(new SpatialIndex());
  const textCacheRef = useRef(new TextWrapCache());
  const awarenessRef = useRef(new Map<number, AwarenessUserState>());
  const cameraRef = useRef<Camera>({ x: 0, y: 0, zoom: 1 });
  const selectedIdsRef = useRef(new Set<string>());
  const marqueeRef = useRef<Rect | null>(null);
  const connectorPreviewRef = useRef<{ x1: number; y1: number; x2: number; y2: number } | null>(null);
  const interactionRef = useRef<InteractionState>({ kind: 'idle' });
  const spaceDownRef = useRef(false);
  const rafRef = useRef<number | null>(null);
  const writeRafRef = useRef<number | null>(null);
  const pendingWriteRef = useRef<(() => void) | null>(null);
  const editingIdRef = useRef<string | null>(null);

  const flushPendingWrite = useCallback(() => {
    if (writeRafRef.current !== null) {
      window.cancelAnimationFrame(writeRafRef.current);
      writeRafRef.current = null;
    }
    const fn = pendingWriteRef.current;
    pendingWriteRef.current = null;
    fn?.();
  }, []);

  const scheduleCoalescedWrite = useCallback((fn: () => void) => {
    pendingWriteRef.current = fn;
    if (writeRafRef.current !== null) return;
    writeRafRef.current = window.requestAnimationFrame(() => {
      writeRafRef.current = null;
      const run = pendingWriteRef.current;
      pendingWriteRef.current = null;
      run?.();
    });
  }, []);

  const [tool, setTool] = useState<Tool>('select');
  const [status, setStatus] = useState<ConnectionStatus>('connecting');
  const [zoomPct, setZoomPct] = useState(100);
  const [canUndo, setCanUndo] = useState(false);
  const [canRedo, setCanRedo] = useState(false);
  const [selectedCount, setSelectedCount] = useState(0);
  const [selectedColor, setSelectedColor] = useState<string>('#FEF08A');
  const [editingObj, setEditingObj] = useState<BoardObject | null>(null);
  const [editingText, setEditingText] = useState('');
  const [openMenu, setOpenMenu] = useState<'templates' | 'export' | 'share' | null>(null);
  const [activeDrawer, setActiveDrawer] = useState<DrawerTab>(null);
  const [aiEventTick, setAiEventTick] = useState(0);
  const [voiceListening, setVoiceListening] = useState(false);
  const [boardRole, setBoardRole] = useState<'owner' | 'editor' | 'commenter' | 'viewer' | null>(null);
  const [accessDenied, setAccessDenied] = useState(false);
  const [theme, setTheme] = useState<'light' | 'dark'>(() => {
    try {
      return localStorage.getItem('mirro_theme') === 'dark' ? 'dark' : 'light';
    } catch {
      return 'light';
    }
  });
  const themeRef = useRef<'light' | 'dark'>(theme);
  const [shareMsg, setShareMsg] = useState<string | null>(null);
  const [inviteEmail, setInviteEmail] = useState('');
  const [inviteRole, setInviteRole] = useState<'editor' | 'commenter' | 'viewer'>('editor');
  const [inviteMsg, setInviteMsg] = useState<string | null>(null);
  const [unreadCount, setUnreadCount] = useState(0);
  const [objectCount, setObjectCount] = useState(0);

  const scheduleRender = useCallback(() => {
    if (rafRef.current !== null) return;
    rafRef.current = window.requestAnimationFrame(() => {
      rafRef.current = null;
      const canvas = canvasRef.current;
      if (!canvas) return;
      const ctx = canvas.getContext('2d');
      if (!ctx) return;

      const dpr = window.devicePixelRatio || 1;
      const width = canvas.width / dpr;
      const height = canvas.height / dpr;

      ctx.save();
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      renderBoard({
        ctx,
        width,
        height,
        camera: cameraRef.current,
        objectsById: objectsByIdRef.current,
        spatialIndex: spatialIndexRef.current,
        textCache: textCacheRef.current,
        selectedIds: selectedIdsRef.current,
        marqueeRect: marqueeRef.current,
        connectorPreview: connectorPreviewRef.current,
        remoteAwareness: awarenessRef.current,
        localClientId: collabRef.current?.doc.clientID ?? -1,
        editingId: editingIdRef.current,
        theme: themeRef.current,
      });
      ctx.restore();
    });
  }, []);

  const syncSelectionState = useCallback(() => {
    setSelectedCount(selectedIdsRef.current.size);
    if (selectedIdsRef.current.size === 1) {
      const onlyId = Array.from(selectedIdsRef.current)[0]!;
      const obj = objectsByIdRef.current.get(onlyId);
      if (obj?.color) setSelectedColor(obj.color);
    }
    collabRef.current?.setSelection(Array.from(selectedIdsRef.current));
    scheduleRender();
  }, [scheduleRender]);

  // Sync theme to document root + localStorage and redraw canvas
  useEffect(() => {
    themeRef.current = theme;
    document.documentElement.dataset.theme = theme;
    try {
      localStorage.setItem('mirro_theme', theme);
    } catch {
      // ignore storage errors
    }
    scheduleRender();
  }, [theme, scheduleRender]);

  // Poll unread notifications count for the top-bar Comments badge
  useEffect(() => {
    let active = true;
    const refresh = () => {
      api
        .listNotifications()
        .then((res) => {
          if (active) {
            setUnreadCount(res.notifications.filter((n) => !n.readAt).length);
          }
        })
        .catch(() => {});
    };
    refresh();
    const timer = window.setInterval(refresh, 10_000);
    return () => {
      active = false;
      window.clearInterval(timer);
    };
  }, [boardId, activeDrawer, aiEventTick]);

  // Fetch caller's board role (for owner-only Clear button and access check)
  useEffect(() => {
    let active = true;
    setAccessDenied(false);
    api
      .getMyBoardRole(boardId)
      .then((res) => {
        if (active) setBoardRole(res.role);
      })
      .catch(() => {
        if (active) {
          setBoardRole(null);
          setAccessDenied(true);
        }
      });
    return () => {
      active = false;
    };
  }, [boardId]);

  // Resize canvas to viewport * devicePixelRatio
  useEffect(() => {
    const resize = () => {
      const canvas = canvasRef.current;
      if (!canvas) return;
      const dpr = window.devicePixelRatio || 1;
      canvas.width = Math.floor(window.innerWidth * dpr);
      canvas.height = Math.floor(window.innerHeight * dpr);
      canvas.style.width = `${window.innerWidth}px`;
      canvas.style.height = `${window.innerHeight}px`;
      scheduleRender();
    };
    resize();
    window.addEventListener('resize', resize);
    return () => window.removeEventListener('resize', resize);
  }, [scheduleRender]);

  // Initialize Yjs + IndexedDB + WebSocket
  useEffect(() => {
    const client = new MirroCollabClient(
      boardId,
      token,
      { id: user.id, name: user.name },
      {
        onStatusChange: (next) => setStatus(next),
        onInitialSync: (objects) => {
          objectsByIdRef.current.clear();
          textCacheRef.current.clear();
          for (const obj of objects) {
            objectsByIdRef.current.set(obj.id, obj);
          }
          // Bulk rbush.load() in one pass for 2,000-object startup speed
          spatialIndexRef.current.loadAll(objects);
          setObjectCount(objects.length);
          scheduleRender();
        },
        onObjectsChanged: (upserted, deletedIds) => {
          for (const obj of upserted) {
            objectsByIdRef.current.set(obj.id, obj);
            spatialIndexRef.current.upsert(obj);
          }
          for (const id of deletedIds) {
            objectsByIdRef.current.delete(id);
            spatialIndexRef.current.remove(id);
            textCacheRef.current.invalidate(id);
            selectedIdsRef.current.delete(id);
          }
          const nextSize = objectsByIdRef.current.size;
          setObjectCount((prev) => (prev === nextSize ? prev : nextSize));
          scheduleRender();
        },
        onAwarenessChange: (states) => {
          awarenessRef.current = states;
          scheduleRender();
        },
        onAppEvent: (evt) => {
          if (evt.type === 'ai_progress' || evt.type === 'ai_complete' || evt.type === 'ai_undone') {
            setAiEventTick((t) => t + 1);
          }
        },
        onUndoStateChange: (undo, redo) => {
          setCanUndo(undo);
          setCanRedo(redo);
        },
      },
    );

    collabRef.current = client;
    return () => {
      if (rafRef.current !== null) {
        window.cancelAnimationFrame(rafRef.current);
        rafRef.current = null;
      }
      client.destroy();
      collabRef.current = null;
    };
  }, [boardId, token, user.id, user.name, scheduleRender]);

  const commitEditingText = useCallback(() => {
    if (!editingObj) return;
    const trimmed = editingText;
    if (trimmed !== editingObj.text) {
      collabRef.current?.updateObjectFields(editingObj.id, { text: trimmed });
      collabRef.current?.stopCapturing();
    }
    editingIdRef.current = null;
    setEditingObj(null);
    scheduleRender();
  }, [editingObj, editingText, scheduleRender]);

  const hitTestObject = useCallback((wx: number, wy: number): BoardObject | null => {
    const tol = 8 / Math.max(cameraRef.current.zoom, 0.25);
    const candidates = spatialIndexRef.current.queryRect({
      x: wx - tol,
      y: wy - tol,
      w: tol * 2,
      h: tol * 2,
    });
    const hits: BoardObject[] = [];
    for (const id of candidates) {
      const obj = objectsByIdRef.current.get(id);
      if (!obj) continue;
      if (obj.type === 'connector') {
        const { x1, y1, x2, y2 } = getConnectorEndpoints(obj, objectsByIdRef.current);
        if (distToSegment(wx, wy, x1, y1, x2, y2) <= tol) {
          hits.push(obj);
        }
      } else {
        const local = toLocalPoint(wx, wy, obj);
        if (
          local.x >= obj.x &&
          local.x <= obj.x + obj.w &&
          local.y >= obj.y &&
          local.y <= obj.y + obj.h
        ) {
          hits.push(obj);
        }
      }
    }
    if (hits.length === 0) return null;
    hits.sort((a, b) => {
      const layerDiff = LAYER_RANK[b.type] - LAYER_RANK[a.type];
      if (layerDiff !== 0) return layerDiff;
      const zDiff = (b.zIndex ?? 0) - (a.zIndex ?? 0);
      if (zDiff !== 0) return zDiff;
      return b.id.localeCompare(a.id);
    });
    return hits[0]!;
  }, []);

  const hitTestResizeHandle = useCallback((wx: number, wy: number): { id: string; handle: ResizeHandle } | null => {
    if (selectedIdsRef.current.size !== 1) return null;
    const onlyId = Array.from(selectedIdsRef.current)[0]!;
    const obj = objectsByIdRef.current.get(onlyId);
    if (!obj || obj.type === 'connector') return null;
    const local = toLocalPoint(wx, wy, obj);
    const tol = 8 / Math.max(cameraRef.current.zoom, 0.25);
    for (const h of getHandlePositions(obj)) {
      if (Math.abs(local.x - h.x) <= tol && Math.abs(local.y - h.y) <= tol) {
        return { id: obj.id, handle: h.handle };
      }
    }
    return null;
  }, []);

  const handleFitToScreen = useCallback(() => {
    const objs = Array.from(objectsByIdRef.current.values());
    if (objs.length === 0) {
      cameraRef.current = { x: 0, y: 0, zoom: 1 };
      setZoomPct(100);
      scheduleRender();
      return;
    }
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (const o of objs) {
      minX = Math.min(minX, o.x);
      minY = Math.min(minY, o.y);
      maxX = Math.max(maxX, o.x + o.w);
      maxY = Math.max(maxY, o.y + o.h);
    }
    const bw = Math.max(100, maxX - minX + 120);
    const bh = Math.max(100, maxY - minY + 120);
    const zoom = Math.min(Math.max(Math.min(window.innerWidth / bw, window.innerHeight / bh), 0.1), 1.5);
    cameraRef.current = {
      x: (window.innerWidth - (maxX + minX) * zoom) / 2,
      y: (window.innerHeight - (maxY + minY) * zoom) / 2,
      zoom,
    };
    setZoomPct(Math.round(zoom * 100));
    scheduleRender();
  }, [scheduleRender]);

  // Attach non-passive wheel listener so Shift+Wheel horizontal pan, trackpad deltaX, and Ctrl+Wheel zoom work cleanly
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const cam = cameraRef.current;
      if (e.ctrlKey || e.metaKey) {
        const factor = e.deltaY < 0 ? 1.1 : 0.91;
        const nextZoom = Math.min(Math.max(cam.zoom * factor, 0.1), 4);
        const wx = (e.clientX - cam.x) / cam.zoom;
        const wy = (e.clientY - cam.y) / cam.zoom;
        cameraRef.current = {
          x: e.clientX - wx * nextZoom,
          y: e.clientY - wy * nextZoom,
          zoom: nextZoom,
        };
        setZoomPct(Math.round(nextZoom * 100));
      } else {
        const dx = e.shiftKey && e.deltaX === 0 ? e.deltaY : e.deltaX;
        const dy = e.shiftKey && e.deltaX === 0 ? 0 : e.deltaY;
        cameraRef.current = {
          ...cam,
          x: cam.x - dx,
          y: cam.y - dy,
        };
      }
      scheduleRender();
    };
    canvas.addEventListener('wheel', onWheel, { passive: false });
    return () => canvas.removeEventListener('wheel', onWheel);
  }, [scheduleRender]);

  // Keyboard shortcuts
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA')) {
        if (e.key === 'Escape') {
          commitEditingText();
        }
        return;
      }

      if (e.key === 'Escape') {
        setOpenMenu(null);
        return;
      }

      if (e.code === 'Space') {
        spaceDownRef.current = true;
        return;
      }

      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') {
        e.preventDefault();
        if (e.shiftKey) {
          collabRef.current?.redo();
        } else {
          collabRef.current?.undo();
        }
        return;
      }

      if (e.key === 'Delete' || e.key === 'Backspace') {
        if (selectedIdsRef.current.size > 0) {
          collabRef.current?.deleteObjects(Array.from(selectedIdsRef.current));
          selectedIdsRef.current.clear();
          syncSelectionState();
        }
        return;
      }

      const keyMap: Record<string, Tool> = {
        v: 'select',
        h: 'hand',
        s: 'sticky',
        r: 'rect',
        o: 'ellipse',
        t: 'text',
        c: 'connector',
        f: 'frame',
      };
      const mapped = keyMap[e.key.toLowerCase()];
      if (mapped) {
        setTool(mapped);
        interactionRef.current = { kind: 'idle' };
      }
    };

    const onKeyUp = (e: KeyboardEvent) => {
      if (e.code === 'Space') spaceDownRef.current = false;
    };

    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keyup', onKeyUp);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp);
    };
  }, [commitEditingText, syncSelectionState]);

  const handlePointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (editingObj) commitEditingText();
    if (openMenu) setOpenMenu(null);

    const sx = e.clientX;
    const sy = e.clientY;
    const world = screenToWorld(sx, sy, cameraRef.current);

    if (e.button === 1 || spaceDownRef.current || tool === 'hand') {
      interactionRef.current = {
        kind: 'pan',
        startX: sx,
        startY: sy,
        camX: cameraRef.current.x,
        camY: cameraRef.current.y,
      };
      e.currentTarget.setPointerCapture(e.pointerId);
      return;
    }

    if (tool === 'connector') {
      const hit = hitTestObject(world.x, world.y);
      const startX = hit ? hit.x + hit.w / 2 : world.x;
      const startY = hit ? hit.y + hit.h / 2 : world.y;
      interactionRef.current = {
        kind: 'connect',
        fromId: hit ? hit.id : null,
        startX,
        startY,
      };
      connectorPreviewRef.current = { x1: startX, y1: startY, x2: world.x, y2: world.y };
      e.currentTarget.setPointerCapture(e.pointerId);
      scheduleRender();
      return;
    }

    if (tool !== 'select') {
      const objType = tool as BoardObjectType;
      const size = DEFAULT_OBJECT_SIZE[objType];
      const id = collabRef.current?.createObject({
        type: objType,
        x: Math.round(world.x - size.w / 2),
        y: Math.round(world.y - size.h / 2),
        w: size.w,
        h: size.h,
        text: objType === 'sticky' ? '' : objType === 'frame' ? 'Frame' : objType === 'text' ? 'Text' : '',
        color: DEFAULT_OBJECT_COLOR[objType],
      });
      if (id) {
        selectedIdsRef.current = new Set([id]);
        syncSelectionState();
      }
      setTool('select');
      return;
    }

    // Check connector endpoint resize handles first
    if (selectedIdsRef.current.size === 1) {
      const onlyId = Array.from(selectedIdsRef.current)[0]!;
      const selObj = objectsByIdRef.current.get(onlyId);
      const tol = 10 / Math.max(cameraRef.current.zoom, 0.25);

      if (selObj?.type === 'connector') {
        const { x1, y1, x2, y2 } = getConnectorEndpoints(selObj, objectsByIdRef.current);
        if (Math.hypot(world.x - x1, world.y - y1) <= tol) {
          interactionRef.current = {
            kind: 'connector_end',
            id: selObj.id,
            end: 'start',
            anchorX: x2,
            anchorY: y2,
          };
          e.currentTarget.setPointerCapture(e.pointerId);
          return;
        }
        if (Math.hypot(world.x - x2, world.y - y2) <= tol) {
          interactionRef.current = {
            kind: 'connector_end',
            id: selObj.id,
            end: 'end',
            anchorX: x1,
            anchorY: y1,
          };
          e.currentTarget.setPointerCapture(e.pointerId);
          return;
        }
      } else if (selObj) {
        // Check rotation handle above single selected shape
        const rh = getRotationHandlePos(selObj, cameraRef.current.zoom);
        if (Math.hypot(world.x - rh.x, world.y - rh.y) <= tol) {
          interactionRef.current = {
            kind: 'rotate',
            id: selObj.id,
            cx: rh.cx,
            cy: rh.cy,
          };
          e.currentTarget.setPointerCapture(e.pointerId);
          return;
        }
      }
    }

    // Check resize handle first
    const handleHit = hitTestResizeHandle(world.x, world.y);
    if (handleHit) {
      const obj = objectsByIdRef.current.get(handleHit.id);
      if (obj) {
        interactionRef.current = {
          kind: 'resize',
          id: obj.id,
          handle: handleHit.handle,
          startWorldX: world.x,
          startWorldY: world.y,
          startRect: { x: obj.x, y: obj.y, w: obj.w, h: obj.h },
        };
        e.currentTarget.setPointerCapture(e.pointerId);
        return;
      }
    }

    const hit = hitTestObject(world.x, world.y);
    if (hit) {
      if (e.shiftKey) {
        if (selectedIdsRef.current.has(hit.id)) {
          selectedIdsRef.current.delete(hit.id);
        } else {
          selectedIdsRef.current.add(hit.id);
        }
      } else if (!selectedIdsRef.current.has(hit.id)) {
        selectedIdsRef.current = new Set([hit.id]);
      }
      syncSelectionState();

      // Include children when dragging a frame
      const dragIds = new Set(selectedIdsRef.current);
      for (const id of selectedIdsRef.current) {
        const obj = objectsByIdRef.current.get(id);
        if (obj?.type === 'frame') {
          objectsByIdRef.current.forEach((child) => {
            if (child.parentFrameId === obj.id) dragIds.add(child.id);
          });
        }
      }

      const startPositions = new Map<string, { x: number; y: number }>();
      for (const id of dragIds) {
        const obj = objectsByIdRef.current.get(id);
        if (obj) startPositions.set(id, { x: obj.x, y: obj.y });
      }

      interactionRef.current = {
        kind: 'drag',
        ids: Array.from(dragIds),
        startWorldX: world.x,
        startWorldY: world.y,
        startPositions,
        pendingDx: 0,
        pendingDy: 0,
      };
      e.currentTarget.setPointerCapture(e.pointerId);
      return;
    }

    // Empty canvas -> marquee select
    selectedIdsRef.current.clear();
    syncSelectionState();
    interactionRef.current = { kind: 'marquee', startWorldX: world.x, startWorldY: world.y };
    marqueeRef.current = { x: world.x, y: world.y, w: 0, h: 0 };
    e.currentTarget.setPointerCapture(e.pointerId);
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const sx = e.clientX;
    const sy = e.clientY;
    const world = screenToWorld(sx, sy, cameraRef.current);
    collabRef.current?.setCursor(world.x, world.y);

    const state = interactionRef.current;
    if (state.kind === 'pan') {
      cameraRef.current = {
        ...cameraRef.current,
        x: state.camX + (sx - state.startX),
        y: state.camY + (sy - state.startY),
      };
      scheduleRender();
      return;
    }

    if (state.kind === 'rotate') {
      let deg = (Math.atan2(world.y - state.cy, world.x - state.cx) * 180) / Math.PI + 90;
      if (e.shiftKey) {
        deg = Math.round(deg / 15) * 15;
      } else {
        deg = Math.round(deg);
      }
      scheduleCoalescedWrite(() => {
        collabRef.current?.updateObjectFields(state.id, { rotation: deg });
      });
      return;
    }

    if (state.kind === 'connector_end') {
      if (state.end === 'start') {
        scheduleCoalescedWrite(() => {
          collabRef.current?.updateObjectFields(state.id, {
            fromId: null,
            x: Math.round(world.x),
            y: Math.round(world.y),
            w: Math.round(state.anchorX - world.x) || 1,
            h: Math.round(state.anchorY - world.y) || 1,
          });
        });
      } else {
        scheduleCoalescedWrite(() => {
          collabRef.current?.updateObjectFields(state.id, {
            toId: null,
            x: Math.round(state.anchorX),
            y: Math.round(state.anchorY),
            w: Math.round(world.x - state.anchorX) || 1,
            h: Math.round(world.y - state.anchorY) || 1,
          });
        });
      }
      return;
    }

    if (state.kind === 'drag') {
      const dx = world.x - state.startWorldX;
      const dy = world.y - state.startWorldY;
      scheduleCoalescedWrite(() => {
        collabRef.current?.moveObjects(state.ids, state.startPositions, dx, dy);
      });
      return;
    }

    if (state.kind === 'resize') {
      const dx = world.x - state.startWorldX;
      const dy = world.y - state.startWorldY;
      const r = { ...state.startRect };
      if (state.handle.includes('e')) r.w = Math.max(40, state.startRect.w + dx);
      if (state.handle.includes('s')) r.h = Math.max(30, state.startRect.h + dy);
      if (state.handle.includes('w')) {
        const nextW = Math.max(40, state.startRect.w - dx);
        r.x = state.startRect.x + (state.startRect.w - nextW);
        r.w = nextW;
      }
      if (state.handle.includes('n')) {
        const nextH = Math.max(30, state.startRect.h - dy);
        r.y = state.startRect.y + (state.startRect.h - nextH);
        r.h = nextH;
      }
      scheduleCoalescedWrite(() => {
        collabRef.current?.updateObjectFields(state.id, {
          x: Math.round(r.x),
          y: Math.round(r.y),
          w: Math.round(r.w),
          h: Math.round(r.h),
        });
      });
      return;
    }

    if (state.kind === 'connect') {
      connectorPreviewRef.current = {
        x1: state.startX,
        y1: state.startY,
        x2: world.x,
        y2: world.y,
      };
      scheduleRender();
      return;
    }

    if (state.kind === 'marquee') {
      marqueeRef.current = {
        x: Math.min(state.startWorldX, world.x),
        y: Math.min(state.startWorldY, world.y),
        w: Math.abs(world.x - state.startWorldX),
        h: Math.abs(world.y - state.startWorldY),
      };
      scheduleRender();
    }
  };

  const handlePointerUp = (e: React.PointerEvent<HTMLCanvasElement>) => {
    flushPendingWrite();
    const state = interactionRef.current;
    if (state.kind === 'connector_end') {
      const world = screenToWorld(e.clientX, e.clientY, cameraRef.current);
      const targetHit = hitTestObject(world.x, world.y);
      if (targetHit && targetHit.type !== 'connector' && targetHit.id !== state.id) {
        collabRef.current?.updateObjectFields(
          state.id,
          state.end === 'start'
            ? { fromId: targetHit.id }
            : { toId: targetHit.id },
        );
      }
      collabRef.current?.stopCapturing();
    } else if (
      state.kind === 'drag' ||
      state.kind === 'resize' ||
      state.kind === 'rotate'
    ) {
      collabRef.current?.stopCapturing();
    }
    if (state.kind === 'connect') {
      const world = screenToWorld(e.clientX, e.clientY, cameraRef.current);
      const targetHit = hitTestObject(world.x, world.y);
      if (state.fromId && targetHit && targetHit.id !== state.fromId) {
        collabRef.current?.createObject({
          type: 'connector',
          x: Math.round(state.startX),
          y: Math.round(state.startY),
          w: Math.max(10, Math.round(Math.abs(world.x - state.startX))),
          h: Math.max(10, Math.round(Math.abs(world.y - state.startY))),
          text: '',
          fromId: state.fromId,
          toId: targetHit.id,
        });
      } else {
        const dx = world.x - state.startX;
        const dy = world.y - state.startY;
        if (Math.hypot(dx, dy) >= 12) {
          collabRef.current?.createObject({
            type: 'connector',
            x: Math.round(state.startX),
            y: Math.round(state.startY),
            w: Math.round(dx) || 1,
            h: Math.round(dy) || 1,
            text: '',
          });
        }
      }
      connectorPreviewRef.current = null;
      setTool('select');
      scheduleRender();
    }
    if (state.kind === 'marquee' && marqueeRef.current) {
      const hits = spatialIndexRef.current.queryRect(marqueeRef.current);
      selectedIdsRef.current = new Set(hits.filter((id) => objectsByIdRef.current.has(id)));
      marqueeRef.current = null;
      syncSelectionState();
    }
    interactionRef.current = { kind: 'idle' };
  };

  const handleDoubleClick = (e: React.MouseEvent<HTMLCanvasElement>) => {
    const world = screenToWorld(e.clientX, e.clientY, cameraRef.current);
    const hit = hitTestObject(world.x, world.y);
    if (!hit || hit.type === 'connector') return;
    editingIdRef.current = hit.id;
    setEditingObj(hit);
    setEditingText(hit.text);
    scheduleRender();
  };

  const findOpenTemplateAnchor = (): { x: number; y: number } => {
    let maxX = -Infinity;
    let minY = Infinity;
    objectsByIdRef.current.forEach((o) => {
      maxX = Math.max(maxX, o.x + Math.max(0, o.w));
      minY = Math.min(minY, o.y);
    });
    if (!Number.isFinite(maxX)) return { x: 120, y: 120 };
    return { x: Math.round(maxX + 120), y: Number.isFinite(minY) ? Math.round(minY) : 120 };
  };

  const handleReorderLayer = (direction: 'up' | 'down') => {
    if (selectedIdsRef.current.size === 0) return;

    // Step one level at a time by swapping zIndex with the adjacent object in the same layer
    for (const id of selectedIdsRef.current) {
      const obj = objectsByIdRef.current.get(id);
      if (!obj) continue;
      const targetLayer = LAYER_RANK[obj.type];
      const sameLayer = Array.from(objectsByIdRef.current.values())
        .filter((o) => LAYER_RANK[o.type] === targetLayer)
        .sort((a, b) => {
          const zDiff = (a.zIndex ?? 0) - (b.zIndex ?? 0);
          if (zDiff !== 0) return zDiff;
          return a.id.localeCompare(b.id);
        });

      const idx = sameLayer.findIndex((o) => o.id === obj.id);
      const neighborIdx = direction === 'up' ? idx + 1 : idx - 1;
      const neighbor = sameLayer[neighborIdx];
      if (!neighbor) continue;

      const myZ = obj.zIndex ?? 0;
      const neighborZ = neighbor.zIndex ?? 0;

      if (myZ === neighborZ) {
        collabRef.current?.updateObjectFields(obj.id, {
          zIndex: direction === 'up' ? neighborZ + 1 : neighborZ - 1,
        });
      } else {
        collabRef.current?.updateObjectFields(obj.id, { zIndex: neighborZ });
        collabRef.current?.updateObjectFields(neighbor.id, { zIndex: myZ });
      }
    }
    collabRef.current?.stopCapturing();
  };

  const handleApplyColor = (color: string) => {
    setSelectedColor(color);
    for (const id of selectedIdsRef.current) {
      collabRef.current?.updateObjectFields(id, { color });
    }
    collabRef.current?.stopCapturing();
  };

  const handleVoiceToSticky = () => {
    const SpeechCtor =
      (window as unknown as Record<string, unknown>).SpeechRecognition ??
      (window as unknown as Record<string, unknown>).webkitSpeechRecognition;

    if (typeof SpeechCtor !== 'function') {
      setShareMsg('Voice requires Chrome/Edge');
      window.setTimeout(() => setShareMsg(null), 2500);
      return;
    }

    const recognition = new (SpeechCtor as new () => {
      lang: string;
      interimResults: boolean;
      maxAlternatives: number;
      onresult: ((event: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void) | null;
      onerror: (() => void) | null;
      onend: (() => void) | null;
      start: () => void;
    })();

    recognition.lang = 'en-US';
    recognition.interimResults = false;
    recognition.maxAlternatives = 1;
    setVoiceListening(true);

    recognition.onresult = (event) => {
      const transcript = event.results[0]?.[0]?.transcript?.trim();
      if (transcript) {
        const center = screenToWorld(window.innerWidth / 2, window.innerHeight / 2, cameraRef.current);
        collabRef.current?.createObject({
          type: 'sticky',
          x: Math.round(center.x - 100),
          y: Math.round(center.y - 80),
          w: 200,
          h: 160,
          text: transcript,
          color: '#FEF08A',
        });
      }
    };
    recognition.onerror = () => setVoiceListening(false);
    recognition.onend = () => setVoiceListening(false);
    recognition.start();
  };

  const handleClearBoard = async () => {
    if (!window.confirm('Clear all objects on this board for everyone?')) return;
    try {
      await api.clearBoard(boardId);
      selectedIdsRef.current.clear();
      syncSelectionState();
      setShareMsg('Board cleared');
      window.setTimeout(() => setShareMsg(null), 2000);
    } catch (err) {
      setShareMsg(err instanceof Error ? err.message : 'Clear failed');
      window.setTimeout(() => setShareMsg(null), 2500);
    }
  };

  const handleInviteByEmail = async (e: React.FormEvent) => {
    e.preventDefault();
    const email = inviteEmail.trim();
    if (!email) return;
    setInviteMsg(null);
    try {
      const res = await api.inviteMemberByEmail(boardId, email, inviteRole);
      setInviteEmail('');
      if (res.status === 'added' && res.user) {
        setInviteMsg(
          res.email_sent
            ? `Added ${res.user.name} (${res.role}) — email sent`
            : `Added ${res.user.name} (${res.role})`,
        );
      } else {
        if (res.share_url) {
          await navigator.clipboard?.writeText(res.share_url).catch(() => {});
        }
        setInviteMsg(
          res.email_sent
            ? `Invite email sent to ${email} (${res.role})`
            : `Link copied for ${email} (${res.role})`,
        );
      }
    } catch (err) {
      setInviteMsg(err instanceof Error ? err.message : 'Invite failed');
    }
  };

  const handleShare = async (role: 'editor' | 'commenter' | 'viewer') => {
    setOpenMenu(null);
    try {
      const res = await api.createShareLink(boardId, role);
      const link = `${window.location.origin}/share/${res.token}`;
      await navigator.clipboard?.writeText(link).catch(() => {});
      const label = role[0]!.toUpperCase() + role.slice(1);
      setShareMsg(`${label} link copied!`);
      window.setTimeout(() => setShareMsg(null), 2500);
    } catch (err) {
      setShareMsg(err instanceof Error ? err.message : 'Share failed');
      window.setTimeout(() => setShareMsg(null), 2500);
    }
  };

  const statusColor =
    status === 'connected' ? '#16a34a' : status === 'offline' ? '#dc2626' : '#d97706';
  const statusLabel =
    status === 'connected'
      ? 'Connected'
      : status === 'offline'
        ? 'Offline — queued'
        : status === 'reconnecting'
          ? 'Reconnecting…'
          : 'Connecting…';

  // Screen rect for inline <textarea> overlay
  const editorStyle = editingObj
    ? (() => {
        const pos = worldToScreen(editingObj.x, editingObj.y, cameraRef.current);
        return {
          left: `${pos.x}px`,
          top: `${pos.y}px`,
          width: `${Math.max(80, editingObj.w * cameraRef.current.zoom)}px`,
          height: `${Math.max(40, editingObj.h * cameraRef.current.zoom)}px`,
          background:
            editingObj.type === 'text'
              ? theme === 'dark'
                ? 'rgba(15,23,42,0.92)'
                : 'rgba(255,255,255,0.92)'
              : editingObj.color ?? '#FEF08A',
          color: editingObj.type === 'text' ? 'var(--text)' : '#0f172a',
          fontSize: `${Math.max(12, 14 * cameraRef.current.zoom)}px`,
          transform: editingObj.rotation ? `rotate(${editingObj.rotation}deg)` : undefined,
          transformOrigin: 'center center',
        };
      })()
    : undefined;

  return (
    <div style={{ position: 'relative', width: '100vw', height: '100vh', overflow: 'hidden' }}>
      <canvas
        ref={canvasRef}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onPointerCancel={handlePointerUp}
        onDoubleClick={handleDoubleClick}
        style={{
          display: 'block',
          cursor: tool === 'select' ? 'default' : tool === 'hand' ? 'grab' : 'crosshair',
          touchAction: 'none',
          overscrollBehavior: 'none',
        }}
      />

      {editingObj && editorStyle && (
        <textarea
          autoFocus
          value={editingText}
          onChange={(e) => setEditingText(e.target.value)}
          onBlur={commitEditingText}
          style={{
            position: 'fixed',
            ...editorStyle,
            border: '2px solid #2563eb',
            borderRadius: 8,
            padding: 10,
            resize: 'none',
            outline: 'none',
            zIndex: 50,
          }}
        />
      )}

      {/* Top Bar */}
      <div
        className="floating-panel"
        style={{
          position: 'fixed',
          top: 12,
          left: 12,
          right: 12,
          height: 48,
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          padding: '0 12px',
          zIndex: 20,
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
          <button className="icon-btn" onClick={onBack}>
            ← Boards
          </button>
          <span style={{ fontWeight: 700, fontSize: 15 }}>Mirro</span>
          <span style={{ fontSize: 12, color: 'var(--muted)' }}>{objectCount} objects</span>
          <span
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: 6,
              fontSize: 12,
              fontWeight: 500,
              padding: '3px 10px',
              borderRadius: 999,
              background: 'var(--hover-bg)',
              color: 'var(--text)',
              border: '1px solid var(--border)',
            }}
          >
            <span
              style={{
                width: 8,
                height: 8,
                borderRadius: '50%',
                background: statusColor,
              }}
            />
            {statusLabel}
          </span>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
          <button className="icon-btn" disabled={!canUndo} onClick={() => collabRef.current?.undo()}>
            Undo
          </button>
          <button className="icon-btn" disabled={!canRedo} onClick={() => collabRef.current?.redo()}>
            Redo
          </button>

          <div style={{ position: 'relative' }}>
            <button
              className={`icon-btn ${openMenu === 'templates' ? 'active' : ''}`}
              onClick={() => setOpenMenu((m) => (m === 'templates' ? null : 'templates'))}
            >
              Templates
            </button>
            {openMenu === 'templates' && (
              <div
                className="floating-panel"
                style={{
                  position: 'absolute',
                  top: 40,
                  right: 0,
                  padding: 6,
                  minWidth: 160,
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 2,
                }}
              >
                <button
                  className="icon-btn"
                  style={{ justifyContent: 'flex-start' }}
                  onClick={() => {
                    const anchor = findOpenTemplateAnchor();
                    collabRef.current?.insertObjectsBatch(buildRetroTemplate(anchor.x, anchor.y));
                    setOpenMenu(null);
                    cameraRef.current = { x: 80 - anchor.x * 0.9, y: 80 - anchor.y * 0.9, zoom: 0.9 };
                    setZoomPct(90);
                    scheduleRender();
                  }}
                >
                  Retro Board
                </button>
                <button
                  className="icon-btn"
                  style={{ justifyContent: 'flex-start' }}
                  onClick={() => {
                    const anchor = findOpenTemplateAnchor();
                    collabRef.current?.insertObjectsBatch(buildUserJourneyTemplate(anchor.x, anchor.y));
                    setOpenMenu(null);
                    cameraRef.current = { x: 80 - anchor.x * 0.85, y: 80 - anchor.y * 0.85, zoom: 0.85 };
                    setZoomPct(85);
                    scheduleRender();
                  }}
                >
                  User Journey
                </button>
              </div>
            )}
          </div>

          <div style={{ position: 'relative' }}>
            <button
              className={`icon-btn ${openMenu === 'export' ? 'active' : ''}`}
              onClick={() => setOpenMenu((m) => (m === 'export' ? null : 'export'))}
            >
              Export
            </button>
            {openMenu === 'export' && (
              <div
                className="floating-panel"
                style={{
                  position: 'absolute',
                  top: 40,
                  right: 0,
                  padding: 6,
                  minWidth: 130,
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 2,
                }}
              >
                <button
                  className="icon-btn"
                  style={{ justifyContent: 'flex-start' }}
                  onClick={() => {
                    exportPng(Array.from(objectsByIdRef.current.values()));
                    setOpenMenu(null);
                  }}
                >
                  PNG Image
                </button>
                <button
                  className="icon-btn"
                  style={{ justifyContent: 'flex-start' }}
                  onClick={() => {
                    exportSvg(Array.from(objectsByIdRef.current.values()));
                    setOpenMenu(null);
                  }}
                >
                  SVG Vector
                </button>
                <button
                  className="icon-btn"
                  style={{ justifyContent: 'flex-start' }}
                  onClick={() => {
                    exportPdf(Array.from(objectsByIdRef.current.values()));
                    setOpenMenu(null);
                  }}
                >
                  PDF Document
                </button>
              </div>
            )}
          </div>

          <button
            className={`icon-btn ${voiceListening ? 'active' : ''}`}
            onClick={() => {
              setOpenMenu(null);
              handleVoiceToSticky();
            }}
            title="Voice to Sticky Note"
          >
            {voiceListening ? 'Listening…' : 'Voice'}
          </button>

          <button
            className={`icon-btn ${activeDrawer === 'comments' ? 'active' : ''}`}
            onClick={() => {
              setOpenMenu(null);
              setActiveDrawer((d) => (d === 'comments' ? null : 'comments'));
            }}
            style={{ position: 'relative' }}
          >
            <span>Comments</span>
            {unreadCount > 0 && (
              <span
                style={{
                  minWidth: 18,
                  height: 18,
                  padding: '0 5px',
                  borderRadius: 999,
                  background: '#dc2626',
                  color: '#fff',
                  fontSize: 11,
                  fontWeight: 700,
                  display: 'inline-flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                }}
              >
                {unreadCount}
              </span>
            )}
          </button>
          <button
            className={`icon-btn ${activeDrawer === 'history' ? 'active' : ''}`}
            onClick={() => {
              setOpenMenu(null);
              setActiveDrawer((d) => (d === 'history' ? null : 'history'));
            }}
          >
            History
          </button>
          <button
            className={`icon-btn ${activeDrawer === 'ai' ? 'active' : ''}`}
            onClick={() => {
              setOpenMenu(null);
              setActiveDrawer((d) => (d === 'ai' ? null : 'ai'));
            }}
          >
            AI
          </button>

          {boardRole === 'owner' && (
            <button
              className="icon-btn"
              style={{ color: 'var(--danger)' }}
              onClick={() => void handleClearBoard()}
              title="Clear all objects (Owner only)"
            >
              Clear
            </button>
          )}

          <button
            className="icon-btn"
            onClick={() => setTheme((t) => (t === 'dark' ? 'light' : 'dark'))}
            title="Toggle dark/light mode"
          >
            {theme === 'dark' ? 'Light' : 'Dark'}
          </button>

          <button className="icon-btn" onClick={handleFitToScreen}>
            {zoomPct}%
          </button>
          {boardRole === 'owner' && (
            <div style={{ position: 'relative' }}>
              <button
                className="primary-btn"
                style={{ height: 32 }}
                onClick={() => setOpenMenu((m) => (m === 'share' ? null : 'share'))}
              >
                {shareMsg ?? 'Share'}
              </button>
              {openMenu === 'share' && (
                <div
                  className="floating-panel"
                  style={{
                    position: 'absolute',
                    top: 40,
                    right: 0,
                    padding: 10,
                    minWidth: 260,
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 6,
                  }}
                >
                  <div style={{ fontSize: 11, fontWeight: 600, color: 'var(--muted)' }}>
                    Invite by email
                  </div>
                  <form
                    onSubmit={(e) => void handleInviteByEmail(e)}
                    style={{ display: 'flex', flexDirection: 'column', gap: 6 }}
                  >
                    <input
                      type="email"
                      required
                      placeholder="teammate@example.com"
                      value={inviteEmail}
                      onChange={(e) => setInviteEmail(e.target.value)}
                      style={{
                        padding: '6px 8px',
                        borderRadius: 6,
                        border: '1px solid var(--border)',
                        background: 'var(--surface)',
                        color: 'var(--text)',
                        fontSize: 12,
                      }}
                    />
                    <div style={{ display: 'flex', gap: 6 }}>
                      <select
                        value={inviteRole}
                        onChange={(e) => setInviteRole(e.target.value as 'editor' | 'commenter' | 'viewer')}
                        style={{
                          flex: 1,
                          padding: '5px 6px',
                          borderRadius: 6,
                          border: '1px solid var(--border)',
                          background: 'var(--surface)',
                          color: 'var(--text)',
                          fontSize: 12,
                        }}
                      >
                        <option value="editor">Editor</option>
                        <option value="commenter">Commenter</option>
                        <option value="viewer">Viewer</option>
                      </select>
                      <button className="primary-btn" type="submit" style={{ height: 30, padding: '0 12px', fontSize: 12 }}>
                        Invite
                      </button>
                    </div>
                    {inviteMsg && (
                      <div style={{ fontSize: 11, color: 'var(--accent)' }}>{inviteMsg}</div>
                    )}
                  </form>

                  <div style={{ height: 1, background: 'var(--border)', margin: '2px 0' }} />
                  <div style={{ fontSize: 11, fontWeight: 600, color: 'var(--muted)' }}>
                    Copy share link
                  </div>
                  <button
                    className="icon-btn"
                    style={{ justifyContent: 'space-between' }}
                    onClick={() => void handleShare('editor')}
                  >
                    <span>Editor</span>
                    <span style={{ fontSize: 11, color: 'var(--muted)' }}>Edit + comment</span>
                  </button>
                  <button
                    className="icon-btn"
                    style={{ justifyContent: 'space-between' }}
                    onClick={() => void handleShare('commenter')}
                  >
                    <span>Commenter</span>
                    <span style={{ fontSize: 11, color: 'var(--muted)' }}>View + comment</span>
                  </button>
                  <button
                    className="icon-btn"
                    style={{ justifyContent: 'space-between' }}
                    onClick={() => void handleShare('viewer')}
                  >
                    <span>Viewer</span>
                    <span style={{ fontSize: 11, color: 'var(--muted)' }}>Read-only</span>
                  </button>
                </div>
              )}
            </div>
          )}
        </div>
      </div>

      {/* Left Toolbar */}
      <div
        className="floating-panel"
        style={{
          position: 'fixed',
          left: 12,
          top: '50%',
          transform: 'translateY(-50%)',
          padding: 6,
          display: 'flex',
          flexDirection: 'column',
          gap: 4,
          zIndex: 20,
        }}
      >
        {TOOL_BUTTONS.map((btn) => (
          <button
            key={btn.tool}
            className={`icon-btn ${tool === btn.tool ? 'active' : ''}`}
            onClick={() => setTool(btn.tool)}
            title={`${btn.label} (${btn.key})`}
            style={{ justifyContent: 'space-between', minWidth: 88 }}
          >
            <span>{btn.label}</span>
            <span style={{ fontSize: 11, color: 'var(--muted)' }}>{btn.key}</span>
          </button>
        ))}
      </div>

      {/* Selection Bar */}
      {selectedCount > 0 && (
        <div
          className="floating-panel"
          style={{
            position: 'fixed',
            bottom: 18,
            left: '50%',
            transform: 'translateX(-50%)',
            display: 'flex',
            alignItems: 'center',
            gap: 8,
            padding: '6px 12px',
            zIndex: 20,
          }}
        >
          <span style={{ fontSize: 12, fontWeight: 600 }}>{selectedCount} selected</span>
          {STICKY_COLORS.map((c) => (
            <button
              key={c}
              onClick={() => handleApplyColor(c)}
              style={{
                width: 20,
                height: 20,
                borderRadius: '50%',
                border: selectedColor === c ? '2px solid #2563eb' : '1px solid #cbd5e1',
                background: c,
              }}
              aria-label={`Color ${c}`}
            />
          ))}
          <button
            className="icon-btn"
            style={{ height: 28, padding: '0 8px' }}
            onClick={() => handleReorderLayer('up')}
            title="Bring Forward (move up)"
          >
            ↑ Up
          </button>
          <button
            className="icon-btn"
            style={{ height: 28, padding: '0 8px' }}
            onClick={() => handleReorderLayer('down')}
            title="Send Backward (move down)"
          >
            ↓ Down
          </button>
          <button
            className="icon-btn"
            style={{ color: 'var(--danger)' }}
            onClick={() => {
              collabRef.current?.deleteObjects(Array.from(selectedIdsRef.current));
              selectedIdsRef.current.clear();
              syncSelectionState();
            }}
          >
            Delete
          </button>
        </div>
      )}

      <SideDrawers
        boardId={boardId}
        activeTab={activeDrawer}
        onClose={() => setActiveDrawer(null)}
        selectedIds={Array.from(selectedIdsRef.current)}
        existingObjectIds={
          activeDrawer === 'comments'
            ? new Set(objectsByIdRef.current.keys())
            : new Set()
        }
        lastAiEventTick={aiEventTick}
      />

      {accessDenied && (
        <div
          style={{
            position: 'fixed',
            inset: 0,
            background: 'rgba(15, 23, 42, 0.55)',
            display: 'grid',
            placeItems: 'center',
            zIndex: 80,
          }}
        >
          <div className="floating-panel" style={{ padding: 24, maxWidth: 360, textAlign: 'center' }}>
            <div style={{ fontWeight: 700, marginBottom: 8 }}>No access to this board</div>
            <div style={{ fontSize: 13, color: 'var(--muted)', marginBottom: 16 }}>
              This board belongs to another account or share link. Sign in with an authorized account or reopen the share link.
            </div>
            <button className="primary-btn" onClick={onBack}>
              Back to Boards
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
