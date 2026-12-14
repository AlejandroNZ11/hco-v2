import { useEffect, useState } from 'react';
import { supabase } from '../config/supabaseClient';
import { EVENTO_SESION_EXPIRADA, avisarSesionExpirada } from '../services/sesionExpirada';

const hayUsuarioEnApp = () => !!(localStorage.getItem('authUser') || sessionStorage.getItem('authUser'));

/**
 * Aviso global "Sesión expirada": aparece cuando una consulta se rechaza por sesión vencida
 * (ver services/sesionExpirada.js) o cuando, al volver a la app, ya no queda sesión de Supabase.
 * El botón cierra la sesión local y lleva al Login. Lo pendiente de envío queda en el dispositivo
 * y se sincroniza al volver a ingresar.
 */
export default function SesionExpiradaModal() {
  const [visible, setVisible] = useState(false);

  useEffect(() => {
    const mostrar = () => setVisible(true);
    window.addEventListener(EVENTO_SESION_EXPIRADA, mostrar);

    // Revisión preventiva: al volver a la app (pestaña/PWA visible) y cada 5 min.
    // Solo avisa si Supabase responde sin error y sin sesión (sin señal no se molesta al usuario).
    const revisar = async () => {
      if (document.visibilityState !== 'visible' || navigator.onLine === false) return;
      if (!hayUsuarioEnApp() || window.location.pathname === '/') return;
      try {
        const { data, error } = await supabase.auth.getSession();
        if (!error && !data?.session) avisarSesionExpirada();
      } catch {
        // error de red: se vuelve a revisar luego
      }
    };
    document.addEventListener('visibilitychange', revisar);
    window.addEventListener('focus', revisar);
    const intervalo = setInterval(revisar, 5 * 60 * 1000);
    const inicial = setTimeout(revisar, 3000);

    return () => {
      window.removeEventListener(EVENTO_SESION_EXPIRADA, mostrar);
      document.removeEventListener('visibilitychange', revisar);
      window.removeEventListener('focus', revisar);
      clearInterval(intervalo);
      clearTimeout(inicial);
    };
  }, []);

  const volverAIngresar = async () => {
    localStorage.removeItem('authUser');
    sessionStorage.removeItem('authUser');
    try {
      await supabase.auth.signOut({ scope: 'local' }); // borra el token vencido del dispositivo
    } catch {
      // igual se va al Login
    }
    window.location.replace('/');
  };

  if (!visible) return null;

  return (
    <div
      role="alertdialog"
      aria-modal="true"
      aria-labelledby="sesion-expirada-titulo"
      style={{
        position: 'fixed', inset: 0, zIndex: 20000, background: 'rgba(15, 23, 42, 0.55)',
        display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 16,
      }}
    >
      <div
        style={{
          background: '#fff', borderRadius: 16, maxWidth: 380, width: '100%', padding: '28px 24px',
          textAlign: 'center', boxShadow: '0 20px 50px rgba(0,0,0,0.25)',
        }}
      >
        <div
          style={{
            width: 56, height: 56, borderRadius: '50%', margin: '0 auto 14px', display: 'flex',
            alignItems: 'center', justifyContent: 'center', fontSize: 26, fontWeight: 700,
            color: '#c2410c', background: 'rgba(234, 88, 12, 0.12)',
          }}
        >
          !
        </div>
        <h5 id="sesion-expirada-titulo" style={{ fontWeight: 700, marginBottom: 8 }}>Sesión expirada</h5>
        <p style={{ color: '#475569', marginBottom: 20 }}>
          Por seguridad tu sesión venció. Vuelve a ingresar para seguir trabajando.
          Lo que tengas pendiente de envío se mantiene en este dispositivo.
        </p>
        <button type="button" className="btn btn-primary w-100" autoFocus onClick={volverAIngresar}>
          Volver a ingresar
        </button>
      </div>
    </div>
  );
}
