import { useMemo } from 'react';
import './DecoracionFestiva.css';

const azar = (min, max) => min + Math.random() * (max - min);

/** Bandera del Perú en SVG (Windows no muestra el emoji 🇵🇪: sale como "PE"). */
export function BanderaPeru({ alto = '1em', ondear = false }) {
  return (
    <svg
      viewBox="0 0 30 20"
      className={`bandera-peru ${ondear ? 'ondear' : ''}`}
      style={{ height: alto, width: 'auto', display: 'inline-block', verticalAlign: '-0.12em' }}
      aria-hidden="true"
    >
      <rect width="30" height="20" rx="1.5" fill="#ffffff" />
      <rect width="10" height="20" fill="#d91023" />
      <rect x="20" width="10" height="20" fill="#d91023" />
      <rect width="30" height="20" rx="1.5" fill="none" stroke="rgba(0,0,0,0.12)" strokeWidth="0.6" />
    </svg>
  );
}

/** Muestra un emoji; la bandera peruana se dibuja en SVG. */
export function EmojiFestivo({ e, ondear = false }) {
  if (e === '🇵🇪') return <BanderaPeru ondear={ondear} />;
  return e;
}

/** Avión de guerra (caza) visto de costado, mirando a la derecha, con estela rojo-blanco. */
function Caza() {
  return (
    <span className="deco-caza">
      <span className="deco-estela" />
      <svg viewBox="0 0 120 50" className="deco-caza-svg">
        <path
          d="M118 25 L98 20.5 L72 19 L54 4 L45 4 L53 19 L27 19 L17 8 L10 8 L14 21 L3 23 L3 27 L14 29 L10 42 L17 42 L27 31 L53 31 L45 46 L54 46 L72 31 L98 29.5 Z"
          fill="#4b5563"
        />
        <path d="M118 25 L98 20.5 L72 19 L72 25 Z" fill="#6b7280" />
        <ellipse cx="88" cy="22.5" rx="9" ry="3.2" fill="#93c5fd" />
        <rect x="20" y="22.5" width="10" height="5" rx="1" fill="#c8102e" />
        <rect x="23.3" y="22.5" width="3.4" height="5" fill="#ffffff" />
      </svg>
    </span>
  );
}

/**
 * Emojis animados de fondo según la fecha célebre:
 *  - 'caer'  : caen desde arriba balanceándose (nieve, confeti, flores…)
 *  - 'subir' : suben desde abajo (corazones, globos, velas…)
 *  - 'volar' : cruzan la pantalla de izquierda a derecha (aviones FAP)
 * No bloquea clics y respeta "reducir movimiento".
 */
export default function DecoracionFestiva({ tema }) {
  const piezas = useMemo(() => {
    if (!tema?.particulas?.length) return [];
    const cantidad = tema.efecto === 'volar' ? 7 : tema.sutil ? 14 : 24;
    return Array.from({ length: cantidad }, (_, i) => ({
      id: i,
      emoji: tema.particulas[i % tema.particulas.length],
      pos: azar(2, 96),                       // left (caer/subir) o top (volar), en %
      tam: tema.efecto === 'volar' ? azar(30, 52) : azar(26, 50),
      duracion: tema.efecto === 'volar' ? azar(9, 15) : azar(9, 18),
      retraso: -azar(0, 18),                  // negativo: ya hay piezas en pantalla al entrar
      vaiven: azar(-40, 40),
      opacidad: tema.sutil ? azar(0.35, 0.6) : azar(0.55, 0.9)
    }));
  }, [tema]);

  if (!piezas.length) return null;

  return (
    <div className={`deco-festiva deco-${tema.efecto}`} aria-hidden="true">
      {piezas.map(p => (
        <span
          key={p.id}
          className="deco-pieza"
          style={{
            '--pos': `${p.pos}%`,
            '--tam': `${p.tam}px`,
            '--dur': `${p.duracion}s`,
            '--retraso': `${p.retraso}s`,
            '--vaiven': `${p.vaiven}px`,
            '--opa': p.opacidad
          }}
        >
          {p.emoji === 'caza' ? <Caza /> : <EmojiFestivo e={p.emoji} />}
        </span>
      ))}
    </div>
  );
}

/** Guirnalda de banderines con los colores del tema, de lado a lado arriba del menú. */
export function GuirnaldaFestiva({ tema }) {
  const colores = tema?.colores?.length ? tema.colores : ['#0f4c81', '#ffffff', '#f5d36b'];
  // patrón bandera peruana: rojo-blanco-rojo
  const ciclo = tema?.patron === 'bandera' ? ['#c8102e', '#ffffff'] : colores;
  return (
    <div className="guirnalda-festiva" aria-hidden="true">
      <svg className="guirnalda-cuerda" viewBox="0 0 100 10" preserveAspectRatio="none">
        <path d="M0 1 Q50 9 100 1" fill="none" stroke="rgba(255,255,255,0.85)" strokeWidth="0.35" />
      </svg>
      <div className="guirnalda-banderines">
        {Array.from({ length: 28 }, (_, i) => {
          // los banderines siguen la curva de la cuerda
          const x = (i + 0.5) / 28;
          const caida = 4 * x * (1 - x); // 0 en los extremos, 1 al centro
          return (
            <span
              key={i}
              className="guirnalda-banderin"
              style={{
                '--color': ciclo[i % ciclo.length],
                '--caida': caida,
                '--retraso': `${(i % 7) * -0.35}s`
              }}
            />
          );
        })}
      </div>
    </div>
  );
}

/** Escena grande de la cabecera: emoji principal gigante + dos acompañantes. */
export function EscenaFestiva({ tema }) {
  const [principal, ...resto] = tema?.escena?.length ? tema.escena : [tema?.emoji];
  return (
    <div className="escena-festiva" aria-hidden="true">
      <span className="escena-halo" />
      <span className="escena-principal"><EmojiFestivo e={principal} ondear /></span>
      {resto[0] && <span className="escena-secundaria es-1"><EmojiFestivo e={resto[0]} ondear /></span>}
      {resto[1] && <span className="escena-secundaria es-2"><EmojiFestivo e={resto[1]} ondear /></span>}
    </div>
  );
}
