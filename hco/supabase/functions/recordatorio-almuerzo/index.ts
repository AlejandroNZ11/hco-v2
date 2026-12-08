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
// Access token de FCM (cuenta de servicio → JWT RS256 → OAuth). Uno solo por ejecución.
// ---------------------------------------------------------------------------------------------
const b64url = (data: ArrayBuffer | Uint8Array | string) => {
  const bytes = typeof data === "string" ? new TextEncoder().encode(data) : new Uint8Array(data);
  let bin = "";
  bytes.forEach((b) => (bin += String.fromCharCode(b)));
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
};

async function obtenerAccessTokenFcm(clientEmail: string, privateKeyPem: string) {
  const pem = privateKeyPem
    .replace(/\\n/g, "\n")
    .replace(/-----BEGIN PRIVATE KEY-----|-----END PRIVATE KEY-----|\s+/g, "")
    .replace(/^"|"$/g, "");
  const der = Uint8Array.from(atob(pem), (c) => c.charCodeAt(0));
  const key = await crypto.subtle.importKey(
    "pkcs8",
    der,
    { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
    false,
    ["sign"],
  );

  const ahora = Math.floor(Date.now() / 1000);
  const cabecera = b64url(JSON.stringify({ alg: "RS256", typ: "JWT" }));
  const claims = b64url(JSON.stringify({
    iss: clientEmail,
    scope: "https://www.googleapis.com/auth/firebase.messaging",
    aud: "https://oauth2.googleapis.com/token",
    iat: ahora,
    exp: ahora + 3600,
  }));
  const firma = await crypto.subtle.sign("RSASSA-PKCS1-v1_5", key, new TextEncoder().encode(`${cabecera}.${claims}`));
  const jwt = `${cabecera}.${claims}.${b64url(firma)}`;

  const resp = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer", assertion: jwt }),
  });
  const data = await resp.json();
  if (!resp.ok || !data.access_token) {
    throw new Error("No se pudo obtener el access token de FCM: " + JSON.stringify(data));
  }
  return data.access_token as string;
}

// Mensaje solo "data": el service worker de la app (public/push-almuerzo-sw.js) arma la notificación.
async function enviarFcm(projectId: string, accessToken: string, token: string, titulo: string, cuerpo: string, tag: string) {
  const resp = await fetch(`https://fcm.googleapis.com/v1/projects/${projectId}/messages:send`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${accessToken}` },
    body: JSON.stringify({
      message: {
        token,
        data: { title: titulo, body: cuerpo, url: URL_PEDIDOS, tag },
        webpush: { headers: { Urgency: "high", TTL: "1800" } },
      },
    }),
  });
  const texto = await resp.text();
  return { code: resp.status, body: texto };
}

// Solo se desactiva el token si FCM dice explícitamente que ese token ya no existe.
// Un 404 "a secas" suele ser FCM_PROJECT_ID mal configurado y NO debe matar tokens válidos.
const esTokenMuerto = (_code: number, body: string) =>
  /"UNREGISTERED"|registration-token-not-registered|not a valid FCM registration token/i.test(body);

// Resumen corto del error de FCM para guardarlo en ultimo_error
function resumenError(code: number, body: string) {
  try {
    const e = JSON.parse(body)?.error;
    const det = (e?.details || []).map((d: { errorCode?: string }) => d?.errorCode).filter(Boolean).join(",");
    return `FCM ${code} ${e?.status || ""}${det ? " (" + det + ")" : ""}: ${e?.message || ""}`.slice(0, 300);
  } catch {
    return `FCM ${code}: ${body}`.slice(0, 300);
  }
}

// Hora de Lima (UTC-5 todo el año, sin horario de verano) para columnas "timestamp" sin zona
const horaLima = () => new Date(Date.now() - 5 * 3600 * 1000).toISOString().replace("Z", "");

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
        const r = await enviarFcm(projectId, accessToken, item.token, titulo, cuerpo, `almuerzo-${item.fecha}`);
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
