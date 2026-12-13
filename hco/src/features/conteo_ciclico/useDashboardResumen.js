import { useCallback, useEffect, useRef, useState } from 'react';
import { useSupabaseRealtime } from '../../hooks/useSupabaseRealtime';
import { escuchar, EVENTOS } from '../../services/eventBus';
import {
  resumenDashboard,
  resumirLocal,
  lineasConciliacionWms,
  stockAs400,
  diaLocal,
  enRango,
  mensajeErrorSql,
} from '../../services/conciliacionService';

const RESALTE_MS = 4000; // cuánto queda resaltada una fila que cambió en vivo
const ESPERA_MS = 800; // junta los eventos seguidos en una sola consulta…
const ESPERA_MAX_MS = 3000; // …pero mientras se cuenta, actualiza al menos cada 3 s
const ESPERA_BUSQUEDA_MS = 350;

// Último resumen de cada rango + búsqueda: al volver a la pantalla se ve al instante y se
// actualiza por detrás. Solo en memoria (se borra al recargar la app).
const cache = new Map();
const MAX_CACHE = 6;
function guardar(clave, datos) {
  cache.delete(clave);
  cache.set(clave, datos);
  while (cache.size > MAX_CACHE) cache.delete(cache.keys().next().value);
}

/** Días AAAA-MM-DD entre ini y fin (máx. 62, para resaltar filas de líneas N). */
function diasDelRango(ini, fin) {
  const dias = [];
  const d = new Date(`${ini}T12:00:00`);
  const f = new Date(`${fin}T12:00:00`);
  while (d <= f && dias.length < 62) {
    dias.push(diaLocal(d));
    d.setDate(d.getDate() + 1);
  }
  return dias;
}

/**
 * Resumen del dashboard valorizado calculado en el servidor (ciclico_dashboard_resumen.sql):
 * 1 fila por día + SKU (WMS y AS400) y los totales del ERU, sin descargar las líneas.
 *
 * - En vivo: cualquier cambio de líneas, fichas o stock AS400 del rango vuelve a pedir el resumen
 *   (una consulta liviana), juntando los eventos seguidos y como máximo cada 3 s mientras se cuenta.
 * - `q` (buscador de SKU) solo cambia el ERU en el servidor; se espera a que deje de escribir.
 * - Si el SQL aún no se corrió, arma el mismo resumen en el navegador (modo lento) y avisa.
 *
 * Devuelve { datos: { wms, as400, eru } | null, cargando, actualizado, recientes, estadoRt, cargar, modoLocal }.
 */
export function useDashboardResumen(rango, q, { enabled = true, onAviso } = {}) {
  const [qListo, setQListo] = useState(() => (q || '').trim().toLowerCase());
  useEffect(() => {
    const t = setTimeout(() => setQListo((q || '').trim().toLowerCase()), ESPERA_BUSQUEDA_MS);
    return () => clearTimeout(t);
  }, [q]);

  const clave = `${rango.ini}|${rango.fin}|${qListo}`;
  const [datos, setDatos] = useState(() => cache.get(clave)?.datos ?? null);
  const [actualizado, setActualizado] = useState(() => cache.get(clave)?.actualizado ?? null);
  const [cargando, setCargando] = useState(false);
  const [modoLocal, setModoLocal] = useState(false);
  const [recientes, setRecientes] = useState(() => new Map());
  const consulta = useRef(0);
  const pendientes = useRef(new Set()); // claves día|SKU que cambiaron, para resaltarlas al llegar el resumen
  const timer = useRef(null);
  const primerEvento = useRef(0);
  const avisoRef = useRef(onAviso);
  useEffect(() => {
    avisoRef.current = onAviso;
  });

  const cargar = useCallback(async ({ silencioso = false } = {}) => {
    if (!enabled || !navigator.onLine || !rango.ini || !rango.fin) return;
    const id = ++consulta.current;
    const previo = cache.get(clave);
    if (previo) {
      setDatos(previo.datos);
      setActualizado(previo.actualizado);
    }
    if (!silencioso && !previo) setCargando(true);
    try {
      let r;
      try {
        r = await resumenDashboard(rango.ini, rango.fin, qListo);
        setModoLocal(false);
      } catch (err) {
        if (!err.faltaSql) throw err;
        // Respaldo: mismo resumen armado en el navegador con todas las líneas
        setModoLocal(true);
        avisoRef.current?.({ tipo: 'warn', texto: err.message });
        const [l, s] = await Promise.all([
          lineasConciliacionWms(rango.ini, rango.fin),
          stockAs400(rango.ini, rango.fin).catch((e) => {
            avisoRef.current?.({ tipo: 'warn', texto: mensajeErrorSql(e) });
            return [];
          }),
        ]);
        r = resumirLocal(l.lineas, s, qListo);
      }
      if (id !== consulta.current) return; // llegó una consulta más nueva
      const ahora = new Date();
      setDatos(r);
      setActualizado(ahora);
      guardar(clave, { datos: r, actualizado: ahora });
      if (pendientes.current.size) {
        const marcadas = [...pendientes.current];
        pendientes.current.clear();
        const t = Date.now();
        setRecientes((m) => {
          const n = new Map(m);
          marcadas.forEach((k) => n.set(k, t));
          return n;
        });
      }
    } catch (err) {
      if (id === consulta.current) avisoRef.current?.({ tipo: 'error', texto: err.message || 'No se pudo leer el dashboard.' });
    } finally {
      if (id === consulta.current) setCargando(false);
    }
  }, [enabled, rango.ini, rango.fin, qListo, clave]);

  useEffect(() => {
    const t = setTimeout(cargar, 0);
    return () => clearTimeout(t);
  }, [cargar]);

  // Junta eventos seguidos: espera 0,8 s de calma, pero no más de 3 s desde el primero
  const programar = useCallback(() => {
    const ahora = Date.now();
    if (!timer.current) primerEvento.current = ahora;
    clearTimeout(timer.current);
    const espera = Math.max(0, Math.min(ESPERA_MS, primerEvento.current + ESPERA_MAX_MS - ahora));
    timer.current = setTimeout(() => {
      timer.current = null;
      cargar({ silencioso: true });
    }, espera);
  }, [cargar]);

  const alCambiar = useCallback((cambio) => {
    const { ini, fin } = rango;
    if (cambio.tabla === 'ciclico_lineas') {
      const l = cambio.nuevo || cambio.anterior;
      if (!l) return;
      const sku = String(l.sku_code || '').toUpperCase();
      if (l.line_status === 'N') {
        // Las líneas N tienen la fecha en que se agregaron, no la de su ficha: si pudo ser de una
        // ficha del rango, se actualiza y se resaltan esos SKU en todos los días del rango
        const dia = diaLocal(l.registry_date);
        if (dia && dia < ini) return;
        diasDelRango(ini, fin).forEach((d) => pendientes.current.add(`${d}|${sku}`));
      } else {
        // Las líneas originales nacen con la misma fecha que su ficha
        if (!enRango(l.registry_date, ini, fin)) return;
        pendientes.current.add(`${diaLocal(l.registry_date)}|${sku}`);
      }
      programar();
    } else if (cambio.tabla === 'ciclico_fichas') {
      if (enRango(cambio.nuevo?.registry_date, ini, fin) || enRango(cambio.anterior?.registry_date, ini, fin)) programar();
    } else if (cambio.tabla === 'ciclico_as400') {
      const f = cambio.nuevo?.fecha_descarga || cambio.anterior?.fecha_descarga;
      if (!f || (f >= ini && f <= fin)) programar();
    }
  }, [rango, programar]);

  const estadoRt = useSupabaseRealtime(['ciclico_fichas', 'ciclico_lineas', 'ciclico_as400'], alCambiar, {
    enabled,
    onReconectar: () => cargar({ silencioso: true }),
  });

  // Este equipo terminó de subir conteos hechos sin internet → actualizar
  useEffect(() => escuchar(EVENTOS.SYNC_COMPLETADO, programar), [programar]);
  useEffect(() => () => clearTimeout(timer.current), []);

  // Quita el resaltado de las filas que cambiaron hace más de RESALTE_MS
  useEffect(() => {
    if (!recientes.size) return undefined;
    const t = setTimeout(() => {
      const limite = Date.now() - RESALTE_MS;
      setRecientes((m) => new Map([...m].filter(([, ts]) => ts > limite)));
    }, 1000);
    return () => clearTimeout(t);
  }, [recientes]);

  return { datos, cargando, actualizado, recientes, estadoRt, cargar, modoLocal };
}
