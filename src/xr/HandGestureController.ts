import * as THREE from 'three';
import * as xb from 'xrblocks';

export type GestureActionState =
  | 'idle'
  | 'pinch-resize'
  | 'swipe-dismiss'
  | 'thumbs-up';

export interface HandGestureSnapshot {
  handsTracked: number;
  leftGesture: string;
  rightGesture: string;
  activeAction: GestureActionState;
  label: string;
}

export interface HandGestureCallbacks {
  getCurrentHeight: () => number;
  isManipulatingCaller: () => boolean;
  onPinchResizeStart?: () => void;
  onPinchResize: (heightMeters: number) => void;
  onPinchResizeEnd?: () => void;
  onSwipeDismiss: (direction: -1 | 1, hand: 'left' | 'right') => void;
  onThumbsUp?: () => void;
}

interface WristSample {
  x: number;
  y: number;
  z: number;
  t: number;
}

const PINCH_DIST_THRESHOLD = 0.036;
const SWIPE_WINDOW_MS = 420;
const SWIPE_MIN_DISTANCE = 0.22;
const SWIPE_MIN_SPEED = 0.68;
const SWIPE_COOLDOWN_MS = 1400;
const THUMBS_UP_HOLD_MS = 450;
const THUMBS_UP_COOLDOWN_MS = 1800;

export class HandGestureController extends xb.Script {
  private callbacks: HandGestureCallbacks;
  private gestureRecognition: xb.GestureRecognition | null = null;

  private activeGestures: Record<'left' | 'right', Map<string, number>> = {
    left: new Map(),
    right: new Map(),
  };

  private bimanualPinchActive = false;
  private initialPinchSpan = 0;
  private initialCallerHeight = 1.72;

  private wristHistory: Record<'left' | 'right', WristSample[]> = {
    left: [],
    right: [],
  };
  private lastSwipeAt = 0;

  private thumbsUpSince: number | null = null;
  private lastThumbsUpAt = 0;
  private lastFeedbackUntil = 0;
  private activeAction: GestureActionState = 'idle';
  private statusLabel = 'Hands: Pinch to resize · Swipe to dismiss';

  private leftPinchPos = new THREE.Vector3();
  private rightPinchPos = new THREE.Vector3();
  private wristWorldPos = new THREE.Vector3();
  private camRight = new THREE.Vector3();
  private camQuat = new THREE.Quaternion();

  // Subtle spatial tether rendered between two pinching hands while resizing
  private tetherGroup: THREE.Group;
  private tetherLine: THREE.Line;
  private tetherStartOrb: THREE.Mesh;
  private tetherEndOrb: THREE.Mesh;
  private tetherPositions = new Float32Array(6);

  private onGestureStartOrUpdate = (event: {
    detail: xb.GestureEventDetail;
  }) => {
    const { hand, name, confidence = 0 } = event.detail;
    this.activeGestures[hand].set(name, confidence);
  };

  private onGestureEnd = (event: { detail: xb.GestureEventDetail }) => {
    const { hand, name } = event.detail;
    this.activeGestures[hand].delete(name);
  };

  constructor(callbacks: HandGestureCallbacks) {
    super();
    this.name = 'HandGestureController';
    this.callbacks = callbacks;

    this.tetherGroup = new THREE.Group();
    this.tetherGroup.visible = false;
    this.tetherGroup.xb = { pointerEvents: 'none' };

    const lineGeo = new THREE.BufferGeometry();
    lineGeo.setAttribute('position', new THREE.BufferAttribute(this.tetherPositions, 3));
    const lineMat = new THREE.LineBasicMaterial({
      color: 0x38bdf8,
      transparent: true,
      opacity: 0.85,
    });
    this.tetherLine = new THREE.Line(lineGeo, lineMat);

    const orbGeo = new THREE.SphereGeometry(0.016, 16, 16);
    const orbMat = new THREE.MeshBasicMaterial({
      color: 0x7dd3fc,
      transparent: true,
      opacity: 0.9,
    });
    this.tetherStartOrb = new THREE.Mesh(orbGeo, orbMat);
    this.tetherEndOrb = new THREE.Mesh(orbGeo, orbMat);

    this.tetherGroup.add(this.tetherLine, this.tetherStartOrb, this.tetherEndOrb);
  }

  init(): void {
    this.add(this.tetherGroup);
    this.gestureRecognition = xb.core?.gestureRecognition ?? null;
    if (this.gestureRecognition) {
      this.gestureRecognition.addEventListener(
        'gesturestart',
        this.onGestureStartOrUpdate as unknown as THREE.EventListener<
          THREE.Event,
          'gesturestart',
          xb.GestureRecognition
        >,
      );
      this.gestureRecognition.addEventListener(
        'gestureupdate',
        this.onGestureStartOrUpdate as unknown as THREE.EventListener<
          THREE.Event,
          'gestureupdate',
          xb.GestureRecognition
        >,
      );
      this.gestureRecognition.addEventListener(
        'gestureend',
        this.onGestureEnd as unknown as THREE.EventListener<
          THREE.Event,
          'gestureend',
          xb.GestureRecognition
        >,
      );
    }
  }

  private getPinchPoint(
    handedness: xb.Handedness,
    out: THREE.Vector3,
  ): { tracked: boolean; pinching: boolean } {
    const hands = xb.core?.user?.hands;
    if (!hands) return { tracked: false, pinching: false };

    const handLabel: 'left' | 'right' =
      handedness === xb.Handedness.LEFT ? 'left' : 'right';
    const indexTip = hands.getIndexTip(handedness);
    const thumbTip = hands.getThumbTip(handedness);

    if (!indexTip || !thumbTip || !indexTip.visible || !thumbTip.visible) {
      return { tracked: false, pinching: false };
    }

    const indexPos = indexTip.getWorldPosition(out);
    const thumbPos = thumbTip.getWorldPosition(this.wristWorldPos);
    const dist = indexPos.distanceTo(thumbPos);
    out.lerp(thumbPos, 0.5);

    const gesturePinchConf = this.activeGestures[handLabel].get('pinch') ?? 0;
    const pinching = gesturePinchConf >= 0.55 || dist <= PINCH_DIST_THRESHOLD;
    return { tracked: true, pinching };
  }

  private isHandOpenForSwipe(handLabel: 'left' | 'right'): boolean {
    const gestures = this.activeGestures[handLabel];
    const pinchConf = gestures.get('pinch') ?? 0;
    const fistConf = gestures.get('fist') ?? 0;
    if (pinchConf >= 0.45 || fistConf >= 0.55) return false;

    const openConf = Math.max(
      gestures.get('open-palm') ?? 0,
      gestures.get('spread') ?? 0,
    );
    if (openConf >= 0.42) return true;

    // Fallback when heuristic gesture hasn't emitted yet: fingers reasonably unpinched
    const handedness =
      handLabel === 'left' ? xb.Handedness.LEFT : xb.Handedness.RIGHT;
    const hands = xb.core?.user?.hands;
    const indexTip = hands?.getIndexTip(handedness);
    const thumbTip = hands?.getThumbTip(handedness);
    if (!indexTip || !thumbTip || !indexTip.visible || !thumbTip.visible) {
      return false;
    }
    const dist = indexTip
      .getWorldPosition(this.wristWorldPos)
      .distanceTo(thumbTip.getWorldPosition(this.camRight));
    return dist > 0.052;
  }

  private evaluateSwipe(
    handLabel: 'left' | 'right',
    now: number,
  ): void {
    const hands = xb.core?.user?.hands;
    const handedness =
      handLabel === 'left' ? xb.Handedness.LEFT : xb.Handedness.RIGHT;
    const wrist = hands?.getWrist(handedness);
    const history = this.wristHistory[handLabel];

    if (!wrist || !wrist.visible) {
      history.length = 0;
      return;
    }

    if (
      this.bimanualPinchActive ||
      this.callbacks.isManipulatingCaller() ||
      !this.isHandOpenForSwipe(handLabel)
    ) {
      history.length = 0;
      return;
    }

    wrist.getWorldPosition(this.wristWorldPos);
    history.push({
      x: this.wristWorldPos.x,
      y: this.wristWorldPos.y,
      z: this.wristWorldPos.z,
      t: now,
    });

    while (history.length > 0 && now - history[0].t > SWIPE_WINDOW_MS) {
      history.shift();
    }

    if (history.length < 4 || now - this.lastSwipeAt < SWIPE_COOLDOWN_MS) {
      return;
    }

    const camera = xb.core?.camera;
    if (!camera) return;
    camera.getWorldQuaternion(this.camQuat);
    this.camRight.set(1, 0, 0).applyQuaternion(this.camQuat);
    this.camRight.y = 0;
    if (this.camRight.lengthSq() < 1e-4) {
      this.camRight.set(1, 0, 0);
    } else {
      this.camRight.normalize();
    }

    // Check against earliest and recent samples inside the window for crisp peak swipe
    const oldest = history[0];
    const newest = history[history.length - 1];
    const dtSec = (newest.t - oldest.t) / 1000;
    if (dtSec < 0.08) return;

    const dxWorld = newest.x - oldest.x;
    const dyWorld = newest.y - oldest.y;
    const dzWorld = newest.z - oldest.z;

    const lateral = dxWorld * this.camRight.x + dzWorld * this.camRight.z;
    const absLateral = Math.abs(lateral);
    const totalHorizSq = dxWorld * dxWorld + dzWorld * dzWorld;
    const forward = Math.sqrt(Math.max(0, totalHorizSq - lateral * lateral));
    const speed = absLateral / dtSec;

    if (
      absLateral >= SWIPE_MIN_DISTANCE &&
      speed >= SWIPE_MIN_SPEED &&
      absLateral > Math.abs(dyWorld) * 1.45 &&
      absLateral > forward * 1.2
    ) {
      const dir: -1 | 1 = lateral >= 0 ? 1 : -1;
      this.lastSwipeAt = now;
      history.length = 0;
      this.activeAction = 'swipe-dismiss';
      this.statusLabel =
        dir > 0 ? 'Swipe Right · Dismissing call' : 'Swipe Left · Dismissing call';
      this.lastFeedbackUntil = now + 1800;
      this.callbacks.onSwipeDismiss(dir, handLabel);
    }
  }

  private evaluateThumbsUp(now: number): void {
    const leftThumb = this.activeGestures.left.get('thumbs-up') ?? 0;
    const rightThumb = this.activeGestures.right.get('thumbs-up') ?? 0;
    const active = leftThumb >= 0.72 || rightThumb >= 0.72;

    if (!active || this.bimanualPinchActive) {
      this.thumbsUpSince = null;
      return;
    }

    if (this.thumbsUpSince === null) {
      this.thumbsUpSince = now;
      return;
    }

    if (
      now - this.thumbsUpSince >= THUMBS_UP_HOLD_MS &&
      now - this.lastThumbsUpAt >= THUMBS_UP_COOLDOWN_MS
    ) {
      this.lastThumbsUpAt = now;
      this.thumbsUpSince = null;
      this.activeAction = 'thumbs-up';
      this.statusLabel = 'Thumbs Up · Confirmed';
      this.lastFeedbackUntil = now + 1400;
      this.callbacks.onThumbsUp?.();
    }
  }

  update(): void {
    const now = performance.now();
    const left = this.getPinchPoint(xb.Handedness.LEFT, this.leftPinchPos);
    const right = this.getPinchPoint(xb.Handedness.RIGHT, this.rightPinchPos);

    const trackedCount = (left.tracked ? 1 : 0) + (right.tracked ? 1 : 0);

    // 1. Two-Hand Pinch-to-Resize
    if (left.tracked && right.tracked && left.pinching && right.pinching) {
      const span = Math.max(0.05, this.leftPinchPos.distanceTo(this.rightPinchPos));

      if (!this.bimanualPinchActive) {
        this.bimanualPinchActive = true;
        this.initialPinchSpan = span;
        this.initialCallerHeight = this.callbacks.getCurrentHeight();
        this.callbacks.onPinchResizeStart?.();
      } else {
        const ratio = span / this.initialPinchSpan;
        const targetHeight = THREE.MathUtils.clamp(
          this.initialCallerHeight * ratio,
          1.05,
          2.25,
        );
        this.callbacks.onPinchResize(targetHeight);
        this.activeAction = 'pinch-resize';
        this.statusLabel = `Pinch Resize · ${targetHeight.toFixed(2)}m`;
        this.lastFeedbackUntil = now + 400;
      }

      this.tetherGroup.visible = true;
      this.tetherStartOrb.position.copy(this.leftPinchPos);
      this.tetherEndOrb.position.copy(this.rightPinchPos);
      this.tetherPositions[0] = this.leftPinchPos.x;
      this.tetherPositions[1] = this.leftPinchPos.y;
      this.tetherPositions[2] = this.leftPinchPos.z;
      this.tetherPositions[3] = this.rightPinchPos.x;
      this.tetherPositions[4] = this.rightPinchPos.y;
      this.tetherPositions[5] = this.rightPinchPos.z;
      this.tetherLine.geometry.attributes.position.needsUpdate = true;
    } else {
      if (this.bimanualPinchActive) {
        this.bimanualPinchActive = false;
        this.tetherGroup.visible = false;
        this.callbacks.onPinchResizeEnd?.();
      }

      // 2. Open-Palm Horizontal Swipe-to-Dismiss
      if (left.tracked) this.evaluateSwipe('left', now);
      else this.wristHistory.left.length = 0;

      if (right.tracked) this.evaluateSwipe('right', now);
      else this.wristHistory.right.length = 0;

      // 3. Thumbs Up confirmation / cancel dismiss
      this.evaluateThumbsUp(now);
    }

    if (now > this.lastFeedbackUntil && !this.bimanualPinchActive) {
      this.activeAction = 'idle';
      if (trackedCount === 0) {
        this.statusLabel = 'Hands: Pinch sides to resize · Swipe to end';
      } else {
        const lg = this.getTopGesture('left');
        const rg = this.getTopGesture('right');
        const summary = [
          left.tracked ? `L:${lg}` : '',
          right.tracked ? `R:${rg}` : '',
        ]
          .filter(Boolean)
          .join(' · ');
        this.statusLabel = `Hands (${trackedCount}) · ${summary}`;
      }
    }
  }

  private getTopGesture(hand: 'left' | 'right'): string {
    let best = 'ready';
    let bestScore = 0.45;
    for (const [name, score] of this.activeGestures[hand].entries()) {
      if (score > bestScore) {
        bestScore = score;
        best = name;
      }
    }
    return best;
  }

  getState(): HandGestureSnapshot {
    const hands = xb.core?.user?.hands;
    const leftVisible = Boolean(hands?.getIndexTip(xb.Handedness.LEFT)?.visible);
    const rightVisible = Boolean(hands?.getIndexTip(xb.Handedness.RIGHT)?.visible);
    return {
      handsTracked: (leftVisible ? 1 : 0) + (rightVisible ? 1 : 0),
      leftGesture: this.getTopGesture('left'),
      rightGesture: this.getTopGesture('right'),
      activeAction: this.activeAction,
      label: this.statusLabel,
    };
  }

  dispose(): void {
    if (this.gestureRecognition) {
      this.gestureRecognition.removeEventListener(
        'gesturestart',
        this.onGestureStartOrUpdate as unknown as THREE.EventListener<
          THREE.Event,
          'gesturestart',
          xb.GestureRecognition
        >,
      );
      this.gestureRecognition.removeEventListener(
        'gestureupdate',
        this.onGestureStartOrUpdate as unknown as THREE.EventListener<
          THREE.Event,
          'gestureupdate',
          xb.GestureRecognition
        >,
      );
      this.gestureRecognition.removeEventListener(
        'gestureend',
        this.onGestureEnd as unknown as THREE.EventListener<
          THREE.Event,
          'gestureend',
          xb.GestureRecognition
        >,
      );
    }
    this.tetherLine.geometry.dispose();
    (this.tetherLine.material as THREE.Material).dispose();
    this.tetherStartOrb.geometry.dispose();
    (this.tetherStartOrb.material as THREE.Material).dispose();
    super.dispose();
  }
}
