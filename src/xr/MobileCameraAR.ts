import * as THREE from 'three';
import * as xb from 'xrblocks';
import type { HoloPersonScript } from './HoloPersonScript';

interface DeviceOrientationPermissionStatic {
  requestPermission?: () => Promise<'granted' | 'denied'>;
}

export interface MobileCameraARConfig {
  holoPerson: HoloPersonScript;
  onStatus?: (text: string) => void;
  onStarted?: () => void;
  onError?: (message: string) => void;
}

const _zee = new THREE.Vector3(0, 0, 1);
const _euler = new THREE.Euler();
const _q0 = new THREE.Quaternion();
const _q1 = new THREE.Quaternion(-Math.sqrt(0.5), 0, 0, Math.sqrt(0.5)); // -PI/2 around X
const _yawOffsetQuat = new THREE.Quaternion();
const _camForward = new THREE.Vector3();
const _camRight = new THREE.Vector3();
const _up = new THREE.Vector3(0, 1, 0);

/**
 * Fallback Phone AR passthrough mode for iOS Safari/Chrome (which lack WebXR)
 * and Android devices/webviews where WebXR immersive-ar is unavailable.
 * Renders the live rear camera behind XR Blocks' transparent WebGL canvas and
 * drives camera orientation via DeviceOrientation + 1-finger floor drag.
 */
export class MobileCameraARScript extends xb.Script {
  private holoPerson: HoloPersonScript;
  private onStatus?: (text: string) => void;
  private onStarted?: () => void;
  private onError?: (message: string) => void;

  private active = false;
  private videoEl: HTMLVideoElement | null = null;
  private stream: MediaStream | null = null;
  private previousBodyBg = '';
  private previousBodyBgImage = '';

  private hasOrientation = false;
  private initialAlphaOffset: number | null = null;
  private alpha = 0;
  private beta = Math.PI / 2;
  private gamma = 0;
  private screenAngleRad = 0;
  private fallbackYaw = 0;
  private fallbackPitch = -0.05;

  private oneFingerDrag: {
    x: number;
    y: number;
    startPosX: number;
    startPosZ: number;
    startYaw: number;
    startPitch: number;
  } | null = null;

  private onDeviceOrientationBound = (event: DeviceOrientationEvent) =>
    this.handleDeviceOrientation(event);
  private onScreenOrientationBound = () => this.updateScreenOrientation();
  private onTouchStartBound = (event: TouchEvent) => this.handleTouchStart(event);
  private onTouchMoveBound = (event: TouchEvent) => this.handleTouchMove(event);
  private onTouchEndBound = (event: TouchEvent) => this.handleTouchEnd(event);

  constructor(config: MobileCameraARConfig) {
    super();
    this.name = 'MobileCameraAR';
    this.holoPerson = config.holoPerson;
    this.onStatus = config.onStatus;
    this.onStarted = config.onStarted;
    this.onError = config.onError;
  }

  isActive(): boolean {
    return this.active;
  }

  /**
   * Requests iOS motion sensor permission synchronously inside a user tap
   * before awaiting camera startup.
   */
  requestMotionPermissionOnGesture(): Promise<'granted' | 'denied' | 'unsupported'> {
    const devOrient = window.DeviceOrientationEvent as unknown as
      | DeviceOrientationPermissionStatic
      | undefined;
    if (devOrient && typeof devOrient.requestPermission === 'function') {
      return devOrient
        .requestPermission()
        .then((res) => (res === 'granted' ? 'granted' : 'denied'))
        .catch(() => 'denied');
    }
    return Promise.resolve('unsupported');
  }

  async start(motionPermissionPromise?: Promise<'granted' | 'denied' | 'unsupported'>): Promise<boolean> {
    if (this.active) return true;

    if (!navigator.mediaDevices?.getUserMedia) {
      this.onError?.('Rear camera access requires HTTPS in this browser.');
      return false;
    }

    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: {
          facingMode: { ideal: 'environment' },
          width: { ideal: 1280 },
          height: { ideal: 720 },
        },
        audio: false,
      });

      this.stream = stream;
      const video = document.createElement('video');
      video.autoplay = true;
      video.playsInline = true;
      video.muted = true;
      video.setAttribute('playsinline', '');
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
      document.body.prepend(video);
      this.videoEl = video;

      await video.play().catch(() => undefined);

      // Make body transparent and ensure WebGL canvas sits transparently on top of rear camera video
      this.previousBodyBg = document.body.style.backgroundColor;
      this.previousBodyBgImage = document.body.style.backgroundImage;
      document.body.style.backgroundColor = 'transparent';
      document.body.style.backgroundImage = 'none';

      const canvas = xb.core?.renderer?.domElement;
      const container = canvas?.parentElement;
      if (container && container !== document.body) {
        container.style.position = 'fixed';
        container.style.inset = '0';
        container.style.zIndex = '1';
        container.style.pointerEvents = 'auto';
      } else if (canvas) {
        canvas.style.position = 'fixed';
        canvas.style.inset = '0';
        canvas.style.zIndex = '1';
      }
      if (xb.core?.scene) {
        xb.core.scene.background = null;
      }
      if (xb.core?.renderer && 'setClearColor' in xb.core.renderer) {
        xb.core.renderer.setClearColor(0x000000, 0);
      }
      if (xb.core?.camera) {
        xb.core.camera.position.set(0, 1.55, 0);
        xb.core.camera.rotation.set(0, 0, 0);
      }

      // Wire rear camera feed into AmbientLightAnalyzer for real-time room light matching
      this.holoPerson.setRoomCameraElement(video);
      this.holoPerson.position.set(0, 0, -2.1);

      this.active = true;
      this.hasOrientation = false;
      this.initialAlphaOffset = null;
      this.updateScreenOrientation();

      // Await motion permission if requested from tap gesture
      if (motionPermissionPromise) {
        await motionPermissionPromise;
      }

      window.addEventListener('deviceorientation', this.onDeviceOrientationBound);
      window.addEventListener('orientationchange', this.onScreenOrientationBound);
      window.screen?.orientation?.addEventListener?.('change', this.onScreenOrientationBound);
      document.addEventListener('touchstart', this.onTouchStartBound, { passive: true });
      document.addEventListener('touchmove', this.onTouchMoveBound, { passive: true });
      document.addEventListener('touchend', this.onTouchEndBound, { passive: true });
      document.addEventListener('touchcancel', this.onTouchEndBound, { passive: true });

      this.onStatus?.('Phone Camera AR active');
      this.onStarted?.();
      return true;
    } catch (error) {
      this.stop();
      const msg =
        error instanceof Error
          ? error.name === 'NotAllowedError'
            ? 'Camera permission denied. Allow camera access in browser settings.'
            : error.message
          : 'Could not start rear camera.';
      this.onError?.(msg);
      return false;
    }
  }

  stop(): void {
    if (!this.active && !this.stream && !this.videoEl) return;
    this.active = false;

    window.removeEventListener('deviceorientation', this.onDeviceOrientationBound);
    window.removeEventListener('orientationchange', this.onScreenOrientationBound);
    window.screen?.orientation?.removeEventListener?.('change', this.onScreenOrientationBound);
    document.removeEventListener('touchstart', this.onTouchStartBound);
    document.removeEventListener('touchmove', this.onTouchMoveBound);
    document.removeEventListener('touchend', this.onTouchEndBound);
    document.removeEventListener('touchcancel', this.onTouchEndBound);

    this.holoPerson.setRoomCameraElement(null);

    if (this.stream) {
      this.stream.getTracks().forEach((track) => track.stop());
      this.stream = null;
    }
    if (this.videoEl) {
      this.videoEl.srcObject = null;
      this.videoEl.remove();
      this.videoEl = null;
    }

    document.body.style.backgroundColor = this.previousBodyBg;
    document.body.style.backgroundImage = this.previousBodyBgImage;
  }

  private updateScreenOrientation(): void {
    const angle =
      window.screen?.orientation?.angle ??
      (typeof window.orientation === 'number' ? window.orientation : 0);
    this.screenAngleRad = THREE.MathUtils.degToRad(angle);
  }

  private handleDeviceOrientation(event: DeviceOrientationEvent): void {
    if (event.alpha === null || event.beta === null || event.gamma === null) {
      return;
    }
    const alphaRad = THREE.MathUtils.degToRad(event.alpha);
    if (this.initialAlphaOffset === null) {
      // Zero initial yaw so the caller appears straight ahead regardless of compass heading
      this.initialAlphaOffset = alphaRad;
    }
    this.alpha = alphaRad - this.initialAlphaOffset;
    this.beta = THREE.MathUtils.degToRad(event.beta);
    this.gamma = THREE.MathUtils.degToRad(event.gamma);
    this.hasOrientation = true;
  }

  private isHudElement(target: EventTarget | null): boolean {
    if (!(target instanceof Element)) return false;
    return Boolean(
      target.closest(
        '#ar-top-pill, #ar-tune-sheet, #ar-thumb-bar, #ar-dismiss-banner, #XRButtonWrapper, button, input, select, a, label',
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
      startPosX: this.holoPerson.position.x,
      startPosZ: this.holoPerson.position.z,
      startYaw: this.fallbackYaw,
      startPitch: this.fallbackPitch,
    };
  }

  private handleTouchMove(event: TouchEvent): void {
    if (!this.active || !this.oneFingerDrag || event.touches.length !== 1) return;
    const touch = event.touches[0];
    const dx = touch.clientX - this.oneFingerDrag.x;
    const dy = touch.clientY - this.oneFingerDrag.y;

    // Move the caller smoothly along the floor plane relative to camera orientation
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

      const nextX =
        this.oneFingerDrag.startPosX +
        _camRight.x * dx * widthFactor +
        _camForward.x * -dy * depthFactor;
      const nextZ =
        this.oneFingerDrag.startPosZ +
        _camRight.z * dx * widthFactor +
        _camForward.z * -dy * depthFactor;

      const clampedDist = Math.hypot(nextX, nextZ);
      if (clampedDist > 0.7 && clampedDist < 7.0) {
        this.holoPerson.position.x = nextX;
        this.holoPerson.position.z = nextZ;
      } else if (clampedDist <= 0.7) {
        const scale = 0.7 / Math.max(clampedDist, 0.001);
        this.holoPerson.position.x = nextX * scale;
        this.holoPerson.position.z = nextZ * scale;
      }
    }
  }

  private handleTouchEnd(event: TouchEvent): void {
    if (event.touches.length !== 1) {
      this.oneFingerDrag = null;
    }
  }

  update(): void {
    if (!this.active || !xb.core?.camera) return;
    if (xb.core.renderer?.xr?.isPresenting || xb.core.simulatorRunning) return;

    const camera = xb.core.camera;
    camera.position.set(0, 1.55, 0);

    if (this.hasOrientation) {
      // Standard Three.js DeviceOrientation Z-X'-Y'' intrinsic mapping
      _euler.set(this.beta, this.alpha, -this.gamma, 'YXZ');
      camera.quaternion.setFromEuler(_euler);
      camera.quaternion.multiply(_q1);
      camera.quaternion.multiply(_q0.setFromAxisAngle(_zee, -this.screenAngleRad));
    } else {
      _yawOffsetQuat.setFromEuler(_euler.set(this.fallbackPitch, this.fallbackYaw, 0, 'YXZ'));
      camera.quaternion.copy(_yawOffsetQuat);
    }
  }

  dispose(): void {
    this.stop();
    super.dispose();
  }
}
