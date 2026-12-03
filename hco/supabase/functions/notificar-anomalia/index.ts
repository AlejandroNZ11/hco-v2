// Edge Function: notificar-anomalia
// Envía los correos automáticos de Tarjetas de Anomalías por Gmail SMTP (nodemailer),
// el mismo método que ya usa la alerta crítica de MHE / PIV.
//   tipo "elevacion"   → 3ª fecha planificada (elevación) → gerente
//   tipo "riesgo_alto" → tarjeta de SEGURIDAD marcada con riesgo ALTO → equipo EHS
//
// El navegador solo manda el id de la anomalía: los datos y los destinatarios salen de aquí,
// así nadie puede usar la función para mandar correos a quien quiera.
//
// Secretos (npx supabase secrets set ...):
//   GMAIL_USER, GMAIL_APP_PASSWORD  → los mismos que usa la función de MHE (cuenta + contraseña de aplicación)
//   ANOMALIA_CORREO_GERENTE  (opcional, por defecto mescuderoantezana.cw@mmm.com)
//   ANOMALIA_CORREOS_EHS     (opcional, lista separada por comas)
//   Además, los correos de SIEMPRE se agregan a todos los envíos.

import { createClient } from "jsr:@supabase/supabase-js@2";
import nodemailer from "npm:nodemailer@6.9.10";

// Reciben SIEMPRE todos los correos de anomalías (además de los destinatarios de cada caso)
const SIEMPRE = ["aght5zz@mmm.com", "aterrones3.cw@mmm.com", "ablassanchez.cw@mmm.com"];

// Une listas sin repetir correos
const conSiempre = (lista: string[]) =>
  [...new Set([...lista, ...SIEMPRE].map((c) => c.trim().toLowerCase()).filter(Boolean))];

const GERENTE = Deno.env.get("ANOMALIA_CORREO_GERENTE") ?? "aght5zz@mmm.com";
const EHS = (Deno.env.get("ANOMALIA_CORREOS_EHS") ??
  "rvera.cw@mmm.com,ejaquebaca.cw@mmm.com,aght5zz@mmm.com")
  .split(",").map((c) => c.trim()).filter(Boolean);

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...cors, "Content-Type": "application/json" } });

const esc = (t: unknown) =>
  String(t ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

const fecha = (v: unknown) => {
  const s = String(v ?? "").slice(0, 10).split("-");
  return s.length === 3 ? `${s[2]}/${s[1]}/${s[0]}` : "-";
};

async function enviarGmail(para: string[], asunto: string, html: string, texto: string) {
  const user = (Deno.env.get("GMAIL_USER") || "3m.hco.peru@gmail.com").trim();
  const pass = (Deno.env.get("GMAIL_APP_PASSWORD") ?? "").replace(/\s+/g, "");
  if (!user || !pass) throw new Error("Faltan los secretos GMAIL_USER y/o GMAIL_APP_PASSWORD en Supabase.");

  const transporter = nodemailer.createTransport({
    host: "smtp.gmail.com",
    port: 465,
    secure: true,
    auth: { user, pass },
  });

  await transporter.sendMail({
    from: `"Sistema de Tarjetas de Anomalías" <${user}>`,
    to: para.join(", "),
    subject: asunto,
    text: texto,
    html,
  });
}

// Versión en texto plano (clientes que no muestran HTML)
const aTexto = (html: string) =>
  html
    .replace(/<\/(tr|div|p)>/g, "\n")
    .replace(/<\/td>/g, " ")
    .replace(/<[^>]+>/g, "")
    .replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"')
    .replace(/[ \t]+/g, " ")
    .replace(/\n\s*\n+/g, "\n")
    .trim();

const fila = (k: string, v: unknown) =>
  `<tr><td style="width:210px;padding:9px 12px;background:#f8fafc;border:1px solid #dbe5ef;font-size:13px;font-weight:700;color:#334155;">${esc(k)}</td>` +
  `<td style="padding:9px 12px;border:1px solid #dbe5ef;font-size:13px;color:#111827;">${esc(v)}</td></tr>`;

function plantilla(titulo: string, chip: string, chipColor: string, intro: string, filas: string, foto: string) {
  return `<table width="100%" cellpadding="0" cellspacing="0" style="background:#eef3f8;font-family:Arial,sans-serif;"><tr><td align="center" style="padding:14px;">
  <table width="100%" cellpadding="0" cellspacing="0" style="max-width:720px;background:#fff;border:1px solid #d9e2ec;border-radius:16px;overflow:hidden;">
    <tr><td style="background:#0f4c81;padding:18px 24px;">
      <div style="font-size:12px;color:#cfe2f3;font-weight:700;letter-spacing:.08em;text-transform:uppercase;">Sistema de Tarjetas de Anomalías</div>
      <div style="font-size:24px;font-weight:800;color:#fff;margin-top:6px;">${esc(titulo)}</div>
      <div style="margin-top:10px;"><span style="display:inline-block;background:${chipColor};color:#fff;font-size:12px;font-weight:800;padding:7px 12px;border-radius:999px;">${esc(chip)}</span></div>
    </td></tr>
    <tr><td style="padding:20px 24px 8px;font-size:14px;color:#475569;line-height:1.6;">${intro}</td></tr>
    <tr><td style="padding:8px 24px;"><table width="100%" cellpadding="0" cellspacing="0" style="border-collapse:collapse;">${filas}</table></td></tr>
    ${foto ? `<tr><td style="padding:14px 24px;"><a href="${esc(foto)}" style="display:inline-block;background:#0f4c81;color:#fff;text-decoration:none;font-size:13px;font-weight:700;padding:10px 16px;border-radius:8px;">Ver foto inicial</a></td></tr>` : ""}
    <tr><td style="padding:16px 24px 22px;font-size:12px;color:#64748b;">Correo enviado automáticamente desde HCO – Tarjetas de Anomalías.</td></tr>
  </table></td></tr></table>`;
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  if (req.method !== "POST") return json({ error: "Método no permitido" }, 405);

  try {
    const supabase = createClient(
      Deno.env.get("SUPABASE_URL")!,
      Deno.env.get("SUPABASE_ANON_KEY")!,
      { global: { headers: { Authorization: req.headers.get("Authorization") ?? "" } } },
    );
    const { data: { user } } = await supabase.auth.getUser();
    if (!user) return json({ error: "No autorizado" }, 401);

    const { tipo, id } = await req.json();
    if (!id || (tipo !== "elevacion" && tipo !== "riesgo_alto")) return json({ error: "Datos inválidos" }, 400);

    const { data: a, error } = await supabase.from("tarjetas_anomalias").select("*").eq("id", id).maybeSingle();
    if (error || !a) return json({ error: "Anomalía no encontrada" }, 404);

    const base =
      fila("ID Anomalía", a.id_anomalia) +
      fila("Tipo de tarjeta", a.tipo_tarjeta) +
      fila("Reason Code", `${a.reason_code ?? ""} ${a.descripcion_reason ? "– " + a.descripcion_reason : ""}`) +
      fila("Descripción", a.descripcion) +
      fila("Ubicación / Zona", `${a.ubicacion ?? "-"} / ${a.zona_asignada ?? "-"}`) +
      fila("Responsable de cierre", a.responsable_cierre || a.usuario_asignado) +
      fila("Fecha de registro", fecha(a.fecha_registro));

    if (tipo === "elevacion") {
      if (!a.tercera_fecha_planificada_elevacion) return json({ error: "La anomalía no tiene 3ª fecha" }, 400);
      if (a.correo_elevacion_enviado) return json({ ok: true, yaEnviado: true });

      const html = plantilla(
        "Elevación de anomalía",
        "3ª FECHA PLANIFICADA",
        "#b45309",
        "Buen día. La siguiente anomalía superó su <b>segunda fecha planificada</b> y fue reprogramada por tercera vez, por lo que se eleva a gerencia.",
        base +
          fila("1ª fecha planificada", fecha(a.fecha_planificada)) +
          fila("2ª fecha planificada", fecha(a.segunda_fecha_planificada)) +
          fila("Comentario 2ª fecha", a.comentario_segunda_fecha_planificada) +
          fila("3ª fecha (elevación)", fecha(a.tercera_fecha_planificada_elevacion)) +
          fila("Comentario elevación", a.comentario_tercera_fecha_planificada_elevacion),
        a.foto_inicial,
      );
      await enviarGmail(conSiempre([GERENTE]), `[ELEVACIÓN] Anomalía ${a.id_anomalia} – 3ª fecha planificada`, html, aTexto(html));
      await supabase.from("tarjetas_anomalias").update({ correo_elevacion_enviado: true }).eq("id", id);
      return json({ ok: true });
    }

    // riesgo_alto
    if (String(a.nivel_riesgo).toUpperCase() !== "ALTO") return json({ error: "La anomalía no es de riesgo ALTO" }, 400);
    const html = plantilla(
      "Alerta EHS",
      "RIESGO ALTO",
      "#d32f2f",
      "Buen día, equipo EHS. Se identificó una anomalía con <b>nivel de riesgo alto</b> que requiere revisión.",
      base,
      a.foto_inicial,
    );
    await enviarGmail(conSiempre(EHS), `[ALERTA EHS] Anomalía de riesgo ALTO – ${a.id_anomalia}`, html, aTexto(html));
    return json({ ok: true });
  } catch (e) {
    console.error("notificar-anomalia:", e);
    return json({ error: (e as Error).message }, 500);
  }
});
