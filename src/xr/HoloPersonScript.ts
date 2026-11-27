import * as THREE from 'three';
import * as xb from 'xrblocks';
import type { CutoutMode } from '../types/signaling';
import type { PersonSegmenter } from '../vision/PersonSegmenter';
import { AmbientLightAnalyzer, type AmbientLightSource } from '../vision/AmbientLightAnalyzer';

const _camWorldPos = new THREE.Vector3();
const _objWorldPos = new THREE.Vector3();
const _targetQuat = new THREE.Quaternion();
const _forwardDir = new THREE.Vector3();
const _targetPos = new THREE.Vector3();
const _handleCtrlPos = new THREE.Vector3();
const _handleCtrlDir = new THREE.Vector3();

class ResizeHandleScript extends xb.Script {
  private orbMesh!: THREE.Mesh<THREE.SphereGeometry, THREE.MeshBasicMaterial>;
  private ringMesh!: THREE.Mesh<THREE.TorusGeometry, THREE.MeshBasicMaterial>;
  private activeSource: xb.InteractionSource | null = null;
  private dragStartMetric = 0;
  private startHeight = 1.72;
  private hovered = false;
  private dragging = false;

  private getHeight: () => number;
  private onResize: (meters: number) => void;
  private onDragState: (dragging: boolean) => void;

  constructor(callbacks: {
    getHeight: () => number;
    onResize: (meters: number) => void;
    onDragState: (dragging: boolean) => void;
  }) {
    super();
    this.name = 'CallerResizeHandle';
    this.getHeight = callbacks.getHeight;
    this.onResize = callbacks.onResize;
    this.onDragState = callbacks.onDragState;
    this.xb = { pointerEvents: 'auto' };
  }

  init(): void {
    const orbGeo = new THREE.SphereGeometry(0.055, 20, 20);
    const orbMat = new THREE.MeshBasicMaterial({
      color: 0x38bdf8,
      transparent: true,
      opacity: 0.42,
      depthWrite: false,
    });
    this.orbMesh = new THREE.Mesh(orbGeo, orbMat);

    const ringGeo = new THREE.TorusGeometry(0.082, 0.008, 12, 36);
    const ringMat = new THREE.MeshBasicMaterial({
      color: 0xe0f2fe,
      transparent: true,
      opacity: 0.55,
      depthWrite: false,
    });
    this.ringMesh = new THREE.Mesh(ringGeo, ringMat);
    this.add(this.orbMesh, this.ringMesh);
  }

  private getControllerHeightMetric(controller: THREE.Object3D): number {
    controller.getWorldPosition(_handleCtrlPos);
    _handleCtrlDir.set(0, 0, -1).applyQuaternion(controller.quaternion);
    return _handleCtrlPos.y + _handleCtrlDir.y * 1.35;
  }

  onHoverEnter(): void {
    this.hovered = true;
  }

  onHoverExit(): void {
    this.hovered = false;
  }

  onObjectSelectStart(event: xb.SelectEvent): void {
    if (event.source.type === 'direct-touch') {
      event.stopPropagation();
      return;
    }
    this.activeSource = event.source;
    this.dragging = true;
    this.startHeight = this.getHeight();
    this.dragStartMetric = this.getControllerHeightMetric(event.source.controller);
    this.onDragState(true);
    event.stopPropagation();
  }

  onSelecting(event: xb.SelectEvent): void {
    if (!this.dragging || event.source !== this.activeSource) return;
    if (event.source.type === 'direct-touch') return;
    const metric = this.getControllerHeightMetric(event.source.controller);
    const nextHeight = THREE.MathUtils.clamp(
      this.startHeight + (metric - this.dragStartMetric) * 1.15,
      1.05,
      2.25,
    );
    this.onResize(nextHeight);
    event.stopPropagation();
  }

  onObjectSelectEnd(event: xb.SelectEndEvent): void {
    if (event.source !== this.activeSource) return;
    this.activeSource = null;
    this.dragging = false;
    this.onDragState(false);
    event.stopPropagation();
  }

  onObjectGrabStart(event: xb.ObjectGrabEvent): void {
    this.activeSource = event.source;
    this.dragging = true;
    this.startHeight = this.getHeight();
    this.dragStartMetric = event.touchPosition.y;
    this.onDragState(true);
    event.stopPropagation();
  }

  onObjectGrabbing(event: xb.ObjectGrabEvent): void {
    if (!this.dragging || event.source !== this.activeSource) return;
    const nextHeight = THREE.MathUtils.clamp(
      this.startHeight + (event.touchPosition.y - this.dragStartMetric) * 1.35,
      1.05,
      2.25,
    );
    this.onResize(nextHeight);
    event.stopPropagation();
  }

  onObjectGrabEnd(event: xb.ObjectGrabEvent): void {
    if (event.source !== this.activeSource) return;
    this.activeSource = null;
    this.dragging = false;
    this.onDragState(false);
    event.stopPropagation();
  }

  update(): void {
    const dt = xb.getDeltaTime ? xb.getDeltaTime() : 0.016;
    const targetScale = this.dragging ? 1.32 : this.hovered ? 1.15 : 1.0;
    const nextScale = THREE.MathUtils.damp(this.scale.x, targetScale, 12, dt);
    this.scale.setScalar(nextScale);
    this.orbMesh.material.opacity = this.dragging ? 0.85 : this.hovered ? 0.65 : 0.36;
    this.ringMesh.material.opacity = this.dragging ? 0.95 : this.hovered ? 0.8 : 0.45;
    this.ringMesh.rotation.z += dt * (this.dragging ? 2.6 : 0.6);
  }

  dispose(): void {
    this.orbMesh.geometry.dispose();
    this.orbMesh.material.dispose();
    this.ringMesh.geometry.dispose();
    this.ringMesh.material.dispose();
    super.dispose();
  }
}

function createContactShadowTexture(): THREE.CanvasTexture {
  const size = 256;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  if (ctx) {
    const grad = ctx.createRadialGradient(
      size * 0.5,
      size * 0.5,
      size * 0.04,
      size * 0.5,
      size * 0.5,
      size * 0.48,
    );
    grad.addColorStop(0, 'rgba(0, 0, 0, 0.58)');
    grad.addColorStop(0.45, 'rgba(0, 0, 0, 0.28)');
    grad.addColorStop(0.8, 'rgba(0, 0, 0, 0.06)');
    grad.addColorStop(1, 'rgba(0, 0, 0, 0)');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, size, size);
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

export interface HoloPersonConfig {
  segmenter: PersonSegmenter;
  ambientAnalyzer?: AmbientLightAnalyzer;
  mirrorVideo?: boolean;
  accentColor?: number;
  onHeightChanged?: (meters: number) => void;
}

export interface HoloLightingState {
  auto: boolean;
  brightness: number;
  shadowIntensity: number;
  roomLuminance: number;
  source: AmbientLightSource;
}

export class HoloPersonScript extends xb.Script {
  private segmenter: PersonSegmenter;
  private ambientAnalyzer: AmbientLightAnalyzer;
  private onHeightChanged?: (meters: number) => void;
  private personMesh!: THREE.Mesh<THREE.PlaneGeometry, THREE.MeshBasicMaterial>;
  private shadowMesh!: THREE.Mesh<THREE.PlaneGeometry, THREE.MeshBasicMaterial>;
  private ringMesh!: THREE.Mesh<THREE.RingGeometry, THREE.MeshBasicMaterial>;
  private placeholderMesh!: THREE.Group;
  private resizeHandle!: ResizeHandleScript;

  private videoEl: HTMLVideoElement | null = null;
  private roomCameraEl: HTMLVideoElement | null = null;
  private videoTexture: THREE.VideoTexture | null = null;
  private fallbackTexture: THREE.DataTexture;
  private shadowTexture: THREE.CanvasTexture;

  private shaderRef: { uniforms: Record<string, THREE.IUniform> } | null = null;
  private cutoutMode: CutoutMode = 'ai';
  private threshold = 0.46;
  private softness = 0.14;
  private keyColor = new THREE.Color(0x16a34a);
  private personHeightMeters = 1.72;
  private faceCameraEnabled = true;
  private occlusionEnabled = true;
  private autoLightingEnabled = true;
  private manualBrightness = 1.0;
  private manualShadowIntensity = 0.65;
  private currentBrightness = 1.0;
  private currentShadowIntensity = 0.65;
  private currentShadowScale = 1.0;
  private currentTint = new THREE.Color(1, 1, 1);
  private neutralTint = new THREE.Color(1, 1, 1);
  private baseShadowWidth = 0.85;
  private hasActiveStream = false;
  private currentMaskStrength = 0.0;
  private lastRvfcAt = 0;
  private rvfcHandle = 0;
  private rvfcVideo: HTMLVideoElement | null = null;
  private mirrorVideo = false;
  private accentColor = 0x38bdf8;
  private selected = false;
  private hoverGlow = 0;
  private isHovered = false;
  private isManipulating = false;
  private isHandleDragging = false;
  private dismissTargetDir = 0;
  private dismissSlideOffset = 0;
  private dismissFade = 1.0;
  private lastAspect = 16 / 9;

  constructor(config: HoloPersonConfig) {
    super();
    this.name = 'HoloPerson';
    this.segmenter = config.segmenter;
    this.ambientAnalyzer = config.ambientAnalyzer ?? new AmbientLightAnalyzer();
    this.mirrorVideo = Boolean(config.mirrorVideo);
    this.accentColor = config.accentColor ?? 0x38bdf8;
    this.onHeightChanged = config.onHeightChanged;

    // 1x1 white placeholder texture before video connects
    const pixel = new Uint8Array([22, 27, 38, 255]);
    this.fallbackTexture = new THREE.DataTexture(pixel, 1, 1, THREE.RGBAFormat);
    this.fallbackTexture.colorSpace = THREE.SRGBColorSpace;
    this.fallbackTexture.needsUpdate = true;

    this.shadowTexture = createContactShadowTexture();

    this.xb = {
      manipulation: {
        actions: {
          translate: {
            faceCamera: true,
            mode: 'cylindrical',
            pushPull: true,
            minDistance: 0.7,
            maxDistance: 8.0,
          },
          scale: {
            minScale: 0.45,
            maxScale: 2.0,
          },
          rotate: {
            axis: 'y',
            space: 'world',
          },
        },
      },
    };
  }

  init(): void {
    // Upright plane with bottom-center pivot at y = 0 so feet rest on floor
    const planeGeo = new THREE.PlaneGeometry(1, 1, 1, 1);
    planeGeo.translate(0, 0.5, 0);

    const material = new THREE.MeshBasicMaterial({
      map: this.fallbackTexture,
      transparent: true,
      side: THREE.DoubleSide,
      depthWrite: true,
      toneMapped: false,
    });

    material.onBeforeCompile = (shader) => {
      shader.uniforms.uMaskMap = { value: this.segmenter.getMaskTexture() };
      shader.uniforms.uCutoutMode = { value: this.modeToInt(this.cutoutMode) };
      shader.uniforms.uMaskStrength = { value: this.currentMaskStrength };
      shader.uniforms.uThreshold = { value: this.threshold };
      shader.uniforms.uSoftness = { value: this.softness };
      shader.uniforms.uKeyColor = { value: this.keyColor };
      shader.uniforms.uHasStream = { value: this.hasActiveStream ? 1.0 : 0.0 };
      shader.uniforms.uBrightness = { value: this.currentBrightness };
      shader.uniforms.uAmbientTint = { value: this.currentTint };
      shader.uniforms.uShadowIntensity = { value: this.currentShadowIntensity };
      shader.uniforms.uDismissFade = { value: this.dismissFade };
      shader.uniforms.uMirror = { value: this.mirrorVideo ? 1.0 : 0.0 };

      shader.vertexShader = shader.vertexShader
        .replace(
          '#include <common>',
          `#include <common>
uniform float uMirror;
varying vec2 vCutoutUv;`,
        )
        .replace(
          '#include <uv_vertex>',
          `#include <uv_vertex>
vCutoutUv = vec2(uMirror > 0.5 ? 1.0 - uv.x : uv.x, uv.y);`,
        );

      shader.fragmentShader = shader.fragmentShader
        .replace(
          '#include <common>',
          `#include <common>
uniform sampler2D uMaskMap;
uniform int uCutoutMode;
uniform float uMaskStrength;
uniform float uThreshold;
uniform float uSoftness;
uniform vec3 uKeyColor;
uniform float uHasStream;
uniform float uBrightness;
uniform vec3 uAmbientTint;
uniform float uShadowIntensity;
uniform float uDismissFade;
varying vec2 vCutoutUv;

float roundedBoxSdf(vec2 p, vec2 b, float r) {
  vec2 q = abs(p) - b + r;
  return min(max(q.x, q.y), 0.0) + length(max(q, 0.0)) - r;
}`,
        )
        .replace(
          '#include <alphamap_fragment>',
          `#include <alphamap_fragment>
if (uHasStream < 0.5) {
  diffuseColor.a = 0.0;
} else {
  if (uMirror > 0.5) {
    diffuseColor = texture2D(map, vCutoutUv);
  }
  float edgeFeather = smoothstep(0.0, 0.025, vCutoutUv.x) * smoothstep(1.0, 0.975, vCutoutUv.x)
                    * smoothstep(0.0, 0.02, vCutoutUv.y) * smoothstep(1.0, 0.98, vCutoutUv.y);
  float cutoutAlpha = 1.0;

  if (uCutoutMode == 0) {
    // High-performance AI Person Cutout with optimized contour edge sharpening and silhouette rim lighting
    float maskVal = texture2D(uMaskMap, vCutoutUv).r;
    float low = clamp(uThreshold - uSoftness * 0.85, 0.01, 0.92);
    float high = clamp(uThreshold + uSoftness * 0.85, low + 0.015, 0.98);
    float aiAlpha = smoothstep(low, high, maskVal);

    // Optimized gradient-based contour boost for razor-sharp human silhouette outline
    float edgeWidth = fwidth(maskVal);
    float contour = smoothstep(0.15, 0.65, maskVal) * (1.0 - smoothstep(0.65, 0.95, maskVal));
    aiAlpha = clamp(aiAlpha + contour * 0.12 * uMaskStrength, 0.0, 1.0);

    float d = roundedBoxSdf(vCutoutUv - vec2(0.5), vec2(0.49), 0.04);
    float portalAlpha = 1.0 - smoothstep(-0.008, 0.004, d);
    cutoutAlpha = mix(portalAlpha, aiAlpha, clamp(uMaskStrength, 0.0, 1.0));

    // Cinematic subtle rim light along silhouette edge for depth separation in AR
    float rim = contour * uMaskStrength * 0.18;
    diffuseColor.rgb += vec3(0.15, 0.65, 1.0) * rim;

    // Edge spill suppression
    float fringe = clamp((1.0 - cutoutAlpha) * cutoutAlpha * 4.0, 0.0, 1.0) * uMaskStrength;
    float lum = dot(diffuseColor.rgb, vec3(0.299, 0.587, 0.114));
    diffuseColor.rgb = mix(diffuseColor.rgb, vec3(lum), fringe * 0.22);
  } else if (uCutoutMode == 1) {
    // Chroma / Wall color key fallback
    float dist = distance(diffuseColor.rgb, uKeyColor);
    cutoutAlpha = smoothstep(uThreshold * 0.7, uThreshold * 0.7 + uSoftness + 0.05, dist);
  } else {
    // Full frame portal with crisp rounded corners
    float d = roundedBoxSdf(vCutoutUv - vec2(0.5), vec2(0.49), 0.04);
    cutoutAlpha = 1.0 - smoothstep(-0.008, 0.004, d);
  }

  // Match room ambient brightness, color temperature, and subtle floor contact grounding
  float footGround = mix(1.0 - 0.16 * uShadowIntensity, 1.0, smoothstep(0.0, 0.08, vCutoutUv.y));
  diffuseColor.rgb *= uAmbientTint * uBrightness * footGround;

  diffuseColor.a *= cutoutAlpha * edgeFeather * uDismissFade;
  if (diffuseColor.a < 0.03) {
    discard;
  }
}`,
        );

      this.shaderRef = shader;
    };

    this.personMesh = new THREE.Mesh(planeGeo, material);
    this.personMesh.name = 'HoloPersonVideoPlane';
    this.personMesh.layers.enable(xb.OCCLUDABLE_ITEMS_LAYER);
    this.personMesh.renderOrder = 2;
    this.add(this.personMesh);

    // Register depth occlusion with XR Blocks Depth system
    xb.OcclusionUtils.addOcclusionToMaterial(material, (shader) => {
      this.shaderRef = shader;
      if (shader.uniforms.occlusionEnabled) {
        shader.uniforms.occlusionEnabled.value =
          this.occlusionEnabled && this.isDepthOcclusionReady();
      }
      xb.depth?.occludableShaders.add(shader);
    });

    // Soft radial contact shadow grounded on the floor
    const shadowGeo = new THREE.PlaneGeometry(1, 1);
    shadowGeo.rotateX(-Math.PI / 2);
    const shadowMat = new THREE.MeshBasicMaterial({
      map: this.shadowTexture,
      transparent: true,
      depthWrite: false,
      opacity: 0.75,
    });
    this.shadowMesh = new THREE.Mesh(shadowGeo, shadowMat);
    this.shadowMesh.position.y = 0.004;
    this.shadowMesh.visible = false;
    this.add(this.shadowMesh);

    // Subtle spatial placement ring (illuminates on hover / drag / waiting)
    const ringGeo = new THREE.RingGeometry(0.34, 0.37, 48);
    ringGeo.rotateX(-Math.PI / 2);
    const ringMat = new THREE.MeshBasicMaterial({
      color: this.accentColor,
      transparent: true,
      opacity: 0.25,
      depthWrite: false,
      side: THREE.DoubleSide,
    });
    this.ringMesh = new THREE.Mesh(ringGeo, ringMat);
    this.ringMesh.position.y = 0.006;
    this.add(this.ringMesh);

    // Minimal geometric stand-in beacon while waiting for remote video stream
    this.placeholderMesh = this.createWaitingBeacon();
    this.add(this.placeholderMesh);

    // 1-hand / ray pinch-to-resize handle floating next to the caller
    this.resizeHandle = new ResizeHandleScript({
      getHeight: () => this.personHeightMeters,
      onResize: (meters) => {
        this.setPersonHeight(meters);
        this.onHeightChanged?.(this.personHeightMeters);
      },
      onDragState: (dragging) => {
        this.isHandleDragging = dragging;
      },
    });
    this.add(this.resizeHandle);

    // Default initial placement 2.2m in front of user on the floor
    this.position.set(0, 0, -2.2);
    this.applyDimensions();
  }

  private createWaitingBeacon(): THREE.Group {
    const group = new THREE.Group();
    const pillarGeo = new THREE.CylinderGeometry(0.015, 0.015, 1.35, 16);
    pillarGeo.translate(0, 0.675, 0);
    const pillarMat = new THREE.MeshBasicMaterial({
      color: 0x38bdf8,
      transparent: true,
      opacity: 0.35,
    });
    const pillar = new THREE.Mesh(pillarGeo, pillarMat);
    group.add(pillar);

    const haloGeo = new THREE.TorusGeometry(0.18, 0.008, 12, 48);
    const haloMat = new THREE.MeshBasicMaterial({
      color: 0x38bdf8,
      transparent: true,
      opacity: 0.55,
    });
    const halo = new THREE.Mesh(haloGeo, haloMat);
    halo.position.y = 1.45;
    group.add(halo);
    return group;
  }

  private modeToInt(mode: CutoutMode): number {
    if (mode === 'ai') return 0;
    if (mode === 'chroma') return 1;
    return 2;
  }

  attachVideoElement(video: HTMLVideoElement | null): void {
    if (this.rvfcHandle && this.rvfcVideo && 'cancelVideoFrameCallback' in this.rvfcVideo) {
      (
        this.rvfcVideo as HTMLVideoElement & { cancelVideoFrameCallback(id: number): void }
      ).cancelVideoFrameCallback(this.rvfcHandle);
    }
    this.rvfcHandle = 0;
    this.rvfcVideo = null;
    this.lastRvfcAt = 0;

    if (this.videoTexture) {
      this.videoTexture.dispose();
      this.videoTexture = null;
    }

    this.videoEl = video;
    const hasFrame = Boolean(video && video.readyState >= 2 && video.videoWidth > 0);
    if (video) {
      const tex = new THREE.VideoTexture(video);
      tex.colorSpace = THREE.SRGBColorSpace;
      tex.minFilter = THREE.LinearFilter;
      tex.magFilter = THREE.LinearFilter;
      tex.generateMipmaps = false;
      this.videoTexture = tex;
      this.personMesh.material.map = tex;
      this.hasActiveStream = hasFrame;

      if ('requestVideoFrameCallback' in video) {
        this.rvfcVideo = video;
        const watchVideo = video as HTMLVideoElement & {
          requestVideoFrameCallback(cb: () => void): number;
        };
        const onFrame = () => {
          if (this.videoEl !== video) return;
          this.lastRvfcAt = performance.now();
          this.rvfcHandle = watchVideo.requestVideoFrameCallback(onFrame);
        };
        this.rvfcHandle = watchVideo.requestVideoFrameCallback(onFrame);
      }
    } else {
      this.personMesh.material.map = this.fallbackTexture;
      this.hasActiveStream = false;
      this.currentMaskStrength = 0.0;
    }

    this.personMesh.material.needsUpdate = true;
    this.placeholderMesh.visible = !this.hasActiveStream;
    this.shadowMesh.visible = this.hasActiveStream;

    if (this.shaderRef) {
      this.shaderRef.uniforms.uHasStream.value = this.hasActiveStream ? 1.0 : 0.0;
    }
  }

  setCutoutMode(mode: CutoutMode): void {
    this.cutoutMode = mode;
    if (this.shaderRef) {
      this.shaderRef.uniforms.uCutoutMode.value = this.modeToInt(mode);
    }
  }

  setThreshold(val: number): void {
    this.threshold = THREE.MathUtils.clamp(val, 0.05, 0.95);
    if (this.shaderRef) {
      this.shaderRef.uniforms.uThreshold.value = this.threshold;
    }
  }

  setSoftness(val: number): void {
    this.softness = THREE.MathUtils.clamp(val, 0.01, 0.45);
    if (this.shaderRef) {
      this.shaderRef.uniforms.uSoftness.value = this.softness;
    }
  }

  setPersonHeight(meters: number): void {
    this.personHeightMeters = THREE.MathUtils.clamp(meters, 1.05, 2.25);
    this.applyDimensions();
  }

  getPersonHeight(): number {
    return this.personHeightMeters;
  }

  isCurrentlyManipulating(): boolean {
    return this.isManipulating || this.isHandleDragging;
  }

  startDismissAnimation(direction: -1 | 1): void {
    this.dismissTargetDir = direction;
  }

  cancelDismissAnimation(): void {
    this.dismissTargetDir = 0;
  }

  setFaceCamera(enabled: boolean): void {
    this.faceCameraEnabled = enabled;
  }

  setMirrorVideo(mirrored: boolean): void {
    this.mirrorVideo = mirrored;
    if (this.shaderRef?.uniforms.uMirror) {
      this.shaderRef.uniforms.uMirror.value = mirrored ? 1.0 : 0.0;
    }
  }

  setSelected(selected: boolean): void {
    this.selected = selected;
  }

  setRoomCameraElement(video: HTMLVideoElement | null): void {
    this.roomCameraEl = video;
  }

  private isDepthOcclusionReady(): boolean {
    const depth = xb.core?.depth;
    if (!depth?.enabled || !depth.options?.occlusion?.enabled) return false;
    return Boolean(
      depth.depthArray.length > 0 ||
        depth.gpuDepthData.length > 0 ||
        xb.core?.simulatorRunning,
    );
  }

  setOcclusionEnabled(enabled: boolean): void {
    this.occlusionEnabled = enabled;
    if (this.shaderRef?.uniforms.occlusionEnabled) {
      this.shaderRef.uniforms.occlusionEnabled.value =
        enabled && this.isDepthOcclusionReady();
    }
  }

  setAutoLighting(enabled: boolean): void {
    this.autoLightingEnabled = enabled;
  }

  setManualBrightness(val: number): void {
    this.manualBrightness = THREE.MathUtils.clamp(val, 0.35, 1.4);
  }

  setManualShadowIntensity(val: number): void {
    this.manualShadowIntensity = THREE.MathUtils.clamp(val, 0.0, 0.95);
  }

  getLightingState(): HoloLightingState {
    const est = this.ambientAnalyzer.getEstimate();
    return {
      auto: this.autoLightingEnabled,
      brightness: this.currentBrightness,
      shadowIntensity: this.currentShadowIntensity,
      roomLuminance: est.roomLuminance,
      source: est.source,
    };
  }

  placeInFrontOfUser(distanceMeters = 2.1, lateralOffsetMeters = 0): void {
    if (!xb.core?.camera) return;
    xb.core.camera.getWorldPosition(_camWorldPos);
    xb.core.camera.getWorldDirection(_forwardDir);
    _forwardDir.y = 0;
    if (_forwardDir.lengthSq() < 1e-4) {
      _forwardDir.set(0, 0, -1);
    } else {
      _forwardDir.normalize();
    }
    const rightX = -_forwardDir.z;
    const rightZ = _forwardDir.x;
    _targetPos.copy(_camWorldPos).addScaledVector(_forwardDir, distanceMeters);
    _targetPos.x += rightX * lateralOffsetMeters;
    _targetPos.z += rightZ * lateralOffsetMeters;
    _targetPos.y = 0; // Ground on floor plane
    this.position.copy(_targetPos);
    xb.quaternionFacingCamera(this.position, _camWorldPos, _targetQuat);
    this.quaternion.copy(_targetQuat);
  }

  moveWorldOffset(dx: number, dz: number): void {
    const nextX = this.position.x + dx;
    const nextZ = this.position.z + dz;
    const dist = Math.hypot(nextX, nextZ);
    if (dist > 0.7 && dist < 7.5) {
      this.position.x = nextX;
      this.position.z = nextZ;
    } else if (dist <= 0.7) {
      const scale = 0.7 / Math.max(dist, 0.001);
      this.position.x = nextX * scale;
      this.position.z = nextZ * scale;
    }
  }

  private applyDimensions(): void {
    const height = this.personHeightMeters;
    const width = height * this.lastAspect;
    this.personMesh.scale.set(width, height, 1);

    this.baseShadowWidth = Math.max(0.65, width * 0.55);
    this.shadowMesh.scale.set(
      this.baseShadowWidth * this.currentShadowScale,
      this.baseShadowWidth * 0.72 * this.currentShadowScale,
      1,
    );

    if (this.resizeHandle) {
      this.resizeHandle.position.set(
        this.dismissSlideOffset + Math.min(0.62, width * 0.36 + 0.14),
        height * 0.62,
        0.04,
      );
    }
  }

  onHoverEnter(): void {
    this.isHovered = true;
  }

  onHoverExit(): void {
    this.isHovered = false;
  }

  onObjectManipulate(event: xb.ManipulationEvent): void {
    this.isManipulating = event.phase === 'start' || event.phase === 'update';
    if (event.action === 'scale') {
      const effectiveHeight = THREE.MathUtils.clamp(
        this.personHeightMeters * this.scale.y,
        1.05,
        2.25,
      );
      if (event.phase === 'end' || event.phase === 'cancel') {
        this.scale.setScalar(1);
        this.setPersonHeight(effectiveHeight);
        this.onHeightChanged?.(this.personHeightMeters);
      } else {
        this.onHeightChanged?.(effectiveHeight);
      }
    }
    if (event.phase === 'end' || event.phase === 'cancel') {
      // Gently snap bottom to floor if close to floor level
      if (Math.abs(this.position.y) < 0.25) {
        this.position.y = 0;
      }
    }
  }

  update(): void {
    const dt = xb.getDeltaTime ? xb.getDeltaTime() : 0.016;

    const hasVideoFrame = Boolean(
      this.videoEl && this.videoEl.readyState >= 2 && this.videoEl.videoWidth > 0,
    );
    if (this.videoEl && this.videoEl.srcObject && this.videoEl.paused) {
      void this.videoEl.play().catch(() => {});
    }
    if (hasVideoFrame !== this.hasActiveStream) {
      this.hasActiveStream = hasVideoFrame;
      this.placeholderMesh.visible = !hasVideoFrame;
      this.shadowMesh.visible = hasVideoFrame;
    }

    if (hasVideoFrame && this.videoEl) {
      const now = performance.now();
      if (this.videoTexture && now - this.lastRvfcAt > 120) {
        this.videoTexture.needsUpdate = true;
      }

      const aspect = this.videoEl.videoWidth / this.videoEl.videoHeight;
      if (Math.abs(aspect - this.lastAspect) > 0.01) {
        this.lastAspect = aspect;
        this.applyDimensions();
      }

      if (this.cutoutMode === 'ai') {
        this.segmenter.processVideoFrame(this.videoEl, now);
        if (this.shaderRef) {
          this.shaderRef.uniforms.uMaskMap.value = this.segmenter.getMaskTexture();
        }
      }
    }

    const targetMaskStrength =
      hasVideoFrame && this.cutoutMode === 'ai' ? this.segmenter.getMaskBlendTarget() : 0.0;
    this.currentMaskStrength = THREE.MathUtils.damp(
      this.currentMaskStrength,
      targetMaskStrength,
      6.0,
      dt,
    );

    // Analyze ambient room lighting from Phone Camera AR / WebXR / fallback feed
    const lightEst = this.ambientAnalyzer.update(this.videoEl, this.roomCameraEl);
    const targetBrightness = this.autoLightingEnabled
      ? lightEst.modelBrightness
      : this.manualBrightness;
    const targetShadow = this.autoLightingEnabled
      ? lightEst.shadowIntensity
      : this.manualShadowIntensity;
    const targetShadowScale = this.autoLightingEnabled ? lightEst.shadowScale : 1.0;
    const targetTint = this.autoLightingEnabled ? lightEst.tintColor : this.neutralTint;

    this.currentBrightness = THREE.MathUtils.damp(this.currentBrightness, targetBrightness, 4.5, dt);
    this.currentShadowIntensity = THREE.MathUtils.damp(this.currentShadowIntensity, targetShadow, 4.5, dt);
    this.currentShadowScale = THREE.MathUtils.damp(this.currentShadowScale, targetShadowScale, 4.5, dt);
    this.currentTint.lerp(targetTint, 1 - Math.exp(-4.5 * dt));

    // Animate swipe-to-dismiss slide & fade (or spring back to center on cancel)
    const targetOffset = this.dismissTargetDir !== 0 ? this.dismissTargetDir * 1.45 : 0;
    const targetFade = this.dismissTargetDir !== 0 ? 0.08 : 1.0;
    this.dismissSlideOffset = THREE.MathUtils.damp(this.dismissSlideOffset, targetOffset, 5.5, dt);
    this.dismissFade = THREE.MathUtils.damp(this.dismissFade, targetFade, 6.0, dt);

    this.personMesh.position.x = this.dismissSlideOffset;
    this.shadowMesh.position.x = this.dismissSlideOffset;
    this.ringMesh.position.x = this.dismissSlideOffset;
    this.placeholderMesh.position.x = this.dismissSlideOffset;
    if (this.resizeHandle) {
      const width = this.personHeightMeters * this.lastAspect;
      this.resizeHandle.position.x =
        this.dismissSlideOffset + Math.min(0.62, width * 0.36 + 0.14);
      this.resizeHandle.visible = this.dismissTargetDir === 0;
    }

    this.shadowMesh.material.opacity = this.currentShadowIntensity * this.dismissFade;
    this.shadowMesh.scale.set(
      this.baseShadowWidth * this.currentShadowScale,
      this.baseShadowWidth * 0.72 * this.currentShadowScale,
      1,
    );

    if (this.shaderRef) {
      if (this.shaderRef.uniforms.occlusionEnabled) {
        this.shaderRef.uniforms.occlusionEnabled.value =
          this.occlusionEnabled && this.isDepthOcclusionReady();
      }
      if (this.shaderRef.uniforms.uHasStream) {
        this.shaderRef.uniforms.uHasStream.value = this.hasActiveStream ? 1.0 : 0.0;
      }
      if (this.shaderRef.uniforms.uCutoutMode) {
        this.shaderRef.uniforms.uCutoutMode.value = this.modeToInt(this.cutoutMode);
      }
      if (this.shaderRef.uniforms.uMaskStrength) {
        this.shaderRef.uniforms.uMaskStrength.value = this.currentMaskStrength;
      }
      if (this.shaderRef.uniforms.uThreshold) {
        this.shaderRef.uniforms.uThreshold.value = this.threshold;
      }
      if (this.shaderRef.uniforms.uSoftness) {
        this.shaderRef.uniforms.uSoftness.value = this.softness;
      }
      if (this.shaderRef.uniforms.uBrightness) {
        this.shaderRef.uniforms.uBrightness.value = this.currentBrightness;
      }
      if (this.shaderRef.uniforms.uAmbientTint) {
        (this.shaderRef.uniforms.uAmbientTint.value as THREE.Color).copy(this.currentTint);
      }
      if (this.shaderRef.uniforms.uShadowIntensity) {
        this.shaderRef.uniforms.uShadowIntensity.value = this.currentShadowIntensity;
      }
      if (this.shaderRef.uniforms.uDismissFade) {
        this.shaderRef.uniforms.uDismissFade.value = this.dismissFade;
      }
      if (this.shaderRef.uniforms.uMirror) {
        this.shaderRef.uniforms.uMirror.value = this.mirrorVideo ? 1.0 : 0.0;
      }
    }

    // Upright cylindrical camera-facing damping when Face Me is enabled
    if (this.faceCameraEnabled && !this.isManipulating && xb.core?.camera) {
      xb.core.camera.getWorldPosition(_camWorldPos);
      this.getWorldPosition(_objWorldPos);
      xb.quaternionFacingCamera(_objWorldPos, _camWorldPos, _targetQuat);
      this.quaternion.slerp(_targetQuat, 1 - Math.exp(-8 * dt));
    }

    // Subtle hover/placement ring animation
    const targetGlow =
      (this.isManipulating || this.isHandleDragging
        ? 0.78
        : this.isHovered
          ? 0.55
          : this.selected
            ? 0.34
            : this.hasActiveStream
              ? 0.08
              : 0.35) * this.dismissFade;
    this.hoverGlow = THREE.MathUtils.damp(this.hoverGlow, targetGlow, 10, dt);
    this.ringMesh.material.opacity = this.hoverGlow;

    if (this.placeholderMesh.visible) {
      const halo = this.placeholderMesh.children[1];
      if (halo) {
        halo.rotation.y += dt * 1.1;
      }
    }
  }

  dispose(): void {
    if (this.rvfcHandle && this.rvfcVideo && 'cancelVideoFrameCallback' in this.rvfcVideo) {
      (
        this.rvfcVideo as HTMLVideoElement & { cancelVideoFrameCallback(id: number): void }
      ).cancelVideoFrameCallback(this.rvfcHandle);
    }
    this.rvfcHandle = 0;
    this.rvfcVideo = null;
    this.videoTexture?.dispose();
    this.fallbackTexture.dispose();
    this.shadowTexture.dispose();
    this.personMesh.geometry.dispose();
    this.personMesh.material.dispose();
    this.shadowMesh.geometry.dispose();
    this.shadowMesh.material.dispose();
    this.ringMesh.geometry.dispose();
    this.ringMesh.material.dispose();
    for (const child of this.placeholderMesh.children) {
      if (child instanceof THREE.Mesh) {
        child.geometry.dispose();
        if (Array.isArray(child.material)) {
          child.material.forEach((m) => m.dispose());
        } else {
          child.material.dispose();
        }
      }
    }
    if (this.shaderRef) {
      xb.depth?.occludableShaders.delete(this.shaderRef as unknown as xb.Shader);
    }
    super.dispose();
  }
}
