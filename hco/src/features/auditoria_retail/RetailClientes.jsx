import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useLiveQuery } from 'dexie-react-hooks';
import { FaDatabase, FaSyncAlt, FaStore } from 'react-icons/fa';
import { localDb } from '../../services/localDb';
import { refrescarClientes, logoCliente, obtenerUsuarioRetail, esPredistribuido, asegurarAreaUsuario } from '../../services/retailService';
import { useNetwork } from '../../hooks/useNetwork';
import { escuchar, EVENTOS } from '../../services/eventBus';
import Loading from '../../layouts/Loading';
import '../conteo_ciclico/ciclico.css';
import './retail.css';

export default function RetailClientes() {
  const navigate = useNavigate();
  const online = useNetwork();
  const usuario = obtenerUsuarioRetail();
  const [actualizando, setActualizando] = useState(false);
  const [aviso, setAviso] = useState(null);
  const clientes = useLiveQuery(() => localDb.retail_clientes.toArray(), []);

  const refrescar = async () => {
    setActualizando(true);
    const r = await refrescarClientes();
    setActualizando(false);
    setAviso(r.ok ? null : { tipo: 'warn', texto: r.offline ? 'Sin internet: mostrando lo guardado en el equipo.' : 'No se pudo actualizar; mostrando lo guardado en el equipo.' });
  };

  useEffect(() => {
    refrescar();
    asegurarAreaUsuario().catch(() => {});
    return escuchar(EVENTOS.SYNC_COMPLETADO, refrescar);
  }, []);

  const lista = (clientes || []).slice().sort((a, b) => (a.orden ?? 0) - (b.orden ?? 0));

  return (
    <div className="hco-scope hco-ciclico hco-retail">
      <div className="cc-page">
        {clientes === undefined && <Loading texto="Cargando clientes..." />}

        <div className="cc-card cc-hero">
          <div className="cc-pills">
            <span className="cc-pill">LOGISTICS SUPPORT · INVENTARIO</span>
            {!online && <span className="cc-pill warn">SIN INTERNET</span>}
          </div>
          <div className="rt-cabecera">
            <div className="rt-cabecera-info">
              <h1>Auditoría Retail</h1>
              <p>Seleccione el cliente: cargue el QUERY, registre el conteo y procese el reporte.</p>
            </div>
            <div className="cc-acciones">
              {usuario.puedeMaestra && (
                <button type="button" className="cc-btn secundario" onClick={() => navigate('/retail/maestra')}>
                  <FaDatabase /> Maestra SKU
                </button>
              )}
              <button type="button" className="cc-btn borde-gris" onClick={refrescar} disabled={actualizando || !online}>
                <FaSyncAlt /> {actualizando ? 'Actualizando…' : 'Actualizar'}
              </button>
            </div>
          </div>
        </div>

        {aviso && <div className={`cc-aviso ${aviso.tipo}`}>{aviso.texto}</div>}

        {clientes && !lista.length && (
          <div className="cc-aviso info">
            <FaStore /> No hay clientes activos registrados{online ? '.' : ' en este equipo. Ábrelo una vez con internet.'}
          </div>
        )}

        <div className="rt-grid">
          {lista.map((c) => {
            const e = c.estado || {};
            return (
              <article key={c.id} className={`rt-cliente ${e.query_cargado ? 'con-query' : ''}`} onClick={() => navigate(`/retail/${encodeURIComponent(c.codigo)}`)}>
                <div className="rt-badges">
                  {e.query_cargado && <span className="cc-pill ok">QUERY</span>}
                  {Number(e.conteos_guardados) > 0 && <span className="cc-pill">{e.conteos_guardados} AUD.</span>}
                  {esPredistribuido(c) && <span className="cc-pill warn">PREDIST.</span>}
                </div>
                <img
                  src={logoCliente(c.logo_url)}
                  alt={c.nombre}
                  loading="lazy"
                  onError={(ev) => {
                    ev.currentTarget.src = '/img/logo.png';
                  }}
                />
                <b>{c.nombre}</b>
                <small>Ingresar →</small>
              </article>
            );
          })}
        </div>
      </div>
    </div>
  );
}
