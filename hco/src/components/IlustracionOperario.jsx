import './errorBoundary.css';

const DIENTES = [0, 45, 90, 135, 180, 225, 270, 315];
function Engranaje({ x, y, escala = 1, claro = false, inverso = false }) {
  return (
    <g transform={`translate(${x} ${y}) scale(${escala})`}>
      <g className={`eb-engranaje ${claro ? 'eb-claro' : ''} ${inverso ? 'eb-gira-inv' : 'eb-gira'}`}>
        {DIENTES.map((a) => (
          <rect key={a} x="-6" y="-32" width="12" height="14" rx="2" transform={`rotate(${a})`} />
        ))}
        <circle r="23" />
        <circle r="9" className="eb-hueco" />
      </g>
    </g>
  );
}

/** Dibujo compartido por la pantalla de error y la de mantenimiento. */
export default function IlustracionOperario() {
  // Escena propia: engranajes, avisos y un operario con casco revisando la tablet.
  return (
    <svg className="eb-ilus" viewBox="0 0 420 300" role="img" aria-hidden="true">
      <ellipse cx="215" cy="140" rx="185" ry="120" className="eb-ilus-mancha" />
      <path d="M60 150 C130 110 290 190 370 130" className="eb-ilus-linea" />
      <path d="M70 185 C150 150 280 220 360 170" className="eb-ilus-linea" />

      <Engranaje x={95} y={95} />
      <Engranaje x={140} y={52} escala={0.6} claro inverso />
      <Engranaje x={345} y={212} escala={0.7} claro />

      <g className="eb-aviso eb-flota" transform="translate(330 60)">
        <path d="M0-24 L24 18 H-24 Z" />
        <rect x="-2.5" y="-10" width="5" height="15" rx="2" className="eb-aviso-signo" />
        <circle cy="11" r="3" className="eb-aviso-signo" />
      </g>
      <g className="eb-aviso eb-flota-2" transform="translate(55 215) scale(0.75)">
        <path d="M0-24 L24 18 H-24 Z" />
        <rect x="-2.5" y="-10" width="5" height="15" rx="2" className="eb-aviso-signo" />
        <circle cy="11" r="3" className="eb-aviso-signo" />
      </g>

      {/* Operario: casco blanco, polo rojo con cinta reflectiva, pantalón negro */}
      <g transform="translate(215 92)">
        <ellipse cx="0" cy="190" rx="46" ry="7" className="eb-sombra" />
        <rect x="-17" y="98" width="14" height="88" rx="5" fill="#1f2937" />
        <rect x="3" y="98" width="14" height="88" rx="5" fill="#1f2937" />
        <rect x="-17" y="160" width="14" height="5" fill="#e5e7eb" />
        <rect x="3" y="160" width="14" height="5" fill="#e5e7eb" />
        <rect x="-21" y="182" width="20" height="8" rx="3" fill="#7c4a1e" />
        <rect x="1" y="182" width="20" height="8" rx="3" fill="#7c4a1e" />
        <path d="M-28 40 Q-30 32 -20 30 H20 Q30 32 28 40 L26 104 H-26 Z" fill="#dc2626" />
        <rect x="-27" y="78" width="54" height="7" fill="#e5e7eb" />
        <path d="M-22 32 L22 96" stroke="#1d4ed8" strokeWidth="5" strokeLinecap="round" />
        <path d="M-27 42 Q-44 64 -24 84" stroke="#dc2626" strokeWidth="12" fill="none" strokeLinecap="round" />
        <path d="M27 42 Q44 64 24 84" stroke="#dc2626" strokeWidth="12" fill="none" strokeLinecap="round" />
        <circle cx="-22" cy="86" r="6" fill="#f2c094" />
        <circle cx="22" cy="86" r="6" fill="#f2c094" />
        <rect x="-26" y="68" width="52" height="34" rx="5" fill="#94a3b8" transform="rotate(-8 0 85)" />
        <rect x="-22" y="72" width="44" height="26" rx="3" className="eb-pantalla" transform="rotate(-8 0 85)" />
        <rect x="-5" y="20" width="10" height="12" fill="#f2c094" />
        <circle cx="0" cy="8" r="17" fill="#f2c094" />
        <path d="M-12 12 Q0 20 12 12" stroke="#7c2d12" strokeWidth="2" fill="none" strokeLinecap="round" className="eb-boca" />
        <circle cx="-6" cy="5" r="2" fill="#1f2937" />
        <circle cx="6" cy="5" r="2" fill="#1f2937" />
        <path d="M-20 0 Q-20 -22 0 -22 Q20 -22 20 0 Z" fill="#f8fafc" stroke="#cbd5e1" strokeWidth="1.5" />
        <rect x="-24" y="-2" width="48" height="5" rx="2.5" fill="#f8fafc" stroke="#cbd5e1" strokeWidth="1.5" />
      </g>
    </svg>
  );
}
