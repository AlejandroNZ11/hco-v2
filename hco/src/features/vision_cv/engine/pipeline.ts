/**
 * Motor común de Visión por Computadora. Une:
 *   cámara (video) → muestreo adaptativo → captura escalada en canvas → inferencia (local/remota)
 *   → módulo → confirmación por persistencia → cooldown → evidencia → Dexie → sync.
 *
 * Un solo frame en vuelo a la vez (nunca se encolan frames: si el equipo es lento se baja el FPS).
 */
import type { SiteConfig } from '../config/schema';
import { visionDb } from '../core/db';
import type {
  Annotation,
  CameraConfig,
  ConfirmSpec,
  EventCandidate,
  InferenceBackend,
  InferenceCapabilities,
  InferenceRequest,
  ModuleId,
  ModuleRuntime,
  VisionEventRecord,
  VisionModuleDef,
} from '../core/types';
import { createBackend } from '../inference/backends';
import { recordEvent } from '../sync/eventStore';
import { watchDeviceCondition, type DeviceCondition } from './camera';
import { ConfirmationGate, CooldownRegistry } from './confirmation';
import { buildEvidence } from './evidence';
import { HEARTBEAT_MS, publishCameraStatus } from './heartbeat';
import { captureFrame, FrameSampler } from './sampler';

export type PipelinePhase = 'idle' | 'loading' | 'running' | 'error';

export interface ConfirmingItem {
  key: string;
  label: string;
  progress: number;
}

export interface PipelineState {
  phase: PipelinePhase;
  message: string | null;
  warnings: string[];
  fps: number;
  ms: number;
  throttle: string | null;
  backend: 'local' | 'remote';
  summary: Record<string, unknown>;
  confirming: ConfirmingItem[];
  frameSize: [number, number];
  device: DeviceCondition;
  framesProcessed: number;
}

export interface FrameOutput {
  annotations: Annotation[];
  width: number;
  height: number;
}

export interface PipelineOptions {
  video: HTMLVideoElement;
  def: VisionModuleDef<unknown>;
  site: SiteConfig;
  camera: CameraConfig;
  onState: (s: PipelineState) => void;
  onFrame: (f: FrameOutput) => void;
  onEvent: (rec: VisionEventRecord) => void;
}

const ERRORS_BEFORE_RELOAD = 3;

function mergedRequest(base: InferenceRequest, extra: InferenceRequest): InferenceRequest {
  return {
    detectors: [...new Set([...(base.detectors ?? []), ...(extra.detectors ?? [])])],
    pose: base.pose || extra.pose,
    face: base.face || extra.face,
    hands: base.hands || extra.hands,
    minScore: extra.minScore ?? base.minScore,
  };
}

export class VisionPipeline {
  private o: PipelineOptions;
  private backend: InferenceBackend | null = null;
  private runtime: ModuleRuntime | null = null;
  private caps: InferenceCapabilities | null = null;
  private gate = new ConfirmationGate();
  private cooldown = new CooldownRegistry();
  private specs = new Map<string, { spec: ConfirmSpec; label: string }>();
  private sampler: FrameSampler;
  private frame = document.createElement('canvas');
  private timer: ReturnType<typeof setTimeout> | null = null;
  private hbTimer: ReturnType<typeof setInterval> | null = null;
  private stopCond: (() => void) | null = null;
  private alive = false;
  private busy = false;
  private consecutiveErrors = 0;
  private lastStateEmit = 0;
  private generation = 0;
  private state: PipelineState;

  constructor(o: PipelineOptions) {
    this.o = o;
    this.sampler = new FrameSampler(o.site.captura);
    this.state = {
      phase: 'idle',
      message: null,
      warnings: [],
      fps: 0,
      ms: 0,
      throttle: null,
      backend: 'local',
      summary: {},
      confirming: [],
      frameSize: [0, 0],
      device: { charging: null, battery: null, pressure: null },
      framesProcessed: 0,
    };
  }

  get moduleId(): ModuleId {
    return this.o.def.id;
  }

  private emit(p: Partial<PipelineState>, force = false) {
    this.state = { ...this.state, ...p };
    const now = performance.now();
    if (force || now - this.lastStateEmit > 400) {
      this.lastStateEmit = now;
      this.o.onState(this.state);
    }
  }

  private moduleConfig() {
    return this.o.site.modulos[this.o.def.id];
  }

  async start() {
    this.alive = true;
    const gen = ++this.generation;
    this.emit({ phase: 'loading', message: 'Cargando modelos…', warnings: [] }, true);
    await this.cooldown.load();
    this.stopCond = watchDeviceCondition((c) => {
      this.sampler.setCondition(c);
      this.emit({ device: c });
    });
    try {
      this.backend = createBackend(this.o.site.captura.motor);
      await this.prepareRuntime();
      if (!this.alive || gen !== this.generation) return;
      this.emit({ phase: 'running', message: null, backend: this.backend.kind }, true);
      this.heartbeat('online');
      this.hbTimer = setInterval(() => this.heartbeat(this.state.phase === 'error' ? 'error' : 'online'), HEARTBEAT_MS);
      this.loop();
    } catch (err) {
      this.emit({ phase: 'error', message: (err as Error).message || String(err) }, true);
      this.heartbeat('error', (err as Error).message);
    }
  }

  private async prepareRuntime() {
    const def = this.o.def;
    const base: InferenceRequest = {
      detectors: def.requirements.detectors,
      pose: def.requirements.pose,
      face: def.requirements.face,
      hands: def.requirements.hands,
      minScore: this.o.site.captura.umbral_deteccion,
    };
    this.caps = await this.backend!.prepare(base);
    this.runtime?.dispose();
    this.runtime = await def.create({ config: this.moduleConfig(), camera: this.o.camera, capabilities: this.caps });
    this.gate.clear();
    this.specs.clear();
    this.emit({ warnings: [...this.caps.warnings, ...this.runtime.warnings] }, true);
  }

  /** Cambia cámara/configuración sin recargar modelos. */
  async reconfigure(site: SiteConfig, camera: CameraConfig) {
    this.o = { ...this.o, site, camera };
    this.sampler.configure(site.captura);
    if (!this.backend) return;
    try {
      await this.prepareRuntime();
    } catch (err) {
      this.emit({ phase: 'error', message: (err as Error).message }, true);
    }
  }

  async command(name: string, payload?: unknown) {
    await this.runtime?.command?.(name, payload);
  }

  private loop = () => {
    if (!this.alive) return;
    const now = performance.now();
    if (!this.busy && this.sampler.due(now)) {
      this.sampler.mark(now);
      this.busy = true;
      this.tick(now)
        .catch((err) => this.onTickError(err))
        .finally(() => {
          this.busy = false;
        });
    }
    this.timer = setTimeout(this.loop, 20);
  };

  private async onTickError(err: unknown) {
    this.consecutiveErrors += 1;
    const msg = (err as Error)?.message || String(err);
    console.warn('[vision] error en frame', err);
    this.emit({ message: `Error: ${msg}` }, true);
    if (this.consecutiveErrors >= ERRORS_BEFORE_RELOAD && this.backend) {
      // El worker pudo morir (memoria en celular): se recarga el motor sin detener la cámara
      this.consecutiveErrors = 0;
      try {
        this.emit({ phase: 'loading', message: 'Reiniciando motor de IA…' }, true);
        this.backend.dispose();
        this.backend = createBackend(this.o.site.captura.motor);
        await this.prepareRuntime();
        this.emit({ phase: 'running', message: null }, true);
      } catch (e2) {
        this.emit({ phase: 'error', message: (e2 as Error).message }, true);
        this.heartbeat('error', (e2 as Error).message);
      }
    }
  }

  private async tick(now: number) {
    const rt = this.runtime;
    const backend = this.backend;
    if (!rt || !backend) return;
    if (!captureFrame(this.o.video, this.frame, this.o.site.captura.lado_analisis)) return;
    const t0 = performance.now();
    const wallClock = Date.now();
    const req = mergedRequest(
      { detectors: [], minScore: this.o.site.captura.umbral_deteccion },
      rt.request(now),
    );
    const inference = await backend.infer(this.frame, now, req);
    if (!this.alive || rt !== this.runtime) return;
    const result = await rt.process({
      canvas: this.frame,
      width: this.frame.width,
      height: this.frame.height,
      now,
      wallClock,
      inference,
      camera: this.o.camera,
    });
    if (!this.alive || rt !== this.runtime) return;
    this.o.onFrame({ annotations: result.annotations, width: this.frame.width, height: this.frame.height });
    await this.handleCandidates(result.candidates, result.annotations, now, wallClock);
    this.gate.sweep(now);
    const ms = performance.now() - t0;
    this.sampler.report(ms);
    this.consecutiveErrors = 0;
    this.emit({
      phase: 'running',
      message: null,
      fps: this.sampler.effectiveFps,
      ms: this.sampler.avgMs,
      throttle: this.sampler.reason,
      backend: backend.kind,
      summary: result.summary,
      frameSize: [this.frame.width, this.frame.height],
      confirming: this.gate.active(now, (k) => this.specs.get(k)?.spec).map((a) => ({
        key: a.key,
        label: this.specs.get(a.key)?.label ?? a.key,
        progress: a.progress,
      })),
      framesProcessed: this.state.framesProcessed + 1,
    });
  }

  private async handleCandidates(cands: EventCandidate[], annotations: Annotation[], now: number, wallClock: number) {
    const cam = this.o.camera;
    for (const c of cands) {
      const key = `${c.eventType}|${c.subject}`;
      if (c.confirm) this.specs.set(key, { spec: c.confirm, label: c.message });
      const g = this.gate.observe(key, now, c.confirm);
      if (!g.confirmed) continue;
      if (!this.cooldown.canEmit(cam.id, c.eventType, c.subject, wallClock)) {
        // Sigue la condición pero hay cooldown: se rearma para emitir cuando termine
        this.gate.rearm(key);
        continue;
      }
      this.cooldown.mark(cam.id, c.eventType, c.subject, c.cooldown, wallClock);
      await this.persist(c, annotations, wallClock, g.elapsedMs);
    }
  }

  private async persist(c: EventCandidate, annotations: Annotation[], wallClock: number, confirmedMs: number) {
    const cap = this.o.site.captura;
    try {
      const evidence = await buildEvidence(this.frame, annotations, c, this.o.camera, wallClock, {
        maxSide: cap.lado_evidencia,
        format: cap.formato,
        quality: cap.calidad,
      });
      const rec = await recordEvent({
        module: this.o.def.id,
        camera: this.o.camera,
        candidate: {
          ...c,
          metadata: {
            ...c.metadata,
            confirm_ms: Math.round(confirmedMs),
            fps: this.sampler.effectiveFps,
            frame: [this.frame.width, this.frame.height],
          },
        },
        evidence,
        wallClock,
        engine: this.backend?.kind ?? 'local',
      });
      this.o.onEvent(rec);
    } catch (err) {
      console.error('[vision] no se pudo guardar el evento', err);
      this.emit({ message: `No se pudo guardar un evento: ${(err as Error).message}` }, true);
    }
  }

  private async heartbeat(estado: 'online' | 'offline' | 'error' | 'paused', mensaje: string | null = null) {
    const pendientes = await visionDb.eventos.where('sync_status').anyOf('pending', 'syncing', 'error').count().catch(() => 0);
    await publishCameraStatus({
      camera_id: this.o.camera.id,
      module: this.o.def.id,
      estado,
      fps: this.state.fps,
      ms_inferencia: this.state.ms,
      pendientes,
      bateria: this.state.device.battery,
      cargando: this.state.device.charging,
      throttle: this.state.throttle,
      mensaje,
    });
  }

  async stop() {
    if (!this.alive) return;
    this.alive = false;
    this.generation += 1;
    if (this.timer) clearTimeout(this.timer);
    if (this.hbTimer) clearInterval(this.hbTimer);
    this.stopCond?.();
    // Último lote del módulo (p. ej. conteo acumulado) para no perder nada al detener
    const pending = this.runtime?.flush?.(this.o.camera) ?? [];
    const wall = Date.now();
    for (const c of pending) {
      await this.persist({ ...c, evidence: c.evidence ?? 'none' }, [], wall, 0);
    }
    this.runtime?.dispose();
    this.runtime = null;
    this.backend?.dispose();
    this.backend = null;
    this.gate.clear();
    this.emit({ phase: 'idle', confirming: [], message: null }, true);
    void this.heartbeat('offline');
  }
}
