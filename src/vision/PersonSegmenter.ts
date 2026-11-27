import { FilesetResolver, ImageSegmenter } from '@mediapipe/tasks-vision';
import * as THREE from 'three';

const MODEL_URL =
  'https://storage.googleapis.com/mediapipe-models/image_segmenter/selfie_multiclass_256x256/float32/latest/selfie_multiclass_256x256.tflite';

export type SegmenterState = 'idle' | 'loading' | 'ready' | 'error';

export class PersonSegmenter {
  private segmenter: ImageSegmenter | null = null;
  private state: SegmenterState = 'idle';
  private initPromise: Promise<boolean> | null = null;
  private maskWidth = 256;
  private maskHeight = 256;
  private maskBuffer = new Uint8Array(256 * 256);
  private maskTexture: THREE.DataTexture;
  private lastVideoTime = -1;
  private lastRunMs = 0;
  private minIntervalMs = 28; // ~35fps cap so XR render loop stays buttery smooth
  private temporalAlpha = 0.65; // Temporal EMA blend to suppress edge jitter
  private processedFrames = 0;
  private emptyMaskStreak = 0;
  private hasValidForeground = false;

  constructor() {
    this.maskBuffer.fill(255);
    this.maskTexture = new THREE.DataTexture(
      this.maskBuffer,
      this.maskWidth,
      this.maskHeight,
      THREE.RedFormat,
      THREE.UnsignedByteType,
    );
    this.maskTexture.unpackAlignment = 1;
    this.maskTexture.minFilter = THREE.LinearFilter;
    this.maskTexture.magFilter = THREE.LinearFilter;
    this.maskTexture.wrapS = THREE.ClampToEdgeWrapping;
    this.maskTexture.wrapT = THREE.ClampToEdgeWrapping;
    this.maskTexture.flipY = true;
    this.maskTexture.needsUpdate = true;
  }

  getState(): SegmenterState {
    return this.state;
  }

  getMaskTexture(): THREE.DataTexture {
    return this.maskTexture;
  }

  getMaskSize(): { width: number; height: number } {
    return { width: this.maskWidth, height: this.maskHeight };
  }

  getMaskData(): Uint8Array {
    return this.maskBuffer;
  }

  /**
   * Returns 1 when segmentation is ready and actively detecting foreground pixels,
   * or 0 when still loading / no person detected so the caller video never vanishes.
   */
  getMaskBlendTarget(): number {
    if (this.state !== 'ready' || this.processedFrames === 0 || !this.hasValidForeground) {
      return 0;
    }
    return 1;
  }

  async init(): Promise<boolean> {
    if (this.state === 'ready') return true;
    if (this.initPromise) return this.initPromise;

    this.state = 'loading';
    this.initPromise = (async () => {
      const isMobile =
        typeof navigator !== 'undefined' &&
        /Android|iPhone|iPad|iPod|Mobile/i.test(navigator.userAgent);

      const loadWithWasmBase = async (wasmBase: string): Promise<ImageSegmenter> => {
        const vision = await FilesetResolver.forVisionTasks(wasmBase);
        // Mobile WebGL2 contexts often fail or return blank confidence masks under MediaPipe GPU delegate
        if (!isMobile) {
          try {
            return await ImageSegmenter.createFromOptions(vision, {
              baseOptions: {
                modelAssetPath: MODEL_URL,
                delegate: 'GPU',
              },
              runningMode: 'VIDEO',
              outputConfidenceMasks: true,
              outputCategoryMask: false,
            });
          } catch {
            // Fall through to CPU delegate
          }
        }
        return await ImageSegmenter.createFromOptions(vision, {
          baseOptions: {
            modelAssetPath: MODEL_URL,
            delegate: 'CPU',
          },
          runningMode: 'VIDEO',
          outputConfidenceMasks: true,
          outputCategoryMask: false,
        });
      };

      try {
        try {
          this.segmenter = await loadWithWasmBase('/mediapipe-wasm');
        } catch {
          this.segmenter = await loadWithWasmBase(
            'https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.34/wasm',
          );
        }
        this.state = 'ready';
        return true;
      } catch (err) {
        console.warn('MediaPipe ImageSegmenter failed to initialize, falling back to key shader:', err);
        this.state = 'error';
        return false;
      }
    })();

    return this.initPromise;
  }

  /**
   * Processes the current frame from `video` if ready and throttled interval has elapsed.
   * Returns true if the mask texture was updated.
   */
  processVideoFrame(video: HTMLVideoElement, nowMs: number = performance.now()): boolean {
    if (this.state !== 'ready' || !this.segmenter) return false;
    if (video.readyState < 2 || video.videoWidth === 0 || video.videoHeight === 0) return false;
    if (video.currentTime === this.lastVideoTime) return false;
    if (nowMs - this.lastRunMs < this.minIntervalMs) return false;

    this.lastVideoTime = video.currentTime;
    this.lastRunMs = nowMs;

    let updated = false;
    try {
      this.segmenter.segmentForVideo(video, nowMs, (result) => {
        const bgMask = result.confidenceMasks?.[0];
        if (!bgMask) return;

        const w = bgMask.width;
        const h = bgMask.height;
        if (w !== this.maskWidth || h !== this.maskHeight) {
          this.maskWidth = w;
          this.maskHeight = h;
          this.maskBuffer = new Uint8Array(w * h);
          this.maskTexture.dispose();
          this.maskTexture = new THREE.DataTexture(
            this.maskBuffer,
            w,
            h,
            THREE.RedFormat,
            THREE.UnsignedByteType,
          );
          this.maskTexture.unpackAlignment = 1;
          this.maskTexture.minFilter = THREE.LinearFilter;
          this.maskTexture.magFilter = THREE.LinearFilter;
          this.maskTexture.wrapS = THREE.ClampToEdgeWrapping;
          this.maskTexture.wrapT = THREE.ClampToEdgeWrapping;
          this.maskTexture.flipY = true;
        }

        const bgConf = bgMask.getAsFloat32Array();
        const len = Math.min(bgConf.length, this.maskBuffer.length);
        const alpha = this.temporalAlpha;
        const invAlpha = 1 - alpha;
        let fgPixels = 0;

        for (let i = 0; i < len; i++) {
          // Class 0 is background probability; foreground = 1 - background
          const fg = 1.0 - bgConf[i];
          if (fg > 0.28) fgPixels += 1;
          const targetByte = fg <= 0 ? 0 : fg >= 1 ? 255 : (fg * 255) | 0;
          this.maskBuffer[i] = (this.maskBuffer[i] * invAlpha + targetByte * alpha) | 0;
        }

        this.processedFrames += 1;
        const coverage = len > 0 ? fgPixels / len : 0;
        if (coverage >= 0.008) {
          this.emptyMaskStreak = 0;
          this.hasValidForeground = true;
        } else {
          this.emptyMaskStreak += 1;
          if (this.emptyMaskStreak >= 8) {
            this.hasValidForeground = false;
          }
        }

        this.maskTexture.needsUpdate = true;
        updated = true;
      });
    } catch {
      // Skip occasional frame sync error
    }

    return updated;
  }

  dispose(): void {
    this.maskTexture.dispose();
    if (this.segmenter) {
      this.segmenter.close();
      this.segmenter = null;
    }
    this.state = 'idle';
    this.initPromise = null;
    this.processedFrames = 0;
    this.emptyMaskStreak = 0;
    this.hasValidForeground = false;
  }
}
