import * as THREE from 'three';
import * as xb from 'xrblocks';

export type AmbientLightSource = 'camera' | 'xr-lighting' | 'remote-feed' | 'default';

export interface AmbientLightEstimate {
  roomLuminance: number;
  modelBrightness: number;
  shadowIntensity: number;
  shadowScale: number;
  tintColor: THREE.Color;
  source: AmbientLightSource;
}

const SAMPLE_SIZE = 24;
const SAMPLE_INTERVAL_MS = 180;

export class AmbientLightAnalyzer {
  private sampleCanvas: HTMLCanvasElement;
  private sampleCtx: CanvasRenderingContext2D | null;
  private lastSampleAt = 0;
  private captureInFlight = false;

  private estimate: AmbientLightEstimate = {
    roomLuminance: 0.58,
    modelBrightness: 0.96,
    shadowIntensity: 0.62,
    shadowScale: 1.0,
    tintColor: new THREE.Color(1, 1, 1),
    source: 'default',
  };

  private scratchTint = new THREE.Color(1, 1, 1);

  constructor() {
    this.sampleCanvas = document.createElement('canvas');
    this.sampleCanvas.width = SAMPLE_SIZE;
    this.sampleCanvas.height = SAMPLE_SIZE;
    this.sampleCtx = this.sampleCanvas.getContext('2d', { willReadFrequently: true });
  }

  getEstimate(): AmbientLightEstimate {
    return this.estimate;
  }

  update(
    remoteVideo: HTMLVideoElement | null,
    roomVideo?: HTMLVideoElement | null,
  ): AmbientLightEstimate {
    const now = performance.now();
    if (now - this.lastSampleAt < SAMPLE_INTERVAL_MS) {
      return this.estimate;
    }
    this.lastSampleAt = now;

    // 1. Sample WebXR Light Estimation if available & active
    const xrProbe = this.readXRLighting();

    // 2. Sample Phone Camera AR passthrough <video> directly when active
    if (
      roomVideo &&
      roomVideo.readyState >= 2 &&
      roomVideo.videoWidth > 0 &&
      this.sampleCtx
    ) {
      this.sampleCtx.drawImage(roomVideo, 0, 0, SAMPLE_SIZE, SAMPLE_SIZE);
      const imageData = this.sampleCtx.getImageData(0, 0, SAMPLE_SIZE, SAMPLE_SIZE);
      this.applyPixelSample(imageData.data, SAMPLE_SIZE, SAMPLE_SIZE, false, xrProbe, 'camera');
      return this.estimate;
    }

    // 3. Sample AR device environment camera (WebXR camera-access / simulator room camera)
    const deviceCamera = xb.core?.deviceCamera;
    if (deviceCamera?.loaded && !this.captureInFlight) {
      this.captureInFlight = true;
      void deviceCamera
        .captureSnapshot({
          outputFormat: 'imageData',
          width: SAMPLE_SIZE,
          height: SAMPLE_SIZE,
        })
        .then((imageData) => {
          if (imageData && imageData.data.length >= 4) {
            this.applyPixelSample(imageData.data, imageData.width, imageData.height, false, xrProbe, 'camera');
          } else if (xrProbe) {
            this.applyXRProbeOnly(xrProbe);
          }
        })
        .catch(() => {
          if (xrProbe) {
            this.applyXRProbeOnly(xrProbe);
          }
        })
        .finally(() => {
          this.captureInFlight = false;
        });
      return this.estimate;
    }

    // 4. If camera is unavailable, use WebXR light probe if active
    if (xrProbe) {
      this.applyXRProbeOnly(xrProbe);
      return this.estimate;
    }

    // 5. Fallback: sample outer background perimeter of active remote video feed
    if (
      remoteVideo &&
      remoteVideo.readyState >= 2 &&
      remoteVideo.videoWidth > 0 &&
      this.sampleCtx
    ) {
      this.sampleCtx.drawImage(remoteVideo, 0, 0, SAMPLE_SIZE, SAMPLE_SIZE);
      const imageData = this.sampleCtx.getImageData(0, 0, SAMPLE_SIZE, SAMPLE_SIZE);
      this.applyPixelSample(imageData.data, SAMPLE_SIZE, SAMPLE_SIZE, true, null, 'remote-feed');
    }

    return this.estimate;
  }

  private readXRLighting(): {
    luminance: number;
    shadowOpacity: number;
    color: THREE.Color;
  } | null {
    const lighting = xb.core?.lighting;
    if (!lighting) return null;

    const amb = lighting.ambientLight;
    const ambLuma = 0.2126 * amb.x + 0.7152 * amb.y + 0.0722 * amb.z;
    const dirIntensity = lighting.dirLight?.intensity ?? 0;

    if (ambLuma <= 0.005 && dirIntensity <= 0.01) {
      return null;
    }

    // Normalize typical WebXR SH ambient + directional intensity into [0..1]
    const normalizedLuma = THREE.MathUtils.clamp(ambLuma * 0.9 + dirIntensity * 0.12, 0.05, 1.0);
    const dirRatio = THREE.MathUtils.clamp(
      dirIntensity / Math.max(ambLuma + dirIntensity, 0.25),
      0,
      1,
    );
    const shadowOp = THREE.MathUtils.clamp(
      0.24 + normalizedLuma * 0.34 + dirRatio * 0.28,
      0.22,
      0.88,
    );

    const c = lighting.dirLight?.color ?? new THREE.Color(1, 1, 1);
    const maxCh = Math.max(c.r, c.g, c.b, 0.001);
    this.scratchTint.setRGB(
      THREE.MathUtils.lerp(1, THREE.MathUtils.clamp(c.r / maxCh, 0.86, 1.08), 0.25),
      THREE.MathUtils.lerp(1, THREE.MathUtils.clamp(c.g / maxCh, 0.86, 1.08), 0.25),
      THREE.MathUtils.lerp(1, THREE.MathUtils.clamp(c.b / maxCh, 0.86, 1.08), 0.25),
    );

    return {
      luminance: normalizedLuma,
      shadowOpacity: shadowOp,
      color: this.scratchTint,
    };
  }

  private applyXRProbeOnly(probe: {
    luminance: number;
    shadowOpacity: number;
    color: THREE.Color;
  }): void {
    this.estimate.roomLuminance = probe.luminance;
    this.estimate.modelBrightness = 0.46 + Math.pow(probe.luminance, 0.85) * 0.76;
    this.estimate.shadowIntensity = probe.shadowOpacity;
    this.estimate.shadowScale = THREE.MathUtils.clamp(1.12 - probe.luminance * 0.22, 0.88, 1.18);
    this.estimate.tintColor.copy(probe.color);
    this.estimate.source = 'xr-lighting';
  }

  private applyPixelSample(
    data: Uint8ClampedArray,
    width: number,
    height: number,
    borderOnly: boolean,
    xrProbe: { luminance: number; shadowOpacity: number; color: THREE.Color } | null,
    source: AmbientLightSource,
  ): void {
    let sumLuma = 0;
    let sumLumaSq = 0;
    let sumR = 0;
    let sumG = 0;
    let sumB = 0;
    let count = 0;

    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        if (borderOnly) {
          const onBorder = x <= 3 || x >= width - 4 || y <= 3;
          if (!onBorder) continue;
        }
        const idx = (y * width + x) * 4;
        const r = data[idx] / 255;
        const g = data[idx + 1] / 255;
        const b = data[idx + 2] / 255;
        const luma = 0.2126 * r + 0.7152 * g + 0.0722 * b;

        sumLuma += luma;
        sumLumaSq += luma * luma;
        sumR += r;
        sumG += g;
        sumB += b;
        count++;
      }
    }

    if (count === 0) return;

    const meanLuma = sumLuma / count;
    const variance = Math.max(0, sumLumaSq / count - meanLuma * meanLuma);
    const stdDev = Math.sqrt(variance);
    const directionalContrast = THREE.MathUtils.clamp(stdDev * 3.1, 0, 1);

    const fusedLuma = xrProbe
      ? THREE.MathUtils.lerp(meanLuma, xrProbe.luminance, 0.35)
      : meanLuma;

    const avgR = sumR / count;
    const avgG = sumG / count;
    const avgB = sumB / count;
    const maxCh = Math.max(avgR, avgG, avgB, 0.001);

    // Gentle white-balanced ambient tint so AR user blends into warm or cool room lighting
    const targetR = THREE.MathUtils.lerp(1, THREE.MathUtils.clamp(avgR / maxCh, 0.85, 1.08), 0.22);
    const targetG = THREE.MathUtils.lerp(1, THREE.MathUtils.clamp(avgG / maxCh, 0.85, 1.08), 0.22);
    const targetB = THREE.MathUtils.lerp(1, THREE.MathUtils.clamp(avgB / maxCh, 0.85, 1.08), 0.22);

    this.estimate.tintColor.setRGB(targetR, targetG, targetB);
    if (xrProbe) {
      this.estimate.tintColor.lerp(xrProbe.color, 0.35);
    }

    const baseShadow = THREE.MathUtils.clamp(
      0.22 + fusedLuma * 0.44 + directionalContrast * 0.22,
      0.20,
      0.88,
    );

    this.estimate.roomLuminance = fusedLuma;
    this.estimate.modelBrightness = 0.45 + Math.pow(fusedLuma, 0.85) * 0.78;
    this.estimate.shadowIntensity = xrProbe
      ? THREE.MathUtils.lerp(baseShadow, xrProbe.shadowOpacity, 0.4)
      : baseShadow;
    this.estimate.shadowScale = THREE.MathUtils.clamp(
      1.16 - directionalContrast * 0.24,
      0.88,
      1.18,
    );
    this.estimate.source = source;
  }
}
