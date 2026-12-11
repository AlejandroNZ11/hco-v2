import { useState } from 'react';
import { FaTimes } from 'react-icons/fa';
import { codProf, codRack, separarCodigo } from './almacenModelo';
import { colorSku, diasHasta, fechaUniforme } from './stockCsv';

// Ficha oscura sobre el mapa con el detalle de una ubicación con stock (clic en la caja).
// Si la ubicación tiene varios SKU / lotes, se elige con las pestañas.
// Se monta con key={codigo}: al cambiar de ubicación vuelve a la primera pestaña.

const num = (n) => (n == null ? '—' : Number(n).toLocaleString('es-PE', { maximumFractionDigits: 4 }));

const textoDias = (iso, futuro) => {
  const d = diasHasta(iso);
  if (d == null) return '';
  if (d === 0) return 'hoy';
  return futuro ? (d > 0 ? `en ${d} días` : `hace ${-d} días`) : `hace ${-d} días`;
};

export default function FichaStock({ codigo, lineas, cfg, onCerrar }) {
  const [i, setI] = useState(0);
  if (!codigo || !lineas?.length) return null;
  const s = lineas[Math.min(i, lineas.length - 1)];
  const sp = separarCodigo(codigo, cfg);
  const sub = sp.rackbay
    ? `Rackbay R${codRack(sp.rack)} · posición ${String(sp.rackbay.pos).padStart(2, '0')} · nivel ${sp.rackbay.nivel}`
    : `Rack ${codRack(sp.rack)} · Profundidad ${codProf(sp.prof)} · Nivel ${sp.nivel}`;
  const dExp = diasHasta(s.expiry_date);
  const estadoExp = dExp == null ? '' : dExp < 0 ? 'vencido' : dExp <= 30 ? 'pronto' : dExp <= 90 ? 'medio' : 'ok';
  const total = lineas.reduce((a, x) => a + x.qty_on_hand, 0);

  const filas = [
    ['SKU', s.sku],
    ['Descripción', s.descripcion || '—'],
    ['Batch', s.batch || '—'],
    ['Cantidad', `${num(s.qty_on_hand)} ${s.um || ''}`],
    ['UM', s.um || (s.en_maestro ? '—' : 'Sin maestro')],
    ['Factor (sku_fac)', num(s.sku_fac)],
    ['Expiry Date', s.expiry_date ? `${fechaUniforme(s.expiry_date)} (${textoDias(s.expiry_date, true)})` : 'Sin vencimiento', estadoExp],
    ['Last Move Date', s.last_move_date ? `${fechaUniforme(s.last_move_date)} (${textoDias(s.last_move_date)})` : '—'],
    ['Received Date', s.received_date ? `${fechaUniforme(s.received_date)} (${textoDias(s.received_date)})` : '—'],
    ['Negocio', s.negocio || '—'],
    ['Negocio desc.', s.negocio_desc || '—'],
    ['Commodity', s.commodity || '—'],
    ['Precio unit.', s.precio_unit == null ? '—' : `S/ ${num(s.precio_unit)}`],
    ['Location CSV', s.location_csv || s.location],
  ];

  return (
    <div className="alm-ficha" role="dialog" aria-label={`Stock de ${codigo}`}>
      <div className="alm-ficha-cab">
        <div>
          <h3>{s.location}</h3>
          <p>{sub}</p>
        </div>
        <button type="button" onClick={onCerrar} title="Cerrar"><FaTimes /></button>
      </div>
      {lineas.length > 1 && (
        <div className="alm-ficha-tabs">
          {lineas.map((x, k) => (
            <button key={x.id} type="button" className={k === i ? 'activo' : ''} onClick={() => setI(k)} title={x.descripcion}>
              <i style={{ background: colorSku(x.sku) }} />{x.sku}{x.batch ? ` · ${x.batch}` : ''}
            </button>
          ))}
          <small>{lineas.length} líneas · {num(total)} unid. en total</small>
        </div>
      )}
      <div className="alm-ficha-color" style={{ background: colorSku(s.sku) }} />
      <dl>
        {filas.map(([k, v, cls]) => (
          <div key={k} className={cls ? `exp-${cls}` : undefined}>
            <dt>{k}</dt>
            <dd>{v}</dd>
          </div>
        ))}
      </dl>
    </div>
  );
}
