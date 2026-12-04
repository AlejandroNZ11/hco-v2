import { useCallback, useEffect, useRef, useState } from 'react';
import { useSupabaseRealtime } from '../../hooks/useSupabaseRealtime';
import { escuchar, EVENTOS } from '../../services/eventBus';
import {
  lineasConciliacionWms,
  lineaConciliacion,
  ordenarLineas,
  enRango,
  stockAs400,
  mensajeErrorSql,
} from '../../services/conciliacionService';

const RESALTE_MS = 4000; // cuánto queda resaltada una fila que cambió en vivo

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
  const [lineas, setLineas] = useState(null);
  const [stock, setStock] = useState(null);
  const [cargando, setCargando] = useState(false);
  const [actualizado, setActualizado] = useState(null);
  const [recientes, setRecientes] = useState(() => new Map());
  const consulta = useRef(0);
  const fichasRef = useRef(new Map()); // load_code → ficha del rango (para filtrar eventos en vivo)
  const lineasRef = useRef(null);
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
    if (!silencioso) setCargando(true);
    try {
      const [l, s] = await Promise.all([
        lineasConciliacionWms(rango.ini, rango.fin),
        stockAs400(rango.ini, rango.fin).catch((err) => {
          avisoRef.current?.({ tipo: 'warn', texto: mensajeErrorSql(err) });
          return [];
        }),
      ]);
      if (id !== consulta.current) return; // llegó una consulta más nueva
      fichasRef.current = l.fichas;
      lineasRef.current = l.lineas; // los eventos en cola se aplican sobre la descarga nueva
      setLineas(l.lineas);
      setStock(s);
      setActualizado(new Date());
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
    setActualizado(new Date());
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
