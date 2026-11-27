import * as THREE from 'three';
import * as xb from 'xrblocks';
import type { CutoutMode, PeerInfo } from '../types/signaling';
import { WebRTCManager } from '../rtc/WebRTCManager';
import { PersonSegmenter } from '../vision/PersonSegmenter';
import { HoloPersonScript } from './HoloPersonScript';

export interface ARViewerConfig {
  roomId: string;
  name: string;
  onLeave: () => void;
}

class SpatialControlCard extends xb.Script {
  private card!: xb.UICard;
  private statusText!: xb.UIText;
  private modeBtn!: xb.UIButton;
  private muteBtn!: xb.UIButton;
  private onPlace: () => void;
  private onCycleMode: () => CutoutMode;
  private onHeightStep: (delta: number) => void;
  private onToggleMute: () => boolean;

  constructor(callbacks: {
    onPlace: () => void;
    onCycleMode: () => CutoutMode;
    onHeightStep: (delta: number) => void;
    onToggleMute: () => boolean;
  }) {
    super();
    this.name = 'SpatialControlCard';
    this.onPlace = callbacks.onPlace;
    this.onCycleMode = callbacks.onCycleMode;
    this.onHeightStep = callbacks.onHeightStep;
    this.onToggleMute = callbacks.onToggleMute;
  }

  init(): void {
    this.card = new xb.UICard({
      size: { width: 0.78, height: 'auto' },
      pixelSize: 0.0011,
      manipulation: true,
      edge: true,
      style: {
        backgroundColor: '#0F131C',
        borderRadius: 24,
        borderWidth: 1.5,
        borderColor: '#263044',
        padding: 18,
        gap: 12,
        flexDirection: 'column',
      },
    });
    this.card.position.set(-0.62, 0.92, -1.25);
    this.card.rotation.y = 0.35;

    this.statusText = new xb.UIText({
      text: 'Waiting for Camera Beacon...',
      style: {
        fontSize: 20,
        fontWeight: 'medium',
        color: '#E2E8F0',
      },
    });
    this.card.add(this.statusText);

    const row = new xb.UIPanel({
      style: {
        flexDirection: 'row',
        gap: 10,
        alignItems: 'center',
      },
    });

    const placeBtn = new xb.UIButton({
      label: 'Place Here',
      onClick: () => this.onPlace(),
      style: {
        backgroundColor: '#38BDF8',
        color: '#07111A',
        fontSize: 18,
        fontWeight: 'bold',
        paddingLeft: 18,
        paddingRight: 18,
        paddingTop: 10,
        paddingBottom: 10,
        borderRadius: 12,
      },
    });

    this.modeBtn = new xb.UIButton({
      label: 'Cutout: AI',
      onClick: () => {
        const next = this.onCycleMode();
        this.modeBtn.label = `Cutout: ${next === 'ai' ? 'AI' : next === 'chroma' ? 'Key' : 'Portal'}`;
      },
      style: {
        backgroundColor: '#1E293B',
        color: '#F4F6FA',
        fontSize: 18,
        paddingLeft: 16,
        paddingRight: 16,
        paddingTop: 10,
        paddingBottom: 10,
        borderRadius: 12,
      },
    });

    const tallerBtn = new xb.UIButton({
      label: '+ Size',
      onClick: () => this.onHeightStep(0.1),
      style: {
        backgroundColor: '#1E293B',
        color: '#F4F6FA',
        fontSize: 18,
        paddingLeft: 14,
        paddingRight: 14,
        paddingTop: 10,
        paddingBottom: 10,
        borderRadius: 12,
      },
    });

    const smallerBtn = new xb.UIButton({
      label: '- Size',
      onClick: () => this.onHeightStep(-0.1),
      style: {
        backgroundColor: '#1E293B',
        color: '#F4F6FA',
        fontSize: 18,
        paddingLeft: 14,
        paddingRight: 14,
        paddingTop: 10,
        paddingBottom: 10,
        borderRadius: 12,
      },
    });

    this.muteBtn = new xb.UIButton({
      label: 'Audio: On',
      onClick: () => {
        const muted = this.onToggleMute();
        this.muteBtn.label = muted ? 'Audio: Muted' : 'Audio: On';
      },
      style: {
        backgroundColor: '#1E293B',
        color: '#F4F6FA',
        fontSize: 18,
        paddingLeft: 16,
        paddingRight: 16,
        paddingTop: 10,
        paddingBottom: 10,
        borderRadius: 12,
      },
    });

    const exitBtn = new xb.UIExitButton({
      label: 'Exit',
      style: {
        fontSize: 18,
        paddingLeft: 14,
        paddingRight: 14,
        paddingTop: 10,
        paddingBottom: 10,
        borderRadius: 12,
      },
    });

    row.add(placeBtn, this.modeBtn, tallerBtn, smallerBtn, this.muteBtn, exitBtn);
    this.card.add(row);
    this.add(this.card);
  }

  setStatus(text: string): void {
    if (this.statusText) {
      this.statusText.text = text;
    }
  }

  setModeLabel(mode: CutoutMode): void {
    if (this.modeBtn) {
      this.modeBtn.label = `Cutout: ${mode === 'ai' ? 'AI' : mode === 'chroma' ? 'Key' : 'Portal'}`;
    }
  }

  setMutedLabel(muted: boolean): void {
    if (this.muteBtn) {
      this.muteBtn.label = muted ? 'Audio: Muted' : 'Audio: On';
    }
  }
}

export class ARViewerApp {
  private rootContainer: HTMLElement;
  private config: ARViewerConfig;
  private rtc: WebRTCManager;
  private segmenter: PersonSegmenter;
  private holoPerson: HoloPersonScript;
  private spatialCard: SpatialControlCard;

  private remoteVideoEl: HTMLVideoElement;
  private audioElements = new Map<string, HTMLAudioElement>();
  private micStream: MediaStream | null = null;
  private activeCameraPeerId: string | null = null;
  private remoteStreams = new Map<string, { stream: MediaStream; peer: PeerInfo }>();

  private cutoutMode: CutoutMode = 'ai';
  private personHeight = 1.72;
  private softness = 0.14;
  private faceCamera = true;
  private occlusionEnabled = true;
  private speakerMuted = false;
  private viewerMicOn = false;
  private hudCollapsed = false;

  private hudWrapper!: HTMLElement;
  private hudDockEl!: HTMLElement;
  private hudToggleBtn!: HTMLButtonElement;
  private topStatusEl!: HTMLElement;
  private feedSelectEl!: HTMLSelectElement;
  private heightValEl!: HTMLElement;
  private speakerBtnEl!: HTMLButtonElement;
  private micBtnEl!: HTMLButtonElement;
  private statsTimerId = 0;

  constructor(rootContainer: HTMLElement, config: ARViewerConfig) {
    this.rootContainer = rootContainer;
    this.config = config;
    this.segmenter = new PersonSegmenter();

    // Hidden active video element kept in DOM so mobile browsers continuously decode WebRTC frames
    this.remoteVideoEl = document.createElement('video');
    this.remoteVideoEl.autoplay = true;
    this.remoteVideoEl.playsInline = true;
    this.remoteVideoEl.muted = false;
    this.remoteVideoEl.style.position = 'fixed';
    this.remoteVideoEl.style.width = '2px';
    this.remoteVideoEl.style.height = '2px';
    this.remoteVideoEl.style.opacity = '0.001';
    this.remoteVideoEl.style.pointerEvents = 'none';
    this.remoteVideoEl.style.zIndex = '-1';
    document.body.appendChild(this.remoteVideoEl);

    this.holoPerson = new HoloPersonScript({
      segmenter: this.segmenter,
    });

    this.spatialCard = new SpatialControlCard({
      onPlace: () => this.holoPerson.placeInFrontOfUser(2.1),
      onCycleMode: () => {
        const order: CutoutMode[] = ['ai', 'chroma', 'full'];
        const next = order[(order.indexOf(this.cutoutMode) + 1) % order.length];
        this.setCutoutMode(next);
        return next;
      },
      onHeightStep: (delta) => {
        this.setHeight(THREE.MathUtils.clamp(this.personHeight + delta, 1.1, 2.2));
      },
      onToggleMute: () => {
        this.toggleSpeakerMute();
        return this.speakerMuted;
      },
    });

    this.rtc = new WebRTCManager({
      onConnectionStatus: (status) => this.updateConnectionBadge(status),
      onPeersChanged: (peers, selfId) => this.handlePeersChanged(peers, selfId),
      onRemoteStream: (peerId, stream, peer) => this.handleRemoteStream(peerId, stream, peer),
      onRemoteStreamRemoved: (peerId) => this.handleRemoteStreamRemoved(peerId),
    });

    this.buildDomOverlay();
    void this.startXRAndNetwork();
  }

  private buildDomOverlay(): void {
    this.rootContainer.innerHTML = '';

    this.hudWrapper = document.createElement('div');
    this.hudWrapper.className = 'fixed inset-0 pointer-events-none z-20 flex flex-col justify-between p-4';
    this.hudWrapper.innerHTML = `
      <div class="flex items-center justify-between gap-4">
        <div class="pointer-events-auto inline-flex items-center gap-3 px-3.5 py-2 rounded-xl bg-[#0B0D12]/85 border border-white/10 text-xs">
          <span class="font-semibold text-white">PresenceCall XR</span>
          <span class="text-slate-500" aria-hidden="true">·</span>
          <span class="font-mono-tabular text-slate-300">Room ${this.escapeHtml(this.config.roomId)}</span>
          <span class="text-slate-500" aria-hidden="true">·</span>
          <span id="ar-top-status" class="text-slate-300">Waiting for Camera Beacon</span>
        </div>

        <button
          id="ar-leave-btn"
          class="pointer-events-auto px-3.5 py-2 text-xs font-medium text-slate-200 bg-[#0B0D12]/85 hover:bg-[#131722] border border-white/10 rounded-xl transition-colors whitespace-nowrap"
        >
          Leave
        </button>
      </div>

      <div class="flex flex-col items-center gap-2">
        <button
          id="ar-dock-toggle"
          class="pointer-events-auto px-3.5 py-1 text-[11px] font-medium text-slate-300 bg-[#0B0D12]/85 hover:bg-[#131722] border border-white/10 rounded-lg transition-colors"
        >
          Hide Controls
        </button>

        <div
          id="ar-dock"
          class="pointer-events-auto w-full max-w-[920px] p-3.5 rounded-2xl bg-[#0B0D12]/90 border border-white/10 flex flex-wrap items-center justify-between gap-3 transition-transform duration-200"
        >
          <div class="flex flex-wrap items-center gap-2">
            <select id="ar-feed-select" aria-label="Active camera feed" class="px-3 py-2 text-xs rounded-lg bg-[#131722] border border-white/10 text-white max-w-[170px] truncate">
              <option value="">No camera feeds</option>
            </select>

            <div class="flex items-center gap-1 p-1 rounded-lg bg-[#131722] border border-white/5">
              <button data-mode="ai" class="ar-mode-btn px-2.5 py-1 text-xs font-medium rounded-md bg-[#38BDF8] text-[#07111A] whitespace-nowrap">AI Cutout</button>
              <button data-mode="chroma" class="ar-mode-btn px-2.5 py-1 text-xs font-medium rounded-md text-slate-300 hover:text-white whitespace-nowrap">Wall Key</button>
              <button data-mode="full" class="ar-mode-btn px-2.5 py-1 text-xs font-medium rounded-md text-slate-300 hover:text-white whitespace-nowrap">Portal</button>
            </div>
          </div>

          <div class="flex flex-wrap items-center gap-3">
            <label class="flex items-center gap-2 text-xs text-slate-300">
              <span>Height</span>
              <input id="ar-height-slider" type="range" min="1.1" max="2.2" step="0.02" value="1.72" class="w-20 accent-[#38BDF8]" />
              <span id="ar-height-val" class="font-mono-tabular text-slate-200 w-10">1.72m</span>
            </label>

            <label class="flex items-center gap-2 text-xs text-slate-300">
              <span>Edge</span>
              <input id="ar-edge-slider" type="range" min="0.02" max="0.35" step="0.01" value="0.14" class="w-16 accent-[#38BDF8]" />
            </label>
          </div>

          <div class="flex flex-wrap items-center gap-2">
            <button id="ar-place-btn" class="px-3 py-2 text-xs font-semibold rounded-lg bg-[#38BDF8] hover:bg-[#7DD3FC] text-[#07111A] transition-colors whitespace-nowrap">
              Place In Front
            </button>
            <button id="ar-face-btn" class="px-3 py-2 text-xs font-medium rounded-lg bg-[#131722] border border-white/10 text-white whitespace-nowrap">
              Face Me: On
            </button>
            <button id="ar-occ-btn" class="px-3 py-2 text-xs font-medium rounded-lg bg-[#131722] border border-white/10 text-white whitespace-nowrap">
              Depth Occlusion: On
            </button>
            <button id="ar-mic-btn" class="px-3 py-2 text-xs font-medium rounded-lg bg-[#131722] border border-white/10 text-slate-300 whitespace-nowrap">
              Headset Mic: Off
            </button>
            <button id="ar-speaker-btn" class="px-3 py-2 text-xs font-medium rounded-lg bg-[#131722] border border-white/10 text-white whitespace-nowrap">
              Audio: On
            </button>
          </div>
        </div>
      </div>
    `;

    document.body.appendChild(this.hudWrapper);

    this.hudDockEl = this.hudWrapper.querySelector('#ar-dock') as HTMLElement;
    this.hudToggleBtn = this.hudWrapper.querySelector('#ar-dock-toggle') as HTMLButtonElement;
    this.topStatusEl = this.hudWrapper.querySelector('#ar-top-status') as HTMLElement;
    this.feedSelectEl = this.hudWrapper.querySelector('#ar-feed-select') as HTMLSelectElement;
    this.heightValEl = this.hudWrapper.querySelector('#ar-height-val') as HTMLElement;
    this.speakerBtnEl = this.hudWrapper.querySelector('#ar-speaker-btn') as HTMLButtonElement;
    this.micBtnEl = this.hudWrapper.querySelector('#ar-mic-btn') as HTMLButtonElement;

    this.bindHudEvents();
  }

  private bindHudEvents(): void {
    const leaveBtn = this.hudWrapper.querySelector('#ar-leave-btn') as HTMLButtonElement;
    leaveBtn.onclick = () => {
      this.dispose();
      this.config.onLeave();
    };

    this.hudToggleBtn.onclick = () => {
      this.hudCollapsed = !this.hudCollapsed;
      this.hudDockEl.style.display = this.hudCollapsed ? 'none' : 'flex';
      this.hudToggleBtn.textContent = this.hudCollapsed ? 'Show Controls' : 'Hide Controls';
    };

    this.feedSelectEl.onchange = () => {
      const selectedId = this.feedSelectEl.value;
      if (selectedId) {
        this.activateCameraFeed(selectedId);
      }
    };

    const modeButtons = this.hudWrapper.querySelectorAll<HTMLButtonElement>('.ar-mode-btn');
    modeButtons.forEach((btn) => {
      btn.onclick = () => {
        const mode = btn.dataset.mode as CutoutMode;
        this.setCutoutMode(mode);
      };
    });

    const heightSlider = this.hudWrapper.querySelector('#ar-height-slider') as HTMLInputElement;
    heightSlider.oninput = () => {
      this.setHeight(parseFloat(heightSlider.value));
    };

    const edgeSlider = this.hudWrapper.querySelector('#ar-edge-slider') as HTMLInputElement;
    edgeSlider.oninput = () => {
      this.softness = parseFloat(edgeSlider.value);
      this.holoPerson.setSoftness(this.softness);
    };

    const placeBtn = this.hudWrapper.querySelector('#ar-place-btn') as HTMLButtonElement;
    placeBtn.onclick = () => {
      this.holoPerson.placeInFrontOfUser(2.1);
    };

    const faceBtn = this.hudWrapper.querySelector('#ar-face-btn') as HTMLButtonElement;
    faceBtn.onclick = () => {
      this.faceCamera = !this.faceCamera;
      this.holoPerson.setFaceCamera(this.faceCamera);
      faceBtn.textContent = this.faceCamera ? 'Face Me: On' : 'Face Me: Off';
    };

    const occBtn = this.hudWrapper.querySelector('#ar-occ-btn') as HTMLButtonElement;
    occBtn.onclick = () => {
      this.occlusionEnabled = !this.occlusionEnabled;
      this.holoPerson.setOcclusionEnabled(this.occlusionEnabled);
      occBtn.textContent = this.occlusionEnabled
        ? 'Depth Occlusion: On'
        : 'Depth Occlusion: Off';
    };

    this.speakerBtnEl.onclick = () => {
      this.toggleSpeakerMute();
    };

    this.micBtnEl.onclick = () => {
      void this.toggleViewerMic();
    };
  }

  private async startXRAndNetwork(): Promise<void> {
    // Initialize MediaPipe segmenter in background
    void this.segmenter.init().then((ok) => {
      if (!ok && this.cutoutMode === 'ai') {
        this.setCutoutMode('chroma');
      }
    });

    // Configure XR Blocks without opening device front camera (deviceCamera stays disabled)
    const options = new xb.Options();
    options.setAppTitle(`Room ${this.config.roomId} · AR Spatial Viewer`);
    options.setAppDescription(
      'Enter AR on your phone or headset, or launch the Desktop Simulator to place the live remote person in your space.',
    );
    options.enableDepth();
    options.depth.occlusion.enabled = true;
    options.depth.depthTexture.enabled = true;
    options.enableHands();
    options.enableControllers();
    options.enableReticles();
    options.xrButton.showEnterSimulatorButton = true;

    xb.add(this.holoPerson);
    xb.add(this.spatialCard);

    // Light ambient illumination for spatial UI and simulator environment
    const hemiScript = new xb.Script();
    hemiScript.init = function () {
      this.add(new THREE.HemisphereLight(0xf8fafc, 0x334155, 1.4));
    };
    xb.add(hemiScript);

    await xb.init(options);

    // Connect WebRTC signaling
    this.rtc.connect({
      roomId: this.config.roomId,
      name: this.config.name,
      role: 'viewer',
      localStream: null,
    });

    this.statsTimerId = window.setInterval(() => {
      void this.refreshLiveStats();
    }, 2000);
  }

  private setCutoutMode(mode: CutoutMode): void {
    this.cutoutMode = mode;
    this.holoPerson.setCutoutMode(mode);
    this.spatialCard.setModeLabel(mode);

    const modeButtons = this.hudWrapper.querySelectorAll<HTMLButtonElement>('.ar-mode-btn');
    modeButtons.forEach((btn) => {
      const active = btn.dataset.mode === mode;
      btn.className = active
        ? 'ar-mode-btn px-2.5 py-1 text-xs font-medium rounded-md bg-[#38BDF8] text-[#07111A] whitespace-nowrap'
        : 'ar-mode-btn px-2.5 py-1 text-xs font-medium rounded-md text-slate-300 hover:text-white whitespace-nowrap';
    });
  }

  private setHeight(meters: number): void {
    this.personHeight = meters;
    this.holoPerson.setPersonHeight(meters);
    this.heightValEl.textContent = `${meters.toFixed(2)}m`;
    const slider = this.hudWrapper.querySelector('#ar-height-slider') as HTMLInputElement;
    if (slider) slider.value = String(meters);
  }

  private toggleSpeakerMute(): void {
    this.speakerMuted = !this.speakerMuted;
    this.remoteVideoEl.muted = this.speakerMuted;
    for (const audio of this.audioElements.values()) {
      audio.muted = this.speakerMuted;
    }
    this.speakerBtnEl.textContent = this.speakerMuted ? 'Audio: Muted' : 'Audio: On';
    this.spatialCard.setMutedLabel(this.speakerMuted);
  }

  private async toggleViewerMic(): Promise<void> {
    if (!this.viewerMicOn) {
      try {
        const mic = await navigator.mediaDevices.getUserMedia({
          audio: {
            echoCancellation: true,
            noiseSuppression: true,
            autoGainControl: true,
          },
          video: false,
        });
        this.micStream = mic;
        this.viewerMicOn = true;
        this.rtc.setLocalStream(mic);
        this.micBtnEl.textContent = 'Headset Mic: On';
        this.micBtnEl.className =
          'px-3 py-2 text-xs font-medium rounded-lg bg-[#38BDF8]/20 border border-[#38BDF8]/50 text-[#7DD3FC] whitespace-nowrap';
      } catch {
        this.micBtnEl.textContent = 'Mic Denied';
      }
    } else {
      this.viewerMicOn = false;
      this.micStream?.getTracks().forEach((t) => t.stop());
      this.micStream = null;
      this.rtc.setLocalStream(null);
      this.micBtnEl.textContent = 'Headset Mic: Off';
      this.micBtnEl.className =
        'px-3 py-2 text-xs font-medium rounded-lg bg-[#131722] border border-white/10 text-slate-300 whitespace-nowrap';
    }
  }

  private handlePeersChanged(peers: PeerInfo[], _selfId: string): void {
    const cameraPeers = peers.filter((p) => p.role === 'camera');
    this.rebuildFeedSelector(cameraPeers);

    if (cameraPeers.length === 0) {
      this.topStatusEl.textContent = 'Waiting for Camera Beacon';
      this.spatialCard.setStatus('Waiting for Camera Beacon...');
    }
  }

  private handleRemoteStream(peerId: string, stream: MediaStream, peer: PeerInfo): void {
    if (peer.role === 'camera') {
      this.remoteStreams.set(peerId, { stream, peer });
      this.rebuildFeedSelector(
        this.rtc.getPeersList().filter((p) => p.role === 'camera'),
      );

      // Prefer a remote person's Camera Beacon (different participant name),
      // or automatically attach the first available Camera Beacon for solo testing.
      const shouldAutoSelect =
        !this.activeCameraPeerId ||
        (this.remoteStreams.get(this.activeCameraPeerId)?.peer.name === this.config.name &&
          peer.name !== this.config.name);

      if (shouldAutoSelect) {
        this.activateCameraFeed(peerId);
      }
    } else if (peer.role === 'viewer' && peer.name !== this.config.name) {
      // Remote participant speaking via their AR Viewer headset/phone mic
      let audio = this.audioElements.get(peerId);
      if (!audio) {
        audio = document.createElement('audio');
        audio.autoplay = true;
        audio.muted = this.speakerMuted;
        document.body.appendChild(audio);
        this.audioElements.set(peerId, audio);
      }
      audio.srcObject = stream;
      void audio.play().catch(() => {});
    }
  }

  private handleRemoteStreamRemoved(peerId: string): void {
    this.remoteStreams.delete(peerId);
    const audio = this.audioElements.get(peerId);
    if (audio) {
      audio.srcObject = null;
      audio.remove();
      this.audioElements.delete(peerId);
    }

    if (this.activeCameraPeerId === peerId) {
      this.activeCameraPeerId = null;
      this.remoteVideoEl.srcObject = null;
      this.holoPerson.attachVideoElement(null);

      // Switch to next available Camera Beacon if one exists
      const next = Array.from(this.remoteStreams.keys())[0];
      if (next) {
        this.activateCameraFeed(next);
      } else {
        this.topStatusEl.textContent = 'Camera Beacon Disconnected';
        this.spatialCard.setStatus('Waiting for Camera Beacon...');
      }
    }
  }

  private activateCameraFeed(peerId: string): void {
    const entry = this.remoteStreams.get(peerId);
    if (!entry) return;

    this.activeCameraPeerId = peerId;
    this.feedSelectEl.value = peerId;
    this.remoteVideoEl.srcObject = entry.stream;
    this.remoteVideoEl.muted = this.speakerMuted;
    void this.remoteVideoEl.play().catch(() => {});

    this.holoPerson.attachVideoElement(this.remoteVideoEl);
    this.topStatusEl.textContent = `Live: ${entry.peer.name}`;
    this.spatialCard.setStatus(`Live: ${entry.peer.name}`);
  }

  private rebuildFeedSelector(cameraPeers: PeerInfo[]): void {
    if (cameraPeers.length === 0) {
      this.feedSelectEl.innerHTML = `<option value="">No camera feeds</option>`;
      return;
    }

    this.feedSelectEl.innerHTML = cameraPeers
      .map((p) => {
        const tag = p.name === this.config.name ? ' (Self Preview)' : '';
        return `<option value="${this.escapeHtml(p.peerId)}">${this.escapeHtml(p.name)}${tag}</option>`;
      })
      .join('');

    if (this.activeCameraPeerId && cameraPeers.some((p) => p.peerId === this.activeCameraPeerId)) {
      this.feedSelectEl.value = this.activeCameraPeerId;
    }
  }

  private async refreshLiveStats(): Promise<void> {
    if (!this.activeCameraPeerId) return;
    const stats = await this.rtc.getPeerStats(this.activeCameraPeerId);
    const entry = this.remoteStreams.get(this.activeCameraPeerId);
    if (!stats || !entry) return;
    const rttText = stats.rttMs !== null ? `${stats.rttMs}ms` : '';
    const fpsText = stats.fps !== null ? `${stats.fps}fps` : '';
    const parts = [`Live: ${entry.peer.name}`, fpsText, rttText].filter(Boolean);
    this.topStatusEl.textContent = parts.join(' · ');
  }

  private updateConnectionBadge(status: 'connecting' | 'connected' | 'disconnected'): void {
    if (status === 'disconnected') {
      this.topStatusEl.textContent = 'Reconnecting signaling...';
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

  dispose(): void {
    if (this.statsTimerId) {
      window.clearInterval(this.statsTimerId);
      this.statsTimerId = 0;
    }
    this.rtc.disconnect();
    this.segmenter.dispose();
    this.micStream?.getTracks().forEach((t) => t.stop());
    this.micStream = null;
    this.remoteVideoEl.srcObject = null;
    this.remoteVideoEl.remove();
    for (const audio of this.audioElements.values()) {
      audio.srcObject = null;
      audio.remove();
    }
    this.audioElements.clear();
    this.hudWrapper.remove();
    void xb.core?.dispose?.();
    const xrBtnWrapper = document.getElementById('XRButtonWrapper');
    xrBtnWrapper?.remove();
    window.location.href = window.location.pathname;
  }
}
