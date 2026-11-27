import QRCode from 'qrcode';
import type { PeerInfo } from '../types/signaling';
import { WebRTCManager } from '../rtc/WebRTCManager';
import { PersonSegmenter } from '../vision/PersonSegmenter';
import { ScreenWakeLock } from '../utils/wakeLock';

export interface CameraBeaconConfig {
  roomId: string;
  name: string;
  onLeave: () => void;
}

type ResolutionPreset = '720p' | '1080p' | '480p60';

export class CameraBeaconApp {
  private container: HTMLElement;
  private config: CameraBeaconConfig;
  private rtc: WebRTCManager;
  private segmenter: PersonSegmenter;

  private stream: MediaStream | null = null;
  private videoEl!: HTMLVideoElement;
  private previewCanvas!: HTMLCanvasElement;
  private previewCtx: CanvasRenderingContext2D | null = null;
  private tempCanvas: HTMLCanvasElement;
  private tempCtx: CanvasRenderingContext2D | null;

  private cutoutPreviewEnabled = false;
  private mirrored = false;
  private micEnabled = true;
  private camEnabled = true;
  private resolution: ResolutionPreset = '720p';
  private facingMode: 'user' | 'environment' = 'user';
  private videoDevices: MediaDeviceInfo[] = [];
  private selectedVideoId = '';
  private selectedAudioId = '';
  private animFrameId = 0;
  private statsTimerId = 0;
  private wakeLock = new ScreenWakeLock();

  private peersListEl!: HTMLElement;
  private statusEl!: HTMLElement;
  private statusPingEl!: HTMLElement;
  private statusDotEl!: HTMLElement;
  private statusIndicatorEl!: HTMLElement;
  private statsEl!: HTMLElement;
  private qrImgEl!: HTMLImageElement;
  private copyBtnEl!: HTMLButtonElement;
  private shareBtnEl: HTMLButtonElement | null = null;
  private cutoutBtnEl!: HTMLButtonElement;
  private mirrorBtnEl!: HTMLButtonElement;
  private flipBtnEl!: HTMLButtonElement;
  private micBtnEl!: HTMLButtonElement;
  private camBtnEl!: HTMLButtonElement;
  private videoSelectEl!: HTMLSelectElement;
  private audioSelectEl!: HTMLSelectElement;
  private resSelectEl!: HTMLSelectElement;
  private errorBannerEl!: HTMLElement;

  private peerStates = new Map<
    string,
    { connectionState: RTCPeerConnectionState; iceConnectionState: RTCIceConnectionState }
  >();

  constructor(container: HTMLElement, config: CameraBeaconConfig) {
    this.container = container;
    this.config = config;
    this.segmenter = new PersonSegmenter();

    this.tempCanvas = document.createElement('canvas');
    this.tempCtx = this.tempCanvas.getContext('2d');

    this.rtc = new WebRTCManager({
      onConnectionStatus: (status) => this.updateStatus(status),
      onPeersChanged: (peers, selfId) => this.renderPeers(peers, selfId),
      onPeerConnectionState: (peerId, connectionState, iceConnectionState) => {
        this.peerStates.set(peerId, { connectionState, iceConnectionState });
        this.renderPeers(this.rtc.getPeersList(), this.rtc.getSelfId());
      },
      onError: (msg) => this.showError(msg),
    });

    this.renderShell();
    void this.boot();
  }

  private renderShell(): void {
    const viewerUrl = `${window.location.origin}/?room=${encodeURIComponent(this.config.roomId)}&role=viewer`;
    const canShare = typeof navigator.share === 'function';

    this.container.innerHTML = `
      <div class="min-h-[100dvh] bg-[#0B0D12] text-[#F4F6FA] flex flex-col">
        <header class="sticky top-0 z-20 bg-[#0B0D12]/90 backdrop-blur-md flex items-center justify-between gap-3 px-3.5 sm:px-6 pt-[max(0.5rem,env(safe-area-inset-top))] pb-2.5 sm:py-3.5 border-b border-white/10">
          <div class="flex flex-col sm:flex-row sm:items-center gap-0.5 sm:gap-3 min-w-0">
            <span class="text-sm sm:text-lg font-semibold tracking-tight text-white whitespace-nowrap truncate">PresenceCall XR</span>
            <div class="flex items-center gap-2 text-[11px] sm:text-xs text-slate-400 truncate">
              <span class="hidden sm:inline">Camera Device</span>
              <span class="hidden sm:inline" aria-hidden="true">·</span>
              <span class="font-mono-tabular text-slate-200">Room ${this.escapeHtml(this.config.roomId)}</span>
              <span aria-hidden="true">·</span>
              <span class="inline-flex items-center gap-1.5">
                <span
                  id="beacon-conn-indicator"
                  class="relative flex h-2.5 w-2.5 shrink-0"
                  role="status"
                  aria-label="Establishing connection"
                  title="Establishing connection"
                >
                  <span id="beacon-conn-ping" class="animate-ping absolute inline-flex h-full w-full rounded-full bg-amber-400 opacity-75"></span>
                  <span id="beacon-conn-dot" class="relative inline-flex rounded-full h-2.5 w-2.5 bg-amber-400"></span>
                </span>
                <span id="beacon-conn-status" class="text-amber-300">Connecting</span>
              </span>
            </div>
          </div>
          <button
            id="beacon-leave-btn"
            class="min-h-[44px] px-3.5 sm:px-4 py-2 text-xs font-medium text-slate-200 bg-white/5 hover:bg-white/10 active:scale-[0.98] border border-white/10 rounded-xl transition-all whitespace-nowrap shrink-0"
          >
            Leave
          </button>
        </header>

        <main class="flex-1 max-w-[1320px] w-full mx-auto px-3.5 sm:px-6 pt-4 pb-[max(2rem,env(safe-area-inset-bottom))] grid grid-cols-1 lg:grid-cols-12 gap-5 sm:gap-6 items-start">
          <section class="lg:col-span-8 flex flex-col gap-3.5 sm:gap-4">
            <div class="relative w-full h-[42dvh] sm:h-auto sm:aspect-video rounded-2xl overflow-hidden bg-black border border-white/10">
              <video
                id="beacon-video"
                autoplay
                playsinline
                muted
                class="w-full h-full object-contain bg-black"
              ></video>
              <canvas
                id="beacon-cutout-canvas"
                class="hidden absolute inset-0 w-full h-full object-contain bg-[#0F131C]"
              ></canvas>

              <div class="absolute top-2.5 left-2.5 max-w-[calc(100%-1.25rem)] flex items-center gap-2 px-3 py-1.5 rounded-lg bg-black/75 backdrop-blur-sm border border-white/10 text-xs text-slate-200">
                <span class="truncate">${this.escapeHtml(this.config.name)}</span>
                <span aria-hidden="true">·</span>
                <span id="beacon-stats" class="font-mono-tabular text-slate-300 whitespace-nowrap">Starting camera</span>
              </div>
            </div>

            <div id="beacon-error" class="hidden px-4 py-3 rounded-xl bg-red-500/10 border border-red-500/30 text-sm text-red-200"></div>

            <div class="p-3.5 sm:p-4 rounded-2xl bg-[#131722] border border-white/10 flex flex-col gap-3">
              <div class="grid grid-cols-2 sm:flex sm:flex-wrap items-center gap-2">
                <button id="beacon-cam-btn" class="min-h-[44px] px-3.5 py-2 text-xs font-medium rounded-xl bg-white/10 hover:bg-white/15 active:scale-[0.98] text-white transition-all whitespace-nowrap">
                  Pause Video
                </button>
                <button id="beacon-mic-btn" class="min-h-[44px] px-3.5 py-2 text-xs font-medium rounded-xl bg-white/10 hover:bg-white/15 active:scale-[0.98] text-white transition-all whitespace-nowrap">
                  Mute Mic
                </button>
                <button id="beacon-flip-btn" class="min-h-[44px] px-3.5 py-2 text-xs font-medium rounded-xl bg-[#38BDF8]/15 hover:bg-[#38BDF8]/25 active:scale-[0.98] border border-[#38BDF8]/30 text-[#7DD3FC] transition-all whitespace-nowrap">
                  Flip Camera
                </button>
                <button id="beacon-snapshot-btn" class="min-h-[44px] px-4 py-2 text-xs font-semibold rounded-xl bg-gradient-to-r from-blue-600 to-sky-500 hover:from-blue-500 hover:to-sky-400 active:scale-[0.98] text-white transition-all whitespace-nowrap shadow-md">
                  Share Image
                </button>
                <button id="beacon-more-btn" type="button" class="sm:hidden min-h-[44px] px-3.5 py-2 text-xs font-medium rounded-xl bg-white/5 hover:bg-white/10 active:scale-[0.98] border border-white/10 text-slate-200 transition-all whitespace-nowrap">
                  More Options
                </button>
              </div>

              <div id="beacon-advanced-row" class="hidden sm:flex flex-col gap-2.5 pt-2 border-t border-white/5">
                <div class="grid grid-cols-2 sm:flex gap-2">
                  <button id="beacon-mirror-btn" class="min-h-[44px] px-3.5 py-2 text-xs font-medium rounded-xl bg-white/5 hover:bg-white/10 active:scale-[0.98] border border-white/10 text-slate-200 transition-all whitespace-nowrap">
                    Mirror: Off
                  </button>
                  <button id="beacon-cutout-btn" class="min-h-[44px] px-3.5 py-2 text-xs font-medium rounded-xl bg-white/5 hover:bg-white/10 active:scale-[0.98] border border-white/10 text-slate-200 transition-all whitespace-nowrap">
                    Cutout Preview: Off
                  </button>
                </div>

                <div class="grid grid-cols-1 sm:grid-cols-3 gap-2">
                  <select id="beacon-res-select" aria-label="Video quality" class="min-h-[44px] px-3 py-2 text-base sm:text-xs rounded-xl bg-[#0B0D12] border border-white/10 text-slate-200">
                    <option value="720p">720p · 30fps</option>
                    <option value="1080p">1080p · 30fps</option>
                    <option value="480p60">480p · 60fps</option>
                  </select>
                  <select id="beacon-video-select" aria-label="Camera device" class="min-h-[44px] px-3 py-2 text-base sm:text-xs rounded-xl bg-[#0B0D12] border border-white/10 text-slate-200 truncate"></select>
                  <select id="beacon-audio-select" aria-label="Microphone device" class="min-h-[44px] px-3 py-2 text-base sm:text-xs rounded-xl bg-[#0B0D12] border border-white/10 text-slate-200 truncate"></select>
                </div>
              </div>
            </div>

            <div class="px-4 py-3 rounded-2xl bg-[#131722] border border-white/10 text-xs text-slate-400 leading-relaxed">
              Place this device 2–3 meters back so your full body is in frame. Now open <strong class="text-slate-200 font-medium">View Caller in AR</strong> on your phone using the QR code or Room Code <strong class="font-mono-tabular text-slate-200">${this.escapeHtml(this.config.roomId)}</strong>.
            </div>
          </section>

          <aside class="lg:col-span-4 flex flex-col gap-4 sm:gap-5">
            <div class="p-4 sm:p-5 rounded-2xl bg-[#131722] border border-white/10 flex flex-col gap-4">
              <div>
                <h2 class="text-sm font-semibold text-white">Open AR on Phone or Invite Friend</h2>
                <p class="mt-1 text-xs text-slate-400 leading-relaxed">
                  Scan this QR code with your phone to open AR, or share the Room Code <span class="font-mono-tabular text-slate-200">${this.escapeHtml(this.config.roomId)}</span> with someone else.
                </p>
              </div>

              <div class="flex items-center gap-4">
                <div class="w-24 h-24 sm:w-28 sm:h-28 rounded-xl bg-white p-1.5 shrink-0 flex items-center justify-center">
                  <img id="beacon-qr-img" alt="QR code to open AR Viewer" class="w-full h-full object-contain" />
                </div>
                <div class="flex-1 min-w-0 flex flex-col gap-2">
                  <div class="text-xs text-slate-400">Room Code</div>
                  <div class="text-2xl font-semibold font-mono-tabular tracking-wider text-white">${this.escapeHtml(this.config.roomId)}</div>
                  <div class="flex flex-col sm:flex-row gap-2">
                    <button
                      id="beacon-copy-btn"
                      class="flex-1 min-h-[44px] px-3 py-2 text-xs font-semibold rounded-xl bg-[#38BDF8] hover:bg-[#7DD3FC] active:scale-[0.98] text-[#07111A] transition-all whitespace-nowrap"
                    >
                      Copy Link
                    </button>
                    ${
                      canShare
                        ? `<button
                            id="beacon-share-btn"
                            class="min-h-[44px] px-3.5 py-2 text-xs font-semibold rounded-xl bg-white/10 hover:bg-white/15 active:scale-[0.98] text-white transition-all whitespace-nowrap"
                          >
                            Share
                          </button>`
                        : ''
                    }
                  </div>
                </div>
              </div>

              <div class="text-[11px] font-mono-tabular text-slate-400 break-all bg-[#0B0D12] px-3 py-2 rounded-xl border border-white/5">
                ${this.escapeHtml(viewerUrl)}
              </div>
            </div>

            <div class="p-4 sm:p-5 rounded-2xl bg-[#131722] border border-white/10 flex flex-col gap-3">
              <div class="flex items-center justify-between">
                <h2 class="text-sm font-semibold text-white">Connected Devices</h2>
                <span class="text-xs text-slate-400">Live Room</span>
              </div>
              <div id="beacon-peers" class="flex flex-col gap-2 text-xs text-slate-300">
                <div class="text-slate-500 py-2">Waiting for devices to join...</div>
              </div>
            </div>
          </aside>
        </main>
      </div>
    `;

    this.videoEl = this.container.querySelector('#beacon-video') as HTMLVideoElement;
    this.previewCanvas = this.container.querySelector('#beacon-cutout-canvas') as HTMLCanvasElement;
    this.previewCtx = this.previewCanvas.getContext('2d');
    this.peersListEl = this.container.querySelector('#beacon-peers') as HTMLElement;
    this.statusEl = this.container.querySelector('#beacon-conn-status') as HTMLElement;
    this.statusIndicatorEl = this.container.querySelector('#beacon-conn-indicator') as HTMLElement;
    this.statusPingEl = this.container.querySelector('#beacon-conn-ping') as HTMLElement;
    this.statusDotEl = this.container.querySelector('#beacon-conn-dot') as HTMLElement;
    this.statsEl = this.container.querySelector('#beacon-stats') as HTMLElement;
    this.qrImgEl = this.container.querySelector('#beacon-qr-img') as HTMLImageElement;
    this.copyBtnEl = this.container.querySelector('#beacon-copy-btn') as HTMLButtonElement;
    this.shareBtnEl = this.container.querySelector('#beacon-share-btn') as HTMLButtonElement | null;
    this.cutoutBtnEl = this.container.querySelector('#beacon-cutout-btn') as HTMLButtonElement;
    this.mirrorBtnEl = this.container.querySelector('#beacon-mirror-btn') as HTMLButtonElement;
    this.flipBtnEl = this.container.querySelector('#beacon-flip-btn') as HTMLButtonElement;
    this.micBtnEl = this.container.querySelector('#beacon-mic-btn') as HTMLButtonElement;
    this.camBtnEl = this.container.querySelector('#beacon-cam-btn') as HTMLButtonElement;
    this.videoSelectEl = this.container.querySelector('#beacon-video-select') as HTMLSelectElement;
    this.audioSelectEl = this.container.querySelector('#beacon-audio-select') as HTMLSelectElement;
    this.resSelectEl = this.container.querySelector('#beacon-res-select') as HTMLSelectElement;
    this.errorBannerEl = this.container.querySelector('#beacon-error') as HTMLElement;

    void QRCode.toDataURL(viewerUrl, {
      width: 240,
      margin: 1,
      color: { dark: '#0B0D12', light: '#FFFFFF' },
    }).then((dataUrl) => {
      this.qrImgEl.src = dataUrl;
    });

    this.bindEvents(viewerUrl);
  }

  private bindEvents(viewerUrl: string): void {
    const leaveBtn = this.container.querySelector('#beacon-leave-btn') as HTMLButtonElement;
    leaveBtn.onclick = () => {
      this.dispose();
      this.config.onLeave();
    };

    const moreBtn = this.container.querySelector('#beacon-more-btn') as HTMLButtonElement | null;
    const advRow = this.container.querySelector('#beacon-advanced-row') as HTMLElement | null;
    if (moreBtn && advRow) {
      moreBtn.onclick = () => {
        const isHidden = advRow.classList.contains('hidden');
        advRow.classList.toggle('hidden', !isHidden);
        advRow.classList.toggle('flex', isHidden);
        moreBtn.textContent = isHidden ? 'Hide Options' : 'More Options';
      };
    }

    this.copyBtnEl.onclick = async () => {
      try {
        await navigator.clipboard.writeText(viewerUrl);
        this.copyBtnEl.textContent = 'Copied!';
        window.setTimeout(() => {
          this.copyBtnEl.textContent = 'Copy Link';
        }, 1800);
      } catch {
        this.copyBtnEl.textContent = 'Copy Failed';
      }
    };

    if (this.shareBtnEl) {
      this.shareBtnEl.onclick = async () => {
        try {
          await navigator.share({
            title: `PresenceCall XR · Room ${this.config.roomId}`,
            text: `Join Room ${this.config.roomId} in AR Viewer`,
            url: viewerUrl,
          });
        } catch {
          // User cancelled share sheet
        }
      };
    }

    this.camBtnEl.onclick = () => {
      this.camEnabled = !this.camEnabled;
      this.stream?.getVideoTracks().forEach((t) => {
        t.enabled = this.camEnabled;
      });
      this.camBtnEl.textContent = this.camEnabled ? 'Pause Video' : 'Resume Video';
      this.rtc.updateMediaFlags(this.camEnabled, this.micEnabled);
    };

    this.micBtnEl.onclick = () => {
      this.micEnabled = !this.micEnabled;
      this.stream?.getAudioTracks().forEach((t) => {
        t.enabled = this.micEnabled;
      });
      this.micBtnEl.textContent = this.micEnabled ? 'Mute Mic' : 'Unmute Mic';
      this.rtc.updateMediaFlags(this.camEnabled, this.micEnabled);
    };

    this.flipBtnEl.onclick = () => {
      if (this.videoDevices.length > 1) {
        const currentIdx = this.videoDevices.findIndex((d) => d.deviceId === this.selectedVideoId);
        const nextIdx = (currentIdx + 1) % this.videoDevices.length;
        this.selectedVideoId = this.videoDevices[nextIdx].deviceId;
        this.videoSelectEl.value = this.selectedVideoId;
      } else {
        this.selectedVideoId = '';
        this.facingMode = this.facingMode === 'user' ? 'environment' : 'user';
      }
      void this.startCapture();
    };

    const snapshotBtn = this.container.querySelector('#beacon-snapshot-btn') as HTMLButtonElement;
    if (snapshotBtn) {
      snapshotBtn.onclick = () => {
        if (!this.videoEl || this.videoEl.readyState < 2 || this.videoEl.videoWidth === 0) {
          this.showError('Camera is still loading. Please wait a moment.');
          return;
        }
        snapshotBtn.disabled = true;
        snapshotBtn.textContent = 'Preparing Image...';

        const canvas = document.createElement('canvas');
        canvas.width = this.videoEl.videoWidth;
        canvas.height = this.videoEl.videoHeight;
        const ctx = canvas.getContext('2d');
        if (!ctx) {
          snapshotBtn.disabled = false;
          snapshotBtn.textContent = 'Share Image';
          return;
        }

        ctx.drawImage(this.videoEl, 0, 0, canvas.width, canvas.height);
        const dataUrl = canvas.toDataURL('image/jpeg', 0.9);

        // Ensure image is fully loaded and ready before sending over to AR View
        const img = new Image();
        img.onload = () => {
          this.rtc.sendSnapshot(dataUrl, this.config.name);
          snapshotBtn.textContent = 'Image Shared!';
          window.setTimeout(() => {
            snapshotBtn.disabled = false;
            snapshotBtn.textContent = 'Share Image';
          }, 2000);
        };
        img.onerror = () => {
          snapshotBtn.disabled = false;
          snapshotBtn.textContent = 'Share Image';
          this.showError('Failed to load snapshot image.');
        };
        img.src = dataUrl;
      };
    }

    this.mirrorBtnEl.onclick = () => {
      this.mirrored = !this.mirrored;
      this.mirrorBtnEl.textContent = this.mirrored ? 'Mirror: On' : 'Mirror: Off';
      this.videoEl.style.transform = this.mirrored ? 'scaleX(-1)' : '';
      this.previewCanvas.style.transform = this.mirrored ? 'scaleX(-1)' : '';
    };

    this.cutoutBtnEl.onclick = async () => {
      this.cutoutPreviewEnabled = !this.cutoutPreviewEnabled;
      if (this.cutoutPreviewEnabled) {
        this.cutoutBtnEl.textContent = 'Loading Cutout...';
        const ok = await this.segmenter.init();
        if (!ok) {
          this.cutoutPreviewEnabled = false;
          this.cutoutBtnEl.textContent = 'Cutout Unavailable';
          return;
        }
        this.cutoutBtnEl.textContent = 'Cutout Preview: On';
        this.previewCanvas.classList.remove('hidden');
        this.startCutoutLoop();
      } else {
        this.cutoutBtnEl.textContent = 'Cutout Preview: Off';
        this.previewCanvas.classList.add('hidden');
        this.stopCutoutLoop();
      }
    };

    this.resSelectEl.onchange = () => {
      this.resolution = this.resSelectEl.value as ResolutionPreset;
      void this.startCapture();
    };

    this.videoSelectEl.onchange = () => {
      this.selectedVideoId = this.videoSelectEl.value;
      void this.startCapture();
    };

    this.audioSelectEl.onchange = () => {
      this.selectedAudioId = this.audioSelectEl.value;
      void this.startCapture();
    };
  }

  private async boot(): Promise<void> {
    await this.wakeLock.enable();
    await this.startCapture();
    await this.populateDevices();
    this.rtc.connect({
      roomId: this.config.roomId,
      name: this.config.name,
      role: 'camera',
      localStream: this.stream,
    });

    this.statsTimerId = window.setInterval(() => {
      void this.refreshStats();
    }, 2000);
  }

  private async startCapture(): Promise<void> {
    this.hideError();
    if (this.stream) {
      this.stream.getTracks().forEach((t) => t.stop());
      this.stream = null;
    }

    const videoConstraints: MediaTrackConstraints =
      this.resolution === '1080p'
        ? { width: { ideal: 1920 }, height: { ideal: 1080 }, frameRate: { ideal: 30 } }
        : this.resolution === '480p60'
          ? { width: { ideal: 854 }, height: { ideal: 480 }, frameRate: { ideal: 60 } }
          : { width: { ideal: 1280 }, height: { ideal: 720 }, frameRate: { ideal: 30 } };

    if (this.selectedVideoId) {
      videoConstraints.deviceId = { exact: this.selectedVideoId };
    } else {
      videoConstraints.facingMode = { ideal: this.facingMode };
    }

    const audioConstraints: MediaTrackConstraints | boolean = this.selectedAudioId
      ? {
          deviceId: { exact: this.selectedAudioId },
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
        }
      : {
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
        };

    let stream: MediaStream | null = null;
    let audioWarning = '';
    try {
      stream = await navigator.mediaDevices.getUserMedia({
        video: videoConstraints,
        audio: audioConstraints,
      });
    } catch {
      try {
        stream = await navigator.mediaDevices.getUserMedia({
          video: videoConstraints,
          audio: false,
        });
        audioWarning = 'Microphone unavailable — sending video only.';
      } catch {
        try {
          stream = await navigator.mediaDevices.getUserMedia({
            video: true,
            audio: false,
          });
          audioWarning = 'Using default camera (video only).';
        } catch (err) {
          const msg =
            err instanceof Error
              ? err.message
              : 'Camera or microphone permission was denied.';
          this.showError(`Unable to access camera/mic: ${msg}`);
          return;
        }
      }
    }

    this.stream = stream;
    stream.getVideoTracks().forEach((t) => {
      t.enabled = this.camEnabled;
    });
    stream.getAudioTracks().forEach((t) => {
      t.enabled = this.micEnabled;
    });
    this.videoEl.srcObject = stream;
    await this.videoEl.play().catch(() => {});
    this.rtc.setLocalStream(stream);
    if (audioWarning) {
      this.showError(audioWarning);
    }
    const track = stream.getVideoTracks()[0];
    if (track) {
      const settings = track.getSettings();
      if (settings.deviceId) {
        this.selectedVideoId = settings.deviceId;
      }
      this.statsEl.textContent = `${settings.width ?? '?'}x${settings.height ?? '?'} · ${Math.round(settings.frameRate ?? 30)}fps`;
    }
  }

  private async populateDevices(): Promise<void> {
    try {
      const devices = await navigator.mediaDevices.enumerateDevices();
      const videos = devices.filter((d) => d.kind === 'videoinput');
      const audios = devices.filter((d) => d.kind === 'audioinput');
      this.videoDevices = videos;

      this.videoSelectEl.innerHTML = videos
        .map(
          (d, idx) =>
            `<option value="${this.escapeHtml(d.deviceId)}">${this.escapeHtml(d.label || `Camera ${idx + 1}`)}</option>`,
        )
        .join('');
      if (this.selectedVideoId) this.videoSelectEl.value = this.selectedVideoId;

      this.audioSelectEl.innerHTML = audios
        .map(
          (d, idx) =>
            `<option value="${this.escapeHtml(d.deviceId)}">${this.escapeHtml(d.label || `Microphone ${idx + 1}`)}</option>`,
        )
        .join('');
      if (this.selectedAudioId) this.audioSelectEl.value = this.selectedAudioId;
    } catch {
      // Device enumeration optional
    }
  }

  private startCutoutLoop(): void {
    this.stopCutoutLoop();
    const renderPreview = () => {
      if (!this.cutoutPreviewEnabled) return;
      if (
        this.videoEl.readyState >= 2 &&
        this.videoEl.videoWidth > 0 &&
        this.previewCtx &&
        this.tempCtx
      ) {
        const vw = this.videoEl.videoWidth;
        const vh = this.videoEl.videoHeight;
        if (this.previewCanvas.width !== vw || this.previewCanvas.height !== vh) {
          this.previewCanvas.width = vw;
          this.previewCanvas.height = vh;
        }

        this.segmenter.processVideoFrame(this.videoEl, performance.now());
        const maskSize = this.segmenter.getMaskSize();
        const maskData = this.segmenter.getMaskData();

        if (this.tempCanvas.width !== maskSize.width || this.tempCanvas.height !== maskSize.height) {
          this.tempCanvas.width = maskSize.width;
          this.tempCanvas.height = maskSize.height;
        }

        const imgData = this.tempCtx.createImageData(maskSize.width, maskSize.height);
        for (let i = 0; i < maskData.length; i++) {
          const p = i * 4;
          imgData.data[p] = 255;
          imgData.data[p + 1] = 255;
          imgData.data[p + 2] = 255;
          imgData.data[p + 3] = maskData[i];
        }
        this.tempCtx.putImageData(imgData, 0, 0);

        this.previewCtx.clearRect(0, 0, vw, vh);
        this.previewCtx.save();
        this.previewCtx.drawImage(this.tempCanvas, 0, 0, vw, vh);
        this.previewCtx.globalCompositeOperation = 'source-in';
        this.previewCtx.drawImage(this.videoEl, 0, 0, vw, vh);
        this.previewCtx.restore();
      }
      this.animFrameId = requestAnimationFrame(renderPreview);
    };
    this.animFrameId = requestAnimationFrame(renderPreview);
  }

  private stopCutoutLoop(): void {
    if (this.animFrameId) {
      cancelAnimationFrame(this.animFrameId);
      this.animFrameId = 0;
    }
  }

  private async refreshStats(): Promise<void> {
    const peers = this.rtc.getPeersList();
    const selfId = this.rtc.getSelfId();
    const track = this.stream?.getVideoTracks()[0];
    const settings = track?.getSettings();
    const baseLabel = `${settings?.width ?? '?'}x${settings?.height ?? '?'} · ${Math.round(settings?.frameRate ?? 30)}fps`;

    for (const p of peers) {
      if (p.peerId === selfId) continue;
      const stats = await this.rtc.getPeerStats(p.peerId);
      if (!stats) continue;
      this.peerStates.set(p.peerId, {
        connectionState: stats.connectionState,
        iceConnectionState: stats.iceConnectionState,
      });

      if (stats.bytesSent > 0 || stats.framesEncoded > 0) {
        const rttPart = stats.rttMs !== null ? ` · ${stats.rttMs}ms RTT` : '';
        this.statsEl.textContent = `${settings?.width ?? '?'}x${settings?.height ?? '?'} · ${stats.fps ?? Math.round(settings?.frameRate ?? 30)}fps${rttPart} · Sending`;
        return;
      }
      if (stats.connectionState === 'failed' || stats.iceConnectionState === 'failed') {
        this.statsEl.textContent = `${baseLabel} · Network/NAT blocked`;
        return;
      }
      if (stats.connectionState === 'connecting' || stats.iceConnectionState === 'checking') {
        this.statsEl.textContent = `${baseLabel} · Connecting video...`;
        return;
      }
    }
    this.statsEl.textContent = baseLabel;
  }

  private renderPeers(peers: PeerInfo[], selfId: string): void {
    if (peers.length === 0) {
      this.peersListEl.innerHTML = `<div class="text-slate-500 py-2">Waiting for devices to join...</div>`;
      return;
    }
    this.peersListEl.innerHTML = peers
      .map((peer) => {
        const isSelf = peer.peerId === selfId;
        const roleLabel = peer.role === 'camera' ? 'Camera Device' : 'AR Viewer';
        const linkState = !isSelf ? this.peerStates.get(peer.peerId) : undefined;
        let linkBadge = peer.role === 'camera' ? 'TX' : 'RX';
        let linkClass = 'text-[#38BDF8]';
        if (linkState) {
          if (linkState.connectionState === 'connected' || linkState.iceConnectionState === 'connected' || linkState.iceConnectionState === 'completed') {
            linkBadge = 'Live';
            linkClass = 'text-emerald-400';
          } else if (linkState.connectionState === 'failed' || linkState.iceConnectionState === 'failed') {
            linkBadge = 'Blocked';
            linkClass = 'text-rose-400';
          } else {
            linkBadge = 'Linking';
            linkClass = 'text-amber-300';
          }
        }
        const mediaState =
          peer.role === 'camera'
            ? `${peer.hasVideo ? 'Video On' : 'Video Paused'} · ${peer.hasAudio ? 'Mic On' : 'Mic Muted'}`
            : peer.hasAudio
              ? 'AR Mic On'
              : 'Viewing AR';
        return `
          <div class="flex items-center justify-between gap-3 px-3 py-2.5 rounded-lg bg-[#0B0D12] border border-white/5">
            <div class="min-w-0">
              <div class="text-xs font-medium text-white truncate">${this.escapeHtml(peer.name)}${isSelf ? ' (This device)' : ''}</div>
              <div class="text-[11px] text-slate-400 mt-0.5">${roleLabel} · ${mediaState}</div>
            </div>
            <span class="text-[11px] font-mono-tabular ${linkClass} shrink-0">${linkBadge}</span>
          </div>
        `;
      })
      .join('');
  }

  private updateStatus(status: 'connecting' | 'connected' | 'disconnected'): void {
    if (status === 'connected') {
      this.statusEl.textContent = 'Live';
      this.statusEl.className = 'text-emerald-400 font-medium';
      this.statusPingEl.className =
        'animate-ping absolute inline-flex h-full w-full rounded-full bg-emerald-400 opacity-75';
      this.statusDotEl.className =
        'relative inline-flex rounded-full h-2.5 w-2.5 bg-emerald-400 shadow-[0_0_8px_rgba(52,211,153,0.7)]';
      this.statusIndicatorEl.setAttribute('aria-label', 'Connected');
      this.statusIndicatorEl.title = 'Connected';
    } else if (status === 'connecting') {
      this.statusEl.textContent = 'Connecting';
      this.statusEl.className = 'text-amber-300 font-medium';
      this.statusPingEl.className =
        'animate-ping absolute inline-flex h-full w-full rounded-full bg-amber-400 opacity-75';
      this.statusDotEl.className =
        'relative inline-flex rounded-full h-2.5 w-2.5 bg-amber-400 shadow-[0_0_8px_rgba(251,191,36,0.6)]';
      this.statusIndicatorEl.setAttribute('aria-label', 'Establishing connection');
      this.statusIndicatorEl.title = 'Establishing connection';
    } else {
      this.statusEl.textContent = 'Reconnecting';
      this.statusEl.className = 'text-rose-400 font-medium';
      this.statusPingEl.className =
        'animate-ping absolute inline-flex h-full w-full rounded-full bg-rose-500 opacity-75';
      this.statusDotEl.className =
        'relative inline-flex rounded-full h-2.5 w-2.5 bg-rose-500 shadow-[0_0_8px_rgba(244,63,94,0.7)]';
      this.statusIndicatorEl.setAttribute('aria-label', 'Disconnected, reconnecting');
      this.statusIndicatorEl.title = 'Disconnected / Reconnecting';
    }
  }

  private showError(msg: string): void {
    this.errorBannerEl.textContent = msg;
    this.errorBannerEl.classList.remove('hidden');
  }

  private hideError(): void {
    this.errorBannerEl.classList.add('hidden');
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
    this.stopCutoutLoop();
    if (this.statsTimerId) {
      window.clearInterval(this.statsTimerId);
      this.statsTimerId = 0;
    }
    this.rtc.disconnect();
    this.segmenter.dispose();
    if (this.stream) {
      this.stream.getTracks().forEach((t) => t.stop());
      this.stream = null;
    }
  }
}
