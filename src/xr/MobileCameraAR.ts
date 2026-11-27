import * as THREE from 'three';
import * as xb from 'xrblocks';

interface DevicePermissionStatic {
  requestPermission?: () => Promise<'granted' | 'denied'>;
}

export function requestMobileMotionPermission(): Promise<'granted' | 'denied' | 'unsupported'> {
  if (typeof window === 'undefined') {
    return Promise.resolve('unsupported');
  }
  const devOrient = window.DeviceOrientationEvent as unknown as DevicePermissionStatic | undefined;
  const devMotion = window.DeviceMotionEvent as unknown as DevicePermissionStatic | undefined;
  const tasks: Promise<'granted' | 'denied' | 'unsupported'>[] = [];

  if (devOrient && typeof devOrient.requestPermission === 'function') {
    tasks.push(
      devOrient
        .requestPermission()
        .then((res) => (res === 'granted' ? 'granted' : 'denied'))
        .catch(() => 'denied'),
    );
  }
  if (devMotion && typeof devMotion.requestPermission === 'function') {
    tasks.push(
      devMotion
        .requestPermission()
        .then((res) => (res === 'granted' ? 'granted' : 'denied'))
        .catch(() => 'denied'),
    );
  }
  if (tasks.length === 0) {
    return Promise.resolve('unsupported');
  }
  return Promise.all(tasks).then((results) =>
    results.includes('granted') ? 'granted' : 'denied',
  );
}

export interface MobileCameraARConfig {
  onStatus?: (text: string) => void;
  onStarted?: (video: HTMLVideoElement, stream: MediaStream, facingMode: 'environment' | 'user') => void;
  onCameraSwitched?: (video: HTMLVideoElement, stream: MediaStream, facingMode: 'environment' | 'user') => void;
  onError?: (message: string) => void;
  onMoveTarget?: (dxWorld: number, dzWorld: number) => void;
}

const _zee = new THREE.Vector3(0, 0, 1);
const _euler = new THREE.Euler();
const _q0 = new THREE.Quaternion();
const _q1 = new THREE.Quaternion(-Math.sqrt(0.5), 0, 0, Math.sqrt(0.5)); // -PI/2 around X
const _yawOffsetQuat = new THREE.Quaternion();
const _camForward = new THREE.Vector3();
const _camRight = new THREE.Vector3();
const _up = new THREE.Vector3(0, 1, 0);

const FLOW_W = 32;
const FLOW_H = 24;

/**
 * Live Camera Passthrough AR engine for phones and desktop/laptop cameras.
 * Replaces XR Blocks' fake 3D Simulator room with real camera passthrough,
 * multi-sensor orientation (DeviceOrientation + DeviceMotion + camera optical flow),
 * and 1-finger touch drag repositioning.
 */
export class MobileCameraARScript extends xb.Script {
  private config: MobileCameraARConfig;

  private active = false;
  private facingMode: 'environment' | 'user' = 'environment';
  private videoEl: HTMLVideoElement | null = null;
  private stream: MediaStream | null = null;
  private previousBodyBg = '';
  private previousBodyBgImage = '';
  private previousHtmlBg = '';
  private bodyBgCaptured = false;

  // Sensor fusion state
  private hasOrientation = false;
  private orientationSource: 'absolute' | 'relative' | null = null;
  private initialAlphaOffset: number | null = null;
  private alpha = 0;
  private beta = Math.PI / 2;
  private gamma = 0;
  private screenAngleRad = 0;

  private hasGyroMotion = false;
  private lastMotionTime = 0;
  private fallbackYaw = 0;
  private fallbackPitch = -0.04;
  private lateralParallaxX = 0;

  // Optical flow frame-delta fallback when gyro sensors are unavailable or phone translates sideways
  private flowCanvas: HTMLCanvasElement;
  private flowCtx: CanvasRenderingContext2D | null;
  private prevLuma: Float32Array | null = null;
  private lastFlowTime = 0;

  private oneFingerDrag: {
    x: number;
    y: number;
    lastX: number;
    lastY: number;
  } | null = null;

  private onDeviceOrientationAbsBound = (event: DeviceOrientationEvent) =>
    this.handleDeviceOrientation(event, 'absolute');
  private onDeviceOrientationRelBound = (event: DeviceOrientationEvent) =>
    this.handleDeviceOrientation(event, 'relative');
  private onDeviceMotionBound = (event: DeviceMotionEvent) =>
    this.handleDeviceMotion(event);
  private onScreenOrientationBound = () => this.updateScreenOrientation();
  private onTouchStartBound = (event: TouchEvent) => this.handleTouchStart(event);
  private onTouchMoveBound = (event: TouchEvent) => this.handleTouchMove(event);
  private onTouchEndBound = (event: TouchEvent) => this.handleTouchEnd(event);

  constructor(config: MobileCameraARConfig) {
    super();
    this.name = 'MobileCameraAR';
    this.config = config;
    this.flowCanvas = document.createElement('canvas');
    this.flowCanvas.width = FLOW_W;
    this.flowCanvas.height = FLOW_H;
    this.flowCtx = this.flowCanvas.getContext('2d', { willReadFrequently: true });
  }

  isActive(): boolean {
    return this.active;
  }

  getVideoElement(): HTMLVideoElement | null {
    return this.videoEl;
  }

  getStream(): MediaStream | null {
    return this.stream;
  }

  getFacingMode(): 'environment' | 'user' {
    return this.facingMode;
  }

  /**
   * Requests iOS orientation + motion sensor permissions synchronously inside a user tap.
   */
  requestMotionPermissionOnGesture(): Promise<'granted' | 'denied' | 'unsupported'> {
    return requestMobileMotionPermission();
  }

  async start(
    facingMode: 'environment' | 'user' = 'environment',
    motionPermissionPromise?: Promise<'granted' | 'denied' | 'unsupported'>,
  ): Promise<boolean> {
    this.facingMode = facingMode;
    if (this.active && this.videoEl && this.stream) {
      return this.switchCamera(facingMode);
    }

    if (!navigator.mediaDevices?.getUserMedia) {
      this.config.onError?.('Camera access requires HTTPS or localhost in this browser.');
      return false;
    }

    try {
      const stream = await this.openCameraStream(facingMode);
      this.stream = stream;

      const video = document.createElement('video');
      video.autoplay = true;
      video.playsInline = true;
      video.muted = true;
      video.setAttribute('autoplay', '');
      video.setAttribute('playsinline', '');
      video.setAttribute('webkit-playsinline', '');
      video.setAttribute('muted', '');
      video.srcObject = stream;
      video.style.position = 'fixed';
      video.style.inset = '0';
      video.style.width = '100%';
      video.style.height = '100%';
      video.style.objectFit = 'cover';
      video.style.zIndex = '0';
      video.style.pointerEvents = 'none';
      video.style.backgroundColor = '#000';
      video.style.transform = facingMode === 'user' ? 'scaleX(-1)' : '';
      document.body.prepend(video);
      this.videoEl = video;

      await video.play().catch(() => undefined);

      // Make html, body & WebGL renderer completely transparent over the live camera feed
      if (!this.bodyBgCaptured) {
        this.previousHtmlBg = document.documentElement.style.backgroundColor;
        this.previousBodyBg = document.body.style.backgroundColor;
        this.previousBodyBgImage = document.body.style.backgroundImage;
        this.bodyBgCaptured = true;
      }
      document.documentElement.style.backgroundColor = 'transparent';
      document.body.style.backgroundColor = 'transparent';
      document.body.style.backgroundImage = 'none';

      this.configureTransparentCanvas();

      if (xb.core?.camera) {
        xb.core.camera.position.set(0, 1.55, 0);
        xb.core.camera.rotation.set(0, 0, 0);
      }

      this.active = true;
      this.resetTrackingOrigin();
      this.updateScreenOrientation();

      if (motionPermissionPromise) {
        await motionPermissionPromise;
      }

      window.addEventListener('deviceorientationabsolute', this.onDeviceOrientationAbsBound as EventListener);
      window.addEventListener('deviceorientation', this.onDeviceOrientationRelBound);
      window.addEventListener('devicemotion', this.onDeviceMotionBound);
      window.addEventListener('orientationchange', this.onScreenOrientationBound);
      window.screen?.orientation?.addEventListener?.('change', this.onScreenOrientationBound);
      document.addEventListener('touchstart', this.onTouchStartBound, { passive: true });
      document.addEventListener('touchmove', this.onTouchMoveBound, { passive: true });
      document.addEventListener('touchend', this.onTouchEndBound, { passive: true });
      document.addEventListener('touchcancel', this.onTouchEndBound, { passive: true });

      this.config.onStatus?.(facingMode === 'user' ? 'Self Camera AR' : 'Live Camera AR');
      this.config.onStarted?.(video, stream, facingMode);
      return true;
    } catch (error) {
      this.stop();
      const msg =
        error instanceof Error
          ? error.name === 'NotAllowedError'
            ? 'Camera permission denied. Allow camera access and tap Retry Camera.'
            : error.message
          : 'Could not start camera.';
      this.config.onError?.(msg);
      return false;
    }
  }

  async switchCamera(nextFacing: 'environment' | 'user'): Promise<boolean> {
    if (!this.active || !this.videoEl) {
      return this.start(nextFacing);
    }
    this.facingMode = nextFacing;
    try {
      const nextStream = await this.openCameraStream(nextFacing);
      if (this.stream) {
        this.stream.getTracks().forEach((t) => t.stop());
      }
      this.stream = nextStream;
      this.videoEl.srcObject = nextStream;
      this.videoEl.style.transform = nextFacing === 'user' ? 'scaleX(-1)' : '';
      await this.videoEl.play().catch(() => undefined);
      this.prevLuma = null;
      this.config.onStatus?.(nextFacing === 'user' ? 'Self Camera AR' : 'Live Camera AR');
      this.config.onCameraSwitched?.(this.videoEl, nextStream, nextFacing);
      return true;
    } catch (error) {
      const msg = error instanceof Error ? error.message : 'Could not switch camera.';
      this.config.onError?.(msg);
      return false;
    }
  }

  private async openCameraStream(facing: 'environment' | 'user'): Promise<MediaStream> {
    try {
      return await navigator.mediaDevices.getUserMedia({
        video: {
          facingMode: { ideal: facing },
          width: { ideal: 1280 },
          height: { ideal: 720 },
          frameRate: { ideal: 30 },
        },
        audio: false,
      });
    } catch {
      try {
        return await navigator.mediaDevices.getUserMedia({
          video: { facingMode: facing },
          audio: false,
        });
      } catch {
        // Fallback to any available camera (e.g. desktop webcam or strict mobile constraint)
        return await navigator.mediaDevices.getUserMedia({
          video: true,
          audio: false,
        });
      }
    }
  }

  private configureTransparentCanvas(): void {
    const canvas = xb.core?.renderer?.domElement;
    const container = canvas?.parentElement;
    if (container && container !== document.body) {
      container.style.position = 'fixed';
      container.style.inset = '0';
      container.style.zIndex = '1';
      container.style.background = 'transparent';
      container.style.pointerEvents = 'auto';
    } else if (canvas) {
      canvas.style.position = 'fixed';
      canvas.style.inset = '0';
      canvas.style.zIndex = '1';
      canvas.style.background = 'transparent';
    }
    if (xb.core?.scene) {
      xb.core.scene.background = null;
    }
    if (xb.core?.renderer && 'setClearColor' in xb.core.renderer) {
      xb.core.renderer.setClearColor(0x000000, 0);
    }
  }

  resetTrackingOrigin(): void {
    this.hasOrientation = false;
    this.orientationSource = null;
    this.initialAlphaOffset = null;
    this.hasGyroMotion = false;
    this.fallbackYaw = 0;
    this.fallbackPitch = -0.04;
    this.lateralParallaxX = 0;
    this.prevLuma = null;
  }

  stop(): void {
    if (!this.active && !this.stream && !this.videoEl) return;
    this.active = false;

    window.removeEventListener('deviceorientationabsolute', this.onDeviceOrientationAbsBound as EventListener);
    window.removeEventListener('deviceorientation', this.onDeviceOrientationRelBound);
    window.removeEventListener('devicemotion', this.onDeviceMotionBound);
    window.removeEventListener('orientationchange', this.onScreenOrientationBound);
    window.screen?.orientation?.removeEventListener?.('change', this.onScreenOrientationBound);
    document.removeEventListener('touchstart', this.onTouchStartBound);
    document.removeEventListener('touchmove', this.onTouchMoveBound);
    document.removeEventListener('touchend', this.onTouchEndBound);
    document.removeEventListener('touchcancel', this.onTouchEndBound);

    if (this.stream) {
      this.stream.getTracks().forEach((track) => track.stop());
      this.stream = null;
    }
    if (this.videoEl) {
      this.videoEl.srcObject = null;
      this.videoEl.remove();
      this.videoEl = null;
    }
    this.prevLuma = null;

    if (this.bodyBgCaptured) {
      document.documentElement.style.backgroundColor = this.previousHtmlBg;
      document.body.style.backgroundColor = this.previousBodyBg;
      document.body.style.backgroundImage = this.previousBodyBgImage;
      this.bodyBgCaptured = false;
    }
  }

  private updateScreenOrientation(): void {
    const angle =
      window.screen?.orientation?.angle ??
      (typeof window.orientation === 'number' ? window.orientation : 0);
    this.screenAngleRad = THREE.MathUtils.degToRad(angle);
  }

  private handleDeviceOrientation(
    event: DeviceOrientationEvent,
    source: 'absolute' | 'relative',
  ): void {
    if (event.alpha === null || event.beta === null || event.gamma === null) {
      return;
    }
    // Reject browser dummy (0, 0, 0) orientation events when sensors are absent/blocked
    if (event.alpha === 0 && event.beta === 0 && event.gamma === 0) {
      return;
    }
    // Lock onto whichever orientation stream reports valid data first so alpha never alternates
    if (this.orientationSource === null) {
      this.orientationSource = source;
    } else if (this.orientationSource !== source) {
      return;
    }
    const alphaRad = THREE.MathUtils.degToRad(event.alpha);
    if (this.initialAlphaOffset === null) {
      this.initialAlphaOffset = alphaRad;
    }
    this.alpha = alphaRad - this.initialAlphaOffset;
    this.beta = THREE.MathUtils.degToRad(event.beta);
    this.gamma = THREE.MathUtils.degToRad(event.gamma);
    this.hasOrientation = true;
  }

  private handleDeviceMotion(event: DeviceMotionEvent): void {
    const rate = event.rotationRate;
    if (!rate) return;
    const alphaRate = rate.alpha ?? 0;
    const betaRate = rate.beta ?? 0;
    const gammaRate = rate.gamma ?? 0;
    if (alphaRate === 0 && betaRate === 0 && gammaRate === 0) return;

    const now = performance.now();
    if (this.lastMotionTime === 0) {
      this.lastMotionTime = now;
      return;
    }
    const dt = Math.min(0.1, (now - this.lastMotionTime) / 1000);
    this.lastMotionTime = now;
    this.hasGyroMotion = true;

    if (!this.hasOrientation) {
      // Integrate rotation rate when absolute DeviceOrientation is unavailable
      this.fallbackYaw += THREE.MathUtils.degToRad(alphaRate) * dt;
      this.fallbackPitch = THREE.MathUtils.clamp(
        this.fallbackPitch + THREE.MathUtils.degToRad(betaRate) * dt,
        -0.85,
        0.85,
      );
    }
  }

  private isHudElement(target: EventTarget | null): boolean {
    if (!(target instanceof Element)) return false;
    return Boolean(
      target.closest(
        '#ar-top-pill, #ar-tune-sheet, #ar-friends-sheet, #ar-thumb-bar, #ar-dismiss-banner, #ar-caller-bar, #XRButtonWrapper, button, input, select, a, label',
      ),
    );
  }

  private handleTouchStart(event: TouchEvent): void {
    if (!this.active || event.touches.length !== 1 || this.isHudElement(event.target)) {
      this.oneFingerDrag = null;
      return;
    }
    const touch = event.touches[0];
    this.oneFingerDrag = {
      x: touch.clientX,
      y: touch.clientY,
      lastX: touch.clientX,
      lastY: touch.clientY,
    };
  }

  private handleTouchMove(event: TouchEvent): void {
    if (!this.active || !this.oneFingerDrag || event.touches.length !== 1) return;
    const touch = event.touches[0];
    const stepX = touch.clientX - this.oneFingerDrag.lastX;
    const stepY = touch.clientY - this.oneFingerDrag.lastY;
    this.oneFingerDrag.lastX = touch.clientX;
    this.oneFingerDrag.lastY = touch.clientY;

    const camera = xb.core?.camera;
    if (camera) {
      camera.getWorldDirection(_camForward);
      _camForward.y = 0;
      if (_camForward.lengthSq() < 1e-4) {
        _camForward.set(0, 0, -1);
      } else {
        _camForward.normalize();
      }
      _camRight.crossVectors(_camForward, _up).normalize();

      const widthFactor = 2.6 / Math.max(window.innerWidth, 320);
      const depthFactor = 3.2 / Math.max(window.innerHeight, 480);

      const moveWorldX = _camRight.x * stepX * widthFactor + _camForward.x * -stepY * depthFactor;
      const moveWorldZ = _camRight.z * stepX * widthFactor + _camForward.z * -stepY * depthFactor;
      this.config.onMoveTarget?.(moveWorldX, moveWorldZ);
    }
  }

  private handleTouchEnd(event: TouchEvent): void {
    if (event.touches.length !== 1) {
      this.oneFingerDrag = null;
    }
  }

  /**
   * Lightweight 32x24 frame shift estimator so panning/sliding the phone sideways
   * produces natural AR parallax & camera yaw even on devices with restricted sensors.
   */
  private updateOpticalFlow(now: number): void {
    if (!this.videoEl || !this.flowCtx) return;
    if (this.videoEl.readyState < 2 || this.videoEl.videoWidth === 0) return;
    if (now - this.lastFlowTime < 55) return;
    this.lastFlowTime = now;

    this.flowCtx.drawImage(this.videoEl, 0, 0, FLOW_W, FLOW_H);
    const data = this.flowCtx.getImageData(0, 0, FLOW_W, FLOW_H).data;
    const curr = new Float32Array(FLOW_W * FLOW_H);
    for (let i = 0; i < curr.length; i++) {
      const p = i * 4;
      curr[i] = 0.299 * data[p] + 0.587 * data[p + 1] + 0.114 * data[p + 2];
    }

    if (!this.prevLuma) {
      this.prevLuma = curr;
      return;
    }

    // Search horizontal pixel shift (-3..+3) in center band for fast global pan estimation
    let bestShift = 0;
    let bestErr = Infinity;
    for (let shift = -3; shift <= 3; shift++) {
      let err = 0;
      let count = 0;
      for (let y = 5; y < FLOW_H - 5; y += 2) {
        for (let x = 4; x < FLOW_W - 4; x += 2) {
          const prevVal = this.prevLuma[y * FLOW_W + x];
          const currVal = curr[y * FLOW_W + (x + shift)];
          err += Math.abs(currVal - prevVal);
          count++;
        }
      }
      const meanErr = err / Math.max(1, count);
      if (meanErr < bestErr) {
        bestErr = meanErr;
        bestShift = shift;
      }
    }

    // Only apply optical shift when image features correlate strongly
    const zeroShiftErr = (() => {
      let err = 0;
      let count = 0;
      for (let y = 5; y < FLOW_H - 5; y += 2) {
        for (let x = 4; x < FLOW_W - 4; x += 2) {
          err += Math.abs(curr[y * FLOW_W + x] - this.prevLuma![y * FLOW_W + x]);
          count++;
        }
      }
      return err / Math.max(1, count);
    })();

    this.prevLuma = curr;

    if (bestShift !== 0 && bestErr < zeroShiftErr * 0.84) {
      const sign = this.facingMode === 'user' ? -1 : 1;
      // Moving scene right -> camera moved left / rotated left
      const deltaNorm = bestShift * sign;
      this.lateralParallaxX = THREE.MathUtils.clamp(
        this.lateralParallaxX - deltaNorm * 0.028,
        -0.45,
        0.45,
      );
      if (!this.hasOrientation && !this.hasGyroMotion) {
        this.fallbackYaw += deltaNorm * 0.036;
      }
    } else {
      // Gently decay synthetic parallax back toward center when still
      this.lateralParallaxX *= 0.96;
    }
  }

  update(): void {
    if (!this.active || !xb.core?.camera) return;
    if (xb.core.renderer?.xr?.isPresenting) return;

    this.configureTransparentCanvas();
    this.updateOpticalFlow(performance.now());

    const camera = xb.core.camera;

    if (this.hasOrientation) {
      _euler.set(this.beta, this.alpha, -this.gamma, 'YXZ');
      camera.quaternion.setFromEuler(_euler);
      camera.quaternion.multiply(_q1);
      camera.quaternion.multiply(_q0.setFromAxisAngle(_zee, -this.screenAngleRad));
    } else {
      _yawOffsetQuat.setFromEuler(_euler.set(this.fallbackPitch, this.fallbackYaw, 0, 'YXZ'));
      camera.quaternion.copy(_yawOffsetQuat);
    }

    // Apply subtle horizontal lateral parallax along camera's right vector when phone moves sideways
    _camRight.set(1, 0, 0).applyQuaternion(camera.quaternion);
    _camRight.y = 0;
    if (_camRight.lengthSq() > 1e-4) _camRight.normalize();
    camera.position.set(
      _camRight.x * this.lateralParallaxX,
      1.55,
      _camRight.z * this.lateralParallaxX,
    );
  }

  dispose(): void {
    this.stop();
    super.dispose();
  }
}
