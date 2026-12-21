import { useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useLiveQuery } from 'dexie-react-hooks';
import { FaEye, FaTrashAlt, FaPlus, FaFileExcel, FaSyncAlt, FaLock, FaChevronLeft, FaChevronRight, FaMinusCircle, FaPlayCircle, FaTimesCircle, FaCheckCircle, FaBalanceScale, FaBinoculars, FaUndo } from 'react-icons/fa';
import { localDb } from '../../services/localDb';
import {
  ESTADOS,
  nombreConteo,
  obtenerUsuarioCiclico,
  refrescarFichas,
  registrarCambioRemotoFicha,
  fichasConPendientes,
  leerRechazos,
  limpiarRechazos,
  EVENTO_RECHAZO_CICLICO,
  eliminarFicha,
  exportarFichas,
  habilitarSiguienteConteoVarios,
  revertirConteoVarios,
  formatearFechaHora,
} from '../../services/ciclicoService';
import { useSupabaseRealtime } from '../../hooks/useSupabaseRealtime';
import { useNetwork } from '../../hooks/useNetwork';
import { escuchar, EVENTOS } from '../../services/eventBus';
import IndicadorEnVivo from '../../components/IndicadorEnVivo';
import { useEsMovil } from './useEsMovil';
import './ciclico.css';

const POR_PAGINA = 50;
const FILTROS_INICIALES = { estado: 'all', conteo: 'all', texto: '', ini: '', fin: '' };
/** Minúsculas y sin tildes, para buscar "Angel" y encontrar "Ángel". */
const normalizarTexto = (s) => String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();

// Respaldo de lo contado que el servidor no aceptó: CSV que abre en Excel
function descargarRespaldo(r) {
  const cols = ['ubicacion', 'sku', 'descripcion', 'lote', 'vencimiento', 'cantidad', 'comentario'];
  const celda = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;
  const csv = [cols.join(';'), ...r.lineas.map((l) => cols.map((c) => celda(l[c])).join(';'))].join('\r\n');
  const url = URL.createObjectURL(new Blob(['﻿' + csv], { type: 'text/csv;charset=utf-8' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = `respaldo_${r.load_code}_${String(r.fecha).slice(0, 10)}.csv`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
const fechaDia = (f) => {
  const d = new Date(f);
  if (Number.isNaN(d.getTime())) return '';
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

/** La ficha ya no necesita más conteos: Conforme, o No conforme tras el 3er conteo. */
const fichaCerrada = (f) => f.order_status === 4 || (f.order_status === 3 && Number(f.check_status) >= 3);
/** No conforme en 1er/2do conteo: falta recontar sus faltantes/sobrantes en el siguiente conteo. */
const faltaRecontar = (f) => f.order_status === 3 && Number(f.check_status) < 3;
/** Pendiente en 2do/3er conteo: se puede deshacer el habilitado (vuelve al conteo anterior). */
const esRevertible = (f) => f.order_status === 1 && Number(f.check_status) > 1;

/**
 * Líneas hechas de la ficha según los conteos. Las líneas por recontar (No conforme en 1er o 2do
 * conteo) siguen pendientes, así que la ficha solo llega a 100% cuando ya no requiere otro conteo.
 */
function avanceFicha(f) {
  const total = Number(f.lineas) || 0;
  if (f.lineas_pendientes !== undefined && f.lineas_pendientes !== null) {
    return Math.min(total, Math.max(0, total - Number(f.lineas_pendientes)));
  }
  if (fichaCerrada(f)) return total; // aún sin el dato del servidor
  if (f.order_status === 1 && Number(f.check_status) === 1) return 0;
  return null;
}

/**
 * Avance de cantidad: líneas que ya tienen cantidad, sin importar si deben recontarse.
 * No conforme / Conforme → todo se contó. Pendiente / En progreso → lineas_pendientes son
 * justo las líneas del conteo vigente sin cantidad (ahí no se suman recuentos).
 */
function avanceCantidad(f) {
  const total = Number(f.lineas) || 0;
  if (f.order_status === 3 || f.order_status === 4) return total;
  if (f.lineas_pendientes !== undefined && f.lineas_pendientes !== null) {
    return Math.min(total, Math.max(0, total - Number(f.lineas_pendientes)));
  }
  if (f.order_status === 1 && Number(f.check_status) === 1) return 0;
  return null;
}

/** Qué le falta a la ficha, en palabras. */
function etapaFicha(f) {
  if (fichaCerrada(f)) return { texto: 'Cerrada', clase: 'ok' };
  if (faltaRecontar(f)) return { texto: `Falta ${nombreConteo(Number(f.check_status) + 1)}`, clase: 'error' };
  return { texto: `En ${nombreConteo(f.check_status)}`, clase: 'info' };
}

const porcentaje = (parte, total) => (total > 0 ? Math.round((parte * 100) / total) : 0);

function BarraAvance({ valor, alto = 8 }) {
  const v = Math.max(0, Math.min(100, valor));
  // Semáforo: rojo < 50% · amarillo 50–99% · verde 100%
  const color = v >= 100 ? '#16a34a' : v >= 50 ? '#f59e0b' : '#dc2626';
  return (
    <div className="cc-barra" style={{ height: alto }} role="progressbar" aria-valuenow={v} aria-valuemin={0} aria-valuemax={100}>
      <div className="cc-barra-relleno" style={{ width: `${v}%`, background: color }} />
    </div>
  );
}

const ICONO_ESTADO ={ 1: FaMinusCircle, 2: FaPlayCircle, 3: FaTimesCircle, 4: FaCheckCircle };
const COLOR_ICONO = { 1: '#6c757d', 2: '#ffc107', 3: '#dc3545', 4: '#198754' };

/** Círculo de estado (mismo diseño que el sistema anterior). conTexto muestra además el nombre. */
export function EstadoFicha({ estado, onClick, titulo, conTexto = false }) {
  const n = ESTADOS[estado] ? Number(estado) : 1;
  const Icono = ICONO_ESTADO[n];
  const contenido = (
    <>
      <Icono size={20} color={COLOR_ICONO[n]} style={{ background: '#fff', borderRadius: '50%' }} />
      {conTexto && <span style={{ color: ESTADOS[n].color }}>{ESTADOS[n].texto}</span>}
    </>
  );
  if (!onClick) {
    return <span className="cc-estado-icono" title={titulo || ESTADOS[n].texto}>{contenido}</span>;
  }
  return (
    <button type="button" className="cc-estado-icono boton" onClick={onClick} title={titulo || ESTADOS[n].texto} aria-label={ESTADOS[n].texto}>
      {contenido}
    </button>
  );
}

export function LeyendaEstados() {
  return (
    <div className="cc-leyenda">
      <b className="cc-leyenda-titulo">LEYENDA:</b>
      {[1, 2, 3, 4].map((n) => (
        <EstadoFicha key={n} estado={n} conTexto />
      ))}
    </div>
  );
}

/** Anterior · Página X de Y · Siguiente */
function ControlesPagina({ pag, total, onCambiar }) {
  return (
    <span className="cc-pag-controles">
      <button type="button" className="cc-btn borde-gris cc-btn-pag" disabled={pag <= 1} onClick={() => onCambiar(pag - 1)}>
        <FaChevronLeft /> Anterior
      </button>
      <span className="cc-pag-indicador">
        Página {pag} de {total}
      </span>
      <button type="button" className="cc-btn borde-gris cc-btn-pag" disabled={pag >= total} onClick={() => onCambiar(pag + 1)}>
        Siguiente <FaChevronRight />
      </button>
    </span>
  );
}

/** Una ficha en el celular: los mismos datos que la fila de la tabla, sin desplazarse a la derecha. */
function TarjetaFicha({ f, n, usuario, online, pendiente, verCantidad, revertible, marcada, ocupado, onMarcar, onContar, onDetalle, onEliminar }) {
  const estado = ESTADOS[f.order_status] ? Number(f.order_status) : 1;
  const Icono = ICONO_ESTADO[estado];
  const mia = estado === 2 && f.order_by === usuario.dni;
  const puedeContar = estado === 1 || mia || (estado === 2 && !f.order_by);
  const lineas = Number(f.lineas) || 0;
  const hechas = avanceFicha(f);
  const cant = verCantidad ? avanceCantidad(f) : null;
  const etapa = etapaFicha(f);
  const fechas = [
    { titulo: 'Registrado', fecha: f.registry_date },
    ...[1, 2, 3].map((c) => ({ titulo: nombreConteo(c), fecha: f[`check${c}_fin`], quien: f[`check${c}_fin_by`] })),
  ].filter((x) => x.fecha);

  return (
    <article className={`cc-ficha e${estado} ${marcada ? 'marcada' : ''}`}>
      <div className="cc-ficha-cab">
        <span className="cc-tarjeta-n">{n}</span>
        <div className="cc-ficha-nombre">
          <b>{f.order_group}</b>
          <span className="cc-sub">
            {f.load_code}
            {pendiente && <span className="cc-badge-sync">Pend. sync</span>}
          </span>
        </div>
        <button type="button" className="cc-ficha-estado" onClick={onContar}>
          <Icono size={13} color={COLOR_ICONO[estado]} /> {ESTADOS[estado].texto}
        </button>
      </div>

      <div className="cc-ficha-etiquetas">
        <span className={`cc-estado-conteo c${Number(f.check_status) || 1}`}>{nombreConteo(f.check_status)}</span>
        {(fichaCerrada(f) || faltaRecontar(f)) && <span className={`cc-etapa ${etapa.clase}`}>{etapa.texto}</span>}
        {estado === 2 && (
          <span className={`cc-ficha-contador ${mia ? 'mia' : ''}`}>
            <FaLock /> {mia ? 'La está contando usted' : f.order_by_nombre || f.order_by}
          </span>
        )}
      </div>

      {hechas !== null && <AvanceTarjeta titulo="Avance" hechas={hechas} lineas={lineas} verTotal={usuario.esAdmin} />}
      {cant !== null && <AvanceTarjeta titulo="Cantidad" hechas={cant} lineas={lineas} verTotal />}

      {fechas.length > 0 && (
        <dl className="cc-ficha-fechas">
          {fechas.map((x) => (
            <div key={x.titulo}>
              <dt>{x.titulo}</dt>
              <dd>
                {formatearFechaHora(x.fecha)}
                {x.quien && <span>{x.quien}</span>}
              </dd>
            </div>
          ))}
        </dl>
      )}

      {(puedeContar || usuario.esAdmin || revertible) && (
        <div className="cc-ficha-acciones">
          {revertible && (
            <label className="cc-ficha-marcar">
              <input type="checkbox" className="cc-check" checked={marcada} disabled={ocupado} onChange={(e) => onMarcar(e.target.checked)} /> Revertir
            </label>
          )}
          {puedeContar && (
            <button type="button" className="cc-btn primario" onClick={onContar}>
              <FaPlayCircle /> {mia ? 'Continuar' : 'Contar'}
            </button>
          )}
          {usuario.esAdmin && (
            <button type="button" className="cc-btn secundario" onClick={onDetalle}>
              <FaEye /> Detalle
            </button>
          )}
          {usuario.esAdmin && (
            <button type="button" className="cc-btn borde-rojo cc-ficha-eliminar" onClick={onEliminar} disabled={!online} aria-label={`Eliminar ficha ${f.order_group}`}>
              <FaTrashAlt />
            </button>
          )}
        </div>
      )}
    </article>
  );
}

function AvanceTarjeta({ titulo, hechas, lineas, verTotal }) {
  const pct = porcentaje(hechas, lineas);
  return (
    <div className="cc-ficha-avance">
      <span>{titulo}</span>
      <BarraAvance valor={pct} />
      <b>{pct}%</b>
      <small>{verTotal ? `${hechas} / ${lineas}` : hechas}</small>
    </div>
  );
}

function Contenido() {
  const navigate = useNavigate();
  const online = useNetwork();
  const esMovil = useEsMovil();
  const listaRef = useRef(null);
  const [usuario] = useState(obtenerUsuarioCiclico);
  const fichas = useLiveQuery(() => localDb.ciclico_fichas.toArray(), [], null);
  const pendientes = useLiveQuery(fichasConPendientes, [], new Set());
  const [rechazos, setRechazos] = useState(leerRechazos);
  const [actualizando, setActualizando] = useState(false);
  const [exportando, setExportando] = useState(false);
  const [habilitando, setHabilitando] = useState(null); // { conteo, texto } mientras corre el habilitado/revertido masivo
  const [seleccion, setSeleccion] = useState(() => new Set()); // load_code de fichas marcadas para revertir
  const [filtros, setFiltros] = useState(FILTROS_INICIALES);
  const [pagina, setPagina] = useState(1);
  const [aviso, setAviso] = useState(null);

  const refrescar = async (forzar = false) => {
    if (!navigator.onLine) return;
    setActualizando(true);
    try {
      await refrescarFichas({ forzar });
    } finally {
      setActualizando(false);
    }
  };

  useEffect(() => {
    const t = setTimeout(() => refrescar(), 0);
    const q1 = escuchar(EVENTOS.SYNC_COMPLETADO, () => refrescar(true));
    const q2 = escuchar(EVENTO_RECHAZO_CICLICO, (lista) => setRechazos(lista || leerRechazos()));
    return () => {
      clearTimeout(t);
      q1();
      q2();
    };
  }, []);

  const estadoRealtime = useSupabaseRealtime('ciclico_fichas', registrarCambioRemotoFicha, { onReconectar: () => refrescar(true) });

  useEffect(() => {
    if (!aviso) return undefined;
    const t = setTimeout(() => setAviso(null), 5000);
    return () => clearTimeout(t);
  }, [aviso]);

  const cambiar = (campo, valor) => {
    setFiltros((f) => ({ ...f, [campo]: valor }));
    setPagina(1);
  };

  // Filtro por texto, conteo y fechas (los KPI se calculan sobre esto, antes del filtro de estado).
  // El texto busca en la ficha y en quien la cuenta ahora o la contó en el 1er, 2do o 3er conteo.
  const base = useMemo(() => {
    const q = normalizarTexto(filtros.texto.trim());
    return [...(fichas || [])]
      .filter((f) => {
        if (filtros.conteo !== 'all' && String(Number(f.check_status) || 1) !== filtros.conteo) return false;
        if (q) {
          const donde = [f.order_group, f.load_code, f.order_by_nombre, f.check1_fin_by, f.check2_fin_by, f.check3_fin_by].join(' ');
          if (!normalizarTexto(donde).includes(q)) return false;
        }
        const dia = fechaDia(f.registry_date);
        if (filtros.ini && dia < filtros.ini) return false;
        if (filtros.fin && dia > filtros.fin) return false;
        return true;
      })
      // Día más reciente primero (día Lima, no la hora: varias cargas del mismo día van juntas) y dentro del día de A a Z
      .map((f) => ({ f, dia: f.registry_date ? fechaDia(f.registry_date) : '' }))
      .sort((a, b) => b.dia.localeCompare(a.dia)
        || String(a.f.order_group ?? '').localeCompare(String(b.f.order_group ?? ''), 'es', { numeric: true, sensitivity: 'base' })
        || String(a.f.load_code ?? '').localeCompare(String(b.f.load_code ?? ''), 'es', { numeric: true }))
      .map(({ f }) => f);
  }, [fichas, filtros.texto, filtros.conteo, filtros.ini, filtros.fin]);

  const kpis = useMemo(() => {
    const c = { all: base.length, 1: 0, 2: 0, 3: 0, 4: 0 };
    base.forEach((f) => (c[f.order_status] = (c[f.order_status] || 0) + 1));
    return c;
  }, [base]);

  // Avance del periodo: sin fechas en el filtro es el día de hoy; con Desde/Hasta usa ese rango
  const avanceDia = useMemo(() => {
    const hoy = fechaDia(new Date());
    const ini = filtros.ini || (filtros.fin ? '' : hoy);
    const fin = filtros.fin || (filtros.ini ? '' : hoy);
    const r = { fichas: 0, total: 0, hechas: 0, contadas: 0, cerradas: 0, recontar: 0, enCurso: 0 };
    (fichas || []).forEach((f) => {
      const dia = fechaDia(f.registry_date);
      if (!dia || (ini && dia < ini) || (fin && dia > fin)) return;
      r.fichas += 1;
      r.total += Number(f.lineas) || 0;
      r.hechas += avanceFicha(f) || 0;
      r.contadas += avanceCantidad(f) || 0;
      if (fichaCerrada(f)) r.cerradas += 1;
      else if (faltaRecontar(f)) r.recontar += 1;
      else r.enCurso += 1;
    });
    const corta = (d) => d.split('-').reverse().join('/');
    let periodo;
    let titulo;
    if (ini === hoy && fin === hoy) {
      periodo = 'hoy';
      titulo = 'Avance efectividad del día';
    } else if (ini && ini === fin) {
      periodo = `el ${corta(ini)}`;
      titulo = `Avance del ${corta(ini)}`;
    } else {
      periodo = ini && fin ? `${corta(ini)} – ${corta(fin)}` : ini ? `desde ${corta(ini)}` : `hasta ${corta(fin)}`;
      titulo = 'Avance del periodo';
    }
    return { ...r, periodo, titulo, pct: porcentaje(r.hechas, r.total), pctCant: porcentaje(r.contadas, r.total) };
  }, [fichas, filtros.ini, filtros.fin]);
  const verAvanceCantidad = ['SUPERADMIN', 'SUPERVISOR'].includes(usuario.rol);
  // Habilitar el 2do / 3er conteo de todas las filtradas a la vez: solo supervisores y superadmin
  const puedeHabilitarMasivo = ['SUPERADMIN', 'SUPERVISOR'].includes(usuario.rol);
  // Revertir el habilitado del 2do/3er conteo: solo superadmin
  const puedeRevertir = usuario.rol === 'SUPERADMIN';

  const filtradas = useMemo(
    () => (filtros.estado === 'all' ? base : base.filter((f) => String(f.order_status) === filtros.estado)),
    [base, filtros.estado],
  );
  const totalPaginas = Math.max(1, Math.ceil(filtradas.length / POR_PAGINA));
  const pag = Math.min(pagina, totalPaginas);
  const visibles = filtradas.slice((pag - 1) * POR_PAGINA, pag * POR_PAGINA);

  const abrirConteo = (f) => {
    if (f.order_status === 3 || f.order_status === 4) {
      alert(
        `La ficha "${f.order_group}" está cerrada (${ESTADOS[f.order_status].texto}).` +
          (f.order_status === 3 ? '\nUn administrador debe habilitar el siguiente conteo desde el detalle.' : ''),
      );
      return;
    }
    if (f.order_status === 2 && f.order_by && f.order_by !== usuario.dni) {
      alert(`La ficha está siendo contada por:\n${f.order_by_nombre || f.order_by}`);
      return;
    }
    navigate(`/ciclico/conteo/${encodeURIComponent(f.load_code)}`);
  };

  const borrar = async (f) => {
    const msg =
      `¿Eliminar la ficha "${f.order_group}" (${f.load_code})?\n` +
      `Se borrarán sus ${f.lineas} línea(s) y todos sus conteos. Esta acción NO se puede deshacer.` +
      (f.order_status === 2 ? `\n\n⚠ Está EN PROGRESO por ${f.order_by_nombre || f.order_by}.` : '');
    if (!window.confirm(msg)) return;
    try {
      await eliminarFicha(f.load_code);
      setAviso({ tipo: 'ok', texto: `Ficha "${f.order_group}" eliminada.` });
    } catch (err) {
      alert(err.message);
    }
  };

  const exportar = async () => {
    if (!filtradas.length) return alert('No hay fichas con los filtros actuales.');
    setExportando(true);
    try {
      const n = await exportarFichas(filtradas.map((f) => f.load_code));
      setAviso({ tipo: 'ok', texto: `Exportadas ${n} línea(s) de ${filtradas.length} ficha(s).` });
    } catch (err) {
      alert(err.message || 'No se pudo exportar.');
    } finally {
      setExportando(false);
    }
  };

  // Fichas filtradas que esperan el siguiente conteo (No conforme en 1er o 2do conteo), por conteo destino
  const porHabilitar = useMemo(() => {
    const r = { 2: [], 3: [] };
    filtradas.filter(faltaRecontar).forEach((f) => r[Number(f.check_status) + 1]?.push(f));
    return r;
  }, [filtradas]);

  // conteo: 2 → habilita el 2do conteo · 3 → habilita el 3er conteo
  const habilitarFiltradas = async (conteo) => {
    const lista = porHabilitar[conteo];
    if (!lista?.length) return;
    const nombreC = nombreConteo(conteo);
    if (
      !window.confirm(
        `¿Habilitar el ${nombreC} de ${lista.length} ficha(s) No conforme (las de los filtros actuales)?\n\n` +
          'En cada ficha, las líneas con faltante/sobrante pasarán a recontarse y la ficha volverá a Pendiente.',
      )
    ) return;
    setHabilitando({ conteo, texto: `Habilitando 0 / ${lista.length}…` });
    try {
      const { ok, errores } = await habilitarSiguienteConteoVarios(
        lista.map((f) => f.load_code),
        (n, total) => setHabilitando({ conteo, texto: `Habilitando ${n} / ${total}…` }),
      );
      if (errores.length) {
        const nombre = Object.fromEntries(lista.map((f) => [f.load_code, f.order_group]));
        alert(
          `Se habilitaron ${ok.length} ficha(s). Fallaron ${errores.length}:\n\n` +
            errores.slice(0, 15).map((e) => `• ${nombre[e.load_code] || e.load_code}: ${e.mensaje}`).join('\n') +
            (errores.length > 15 ? `\n… y ${errores.length - 15} más.` : ''),
        );
      }
      if (ok.length) setAviso({ tipo: 'ok', texto: `${nombreC} habilitado en ${ok.length} ficha(s).` });
    } finally {
      setHabilitando(null);
    }
  };

  // Revertir el habilitado del 2do/3er conteo (fichas Pendientes en 2do o 3er conteo), elegidas una por una
  const seleccionadas = useMemo(() => filtradas.filter((f) => seleccion.has(f.load_code) && esRevertible(f)), [filtradas, seleccion]);
  const revertiblesPagina = visibles.filter(esRevertible);
  const todasPaginaMarcadas = revertiblesPagina.length > 0 && revertiblesPagina.every((f) => seleccion.has(f.load_code));
  const marcar = (code, si) =>
    setSeleccion((s) => {
      const n = new Set(s);
      if (si) n.add(code);
      else n.delete(code);
      return n;
    });
  const marcarPagina = (si) =>
    setSeleccion((s) => {
      const n = new Set(s);
      revertiblesPagina.forEach((f) => (si ? n.add(f.load_code) : n.delete(f.load_code)));
      return n;
    });

  const revertirSeleccionadas = async () => {
    const lista = seleccionadas;
    if (!lista.length) return;
    const detalle = lista
      .slice(0, 15)
      .map((f) => `• ${f.order_group}: ${nombreConteo(f.check_status)} → ${nombreConteo(Number(f.check_status) - 1)}`)
      .join('\n');
    if (
      !window.confirm(
        `¿Revertir el conteo de ${lista.length} ficha(s)?\n\n${detalle}${lista.length > 15 ? `\n… y ${lista.length - 15} más.` : ''}\n\n` +
          'Cada ficha vuelve al conteo anterior como quedó al cerrarlo (No conforme), como si no se hubiera habilitado.\n' +
          'Si ya se había contado algo en el conteo que se deshace (ficha liberada), se borra.',
      )
    ) return;
    setHabilitando({ conteo: 'rev', texto: `Revirtiendo 0 / ${lista.length}…` });
    try {
      const { ok, errores } = await revertirConteoVarios(
        lista.map((f) => f.load_code),
        (n, total) => setHabilitando({ conteo: 'rev', texto: `Revirtiendo ${n} / ${total}…` }),
      );
      if (errores.length) {
        const nombre = Object.fromEntries(lista.map((f) => [f.load_code, f.order_group]));
        alert(
          `Se revirtieron ${ok.length} ficha(s). Fallaron ${errores.length}:\n\n` +
            errores.slice(0, 15).map((e) => `• ${nombre[e.load_code] || e.load_code}: ${e.mensaje}`).join('\n') +
            (errores.length > 15 ? `\n… y ${errores.length - 15} más.` : ''),
        );
      }
      if (ok.length) setAviso({ tipo: 'ok', texto: `Conteo revertido en ${ok.length} ficha(s): volvieron al conteo anterior.` });
      setSeleccion(new Set(errores.map((e) => e.load_code)));
    } finally {
      setHabilitando(null);
    }
  };

  const kpiDef = [
    ['all', 'Todas', '#0f4c81', '#e0ecf8', 'Todas'],
    ['1', 'Pendiente', ESTADOS[1].color, ESTADOS[1].fondo, 'Pendiente'],
    ['2', 'En progreso', ESTADOS[2].color, ESTADOS[2].fondo, 'Progreso'],
    ['3', 'No conforme', ESTADOS[3].color, ESTADOS[3].fondo, 'No conf.'],
    ['4', 'Conforme', ESTADOS[4].color, ESTADOS[4].fondo, 'Conforme'],
  ];
  let textoVacio = 'Cargando fichas…';
  if (fichas?.length) textoVacio = 'No hay fichas con esos filtros.';
  else if (fichas) textoVacio = online ? 'Aún no hay fichas. Use "Agregar fichas".' : 'Sin internet y sin datos guardados en este dispositivo.';
  // Celular: al cambiar de página desde abajo, vuelve al inicio de la lista
  const cambiarPaginaDesdePie = (p) => {
    setPagina(p);
    listaRef.current?.scrollIntoView({ block: 'start' });
  };
  const columnas = (usuario.esAdmin ? 13 : 10) + (verAvanceCantidad ? 1 : 0) + (puedeRevertir ? 1 : 0);

  return (
    <div className="cc-page">
      <LeyendaEstados />
      <div className="cc-top">
        <section className="cc-card cc-hero">
          <div className="cc-hero-cuerpo">
            <div className="cc-hero-info">
              {/* Título y etiquetas en una sola línea (encabezado más delgado) */}
              <div className="cc-hero-titulo">
                <h1>Conteo Cíclico</h1>
                <div className="cc-pills">
                  <span className="cc-pill">INVENTARIO</span>
                  {online ? <IndicadorEnVivo estado={estadoRealtime} /> : <span className="cc-pill warn">Sin internet · datos guardados</span>}
                  {actualizando && <span className="cc-pill warn">Actualizando…</span>}
                </div>
              </div>
              <p title="El conteo es ciego: no se muestra la cantidad del sistema.">
                Toque el estado de una ficha para contarla.
                <span className="cc-texto-extra"> El conteo es ciego: no se muestra la cantidad del sistema.</span>
              </p>
            </div>
            <div className={`cc-avances ${verAvanceCantidad ? '' : 'uno'}`}>
              {verAvanceCantidad && (
                <div
                  className="cc-avance-dia cc-avance-cant"
                  title={`Líneas con cantidad registrada en las fichas de ${avanceDia.periodo}, sin contar los recuentos del 2do y 3er conteo. Cambie Desde/Hasta para ver otras fechas.`}
                >
                  <div className="cc-avance-dia-pct">{avanceDia.pctCant}%</div>
                  <div className="cc-avance-dia-cuerpo">
                    <div className="cc-avance-dia-cab">
                      <span>Avance de conteo del día{avanceDia.periodo !== 'hoy' && <em className="cc-avance-periodo"> · {avanceDia.periodo}</em>}</span>
                      <b>{avanceDia.fichas ? `${avanceDia.contadas} / ${avanceDia.total} líneas` : `Sin fichas ${avanceDia.periodo}`}</b>
                    </div>
                    <BarraAvance valor={avanceDia.pctCant} alto={10} />
                    {avanceDia.fichas > 0 && (
                      <div className="cc-avance-dia-chips">
                        <span className="info">{avanceDia.total - avanceDia.contadas} línea(s) por contar</span>
                      </div>
                    )}
                  </div>
                </div>
              )}
              <div
                className="cc-avance-dia"
                title={`Líneas hechas de las fichas registradas ${avanceDia.periodo === 'hoy' ? 'hoy' : `(${avanceDia.periodo})`}. Las líneas que deben recontarse en el 2do o 3er conteo siguen pendientes hasta contarlas. Cambie Desde/Hasta para ver otras fechas.`}
              >
                <div className="cc-avance-dia-pct">{avanceDia.pct}%</div>
                <div className="cc-avance-dia-cuerpo">
                  <div className="cc-avance-dia-cab">
                    <span>{avanceDia.titulo}{avanceDia.titulo === 'Avance del periodo' && <em className="cc-avance-periodo"> · {avanceDia.periodo}</em>}</span>
                    <b>{avanceDia.fichas ? `${avanceDia.hechas} / ${avanceDia.total} líneas` : `Sin fichas ${avanceDia.periodo}`}</b>
                  </div>
                  <BarraAvance valor={avanceDia.pct} alto={10} />
                  {avanceDia.fichas > 0 && (
                    <div className="cc-avance-dia-chips">
                      <span className="ok">{avanceDia.cerradas} cerrada(s)</span>
                      <span className="info">{avanceDia.enCurso} en conteo</span>
                      {avanceDia.recontar > 0 && <span className="error">{avanceDia.recontar} por recontar</span>}
                    </div>
                  )}
                </div>
              </div>
            </div>
          </div>
        </section>
        <section className="cc-card cc-kpis">
          {kpiDef.map(([k, t, color, fondo, corto]) => (
            <div
              key={k}
              className={`cc-kpi ${filtros.estado === k ? 'activo' : ''}`}
              style={{ color, background: fondo }}
              onClick={() => cambiar('estado', k)}
              role="button"
              tabIndex={0}
            >
              <span className="cc-texto-largo">{t}</span>
              <span className="cc-texto-corto">{corto}</span>
              <strong>{kpis[k] || 0}</strong>
              <em className="cc-kpi-pct">{porcentaje(kpis[k] || 0, kpis.all)}%</em>
            </div>
          ))}
        </section>
      </div>

      {rechazos.length > 0 && (
        <div className="cc-aviso error">
          El servidor no aceptó {rechazos.length} envío(s) hechos sin internet (la ficha fue liberada, reiniciada o eliminada mientras tanto):
          <ul>
            {rechazos.slice(0, 5).map((r, i) => (
              <li key={i}>
                {r.load_code} · {formatearFechaHora(r.fecha)} · {r.mensaje}
                {r.lineas?.length > 0 && (
                  <button type="button" className="cc-btn secundario" style={{ marginLeft: 8, padding: '2px 8px' }} onClick={() => descargarRespaldo(r)}>
                    Descargar lo contado ({r.lineas.length})
                  </button>
                )}
              </li>
            ))}
          </ul>
          <button type="button" className="cc-btn secundario" style={{ marginTop: 8 }} onClick={() => { limpiarRechazos(); setRechazos([]); }}>
            Entendido
          </button>
        </div>
      )}
      {aviso && <div className={`cc-aviso ${aviso.tipo}`}>{aviso.texto}</div>}

      <section className="cc-card">
        <div className="cc-filtros">
          <div className="cc-campo">
            <label>Buscar</label>
            <input type="text" placeholder="Ficha, código o contador (1er, 2do o 3er conteo)…" value={filtros.texto} onChange={(e) => cambiar('texto', e.target.value)} />
          </div>
          <div className="cc-campo cc-solo-escritorio">
            <label>Estado</label>
            <select value={filtros.estado} onChange={(e) => cambiar('estado', e.target.value)}>
              <option value="all">Todos</option>
              {[1, 2, 3, 4].map((n) => (
                <option key={n} value={String(n)}>{ESTADOS[n].texto}</option>
              ))}
            </select>
          </div>
          <div className="cc-campo">
            <label>Conteo</label>
            <select value={filtros.conteo} onChange={(e) => cambiar('conteo', e.target.value)} title="Conteo en el que está la ficha">
              <option value="all">Todos los conteos</option>
              {[1, 2, 3].map((n) => (
                <option key={n} value={String(n)}>{nombreConteo(n)}</option>
              ))}
            </select>
          </div>
          <div className="cc-campo cc-solo-escritorio">
            <label>Desde</label>
            <input type="date" value={filtros.ini} max={filtros.fin || undefined} onChange={(e) => cambiar('ini', e.target.value)} />
          </div>
          <div className="cc-campo cc-solo-escritorio">
            <label>Hasta</label>
            <input type="date" value={filtros.fin} min={filtros.ini || undefined} onChange={(e) => cambiar('fin', e.target.value)} />
          </div>
        </div>
        <div className="cc-acciones">
          <button type="button" className="cc-btn verde cc-solo-escritorio" onClick={() => navigate('/ciclico/cargar')}>
            <FaPlus /> Agregar fichas
          </button>
          {usuario.esAdmin && (
            <button type="button" className="cc-btn primario cc-solo-escritorio" onClick={() => navigate('/ciclico/conciliacion')} title="Conciliación de stock contra WMS y AS400 de todas las fichas">
              <FaBalanceScale /> Conciliación
            </button>
          )}
          {puedeHabilitarMasivo &&
            [2, 3].map((c) =>
              porHabilitar[c].length > 0 ? (
                <button
                  key={c}
                  type="button"
                  className="cc-btn ambar"
                  onClick={() => habilitarFiltradas(c)}
                  disabled={!!habilitando || !online}
                  title={`Habilita el ${nombreConteo(c)} de todas las fichas No conforme que se ven con los filtros actuales`}
                >
                  <FaBinoculars /> {habilitando?.conteo === c ? habilitando.texto : `Habilitar ${nombreConteo(c)} (${porHabilitar[c].length})`}
                </button>
              ) : null,
            )}
          {puedeRevertir && seleccionadas.length > 0 && (
            <>
              <button
                type="button"
                className="cc-btn borde-rojo"
                onClick={revertirSeleccionadas}
                disabled={!!habilitando || !online}
                title="Devuelve las fichas marcadas al conteo anterior, como si no se hubiera habilitado el 2do/3er conteo"
              >
                <FaUndo /> {habilitando?.conteo === 'rev' ? habilitando.texto : `Revertir conteo (${seleccionadas.length})`}
              </button>
              <button type="button" className="cc-btn borde-gris" onClick={() => setSeleccion(new Set())} disabled={!!habilitando}>
                Quitar selección
              </button>
            </>
          )}
          {usuario.esAdmin && (
            <button type="button" className="cc-btn primario cc-solo-escritorio" onClick={exportar} disabled={exportando || !online}>
              <FaFileExcel /> {exportando ? 'Exportando…' : 'Exportar filtradas'}
            </button>
          )}
          <button type="button" className="cc-btn secundario cc-solo-escritorio" onClick={() => refrescar(true)} disabled={!online || actualizando}>
            <FaSyncAlt /> Actualizar
          </button>
          <button type="button" className="cc-btn secundario" onClick={() => { setFiltros(FILTROS_INICIALES); setPagina(1); }}>
            Limpiar filtros
          </button>
        </div>
      </section>

      <section className="cc-card cc-tabla-card cc-lista-fichas" ref={listaRef}>
        <div className="cc-paginacion">
          <span className="cc-contador">
            Mostrando <b>{visibles.length}</b> de <b>{filtradas.length}</b> ficha(s)
          </span>
          <ControlesPagina pag={pag} total={totalPaginas} onCambiar={setPagina} />
        </div>
        {esMovil ? (
          <>
            {revertiblesPagina.length > 0 && puedeRevertir && (
              <label className="cc-ficha-marcar todas">
                <input type="checkbox" className="cc-check" checked={todasPaginaMarcadas} disabled={!!habilitando} onChange={(e) => marcarPagina(e.target.checked)} />
                Marcar para revertir las {revertiblesPagina.length} de esta página
              </label>
            )}
            {visibles.length === 0 && <div className="cc-tarjeta-vacia">{textoVacio}</div>}
            <div className="cc-fichas">
              {visibles.map((f, i) => (
                <TarjetaFicha
                  key={f.load_code}
                  f={f}
                  n={(pag - 1) * POR_PAGINA + i + 1}
                  usuario={usuario}
                  online={online}
                  pendiente={!!pendientes?.has(f.load_code)}
                  verCantidad={verAvanceCantidad}
                  revertible={puedeRevertir && esRevertible(f)}
                  marcada={seleccion.has(f.load_code) && esRevertible(f)}
                  ocupado={!!habilitando}
                  onMarcar={(si) => marcar(f.load_code, si)}
                  onContar={() => abrirConteo(f)}
                  onDetalle={() => navigate(`/ciclico/detalle/${encodeURIComponent(f.load_code)}`)}
                  onEliminar={() => borrar(f)}
                />
              ))}
            </div>
            {totalPaginas > 1 && (
              <div className="cc-paginacion cc-paginacion-pie">
                <ControlesPagina pag={pag} total={totalPaginas} onCambiar={cambiarPaginaDesdePie} />
              </div>
            )}
          </>
        ) : (
          <div className="cc-tabla-wrap">
            <table className="cc-tabla">
              <thead>
                <tr>
                  {puedeRevertir && (
                    <th title="Marque fichas Pendientes en 2do/3er conteo para revertirlas al conteo anterior">
                      <input
                        type="checkbox"
                        className="cc-check"
                        checked={todasPaginaMarcadas}
                        disabled={!revertiblesPagina.length || !!habilitando}
                        onChange={(e) => marcarPagina(e.target.checked)}
                        aria-label="Marcar todas las fichas revertibles de esta página"
                      />
                    </th>
                  )}
                  <th>N°</th>
                  <th>Estado</th>
                  <th>Ficha</th>
                  {usuario.esAdmin && <th>Líneas</th>}
                  <th>Avance</th>
                  <th>% Avance</th>
                  {verAvanceCantidad && <th title="Líneas con cantidad registrada, sin contar los recuentos">% Avance cantidad</th>}
                  <th>Conteo</th>
                  <th>Registrado</th>
                  <th>1er conteo</th>
                  <th>2do conteo</th>
                  <th>3er conteo</th>
                  {usuario.esAdmin && <th>Detalle</th>}
                  {usuario.esAdmin && <th>Eliminar</th>}
                </tr>
              </thead>
              <tbody>
                {fichas === null && (
                  <tr>
                    <td colSpan={columnas} className="vacio">{textoVacio}</td>
                  </tr>
                )}
                {fichas !== null && visibles.length === 0 && (
                  <tr>
                    <td colSpan={columnas} className="vacio">
                      {textoVacio}
                    </td>
                  </tr>
                )}
                {visibles.map((f, i) => {
                  const mia = f.order_status === 2 && f.order_by === usuario.dni;
                  const hechas = avanceFicha(f);
                  const pct = hechas === null ? null : porcentaje(hechas, Number(f.lineas) || 0);
                  const etapa = etapaFicha(f);
                  const cant = avanceCantidad(f);
                  const pctCant = cant === null ? null : porcentaje(cant, Number(f.lineas) || 0);
                  return (
                    <tr key={f.load_code} className={seleccion.has(f.load_code) && esRevertible(f) ? 'cc-fila-marcada' : ''}>
                      {puedeRevertir && (
                        <td>
                          {esRevertible(f) && (
                            <input
                              type="checkbox"
                              className="cc-check"
                              checked={seleccion.has(f.load_code)}
                              disabled={!!habilitando}
                              onChange={(e) => marcar(f.load_code, e.target.checked)}
                              title={`Marcar para revertir: ${nombreConteo(f.check_status)} → ${nombreConteo(Number(f.check_status) - 1)}`}
                            />
                          )}
                        </td>
                      )}
                      <td><b>{(pag - 1) * POR_PAGINA + i + 1}</b></td>
                      <td>
                        <EstadoFicha
                          estado={f.order_status}
                          onClick={() => abrirConteo(f)}
                          titulo={`${ESTADOS[f.order_status]?.texto || ''}${f.order_status === 2 ? ` · ${f.order_by_nombre || f.order_by}` : ''} — toque para contar`}
                        />
                        {/* Conteo que toca hacer al tomar la ficha (Pendiente / En progreso) */}
                        {(f.order_status === 1 || f.order_status === 2) && (
                          <span className={`cc-estado-conteo c${Number(f.check_status) || 1}`}>{nombreConteo(f.check_status)}</span>
                        )}
                        {f.order_status === 2 && (
                          <span className={`cc-sub cc-contador ${mia ? 'mia' : ''}`}>
                            <FaLock style={{ fontSize: 8 }} /> {f.order_by_nombre || f.order_by}
                          </span>
                        )}
                      </td>
                      <td className="izq">
                        <b>{f.order_group}</b>
                        {pendientes?.has(f.load_code) && <span className="cc-badge-sync">Pend. sync</span>}
                        <span className="cc-sub">{f.load_code}</span>
                      </td>
                      {usuario.esAdmin && <td><b style={{ color: '#1d4ed8' }}>{f.lineas}</b></td>}
                      <td><b style={{ color: '#0f766e' }}>{hechas === null ? '—' : hechas}</b></td>
                      <td>
                        {pct === null ? (
                          '—'
                        ) : (
                          <div className="cc-avance-celda">
                            <div className="cc-avance-celda-fila">
                              <BarraAvance valor={pct} />
                              <span>{pct}%</span>
                            </div>
                            <small className={`cc-etapa ${etapa.clase}`}>{etapa.texto}</small>
                          </div>
                        )}
                      </td>
                      {verAvanceCantidad && (
                        <td>
                          {pctCant === null ? (
                            '—'
                          ) : (
                            <div className="cc-avance-celda" title={`${cant} de ${f.lineas} línea(s) con cantidad`}>
                              <div className="cc-avance-celda-fila">
                                <BarraAvance valor={pctCant} />
                                <span>{pctCant}%</span>
                              </div>
                              <small className="cc-etapa info">
                                {cant} / {Number(f.lineas) || 0}
                              </small>
                            </div>
                          )}
                        </td>
                      )}
                      <td>{nombreConteo(f.check_status)}</td>
                      <td>{formatearFechaHora(f.registry_date)}</td>
                      {[1, 2, 3].map((n) => (
                        <td key={n}>
                          {formatearFechaHora(f[`check${n}_fin`])}
                          {/* Quién hizo ese conteo */}
                          {f[`check${n}_fin`] && f[`check${n}_fin_by`] && <span className="cc-sub cc-quien">{f[`check${n}_fin_by`]}</span>}
                        </td>
                      ))}
                      {usuario.esAdmin && (
                        <td>
                          <button type="button" className="cc-btn-icono" title="Ver detalle" onClick={() => navigate(`/ciclico/detalle/${encodeURIComponent(f.load_code)}`)}>
                            <FaEye color="#1d4ed8" />
                          </button>
                        </td>
                      )}
                      {usuario.esAdmin && (
                        <td>
                          <button type="button" className="cc-btn-icono" title="Eliminar ficha" onClick={() => borrar(f)} disabled={!online}>
                            <FaTrashAlt color="#dc2626" />
                          </button>
                        </td>
                      )}
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}

export default function CiclicoLista() {
  return (
    <div className="hco-scope hco-ciclico">
      <Contenido />
    </div>
  );
}
