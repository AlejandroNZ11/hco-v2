import { createClient } from '@supabase/supabase-js';
import { crearFetchConSesion } from '../services/sesionExpirada';

// Vite expone las variables de entorno a través de import.meta.env
// .trim(): si la variable del hosting (Cloudflare) trae un salto de línea o espacio al final,
// la clave viaja como "...%0A" en la URL del WebSocket y Supabase rechaza el tiempo real.
const supabaseUrl = (import.meta.env.VITE_SUPABASE_URL || '').trim();
const supabaseKey = (import.meta.env.VITE_SUPABASE_ANON_KEY || '').trim();

// fetch propio: detecta la sesión vencida y avisa para volver a iniciar sesión (ver sesionExpirada.js)
export const supabase = createClient(supabaseUrl, supabaseKey, {
  global: { fetch: crearFetchConSesion(supabaseKey) },
});

/**
 * Crea la cuenta de acceso (Auth) de otra persona SIN cambiar la sesión de quien la registra.
 * `supabase.auth.signUp` deja conectado al usuario nuevo cuando no se exige confirmar el correo;
 * por eso se usa un cliente aparte que no guarda sesión.
 */
export const crearCuentaAcceso = ({ email, password }) =>
  createClient(supabaseUrl, supabaseKey, {
    auth: {
      persistSession: false,
      autoRefreshToken: false,
      detectSessionInUrl: false,
      storageKey: 'hco-registro-usuario',
    },
  }).auth.signUp({ email, password });
