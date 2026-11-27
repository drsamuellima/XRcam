import * as THREE from 'three';
import * as xb from 'xrblocks';
import type { CutoutMode, PeerInfo } from '../types/signaling';
import { WebRTCManager } from '../rtc/WebRTCManager';
import { PersonSegmenter } from '../vision/PersonSegmenter';
import { ScreenWakeLock } from '../utils/wakeLock';
import { HoloPersonScript } from './HoloPersonScript';
import { HandGestureController } from './HandGestureController';
import { MobileCameraARScript } from './MobileCameraAR';

export interface ARViewerConfig {
  roomId: string;
  name: string;
  motionPermissionPromise?: Promise<'granted' | 'denied' | 'unsupported'>;
  onLeave: () => void;
}

class SpatialControlCard extends xb.Script {
  private card!: xb.UICard;
  private statusText!: xb.UIText;
  private gestureText!: xb.UIText;
  private modeBtn!: xb.UIButton;
  private muteBtn!: xb.UIButton;
  private onPlace: () => void;
  private onCycleMode: () => CutoutMode;
  private onHeightStep: (delta: number) => void;
  private onToggleMute: () => boolean;
  private onEndCall: () => void;

  constructor(callbacks: {
    onPlace: () => void;
    onCycleMode: () => CutoutMode;
    onHeightStep: (delta: number) => void;
    onToggleMute: () => boolean;
    onEndCall: () => void;
  }) {
    super();
    this.name = 'SpatialControlCard';
    this.onPlace = callbacks.onPlace;
    this.onCycleMode = callbacks.onCycleMode;
    this.onHeightStep = callbacks.onHeightStep;
    this.onToggleMute = callbacks.onToggleMute;
    this.onEndCall = callbacks.onEndCall;
  }

  init(): void {
    this.card = new xb.UICard({
      size: { width: 0.88, height: 'auto' },
      pixelSize: 0.0011,
      manipulation: true,
      edge: true,
      style: {
        backgroundColor: '#0F131C',
        borderRadius: 24,
        borderWidth: 1.5,
        borderColor: '#263044',
        padding: 18,
        gap: 10,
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
    this.gestureText = new xb.UIText({
      text: 'Hands: Pinch sides to resize · Swipe to dismiss',
      style: {
        fontSize: 15,
        color: '#7DD3FC',
      },
    });
    this.card.add(this.statusText, this.gestureText);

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

    const endBtn = new xb.UIButton({
      label: 'End Call',
      onClick: () => this.onEndCall(),
      style: {
        backgroundColor: '#7F1D1D',
        color: '#FEE2E2',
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

    row.add(placeBtn, this.modeBtn, tallerBtn, smallerBtn, this.muteBtn, endBtn, exitBtn);
    this.card.add(row);
    this.add(this.card);
  }

  setStatus(text: string): void {
    if (this.statusText) {
      this.statusText.text = text;
    }
  }

  setGestureStatus(text: string): void {
    if (this.gestureText) {
      this.gestureText.text = text;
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
  private handGestures!: HandGestureController;
  private spatialCard: SpatialControlCard;

  private remoteVideoEl: HTMLVideoElement;
  private audioElements = new Map<string, HTMLAudioElement>();
  private micStream: MediaStream | null = null;
  private activeCameraPeerId: string | null = null;
  private remoteStreams = new Map<string, { stream: MediaStream; peer: PeerInfo }>();

  private isMobileDevice =
    typeof navigator !== 'undefined' &&
    (/Android|iPhone|iPad|iPod|Mobile/i.test(navigator.userAgent) ||
      (navigator.maxTouchPoints > 1 && window.innerWidth < 1024));
  private mobileCameraAR!: MobileCameraARScript;
  private cameraARBtn: HTMLButtonElement | null = null;
  private xrLaunchErrorEl: HTMLElement | null = null;
  private launchScreenActive = true;
  private previousBodyBg = '';
  private previousBodyBgImage = '';

  private cutoutMode: CutoutMode = 'ai';
  private personHeight = 1.72;
  private softness = 0.14;
  private faceCamera = true;
  private occlusionEnabled = true;
  private speakerMuted = false;
  private viewerMicOn = false;
  private autoLighting = true;
  private tuneSheetOpen = false;
  private hudHidden = false;
  private waitingDismissed = false;
  private needsAudioUnlock = false;
  private wakeLock = new ScreenWakeLock();

  private dismissPending = false;
  private dismissTimerId = 0;
  private dismissMutedPrev = false;

  // Touch pinch-to-resize & swipe-to-dismiss state
  private touchPinchActive = false;
  private touchPinchStartDist = 0;
  private touchPinchStartHeight = 1.72;
  private touchSwipeStart: { x: number; y: number; t: number; fingers: number } | null = null;
  private topPillSwipeStart: { x: number; y: number; t: number } | null = null;

  private hudWrapper!: HTMLElement;
  private topPillEl!: HTMLElement;
  private tuneSheetEl!: HTMLElement;
  private thumbBarEl!: HTMLElement;
  private dismissBannerEl!: HTMLElement;
  private dismissTextEl!: HTMLElement;
  private waitingCardEl!: HTMLElement;
  private cameraPromptEl!: HTMLElement;
  private cameraPromptErrorEl!: HTMLElement;
  private cameraRetryBtnEl!: HTMLButtonElement;
  private webxrPromptBtnEl!: HTMLButtonElement;
  private webxrSwitchBtnEl!: HTMLButtonElement;
  private showHudBtn!: HTMLButtonElement;
  private audioUnlockBtn!: HTMLButtonElement;
  private topStatusEl!: HTMLElement;
  private rttBadgeEl!: HTMLElement;
  private connIndicatorEl!: HTMLElement;
  private connPingEl!: HTMLElement;
  private connDotEl!: HTMLElement;
  private feedSelectEl!: HTMLSelectElement;
  private heightValEl!: HTMLElement;
  private gestureStatusEl!: HTMLElement;
  private autoLightBtnEl!: HTMLButtonElement;
  private lightStatusEl!: HTMLElement;
  private brightnessSliderEl!: HTMLInputElement;
  private shadowSliderEl!: HTMLInputElement;
  private brightnessValEl!: HTMLElement;
  private shadowValEl!: HTMLElement;
  private modeQuickBtnEl!: HTMLButtonElement;
  private tuneBtnEl!: HTMLButtonElement;
  private speakerBtnEl!: HTMLButtonElement;
  private micBtnEl!: HTMLButtonElement;
  private snapshotBannerEl!: HTMLElement;
  private snapshotImgEl!: HTMLImageElement;
  private snapshotTitleEl!: HTMLElement;
  private statsTimerId = 0;
  private lightUiTimerId = 0;

  private onTouchStartBound = (e: TouchEvent) => this.handleTouchStart(e);
  private onTouchMoveBound = (e: TouchEvent) => this.handleTouchMove(e);
  private onTouchEndBound = (e: TouchEvent) => this.handleTouchEnd(e);
  private onXRReadyBound = () => this.configureDomOverlay();
  private onXRSessionStartBound = () => this.handleXRSessionStarted();
  private onXRSessionEndBound = () => this.handleXRSessionEnded();
  private onXRUnsupportedBound = () => this.handleXRUnsupported();
  private onXRSessionErrorBound = (event: { error?: unknown }) => this.handleXRSessionError(event);

  constructor(rootContainer: HTMLElement, config: ARViewerConfig) {
    this.rootContainer = rootContainer;
    this.config = config;
    this.segmenter = new PersonSegmenter();

    // Hidden active video element kept muted & in DOM so mobile browsers ALWAYS decode WebRTC video frames
    // without blocking on unmuted audio autoplay restrictions.
    this.remoteVideoEl = document.createElement('video');
    this.remoteVideoEl.autoplay = true;
    this.remoteVideoEl.playsInline = true;
    this.remoteVideoEl.muted = true;
    this.remoteVideoEl.setAttribute('autoplay', '');
    this.remoteVideoEl.setAttribute('playsinline', '');
    this.remoteVideoEl.setAttribute('webkit-playsinline', '');
    this.remoteVideoEl.setAttribute('muted', '');
    this.remoteVideoEl.style.position = 'fixed';
    this.remoteVideoEl.style.top = '0';
    this.remoteVideoEl.style.left = '0';
    this.remoteVideoEl.style.width = '8px';
    this.remoteVideoEl.style.height = '8px';
    this.remoteVideoEl.style.opacity = '0.02';
    this.remoteVideoEl.style.pointerEvents = 'none';
    this.remoteVideoEl.style.zIndex = '1';
    document.body.appendChild(this.remoteVideoEl);

    this.holoPerson = new HoloPersonScript({
      segmenter: this.segmenter,
      onHeightChanged: (meters) => this.syncHeightFromGesture(meters),
    });

    this.mobileCameraAR = new MobileCameraARScript({
      onMoveTarget: (dx, dz) => this.holoPerson.moveWorldOffset(dx, dz),
      onStatus: (text) => {
        this.topStatusEl.textContent = text;
      },
      onStarted: () => this.handleMobileCameraARStarted(),
      onError: (message) => this.showLaunchError(message),
    });

    this.handGestures = new HandGestureController({
      getCurrentHeight: () => this.personHeight,
      isManipulatingCaller: () => this.holoPerson.isCurrentlyManipulating(),
      onPinchResize: (meters) => this.setHeight(meters),
      onSwipeDismiss: (dir) => {
        if (this.dismissPending) {
          this.completeSwipeDismiss();
        } else {
          this.initiateSwipeDismiss(dir);
        }
      },
      onThumbsUp: () => {
        if (this.dismissPending) {
          this.cancelSwipeDismiss();
        } else {
          this.holoPerson.placeInFrontOfUser(2.0);
        }
      },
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
        this.setHeight(THREE.MathUtils.clamp(this.personHeight + delta, 1.05, 2.25));
      },
      onToggleMute: () => {
        this.toggleSpeakerMute();
        return this.speakerMuted;
      },
      onEndCall: () => {
        this.completeSwipeDismiss();
      },
    });

    this.rtc = new WebRTCManager({
      onConnectionStatus: (status) => this.updateConnectionBadge(status),
      onPeersChanged: (peers, selfId) => this.handlePeersChanged(peers, selfId),
      onPeerConnectionState: (peerId, connectionState, iceConnectionState) => {
        if (peerId !== this.activeCameraPeerId) return;
        if (connectionState === 'failed' || iceConnectionState === 'failed') {
          this.topStatusEl.textContent = 'Video blocked by network/NAT · Retrying...';
          this.spatialCard.setStatus('Network blocked · Retrying...');
        } else if (
          (connectionState === 'connecting' || iceConnectionState === 'checking') &&
          this.remoteVideoEl.videoWidth === 0
        ) {
          const entry = this.remoteStreams.get(peerId);
          const label = entry ? `Connecting to ${entry.peer.name}...` : 'Connecting video...';
          this.topStatusEl.textContent = label;
          this.spatialCard.setStatus(label);
        }
      },
      onRemoteStream: (peerId, stream, peer) => this.handleRemoteStream(peerId, stream, peer),
      onRemoteStreamRemoved: (peerId) => this.handleRemoteStreamRemoved(peerId),
      onSnapshot: (dataUrl, senderName) => this.handleReceivedSnapshot(dataUrl, senderName),
      onError: (msg) => {
        this.topStatusEl.textContent = msg || 'Signaling server unreachable';
        if (!this.isMobileDevice) {
          this.showLaunchError(msg);
        }
      },
    });

    this.buildDomOverlay();
    this.bindTouchGestures();
    void this.startXRAndNetwork();
  }

  private buildDomOverlay(): void {
    this.rootContainer.innerHTML = '';
    const cameraInviteUrl = `${window.location.origin}/?room=${encodeURIComponent(this.config.roomId)}&role=camera`;
    const canShare = typeof navigator.share === 'function';

    this.hudWrapper = document.createElement('div');
    this.hudWrapper.className =
      'fixed inset-0 pointer-events-none z-40 flex flex-col justify-between px-3 sm:px-4 pt-[max(0.75rem,env(safe-area-inset-top))] pb-[max(0.75rem,env(safe-area-inset-bottom))]';
    this.hudWrapper.innerHTML = `
      <div class="flex items-center justify-between gap-2.5">
        <div id="ar-top-pill" class="pointer-events-auto min-w-0 min-h-[44px] inline-flex items-center gap-2 sm:gap-3 px-3 sm:px-3.5 py-2 rounded-xl bg-[#0B0D12]/85 backdrop-blur-md border border-white/10 text-xs">
          <span
            id="ar-conn-indicator"
            class="relative flex h-2.5 w-2.5 shrink-0"
            role="status"
            aria-label="Establishing connection"
            title="Establishing connection"
          >
            <span id="ar-conn-ping" class="animate-ping absolute inline-flex h-full w-full rounded-full bg-amber-400 opacity-75"></span>
            <span id="ar-conn-dot" class="relative inline-flex rounded-full h-2.5 w-2.5 bg-amber-400"></span>
          </span>
          <span class="hidden sm:inline font-semibold text-white whitespace-nowrap">PresenceCall XR</span>
          <span class="hidden sm:inline text-slate-500" aria-hidden="true">·</span>
          <span class="font-mono-tabular text-slate-200 whitespace-nowrap">Room ${this.escapeHtml(this.config.roomId)}</span>
          <span class="text-slate-500" aria-hidden="true">·</span>
          <span id="ar-top-status" class="text-slate-300 truncate">Connecting...</span>
          <span id="ar-rtt-badge" class="font-mono-tabular text-[11px] text-sky-300 bg-sky-500/10 border border-sky-500/20 px-2 py-0.5 rounded-md whitespace-nowrap hidden" title="Stream Round-Trip Time">--ms</span>
        </div>

        <button
          id="ar-leave-btn"
          class="pointer-events-auto min-h-[44px] px-3.5 py-2 text-xs font-medium text-slate-200 bg-[#0B0D12]/85 backdrop-blur-md hover:bg-[#131722] active:scale-[0.98] border border-white/10 rounded-xl transition-all whitespace-nowrap shrink-0"
        >
          Leave
        </button>
      </div>

      <div class="flex flex-col items-center gap-3 w-full px-1">
        <div
          id="ar-camera-prompt"
          class="hidden pointer-events-auto w-full max-w-[360px] p-5 rounded-2xl bg-[#0B0D12]/95 backdrop-blur-md border border-white/15 shadow-2xl flex-col gap-3 text-center"
        >
          <div class="text-base font-semibold text-white">Enable Phone Camera</div>
          <p id="ar-camera-prompt-error" class="text-xs text-slate-300 leading-relaxed">
            Tap below to open your rear camera for live AR view.
          </p>
          <button
            id="ar-camera-retry-btn"
            type="button"
            class="w-full min-h-[48px] px-4 py-3 text-sm font-semibold rounded-xl bg-[#38BDF8] hover:bg-[#7DD3FC] active:scale-[0.98] text-[#07111A] transition-all"
          >
            Open Phone Camera
          </button>
          <button
            id="ar-webxr-prompt-btn"
            type="button"
            class="hidden w-full min-h-[44px] px-4 py-2.5 text-xs font-medium rounded-xl bg-white/10 hover:bg-white/15 text-white border border-white/10 transition-all"
          >
            Use WebXR 3D AR Instead
          </button>
        </div>

        <div
          id="ar-waiting-card"
          class="hidden pointer-events-auto w-full max-w-[380px] p-4 rounded-2xl bg-[#0B0D12]/80 backdrop-blur-md border border-white/10 shadow-xl flex-col gap-2.5"
        >
          <div class="flex items-start justify-between gap-3">
            <div>
              <div class="text-xs font-semibold text-white">Waiting for caller camera</div>
              <p class="text-[11px] text-slate-300 leading-relaxed mt-1">
                Open <strong class="text-white font-medium">Share My Camera</strong> on a laptop or another phone with Room <span class="font-mono-tabular text-[#7DD3FC]">${this.escapeHtml(this.config.roomId)}</span>.
              </p>
            </div>
            <button
              id="ar-waiting-close-btn"
              type="button"
              aria-label="Hide waiting tip"
              class="min-w-[32px] min-h-[32px] rounded-lg bg-white/5 hover:bg-white/10 text-slate-300 text-xs flex items-center justify-center shrink-0"
            >
              ×
            </button>
          </div>
          <div class="flex items-center gap-2">
            <button
              id="ar-waiting-copy-btn"
              type="button"
              class="flex-1 min-h-[40px] px-3 py-1.5 text-xs font-semibold rounded-xl bg-[#38BDF8] hover:bg-[#7DD3FC] text-[#07111A] active:scale-[0.98] transition-all"
            >
              Copy Camera Link
            </button>
            ${
              canShare
                ? `<button
                    id="ar-waiting-share-btn"
                    type="button"
                    class="min-h-[40px] px-3.5 py-1.5 text-xs font-medium rounded-xl bg-white/10 hover:bg-white/15 text-white active:scale-[0.98] transition-all"
                  >
                    Share
                  </button>`
                : ''
            }
          </div>
        </div>

        <div
          id="ar-snapshot-banner"
          class="hidden pointer-events-auto w-full max-w-[380px] p-4 rounded-2xl bg-[#0B0D12]/95 backdrop-blur-md border border-sky-400/40 shadow-2xl flex-col gap-3"
        >
          <div class="flex items-center justify-between gap-2">
            <div id="ar-snapshot-title" class="text-xs font-semibold text-white truncate">Snapshot Shared</div>
            <button
              id="ar-snapshot-close-btn"
              type="button"
              aria-label="Close snapshot preview"
              class="min-w-[28px] min-h-[28px] rounded-lg bg-white/10 text-slate-300 text-xs flex items-center justify-center cursor-pointer"
            >
              ×
            </button>
          </div>
          <div class="w-full h-36 rounded-xl overflow-hidden bg-black border border-white/10">
            <img id="ar-snapshot-img" alt="Shared camera snapshot" class="w-full h-full object-contain" />
          </div>
          <div class="text-[11px] text-slate-300">
            Successfully recorded &amp; sent over from the camera feed.
          </div>
        </div>

        <div
          id="ar-dismiss-banner"
          class="hidden pointer-events-auto w-full max-w-[460px] px-4 py-3 rounded-2xl bg-[#1C1216]/95 backdrop-blur-md border border-rose-400/40 shadow-2xl items-center justify-between gap-3"
        >
          <div class="min-w-0">
            <div class="text-xs font-semibold text-rose-100">Swipe detected · Dismissing call</div>
            <div id="ar-dismiss-text" class="text-[11px] text-rose-200/80 truncate">
              Thumbs-up or tap Cancel to stay
            </div>
          </div>
          <div class="flex items-center gap-2 shrink-0">
            <button
              id="ar-dismiss-cancel-btn"
              class="min-h-[40px] px-3 py-1.5 text-xs font-semibold rounded-xl bg-white/10 hover:bg-white/20 text-white active:scale-[0.97]"
            >
              Cancel
            </button>
            <button
              id="ar-dismiss-now-btn"
              class="min-h-[40px] px-3 py-1.5 text-xs font-semibold rounded-xl bg-rose-500 hover:bg-rose-400 text-white active:scale-[0.97]"
            >
              End Now
            </button>
          </div>
        </div>
      </div>

      <div class="flex flex-col items-center gap-2 w-full">
        <button
          id="ar-audio-unlock"
          class="hidden pointer-events-auto min-h-[44px] px-4 py-2 text-xs font-semibold rounded-xl bg-[#38BDF8] text-[#07111A] shadow-lg active:scale-[0.98] transition-all"
        >
          Tap to Enable Caller Audio
        </button>

        <div
          id="ar-tune-sheet"
          class="${this.tuneSheetOpen ? 'flex' : 'hidden'} pointer-events-auto w-full max-w-[540px] md:max-w-[920px] max-h-[55dvh] overflow-y-auto p-3.5 sm:p-4 rounded-2xl bg-[#0B0D12]/92 backdrop-blur-md border border-white/10 flex-col gap-3.5"
        >
          <div class="w-10 h-1 bg-white/20 rounded-full mx-auto md:hidden" aria-hidden="true"></div>

          <div class="grid grid-cols-1 md:grid-cols-2 gap-3 items-center">
            <select id="ar-feed-select" aria-label="Active camera feed" class="min-h-[44px] w-full px-3 py-2 text-base sm:text-xs rounded-xl bg-[#131722] border border-white/10 text-white truncate">
              <option value="">No camera feeds yet</option>
            </select>

            <div class="grid grid-cols-3 gap-1 p-1 rounded-xl bg-[#131722] border border-white/5">
              <button data-mode="ai" class="ar-mode-btn min-h-[40px] px-2.5 py-1.5 text-xs font-medium rounded-lg bg-[#38BDF8] text-[#07111A] whitespace-nowrap">AI Cutout</button>
              <button data-mode="chroma" class="ar-mode-btn min-h-[40px] px-2.5 py-1.5 text-xs font-medium rounded-lg text-slate-300 hover:text-white whitespace-nowrap">Wall Key</button>
              <button data-mode="full" class="ar-mode-btn min-h-[40px] px-2.5 py-1.5 text-xs font-medium rounded-lg text-slate-300 hover:text-white whitespace-nowrap">Full Frame</button>
            </div>
          </div>

          <div class="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <label class="min-h-[44px] px-3 py-1.5 rounded-xl bg-[#131722] border border-white/5 flex items-center gap-3 text-xs text-slate-300">
              <span class="shrink-0">Height</span>
              <input id="ar-height-slider" type="range" min="1.1" max="2.2" step="0.02" value="1.72" class="flex-1 accent-[#38BDF8]" />
              <span id="ar-height-val" class="font-mono-tabular text-slate-200 w-11 text-right shrink-0">1.72m</span>
            </label>

            <label class="min-h-[44px] px-3 py-1.5 rounded-xl bg-[#131722] border border-white/5 flex items-center gap-3 text-xs text-slate-300">
              <span class="shrink-0">Edge Feather</span>
              <input id="ar-edge-slider" type="range" min="0.02" max="0.35" step="0.01" value="0.14" class="flex-1 accent-[#38BDF8]" />
            </label>
          </div>

          <div class="p-3 rounded-xl bg-[#131722] border border-white/5 flex flex-col gap-2.5">
            <div class="flex items-center justify-between gap-2">
              <div class="min-w-0">
                <div class="text-xs font-medium text-white">Room Light Match</div>
                <div id="ar-light-status" class="text-[11px] font-mono-tabular text-slate-400 truncate">
                  Sampling ambient light...
                </div>
              </div>
              <button
                id="ar-autolight-btn"
                class="min-h-[38px] px-3 py-1.5 text-xs font-semibold rounded-lg bg-[#38BDF8]/20 border border-[#38BDF8]/50 text-[#7DD3FC] active:scale-[0.98] transition-all whitespace-nowrap shrink-0"
              >
                Auto: On
              </button>
            </div>

            <div class="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
              <label class="min-h-[38px] flex items-center gap-2.5 text-xs text-slate-300">
                <span class="shrink-0 w-16">Brightness</span>
                <input id="ar-brightness-slider" type="range" min="0.4" max="1.35" step="0.02" value="1.0" class="flex-1 accent-[#38BDF8]" />
                <span id="ar-brightness-val" class="font-mono-tabular text-slate-200 w-10 text-right shrink-0">100%</span>
              </label>

              <label class="min-h-[38px] flex items-center gap-2.5 text-xs text-slate-300">
                <span class="shrink-0 w-16">Shadow</span>
                <input id="ar-shadow-slider" type="range" min="0.0" max="0.92" step="0.02" value="0.65" class="flex-1 accent-[#38BDF8]" />
                <span id="ar-shadow-val" class="font-mono-tabular text-slate-200 w-10 text-right shrink-0">65%</span>
              </label>
            </div>
          </div>

          <div class="px-3 py-2 rounded-xl bg-[#131722] border border-white/5 flex items-center justify-between gap-2 text-xs">
            <span class="font-medium text-white shrink-0">Touch Controls</span>
            <span id="ar-gesture-status" class="text-[11px] font-mono-tabular text-[#7DD3FC] truncate">
              1-finger drag to move · Pinch to resize
            </span>
          </div>

          <div class="grid grid-cols-3 gap-2">
            <button id="ar-face-btn" class="min-h-[44px] px-2.5 py-2 text-xs font-medium rounded-xl bg-[#131722] border border-white/10 text-white active:scale-[0.98] transition-all whitespace-nowrap">
              Face Me: On
            </button>
            <button id="ar-occ-btn" class="min-h-[44px] px-2.5 py-2 text-xs font-medium rounded-xl bg-[#131722] border border-white/10 text-white active:scale-[0.98] transition-all whitespace-nowrap">
              Depth: On
            </button>
            <button id="ar-hide-hud-btn" class="min-h-[44px] px-2.5 py-2 text-xs font-medium rounded-xl bg-[#131722] border border-white/10 text-slate-300 active:scale-[0.98] transition-all whitespace-nowrap">
              Hide HUD
            </button>
          </div>

          <button
            id="ar-webxr-switch-btn"
            type="button"
            class="hidden min-h-[44px] w-full px-3 py-2 text-xs font-medium rounded-xl bg-white/5 hover:bg-white/10 border border-white/10 text-slate-200 transition-all"
          >
            Switch to WebXR 3D Mode
          </button>
        </div>

        <div
          id="ar-thumb-bar"
          class="pointer-events-auto w-full max-w-[540px] md:max-w-[680px] p-1.5 rounded-2xl bg-[#0B0D12]/90 backdrop-blur-md border border-white/10 grid grid-cols-5 gap-1.5"
        >
          <button id="ar-place-btn" class="min-h-[46px] px-2 py-2 text-xs font-semibold rounded-xl bg-[#38BDF8] hover:bg-[#7DD3FC] active:scale-[0.97] text-[#07111A] transition-all whitespace-nowrap truncate">
            Place
          </button>
          <button id="ar-mode-quick-btn" class="min-h-[46px] px-2 py-2 text-xs font-medium rounded-xl bg-[#131722] border border-white/10 text-white active:scale-[0.97] transition-all whitespace-nowrap truncate">
            ${this.isMobileDevice ? 'Flip Cam' : 'AI Key'}
          </button>
          <button id="ar-mic-btn" class="min-h-[46px] px-2 py-2 text-xs font-medium rounded-xl bg-[#131722] border border-white/10 text-slate-300 active:scale-[0.97] transition-all whitespace-nowrap truncate">
            Mic Off
          </button>
          <button id="ar-speaker-btn" class="min-h-[46px] px-2 py-2 text-xs font-medium rounded-xl bg-[#131722] border border-white/10 text-white active:scale-[0.97] transition-all whitespace-nowrap truncate">
            Sound On
          </button>
          <button id="ar-tune-btn" class="min-h-[46px] px-2 py-2 text-xs font-medium rounded-xl ${this.tuneSheetOpen ? 'bg-white/15 border-white/25 text-white' : 'bg-[#131722] border-white/10 text-slate-200'} border active:scale-[0.97] transition-all whitespace-nowrap truncate">
            Settings
          </button>
        </div>

        <button
          id="ar-show-hud-btn"
          class="hidden self-end pointer-events-auto min-h-[44px] px-4 py-2 text-xs font-medium text-slate-200 bg-[#0B0D12]/85 backdrop-blur-md border border-white/15 rounded-xl active:scale-[0.98]"
        >
          Show Controls
        </button>
      </div>
    `;

    document.body.appendChild(this.hudWrapper);

    this.topPillEl = this.hudWrapper.querySelector('#ar-top-pill') as HTMLElement;
    this.tuneSheetEl = this.hudWrapper.querySelector('#ar-tune-sheet') as HTMLElement;
    this.thumbBarEl = this.hudWrapper.querySelector('#ar-thumb-bar') as HTMLElement;
    this.dismissBannerEl = this.hudWrapper.querySelector('#ar-dismiss-banner') as HTMLElement;
    this.dismissTextEl = this.hudWrapper.querySelector('#ar-dismiss-text') as HTMLElement;
    this.waitingCardEl = this.hudWrapper.querySelector('#ar-waiting-card') as HTMLElement;
    this.cameraPromptEl = this.hudWrapper.querySelector('#ar-camera-prompt') as HTMLElement;
    this.cameraPromptErrorEl = this.hudWrapper.querySelector('#ar-camera-prompt-error') as HTMLElement;
    this.cameraRetryBtnEl = this.hudWrapper.querySelector('#ar-camera-retry-btn') as HTMLButtonElement;
    this.webxrPromptBtnEl = this.hudWrapper.querySelector('#ar-webxr-prompt-btn') as HTMLButtonElement;
    this.webxrSwitchBtnEl = this.hudWrapper.querySelector('#ar-webxr-switch-btn') as HTMLButtonElement;
    this.showHudBtn = this.hudWrapper.querySelector('#ar-show-hud-btn') as HTMLButtonElement;
    this.audioUnlockBtn = this.hudWrapper.querySelector('#ar-audio-unlock') as HTMLButtonElement;
    this.topStatusEl = this.hudWrapper.querySelector('#ar-top-status') as HTMLElement;
    this.rttBadgeEl = this.hudWrapper.querySelector('#ar-rtt-badge') as HTMLElement;
    this.connIndicatorEl = this.hudWrapper.querySelector('#ar-conn-indicator') as HTMLElement;
    this.connPingEl = this.hudWrapper.querySelector('#ar-conn-ping') as HTMLElement;
    this.connDotEl = this.hudWrapper.querySelector('#ar-conn-dot') as HTMLElement;
    this.feedSelectEl = this.hudWrapper.querySelector('#ar-feed-select') as HTMLSelectElement;
    this.heightValEl = this.hudWrapper.querySelector('#ar-height-val') as HTMLElement;
    this.gestureStatusEl = this.hudWrapper.querySelector('#ar-gesture-status') as HTMLElement;
    this.autoLightBtnEl = this.hudWrapper.querySelector('#ar-autolight-btn') as HTMLButtonElement;
    this.lightStatusEl = this.hudWrapper.querySelector('#ar-light-status') as HTMLElement;
    this.brightnessSliderEl = this.hudWrapper.querySelector('#ar-brightness-slider') as HTMLInputElement;
    this.shadowSliderEl = this.hudWrapper.querySelector('#ar-shadow-slider') as HTMLInputElement;
    this.brightnessValEl = this.hudWrapper.querySelector('#ar-brightness-val') as HTMLElement;
    this.shadowValEl = this.hudWrapper.querySelector('#ar-shadow-val') as HTMLElement;
    this.modeQuickBtnEl = this.hudWrapper.querySelector('#ar-mode-quick-btn') as HTMLButtonElement;
    this.tuneBtnEl = this.hudWrapper.querySelector('#ar-tune-btn') as HTMLButtonElement;
    this.speakerBtnEl = this.hudWrapper.querySelector('#ar-speaker-btn') as HTMLButtonElement;
    this.micBtnEl = this.hudWrapper.querySelector('#ar-mic-btn') as HTMLButtonElement;
    this.snapshotBannerEl = this.hudWrapper.querySelector('#ar-snapshot-banner') as HTMLElement;
    this.snapshotImgEl = this.hudWrapper.querySelector('#ar-snapshot-img') as HTMLImageElement;
    this.snapshotTitleEl = this.hudWrapper.querySelector('#ar-snapshot-title') as HTMLElement;

    this.bindHudEvents(cameraInviteUrl);
  }

  private bindHudEvents(cameraInviteUrl: string): void {
    const leaveBtn = this.hudWrapper.querySelector('#ar-leave-btn') as HTMLButtonElement;
    leaveBtn.onclick = () => {
      this.dispose();
      this.config.onLeave();
    };

    const snapshotCloseBtn = this.hudWrapper.querySelector('#ar-snapshot-close-btn') as HTMLButtonElement | null;
    if (snapshotCloseBtn) {
      snapshotCloseBtn.onclick = () => {
        this.snapshotBannerEl.classList.add('hidden');
        this.snapshotBannerEl.classList.remove('flex');
      };
    }

    const dismissCancelBtn = this.hudWrapper.querySelector('#ar-dismiss-cancel-btn') as HTMLButtonElement;
    dismissCancelBtn.onclick = () => this.cancelSwipeDismiss();

    const dismissNowBtn = this.hudWrapper.querySelector('#ar-dismiss-now-btn') as HTMLButtonElement;
    dismissNowBtn.onclick = () => this.completeSwipeDismiss();

    this.cameraRetryBtnEl.onclick = () => {
      void this.launchPhoneCameraAR();
    };

    this.webxrPromptBtnEl.onclick = () => {
      this.cameraPromptEl.classList.add('hidden');
      this.cameraPromptEl.classList.remove('flex');
      this.mobileCameraAR.stop();
      xb.core?.webXRSessionManager?.startSession();
    };

    this.webxrSwitchBtnEl.onclick = () => {
      this.mobileCameraAR.stop();
      xb.core?.webXRSessionManager?.startSession();
    };

    const waitingCloseBtn = this.hudWrapper.querySelector('#ar-waiting-close-btn') as HTMLButtonElement;
    waitingCloseBtn.onclick = () => {
      this.waitingDismissed = true;
      this.waitingCardEl.classList.add('hidden');
      this.waitingCardEl.classList.remove('flex');
    };

    const waitingCopyBtn = this.hudWrapper.querySelector('#ar-waiting-copy-btn') as HTMLButtonElement;
    waitingCopyBtn.onclick = async () => {
      try {
        await navigator.clipboard.writeText(cameraInviteUrl);
        waitingCopyBtn.textContent = 'Copied Link!';
        window.setTimeout(() => {
          waitingCopyBtn.textContent = 'Copy Camera Link';
        }, 1800);
      } catch {
        waitingCopyBtn.textContent = 'Copy Failed';
      }
    };

    const waitingShareBtn = this.hudWrapper.querySelector('#ar-waiting-share-btn') as HTMLButtonElement | null;
    if (waitingShareBtn && typeof navigator.share === 'function') {
      waitingShareBtn.onclick = async () => {
        try {
          await navigator.share({
            title: `PresenceCall XR · Room ${this.config.roomId}`,
            text: `Join Room ${this.config.roomId} with Share My Camera`,
            url: cameraInviteUrl,
          });
        } catch {
          // Cancelled share
        }
      };
    }

    const unlockPlayback = () => {
      void this.retryMediaPlayback();
    };

    this.audioUnlockBtn.onclick = unlockPlayback;

    this.tuneBtnEl.onclick = () => {
      this.tuneSheetOpen = !this.tuneSheetOpen;
      this.tuneSheetEl.classList.toggle('hidden', !this.tuneSheetOpen);
      this.tuneSheetEl.classList.toggle('flex', this.tuneSheetOpen);
      this.tuneBtnEl.className = this.tuneSheetOpen
        ? 'min-h-[46px] px-2 py-2 text-xs font-medium rounded-xl bg-white/15 border border-white/25 text-white active:scale-[0.97] transition-all whitespace-nowrap truncate'
        : 'min-h-[46px] px-2 py-2 text-xs font-medium rounded-xl bg-[#131722] border border-white/10 text-slate-200 active:scale-[0.97] transition-all whitespace-nowrap truncate';
    };

    const hideHudBtn = this.hudWrapper.querySelector('#ar-hide-hud-btn') as HTMLButtonElement;
    hideHudBtn.onclick = () => {
      this.hudHidden = true;
      this.tuneSheetEl.classList.add('hidden');
      this.tuneSheetEl.classList.remove('flex');
      this.thumbBarEl.classList.add('hidden');
      this.showHudBtn.classList.remove('hidden');
    };

    this.showHudBtn.onclick = () => {
      this.hudHidden = false;
      this.thumbBarEl.classList.remove('hidden');
      this.showHudBtn.classList.add('hidden');
      if (this.tuneSheetOpen) {
        this.tuneSheetEl.classList.remove('hidden');
        this.tuneSheetEl.classList.add('flex');
      }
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

    this.modeQuickBtnEl.onclick = () => {
      if (this.mobileCameraAR.isActive()) {
        const nextFacing = this.mobileCameraAR.getFacingMode() === 'environment' ? 'user' : 'environment';
        void this.mobileCameraAR.switchCamera(nextFacing);
        return;
      }
      const order: CutoutMode[] = ['ai', 'chroma', 'full'];
      const next = order[(order.indexOf(this.cutoutMode) + 1) % order.length];
      this.setCutoutMode(next);
    };

    const heightSlider = this.hudWrapper.querySelector('#ar-height-slider') as HTMLInputElement;
    heightSlider.oninput = () => {
      this.setHeight(parseFloat(heightSlider.value));
    };

    const edgeSlider = this.hudWrapper.querySelector('#ar-edge-slider') as HTMLInputElement;
    edgeSlider.oninput = () => {
      this.softness = parseFloat(edgeSlider.value);
      this.holoPerson.setSoftness(this.softness);
    };

    this.autoLightBtnEl.onclick = () => {
      this.setAutoLighting(!this.autoLighting);
    };

    this.brightnessSliderEl.oninput = () => {
      if (this.autoLighting) {
        this.setAutoLighting(false);
      }
      const val = parseFloat(this.brightnessSliderEl.value);
      this.holoPerson.setManualBrightness(val);
      this.brightnessValEl.textContent = `${Math.round(val * 100)}%`;
    };

    this.shadowSliderEl.oninput = () => {
      if (this.autoLighting) {
        this.setAutoLighting(false);
      }
      const val = parseFloat(this.shadowSliderEl.value);
      this.holoPerson.setManualShadowIntensity(val);
      this.shadowValEl.textContent = `${Math.round(val * 100)}%`;
    };

    const placeBtn = this.hudWrapper.querySelector('#ar-place-btn') as HTMLButtonElement;
    placeBtn.onclick = () => {
      unlockPlayback();
      this.holoPerson.placeInFrontOfUser(1.9);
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
      occBtn.textContent = this.occlusionEnabled ? 'Depth: On' : 'Depth: Off';
    };

    this.speakerBtnEl.onclick = () => {
      unlockPlayback();
      this.toggleSpeakerMute();
    };

    this.micBtnEl.onclick = () => {
      unlockPlayback();
      void this.toggleViewerMic();
    };
  }

  private async retryMediaPlayback(): Promise<void> {
    if (this.remoteVideoEl.srcObject) {
      this.remoteVideoEl.muted = true;
      await this.remoteVideoEl.play().catch(() => undefined);
    }
    let blocked = false;
    for (const audio of this.audioElements.values()) {
      try {
        await audio.play();
      } catch {
        blocked = true;
      }
    }
    this.needsAudioUnlock = blocked;
    this.audioUnlockBtn.classList.toggle('hidden', !blocked || this.speakerMuted);
  }

  private async startXRAndNetwork(): Promise<void> {
    await this.wakeLock.enable();
    this.setHudControlsVisible(false);

    // Initialize MediaPipe segmenter in background
    void this.segmenter.init().then((ok) => {
      if (!ok && this.cutoutMode === 'ai') {
        this.setCutoutMode('chroma');
      }
    });

    // Configure XR Blocks:
    // - On desktop / headsets: enable camera + depth occlusion + simulator
    // - On mobile phones: avoid stealing rear camera or forcing depth-sensing requiredFeatures
    const options = new xb.Options();
    options.setAppTitle(`Room ${this.config.roomId} · Phone & Headset AR`);
    options.setAppDescription(
      this.isMobileDevice
        ? 'Point your phone camera into your room to see the live caller standing in your space.'
        : 'Enter AR on your phone or headset, or launch the Desktop Simulator to preview the live remote caller.',
    );

    if (!this.isMobileDevice) {
      options.enableCamera('environment');
      options.deviceCamera.willCaptureFrequently = true;
      options.enableDepth();
      options.depth.occlusion.enabled = true;
      options.depth.depthTexture.enabled = true;
    } else {
      // Keep depth & reference spaces optional on mobile so WebXR never fails with NotSupportedError
      for (const feat of [
        'local-floor',
        'local',
        'depth-sensing',
        'light-estimation',
        'hand-tracking',
        'dom-overlay',
      ]) {
        if (!options.webxrOptionalFeatures.includes(feat)) {
          options.webxrOptionalFeatures.push(feat);
        }
      }
      options.xrButton.startText = 'ENTER WEBXR AR';
    }

    if (!options.webxrOptionalFeatures.includes('dom-overlay')) {
      options.webxrOptionalFeatures.push('dom-overlay');
    }

    options.lighting.enabled = true;
    options.lighting.useAmbientSH = true;
    options.lighting.useDirectionalLight = true;
    options.lighting.useDynamicSoftShadow = true;
    options.enableGestures();
    options.hands.visualization = !this.isMobileDevice;
    options.hands.visualizeJoints = !this.isMobileDevice;
    options.hands.visualizeMeshes = !this.isMobileDevice;
    options.gestures.setGestureEnabled('point', true);
    options.gestures.setGestureEnabled('spread', true);
    options.enableControllers();
    options.enableReticles();
    options.reticles.enabled = !this.isMobileDevice;
    options.enableSimulator = !this.isMobileDevice;
    options.xrButton.enabled = !this.isMobileDevice;
    options.xrButton.showEnterSimulatorButton = !this.isMobileDevice;

    xb.add(this.holoPerson);
    xb.add(this.handGestures);
    xb.add(this.mobileCameraAR);
    if (!this.isMobileDevice) {
      xb.add(this.spatialCard);
    }

    // Light ambient illumination for spatial UI and simulator environment
    const hemiScript = new xb.Script();
    hemiScript.init = function () {
      this.add(new THREE.HemisphereLight(0xf8fafc, 0x334155, 1.4));
    };
    xb.add(hemiScript);

    await xb.init(options);

    // Ensure WebXR DOM overlay keeps our touch controls visible during Android WebXR AR
    this.configureDomOverlay();
    this.setupXRSessionHooks();

    // Connect WebRTC signaling immediately so video stream is ready as soon as AR opens
    this.rtc.connect({
      roomId: this.config.roomId,
      name: this.config.name,
      role: 'viewer',
      localStream: null,
    });

    if (this.isMobileDevice) {
      // On phone browsers, immediately open live rear camera passthrough without extra splash screens
      const ok = await this.mobileCameraAR.start('environment', this.config.motionPermissionPromise);
      if (!ok) {
        this.showMobileCameraPrompt();
      }
    } else {
      this.enhanceXRLaunchOverlay();
      if (xb.core?.simulatorRunning) {
        this.launchScreenActive = false;
        this.setHudControlsVisible(true);
      }
    }

    this.statsTimerId = window.setInterval(() => {
      void this.refreshLiveStats();
    }, 2000);

    this.lightUiTimerId = window.setInterval(() => {
      this.refreshLightingUi();
      this.refreshGestureUi();
    }, 250);
  }

  private showMobileCameraPrompt(errorMsg?: string): void {
    this.cameraPromptEl.classList.remove('hidden');
    this.cameraPromptEl.classList.add('flex');
    if (errorMsg) {
      this.cameraPromptErrorEl.textContent = errorMsg;
    }
    const xrSupported = xb.core?.webXRSessionManager?.isXRSupported() === true;
    this.webxrPromptBtnEl.classList.toggle('hidden', !xrSupported);
  }

  private updateWaitingCardVisibility(): void {
    if (!this.waitingCardEl) return;
    const shouldShow =
      !this.launchScreenActive &&
      !this.activeCameraPeerId &&
      !this.waitingDismissed &&
      this.cameraPromptEl.classList.contains('hidden');
    this.waitingCardEl.classList.toggle('hidden', !shouldShow);
    this.waitingCardEl.classList.toggle('flex', shouldShow);
  }

  private configureDomOverlay(): void {
    const sessionOptions = xb.core?.webXRSessionManager?.getSessionOptions() as
      | (XRSessionInit & { domOverlay?: { root: Element } })
      | undefined;
    if (sessionOptions) {
      sessionOptions.domOverlay = { root: document.body };
    }
  }

  private setupXRSessionHooks(): void {
    const manager = xb.core?.webXRSessionManager;
    if (!manager) return;

    manager.addEventListener(xb.WebXRSessionEventType.READY, this.onXRReadyBound);
    manager.addEventListener(xb.WebXRSessionEventType.SESSION_START, this.onXRSessionStartBound);
    manager.addEventListener(xb.WebXRSessionEventType.SESSION_END, this.onXRSessionEndBound);
    manager.addEventListener(xb.WebXRSessionEventType.UNSUPPORTED, this.onXRUnsupportedBound);
    manager.addEventListener(xb.WebXRSessionEventType.SESSION_ERROR, this.onXRSessionErrorBound);

    if (manager.isXRSupported() === false) {
      this.handleXRUnsupported();
    } else if (manager.isXRSupported() === true) {
      this.webxrSwitchBtnEl.classList.remove('hidden');
    }

    const simBtn = xb.core?.xrButton?.simulatorButtonElement;
    if (simBtn) {
      simBtn.addEventListener('click', () => {
        window.setTimeout(() => {
          if (xb.core?.simulatorRunning) {
            this.launchScreenActive = false;
            this.setHudControlsVisible(true);
            void this.retryMediaPlayback();
          }
        }, 250);
      });
    }
  }

  private enhanceXRLaunchOverlay(): void {
    const wrapper = document.getElementById('XRButtonWrapper');
    if (!wrapper) return;

    const xrButton = xb.core?.xrButton?.xrButtonElement;
    const simButton = xb.core?.xrButton?.simulatorButtonElement;

    // Add Camera AR button (works on laptops/desktops with a webcam as well as mobile)
    const camBtn = document.createElement('button');
    camBtn.type = 'button';
    camBtn.id = 'ar-phone-camera-btn';
    camBtn.textContent = 'Camera AR';
    camBtn.className = 'XRButton XRButtonSecondary';
    camBtn.onclick = () => {
      void this.launchPhoneCameraAR();
    };

    const errMsg = document.createElement('p');
    errMsg.id = 'ar-launch-error';
    errMsg.className = 'text-xs text-rose-300 max-w-sm hidden';

    const backBtn = document.createElement('button');
    backBtn.type = 'button';
    backBtn.textContent = 'Back to Lobby';
    backBtn.className =
      'min-h-[44px] px-4 py-2 text-xs font-medium text-slate-300 hover:text-white bg-white/5 hover:bg-white/10 border border-white/10 rounded-xl transition-all';
    backBtn.onclick = () => {
      this.dispose();
      this.config.onLeave();
    };

    if (simButton && simButton.parentElement === wrapper) {
      wrapper.insertBefore(camBtn, simButton);
    } else {
      wrapper.appendChild(camBtn);
    }
    wrapper.appendChild(errMsg);
    wrapper.appendChild(backBtn);

    this.cameraARBtn = camBtn;
    this.xrLaunchErrorEl = errMsg;

    const xrSupported = xb.core?.webXRSessionManager?.isXRSupported();
    if (xrSupported === false) {
      this.promotePhoneCameraAR(xrButton);
    }
  }

  private promotePhoneCameraAR(xrButton?: HTMLButtonElement): void {
    const btn = xrButton ?? xb.core?.xrButton?.xrButtonElement;
    if (btn) {
      btn.style.display = 'none';
    }
    if (this.cameraARBtn) {
      this.cameraARBtn.classList.remove('XRButtonSecondary');
      this.cameraARBtn.textContent = 'Start Camera AR';
    }
  }

  private handleXRUnsupported(): void {
    this.promotePhoneCameraAR();
    if (this.xrLaunchErrorEl && !this.isMobileDevice) {
      this.xrLaunchErrorEl.textContent =
        'WebXR AR is unavailable in this browser. Launch Camera AR or the Desktop Simulator.';
      this.xrLaunchErrorEl.classList.remove('hidden');
    }
  }

  private handleXRSessionError(event: { error?: unknown }): void {
    const detail =
      event?.error instanceof Error ? event.error.message : 'WebXR session failed to start.';
    this.showLaunchError(`${detail} Use Phone Camera AR instead.`);
    if (this.isMobileDevice) {
      this.showMobileCameraPrompt(`${detail} Tap below to use your phone camera instead.`);
    }
    if (this.cameraARBtn) {
      this.cameraARBtn.classList.remove('XRButtonSecondary');
      this.cameraARBtn.textContent = 'Use Phone Camera AR';
    }
  }

  private showLaunchError(message: string): void {
    if (this.isMobileDevice) {
      this.showMobileCameraPrompt(message);
    }
    if (!this.xrLaunchErrorEl) return;
    this.xrLaunchErrorEl.textContent = message;
    this.xrLaunchErrorEl.classList.remove('hidden');
  }

  private async launchPhoneCameraAR(): Promise<void> {
    this.cameraRetryBtnEl.disabled = true;
    this.cameraRetryBtnEl.textContent = 'Starting Camera...';
    if (this.cameraARBtn) {
      this.cameraARBtn.disabled = true;
      this.cameraARBtn.textContent = 'Starting Camera...';
    }
    if (this.xrLaunchErrorEl) {
      this.xrLaunchErrorEl.classList.add('hidden');
    }
    // Request iOS orientation permission synchronously on the tap event
    const motionPerm = this.mobileCameraAR.requestMotionPermissionOnGesture();
    const ok = await this.mobileCameraAR.start('environment', motionPerm);
    if (!ok) {
      this.cameraRetryBtnEl.disabled = false;
      this.cameraRetryBtnEl.textContent = 'Open Phone Camera';
      if (this.cameraARBtn) {
        this.cameraARBtn.disabled = false;
        this.cameraARBtn.textContent = 'Retry Camera AR';
      }
    }
  }

  private handleMobileCameraARStarted(): void {
    this.launchScreenActive = false;
    this.cameraPromptEl.classList.add('hidden');
    this.cameraPromptEl.classList.remove('flex');
    const wrapper = document.getElementById('XRButtonWrapper');
    if (wrapper) {
      wrapper.style.display = 'none';
    }
    this.modeQuickBtnEl.textContent = 'Flip Cam';
    this.setHudControlsVisible(true);
    this.updateWaitingCardVisibility();
    this.holoPerson.placeInFrontOfUser(2.0);
    void this.retryMediaPlayback();
  }

  private handleXRSessionStarted(): void {
    this.launchScreenActive = false;
    this.cameraPromptEl.classList.add('hidden');
    this.cameraPromptEl.classList.remove('flex');
    if (this.mobileCameraAR.isActive()) {
      this.mobileCameraAR.stop();
    }
    const wrapper = document.getElementById('XRButtonWrapper');
    if (wrapper) {
      wrapper.style.display = 'none';
    }
    this.previousBodyBg = document.body.style.backgroundColor;
    this.previousBodyBgImage = document.body.style.backgroundImage;
    document.body.style.backgroundColor = 'transparent';
    document.body.style.backgroundImage = 'none';

    this.modeQuickBtnEl.textContent =
      this.cutoutMode === 'ai' ? 'AI Key' : this.cutoutMode === 'chroma' ? 'Wall Key' : 'Full';
    this.setHudControlsVisible(true);
    this.updateWaitingCardVisibility();
    window.setTimeout(() => {
      this.holoPerson.placeInFrontOfUser(2.0);
    }, 350);
    void this.retryMediaPlayback();
  }

  private handleXRSessionEnded(): void {
    if (this.mobileCameraAR.isActive()) return;
    document.body.style.backgroundColor = this.previousBodyBg;
    document.body.style.backgroundImage = this.previousBodyBgImage;
    if (this.isMobileDevice) {
      void this.mobileCameraAR.start('environment');
      return;
    }
    this.launchScreenActive = true;
    this.setHudControlsVisible(false);
    this.updateWaitingCardVisibility();
    const wrapper = document.getElementById('XRButtonWrapper');
    if (wrapper) {
      wrapper.style.display = 'flex';
    }
  }

  private setHudControlsVisible(visible: boolean): void {
    if (!this.hudWrapper) return;
    if (!visible) {
      this.thumbBarEl.classList.add('hidden');
      this.tuneSheetEl.classList.add('hidden');
      this.tuneSheetEl.classList.remove('flex');
      this.showHudBtn.classList.add('hidden');
      this.updateWaitingCardVisibility();
      return;
    }

    if (this.hudHidden) {
      this.thumbBarEl.classList.add('hidden');
      this.tuneSheetEl.classList.add('hidden');
      this.tuneSheetEl.classList.remove('flex');
      this.showHudBtn.classList.remove('hidden');
    } else {
      this.thumbBarEl.classList.remove('hidden');
      this.showHudBtn.classList.add('hidden');
      this.tuneSheetEl.classList.toggle('hidden', !this.tuneSheetOpen);
      this.tuneSheetEl.classList.toggle('flex', this.tuneSheetOpen);
    }
    this.updateWaitingCardVisibility();
  }

  private refreshGestureUi(): void {
    const snapshot = this.handGestures.getState();
    this.spatialCard.setGestureStatus(snapshot.label);
    if (this.gestureStatusEl) {
      this.gestureStatusEl.textContent = snapshot.label;
    }
  }

  private syncHeightFromGesture(meters: number): void {
    this.personHeight = meters;
    this.heightValEl.textContent = `${meters.toFixed(2)}m`;
    const slider = this.hudWrapper.querySelector('#ar-height-slider') as HTMLInputElement;
    if (slider) slider.value = String(meters);
  }

  private initiateSwipeDismiss(direction: -1 | 1): void {
    if (this.dismissPending) return;
    this.dismissPending = true;
    this.dismissMutedPrev = this.speakerMuted;
    if (!this.speakerMuted) {
      this.toggleSpeakerMute();
    }
    this.holoPerson.startDismissAnimation(direction);
    this.dismissBannerEl.classList.remove('hidden');
    this.dismissBannerEl.classList.add('flex');
    this.spatialCard.setStatus('Swipe detected · Dismissing call...');

    let remainingMs = 2400;
    this.dismissTextEl.textContent = 'Ending call in 2s · Thumbs-up or Cancel to stay';
    this.dismissTimerId = window.setInterval(() => {
      remainingMs -= 400;
      if (remainingMs <= 0) {
        this.completeSwipeDismiss();
      } else {
        const secs = Math.max(1, Math.ceil(remainingMs / 1000));
        this.dismissTextEl.textContent = `Ending call in ${secs}s · Thumbs-up or Cancel to stay`;
      }
    }, 400);
  }

  private cancelSwipeDismiss(): void {
    if (!this.dismissPending) return;
    this.dismissPending = false;
    if (this.dismissTimerId) {
      window.clearInterval(this.dismissTimerId);
      this.dismissTimerId = 0;
    }
    this.holoPerson.cancelDismissAnimation();
    this.dismissBannerEl.classList.add('hidden');
    this.dismissBannerEl.classList.remove('flex');
    if (this.speakerMuted !== this.dismissMutedPrev) {
      this.toggleSpeakerMute();
    }
    const entry = this.activeCameraPeerId ? this.remoteStreams.get(this.activeCameraPeerId) : null;
    this.spatialCard.setStatus(entry ? `Live: ${entry.peer.name}` : 'Waiting for Camera Beacon...');
  }

  private completeSwipeDismiss(): void {
    if (this.dismissTimerId) {
      window.clearInterval(this.dismissTimerId);
      this.dismissTimerId = 0;
    }
    this.dismissPending = false;
    this.dispose();
    this.config.onLeave();
  }

  private bindTouchGestures(): void {
    document.addEventListener('touchstart', this.onTouchStartBound, { passive: true });
    document.addEventListener('touchmove', this.onTouchMoveBound, { passive: true });
    document.addEventListener('touchend', this.onTouchEndBound, { passive: true });
    document.addEventListener('touchcancel', this.onTouchEndBound, { passive: true });
  }

  private isInteractiveHudTouch(target: EventTarget | null): boolean {
    if (!(target instanceof Element)) return false;
    if (target.closest('#ar-top-pill')) return false;
    return Boolean(
      target.closest(
        '#ar-tune-sheet, #ar-thumb-bar, #ar-dismiss-banner, button, input, select, a, label',
      ),
    );
  }

  private handleTouchStart(e: TouchEvent): void {
    if (this.launchScreenActive) return;
    const target = e.target;
    if (target instanceof Element && target.closest('#ar-top-pill') && e.touches.length === 1) {
      this.topPillSwipeStart = {
        x: e.touches[0].clientX,
        y: e.touches[0].clientY,
        t: performance.now(),
      };
      return;
    }

    if (this.isInteractiveHudTouch(target)) return;

    if (e.touches.length === 2) {
      const dx = e.touches[0].clientX - e.touches[1].clientX;
      const dy = e.touches[0].clientY - e.touches[1].clientY;
      this.touchPinchActive = true;
      this.touchPinchStartDist = Math.max(24, Math.hypot(dx, dy));
      this.touchPinchStartHeight = this.personHeight;
      this.touchSwipeStart = {
        x: (e.touches[0].clientX + e.touches[1].clientX) * 0.5,
        y: (e.touches[0].clientY + e.touches[1].clientY) * 0.5,
        t: performance.now(),
        fingers: 2,
      };
    }
  }

  private handleTouchMove(e: TouchEvent): void {
    if (this.touchPinchActive && e.touches.length === 2) {
      const dx = e.touches[0].clientX - e.touches[1].clientX;
      const dy = e.touches[0].clientY - e.touches[1].clientY;
      const dist = Math.max(24, Math.hypot(dx, dy));
      const ratio = dist / this.touchPinchStartDist;
      const nextHeight = THREE.MathUtils.clamp(
        this.touchPinchStartHeight * ratio,
        1.05,
        2.25,
      );
      this.setHeight(nextHeight);
      if (this.gestureStatusEl) {
        this.gestureStatusEl.textContent = `Touch Pinch · ${nextHeight.toFixed(2)}m`;
      }

      if (this.touchSwipeStart && this.touchSwipeStart.fingers === 2) {
        const cx = (e.touches[0].clientX + e.touches[1].clientX) * 0.5;
        const cy = (e.touches[0].clientY + e.touches[1].clientY) * 0.5;
        const moveX = cx - this.touchSwipeStart.x;
        const moveY = cy - this.touchSwipeStart.y;
        const dt = performance.now() - this.touchSwipeStart.t;
        if (
          Math.abs(ratio - 1) < 0.14 &&
          Math.abs(moveX) > 110 &&
          Math.abs(moveX) > Math.abs(moveY) * 1.6 &&
          dt < 460
        ) {
          this.touchSwipeStart = null;
          this.initiateSwipeDismiss(moveX >= 0 ? 1 : -1);
        }
      }
    }
  }

  private handleTouchEnd(e: TouchEvent): void {
    if (this.topPillSwipeStart && e.changedTouches.length > 0 && e.touches.length === 0) {
      const t = e.changedTouches[0];
      const dx = t.clientX - this.topPillSwipeStart.x;
      const dy = t.clientY - this.topPillSwipeStart.y;
      const dt = performance.now() - this.topPillSwipeStart.t;
      this.topPillSwipeStart = null;
      if (Math.abs(dx) > 95 && Math.abs(dx) > Math.abs(dy) * 1.5 && dt < 420) {
        this.initiateSwipeDismiss(dx >= 0 ? 1 : -1);
      }
    }

    if (e.touches.length < 2) {
      this.touchPinchActive = false;
      this.touchSwipeStart = null;
    }
  }

  private setAutoLighting(enabled: boolean): void {
    this.autoLighting = enabled;
    this.holoPerson.setAutoLighting(enabled);
    if (!enabled) {
      this.holoPerson.setManualBrightness(parseFloat(this.brightnessSliderEl.value));
      this.holoPerson.setManualShadowIntensity(parseFloat(this.shadowSliderEl.value));
    }
    this.autoLightBtnEl.textContent = enabled ? 'Auto: On' : 'Manual';
    this.autoLightBtnEl.className = enabled
      ? 'min-h-[38px] px-3 py-1.5 text-xs font-semibold rounded-lg bg-[#38BDF8]/20 border border-[#38BDF8]/50 text-[#7DD3FC] active:scale-[0.98] transition-all whitespace-nowrap shrink-0'
      : 'min-h-[38px] px-3 py-1.5 text-xs font-medium rounded-lg bg-[#0B0D12] border border-white/15 text-slate-300 active:scale-[0.98] transition-all whitespace-nowrap shrink-0';
    this.refreshLightingUi();
  }

  private refreshLightingUi(): void {
    const state = this.holoPerson.getLightingState();
    const brightPct = Math.round(state.brightness * 100);
    const shadowPct = Math.round(state.shadowIntensity * 100);
    const roomPct = Math.round(state.roomLuminance * 100);

    const sourceLabel =
      state.source === 'camera'
        ? 'Room Camera'
        : state.source === 'xr-lighting'
          ? 'XR Light Probe'
          : state.source === 'remote-feed'
            ? 'Feed Ambient'
            : 'Balanced Default';

    this.lightStatusEl.textContent = state.auto
      ? `${sourceLabel} · Room ${roomPct}%`
      : 'Manual Override';

    if (state.auto) {
      this.brightnessSliderEl.value = state.brightness.toFixed(2);
      this.shadowSliderEl.value = state.shadowIntensity.toFixed(2);
      this.brightnessValEl.textContent = `${brightPct}%`;
      this.shadowValEl.textContent = `${shadowPct}%`;
    }
  }

  private setCutoutMode(mode: CutoutMode): void {
    this.cutoutMode = mode;
    this.holoPerson.setCutoutMode(mode);
    this.spatialCard.setModeLabel(mode);
    if (!this.mobileCameraAR.isActive()) {
      this.modeQuickBtnEl.textContent =
        mode === 'ai' ? 'AI Key' : mode === 'chroma' ? 'Wall Key' : 'Full';
    }

    const modeButtons = this.hudWrapper.querySelectorAll<HTMLButtonElement>('.ar-mode-btn');
    modeButtons.forEach((btn) => {
      const active = btn.dataset.mode === mode;
      btn.className = active
        ? 'ar-mode-btn min-h-[40px] px-2.5 py-1.5 text-xs font-medium rounded-lg bg-[#38BDF8] text-[#07111A] whitespace-nowrap'
        : 'ar-mode-btn min-h-[40px] px-2.5 py-1.5 text-xs font-medium rounded-lg text-slate-300 hover:text-white whitespace-nowrap';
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
    // Keep remoteVideoEl permanently muted so video decoding never stalls on autoplay locks
    this.remoteVideoEl.muted = true;
    for (const audio of this.audioElements.values()) {
      audio.muted = this.speakerMuted;
    }
    this.speakerBtnEl.textContent = this.speakerMuted ? 'Muted' : 'Sound On';
    this.spatialCard.setMutedLabel(this.speakerMuted);
    if (this.speakerMuted) {
      this.audioUnlockBtn.classList.add('hidden');
    } else if (this.needsAudioUnlock) {
      void this.retryMediaPlayback();
    }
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
        this.micBtnEl.textContent = 'Mic On';
        this.micBtnEl.className =
          'min-h-[46px] px-2 py-2 text-xs font-medium rounded-xl bg-[#38BDF8]/20 border border-[#38BDF8]/50 text-[#7DD3FC] active:scale-[0.97] transition-all whitespace-nowrap truncate';
      } catch {
        this.micBtnEl.textContent = 'Denied';
      }
    } else {
      this.viewerMicOn = false;
      this.micStream?.getTracks().forEach((t) => t.stop());
      this.micStream = null;
      this.rtc.setLocalStream(null);
      this.micBtnEl.textContent = 'Mic Off';
      this.micBtnEl.className =
        'min-h-[46px] px-2 py-2 text-xs font-medium rounded-xl bg-[#131722] border border-white/10 text-slate-300 active:scale-[0.97] transition-all whitespace-nowrap truncate';
    }
  }

  private handlePeersChanged(peers: PeerInfo[], selfId: string): void {
    const cameraPeers = peers.filter((p) => p.role === 'camera');
    this.rebuildFeedSelector(cameraPeers);

    if (cameraPeers.length === 0) {
      const otherViewers = peers.filter((p) => p.peerId !== selfId && p.role === 'viewer');
      if (otherViewers.length > 0) {
        const msg = `${otherViewers[0].name} is also in AR View — open Share My Camera on a sender device`;
        this.topStatusEl.textContent = msg;
        this.spatialCard.setStatus(msg);
      } else {
        this.topStatusEl.textContent = 'Waiting for Camera';
        this.spatialCard.setStatus('Waiting for Camera...');
      }
    }
  }

  private syncRemoteAudio(peerId: string, stream: MediaStream): void {
    const audioTracks = stream.getAudioTracks();
    if (audioTracks.length === 0) return;

    let audio = this.audioElements.get(peerId);
    if (!audio) {
      audio = document.createElement('audio');
      audio.autoplay = true;
      audio.setAttribute('autoplay', '');
      audio.setAttribute('playsinline', '');
      document.body.appendChild(audio);
      this.audioElements.set(peerId, audio);
    }
    audio.muted = this.speakerMuted;
    const currentStream = audio.srcObject as MediaStream | null;
    const hasSameTrack =
      currentStream &&
      currentStream.getAudioTracks().some((t) => t.id === audioTracks[0].id);
    if (!hasSameTrack) {
      audio.srcObject = new MediaStream(audioTracks);
    }
    void audio.play().catch(() => {
      this.needsAudioUnlock = true;
      if (!this.speakerMuted) {
        this.audioUnlockBtn.classList.remove('hidden');
      }
    });
  }

  private handleRemoteStream(peerId: string, stream: MediaStream, peer: PeerInfo): void {
    if (peer.role === 'camera') {
      this.remoteStreams.set(peerId, { stream, peer });
      this.rebuildFeedSelector(
        this.rtc.getPeersList().filter((p) => p.role === 'camera'),
      );

      // Prefer a remote person's Camera Device (different participant name),
      // or automatically attach the first available Camera Device for solo testing.
      const shouldAutoSelect =
        !this.activeCameraPeerId ||
        (this.remoteStreams.get(this.activeCameraPeerId)?.peer.name === this.config.name &&
          peer.name !== this.config.name);

      if (shouldAutoSelect) {
        this.activateCameraFeed(peerId);
      } else if (this.activeCameraPeerId === peerId) {
        // Second ontrack / track unmute event on the active feed: ensure video plays & audio syncs
        if (this.remoteVideoEl.srcObject !== stream) {
          this.remoteVideoEl.srcObject = stream;
        }
        this.remoteVideoEl.muted = true;
        void this.remoteVideoEl.play().catch(() => undefined);
        this.syncRemoteAudio(peerId, stream);
      }
    } else if (peer.role === 'viewer' && peer.name !== this.config.name) {
      // Remote participant speaking via their AR Viewer headset/phone mic
      this.syncRemoteAudio(peerId, stream);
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
        this.topStatusEl.textContent = 'Caller Disconnected';
        this.spatialCard.setStatus('Waiting for Camera...');
        this.updateWaitingCardVisibility();
      }
    }
  }

  private activateCameraFeed(peerId: string): void {
    const entry = this.remoteStreams.get(peerId);
    if (!entry) return;

    this.activeCameraPeerId = peerId;
    this.feedSelectEl.value = peerId;
    this.remoteVideoEl.muted = true;
    this.remoteVideoEl.srcObject = entry.stream;
    void this.remoteVideoEl.play().catch(() => undefined);

    this.syncRemoteAudio(peerId, entry.stream);

    this.holoPerson.attachVideoElement(this.remoteVideoEl);
    const hasVideoFrames = this.remoteVideoEl.readyState >= 2 && this.remoteVideoEl.videoWidth > 0;
    const statusLabel = hasVideoFrames
      ? `Live: ${entry.peer.name}`
      : `Connecting video: ${entry.peer.name}...`;
    this.topStatusEl.textContent = statusLabel;
    this.spatialCard.setStatus(statusLabel);
    this.updateWaitingCardVisibility();
  }

  private handleReceivedSnapshot(dataUrl: string, senderName: string): void {
    if (!this.snapshotBannerEl || !this.snapshotImgEl) return;
    this.snapshotImgEl.src = dataUrl;
    if (this.snapshotTitleEl) {
      this.snapshotTitleEl.textContent = `Snapshot from ${senderName || 'Camera'}`;
    }
    this.snapshotBannerEl.classList.remove('hidden');
    this.snapshotBannerEl.classList.add('flex');
    const label = `Snapshot received from ${senderName || 'Camera'}`;
    this.topStatusEl.textContent = label;
    this.spatialCard.setStatus(label);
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

    if (stats.rttMs !== null) {
      this.rttBadgeEl.textContent = `${stats.rttMs}ms RTT`;
      this.rttBadgeEl.classList.remove('hidden');
    } else {
      this.rttBadgeEl.classList.add('hidden');
    }

    const hasVideoFrames =
      this.remoteVideoEl.videoWidth > 0 || stats.framesDecoded > 0 || stats.bytesReceived > 0;
    if (hasVideoFrames) {
      const rttText = stats.rttMs !== null ? `${stats.rttMs}ms` : '';
      const fpsText = stats.fps !== null ? `${stats.fps}fps` : '';
      const parts = [`Live: ${entry.peer.name}`, fpsText, rttText].filter(Boolean);
      const text = parts.join(' · ');
      this.topStatusEl.textContent = text;
      this.spatialCard.setStatus(text);
    } else if (stats.connectionState === 'failed' || stats.iceConnectionState === 'failed') {
      this.topStatusEl.textContent = 'Video blocked by network/NAT · Retrying...';
      this.spatialCard.setStatus('Network blocked · Retrying...');
    } else {
      this.topStatusEl.textContent = `Connecting video from ${entry.peer.name}...`;
    }
  }

  private updateConnectionBadge(status: 'connecting' | 'connected' | 'disconnected'): void {
    if (status === 'connected') {
      this.connPingEl.className =
        'animate-ping absolute inline-flex h-full w-full rounded-full bg-emerald-400 opacity-75';
      this.connDotEl.className =
        'relative inline-flex rounded-full h-2.5 w-2.5 bg-emerald-400 shadow-[0_0_8px_rgba(52,211,153,0.7)]';
      this.connIndicatorEl.setAttribute('aria-label', 'Connected');
      this.connIndicatorEl.title = 'Connected';
      if (this.topStatusEl.textContent === 'Connecting...' || this.topStatusEl.textContent === 'Reconnecting signaling...') {
        this.topStatusEl.textContent = 'Waiting for Camera';
      }
    } else if (status === 'connecting') {
      this.connPingEl.className =
        'animate-ping absolute inline-flex h-full w-full rounded-full bg-amber-400 opacity-75';
      this.connDotEl.className =
        'relative inline-flex rounded-full h-2.5 w-2.5 bg-amber-400 shadow-[0_0_8px_rgba(251,191,36,0.6)]';
      this.connIndicatorEl.setAttribute('aria-label', 'Establishing connection');
      this.connIndicatorEl.title = 'Establishing connection';
      if (!this.activeCameraPeerId) {
        this.topStatusEl.textContent = 'Connecting...';
      }
    } else {
      this.connPingEl.className =
        'animate-ping absolute inline-flex h-full w-full rounded-full bg-rose-500 opacity-75';
      this.connDotEl.className =
        'relative inline-flex rounded-full h-2.5 w-2.5 bg-rose-500 shadow-[0_0_8px_rgba(244,63,94,0.7)]';
      this.connIndicatorEl.setAttribute('aria-label', 'Disconnected, reconnecting');
      this.connIndicatorEl.title = 'Disconnected / Reconnecting';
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
    this.wakeLock.release();
    document.removeEventListener('touchstart', this.onTouchStartBound);
    document.removeEventListener('touchmove', this.onTouchMoveBound);
    document.removeEventListener('touchend', this.onTouchEndBound);
    document.removeEventListener('touchcancel', this.onTouchEndBound);

    const manager = xb.core?.webXRSessionManager;
    if (manager) {
      manager.removeEventListener(xb.WebXRSessionEventType.READY, this.onXRReadyBound);
      manager.removeEventListener(xb.WebXRSessionEventType.SESSION_START, this.onXRSessionStartBound);
      manager.removeEventListener(xb.WebXRSessionEventType.SESSION_END, this.onXRSessionEndBound);
      manager.removeEventListener(xb.WebXRSessionEventType.UNSUPPORTED, this.onXRUnsupportedBound);
      manager.removeEventListener(xb.WebXRSessionEventType.SESSION_ERROR, this.onXRSessionErrorBound);
    }

    this.mobileCameraAR?.stop();
    document.body.style.backgroundColor = this.previousBodyBg;
    document.body.style.backgroundImage = this.previousBodyBgImage;

    if (this.dismissTimerId) {
      window.clearInterval(this.dismissTimerId);
      this.dismissTimerId = 0;
    }
    if (this.statsTimerId) {
      window.clearInterval(this.statsTimerId);
      this.statsTimerId = 0;
    }
    if (this.lightUiTimerId) {
      window.clearInterval(this.lightUiTimerId);
      this.lightUiTimerId = 0;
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
