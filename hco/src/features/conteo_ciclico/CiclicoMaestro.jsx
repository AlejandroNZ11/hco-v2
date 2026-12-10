import { useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  FaArrowLeft, FaPlus, FaFileExcel, FaFileDownload, FaFileExport, FaCloudUploadAlt, FaSyncAlt, FaEdit, FaTrashAlt,
  FaHistory, FaChevronLeft, FaChevronRight, FaTimes,
} from 'react-icons/fa';
import {
  obtenerUsuarioCiclico,
  listarMaestro,
  guardarSkuMaestro,
  eliminarSkuMaestro,
  historialSku,
  analizarMaestroExcel,
  subirMaestro,
  descargarPlantillaMaestro,
  exportarMaestro,
  formatearFechaHora,
  precioMaestro,
} from '../../services/ciclicoService';
import { useNetwork } from '../../hooks/useNetwork';
import './ciclico.css';

const POR_PAGINA = 50;
const MAX_PREVIA = 500;

const ORIGEN = {
  FICHA: { texto: 'Carga de fichas', color: '#1d4ed8', fondo: '#eff6ff' },
  EXCEL: { texto: 'Excel maestro', color: '#15803d', fondo: '#dcfce7' },
  MANUAL: { texto: 'Manual', color: '#7c3aed', fondo: '#f3e8ff' },
};

const ESTADO_PREVIA = {
  NUEVO: { texto: 'Nuevo', clase: 'fila-lista', color: '#15803d', fondo: '#dcfce7' },
  CAMBIO: { texto: 'Cambia', clase: 'fila-cambio', color: '#b45309', fondo: '#fef3c7' },
  IGUAL: { texto: 'Sin cambios', clase: '', color: '#475569', fondo: '#f1f5f9' },
  INVALIDA: { texto: 'Inválida', clase: 'fila-existente', color: '#b91c1c', fondo: '#fee2e2' },
  DUPLICADA: { texto: 'Repetida', clase: 'fila-duplicada', color: '#374151', fondo: '#e5e7eb' },
};

const incompleto = (m) => !m.sku_um || !(Number(m.sku_fac) > 0);
// 0 es un precio válido (SKU con valor 0): "sin precio" es solo vacío
const sinPrecio = (m) => m.precio_unit === null || m.precio_unit === undefined || m.precio_unit === '';
const precioCero = (m) => !sinPrecio(m) && Number(m.precio_unit) === 0;
const valorFactor = (v) => (v === null || v === undefined || v === '' ? '' : String(v));
const soles = (v) => (v === null || v === undefined || v === '' ? '' : Number(v).toLocaleString('es-PE', { minimumFractionDigits: 2, maximumFractionDigits: 6 }));

const CAMPOS_HISTORIAL = {
  descripcion: 'Descripción', um: 'UM', factor: 'Factor', precio: 'Precio', negocio: 'Negocio', negocio_desc: 'Desc. negocio', commodity: 'Commodity',
};

/** Celda de la previsualización: si el valor cambia muestra "antes → ahora". */
function CeldaCambio({ fila, campo, valor, formato = valorFactor }) {
  const vacio = valor === null || valor === undefined || valor === '';
  if (!fila.cambios.includes(campo)) return <>{!vacio ? formato(valor) : fila.antes ? <span className="cc-gris">{formato(fila.antes[campo]) || '—'}</span> : '—'}</>;
  return (
    <span className="cc-cambio">
      <s>{formato(fila.antes[campo]) || '—'}</s> → <b>{formato(valor)}</b>
    </span>
  );
}

function ModalSku({ sku, onCerrar, onGuardado }) {
  const nuevo = !sku;
  const [d, setD] = useState({
    codigo: sku?.sku_code || '',
    descripcion: sku?.sku_desc || '',
    um: sku?.sku_um || '',
    factor: valorFactor(sku?.sku_fac),
    precio: valorFactor(sku?.precio_unit),
    negocio: sku?.negocio || '',
    negocioDesc: sku?.negocio_desc || '',
    commodity: sku?.commodity || '',
  });
  const [errores, setErrores] = useState({});
  const [guardando, setGuardando] = useState(false);
  const [error, setError] = useState('');
  const set = (k, v) => setD((x) => ({ ...x, [k]: v }));

  const guardar = async (ev) => {
    ev.preventDefault();
    const e = {};
    if (!d.codigo.trim()) e.codigo = 'Requerido';
    if (!d.descripcion.trim()) e.descripcion = 'Requerido';
    if (!d.um.trim()) e.um = 'Requerido';
    const fac = Number(String(d.factor).replace(',', '.'));
    if (!String(d.factor).trim()) e.factor = 'Requerido';
    else if (!Number.isFinite(fac) || fac <= 0) e.factor = 'Número mayor a 0';
    // Poka-yoke: precio opcional, pero si se escribe debe ser un número > 0
    const precio = precioMaestro(d.precio);
    if (Number.isNaN(precio)) e.precio = 'No es un número';
    else if (precio === -1) e.precio = 'No puede ser negativo';
    ['negocio', 'negocioDesc', 'commodity'].forEach((k) => {
      if (d[k].trim().length > 150) e[k] = 'Máximo 150 caracteres';
    });
    setErrores(e);
    if (Object.keys(e).length || guardando) return;
    if (precio === 0 && !window.confirm('El precio unitario quedará en 0 (SKU con valor 0).\n¿Es correcto?')) return;
    if (precio !== null && precio !== 0 && Number(sku?.precio_unit) > 0) {
      const v = Math.abs(precio - Number(sku.precio_unit)) / Number(sku.precio_unit);
      if (v > 0.5 && !window.confirm(`El precio cambia de S/ ${soles(sku.precio_unit)} a S/ ${soles(precio)} (${Math.round(v * 100)}%).\n¿Es correcto?`)) return;
    }
    setGuardando(true);
    setError('');
    try {
      await guardarSkuMaestro(d, { nuevo });
      onGuardado(nuevo ? `SKU ${d.codigo.trim().toUpperCase()} agregado.` : `SKU ${d.codigo} actualizado.`);
    } catch (err) {
      setError(err.message || 'No se pudo guardar.');
    } finally {
      setGuardando(false);
    }
  };

  const campo = (k, label, props = {}, full = false) => (
    <div className={`cc-campo ${errores[k] ? 'invalido' : ''} ${full ? 'full' : ''}`}>
      <label>{label}</label>
      <input value={d[k]} onChange={(e) => set(k, e.target.value)} {...props} />
      {errores[k] && <small className="error">{errores[k]}</small>}
    </div>
  );

  return (
    <div className="cc-modal-fondo" onMouseDown={(e) => e.target === e.currentTarget && !guardando && onCerrar()}>
      <form className="cc-modal" onSubmit={guardar}>
        <div className="cc-modal-head">
          <span>{nuevo ? 'Nuevo SKU' : `Editar SKU ${sku.sku_code}`}</span>
          <button type="button" onClick={onCerrar} disabled={guardando} aria-label="Cerrar">×</button>
        </div>
        <div className="cc-modal-body">
          {campo('codigo', 'SKU', { readOnly: !nuevo, autoFocus: nuevo, onChange: (e) => set('codigo', e.target.value.toUpperCase()) })}
          <div />
          {campo('descripcion', 'Descripción', { autoFocus: !nuevo }, true)}
          {campo('um', 'UM', { onChange: (e) => set('um', e.target.value.toUpperCase()), placeholder: 'CJ, UND, PAQ…' })}
          {campo('factor', 'Factor', { inputMode: 'decimal', placeholder: '12' })}
          {campo('precio', 'Precio unitario (S/)', { inputMode: 'decimal', placeholder: 'Opcional · 12.50 · 0 = valor 0' })}
          {campo('negocio', 'Negocio', { placeholder: 'Opcional' })}
          {campo('negocioDesc', 'Descripción negocio', { placeholder: 'Opcional' }, true)}
          {campo('commodity', 'Commodity', { placeholder: 'Opcional' }, true)}
          {error && <div className="cc-aviso error full" style={{ margin: 0 }}>{error}</div>}
        </div>
        <div className="cc-modal-foot">
          <button type="button" className="cc-btn secundario" onClick={onCerrar} disabled={guardando}>Cancelar</button>
          <button type="submit" className="cc-btn primario" disabled={guardando}>{guardando ? 'Guardando…' : 'Guardar'}</button>
        </div>
      </form>
    </div>
  );
}

function ModalHistorial({ sku, onCerrar }) {
  const [filas, setFilas] = useState(null);
  const [error, setError] = useState('');
  useEffect(() => {
    historialSku(sku.sku_code).then(setFilas).catch((e) => setError(e.message || 'No se pudo leer el historial.'));
  }, [sku.sku_code]);
  const resumen = (h) => {
    const fmt = (k, v) => (k === 'precio' ? soles(v) : valorFactor(v));
    if (h.accion === 'ALTA') {
      return `${h.despues?.descripcion} · ${h.despues?.um || '—'} · factor ${valorFactor(h.despues?.factor) || '—'}` +
        (h.despues?.precio !== null && h.despues?.precio !== undefined ? ` · S/ ${soles(h.despues.precio)}` : '');
    }
    if (h.accion === 'BAJA') return 'SKU eliminado';
    return Object.keys(CAMPOS_HISTORIAL)
      .filter((k) => valorFactor(h.antes?.[k]) !== valorFactor(h.despues?.[k]))
      .map((k) => `${CAMPOS_HISTORIAL[k]}: ${fmt(k, h.antes?.[k]) || '—'} → ${fmt(k, h.despues?.[k]) || '—'}`)
      .join(' · ');
  };
  return (
    <div className="cc-modal-fondo" onMouseDown={(e) => e.target === e.currentTarget && onCerrar()}>
      <div className="cc-modal" style={{ maxWidth: 720 }}>
        <div className="cc-modal-head">
          <span>Historial · {sku.sku_code}</span>
          <button type="button" onClick={onCerrar} aria-label="Cerrar">×</button>
        </div>
        <div style={{ padding: 16 }}>
          {error && <div className="cc-aviso error">{error}</div>}
          {!filas && !error && <p>Cargando…</p>}
          {filas && !filas.length && <p>Sin cambios registrados (el historial empieza desde que se instaló el maestro).</p>}
          {filas && filas.length > 0 && (
            <div className="cc-tabla-wrap">
              <table className="cc-tabla">
                <thead>
                  <tr><th>Fecha</th><th>Acción</th><th>Detalle</th><th>Origen</th><th>Usuario</th></tr>
                </thead>
                <tbody>
                  {filas.map((h) => (
                    <tr key={h.id}>
                      <td>{formatearFechaHora(h.fecha)}</td>
                      <td><b>{{ ALTA: 'Alta', EDICION: 'Edición', BAJA: 'Baja' }[h.accion] || h.accion}</b></td>
                      <td className="izq">{resumen(h)}</td>
                      <td>{ORIGEN[h.origen]?.texto || h.origen || '—'}</td>
                      <td>{h.usuario_nombre || '—'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

function Contenido() {
  const navigate = useNavigate();
  const online = useNetwork();
  const [usuario] = useState(obtenerUsuarioCiclico);
  const [maestro, setMaestro] = useState(null);
  const [cargando, setCargando] = useState(false);
  const [ocupado, setOcupado] = useState('');
  const [aviso, setAviso] = useState(null);
  const [texto, setTexto] = useState('');
  const [filtro, setFiltro] = useState('TODOS');
  const [pagina, setPagina] = useState(1);
  const [editando, setEditando] = useState(null); // null · 'nuevo' · fila
  const [historial, setHistorial] = useState(null);
  const [previa, setPrevia] = useState(null); // { archivo, filas }
  const [filtroPrevia, setFiltroPrevia] = useState('TODAS');
  const inputRef = useRef(null);

  const cargar = async () => {
    if (!navigator.onLine) return;
    setCargando(true);
    try {
      const lista = await listarMaestro();
      setMaestro(lista);
      if (lista.sinPrecioSql) setAviso({ tipo: 'warn', texto: 'Falta correr supabase/sql/ciclico_maestro_precio.sql en Supabase: aún no se ven precio, negocio ni commodity.' });
    } catch (err) {
      setAviso({ tipo: 'error', texto: err.message || 'No se pudo leer el maestro.' });
    } finally {
      setCargando(false);
    }
  };

  useEffect(() => {
    const t = setTimeout(cargar, 0);
    return () => clearTimeout(t);
  }, []);

  const hoy = new Date().toDateString();
  const kpis = useMemo(() => {
    const l = maestro || [];
    return {
      TODOS: l.length,
      INCOMPLETOS: l.filter(incompleto).length,
      SIN_PRECIO: l.filter(sinPrecio).length,
      PRECIO_CERO: l.filter(precioCero).length,
      HOY: l.filter((m) => m.updated_at && new Date(m.updated_at).toDateString() === hoy).length,
    };
  }, [maestro, hoy]);

  const filtrados = useMemo(() => {
    const q = texto.trim().toLowerCase();
    return (maestro || []).filter((m) => {
      if (filtro === 'INCOMPLETOS' && !incompleto(m)) return false;
      if (filtro === 'SIN_PRECIO' && !sinPrecio(m)) return false;
      if (filtro === 'PRECIO_CERO' && !precioCero(m)) return false;
      if (filtro === 'HOY' && !(m.updated_at && new Date(m.updated_at).toDateString() === hoy)) return false;
      return !q || `${m.sku_code} ${m.sku_desc} ${m.sku_um || ''} ${m.negocio || ''} ${m.negocio_desc || ''} ${m.commodity || ''}`.toLowerCase().includes(q);
    });
  }, [maestro, texto, filtro, hoy]);

  const totalPaginas = Math.max(1, Math.ceil(filtrados.length / POR_PAGINA));
  const pag = Math.min(pagina, totalPaginas);
  const visibles = filtrados.slice((pag - 1) * POR_PAGINA, pag * POR_PAGINA);

  // ---------- Previsualización del Excel ----------
  const conteoPrevia = useMemo(() => {
    const c = { TODAS: 0, NUEVO: 0, CAMBIO: 0, IGUAL: 0, INVALIDA: 0, DUPLICADA: 0, ALERTA: 0, elegidas: 0 };
    (previa?.filas || []).forEach((f) => {
      c.TODAS++;
      c[f.status]++;
      if (f.alerta) c.ALERTA++;
      if (f.subir) c.elegidas++;
    });
    return c;
  }, [previa]);
  const filasPrevia = useMemo(
    () => {
      if (!previa) return [];
      if (filtroPrevia === 'TODAS') return previa.filas;
      if (filtroPrevia === 'ALERTA') return previa.filas.filter((f) => f.alerta);
      return previa.filas.filter((f) => f.status === filtroPrevia);
    },
    [previa, filtroPrevia],
  );

  const leerExcel = async (e) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setOcupado('Leyendo el archivo y comparando con el maestro…');
    setAviso(null);
    try {
      const actual = await listarMaestro();
      setMaestro(actual);
      const analisis = await analizarMaestroExcel(file, actual);
      // Poka-yoke: los cambios de precio sospechosos (±50 %) quedan sin marcar hasta que se revisen
      const filas = analisis.map((f) => ({ ...f, subir: (f.status === 'NUEVO' || f.status === 'CAMBIO') && !f.alerta }));
      setPrevia({ archivo: file.name, filas, columnas: analisis.columnas });
      const c = (s) => filas.filter((f) => f.status === s).length;
      const alertas = filas.filter((f) => f.alerta).length;
      setFiltroPrevia(alertas ? 'ALERTA' : c('CAMBIO') ? 'CAMBIO' : 'TODAS');
      const faltan = Object.entries({ precio: 'Precio unitario', negocio: 'Negocio', negocioDesc: 'Descripción negocio', commodity: 'Commodity' })
        .filter(([k]) => !analisis.columnas[k])
        .map(([, t]) => t);
      setAviso({
        tipo: alertas ? 'warn' : c('NUEVO') + c('CAMBIO') ? 'ok' : 'warn',
        texto: `${file.name}: ${c('NUEVO')} nuevo(s) · ${c('CAMBIO')} con cambios · ${c('IGUAL')} sin cambios · ${c('INVALIDA')} inválida(s) · ${c('DUPLICADA')} repetida(s).` +
          (alertas ? ` ${alertas} con cambio de precio mayor a ±50 %: quedaron SIN marcar, revíselos.` : '') +
          (faltan.length ? ` El archivo no trae: ${faltan.join(', ')} (se conserva lo que ya tenía cada SKU).` : ''),
      });
    } catch (err) {
      setAviso({ tipo: 'error', texto: err.message || 'No se pudo leer el archivo.' });
    } finally {
      setOcupado('');
    }
  };

  const marcar = (uid, valor) => setPrevia((p) => ({ ...p, filas: p.filas.map((f) => (f.uid === uid ? { ...f, subir: valor } : f)) }));
  const marcarVisibles = (valor) => {
    const ids = new Set(filasPrevia.slice(0, MAX_PREVIA).filter((f) => f.status === 'NUEVO' || f.status === 'CAMBIO').map((f) => f.uid));
    setPrevia((p) => ({ ...p, filas: p.filas.map((f) => (ids.has(f.uid) ? { ...f, subir: valor } : f)) }));
  };

  const confirmarSubida = async () => {
    const elegidas = previa.filas.filter((f) => f.subir);
    if (!elegidas.length) return;
    const nuevos = elegidas.filter((f) => f.status === 'NUEVO').length;
    const cambios = elegidas.length - nuevos;
    const precios = elegidas.filter((f) => f.cambios.includes('precio') || (f.status === 'NUEVO' && f.precio !== null)).length;
    const alertas = elegidas.filter((f) => f.alerta).length;
    if (!window.confirm(
      `Se agregarán ${nuevos} SKU nuevo(s) y se actualizarán ${cambios} SKU existente(s).\n` +
      `${precios} SKU con precio nuevo o distinto.` + (alertas ? `\n⚠ ${alertas} con cambio de precio mayor a ±50 %.` : '') +
      '\nLos SKU sin cambios no se tocan. ¿Continuar?',
    )) return;
    setOcupado('Subiendo al maestro…');
    try {
      const r = await subirMaestro(elegidas, {
        onProgreso: (n, total) => setOcupado(`Subiendo al maestro… ${n.toLocaleString('es-PE')} de ${total.toLocaleString('es-PE')}`),
      });
      setPrevia(null);
      setAviso({ tipo: 'ok', texto: `Maestro actualizado: ${r.nuevos} nuevo(s), ${r.actualizados} actualizado(s).` + (r.sin_cambios ? ` ${r.sin_cambios} ya estaban iguales.` : '') });
      await cargar();
    } catch (err) {
      setAviso({ tipo: 'error', texto: 'No se pudo subir: ' + (err.message || err) });
    } finally {
      setOcupado('');
    }
  };

  const borrar = async (m) => {
    if (!window.confirm(`¿Eliminar el SKU ${m.sku_code} (${m.sku_desc}) del maestro?\nYa no se podrá usar en "Agregar línea". Las fichas que ya lo tienen no cambian.`)) return;
    try {
      await eliminarSkuMaestro(m.sku_code);
      setMaestro((l) => l.filter((x) => x.sku_code !== m.sku_code));
      setAviso({ tipo: 'ok', texto: `SKU ${m.sku_code} eliminado.` });
    } catch (err) {
      setAviso({ tipo: 'error', texto: err.message || 'No se pudo eliminar.' });
    }
  };

  if (!usuario.esAdmin) {
    return (
      <div className="cc-page">
        <div className="cc-aviso error">Solo un administrador o supervisor puede ver el maestro de SKU.</div>
        <button type="button" className="cc-btn secundario" onClick={() => navigate('/ciclico')}><FaArrowLeft /> Volver</button>
      </div>
    );
  }

  const bloqueado = !!ocupado || !online;

  return (
    <div className="cc-page">
      <section className="cc-card cc-hero">
        <div className="cc-pills">
          <span className="cc-pill">CONTEO CÍCLICO</span>
          {!online && <span className="cc-pill warn">Sin internet: el maestro necesita conexión</span>}
          {(ocupado || cargando) && <span className="cc-pill warn">{ocupado || 'Actualizando…'}</span>}
        </div>
        <h1>Maestro de SKU</h1>
        <p>
          Descripción, UM y factor de cada SKU (se usan en <b>Agregar línea</b>) y su <b>precio unitario</b> (el Dashboard valorizado lo usa
          cuando el AS400 no trae valor). Edite uno a uno o suba un Excel con{' '}
          <b>SKU, Descripción, UM, Factor, Precio unitario, Negocio, Descripción negocio, Commodity</b>: antes de subir verá cuáles son nuevos,
          cuáles cambian y cuáles quedan igual.
        </p>
      </section>

      <section className="cc-card">
        <div className="cc-acciones">
          <button type="button" className="cc-btn secundario" onClick={() => navigate(-1)}><FaArrowLeft /> Volver</button>
          <button type="button" className="cc-btn verde" onClick={() => setEditando('nuevo')} disabled={bloqueado}><FaPlus /> Nuevo SKU</button>
          <button type="button" className="cc-btn primario" onClick={() => inputRef.current?.click()} disabled={bloqueado}>
            <FaFileExcel /> Subir Excel
          </button>
          <input ref={inputRef} type="file" accept=".xlsx,.xls,.csv" hidden onChange={leerExcel} />
          <button type="button" className="cc-btn borde-gris" onClick={descargarPlantillaMaestro}><FaFileDownload /> Plantilla</button>
          <button type="button" className="cc-btn borde-gris" onClick={() => exportarMaestro(filtrados)} disabled={!filtrados.length} title="Descarga lo que ve en la lista; puede editarlo y volver a subirlo">
            <FaFileExport /> Exportar ({filtrados.length})
          </button>
          <button type="button" className="cc-btn borde-gris" onClick={cargar} disabled={bloqueado || cargando}><FaSyncAlt /> Actualizar</button>
        </div>
      </section>

      {aviso && <div className={`cc-aviso ${aviso.tipo}`}>{aviso.texto}</div>}

      {previa ? (
        <>
          <section className="cc-card cc-kpis" style={{ marginBottom: 12 }}>
            {[
              ['TODAS', 'Filas', '#0f4c81', '#e0ecf8'],
              ...['NUEVO', 'CAMBIO', 'IGUAL', 'INVALIDA', 'DUPLICADA'].map((k) => [k, ESTADO_PREVIA[k].texto, ESTADO_PREVIA[k].color, ESTADO_PREVIA[k].fondo]),
              ...(conteoPrevia.ALERTA ? [['ALERTA', 'Revisar precio ±50 %', '#9a3412', '#ffedd5']] : []),
            ].map(([k, t, color, fondo]) => (
              <div key={k} className={`cc-kpi ${filtroPrevia === k ? 'activo' : ''}`} style={{ color, background: fondo }} onClick={() => setFiltroPrevia(k)} role="button" tabIndex={0}>
                <span>{t}</span>
                <strong>{conteoPrevia[k]}</strong>
              </div>
            ))}
          </section>
          <section className="cc-card cc-tabla-card">
            <div className="cc-paginacion">
              <span className="cc-contador">
                Archivo <b>{previa.archivo}</b> · Se subirán <b>{conteoPrevia.elegidas}</b> SKU (los marcados). Sin cambios, inválidas y repetidas no se suben.
                {conteoPrevia.ALERTA > 0 && <> Los <b>{conteoPrevia.ALERTA}</b> con cambio de precio mayor a ±50 % están sin marcar: márquelos solo si son correctos.</>}
              </span>
              <span className="cc-pag-controles">
                <button type="button" className="cc-btn secundario" onClick={() => setPrevia(null)} disabled={!!ocupado}><FaTimes /> Cancelar</button>
                <button type="button" className="cc-btn verde" onClick={confirmarSubida} disabled={bloqueado || !conteoPrevia.elegidas}>
                  <FaCloudUploadAlt /> Subir ({conteoPrevia.elegidas})
                </button>
              </span>
            </div>
            {filasPrevia.length > MAX_PREVIA && <div className="cc-aviso info">Se muestran las primeras {MAX_PREVIA} de {filasPrevia.length} filas (todas las marcadas se suben).</div>}
            <div className="cc-tabla-wrap">
              <table className="cc-tabla">
                <thead>
                  <tr>
                    <th><input type="checkbox" aria-label="Marcar visibles" onChange={(e) => marcarVisibles(e.target.checked)} /></th>
                    <th>Fila</th>
                    <th>Estado</th>
                    <th>SKU</th>
                    <th>Descripción</th>
                    <th>UM</th>
                    <th>Factor</th>
                    <th>Precio (S/)</th>
                    <th>Negocio</th>
                    <th>Desc. negocio</th>
                    <th>Commodity</th>
                    <th>Observación</th>
                  </tr>
                </thead>
                <tbody>
                  {!filasPrevia.length && <tr><td colSpan={12} className="vacio">No hay filas con este estado.</td></tr>}
                  {filasPrevia.slice(0, MAX_PREVIA).map((f) => {
                    const e = ESTADO_PREVIA[f.status];
                    const subible = f.status === 'NUEVO' || f.status === 'CAMBIO';
                    return (
                      <tr key={f.uid} className={f.alerta ? 'fila-cambio cc-alerta-precio' : e.clase}>
                        <td><input type="checkbox" checked={!!f.subir} disabled={!subible} onChange={(ev) => marcar(f.uid, ev.target.checked)} /></td>
                        <td>{f.filaExcel}</td>
                        <td><span className="cc-estado" style={{ color: e.color, background: e.fondo }}>{e.texto}</span></td>
                        <td><b>{f.codigo}</b></td>
                        <td className="izq"><CeldaCambio fila={f} campo="descripcion" valor={f.descripcion} /></td>
                        <td><CeldaCambio fila={f} campo="um" valor={f.um} /></td>
                        <td><CeldaCambio fila={f} campo="factor" valor={f.factor} /></td>
                        <td className="der"><CeldaCambio fila={f} campo="precio" valor={f.precio} formato={soles} /></td>
                        <td><CeldaCambio fila={f} campo="negocio" valor={f.negocio} /></td>
                        <td className="izq"><CeldaCambio fila={f} campo="negocioDesc" valor={f.negocioDesc} /></td>
                        <td><CeldaCambio fila={f} campo="commodity" valor={f.commodity} /></td>
                        <td className="izq" style={{ fontSize: 11, minWidth: 160 }}>
                          {f.motivos.join(' · ')}
                          {f.avisos.length > 0 && <span style={{ color: f.alerta ? '#9a3412' : '#b45309', fontWeight: f.alerta ? 800 : 600 }}>{f.motivos.length ? ' · ' : ''}{f.avisos.join(' · ')}</span>}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </section>
        </>
      ) : (
        <>
          <section className="cc-card cc-kpis" style={{ marginBottom: 12 }}>
            {[
              ['TODOS', 'SKU en maestro', '#0f4c81', '#e0ecf8'],
              ['INCOMPLETOS', 'Sin UM o factor', '#b91c1c', '#fee2e2'],
              ['SIN_PRECIO', 'Sin precio unitario', '#9a3412', '#ffedd5'],
              ['PRECIO_CERO', 'Precio en 0', '#a16207', '#fef9c3'],
              ['HOY', 'Cambiados hoy', '#15803d', '#dcfce7'],
            ].map(([k, t, color, fondo]) => (
              <div key={k} className={`cc-kpi ${filtro === k ? 'activo' : ''}`} style={{ color, background: fondo }} onClick={() => { setFiltro(k); setPagina(1); }} role="button" tabIndex={0}>
                <span>{t}</span>
                <strong>{kpis[k]}</strong>
              </div>
            ))}
          </section>
          <section className="cc-card cc-tabla-card">
            <div className="cc-filtros" style={{ marginBottom: 10 }}>
              <div className="cc-campo">
                <label>Buscar</label>
                <input type="text" placeholder="SKU, descripción, UM, negocio o commodity…" value={texto} onChange={(e) => { setTexto(e.target.value); setPagina(1); }} />
              </div>
            </div>
            <div className="cc-paginacion">
              <span className="cc-contador">Mostrando <b>{visibles.length}</b> de <b>{filtrados.length}</b> SKU</span>
              <span className="cc-pag-controles">
                <button type="button" className="cc-btn borde-gris cc-btn-pag" disabled={pag <= 1} onClick={() => setPagina(pag - 1)}><FaChevronLeft /></button>
                <span className="cc-pag-indicador">Página {pag} de {totalPaginas}</span>
                <button type="button" className="cc-btn borde-gris cc-btn-pag" disabled={pag >= totalPaginas} onClick={() => setPagina(pag + 1)}><FaChevronRight /></button>
              </span>
            </div>
            <div className="cc-tabla-wrap">
              <table className="cc-tabla">
                <thead>
                  <tr>
                    <th>SKU</th>
                    <th>Descripción</th>
                    <th>UM</th>
                    <th>Factor</th>
                    <th>Precio (S/)</th>
                    <th>Negocio</th>
                    <th>Desc. negocio</th>
                    <th>Commodity</th>
                    <th>Origen</th>
                    <th>Actualizado</th>
                    <th>Por</th>
                    <th>Acciones</th>
                  </tr>
                </thead>
                <tbody>
                  {maestro === null && <tr><td colSpan={12} className="vacio">{online ? 'Cargando maestro…' : 'Sin internet: no se puede leer el maestro.'}</td></tr>}
                  {maestro !== null && !visibles.length && <tr><td colSpan={12} className="vacio">No hay SKU con estos filtros.</td></tr>}
                  {visibles.map((m) => {
                    const o = ORIGEN[m.origen];
                    return (
                      <tr key={m.sku_code} className={incompleto(m) ? 'fila-existente' : ''}>
                        <td><b>{m.sku_code}</b></td>
                        <td className="izq">{m.sku_desc}</td>
                        <td>{m.sku_um || <span className="cc-falta">Falta</span>}</td>
                        <td>{Number(m.sku_fac) > 0 ? m.sku_fac : <span className="cc-falta">Falta</span>}</td>
                        <td className="der">
                          {sinPrecio(m) ? <span className="cc-gris">—</span> : precioCero(m) ? (
                            <span className="cd-valor-cero" title="SKU con valor en 0">0.00</span>
                          ) : soles(m.precio_unit)}
                        </td>
                        <td>{m.negocio || <span className="cc-gris">—</span>}</td>
                        <td className="izq">{m.negocio_desc || <span className="cc-gris">—</span>}</td>
                        <td>{m.commodity || <span className="cc-gris">—</span>}</td>
                        <td>{o ? <span className="cc-estado" style={{ color: o.color, background: o.fondo }}>{o.texto}</span> : '—'}</td>
                        <td>{formatearFechaHora(m.updated_at)}</td>
                        <td>{m.updated_by_nombre || '—'}</td>
                        <td>
                          <span className="cc-acciones-fila">
                            <button type="button" className="cc-btn-icono" title="Editar" onClick={() => setEditando(m)} disabled={bloqueado}><FaEdit /></button>
                            <button type="button" className="cc-btn-icono" title="Historial de cambios" onClick={() => setHistorial(m)} disabled={!online}><FaHistory /></button>
                            <button type="button" className="cc-btn-icono rojo" title="Eliminar" onClick={() => borrar(m)} disabled={bloqueado}><FaTrashAlt /></button>
                          </span>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </section>
        </>
      )}

      {editando && (
        <ModalSku
          sku={editando === 'nuevo' ? null : editando}
          onCerrar={() => setEditando(null)}
          onGuardado={(msg) => {
            setEditando(null);
            setAviso({ tipo: 'ok', texto: msg });
            cargar();
          }}
        />
      )}
      {historial && <ModalHistorial sku={historial} onCerrar={() => setHistorial(null)} />}
    </div>
  );
}

export default function CiclicoMaestro() {
  return (
    <div className="hco-scope hco-ciclico">
      <Contenido />
    </div>
  );
}
