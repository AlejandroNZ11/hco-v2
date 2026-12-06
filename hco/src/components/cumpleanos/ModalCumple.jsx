import { useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { obtenerCumpleanosHoyYManana, fuentesFotoCumple, claveDiaPeru } from '../../services/cumpleanosService';
import './ModalCumple.css';

const AUTO_AVANCE_MS = 7000;

const FOTO_PLACEHOLDER = 'data:image/svg+xml;charset=UTF-8,' + encodeURIComponent(`
  <svg xmlns="http://www.w3.org/2000/svg" width="400" height="420" viewBox="0 0 400 420">
    <rect width="400" height="420" fill="#e2e8f0"/>
    <circle cx="200" cy="145" r="70" fill="#94a3b8"/>
    <path d="M70 380c25-90 95-130 130-130s105 40 130 130" fill="#94a3b8"/>
  </svg>
`);

const leerAuthUser = () => {
  try {
    return JSON.parse(localStorage.getItem('authUser') || sessionStorage.getItem('authUser') || 'null');
  } catch {
    return null;
  }
};

/** Foto con respaldo: prueba cada URL de Drive y si todas fallan muestra el placeholder. */
function FotoCumple({ url, alt }) {
  const fuentes = fuentesFotoCumple(url);
  const [indice, setIndice] = useState(0);
  useEffect(() => setIndice(0), [url]);
  const src = fuentes[indice] || FOTO_PLACEHOLDER;
  return (
    <img
      src={src}
      alt={alt}
      referrerPolicy="no-referrer"
      onError={() => setIndice(i => (i < fuentes.length ? i + 1 : i))}
    />
  );
}

/**
 * Modal de cumpleaños: sale el día ANTERIOR ("Mañana es el cumpleaños de…") y el MISMO día
 * ("Happy Birthday"). Si hay varias personas se muestra como carrusel.
 * Se muestra una vez por día por usuario (al cerrarlo no vuelve a salir hasta el día siguiente).
 */
export default function ModalCumple() {
  const [cumpleaneros, setCumpleaneros] = useState([]);
  const [abierto, setAbierto] = useState(false);
  const [actual, setActual] = useState(0);
  const [pausado, setPausado] = useState(false);
  const storageKeyRef = useRef('');

  useEffect(() => {
    let cancelado = false;
    const user = leerAuthUser();
    if (!user) return undefined;

    const usuarioKey = String(user.dni || user.usuario || user.id || user.nombre || 'usuario').trim();
    storageKeyRef.current = `hco_modal_cumple_${claveDiaPeru()}_${usuarioKey}`;
    if (localStorage.getItem(storageKeyRef.current)) return undefined;

    obtenerCumpleanosHoyYManana()
      .then((lista) => {
        if (cancelado || !lista.length) return;
        setCumpleaneros(lista);
        setActual(0);
        setAbierto(true);
      })
      .catch((err) => console.warn('No se pudieron cargar los cumpleaños:', err));

    return () => { cancelado = true; };
  }, []);

  const total = cumpleaneros.length;

  const cerrar = useCallback(() => {
    setAbierto(false);
    if (storageKeyRef.current) localStorage.setItem(storageKeyRef.current, '1');
  }, []);

  const ir = useCallback((delta) => {
    setActual(i => (total ? (i + delta + total) % total : 0));
  }, [total]);

  // Bloquear scroll del fondo + teclado (Esc / flechas)
  useEffect(() => {
    if (!abierto) return undefined;
    document.body.classList.add('cumple-modal-open');
    const onKey = (e) => {
      if (e.key === 'Escape') cerrar();
      else if (e.key === 'ArrowRight') ir(1);
      else if (e.key === 'ArrowLeft') ir(-1);
    };
    document.addEventListener('keydown', onKey);
    return () => {
      document.body.classList.remove('cumple-modal-open');
      document.removeEventListener('keydown', onKey);
    };
  }, [abierto, cerrar, ir]);

  // Avance automático del carrusel
  useEffect(() => {
    if (!abierto || total < 2 || pausado) return undefined;
    const t = setTimeout(() => ir(1), AUTO_AVANCE_MS);
    return () => clearTimeout(t);
  }, [abierto, total, pausado, actual, ir]);

  if (!abierto || !total) return null;

  const persona = cumpleaneros[actual];
  const esManana = persona.cuando === 'manana';

  return createPortal(
    <div
      className="cumple-overlay is-open"
      aria-hidden="false"
      onClick={(e) => { if (e.target === e.currentTarget) cerrar(); }}
    >
      <div className="cumple-bg-anim" aria-hidden="true">
        {['b1', 'b2', 'b3', 'b4', 'b5', 'b6'].map(b => <span key={b} className={`cumple-bg-balloon ${b}`} />)}
        {['f1', 'f2', 'f3'].map(f => <span key={f} className={`cumple-firework ${f}`} />)}
      </div>

      <div
        className="cumple-stage"
        onMouseEnter={() => setPausado(true)}
        onMouseLeave={() => setPausado(false)}
      >
        <div key={persona.id} className={`cumple-card ${esManana ? 'is-manana' : ''}`} role="dialog" aria-modal="true">
          <button className="cumple-close" type="button" onClick={cerrar} aria-label="Cerrar">&times;</button>

          <div className="cumple-doodles" aria-hidden="true" />

          <div className="cumple-card-effects" aria-hidden="true">
            {['f1', 'f2', 'f3'].map(f => <span key={f} className={`cumple-firework ${f}`} />)}
          </div>

          <div className="cumple-left">
            <div className="cumple-photo-frame">
              <FotoCumple url={persona.foto_url} alt={`Foto de ${persona.nombreCorto}`} />
            </div>
            <div className="cumple-hashtag">
              {esManana ? '#CumpleañeroDeMañana' : '#CumpleañeroDelDía'}
            </div>
          </div>

          <div className="cumple-right">
            <div className="cumple-balloons" aria-hidden="true">
              <span className="cumple-line-balloon lb1" />
              <span className="cumple-line-balloon lb2" />
              <span className="cumple-line-balloon lb3" />
            </div>

            {esManana ? (
              <>
                <div className="cumple-aviso">¡No lo olvides!</div>
                <h2 className="cumple-titulo-manana">Mañana es<br />el cumpleaños de</h2>
              </>
            ) : (
              <h2>Happy<br />Birthday</h2>
            )}

            <div className="cumple-name-box">
              <span>{persona.nombreCorto}</span>
            </div>

            {esManana ? (
              <>
                <p className="cumple-message">Prepara tu saludo para</p>
                <strong className="cumple-firma">mañana 🎉</strong>
              </>
            ) : (
              <>
                <p className="cumple-message">Te desea</p>
                <strong className="cumple-firma">Tu equipo HCO</strong>
              </>
            )}
          </div>
        </div>

        {total > 1 && (
          <div className="cumple-carrusel-nav">
            <button type="button" className="cumple-nav-btn" onClick={() => ir(-1)} aria-label="Anterior">&#8249;</button>
            <div className="cumple-dots">
              {cumpleaneros.map((p, i) => (
                <button
                  key={p.id}
                  type="button"
                  className={`cumple-dot ${i === actual ? 'is-active' : ''} ${p.cuando === 'manana' ? 'is-manana' : ''}`}
                  onClick={() => setActual(i)}
                  aria-label={`${p.nombreCorto} (${p.cuando === 'hoy' ? 'hoy' : 'mañana'})`}
                  title={`${p.nombreCorto} — ${p.cuando === 'hoy' ? 'hoy' : 'mañana'}`}
                />
              ))}
            </div>
            <span className="cumple-contador">{actual + 1} / {total}</span>
            <button type="button" className="cumple-nav-btn" onClick={() => ir(1)} aria-label="Siguiente">&#8250;</button>
          </div>
        )}
      </div>
    </div>,
    document.body
  );
}
