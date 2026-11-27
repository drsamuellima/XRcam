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
  private personMesh!: THREE.Mesh<THREE.PlaneGeometry, THREE.MeshBasicMaterial>;
  private shadowMesh!: THREE.Mesh<THREE.PlaneGeometry, THREE.MeshBasicMaterial>;
  private ringMesh!: THREE.Mesh<THREE.RingGeometry, THREE.MeshBasicMaterial>;
  private placeholderMesh!: THREE.Group;

  private videoEl: HTMLVideoElement | null = null;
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
  private hoverGlow = 0;
  private isHovered = false;
  private isManipulating = false;
  private lastAspect = 16 / 9;

  constructor(config: HoloPersonConfig) {
    super();
    this.name = 'HoloPerson';
    this.segmenter = config.segmenter;
    this.ambientAnalyzer = config.ambientAnalyzer ?? new AmbientLightAnalyzer();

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
      shader.uniforms.uThreshold = { value: this.threshold };
      shader.uniforms.uSoftness = { value: this.softness };
      shader.uniforms.uKeyColor = { value: this.keyColor };
      shader.uniforms.uHasStream = { value: this.hasActiveStream ? 1.0 : 0.0 };
      shader.uniforms.uBrightness = { value: this.currentBrightness };
      shader.uniforms.uAmbientTint = { value: this.currentTint };
      shader.uniforms.uShadowIntensity = { value: this.currentShadowIntensity };

      shader.vertexShader = shader.vertexShader
        .replace(
          '#include <common>',
          `#include <common>
varying vec2 vCutoutUv;`,
        )
        .replace(
          '#include <uv_vertex>',
          `#include <uv_vertex>
vCutoutUv = uv;`,
        );

      shader.fragmentShader = shader.fragmentShader
        .replace(
          '#include <common>',
          `#include <common>
uniform sampler2D uMaskMap;
uniform int uCutoutMode;
uniform float uThreshold;
uniform float uSoftness;
uniform vec3 uKeyColor;
uniform float uHasStream;
uniform float uBrightness;
uniform vec3 uAmbientTint;
uniform float uShadowIntensity;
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
  float edgeFeather = smoothstep(0.0, 0.025, vCutoutUv.x) * smoothstep(1.0, 0.975, vCutoutUv.x)
                    * smoothstep(0.0, 0.02, vCutoutUv.y) * smoothstep(1.0, 0.98, vCutoutUv.y);
  float cutoutAlpha = 1.0;

  if (uCutoutMode == 0) {
    // AI Person Cutout using MediaPipe smoothed confidence mask
    float maskVal = texture2D(uMaskMap, vCutoutUv).r;
    float low = clamp(uThreshold - uSoftness, 0.01, 0.95);
    float high = clamp(uThreshold + uSoftness, low + 0.02, 0.99);
    cutoutAlpha = smoothstep(low, high, maskVal);

    // Subtle edge desaturation/spill softening at partial alpha fringes
    float fringe = clamp((1.0 - cutoutAlpha) * cutoutAlpha * 4.0, 0.0, 1.0);
    float lum = dot(diffuseColor.rgb, vec3(0.299, 0.587, 0.114));
    diffuseColor.rgb = mix(diffuseColor.rgb, vec3(lum), fringe * 0.25);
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

  diffuseColor.a *= cutoutAlpha * edgeFeather;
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
        shader.uniforms.occlusionEnabled.value = this.occlusionEnabled;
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
      color: 0x38bdf8,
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
    if (this.videoTexture) {
      this.videoTexture.dispose();
      this.videoTexture = null;
    }

    this.videoEl = video;
    if (video) {
      const tex = new THREE.VideoTexture(video);
      tex.colorSpace = THREE.SRGBColorSpace;
      tex.minFilter = THREE.LinearFilter;
      tex.magFilter = THREE.LinearFilter;
      tex.generateMipmaps = false;
      this.videoTexture = tex;
      this.personMesh.material.map = tex;
      this.hasActiveStream = true;
    } else {
      this.personMesh.material.map = this.fallbackTexture;
      this.hasActiveStream = false;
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
    this.personHeightMeters = THREE.MathUtils.clamp(meters, 1.0, 2.3);
    this.applyDimensions();
  }

  setFaceCamera(enabled: boolean): void {
    this.faceCameraEnabled = enabled;
  }

  setOcclusionEnabled(enabled: boolean): void {
    this.occlusionEnabled = enabled;
    if (this.shaderRef?.uniforms.occlusionEnabled) {
      this.shaderRef.uniforms.occlusionEnabled.value = enabled;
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

  placeInFrontOfUser(distanceMeters = 2.1): void {
    if (!xb.core?.camera) return;
    xb.core.camera.getWorldPosition(_camWorldPos);
    xb.core.camera.getWorldDirection(_forwardDir);
    _forwardDir.y = 0;
    if (_forwardDir.lengthSq() < 1e-4) {
      _forwardDir.set(0, 0, -1);
    } else {
      _forwardDir.normalize();
    }
    _targetPos.copy(_camWorldPos).addScaledVector(_forwardDir, distanceMeters);
    _targetPos.y = 0; // Ground on floor plane
    this.position.copy(_targetPos);
    xb.quaternionFacingCamera(this.position, _camWorldPos, _targetQuat);
    this.quaternion.copy(_targetQuat);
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
  }

  onHoverEnter(): void {
    this.isHovered = true;
  }

  onHoverExit(): void {
    this.isHovered = false;
  }

  onObjectManipulate(event: xb.ManipulationEvent): void {
    this.isManipulating = event.phase === 'start' || event.phase === 'update';
    if (event.phase === 'end' || event.phase === 'cancel') {
      // Gently snap bottom to floor if close to floor level
      if (Math.abs(this.position.y) < 0.25) {
        this.position.y = 0;
      }
    }
  }

  update(): void {
    const dt = xb.getDeltaTime ? xb.getDeltaTime() : 0.016;

    if (this.videoEl && this.videoEl.readyState >= 2 && this.videoEl.videoWidth > 0) {
      const aspect = this.videoEl.videoWidth / this.videoEl.videoHeight;
      if (Math.abs(aspect - this.lastAspect) > 0.01) {
        this.lastAspect = aspect;
        this.applyDimensions();
      }

      if (this.cutoutMode === 'ai') {
        this.segmenter.processVideoFrame(this.videoEl, performance.now());
        if (this.shaderRef) {
          this.shaderRef.uniforms.uMaskMap.value = this.segmenter.getMaskTexture();
        }
      }
    }

    // Analyze ambient room lighting from AR camera / XR light probe / fallback feed
    const lightEst = this.ambientAnalyzer.update(this.videoEl);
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

    this.shadowMesh.material.opacity = this.currentShadowIntensity;
    this.shadowMesh.scale.set(
      this.baseShadowWidth * this.currentShadowScale,
      this.baseShadowWidth * 0.72 * this.currentShadowScale,
      1,
    );

    if (this.shaderRef) {
      if (this.shaderRef.uniforms.uBrightness) {
        this.shaderRef.uniforms.uBrightness.value = this.currentBrightness;
      }
      if (this.shaderRef.uniforms.uAmbientTint) {
        (this.shaderRef.uniforms.uAmbientTint.value as THREE.Color).copy(this.currentTint);
      }
      if (this.shaderRef.uniforms.uShadowIntensity) {
        this.shaderRef.uniforms.uShadowIntensity.value = this.currentShadowIntensity;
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
    const targetGlow = this.isManipulating ? 0.75 : this.isHovered ? 0.55 : this.hasActiveStream ? 0.08 : 0.35;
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
    this.videoTexture?.dispose();
    this.fallbackTexture.dispose();
    this.shadowTexture.dispose();
    this.personMesh.geometry.dispose();
    this.personMesh.material.dispose();
    this.shadowMesh.geometry.dispose();
    this.shadowMesh.material.dispose();
    this.ringMesh.geometry.dispose();
    this.ringMesh.material.dispose();
    if (this.shaderRef) {
      xb.depth?.occludableShaders.delete(this.shaderRef as unknown as xb.Shader);
    }
    super.dispose();
  }
}
