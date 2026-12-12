/**
 * MediaPipe Tasks Vision (PoseLandmarker, FaceLandmarker, HandLandmarker) cargado a demanda.
 * - El WASM se sirve desde la propia app (sin CDN, funciona offline con el PWA).
 * - Los modelos .task se descargan al primer uso y quedan en caché del service worker.
 * - Intenta GPU (WebGL) y si falla cae a CPU.
 * - Modo VIDEO con timestamps estrictamente crecientes por tarea (requisito de MediaPipe).
 */
import type {
  FaceLandmarker as FaceLandmarkerT,
  HandLandmarker as HandLandmarkerT,
  PoseLandmarker as PoseLandmarkerT,
} from '@mediapipe/tasks-vision';
import wasmLoaderPath from '@mediapipe/tasks-vision/vision_wasm_internal.js?url';
import wasmBinaryPath from '@mediapipe/tasks-vision/vision_wasm_internal.wasm?url';
import type { FaceResult, HandResult, PoseResult } from '../core/types';
import { boxFromLandmarks } from '../geometry/geometry';
import type { ModelCatalog } from './catalog';

type Task = 'pose' | 'face' | 'hands';
/** WASM servido desde la propia app (también lo usa el monitor de conductor). */
export const fileset = { wasmLoaderPath, wasmBinaryPath };

let lib: Promise<typeof import('@mediapipe/tasks-vision')> | null = null;
export const loadLib = () => (lib ??= import('@mediapipe/tasks-vision'));

export class MediaPipeHub {
  private pose: PoseLandmarkerT | null = null;
  private face: FaceLandmarkerT | null = null;
  private hands: HandLandmarkerT | null = null;
  private loading = new Map<Task, Promise<boolean>>();
  private lastTs: Record<Task, number> = { pose: -1, face: -1, hands: -1 };
  errors: Partial<Record<Task, string>> = {};
  delegate: Partial<Record<Task, 'GPU' | 'CPU'>> = {};

  constructor(private catalog: ModelCatalog) {}

  has(t: Task) {
    return t === 'pose' ? !!this.pose : t === 'face' ? !!this.face : !!this.hands;
  }

  ensure(t: Task): Promise<boolean> {
    if (this.has(t)) return Promise.resolve(true);
    let p = this.loading.get(t);
    if (!p) {
      p = this.create(t).finally(() => this.loading.delete(t));
      this.loading.set(t, p);
    }
    return p;
  }

  private async create(t: Task): Promise<boolean> {
    const mp = await loadLib();
    const url = this.catalog.mediapipe[t].url;
    for (const delegate of ['GPU', 'CPU'] as const) {
      try {
        const baseOptions = { modelAssetPath: url, delegate };
        if (t === 'pose') {
          this.pose = await mp.PoseLandmarker.createFromOptions(fileset, {
            baseOptions,
            runningMode: 'VIDEO',
            numPoses: 4,
            minPoseDetectionConfidence: 0.5,
            minPosePresenceConfidence: 0.5,
            minTrackingConfidence: 0.5,
          });
        } else if (t === 'face') {
          this.face = await mp.FaceLandmarker.createFromOptions(fileset, {
            baseOptions,
            runningMode: 'VIDEO',
            numFaces: 2,
            outputFaceBlendshapes: true,
            outputFacialTransformationMatrixes: false,
            minFaceDetectionConfidence: 0.5,
            minTrackingConfidence: 0.5,
          });
        } else {
          this.hands = await mp.HandLandmarker.createFromOptions(fileset, {
            baseOptions,
            runningMode: 'VIDEO',
            numHands: 4,
            minHandDetectionConfidence: 0.5,
            minTrackingConfidence: 0.5,
          });
        }
        this.delegate[t] = delegate;
        delete this.errors[t];
        return true;
      } catch (err) {
        this.errors[t] = (err as Error).message || String(err);
      }
    }
    return false;
  }

  private ts(t: Task, now: number) {
    const v = Math.max(Math.round(now), this.lastTs[t] + 1);
    this.lastTs[t] = v;
    return v;
  }

  detectPose(frame: HTMLCanvasElement, now: number): PoseResult[] {
    if (!this.pose) return [];
    const r = this.pose.detectForVideo(frame, this.ts('pose', now));
    return (r.landmarks || []).map((lms) => {
      const landmarks = lms.map((l) => ({ x: l.x, y: l.y, z: l.z, visibility: l.visibility }));
      const vis = landmarks.map((l) => l.visibility ?? 1);
      return {
        landmarks,
        box: boxFromLandmarks(landmarks, 0.3),
        score: vis.reduce((a, b) => a + b, 0) / Math.max(1, vis.length),
      };
    });
  }

  detectFaces(frame: HTMLCanvasElement, now: number): FaceResult[] {
    if (!this.face) return [];
    const r = this.face.detectForVideo(frame, this.ts('face', now));
    return (r.faceLandmarks || []).map((lms, i) => {
      const blend: Record<string, number> = {};
      r.faceBlendshapes?.[i]?.categories?.forEach((c) => {
        blend[c.categoryName] = c.score;
      });
      const landmarks = lms.map((l) => ({ x: l.x, y: l.y, z: l.z }));
      return { landmarks, blendshapes: blend, box: boxFromLandmarks(landmarks) };
    });
  }

  detectHands(frame: HTMLCanvasElement, now: number): HandResult[] {
    if (!this.hands) return [];
    const r = this.hands.detectForVideo(frame, this.ts('hands', now));
    return (r.landmarks || []).map((lms, i) => {
      const h = r.handedness?.[i]?.[0];
      const landmarks = lms.map((l) => ({ x: l.x, y: l.y, z: l.z }));
      return {
        landmarks,
        handedness: (h?.categoryName as HandResult['handedness']) || 'Unknown',
        score: h?.score ?? 0,
        box: boxFromLandmarks(landmarks),
      };
    });
  }

  dispose() {
    this.pose?.close();
    this.face?.close();
    this.hands?.close();
    this.pose = this.face = this.hands = null;
  }
}

/** Conexiones del esqueleto BlazePose (33 puntos) para dibujar. */
export const POSE_EDGES: [number, number][] = [
  [11, 12], [11, 13], [13, 15], [12, 14], [14, 16], [11, 23], [12, 24], [23, 24],
  [23, 25], [25, 27], [24, 26], [26, 28], [27, 31], [28, 32], [0, 11], [0, 12],
];

export const POSE = {
  nose: 0, lShoulder: 11, rShoulder: 12, lElbow: 13, rElbow: 14, lWrist: 15, rWrist: 16,
  lHip: 23, rHip: 24, lKnee: 25, rKnee: 26, lAnkle: 27, rAnkle: 28,
} as const;
