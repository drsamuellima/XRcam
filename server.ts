import express from 'express';
import http from 'node:http';
import path from 'node:path';
import crypto from 'node:crypto';
import fs from 'node:fs';
import { WebSocketServer, WebSocket } from 'ws';
import type { PeerInfo, DeviceRole } from './src/types/signaling.ts';

interface ClientContext {
  socket: WebSocket;
  peerId: string;
  roomId: string | null;
}

const PORT = Number(process.env.PORT || 3000);
const IS_PROD = process.env.NODE_ENV === 'production';

function sanitizeRoomId(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  return raw
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9-]/g, '')
    .slice(0, 24);
}

function sanitizeName(raw: unknown): string {
  if (typeof raw !== 'string') return 'Participant';
  const cleaned = raw.trim().replace(/[\r\n\t]+/g, ' ').slice(0, 32);
  return cleaned || 'Participant';
}

function sanitizeRole(raw: unknown): DeviceRole {
  return raw === 'camera' ? 'camera' : 'viewer';
}

function sendJson(socket: WebSocket, message: unknown): void {
  if (socket.readyState === WebSocket.OPEN) {
    socket.send(JSON.stringify(message));
  }
}

async function startServer(): Promise<void> {
  const app = express();
  app.use(express.json({ limit: '64kb' }));

  const wasmDir = path.resolve(
    process.cwd(),
    'node_modules/@mediapipe/tasks-vision/wasm',
  );
  if (fs.existsSync(wasmDir)) {
    app.use(
      '/mediapipe-wasm',
      express.static(wasmDir, {
        maxAge: '1d',
        setHeaders(res, filePath) {
          if (filePath.endsWith('.wasm')) {
            res.setHeader('Content-Type', 'application/wasm');
          }
        },
      }),
    );
  }

  const rooms = new Map<string, Map<string, { peer: PeerInfo; client: ClientContext }>>();

  app.get('/api/health', (_req, res) => {
    res.json({ ok: true, rooms: rooms.size });
  });

  app.get('/api/rooms/:roomId', (req, res) => {
    const roomId = sanitizeRoomId(req.params.roomId);
    if (roomId.length < 2) {
      res.status(400).json({ error: 'Invalid room ID' });
      return;
    }
    const room = rooms.get(roomId);
    const peers = room ? Array.from(room.values()).map((entry) => entry.peer) : [];
    res.json({ roomId, peers });
  });

  const server = http.createServer(app);
  const wss = new WebSocketServer({
    server,
    path: '/ws',
    maxPayload: 64 * 1024,
  });

  function removePeerFromRoom(ctx: ClientContext): void {
    if (!ctx.roomId) return;
    const room = rooms.get(ctx.roomId);
    if (!room) {
      ctx.roomId = null;
      return;
    }
    const existed = room.delete(ctx.peerId);
    if (existed) {
      for (const entry of room.values()) {
        sendJson(entry.client.socket, {
          type: 'peer:left',
          payload: { peerId: ctx.peerId },
        });
      }
      if (room.size === 0) {
        rooms.delete(ctx.roomId);
      }
    }
    ctx.roomId = null;
  }

  wss.on('connection', (socket) => {
    const ctx: ClientContext = {
      socket,
      peerId: crypto.randomUUID(),
      roomId: null,
    };

    socket.on('message', (rawData) => {
      let msg: Record<string, unknown>;
      try {
        const parsed = JSON.parse(rawData.toString('utf8'));
        if (!parsed || typeof parsed !== 'object') return;
        msg = parsed as Record<string, unknown>;
      } catch {
        sendJson(socket, { type: 'error', payload: { message: 'Invalid JSON payload' } });
        return;
      }

      const type = msg.type;
      if (type === 'ping') {
        sendJson(socket, { type: 'pong' });
        return;
      }

      const payload = (msg.payload && typeof msg.payload === 'object'
        ? msg.payload
        : {}) as Record<string, unknown>;

      if (type === 'join') {
        const roomId = sanitizeRoomId(payload.roomId);
        if (roomId.length < 2) {
          sendJson(socket, {
            type: 'error',
            payload: { message: 'Room code must be at least 2 alphanumeric characters.' },
          });
          return;
        }

        if (ctx.roomId && ctx.roomId !== roomId) {
          removePeerFromRoom(ctx);
        }

        let room = rooms.get(roomId);
        if (!room) {
          room = new Map();
          rooms.set(roomId, room);
        }

        const peer: PeerInfo = {
          peerId: ctx.peerId,
          roomId,
          name: sanitizeName(payload.name),
          role: sanitizeRole(payload.role),
          hasVideo: Boolean(payload.hasVideo),
          hasAudio: Boolean(payload.hasAudio),
          joinedAt: Date.now(),
        };

        ctx.roomId = roomId;
        room.set(ctx.peerId, { peer, client: ctx });

        const allPeers = Array.from(room.values()).map((entry) => entry.peer);
        sendJson(socket, {
          type: 'room:state',
          payload: {
            selfId: ctx.peerId,
            roomId,
            peers: allPeers,
          },
        });

        for (const entry of room.values()) {
          if (entry.peer.peerId !== ctx.peerId) {
            sendJson(entry.client.socket, {
              type: 'peer:joined',
              payload: { peer },
            });
          }
        }
        return;
      }

      if (!ctx.roomId) {
        sendJson(socket, { type: 'error', payload: { message: 'Join a room first.' } });
        return;
      }

      const room = rooms.get(ctx.roomId);
      if (!room) return;

      if (type === 'update') {
        const entry = room.get(ctx.peerId);
        if (!entry) return;
        if (typeof payload.hasVideo === 'boolean') {
          entry.peer.hasVideo = payload.hasVideo;
        }
        if (typeof payload.hasAudio === 'boolean') {
          entry.peer.hasAudio = payload.hasAudio;
        }
        if (typeof payload.name === 'string') {
          entry.peer.name = sanitizeName(payload.name);
        }
        for (const other of room.values()) {
          if (other.peer.peerId !== ctx.peerId) {
            sendJson(other.client.socket, {
              type: 'peer:updated',
              payload: { peer: entry.peer },
            });
          }
        }
        return;
      }

      if (type === 'rtc:offer' || type === 'rtc:answer' || type === 'rtc:ice') {
        const targetPeerId = typeof payload.targetPeerId === 'string' ? payload.targetPeerId : '';
        if (!targetPeerId || targetPeerId === ctx.peerId) return;
        const targetEntry = room.get(targetPeerId);
        if (!targetEntry) return;

        if (type === 'rtc:offer' && payload.sdp) {
          sendJson(targetEntry.client.socket, {
            type: 'rtc:offer',
            payload: { fromPeerId: ctx.peerId, sdp: payload.sdp },
          });
        } else if (type === 'rtc:answer' && payload.sdp) {
          sendJson(targetEntry.client.socket, {
            type: 'rtc:answer',
            payload: { fromPeerId: ctx.peerId, sdp: payload.sdp },
          });
        } else if (type === 'rtc:ice' && payload.candidate) {
          sendJson(targetEntry.client.socket, {
            type: 'rtc:ice',
            payload: { fromPeerId: ctx.peerId, candidate: payload.candidate },
          });
        }
      }
    });

    socket.on('close', () => {
      removePeerFromRoom(ctx);
    });

    socket.on('error', () => {
      removePeerFromRoom(ctx);
    });
  });

  if (IS_PROD) {
    const distDir = path.resolve(process.cwd(), 'dist');
    app.use(express.static(distDir));
    app.get('/{*splat}', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  } else {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: {
        middlewareMode: true,
        hmr: false,
      },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  }

  server.listen(PORT, '0.0.0.0', () => {
    console.log(`PresenceCall XR server listening on http://0.0.0.0:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
