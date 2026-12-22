// Servicio del módulo de almuerzos (Supabase). Reemplaza al Apps Script de "EXCEL ALMUERZOS".
// Toda escritura pasa por funciones RPC que validan en el servidor (ver supabase/sql/almuerzos.sql).
import { supabase } from '../config/supabaseClient';

// Códigos de plato que guarda la base → texto que ve el usuario
export const PLATOS = [
  { codigo: 'FONDO_1', etiqueta: 'PLATO DE FONDO 01' },
  { codigo: 'FONDO_2', etiqueta: 'PLATO DE FONDO 02' },
  { codigo: 'DIETA', etiqueta: 'DIETA' },
];

export function etiquetaPlato(codigo) {
  if (codigo === 'ADICIONAL') return 'ADICIONAL';
  return PLATOS.find((p) => p.codigo === codigo)?.etiqueta || String(codigo || '');
}

async function rpc(nombre, params) {
  const { data, error } = await supabase.rpc(nombre, params);
  if (error) {
    // Los mensajes de las funciones ya vienen en español y listos para mostrar
    throw new Error(error.message || 'Error de conexión con el servidor.');
  }
  return data;
}

// ------------------------------- Caché local ----------------------------
// Misma caché para el Menú (popup) y la pantalla de Pedidos: lo que uno descarga, el otro lo
// muestra al instante (0 ms) mientras se confirma con el servidor.
const CACHE_PREFIX = 'almuerzo_cache_v2:';
const claveCache = (user) => CACHE_PREFIX + String(user?.id || user?.dni || 'anon');

export function leerCacheAlmuerzo(user) {
  try {
    return JSON.parse(localStorage.getItem(claveCache(user)) || 'null');
  } catch {
    return null;
  }
}

export function guardarCacheAlmuerzo(user, data) {
  try {
    localStorage.setItem(claveCache(user), JSON.stringify({ ...data, _ts: Date.now() }));
  } catch { /* almacenamiento lleno */ }
}

/** ¿Hay que recordarle que pida? (sistema Activo, le toca pedir y aún no envió) */
export const faltaPedir = (info) =>
  Boolean(info && info.estado === 'Activo' && info.diaActivo && info.debePedir !== false && !info.pedido);

// ------------------------------- Usuario -------------------------------
export const obtenerEstadoUsuario = () => rpc('almuerzo_estado_usuario');
export const guardarPedido = (plato) => rpc('almuerzo_guardar_pedido', { p_plato: plato });

// ------------------------------- Panel ---------------------------------
export const obtenerDashboard = () => rpc('almuerzo_dashboard');
export const obtenerPendientes = async () => (await rpc('almuerzo_pendientes')) || [];
export const actualizarConfig = (estado, dia) => rpc('almuerzo_actualizar_config', { p_estado: estado, p_dia: dia });
export const obtenerPersonas = async () => (await rpc('almuerzo_personas')) || [];
/** ¿Puede usar "Adicionar almuerzo"? SUPERADMIN o SUPERVISOR del área de RR.HH. (lo decide el servidor) */
export const puedeAdicionarAlmuerzo = async () => (await rpc('almuerzo_puede_adicionar')) === true;
export const registrarAdicional = (empleadoIds) => rpc('almuerzo_registrar_adicional', { p_empleados: empleadoIds });
/** Solo SUPERADMIN. `fecha`: día activo (YYYY-MM-DD); `registro`: fecha y hora de Lima (YYYY-MM-DDTHH:MM). */
export const registrarManual = ({ empleadoIds, plato, fecha, registro }) =>
  rpc('almuerzo_registrar_manual', { p_empleados: empleadoIds, p_plato: plato, p_fecha: fecha, p_registro: registro });

export async function enviarRecordatoriosAhora() {
  const { data, error } = await supabase.functions.invoke('recordatorio-almuerzo', { body: { origen: 'manual' } });
  if (error) {
    let detalle = error.message;
    try {
      detalle = (await error.context?.json())?.message || detalle;
    } catch { /* sin cuerpo */ }
    throw new Error(detalle || 'No se pudo enviar el recordatorio.');
  }
  if (data && data.ok === false) throw new Error(data.message || 'No se pudo enviar el recordatorio.');
  return data;
}

// ------------------------------- Menú ----------------------------------
export const obtenerMenu = (semana) => rpc('almuerzo_obtener_menu', { p_semana: semana });
export const guardarMenu = (semana, menu) => rpc('almuerzo_guardar_menu', { p_semana: semana, p_menu: menu });

// Lunes (YYYY-MM-DD) de la semana de una fecha, en hora local del dispositivo
export function lunesDe(fecha = new Date()) {
  const d = new Date(fecha.getFullYear(), fecha.getMonth(), fecha.getDate());
  const dow = (d.getDay() + 6) % 7; // 0 = lunes
  d.setDate(d.getDate() - dow);
  return fechaIso(d);
}

export function fechaIso(d) {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

export function sumarDias(iso, dias) {
  const [y, m, d] = iso.split('-').map(Number);
  return fechaIso(new Date(y, m - 1, d + dias));
}

export function fechaCorta(iso) {
  if (!iso) return '';
  const [, m, d] = String(iso).split('-');
  return `${d}/${m}`;
}

// =====================================================================================
// NOTIFICACIONES PUSH (Firebase Cloud Messaging)
// =====================================================================================
// La configuración web de Firebase y la clave VAPID son públicas (no son secretos).
const FIREBASE_CONFIG = {
  apiKey: 'AIzaSyDvZrAGZkabgRnf43s8Lml1uZaZzoR5-fg',
  authDomain: 'hco-push-7fa26.firebaseapp.com',
  projectId: 'hco-push-7fa26',
  storageBucket: 'hco-push-7fa26.firebasestorage.app',
  messagingSenderId: '602523571344',
  appId: '1:602523571344:web:286971314c6874294b7415',
};
const VAPID_KEY = 'BHVzavK0SIAQXjVg_gIuJF-u9_upII3PEW1Gmb_uAHy7IJ2ezt5p9y2o0hX2CHGEZ5N5J99AlnSdQgSCt-yigyQ';
const TOKEN_KEY = 'almuerzo_push_token_v2';
const REFRESCO_MS = 3 * 24 * 60 * 60 * 1000; // se reenvía cada 3 días para mantener "ultimo_refresh"

const scriptsCargados = new Map();
function cargarScript(src) {
  if (!scriptsCargados.has(src)) {
    scriptsCargados.set(src, new Promise((resolve, reject) => {
      const s = document.createElement('script');
      s.src = src;
      s.async = true;
      s.onload = resolve;
      s.onerror = () => {
        scriptsCargados.delete(src);
        reject(new Error('No se pudo cargar ' + src));
      };
      document.head.appendChild(s);
    }));
  }
  return scriptsCargados.get(src);
}

async function obtenerMessaging() {
  await cargarScript('/vendor/firebase/firebase-app-compat.js');
  await cargarScript('/vendor/firebase/firebase-messaging-compat.js');
  const fb = window.firebase;
  if (!fb.apps.length) fb.initializeApp(FIREBASE_CONFIG);
  return fb.messaging();
}

const conTiempo = (promesa, ms, mensaje) =>
  Promise.race([promesa, new Promise((_, rej) => setTimeout(() => rej(new Error(mensaje)), ms))]);

export function esIOS() {
  return /iPad|iPhone|iPod/.test(navigator.userAgent) ||
    (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
}

export function estaInstaladaComoApp() {
  return window.matchMedia?.('(display-mode: standalone)').matches || window.navigator.standalone === true;
}

/**
 * Situación de las notificaciones en este dispositivo:
 *   'activas'      → permiso concedido
 *   'pendiente'    → aún no se pidió permiso (se puede pedir)
 *   'bloqueadas'   → el usuario las bloqueó (hay que desbloquear en el navegador)
 *   'ios-instalar' → iPhone/iPad sin instalar en pantalla de inicio (iOS no permite push)
 *   'no-compatible'→ el navegador no soporta notificaciones push
 */
export function estadoNotificaciones() {
  if (esIOS() && !estaInstaladaComoApp()) return 'ios-instalar';
  if (!('Notification' in window) || !('serviceWorker' in navigator) || !('PushManager' in window)) return 'no-compatible';
  if (Notification.permission === 'granted') return 'activas';
  if (Notification.permission === 'denied') return 'bloqueadas';
  return 'pendiente';
}

/** Obtiene el token FCM de este dispositivo y lo guarda en Supabase (si cambió o es viejo). */
export async function registrarPushAlmuerzo({ forzar = false } = {}) {
  if (estadoNotificaciones() !== 'activas') return { ok: false, motivo: estadoNotificaciones() };

  const { data: { session } } = await supabase.auth.getSession();
  const uid = session?.user?.id;
  if (!uid) return { ok: false, motivo: 'sin-sesion' };

  const registro = await conTiempo(
    navigator.serviceWorker.ready,
    10000,
    'El service worker de la app no está listo (¿modo desarrollo?).'
  );
  const messaging = await obtenerMessaging();
  const token = await messaging.getToken({ vapidKey: VAPID_KEY, serviceWorkerRegistration: registro });
  if (!token) return { ok: false, motivo: 'sin-token' };

  let guardado = null;
  try {
    guardado = JSON.parse(localStorage.getItem(TOKEN_KEY) || 'null');
  } catch { /* caché dañada */ }

  // Se reconfirma una vez por sesión de la app: si el servidor desactivó el token, aquí se reactiva.
  const marcaSesion = `${TOKEN_KEY}:sesion`;
  const vigente = guardado && guardado.token === token && guardado.uid === uid &&
    Date.now() - guardado.ts < REFRESCO_MS && sessionStorage.getItem(marcaSesion) === token;
  if (!vigente || forzar) {
    await rpc('almuerzo_registrar_token', { p_token: token, p_user_agent: navigator.userAgent });
    localStorage.setItem(TOKEN_KEY, JSON.stringify({ token, uid, ts: Date.now() }));
    sessionStorage.setItem(marcaSesion, token);
  }
  return { ok: true, token };
}

/** Traduce el error técnico del registro push a un mensaje que explique la causa. */
export function explicarErrorPush(err) {
  const msg = String(err?.message || err || '');
  if (import.meta.env.DEV || /service worker de la app no está listo/i.test(msg)) {
    return 'La app no tiene su service worker activo. En modo desarrollo (npm run dev) no existe: prueba con la app publicada o con "npm run build" + "npm run preview".';
  }
  if (/No se pudo cargar/i.test(msg)) return 'No se pudieron cargar los archivos de Firebase. Revisa tu conexión.';
  if (/messaging\/permission-blocked|permission/i.test(msg) && /messaging/i.test(msg)) return 'El navegador bloqueó las notificaciones para esta página.';
  if (/messaging\/token-subscribe-failed|API key|PERMISSION_DENIED|403/i.test(msg)) {
    return 'Firebase rechazó el registro (clave web o API "Firebase Cloud Messaging" no habilitada). Detalle: ' + msg;
  }
  if (/push service error|AbortError|Registration failed/i.test(msg)) {
    return 'El servicio push del navegador rechazó el registro. En Brave/Opera activa "Usar servicios de Google para mensajería push" o prueba en Chrome.';
  }
  if (/sesión|JWT|auth/i.test(msg)) return 'Tu sesión expiró. Cierra sesión y vuelve a entrar.';
  return 'No se pudo registrar este dispositivo. Detalle: ' + (msg || 'error desconocido');
}

/** Pide permiso (debe llamarse desde un clic) y registra el token. */
export async function activarNotificaciones() {
  const estado = estadoNotificaciones();
  if (estado === 'ios-instalar' || estado === 'no-compatible' || estado === 'bloqueadas') return { ok: false, motivo: estado };

  const permiso = await Notification.requestPermission();
  if (permiso !== 'granted') return { ok: false, motivo: permiso === 'denied' ? 'bloqueadas' : 'pendiente' };

  return registrarPushAlmuerzo({ forzar: true });
}
