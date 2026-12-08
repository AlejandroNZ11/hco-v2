// Edge Function: recordatorio-almuerzo
// Envía el push "No has enviado tu almuerzo del <día>" a quienes aún no enviaron su pedido
// (reemplaza a enviarRecordatoriosAlmuerzoPendientes_ del Apps Script).
//
// Quién la llama:
//   · pg_cron cada 30 min (public.almuerzo_disparar_recordatorios) con la cabecera x-cron-secret.
//     Solo se dispara si el sistema está Activo (14:00 → 08:00).
//   · El botón "Enviarles recordatorio" del panel (usuario SUPERADMIN o SUPERVISOR con sesión).
//
// Secretos (Dashboard → Edge Functions → Secrets):
//   FCM_PROJECT_ID, FCM_CLIENT_EMAIL, FCM_PRIVATE_KEY → los mismos del Apps Script (Script Properties)
//   ALMUERZO_CRON_SECRET → el valor de vault 'almuerzo_cron_secret' (ver supabase/sql/almuerzos.sql)
//
// Tokens que FCM rechaza (UNREGISTERED / token inválido) se desactivan solos.

import { createClient } from "jsr:@supabase/supabase-js@2";
import { enviarFcm, esTokenMuerto, horaLima, obtenerAccessTokenFcm, resumenError } from "../_shared/fcm.ts";

const URL_PEDIDOS = "/almuerzos/pedidos";
const CONCURRENCIA = 10;

const SUPABASE_URL = Deno.env.get("SUPABASE_URL")!;
const SERVICE_ROLE = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
const ANON_KEY = Deno.env.get("SUPABASE_ANON_KEY")!;

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type, x-cron-secret",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...cors, "Content-Type": "application/json" } });


// ---------------------------------------------------------------------------------------------

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  if (req.method !== "POST") return json({ ok: false, message: "Método no permitido" }, 405);

  const admin = createClient(SUPABASE_URL, SERVICE_ROLE, { auth: { persistSession: false } });

  // 1. ¿Quién llama? cron (secreto) o un gestor con sesión
  const secretoCron = Deno.env.get("ALMUERZO_CRON_SECRET") || "";
  const cabeceraCron = req.headers.get("x-cron-secret") || "";
  let origen = "cron";

  // Válido si coincide con ALMUERZO_CRON_SECRET o, si no, con el secreto guardado en el vault
  let esCron = !!cabeceraCron && !!secretoCron && cabeceraCron === secretoCron;
  if (!esCron && cabeceraCron) {
    const { data: ok } = await admin.rpc("almuerzo_cron_secreto_ok", { p_secreto: cabeceraCron });
    esCron = ok === true;
  }

  if (!esCron) {
    const authHeader = req.headers.get("Authorization") || "";
    if (!authHeader.startsWith("Bearer ")) return json({ ok: false, message: "No autorizado" }, 401);

    const usuario = createClient(SUPABASE_URL, ANON_KEY, {
      global: { headers: { Authorization: authHeader } },
      auth: { persistSession: false },
    });
    const { data: esGestor, error } = await usuario.rpc("almuerzo_es_gestor");
    if (error || esGestor !== true) return json({ ok: false, message: "Solo SUPERADMIN o SUPERVISOR" }, 403);
    origen = "manual";
  }

  // 2. Destinatarios: tokens activos de quienes no enviaron (vacío si el sistema está Inactivo)
  const { data: destinos, error: errDestinos } = await admin.rpc("almuerzo_tokens_pendientes");
  if (errDestinos) return json({ ok: false, message: errDestinos.message }, 500);

  const lista = (destinos || []) as { token: string; empleado_id: string; nombre: string; fecha: string; dia: string }[];
  if (!lista.length) {
    return json({ ok: true, origen, enviados: 0, personas: 0, message: "No hay pendientes con notificaciones activas (o el sistema está inactivo)." });
  }

  const projectId = Deno.env.get("FCM_PROJECT_ID") || "";
  const clientEmail = Deno.env.get("FCM_CLIENT_EMAIL") || "";
  const privateKey = Deno.env.get("FCM_PRIVATE_KEY") || "";
  if (!projectId || !clientEmail || !privateKey) {
    return json({ ok: false, message: "Faltan los secretos FCM_PROJECT_ID / FCM_CLIENT_EMAIL / FCM_PRIVATE_KEY" }, 500);
  }

  let accessToken: string;
  try {
    accessToken = await obtenerAccessTokenFcm(clientEmail, privateKey);
  } catch (e) {
    return json({ ok: false, message: String(e) }, 500);
  }

  // 3. Envío en paralelo (de a CONCURRENCIA)
  const [, mes, dd] = String(lista[0].fecha).split("-");
  const fechaCorta = `${dd}/${mes}`;
  const titulo = "Recordatorio de almuerzo";

  let enviados = 0;
  const muertos: { token: string; error: string }[] = [];
  const fallidos: { token: string; error: string }[] = [];
  const okTokens: string[] = [];
  const errores: { nombre: string; code: number; body: string }[] = [];
  let i = 0;

  async function trabajador() {
    while (i < lista.length) {
      const item = lista[i++];
      const primerNombre = String(item.nombre || "").split(",").pop()?.trim().split(/\s+/)[0] || "";
      const cuerpo = `${primerNombre ? primerNombre + ", n" : "N"}o has enviado tu almuerzo del ${item.dia} ${fechaCorta}. Regístralo antes de las 8:00 a.m.`;
      try {
        const r = await enviarFcm(projectId, accessToken, item.token, {
          title: titulo, body: cuerpo, url: URL_PEDIDOS, tag: `almuerzo-${item.fecha}`,
        });
        if (r.code >= 200 && r.code < 300) {
          enviados++;
          okTokens.push(item.token);
        } else if (esTokenMuerto(r.code, r.body)) {
          muertos.push({ token: item.token, error: resumenError(r.code, r.body) });
        } else {
          const error = resumenError(r.code, r.body);
          fallidos.push({ token: item.token, error });
          errores.push({ nombre: item.nombre, code: r.code, body: error });
        }
      } catch (e) {
        errores.push({ nombre: item.nombre, code: 0, body: String(e).slice(0, 300) });
      }
    }
  }

  await Promise.all(Array.from({ length: Math.min(CONCURRENCIA, lista.length) }, trabajador));

  // 4. Mantenimiento de tokens
  // Se guarda el error real de FCM de cada token (para diagnosticar desde la tabla)
  await Promise.all([
    ...muertos.map((m) =>
      admin.from("almuerzo_push_tokens").update({ activo: false, ultimo_error: m.error }).eq("token", m.token)
    ),
    ...fallidos.map((f) =>
      admin.from("almuerzo_push_tokens").update({ ultimo_error: f.error }).eq("token", f.token)
    ),
  ]);
  if (okTokens.length) {
    await admin.from("almuerzo_push_tokens")
      .update({ ultimo_envio: horaLima(), ultimo_error: null })
      .in("token", okTokens);
  }

  const personas = new Set(lista.map((x) => x.empleado_id)).size;

  return json({
    ok: true,
    origen,
    dia: lista[0].dia,
    personas,
    tokens: lista.length,
    enviados,
    desactivados: muertos.length,
    errores,
    proyectoFcm: projectId,
    message: `Recordatorio enviado a ${enviados} dispositivo(s) de ${personas} persona(s).` +
      (muertos.length ? ` ${muertos.length} dispositivo(s) ya no existen y se desactivaron.` : "") +
      (errores.length ? ` ${errores.length} con error: ${errores[0].body}` : ""),
  });
});
