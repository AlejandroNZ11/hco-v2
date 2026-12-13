import { useCallback, useEffect, useRef, useState } from 'react';
import { useSupabaseRealtime } from '../../hooks/useSupabaseRealtime';
import { escuchar, EVENTOS } from '../../services/eventBus';
import {
  lineasConciliacionWms,
  lineaConciliacion,
  ordenarLineas,
  enRango,
  stockAs400,
  preciosMaestro,
  mensajeErrorSql,
} from '../../services/conciliacionService';

const RESALTE_MS = 4000; // cuánto queda resaltada una fila que cambió en vivo
const PRECIOS_FRESCOS_MS = 5 * 60 * 1000;

// Precios del maestro compartidos entre pantallas (Conciliación ↔ Dashboard): se descargan una
// vez (~7 000 SKU) y después solo se corrigen con los eventos en vivo.
const cachePrecios = { mapa: null, en: 0 };

// Última descarga de cada rango de días, compartida entre Conciliación y Dashboard: al volver a la
// pantalla (o pasar de una a otra) los datos se ven al instante y se actualizan por detrás.
// Solo en memoria: se borra al recargar o cerrar la app (las cantidades del sistema no quedan
// guardadas en el equipo).
const cacheDatos = new Map(); // 'ini|fin' → { fichas, lineas, stock, actualizado }
const MAX_RANGOS = 4;
const claveRango = (r) => `${r.ini}|${r.fin}`;
function guardarCache(rango, datos) {
  const k = claveRango(rango);
  cacheDatos.delete(k);
  cacheDatos.set(k, { ...cacheDatos.get(k), ...datos });
  while (cacheDatos.size > MAX_RANGOS) cacheDatos.delete(cacheDatos.keys().next().value);
}

/**
 * Precios unitarios del maestro (Map SKU → precio), al día por eventos:
 * - Tiempo real de ciclico_maestro: cada cambio se encola y se aplica en lote cada ~0,5 s
 *   (una carga de 7 000 SKU llega como 7 000 eventos y se aplica en pocos lotes, sin descargar nada).
 * - Evento local MAESTRO_ACTUALIZADO (este equipo editó el maestro) y reconexión: recarga en silencio.
 */
export function usePreciosMaestro({ enabled = true, onAviso } = {}) {
  const [precios, setPrecios] = useState(() => cachePrecios.mapa || new Map());
  const cola = useRef([]);
  const timerCola = useRef(null);
  const timerRecarga = useRef(null);
  const avisoRef = useRef(onAviso);
  useEffect(() => {
    avisoRef.current = onAviso;
  });

  const cargar = useCallback(async ({ forzar = false } = {}) => {
    if (!enabled || !navigator.onLine) return;
    if (!forzar && cachePrecios.mapa && Date.now() - cachePrecios.en < PRECIOS_FRESCOS_MS) {
      setPrecios(cachePrecios.mapa);
      return;
    }
    try {
      const mapa = await preciosMaestro();
      cachePrecios.mapa = mapa;
      cachePrecios.en = Date.now();
      setPrecios(mapa);
      if (mapa.faltaSql) avisoRef.current?.({ tipo: 'warn', texto: 'Falta correr supabase/sql/ciclico_maestro_precio.sql: aún no se usa el precio del maestro.' });
    } catch (err) {
      avisoRef.current?.({ tipo: 'warn', texto: `No se pudieron leer los precios del maestro: ${err.message || err}` });
    }
  }, [enabled]);

  useEffect(() => {
    const t = setTimeout(cargar, 0);
    return () => clearTimeout(t);
  }, [cargar]);

  const recargarLuego = useCallback(() => {
    clearTimeout(timerRecarga.current);
    timerRecarga.current = setTimeout(() => cargar({ forzar: true }), 1200);
  }, [cargar]);

  const aplicarCola = useCallback(() => {
    timerCola.current = null;
    const lote = cola.current;
    cola.current = [];
    if (!lote.length || !cachePrecios.mapa) return; // aún no hay descarga base: la carga inicial ya los trae
    const mapa = new Map(cachePrecios.mapa);
    let cambio = false;
    lote.forEach((c) => {
      const sku = String((c.nuevo || c.anterior)?.sku_code || '').toUpperCase();
      if (!sku) return;
      // 0 es un precio válido (SKU con valor 0); null/vacío = sin precio
      const crudo = c.tipo === 'DELETE' ? null : c.nuevo?.precio_unit;
      const p = crudo === null || crudo === undefined || crudo === '' ? null : Number(crudo);
      if (p !== null && p >= 0) {
        if (mapa.get(sku) !== p) {
          mapa.set(sku, p);
          cambio = true;
        }
      } else if (mapa.delete(sku)) cambio = true;
    });
    if (!cambio) return; // cambió la descripción, UM…: el precio sigue igual, no se recalcula nada
    cachePrecios.mapa = mapa;
    cachePrecios.en = Date.now();
    setPrecios(mapa);
  }, []);

  const alCambiar = useCallback((c) => {
    cola.current.push(c);
    timerCola.current ??= setTimeout(aplicarCola, 500);
  }, [aplicarCola]);

  // Canal propio: si la tabla aún no está publicada en tiempo real, no afecta el de la conciliación
  const estado = useSupabaseRealtime(['ciclico_maestro'], alCambiar, { enabled, onReconectar: recargarLuego });
  useEffect(() => escuchar(EVENTOS.MAESTRO_ACTUALIZADO, recargarLuego), [recargarLuego]);
  useEffect(() => () => {
    clearTimeout(timerCola.current);
    clearTimeout(timerRecarga.current);
  }, []);

  return { precios, estadoPrecios: estado, recargarPrecios: () => cargar({ forzar: true }) };
}

/**
 * Datos de la conciliación (líneas WMS + stock AS400) del rango de días, al día en tiempo real.
 * Lo usan la pantalla de Conciliación y el Dashboard valorizado.
 *
 * - Los conteos (ciclico_lineas) se aplican en memoria en lotes cada ~0,4 s: no se vuelve a
 *   descargar nada.
 * - Fichas nuevas/eliminadas del rango y cargas AS400 sí recargan, con espera, para juntar los
 *   cientos de eventos de una carga en una sola consulta.
 * - Al reconectar, o cuando este equipo termina de subir conteos hechos sin internet, recarga.
 *
 * `recientes`: Map clave → momento del cambio (uuid de línea y `dia|SKU`), para resaltar filas.
 * `onAviso({ tipo, texto })`: errores de lectura.
 */
export function useConciliacionEnVivo(rango, { enabled = true, onAviso } = {}) {
  const enCache = cacheDatos.get(claveRango(rango));
  const [lineas, setLineas] = useState(() => enCache?.lineas ?? null);
  const [stock, setStock] = useState(() => enCache?.stock ?? null);
  const [cargando, setCargando] = useState(false);
  const [actualizado, setActualizado] = useState(() => enCache?.actualizado ?? null);
  const [recientes, setRecientes] = useState(() => new Map());
  const consulta = useRef(0);
  const fichasRef = useRef(enCache?.fichas ?? new Map()); // load_code → ficha del rango (para filtrar eventos en vivo)
  const lineasRef = useRef(enCache?.lineas ?? null);
  const rangoRef = useRef(rango);
  useEffect(() => {
    rangoRef.current = rango;
  });
  const colaRef = useRef([]);
  const timerCola = useRef(null);
  const timerRecarga = useRef(null);
  const avisoRef = useRef(onAviso);
  useEffect(() => {
    avisoRef.current = onAviso;
  });

  const cargar = useCallback(async ({ silencioso = false } = {}) => {
    if (!enabled || !navigator.onLine || !rango.ini || !rango.fin) return;
    const id = ++consulta.current;
    const r = { ini: rango.ini, fin: rango.fin };
    // Rango ya visto: se muestra al instante lo guardado y se actualiza en silencio
    const previo = cacheDatos.get(claveRango(r));
    if (previo) {
      fichasRef.current = previo.fichas;
      lineasRef.current = previo.lineas;
      setLineas(previo.lineas);
      setStock(previo.stock);
      setActualizado(previo.actualizado);
    }
    if (!silencioso && !previo) setCargando(true);
    try {
      const [l, s] = await Promise.all([
        lineasConciliacionWms(rango.ini, rango.fin),
        stockAs400(rango.ini, rango.fin).catch((err) => {
          avisoRef.current?.({ tipo: 'warn', texto: mensajeErrorSql(err) });
          return [];
        }),
      ]);
      if (id !== consulta.current) return; // llegó una consulta más nueva
      const ahora = new Date();
      fichasRef.current = l.fichas;
      lineasRef.current = l.lineas; // los eventos en cola se aplican sobre la descarga nueva
      setLineas(l.lineas);
      setStock(s);
      setActualizado(ahora);
      guardarCache(r, { fichas: l.fichas, lineas: l.lineas, stock: s, actualizado: ahora });
    } catch (err) {
      if (id === consulta.current) avisoRef.current?.({ tipo: 'error', texto: err.message || 'No se pudo leer la conciliación.' });
    } finally {
      if (id === consulta.current) setCargando(false);
    }
  }, [enabled, rango.ini, rango.fin]);

  useEffect(() => {
    const t = setTimeout(cargar, 0);
    return () => clearTimeout(t);
  }, [cargar]);

  const recargarLuego = useCallback(() => {
    clearTimeout(timerRecarga.current);
    timerRecarga.current = setTimeout(() => cargar({ silencioso: true }), 1200);
  }, [cargar]);

  const aplicarCola = useCallback(() => {
    timerCola.current = null;
    const cola = colaRef.current;
    colaRef.current = [];
    const prev = lineasRef.current;
    if (!cola.length || !prev) return;
    const ahora = Date.now();
    const marcadas = [];
    const porUuid = new Map(prev.map((l) => [l.uuid, l]));
    let nuevas = false;
    cola.forEach((c) => {
      if (c.tipo === 'DELETE') {
        porUuid.delete(c.anterior?.uuid);
        return;
      }
      const ficha = fichasRef.current.get(c.nuevo.load_code);
      if (!ficha) return;
      const fila = lineaConciliacion(c.nuevo, ficha);
      const antes = porUuid.get(fila.uuid);
      if (!antes) nuevas = true;
      if (!antes || antes.conteo !== fila.conteo || antes.sistema !== fila.sistema) marcadas.push(fila);
      porUuid.set(fila.uuid, fila);
    });
    const lista = [...porUuid.values()];
    const final = nuevas ? ordenarLineas(lista) : lista;
    lineasRef.current = final;
    setLineas(final);
    const ahoraFecha = new Date();
    setActualizado(ahoraFecha);
    // La caché sigue al día con los conteos en vivo
    if (cacheDatos.has(claveRango(rangoRef.current))) guardarCache(rangoRef.current, { lineas: final, actualizado: ahoraFecha });
    if (marcadas.length) {
      setRecientes((m) => {
        const r = new Map(m);
        marcadas.forEach((f) => {
          r.set(f.uuid, ahora);
          r.set(`${f.dia}|${String(f.sku_code).toUpperCase()}`, ahora);
        });
        return r;
      });
    }
  }, []);

  const alCambiar = useCallback((cambio) => {
    if (cambio.tabla === 'ciclico_lineas') {
      const code = cambio.nuevo?.load_code || cambio.anterior?.load_code;
      if (code && !fichasRef.current.has(code)) return;
      colaRef.current.push(cambio);
      timerCola.current ??= setTimeout(aplicarCola, 400);
    } else if (cambio.tabla === 'ciclico_fichas') {
      // Solo importan fichas que entran o salen del rango (los cambios de estado vienen por las líneas)
      if (cambio.tipo === 'INSERT' && enRango(cambio.nuevo?.registry_date, rango.ini, rango.fin)) recargarLuego();
      if (cambio.tipo === 'DELETE' && fichasRef.current.has(cambio.anterior?.load_code)) recargarLuego();
    } else if (cambio.tabla === 'ciclico_as400') {
      const f = cambio.nuevo?.fecha_descarga;
      if (!f || (f >= rango.ini && f <= rango.fin)) recargarLuego();
    }
  }, [aplicarCola, recargarLuego, rango.ini, rango.fin]);

  const estadoRt = useSupabaseRealtime(['ciclico_fichas', 'ciclico_lineas', 'ciclico_as400'], alCambiar, {
    enabled,
    onReconectar: () => cargar({ silencioso: true }),
  });

  // Este equipo terminó de subir conteos hechos sin internet → recargar
  useEffect(() => escuchar(EVENTOS.SYNC_COMPLETADO, () => recargarLuego()), [recargarLuego]);

  useEffect(() => () => {
    clearTimeout(timerCola.current);
    clearTimeout(timerRecarga.current);
  }, []);

  // Quita el resaltado de las filas que cambiaron hace más de RESALTE_MS
  useEffect(() => {
    if (!recientes.size) return undefined;
    const t = setTimeout(() => {
      const limite = Date.now() - RESALTE_MS;
      setRecientes((m) => new Map([...m].filter(([, ts]) => ts > limite)));
    }, 1000);
    return () => clearTimeout(t);
  }, [recientes]);

  return { lineas, stock, cargando, actualizado, recientes, estadoRt, cargar };
}

export const horaCorta = (d) => (d ? d.toLocaleTimeString('es-PE', { hour: '2-digit', minute: '2-digit', second: '2-digit' }) : '');
