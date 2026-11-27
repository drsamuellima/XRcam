import type { PeerInfo } from '../types/signaling';
import { SignalingClient } from './SignalingClient';

export interface PeerConnectionEntry {
  peer: PeerInfo;
  pc: RTCPeerConnection;
  remoteStream: MediaStream;
  videoTransceiver: RTCRtpTransceiver;
  audioTransceiver: RTCRtpTransceiver;
  makingOffer: boolean;
  ignoreOffer: boolean;
  isSettingRemoteAnswerPending: boolean;
  polite: boolean;
  pendingCandidates: RTCIceCandidateInit[];
}

export interface PeerStats {
  rttMs: number | null;
  fps: number | null;
  resolution: string | null;
  connectionState: RTCPeerConnectionState;
}

export interface WebRTCManagerCallbacks {
  onPeersChanged?: (peers: PeerInfo[], selfId: string) => void;
  onPeerUpdated?: (peer: PeerInfo) => void;
  onRemoteStream?: (peerId: string, stream: MediaStream, peer: PeerInfo) => void;
  onRemoteStreamRemoved?: (peerId: string) => void;
  onConnectionStatus?: (status: 'connecting' | 'connected' | 'disconnected') => void;
  onError?: (message: string) => void;
}

const RTC_CONFIG: RTCConfiguration = {
  iceServers: [
    { urls: 'stun:stun.l.google.com:19302' },
    { urls: 'stun:stun1.l.google.com:19302' },
  ],
  iceCandidatePoolSize: 4,
};

export class WebRTCManager {
  private signaling: SignalingClient;
  private callbacks: WebRTCManagerCallbacks;
  private selfId = '';
  private peers = new Map<string, PeerInfo>();
  private connections = new Map<string, PeerConnectionEntry>();
  private localStream: MediaStream | null = null;

  constructor(callbacks: WebRTCManagerCallbacks) {
    this.callbacks = callbacks;
    this.signaling = new SignalingClient({
      onConnected: () => this.callbacks.onConnectionStatus?.('connected'),
      onDisconnected: () => this.callbacks.onConnectionStatus?.('disconnected'),
      onError: (msg) => this.callbacks.onError?.(msg),
      onRoomState: (selfId, _roomId, peers) => {
        this.selfId = selfId;
        this.peers.clear();
        const activeIds = new Set<string>();
        for (const peer of peers) {
          this.peers.set(peer.peerId, peer);
          activeIds.add(peer.peerId);
        }
        // Clean stale connections not in room state
        for (const existingId of Array.from(this.connections.keys())) {
          if (!activeIds.has(existingId)) {
            this.closePeer(existingId);
          }
        }
        for (const peer of peers) {
          if (peer.peerId !== this.selfId) {
            this.ensureConnection(peer);
          }
        }
        this.callbacks.onPeersChanged?.(this.getPeersList(), this.selfId);
      },
      onPeerJoined: (peer) => {
        this.peers.set(peer.peerId, peer);
        if (peer.peerId !== this.selfId) {
          this.ensureConnection(peer);
        }
        this.callbacks.onPeersChanged?.(this.getPeersList(), this.selfId);
      },
      onPeerUpdated: (peer) => {
        this.peers.set(peer.peerId, peer);
        const conn = this.connections.get(peer.peerId);
        if (conn) {
          conn.peer = peer;
        }
        this.callbacks.onPeerUpdated?.(peer);
        this.callbacks.onPeersChanged?.(this.getPeersList(), this.selfId);
      },
      onPeerLeft: (peerId) => {
        this.peers.delete(peerId);
        this.closePeer(peerId);
        this.callbacks.onPeersChanged?.(this.getPeersList(), this.selfId);
      },
      onOffer: (fromPeerId, sdp) => {
        void this.handleRemoteDescription(fromPeerId, sdp);
      },
      onAnswer: (fromPeerId, sdp) => {
        void this.handleRemoteDescription(fromPeerId, sdp);
      },
      onIceCandidate: (fromPeerId, candidate) => {
        void this.handleRemoteIce(fromPeerId, candidate);
      },
    });
  }

  getSelfId(): string {
    return this.selfId;
  }

  getPeersList(): PeerInfo[] {
    return Array.from(this.peers.values());
  }

  getRemoteStream(peerId: string): MediaStream | null {
    return this.connections.get(peerId)?.remoteStream ?? null;
  }

  connect(config: {
    roomId: string;
    name: string;
    username?: string;
    role: 'camera' | 'viewer';
    localStream?: MediaStream | null;
  }): void {
    this.localStream = config.localStream ?? null;
    const hasVideo = Boolean(this.localStream?.getVideoTracks().some((t) => t.enabled));
    const hasAudio = Boolean(this.localStream?.getAudioTracks().some((t) => t.enabled));
    this.callbacks.onConnectionStatus?.('connecting');
    this.signaling.connectAndJoin({
      roomId: config.roomId,
      name: config.name,
      username: config.username,
      role: config.role,
      hasVideo,
      hasAudio,
    });
  }

  setLocalStream(stream: MediaStream | null): void {
    this.localStream = stream;
    for (const entry of this.connections.values()) {
      void this.syncTracksToEntry(entry);
    }
    const hasVideo = Boolean(stream?.getVideoTracks().some((t) => t.enabled));
    const hasAudio = Boolean(stream?.getAudioTracks().some((t) => t.enabled));
    this.signaling.updateSelf({ hasVideo, hasAudio });
  }

  updateMediaFlags(hasVideo: boolean, hasAudio: boolean): void {
    this.signaling.updateSelf({ hasVideo, hasAudio });
  }

  private ensureConnection(peer: PeerInfo): PeerConnectionEntry {
    const existing = this.connections.get(peer.peerId);
    if (existing) return existing;

    const pc = new RTCPeerConnection(RTC_CONFIG);
    const remoteStream = new MediaStream();
    // Deterministic polite assignment: lexicographically smaller ID is polite
    const polite = this.selfId < peer.peerId;

    // Pre-allocate bidirectional sendrecv transceivers so participants can toggle
    // camera & microphone on/off mid-call via replaceTrack without SDP renegotiation
    const videoTransceiver = pc.addTransceiver('video', { direction: 'sendrecv' });
    const audioTransceiver = pc.addTransceiver('audio', { direction: 'sendrecv' });

    const entry: PeerConnectionEntry = {
      peer,
      pc,
      remoteStream,
      videoTransceiver,
      audioTransceiver,
      makingOffer: false,
      ignoreOffer: false,
      isSettingRemoteAnswerPending: false,
      polite,
      pendingCandidates: [],
    };

    this.connections.set(peer.peerId, entry);
    void this.syncTracksToEntry(entry);

    pc.ontrack = (event) => {
      const track = event.track;
      const existingTracks = remoteStream.getTracks();
      if (!existingTracks.some((t) => t.id === track.id)) {
        remoteStream.addTrack(track);
      }
      track.onended = () => {
        remoteStream.removeTrack(track);
      };
      this.callbacks.onRemoteStream?.(peer.peerId, remoteStream, entry.peer);
    };

    pc.onicecandidate = (event) => {
      if (event.candidate) {
        this.signaling.sendIceCandidate(peer.peerId, event.candidate.toJSON());
      }
    };

    pc.onnegotiationneeded = async () => {
      try {
        entry.makingOffer = true;
        await pc.setLocalDescription();
        if (pc.localDescription) {
          this.signaling.sendOffer(peer.peerId, pc.localDescription.toJSON());
        }
      } catch (err) {
        console.warn('WebRTC negotiation error:', err);
      } finally {
        entry.makingOffer = false;
      }
    };

    pc.oniceconnectionstatechange = () => {
      if (pc.iceConnectionState === 'failed') {
        pc.restartIce();
      }
    };

    return entry;
  }

  private async syncTracksToEntry(entry: PeerConnectionEntry): Promise<void> {
    const videoTrack = this.localStream?.getVideoTracks()[0] ?? null;
    const audioTrack = this.localStream?.getAudioTracks()[0] ?? null;

    if (videoTrack) {
      try {
        videoTrack.contentHint = 'motion';
      } catch {
        // Optional hint
      }
    }

    try {
      await entry.videoTransceiver.sender.replaceTrack(videoTrack);
      if (videoTrack) {
        void this.applyLowLatencyParams(entry.videoTransceiver.sender);
      }
    } catch {
      // Ignore replaceTrack error during teardown
    }

    try {
      await entry.audioTransceiver.sender.replaceTrack(audioTrack);
    } catch {
      // Ignore replaceTrack error during teardown
    }
  }

  private async applyLowLatencyParams(sender: RTCRtpSender): Promise<void> {
    try {
      const params = sender.getParameters();
      if (!params.encodings || params.encodings.length === 0) {
        params.encodings = [{}];
      }
      params.degradationPreference = 'maintain-framerate';
      params.encodings[0].maxBitrate = 2_400_000;
      await sender.setParameters(params);
    } catch {
      // Not all browsers support all RTCRtpEncodingParameters
    }
  }

  private async handleRemoteDescription(
    fromPeerId: string,
    description: RTCSessionDescriptionInit,
  ): Promise<void> {
    const peer = this.peers.get(fromPeerId);
    if (!peer) return;
    const entry = this.ensureConnection(peer);
    const { pc } = entry;

    try {
      const readyForOffer =
        !entry.makingOffer &&
        (pc.signalingState === 'stable' || entry.isSettingRemoteAnswerPending);
      const offerCollision = description.type === 'offer' && !readyForOffer;

      entry.ignoreOffer = !entry.polite && offerCollision;
      if (entry.ignoreOffer) return;

      entry.isSettingRemoteAnswerPending = description.type === 'answer';
      await pc.setRemoteDescription(description);
      entry.isSettingRemoteAnswerPending = false;

      // Flush buffered ICE candidates now that remoteDescription is set
      while (entry.pendingCandidates.length > 0) {
        const candidate = entry.pendingCandidates.shift();
        if (candidate) {
          await pc.addIceCandidate(candidate).catch(() => {});
        }
      }

      if (description.type === 'offer') {
        await pc.setLocalDescription();
        if (pc.localDescription) {
          this.signaling.sendAnswer(fromPeerId, pc.localDescription.toJSON());
        }
      }
    } catch (err) {
      console.warn('Failed to handle remote SDP:', err);
    }
  }

  private async handleRemoteIce(
    fromPeerId: string,
    candidate: RTCIceCandidateInit,
  ): Promise<void> {
    const entry = this.connections.get(fromPeerId);
    if (!entry) return;
    try {
      if (!entry.pc.remoteDescription) {
        entry.pendingCandidates.push(candidate);
        return;
      }
      await entry.pc.addIceCandidate(candidate);
    } catch (err) {
      if (!entry.ignoreOffer) {
        console.warn('Failed to add ICE candidate:', err);
      }
    }
  }

  async getPeerStats(peerId: string): Promise<PeerStats | null> {
    const entry = this.connections.get(peerId);
    if (!entry) return null;
    let rttMs: number | null = null;
    let fps: number | null = null;
    let resolution: string | null = null;

    try {
      const stats = await entry.pc.getStats();
      stats.forEach((report) => {
        if (
          report.type === 'candidate-pair' &&
          report.state === 'succeeded' &&
          typeof report.currentRoundTripTime === 'number'
        ) {
          rttMs = Math.round(report.currentRoundTripTime * 1000);
        }
        if (
          (report.type === 'inbound-rtp' || report.type === 'outbound-rtp') &&
          report.kind === 'video'
        ) {
          if (typeof report.framesPerSecond === 'number') {
            fps = Math.round(report.framesPerSecond);
          }
          if (typeof report.frameWidth === 'number' && typeof report.frameHeight === 'number') {
            resolution = `${report.frameWidth}x${report.frameHeight}`;
          }
        }
      });
    } catch {
      // Ignore stats query errors during teardown
    }

    return {
      rttMs,
      fps,
      resolution,
      connectionState: entry.pc.connectionState,
    };
  }

  private closePeer(peerId: string): void {
    const entry = this.connections.get(peerId);
    if (!entry) return;
    this.connections.delete(peerId);
    entry.pc.ontrack = null;
    entry.pc.onicecandidate = null;
    entry.pc.onnegotiationneeded = null;
    entry.pc.close();
    this.callbacks.onRemoteStreamRemoved?.(peerId);
  }

  disconnect(): void {
    for (const peerId of Array.from(this.connections.keys())) {
      this.closePeer(peerId);
    }
    this.peers.clear();
    this.signaling.disconnect();
  }
}
