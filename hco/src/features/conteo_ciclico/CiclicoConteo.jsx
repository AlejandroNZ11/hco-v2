import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { useLiveQuery } from 'dexie-react-hooks';
import { FaArrowLeft, FaPlusCircle, FaFlagCheckered, FaSearch, FaStar, FaUserSecret, FaRegCommentDots } from 'react-icons/fa';
import { localDb } from '../../services/localDb';
import {
  abrirFicha,
  agregarLinea,
  enviarAvance,
  finalizarConteo,
  nombreConteo,
  refrescarMaestro,
  registrarLineaLocal,
  sincronizarCiclicoPendientes,
  validarCantidad,
} from '../../services/ciclicoService';
import { useNetwork } from '../../hooks/useNetwork';
import ModalAgregarLinea from './ModalAgregarLinea';
import './ciclico.css';

const ESPERA_ENVIO_MS = 250; // tras dejar de escribir, se manda al servidor (Enter / salir de la fila lo manda al instante)

const TEXTO_GUARDADO = {
  ok: '✓ Guardado',
  pendiente: 'Guardando…',
  cola: '⏳ En el celular',
};

// Celular: tarjetas en vez de tabla
function useEsMovil(ancho = 680) {
  const consulta = `(max-width: ${ancho}px)`;
  const [movil, setMovil] = useState(() => window.matchMedia(consulta).matches);
  useEffect(() => {
    const mq = window.matchMedia(consulta);
    const cambio = () => setMovil(mq.matches);
    mq.addEventListener('change', cambio);
    return () => mq.removeEventListener('change', cambio);
  }, [consulta]);
  return movil;
}

// ---------- Filas (memorizadas: solo se redibuja la fila que cambió) ----------
// Dexie devuelve objetos nuevos en cada consulta, por eso se comparan los campos que se ven.
const igualFila = (a, b) =>
  a.l.uuid === b.l.uuid &&
  a.l.qty === b.l.qty &&
  a.l.coment === b.l.coment &&
  a.l._estado === b.l._estado &&
  a.l.line_status === b.l.line_status &&
  a.idx === b.idx &&
  a.n === b.n &&
  a.borrador === b.borrador &&
  a.foco === b.foco &&
  a.comAbierto === b.comAbierto &&
  a.acc === b.acc;

function CampoCantidad({ l, idx, borrador, movil, acc }) {
  const qty = borrador?.qty ?? l.qty ?? '';
  const err = borrador?.error;
  return (
    <input
      ref={(el) => acc.registrar(l.uuid, el)}
      className={`cc-input-qty ${err ? 'error' : String(qty) !== '' ? 'lleno' : ''}`}
      value={qty}
      inputMode="decimal"
      enterKeyHint="next"
      autoComplete="off"
      placeholder={movil ? 'Cant.' : ''}
      aria-label={`Cantidad ${l.ubic_code} ${l.sku_code}`}
      onFocus={() => acc.foco(l.uuid)}
      onBlur={() => acc.desenfoque(l.uuid)}
      onChange={(e) => acc.cambiarQty(l, e.target.value)}
      onKeyDown={(e) => {
        if (e.key === 'Enter') {
          e.preventDefault();
          acc.enter(idx);
        }
      }}
    />
  );
}

function TextoGuardado({ l, borrador }) {
  const err = borrador?.error;
  const contada = String(l.qty ?? '') !== '';
  return <div className={`cc-guardado ${err ? 'error' : l._estado}`}>{err || (contada || l.coment ? TEXTO_GUARDADO[l._estado] : '')}</div>;
}

const FilaConteo = memo(function FilaConteo({ l, idx, n, borrador, foco, acc }) {
  const nueva = l.line_status === 'N';
  const contada = String(l.qty ?? '') !== '';
  return (
    <tr className={`${nueva ? 'fila-n' : contada ? 'fila-contada' : ''} ${foco ? 'fila-foco' : ''}`}>
      <td>
        <b>{nueva ? <FaStar color="#f59e0b" title="Agregada en el conteo" /> : n}</b>
      </td>
      <td>
        <b>{l.ubic_code}</b>
      </td>
      <td>{l.sku_code}</td>
      <td className="izq">{l.sku_desc}</td>
      <td>{l.sku_lote || '-'}</td>
      <td>{l.sku_fech_vencimiento || '-'}</td>
      <td>{l.sku_um}</td>
      <td>{l.sku_fac}</td>
      <td className="td-cantidad">
        <CampoCantidad l={l} idx={idx} borrador={borrador} acc={acc} />
        <TextoGuardado l={l} borrador={borrador} />
      </td>
      <td>
        <input className="cc-input-com" value={borrador?.coment ?? l.coment ?? ''} placeholder="Opcional..." maxLength={250} onChange={(e) => acc.cambiarCom(l, e.target.value)} />
      </td>
    </tr>
  );
}, igualFila);

const TarjetaConteo = memo(function TarjetaConteo({ l, idx, n, borrador, foco, comAbierto, acc }) {
  const nueva = l.line_status === 'N';
  const contada = String(l.qty ?? '') !== '';
  const com = borrador?.coment ?? l.coment ?? '';
  const verCom = comAbierto || com !== '';
  return (
    <div className={`cc-tarjeta ${nueva ? 'nueva' : contada ? 'contada' : ''} ${borrador?.error ? 'con-error' : ''} ${foco ? 'foco' : ''}`}>
      <div className="cc-tarjeta-info">
        <div className="cc-tarjeta-top">
          <span className="cc-tarjeta-n">{nueva ? <FaStar color="#f59e0b" /> : n}</span>
          <span className="cc-tarjeta-ubi">{l.ubic_code}</span>
        </div>
        <div className="cc-tarjeta-sku">{l.sku_code}</div>
        <div className="cc-tarjeta-desc">{l.sku_desc}</div>
        <div className="cc-chips">
          <span>Lote <b>{l.sku_lote || '-'}</b></span>
          <span>Venc <b>{l.sku_fech_vencimiento || '-'}</b></span>
          <span><b>{l.sku_um}</b> x{l.sku_fac}</span>
        </div>
      </div>
      <div className="cc-tarjeta-qty">
        <CampoCantidad l={l} idx={idx} borrador={borrador} movil acc={acc} />
        <TextoGuardado l={l} borrador={borrador} />
        {!verCom && (
          <button type="button" className="cc-btn-com" onClick={() => acc.abrirCom(l.uuid)}>
            <FaRegCommentDots /> Comentar
          </button>
        )}
      </div>
      {verCom && (
        <input
          className="cc-input-com cc-tarjeta-com"
          value={com}
          placeholder="Comentario (opcional)"
          maxLength={250}
          autoFocus={comAbierto && com === ''}
          onChange={(e) => acc.cambiarCom(l, e.target.value)}
        />
      )}
    </div>
  );
}, igualFila);

function Contenido() {
  const { loadCode: codeParam } = useParams();
  const loadCode = decodeURIComponent(codeParam || '');
  const navigate = useNavigate();
  const online = useNetwork();

  const [meta, setMeta] = useState(null); // { load_code, order_group, conteo, offline }
  const [error, setError] = useState('');
  const [borradores, setBorradores] = useState({}); // uuid → { qty, coment, error } (lo que se ve mientras escribe)
  const [buscar, setBuscar] = useState('');
  const [modal, setModal] = useState(false);
  const [finalizando, setFinalizando] = useState(false);
  const [aviso, setAviso] = useState(null);
  const [foco, setFoco] = useState(null);
  const [comentAbierto, setComentAbierto] = useState({}); // celular: comentario desplegado
  const esMovil = useEsMovil();
  const timer = useRef(null);
  const salir = useRef(false);
  const inputs = useRef({});
  const ultimaEditada = useRef(null); // uuid de la última línea donde se escribió una cantidad

  const conteo = meta?.conteo;
  const lineas = useLiveQuery(
    () => (meta ? localDb.ciclico_conteo.where('[load_code+conteo]').equals([loadCode, conteo]).sortBy('_orden') : []),
    [meta, loadCode, conteo],
    null,
  );

  // ---------- Abrir la ficha ----------
  useEffect(() => {
    let vivo = true;
    abrirFicha(loadCode)
      .then((m) => vivo && setMeta(m))
      .catch((err) => {
        if (!vivo) return;
        if (err.negocio) {
          alert(err.message.replace(/<[^>]+>/g, ''));
          navigate('/ciclico', { replace: true });
        } else setError(err.message);
      });
    refrescarMaestro();
    return () => {
      vivo = false;
    };
  }, [loadCode, navigate]);

  // ---------- Envío en segundo plano ----------
  const enviar = useCallback(async () => {
    clearTimeout(timer.current);
    if (!meta || salir.current) return;
    try {
      const r = await enviarAvance(loadCode, meta.conteo);
      if (r?.sinSesion && !salir.current) {
        setAviso({
          tipo: 'warn',
          texto: 'Tu sesión venció. Lo que cuentas se sigue guardando en el celular; cierra sesión y vuelve a entrar con internet para subirlo.',
        });
      }
    } catch (err) {
      if (err.negocio && !salir.current) {
        salir.current = true;
        alert(err.message);
        navigate('/ciclico', { replace: true });
      }
    }
  }, [meta, loadCode, navigate]);

  const programarEnvio = useCallback(() => {
    clearTimeout(timer.current);
    timer.current = setTimeout(enviar, ESPERA_ENVIO_MS);
  }, [enviar]);

  useEffect(() => {
    if (!meta) return undefined;
    // Por si quedó algo sin enviar de una sesión anterior
    const t = setTimeout(enviar, 300);
    const alVolver = () => {
      sincronizarCiclicoPendientes().finally(enviar);
    };
    const alOcultar = () => document.visibilityState === 'hidden' && enviar();
    window.addEventListener('online', alVolver);
    window.addEventListener('pagehide', enviar);
    document.addEventListener('visibilitychange', alOcultar);
    return () => {
      clearTimeout(t);
      window.removeEventListener('online', alVolver);
      window.removeEventListener('pagehide', enviar);
      document.removeEventListener('visibilitychange', alOcultar);
      enviar(); // al salir de la pantalla se manda lo que falte
    };
  }, [meta, enviar]);

  useEffect(() => {
    if (!aviso) return undefined;
    const t = setTimeout(() => setAviso(null), 4500);
    return () => clearTimeout(t);
  }, [aviso]);

  // ---------- Edición ----------
  const cambiarQty = (l, valor) => {
    const limpio = valor.replace(/[^0-9.,]/g, '');
    const v = validarCantidad(limpio);
    ultimaEditada.current = l.uuid;
    setBorradores((b) => ({ ...b, [l.uuid]: { ...b[l.uuid], qty: limpio, error: v.ok ? '' : v.mensaje } }));
    if (!v.ok) return; // nada inválido llega a la base
    registrarLineaLocal(l.uuid, { qty: limpio === '' ? '' : limpio.replace(',', '.') }).then(programarEnvio);
  };

  const cambiarCom = (l, valor) => {
    const coment = valor.slice(0, 250);
    setBorradores((b) => ({ ...b, [l.uuid]: { ...b[l.uuid], coment } }));
    registrarLineaLocal(l.uuid, { coment }).then(programarEnvio);
  };

  // ---------- Datos derivados ----------
  const stats = useMemo(() => {
    const s = { total: 0, contadas: 0, pendiente: 0, cola: 0 };
    (lineas || []).forEach((l) => {
      s.total++;
      if (String(l.qty ?? '') !== '') s.contadas++;
      if (l._estado === 'pendiente') s.pendiente++;
      if (l._estado === 'cola') s.cola++;
    });
    return s;
  }, [lineas]);

  const numero = useMemo(() => new Map((lineas || []).map((l, i) => [l.uuid, i + 1])), [lineas]);

  const visibles = useMemo(() => {
    const q = buscar.trim().toUpperCase();
    if (!q) return lineas || [];
    return (lineas || []).filter((l) => `${l.ubic_code} ${l.sku_code} ${l.sku_desc} ${l.sku_lote}`.toUpperCase().includes(q));
  }, [lineas, buscar]);

  // Lleva la pantalla a una línea (sin filtrar nada) y deja el cursor en su cantidad
  const irALinea = (uuid) => {
    setBuscar('');
    setTimeout(() => {
      const el = inputs.current[uuid];
      if (!el) return;
      el.scrollIntoView({ behavior: 'smooth', block: 'center' });
      el.focus({ preventScroll: true });
      el.select?.();
    }, 50);
  };

  // "Continuar": siguiente línea sin contar después de donde se quedó (la última editada,
  // o si no, la última contada). Si no hay más abajo, vuelve a buscar desde el inicio.
  const continuar = () => {
    const lista = lineas || [];
    const pendiente = (l) => String(l.qty ?? '') === '' || borradores[l.uuid]?.error;
    let desde = lista.findIndex((l) => l.uuid === ultimaEditada.current);
    if (desde < 0) {
      for (let i = lista.length - 1; i >= 0; i--) {
        if (String(lista[i].qty ?? '') !== '') {
          desde = i;
          break;
        }
      }
    }
    const sig = lista.slice(desde + 1).find(pendiente) || lista.slice(0, desde + 1).find(pendiente);
    if (sig) irALinea(sig.uuid);
    else setAviso({ tipo: 'ok', texto: 'Todas las líneas están contadas.' });
  };

  const irSiguiente = (idx) => {
    const sig = visibles[idx + 1];
    if (sig) {
      inputs.current[sig.uuid]?.focus();
      inputs.current[sig.uuid]?.select?.();
    } else inputs.current[visibles[idx]?.uuid]?.blur();
    enviar(); // al pasar de fila se manda al servidor sin esperar
  };

  // Funciones estables para las filas (así React.memo no redibuja las miles de filas en cada tecla)
  const accRef = useRef({});
  useLayoutEffect(() => {
    accRef.current = { cambiarQty, cambiarCom, irSiguiente, enviar };
  });
  const acc = useMemo(
    () => ({
      registrar: (uuid, el) => {
        inputs.current[uuid] = el;
      },
      cambiarQty: (l, v) => accRef.current.cambiarQty(l, v),
      cambiarCom: (l, v) => accRef.current.cambiarCom(l, v),
      enter: (idx) => accRef.current.irSiguiente(idx),
      foco: (uuid) => setFoco(uuid),
      desenfoque: (uuid) => {
        setFoco((f) => (f === uuid ? null : f));
        accRef.current.enviar();
      },
      abrirCom: (uuid) => setComentAbierto((c) => ({ ...c, [uuid]: true })),
    }),
    [],
  );

  // ---------- Acciones ----------
  const guardarNuevaLinea = async (datos) => {
    try {
      const r = await agregarLinea(loadCode, conteo, datos);
      setModal(false);
      setAviso({ tipo: r.offline ? 'warn' : 'ok', texto: r.offline ? 'Línea agregada sin internet: se enviará al volver la conexión.' : 'Línea agregada.' });
    } catch (err) {
      alert(err.message);
    }
  };

  const finalizar = async () => {
    const conError = (lineas || []).find((l) => borradores[l.uuid]?.error);
    if (conError) {
      alert('Hay cantidades inválidas (marcadas en rojo). Corrígelas antes de finalizar.');
      inputs.current[conError.uuid]?.focus();
      return;
    }
    const vacia = (lineas || []).find((l) => String(l.qty ?? '') === '');
    if (vacia) {
      alert(`Faltan ${stats.total - stats.contadas} línea(s) por contar.`);
      irALinea(vacia.uuid);
      return;
    }
    if (!window.confirm(`¿Finalizar el ${nombreConteo(conteo)} de "${meta.order_group}"?\n\n${stats.total} línea(s) contadas. Después ya no podrás modificarlas.`)) return;
    setFinalizando(true);
    try {
      clearTimeout(timer.current);
      const r = await finalizarConteo(loadCode, conteo);
      salir.current = true;
      alert(r.offline ? 'Conteo guardado en el celular. Se enviará automáticamente cuando vuelva el internet.' : '¡Conteo finalizado y registrado!');
      navigate('/ciclico', { replace: true });
    } catch (err) {
      alert(err.message);
    } finally {
      setFinalizando(false);
    }
  };

  // ---------- Render ----------
  if (error) {
    return (
      <div className="cc-page">
        <div className="cc-aviso error">{error}</div>
        <button type="button" className="cc-btn secundario" onClick={() => navigate('/ciclico')}>
          <FaArrowLeft /> Volver
        </button>
      </div>
    );
  }
  if (!meta || lineas === null) {
    return (
      <div className="cc-page">
        <div className="cc-cargando-fondo" role="status" aria-live="polite">
          <div className="cc-cargando">
            <h2>Verificando acceso...</h2>
            <div className="cc-spinner" />
          </div>
        </div>
      </div>
    );
  }

  const porcentaje = stats.total ? Math.round((stats.contadas / stats.total) * 100) : 0;
  const estadoNube = stats.cola ? 'cola' : stats.pendiente ? 'pendiente' : 'ok';

  const vacio = lineas.length ? 'No hay líneas con ese filtro.' : 'No hay líneas para este conteo.';

  return (
    <div className="cc-page cc-page-conteo">
      {/* Barra azul: título + avance + acciones */}
      <div className="cc-toolbar">
        <div className="cc-toolbar-titulo">
          <FaUserSecret className="cc-toolbar-icono" />
          <div className="cc-toolbar-nombre">
            <h1>
              <span className="cc-solo-escritorio">Conteo Ciego: </span>
              {meta.order_group}
            </h1>
            <small>{meta.load_code}</small>
          </div>
          <div className="cc-avance" title={`${stats.contadas} de ${stats.total} líneas contadas`}>
            <div className="cc-avance-anillo" style={{ '--p': porcentaje }}>
              <span>{porcentaje}%</span>
            </div>
            <div className="cc-avance-texto">
              <b>
                {stats.contadas}/{stats.total}
              </b>
              <span>contadas</span>
            </div>
          </div>
        </div>
        <div className="cc-toolbar-acciones">
          <span className={`cc-nube ${estadoNube}`} title="Cada cantidad se guarda sola al escribirla">
            {estadoNube === 'ok' ? '✓ Guardado' : estadoNube === 'pendiente' ? 'Guardando…' : `⏳ ${stats.cola} por subir`}
          </span>
          {(!online || meta.offline) && <span className="cc-nube cola">Sin internet</span>}
          <span className="cc-etiqueta-conteo">{nombreConteo(conteo).replace(/^./, (c) => c.toUpperCase())}</span>
          <button type="button" className="cc-btn-barra azul" onClick={() => setModal(true)}>
            <FaPlusCircle /> Agregar
          </button>
        </div>
      </div>
      <div className="cc-progreso-barra">
        <div style={{ width: `${porcentaje}%` }} />
      </div>

      {aviso && (
        <div className={`cc-aviso ${aviso.tipo}`} style={{ marginTop: 10 }}>
          {aviso.texto}
        </div>
      )}

      <div className="cc-buscador">
        <FaSearch color="#64748b" />
        <input value={buscar} onChange={(e) => setBuscar(e.target.value)} placeholder={esMovil ? 'Buscar…' : 'Buscar ubicación, código, descripción o lote…'} />
        <button
          type="button"
          className="cc-btn borde-gris"
          onClick={continuar}
          title="Ir a la siguiente línea sin contar desde donde te quedaste"
        >
          Continuar ({stats.total - stats.contadas})
        </button>
      </div>

      {esMovil ? (
        <div className="cc-tarjetas">
          {!visibles.length && <div className="cc-tarjeta-vacia">{vacio}</div>}
          {visibles.map((l, idx) => (
            <TarjetaConteo
              key={l.uuid}
              l={l}
              idx={idx}
              n={numero.get(l.uuid)}
              borrador={borradores[l.uuid]}
              foco={foco === l.uuid}
              comAbierto={comentAbierto[l.uuid] === true}
              acc={acc}
            />
          ))}
        </div>
      ) : (
        <div className="cc-tabla-wrap cc-tabla-conteo">
          <table className="cc-tabla">
            <thead>
              <tr>
                <th style={{ minWidth: 44 }}>N°</th>
                <th style={{ minWidth: 100 }}>Ubicación</th>
                <th style={{ minWidth: 115 }}>Código</th>
                <th style={{ minWidth: 240, textAlign: 'left' }}>Descripción</th>
                <th style={{ minWidth: 80 }}>Lote</th>
                <th style={{ minWidth: 120 }}>Fecha Venc.</th>
                <th style={{ minWidth: 60 }}>UM</th>
                <th style={{ minWidth: 60 }}>Factor</th>
                <th className="th-cantidad" style={{ minWidth: 150 }}>
                  Cantidad Fija
                </th>
                <th style={{ minWidth: 170 }}>Comentario</th>
              </tr>
            </thead>
            <tbody>
              {!visibles.length && (
                <tr>
                  <td colSpan={10} className="vacio">
                    {vacio}
                  </td>
                </tr>
              )}
              {visibles.map((l, idx) => (
                <FilaConteo key={l.uuid} l={l} idx={idx} n={numero.get(l.uuid)} borrador={borradores[l.uuid]} foco={foco === l.uuid} acc={acc} />
              ))}
            </tbody>
          </table>
        </div>
      )}

      <div className="cc-barra-fija">
        <span className="cc-barra-texto">
          <b>{stats.contadas}/{stats.total}</b> contadas
        </span>
        <button type="button" className="cc-btn verde grande" onClick={finalizar} disabled={finalizando || !stats.total}>
          <FaFlagCheckered /> {finalizando ? 'Finalizando…' : 'Guardar y Finalizar Conteo'}
        </button>
      </div>

      {modal && <ModalAgregarLinea conteo={conteo} onCerrar={() => setModal(false)} onGuardar={guardarNuevaLinea} />}
    </div>
  );
}

export default function CiclicoConteo() {
  return (
    <div className="hco-scope hco-ciclico">
      <Contenido />
    </div>
  );
}
