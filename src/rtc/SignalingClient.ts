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
  onError?: (message: string) => void;
}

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

    // If WS handshake stalls > 3.5s, fall back to HTTP signaling immediately
    const handshakeTimeout = window.setTimeout(() => {
      if (!openedThisAttempt && !this.closedManually && !this.httpMode) {
        try {
          ws.close();
        } catch {
          // Ignore close errors
        }
        void this.startHttpFallback();
      }
    }, 3500);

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
      if (this.httpMode || this.closedManually) return;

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
    if (this.closedManually || this.httpMode) return;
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
      this.events.onDisconnected?.();
      this.events.onError?.(
        'Signaling server unreachable (/ws and /api/signal/session failed). Static hosts like Vercel cannot run server.ts WebSockets — run via `node server.ts` or set VITE_SIGNALING_URL to a hosted Node signaling server.',
      );
      if (!this.closedManually && this.joinConfig) {
        this.scheduleReconnect();
      }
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

  private send(msg: ClientToServerMessage): void {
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
