import { memo, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { useLiveQuery } from 'dexie-react-hooks';
import { FaArrowLeft, FaBarcode, FaPlusCircle, FaTrashAlt, FaCheckCircle, FaCloudUploadAlt, FaChevronLeft, FaChevronRight } from 'react-icons/fa';
import { localDb } from '../../services/localDb';
import CampoEscaner from '../../components/escaner/CampoEscaner';
import {
  obtenerUsuarioRetail, esPredistribuido, etiquetasConteo, abrirConteo, lineasConteo, agregarLineas, actualizarLinea,
  eliminarLinea, enviarConteo, finalizarConteo, texto, numero, mensajeError, refrescarClientes,
} from '../../services/retailService';
import { useNetwork } from '../../hooks/useNetwork';
import Loading from '../../layouts/Loading';
import '../conteo_ciclico/ciclico.css';
import './retail.css';

const POR_PAGINA = 200;

/** Fila editable (memo: escribir en una no redibuja las miles de filas). */
const FilaConteo = memo(function FilaConteo({ l, n, et, onCambiar, onEliminar }) {
  const campo = (k, props = {}) => (
    <input
      className={`rt-input-tabla ${l._estado !== 'ok' ? 'mod' : ''}`}
      defaultValue={l[k] ?? ''}
      onBlur={(e) => {
        const nuevo = e.target.value.trim().toUpperCase();
        if (nuevo !== String(l[k] ?? '')) onCambiar(l.uuid, { [k]: nuevo });
      }}
      onKeyDown={(e) => e.key === 'Enter' && e.currentTarget.blur()}
      {...props}
    />
  );
  const sinEan = !texto(l.ean);
  return (
    <tr className={sinEan ? 'fila-invalida' : ''}>
      <td className="cc-correlativo">{n}</td>
      <td>{campo(et.primero)}</td>
      <td>{campo(et.segundo)}</td>
      <td>{campo('ean', { style: { minWidth: 150 } })}</td>
      <td>{campo('cantidad', { inputMode: 'decimal', style: { minWidth: 60 } })}</td>
      <td title={l._estado === 'ok' ? 'Guardado en la nube' : l._estado === 'cola' ? 'Sin internet: se sube al volver' : 'Guardando…'}>
        <span className={`cc-guardado ${l._estado === 'ok' ? 'ok' : l._estado === 'cola' ? 'cola' : 'pendiente'}`}>
          {l._estado === 'ok' ? '✓' : l._estado === 'cola' ? '⏳' : '…'}
        </span>
      </td>
      <td>
        <button type="button" className="cc-btn-icono rojo" title="Eliminar" onClick={() => onEliminar(l)}><FaTrashAlt /></button>
      </td>
    </tr>
  );
});

export default function RetailConteo() {
  const { codigo } = useParams();
  const navigate = useNavigate();
  const online = useNetwork();
  const usuario = obtenerUsuarioRetail();

  const cliente = useLiveQuery(() => localDb.retail_clientes.where('codigo').equals(codigo).first(), [codigo]);
  const predi = esPredistribuido(cliente);
  const et = etiquetasConteo(predi);

  const [abierto, setAbierto] = useState(null); // { offline }
  const [error, setError] = useState(null);
  const [cab, setCab] = useState({ tienda: '', bulto: '' }); // se repiten en cada escaneo
  const [ean, setEan] = useState('');
  const [cant, setCant] = useState('');
  const [aviso, setAviso] = useState(null);
  const [finalizando, setFinalizando] = useState(false);
  const [pagina, setPagina] = useState(1);
  const refEan = useRef(null);
  const timer = useRef(null);

  const lineas = useLiveQuery(
    () => (cliente && usuario.id ? lineasConteo(cliente.id, usuario.id) : []),
    [cliente?.id, usuario.id],
  );

  useEffect(() => {
    if (cliente === null) refrescarClientes();
  }, [cliente]);

  useEffect(() => {
    if (!cliente) return;
    if (!usuario.puedeAuditar) {
      setError('No tiene permisos para registrar CONTEO.');
      return;
    }
    abrirConteo(cliente.id)
      .then((r) => {
        setAbierto(r);
        enviarConteo(cliente.id).catch(() => {});
        setTimeout(() => refEan.current?.focus(), 100);
      })
      .catch((e) => setError(mensajeError(e)));
  }, [cliente?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  // Al volver el internet se sube lo pendiente
  useEffect(() => {
    if (online && cliente) enviarConteo(cliente.id).catch(() => {});
  }, [online, cliente?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  // La cabecera arranca con la última tienda/pallet usada (para seguir donde se quedó)
  useEffect(() => {
    if (!lineas?.length || cab.tienda || cab.bulto) return;
    const u = lineas[lineas.length - 1];
    setCab({ tienda: u.tienda || '', bulto: u.bulto || '' });
  }, [lineas?.length]); // eslint-disable-line react-hooks/exhaustive-deps

  const programarEnvio = () => {
    clearTimeout(timer.current);
    timer.current = setTimeout(() => {
      enviarConteo(cliente.id).catch((e) => setAviso({ tipo: 'error', texto: mensajeError(e) }));
    }, 600);
  };

  const stats = useMemo(() => {
    const ls = lineas || [];
    const conEan = ls.filter((l) => texto(l.ean));
    const unicos = new Set(conEan.map((l) => texto(predi ? l.tienda : l.bulto).toUpperCase()).filter(Boolean));
    return {
      total: conEan.length,
      unicos: unicos.size,
      cola: ls.filter((l) => l._estado === 'cola').length,
      pendiente: ls.filter((l) => l._estado === 'pendiente').length,
    };
  }, [lineas, predi]);

  // Más reciente arriba; el número es el correlativo de registro
  const invertidas = useMemo(() => (lineas || []).map((l, i) => ({ l, n: i + 1 })).reverse(), [lineas]);
  const paginas = Math.max(1, Math.ceil(invertidas.length / POR_PAGINA));
  const visibles = invertidas.slice((pagina - 1) * POR_PAGINA, pagina * POR_PAGINA);

  if (error) {
    return (
      <div className="hco-scope hco-ciclico hco-retail">
        <div className="cc-page">
          <div className="cc-aviso error">{error}</div>
          <button type="button" className="cc-btn secundario" onClick={() => navigate(`/retail/${encodeURIComponent(codigo)}`)}><FaArrowLeft /> Volver</button>
        </div>
      </div>
    );
  }
  if (!cliente || !abierto || lineas === undefined) return <Loading texto="Abriendo conteo..." />;

  // ---------- Acciones ----------
  const agregar = async (filas) => {
    const validas = filas.filter((f) => texto(f.ean));
    if (!validas.length) return;
    await agregarLineas(cliente.id, validas);
    setPagina(1);
    programarEnvio();
  };

  const agregarActual = async () => {
    const e = texto(ean).toUpperCase();
    if (!e) {
      refEan.current?.focus();
      return;
    }
    const c = numero(cant);
    await agregar([{ tienda: cab.tienda, bulto: cab.bulto, ean: e, cantidad: c !== null && c > 0 ? c : null }]);
    setEan('');
    setCant('');
    refEan.current?.focus();
  };

  // Pegar desde Excel en el campo EAN: 1 col = EAN · 2 = EAN, Cant · 3 = 2do campo, EAN, Cant · 4 = todos
  const pegar = async (e) => {
    const txt = e.clipboardData?.getData('text/plain') || '';
    if (!/[\t\r\n]/.test(txt.trim())) return; // pegado simple: lo maneja el input
    e.preventDefault();
    let ult = { ...cab };
    const filas = txt
      .split(/\r?\n/)
      .filter((f) => f.trim())
      .map((f) => {
        const c = f.split('\t').map((x) => x.replace(/^"|"$/g, '').trim());
        let d;
        if (c.length >= 4) d = { [et.primero]: c[0], [et.segundo]: c[1], ean: c[2], cantidad: c[3] };
        else if (c.length === 3) d = { [et.segundo]: c[0], ean: c[1], cantidad: c[2] };
        else if (c.length === 2) d = { ean: c[0], cantidad: c[1] };
        else d = { ean: c[0] };
        // tienda / pallet vacíos se completan con los de arriba (como en la hoja original)
        const fila = { tienda: d.tienda || ult.tienda, bulto: d.bulto || ult.bulto, ean: texto(d.ean).toUpperCase(), cantidad: numero(d.cantidad) };
        if (fila.cantidad !== null && fila.cantidad <= 0) fila.cantidad = null;
        ult = { tienda: fila.tienda, bulto: fila.bulto };
        return fila;
      });
    await agregar(filas);
    setCab(ult);
    setAviso({ tipo: 'ok', texto: `Se pegaron ${filas.filter((f) => f.ean).length} línea(s).` });
  };

  const cambiar = async (uuid, cambios) => {
    await actualizarLinea(uuid, cambios);
    programarEnvio();
  };

  const eliminar = async (l) => {
    if (!window.confirm(`¿Eliminar la línea con EAN ${l.ean || '(vacío)'}?`)) return;
    try {
      await eliminarLinea(l.uuid);
    } catch (err) {
      alert(mensajeError(err));
    }
  };

  const guardarAhora = async () => {
    try {
      const r = await enviarConteo(cliente.id);
      setAviso(r.estado === 'offline' ? { tipo: 'warn', texto: 'Sin internet: todo quedó guardado en el equipo y se subirá solo al volver la conexión.' } : { tipo: 'ok', texto: 'Conteo guardado en la nube.' });
    } catch (err) {
      setAviso({ tipo: 'error', texto: mensajeError(err) });
    }
  };

  const finalizar = async () => {
    if (!stats.total) {
      alert('Debe ingresar al menos un EAN.');
      return;
    }
    if (!window.confirm(`¿Finalizar conteo?\n\nSe cerrará su conteo con ${stats.total} registro(s).`)) return;
    setFinalizando(true);
    try {
      const r = await finalizarConteo(cliente.id);
      alert(r.offline ? 'Conteo guardado en el equipo. Se finalizará automáticamente cuando vuelva el internet.' : `¡Conteo finalizado! ${r.lineas ?? stats.total} registro(s) en la nube.`);
      navigate(`/retail/${encodeURIComponent(cliente.codigo)}`, { replace: true });
    } catch (err) {
      alert(mensajeError(err));
    } finally {
      setFinalizando(false);
    }
  };

  const estadoNube = stats.cola ? 'cola' : stats.pendiente ? 'pendiente' : 'ok';
  const campoCab = (k) => (
    <div className="cc-campo">
      <label>{et[k]}</label>
      <input
        value={cab[k]}
        onChange={(e) => setCab((c) => ({ ...c, [k]: e.target.value.toUpperCase() }))}
        onKeyDown={(e) => e.key === 'Enter' && refEan.current?.focus()}
        placeholder={et[k]}
        autoComplete="off"
      />
    </div>
  );

  return (
    <div className="hco-scope hco-ciclico hco-retail">
      <div className="cc-page cc-page-conteo">
        {finalizando && <Loading texto="Finalizando conteo..." />}

        <div className="cc-toolbar">
          <div className="cc-toolbar-titulo">
            <FaBarcode className="cc-toolbar-icono" />
            <div className="cc-toolbar-nombre">
              <h1>Conteo: {cliente.nombre}</h1>
              <small>Auditor: {usuario.nombre}</small>
            </div>
            <div className="cc-avance-texto">
              <b>{stats.total}</b>
              <span>registros · {stats.unicos} {et.unicos.toLowerCase()}</span>
            </div>
          </div>
          <div className="cc-toolbar-acciones">
            <span className={`cc-nube ${estadoNube}`}>
              {estadoNube === 'ok' ? '✓ Guardado' : estadoNube === 'pendiente' ? 'Guardando…' : `⏳ ${stats.cola} por subir`}
            </span>
            {(!online || abierto.offline) && <span className="cc-nube cola">Sin internet</span>}
            <button type="button" className="cc-btn-barra borde" onClick={() => navigate(`/retail/${encodeURIComponent(cliente.codigo)}`)}>
              <FaArrowLeft /> Volver
            </button>
          </div>
        </div>

        <div className="cc-card" style={{ marginTop: 10 }}>
          <div className="rt-captura">
            {campoCab(et.primero)}
            {campoCab(et.segundo)}
            <div className="rt-captura-ean">
              <label>EAN</label>
              <CampoEscaner
                ref={refEan}
                value={ean}
                onChange={setEan}
                onCapture={({ valor }) => setEan(valor)}
                placeholder="Escanear EAN y Enter"
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    agregarActual();
                  }
                }}
                onPaste={pegar}
              />
            </div>
            <div className="cc-campo">
              <label>Cant.</label>
              <input
                value={cant}
                inputMode="decimal"
                placeholder="1"
                onChange={(e) => setCant(e.target.value)}
                onKeyDown={(e) => e.key === 'Enter' && agregarActual()}
              />
            </div>
            <button type="button" className="cc-btn primario grande" onClick={agregarActual}><FaPlusCircle /> Agregar</button>
          </div>
          <small className="cc-sub">Cantidad vacía = 1. Puede pegar varias filas desde Excel en el campo EAN.</small>
        </div>

        {aviso && <div className={`cc-aviso ${aviso.tipo}`} onClick={() => setAviso(null)}>{aviso.texto}</div>}

        <div className="cc-card cc-tabla-card">
          <div className="cc-tabla-wrap">
            <table className="cc-tabla">
              <thead>
                <tr><th>#</th><th>{et[et.primero]}</th><th>{et[et.segundo]}</th><th>EAN</th><th>Cant.</th><th></th><th></th></tr>
              </thead>
              <tbody>
                {!visibles.length && <tr><td colSpan={7} className="vacio">Aún no hay registros. Escanee el primer EAN.</td></tr>}
                {visibles.map(({ l, n }) => (
                  <FilaConteo key={`${l.uuid}-${l.t}`} l={l} n={n} et={et} onCambiar={cambiar} onEliminar={eliminar} />
                ))}
              </tbody>
            </table>
          </div>
          {invertidas.length > POR_PAGINA && (
            <div className="cc-paginacion">
              <span className="cc-contador"><b>{invertidas.length}</b> filas</span>
              <div className="cc-pag-controles">
                <button type="button" className="cc-btn cc-btn-pag" disabled={pagina <= 1} onClick={() => setPagina((p) => p - 1)}><FaChevronLeft /></button>
                <span className="cc-pag-indicador">{pagina} / {paginas}</span>
                <button type="button" className="cc-btn cc-btn-pag" disabled={pagina >= paginas} onClick={() => setPagina((p) => p + 1)}><FaChevronRight /></button>
              </div>
            </div>
          )}
        </div>

        <div className="cc-acciones" style={{ justifyContent: 'flex-end' }}>
          <button type="button" className="cc-btn secundario" onClick={guardarAhora}><FaCloudUploadAlt /> Guardar</button>
          <button type="button" className="cc-btn verde" onClick={finalizar} disabled={finalizando}><FaCheckCircle /> Finalizar conteo</button>
        </div>
      </div>
    </div>
  );
}
