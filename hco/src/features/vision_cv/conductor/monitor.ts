/**
 * Monitor de conductor (camión / tráiler): distracción y sueño a partir de FaceLandmarker.
 *
 * Portado del script de Python (OpenCV + MediaPipe) y ampliado:
 *  - Distracción: orientación de la cabeza (yaw/pitch de la matriz de transformación facial) y
 *    desvío del iris respecto al centro del ojo, con suavizado exponencial, calibración de la
 *    postura base y un tiempo de confirmación. Direcciones: ABAJO, IZQUIERDA, DERECHA, ARRIBA y
 *    SIN ROSTRO (mismo orden de prioridad que el Python).
 *  - Sueño (nuevo): ojos cerrados sostenidos (EAR + blendshapes eyeBlink), cabeceo (la cabeza cae
 *    de golpe), PERCLOS (% de tiempo con ojos cerrados) y bostezos repetidos (jawOpen).
 *
 * Convención de signos (independiente de que el video se muestre espejado):
 *  - yaw < 0: el conductor gira hacia SU izquierda; yaw > 0: hacia su derecha.
 *  - pitch > 0: la cabeza baja (mira abajo); pitch < 0: sube.
 *  - mirada x < 0: los ojos van a su izquierda; mirada y > 0: hacia abajo.
 */

export interface ConductorConfig {
  // Distracción (valores del script de Python, salvo la confirmación)
  yawDeg: number;
  pitchAbajoDeg: number;
  pitchArribaDeg: number;
  miradaUmbral: number;
  suavizado: number;
  confirmarDistraccionS: number;
  sinRostroS: number;
  // Sueño
  ojosCerradosS: number;
  earRatio: number;
  parpadeoUmbral: number;
  cabeceoDeg: number;
  cabeceoVentanaS: number;
  perclosUmbral: number;
  perclosVentanaS: number;
  bostezoUmbral: number;
  bostezoS: number;
  bostezosAlerta: number;
  bostezosVentanaMin: number;
  // Alarma
  alertaEventoS: number;
  cooldownS: number;
}

export const CONFIG_DEFECTO: ConductorConfig = {
  yawDeg: 22,
  pitchAbajoDeg: 16,
  pitchArribaDeg: 20,
  miradaUmbral: 0.28,
  suavizado: 0.35,
  // El Python usa 0.35 s; en ruta el conductor mira los espejos ~1 s, por eso se sube a 1.5 s
  confirmarDistraccionS: 1.5,
  sinRostroS: 2,
  ojosCerradosS: 1.5,
  earRatio: 0.65,
  parpadeoUmbral: 0.55,
  cabeceoDeg: 14,
  cabeceoVentanaS: 0.8,
  perclosUmbral: 0.3,
  perclosVentanaS: 60,
  bostezoUmbral: 0.55,
  bostezoS: 1.2,
  bostezosAlerta: 3,
  bostezosVentanaMin: 10,
  alertaEventoS: 4,
  cooldownS: 1.5,
};

export interface CampoConfig {
  key: keyof ConductorConfig;
  grupo: 'Distracción' | 'Sueño' | 'Alarma';
  label: string;
  min: number;
  max: number;
  step: number;
  unidad?: string;
}

/** Campos editables en «Ajustes» (también sirven para validar lo guardado). */
export const CAMPOS_CONFIG: CampoConfig[] = [
  { key: 'yawDeg', grupo: 'Distracción', label: 'Giro de cabeza (izq./der.)', min: 8, max: 60, step: 1, unidad: '°' },
  { key: 'pitchAbajoDeg', grupo: 'Distracción', label: 'Cabeza hacia abajo', min: 6, max: 45, step: 1, unidad: '°' },
  { key: 'pitchArribaDeg', grupo: 'Distracción', label: 'Cabeza hacia arriba', min: 6, max: 45, step: 1, unidad: '°' },
  { key: 'miradaUmbral', grupo: 'Distracción', label: 'Desvío de la mirada (iris)', min: 0.1, max: 1, step: 0.01 },
  { key: 'suavizado', grupo: 'Distracción', label: 'Suavizado (alpha)', min: 0.05, max: 1, step: 0.05 },
  { key: 'confirmarDistraccionS', grupo: 'Distracción', label: 'Tiempo para confirmar distracción', min: 0.2, max: 6, step: 0.05, unidad: 's' },
  { key: 'sinRostroS', grupo: 'Distracción', label: 'Rostro no detectado', min: 0.5, max: 15, step: 0.5, unidad: 's' },
  { key: 'ojosCerradosS', grupo: 'Sueño', label: 'Ojos cerrados (microsueño)', min: 0.5, max: 5, step: 0.1, unidad: 's' },
  { key: 'earRatio', grupo: 'Sueño', label: 'EAR cerrado (fracción del EAR calibrado)', min: 0.3, max: 0.9, step: 0.01 },
  { key: 'parpadeoUmbral', grupo: 'Sueño', label: 'Parpadeo (blendshape eyeBlink)', min: 0.2, max: 0.95, step: 0.05 },
  { key: 'cabeceoDeg', grupo: 'Sueño', label: 'Cabeceo: caída de la cabeza', min: 6, max: 40, step: 1, unidad: '°' },
  { key: 'cabeceoVentanaS', grupo: 'Sueño', label: 'Cabeceo: en menos de', min: 0.2, max: 3, step: 0.1, unidad: 's' },
  { key: 'perclosUmbral', grupo: 'Sueño', label: 'PERCLOS (fracción con ojos cerrados)', min: 0.1, max: 0.8, step: 0.05 },
  { key: 'perclosVentanaS', grupo: 'Sueño', label: 'Ventana PERCLOS', min: 20, max: 300, step: 10, unidad: 's' },
  { key: 'bostezoUmbral', grupo: 'Sueño', label: 'Bostezo (blendshape jawOpen)', min: 0.2, max: 0.95, step: 0.05 },
  { key: 'bostezoS', grupo: 'Sueño', label: 'Bostezo: duración mínima', min: 0.3, max: 5, step: 0.1, unidad: 's' },
  { key: 'bostezosAlerta', grupo: 'Sueño', label: 'Bostezos para alerta de fatiga', min: 1, max: 10, step: 1 },
  { key: 'bostezosVentanaMin', grupo: 'Sueño', label: 'Ventana de bostezos', min: 1, max: 60, step: 1, unidad: 'min' },
  { key: 'alertaEventoS', grupo: 'Alarma', label: 'Duración de alarma (cabeceo, fatiga)', min: 1, max: 20, step: 0.5, unidad: 's' },
  { key: 'cooldownS', grupo: 'Alarma', label: 'Pausa mínima entre alertas contadas', min: 0, max: 30, step: 0.5, unidad: 's' },
];

const CONFIG_KEY = 'vision-conductor-config';

export function leerConfig(): ConductorConfig {
  const cfg = { ...CONFIG_DEFECTO };
  try {
    const raw = JSON.parse(localStorage.getItem(CONFIG_KEY) || '{}') as Partial<Record<keyof ConductorConfig, unknown>>;
    for (const c of CAMPOS_CONFIG) {
      const v = Number(raw[c.key]);
      if (Number.isFinite(v)) cfg[c.key] = Math.min(c.max, Math.max(c.min, v));
    }
  } catch {
    /* configuración dañada: se usan los valores por defecto */
  }
  return cfg;
}

export function guardarConfig(cfg: ConductorConfig) {
  try {
    localStorage.setItem(CONFIG_KEY, JSON.stringify(cfg));
  } catch {
    /* almacenamiento lleno o bloqueado */
  }
}

// ── Puntos de FaceLandmarker (mismos del script de Python) ──────────────────────────────
const NOSE_TIP = 1;
const OJO_A = { ext: 33, int: 133, sup: 159, inf: 145, iris: 468 };
const OJO_B = { ext: 263, int: 362, sup: 386, inf: 374, iris: 473 };
// EAR (Soukupová y Čech): p1..p6 de cada ojo
const EAR_A = [33, 160, 158, 133, 153, 144];
const EAR_B = [362, 385, 387, 263, 373, 380];

export interface Punto {
  x: number;
  y: number;
}

export interface RostroEntrada {
  landmarks: Punto[]; // normalizados 0–1
  blendshapes: Record<string, number>;
  /** Matriz 4×4 de transformación facial (MediaPipe la entrega en orden por columnas). */
  matriz: ArrayLike<number> | null;
}

const RAD = 180 / Math.PI;

/**
 * yaw / pitch / roll en grados desde la matriz de MediaPipe (espacio métrico: x a la derecha de la
 * imagen, y hacia arriba, z hacia la cámara). Descomposición Y·X·Z (giro, cabeceo, inclinación).
 * Nota: las fórmulas del Python (atan2(r10, r00), atan2(-r20, sy), atan2(r21, r22)) son la
 * descomposición Z·Y·X, que con estos ejes mide la inclinación lateral como "yaw" y el giro como
 * "pitch"; aquí cada ángulo corresponde al movimiento real de la cabeza.
 */
export function angulosDeMatriz(d: ArrayLike<number>) {
  const m = (r: number, c: number) => d[c * 4 + r];
  const yaw = -Math.atan2(m(0, 2), m(2, 2)) * RAD;
  const pitch = Math.atan2(-m(1, 2), Math.hypot(m(1, 0), m(1, 1))) * RAD;
  const roll = Math.atan2(m(1, 0), m(1, 1)) * RAD;
  return { yaw, pitch, roll };
}

function dist(a: Punto, b: Punto, W: number, H: number) {
  return Math.hypot((a.x - b.x) * W, (a.y - b.y) * H);
}

function earOjo(lm: Punto[], idx: number[], W: number, H: number) {
  const [p1, p2, p3, p4, p5, p6] = idx.map((i) => lm[i]);
  const ancho = dist(p1, p4, W, H);
  if (ancho < 1) return 0;
  return (dist(p2, p6, W, H) + dist(p3, p5, W, H)) / (2 * ancho);
}

/** Desvío del iris: (iris − centro del ojo) / medio ancho (x) y / medio alto (y). */
function miradaOjo(lm: Punto[], o: typeof OJO_A, W: number, H: number) {
  const cx = ((lm[o.ext].x + lm[o.int].x) / 2) * W;
  const cy = ((lm[o.sup].y + lm[o.inf].y) / 2) * H;
  const mw = (Math.abs(lm[o.int].x - lm[o.ext].x) * W) / 2;
  const mh = (Math.abs(lm[o.inf].y - lm[o.sup].y) * H) / 2;
  if (mw < 1 || mh < 0.5) return null;
  const clamp = (v: number) => Math.max(-2, Math.min(2, v));
  // en la imagen sin espejar, el iris va a la derecha cuando el conductor mira a SU izquierda
  return { x: clamp(-((lm[o.iris].x * W - cx) / mw)), y: clamp((lm[o.iris].y * H - cy) / mh) };
}

export type Nivel = 'ok' | 'aviso' | 'alerta';
export type TipoAlerta = 'sueno' | 'distraccion';
export type Direccion = 'FRENTE' | 'ABAJO' | 'IZQUIERDA' | 'DERECHA' | 'ARRIBA' | 'SIN ROSTRO';

export interface Valores {
  yaw: number;
  pitch: number;
  roll: number;
  gx: number;
  gy: number;
  ear: number;
  earBase: number | null;
  parpadeo: number;
  boca: number;
  perclos: number | null;
  bostezos: number;
}

export interface EstadoMonitor {
  nivel: Nivel;
  tipo: TipoAlerta | null;
  etiqueta: string;
  motivo: string;
  direccion: Direccion;
  ojosCerrados: boolean;
  rostro: boolean;
  calibrado: boolean;
  calibracion: number; // 0–1
  valores: Valores;
  alertas: { total: number; sueno: number; distraccion: number };
  /** true en el cuadro en que se confirmó un bostezo (sonido de aviso corto). */
  avisoNuevo: boolean;
  caja: { x0: number; y0: number; x1: number; y1: number } | null;
  puntos: Punto[];
}

interface Evento {
  tipo: TipoAlerta | null; // null = aviso ámbar
  etiqueta: string;
  motivo: string;
  hasta: number;
}

const MUESTRAS_CALIBRACION = 15;
const GRACIA_MS = 200;

export class MonitorConductor {
  private cfg: ConductorConfig;
  private suave: { yaw: number; pitch: number; gx: number; gy: number } | null = null;
  private base: { yaw: number; pitch: number; gx: number; gy: number; ear: number } | null = null;
  private muestras: { yaw: number; pitch: number; gx: number; gy: number; ear: number }[] = [];
  private sinRostroDesde: number | null = null;
  private desvioDesde: number | null = null;
  private ultimoDesvio = 0;
  private cerradoDesde: number | null = null;
  private ultimoCerrado = 0;
  private pitchHist: { t: number; p: number }[] = [];
  private ojosHist: { t: number; c: boolean }[] = [];
  private ultimoPerclos = -Infinity;
  private bostezoDesde: number | null = null;
  private bostezoContado = false;
  private bostezos: number[] = [];
  private evento: Evento | null = null;
  private aviso: Evento | null = null;
  private previo: { nivel: Nivel; tipo: TipoAlerta | null } = { nivel: 'ok', tipo: null };
  private ultimaCuenta = -Infinity;
  private cuenta = { total: 0, sueno: 0, distraccion: 0 };

  constructor(cfg: ConductorConfig) {
    this.cfg = cfg;
  }

  setConfig(cfg: ConductorConfig) {
    this.cfg = cfg;
  }

  /** Vuelve a tomar la postura base (botón «Calibrar», equivale a la tecla c del Python). */
  calibrar() {
    this.base = null;
    this.muestras = [];
    this.pitchHist = [];
  }

  reiniciarContador() {
    this.cuenta = { total: 0, sueno: 0, distraccion: 0 };
  }

  update(rostro: RostroEntrada | null, W: number, H: number, now: number): EstadoMonitor {
    const c = this.cfg;
    const lm = rostro?.landmarks;
    const valido = !!lm && lm.length > 473;
    let direccion: Direccion = 'FRENTE';
    let ojosCerrados = false;
    let avisoNuevo = false;
    let valores: Valores = {
      yaw: 0, pitch: 0, roll: 0, gx: 0, gy: 0, ear: 0, earBase: this.base?.ear ?? null,
      parpadeo: 0, boca: 0, perclos: null, bostezos: this.bostezos.length,
    };
    let caja: EstadoMonitor['caja'] = null;
    let puntos: Punto[] = [];
    let pendiente: { tipo: TipoAlerta; etiqueta: string; motivo: string } | null = null;
    let confirmada: { tipo: TipoAlerta; etiqueta: string; motivo: string } | null = null;

    if (!rostro || !valido || !lm) {
      this.sinRostroDesde ??= now;
      this.cerradoDesde = null;
      this.desvioDesde = null;
      this.bostezoDesde = null;
      direccion = 'SIN ROSTRO';
      const s = (now - this.sinRostroDesde) / 1000;
      const info = { tipo: 'distraccion' as const, etiqueta: 'SIN ROSTRO', motivo: `Rostro no detectado (${s.toFixed(1)} s)` };
      if (s >= c.sinRostroS) confirmada = info;
      else pendiente = info;
    } else {
      this.sinRostroDesde = null;
      const b = rostro.blendshapes;
      const ang = rostro.matriz && rostro.matriz.length >= 16 ? angulosDeMatriz(rostro.matriz) : { yaw: 0, pitch: 0, roll: 0 };
      const mA = miradaOjo(lm, OJO_A, W, H);
      const mB = miradaOjo(lm, OJO_B, W, H);
      const ms = [mA, mB].filter((m): m is Punto => !!m);
      const gaze = ms.length ? { x: ms.reduce((a, m) => a + m.x, 0) / ms.length, y: ms.reduce((a, m) => a + m.y, 0) / ms.length } : { x: 0, y: 0 };
      const ear = (earOjo(lm, EAR_A, W, H) + earOjo(lm, EAR_B, W, H)) / 2;
      const parpadeo = ((b.eyeBlinkLeft ?? 0) + (b.eyeBlinkRight ?? 0)) / 2;
      const boca = b.jawOpen ?? 0;

      // suavizado exponencial (alpha del Python)
      const a = c.suavizado;
      if (!this.suave) this.suave = { yaw: ang.yaw, pitch: ang.pitch, gx: gaze.x, gy: gaze.y };
      else {
        this.suave.yaw += a * (ang.yaw - this.suave.yaw);
        this.suave.pitch += a * (ang.pitch - this.suave.pitch);
        this.suave.gx += a * (gaze.x - this.suave.gx);
        this.suave.gy += a * (gaze.y - this.suave.gy);
      }
      const sv = this.suave;

      // calibración: postura base con ojos abiertos y boca cerrada
      if (!this.base) {
        if (parpadeo < 0.4 && boca < 0.3) this.muestras.push({ yaw: sv.yaw, pitch: sv.pitch, gx: sv.gx, gy: sv.gy, ear });
        if (this.muestras.length >= MUESTRAS_CALIBRACION) {
          const med = (k: keyof (typeof this.muestras)[number]) => {
            const v = this.muestras.map((m) => m[k]).sort((x, y) => x - y);
            return v[Math.floor(v.length / 2)];
          };
          this.base = { yaw: med('yaw'), pitch: med('pitch'), gx: med('gx'), gy: med('gy'), ear: med('ear') };
        }
      }
      const base = this.base;
      const yaw = sv.yaw - (base?.yaw ?? sv.yaw);
      const pitch = sv.pitch - (base?.pitch ?? sv.pitch);

      // ── Sueño: ojos cerrados (no cuenta mientras bosteza: al bostezar se entrecierran) ──
      const bostezando = boca >= c.bostezoUmbral;
      const earCerrado = base ? ear <= base.ear * c.earRatio : ear <= 0.18;
      ojosCerrados = !bostezando && (parpadeo >= c.parpadeoUmbral || earCerrado);
      if (ojosCerrados) {
        this.cerradoDesde ??= now;
        this.ultimoCerrado = now;
      } else if (this.cerradoDesde !== null && now - this.ultimoCerrado > GRACIA_MS) {
        this.cerradoDesde = null;
      }

      // con los ojos cerrados el iris no es fiable: la mirada no cuenta
      const gx = ojosCerrados ? 0 : sv.gx - (base?.gx ?? sv.gx);
      const gy = ojosCerrados ? 0 : sv.gy - (base?.gy ?? sv.gy);

      // PERCLOS
      this.ojosHist.push({ t: now, c: ojosCerrados });
      while (this.ojosHist.length && now - this.ojosHist[0].t > c.perclosVentanaS * 1000) this.ojosHist.shift();
      const span = this.ojosHist.length > 1 ? now - this.ojosHist[0].t : 0;
      const perclos = span >= c.perclosVentanaS * 1000 * 0.6 ? this.ojosHist.filter((h) => h.c).length / this.ojosHist.length : null;

      // Bostezos
      if (bostezando) {
        this.bostezoDesde ??= now;
        if (!this.bostezoContado && now - this.bostezoDesde >= c.bostezoS * 1000) {
          this.bostezoContado = true;
          this.bostezos.push(now);
          avisoNuevo = true;
          this.aviso = { tipo: null, etiqueta: 'BOSTEZO', motivo: 'Bostezo detectado: señal de cansancio', hasta: now + 2500 };
        }
      } else {
        this.bostezoDesde = null;
        this.bostezoContado = false;
      }
      while (this.bostezos.length && now - this.bostezos[0] > c.bostezosVentanaMin * 60_000) this.bostezos.shift();

      if (base) {
        // Cabeceo: la cabeza cae de golpe (sube el pitch rápido) y queda abajo
        this.pitchHist.push({ t: now, p: pitch });
        while (this.pitchHist.length && now - this.pitchHist[0].t > c.cabeceoVentanaS * 1000) this.pitchHist.shift();
        const minP = Math.min(...this.pitchHist.map((h) => h.p));
        if (pitch - minP >= c.cabeceoDeg && pitch >= c.pitchAbajoDeg * 0.75) {
          this.evento = { tipo: 'sueno', etiqueta: 'CABECEO', motivo: `La cabeza cayó ${Math.round(pitch - minP)}° de golpe`, hasta: now + c.alertaEventoS * 1000 };
          this.pitchHist = [];
        }
        if (this.bostezos.length >= c.bostezosAlerta) {
          this.evento = {
            tipo: 'sueno',
            etiqueta: 'FATIGA',
            motivo: `${this.bostezos.length} bostezos en ${c.bostezosVentanaMin} min: detente a descansar`,
            hasta: now + c.alertaEventoS * 1000,
          };
          this.bostezos = [];
        }
        if (perclos !== null && perclos >= c.perclosUmbral && now - this.ultimoPerclos > (c.perclosVentanaS * 1000) / 2) {
          this.ultimoPerclos = now;
          this.evento = {
            tipo: 'sueno',
            etiqueta: 'SOMNOLENCIA',
            motivo: `Ojos cerrados el ${Math.round(perclos * 100)} % del último ${c.perclosVentanaS} s`,
            hasta: now + c.alertaEventoS * 1000,
          };
        }

        // ── Distracción: mismo orden del Python ──
        const mu = c.miradaUmbral;
        if (pitch >= c.pitchAbajoDeg || gy >= mu) direccion = 'ABAJO';
        else if (yaw <= -c.yawDeg || gx <= -mu) direccion = 'IZQUIERDA';
        else if (yaw >= c.yawDeg || gx >= mu) direccion = 'DERECHA';
        else if (pitch <= -c.pitchArribaDeg || gy <= -mu) direccion = 'ARRIBA';
      }

      if (direccion !== 'FRENTE') {
        this.desvioDesde ??= now;
        this.ultimoDesvio = now;
      } else if (this.desvioDesde !== null && now - this.ultimoDesvio > GRACIA_MS) {
        this.desvioDesde = null;
      }

      const sCerrado = this.cerradoDesde !== null ? (now - this.cerradoDesde) / 1000 : 0;
      if (this.cerradoDesde !== null && sCerrado >= c.ojosCerradosS) {
        confirmada = { tipo: 'sueno', etiqueta: 'OJOS CERRADOS', motivo: `Ojos cerrados ${sCerrado.toFixed(1)} s (microsueño)` };
      } else if (this.evento && now < this.evento.hasta && this.evento.tipo) {
        confirmada = { tipo: this.evento.tipo, etiqueta: this.evento.etiqueta, motivo: this.evento.motivo };
      } else if (this.desvioDesde !== null) {
        const sd = (now - this.desvioDesde) / 1000;
        const dir = direccion === 'FRENTE' ? 'FRENTE' : direccion;
        const info = { tipo: 'distraccion' as const, etiqueta: dir === 'FRENTE' ? 'DISTRACCIÓN' : dir, motivo: `Mirando ${textoDireccion(dir)} (${sd.toFixed(1)} s)` };
        if (sd >= c.confirmarDistraccionS) confirmada = info;
        else pendiente = info;
      } else if (ojosCerrados && sCerrado > 0.4) {
        pendiente = { tipo: 'sueno', etiqueta: 'OJOS CERRADOS', motivo: `Ojos cerrados ${sCerrado.toFixed(1)} s` };
      }

      valores = {
        yaw, pitch, roll: ang.roll, gx, gy, ear, earBase: base?.ear ?? null,
        parpadeo, boca, perclos, bostezos: this.bostezos.length,
      };

      let x0 = 1, y0 = 1, x1 = 0, y1 = 0;
      for (const p of lm) {
        if (p.x < x0) x0 = p.x;
        if (p.x > x1) x1 = p.x;
        if (p.y < y0) y0 = p.y;
        if (p.y > y1) y1 = p.y;
      }
      caja = { x0, y0, x1, y1 };
      puntos = [lm[NOSE_TIP], lm[OJO_A.iris], lm[OJO_B.iris]];
    }

    if (this.evento && now >= this.evento.hasta) this.evento = null;
    if (this.aviso && now >= this.aviso.hasta) this.aviso = null;

    let nivel: Nivel = 'ok';
    let tipo: TipoAlerta | null = null;
    let etiqueta: string = direccion;
    let motivo = 'Conductor atento';
    if (confirmada) {
      nivel = 'alerta';
      ({ tipo, etiqueta, motivo } = confirmada);
    } else if (pendiente) {
      nivel = 'aviso';
      ({ etiqueta, motivo } = pendiente);
    } else if (this.aviso) {
      nivel = 'aviso';
      ({ etiqueta, motivo } = this.aviso);
    } else if (valido && !this.base) {
      nivel = 'aviso';
      etiqueta = 'CALIBRANDO';
      motivo = 'Mira al frente, hacia la ruta';
    }

    // contador: cada vez que entra en rojo (o pasa de distracción a sueño), con pausa mínima
    if (nivel === 'alerta' && (this.previo.nivel !== 'alerta' || this.previo.tipo !== tipo) && tipo) {
      if (now - this.ultimaCuenta >= c.cooldownS * 1000 || this.previo.tipo !== tipo) {
        this.cuenta.total += 1;
        this.cuenta[tipo] += 1;
        this.ultimaCuenta = now;
      }
    }
    this.previo = { nivel, tipo };

    return {
      nivel,
      tipo,
      etiqueta,
      motivo,
      direccion,
      ojosCerrados,
      rostro: valido,
      calibrado: !!this.base,
      calibracion: this.base ? 1 : this.muestras.length / MUESTRAS_CALIBRACION,
      valores,
      alertas: { ...this.cuenta },
      avisoNuevo,
      caja,
      puntos,
    };
  }
}

export function textoDireccion(d: Direccion) {
  switch (d) {
    case 'ABAJO':
      return 'hacia abajo';
    case 'IZQUIERDA':
      return 'a la izquierda';
    case 'DERECHA':
      return 'a la derecha';
    case 'ARRIBA':
      return 'hacia arriba';
    case 'SIN ROSTRO':
      return 'fuera de cámara';
    default:
      return 'al frente';
  }
}
