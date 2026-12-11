import { useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useLiveQuery } from 'dexie-react-hooks';
import { FaArrowLeft, FaPlus, FaSave, FaSearch, FaTrashAlt, FaFileExcel, FaChevronLeft, FaChevronRight } from 'react-icons/fa';
import { localDb } from '../../services/localDb';
import { refrescarMaestra, guardarMaestra, exportarMaestra, obtenerUsuarioRetail, CAMPOS_MAESTRA, texto, formatearFechaHora, mensajeError } from '../../services/retailService';
import { useNetwork } from '../../hooks/useNetwork';
import Loading from '../../layouts/Loading';
import '../conteo_ciclico/ciclico.css';
import './retail.css';

const POR_PAGINA = 100;
const TITULOS = {
  stock_number: 'Stock Number', descripcion: 'Descripción', unid_medida: 'U.M.', ean_13: 'EAN 13', valor_ean_13: 'Val. EAN 13',
  inner_code: 'Inner Code', valor_inner: 'Val. Inner', ean_14: 'EAN 14', valor_ean_14: 'Val. EAN 14', valor_fisico: 'Val. Físico',
};

export default function RetailMaestra() {
  const navigate = useNavigate();
  const online = useNetwork();
  const usuario = obtenerUsuarioRetail();
  const filas = useLiveQuery(() => localDb.retail_maestra.toArray(), []);
  const [cambios, setCambios] = useState({}); // id | 'n…' → campos
  const [eliminados, setEliminados] = useState([]);
  const [buscar, setBuscar] = useState('');
  const [pagina, setPagina] = useState(1);
  const [ocupado, setOcupado] = useState(null);
  const [aviso, setAviso] = useState(null);

  useEffect(() => {
    if (navigator.onLine) refrescarMaestra().catch((e) => setAviso({ tipo: 'warn', texto: `No se pudo actualizar: ${mensajeError(e)}` }));
  }, []);

  const lista = useMemo(() => {
    const q = buscar.trim().toUpperCase();
    const nuevos = Object.entries(cambios).filter(([k]) => k.startsWith('n')).map(([k, f]) => ({ _nuevo: k, ...f }));
    const base = (filas || []).filter((f) => !eliminados.includes(f.id));
    const todo = [...nuevos, ...base.sort((a, b) => texto(a.stock_number).localeCompare(texto(b.stock_number)))];
    if (!q) return todo;
    return todo.filter((f) => ['stock_number', 'descripcion', 'ean_13', 'inner_code', 'ean_14'].some((k) => texto(f[k]).toUpperCase().includes(q)));
  }, [filas, cambios, eliminados, buscar]);

  if (!usuario.puedeMaestra) {
    return (
      <div className="hco-scope hco-ciclico hco-retail">
        <div className="cc-page"><div className="cc-aviso error">No tiene permisos para la Maestra SKU.</div></div>
      </div>
    );
  }
  if (filas === undefined) return <Loading texto="Cargando maestra..." />;

  const clave = (f) => f._nuevo || f.id;
  const valor = (f, k) => (cambios[clave(f)]?.[k] !== undefined ? cambios[clave(f)][k] : f[k] ?? '');
  const editar = (f, k, x) => setCambios((c) => ({ ...c, [clave(f)]: { ...c[clave(f)], [k]: x } }));
  const pendientes = Object.keys(cambios).length + eliminados.length;
  const paginas = Math.max(1, Math.ceil(lista.length / POR_PAGINA));

  const agregar = () => {
    setCambios((c) => ({ [`n${Date.now()}`]: {}, ...c }));
    setPagina(1);
  };
  const quitar = (f) => {
    if (f._nuevo) {
      setCambios((c) => {
        const x = { ...c };
        delete x[f._nuevo];
        return x;
      });
    } else if (window.confirm(`¿Eliminar el SKU ${f.stock_number}?`)) setEliminados((e) => [...e, f.id]);
  };

  const guardar = async () => {
    const porId = new Map((filas || []).map((f) => [f.id, f]));
    const lista2 = Object.entries(cambios);
    const nuevos = lista2.filter(([k]) => k.startsWith('n')).map(([, f]) => f);
    if (nuevos.some((f) => !texto(f.stock_number))) {
      alert('Las filas nuevas necesitan Stock Number.');
      return;
    }
    const editados = lista2.filter(([k]) => !k.startsWith('n')).map(([k, f]) => ({ ...porId.get(Number(k)), ...f, id: Number(k) }));
    setOcupado('Guardando maestra...');
    try {
      await guardarMaestra({ cambios: editados, nuevos, eliminados });
      setCambios({});
      setEliminados([]);
      setAviso({ tipo: 'ok', texto: `Maestra guardada: ${editados.length} editado(s), ${nuevos.length} nuevo(s), ${eliminados.length} eliminado(s).` });
    } catch (err) {
      alert(mensajeError(err));
    } finally {
      setOcupado(null);
    }
  };

  return (
    <div className="hco-scope hco-ciclico hco-retail">
      <div className="cc-page">
        {ocupado && <Loading texto={ocupado} />}
        <div className="cc-card cc-hero">
          <div className="rt-cabecera">
            <button type="button" className="cc-btn-icono" onClick={() => navigate('/retail')} title="Volver"><FaArrowLeft /></button>
            <div className="rt-cabecera-info">
              <div className="cc-pills">
                <span className="cc-pill">AUDITORÍA RETAIL</span>
                {!online && <span className="cc-pill warn">SIN INTERNET · SOLO LECTURA</span>}
              </div>
              <h1>Maestra de SKU</h1>
              <p>{(filas || []).length} SKU registrados. Cada cambio guarda quién y cuándo lo actualizó.</p>
            </div>
          </div>
        </div>

        {aviso && <div className={`cc-aviso ${aviso.tipo}`} onClick={() => setAviso(null)}>{aviso.texto}</div>}

        <div className="cc-card">
          <div className="cc-buscador">
            <FaSearch color="#64748b" />
            <input value={buscar} onChange={(e) => { setBuscar(e.target.value); setPagina(1); }} placeholder="Buscar por SKU, EAN, Inner o descripción…" />
            <button type="button" className="cc-btn borde-gris" onClick={() => exportarMaestra(lista)}><FaFileExcel /> Excel</button>
            <button type="button" className="cc-btn secundario" onClick={agregar} disabled={!online}><FaPlus /> Agregar</button>
            <button type="button" className="cc-btn verde" onClick={guardar} disabled={!pendientes || !online}><FaSave /> Guardar ({pendientes})</button>
          </div>
        </div>

        <div className="cc-card cc-tabla-card">
          <div className="cc-tabla-wrap">
            <table className="cc-tabla">
              <thead>
                <tr>{CAMPOS_MAESTRA.map((k) => <th key={k}>{TITULOS[k]}</th>)}<th>Actualizado por</th><th></th></tr>
              </thead>
              <tbody>
                {!lista.length && <tr><td colSpan={12} className="vacio">Sin resultados.</td></tr>}
                {lista.slice((pagina - 1) * POR_PAGINA, pagina * POR_PAGINA).map((f) => (
                  <tr key={clave(f)}>
                    {CAMPOS_MAESTRA.map((k) => (
                      <td key={k}>
                        <input
                          className={`rt-input-tabla ${cambios[clave(f)]?.[k] !== undefined ? 'mod' : ''}`}
                          value={valor(f, k)}
                          onChange={(e) => editar(f, k, e.target.value)}
                          disabled={!online}
                          style={k === 'descripcion' ? { minWidth: 240 } : undefined}
                        />
                      </td>
                    ))}
                    <td className="cc-gris" style={{ fontSize: 11, whiteSpace: 'nowrap' }}>
                      {f.usuario_actualiza ? `${f.usuario_actualiza} · ${formatearFechaHora(f.fecha_actualiza)}` : ''}
                    </td>
                    <td><button type="button" className="cc-btn-icono rojo" onClick={() => quitar(f)} disabled={!online} title="Eliminar"><FaTrashAlt /></button></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {lista.length > POR_PAGINA && (
            <div className="cc-paginacion">
              <span className="cc-contador"><b>{lista.length}</b> filas</span>
              <div className="cc-pag-controles">
                <button type="button" className="cc-btn cc-btn-pag" disabled={pagina <= 1} onClick={() => setPagina((p) => p - 1)}><FaChevronLeft /></button>
                <span className="cc-pag-indicador">{pagina} / {paginas}</span>
                <button type="button" className="cc-btn cc-btn-pag" disabled={pagina >= paginas} onClick={() => setPagina((p) => p + 1)}><FaChevronRight /></button>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
