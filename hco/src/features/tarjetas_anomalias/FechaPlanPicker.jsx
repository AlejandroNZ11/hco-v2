import { useEffect, useMemo, useRef, useState } from 'react';
import { FaCalendarAlt, FaChevronLeft, FaChevronRight } from 'react-icons/fa';

const MESES = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre'];
const DIAS = ['do.', 'lu.', 'ma.', 'mi.', 'ju.', 'vi.', 'sá.'];

const pad = (n) => String(n).padStart(2, '0');
const iso = (y, m, d) => `${y}-${pad(m + 1)}-${pad(d)}`;
const partes = (f) => {
  const [y, m] = String(f || '').slice(0, 10).split('-').map(Number);
  return y && m ? { y, m: m - 1 } : null;
};
const texto = (f) => (f ? String(f).slice(0, 10).split('-').reverse().join('/') : '');

/**
 * Calendario de fecha planificada: los días en los que `permitido(fecha)` es false
 * se ven en gris y no se pueden elegir. `saltos` = accesos rápidos [{ texto, fecha }].
 */
export default function FechaPlanPicker({ value, onChange, hoy, permitido = () => true, disabled, saltos = [] }) {
  const [abierto, setAbierto] = useState(false);
  const [vista, setVista] = useState(() => partes(value) || partes(hoy));
  const ref = useRef(null);

  useEffect(() => {
    if (!abierto) return undefined;
    const cerrar = (e) => { if (ref.current && !ref.current.contains(e.target)) setAbierto(false); };
    const esc = (e) => { if (e.key === 'Escape') setAbierto(false); };
    document.addEventListener('mousedown', cerrar);
    document.addEventListener('keydown', esc);
    return () => { document.removeEventListener('mousedown', cerrar); document.removeEventListener('keydown', esc); };
  }, [abierto]);

  const abrir = () => {
    if (disabled) return;
    setVista(partes(value) || partes(hoy));
    setAbierto((a) => !a);
  };

  const celdas = useMemo(() => {
    const inicio = new Date(Date.UTC(vista.y, vista.m, 1)).getUTCDay();
    const dias = new Date(Date.UTC(vista.y, vista.m + 1, 0)).getUTCDate();
    const out = Array.from({ length: inicio }, () => null);
    for (let d = 1; d <= dias; d++) out.push(iso(vista.y, vista.m, d));
    while (out.length % 7) out.push(null);
    return out;
  }, [vista]);

  const mover = (delta) => setVista((v) => {
    const m = v.m + delta;
    return { y: v.y + Math.floor(m / 12), m: ((m % 12) + 12) % 12 };
  });

  const elegir = (f) => { onChange(f); setAbierto(false); };
  const limiteAtras = partes(hoy);
  const puedeAtras = vista.y > limiteAtras.y || (vista.y === limiteAtras.y && vista.m > limiteAtras.m);

  return (
    <div className="fpp" ref={ref}>
      <div className={`fpp-campo ${disabled ? 'disabled' : ''}`} onClick={abrir}>
        <input type="text" readOnly value={texto(value)} placeholder="dd/mm/aaaa" disabled={disabled} />
        <FaCalendarAlt className="fpp-icono" />
      </div>
      {abierto && (
        <div className="fpp-pop" role="dialog">
          <div className="fpp-head">
            <button type="button" onClick={() => mover(-1)} disabled={!puedeAtras} aria-label="Mes anterior"><FaChevronLeft /></button>
            <span>{MESES[vista.m]} de {vista.y}</span>
            <button type="button" onClick={() => mover(1)} aria-label="Mes siguiente"><FaChevronRight /></button>
          </div>
          <div className="fpp-grid">
            {DIAS.map((d) => <span key={d} className="fpp-dow">{d}</span>)}
            {celdas.map((f, i) => {
              if (!f) return <span key={`v${i}`} />;
              const ok = f >= hoy && permitido(f);
              return (
                <button
                  key={f}
                  type="button"
                  disabled={!ok}
                  className={`fpp-dia ${f === value ? 'sel' : ''} ${f === hoy ? 'hoy' : ''}`}
                  onClick={() => elegir(f)}
                >
                  {Number(f.slice(8))}
                </button>
              );
            })}
          </div>
          <div className="fpp-pie">
            <button type="button" onClick={() => elegir('')}>Borrar</button>
            {saltos.map((s) => (
              <button key={s.texto} type="button" onClick={() => setVista(partes(s.fecha))}>{s.texto}</button>
            ))}
            <button type="button" onClick={() => setVista(partes(hoy))}>Hoy</button>
          </div>
        </div>
      )}
    </div>
  );
}
