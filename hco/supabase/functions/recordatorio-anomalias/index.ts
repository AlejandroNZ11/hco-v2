// Edge Function: recordatorio-anomalias
// Push "Diego, tienes 4 tarjetas de anomalías a tu nombre (2 atrasadas)" a cada responsable_cierre
// con tarjetas pendientes (ANOMALIA, EN PROCESO, FUTURO, ATRASADO).
//
// La llama pg_cron cada hora de 8:00 a.m. a 6:00 p.m. Lima, lunes a sábado
// (public.anomalias_disparar_recordatorios, ver supabase/sql/anomalias_recordatorios.sql)
// con la cabecera x-cron-secret = vault 'almuerzo_cron_secret'.
//
// Secretos: los mismos FCM_PROJECT_ID, FCM_CLIENT_EMAIL, FCM_PRIVATE_KEY de recordatorio-almuerzo.

import { createClient } from "jsr:@supabase/supabase-js@2";
import {
  credencialesFcm,
  enviarFcm,
  esTokenMuerto,
  horaLima,
  obtenerAccessTokenFcm,
  resumenError,
} from "../_shared/fcm.ts";

const URL_TRACKING = "/anomalias/tracking";
const CONCURRENCIA = 10;

const SUPABASE_URL = Deno.env.get("SUPABASE_URL")!;
const SERVICE_ROLE = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

const plural = (n: number, uno: string, varios: string) => `${n} ${n === 1 ? uno : varios}`;

function mensaje(nombre: string, total: number, atrasadas: number) {
  // nombre en empleados: "Apellidos, Nombres" → primer nombre
  const primerNombre = String(nombre || "").split(",").pop()?.trim().split(/\s+/)[0] || "";
  const saludo = primerNombre ? `${primerNombre}, tienes` : "Tienes";
  const extra = atrasadas > 0 ? ` (${plural(atrasadas, "atrasada", "atrasadas")})` : "";
  return `${saludo} ${plural(total, "tarjeta de anomalía", "tarjetas de anomalías")} a tu nombre${extra}. Ciérralas en HCO.`;
}

Deno.serve(async (req) => {
  if (req.method !== "POST") return json({ ok: false, message: "Método no permitido" }, 405);

  const admin = createClient(SUPABASE_URL, SERVICE_ROLE, { auth: { persistSession: false } });

  // 1. Solo pg_cron (secreto del vault)
  const cabeceraCron = req.headers.get("x-cron-secret") || "";
  if (!cabeceraCron) return json({ ok: false, message: "No autorizado" }, 401);
  const { data: esCron } = await admin.rpc("almuerzo_cron_secreto_ok", { p_secreto: cabeceraCron });
  if (esCron !== true) return json({ ok: false, message: "No autorizado" }, 401);

  // 2. Destinatarios: dispositivos activos de responsables con tarjetas pendientes
  const { data: destinos, error: errDestinos } = await admin.rpc("anomalias_tokens_pendientes");
  if (errDestinos) return json({ ok: false, message: errDestinos.message }, 500);

  const lista = (destinos || []) as { token: string; empleado_id: string; nombre: string; total: number; atrasadas: number }[];
  if (!lista.length) {
    return json({ ok: true, enviados: 0, personas: 0, message: "Nadie con tarjetas pendientes y notificaciones activas." });
  }

  const cred = credencialesFcm();
  if (!cred) return json({ ok: false, message: "Faltan los secretos FCM_PROJECT_ID / FCM_CLIENT_EMAIL / FCM_PRIVATE_KEY" }, 500);

  let accessToken: string;
  try {
    accessToken = await obtenerAccessTokenFcm(cred.clientEmail, cred.privateKey);
  } catch (e) {
    return json({ ok: false, message: String(e) }, 500);
  }

  // 3. Envío en paralelo
  let enviados = 0;
  const okTokens: string[] = [];
  const muertos: { token: string; error: string }[] = [];
  const fallidos: { token: string; error: string }[] = [];
  let i = 0;

  async function trabajador() {
    while (i < lista.length) {
      const item = lista[i++];
      try {
        const r = await enviarFcm(cred!.projectId, accessToken, item.token, {
          title: "Tarjetas de anomalías pendientes",
          body: mensaje(item.nombre, item.total, item.atrasadas),
          url: URL_TRACKING,
          tag: "anomalias-pendientes", // la nueva reemplaza a la de la hora anterior
          icon: "/img/pwa-192x192.png",
        });
        if (r.code >= 200 && r.code < 300) {
          enviados++;
          okTokens.push(item.token);
        } else if (esTokenMuerto(r.code, r.body)) {
          muertos.push({ token: item.token, error: resumenError(r.code, r.body) });
        } else {
          fallidos.push({ token: item.token, error: resumenError(r.code, r.body) });
        }
      } catch (e) {
        fallidos.push({ token: item.token, error: String(e).slice(0, 300) });
      }
    }
  }

  await Promise.all(Array.from({ length: Math.min(CONCURRENCIA, lista.length) }, trabajador));

  // 4. Mantenimiento de tokens (misma tabla que almuerzos)
  await Promise.all([
    ...muertos.map((m) =>
      admin.from("almuerzo_push_tokens").update({ activo: false, ultimo_error: m.error }).eq("token", m.token)
    ),
    ...fallidos.map((f) =>
      admin.from("almuerzo_push_tokens").update({ ultimo_error: f.error }).eq("token", f.token)
    ),
    okTokens.length
      ? admin.from("almuerzo_push_tokens").update({ ultimo_envio: horaLima(), ultimo_error: null }).in("token", okTokens)
      : Promise.resolve(),
  ]);

  const personas = new Set(lista.map((x) => x.empleado_id)).size;
  return json({
    ok: true,
    personas,
    tokens: lista.length,
    enviados,
    desactivados: muertos.length,
    errores: fallidos.length,
    message: `Recordatorio de anomalías enviado a ${enviados} dispositivo(s) de ${personas} persona(s).` +
      (fallidos.length ? ` ${fallidos.length} con error: ${fallidos[0].error}` : ""),
  });
});
