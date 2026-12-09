/**
 * Cámara segura para operación continua en celular/web:
 *  - getUserMedia con cámara trasera por defecto y resolución razonable;
 *  - reconexión automática con backoff si la pista se corta (otra app tomó la cámara, el SO la
 *    suspendió, se desconectó una webcam USB) o si el video se congela;
 *  - Wake Lock de pantalla con re-adquisición al volver a la pestaña (visibilitychange);
 *  - lectura de batería/carga y de presión de cómputo (si el navegador lo soporta) para que el
 *    muestreo baje el ritmo y el equipo no se caliente.
 */

export type CameraState = 'idle' | 'starting' | 'live' | 'reconnecting' | 'error';

export interface CameraStatus {
  state: CameraState;
  error: string | null;
  attempts: number;
  width: number;
  height: number;
  deviceLabel: string | null;
  wakeLock: boolean;
}

export interface CameraOptions {
  deviceId?: string | null;
  facingMode?: 'environment' | 'user';
  idealWidth?: number;
  idealHeight?: number;
  frameRate?: number;
}

const MAX_BACKOFF_MS = 15_000;

export function cameraErrorMessage(err: unknown): string {
  const e = err as { name?: string; message?: string };
  switch (e?.name) {
    case 'NotAllowedError':
      return 'Permiso de cámara denegado. Actívalo en los ajustes del navegador.';
    case 'NotFoundError':
    case 'OverconstrainedError':
      return 'No se encontró una cámara compatible en este dispositivo.';
    case 'NotReadableError':
      return 'La cámara está siendo usada por otra aplicación.';
    case 'SecurityError':
      return 'La cámara solo funciona en HTTPS.';
    default:
      return `No se pudo abrir la cámara: ${e?.message || String(err)}`;
  }
}

const isFatal = (err: unknown) => ['NotAllowedError', 'SecurityError'].includes((err as { name?: string })?.name ?? '');

export class CameraManager {
  private stream: MediaStream | null = null;
  private wakeLock: WakeLockSentinel | null = null;
  private wantWake = false;
  private stopped = true;
  private retryTimer: ReturnType<typeof setTimeout> | null = null;
  private watchdog: ReturnType<typeof setInterval> | null = null;
  private lastTime = -1;
  private frozenTicks = 0;
  private status: CameraStatus = {
    state: 'idle',
    error: null,
    attempts: 0,
    width: 0,
    height: 0,
    deviceLabel: null,
    wakeLock: false,
  };
  private listeners = new Set<(s: CameraStatus) => void>();
  private readonly video: HTMLVideoElement;
  private opts: CameraOptions;

  /** Pista de video actual (para zoom / linterna); null si la cámara no está abierta. */
  getTrack(): MediaStreamTrack | null {
    return this.stream?.getVideoTracks()[0] ?? null;
  }

  constructor(video: HTMLVideoElement, opts: CameraOptions = {}) {
    this.video = video;
    this.opts = opts;
    this.onVisibility = this.onVisibility.bind(this);
    this.onDeviceChange = this.onDeviceChange.bind(this);
  }

  subscribe(fn: (s: CameraStatus) => void) {
    this.listeners.add(fn);
    fn(this.status);
    return () => this.listeners.delete(fn);
  }

  get current() {
    return this.status;
  }

  private set(p: Partial<CameraStatus>) {
    this.status = { ...this.status, ...p };
    this.listeners.forEach((l) => l(this.status));
  }

  async start(opts?: CameraOptions) {
    if (opts) this.opts = { ...this.opts, ...opts };
    this.stopped = false;
    this.wantWake = true;
    document.addEventListener('visibilitychange', this.onVisibility);
    navigator.mediaDevices?.addEventListener?.('devicechange', this.onDeviceChange);
    await this.open();
    await this.acquireWakeLock();
    this.startWatchdog();
  }

  stop() {
    this.stopped = true;
    this.wantWake = false;
    if (this.retryTimer) clearTimeout(this.retryTimer);
    if (this.watchdog) clearInterval(this.watchdog);
    this.retryTimer = null;
    this.watchdog = null;
    document.removeEventListener('visibilitychange', this.onVisibility);
    navigator.mediaDevices?.removeEventListener?.('devicechange', this.onDeviceChange);
    this.closeStream();
    this.wakeLock?.release().catch(() => undefined);
    this.wakeLock = null;
    this.set({ state: 'idle', error: null, attempts: 0, wakeLock: false });
  }

  private closeStream() {
    this.stream?.getTracks().forEach((t) => {
      t.onended = null;
      t.stop();
    });
    this.stream = null;
    try {
      this.video.srcObject = null;
    } catch {
      /* el elemento pudo desmontarse */
    }
  }

  private async open() {
    if (this.stopped) return;
    if (!navigator.mediaDevices?.getUserMedia) {
      this.set({ state: 'error', error: 'Este navegador no permite usar la cámara (se requiere HTTPS).' });
      return;
    }
    this.set({ state: this.status.attempts ? 'reconnecting' : 'starting' });
    this.closeStream();
    const { deviceId, facingMode = 'environment', idealWidth = 1280, idealHeight = 720, frameRate = 30 } = this.opts;
    const video: MediaTrackConstraints = {
      width: { ideal: idealWidth },
      height: { ideal: idealHeight },
      frameRate: { ideal: frameRate, max: 30 },
      ...(deviceId ? { deviceId: { exact: deviceId } } : { facingMode: { ideal: facingMode } }),
    };
    try {
      let stream: MediaStream;
      try {
        stream = await navigator.mediaDevices.getUserMedia({ video, audio: false });
      } catch (err) {
        // Si el dispositivo elegido ya no existe, se vuelve a la cámara por defecto
        if (deviceId && (err as { name?: string }).name === 'OverconstrainedError') {
          stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: facingMode } }, audio: false });
        } else throw err;
      }
      if (this.stopped) {
        stream.getTracks().forEach((t) => t.stop());
        return;
      }
      this.stream = stream;
      const track = stream.getVideoTracks()[0];
      track.onended = () => this.scheduleReconnect('La cámara se desconectó');
      this.video.srcObject = stream;
      this.video.muted = true;
      this.video.playsInline = true;
      await this.video.play().catch(() => undefined);
      const s = track.getSettings();
      this.lastTime = -1;
      this.frozenTicks = 0;
      this.set({
        state: 'live',
        error: null,
        attempts: 0,
        width: s.width || this.video.videoWidth,
        height: s.height || this.video.videoHeight,
        deviceLabel: track.label || null,
      });
    } catch (err) {
      if (isFatal(err)) {
        this.set({ state: 'error', error: cameraErrorMessage(err) });
        return;
      }
      this.scheduleReconnect(cameraErrorMessage(err));
    }
  }

  private scheduleReconnect(reason: string) {
    if (this.stopped || this.retryTimer) return;
    const attempts = this.status.attempts + 1;
    const delay = Math.min(MAX_BACKOFF_MS, 500 * 2 ** Math.min(attempts, 5)) + Math.random() * 300;
    this.set({ state: 'reconnecting', error: reason, attempts });
    this.retryTimer = setTimeout(() => {
      this.retryTimer = null;
      // Con la pestaña oculta no se reabre (el navegador lo bloquea); se reabre al volver
      if (document.visibilityState === 'visible') this.open();
    }, delay);
  }

  /** Detecta video congelado (la pista sigue "viva" pero no llegan cuadros). */
  private startWatchdog() {
    if (this.watchdog) clearInterval(this.watchdog);
    this.watchdog = setInterval(() => {
      if (this.stopped || this.status.state !== 'live' || document.visibilityState !== 'visible') return;
      const t = this.video.currentTime;
      if (t === this.lastTime) this.frozenTicks += 1;
      else this.frozenTicks = 0;
      this.lastTime = t;
      const track = this.stream?.getVideoTracks()[0];
      if (!track || track.readyState === 'ended' || this.frozenTicks >= 3) {
        this.frozenTicks = 0;
        this.scheduleReconnect('El video se congeló; reconectando');
      }
    }, 2000);
  }

  private async acquireWakeLock() {
    if (!this.wantWake || !('wakeLock' in navigator) || document.visibilityState !== 'visible') return;
    try {
      this.wakeLock = await navigator.wakeLock.request('screen');
      this.set({ wakeLock: true });
      this.wakeLock.addEventListener('release', () => {
        this.wakeLock = null;
        this.set({ wakeLock: false });
      });
    } catch {
      this.set({ wakeLock: false });
    }
  }

  private onVisibility() {
    if (this.stopped || document.visibilityState !== 'visible') return;
    // El SO libera el Wake Lock al ocultar la pestaña: se vuelve a pedir
    if (!this.wakeLock) this.acquireWakeLock();
    const track = this.stream?.getVideoTracks()[0];
    if (!track || track.readyState === 'ended' || this.status.state !== 'live') {
      if (this.retryTimer) clearTimeout(this.retryTimer);
      this.retryTimer = null;
      this.open();
    } else if (this.video.paused) {
      this.video.play().catch(() => undefined);
    }
  }

  private onDeviceChange() {
    const track = this.stream?.getVideoTracks()[0];
    if (!this.stopped && (!track || track.readyState === 'ended')) this.scheduleReconnect('Cambió la cámara conectada');
  }

  static async listDevices(): Promise<MediaDeviceInfo[]> {
    try {
      const all = await navigator.mediaDevices.enumerateDevices();
      return all.filter((d) => d.kind === 'videoinput');
    } catch {
      return [];
    }
  }
}

// ------------------------------------------------------------------------- Condición térmica
export interface DeviceCondition {
  charging: boolean | null;
  battery: number | null;
  pressure: 'nominal' | 'fair' | 'serious' | 'critical' | null;
}

interface BatteryLike extends EventTarget {
  charging: boolean;
  level: number;
}

/** Observa batería/carga y presión de CPU (Compute Pressure API) si existen. */
export function watchDeviceCondition(cb: (c: DeviceCondition) => void): () => void {
  const cond: DeviceCondition = { charging: null, battery: null, pressure: null };
  let battery: BatteryLike | null = null;
  let observer: { disconnect(): void } | null = null;
  const emit = () => cb({ ...cond });
  const onBattery = () => {
    if (!battery) return;
    cond.charging = battery.charging;
    cond.battery = Math.round(battery.level * 100);
    emit();
  };
  const nav = navigator as Navigator & { getBattery?: () => Promise<BatteryLike> };
  nav
    .getBattery?.()
    .then((b) => {
      battery = b;
      b.addEventListener('chargingchange', onBattery);
      b.addEventListener('levelchange', onBattery);
      onBattery();
    })
    .catch(() => undefined);

  const PO = (globalThis as unknown as {
    PressureObserver?: new (cb: (records: { state: DeviceCondition['pressure'] }[]) => void) => {
      observe(source: string, opts?: { sampleInterval?: number }): Promise<void>;
      disconnect(): void;
    };
  }).PressureObserver;
  if (PO) {
    try {
      const po = new PO((records) => {
        const last = records[records.length - 1];
        if (last) {
          cond.pressure = last.state;
          emit();
        }
      });
      po.observe('cpu', { sampleInterval: 2000 }).catch(() => undefined);
      observer = po;
    } catch {
      observer = null;
    }
  }
  return () => {
    battery?.removeEventListener('chargingchange', onBattery);
    battery?.removeEventListener('levelchange', onBattery);
    observer?.disconnect();
  };
}
