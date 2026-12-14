// =========================================================================================
// SESIÓN EXPIRADA
// La app guarda al usuario en `authUser` (localStorage) y lo muestra como conectado aunque la
// sesión de Supabase ya haya vencido (token no renovado: app abierta muchas horas, celular
// suspendido, sin señal al renovar). En ese caso las consultas viajan como anónimas y Postgres
// responde "permission denied for table ...", un mensaje que el usuario no entiende.
//
// Aquí se detecta ese caso en TODAS las consultas (fetch del cliente Supabase) y se avisa a la
// pantalla (evento `hco:sesion-expirada`) para pedir que vuelva a iniciar sesión.
// Este archivo NO importa supabaseClient (evita import circular).
// =========================================================================================

export const EVENTO_SESION_EXPIRADA = 'hco:sesion-expirada';
export const MENSAJE_SESION_EXPIRADA = 'Tu sesión expiró. Cierra sesión y vuelve a ingresar.';

const hayUsuarioEnApp = () => !!(localStorage.getItem('authUser') || sessionStorage.getItem('authUser'));

let avisado = false;

/** Avisa una sola vez (hasta que se recargue la página) que la sesión venció. */
export const avisarSesionExpirada = () => {
  if (avisado || !hayUsuarioEnApp()) return;
  avisado = true;
  window.dispatchEvent(new CustomEvent(EVENTO_SESION_EXPIRADA));
};

const leerAuthorization = (input, init) => {
  try {
    if (init?.headers) return new Headers(init.headers).get('Authorization');
    if (input instanceof Request) return input.headers.get('Authorization');
  } catch {
    // headers raros: no se puede saber
  }
  return null;
};

/**
 * fetch para createClient: igual al normal, pero si la respuesta indica sesión vencida
 * cambia el mensaje técnico por uno entendible y avisa a la pantalla.
 * El error sigue siendo error (los servicios que guardan en la cola offline lo siguen haciendo).
 */
export const crearFetchConSesion = (anonKey) => async (input, init) => {
  const res = await fetch(input, init);
  if (res.status !== 401 && res.status !== 403) return res;

  const url = typeof input === 'string' ? input : input?.url || '';
  if (!url.includes('/rest/v1/') && !url.includes('/storage/v1/')) return res;
  if (!hayUsuarioEnApp()) return res; // en el Login aún no hay sesión: es normal

  let cuerpo;
  try {
    cuerpo = await res.clone().json();
  } catch {
    return res;
  }

  const codigo = String(cuerpo?.code || '');
  const mensaje = String(cuerpo?.message || cuerpo?.error || '');
  const tokenVencido = /^PGRST30[1-3]$/.test(codigo) || /jwt expired/i.test(mensaje);
  // Sin token de usuario la petición sale con la clave anon: "permission denied for table ..."
  const fueAnonima = leerAuthorization(input, init) === `Bearer ${anonKey}`;
  const sinPermiso = codigo === '42501' || /permission denied/i.test(mensaje);

  if (!tokenVencido && !(fueAnonima && sinPermiso)) return res;

  avisarSesionExpirada();
  return new Response(JSON.stringify({ ...cuerpo, message: MENSAJE_SESION_EXPIRADA }), {
    status: res.status,
    statusText: res.statusText,
    headers: res.headers,
  });
};
