import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Navigate, useNavigate, useParams } from 'react-router-dom';
import { FaArrowLeft, FaPen, FaLock, FaSave, FaUnlock, FaBinoculars, FaUndo, FaTrashAlt, FaFileExcel, FaSyncAlt, FaPlusCircle } from 'react-icons/fa';
import {
  ESTADO_LINEA,
  nombreConteo,
  obtenerUsuarioCiclico,
  obtenerDetalleFicha,
  liberarFicha,
  habilitarSiguienteConteo,
  reiniciarFicha,
  borrarConteo,
  editarConteo,
  eliminarLineaN,
  agregarLineaAdmin,
  revertirConteo,
  eliminarFicha,
  actualizarSistema,
  exportarFichas,
  formatearFechaHora,
  validarCantidad,
} from '../../services/ciclicoService';
import { useSupabaseRealtime } from '../../hooks/useSupabaseRealtime';
import IndicadorEnVivo from '../../components/IndicadorEnVivo';
import { EstadoFicha } from './CiclicoLista';
import ModalAgregarLinea from './ModalAgregarLinea';
import './ciclico.css';

const num = (v) => (v === null || v === undefined || v === '' ? null : Number(v));
const fmt = (v) => (v === null || v === undefined ? '' : Number(v).toLocaleString('es-PE', { maximumFractionDigits: 3 }));

function colorComparacion(sistema, contado) {
  if (contado === null) return {};
  const s = sistema ?? 0;
  if (contado === s) return { background: '#dcfce7', color: '#166534' };
  if (contado < s) return { background: '#fee2e2', color: '#991b1b' };
  return { background: '#fef3c7', color: '#92400e' };
}

function EstadoLinea({ estado }) {
  const e = ESTADO_LINEA[estado];
  if (!e) return <span style={{ color: '#94a3b8' }}>—</span>;
  return (
    <span className="cc-estado" style={{ color: e.color, background: e.fondo }} title={e.texto}>
      {e.simbolo} {e.texto}
    </span>
  );
}

function Contenido() {
  const { loadCode: codeParam } = useParams();
  const loadCode = decodeURIComponent(codeParam || '');
  const navigate = useNavigate();
  const [usuario] = useState(obtenerUsuarioCiclico);
  const [datos, setDatos] = useState(null); // { ficha, lineas }
  const [error, setError] = useState('');
  const [editando, setEditando] = useState(false);
  const [sistemaEdit, setSistemaEdit] = useState({}); // uuid → texto
  const [editandoConteo, setEditandoConteo] = useState(0); // SUPERADMIN corrige un conteo: 0 = no, 1-3 = cuál
  const [eligiendoConteo, setEligiendoConteo] = useState(false);
  // Cierra el menú «¿Qué conteo desea editar?» al hacer clic fuera
  useEffect(() => {
    if (!eligiendoConteo) return undefined;
    const cerrar = (e) => !e.target.closest?.('.cc-menu-conteo') && setEligiendoConteo(false);
    document.addEventListener('mousedown', cerrar);
    return () => document.removeEventListener('mousedown', cerrar);
  }, [eligiendoConteo]);
  const [conteoEdit, setConteoEdit] = useState({}); // uuid → texto
  const [ocupado, setOcupado] = useState('');
  const [agregando, setAgregando] = useState(false); // SUPERADMIN agrega una línea N que no agregaron
  const [aviso, setAviso] = useState(null);
  const recarga = useRef(null);
  const editandoRef = useRef(false);
  useEffect(() => {
    editandoRef.current = editando || editandoConteo;
  }, [editando, editandoConteo]);
  const esSuperadmin = usuario.rol === 'SUPERADMIN';

  const cargar = useCallback(async () => {
    try {
      const d = await obtenerDetalleFicha(loadCode);
      setDatos(d);
      setError('');
    } catch (err) {
      setError(err.message || 'No se pudo cargar la ficha.');
    }
  }, [loadCode]);

  useEffect(() => {
    const t = setTimeout(cargar, 0);
    return () => clearTimeout(t);
  }, [cargar]);

  // Cambios en vivo (otro contando, admin en otro equipo...). No recarga mientras se edita.
  const alCambiar = (cambio) => {
    const code = cambio.nuevo?.load_code || cambio.anterior?.load_code;
    if (code !== loadCode || editandoRef.current) return;
    clearTimeout(recarga.current);
    recarga.current = setTimeout(cargar, 800);
  };
  const estadoRt = useSupabaseRealtime(['ciclico_fichas', 'ciclico_lineas'], alCambiar, { onReconectar: cargar });
  useEffect(() => () => clearTimeout(recarga.current), []);

  useEffect(() => {
    if (!aviso) return undefined;
    const t = setTimeout(() => setAviso(null), 5000);
    return () => clearTimeout(t);
  }, [aviso]);

  const resumen = useMemo(() => {
    const r = { ok: 0, fal: 0, sob: 0, sin: 0, n: 0, ultima: null, ultimaPor: '' };
    (datos?.lineas || []).forEach((l) => {
      if (l.ubic_status) r[l.ubic_status]++;
      else r.sin++;
      if (l.line_status === 'N') r.n++;
      [[l.date_time_3, l.check3_by], [l.date_time_2, l.check2_by], [l.date_time_1, l.check1_by]].forEach(([t, por]) => {
        if (t && (!r.ultima || t > r.ultima)) {
          r.ultima = t;
          r.ultimaPor = por || '';
        }
      });
    });
    return r;
  }, [datos]);

  if (!usuario.esAdmin) return <Navigate to="/ciclico" replace />;

  const ejecutar = async (etiqueta, fn, mensajeOk) => {
    setOcupado(etiqueta);
    try {
      const r = await fn();
      if (mensajeOk) setAviso({ tipo: 'ok', texto: typeof mensajeOk === 'function' ? mensajeOk(r) : mensajeOk });
      await cargar();
      return r;
    } catch (err) {
      alert(err.message || 'Ocurrió un error.');
      return null;
    } finally {
      setOcupado('');
    }
  };

  if (error) {
    return (
      <div className="cc-page">
        <div className="cc-aviso error">{error}</div>
        <button type="button" className="cc-btn secundario" onClick={() => navigate('/ciclico')}><FaArrowLeft /> Volver</button>
      </div>
    );
  }
  if (!datos) return <div className="cc-page"><div className="cc-card">Cargando detalle…</div></div>;

  const { ficha, lineas } = datos;
  const lineasN = lineas.filter((l) => l.line_status === 'N');

  const iniciarEdicion = () => {
    if (editando) {
      setEditando(false);
      setSistemaEdit({});
      return;
    }
    setSistemaEdit(Object.fromEntries(lineasN.map((l) => [l.uuid, l.sku_qty === null ? '' : String(l.sku_qty)])));
    setEditando(true);
  };

  const guardarSistema = async () => {
    const cambios = [];
    for (const l of lineasN) {
      const v = validarCantidad(sistemaEdit[l.uuid] ?? '');
      if (!v.ok || v.valor === '') {
        alert(`Línea ${l.ubic_code} · ${l.sku_code}: ${v.ok ? 'falta la cantidad del sistema' : v.mensaje}.`);
        return;
      }
      if (num(v.valor) !== num(l.sku_qty)) cambios.push({ id: l.uuid, qty: v.valor });
    }
    if (!cambios.length) {
      setEditando(false);
      return;
    }
    if (!window.confirm(`Se actualizará la cantidad del sistema de ${cambios.length} línea(s) nueva(s) y se recalculará el estado de la ficha. ¿Continuar?`)) return;
    const r = await ejecutar('Guardando…', () => actualizarSistema(loadCode, cambios), (x) => `Sistema actualizado en ${x?.actualizadas ?? cambios.length} línea(s).`);
    if (r) {
      setEditando(false);
      setSistemaEdit({});
    }
  };

  // Editar un conteo (solo SUPERADMIN): cantidades del 1er, 2do o 3er conteo, con la ficha cerrada
  const conteoUlt = Number(ficha.check_status) || 1;
  const fichaCerradaEdit = ficha.order_status === 3 || ficha.order_status === 4;
  const lineasConteoUlt = lineas.filter((l) => Number(l.check_status) === conteoUlt);
  // Líneas que tienen cantidad en el conteo n (las que se contaron en ese conteo)
  const lineasDelConteo = (n) => lineas.filter((l) => Number(l.check_status) >= n && num(l[`check${n}_qty`]) !== null);
  const conteosEditables = [1, 2, 3].filter((n) => n <= conteoUlt && lineasDelConteo(n).length > 0);
  const lineasEdit = editandoConteo ? lineasDelConteo(editandoConteo) : [];
  const idsEdit = new Set(lineasEdit.map((l) => l.uuid));

  const cancelarEdicionConteo = () => {
    setEditandoConteo(0);
    setConteoEdit({});
  };

  const iniciarEdicionConteo = (n) => {
    setEligiendoConteo(false);
    const campo = `check${n}_qty`;
    setConteoEdit(Object.fromEntries(lineasDelConteo(n).map((l) => [l.uuid, String(l[campo])])));
    setEditandoConteo(n);
  };

  const botonEditarConteo = () => {
    if (editandoConteo) return cancelarEdicionConteo();
    if (conteosEditables.length === 1) return iniciarEdicionConteo(conteosEditables[0]);
    return setEligiendoConteo((v) => !v);
  };

  const guardarConteo = async () => {
    const n = editandoConteo;
    const campo = `check${n}_qty`;
    const cambios = [];
    for (const l of lineasEdit) {
      const v = validarCantidad(conteoEdit[l.uuid] ?? '');
      if (!v.ok || v.valor === '') {
        alert(`Línea ${l.ubic_code} · ${l.sku_code}: ${v.ok ? 'falta la cantidad contada' : v.mensaje}.`);
        return;
      }
      if (num(v.valor) !== num(l[campo])) cambios.push({ id: l.uuid, qty: v.valor, antes: num(l[campo]), l });
    }
    if (!cambios.length) {
      cancelarEdicionConteo();
      return;
    }
    const detalle = cambios
      .slice(0, 10)
      .map((c) => `• ${c.l.ubic_code} · ${c.l.sku_code}${c.l.sku_lote ? ` · ${c.l.sku_lote}` : ''}: ${fmt(c.antes)} → ${fmt(num(c.qty))}${Number(c.l.check_status) > n ? ' (se recontó después: solo cambia el historial)' : ''}`)
      .join('\n');
    if (
      !window.confirm(
        `Se corregirá la cantidad del ${nombreConteo(n)} en ${cambios.length} línea(s):\n\n${detalle}` +
          (cambios.length > 10 ? `\n… y ${cambios.length - 10} más.` : '') +
          '\n\nSe recalculará el estado de las líneas y de la ficha. ¿Continuar?',
      )
    ) return;
    const r = await ejecutar(
      'Guardando conteo…',
      () => editarConteo(loadCode, n, cambios.map(({ id, qty }) => ({ id, qty }))),
      (x) =>
        `${nombreConteo(n)} corregido en ${x?.actualizadas ?? cambios.length} línea(s).` +
        (x?.estado && x.estado !== ficha.order_status ? ` La ficha quedó ${x.estado === 4 ? 'Conforme' : 'No conforme'}.` : '') +
        (x?.recontar && conteoUlt < 3 ? ` ${x.recontar} línea(s) quedaron con diferencia: se recontarán al habilitar el ${nombreConteo(conteoUlt + 1)}.` : ''),
    );
    if (r) cancelarEdicionConteo();
  };

  // Quitar una línea N agregada por error (solo SUPERADMIN, ficha no En progreso)
  const quitarLineaN = (l) => {
    const cants = [1, 2, 3].map((n) => (num(l[`check${n}_qty`]) === null ? null : `${nombreConteo(n)}: ${fmt(l[`check${n}_qty`])}`)).filter(Boolean);
    const msg =
      `¿Eliminar esta línea agregada en el conteo (N)?\n\n` +
      `Ubicación: ${l.ubic_code}\nCódigo: ${l.sku_code} · ${l.sku_desc || ''}\nLote: ${l.sku_lote || '-'} · Venc.: ${l.sku_fech_vencimiento || '-'}\n` +
      (cants.length ? `Contado → ${cants.join(' · ')}\n` : '') +
      '\nSe borra la línea con sus cantidades. No se puede deshacer.';
    if (!window.confirm(msg)) return;
    ejecutar('Eliminando línea…', () => eliminarLineaN(loadCode, l.uuid), (r) =>
      `Línea ${l.ubic_code} · ${l.sku_code} eliminada.${r?.estado && r.estado !== ficha.order_status ? ` La ficha quedó ${r.estado === 4 ? 'Conforme' : 'No conforme'}.` : ''}`,
    );
  };
  const puedeQuitarN = esSuperadmin && ficha.order_status !== 2;

  // Agregar una línea N que el contador no agregó (solo SUPERADMIN, ficha cerrada), en el último conteo
  const guardarLineaAdmin = async (d) => {
    if (
      !window.confirm(
        `¿Agregar esta línea al ${nombreConteo(conteoUlt)}?\n\n` +
          `Ubicación: ${d.ubicacion.toUpperCase()}\nCódigo: ${d.codigo} · ${d.descripcion}\nLote: ${d.lote || '-'} · Venc.: ${d.fechaVencimiento || '-'}\n` +
          `Cantidad: ${d.cantidad} ${d.um}\n\nQueda como línea N (sin sistema) contada por usted, y se recalcula el estado de la ficha.`,
      )
    ) return;
    const r = await ejecutar('Agregando línea…', () => agregarLineaAdmin(loadCode, d), (x) =>
      `Línea ${d.ubicacion.toUpperCase()} · ${d.codigo} agregada al ${nombreConteo(conteoUlt)}.${x?.estado && x.estado !== ficha.order_status ? ` La ficha quedó ${x.estado === 4 ? 'Conforme' : 'No conforme'}.` : ''}`,
    );
    if (r) setAgregando(false);
  };

  // Deshace "Habilitar 2do/3er conteo": la ficha Pendiente vuelve al conteo anterior (No conforme)
  const puedeRevertir = esSuperadmin && ficha.order_status === 1 && Number(ficha.check_status) > 1;
  const revertir = () => {
    const actual = nombreConteo(ficha.check_status);
    const anterior = nombreConteo(Number(ficha.check_status) - 1);
    const contadas = lineasConteoUlt.filter((l) => num(l[`check${conteoUlt}_qty`]) !== null).length;
    if (
      !window.confirm(
        `¿Revertir el ${actual}?\n\nLa ficha vuelve al ${anterior} como quedó al cerrarlo (No conforme), como si no se hubiera habilitado.\n` +
          `${lineasConteoUlt.length} línea(s) dejan de estar para recontar.` +
          (contadas ? `\n⚠ Se borrará lo ya contado en el ${actual} (${contadas} línea(s)).` : ''),
      )
    ) return;
    ejecutar('Revirtiendo…', () => revertirConteo(loadCode), (r) => `Conteo revertido: la ficha volvió al ${nombreConteo(r?.conteo)}.`);
  };

  const liberar = () =>
    window.confirm(`¿Liberar la ficha? Quedará Pendiente y otra persona podrá continuarla.\nSe conserva lo que ${ficha.order_by_nombre || 'el contador'} ya registró.\n\nSi esa persona sigue contando sin internet, sus envíos serán rechazados.`) &&
    ejecutar('Liberando…', () => liberarFicha(loadCode), 'Ficha liberada.');

  const habilitar = () => {
    const sig = ficha.check_status + 1;
    const n = lineas.filter((l) => l.check_status <= ficha.check_status && ['fal', 'sob'].includes(l.ubic_status)).length;
    if (!window.confirm(`¿Habilitar el ${nombreConteo(sig)}?\n\nPasarán ${n} línea(s) con faltante/sobrante a recontarse y la ficha volverá a Pendiente.`)) return;
    ejecutar('Habilitando…', () => habilitarSiguienteConteo(loadCode), (r) => `${nombreConteo(r?.conteo)} habilitado con ${r?.lineas} línea(s).`);
  };

  const reiniciar = () => {
    const t = window.prompt(`Se BORRARÁN todos los conteos, comentarios y las ${lineasN.length} línea(s) agregadas en el conteo. La ficha vuelve a Pendiente / 1er conteo.\n\nEscriba REINICIAR para confirmar:`);
    if (String(t || '').trim().toUpperCase() !== 'REINICIAR') return;
    ejecutar('Reiniciando…', () => reiniciarFicha(loadCode), 'Ficha reiniciada.');
  };

  // Borra solo el conteo vigente: la ficha queda Pendiente en ese mismo conteo
  const borrarConteoN = (n) => {
    const nombre = nombreConteo(n);
    const filas = lineas.filter((l) => l.check_status === n);
    const contadas = filas.filter((l) => l[`check${n}_qty`] !== null && l[`check${n}_qty`] !== undefined).length;
    const nuevas = filas.filter((l) => l.line_status === 'N' && (n === 1 || [1, 2].filter((k) => k < n).every((k) => num(l[`check${k}_qty`]) === null))).length;
    const msg =
      `Se BORRARÁ lo contado en el ${nombre} (${contadas} línea(s) con cantidad` +
      (nuevas ? ` y ${nuevas} línea(s) N agregadas en este conteo` : '') +
      `).\nLa ficha queda Pendiente en el ${nombre} para contarla de nuevo.` +
      (n > 1 ? `\nLos conteos anteriores no se tocan.` : '\nTambién se borran los comentarios.') +
      (ficha.order_status === 2 ? `\n\n⚠ Está EN PROGRESO por ${ficha.order_by_nombre || ficha.order_by}: lo que envíe después será rechazado.` : '') +
      '\n\nEscriba BORRAR para confirmar:';
    const t = window.prompt(msg);
    if (String(t || '').trim().toUpperCase() !== 'BORRAR') return;
    ejecutar('Borrando conteo…', () => borrarConteo(loadCode, n), `${nombre} borrado. La ficha quedó Pendiente.`);
  };

  const eliminar = async () => {
    const t = window.prompt(`Se ELIMINARÁ la ficha "${ficha.order_group}" con sus ${lineas.length} línea(s). No se puede deshacer.\n\nEscriba ELIMINAR para confirmar:`);
    if (String(t || '').trim().toUpperCase() !== 'ELIMINAR') return;
    const r = await ejecutar('Eliminando…', () => eliminarFicha(loadCode));
    if (r) navigate('/ciclico', { replace: true });
  };

  const exportar = () =>
    ejecutar('Exportando…', () => exportarFichas([loadCode], `Ciclico_${ficha.order_group.replace(/[^\w-]+/g, '_')}_${loadCode}.xlsx`), (n) => `Exportadas ${n} línea(s).`);

  const conteos = [1, 2, 3].map((n) => {
    const filas = lineas.filter((l) => l[`check${n}_qty`] !== null && l[`check${n}_qty`] !== undefined);
    return {
      n,
      filas,
      fin: ficha[`check${n}_fin`],
      por: ficha[`check${n}_fin_by`] || filas.find((l) => l[`check${n}_by`])?.[`check${n}_by`] || '',
    };
  });
  const b = !!ocupado;

  return (
    <div className="cc-page">
      <section className="cc-card cc-hero cc-hero-detalle">
        <div className="cc-hero-detalle-info">
          <div className="cc-pills">
            <span className="cc-pill" style={{ background: '#fff', border: '1px solid #e2e8f0' }}><EstadoFicha estado={ficha.order_status} conTexto /></span>
            <span className="cc-pill conteo">{nombreConteo(ficha.check_status)}</span>
            <IndicadorEnVivo estado={estadoRt} />
            {ocupado && <span className="cc-pill warn">{ocupado}</span>}
          </div>
          <h1>{ficha.order_group}</h1>
          <p>{ficha.load_code}</p>
        </div>
        <div className="cc-acciones cc-hero-detalle-acciones">
          <button type="button" className="cc-btn secundario" onClick={cargar} disabled={b}><FaSyncAlt /> Actualizar</button>
          {lineasN.length > 0 && (
            <button type="button" className={`cc-btn ${editando ? 'borde-gris' : 'primario'}`} onClick={iniciarEdicion} disabled={b || editandoConteo}>
              {editando ? <><FaLock /> Cancelar edición</> : <><FaPen /> Editar sistema (líneas N)</>}
            </button>
          )}
          {editando && <button type="button" className="cc-btn verde" onClick={guardarSistema} disabled={b}><FaSave /> Guardar cambios</button>}
          {esSuperadmin && (
            <div className="cc-menu-conteo">
              <button
                type="button"
                className={`cc-btn ${editandoConteo ? 'borde-gris' : 'morado'}`}
                onClick={botonEditarConteo}
                disabled={b || editando || (!editandoConteo && (!fichaCerradaEdit || !conteosEditables.length))}
                title={fichaCerradaEdit ? 'Corregir las cantidades de un conteo (1er, 2do o 3er)' : 'Solo con la ficha cerrada (No conforme o Conforme): nadie debe estar contándola'}
              >
                {editandoConteo ? <><FaLock /> Cancelar edición</> : <><FaPen /> Editar conteo</>}
              </button>
              {eligiendoConteo && !editandoConteo && (
                <div className="cc-menu-conteo-lista" role="menu">
                  <span>¿Qué conteo desea editar?</span>
                  {conteosEditables.map((n) => (
                    <button key={n} type="button" role="menuitem" onClick={() => iniciarEdicionConteo(n)}>
                      {nombreConteo(n)} <small>{lineasDelConteo(n).length} línea(s)</small>
                    </button>
                  ))}
                </div>
              )}
            </div>
          )}
          {!!editandoConteo && <button type="button" className="cc-btn verde" onClick={guardarConteo} disabled={b}><FaSave /> Guardar conteo</button>}
          {esSuperadmin && (
            <button
              type="button"
              className="cc-btn verde"
              onClick={() => setAgregando(true)}
              disabled={b || editando || editandoConteo || !fichaCerradaEdit}
              title={
                fichaCerradaEdit
                  ? `Agregar una línea que no agregaron, con su cantidad en el ${nombreConteo(conteoUlt)}`
                  : 'Solo con la ficha cerrada (No conforme o Conforme): nadie debe estar contándola'
              }
            >
              <FaPlusCircle /> Agregar línea
            </button>
          )}
          {ficha.order_status === 2 && <button type="button" className="cc-btn borde-ambar" onClick={liberar} disabled={b}><FaUnlock /> Liberar ficha</button>}
          {puedeRevertir && (
            <button
              type="button"
              className="cc-btn borde-rojo"
              onClick={revertir}
              disabled={b || editando || editandoConteo}
              title="Deshace el habilitado: la ficha vuelve al conteo anterior (No conforme)"
            >
              <FaUndo /> Revertir a {nombreConteo(Number(ficha.check_status) - 1)}
            </button>
          )}
          {ficha.order_status === 3 && ficha.check_status < 3 && (
            <button type="button" className="cc-btn ambar" onClick={habilitar} disabled={b}><FaBinoculars /> Habilitar {nombreConteo(ficha.check_status + 1)}</button>
          )}
          <button type="button" className="cc-btn verde" onClick={exportar} disabled={b}><FaFileExcel /> Exportar</button>
          <button type="button" className="cc-btn borde-rojo" onClick={reiniciar} disabled={b}><FaUndo /> Reiniciar</button>
          <button type="button" className="cc-btn rojo" onClick={eliminar} disabled={b}><FaTrashAlt /> Eliminar</button>
        </div>
      </section>

      {aviso && <div className={`cc-aviso ${aviso.tipo}`}>{aviso.texto}</div>}
      {agregando && <ModalAgregarLinea conteo={conteoUlt} onCerrar={() => setAgregando(false)} onGuardar={guardarLineaAdmin} />}
      {editando && <div className="cc-aviso info">Solo se edita la cantidad del sistema de las líneas agregadas en el conteo (N, en amarillo). El estado se recalcula al guardar.</div>}
      {!!editandoConteo && (
        <div className="cc-aviso info">
          Editando el <b>{nombreConteo(editandoConteo)}</b>: corrija la cantidad en la columna {nombreConteo(editandoConteo).replace(' conteo', '')} (en morado). Los otros conteos no se tocan. El estado de las líneas y de la ficha se recalcula al guardar
          {editandoConteo < conteoUlt && <> (si una línea se recontó después, vale el recuento y solo cambia el historial; si una línea queda con diferencia, se recuenta al habilitar el siguiente conteo)</>}.
        </div>
      )}

      <section className="cc-card">
        <div className="cc-info-grid">
          <div className="cc-info"><span>En progreso por</span><strong>{ficha.order_by_nombre || '—'}</strong></div>
          <div className="cc-info"><span>Creado el</span><strong>{formatearFechaHora(ficha.registry_date)}</strong></div>
          <div className="cc-info"><span>Creado por</span><strong>{ficha.registry_by_nombre || ficha.registry_by || '—'}</strong></div>
          <div className="cc-info"><span>Actualizado el</span><strong>{formatearFechaHora(resumen.ultima) || '—'}</strong></div>
          <div className="cc-info"><span>Actualizado por</span><strong>{resumen.ultimaPor || '—'}</strong></div>
          <div className="cc-info cc-info-resultado">
            <span>Resultado</span>
            <div className="cc-resultado">
              <em className="ok">✔ {resumen.ok} Conforme</em>
              <em className="fal">▼ {resumen.fal} Faltante</em>
              <em className="sob">▲ {resumen.sob} Sobrante</em>
              {resumen.sin > 0 && <em className="sin">{resumen.sin} sin contar</em>}
            </div>
          </div>
        </div>
      </section>

      <section className="cc-card">
        <div className="cc-tabla-wrap">
          <table className="cc-tabla">
            <thead>
              <tr>
                <th>N°</th><th>Ubicación</th><th>Código</th><th>Descripción</th><th>Lote</th><th>F. Venc.</th><th>UM</th><th>Factor</th>
                <th>Sistema</th><th>1er</th><th>2do</th><th>3er</th><th>Dif.</th><th>Est.</th><th>Comentario</th>
                {esSuperadmin && lineasN.length > 0 && <th title="Eliminar líneas agregadas en el conteo (N)">Quitar</th>}
              </tr>
            </thead>
            <tbody>
              {!lineas.length && <tr><td colSpan={15} className="vacio">La ficha no tiene líneas.</td></tr>}
              {lineas.map((l, i) => {
                const sis = num(l.sku_qty);
                const ultimo = num(l.check3_qty) ?? num(l.check2_qty) ?? num(l.check1_qty);
                const dif = ultimo === null ? null : ultimo - (sis ?? 0);
                const esN = l.line_status === 'N';
                return (
                  <tr key={l.uuid} className={esN ? 'fila-n' : ''}>
                    <td><b>{i + 1}</b>{esN && <span className="cc-sub">N</span>}</td>
                    <td>{l.ubic_code}</td>
                    <td><b>{l.sku_code}</b></td>
                    <td className="izq">{l.sku_desc}</td>
                    <td>{l.sku_lote}</td>
                    <td>{l.sku_fech_vencimiento}</td>
                    <td>{l.sku_um}</td>
                    <td>{fmt(l.sku_fac)}</td>
                    <td>
                      {editando && esN ? (
                        <input
                          className="cc-input-sistema"
                          inputMode="decimal"
                          value={sistemaEdit[l.uuid] ?? ''}
                          onChange={(e) => setSistemaEdit((s) => ({ ...s, [l.uuid]: e.target.value.replace(/[^0-9.,]/g, '') }))}
                        />
                      ) : (
                        <b>{sis === null ? (esN ? <span style={{ color: '#b45309' }}>Por definir</span> : '') : fmt(sis)}</b>
                      )}
                    </td>
                    {[1, 2, 3].map((n) => {
                      const q = num(l[`check${n}_qty`]);
                      return (
                        <td key={n} title={l[`date_time_${n}`] ? `${l[`check${n}_by`] || ''} · ${formatearFechaHora(l[`date_time_${n}`])}` : ''}>
                          {editandoConteo === n && idsEdit.has(l.uuid) ? (
                            <input
                              className="cc-input-sistema cc-input-conteo"
                              inputMode="decimal"
                              value={conteoEdit[l.uuid] ?? ''}
                              onChange={(e) => setConteoEdit((s) => ({ ...s, [l.uuid]: e.target.value.replace(/[^0-9.,]/g, '') }))}
                            />
                          ) : q === null ? '' : (
                            <span className="cc-qty-cell" style={colorComparacion(sis, q)}>{fmt(q)}</span>
                          )}
                        </td>
                      );
                    })}
                    <td style={{ fontWeight: 800, color: dif > 0 ? '#b45309' : dif < 0 ? '#b91c1c' : '#15803d' }}>
                      {dif === null ? '' : dif > 0 ? `+${fmt(dif)}` : fmt(dif)}
                    </td>
                    <td><EstadoLinea estado={l.ubic_status} /></td>
                    <td className="izq" style={{ minWidth: 140, fontSize: 11 }}>{l.check_coment}</td>
                    {esSuperadmin && lineasN.length > 0 && (
                      <td>
                        {esN && (
                          <button
                            type="button"
                            className="cc-btn-icono"
                            onClick={() => quitarLineaN(l)}
                            disabled={b || editando || editandoConteo || !puedeQuitarN}
                            title={puedeQuitarN ? 'Eliminar esta línea agregada en el conteo' : 'La ficha está En progreso: espere a que termine o libérela'}
                          >
                            <FaTrashAlt color={puedeQuitarN ? '#dc2626' : '#94a3b8'} />
                          </button>
                        )}
                      </td>
                    )}
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </section>

      <div className="cc-conteos">
        {conteos.map((c) => (
          <section className="cc-card" key={c.n} style={{ padding: 0, overflow: 'hidden' }}>
            <div className="cc-conteo-head">
              <span><FaBinoculars /> Conteo N° {c.n}</span>
              {/* Solo se borra el conteo vigente; los anteriores quedan bloqueados */}
              <button
                type="button"
                className={`cc-btn-borrar-conteo ${c.n === ficha.check_status ? 'activo' : ''}`}
                onClick={() => borrarConteoN(c.n)}
                disabled={b || editandoConteo || c.n !== ficha.check_status}
                title={
                  c.n === ficha.check_status
                    ? `Borra lo contado en el ${nombreConteo(c.n)} y deja la ficha Pendiente en ese conteo`
                    : c.n < ficha.check_status
                      ? `La ficha ya está en el ${nombreConteo(ficha.check_status)}: solo se puede borrar ese conteo`
                      : 'Este conteo todavía no se habilitó'
                }
              >
                Borrar {nombreConteo(c.n)}
              </button>
              <span>{c.filas.length} línea(s)</span>
            </div>
            <div style={{ padding: '6px 12px 12px' }}>
              <div className="cc-conteo-sub">
                <span>Finalizado: <b>{formatearFechaHora(c.fin) || (c.filas.length ? 'En curso' : '—')}</b></span>
                <span>Por: <b>{c.por || '—'}</b></span>
              </div>
              <div className="cc-tabla-wrap" style={{ maxHeight: 320 }}>
                <table className="cc-tabla">
                  <thead>
                    <tr><th>N°</th><th>Ubicación</th><th>Código</th><th>Lote</th><th>Cant.</th><th>Hora</th></tr>
                  </thead>
                  <tbody>
                    {!c.filas.length && <tr><td colSpan={6} className="vacio">Sin registros del conteo N° {c.n}</td></tr>}
                    {c.filas.map((l, i) => (
                      <tr key={l.uuid} title={l.check_coment || ''}>
                        <td>{i + 1}</td>
                        <td>{l.ubic_code}</td>
                        <td>{l.sku_code}</td>
                        <td>{l.sku_lote}</td>
                        <td><span className="cc-qty-cell" style={colorComparacion(num(l.sku_qty), num(l[`check${c.n}_qty`]))}>{fmt(l[`check${c.n}_qty`])}</span></td>
                        <td style={{ fontSize: 10.5 }}>{formatearFechaHora(l[`date_time_${c.n}`])}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          </section>
        ))}
      </div>
    </div>
  );
}

export default function CiclicoDetalle() {
  return (
    <div className="hco-scope hco-ciclico">
      <Contenido />
    </div>
  );
}
