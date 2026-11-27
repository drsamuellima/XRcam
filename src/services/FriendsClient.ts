import type {
  CallInvite,
  ContactSearchResult,
  FriendsStateResponse,
  UserProfile,
} from '../types/friends';
import type { ServerToClientMessage } from '../types/signaling';
import { getApiUrl, getWsUrl } from '../utils/serverUrl';

const STORAGE_KEY = 'presencecall_user_v1';

export class FriendsClient {
  private currentUser: UserProfile | null = null;
  private state: FriendsStateResponse | null = null;
  private ws: WebSocket | null = null;
  private reconnectTimer: number | null = null;
  private pingTimer: number | null = null;
  private disposed = false;

  private stateListeners = new Set<(state: FriendsStateResponse | null) => void>();
  private incomingCallListeners = new Set<(invite: CallInvite) => void>();

  constructor() {
    this.loadCachedUser();
  }

  private loadCachedUser(): void {
    try {
      const raw = window.localStorage.getItem(STORAGE_KEY);
      if (!raw) return;
      const parsed = JSON.parse(raw) as Partial<UserProfile>;
      if (parsed.username && parsed.displayName) {
        this.currentUser = {
          username: parsed.username,
          displayName: parsed.displayName,
          createdAt: parsed.createdAt ?? Date.now(),
          lastSeenAt: parsed.lastSeenAt ?? Date.now(),
        };
      }
    } catch {
      // Ignore storage errors
    }
  }

  private saveCachedUser(user: UserProfile | null): void {
    try {
      if (!user) {
        window.localStorage.removeItem(STORAGE_KEY);
      } else {
        window.localStorage.setItem(STORAGE_KEY, JSON.stringify(user));
      }
    } catch {
      // Ignore storage errors
    }
  }

  getCurrentUser(): UserProfile | null {
    return this.currentUser;
  }

  getState(): FriendsStateResponse | null {
    return this.state;
  }

  onStateChange(listener: (state: FriendsStateResponse | null) => void): () => void {
    this.stateListeners.add(listener);
    return () => this.stateListeners.delete(listener);
  }

  onIncomingCall(listener: (invite: CallInvite) => void): () => void {
    this.incomingCallListeners.add(listener);
    return () => this.incomingCallListeners.delete(listener);
  }

  private emitState(): void {
    for (const listener of this.stateListeners) {
      listener(this.state);
    }
  }

  async restoreSession(): Promise<FriendsStateResponse | null> {
    if (!this.currentUser) return null;
    try {
      return await this.signIn(this.currentUser.username, this.currentUser.displayName);
    } catch {
      return null;
    }
  }

  async signIn(username: string, displayName?: string): Promise<FriendsStateResponse> {
    const res = await fetch(getApiUrl('/api/users/auth'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username, displayName }),
    });
    const data = await res.json();
    if (!res.ok) {
      throw new Error(data.error || 'Could not sign in.');
    }
    const state = data as FriendsStateResponse;
    this.currentUser = state.user;
    this.state = state;
    this.saveCachedUser(state.user);
    this.ensurePresenceSocket();
    this.emitState();
    return state;
  }

  signOut(): void {
    this.currentUser = null;
    this.state = null;
    this.saveCachedUser(null);
    this.closePresenceSocket();
    this.emitState();
  }

  async refreshFriends(): Promise<FriendsStateResponse | null> {
    if (!this.currentUser) return null;
    const res = await fetch(
      getApiUrl(`/api/friends?username=${encodeURIComponent(this.currentUser.username)}`),
    );
    if (!res.ok) return null;
    const state = (await res.json()) as FriendsStateResponse;
    this.state = state;
    this.emitState();
    return state;
  }

  async searchContacts(query: string): Promise<ContactSearchResult[]> {
    const me = this.currentUser?.username ?? '';
    const res = await fetch(
      getApiUrl(`/api/users/search?q=${encodeURIComponent(query)}&me=${encodeURIComponent(me)}`),
    );
    if (!res.ok) return [];
    const data = (await res.json()) as { contacts: ContactSearchResult[] };
    return data.contacts ?? [];
  }

  async sendFriendRequest(toUsername: string): Promise<{ status: string }> {
    if (!this.currentUser) {
      throw new Error('Sign in with a username first to add friends.');
    }
    const res = await fetch(getApiUrl('/api/friends/request'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        fromUsername: this.currentUser.username,
        toUsername,
      }),
    });
    const data = await res.json();
    if (!res.ok) {
      throw new Error(data.error || 'Failed to send friend request.');
    }
    if (data.state) {
      this.state = data.state as FriendsStateResponse;
      this.emitState();
    }
    return { status: data.status };
  }

  async respondToRequest(fromUsername: string, action: 'accept' | 'decline'): Promise<void> {
    if (!this.currentUser) return;
    const res = await fetch(getApiUrl('/api/friends/respond'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        username: this.currentUser.username,
        fromUsername,
        action,
      }),
    });
    const data = await res.json();
    if (!res.ok) {
      throw new Error(data.error || 'Could not respond to friend request.');
    }
    this.state = data as FriendsStateResponse;
    this.emitState();
  }

  async removeFriend(friendUsername: string): Promise<void> {
    if (!this.currentUser) return;
    const res = await fetch(
      getApiUrl(
        `/api/friends/${encodeURIComponent(friendUsername)}?username=${encodeURIComponent(this.currentUser.username)}`,
      ),
      { method: 'DELETE' },
    );
    if (!res.ok) return;
    this.state = (await res.json()) as FriendsStateResponse;
    this.emitState();
  }

  async inviteToCall(toUsername: string, roomId: string): Promise<{ delivered: boolean }> {
    if (!this.currentUser) {
      throw new Error('Sign in with a username to ring friends.');
    }
    const res = await fetch(getApiUrl('/api/calls/invite'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        fromUsername: this.currentUser.username,
        toUsername,
        roomId,
      }),
    });
    const data = await res.json();
    if (!res.ok) {
      throw new Error(data.error || 'Could not send call invite.');
    }
    return { delivered: Boolean(data.delivered) };
  }

  declineCall(fromUsername: string, roomId: string): void {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(
        JSON.stringify({
          type: 'call:decline',
          payload: { toUsername: fromUsername, roomId },
        }),
      );
    }
  }

  ensurePresenceSocket(): void {
    if (this.disposed || !this.currentUser) return;
    if (this.ws && (this.ws.readyState === WebSocket.OPEN || this.ws.readyState === WebSocket.CONNECTING)) {
      if (this.ws.readyState === WebSocket.OPEN) {
        this.ws.send(
          JSON.stringify({
            type: 'auth:presence',
            payload: {
              username: this.currentUser.username,
              displayName: this.currentUser.displayName,
            },
          }),
        );
      }
      return;
    }

    const ws = new WebSocket(getWsUrl('/ws'));
    this.ws = ws;

    ws.onopen = () => {
      if (!this.currentUser) return;
      ws.send(
        JSON.stringify({
          type: 'auth:presence',
          payload: {
            username: this.currentUser.username,
            displayName: this.currentUser.displayName,
          },
        }),
      );
      if (this.pingTimer !== null) window.clearInterval(this.pingTimer);
      this.pingTimer = window.setInterval(() => {
        if (ws.readyState === WebSocket.OPEN) {
          ws.send(JSON.stringify({ type: 'ping' }));
        }
      }, 20000);
    };

    ws.onmessage = (event) => {
      let msg: ServerToClientMessage;
      try {
        msg = JSON.parse(String(event.data)) as ServerToClientMessage;
      } catch {
        return;
      }

      if (msg.type === 'friends:changed') {
        void this.refreshFriends();
      } else if (msg.type === 'call:incoming') {
        for (const listener of this.incomingCallListeners) {
          listener(msg.payload.invite);
        }
      }
    };

    ws.onclose = () => {
      if (this.pingTimer !== null) {
        window.clearInterval(this.pingTimer);
        this.pingTimer = null;
      }
      if (!this.disposed && this.currentUser && this.reconnectTimer === null) {
        this.reconnectTimer = window.setTimeout(() => {
          this.reconnectTimer = null;
          this.ensurePresenceSocket();
        }, 2000);
      }
    };

    ws.onerror = () => {
      // Handled by onclose
    };
  }

  private closePresenceSocket(): void {
    if (this.reconnectTimer !== null) {
      window.clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    if (this.pingTimer !== null) {
      window.clearInterval(this.pingTimer);
      this.pingTimer = null;
    }
    if (this.ws) {
      this.ws.onclose = null;
      this.ws.close();
      this.ws = null;
    }
  }

  dispose(): void {
    this.disposed = true;
    this.closePresenceSocket();
    this.stateListeners.clear();
    this.incomingCallListeners.clear();
  }
}
