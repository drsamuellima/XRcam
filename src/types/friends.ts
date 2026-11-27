export type FriendStatus = 'none' | 'friend' | 'outgoing_pending' | 'incoming_pending';

export interface UserProfile {
  username: string;
  displayName: string;
  createdAt: number;
  lastSeenAt: number;
}

export interface ContactSearchResult {
  username: string;
  displayName: string;
  online: boolean;
  inCall: boolean;
  roomId: string | null;
  relationship: FriendStatus;
}

export interface FriendEntry {
  username: string;
  displayName: string;
  online: boolean;
  inCall: boolean;
  roomId: string | null;
  since: number;
}

export interface FriendRequestEntry {
  fromUsername: string;
  fromDisplayName: string;
  toUsername: string;
  toDisplayName: string;
  createdAt: number;
}

export interface FriendsStateResponse {
  user: UserProfile;
  friends: FriendEntry[];
  incomingRequests: FriendRequestEntry[];
  outgoingRequests: FriendRequestEntry[];
}

export interface CallInvite {
  inviteId: string;
  roomId: string;
  fromUsername: string;
  fromDisplayName: string;
  toUsername: string;
  createdAt: number;
}
