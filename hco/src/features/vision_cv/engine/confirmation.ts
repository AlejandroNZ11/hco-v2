/**
 * Regla de confirmación por persistencia + cooldown.
 *
 * ConfirmationGate: un candidato solo se confirma si su condición se mantiene durante `minMs` Y
 * aparece en `minFrames` frames, tolerando huecos cortos (`graceMs`) en los que el detector
 * "parpadea". Si el hueco es mayor, la cuenta se reinicia.
 *
 * CooldownRegistry: impide repetir el mismo evento por sujeto (camera|event|subject) y por
 * cámara (camera|event). Se guarda en Dexie para que recargar la página no genere ráfagas.
 */
import { visionDb } from '../core/db';
import type { ConfirmSpec, CooldownSpec } from '../core/types';

interface GateEntry {
  start: number;
  lastSeen: number;
  frames: number;
  fired: boolean;
}

export interface GateResult {
  confirmed: boolean;
  /** 0–1 para mostrar "confirmando…" en pantalla */
  progress: number;
  elapsedMs: number;
  frames: number;
}

const DEFAULT_GRACE_MS = 700;

export class ConfirmationGate {
  private entries = new Map<string, GateEntry & { graceMs: number }>();

  /**
   * Registra que la condición se cumple en este frame.
   * `confirmed` es true UNA sola vez por racha (hasta que la condición se interrumpe).
   */
  observe(key: string, now: number, spec: ConfirmSpec | undefined): GateResult {
    if (!spec || (spec.minMs <= 0 && spec.minFrames <= 1)) {
      return { confirmed: true, progress: 1, elapsedMs: 0, frames: 1 };
    }
    const graceMs = spec.graceMs ?? DEFAULT_GRACE_MS;
    let e = this.entries.get(key);
    if (!e || now - e.lastSeen > graceMs) {
      e = { start: now, lastSeen: now, frames: 0, fired: false, graceMs };
      this.entries.set(key, e);
    }
    e.lastSeen = now;
    e.frames += 1;
    e.graceMs = graceMs;
    const elapsedMs = now - e.start;
    const pMs = spec.minMs > 0 ? elapsedMs / spec.minMs : 1;
    const pFr = spec.minFrames > 0 ? e.frames / spec.minFrames : 1;
    const progress = Math.min(1, Math.min(pMs, pFr));
    const ready = elapsedMs >= spec.minMs && e.frames >= spec.minFrames;
    if (ready && !e.fired) {
      e.fired = true;
      return { confirmed: true, progress: 1, elapsedMs, frames: e.frames };
    }
    return { confirmed: false, progress, elapsedMs, frames: e.frames };
  }

  /** Permite volver a confirmar la misma racha (cuando el cooldown impidió emitir). */
  rearm(key: string) {
    const e = this.entries.get(key);
    if (e) e.fired = false;
  }

  /** Olvida las rachas que ya no se ven (después de su tolerancia). */
  sweep(now: number) {
    this.entries.forEach((e, k) => {
      if (now - e.lastSeen > e.graceMs) this.entries.delete(k);
    });
  }

  /** Rachas en curso (para la UI). */
  active(now: number, specOf: (key: string) => ConfirmSpec | undefined) {
    const out: { key: string; progress: number }[] = [];
    this.entries.forEach((e, key) => {
      if (e.fired || now - e.lastSeen > e.graceMs) return;
      const s = specOf(key);
      if (!s) return;
      const p = Math.min(1, Math.min((now - e.start) / Math.max(1, s.minMs), e.frames / Math.max(1, s.minFrames)));
      out.push({ key, progress: p });
    });
    return out;
  }

  clear() {
    this.entries.clear();
  }
}

export class CooldownRegistry {
  private until = new Map<string, number>();
  private loaded = false;

  /** Carga los cooldowns vigentes guardados (sobreviven a una recarga de la página). */
  async load() {
    if (this.loaded) return;
    this.loaded = true;
    try {
      const now = Date.now();
      const rows = await visionDb.cooldowns.where('until').above(now).toArray();
      rows.forEach((r) => this.until.set(r.key, r.until));
    } catch (err) {
      console.warn('[vision] no se pudieron leer los cooldowns', err);
    }
  }

  static keys(cameraId: string, eventType: string, subject: string) {
    return { subject: `${cameraId}|${eventType}|${subject}`, camera: `${cameraId}|${eventType}` };
  }

  /** ¿Se puede emitir ahora? (wallClock = Date.now()) */
  canEmit(cameraId: string, eventType: string, subject: string, wallClock: number): boolean {
    const k = CooldownRegistry.keys(cameraId, eventType, subject);
    return (this.until.get(k.subject) ?? 0) <= wallClock && (this.until.get(k.camera) ?? 0) <= wallClock;
  }

  remaining(cameraId: string, eventType: string, subject: string, wallClock: number): number {
    const k = CooldownRegistry.keys(cameraId, eventType, subject);
    return Math.max(0, (this.until.get(k.subject) ?? 0) - wallClock, (this.until.get(k.camera) ?? 0) - wallClock);
  }

  mark(cameraId: string, eventType: string, subject: string, spec: CooldownSpec | undefined, wallClock: number) {
    if (!spec) return;
    const k = CooldownRegistry.keys(cameraId, eventType, subject);
    const rows: { key: string; until: number }[] = [];
    if (spec.subjectMs && spec.subjectMs > 0) rows.push({ key: k.subject, until: wallClock + spec.subjectMs });
    if (spec.cameraMs && spec.cameraMs > 0) rows.push({ key: k.camera, until: wallClock + spec.cameraMs });
    rows.forEach((r) => this.until.set(r.key, r.until));
    // Solo se persisten cooldowns largos (los cortos no importan tras recargar)
    const durables = rows.filter((r) => r.until - wallClock >= 10_000);
    if (durables.length) visionDb.cooldowns.bulkPut(durables).catch(() => undefined);
  }

  reset() {
    this.until.clear();
    visionDb.cooldowns.clear().catch(() => undefined);
  }
}
