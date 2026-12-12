/**
 * Alarma del monitor de conductor con Web Audio API (sin archivos de audio: funciona offline).
 *
 *  - distracción: pitido alto que alterna 1500 / 2000 Hz (como el winsound de 1200 Hz del Python,
 *    pero repetitivo mientras dure el rojo);
 *  - sueño: sirena que barre 650 → 1900 Hz con una segunda voz disonante, sin pausas: más intensa;
 *  - aviso (bostezo): dos tonos cortos, una sola vez.
 * Las ondas cuadrada + diente de sierra pasan por un saturador (tanh) y salen a escala completa:
 * es lo más fuerte que puede sonar el navegador; el volumen del equipo lo pone el conductor.
 * El AudioContext solo puede arrancar dentro de un gesto del usuario (política de autoplay):
 * por eso `desbloquear()` se llama en el clic de «Iniciar monitor».
 */

export type ModoAlarma = 'off' | 'distraccion' | 'sueno';

const CICLO: Record<Exclude<ModoAlarma, 'off'>, number> = { distraccion: 0.5, sueno: 0.6 };
const VIBRACION: Record<Exclude<ModoAlarma, 'off'>, number[]> = {
  distraccion: [250, 120, 250, 120, 250],
  sueno: [700, 120, 700, 120],
};

type AudioCtor = typeof AudioContext;

export class AlarmaConductor {
  private ctx: AudioContext | null = null;
  private puerta: GainNode | null = null;
  private oscA: OscillatorNode | null = null;
  private oscB: OscillatorNode | null = null;
  private modo: ModoAlarma = 'off';
  private siguiente = 0;
  private timer: ReturnType<typeof setInterval> | null = null;
  private vibTimer: ReturnType<typeof setInterval> | null = null;

  get activa() {
    return this.ctx?.state === 'running';
  }

  /** Crea/reanuda el audio. Llamar SIEMPRE dentro de un clic o toque, antes de cualquier await. */
  desbloquear(): Promise<void> {
    // iOS: que el modo silencio no apague la alarma (Safari 17+)
    const nav = navigator as Navigator & { audioSession?: { type: string } };
    if (nav.audioSession) {
      try {
        nav.audioSession.type = 'playback';
      } catch {
        /* sin soporte */
      }
    }
    if (!this.ctx) {
      const Ctor: AudioCtor | undefined = window.AudioContext ?? (window as unknown as { webkitAudioContext?: AudioCtor }).webkitAudioContext;
      if (!Ctor) return Promise.resolve();
      const ctx = new Ctor({ latencyHint: 'interactive' });
      const oscA = ctx.createOscillator();
      const oscB = ctx.createOscillator();
      oscA.type = 'square';
      oscB.type = 'sawtooth';
      const gA = ctx.createGain();
      const gB = ctx.createGain();
      gA.gain.value = 0.6;
      gB.gain.value = 0.45;
      const puerta = ctx.createGain();
      puerta.gain.value = 0;
      const sat = ctx.createWaveShaper();
      const n = 1024;
      const curva = new Float32Array(n);
      for (let i = 0; i < n; i++) curva[i] = Math.tanh(((i / (n - 1)) * 2 - 1) * 4);
      sat.curve = curva;
      const salida = ctx.createGain();
      salida.gain.value = 0.98;
      oscA.connect(gA).connect(puerta);
      oscB.connect(gB).connect(puerta);
      puerta.connect(sat).connect(salida).connect(ctx.destination);
      oscA.start();
      oscB.start();
      this.ctx = ctx;
      this.puerta = puerta;
      this.oscA = oscA;
      this.oscB = oscB;
    }
    return this.ctx.state === 'running' ? Promise.resolve() : this.ctx.resume().catch(() => undefined);
  }

  set(modo: ModoAlarma) {
    if (modo === this.modo) return;
    this.modo = modo;
    const ctx = this.ctx;
    if (!ctx || !this.puerta || !this.oscA || !this.oscB) return;
    const t = ctx.currentTime;
    for (const p of [this.puerta.gain, this.oscA.frequency, this.oscB.frequency]) p.cancelScheduledValues(t);
    if (modo === 'off') {
      this.puerta.gain.setTargetAtTime(0, t, 0.015);
      if (this.timer) clearInterval(this.timer);
      if (this.vibTimer) clearInterval(this.vibTimer);
      this.timer = this.vibTimer = null;
      navigator.vibrate?.(0);
      return;
    }
    if (ctx.state !== 'running') void ctx.resume().catch(() => undefined);
    this.siguiente = t + 0.02;
    this.programar();
    this.timer ??= setInterval(() => this.programar(), 100);
    if (this.vibTimer) clearInterval(this.vibTimer);
    const vibrar = () => navigator.vibrate?.(VIBRACION[modo as Exclude<ModoAlarma, 'off'>]);
    vibrar();
    this.vibTimer = setInterval(vibrar, 1300);
  }

  /** Programa ciclos con ~350 ms de anticipación (no se corta si el hilo principal se atasca). */
  private programar() {
    const ctx = this.ctx;
    if (!ctx || !this.puerta || !this.oscA || !this.oscB || this.modo === 'off') return;
    const g = this.puerta.gain;
    const fa = this.oscA.frequency;
    const fb = this.oscB.frequency;
    if (this.siguiente < ctx.currentTime) this.siguiente = ctx.currentTime + 0.02;
    while (this.siguiente < ctx.currentTime + 0.35) {
      const t0 = this.siguiente;
      if (this.modo === 'distraccion') {
        for (const [ini, f] of [[0, 1500], [0.25, 2000]] as const) {
          fa.setValueAtTime(f, t0 + ini);
          fb.setValueAtTime(f * 1.01, t0 + ini);
          g.setValueAtTime(0, t0 + ini);
          g.linearRampToValueAtTime(1, t0 + ini + 0.005);
          g.setValueAtTime(1, t0 + ini + 0.18);
          g.linearRampToValueAtTime(0, t0 + ini + 0.19);
        }
      } else {
        fa.setValueAtTime(650, t0);
        fa.linearRampToValueAtTime(1900, t0 + 0.3);
        fa.linearRampToValueAtTime(650, t0 + 0.6);
        fb.setValueAtTime(975, t0);
        fb.linearRampToValueAtTime(2850, t0 + 0.3);
        fb.linearRampToValueAtTime(975, t0 + 0.6);
        g.setValueAtTime(1, t0);
      }
      this.siguiente += CICLO[this.modo];
    }
  }

  /** Dos tonos cortos (bostezo): no interrumpe una alarma en curso. */
  aviso() {
    const ctx = this.ctx;
    if (!ctx || this.modo !== 'off' || ctx.state !== 'running') return;
    const t = ctx.currentTime + 0.01;
    for (const [ini, f] of [[0, 880], [0.22, 1320]] as const) {
      const o = ctx.createOscillator();
      const gn = ctx.createGain();
      o.type = 'triangle';
      o.frequency.value = f;
      gn.gain.setValueAtTime(0, t + ini);
      gn.gain.linearRampToValueAtTime(0.9, t + ini + 0.01);
      gn.gain.setTargetAtTime(0, t + ini + 0.12, 0.04);
      o.connect(gn).connect(ctx.destination);
      o.start(t + ini);
      o.stop(t + ini + 0.4);
    }
    navigator.vibrate?.(150);
  }

  /** Suena 1.5 s en el modo indicado (botón «Probar alarma»). */
  probar(modo: Exclude<ModoAlarma, 'off'> = 'sueno', ms = 1500) {
    this.set(modo);
    setTimeout(() => {
      if (this.modo === modo) this.set('off');
    }, ms);
  }

  cerrar() {
    this.set('off');
    this.oscA?.stop();
    this.oscB?.stop();
    void this.ctx?.close().catch(() => undefined);
    this.ctx = null;
    this.puerta = this.oscA = this.oscB = null;
  }
}
