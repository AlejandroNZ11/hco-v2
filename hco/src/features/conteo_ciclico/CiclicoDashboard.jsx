import { useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  FaArrowLeft, FaSyncAlt, FaFileExport, FaBoxes, FaCheckCircle, FaArrowDown, FaArrowUp, FaChartPie, FaChartBar, FaListUl,
  FaChevronLeft, FaChevronRight, FaTrophy, FaBullseye, FaBalanceScale, FaMinusCircle, FaQuestionCircle,
} from 'react-icons/fa';
import { obtenerUsuarioCiclico } from '../../services/ciclicoService';
import { diaLocal, diaCorto, conciliarAs400 } from '../../services/conciliacionService';
import { useNetwork } from '../../hooks/useNetwork';
import IndicadorEnVivo from '../../components/IndicadorEnVivo';
import { useConciliacionEnVivo, usePreciosMaestro, horaCorta } from './useConciliacionEnVivo';
import './ciclico.css';

// Filas por página de la tabla "Detalle por SKU" (0 = todas). Se recuerda en este equipo.
const OPCIONES_POR_PAGINA = [50, 100, 200, 300, 0];
const CLAVE_POR_PAGINA = 'ciclico_dashboard_por_pagina';
const leerPorPagina = () => {
  const guardado = localStorage.getItem(CLAVE_POR_PAGINA);
  const n = Number(guardado);
  return guardado !== null && OPCIONES_POR_PAGINA.includes(n) ? n : 50;
};

// Estados del dashboard: conforme verde · faltante rojo · sobrante amarillo · no contado plomo ·
// no en AS400 violeta (siempre con ícono + texto)
const EST = {
  ok: { texto: 'Conforme', plural: 'SKU conciliados', color: '#16a34a', tinta: '#15803d', fondo: '#dcfce7', Icono: FaCheckCircle },
  fal: { texto: 'Faltante', plural: 'SKU faltantes', color: '#dc2626', tinta: '#b91c1c', fondo: '#fee2e2', Icono: FaArrowDown },
  sob: { texto: 'Sobrante', plural: 'SKU sobrantes', color: '#eab308', tinta: '#a16207', fondo: '#fef9c3', Icono: FaArrowUp },
  noc: { texto: 'No contado', plural: 'SKU no contados WMS', color: '#94a3b8', tinta: '#475569', fondo: '#e2e8f0', Icono: FaMinusCircle },
  nas: { texto: 'No en AS400', plural: 'SKU no en AS400', color: '#8b5cf6', tinta: '#6d28d9', fondo: '#ede9fe', Icono: FaQuestionCircle },
};
const ORDEN = ['ok', 'fal', 'sob', 'noc', 'nas'];

const soles = (v) => (v === null || v === undefined ? '—' : `S/ ${Number(v).toLocaleString('es-PE', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`);
const numero = (v) => (v === null || v === undefined ? '' : Number(v).toLocaleString('es-PE', { maximumFractionDigits: 3 }));
const pct = (p, t) => (t ? (p * 100) / t : 0);
const pctTxt = (p, t) => `${pct(p, t).toLocaleString('es-PE', { maximumFractionDigits: 2 })}%`;

/**
 * Valor de la diferencia separado en faltante / sobrante / no en AS400 (siempre positivo).
 * Los "No en AS400" se valorizan con el precio del maestro: conteo HCO × precio unitario.
 */
function valorizar(f) {
  const vFal = f.estado === 'fal' && f.difValor !== null ? Math.abs(f.difValor) : 0;
  const vSob = f.estado === 'sob' && f.difValor !== null ? f.difValor : 0;
  const vNas = f.estado === 'nas' && f.difValor !== null ? Math.abs(f.difValor) : 0;
  return { ...f, vFal, vSob, vNas, impacto: vFal + vSob + vNas, sinValor: f.valorUnit === null };
}

function EstadoChip({ estado }) {
  const e = EST[estado];
  return (
    <span className="cc-estado" style={{ color: e.tinta, background: e.fondo }}>
      <e.Icono size={10} /> {e.texto}
    </span>
  );
}

/** Tooltip que sigue al mouse dentro de un contenedor con position: relative. */
function useTooltip() {
  const [tip, setTip] = useState(null);
  const mover = (ev, contenido) => {
    const caja = ev.currentTarget.closest('.cd-grafico').getBoundingClientRect();
    setTip({ x: ev.clientX - caja.left, y: ev.clientY - caja.top, contenido });
  };
  const nodo = tip && (
    <div className="cd-tip" style={{ left: tip.x, top: tip.y }}>{tip.contenido}</div>
  );
  return { mover, salir: () => setTip(null), nodo };
}

function Donut({ conteos, total, filtro, onElegir }) {
  const { mover, salir, nodo } = useTooltip();
  const R = 70;
  const C = 2 * Math.PI * R;
  const GAP = 2;
  const activos = ORDEN.filter((k) => conteos[k] > 0);
  // Inicio de cada segmento (suma de los anteriores)
  const largos = activos.map((k) => (conteos[k] / total) * C);
  const inicios = largos.map((_, i) => largos.slice(0, i).reduce((a, b) => a + b, 0));
  return (
    <div className="cd-grafico cd-donut-wrap">
      <svg viewBox="0 0 200 200" className="cd-donut" role="img" aria-label={`Distribución de ${total} SKU por estado`}>
        <circle cx="100" cy="100" r={R} fill="none" stroke="#e2e8f0" strokeWidth="26" />
        {activos.map((k, i) => {
          const largo = largos[i];
          const trazo = activos.length > 1 ? Math.max(largo - GAP, 0.5) : largo;
          const seg = (
            <circle
              key={k}
              cx="100"
              cy="100"
              r={R}
              fill="none"
              stroke={EST[k].color}
              strokeWidth={filtro === k ? 32 : 26}
              strokeDasharray={`${trazo} ${C - trazo}`}
              strokeDashoffset={-inicios[i]}
              transform="rotate(-90 100 100)"
              style={{ cursor: 'pointer', opacity: filtro !== 'all' && filtro !== k ? 0.35 : 1, transition: 'stroke-width .15s, opacity .15s' }}
              onMouseMove={(ev) => mover(ev, <><b>{EST[k].texto}</b><br />{conteos[k]} SKU · {pctTxt(conteos[k], total)}</>)}
              onMouseLeave={salir}
              onClick={() => onElegir(filtro === k ? 'all' : k)}
            />
          );
          return seg;
        })}
        <text x="100" y="98" textAnchor="middle" className="cd-donut-num">{total}</text>
        <text x="100" y="120" textAnchor="middle" className="cd-donut-sub">SKU</text>
      </svg>
      <ul className="cd-leyenda">
        {ORDEN.map((k) => (
          <li key={k} className={filtro === k ? 'activo' : ''} onClick={() => onElegir(filtro === k ? 'all' : k)}>
            <span className="cd-punto" style={{ background: EST[k].color }} />
            <b>{EST[k].texto}</b>
            <span className="cd-leyenda-val">{conteos[k]} <small>({pctTxt(conteos[k], total)})</small></span>
          </li>
        ))}
      </ul>
      {nodo}
    </div>
  );
}

/** Barras horizontales en una sola escala. items: [{ clave, etiqueta, valor, color, detalle }] */
function Barras({ items, onElegir }) {
  const { mover, salir, nodo } = useTooltip();
  const max = Math.max(...items.map((i) => i.valor), 0);
  return (
    <div className="cd-grafico cd-barras">
      {items.map((i) => (
        <div
          key={i.clave}
          className={`cd-barra-fila ${onElegir ? 'clic' : ''}`}
          onMouseMove={(ev) => mover(ev, <><b>{i.etiqueta}</b><br />{soles(i.valor)}{i.detalle ? <><br />{i.detalle}</> : null}</>)}
          onMouseLeave={salir}
          onClick={onElegir ? () => onElegir(i.clave) : undefined}
        >
          <span className="cd-barra-etq" title={i.etiqueta}>{i.etiqueta}</span>
          <span className="cd-barra-pista">
            <span className="cd-barra" style={{ width: `${max ? Math.max((i.valor / max) * 100, i.valor ? 1 : 0) : 0}%`, background: i.color }} />
          </span>
          <span className="cd-barra-val">{soles(i.valor)}</span>
        </div>
      ))}
      {nodo}
    </div>
  );
}

const FUENTE = { AS400: 'AS400', MAESTRO: 'Maestro SKU' };

async function exportarDashboard(filas, ini, fin) {
  const XLSX = await import('xlsx');
  const hoja = XLSX.utils.aoa_to_sheet([
    ['N°', 'Fecha descarga', 'SKU', 'Descripción', 'UM', 'Valor unitario', 'Fuente precio', 'Sistema AS400', 'Conteo HCO', 'Dif.', 'Valor inventario', 'Valor faltante', 'Valor sobrante', 'Valor no en AS400', 'Estado'],
    ...filas.map((f, i) => [
      i + 1, diaCorto(f.dia), f.sku_code, f.sku_desc, f.sku_um, f.valorUnit, FUENTE[f.fuentePrecio] || 'Sin precio', f.enAs400 ? f.stock : null, f.conteo, f.dif, f.valorInv,
      f.vFal || null, f.vSob || null, f.vNas || null, EST[f.estado].texto,
    ]),
  ]);
  hoja['!cols'] = [6, 13, 14, 40, 7, 13, 13, 13, 12, 9, 15, 14, 14, 16, 11].map((wch) => ({ wch }));
  const libro = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(libro, hoja, 'Dashboard valorizado');
  XLSX.writeFile(libro, `Dashboard_Valorizado_${ini}_${fin}.xlsx`);
}

function Contenido() {
  const navigate = useNavigate();
  const online = useNetwork();
  const [usuario] = useState(obtenerUsuarioCiclico);
  const hoy = diaLocal(new Date());
  const [rango, setRango] = useState({ ini: hoy, fin: hoy });
  const [sku, setSku] = useState('');
  const [estado, setEstado] = useState('all');
  const [pagina, setPagina] = useState(1);
  const [porPagina, setPorPagina] = useState(leerPorPagina);
  const [aviso, setAviso] = useState(null);
  const { lineas, stock, cargando, actualizado, recientes, estadoRt, cargar } = useConciliacionEnVivo(rango, { enabled: usuario.esAdmin, onAviso: setAviso });
  // Respaldo del valor unitario: precio del maestro, al día por eventos en vivo
  const { precios } = usePreciosMaestro({ enabled: usuario.esAdmin, onAviso: setAviso });
  useEffect(() => {
    localStorage.setItem(CLAVE_POR_PAGINA, String(porPagina));
  }, [porPagina]);

  // Todos los SKU de los días con carga AS400: conciliados, no contados (solo AS400) y no en AS400 (solo HCO)
  const todas = useMemo(() => (lineas && stock ? conciliarAs400(lineas, stock, precios) : []), [lineas, stock, precios]);
  const base = useMemo(() => {
    const q = sku.trim().toLowerCase();
    return todas
      .filter((f) => !q || `${f.sku_code} ${f.sku_desc || ''}`.toLowerCase().includes(q))
      .map(valorizar);
  }, [todas, sku]);

  const resumen = useMemo(() => {
    const r = { total: base.length, ok: 0, fal: 0, sob: 0, noc: 0, nas: 0, nasContados: 0, parciales: 0, vInv: 0, vOk: 0, vFal: 0, vSob: 0, vNoc: 0, vNas: 0, sinValor: 0, deMaestro: 0, valorCero: 0, valorCeroCodigos: [] };
    base.forEach((f) => {
      r[f.estado]++;
      r.vInv += f.valorInv || 0;
      if (f.estado === 'ok') r.vOk += f.valorInv || 0;
      if (f.estado === 'noc') r.vNoc += f.valorInv || 0;
      if (f.estado === 'nas' && f.conteo !== null) r.nasContados++;
      if (f.estado !== 'noc' && f.conteo !== null && f.sinContar > 0) r.parciales++;
      r.vFal += f.vFal;
      r.vSob += f.vSob;
      r.vNas += f.vNas;
      if (f.sinValor) r.sinValor++;
      if (f.fuentePrecio === 'MAESTRO') r.deMaestro++;
      if (f.valorCero) {
        r.valorCero++;
        if (r.valorCeroCodigos.length < 15) r.valorCeroCodigos.push(f.sku_code);
      }
    });
    // ERI: SKU conformes ÷ SKU contados (conformes + faltantes + sobrantes + contados que no están en
    // el AS400). Los no contados no entran: aún no hay con qué comparar.
    r.contados = r.ok + r.fal + r.sob + r.nasContados;
    r.eri = r.contados ? (r.ok * 100) / r.contados : null;
    return r;
  }, [base]);

  // ERU: ubicaciones conformes ÷ ubicaciones contadas, del WMS (fichas registradas en el rango).
  // Una ubicación (día + ubicación) cuenta cuando TODAS sus líneas tienen conteo, y es conforme
  // si ninguna tiene diferencia. Las que aún se están contando no entran hasta completarse.
  const ubicaciones = useMemo(() => {
    const q = sku.trim().toLowerCase();
    const m = new Map();
    (lineas || []).forEach((l) => {
      if (q && !`${l.sku_code} ${l.sku_desc || ''}`.toLowerCase().includes(q)) return;
      const k = `${l.dia}|${l.ubic_code}`;
      const u = m.get(k) || { lineas: 0, sinContar: 0, conDif: 0 };
      u.lineas++;
      if (l.conteo === null) u.sinContar++;
      else if (l.dif !== 0) u.conDif++;
      m.set(k, u);
    });
    const r = { total: m.size, contadas: 0, conformes: 0, enConteo: 0 };
    m.forEach((u) => {
      if (u.sinContar) {
        r.enConteo++;
        return;
      }
      r.contadas++;
      if (!u.conDif) r.conformes++;
    });
    r.eru = r.contadas ? (r.conformes * 100) / r.contadas : null;
    return r;
  }, [lineas, sku]);

  // ERI HCO vs WMS: SKU conformes ÷ total de SKU (los del WMS + los nuevos que solo están en
  // líneas N), de las fichas registradas en el rango. Por día + SKU se suma lo del sistema WMS y lo
  // contado en HCO en todas sus ubicaciones; es conforme si los totales coinciden. Un SKU con líneas
  // aún sin contar todavía no es conforme. Los SKU solo N tienen sistema 0: con cantidad, no son conformes.
  const eriWms = useMemo(() => {
    const q = sku.trim().toLowerCase();
    const m = new Map();
    (lineas || []).forEach((l) => {
      if (q && !`${l.sku_code} ${l.sku_desc || ''}`.toLowerCase().includes(q)) return;
      const k = `${l.dia}|${String(l.sku_code).toUpperCase()}`;
      const s = m.get(k) || { sistema: 0, conteo: 0, sinContar: 0, enWms: false, conN: false };
      s.sistema += l.sistema ?? 0;
      if (l.conteo === null) s.sinContar++;
      else s.conteo += l.conteo;
      if (l.line_status === 'N') s.conN = true;
      else s.enWms = true;
      m.set(k, s);
    });
    const r = { total: 0, conformes: 0, conDif: 0, enConteo: 0, soloN: 0, conN: 0 };
    m.forEach((s) => {
      r.total++;
      if (!s.enWms) r.soloN++;
      else if (s.conN) r.conN++;
      if (s.sinContar) r.enConteo++;
      else if (Math.abs(s.conteo - s.sistema) < 1e-9) r.conformes++;
      else r.conDif++;
    });
    r.eri = r.total ? (r.conformes * 100) / r.total : null;
    return r;
  }, [lineas, sku]);

  const filtradas = useMemo(
    () => (estado === 'all' ? base : base.filter((f) => f.estado === estado)).slice().sort((a, b) => b.impacto - a.impacto || a.sku_code.localeCompare(b.sku_code)),
    [base, estado],
  );
  const top = useMemo(() => filtradas.filter((f) => f.impacto > 0).slice(0, 5), [filtradas]);
  const totales = useMemo(
    () => filtradas.reduce((t, f) => ({ vInv: t.vInv + (f.valorInv || 0), vFal: t.vFal + f.vFal, vSob: t.vSob + f.vSob + f.vNas }), { vInv: 0, vFal: 0, vSob: 0 }),
    [filtradas],
  );
  const tam = porPagina || Math.max(filtradas.length, 1);
  const totalPaginas = Math.max(1, Math.ceil(filtradas.length / tam));
  const pag = Math.min(pagina, totalPaginas);
  const visibles = filtradas.slice((pag - 1) * tam, pag * tam);
  const varios = rango.ini !== rango.fin;

  const elegirEstado = (k) => {
    setEstado(k);
    setPagina(1);
  };

  if (!usuario.esAdmin) {
    return (
      <div className="cc-page">
        <div className="cc-aviso error">Solo un administrador o supervisor puede ver el dashboard valorizado.</div>
        <button type="button" className="cc-btn secundario" onClick={() => navigate('/ciclico')}><FaArrowLeft /> Volver</button>
      </div>
    );
  }

  const tarjetas = [
    // Total y % solo de lo contado (conforme + faltante + sobrante + no en AS400 contado); los no contados van aparte
    // (SKU contados y no contados: % sobre el total de SKU, avance del conteo)
    { k: 'all', titulo: <>SKU contados <small>de {resumen.total}</small></>, valor: resumen.contados, pct: pct(resumen.contados, resumen.total), sub: soles(resumen.vInv), detalle: 'valor inventario', clase: 'total', Icono: FaBoxes },
    ...ORDEN.map((k) => ({
      k,
      titulo: EST[k].plural,
      valor: resumen[k],
      pct: k === 'noc' ? pct(resumen.noc, resumen.total) : pct(k === 'nas' ? resumen.nasContados : resumen[k], resumen.contados),
      sub: soles({ ok: resumen.vOk, fal: resumen.vFal, sob: resumen.vSob, noc: resumen.vNoc, nas: resumen.vNas }[k]),
      detalle: { ok: 'valor conciliado', fal: 'valor faltante', sob: 'valor sobrante', noc: 'valor sin contar', nas: 'contado × precio maestro' }[k],
      clase: k,
      Icono: EST[k].Icono,
    })),
  ];

  return (
    <div className="cc-page">
      <section className="cc-card cc-hero">
        <div className="cc-pills">
          <span className="cc-pill">CONTEO CÍCLICO</span>
          {online ? <IndicadorEnVivo estado={estadoRt} /> : <span className="cc-pill warn">Sin internet</span>}
          {actualizado && <span className="cc-pill">Actualizado {horaCorta(actualizado)}</span>}
          {cargando && <span className="cc-pill warn">Consultando…</span>}
        </div>
        <h1>Dashboard valorizado</h1>
        <p>
          Conciliación AS400 contra el conteo HCO, en soles. Valor unitario del AS400 (valorizado por uno); si el AS400 no lo trae, el precio
          unitario del Maestro SKU. Se actualiza en vivo mientras se cuenta y cuando cambia un precio.
        </p>
      </section>

      <section className="cc-card">
        <div className="cc-filtros cd-filtros">
          <div className="cc-campo">
            <label>SKU</label>
            <input type="text" placeholder="Código o descripción…" value={sku} onChange={(e) => { setSku(e.target.value); setPagina(1); }} />
          </div>
          <div className="cc-campo">
            <label>Desde (fecha de descarga)</label>
            <input type="date" value={rango.ini} max={rango.fin || undefined} onChange={(e) => { setRango((r) => ({ ...r, ini: e.target.value })); setPagina(1); }} />
          </div>
          <div className="cc-campo">
            <label>Hasta</label>
            <input type="date" value={rango.fin} min={rango.ini || undefined} onChange={(e) => { setRango((r) => ({ ...r, fin: e.target.value })); setPagina(1); }} />
          </div>
          <div className="cc-campo">
            <label>Estado</label>
            <select value={estado} onChange={(e) => elegirEstado(e.target.value)}>
              <option value="all">Todos</option>
              {ORDEN.map((k) => <option key={k} value={k}>{EST[k].texto}</option>)}
            </select>
          </div>
        </div>
        <div className="cc-acciones">
          <button type="button" className="cc-btn secundario" onClick={() => navigate('/ciclico')}><FaArrowLeft /> Volver</button>
          <button type="button" className="cc-btn borde-gris" onClick={() => cargar()} disabled={!online || cargando}><FaSyncAlt /> Actualizar</button>
          <button type="button" className="cc-btn primario" onClick={() => exportarDashboard(filtradas, rango.ini, rango.fin)} disabled={!filtradas.length}>
            <FaFileExport /> Exportar ({filtradas.length})
          </button>
          <button type="button" className="cc-btn borde-gris" onClick={() => navigate('/ciclico/conciliacion')}>Ir a conciliación</button>
        </div>
      </section>

      {aviso && <div className={`cc-aviso ${aviso.tipo}`}>{aviso.texto}</div>}
      {stock !== null && !stock.length && (
        <div className="cc-aviso warn">No hay stock AS400 cargado en este rango. Súbalo en <b>Conciliación → AS400</b> para ver el valorizado.</div>
      )}
      {resumen.sinValor > 0 && (
        <div className="cc-aviso warn cd-aviso-precio">
          <span>
            <b>{resumen.sinValor} SKU sin precio</b> (ni en el AS400 ni en el Maestro SKU): se cuentan, pero suman S/ 0.
            {' '}En el maestro, filtre <i>Sin precio unitario</i> y cárguelos.
          </span>
          <button type="button" className="cc-btn borde-gris" onClick={() => navigate('/ciclico/maestro')}>Ir al Maestro SKU</button>
        </div>
      )}
      {resumen.valorCero > 0 && (
        <div
          className="cc-aviso warn cd-aviso-precio"
          title={`SKU con valor en 0: ${resumen.valorCeroCodigos.join(', ')}${resumen.valorCero > resumen.valorCeroCodigos.length ? '…' : ''}`}
        >
          <span>
            <b>{resumen.valorCero} SKU con valor en 0</b>: tienen precio unitario 0 (AS400 o Maestro SKU), así que su diferencia suma S/ 0.
            {' '}Se marcan con <span className="cd-valor-cero">0</span> en la tabla.
          </span>
          <button type="button" className="cc-btn borde-gris" onClick={() => navigate('/ciclico/maestro')}>Revisar en Maestro SKU</button>
        </div>
      )}
      {resumen.deMaestro > 0 && (
        <div className="cc-aviso info">{resumen.deMaestro} SKU se valorizan con el precio del <b>Maestro SKU</b> porque el AS400 no trae valor (marcados con <b>M</b>).</div>
      )}

      <section className="cd-tarjetas">
        {tarjetas.map((t) => (
          <button key={t.k} type="button" className={`cd-tarjeta ${t.clase} ${estado === t.k ? 'activa' : ''}`} onClick={() => elegirEstado(estado === t.k && t.k !== 'all' ? 'all' : t.k)}>
            <t.Icono className="cd-tarjeta-icono" aria-hidden="true" />
            <span className="cd-tarjeta-cuerpo">
              <span className="cd-tarjeta-num">{t.valor}</span>
              <span className="cd-tarjeta-titulo">{t.titulo}</span>
              {t.pct !== undefined && (
                <span className="cd-tarjeta-avance">
                  <span className="cd-tarjeta-barra"><span style={{ width: `${Math.min(t.pct, 100)}%` }} /></span>
                  <span className="cd-tarjeta-pct">{t.pct.toLocaleString('es-PE', { maximumFractionDigits: 2 })}%</span>
                </span>
              )}
            </span>
            <span className="cd-tarjeta-pie" title={`${t.sub} ${t.detalle}`}>
              <b>{t.sub}</b> {t.detalle}
            </span>
          </button>
        ))}
        {[
          {
            k: 'eri',
            titulo: 'ERI',
            nombre: 'SKU AS400',
            valor: resumen.eri,
            sub: `${resumen.ok} conformes / ${resumen.contados} SKU contados`,
            Icono: FaBullseye,
            ayuda: {
              formula: 'SKU conformes ÷ SKU contados',
              compara: 'Por SKU: stock AS400 (suma de bodegas) contra lo contado en HCO (suma de todas sus ubicaciones y líneas, con el último conteo de cada una).',
              entra: [
                'SKU conformes, faltantes y sobrantes contra el AS400.',
                'Líneas N: SÍ entran, se suman a lo contado de su SKU.',
                'SKU contados que no están en el AS400 (por ejemplo, solo en líneas N): entran como no conformes.',
              ],
              noEntra: ['SKU del AS400 que no se contaron (No contado).'],
              numeros: [
                ['Conformes', resumen.ok],
                ['Faltantes', resumen.fal],
                ['Sobrantes', resumen.sob],
                ['Contados no en AS400', resumen.nasContados],
                ['= SKU contados', resumen.contados],
                ['No contados (fuera)', resumen.noc],
              ],
              nota: resumen.parciales
                ? `${resumen.parciales} SKU tienen líneas aún sin contar: se comparan con lo contado hasta ahora.`
                : '',
            },
          },
          {
            k: 'eri-wms',
            titulo: 'ERI',
            nombre: 'HCO vs WMS',
            valor: eriWms.eri,
            sub: `${eriWms.conformes} conformes / ${eriWms.total} SKU` + (eriWms.soloN ? ` (${eriWms.soloN} N)` : '') + (eriWms.enConteo ? ` · ${eriWms.enConteo} en conteo` : ''),
            Icono: FaBullseye,
            ayuda: {
              formula: 'SKU conformes ÷ total de SKU (WMS + nuevos N)',
              compara: 'Por SKU: sistema WMS contra lo contado en HCO, ambos sumados en todas sus ubicaciones. Conforme = los totales coinciden.',
              entra: [
                'Todos los SKU que vienen en el WMS, aunque aún no se cuenten.',
                'Líneas N de un SKU del WMS: se suman a lo contado de ese SKU (sistema 0).',
                'SKU nuevos que solo están en líneas N: entran con sistema 0, así que con cantidad son no conformes.',
              ],
              noEntra: ['Nada: entran todos los SKU de las fichas del rango.'],
              numeros: [
                ['Conformes', eriWms.conformes],
                ['Con diferencia', eriWms.conDif],
                ['En conteo (aún no conformes)', eriWms.enConteo],
                ['= Total SKU', eriWms.total],
                ['  de ellos, SKU del WMS', eriWms.total - eriWms.soloN],
                ['  de ellos, SKU nuevos solo N', eriWms.soloN],
                ['SKU del WMS con líneas N sumadas', eriWms.conN],
              ],
              nota: 'Neto por SKU: si en una ubicación falta y en otra sobra lo mismo, se compensa.',
            },
          },
          {
            k: 'eru',
            titulo: 'ERU',
            nombre: 'Ubicaciones WMS',
            valor: ubicaciones.eru,
            sub: `${ubicaciones.conformes} conformes / ${ubicaciones.contadas} ubic.` + (ubicaciones.enConteo ? ` · ${ubicaciones.enConteo} en conteo` : ''),
            Icono: FaBalanceScale,
            ayuda: {
              formula: 'Ubicaciones conformes ÷ ubicaciones contadas',
              compara: 'Por ubicación: cada línea, sistema WMS contra lo contado en HCO. Conforme = ninguna línea de la ubicación tiene diferencia.',
              entra: [
                'Ubicaciones con todas sus líneas contadas.',
                'Líneas N: SÍ entran; como su sistema es 0, dejan la ubicación con diferencia.',
              ],
              noEntra: ['Ubicaciones con líneas aún sin contar.'],
              numeros: [
                ['Conformes', ubicaciones.conformes],
                ['Con diferencia', ubicaciones.contadas - ubicaciones.conformes],
                ['= Ubicaciones contadas', ubicaciones.contadas],
                ['En conteo (fuera)', ubicaciones.enConteo],
              ],
              nota: '',
            },
          },
        ].map((t) => (
          <div key={t.k} className={`cd-tarjeta indicador ${t.k}`} tabIndex={0} aria-describedby={`cd-ayuda-${t.k}`}>
            <t.Icono className="cd-tarjeta-icono" aria-hidden="true" />
            <span className="cd-tarjeta-cuerpo">
              <span className="cd-tarjeta-num">{t.valor === null ? '—' : `${t.valor.toLocaleString('es-PE', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}%`}</span>
              <span className="cd-tarjeta-titulo">{t.titulo} <small>· {t.nombre}</small> <FaQuestionCircle className="cd-ayuda-icono" aria-hidden="true" /></span>
              <span className="cd-tarjeta-avance">
                <span className="cd-tarjeta-barra"><span style={{ width: `${Math.min(t.valor ?? 0, 100)}%` }} /></span>
              </span>
            </span>
            <span className="cd-tarjeta-pie">{t.sub}</span>
            <div className="cd-ayuda" role="tooltip" id={`cd-ayuda-${t.k}`}>
              <b className="cd-ayuda-titulo">{t.titulo} · {t.nombre}</b>
              <div className="cd-ayuda-formula">{t.ayuda.formula}</div>
              <p>{t.ayuda.compara}</p>
              <div className="cd-ayuda-lista si">
                <b>Entra</b>
                <ul>{t.ayuda.entra.map((x) => <li key={x}>{x}</li>)}</ul>
              </div>
              <div className="cd-ayuda-lista no">
                <b>No entra</b>
                <ul>{t.ayuda.noEntra.map((x) => <li key={x}>{x}</li>)}</ul>
              </div>
              <table className="cd-ayuda-numeros">
                <tbody>
                  {t.ayuda.numeros.map(([etq, n]) => (
                    <tr key={etq} className={etq.startsWith('=') ? 'total' : etq.includes('(fuera)') ? 'fuera' : etq.startsWith('  ') ? 'sub' : ''}>
                      <td>{etq}</td>
                      <td>{Number(n || 0).toLocaleString('es-PE')}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
              {t.ayuda.nota && <p className="cd-ayuda-nota">{t.ayuda.nota}</p>}
            </div>
          </div>
        ))}
      </section>

      <div className="cd-fila">
        <section className="cc-card cd-panel">
          <h2><FaChartPie /> Distribución de estados</h2>
          {resumen.total ? (
            <Donut conteos={resumen} total={resumen.total} filtro={estado} onElegir={elegirEstado} />
          ) : (
            <p className="cc-gris">Sin SKU conciliados en este rango.</p>
          )}
        </section>
        <section className="cc-card cd-panel">
          <h2><FaChartBar /> Impacto valorizado</h2>
          <Barras
            onElegir={elegirEstado}
            items={[
              { clave: 'fal', etiqueta: 'Faltantes', valor: resumen.vFal, color: EST.fal.color, detalle: `${resumen.fal} SKU` },
              { clave: 'sob', etiqueta: 'Sobrantes', valor: resumen.vSob, color: EST.sob.color, detalle: `${resumen.sob} SKU` },
              { clave: 'ok', etiqueta: 'Conciliados', valor: resumen.vOk, color: EST.ok.color, detalle: `${resumen.ok} SKU · valor inventario` },
              { clave: 'noc', etiqueta: 'No contados', valor: resumen.vNoc, color: EST.noc.color, detalle: `${resumen.noc} SKU · valor inventario AS400` },
              { clave: 'nas', etiqueta: 'No en AS400', valor: resumen.vNas, color: EST.nas.color, detalle: `${resumen.nas} SKU · contado × precio maestro` },
            ]}
          />
          <div className="cd-neto">
            Diferencia neta (sobrante − faltante):{' '}
            <b style={{ color: resumen.vSob - resumen.vFal < 0 ? EST.fal.tinta : resumen.vSob - resumen.vFal > 0 ? EST.sob.tinta : EST.ok.tinta }}>
              {soles(resumen.vSob - resumen.vFal)}
            </b>
          </div>
        </section>
        <section className="cc-card cd-panel">
          <h2><FaTrophy /> Top 5 SKU por impacto</h2>
          {top.length ? (
            <Barras
              items={top.map((f) => ({
                clave: f.clave,
                etiqueta: f.sku_code,
                valor: f.impacto,
                color: EST[f.estado].color,
                detalle: `${f.sku_desc || ''} · ${EST[f.estado].texto} ${f.dif > 0 ? '+' : ''}${numero(f.dif)}`,
              }))}
            />
          ) : (
            <p className="cc-gris">Sin diferencias valorizadas.</p>
          )}
        </section>
      </div>

      <section className="cc-card cc-tabla-card">
        <h2 className="cd-h2"><FaListUl /> Detalle por SKU</h2>
        <div className="cc-paginacion">
          <span className="cc-contador">Mostrando <b>{visibles.length}</b> de <b>{filtradas.length}</b> SKU · ordenados por impacto</span>
          <label className="cd-por-pagina">
            Filas
            <select
              value={porPagina}
              onChange={(e) => {
                setPorPagina(Number(e.target.value));
                setPagina(1);
              }}
              aria-label="Filas por página"
            >
              {OPCIONES_POR_PAGINA.map((n) => <option key={n} value={n}>{n || 'Todas'}</option>)}
            </select>
          </label>
          {totalPaginas > 1 && (
            <span className="cc-pag-controles">
              <button type="button" className="cc-btn borde-gris cc-btn-pag" disabled={pag <= 1} onClick={() => setPagina(pag - 1)}><FaChevronLeft /></button>
              <span className="cc-pag-indicador">Página {pag} de {totalPaginas}</span>
              <button type="button" className="cc-btn borde-gris cc-btn-pag" disabled={pag >= totalPaginas} onClick={() => setPagina(pag + 1)}><FaChevronRight /></button>
            </span>
          )}
        </div>
        <div className="cc-tabla-wrap">
          <table className="cc-tabla">
            <thead>
              <tr>
                <th>N°</th>
                {varios && <th>F. descarga</th>}
                <th>SKU</th>
                <th>Descripción</th>
                <th>Valor unit. (S/)</th>
                <th>Sistema AS400</th>
                <th>Conteo HCO</th>
                <th>Dif.</th>
                <th>Valor inventario (S/)</th>
                <th>Valor faltante (S/)</th>
                <th>Valor sobrante (S/)</th>
                <th>Estado</th>
              </tr>
            </thead>
            <tbody>
              {!visibles.length && (
                <tr><td colSpan={varios ? 12 : 11} className="vacio">{lineas === null ? 'Consultando…' : 'No hay SKU con estos filtros.'}</td></tr>
              )}
              {visibles.map((f, i) => (
                <tr key={f.clave} className={`${f.estado === 'noc' || f.estado === 'nas' ? `fila-${f.estado}` : ''} ${recientes.has(f.clave) ? 'cc-flash' : ''}`}>
                  <td className="cc-correlativo">{(pag - 1) * tam + i + 1}</td>
                  {varios && <td>{diaCorto(f.dia)}</td>}
                  <td><b>{f.sku_code}</b></td>
                  <td className="izq">{f.sku_desc}</td>
                  <td className="der">
                    {f.valorUnit === null ? (
                      <span className="cc-falta" title="Sin precio en el AS400 ni en el Maestro SKU">Sin precio</span>
                    ) : f.valorCero ? (
                      <span
                        className="cd-valor-cero"
                        title={`SKU con valor en 0 (precio unitario 0 del ${f.fuentePrecio === 'MAESTRO' ? 'Maestro SKU' : 'AS400'}): su diferencia no suma soles`}
                      >
                        {f.fuentePrecio === 'MAESTRO' ? 'M · ' : ''}0.00
                      </span>
                    ) : (
                      <>
                        {f.fuentePrecio === 'MAESTRO' && <span className="cd-fuente-m" title="Precio unitario del Maestro SKU (el AS400 no trae valor)">M</span>}
                        {numero(f.valorUnit)}
                      </>
                    )}
                  </td>
                  <td className="der">{f.enAs400 ? numero(f.stock) : '—'}</td>
                  <td className="der">{numero(f.conteo)}</td>
                  <td className="der" style={{ fontWeight: 800, color: f.estado === 'nas' ? EST.nas.tinta : f.dif < 0 ? EST.fal.tinta : f.dif > 0 ? EST.sob.tinta : EST.ok.tinta }}>{f.dif > 0 ? '+' : ''}{numero(f.dif)}</td>
                  <td className="der">{f.valorInv === null ? '—' : soles(f.valorInv).replace('S/ ', '')}</td>
                  <td className="der" style={{ color: f.vFal ? EST.fal.tinta : undefined }}>{f.vFal ? soles(f.vFal).replace('S/ ', '') : '—'}</td>
                  <td
                    className="der"
                    style={{ color: f.vNas ? EST.nas.tinta : f.vSob ? EST.sob.tinta : undefined }}
                    title={f.vNas ? 'No está en el AS400: conteo HCO × precio del maestro' : undefined}
                  >
                    {f.vSob || f.vNas ? soles(f.vSob || f.vNas).replace('S/ ', '') : '—'}
                  </td>
                  <td><EstadoChip estado={f.estado} /></td>
                </tr>
              ))}
            </tbody>
            {visibles.length > 0 && (
              <tfoot>
                <tr>
                  <td colSpan={varios ? 8 : 7} className="izq"><b>Total ({filtradas.length} SKU)</b></td>
                  <td className="der"><b>{soles(totales.vInv).replace('S/ ', '')}</b></td>
                  <td className="der" style={{ color: EST.fal.tinta }}><b>{soles(totales.vFal).replace('S/ ', '')}</b></td>
                  <td className="der" style={{ color: EST.sob.tinta }}><b>{soles(totales.vSob).replace('S/ ', '')}</b></td>
                  <td />
                </tr>
              </tfoot>
            )}
          </table>
        </div>
      </section>
    </div>
  );
}

export default function CiclicoDashboard() {
  return (
    <div className="hco-scope hco-ciclico">
      <Contenido />
    </div>
  );
}
