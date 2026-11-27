import type { Room } from 'trystero';
import type {
  ClientToServerMessage,
  DeviceRole,
  PeerInfo,
  ServerToClientMessage,
  SignalingUpdatePayload,
} from '../types/signaling';
import { getApiUrl, getWsUrl } from '../utils/serverUrl';

export interface SignalingEvents {
  onConnected?: () => void;
  onDisconnected?: () => void;
  onRoomState?: (selfId: string, roomId: string, peers: PeerInfo[]) => void;
  onPeerJoined?: (peer: PeerInfo) => void;
  onPeerUpdated?: (peer: PeerInfo) => void;
  onPeerLeft?: (peerId: string) => void;
  onOffer?: (fromPeerId: string, sdp: RTCSessionDescriptionInit) => void;
  onAnswer?: (fromPeerId: string, sdp: RTCSessionDescriptionInit) => void;
  onIceCandidate?: (fromPeerId: string, candidate: RTCIceCandidateInit) => void;
  onSnapshot?: (dataUrl: string, senderName: string, fromPeerId: string) => void;
  onError?: (message: string) => void;
}

type ServerlessMetaPayload = {
  name: string;
  username: string;
  role: string;
  hasVideo: boolean;
  hasAudio: boolean;
  joinedAt: number;
};

type ServerlessRtcPayload =
  | { kind: 'offer'; sdp: string; sdpType: string }
  | { kind: 'answer'; sdp: string; sdpType: string }
  | {
      kind: 'ice';
      candidate: string;
      sdpMid: string | null;
      sdpMLineIndex: number | null;
      usernameFragment: string | null;
    };

const SERVERLESS_APP_ID = 'presencecall-xr-v1';
const SERVERLESS_RTC_CONFIG: RTCConfiguration = {
  iceServers: [
    { urls: 'stun:stun.l.google.com:19302' },
    { urls: 'stun:stun1.l.google.com:19302' },
    { urls: 'stun:stun2.l.google.com:19302' },
    { urls: 'stun:stun.cloudflare.com:3478' },
  ],
};

export class SignalingClient {
  private ws: WebSocket | null = null;
  private events: SignalingEvents;
  private joinConfig: {
    roomId: string;
    name: string;
    username?: string;
    role: DeviceRole;
    hasVideo: boolean;
    hasAudio: boolean;
  } | null = null;
  private reconnectTimer: number | null = null;
  private pingTimer: number | null = null;
  private closedManually = false;
  private wsEverOpened = false;
  private wsFailures = 0;

  // Automatic HTTP polling fallback when proxies/firewalls block WebSocket upgrades
  private httpMode = false;
  private httpPeerId: string | null = null;
  private httpPollTimer: number | null = null;
  private httpPollInFlight = false;

  // Automatic serverless P2P signaling fallback (Nostr relays via Trystero) when static hosts
  // like Vercel are used without a running Node signaling server
  private serverlessMode = false;
  private serverlessReady = false;
  private serverlessRoom: Room | null = null;
  private serverlessSelfId = '';
  private serverlessJoinedAt = 0;
  private serverlessPeers = new Map<string, PeerInfo>();
  private pendingServerlessRtc = new Map<string, ServerlessRtcPayload[]>();
  private sendServerlessMeta: ((data: ServerlessMetaPayload, target?: string) => Promise<void>) | null = null;
  private sendServerlessRtc: ((data: ServerlessRtcPayload, target: string) => Promise<void>) | null = null;
  private sendServerlessSnap: ((data: { dataUrl: string; senderName: string }) => Promise<void>) | null = null;
  private serverlessUnsubs: Array<() => void> = [];

  constructor(events: SignalingEvents) {
    this.events = events;
  }

  connectAndJoin(config: {
    roomId: string;
    name: string;
    username?: string;
    role: DeviceRole;
    hasVideo: boolean;
    hasAudio: boolean;
  }): void {
    this.closedManually = false;
    this.wsFailures = 0;
    this.httpMode = false;
    this.stopServerlessFallback();
    this.joinConfig = { ...config };
    this.openSocket();
  }

  private openSocket(): void {
    if (this.closedManually) return;
    if (this.reconnectTimer !== null) {
      window.clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }

    if (this.ws) {
      this.ws.onopen = null;
      this.ws.onmessage = null;
      this.ws.onclose = null;
      this.ws.onerror = null;
      if (this.ws.readyState === WebSocket.OPEN || this.ws.readyState === WebSocket.CONNECTING) {
        this.ws.close();
      }
      this.ws = null;
    }

    const wsUrl = getWsUrl('/ws');
    let ws: WebSocket;
    try {
      ws = new WebSocket(wsUrl);
    } catch {
      void this.startHttpFallback();
      return;
    }
    this.ws = ws;
    let openedThisAttempt = false;

    // If WS handshake stalls > 2.5s, fall back to HTTP / serverless signaling immediately
    const handshakeTimeout = window.setTimeout(() => {
      if (!openedThisAttempt && !this.closedManually && !this.httpMode && !this.serverlessMode) {
        try {
          ws.close();
        } catch {
          // Ignore close errors
        }
        void this.startHttpFallback();
      }
    }, 2500);

    ws.onopen = () => {
      window.clearTimeout(handshakeTimeout);
      openedThisAttempt = true;
      this.wsEverOpened = true;
      this.wsFailures = 0;
      this.events.onConnected?.();
      if (this.joinConfig) {
        this.send({ type: 'join', payload: this.joinConfig });
      }
      this.startHeartbeat();
    };

    ws.onmessage = (event) => {
      let msg: ServerToClientMessage;
      try {
        msg = JSON.parse(String(event.data)) as ServerToClientMessage;
      } catch {
        return;
      }
      this.handleServerMessage(msg);
    };

    ws.onclose = () => {
      window.clearTimeout(handshakeTimeout);
      this.stopHeartbeat();
      if (this.httpMode || this.serverlessMode || this.closedManually) return;

      this.wsFailures += 1;
      if (!openedThisAttempt && (!this.wsEverOpened || this.wsFailures >= 2)) {
        void this.startHttpFallback();
        return;
      }

      this.events.onDisconnected?.();
      if (this.joinConfig) {
        this.scheduleReconnect();
      }
    };

    ws.onerror = () => {
      // onclose handles reconnect / fallback
    };
  }

  private async startHttpFallback(): Promise<void> {
    if (this.closedManually || this.httpMode || this.serverlessMode) return;
    this.httpMode = true;
    this.stopHeartbeat();

    if (this.ws) {
      this.ws.onopen = null;
      this.ws.onmessage = null;
      this.ws.onclose = null;
      this.ws.onerror = null;
      try {
        this.ws.close();
      } catch {
        // Ignore
      }
      this.ws = null;
    }

    try {
      const res = await fetch(getApiUrl('/api/signal/session'), { method: 'POST' });
      const contentType = res.headers.get('content-type') ?? '';
      if (!res.ok || !contentType.includes('application/json')) {
        throw new Error('Could not initialize signaling session');
      }
      const data = (await res.json()) as { peerId?: string };
      if (!data?.peerId) {
        throw new Error('Invalid signaling session response');
      }
      if (this.closedManually) return;
      this.httpPeerId = data.peerId;
      this.events.onConnected?.();

      if (this.joinConfig) {
        await this.sendHttp({ type: 'join', payload: this.joinConfig });
      }

      this.httpPollTimer = window.setInterval(() => {
        void this.pollHttp();
      }, 320);
    } catch {
      this.httpMode = false;
      if (!this.closedManually && this.joinConfig) {
        // No Node signaling backend detected (e.g. static Vercel deployment) —
        // switch seamlessly to serverless P2P signaling over public WSS Nostr relays.
        void this.startServerlessFallback();
      } else {
        this.events.onDisconnected?.();
      }
    }
  }

  private async startServerlessFallback(): Promise<void> {
    if (this.closedManually || this.serverlessMode || !this.joinConfig) return;
    this.serverlessMode = true;
    this.serverlessReady = false;
    this.serverlessJoinedAt = Date.now();
    this.serverlessPeers.clear();
    this.pendingServerlessRtc.clear();

    const roomId = this.joinConfig.roomId;

    try {
      const { joinRoom } = await import('trystero');
      if (this.closedManually || !this.serverlessMode || !this.joinConfig) return;

      const room = joinRoom(
        {
          appId: SERVERLESS_APP_ID,
          rtcConfig: SERVERLESS_RTC_CONFIG,
          relayConfig: { warnOnRelayFailure: false },
        },
        roomId,
      );
      this.serverlessRoom = room;

      const metaAction = room.makeAction<ServerlessMetaPayload>('pc-meta');
      const rtcAction = room.makeAction<ServerlessRtcPayload>('pc-rtc');
      const snapAction = room.makeAction<{ dataUrl: string; senderName: string }>('pc-snap');

      this.sendServerlessMeta = (data, target) =>
        metaAction.send(data, target ? { target } : undefined);
      this.sendServerlessRtc = (data, target) =>
        rtcAction.send(data, { target });
      this.sendServerlessSnap = (data) =>
        snapAction.send(data);

      this.serverlessUnsubs.push(
        snapAction.onMessage((data, context) => {
          if (!this.serverlessMode || this.closedManually) return;
          this.events.onSnapshot?.(data.dataUrl, data.senderName, context.peerId);
        }),
      );

      this.serverlessUnsubs.push(
        metaAction.onMessage((data, context) => {
          if (!this.serverlessMode || this.closedManually) return;
          const fromPeerId = context.peerId;
          const peer: PeerInfo = {
            peerId: fromPeerId,
            roomId,
            name: data.name || 'Participant',
            username: data.username || undefined,
            role: data.role === 'camera' ? 'camera' : 'viewer',
            hasVideo: Boolean(data.hasVideo),
            hasAudio: Boolean(data.hasAudio),
            joinedAt: Number(data.joinedAt) || Date.now(),
          };
          const isNew = !this.serverlessPeers.has(fromPeerId);
          this.serverlessPeers.set(fromPeerId, peer);

          // Wait until onRoomState emits selfId before firing peer callbacks
          if (!this.serverlessReady) return;

          if (isNew) {
            this.events.onPeerJoined?.(peer);
            const queued = this.pendingServerlessRtc.get(fromPeerId);
            if (queued && queued.length > 0) {
              this.pendingServerlessRtc.delete(fromPeerId);
              for (const rtcMsg of queued) {
                this.dispatchServerlessRtc(fromPeerId, rtcMsg);
              }
            }
          } else {
            this.events.onPeerUpdated?.(peer);
          }
        }),
      );

      this.serverlessUnsubs.push(
        rtcAction.onMessage((data, context) => {
          if (!this.serverlessMode || this.closedManually) return;
          const fromPeerId = context.peerId;
          if (!this.serverlessReady || !this.serverlessPeers.has(fromPeerId)) {
            const queue = this.pendingServerlessRtc.get(fromPeerId) ?? [];
            queue.push(data);
            this.pendingServerlessRtc.set(fromPeerId, queue);
            return;
          }
          this.dispatchServerlessRtc(fromPeerId, data);
        }),
      );

      this.serverlessUnsubs.push(
        room.onPeerJoin(
          ({ peerId }) => {
            if (!this.serverlessMode || this.closedManually) return;
            void this.sendServerlessMeta?.(this.buildServerlessMeta(), peerId).catch(() => undefined);
          },
          { replay: true },
        ),
      );

      this.serverlessUnsubs.push(
        room.onPeerLeave(({ peerId }) => {
          if (!this.serverlessMode || this.closedManually) return;
          this.pendingServerlessRtc.delete(peerId);
          if (this.serverlessPeers.delete(peerId) && this.serverlessReady) {
            this.events.onPeerLeft?.(peerId);
          }
        }),
      );

      this.serverlessUnsubs.push(
        room.onError((err) => {
          if (err.code === 'relay-failed') {
            this.events.onDisconnected?.();
            this.events.onError?.('Could not reach public signaling relays. Check your internet connection.');
          }
        }),
      );

      await room.ready;
      if (this.closedManually || !this.serverlessMode || this.serverlessRoom !== room) {
        return;
      }

      const selfInfo = await room.getSelf();
      if (this.closedManually || !this.serverlessMode || this.serverlessRoom !== room) {
        return;
      }

      this.serverlessSelfId = selfInfo.peerId;
      const meta = this.buildServerlessMeta();
      const selfPeer: PeerInfo = {
        peerId: selfInfo.peerId,
        roomId,
        name: meta.name,
        username: meta.username || undefined,
        role: meta.role === 'camera' ? 'camera' : 'viewer',
        hasVideo: meta.hasVideo,
        hasAudio: meta.hasAudio,
        joinedAt: meta.joinedAt,
      };
      this.serverlessPeers.set(selfInfo.peerId, selfPeer);
      this.serverlessReady = true;

      this.events.onConnected?.();
      this.events.onRoomState?.(
        selfInfo.peerId,
        roomId,
        Array.from(this.serverlessPeers.values()),
      );

      // Flush any RTC signaling queued while awaiting room.ready / getSelf
      for (const [fromPeerId, queued] of Array.from(this.pendingServerlessRtc.entries())) {
        if (this.serverlessPeers.has(fromPeerId) && queued.length > 0) {
          this.pendingServerlessRtc.delete(fromPeerId);
          for (const rtcMsg of queued) {
            this.dispatchServerlessRtc(fromPeerId, rtcMsg);
          }
        }
      }

      for (const peerId of Object.keys(room.getPeers())) {
        void this.sendServerlessMeta?.(meta, peerId).catch(() => undefined);
      }
    } catch (err) {
      this.stopServerlessFallback();
      this.events.onDisconnected?.();
      this.events.onError?.(
        err instanceof Error
          ? `Signaling connection failed: ${err.message}`
          : 'Signaling connection failed.',
      );
      if (!this.closedManually && this.joinConfig) {
        this.scheduleReconnect();
      }
    }
  }

  private buildServerlessMeta(): ServerlessMetaPayload {
    return {
      name: this.joinConfig?.name || 'Participant',
      username: this.joinConfig?.username ?? '',
      role: this.joinConfig?.role ?? 'viewer',
      hasVideo: Boolean(this.joinConfig?.hasVideo),
      hasAudio: Boolean(this.joinConfig?.hasAudio),
      joinedAt: this.serverlessJoinedAt || Date.now(),
    };
  }

  private dispatchServerlessRtc(fromPeerId: string, data: ServerlessRtcPayload): void {
    if (data.kind === 'offer') {
      this.events.onOffer?.(fromPeerId, {
        type: data.sdpType as RTCSdpType,
        sdp: data.sdp,
      });
    } else if (data.kind === 'answer') {
      this.events.onAnswer?.(fromPeerId, {
        type: data.sdpType as RTCSdpType,
        sdp: data.sdp,
      });
    } else if (data.kind === 'ice') {
      this.events.onIceCandidate?.(fromPeerId, {
        candidate: data.candidate,
        sdpMid: data.sdpMid,
        sdpMLineIndex: data.sdpMLineIndex,
        usernameFragment: data.usernameFragment ?? undefined,
      });
    }
  }

  private sendServerlessMessage(msg: ClientToServerMessage): void {
    if (!this.serverlessMode || !this.serverlessRoom) return;
    if (msg.type === 'update') {
      const meta = this.buildServerlessMeta();
      if (this.serverlessSelfId) {
        const current = this.serverlessPeers.get(this.serverlessSelfId);
        if (current) {
          current.name = meta.name;
          current.hasVideo = meta.hasVideo;
          current.hasAudio = meta.hasAudio;
        }
      }
      void this.sendServerlessMeta?.(meta).catch(() => undefined);
      return;
    }

    if (msg.type === 'rtc:offer' && msg.payload.sdp) {
      void this.sendServerlessRtc
        ?.(
          {
            kind: 'offer',
            sdp: msg.payload.sdp.sdp ?? '',
            sdpType: msg.payload.sdp.type ?? 'offer',
          },
          msg.payload.targetPeerId,
        )
        .catch(() => undefined);
    } else if (msg.type === 'rtc:answer' && msg.payload.sdp) {
      void this.sendServerlessRtc
        ?.(
          {
            kind: 'answer',
            sdp: msg.payload.sdp.sdp ?? '',
            sdpType: msg.payload.sdp.type ?? 'answer',
          },
          msg.payload.targetPeerId,
        )
        .catch(() => undefined);
    } else if (msg.type === 'rtc:ice' && msg.payload.candidate) {
      void this.sendServerlessRtc
        ?.(
          {
            kind: 'ice',
            candidate: msg.payload.candidate.candidate ?? '',
            sdpMid: msg.payload.candidate.sdpMid ?? null,
            sdpMLineIndex: msg.payload.candidate.sdpMLineIndex ?? null,
            usernameFragment: msg.payload.candidate.usernameFragment ?? null,
          },
          msg.payload.targetPeerId,
        )
        .catch(() => undefined);
    } else if (msg.type === 'snapshot:share') {
      void this.sendServerlessSnap?.(msg.payload).catch(() => undefined);
    }
  }

  private stopServerlessFallback(): void {
    this.serverlessMode = false;
    this.serverlessReady = false;
    for (const unsub of this.serverlessUnsubs) {
      try {
        unsub();
      } catch {
        // Ignore cleanup errors
      }
    }
    this.serverlessUnsubs = [];
    this.sendServerlessMeta = null;
    this.sendServerlessRtc = null;
    this.sendServerlessSnap = null;
    this.serverlessSelfId = '';
    this.serverlessPeers.clear();
    this.pendingServerlessRtc.clear();
    if (this.serverlessRoom) {
      const room = this.serverlessRoom;
      this.serverlessRoom = null;
      void room.leave().catch(() => undefined);
    }
  }

  private async pollHttp(): Promise<void> {
    if (this.closedManually || !this.httpMode || !this.httpPeerId || this.httpPollInFlight) {
      return;
    }
    this.httpPollInFlight = true;
    try {
      const res = await fetch(
        getApiUrl(`/api/signal/poll?peerId=${encodeURIComponent(this.httpPeerId)}`),
      );
      if (!res.ok) {
        if (res.status === 404 && !this.closedManually) {
          this.stopHttpFallback();
          void this.startHttpFallback();
        }
        return;
      }
      const data = (await res.json()) as { messages?: ServerToClientMessage[] };
      if (Array.isArray(data.messages)) {
        for (const msg of data.messages) {
          this.handleServerMessage(msg);
        }
      }
    } catch {
      // Transient fetch error — retry next interval
    } finally {
      this.httpPollInFlight = false;
    }
  }

  private async sendHttp(msg: ClientToServerMessage): Promise<void> {
    if (!this.httpPeerId) return;
    try {
      await fetch(getApiUrl('/api/signal/send'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ peerId: this.httpPeerId, message: msg }),
      });
    } catch {
      // Ignore send error during teardown
    }
  }

  private stopHttpFallback(): void {
    this.httpMode = false;
    if (this.httpPollTimer !== null) {
      window.clearInterval(this.httpPollTimer);
      this.httpPollTimer = null;
    }
    if (this.httpPeerId) {
      const peerId = this.httpPeerId;
      this.httpPeerId = null;
      void fetch(getApiUrl('/api/signal/leave'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ peerId }),
        keepalive: true,
      }).catch(() => undefined);
    }
  }

  private handleServerMessage(msg: ServerToClientMessage): void {
    switch (msg.type) {
      case 'room:state':
        this.events.onRoomState?.(msg.payload.selfId, msg.payload.roomId, msg.payload.peers);
        break;
      case 'peer:joined':
        this.events.onPeerJoined?.(msg.payload.peer);
        break;
      case 'peer:updated':
        this.events.onPeerUpdated?.(msg.payload.peer);
        break;
      case 'peer:left':
        this.events.onPeerLeft?.(msg.payload.peerId);
        break;
      case 'rtc:offer':
        this.events.onOffer?.(msg.payload.fromPeerId, msg.payload.sdp);
        break;
      case 'rtc:answer':
        this.events.onAnswer?.(msg.payload.fromPeerId, msg.payload.sdp);
        break;
      case 'rtc:ice':
        this.events.onIceCandidate?.(msg.payload.fromPeerId, msg.payload.candidate);
        break;
      case 'snapshot:shared':
        this.events.onSnapshot?.(msg.payload.dataUrl, msg.payload.senderName, msg.payload.fromPeerId);
        break;
      case 'error':
        this.events.onError?.(msg.payload.message);
        break;
      case 'pong':
        break;
    }
  }

  private scheduleReconnect(): void {
    if (this.reconnectTimer !== null) return;
    this.reconnectTimer = window.setTimeout(() => {
      this.reconnectTimer = null;
      if (!this.closedManually && this.joinConfig) {
        this.openSocket();
      }
    }, 1500);
  }

  private startHeartbeat(): void {
    this.stopHeartbeat();
    this.pingTimer = window.setInterval(() => {
      this.send({ type: 'ping' });
    }, 20000);
  }

  private stopHeartbeat(): void {
    if (this.pingTimer !== null) {
      window.clearInterval(this.pingTimer);
      this.pingTimer = null;
    }
  }

  updateSelf(payload: SignalingUpdatePayload): void {
    if (this.joinConfig) {
      if (typeof payload.hasVideo === 'boolean') this.joinConfig.hasVideo = payload.hasVideo;
      if (typeof payload.hasAudio === 'boolean') this.joinConfig.hasAudio = payload.hasAudio;
      if (typeof payload.name === 'string') this.joinConfig.name = payload.name;
    }
    this.send({ type: 'update', payload });
  }

  sendOffer(targetPeerId: string, sdp: RTCSessionDescriptionInit): void {
    this.send({ type: 'rtc:offer', payload: { targetPeerId, sdp } });
  }

  sendAnswer(targetPeerId: string, sdp: RTCSessionDescriptionInit): void {
    this.send({ type: 'rtc:answer', payload: { targetPeerId, sdp } });
  }

  sendIceCandidate(targetPeerId: string, candidate: RTCIceCandidateInit): void {
    this.send({ type: 'rtc:ice', payload: { targetPeerId, candidate } });
  }

  sendSnapshot(dataUrl: string, senderName: string): void {
    this.send({ type: 'snapshot:share', payload: { dataUrl, senderName } });
  }

  private send(msg: ClientToServerMessage): void {
    if (this.serverlessMode) {
      this.sendServerlessMessage(msg);
      return;
    }
    if (this.httpMode && this.httpPeerId) {
      void this.sendHttp(msg);
      return;
    }
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify(msg));
    }
  }

  disconnect(): void {
    this.closedManually = true;
    this.joinConfig = null;
    this.stopHeartbeat();
    this.stopHttpFallback();
    this.stopServerlessFallback();
    if (this.reconnectTimer !== null) {
      window.clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    if (this.ws) {
      this.ws.onclose = null;
      this.ws.close();
      this.ws = null;
    }
  }
}
