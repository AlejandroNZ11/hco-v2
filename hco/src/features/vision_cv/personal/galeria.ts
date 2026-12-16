/**
 * Galería de rostros: lee `empleados.foto_url` del personal ACTIVO, calcula el vector de cada foto
 * una sola vez y lo guarda en este equipo (Dexie). En las siguientes aperturas solo se procesan las
 * fotos nuevas o cambiadas, y sin señal se trabaja con lo ya guardado.
 *
 * Los vectores son datos biométricos: no salen del equipo y se borran con «Limpiar Caché».
 */
import { visionDb, type RostroEmpleado } from '../core/db';
import { supabase } from '../core/legacy';
import { descriptoresDeFoto, distancia } from './motorRostro';

/** Subirla obliga a recalcular todas las fotos (p. ej. si cambia el modelo). */
const VERSION = 1;
const PAGINA = 1000;
const DESCARGAS = 4;
/** Dos empleados más cerca que esto tienen, en la práctica, la misma foto. */
const FOTO_REPETIDA = 0.25;

/** Límite de parecido: rango admitido, y valor mientras haya pocas fotos para calcularlo. */
const LIMITE_MIN = 0.4;
const LIMITE_MAX = 0.5;
const LIMITE_POCAS_FOTOS = 0.46;
const FOTOS_PARA_CALCULAR = 20;
/** proporción admitida de personas ajenas que se parecerían a alguien del personal */
const CONFUSION_ADMITIDA = 0.02;

export interface ProblemaFoto {
  id: string;
  nombre: string;
  motivo: string;
}

export interface Galeria {
  personas: RostroEmpleado[];
  problemas: ProblemaFoto[];
  total: number;
  /** distancia máxima para aceptar a alguien, calculada con las fotos de este personal */
  limite: number;
  /** true = no se pudo consultar Supabase y se usa la copia de este equipo */
  sinConexion: boolean;
}

interface Empleado {
  id: string;
  nombre: string;
  foto_url: string;
  cargo: string | null;
  area: string | null;
}

const nombreDe = (v: unknown) => (v as { nombre?: string } | null)?.nombre ?? null;

async function empleadosActivos(): Promise<Empleado[]> {
  const out: Empleado[] = [];
  for (let desde = 0; ; desde += PAGINA) {
    const { data, error } = await supabase
      .from('empleados')
      .select('id, nombre, foto_url, estado, fch_salida, cargo:cargos(nombre), area:areas(nombre)')
      .order('id')
      .range(desde, desde + PAGINA - 1);
    if (error) throw new Error(error.message);
    for (const e of data ?? []) {
      if (String(e.estado ?? '').trim().toLowerCase() !== 'activo' || e.fch_salida) continue;
      out.push({
        id: String(e.id),
        nombre: String(e.nombre ?? '').trim() || 'Sin nombre',
        foto_url: String(e.foto_url ?? '').trim(),
        cargo: nombreDe(e.cargo),
        area: nombreDe(e.area),
      });
    }
    if ((data ?? []).length < PAGINA) break;
  }
  // Con la sesión vencida Supabase puede responder una lista vacía: no borrar lo guardado por eso
  if (!out.length) throw new Error('La lista de empleados llegó vacía (¿sesión vencida?)');
  return out;
}

// --------------------------------------------------------------------------- Descarga de fotos
const idDrive = (url: string) =>
  /(drive|docs)\.google\.com|googleusercontent\.com/.test(url)
    ? (url.match(/\/d\/([a-zA-Z0-9_-]+)/) ?? url.match(/[?&]id=([a-zA-Z0-9_-]+)/))?.[1] ?? null
    : null;

/** Enlace que se puede mostrar en <img>. */
export function urlFoto(url: string, ancho: number): string {
  const id = idDrive(url);
  return id ? `https://lh3.googleusercontent.com/d/${id}=w${ancho}` : url;
}

const esperar = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function directa(url: string): Promise<Blob> {
  for (let intento = 0; ; intento += 1) {
    const res = await fetch(url, { credentials: 'omit', referrerPolicy: 'no-referrer' });
    if (res.ok) {
      const blob = await res.blob();
      if (!blob.type.startsWith('image/')) throw new Error('el enlace no es una imagen');
      return blob;
    }
    // Google limita las descargas seguidas (429): se espera y se insiste
    if (intento >= 2 || (res.status !== 429 && res.status < 500)) throw new Error(`la foto respondió ${res.status}`);
    await esperar(1500 * (intento + 1));
  }
}

/** Respaldo para servidores que no permiten leer la foto desde el navegador (CORS). */
async function porServidor(url: string): Promise<Blob> {
  const { data, error } = await supabase.functions.invoke('rdr-imagen', { body: { url } });
  if (error || !data?.base64) throw new Error('no se pudo descargar la foto');
  return (await fetch(`data:${data.contentType || 'image/jpeg'};base64,${data.base64}`)).blob();
}

async function descargar(url: string): Promise<ImageBitmap> {
  let blob: Blob;
  try {
    blob = await directa(urlFoto(url, 1000));
  } catch (err) {
    if (url.startsWith('data:')) throw err;
    blob = await porServidor(url);
  }
  return createImageBitmap(blob, { imageOrientation: 'from-image' });
}

// ------------------------------------------------------------------------------ Sincronización
const vigente = (r: RostroEmpleado | undefined, e: Empleado): r is RostroEmpleado =>
  !!r && r.version === VERSION && r.foto_url === e.foto_url && r.estado !== 'error';

async function procesar(e: Empleado): Promise<RostroEmpleado> {
  const base = { ...e, version: VERSION, descriptores: [] as Float32Array[] };
  if (!e.foto_url) return { ...base, estado: 'error', motivo: 'No tiene foto' };
  let img: ImageBitmap;
  try {
    img = await descargar(e.foto_url);
  } catch (err) {
    return { ...base, estado: 'error', motivo: `No se pudo abrir la foto: ${(err as Error).message}` };
  }
  try {
    const r = await descriptoresDeFoto(img);
    if (!r) return { ...base, estado: 'invalida', motivo: 'No se ve un rostro en la foto' };
    if (r.personas > 1) return { ...base, estado: 'invalida', motivo: 'Hay varias personas en la foto' };
    return { ...base, estado: 'ok', motivo: null, descriptores: r.descriptores };
  } finally {
    img.close();
  }
}

/**
 * Un desconocido se parece al personal tanto como un empleado se parece a SUS compañeros. Con la
 * distancia de cada uno a su compañero más parecido se elige el límite que deja pasar casi a nadie.
 */
function calcularLimite(masCercana: number[]): number {
  if (masCercana.length < FOTOS_PARA_CALCULAR) return LIMITE_POCAS_FOTOS;
  const orden = [...masCercana].sort((a, b) => a - b);
  const d = orden[Math.floor(orden.length * CONFUSION_ADMITIDA)];
  return Math.min(LIMITE_MAX, Math.max(LIMITE_MIN, d - 0.01));
}

function armar(filas: RostroEmpleado[], sinConexion: boolean): Galeria {
  const personas = filas.filter((f) => f.estado === 'ok');
  const problemas: ProblemaFoto[] = filas
    .filter((f) => f.estado !== 'ok')
    .map((f) => ({ id: f.id, nombre: f.nombre, motivo: f.motivo ?? 'Foto no válida' }));
  const masCercana = new Array<number>(personas.length).fill(Infinity);
  for (let i = 0; i < personas.length; i += 1) {
    for (let j = i + 1; j < personas.length; j += 1) {
      const d = distancia(personas[i].descriptores[0], personas[j].descriptores[0]);
      if (d >= FOTO_REPETIDA) {
        masCercana[i] = Math.min(masCercana[i], d);
        masCercana[j] = Math.min(masCercana[j], d);
      } else {
        // La misma foto en dos empleados impide saber cuál de los dos es
        problemas.push({
          id: `${personas[i].id}-${personas[j].id}`,
          nombre: personas[i].nombre,
          motivo: `Tiene la misma foto que ${personas[j].nombre}`,
        });
      }
    }
  }
  problemas.sort((a, b) => a.nombre.localeCompare(b.nombre));
  return { personas, problemas, total: filas.length, limite: calcularLimite(masCercana), sinConexion };
}

export async function cargarGaleria(avance: (hechas: number, total: number) => void, cancelado: () => boolean): Promise<Galeria> {
  const guardadas = await visionDb.rostros.toArray();
  let empleados: Empleado[];
  try {
    empleados = await empleadosActivos();
  } catch (err) {
    if (guardadas.some((g) => g.estado === 'ok')) return armar(guardadas, true);
    throw new Error(`No se pudo leer la lista de empleados: ${(err as Error).message}`);
  }

  const previas = new Map(guardadas.map((g) => [g.id, g]));
  const activos = new Set(empleados.map((e) => e.id));
  await visionDb.rostros.bulkDelete(guardadas.filter((g) => !activos.has(g.id)).map((g) => g.id));

  const filas: RostroEmpleado[] = [];
  const faltan: Empleado[] = [];
  for (const e of empleados) {
    const previa = previas.get(e.id);
    if (vigente(previa, e)) filas.push({ ...previa, nombre: e.nombre, cargo: e.cargo, area: e.area });
    else faltan.push(e);
  }
  await visionDb.rostros.bulkPut(filas);

  const porLeer = faltan.length;
  let hechas = 0;
  avance(0, porLeer);
  const trabajador = async () => {
    for (let e = faltan.shift(); e && !cancelado(); e = faltan.shift()) {
      const fila = await procesar(e);
      await visionDb.rostros.put(fila);
      filas.push(fila);
      hechas += 1;
      avance(hechas, porLeer);
    }
  };
  await Promise.all(Array.from({ length: DESCARGAS }, trabajador));
  return armar(filas, false);
}
