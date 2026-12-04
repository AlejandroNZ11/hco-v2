import { useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { FaArrowLeft, FaFileDownload, FaFileExcel, FaCloudUploadAlt, FaDatabase } from 'react-icons/fa';
import {
  analizarExcelCiclico,
  asignarEstados,
  marcarDuplicadas,
  cargarFichas,
  cargarMaestroExcel,
  descargarPlantillaCiclico,
  normalizarClave,
  obtenerUsuarioCiclico,
} from '../../services/ciclicoService';
import { useNetwork } from '../../hooks/useNetwork';
import './ciclico.css';

const ESTADO_FILA = {
  LISTA: { texto: 'Lista', clase: 'fila-lista', color: '#15803d', fondo: '#dcfce7' },
  EXISTENTE: { texto: 'Existente', clase: 'fila-existente', color: '#b91c1c', fondo: '#fee2e2' },
  INVALIDA: { texto: 'Inválida', clase: 'fila-invalida', color: '#92400e', fondo: '#fef3c7' },
  DUPLICADA: { texto: 'Duplicada', clase: 'fila-duplicada', color: '#374151', fondo: '#e5e7eb' },
};
const MAX_VISIBLES = 500;

function Contenido() {
  const navigate = useNavigate();
  const online = useNetwork();
  const [usuario] = useState(obtenerUsuarioCiclico);
  const [filas, setFilas] = useState([]);
  const [archivo, setArchivo] = useState('');
  const [ocupado, setOcupado] = useState('');
  const [aviso, setAviso] = useState(null);
  const [filtro, setFiltro] = useState('TODAS');
  const inputRef = useRef(null);
  const maestroRef = useRef(null);

  const conteo = useMemo(() => {
    const c = { TODAS: filas.length, LISTA: 0, EXISTENTE: 0, INVALIDA: 0, DUPLICADA: 0 };
    filas.forEach((f) => c[f.status]++);
    c.fichas = new Set(filas.filter((f) => f.status === 'LISTA' || f.status === 'DUPLICADA').map((f) => normalizarClave(f.ficha))).size;
    c.seleccionadas = filas.filter((f) => f.seleccionada).length;
    return c;
  }, [filas]);

  const visibles = useMemo(() => (filtro === 'TODAS' ? filas : filas.filter((f) => f.status === filtro)), [filas, filtro]);

  const recalcular = (lista) => {
    marcarDuplicadas(lista);
    asignarEstados(lista);
    setFilas([...lista]);
  };

  const leer = async (e) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setOcupado('Leyendo y validando contra la base…');
    setAviso(null);
    try {
      const res = await analizarExcelCiclico(file);
      setFilas(res);
      setArchivo(file.name);
      setFiltro('TODAS');
      const c = (s) => res.filter((f) => f.status === s).length;
      setAviso({
        tipo: c('LISTA') ? 'ok' : 'warn',
        texto: `Previsualización lista: ${c('LISTA')} listas · ${c('EXISTENTE')} existentes · ${c('INVALIDA')} inválidas · ${c('DUPLICADA')} duplicadas.`,
      });
    } catch (err) {
      setFilas([]);
      setArchivo('');
      setAviso({ tipo: 'error', texto: err.message || 'No se pudo leer el archivo.' });
    } finally {
      setOcupado('');
    }
  };

  const quitar = (cond, etiqueta) => {
    const quedan = filas.filter((f) => !cond(f));
    const n = filas.length - quedan.length;
    if (!n) return;
    recalcular(quedan);
    setAviso({ tipo: 'info', texto: `Se quitaron ${n} fila(s) ${etiqueta}.` });
  };

  const seleccionar = (uid, valor) => setFilas((l) => l.map((f) => (f.uid === uid ? { ...f, seleccionada: valor } : f)));
  const seleccionarVisibles = (valor) => {
    const ids = new Set(visibles.slice(0, MAX_VISIBLES).map((f) => f.uid));
    setFilas((l) => l.map((f) => (ids.has(f.uid) ? { ...f, seleccionada: valor } : f)));
  };

  const subir = async () => {
    const aSubir = filas.filter((f) => f.status === 'LISTA' || f.status === 'DUPLICADA');
    if (!aSubir.length) return;
    let msg = `Se subirán ${aSubir.length} línea(s) en ${conteo.fichas} ficha(s).\nLas filas con el mismo nombre de ficha quedan en una sola ficha.`;
    if (conteo.DUPLICADA) msg += `\n\n⚠ Incluye ${conteo.DUPLICADA} fila(s) DUPLICADAS en el archivo. Si no deben subirse, cancele y quítelas.`;
    if (conteo.INVALIDA || conteo.EXISTENTE) msg += `\n\nLas inválidas (${conteo.INVALIDA}) y existentes (${conteo.EXISTENTE}) NO se subirán.`;
    if (!window.confirm(msg)) return;
    setOcupado('Subiendo fichas…');
    try {
      const r = await cargarFichas(aSubir);
      setFilas([]);
      setArchivo('');
      setAviso({
        tipo: 'ok',
        texto: `Carga completada: ${r.insertadas} línea(s) en ${r.fichas} ficha(s) nueva(s).` +
          (r.omitidas ? ` ${r.omitidas} omitida(s) porque ya existían.` : '') +
          (r.invalidas ? ` ${r.invalidas} rechazada(s) por datos inválidos.` : ''),
      });
    } catch (err) {
      setAviso({ tipo: 'error', texto: 'No se pudo subir: ' + (err.message || err) });
    } finally {
      setOcupado('');
    }
  };

  const subirMaestro = async (e) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setOcupado('Cargando maestro de SKU…');
    try {
      const r = await cargarMaestroExcel(file);
      setAviso({ tipo: 'ok', texto: `Maestro actualizado: ${r.procesados} SKU.` });
    } catch (err) {
      setAviso({ tipo: 'error', texto: err.message || 'No se pudo cargar el maestro.' });
    } finally {
      setOcupado('');
    }
  };

  const bloqueado = !!ocupado;
  const subibles = conteo.LISTA + conteo.DUPLICADA;

  return (
    <div className="cc-page">
      <section className="cc-card cc-hero">
        <div className="cc-pills">
          <span className="cc-pill">CONTEO CÍCLICO</span>
          {!online && <span className="cc-pill warn">Sin internet: la carga necesita conexión</span>}
          {ocupado && <span className="cc-pill warn">{ocupado}</span>}
        </div>
        <h1>Agregar fichas de conteo</h1>
        <p>
          Suba el Excel, revise la previsualización y corrija antes de cargar. Columnas obligatorias:{' '}
          <b>Ficha, Ubicación, SKU, Descripción, Lote, Fecha Vencimiento (DD/MM/AAAA o "-"), UM, Factor, Cantidad</b>.
        </p>
      </section>

      <section className="cc-card">
        <div className="cc-acciones">
          <button type="button" className="cc-btn secundario" onClick={() => navigate('/ciclico')}>
            <FaArrowLeft /> Volver
          </button>
          <button type="button" className="cc-btn borde-gris" onClick={descargarPlantillaCiclico}>
            <FaFileDownload /> Plantilla
          </button>
          <button type="button" className="cc-btn primario" onClick={() => inputRef.current?.click()} disabled={bloqueado || !online}>
            <FaFileExcel /> {archivo ? 'Leer otro archivo' : 'Leer y previsualizar'}
          </button>
          <input ref={inputRef} type="file" accept=".xlsx,.xls,.csv" hidden onChange={leer} />
          <button type="button" className="cc-btn borde-rojo" disabled={bloqueado || !conteo.EXISTENTE} onClick={() => quitar((f) => f.status === 'EXISTENTE', 'existentes')}>
            Quitar existentes
          </button>
          <button type="button" className="cc-btn borde-ambar" disabled={bloqueado || !conteo.INVALIDA} onClick={() => quitar((f) => f.status === 'INVALIDA', 'inválidas')}>
            Quitar inválidas
          </button>
          <button type="button" className="cc-btn borde-gris" disabled={bloqueado || !conteo.DUPLICADA} onClick={() => {
            // Deja la primera de cada grupo repetido y quita las demás
            const vistos = new Set();
            quitar((f) => {
              if (f.status !== 'DUPLICADA') return false;
              if (vistos.has(f.clave)) return true;
              vistos.add(f.clave);
              return false;
            }, 'duplicadas (se dejó una de cada grupo)');
          }}>
            Dejar 1 de cada duplicada
          </button>
          <button type="button" className="cc-btn borde-gris" disabled={bloqueado || !conteo.seleccionadas} onClick={() => quitar((f) => f.seleccionada, 'seleccionadas')}>
            Eliminar seleccionadas ({conteo.seleccionadas})
          </button>
          <button type="button" className="cc-btn verde" disabled={bloqueado || !online || !subibles} onClick={subir}>
            <FaCloudUploadAlt /> Subir {subibles ? `(${subibles})` : ''}
          </button>
          {usuario.esAdmin && (
            <>
              <button type="button" className="cc-btn borde-gris" onClick={() => maestroRef.current?.click()} disabled={bloqueado || !online} title="Excel con SKU, Descripción, UM, Factor">
                <FaDatabase /> Cargar maestro SKU
              </button>
              <input ref={maestroRef} type="file" accept=".xlsx,.xls,.csv" hidden onChange={subirMaestro} />
            </>
          )}
        </div>
      </section>

      {aviso && <div className={`cc-aviso ${aviso.tipo}`}>{aviso.texto}</div>}

      <section className="cc-card cc-kpis" style={{ marginBottom: 12 }}>
        {[
          ['TODAS', 'Total filas', '#0f4c81', '#e0ecf8'],
          ['LISTA', 'Listas', ESTADO_FILA.LISTA.color, ESTADO_FILA.LISTA.fondo],
          ['EXISTENTE', 'Existentes', ESTADO_FILA.EXISTENTE.color, ESTADO_FILA.EXISTENTE.fondo],
          ['INVALIDA', 'Inválidas', ESTADO_FILA.INVALIDA.color, ESTADO_FILA.INVALIDA.fondo],
          ['DUPLICADA', 'Duplicadas', ESTADO_FILA.DUPLICADA.color, ESTADO_FILA.DUPLICADA.fondo],
        ].map(([k, t, color, fondo]) => (
          <div key={k} className={`cc-kpi ${filtro === k ? 'activo' : ''}`} style={{ color, background: fondo }} onClick={() => setFiltro(k)} role="button" tabIndex={0}>
            <span>{t}</span>
            <strong>{conteo[k]}</strong>
          </div>
        ))}
        <div className="cc-kpi" style={{ color: '#1d4ed8', background: '#eff6ff', cursor: 'default' }}>
          <span>Fichas a crear</span>
          <strong>{conteo.fichas}</strong>
        </div>
      </section>

      <section className="cc-card">
        {visibles.length > MAX_VISIBLES && (
          <div className="cc-aviso info">Se muestran las primeras {MAX_VISIBLES} de {visibles.length} filas (todas se procesan al subir). Use los recuadros de arriba para filtrar.</div>
        )}
        <div className="cc-tabla-wrap">
          <table className="cc-tabla">
            <thead>
              <tr>
                <th>
                  <input type="checkbox" aria-label="Seleccionar visibles" onChange={(e) => seleccionarVisibles(e.target.checked)} disabled={!visibles.length} />
                </th>
                <th>Fila</th>
                <th>Estado</th>
                <th>Motivo</th>
                <th>Ficha</th>
                <th>Ubicación</th>
                <th>SKU</th>
                <th>Descripción</th>
                <th>Lote</th>
                <th>F. Venc.</th>
                <th>UM</th>
                <th>Factor</th>
                <th>Cantidad</th>
              </tr>
            </thead>
            <tbody>
              {!filas.length && (
                <tr>
                  <td colSpan={13} className="vacio">Aún no se ha cargado ningún archivo.</td>
                </tr>
              )}
              {visibles.slice(0, MAX_VISIBLES).map((f) => {
                const e = ESTADO_FILA[f.status];
                return (
                  <tr key={f.uid} className={e.clase}>
                    <td>
                      <input type="checkbox" checked={f.seleccionada} onChange={(ev) => seleccionar(f.uid, ev.target.checked)} />
                    </td>
                    <td>{f.filaExcel}</td>
                    <td>
                      <span className="cc-estado" style={{ color: e.color, background: e.fondo }}>{e.texto}</span>
                    </td>
                    <td className="izq" style={{ minWidth: 160, fontSize: 11 }}>{f.motivos.join(' · ')}</td>
                    <td>{f.ficha}</td>
                    <td>{f.ubicacion}</td>
                    <td>{f.codigo}</td>
                    <td className="izq">{f.descripcion}</td>
                    <td>{f.lote}</td>
                    <td>{f.fechaVencimiento}</td>
                    <td>{f.um}</td>
                    <td>{f.factor}</td>
                    <td>{f.cantidad}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}

export default function CiclicoCarga() {
  return (
    <div className="hco-scope hco-ciclico">
      <Contenido />
    </div>
  );
}
