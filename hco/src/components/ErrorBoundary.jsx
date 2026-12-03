import React from 'react';
import { useLocation } from 'react-router-dom';
import './errorBoundary.css';

// Pantalla que aparece cuando un módulo no se pudo abrir. Distingue el motivo para ofrecer la
// salida correcta:
//  - sin-internet: el archivo del módulo no se pudo descargar porque no hay conexión.
//  - version:      se publicó una versión nueva y los archivos viejos ya no existen en el servidor
//                  ("Failed to fetch dynamically imported module"). Se arregla recargando.
//  - sesion:       Supabase rechazó la sesión (token vencido o revocado). Hay que ingresar de nuevo.
//  - otro:         un error del propio módulo.

const RECARGA_AUTO = 'hco_eb_recarga'; // evita recargar en bucle

const ERRORES_CARGA = [
  'Failed to fetch dynamically imported module',
  'Importing a module script failed',
  'error loading dynamically imported module',
  'Unable to preload CSS',
  'ChunkLoadError',
  'Loading chunk',
];
const ERRORES_SESION = ['JWT expired', 'Invalid Refresh Token', 'refresh_token_not_found', 'invalid JWT', 'Auth session missing', 'PGRST301'];

function tipoDeError(error) {
  const msg = `${error?.name || ''} ${error?.message || error || ''} ${error?.code || ''}`;
  if (ERRORES_SESION.some((t) => msg.toLowerCase().includes(t.toLowerCase())) || error?.status === 401) return 'sesion';
  if (ERRORES_CARGA.some((t) => msg.includes(t))) return navigator.onLine ? 'version' : 'sin-internet';
  if (!navigator.onLine) return 'sin-internet';
  return 'otro';
}

const TEXTOS = {
  'sin-internet': {
    titulo: 'Sin conexión a internet',
    texto: 'No pudimos abrir este módulo porque el dispositivo está sin internet. Apenas vuelva la señal lo intentamos de nuevo solos.',
    boton: 'Reintentar',
    color: 'ambar',
  },
  version: {
    titulo: 'Hay una versión nueva de HCO',
    texto: 'Se actualizó el sistema mientras tenías la app abierta. Presiona “Actualizar” para cargar la versión nueva; no perderás tu sesión.',
    boton: 'Actualizar',
    color: 'azul',
  },
  sesion: {
    titulo: 'Tu sesión expiró',
    texto: 'Por seguridad, la sesión ya no es válida. Vuelve a ingresar con tu usuario para continuar.',
    boton: 'Ingresar de nuevo',
    color: 'rojo',
  },
  otro: {
    titulo: 'Este módulo tuvo un problema',
    texto: 'Algo falló al abrir esta pantalla. Puedes reintentar o seguir usando las demás áreas del sistema.',
    boton: 'Reintentar',
    color: 'rojo',
  },
};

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

function Ilustracion() {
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

class ErrorBoundaryInner extends React.Component {
  constructor(props) {
    super(props);
    this.state = { hasError: false, error: null, tipo: null, cargando: false };
  }

  static getDerivedStateFromError(error) {
    return { hasError: true, error, tipo: tipoDeError(error) };
  }

  componentDidUpdate(prevProps) {
    if (this.state.hasError && prevProps.locationKey !== this.props.locationKey) {
      this.setState({ hasError: false, error: null, tipo: null });
    }
  }

  componentDidCatch(error, errorInfo) {
    console.error('Error capturado en el módulo:', error, errorInfo);
    const { tipo } = this.state;
    // Versión nueva: la primera vez recargamos solos (una sola vez por minuto para no entrar en bucle)
    if (tipo === 'version') {
      const ultima = Number(sessionStorage.getItem(RECARGA_AUTO) || 0);
      if (Date.now() - ultima > 60000) {
        sessionStorage.setItem(RECARGA_AUTO, String(Date.now()));
        this.recargar();
        return;
      }
    }
    if (tipo === 'sin-internet') window.addEventListener('online', this.alVolverInternet);
  }

  componentWillUnmount() {
    window.removeEventListener('online', this.alVolverInternet);
  }

  alVolverInternet = () => {
    window.removeEventListener('online', this.alVolverInternet);
    this.recargar();
  };

  recargar = async () => {
    this.setState({ cargando: true });
    try {
      // Pide al service worker la versión nueva antes de recargar (PWA)
      const reg = await navigator.serviceWorker?.getRegistration?.();
      await reg?.update?.();
    } catch {
      /* sin service worker: basta con recargar */
    }
    window.location.reload();
  };

  ingresarDeNuevo = () => {
    localStorage.removeItem('authUser');
    sessionStorage.removeItem('authUser');
    window.location.assign('/');
  };

  accionPrincipal = () => {
    const { tipo } = this.state;
    if (tipo === 'sesion') return this.ingresarDeNuevo();
    if (tipo === 'otro') return this.setState({ hasError: false, error: null, tipo: null });
    return this.recargar();
  };

  render() {
    if (!this.state.hasError) return this.props.children;
    const { tipo, error, cargando } = this.state;
    const t = TEXTOS[tipo] || TEXTOS.otro;

    return (
      <div className="eb-pantalla-error" role="alert">
        <div className={`eb-tarjeta eb-${t.color}`}>
          <div className="eb-arte">
            <Ilustracion />
          </div>
          <div className="eb-contenido">
            <span className="eb-etiqueta">
              {tipo === 'sin-internet' ? 'Sin conexión' : tipo === 'version' ? 'Actualización' : tipo === 'sesion' ? 'Sesión' : 'Error del módulo'}
            </span>
            <h2 className="eb-titulo">{t.titulo}</h2>
            <p className="eb-texto">{t.texto}</p>

            <div className="eb-botones">
              <button type="button" className="eb-btn eb-btn-principal" onClick={this.accionPrincipal} disabled={cargando}>
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" className={cargando ? 'eb-girando' : ''}>
                  {tipo === 'sesion' ? (
                    <path d="M15 3h4a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2h-4M10 17l5-5-5-5M15 12H3" />
                  ) : (
                    <path d="M21 12a9 9 0 1 1-3-6.7L21 8M21 3v5h-5" />
                  )}
                </svg>
                {cargando ? 'Cargando…' : t.boton}
              </button>
              <button type="button" className="eb-btn eb-btn-sec" onClick={() => window.location.assign('/menu')}>
                Ir al menú
              </button>
            </div>

            {tipo === 'sin-internet' && <p className="eb-nota">Se reintentará automáticamente al recuperar la conexión.</p>}

            {error && (
              <details className="eb-detalle">
                <summary>Detalle técnico</summary>
                <pre>{String(error?.message || error)}</pre>
              </details>
            )}
          </div>
        </div>
      </div>
    );
  }
}

export default function ErrorBoundary({ children }) {
  const location = useLocation();
  return <ErrorBoundaryInner locationKey={location.pathname}>{children}</ErrorBoundaryInner>;
}
