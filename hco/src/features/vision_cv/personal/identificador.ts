/**
 * Decide QUIÉN es cada persona que está frente a la cámara.
 *
 * Un solo cuadro engaña (gesto, sombra, movimiento), así que no se decide con uno:
 *  1. cada rostro se sigue entre cuadros (pista);
 *  2. se promedian sus últimos vectores de buena calidad;
 *  3. el resultado tiene que repetirse varias veces seguidas antes de mostrarse;
 *  4. si dos empleados quedan casi empatados, no se elige ninguno al azar.
 *
 * Lógica pura (sin cámara ni DOM) para poder probarla por separado.
 */
import type { NormBox } from '../core/types';
import type { AvisoCalidad, Rostro } from './motorRostro';

export interface PersonaGaleria {
  id: string;
  nombre: string;
  descriptores: Float32Array[];
}

export type Decision = { tipo: 'reconocido'; id: string } | { tipo: 'desconocido' };

export interface Parecido {
  id: string;
  nombre: string;
  distancia: number;
}

export interface Pista {
  id: number;
  box: NormBox;
  visto: number;
  aviso: AvisoCalidad | null;
  /** últimos vectores de buena calidad */
  vectores: Float32Array[];
  /** cuadros buenos acumulados desde que apareció */
  buenos: number;
  primerBueno: number;
  decision: Decision | null;
  parecido: Parecido | null;
  clave: string;
  racha: number;
  ajenos: number;
}

export interface Cambio {
  pista: Pista;
  decision: Decision;
}

const MAX_VECTORES = 6;
const PERDIDA_MS = 1500;
/** el segundo empleado más parecido debe quedar al menos a esta distancia del primero */
const MARGEN = 0.04;
/** franja sobre el límite en la que aún no se afirma que sea un desconocido */
const DUDA = 0.04;
const RACHA_RECONOCIDO = 3;
const RACHA_DESCONOCIDO = 6;
const ESPERA_DESCONOCIDO_MS = 1500;
/** tras tantos cuadros buenos sin aclararse la duda, se trata como no reconocido */
const BUENOS_SIN_ACLARAR = 18;
/** vector tan distinto al de la pista que tiene que ser otra persona en el mismo lugar */
const OTRA_PERSONA = 0.6;

const dist = (a: Float32Array, b: Float32Array) => {
  let s = 0;
  for (let i = 0; i < a.length; i += 1) s += (a[i] - b[i]) ** 2;
  return Math.sqrt(s);
};

export function promedio(vs: Float32Array[]): Float32Array {
  const m = new Float32Array(vs[0].length);
  for (const v of vs) for (let i = 0; i < m.length; i += 1) m[i] += v[i] / vs.length;
  return m;
}

/** Los dos empleados más parecidos a un vector, del más cercano al más lejano. */
export function masParecidos(v: Float32Array, personas: PersonaGaleria[]): Parecido[] {
  let a: Parecido | null = null;
  let b: Parecido | null = null;
  for (const p of personas) {
    let d = Infinity;
    for (const x of p.descriptores) d = Math.min(d, dist(v, x));
    if (!a || d < a.distancia) {
      b = a;
      a = { id: p.id, nombre: p.nombre, distancia: d };
    } else if (!b || d < b.distancia) b = { id: p.id, nombre: p.nombre, distancia: d };
  }
  return [a, b].filter((x): x is Parecido => x !== null);
}

/** Veredicto de un vector: id del empleado, 'desconocido' o 'duda'. */
export function evaluar(parecidos: Parecido[], umbral: number): string {
  const [a, b] = parecidos;
  if (!a || a.distancia > umbral + DUDA) return 'desconocido';
  if (a.distancia > umbral) return 'duda';
  if (b && b.distancia - a.distancia < MARGEN) return 'duda';
  return a.id;
}

function iou(a: NormBox, b: NormBox) {
  const w = Math.min(a[2], b[2]) - Math.max(a[0], b[0]);
  const h = Math.min(a[3], b[3]) - Math.max(a[1], b[1]);
  if (w <= 0 || h <= 0) return 0;
  const i = w * h;
  return i / ((a[2] - a[0]) * (a[3] - a[1]) + (b[2] - b[0]) * (b[3] - b[1]) - i);
}

/** Continuidad entre cuadros: se superponen, o el centro se movió menos de medio rostro. */
function cercania(a: NormBox, b: NormBox) {
  const s = iou(a, b);
  if (s > 0.2) return s;
  const wa = a[2] - a[0];
  const wb = b[2] - b[0];
  const dx = Math.abs(a[0] + a[2] - b[0] - b[2]) / 2 / Math.max(wa, wb);
  const dy = Math.abs(a[1] + a[3] - b[1] - b[3]) / 2 / Math.max(a[3] - a[1], b[3] - b[1]);
  const escala = Math.min(wa, wb) / Math.max(wa, wb);
  return dx < 0.6 && dy < 0.6 && escala > 0.6 ? 0.1 : 0;
}

export class Identificador {
  private pistas: Pista[] = [];
  private seq = 0;
  umbral: number;

  constructor(umbral: number) {
    this.umbral = umbral;
  }

  private nueva(r: Rostro, ahora: number): Pista {
    this.seq += 1;
    return {
      id: this.seq,
      box: r.box,
      visto: ahora,
      aviso: r.aviso,
      vectores: [],
      buenos: 0,
      primerBueno: 0,
      decision: null,
      parecido: null,
      clave: '',
      racha: 0,
      ajenos: 0,
    };
  }

  /** Procesa los rostros de un cuadro. Devuelve las pistas visibles (en el orden de `rostros`) y las decisiones nuevas. */
  actualizar(rostros: Rostro[], personas: PersonaGaleria[], ahora: number): { pistas: Pista[]; cambios: Cambio[] } {
    this.pistas = this.pistas.filter((p) => ahora - p.visto <= PERDIDA_MS);

    // Emparejar primero los pares más claros
    const pares: { r: number; p: Pista; s: number }[] = [];
    rostros.forEach((r, i) => {
      this.pistas.forEach((p) => {
        const s = cercania(r.box, p.box);
        if (s > 0) pares.push({ r: i, p, s });
      });
    });
    pares.sort((a, b) => b.s - a.s);
    const asignada = new Map<number, Pista>();
    const usadas = new Set<Pista>();
    for (const { r, p } of pares) {
      if (asignada.has(r) || usadas.has(p)) continue;
      asignada.set(r, p);
      usadas.add(p);
    }

    const cambios: Cambio[] = [];
    const visibles = rostros.map((r, i) => {
      let p = asignada.get(i);
      if (!p) {
        p = this.nueva(r, ahora);
        this.pistas.push(p);
      }
      p.box = r.box;
      p.visto = ahora;
      p.aviso = r.aviso;
      if (!r.descriptor) return p;

      if (p.vectores.length && dist(r.descriptor, promedio(p.vectores)) > OTRA_PERSONA) {
        p.ajenos += 1;
        if (p.ajenos < 2) return p; // un cuadro suelto puede ser ruido
        // Otra persona ocupó el lugar: se empieza de cero
        this.pistas = this.pistas.filter((x) => x !== p);
        p = this.nueva(r, ahora);
        this.pistas.push(p);
      }
      p.ajenos = 0;
      p.vectores.push(r.descriptor);
      if (p.vectores.length > MAX_VECTORES) p.vectores.shift();
      p.buenos += 1;
      if (p.buenos === 1) p.primerBueno = ahora;

      const parecidos = masParecidos(promedio(p.vectores), personas);
      p.parecido = parecidos[0] ?? null;
      let clave = evaluar(parecidos, this.umbral);
      if (clave === 'duda' && !p.decision && p.buenos >= BUENOS_SIN_ACLARAR) clave = 'desconocido';
      p.racha = clave === p.clave ? p.racha + 1 : 1;
      p.clave = clave;
      if (clave === 'duda') return p;

      const actual = p.decision?.tipo === 'reconocido' ? p.decision.id : p.decision?.tipo;
      if (clave === actual) return p;
      const firme =
        clave === 'desconocido'
          ? p.buenos >= BUENOS_SIN_ACLARAR || (p.racha >= RACHA_DESCONOCIDO && ahora - p.primerBueno >= ESPERA_DESCONOCIDO_MS)
          : p.racha >= RACHA_RECONOCIDO;
      // Cambiar una decisión ya mostrada exige el doble de evidencia
      if (!firme || (p.decision && p.racha < RACHA_DESCONOCIDO)) return p;
      p.decision = clave === 'desconocido' ? { tipo: 'desconocido' } : { tipo: 'reconocido', id: clave };
      cambios.push({ pista: p, decision: p.decision });
      return p;
    });
    return { pistas: visibles, cambios };
  }

  /** Ids de las personas que siguen en escena (para soltar lo guardado de las demás). */
  vivas(): Set<number> {
    return new Set(this.pistas.map((p) => p.id));
  }
}

/** Evita fotografiar una y otra vez al mismo desconocido. */
export class MemoriaDesconocidos {
  private vistos: { v: Float32Array; hasta: number }[] = [];

  /** @returns true si es la primera vez que se ve en `esperaMs` (y queda anotado) */
  esNuevo(v: Float32Array, ahora: number, esperaMs: number): boolean {
    this.vistos = this.vistos.filter((x) => x.hasta > ahora);
    const previo = this.vistos.find((x) => dist(x.v, v) < 0.5);
    if (previo) {
      previo.hasta = ahora + esperaMs;
      return false;
    }
    this.vistos.push({ v, hasta: ahora + esperaMs });
    return true;
  }
}
