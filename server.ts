import express from 'express';
import http from 'node:http';
import path from 'node:path';
import crypto from 'node:crypto';
import fs from 'node:fs';
import { WebSocketServer, WebSocket } from 'ws';
import type { PeerInfo, DeviceRole } from './src/types/signaling.ts';
import type {
  CallInvite,
  ContactSearchResult,
  FriendEntry,
  FriendRequestEntry,
  FriendStatus,
  UserProfile,
} from './src/types/friends.ts';

interface StoredFriendRequest {
  fromUsername: string;
  toUsername: string;
  createdAt: number;
}

interface StoredFriendship {
  userA: string;
  userB: string;
  since: number;
}

interface FriendsStoreData {
  users: Record<string, UserProfile>;
  friendships: StoredFriendship[];
  requests: StoredFriendRequest[];
}

interface ClientContext {
  socket: WebSocket | null;
  peerId: string;
  roomId: string | null;
  username: string | null;
  httpQueue?: unknown[];
  lastSeenMs?: number;
}

const PORT = Number(process.env.PORT || 3000);
const IS_PROD = process.env.NODE_ENV === 'production';
const DATA_DIR = path.resolve(process.cwd(), 'data');
const STORE_PATH = path.join(DATA_DIR, 'friends-store.json');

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

function sanitizeUsername(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  return raw
    .trim()
    .toLowerCase()
    .replace(/^@+/, '')
    .replace(/[^a-z0-9_.]/g, '')
    .slice(0, 24);
}

function sanitizeRole(raw: unknown): DeviceRole {
  return raw === 'camera' ? 'camera' : 'viewer';
}

function deliverToClient(ctx: ClientContext, message: unknown): void {
  if (ctx.socket && ctx.socket.readyState === WebSocket.OPEN) {
    ctx.socket.send(JSON.stringify(message));
  } else if (ctx.httpQueue) {
    ctx.httpQueue.push(message);
    if (ctx.httpQueue.length > 200) {
      ctx.httpQueue.shift();
    }
  }
}

function sendJson(socket: WebSocket, message: unknown): void {
  if (socket.readyState === WebSocket.OPEN) {
    socket.send(JSON.stringify(message));
  }
}

function friendshipKey(a: string, b: string): [string, string] {
  return a < b ? [a, b] : [b, a];
}

function loadStore(): FriendsStoreData {
  try {
    if (fs.existsSync(STORE_PATH)) {
      const raw = fs.readFileSync(STORE_PATH, 'utf8');
      const parsed = JSON.parse(raw) as Partial<FriendsStoreData>;
      return {
        users: parsed.users && typeof parsed.users === 'object' ? parsed.users : {},
        friendships: Array.isArray(parsed.friendships) ? parsed.friendships : [],
        requests: Array.isArray(parsed.requests) ? parsed.requests : [],
      };
    }
  } catch (err) {
    console.warn('Could not read friends store, initializing fresh:', err);
  }
  return { users: {}, friendships: [], requests: [] };
}

function saveStore(store: FriendsStoreData): void {
  try {
    if (!fs.existsSync(DATA_DIR)) {
      fs.mkdirSync(DATA_DIR, { recursive: true });
    }
    const tmp = `${STORE_PATH}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(store, null, 2), 'utf8');
    fs.renameSync(tmp, STORE_PATH);
  } catch (err) {
    console.warn('Failed to persist friends store:', err);
  }
}

async function startServer(): Promise<void> {
  const app = express();
  app.use(express.json({ limit: '64kb' }));
  app.use('/api', (req, res, next) => {
    const origin = req.headers.origin;
    if (origin) {
      res.setHeader('Access-Control-Allow-Origin', origin);
      res.setHeader('Vary', 'Origin');
      res.setHeader('Access-Control-Allow-Methods', 'GET,POST,DELETE,OPTIONS');
      res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
    }
    if (req.method === 'OPTIONS') {
      res.status(204).end();
      return;
    }
    next();
  });

  const store = loadStore();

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
  const userSockets = new Map<string, Set<ClientContext>>();

  const httpClients = new Map<string, ClientContext>();

  function getUserPresence(username: string): { online: boolean; inCall: boolean; roomId: string | null } {
    const sockets = userSockets.get(username);
    if (!sockets || sockets.size === 0) {
      return { online: false, inCall: false, roomId: null };
    }
    let activeRoom: string | null = null;
    for (const ctx of sockets) {
      if (ctx.roomId) {
        activeRoom = ctx.roomId;
        break;
      }
    }
    return {
      online: true,
      inCall: Boolean(activeRoom),
      roomId: activeRoom,
    };
  }

  function notifyUser(username: string, message: unknown): boolean {
    const sockets = userSockets.get(username);
    if (!sockets || sockets.size === 0) return false;
    let delivered = false;
    for (const ctx of sockets) {
      if ((ctx.socket && ctx.socket.readyState === WebSocket.OPEN) || ctx.httpQueue) {
        deliverToClient(ctx, message);
        delivered = true;
      }
    }
    return delivered;
  }

  function getFriendUsernames(username: string): string[] {
    const list: string[] = [];
    for (const f of store.friendships) {
      if (f.userA === username) list.push(f.userB);
      else if (f.userB === username) list.push(f.userA);
    }
    return list;
  }

  function notifyFriendsOfPresence(username: string, reason: string): void {
    const friends = getFriendUsernames(username);
    for (const friendUsername of friends) {
      notifyUser(friendUsername, {
        type: 'friends:changed',
        payload: { reason },
      });
    }
  }

  function getRelationship(me: string, other: string): FriendStatus {
    const [a, b] = friendshipKey(me, other);
    if (store.friendships.some((f) => f.userA === a && f.userB === b)) {
      return 'friend';
    }
    if (store.requests.some((r) => r.fromUsername === me && r.toUsername === other)) {
      return 'outgoing_pending';
    }
    if (store.requests.some((r) => r.fromUsername === other && r.toUsername === me)) {
      return 'incoming_pending';
    }
    return 'none';
  }

  function buildFriendsPayload(username: string) {
    const user = store.users[username];
    if (!user) return null;

    const friends: FriendEntry[] = [];
    for (const f of store.friendships) {
      const friendName = f.userA === username ? f.userB : f.userB === username ? f.userA : '';
      if (!friendName) continue;
      const profile = store.users[friendName];
      if (!profile) continue;
      const presence = getUserPresence(friendName);
      friends.push({
        username: profile.username,
        displayName: profile.displayName,
        online: presence.online,
        inCall: presence.inCall,
        roomId: presence.roomId,
        since: f.since,
      });
    }
    friends.sort((a, b) => Number(b.online) - Number(a.online) || a.displayName.localeCompare(b.displayName));

    const incomingRequests: FriendRequestEntry[] = store.requests
      .filter((r) => r.toUsername === username && Boolean(store.users[r.fromUsername]))
      .map((r) => ({
        fromUsername: r.fromUsername,
        fromDisplayName: store.users[r.fromUsername].displayName,
        toUsername: r.toUsername,
        toDisplayName: user.displayName,
        createdAt: r.createdAt,
      }));

    const outgoingRequests: FriendRequestEntry[] = store.requests
      .filter((r) => r.fromUsername === username && Boolean(store.users[r.toUsername]))
      .map((r) => ({
        fromUsername: r.fromUsername,
        fromDisplayName: user.displayName,
        toUsername: r.toUsername,
        toDisplayName: store.users[r.toUsername].displayName,
        createdAt: r.createdAt,
      }));

    return { user, friends, incomingRequests, outgoingRequests };
  }

  app.get('/api/health', (_req, res) => {
    res.json({ ok: true, rooms: rooms.size, users: Object.keys(store.users).length });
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

  // Register or sign into a persistent profile by unique @username
  app.post('/api/users/auth', (req, res) => {
    const username = sanitizeUsername(req.body?.username);
    const displayName = sanitizeName(req.body?.displayName || username);
    if (username.length < 3) {
      res.status(400).json({ error: 'Username must be at least 3 letters or numbers (a-z, 0-9, _).' });
      return;
    }

    const now = Date.now();
    const existing = store.users[username];
    const user: UserProfile = existing
      ? {
          ...existing,
          displayName: req.body?.displayName ? displayName : existing.displayName,
          lastSeenAt: now,
        }
      : {
          username,
          displayName,
          createdAt: now,
          lastSeenAt: now,
        };

    store.users[username] = user;
    saveStore(store);

    const state = buildFriendsPayload(username);
    res.json(state);
  });

  // Search contacts by username or display name
  app.get('/api/users/search', (req, res) => {
    const q = sanitizeUsername(req.query.q ?? '');
    const rawQuery = typeof req.query.q === 'string' ? req.query.q.trim().toLowerCase() : '';
    const me = sanitizeUsername(req.query.me ?? '');

    if (!rawQuery || rawQuery.length < 1) {
      // Return recent/online discoverable contacts when query is empty
      const contacts: ContactSearchResult[] = Object.values(store.users)
        .filter((u) => u.username !== me)
        .slice(0, 20)
        .map((u) => {
          const presence = getUserPresence(u.username);
          return {
            username: u.username,
            displayName: u.displayName,
            online: presence.online,
            inCall: presence.inCall,
            roomId: presence.roomId,
            relationship: me ? getRelationship(me, u.username) : 'none',
          };
        });
      res.json({ contacts });
      return;
    }

    const contacts: ContactSearchResult[] = Object.values(store.users)
      .filter((u) => {
        if (u.username === me) return false;
        return (
          (q && u.username.includes(q)) ||
          u.displayName.toLowerCase().includes(rawQuery)
        );
      })
      .sort((a, b) => {
        const aExact = a.username === q ? 1 : 0;
        const bExact = b.username === q ? 1 : 0;
        if (aExact !== bExact) return bExact - aExact;
        const aStarts = q && a.username.startsWith(q) ? 1 : 0;
        const bStarts = q && b.username.startsWith(q) ? 1 : 0;
        return bStarts - aStarts || a.username.localeCompare(b.username);
      })
      .slice(0, 25)
      .map((u) => {
        const presence = getUserPresence(u.username);
        return {
          username: u.username,
          displayName: u.displayName,
          online: presence.online,
          inCall: presence.inCall,
          roomId: presence.roomId,
          relationship: me ? getRelationship(me, u.username) : 'none',
        };
      });

    res.json({ contacts });
  });

  app.get('/api/friends', (req, res) => {
    const username = sanitizeUsername(req.query.username ?? '');
    if (!username || !store.users[username]) {
      res.status(404).json({ error: 'User profile not found.' });
      return;
    }
    res.json(buildFriendsPayload(username));
  });

  app.post('/api/friends/request', (req, res) => {
    const fromUsername = sanitizeUsername(req.body?.fromUsername);
    const toUsername = sanitizeUsername(req.body?.toUsername);

    if (!fromUsername || !toUsername || !store.users[fromUsername] || !store.users[toUsername]) {
      res.status(404).json({ error: 'Contact username not found.' });
      return;
    }
    if (fromUsername === toUsername) {
      res.status(400).json({ error: 'You cannot add yourself as a friend.' });
      return;
    }

    const [a, b] = friendshipKey(fromUsername, toUsername);
    if (store.friendships.some((f) => f.userA === a && f.userB === b)) {
      res.json({ status: 'already_friends', state: buildFriendsPayload(fromUsername) });
      return;
    }

    // Check if the other person already sent us a request -> mutual auto-accept
    const reverseIdx = store.requests.findIndex(
      (r) => r.fromUsername === toUsername && r.toUsername === fromUsername,
    );
    if (reverseIdx !== -1) {
      store.requests.splice(reverseIdx, 1);
      store.friendships.push({ userA: a, userB: b, since: Date.now() });
      saveStore(store);
      notifyUser(fromUsername, { type: 'friends:changed', payload: { reason: 'accepted' } });
      notifyUser(toUsername, { type: 'friends:changed', payload: { reason: 'accepted' } });
      res.json({ status: 'accepted', state: buildFriendsPayload(fromUsername) });
      return;
    }

    const exists = store.requests.some(
      (r) => r.fromUsername === fromUsername && r.toUsername === toUsername,
    );
    if (!exists) {
      store.requests.push({
        fromUsername,
        toUsername,
        createdAt: Date.now(),
      });
      saveStore(store);
      notifyUser(toUsername, { type: 'friends:changed', payload: { reason: 'request' } });
    }

    res.json({ status: 'pending', state: buildFriendsPayload(fromUsername) });
  });

  app.post('/api/friends/respond', (req, res) => {
    const username = sanitizeUsername(req.body?.username);
    const fromUsername = sanitizeUsername(req.body?.fromUsername);
    const action = req.body?.action === 'accept' ? 'accept' : 'decline';

    if (!username || !fromUsername || !store.users[username]) {
      res.status(404).json({ error: 'User not found.' });
      return;
    }

    const idx = store.requests.findIndex(
      (r) => r.fromUsername === fromUsername && r.toUsername === username,
    );
    if (idx === -1) {
      res.status(404).json({ error: 'Friend request no longer pending.' });
      return;
    }

    store.requests.splice(idx, 1);
    if (action === 'accept') {
      const [a, b] = friendshipKey(username, fromUsername);
      if (!store.friendships.some((f) => f.userA === a && f.userB === b)) {
        store.friendships.push({ userA: a, userB: b, since: Date.now() });
      }
    }
    saveStore(store);

    notifyUser(username, { type: 'friends:changed', payload: { reason: action } });
    notifyUser(fromUsername, { type: 'friends:changed', payload: { reason: action } });
    res.json(buildFriendsPayload(username));
  });

  app.delete('/api/friends/:friendUsername', (req, res) => {
    const username = sanitizeUsername(req.query.username ?? '');
    const friendUsername = sanitizeUsername(req.params.friendUsername);
    if (!username || !friendUsername) {
      res.status(400).json({ error: 'Missing username.' });
      return;
    }
    const [a, b] = friendshipKey(username, friendUsername);
    store.friendships = store.friendships.filter((f) => !(f.userA === a && f.userB === b));
    store.requests = store.requests.filter(
      (r) =>
        !(
          (r.fromUsername === username && r.toUsername === friendUsername) ||
          (r.fromUsername === friendUsername && r.toUsername === username)
        ),
    );
    saveStore(store);

    notifyUser(username, { type: 'friends:changed', payload: { reason: 'removed' } });
    notifyUser(friendUsername, { type: 'friends:changed', payload: { reason: 'removed' } });
    res.json(buildFriendsPayload(username));
  });

  app.post('/api/calls/invite', (req, res) => {
    const fromUsername = sanitizeUsername(req.body?.fromUsername);
    const toUsername = sanitizeUsername(req.body?.toUsername);
    const roomId = sanitizeRoomId(req.body?.roomId);

    const fromUser = store.users[fromUsername];
    const toUser = store.users[toUsername];
    if (!fromUser || !toUser || roomId.length < 2) {
      res.status(400).json({ error: 'Invalid call invite parameters.' });
      return;
    }

    const invite: CallInvite = {
      inviteId: crypto.randomUUID(),
      roomId,
      fromUsername,
      fromDisplayName: fromUser.displayName,
      toUsername,
      createdAt: Date.now(),
    };

    const delivered = notifyUser(toUsername, {
      type: 'call:incoming',
      payload: { invite },
    });

    res.json({ delivered, invite });
  });

  // HTTP signaling fallback endpoints (used automatically if WebSocket /ws is blocked)
  app.post('/api/signal/session', (req, res) => {
    const peerId = crypto.randomUUID();
    const ctx: ClientContext = {
      socket: null,
      peerId,
      roomId: null,
      username: null,
      httpQueue: [],
      lastSeenMs: Date.now(),
    };
    httpClients.set(peerId, ctx);
    res.json({ peerId });
  });

  app.get('/api/signal/poll', (req, res) => {
    const peerId = typeof req.query.peerId === 'string' ? req.query.peerId : '';
    const ctx = httpClients.get(peerId);
    if (!ctx) {
      res.status(404).json({ error: 'Session expired' });
      return;
    }
    ctx.lastSeenMs = Date.now();
    const messages = ctx.httpQueue ? ctx.httpQueue.splice(0, ctx.httpQueue.length) : [];
    res.json({ messages });
  });

  app.post('/api/signal/send', (req, res) => {
    const peerId = typeof req.body?.peerId === 'string' ? req.body.peerId : '';
    const ctx = httpClients.get(peerId);
    if (!ctx) {
      res.status(404).json({ error: 'Session expired' });
      return;
    }
    ctx.lastSeenMs = Date.now();
    const msg = req.body?.message;
    if (!msg || typeof msg !== 'object') {
      res.status(400).json({ error: 'Invalid message' });
      return;
    }
    handleSignalingMessage(ctx, msg as Record<string, unknown>);
    res.json({ ok: true });
  });

  app.post('/api/signal/leave', (req, res) => {
    const peerId = typeof req.body?.peerId === 'string' ? req.body.peerId : '';
    const ctx = httpClients.get(peerId);
    if (ctx) {
      cleanupClient(ctx);
      httpClients.delete(peerId);
    }
    res.json({ ok: true });
  });

  // Clean up stale HTTP fallback sessions that stopped polling
  setInterval(() => {
    const cutoff = Date.now() - 20000;
    for (const [peerId, ctx] of httpClients.entries()) {
      if ((ctx.lastSeenMs ?? 0) < cutoff) {
        cleanupClient(ctx);
        httpClients.delete(peerId);
      }
    }
  }, 8000);

  const server = http.createServer(app);
  const wss = new WebSocketServer({
    server,
    path: '/ws',
    maxPayload: 64 * 1024,
  });

  function bindPresenceUsername(ctx: ClientContext, username: string, displayName: string): void {
    const clean = sanitizeUsername(username);
    if (!clean) return;
    if (ctx.username && ctx.username !== clean) {
      const prevSet = userSockets.get(ctx.username);
      prevSet?.delete(ctx);
      if (prevSet && prevSet.size === 0) {
        userSockets.delete(ctx.username);
        notifyFriendsOfPresence(ctx.username, 'presence');
      }
    }

    ctx.username = clean;
    if (!store.users[clean]) {
      store.users[clean] = {
        username: clean,
        displayName: sanitizeName(displayName || clean),
        createdAt: Date.now(),
        lastSeenAt: Date.now(),
      };
      saveStore(store);
    } else {
      store.users[clean].lastSeenAt = Date.now();
    }

    let set = userSockets.get(clean);
    if (!set) {
      set = new Set();
      userSockets.set(clean, set);
    }
    set.add(ctx);
    notifyFriendsOfPresence(clean, 'presence');
  }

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
        deliverToClient(entry.client, {
          type: 'peer:left',
          payload: { peerId: ctx.peerId },
        });
      }
      if (room.size === 0) {
        rooms.delete(ctx.roomId);
      }
    }
    ctx.roomId = null;
    if (ctx.username) {
      notifyFriendsOfPresence(ctx.username, 'presence');
    }
  }

  function cleanupClient(ctx: ClientContext): void {
    removePeerFromRoom(ctx);
    if (ctx.username) {
      const set = userSockets.get(ctx.username);
      set?.delete(ctx);
      if (set && set.size === 0) {
        userSockets.delete(ctx.username);
        notifyFriendsOfPresence(ctx.username, 'presence');
      }
    }
  }

  function handleSignalingMessage(ctx: ClientContext, msg: Record<string, unknown>): void {
    const type = msg.type;
    if (type === 'ping') {
      deliverToClient(ctx, { type: 'pong' });
      return;
    }

    const payload = (msg.payload && typeof msg.payload === 'object'
      ? msg.payload
      : {}) as Record<string, unknown>;

    if (type === 'auth:presence') {
      const username = sanitizeUsername(payload.username);
      const displayName = sanitizeName(payload.displayName || username);
      if (username.length >= 3) {
        bindPresenceUsername(ctx, username, displayName);
      }
      return;
    }

    if (type === 'call:invite') {
      if (!ctx.username) return;
      const toUsername = sanitizeUsername(payload.toUsername);
      const roomId = sanitizeRoomId(payload.roomId || ctx.roomId || '');
      const fromUser = store.users[ctx.username];
      if (!toUsername || !fromUser || roomId.length < 2) return;
      const invite: CallInvite = {
        inviteId: crypto.randomUUID(),
        roomId,
        fromUsername: ctx.username,
        fromDisplayName: fromUser.displayName,
        toUsername,
        createdAt: Date.now(),
      };
      notifyUser(toUsername, { type: 'call:incoming', payload: { invite } });
      return;
    }

    if (type === 'call:decline') {
      if (!ctx.username) return;
      const toUsername = sanitizeUsername(payload.toUsername);
      const roomId = sanitizeRoomId(payload.roomId);
      if (toUsername && roomId) {
        notifyUser(toUsername, {
          type: 'call:declined',
          payload: { byUsername: ctx.username, roomId },
        });
      }
      return;
    }

    if (type === 'join') {
      const roomId = sanitizeRoomId(payload.roomId);
      if (roomId.length < 2) {
        deliverToClient(ctx, {
          type: 'error',
          payload: { message: 'Room code must be at least 2 alphanumeric characters.' },
        });
        return;
      }

      if (ctx.roomId && ctx.roomId !== roomId) {
        removePeerFromRoom(ctx);
      }

      const joinUsername = sanitizeUsername(payload.username);
      if (joinUsername.length >= 3) {
        bindPresenceUsername(ctx, joinUsername, sanitizeName(payload.name));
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
        username: joinUsername || ctx.username || undefined,
        role: sanitizeRole(payload.role),
        hasVideo: Boolean(payload.hasVideo),
        hasAudio: Boolean(payload.hasAudio),
        joinedAt: Date.now(),
      };

      ctx.roomId = roomId;
      room.set(ctx.peerId, { peer, client: ctx });

      const allPeers = Array.from(room.values()).map((entry) => entry.peer);
      deliverToClient(ctx, {
        type: 'room:state',
        payload: {
          selfId: ctx.peerId,
          roomId,
          peers: allPeers,
        },
      });

      for (const entry of room.values()) {
        if (entry.peer.peerId !== ctx.peerId) {
          deliverToClient(entry.client, {
            type: 'peer:joined',
            payload: { peer },
          });
        }
      }

      if (ctx.username) {
        notifyFriendsOfPresence(ctx.username, 'presence');
      }
      return;
    }

    if (!ctx.roomId) {
      deliverToClient(ctx, { type: 'error', payload: { message: 'Join a room first.' } });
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
          deliverToClient(other.client, {
            type: 'peer:updated',
            payload: { peer: entry.peer },
          });
        }
      }
      return;
    }

    if (type === 'snapshot:share') {
      const dataUrl = typeof payload.dataUrl === 'string' ? payload.dataUrl : '';
      const senderName = typeof payload.senderName === 'string' ? payload.senderName : 'Sender';
      if (!dataUrl) return;
      for (const other of room.values()) {
        if (other.peer.peerId !== ctx.peerId) {
          deliverToClient(other.client, {
            type: 'snapshot:shared',
            payload: { dataUrl, senderName, fromPeerId: ctx.peerId },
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
        deliverToClient(targetEntry.client, {
          type: 'rtc:offer',
          payload: { fromPeerId: ctx.peerId, sdp: payload.sdp },
        });
      } else if (type === 'rtc:answer' && payload.sdp) {
        deliverToClient(targetEntry.client, {
          type: 'rtc:answer',
          payload: { fromPeerId: ctx.peerId, sdp: payload.sdp },
        });
      } else if (type === 'rtc:ice' && payload.candidate) {
        deliverToClient(targetEntry.client, {
          type: 'rtc:ice',
          payload: { fromPeerId: ctx.peerId, candidate: payload.candidate },
        });
      }
    }
  }

  wss.on('connection', (socket) => {
    const ctx: ClientContext = {
      socket,
      peerId: crypto.randomUUID(),
      roomId: null,
      username: null,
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
      handleSignalingMessage(ctx, msg);
    });

    const onSocketDone = () => cleanupClient(ctx);
    socket.on('close', onSocketDone);
    socket.on('error', onSocketDone);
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
