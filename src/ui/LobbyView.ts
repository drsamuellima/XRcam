import type { DeviceRole, PeerInfo } from '../types/signaling';
import { getApiUrl } from '../utils/serverUrl';
import { requestMobileMotionPermission } from '../xr/MobileCameraAR';

export interface LobbyStartParams {
  roomId: string;
  name: string;
  role: DeviceRole;
  motionPermissionPromise?: Promise<'granted' | 'denied' | 'unsupported'>;
}

function randomRoomCode(): string {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let out = '';
  for (let i = 0; i < 4; i++) {
    out += alphabet[Math.floor(Math.random() * alphabet.length)];
  }
  return out;
}

export class LobbyView {
  private container: HTMLElement;
  private onStart: (params: LobbyStartParams) => void;
  private selectedRole: DeviceRole;
  private roomId: string;
  private displayName: string;
  private roomCheckTimer = 0;

  private roleCameraBtn!: HTMLButtonElement;
  private roleViewerBtn!: HTMLButtonElement;
  private roomInput!: HTMLInputElement;
  private nameInput!: HTMLInputElement;
  private startBtn!: HTMLButtonElement;
  private roomPreviewEl!: HTMLElement;
  private errorEl!: HTMLElement;

  constructor(
    container: HTMLElement,
    initial: { roomId?: string; role?: DeviceRole; name?: string },
    onStart: (params: LobbyStartParams) => void,
  ) {
    this.container = container;
    this.onStart = onStart;
    this.selectedRole = initial.role ?? 'camera';
    this.roomId = initial.roomId || randomRoomCode();
    this.displayName = initial.name || '';

    this.render();
    void this.checkRoomStatus();
  }

  private render(): void {
    this.container.innerHTML = `
      <div class="relative min-h-[100dvh] bg-[#07090E] text-[#F8FAFC] flex flex-col overflow-hidden select-none">
        <!-- Floating decorative glowing gradient & sparkle background elements inspired by stunning design reference -->
        <div class="absolute -top-32 -left-32 w-96 h-96 bg-blue-600/20 rounded-full blur-[120px] pointer-events-none"></div>
        <div class="absolute top-1/3 -right-32 w-96 h-96 bg-indigo-600/15 rounded-full blur-[140px] pointer-events-none"></div>
        <div class="absolute -bottom-32 left-1/4 w-[500px] h-[500px] bg-sky-500/10 rounded-full blur-[160px] pointer-events-none"></div>

        <!-- Header -->
        <header class="relative z-10 max-w-[1240px] w-full mx-auto flex items-center justify-between gap-4 px-5 sm:px-8 pt-[max(1rem,env(safe-area-inset-top))] pb-4">
          <div class="flex items-center gap-3">
            <div class="w-10 h-10 rounded-2xl bg-gradient-to-tr from-blue-600 to-sky-400 flex items-center justify-center shadow-lg shadow-blue-500/25">
              <svg class="w-5 h-5 text-white" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="2.2">
                <path stroke-linecap="round" stroke-linejoin="round" d="M15 10l4.553-2.276A1 1 0 0121 8.618v6.764a1 1 0 01-1.447.894L15 14M5 18h8a2 2 0 002-2V8a2 2 0 00-2-2H5a2 2 0 00-2 2v8a2 2 0 002 2z" />
              </svg>
            </div>
            <span class="text-lg sm:text-xl font-bold tracking-tight text-white">PresenceCall <span class="text-sky-400">XR</span></span>
          </div>
          <div class="flex items-center gap-3">
            <button id="lobby-quick-start" class="min-h-[44px] px-5 py-2.5 text-xs sm:text-sm font-semibold rounded-2xl bg-blue-600 hover:bg-blue-500 active:scale-[0.98] text-white shadow-lg shadow-blue-600/30 transition-all cursor-pointer whitespace-nowrap">
              Launch Room
            </button>
          </div>
        </header>

        <!-- Main Content -->
        <main class="relative z-10 flex-1 max-w-[1240px] w-full mx-auto px-5 sm:px-8 py-6 sm:py-12 flex flex-col justify-center">
          <div class="grid grid-cols-1 lg:grid-cols-12 gap-8 lg:gap-12 items-center">
            
            <!-- Left Hero Info -->
            <div class="lg:col-span-6 flex flex-col gap-6 text-left">
              <div class="inline-flex items-center gap-2 px-3.5 py-1.5 rounded-full bg-blue-500/10 border border-blue-500/20 text-xs font-semibold text-sky-300 w-fit">
                <span class="w-2 h-2 rounded-full bg-sky-400 animate-pulse"></span>
                Next-Gen Spatial AR Video Calling
              </div>

              <h1 class="text-3xl sm:text-5xl lg:text-6xl font-bold tracking-tight text-white leading-[1.1] text-balance">
                Connect in <span class="bg-gradient-to-r from-blue-400 via-sky-300 to-indigo-300 bg-clip-text text-transparent">Immersive AR</span>
              </h1>

              <p class="text-base sm:text-lg text-slate-300 leading-relaxed max-w-xl">
                Place friends and teammates live in your room with real-time body background segmentation, spatial audio, and seamless multi-device P2P streaming.
              </p>

              <div class="grid grid-cols-1 sm:grid-cols-3 gap-3 pt-2">
                <div class="p-4 rounded-2xl bg-white/[0.04] border border-white/10 backdrop-blur-md flex flex-col gap-1.5">
                  <div class="text-sky-400 font-bold text-sm">01. Code</div>
                  <div class="text-xs text-slate-400 leading-snug">Share a 4-letter room code on both devices.</div>
                </div>
                <div class="p-4 rounded-2xl bg-white/[0.04] border border-white/10 backdrop-blur-md flex flex-col gap-1.5">
                  <div class="text-sky-400 font-bold text-sm">02. Camera</div>
                  <div class="text-xs text-slate-400 leading-snug">Set up one device to share your live video.</div>
                </div>
                <div class="p-4 rounded-2xl bg-white/[0.04] border border-white/10 backdrop-blur-md flex flex-col gap-1.5">
                  <div class="text-sky-400 font-bold text-sm">03. AR View</div>
                  <div class="text-xs text-slate-400 leading-snug">Open AR on your phone to see them standing live.</div>
                </div>
              </div>
            </div>

            <!-- Right Interactive Card (Stunning Reference UI Style) -->
            <div class="lg:col-span-6">
              <div class="p-6 sm:p-8 rounded-[28px] bg-gradient-to-b from-[#131B2E]/90 to-[#0C1220]/95 backdrop-blur-2xl border border-white/15 shadow-[0_25px_60px_-15px_rgba(0,0,0,0.7)] flex flex-col gap-6">
                
                <div class="flex flex-col gap-2">
                  <div class="text-xs font-semibold uppercase tracking-wider text-sky-400">Step 1 of 2</div>
                  <h2 class="text-xl sm:text-2xl font-bold text-white">Choose Device Mode</h2>
                  <p class="text-xs text-slate-400">Select what this screen will be used for in your call.</p>
                </div>

                <!-- Role Selector Cards -->
                <div class="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                  <button
                    id="role-camera-btn"
                    type="button"
                    class="group text-left p-4.5 rounded-2xl border transition-all duration-200 cursor-pointer relative overflow-hidden"
                  >
                    <div class="absolute inset-0 bg-blue-600/5 opacity-0 group-hover:opacity-100 transition-opacity"></div>
                    <div class="relative z-10 flex flex-col gap-2">
                      <div class="w-9 h-9 rounded-xl bg-blue-500/20 border border-blue-500/30 flex items-center justify-center text-sky-300">
                        <svg class="w-5 h-5" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="2">
                          <path stroke-linecap="round" stroke-linejoin="round" d="M15 10l4.553-2.276A1 1 0 0121 8.618v6.764a1 1 0 01-1.447.894L15 14M5 18h8a2 2 0 002-2V8a2 2 0 00-2-2H5a2 2 0 00-2 2v8a2 2 0 002 2z" />
                        </svg>
                      </div>
                      <div class="text-sm font-bold text-white">Share My Camera</div>
                      <div class="text-xs text-slate-400 leading-relaxed">
                        Film yourself from a laptop or spare phone so friends see you.
                      </div>
                    </div>
                  </button>

                  <button
                    id="role-viewer-btn"
                    type="button"
                    class="group text-left p-4.5 rounded-2xl border transition-all duration-200 cursor-pointer relative overflow-hidden"
                  >
                    <div class="absolute inset-0 bg-blue-600/5 opacity-0 group-hover:opacity-100 transition-opacity"></div>
                    <div class="relative z-10 flex flex-col gap-2">
                      <div class="w-9 h-9 rounded-xl bg-indigo-500/20 border border-indigo-500/30 flex items-center justify-center text-indigo-300">
                        <svg class="w-5 h-5" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="2">
                          <path stroke-linecap="round" stroke-linejoin="round" d="M9 20l-5.447-2.724A1 1 0 013 16.382V5.618a1 1 0 011.447-.894L9 7m0 13l6-3m-6 3V7m6 10l4.553 2.276A1 1 0 0021 18.382V7.618a1 1 0 00-.553-.894L15 4m0 13V4m0 0L9 7" />
                        </svg>
                      </div>
                      <div class="text-sm font-bold text-white">View Caller in AR</div>
                      <div class="text-xs text-slate-400 leading-relaxed">
                        Open phone camera to see caller standing live in your room.
                      </div>
                    </div>
                  </button>
                </div>

                <!-- Inputs Grid -->
                <div class="grid grid-cols-1 sm:grid-cols-2 gap-4 pt-1">
                  <label class="flex flex-col gap-1.5">
                    <span class="text-xs font-semibold text-slate-300">Your Name</span>
                    <input
                      id="lobby-name-input"
                      type="text"
                      maxlength="32"
                      autocomplete="name"
                      enterkeyhint="next"
                      placeholder="e.g. Alex"
                      value="${this.escapeHtml(this.displayName)}"
                      class="min-h-[48px] px-4 py-3 text-sm rounded-2xl bg-[#090D16] border border-white/10 text-white placeholder:text-slate-600 focus:outline-none focus:border-blue-500 transition-all shadow-inner"
                    />
                  </label>

                  <div class="flex flex-col gap-1.5">
                    <span class="text-xs font-semibold text-slate-300">Room Code</span>
                    <div class="flex gap-2">
                      <input
                        id="lobby-room-input"
                        type="text"
                        maxlength="24"
                        autocapitalize="characters"
                        autocomplete="off"
                        spellcheck="false"
                        enterkeyhint="go"
                        value="${this.escapeHtml(this.roomId)}"
                        class="flex-1 min-w-0 min-h-[48px] px-4 py-3 text-sm font-mono-tabular uppercase rounded-2xl bg-[#090D16] border border-white/10 text-white focus:outline-none focus:border-blue-500 transition-all shadow-inner tracking-wider"
                      />
                      <button
                        id="lobby-new-code"
                        type="button"
                        class="min-h-[48px] px-4 text-xs font-semibold rounded-2xl bg-white/5 hover:bg-white/10 active:scale-[0.98] border border-white/10 text-slate-200 transition-all cursor-pointer whitespace-nowrap"
                      >
                        Random
                      </button>
                    </div>
                  </div>
                </div>

                <!-- Room Preview & Error -->
                <div id="lobby-room-preview" class="px-4 py-3 rounded-2xl bg-[#090D16]/70 border border-white/5 text-xs text-slate-400 flex items-center gap-2.5">
                  <span class="w-2 h-2 rounded-full bg-emerald-400"></span>
                  <span>Checking room status...</span>
                </div>

                <div id="lobby-error" class="hidden px-4 py-3 rounded-2xl bg-rose-500/10 border border-rose-500/30 text-xs text-rose-200"></div>

                <!-- Action Button -->
                <button
                  id="lobby-start-btn"
                  type="button"
                  class="w-full min-h-[52px] py-3.5 px-6 text-sm font-bold rounded-2xl bg-gradient-to-r from-blue-600 to-sky-500 hover:from-blue-500 hover:to-sky-400 active:scale-[0.98] text-white shadow-xl shadow-blue-600/35 transition-all cursor-pointer"
                >
                  Open Camera &amp; Start Room
                </button>

              </div>
            </div>

          </div>
        </main>
      </div>
    `;

    this.roleCameraBtn = this.container.querySelector('#role-camera-btn') as HTMLButtonElement;
    this.roleViewerBtn = this.container.querySelector('#role-viewer-btn') as HTMLButtonElement;
    this.roomInput = this.container.querySelector('#lobby-room-input') as HTMLInputElement;
    this.nameInput = this.container.querySelector('#lobby-name-input') as HTMLInputElement;
    this.startBtn = this.container.querySelector('#lobby-start-btn') as HTMLButtonElement;
    this.roomPreviewEl = this.container.querySelector('#lobby-room-preview') as HTMLElement;
    this.errorEl = this.container.querySelector('#lobby-error') as HTMLElement;

    this.syncRoleStyles();
    this.bindEvents();
  }

  private bindEvents(): void {
    this.roleCameraBtn.onclick = () => {
      this.selectedRole = 'camera';
      this.syncRoleStyles();
    };

    this.roleViewerBtn.onclick = () => {
      this.selectedRole = 'viewer';
      this.syncRoleStyles();
    };

    const newCodeBtn = this.container.querySelector('#lobby-new-code') as HTMLButtonElement;
    newCodeBtn.onclick = () => {
      this.roomId = randomRoomCode();
      this.roomInput.value = this.roomId;
      void this.checkRoomStatus();
    };

    this.roomInput.oninput = () => {
      this.roomId = this.roomInput.value
        .toUpperCase()
        .replace(/[^A-Z0-9-]/g, '')
        .slice(0, 24);
      this.roomInput.value = this.roomId;
      window.clearTimeout(this.roomCheckTimer);
      this.roomCheckTimer = window.setTimeout(() => {
        void this.checkRoomStatus();
      }, 250);
    };

    const triggerStart = () => {
      const cleanRoom = this.roomInput.value
        .trim()
        .toUpperCase()
        .replace(/[^A-Z0-9-]/g, '');
      if (cleanRoom.length < 2) {
        this.errorEl.textContent = 'Enter a room code with at least 2 characters.';
        this.errorEl.classList.remove('hidden');
        return;
      }
      this.errorEl.classList.add('hidden');
      const name = this.nameInput.value.trim() || (this.selectedRole === 'camera' ? 'Camera Host' : 'AR Guest');
      const motionPermissionPromise =
        this.selectedRole === 'viewer' ? requestMobileMotionPermission() : undefined;
      this.onStart({
        roomId: cleanRoom,
        name,
        role: this.selectedRole,
        motionPermissionPromise,
      });
    };

    this.nameInput.onkeydown = (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        this.roomInput.focus();
      }
    };

    this.roomInput.onkeydown = (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        triggerStart();
      }
    };

    this.startBtn.onclick = triggerStart;
    const quickStart = this.container.querySelector('#lobby-quick-start') as HTMLButtonElement;
    quickStart.onclick = triggerStart;
  }

  private syncRoleStyles(): void {
    const activeCls =
      'group text-left p-4.5 rounded-2xl border border-blue-500 bg-blue-600/15 shadow-lg shadow-blue-500/10 transition-all duration-200 cursor-pointer relative overflow-hidden';
    const idleCls =
      'group text-left p-4.5 rounded-2xl border border-white/10 bg-[#090D16] hover:border-white/25 transition-all duration-200 cursor-pointer relative overflow-hidden';

    this.roleCameraBtn.className = this.selectedRole === 'camera' ? activeCls : idleCls;
    this.roleViewerBtn.className = this.selectedRole === 'viewer' ? activeCls : idleCls;

    this.startBtn.textContent =
      this.selectedRole === 'camera' ? 'Open Camera & Start Room' : 'Open AR Camera';
  }

  private async checkRoomStatus(): Promise<void> {
    if (this.roomId.length < 2) {
      this.roomPreviewEl.innerHTML = `<span class="w-2 h-2 rounded-full bg-amber-400"></span><span>Enter at least 2 characters for a room code.</span>`;
      return;
    }
    try {
      const res = await fetch(getApiUrl(`/api/rooms/${encodeURIComponent(this.roomId)}`));
      const contentType = res.headers.get('content-type') ?? '';
      if (!res.ok || !contentType.includes('application/json')) {
        this.roomPreviewEl.innerHTML = `<span class="w-2 h-2 rounded-full bg-emerald-400 shadow-[0_0_8px_rgba(52,211,153,0.7)]"></span><span>Room ${this.escapeHtml(this.roomId)} ready · Serverless P2P</span>`;
        return;
      }
      const data = (await res.json()) as { roomId: string; peers: PeerInfo[] };
      if (data.peers.length === 0) {
        this.roomPreviewEl.innerHTML = `<span class="w-2 h-2 rounded-full bg-emerald-400 shadow-[0_0_8px_rgba(52,211,153,0.7)]"></span><span>Room ${this.escapeHtml(data.roomId)} is ready · No active devices yet</span>`;
      } else {
        const cams = data.peers.filter((p) => p.role === 'camera').length;
        const viewers = data.peers.filter((p) => p.role === 'viewer').length;
        this.roomPreviewEl.innerHTML = `<span class="w-2 h-2 rounded-full bg-emerald-400 shadow-[0_0_8px_rgba(52,211,153,0.7)]"></span><span>Room ${this.escapeHtml(data.roomId)} active · ${cams} Camera Beacon${cams === 1 ? '' : 's'} · ${viewers} AR Viewer${viewers === 1 ? '' : 's'}</span>`;
      }
    } catch {
      this.roomPreviewEl.innerHTML = `<span class="w-2 h-2 rounded-full bg-emerald-400 shadow-[0_0_8px_rgba(52,211,153,0.7)]"></span><span>Room ${this.escapeHtml(this.roomId)} ready · Serverless P2P</span>`;
    }
  }

  private escapeHtml(str: string): string {
    return str
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }
}
