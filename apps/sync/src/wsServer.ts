import type { IncomingMessage } from 'node:http';
import type { Duplex } from 'node:stream';
import { WebSocketServer, type WebSocket } from 'ws';
import * as decoding from 'lib0/decoding';
import * as encoding from 'lib0/encoding';
import * as syncProtocol from 'y-protocols/sync';
import {
  applyAwarenessUpdate,
  encodeAwarenessUpdate,
  removeAwarenessStates,
} from 'y-protocols/awareness';
import { canEditBoard, WS_MESSAGE_TYPE, type BoardRole } from '@mirro/shared';
import { resolveBoardRole, verifyJwt } from './auth.js';
import type { ClientConnection, DocManager } from './docManager.js';

const MAX_WS_PAYLOAD_BYTES = 1024 * 1024; // 1MB

function rejectUpgrade(socket: Duplex, status: number, message: string): void {
  socket.write(`HTTP/1.1 ${status} ${message}\r\nConnection: close\r\n\r\n`);
  socket.destroy();
}

export function attachWsServer(
  httpServer: import('node:http').Server,
  docManager: DocManager,
): WebSocketServer {
  const wss = new WebSocketServer({
    noServer: true,
    maxPayload: MAX_WS_PAYLOAD_BYTES,
  });

  httpServer.on('upgrade', async (req: IncomingMessage, socket: Duplex, head: Buffer) => {
    try {
      const url = new URL(req.url ?? '/', 'http://localhost');
      const match = /^\/ws\/([^/]+)$/.exec(url.pathname);
      if (!match) {
        rejectUpgrade(socket, 404, 'Not Found');
        return;
      }

      const boardId = decodeURIComponent(match[1]!);
      const token = url.searchParams.get('token');
      if (!token) {
        rejectUpgrade(socket, 401, 'Unauthorized');
        return;
      }

      const user = await verifyJwt(token);
      const role = await resolveBoardRole(user, boardId);
      if (!role) {
        rejectUpgrade(socket, 403, 'Forbidden');
        return;
      }

      wss.handleUpgrade(req, socket, head, (ws) => {
        void handleConnection(ws, docManager, boardId, user.sub, role);
      });
    } catch {
      rejectUpgrade(socket, 401, 'Unauthorized');
    }
  });

  return wss;
}

async function handleConnection(
  ws: WebSocket,
  docManager: DocManager,
  boardId: string,
  userId: string,
  role: BoardRole,
): Promise<void> {
  const board = await docManager.getOrLoadBoard(boardId);
  const conn: ClientConnection = {
    socket: ws,
    userId,
    role,
    controlledClientIds: new Set<number>(),
  };
  board.connections.add(conn);

  // Send initial SyncStep1 so client can request/send missing updates
  const syncEncoder = encoding.createEncoder();
  encoding.writeVarUint(syncEncoder, WS_MESSAGE_TYPE.SYNC);
  syncProtocol.writeSyncStep1(syncEncoder, board.doc);
  ws.send(encoding.toUint8Array(syncEncoder));

  // Send existing awareness states
  const states = board.awareness.getStates();
  if (states.size > 0) {
    const awareEncoder = encoding.createEncoder();
    encoding.writeVarUint(awareEncoder, WS_MESSAGE_TYPE.AWARENESS);
    encoding.writeVarUint8Array(
      awareEncoder,
      encodeAwarenessUpdate(board.awareness, Array.from(states.keys())),
    );
    ws.send(encoding.toUint8Array(awareEncoder));
  }

  ws.on('message', (data: Buffer | ArrayBuffer | Buffer[]) => {
    try {
      const raw = Buffer.isBuffer(data)
        ? new Uint8Array(data.buffer, data.byteOffset, data.byteLength)
        : data instanceof ArrayBuffer
          ? new Uint8Array(data)
          : new Uint8Array(Buffer.concat(data));

      const decoder = decoding.createDecoder(raw);
      const messageType = decoding.readVarUint(decoder);

      if (messageType === WS_MESSAGE_TYPE.SYNC) {
        const encoder = encoding.createEncoder();
        encoding.writeVarUint(encoder, WS_MESSAGE_TYPE.SYNC);

        // Peek sync sub-message type to enforce RBAC BEFORE touching Y.Doc
        const subDecoder = decoding.createDecoder(decoding.readTailAsUint8Array(decoder));
        const syncMsgType = decoding.readVarUint(subDecoder);

        if (syncMsgType === syncProtocol.messageYjsSyncStep1) {
          // ALWAYS serve SyncStep1 responses so viewer/commenter receive live state
          syncProtocol.readSyncStep1(subDecoder, encoder, board.doc);
          if (encoding.length(encoder) > 1) {
            ws.send(encoding.toUint8Array(encoder));
          }
          return;
        }

        if (
          syncMsgType === syncProtocol.messageYjsSyncStep2 ||
          syncMsgType === syncProtocol.messageYjsUpdate
        ) {
          // Drop write frames from viewer/commenter before touching Y.Doc
          if (!canEditBoard(conn.role)) {
            return;
          }
          const origin = `ws:${conn.userId}`;
          if (syncMsgType === syncProtocol.messageYjsSyncStep2) {
            syncProtocol.readSyncStep2(
              decoding.createDecoder(raw.subarray(1)),
              board.doc,
              origin,
            );
          } else {
            syncProtocol.readUpdate(
              decoding.createDecoder(raw.subarray(1)),
              board.doc,
              origin,
            );
          }
        }
        return;
      }

      if (messageType === WS_MESSAGE_TYPE.AWARENESS) {
        const update = decoding.readVarUint8Array(decoder);
        // Track client IDs controlled by this socket for cleanup on close
        const awareDecoder = decoding.createDecoder(update);
        const count = decoding.readVarUint(awareDecoder);
        for (let i = 0; i < count; i++) {
          const clientId = decoding.readVarUint(awareDecoder);
          decoding.readVarUint(awareDecoder); // clock
          const state = decoding.readVarString(awareDecoder);
          if (state === 'null') {
            conn.controlledClientIds.delete(clientId);
          } else {
            conn.controlledClientIds.add(clientId);
          }
        }
        applyAwarenessUpdate(board.awareness, update, `ws:${conn.userId}`);
      }
    } catch (err) {
      console.error(`WS message handling error for board ${boardId}:`, err);
    }
  });

  ws.on('close', () => {
    board.connections.delete(conn);
    if (conn.controlledClientIds.size > 0) {
      removeAwarenessStates(
        board.awareness,
        Array.from(conn.controlledClientIds),
        'disconnect',
      );
      conn.controlledClientIds.clear();
    }
  });

  ws.on('error', () => {
    board.connections.delete(conn);
  });
}
