import QRCode from 'qrcode';
import type { PeerInfo } from '../types/signaling';
import { WebRTCManager } from '../rtc/WebRTCManager';
import { PersonSegmenter } from '../vision/PersonSegmenter';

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
  private selectedVideoId = '';
  private selectedAudioId = '';
  private animFrameId = 0;
  private statsTimerId = 0;

  private peersListEl!: HTMLElement;
  private statusEl!: HTMLElement;
  private statsEl!: HTMLElement;
  private qrImgEl!: HTMLImageElement;
  private copyBtnEl!: HTMLButtonElement;
  private cutoutBtnEl!: HTMLButtonElement;
  private mirrorBtnEl!: HTMLButtonElement;
  private micBtnEl!: HTMLButtonElement;
  private camBtnEl!: HTMLButtonElement;
  private videoSelectEl!: HTMLSelectElement;
  private audioSelectEl!: HTMLSelectElement;
  private resSelectEl!: HTMLSelectElement;
  private errorBannerEl!: HTMLElement;

  constructor(container: HTMLElement, config: CameraBeaconConfig) {
    this.container = container;
    this.config = config;
    this.segmenter = new PersonSegmenter();

    this.tempCanvas = document.createElement('canvas');
    this.tempCtx = this.tempCanvas.getContext('2d');

    this.rtc = new WebRTCManager({
      onConnectionStatus: (status) => this.updateStatus(status),
      onPeersChanged: (peers, selfId) => this.renderPeers(peers, selfId),
      onError: (msg) => this.showError(msg),
    });

    this.renderShell();
    void this.boot();
  }

  private renderShell(): void {
    const viewerUrl = `${window.location.origin}/?room=${encodeURIComponent(this.config.roomId)}&role=viewer`;

    this.container.innerHTML = `
      <div class="min-h-screen bg-[#0B0D12] text-[#F4F6FA] flex flex-col">
        <header class="flex items-center justify-between gap-8 px-6 py-4 border-b border-white/10">
          <div class="flex items-center gap-3 shrink-0">
            <span class="text-lg font-semibold tracking-tight text-white whitespace-nowrap">PresenceCall XR</span>
          </div>
          <div class="flex items-center gap-4 text-xs text-slate-400">
            <span>Camera Beacon</span>
            <span aria-hidden="true">·</span>
            <span class="font-mono-tabular text-slate-200">Room ${this.escapeHtml(this.config.roomId)}</span>
            <span aria-hidden="true">·</span>
            <span id="beacon-conn-status" class="text-slate-300">Connecting</span>
          </div>
          <button
            id="beacon-leave-btn"
            class="px-4 py-2 text-xs font-medium text-slate-200 bg-white/5 hover:bg-white/10 border border-white/10 rounded-lg transition-colors whitespace-nowrap shrink-0"
          >
            Leave Room
          </button>
        </header>

        <main class="flex-1 max-w-[1320px] w-full mx-auto px-6 py-6 grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
          <section class="lg:col-span-8 flex flex-col gap-4">
            <div class="relative w-full aspect-video rounded-xl overflow-hidden bg-[#131722] border border-white/10">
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

              <div class="absolute top-3 left-3 flex items-center gap-2 px-3 py-1.5 rounded-lg bg-black/70 border border-white/10 text-xs text-slate-200">
                <span>${this.escapeHtml(this.config.name)}</span>
                <span aria-hidden="true">·</span>
                <span id="beacon-stats" class="font-mono-tabular text-slate-400">Initializing camera</span>
              </div>
            </div>

            <div id="beacon-error" class="hidden px-4 py-3 rounded-lg bg-red-500/10 border border-red-500/30 text-sm text-red-200"></div>

            <div class="p-4 rounded-xl bg-[#131722] border border-white/10 flex flex-wrap items-center justify-between gap-3">
              <div class="flex flex-wrap items-center gap-2">
                <button id="beacon-cam-btn" class="px-4 py-2 text-xs font-medium rounded-lg bg-white/10 hover:bg-white/15 text-white transition-colors whitespace-nowrap">
                  Pause Video
                </button>
                <button id="beacon-mic-btn" class="px-4 py-2 text-xs font-medium rounded-lg bg-white/10 hover:bg-white/15 text-white transition-colors whitespace-nowrap">
                  Mute Mic
                </button>
                <button id="beacon-mirror-btn" class="px-4 py-2 text-xs font-medium rounded-lg bg-white/5 hover:bg-white/10 border border-white/10 text-slate-200 transition-colors whitespace-nowrap">
                  Mirror: Off
                </button>
                <button id="beacon-cutout-btn" class="px-4 py-2 text-xs font-medium rounded-lg bg-white/5 hover:bg-white/10 border border-white/10 text-slate-200 transition-colors whitespace-nowrap">
                  Preview Body Cutout: Off
                </button>
              </div>

              <div class="flex flex-wrap items-center gap-2">
                <select id="beacon-res-select" aria-label="Video quality" class="px-3 py-2 text-xs rounded-lg bg-[#0B0D12] border border-white/10 text-slate-200">
                  <option value="720p">720p · 30fps</option>
                  <option value="1080p">1080p · 30fps</option>
                  <option value="480p60">480p · 60fps</option>
                </select>
                <select id="beacon-video-select" aria-label="Camera device" class="px-3 py-2 text-xs rounded-lg bg-[#0B0D12] border border-white/10 text-slate-200 max-w-[180px] truncate"></select>
                <select id="beacon-audio-select" aria-label="Microphone device" class="px-3 py-2 text-xs rounded-lg bg-[#0B0D12] border border-white/10 text-slate-200 max-w-[180px] truncate"></select>
              </div>
            </div>

            <div class="px-4 py-3 rounded-xl bg-[#131722] border border-white/10 text-xs text-slate-400 leading-relaxed">
              Position this camera 2–3 meters back so your full body or torso fits cleanly inside the frame against a steady background. Remote audio is muted on this Camera Beacon to prevent echo while you listen on your phone or headset AR Viewer.
            </div>
          </section>

          <aside class="lg:col-span-4 flex flex-col gap-5">
            <div class="p-5 rounded-xl bg-[#131722] border border-white/10 flex flex-col gap-4">
              <div>
                <h2 class="text-sm font-semibold text-white">Pair Your AR Viewer</h2>
                <p class="mt-1 text-xs text-slate-400 leading-relaxed">
                  Scan this QR code or open the link on your phone or XR headset to view your partner in AR without turning on your phone's selfie camera.
                </p>
              </div>

              <div class="flex items-center gap-4">
                <div class="w-28 h-28 rounded-lg bg-white p-1.5 shrink-0 flex items-center justify-center">
                  <img id="beacon-qr-img" alt="QR code to open AR Viewer" class="w-full h-full object-contain" />
                </div>
                <div class="flex-1 min-w-0 flex flex-col gap-2">
                  <div class="text-xs text-slate-400">Room Code</div>
                  <div class="text-2xl font-semibold font-mono-tabular tracking-wider text-white">${this.escapeHtml(this.config.roomId)}</div>
                  <button
                    id="beacon-copy-btn"
                    class="w-full px-3 py-2 text-xs font-semibold rounded-lg bg-[#38BDF8] hover:bg-[#7DD3FC] text-[#07111A] transition-colors whitespace-nowrap"
                  >
                    Copy AR Viewer Link
                  </button>
                </div>
              </div>

              <div class="text-[11px] font-mono-tabular text-slate-400 break-all bg-[#0B0D12] px-3 py-2 rounded-lg border border-white/5">
                ${this.escapeHtml(viewerUrl)}
              </div>
            </div>

            <div class="p-5 rounded-xl bg-[#131722] border border-white/10 flex flex-col gap-3">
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
    this.statsEl = this.container.querySelector('#beacon-stats') as HTMLElement;
    this.qrImgEl = this.container.querySelector('#beacon-qr-img') as HTMLImageElement;
    this.copyBtnEl = this.container.querySelector('#beacon-copy-btn') as HTMLButtonElement;
    this.cutoutBtnEl = this.container.querySelector('#beacon-cutout-btn') as HTMLButtonElement;
    this.mirrorBtnEl = this.container.querySelector('#beacon-mirror-btn') as HTMLButtonElement;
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

    this.copyBtnEl.onclick = async () => {
      try {
        await navigator.clipboard.writeText(viewerUrl);
        this.copyBtnEl.textContent = 'Copied Link';
        window.setTimeout(() => {
          this.copyBtnEl.textContent = 'Copy AR Viewer Link';
        }, 1800);
      } catch {
        this.copyBtnEl.textContent = 'Copy Failed';
      }
    };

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
        this.cutoutBtnEl.textContent = 'Preview Body Cutout: On';
        this.previewCanvas.classList.remove('hidden');
        this.startCutoutLoop();
      } else {
        this.cutoutBtnEl.textContent = 'Preview Body Cutout: Off';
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

    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: videoConstraints,
        audio: audioConstraints,
      });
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
      const track = stream.getVideoTracks()[0];
      if (track) {
        const settings = track.getSettings();
        this.statsEl.textContent = `${settings.width ?? '?'}x${settings.height ?? '?'} · ${Math.round(settings.frameRate ?? 30)}fps`;
      }
    } catch (err) {
      const msg =
        err instanceof Error
          ? err.message
          : 'Camera or microphone permission was denied.';
      this.showError(`Unable to access camera/mic: ${msg}`);
    }
  }

  private async populateDevices(): Promise<void> {
    try {
      const devices = await navigator.mediaDevices.enumerateDevices();
      const videos = devices.filter((d) => d.kind === 'videoinput');
      const audios = devices.filter((d) => d.kind === 'audioinput');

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
    for (const p of peers) {
      if (p.peerId === selfId) continue;
      const stats = await this.rtc.getPeerStats(p.peerId);
      if (stats && stats.rttMs !== null) {
        const track = this.stream?.getVideoTracks()[0];
        const settings = track?.getSettings();
        this.statsEl.textContent = `${settings?.width ?? '?'}x${settings?.height ?? '?'} · ${stats.fps ?? Math.round(settings?.frameRate ?? 30)}fps · ${stats.rttMs}ms RTT`;
        return;
      }
    }
  }

  private renderPeers(peers: PeerInfo[], selfId: string): void {
    if (peers.length === 0) {
      this.peersListEl.innerHTML = `<div class="text-slate-500 py-2">Waiting for devices to join...</div>`;
      return;
    }
    this.peersListEl.innerHTML = peers
      .map((peer) => {
        const isSelf = peer.peerId === selfId;
        const roleLabel = peer.role === 'camera' ? 'Camera Beacon' : 'AR Viewer';
        const mediaState =
          peer.role === 'camera'
            ? `${peer.hasVideo ? 'Video On' : 'Video Paused'} · ${peer.hasAudio ? 'Mic On' : 'Mic Muted'}`
            : peer.hasAudio
              ? 'Headset Mic On'
              : 'Viewer Only';
        return `
          <div class="flex items-center justify-between gap-3 px-3 py-2.5 rounded-lg bg-[#0B0D12] border border-white/5">
            <div class="min-w-0">
              <div class="text-xs font-medium text-white truncate">${this.escapeHtml(peer.name)}${isSelf ? ' (This device)' : ''}</div>
              <div class="text-[11px] text-slate-400 mt-0.5">${roleLabel} · ${mediaState}</div>
            </div>
            <span class="text-[11px] font-mono-tabular text-[#38BDF8] shrink-0">${peer.role === 'camera' ? 'TX' : 'RX'}</span>
          </div>
        `;
      })
      .join('');
  }

  private updateStatus(status: 'connecting' | 'connected' | 'disconnected'): void {
    if (status === 'connected') {
      this.statusEl.textContent = 'Live';
      this.statusEl.className = 'text-[#38BDF8] font-medium';
    } else if (status === 'connecting') {
      this.statusEl.textContent = 'Connecting';
      this.statusEl.className = 'text-amber-300';
    } else {
      this.statusEl.textContent = 'Reconnecting';
      this.statusEl.className = 'text-amber-400';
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
