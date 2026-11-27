import type { DeviceRole, PeerInfo } from '../types/signaling';
import { getApiUrl } from '../utils/serverUrl';

export interface LobbyStartParams {
  roomId: string;
  name: string;
  role: DeviceRole;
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
      <div class="min-h-[100dvh] bg-[#0B0D12] text-[#F4F6FA] flex flex-col">
        <header class="max-w-[1200px] w-full mx-auto flex items-center justify-between gap-4 px-4 sm:px-6 pt-[max(0.75rem,env(safe-area-inset-top))] pb-3 sm:py-5 border-b border-white/10">
          <a href="/" class="text-base sm:text-lg font-semibold tracking-tight text-white whitespace-nowrap shrink-0 min-h-[44px] inline-flex items-center">
            PresenceCall XR
          </a>
          <nav class="hidden md:flex items-center gap-6 text-sm text-slate-400">
            <a href="#workflow" class="hover:text-white transition-colors whitespace-nowrap shrink-0">Two-Device Setup</a>
            <a href="#capabilities" class="hover:text-white transition-colors whitespace-nowrap shrink-0">Spatial Features</a>
          </nav>
          <div class="flex items-center shrink-0">
            <button id="lobby-quick-start" class="min-h-[44px] px-4 py-2 text-xs sm:text-sm font-semibold rounded-xl bg-[#38BDF8] hover:bg-[#7DD3FC] active:scale-[0.98] text-[#07111A] transition-all whitespace-nowrap shrink-0">
              Start Session
            </button>
          </div>
        </header>

        <main class="flex-1 max-w-[1200px] w-full mx-auto px-4 sm:px-6 pt-5 pb-[max(2rem,env(safe-area-inset-bottom))] sm:py-12 flex flex-col gap-10 sm:gap-16">
          <section class="grid grid-cols-1 lg:grid-cols-12 gap-8 lg:gap-10 items-stretch">
            <div class="order-2 lg:order-1 lg:col-span-6 flex flex-col justify-between gap-6 sm:gap-8 py-1 sm:py-2">
              <div class="flex flex-col gap-3 sm:gap-5">
                <div class="text-xs font-medium text-[#38BDF8]">
                  Multi-Device Spatial Calling · WebRTC + WebXR
                </div>
                <h1 class="text-2xl sm:text-5xl font-semibold tracking-tight text-white leading-[1.15] text-balance">
                  See each other standing live in the room.
                </h1>
                <p class="text-sm sm:text-base text-slate-300 leading-relaxed max-w-xl">
                  Use one device as a wide-angle Camera Beacon to capture your full body, and your phone or XR headset as a pure AR Spatial Viewer—eliminating mobile dual-camera limits while streaming low-latency video and audio directly into your space.
                </p>
              </div>

              <div class="grid grid-cols-3 gap-4 sm:gap-6 pt-5 sm:pt-6 border-t border-white/10">
                <div>
                  <div class="text-base sm:text-lg font-semibold font-mono-tabular text-white">Live P2P</div>
                  <div class="text-xs text-slate-400 mt-1">Direct WebRTC stream</div>
                </div>
                <div>
                  <div class="text-base sm:text-lg font-semibold font-mono-tabular text-white">On-Device</div>
                  <div class="text-xs text-slate-400 mt-1">MediaPipe body cutout</div>
                </div>
                <div>
                  <div class="text-base sm:text-lg font-semibold font-mono-tabular text-white">6DoF AR</div>
                  <div class="text-xs text-slate-400 mt-1">Depth &amp; floor grounding</div>
                </div>
              </div>
            </div>

            <div class="order-1 lg:order-2 lg:col-span-6">
              <div class="h-full p-4 sm:p-8 rounded-2xl bg-[#131722] border border-white/10 flex flex-col justify-between gap-5 sm:gap-6">
                <div class="flex flex-col gap-4 sm:gap-5">
                  <div>
                    <h2 class="text-lg font-semibold text-white">Configure This Device</h2>
                    <p class="text-xs text-slate-400 mt-1">
                      Join the same room code across your Camera Beacon and AR Viewer devices.
                    </p>
                  </div>

                  <div class="grid grid-cols-2 gap-2.5 sm:gap-3">
                    <button
                      id="role-camera-btn"
                      type="button"
                      class="text-left p-3.5 sm:p-4 min-h-[84px] rounded-xl border transition-colors active:scale-[0.99]"
                    >
                      <div class="text-sm font-semibold text-white">Camera Beacon</div>
                      <div class="text-xs text-slate-400 mt-1 leading-snug">
                        Spare phone or laptop filming your body.
                      </div>
                    </button>

                    <button
                      id="role-viewer-btn"
                      type="button"
                      class="text-left p-3.5 sm:p-4 min-h-[84px] rounded-xl border transition-colors active:scale-[0.99]"
                    >
                      <div class="text-sm font-semibold text-white">AR Viewer</div>
                      <div class="text-xs text-slate-400 mt-1 leading-snug">
                        Phone or XR headset showing them live.
                      </div>
                    </button>
                  </div>

                  <div class="grid grid-cols-1 sm:grid-cols-2 gap-3.5 sm:gap-4">
                    <label class="flex flex-col gap-1.5">
                      <span class="text-xs font-medium text-slate-300">Your Name</span>
                      <input
                        id="lobby-name-input"
                        type="text"
                        maxlength="32"
                        autocomplete="name"
                        enterkeyhint="next"
                        placeholder="Alex"
                        value="${this.escapeHtml(this.displayName)}"
                        class="min-h-[44px] px-3.5 py-2.5 text-base sm:text-sm rounded-xl bg-[#0B0D12] border border-white/10 text-white placeholder:text-slate-600 focus:outline-none focus:border-[#38BDF8]"
                      />
                    </label>

                    <div class="flex flex-col gap-1.5">
                      <span class="text-xs font-medium text-slate-300">Room Code</span>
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
                          class="flex-1 min-w-0 min-h-[44px] px-3.5 py-2.5 text-base sm:text-sm font-mono-tabular uppercase rounded-xl bg-[#0B0D12] border border-white/10 text-white focus:outline-none focus:border-[#38BDF8]"
                        />
                        <button
                          id="lobby-new-code"
                          type="button"
                          class="min-h-[44px] min-w-[56px] px-3.5 py-2 text-xs font-medium rounded-xl bg-white/5 hover:bg-white/10 active:scale-[0.98] border border-white/10 text-slate-200 whitespace-nowrap"
                        >
                          New
                        </button>
                      </div>
                    </div>
                  </div>

                  <div id="lobby-room-preview" class="px-3.5 py-2.5 rounded-xl bg-[#0B0D12] border border-white/5 text-xs text-slate-400">
                    Checking room activity...
                  </div>

                  <div id="lobby-error" class="hidden px-3.5 py-2.5 rounded-xl bg-red-500/10 border border-red-500/30 text-xs text-red-200"></div>
                </div>

                <button
                  id="lobby-start-btn"
                  type="button"
                  class="w-full min-h-[50px] py-3.5 px-6 text-sm font-semibold rounded-xl bg-[#38BDF8] hover:bg-[#7DD3FC] active:scale-[0.98] text-[#07111A] transition-all"
                >
                  Start Camera Beacon
                </button>
              </div>
            </div>
          </section>

          <section id="workflow" class="pt-8 border-t border-white/10 flex flex-col gap-6">
            <h2 class="text-lg sm:text-xl font-semibold text-white">How the Two-Device Rig Works</h2>
            <div class="grid grid-cols-1 md:grid-cols-3 gap-6 sm:gap-8">
              <div class="flex flex-col gap-2">
                <div class="text-xs font-mono-tabular text-[#38BDF8]">01</div>
                <h3 class="text-base font-semibold text-white">Set Up Camera Beacons</h3>
                <p class="text-sm text-slate-400 leading-relaxed">
                  Open Camera Beacon on your laptop or a spare phone on a stand 2–3 meters away so your full posture and gestures stay framed.
                </p>
              </div>
              <div class="flex flex-col gap-2">
                <div class="text-xs font-mono-tabular text-[#38BDF8]">02</div>
                <h3 class="text-base font-semibold text-white">Scan QR on Your AR Device</h3>
                <p class="text-sm text-slate-400 leading-relaxed">
                  Open the generated AR Viewer link on your phone or XR headset. Your device camera stays free for passthrough AR without self-camera conflicts.
                </p>
              </div>
              <div class="flex flex-col gap-2">
                <div class="text-xs font-mono-tabular text-[#38BDF8]">03</div>
                <h3 class="text-base font-semibold text-white">Place &amp; Talk Live</h3>
                <p class="text-sm text-slate-400 leading-relaxed">
                  Real-time MediaPipe segmentation removes the caller's background and grounds them on your floor with contact shadows, depth occlusion, and live voice.
                </p>
              </div>
            </div>
          </section>

          <section id="capabilities" class="pt-8 border-t border-white/10 grid grid-cols-1 md:grid-cols-2 gap-6 sm:gap-8 pb-4">
            <div class="flex flex-col gap-2">
              <h3 class="text-base font-semibold text-white">Self-Check &amp; Desktop Simulator Support</h3>
              <p class="text-sm text-slate-400 leading-relaxed">
                Testing with one laptop and one phone? Start Camera Beacon on your laptop, scan the QR code with your phone, and immediately project your own live cutout in AR—or open two browser tabs and use the built-in XR Blocks Simulator.
              </p>
            </div>
            <div class="flex flex-col gap-2">
              <h3 class="text-base font-semibold text-white">Flexible Mic &amp; Cutout Controls</h3>
              <p class="text-sm text-slate-400 leading-relaxed">
                Speak into your across-the-room Camera Beacon mic or toggle your phone/headset mic on in AR. Switch live between AI Person Cutout, Wall/Chroma Key, and Portal Window modes with adjustable height and edge feathering.
              </p>
            </div>
          </section>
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
      this.onStart({
        roomId: cleanRoom,
        name,
        role: this.selectedRole,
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
      'text-left p-3.5 sm:p-4 min-h-[84px] rounded-xl border border-[#38BDF8] bg-[#38BDF8]/10 transition-all active:scale-[0.99]';
    const idleCls =
      'text-left p-3.5 sm:p-4 min-h-[84px] rounded-xl border border-white/10 bg-[#0B0D12] hover:border-white/25 transition-all active:scale-[0.99]';

    this.roleCameraBtn.className = this.selectedRole === 'camera' ? activeCls : idleCls;
    this.roleViewerBtn.className = this.selectedRole === 'viewer' ? activeCls : idleCls;

    this.startBtn.textContent =
      this.selectedRole === 'camera' ? 'Start Camera Beacon' : 'Enter AR Spatial Viewer';
  }

  private async checkRoomStatus(): Promise<void> {
    if (this.roomId.length < 2) {
      this.roomPreviewEl.textContent = 'Enter at least 2 characters for a room code.';
      return;
    }
    try {
      const res = await fetch(getApiUrl(`/api/rooms/${encodeURIComponent(this.roomId)}`));
      const contentType = res.headers.get('content-type') ?? '';
      if (!res.ok || !contentType.includes('application/json')) {
        this.roomPreviewEl.textContent =
          'Signaling backend offline · Static hosting (e.g. Vercel) requires VITE_SIGNALING_URL or node server.ts';
        return;
      }
      const data = (await res.json()) as { roomId: string; peers: PeerInfo[] };
      if (data.peers.length === 0) {
        this.roomPreviewEl.textContent = `Room ${data.roomId} is ready · No active devices yet`;
      } else {
        const cams = data.peers.filter((p) => p.role === 'camera').length;
        const viewers = data.peers.filter((p) => p.role === 'viewer').length;
        this.roomPreviewEl.textContent = `Room ${data.roomId} active · ${cams} Camera Beacon${cams === 1 ? '' : 's'} · ${viewers} AR Viewer${viewers === 1 ? '' : 's'}`;
      }
    } catch {
      this.roomPreviewEl.textContent =
        'Signaling backend unreachable · Check server.ts or VITE_SIGNALING_URL';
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
