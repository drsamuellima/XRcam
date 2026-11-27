import { FilesetResolver, HandLandmarker, type NormalizedLandmark } from '@mediapipe/tasks-vision';
import * as THREE from 'three';
import type { GestureActionState, HandGestureSnapshot } from '../xr/HandGestureController';

const HAND_MODEL_URL =
  'https://storage.googleapis.com/mediapipe-models/hand_landmarker/hand_landmarker/float16/1/hand_landmarker.task';

const HAND_CONNECTIONS: ReadonlyArray<readonly [number, number]> = [
  [0, 1], [1, 2], [2, 3], [3, 4],
  [0, 5], [5, 6], [6, 7], [7, 8],
  [5, 9], [9, 10], [10, 11], [11, 12],
  [9, 13], [13, 14], [14, 15], [15, 16],
  [13, 17], [17, 18], [18, 19], [19, 20],
  [0, 17],
];

interface WristSample {
  x: number;
  y: number;
  t: number;
}

interface ParsedHand {
  label: 'left' | 'right';
  landmarks: NormalizedLandmark[];
  pinchCenter: { x: number; y: number };
  pinching: boolean;
  openPalm: boolean;
  thumbsUp: boolean;
  gestureName: string;
}

export interface CameraHandTrackerCallbacks {
  getCurrentHeight: () => number;
  onPinchResizeStart?: () => void;
  onPinchResize: (heightMeters: number) => void;
  onPinchResizeEnd?: () => void;
  onSwipeDismiss: (direction: -1 | 1, hand: 'left' | 'right') => void;
  onThumbsUp?: () => void;
}

const MIN_INTERVAL_MS = 45; // ~22fps hand landmark detection for smooth mobile performance
const SWIPE_WINDOW_MS = 460;
const SWIPE_MIN_DELTA_X = 0.24;
const SWIPE_MIN_SPEED = 0.65;
const SWIPE_COOLDOWN_MS = 1400;
const THUMBS_UP_HOLD_MS = 420;
const THUMBS_UP_COOLDOWN_MS = 1800;

/**
 * MediaPipe HandLandmarker-powered hand tracker for phone and desktop cameras.
 * Runs directly on the active camera <video> element and draws a subtle HUD
 * skeleton overlay while driving pinch-to-resize, swipe-to-dismiss, and thumbs-up.
 */
export class CameraHandTracker {
  private callbacks: CameraHandTrackerCallbacks;
  private landmarker: HandLandmarker | null = null;
  private initPromise: Promise<boolean> | null = null;
  private state: 'idle' | 'loading' | 'ready' | 'error' = 'idle';

  private videoEl: HTMLVideoElement | null = null;
  private mirrored = false;
  private enabled = true;
  private overlayCanvas: HTMLCanvasElement;
  private overlayCtx: CanvasRenderingContext2D | null;

  private lastRunMs = 0;
  private lastVideoTime = -1;

  // Resize gesture state (supports both 2-hand pinch spread & 1-hand pinch vertical drag)
  private twoHandPinchActive = false;
  private initialPinchSpan = 0;
  private oneHandPinchActive: 'left' | 'right' | null = null;
  private oneHandPinchStartY = 0;
  private initialCallerHeight = 1.72;

  private wristHistory: Record<'left' | 'right', WristSample[]> = {
    left: [],
    right: [],
  };
  private lastSwipeAt = 0;
  private thumbsUpSince: number | null = null;
  private lastThumbsUpAt = 0;

  private activeAction: GestureActionState = 'idle';
  private statusLabel = 'Hands: Loading tracker...';
  private feedbackUntil = 0;
  private lastSnapshot: HandGestureSnapshot = {
    handsTracked: 0,
    leftGesture: 'ready',
    rightGesture: 'ready',
    activeAction: 'idle',
    label: 'Hands: Loading tracker...',
  };

  constructor(callbacks: CameraHandTrackerCallbacks) {
    this.callbacks = callbacks;

    this.overlayCanvas = document.createElement('canvas');
    this.overlayCanvas.id = 'camera-hand-overlay';
    this.overlayCanvas.style.position = 'fixed';
    this.overlayCanvas.style.inset = '0';
    this.overlayCanvas.style.width = '100%';
    this.overlayCanvas.style.height = '100%';
    this.overlayCanvas.style.pointerEvents = 'none';
    this.overlayCanvas.style.zIndex = '5';
    document.body.appendChild(this.overlayCanvas);
    this.overlayCtx = this.overlayCanvas.getContext('2d');
  }

  async init(): Promise<boolean> {
    if (this.state === 'ready') return true;
    if (this.initPromise) return this.initPromise;

    this.state = 'loading';
    this.statusLabel = 'Hands: Initializing MediaPipe...';
    this.initPromise = (async () => {
      const loadWithWasmBase = async (wasmBase: string): Promise<HandLandmarker> => {
        const vision = await FilesetResolver.forVisionTasks(wasmBase);
        try {
          return await HandLandmarker.createFromOptions(vision, {
            baseOptions: {
              modelAssetPath: HAND_MODEL_URL,
              delegate: 'GPU',
            },
            runningMode: 'VIDEO',
            numHands: 2,
            minHandDetectionConfidence: 0.52,
            minHandPresenceConfidence: 0.5,
            minTrackingConfidence: 0.5,
          });
        } catch {
          return await HandLandmarker.createFromOptions(vision, {
            baseOptions: {
              modelAssetPath: HAND_MODEL_URL,
              delegate: 'CPU',
            },
            runningMode: 'VIDEO',
            numHands: 2,
            minHandDetectionConfidence: 0.52,
            minHandPresenceConfidence: 0.5,
            minTrackingConfidence: 0.5,
          });
        }
      };

      try {
        try {
          this.landmarker = await loadWithWasmBase('/mediapipe-wasm');
        } catch {
          this.landmarker = await loadWithWasmBase(
            'https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.34/wasm',
          );
        }
        this.state = 'ready';
        this.statusLabel = 'Hands: Show hand to camera (pinch / swipe)';
        return true;
      } catch (err) {
        console.warn('CameraHandTracker initialization failed:', err);
        this.state = 'error';
        this.statusLabel = 'Hands: Use 2-finger touch pinch / swipe';
        return false;
      }
    })();

    return this.initPromise;
  }

  setVideoElement(video: HTMLVideoElement | null): void {
    this.videoEl = video;
    this.lastVideoTime = -1;
    if (!video) {
      this.clearOverlay();
    }
  }

  setMirrored(mirrored: boolean): void {
    this.mirrored = mirrored;
  }

  setEnabled(enabled: boolean): void {
    this.enabled = enabled;
    if (!enabled) {
      this.clearOverlay();
    }
  }

  isReady(): boolean {
    return this.state === 'ready';
  }

  getState(): HandGestureSnapshot {
    return this.lastSnapshot;
  }

  update(nowMs: number = performance.now()): void {
    if (!this.enabled || this.state !== 'ready' || !this.landmarker || !this.videoEl) {
      return;
    }
    const video = this.videoEl;
    if (video.readyState < 2 || video.videoWidth === 0 || video.videoHeight === 0) {
      return;
    }
    if (video.currentTime === this.lastVideoTime) {
      return;
    }
    if (nowMs - this.lastRunMs < MIN_INTERVAL_MS) {
      return;
    }

    this.lastVideoTime = video.currentTime;
    this.lastRunMs = nowMs;

    let result;
    try {
      result = this.landmarker.detectForVideo(video, nowMs);
    } catch {
      return;
    }

    const parsedHands: ParsedHand[] = [];
    const count = result.landmarks?.length ?? 0;

    for (let i = 0; i < count; i++) {
      const landmarks = result.landmarks[i];
      if (!landmarks || landmarks.length < 21) continue;
      const handednessRaw = result.handednesses?.[i]?.[0]?.categoryName?.toLowerCase();
      const label: 'left' | 'right' = handednessRaw === 'left' ? 'left' : 'right';
      parsedHands.push(this.classifyHand(label, landmarks));
    }

    this.drawOverlay(parsedHands, video.videoWidth, video.videoHeight);
    this.processGestures(parsedHands, nowMs);
  }

  private dist2D(a: NormalizedLandmark, b: NormalizedLandmark): number {
    return Math.hypot(a.x - b.x, a.y - b.y);
  }

  private classifyHand(label: 'left' | 'right', lm: NormalizedLandmark[]): ParsedHand {
    const wrist = lm[0];
    const thumbCmc = lm[1];
    const thumbMcp = lm[2];
    const thumbIp = lm[3];
    const thumbTip = lm[4];
    const indexMcp = lm[5];
    const indexPip = lm[6];
    const indexTip = lm[8];
    const middleMcp = lm[9];
    const middlePip = lm[10];
    const middleTip = lm[12];
    const ringPip = lm[14];
    const ringTip = lm[16];
    const pinkyPip = lm[18];
    const pinkyTip = lm[20];

    const palmScale = Math.max(0.05, this.dist2D(wrist, middleMcp));
    const pinchDist = this.dist2D(thumbTip, indexTip) / palmScale;
    const pinching = pinchDist < 0.44;

    const indexExt = this.dist2D(wrist, indexTip) > this.dist2D(wrist, indexPip) * 1.12;
    const middleExt = this.dist2D(wrist, middleTip) > this.dist2D(wrist, middlePip) * 1.12;
    const ringExt = this.dist2D(wrist, ringTip) > this.dist2D(wrist, ringPip) * 1.1;
    const pinkyExt = this.dist2D(wrist, pinkyTip) > this.dist2D(wrist, pinkyPip) * 1.1;

    const openPalm = !pinching && indexExt && middleExt && ringExt && pinkyExt;

    const thumbUpVertical =
      thumbTip.y < thumbIp.y - 0.025 &&
      thumbTip.y < thumbMcp.y - 0.04 &&
      thumbTip.y < indexMcp.y - 0.03 &&
      this.dist2D(thumbTip, thumbCmc) > palmScale * 0.72;
    const fingersCurled = !indexExt && !middleExt && !ringExt && !pinkyExt;
    const thumbsUp = !pinching && thumbUpVertical && fingersCurled;

    const pinchX = (thumbTip.x + indexTip.x) * 0.5;
    const pinchY = (thumbTip.y + indexTip.y) * 0.5;

    let gestureName = 'ready';
    if (pinching) gestureName = 'pinch';
    else if (thumbsUp) gestureName = 'thumbs-up';
    else if (openPalm) gestureName = 'open-palm';
    else if (fingersCurled) gestureName = 'fist';

    return {
      label,
      landmarks: lm,
      pinchCenter: { x: this.mirrored ? 1 - pinchX : pinchX, y: pinchY },
      pinching,
      openPalm,
      thumbsUp,
      gestureName,
    };
  }

  private processGestures(hands: ParsedHand[], now: number): void {
    const pinchingHands = hands.filter((h) => h.pinching);

    if (pinchingHands.length >= 2) {
      // 2-hand pinch spread resize
      this.oneHandPinchActive = null;
      const a = pinchingHands[0].pinchCenter;
      const b = pinchingHands[1].pinchCenter;
      const span = Math.max(0.06, Math.hypot(a.x - b.x, a.y - b.y));

      if (!this.twoHandPinchActive) {
        this.twoHandPinchActive = true;
        this.initialPinchSpan = span;
        this.initialCallerHeight = this.callbacks.getCurrentHeight();
        this.callbacks.onPinchResizeStart?.();
      } else {
        const nextHeight = THREE.MathUtils.clamp(
          this.initialCallerHeight * (span / this.initialPinchSpan),
          1.05,
          2.25,
        );
        this.callbacks.onPinchResize(nextHeight);
        this.activeAction = 'pinch-resize';
        this.statusLabel = `Pinch Resize · ${nextHeight.toFixed(2)}m`;
        this.feedbackUntil = now + 450;
      }
      this.wristHistory.left.length = 0;
      this.wristHistory.right.length = 0;
    } else if (pinchingHands.length === 1) {
      // 1-hand pinch & lift/lower resize (works while holding phone in the other hand!)
      if (this.twoHandPinchActive) {
        this.twoHandPinchActive = false;
        this.callbacks.onPinchResizeEnd?.();
      }
      const hand = pinchingHands[0];
      if (this.oneHandPinchActive !== hand.label) {
        this.oneHandPinchActive = hand.label;
        this.oneHandPinchStartY = hand.pinchCenter.y;
        this.initialCallerHeight = this.callbacks.getCurrentHeight();
        this.callbacks.onPinchResizeStart?.();
      } else {
        // Moving pinched fingers UP (smaller normalized y) increases height
        const dy = this.oneHandPinchStartY - hand.pinchCenter.y;
        const nextHeight = THREE.MathUtils.clamp(
          this.initialCallerHeight + dy * 1.9,
          1.05,
          2.25,
        );
        this.callbacks.onPinchResize(nextHeight);
        this.activeAction = 'pinch-resize';
        this.statusLabel = `Pinch Resize · ${nextHeight.toFixed(2)}m`;
        this.feedbackUntil = now + 450;
      }
      this.wristHistory.left.length = 0;
      this.wristHistory.right.length = 0;
    } else {
      if (this.twoHandPinchActive || this.oneHandPinchActive !== null) {
        this.twoHandPinchActive = false;
        this.oneHandPinchActive = null;
        this.callbacks.onPinchResizeEnd?.();
      }

      // Check open-palm swipe-to-dismiss per hand
      const seenLabels = new Set<'left' | 'right'>();
      for (const h of hands) {
        seenLabels.add(h.label);
        if (h.openPalm) {
          this.evaluateSwipe(h, now);
        } else {
          this.wristHistory[h.label].length = 0;
        }
      }
      if (!seenLabels.has('left')) this.wristHistory.left.length = 0;
      if (!seenLabels.has('right')) this.wristHistory.right.length = 0;

      // Check thumbs-up confirmation / recenter
      const hasThumb = hands.some((h) => h.thumbsUp);
      if (hasThumb) {
        if (this.thumbsUpSince === null) {
          this.thumbsUpSince = now;
        } else if (
          now - this.thumbsUpSince >= THUMBS_UP_HOLD_MS &&
          now - this.lastThumbsUpAt >= THUMBS_UP_COOLDOWN_MS
        ) {
          this.lastThumbsUpAt = now;
          this.thumbsUpSince = null;
          this.activeAction = 'thumbs-up';
          this.statusLabel = 'Thumbs Up · Confirmed';
          this.feedbackUntil = now + 1400;
          this.callbacks.onThumbsUp?.();
        }
      } else {
        this.thumbsUpSince = null;
      }
    }

    if (now > this.feedbackUntil && !this.twoHandPinchActive && !this.oneHandPinchActive) {
      this.activeAction = 'idle';
      if (hands.length === 0) {
        this.statusLabel = 'Hands: Show hand to pinch-resize or swipe';
      } else {
        const desc = hands
          .map((h) => `${h.label === 'left' ? 'L' : 'R'}:${h.gestureName}`)
          .join(' · ');
        this.statusLabel = `Tracked (${hands.length}) · ${desc}`;
      }
    }

    const leftHand = hands.find((h) => h.label === 'left');
    const rightHand = hands.find((h) => h.label === 'right');
    this.lastSnapshot = {
      handsTracked: hands.length,
      leftGesture: leftHand?.gestureName ?? 'ready',
      rightGesture: rightHand?.gestureName ?? 'ready',
      activeAction: this.activeAction,
      label: this.statusLabel,
    };
  }

  private evaluateSwipe(hand: ParsedHand, now: number): void {
    const wrist = hand.landmarks[0];
    const x = this.mirrored ? 1 - wrist.x : wrist.x;
    const y = wrist.y;
    const history = this.wristHistory[hand.label];
    history.push({ x, y, t: now });

    while (history.length > 0 && now - history[0].t > SWIPE_WINDOW_MS) {
      history.shift();
    }
    if (history.length < 4 || now - this.lastSwipeAt < SWIPE_COOLDOWN_MS) {
      return;
    }

    const oldest = history[0];
    const newest = history[history.length - 1];
    const dtSec = (newest.t - oldest.t) / 1000;
    if (dtSec < 0.08) return;

    const dx = newest.x - oldest.x;
    const dy = newest.y - oldest.y;
    const absDx = Math.abs(dx);
    const speed = absDx / dtSec;

    if (absDx >= SWIPE_MIN_DELTA_X && speed >= SWIPE_MIN_SPEED && absDx > Math.abs(dy) * 1.45) {
      const dir: -1 | 1 = dx >= 0 ? 1 : -1;
      this.lastSwipeAt = now;
      history.length = 0;
      this.activeAction = 'swipe-dismiss';
      this.statusLabel = dir > 0 ? 'Swipe Right · Dismissing call' : 'Swipe Left · Dismissing call';
      this.feedbackUntil = now + 1800;
      this.callbacks.onSwipeDismiss(dir, hand.label);
    }
  }

  private clearOverlay(): void {
    if (!this.overlayCtx) return;
    this.overlayCtx.clearRect(0, 0, this.overlayCanvas.width, this.overlayCanvas.height);
  }

  private drawOverlay(hands: ParsedHand[], videoWidth: number, videoHeight: number): void {
    const ctx = this.overlayCtx;
    if (!ctx) return;

    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const targetW = Math.max(1, Math.round(window.innerWidth * dpr));
    const targetH = Math.max(1, Math.round(window.innerHeight * dpr));
    if (this.overlayCanvas.width !== targetW || this.overlayCanvas.height !== targetH) {
      this.overlayCanvas.width = targetW;
      this.overlayCanvas.height = targetH;
    }

    ctx.clearRect(0, 0, targetW, targetH);
    if (hands.length === 0) return;

    // Match CSS object-fit: cover mapping from normalized video coords to screen coords
    const videoAspect = videoWidth / Math.max(1, videoHeight);
    const viewAspect = targetW / Math.max(1, targetH);
    let drawW = targetW;
    let drawH = targetH;
    let offsetX = 0;
    let offsetY = 0;
    if (videoAspect > viewAspect) {
      drawH = targetH;
      drawW = targetH * videoAspect;
      offsetX = (targetW - drawW) * 0.5;
    } else {
      drawW = targetW;
      drawH = targetW / videoAspect;
      offsetY = (targetH - drawH) * 0.5;
    }

    const toScreen = (lm: NormalizedLandmark) => {
      const nx = this.mirrored ? 1 - lm.x : lm.x;
      return {
        x: offsetX + nx * drawW,
        y: offsetY + lm.y * drawH,
      };
    };

    ctx.save();
    for (const hand of hands) {
      const strokeColor = hand.pinching
        ? 'rgba(56, 189, 248, 0.95)'
        : hand.thumbsUp
          ? 'rgba(52, 211, 153, 0.92)'
          : 'rgba(125, 211, 252, 0.65)';

      ctx.strokeStyle = strokeColor;
      ctx.lineWidth = 2.2 * dpr;
      ctx.lineCap = 'round';
      for (const [aIdx, bIdx] of HAND_CONNECTIONS) {
        const pA = toScreen(hand.landmarks[aIdx]);
        const pB = toScreen(hand.landmarks[bIdx]);
        ctx.beginPath();
        ctx.moveTo(pA.x, pA.y);
        ctx.lineTo(pB.x, pB.y);
        ctx.stroke();
      }

      for (let i = 0; i < hand.landmarks.length; i++) {
        const pt = toScreen(hand.landmarks[i]);
        const isTip = i === 4 || i === 8 || i === 12 || i === 16 || i === 20;
        ctx.fillStyle = isTip ? '#38BDF8' : 'rgba(244, 246, 250, 0.85)';
        ctx.beginPath();
        ctx.arc(pt.x, pt.y, (isTip ? 4.2 : 2.6) * dpr, 0, Math.PI * 2);
        ctx.fill();
      }

      if (hand.pinching) {
        const thumb = toScreen(hand.landmarks[4]);
        const index = toScreen(hand.landmarks[8]);
        const cx = (thumb.x + index.x) * 0.5;
        const cy = (thumb.y + index.y) * 0.5;
        ctx.strokeStyle = '#38BDF8';
        ctx.lineWidth = 2.5 * dpr;
        ctx.beginPath();
        ctx.arc(cx, cy, 16 * dpr, 0, Math.PI * 2);
        ctx.stroke();
      }
    }
    ctx.restore();
  }

  dispose(): void {
    this.videoEl = null;
    this.overlayCanvas.remove();
    if (this.landmarker) {
      this.landmarker.close();
      this.landmarker = null;
    }
    this.state = 'idle';
    this.initPromise = null;
  }
}
