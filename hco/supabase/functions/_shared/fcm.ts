// Utilidades compartidas para enviar push por Firebase Cloud Messaging (HTTP v1).
// Las usan recordatorio-almuerzo y recordatorio-anomalias. Los tokens están en
// public.almuerzo_push_tokens (un token por dispositivo, sirve para todos los módulos).

// ---------------------------------------------------------------------------------------------
// Access token de FCM (cuenta de servicio → JWT RS256 → OAuth). Uno solo por ejecución.
// ---------------------------------------------------------------------------------------------
const b64url = (data: ArrayBuffer | Uint8Array | string) => {
  const bytes = typeof data === "string" ? new TextEncoder().encode(data) : new Uint8Array(data);
  let bin = "";
  bytes.forEach((b) => (bin += String.fromCharCode(b)));
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
};

export async function obtenerAccessTokenFcm(clientEmail: string, privateKeyPem: string) {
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
export async function enviarFcm(projectId: string, accessToken: string, token: string, data: Record<string, string>) {
  const resp = await fetch(`https://fcm.googleapis.com/v1/projects/${projectId}/messages:send`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${accessToken}` },
    body: JSON.stringify({
      message: {
        token,
        data,
        webpush: { headers: { Urgency: "high", TTL: "1800" } },
      },
    }),
  });
  const texto = await resp.text();
  return { code: resp.status, body: texto };
}

// Solo se desactiva el token si FCM dice explícitamente que ese token ya no existe.
// Un 404 "a secas" suele ser FCM_PROJECT_ID mal configurado y NO debe matar tokens válidos.
export const esTokenMuerto = (_code: number, body: string) =>
  /"UNREGISTERED"|registration-token-not-registered|not a valid FCM registration token/i.test(body);

// Resumen corto del error de FCM para guardarlo en ultimo_error
export function resumenError(code: number, body: string) {
  try {
    const e = JSON.parse(body)?.error;
    const det = (e?.details || []).map((d: { errorCode?: string }) => d?.errorCode).filter(Boolean).join(",");
    return `FCM ${code} ${e?.status || ""}${det ? " (" + det + ")" : ""}: ${e?.message || ""}`.slice(0, 300);
  } catch {
    return `FCM ${code}: ${body}`.slice(0, 300);
  }
}

// Hora de Lima (UTC-5 todo el año, sin horario de verano) para columnas "timestamp" sin zona
export const horaLima = () => new Date(Date.now() - 5 * 3600 * 1000).toISOString().replace("Z", "");

/** Lee los secretos FCM_* de la Edge Function (null si falta alguno). */
export function credencialesFcm() {
  const projectId = Deno.env.get("FCM_PROJECT_ID") || "";
  const clientEmail = Deno.env.get("FCM_CLIENT_EMAIL") || "";
  const privateKey = Deno.env.get("FCM_PRIVATE_KEY") || "";
  return projectId && clientEmail && privateKey ? { projectId, clientEmail, privateKey } : null;
}
