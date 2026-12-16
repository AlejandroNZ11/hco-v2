import React from 'react';
import { useLocation } from 'react-router-dom';
import IlustracionOperario from './IlustracionOperario';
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
            <IlustracionOperario />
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
