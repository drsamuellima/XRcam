import type { CallInvite } from './friends';

export type DeviceRole = 'camera' | 'viewer';

export type CutoutMode = 'ai' | 'chroma' | 'full';

export interface PeerInfo {
  peerId: string;
  roomId: string;
  name: string;
  username?: string;
  role: DeviceRole;
  hasVideo: boolean;
  hasAudio: boolean;
  joinedAt: number;
}

export interface SignalingJoinPayload {
  roomId: string;
  name: string;
  username?: string;
  role: DeviceRole;
  hasVideo: boolean;
  hasAudio: boolean;
}

export interface SignalingUpdatePayload {
  hasVideo?: boolean;
  hasAudio?: boolean;
  name?: string;
}

export interface RtcSignalPayload {
  targetPeerId: string;
  sdp?: RTCSessionDescriptionInit;
  candidate?: RTCIceCandidateInit;
}

export type ClientToServerMessage =
  | { type: 'auth:presence'; payload: { username: string; displayName: string; roomId?: string | null } }
  | { type: 'call:invite'; payload: { toUsername: string; roomId: string } }
  | { type: 'call:decline'; payload: { toUsername: string; roomId: string } }
  | { type: 'join'; payload: SignalingJoinPayload }
  | { type: 'update'; payload: SignalingUpdatePayload }
  | { type: 'rtc:offer'; payload: RtcSignalPayload }
  | { type: 'rtc:answer'; payload: RtcSignalPayload }
  | { type: 'rtc:ice'; payload: RtcSignalPayload }
  | { type: 'snapshot:share'; payload: { dataUrl: string; senderName: string } }
  | { type: 'ping' };

export type ServerToClientMessage =
  | {
      type: 'room:state';
      payload: {
        selfId: string;
        roomId: string;
        peers: PeerInfo[];
      };
    }
  | { type: 'peer:joined'; payload: { peer: PeerInfo } }
  | { type: 'peer:updated'; payload: { peer: PeerInfo } }
  | { type: 'peer:left'; payload: { peerId: string } }
  | {
      type: 'rtc:offer';
      payload: { fromPeerId: string; sdp: RTCSessionDescriptionInit };
    }
  | {
      type: 'rtc:answer';
      payload: { fromPeerId: string; sdp: RTCSessionDescriptionInit };
    }
  | {
      type: 'rtc:ice';
      payload: { fromPeerId: string; candidate: RTCIceCandidateInit };
    }
  | { type: 'snapshot:shared'; payload: { dataUrl: string; senderName: string; fromPeerId: string } }
  | { type: 'friends:changed'; payload: { reason: string } }
  | { type: 'call:incoming'; payload: { invite: CallInvite } }
  | { type: 'call:declined'; payload: { byUsername: string; roomId: string } }
  | { type: 'pong' }
  | { type: 'error'; payload: { message: string } };
