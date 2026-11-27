import type {
  ClientToServerMessage,
  DeviceRole,
  PeerInfo,
  ServerToClientMessage,
  SignalingUpdatePayload,
} from '../types/signaling';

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
    role: DeviceRole;
    hasVideo: boolean;
    hasAudio: boolean;
  } | null = null;
  private reconnectTimer: number | null = null;
  private pingTimer: number | null = null;
  private closedManually = false;

  constructor(events: SignalingEvents) {
    this.events = events;
  }

  connectAndJoin(config: {
    roomId: string;
    name: string;
    role: DeviceRole;
    hasVideo: boolean;
    hasAudio: boolean;
  }): void {
    this.closedManually = false;
    this.joinConfig = { ...config };
    this.openSocket();
  }

  private openSocket(): void {
    if (this.ws) {
      this.ws.onopen = null;
      this.ws.onmessage = null;
      this.ws.onclose = null;
      this.ws.onerror = null;
      if (this.ws.readyState === WebSocket.OPEN || this.ws.readyState === WebSocket.CONNECTING) {
        this.ws.close();
      }
    }

    const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    const wsUrl = `${protocol}//${window.location.host}/ws`;
    const ws = new WebSocket(wsUrl);
    this.ws = ws;

    ws.onopen = () => {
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
    };

    ws.onclose = () => {
      this.stopHeartbeat();
      this.events.onDisconnected?.();
      if (!this.closedManually && this.joinConfig) {
        this.scheduleReconnect();
      }
    };

    ws.onerror = () => {
      // onclose handles reconnect
    };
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
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify(msg));
    }
  }

  disconnect(): void {
    this.closedManually = true;
    this.joinConfig = null;
    this.stopHeartbeat();
    if (this.reconnectTimer !== null) {
      window.clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    if (this.ws) {
      this.ws.close();
      this.ws = null;
    }
  }
}
