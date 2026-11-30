import { supabase } from '../config/supabaseClient';

const MSG_SESION_VENCIDA =
  'Tu sesión venció. Cierra sesión y vuelve a ingresar con tu contraseña para continuar.';

// Margen antes del vencimiento para renovar el token por adelantado (en segundos).
const MARGEN_RENOVACION_S = 60;

/**
 * Se asegura de que haya un token de Supabase vigente antes de llamar a la Edge Function.
 * En el celular la renovación automática puede no ocurrir (app en segundo plano, pantalla
 * apagada, señal intermitente), y la función responde 401 "No autorizado".
 * Si la renovación falla (p. ej. sin internet) no se lanza error aquí: la llamada sigue y,
 * si es un problema de red, el flujo offline de quien llama lo maneja.
 */
const asegurarSesionVigente = async () => {
  try {
    const { data: { session } } = await supabase.auth.getSession();
    const ahora = Math.floor(Date.now() / 1000);
    if (!session || !session.expires_at || session.expires_at - ahora < MARGEN_RENOVACION_S) {
      await supabase.auth.refreshSession();
    }
  } catch {
    // sin red o sin sesión: se deja que la llamada decida
  }
};

const invocarSubida = (body) => supabase.functions.invoke('subir-drive', { body });

const leerMensajeError = async (error) => {
  let mensaje = error.message;
  try {
    const cuerpo = await error.context?.clone?.().json?.();
    if (cuerpo?.error) mensaje = cuerpo.error;
  } catch {
    // sin cuerpo legible
  }
  return mensaje;
};

/**
 * Sube una imagen (data URL base64) a Google Drive a través de la Edge Function `subir-drive`.
 * Los secretos de Google viven solo en Supabase; aquí solo viaja la imagen y la sesión del usuario.
 *
 * @param {string} dataUrlBase64 - Imagen en formato "data:image/...;base64,..."
 * @param {string} nombreArchivo - Nombre del archivo en Drive
 * @param {Object} opciones
 * @param {'lup'|'prestamos'|'personal'|'vision'} opciones.destino - Carpeta destino (la traduce el servidor)
 * @param {'renombrar'|'borrar'} [opciones.anterior] - Qué hacer si ya existe un archivo con ese nombre
 * @param {boolean} [opciones.publico=true] - Dar permiso de lectura pública al archivo
 * @returns {Promise<string>} URL de visualización en Drive, o '' si no hay imagen
 */
export const subirImagenDrive = async (dataUrlBase64, nombreArchivo, { destino, anterior, publico = true } = {}) => {
  if (!dataUrlBase64 || !String(dataUrlBase64).startsWith('data:image')) return '';

  const body = { imagenBase64: dataUrlBase64, nombreArchivo, destino, anterior, publico };

  await asegurarSesionVigente();
  let { data, error } = await invocarSubida(body);

  // 401: el token no sirvió. Se fuerza la renovación y se reintenta una sola vez.
  if (error?.context?.status === 401) {
    const { error: errRefresh } = await supabase.auth.refreshSession();
    if (errRefresh) {
      // Sin red al renovar: se deja el mensaje de red para que el flujo offline lo reconozca.
      const msg = String(errRefresh.message || '').toLowerCase();
      if (msg.includes('fetch') || msg.includes('network')) throw new Error(errRefresh.message);
      throw new Error(MSG_SESION_VENCIDA);
    }
    ({ data, error } = await invocarSubida(body));
    if (error?.context?.status === 401) throw new Error(MSG_SESION_VENCIDA);
  }

  if (error) {
    const mensaje = await leerMensajeError(error);
    throw new Error(mensaje || 'No se pudo subir la imagen a Google Drive.');
  }

  if (!data?.url) throw new Error(data?.error || 'Respuesta inválida al subir a Google Drive.');
  return data.url;
};
