// Edge Function: reporte-diario-anomalias
// Reporte "Revisión de Anomalías dd/MM/yyyy" (reemplaza al Apps Script RD_enviarCorreoDiario10AM).
// Lo dispara pg_cron de lunes a viernes a las 10:00 de Lima (ver supabase/sql/reporte_diario_anomalias.sql).
//
// Qué incluye: tarjetas SEGURIDAD / OPERACION / NO CONFORME en estado EN PROCESO o ATRASADO cuya
// fecha planificada vigente (3ª ?? 2ª ?? 1ª) ya pasó (Atrasado) o vence entre hoy y hoy + DIAS_EN_PROCESO
// (En proceso). MANTENIMIENTO queda fuera.
//
// Responsable de cada tarjeta (en este orden, el primero que tenga):
//   1) responsable_cierre  2) usuario_asignado (dueño de la zona)  3) usuario_registro
//
// A quién va:
//   - Lista base (secreto ANOMALIA_CORREOS_REPORTE, separada por comas) + SIEMPRE.
//   - Por cada tarjeta del reporte (atrasada o en proceso), según empleados.tipo del responsable:
//       WHITE → el propio responsable (correo_3m y correo_ceva, si está "Activo").
//       BLUE  → su JEFE DIRECTO (empleados.jefe_directo_id), si está "Activo". El Blue no sale.
//     Un mismo jefe de varios Blue sale una sola vez. Sin correo / inactivo / sin jefe → fila de alerta.
//
// Seguridad: la función no usa JWT; solo responde si llega la cabecera x-cron-secret igual al
// secreto REPORTE_ANOMALIAS_CRON_SECRET.
//
// Secretos (npx supabase secrets set ...):
//   GMAIL_USER, GMAIL_APP_PASSWORD     → los mismos de las otras funciones de correo
//   REPORTE_ANOMALIAS_CRON_SECRET      → texto largo aleatorio (el mismo que se guarda en Vault)
//   ANOMALIA_CORREOS_REPORTE           → (opcional) lista base de destinatarios
//
// Cuerpo opcional (JSON):
//   { "forzar": true }                          → envía aunque sea sábado/domingo
//   { "soloA": ["correo@x.com"], "forzar": true } → prueba: envía SOLO a esos correos
//   { "soloGenerar": true }                     → NO envía: devuelve asunto, html, texto y destinatarios
//                                                 para que lo envíe Apps Script (MailApp) desde la cuenta corporativa

import { createClient } from "jsr:@supabase/supabase-js@2";
import nodemailer from "npm:nodemailer@6.9.10";

const TZ = "America/Lima";

const LISTA_BASE_DEFECTO =
  //  BPE
  "aterrones3.cw@mmm.com,ablassanchez.cw@mmm.com,apicon.cw@mmm.com,evallejosalegre.cw@mmm.com,jcelis.cw@mmm.com," +
  //  inbound 
  "kleguia.cw@mmm.com,achoque.cw@mmm.com,jhuarcaya.cw@mmm.com,pveliz.cw@mmm.com," +
  // labeling
  "apacostamoreno.cw@mmm.com,lruiz-ceva.cw@mmm.com," +
  // Calidad
  "jmendoza.cw@mmm.com,jvasquez3.cw@mmm.com,pprivera.cw@mmm.com," + 
  // laboratorio
  "yramirez2.cw@mmm.com,lgarcialondona.cw@mmm.com," +
  // outbound
  "bhuamani.cw@mmm.com,fmeza-ceva.cw@mmm.com,ejaquebaca.cw@mmm.com,jflores5.cw@mmm.com," +
  // DISTRIBUCION
  "ahuaranca-ceva.cw@mmm.com,rquispe.cw@mmm.com,lsasari.cw@mmm.com,vmiranda-ceva.cw@mmm.com,clau3.cw@mmm.com,";

// Reciben SIEMPRE todos los correos de anomalías (además de los destinatarios de cada caso)
const SIEMPRE = ["aght5zz@mmm.com", "aterrones3.cw@mmm.com", "ablassanchez.cw@mmm.com"];

const separarCorreos = (texto: string) =>
  texto.split(/[,;\s]+/).map((c) => c.trim().toLowerCase()).filter((c) => c.includes("@"));

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

const esc = (t: unknown) =>
  String(t ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");

const normalizar = (t: unknown) =>
  String(t ?? "").toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/\s+/g, " ").trim();

// yyyy-MM-dd de hoy en Lima
const hoyLima = () =>
  new Intl.DateTimeFormat("en-CA", { timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());

// Cuántos días hacia adelante entran como "En proceso" (0 = hoy, 2 = hoy, mañana y pasado)
const DIAS_EN_PROCESO = 2;

// Suma días a una fecha yyyy-MM-dd
const sumarDias = (ymd: string, dias: number) => {
  const d = new Date(ymd + "T00:00:00Z");
  d.setUTCDate(d.getUTCDate() + dias);
  return d.toISOString().slice(0, 10);
};

const diaSemanaLima = () =>
  new Intl.DateTimeFormat("en-US", { timeZone: TZ, weekday: "short" }).format(new Date()); // Mon..Sun

const ddmmyyyy = (ymd: string | null | undefined) => {
  const p = String(ymd ?? "").slice(0, 10).split("-");
  return p.length === 3 ? `${p[2]}/${p[1]}/${p[0]}` : "-";
};

type TipoKey = "seguridad" | "operacion" | "noConformidad";

const tipoKey = (tipo: unknown): TipoKey | "" => {
  const t = normalizar(tipo);
  if (t === "seguridad") return "seguridad";
  if (t === "operacion") return "operacion";
  if (t === "no conforme" || t === "no conformidad" || t.replace(/\s/g, "") === "noconformidad") return "noConformidad";
  return "";
};

const TIPO_LABEL: Record<TipoKey, string> = {
  seguridad: "SEGURIDAD",
  operacion: "OPERACIÓN",
  noConformidad: "NO CONFORMIDAD",
};

interface Anomalia {
  id_anomalia: string | null;
  tipo_tarjeta: string | null;
  ubicacion: string | null;
  zona_asignada: string | null;
  descripcion: string | null;
  estado: string | null;
  responsable_cierre: string | null;
  responsable_cierre_id: string | null;
  usuario_asignado: string | null;
  usuario_asignado_id: string | null;
  usuario_registro: string | null;
  usuario_registro_id: string | null;
  fecha_planificada: string | null;
  segunda_fecha_planificada: string | null;
  tercera_fecha_planificada_elevacion: string | null;
}

interface Item {
  idAnomalia: string;
  tipo: TipoKey;
  ubicacion: string;
  zona: string;
  descripcion: string;
  responsable: string;
  responsableId: string;
  fechaPlan: string; // yyyy-MM-dd
  atrasado: boolean;
}

interface Lider {
  jefe: string; // nombre de la persona
  rol: string; // "Responsable" o "Jefe directo de …"
  correos: string[]; // correo_3m y/o correo_ceva; vacío = falta correo / inactivo / sin jefe
  motivo?: string;
}

/* ════════════════════════════ HTML ════════════════════════════ */
// Diseño con la paleta de Tailwind y componentes estilo Bootstrap 5 (card, badge, table-striped,
// list-group). Todo va en estilos inline y tablas: Outlook y Gmail ignoran las clases y los <style>.

const FUENTE = "'Segoe UI',Roboto,'Helvetica Neue',Arial,sans-serif";
const F = `font-family:${FUENTE};`;

// Paleta (Tailwind)
const C = {
  fondo: "#f1f5f9", // slate-100
  borde: "#e2e8f0", // slate-200
  bordeSuave: "#f1f5f9",
  texto: "#0f172a", // slate-900
  texto2: "#334155", // slate-700
  muted: "#64748b", // slate-500
  cabecera: "#0f172a",
  zebra: "#f8fafc", // slate-50
};

type Tono = { fg: string; bg: string; borde: string };
const TONO = {
  rojo: { fg: "#b91c1c", bg: "#fef2f2", borde: "#fecaca" } as Tono,
  ambar: { fg: "#b45309", bg: "#fffbeb", borde: "#fde68a" } as Tono,
  azul: { fg: "#1d4ed8", bg: "#eff6ff", borde: "#bfdbfe" } as Tono,
  verde: { fg: "#15803d", bg: "#f0fdf4", borde: "#bbf7d0" } as Tono,
  rosa: { fg: "#be185d", bg: "#fdf2f8", borde: "#fbcfe8" } as Tono,
  gris: { fg: "#475569", bg: "#f8fafc", borde: "#e2e8f0" } as Tono,
};

const TONO_TIPO: Record<TipoKey, Tono> = {
  seguridad: TONO.verde,
  operacion: TONO.azul,
  noConformidad: TONO.rosa,
};

const TIPO_TITULO: Record<TipoKey, string> = {
  seguridad: "Seguridad",
  operacion: "Operación",
  noConformidad: "No conformidad",
};

// Badge "subtle" de Bootstrap 5 (fondo claro, letra y borde de color)
const badge = (texto: string, t: Tono, size = 11) =>
  `<span style="${F}display:inline-block;background-color:${t.bg};color:${t.fg};border:1px solid ${t.borde};border-radius:6px;padding:3px 10px;font-size:${size}px;line-height:16px;font-weight:700;white-space:nowrap;">${esc(texto)}</span>`;

const diasEntre = (desde: string, hasta: string) =>
  Math.round((Date.parse(hasta + "T00:00:00Z") - Date.parse(desde + "T00:00:00Z")) / 86400000);

const condicionFecha = (fechaPlan: string, hoy: string) => {
  const d = diasEntre(hoy, fechaPlan);
  if (d < 0) return { texto: `${-d} día${d === -1 ? "" : "s"} vencido`, color: TONO.rojo.fg };
  if (d === 0) return { texto: "Vence hoy", color: TONO.ambar.fg };
  if (d === 1) return { texto: "Vence mañana", color: TONO.azul.fg };
  return { texto: `En ${d} días`, color: TONO.azul.fg };
};

// Tarjeta KPI (card con borde superior de color)
const kpi = (titulo: string, valor: number, color: string, sub: string) =>
  `<td class="kpi" width="33%" valign="top" style="padding:0 6px;">
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="border-collapse:separate;">
      <tr><td bgcolor="#ffffff" style="background-color:#ffffff;border:1px solid ${C.borde};border-top:4px solid ${color};border-radius:12px;padding:16px 18px;">
        <div style="${F}font-size:11px;line-height:14px;font-weight:700;letter-spacing:1.2px;color:${C.muted};text-transform:uppercase;">${esc(titulo)}</div>
        <div style="${F}font-size:34px;line-height:40px;font-weight:800;color:${color};padding-top:6px;">${valor}</div>
        <div style="${F}font-size:12px;line-height:16px;color:${C.muted};">${esc(sub)}</div>
      </td></tr>
    </table>
  </td>`;

// Cabecera de tabla: azul marino con esquinas redondeadas (mismo estilo de las tablas de la app)
const CAB = "#23406e";
const th = (t: string, w: string, pos: "ini" | "med" | "fin" = "med") => {
  const radio = pos === "ini" ? "border-radius:8px 0 0 8px;" : pos === "fin" ? "border-radius:0 8px 8px 0;" : "";
  return `<th width="${w}" align="left" bgcolor="${CAB}" style="${F}width:${w};padding:12px 12px;background-color:${CAB};${radio}font-size:11px;line-height:14px;font-weight:800;letter-spacing:.8px;text-transform:uppercase;color:#ffffff;text-align:left;white-space:nowrap;">${esc(t)}</th>`;
};

// Celda: en celular se vuelve bloque y muestra su etiqueta (span.lbl, oculta en escritorio)
const celda = (etiquetaMovil: string, contenido: string) =>
  `<td class="cel" valign="top" style="${F}padding:10px 12px;border-bottom:1px solid ${C.bordeSuave};background-color:#ffffff;font-size:13px;line-height:19px;color:${C.texto2};text-align:left;word-break:break-word;"><span class="lbl" style="display:none;mso-hide:all;font-size:10px;line-height:14px;font-weight:700;letter-spacing:.6px;text-transform:uppercase;color:${C.muted};">${esc(etiquetaMovil)}</span>${contenido}</td>`;

// Card de sección (card-header + table-striped)
function tablaSeccion(tipo: TipoKey, atrasado: boolean, subtitulo: string, items: Item[], hoy: string) {
  if (!items.length) return "";
  const tonoEstado = atrasado ? TONO.rojo : TONO.azul;

  const filas = items
    .map((it, i) => {
      const cond = condicionFecha(it.fechaPlan, hoy);
      return `<tr class="fila">
        ${celda("ID", `<span style="font-family:Consolas,'Courier New',monospace;font-weight:700;color:${C.texto};white-space:nowrap;">${esc(it.idAnomalia)}</span>`)}
        ${celda("Ubicación", `<div style="font-weight:600;color:${C.texto};">${esc(it.ubicacion || "-")}</div><div style="font-size:12px;color:${C.muted};">${esc(it.zona || "")}</div>`)}
        ${celda("Descripción", esc(it.descripcion || "-"))}
        ${celda("Responsable", esc(it.responsable || "-"))}
        ${celda("Fecha plan", `<div style="font-weight:600;color:${C.texto};white-space:nowrap;">${ddmmyyyy(it.fechaPlan)}</div><div style="font-size:12px;font-weight:700;color:${cond.color};white-space:nowrap;">${esc(cond.texto)}</div>`)}
      </tr>`;
    })
    .join("");

  return `<tr><td class="px" style="padding:0 28px 20px;">
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="border-collapse:separate;border:1px solid ${C.borde};border-radius:12px;overflow:hidden;">
      <tr><td bgcolor="#ffffff" style="background-color:#ffffff;padding:14px 16px;border-left:4px solid ${tonoEstado.fg};">
        <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0"><tr>
          <td valign="middle">
            ${badge(TIPO_LABEL[tipo], TONO_TIPO[tipo])}&nbsp;
            ${badge(atrasado ? "Atrasado" : "En proceso", tonoEstado)}
            <div style="${F}padding-top:8px;font-size:15px;line-height:20px;font-weight:700;color:${C.texto};">Tarjetas de ${TIPO_TITULO[tipo].toLowerCase()} ${atrasado ? "atrasadas" : "en proceso"}</div>
            ${subtitulo ? `<div style="${F}font-size:12px;line-height:16px;color:${C.muted};padding-top:2px;">${esc(subtitulo)}</div>` : ""}
          </td>
          <td valign="middle" align="right" width="60">
            <table role="presentation" cellpadding="0" cellspacing="0" border="0" align="right" style="border-collapse:separate;"><tr>
              <td bgcolor="${tonoEstado.fg}" align="center" width="32" height="32" style="${F}width:32px;height:32px;background-color:${tonoEstado.fg};color:#ffffff;border-radius:16px;font-size:14px;line-height:32px;font-weight:800;text-align:center;">${items.length}</td>
            </tr></table>
          </td>
        </tr></table>
      </td></tr>
      <tr><td class="tablawrap" style="padding:0 12px 12px;">
        <table role="presentation" class="tabla" width="100%" cellpadding="0" cellspacing="0" border="0" style="border-collapse:separate;border-spacing:0;table-layout:fixed;width:100%;">
          <tr class="cab">${th("ID", "11%", "ini")}${th("Ubicación", "18%")}${th("Descripción", "32%")}${th("Responsable", "20%")}${th("Fecha plan", "19%", "fin")}</tr>
          ${filas}
        </table>
      </td></tr>
    </table>
  </td></tr>`;
}

function construirHtml(p: {
  hoy: string;
  fechaReporte: string;
  fechaLimite: string;
  resumen: { atrasado: number; enProceso: number; vencenHoy: number };
  grupos: Record<"atrasado" | "enProceso", Record<TipoKey, Item[]>>;
  lideres: Lider[];
}) {
  const { hoy, fechaReporte, fechaLimite, resumen, grupos, lideres } = p;
  const tipos: TipoKey[] = ["seguridad", "operacion", "noConformidad"];

  const fechaLarga = (() => {
    const t = new Intl.DateTimeFormat("es-PE", { timeZone: "UTC", weekday: "long", day: "numeric", month: "long", year: "numeric" })
      .format(new Date(hoy + "T12:00:00Z"));
    return t.charAt(0).toUpperCase() + t.slice(1);
  })();

  // Líderes (list-group)
  const lideresHtml = lideres.length
    ? lideres
        .map((l, i) => {
          const ultimo = i === lideres.length - 1;
          const borde = ultimo ? "" : `border-bottom:1px solid ${C.bordeSuave};`;
          return l.correos.length
            ? `<tr><td style="${F}padding:10px 14px;${borde}font-size:13px;line-height:18px;color:${C.texto};">
                 <b>${esc(l.jefe)}</b> <span style="color:${C.muted};font-size:12px;">· ${esc(l.rol)}</span><br>${l.correos.map((c) => `<a href="mailto:${esc(c)}" style="color:#2563eb;text-decoration:none;font-size:12px;">${esc(c)}</a>`).join(` <span style="color:${C.muted};font-size:12px;">·</span> `)}
               </td></tr>`
            : `<tr><td bgcolor="${TONO.rojo.bg}" style="${F}padding:10px 14px;${borde}background-color:${TONO.rojo.bg};font-size:13px;line-height:18px;color:${TONO.rojo.fg};">
                 <b>⚠️ ${esc(l.jefe)}</b> <span style="font-size:12px;">· ${esc(l.rol)}</span><br><span style="font-size:12px;">${esc(l.motivo ?? "sin correo")}</span>
               </td></tr>`;
        })
        .join("")
    : `<tr><td style="${F}padding:12px 14px;font-size:13px;color:${TONO.verde.fg};background-color:${TONO.verde.bg};">✓ No hay tarjetas atrasadas ni por vencer: no hay responsables a quienes avisar.</td></tr>`;

  let secciones = "";
  for (const t of tipos) secciones += tablaSeccion(t, true, t === "operacion" ? "Sin afectación al Radar QHSE" : "", grupos.atrasado[t], hoy);
  for (const t of tipos) secciones += tablaSeccion(t, false, `Vencen del ${fechaReporte} al ${fechaLimite}`, grupos.enProceso[t], hoy);

  if (!secciones) {
    secciones = `<tr><td class="px" style="padding:0 28px 20px;">
      <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="border-collapse:separate;"><tr>
        <td bgcolor="${TONO.verde.bg}" style="${F}background-color:${TONO.verde.bg};border:1px solid ${TONO.verde.borde};border-radius:12px;padding:16px 18px;font-size:14px;line-height:21px;color:${TONO.verde.fg};">
          <b>✓ Todo al día.</b> No hay tarjetas de seguridad, operación o no conformidad atrasadas ni por vencer hasta el ${esc(fechaLimite)}.
        </td>
      </tr></table>
    </td></tr>`;
  }

  return `<!DOCTYPE html>
<html lang="es" xmlns="http://www.w3.org/1999/xhtml" xmlns:o="urn:schemas-microsoft-com:office:office">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="color-scheme" content="light">
<meta name="supported-color-schemes" content="light">
<meta name="x-apple-disable-message-reformatting">
<title>Revisión de Anomalías ${esc(fechaReporte)}</title>
<!--[if gte mso 9]><xml><o:OfficeDocumentSettings><o:PixelsPerInch>96</o:PixelsPerInch></o:OfficeDocumentSettings></xml><![endif]-->
<style>
  table, td { mso-table-lspace:0pt; mso-table-rspace:0pt; }
  @media only screen and (max-width:640px) {
    .wrap { padding:8px !important; }
    .px { padding-left:14px !important; padding-right:14px !important; }
    .kpi { display:block !important; width:100% !important; padding:0 0 10px 0 !important; box-sizing:border-box; }
    .tablawrap { padding:0 !important; }
    .tabla, .tabla tbody { display:block !important; width:100% !important; }
    .cab { display:none !important; }
    .fila { display:block !important; width:100% !important; border-top:1px solid #e2e8f0 !important; padding:6px 0 !important; }
    .cel { display:block !important; width:100% !important; box-sizing:border-box; border-bottom:0 !important; padding:5px 16px !important; }
    .lbl { display:block !important; padding-bottom:1px; }
  }
</style>
</head>
<body bgcolor="${C.fondo}" style="margin:0;padding:0;background-color:${C.fondo};">

<div style="display:none;max-height:0;overflow:hidden;opacity:0;color:transparent;mso-hide:all;">
  ${resumen.atrasado} atrasadas · ${resumen.enProceso} en proceso · ${resumen.vencenHoy} vencen hoy
</div>

<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" bgcolor="${C.fondo}" style="background-color:${C.fondo};">
<tr><td class="wrap" align="center" style="padding:16px;">

<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" bgcolor="#ffffff"
       style="width:100%;background-color:#ffffff;border:1px solid ${C.borde};border-radius:16px;overflow:hidden;">

  <!-- Cabecera -->
  <tr><td class="px" bgcolor="${C.cabecera}" style="background-color:${C.cabecera};padding:26px 28px;">
    <div style="${F}font-size:11px;line-height:14px;font-weight:700;letter-spacing:1.6px;color:#94a3b8;text-transform:uppercase;">HCO · Sistema de Tarjetas de Anomalías</div>
    <div style="${F}font-size:26px;line-height:32px;font-weight:800;color:#ffffff;padding-top:8px;">Revisión de Anomalías</div>
    <div style="${F}font-size:14px;line-height:20px;color:#cbd5e1;padding-top:4px;">${esc(fechaLarga)}</div>
  </td></tr>

  <!-- Saludo -->
  <tr><td class="px" style="${F}padding:24px 28px 8px;font-size:15px;line-height:23px;color:${C.texto2};">
    Estimados líderes,<br>
    Por favor revisar el estatus de las tarjetas de anomalías.
  </td></tr>

  <!-- KPIs -->
  <tr><td class="px" style="padding:14px 22px 22px;">
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0"><tr>
      ${kpi("Atrasado", resumen.atrasado, "#dc2626", "Fecha plan vencida")}
      ${kpi("En proceso", resumen.enProceso, "#2563eb", `Hasta el ${fechaLimite}`)}
      ${kpi("Vencen hoy", resumen.vencenHoy, "#d97706", fechaReporte)}
    </tr></table>
  </td></tr>

  <!-- Líderes -->
  <tr><td class="px" style="padding:0 28px 22px;">
    <div style="${F}font-size:13px;line-height:18px;font-weight:700;color:${C.texto};padding-bottom:8px;">Responsables y jefes directos notificados</div>
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="border-collapse:separate;border:1px solid ${C.borde};border-radius:10px;overflow:hidden;">
      ${lideresHtml}
    </table>
  </td></tr>

  ${secciones}

  <!-- Pie -->
  <tr><td class="px" bgcolor="${C.zebra}" style="${F}background-color:${C.zebra};border-top:1px solid ${C.borde};padding:18px 28px;font-size:12px;line-height:18px;color:${C.muted};">
    Gracias. Saludos cordiales.<br>
    Correo enviado automáticamente desde HCO · Por favor no responder a este correo.
  </td></tr>

</table>

</td></tr>
</table>
</body>
</html>`;
}

/* ════════════════════════════ CORREO ════════════════════════════ */

async function enviarGmail(para: string[], asunto: string, html: string, texto: string) {
  const user = (Deno.env.get("GMAIL_USER") || "3m.hco.peru@gmail.com").trim();
  const pass = (Deno.env.get("GMAIL_APP_PASSWORD") ?? "").replace(/\s+/g, "");
  
  if (!user || !pass) throw new Error("Faltan los secretos GMAIL_USER y/o GMAIL_APP_PASSWORD en Supabase.");

  const transporter = nodemailer.createTransport({ host: "smtp.gmail.com", port: 465, secure: true, auth: { user, pass } });

  return await transporter.sendMail({
    from: `"Sistema de Tarjetas de Anomalías" <${user}>`,
    to: para.join(", "),
    subject: asunto,
    text: texto,
    html,
  });
}

/* ════════════════════════════ RESPONSABLE ════════════════════════════ */

/** Responsable de la tarjeta: responsable de cierre → dueño de la zona (usuario_asignado) → quien la registró. */
const responsableDe = (a: Anomalia) => {
  const opciones = [
    { nombre: a.responsable_cierre, id: a.responsable_cierre_id },
    { nombre: a.usuario_asignado, id: a.usuario_asignado_id },
    { nombre: a.usuario_registro, id: a.usuario_registro_id },
  ];
  const r = opciones.find((o) => o.id || String(o.nombre ?? "").trim());
  return { nombre: String(r?.nombre ?? "").trim(), id: String(r?.id ?? "") };
};

/* ════════════════════════════ FUNCIÓN ════════════════════════════ */

Deno.serve(async (req) => {
  if (req.method !== "POST") return json({ error: "Método no permitido" }, 405);

  const secreto = Deno.env.get("REPORTE_ANOMALIAS_CRON_SECRET") ?? "";
  if (!secreto || req.headers.get("x-cron-secret") !== secreto) return json({ error: "No autorizado" }, 401);

  try {
    const body = await req.json().catch(() => ({}));
    const forzar = body?.forzar === true;
    const soloGenerar = body?.soloGenerar === true;
    const soloA: string[] = Array.isArray(body?.soloA) ? separarCorreos(body.soloA.join(",")) : [];

    if (!forzar && (diaSemanaLima() === "Sat" || diaSemanaLima() === "Sun")) {
      return json({ ok: true, enviado: false, motivo: "Fin de semana" });
    }

    const supabase = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);

    // Igual que el Apps Script: primero pasa a ATRASADO lo vencido
    const { error: errAtr } = await supabase.rpc("actualizar_anomalias_atrasadas");
    if (errAtr) console.log("Aviso actualizar_anomalias_atrasadas:", errAtr.message);

    // Tarjetas abiertas (paginado por el límite de 1000 filas de la API)
    const filas: Anomalia[] = [];
    for (let desde = 0; ; desde += 1000) {
      const { data, error } = await supabase
        .from("tarjetas_anomalias")
        .select(
          "id_anomalia,tipo_tarjeta,ubicacion,zona_asignada,descripcion,estado,responsable_cierre,responsable_cierre_id," +
            "usuario_asignado,usuario_asignado_id,usuario_registro,usuario_registro_id,fecha_planificada,segunda_fecha_planificada,tercera_fecha_planificada_elevacion",
        )
        .in("estado", ["EN PROCESO", "ATRASADO", "FUTURO"])
        .order("id", { ascending: true })
        .range(desde, desde + 999);
      if (error) throw new Error("Error leyendo tarjetas_anomalias: " + error.message);
      filas.push(...((data ?? []) as unknown as Anomalia[]));
      if (!data || data.length < 1000) break;
    }

    const hoy = hoyLima();
    const limite = sumarDias(hoy, DIAS_EN_PROCESO);
    const resumen = { atrasado: 0, enProceso: 0, vencenHoy: 0 };
    const grupos: Record<"atrasado" | "enProceso", Record<TipoKey, Item[]>> = {
      atrasado: { seguridad: [], operacion: [], noConformidad: [] },
      enProceso: { seguridad: [], operacion: [], noConformidad: [] },
    };

    for (const a of filas) {
      const tk = tipoKey(a.tipo_tarjeta);
      if (!tk) continue; // MANTENIMIENTO u otro tipo

      const fechaPlan = String(
        a.tercera_fecha_planificada_elevacion || a.segunda_fecha_planificada || a.fecha_planificada || "",
      ).slice(0, 10);
      // Atrasadas: cualquier fecha pasada. En proceso: de hoy hasta hoy + DIAS_EN_PROCESO.
      if (!fechaPlan || fechaPlan > limite) continue;

      // Si el cron de medianoche no corrió, se calcula aquí
      const atrasado = normalizar(a.estado) === "atrasado" || fechaPlan < hoy;

      const item: Item = {
        idAnomalia: a.id_anomalia ?? "",
        tipo: tk,
        ubicacion: a.ubicacion ?? "",
        zona: a.zona_asignada ?? "",
        descripcion: a.descripcion ?? "",
        // Orden: responsable de cierre → dueño de la zona → quien registró (nombre e id de la MISMA persona)
        ...(() => {
          const r = responsableDe(a);
          return { responsable: r.nombre, responsableId: r.id };
        })(),
        fechaPlan,
        atrasado,
      };

      if (atrasado) resumen.atrasado++;
      else resumen.enProceso++;
      if (fechaPlan === hoy) resumen.vencenHoy++;

      grupos[atrasado ? "atrasado" : "enProceso"][tk].push(item);
    }

    const ordenar = (x: Item, y: Item) =>
      x.fechaPlan.localeCompare(y.fechaPlan) ||
      x.idAnomalia.localeCompare(y.idAnomalia, "es", { numeric: true });
    for (const g of Object.values(grupos)) for (const lista of Object.values(g)) lista.sort(ordenar);

    // ── A quién se avisa (todas las tarjetas del reporte) ──
    //   - Responsable WHITE → él mismo.
    //   - Responsable BLUE  → NO sale; sale su JEFE DIRECTO (los Blue no tienen correo).
    //   - Un mismo jefe con varios Blue sale UNA sola vez: "Jefe directo de A, B y C".
    //   - Sin correo / inactivo / sin jefe → fila de alerta.
    const listadas = [...Object.values(grupos.atrasado).flat(), ...Object.values(grupos.enProceso).flat()];
    const idsResp = [...new Set(listadas.map((i) => i.responsableId).filter(Boolean))];

    type Empleado = { id: string; nombre: string; tipo: string | null; jefe_directo_id: string | null; correo_3m: string | null; correo_ceva: string | null; estado: string | null };
    const empleados = new Map<string, Empleado>();
    const cargarEmpleados = async (ids: string[]) => {
      const faltan = ids.filter((id) => id && !empleados.has(id));
      for (let i = 0; i < faltan.length; i += 200) {
        const { data, error } = await supabase
          .from("empleados")
          .select("id,nombre,tipo,jefe_directo_id,correo_3m,correo_ceva,estado")
          .in("id", faltan.slice(i, i + 200));
        if (error) throw new Error("Error leyendo empleados: " + error.message);
        for (const e of data ?? []) empleados.set(e.id, e);
      }
    };

    await cargarEmpleados(idsResp);
    await cargarEmpleados(idsResp.map((id) => empleados.get(id)?.jefe_directo_id ?? "").filter(Boolean));

    const correosDe = (e: { correo_3m: string | null; correo_ceva: string | null }) =>
      [...new Set([e.correo_3m, e.correo_ceva].map((c) => String(c ?? "").trim().toLowerCase()).filter((c) => c.includes("@")))];

    // Nombre + correos de una persona, o el motivo de la alerta si no se le puede escribir
    const contacto = (e: Empleado) => {
      const correos = correosDe(e);
      if (normalizar(e.estado) !== "activo") return { nombre: e.nombre, correos: [] as string[], motivo: "no está Activo en empleados" };
      if (!correos.length) return { nombre: e.nombre, correos: [] as string[], motivo: "sin correo_3m ni correo_ceva" };
      return { nombre: e.nombre, correos };
    };

    // Una entrada por persona (clave = id): si es responsable y además jefe de algún Blue, sale una sola vez
    type Aviso = { nombre: string; correos: string[]; motivo?: string; rolFijo?: string; responsable: boolean; jefeDe: Set<string> };
    const avisos = new Map<string, Aviso>();
    const aviso = (clave: string, base: { nombre: string; correos: string[]; motivo?: string; rolFijo?: string }) => {
      let a = avisos.get(clave);
      if (!a) avisos.set(clave, (a = { ...base, responsable: false, jefeDe: new Set() }));
      return a;
    };

    for (const it of listadas) {
      const resp = it.responsableId ? empleados.get(it.responsableId) : undefined;
      if (!resp) {
        aviso("sinresp:" + normalizar(it.responsable), {
          nombre: it.responsable || "Sin responsable",
          correos: [],
          motivo: "responsable no encontrado en empleados",
        }).responsable = true;
        continue;
      }

      // White (o sin tipo): sale el propio responsable
      if (normalizar(resp.tipo) !== "blue") {
        aviso("emp:" + resp.id, contacto(resp)).responsable = true;
        continue;
      }

      // Blue: no sale él, sale su jefe directo
      const jefe = resp.jefe_directo_id ? empleados.get(resp.jefe_directo_id) : undefined;
      if (!jefe) {
        aviso("sinjefe:" + resp.id, {
          nombre: resp.nombre,
          correos: [],
          rolFijo: "Responsable Blue",
          motivo: resp.jefe_directo_id ? "su jefe directo no existe en empleados" : "no tiene jefe directo asignado",
        });
        continue;
      }
      aviso("emp:" + jefe.id, contacto(jefe)).jefeDe.add(resp.nombre);
    }

    const enumerar = (nombres: string[]) =>
      nombres.length <= 1 ? nombres.join("") : `${nombres.slice(0, -1).join(", ")} y ${nombres[nombres.length - 1]}`;

    const lideres: Lider[] = [...avisos.values()]
      .map((a) => {
        const de = [...a.jefeDe].sort((x, y) => x.localeCompare(y, "es"));
        const rol =
          a.rolFijo ??
          [a.responsable ? "Responsable" : "", de.length ? `Jefe directo de ${enumerar(de)}` : ""].filter(Boolean).join(" · ");
        return { jefe: a.nombre, rol, correos: a.correos, motivo: a.motivo, orden: a.responsable ? 0 : de.length ? 1 : 2 };
      })
      // Responsables primero, luego jefes, luego Blue sin jefe; cada grupo por nombre
      .sort((a, b) => a.orden - b.orden || a.jefe.localeCompare(b.jefe, "es"))
      .map(({ orden: _orden, ...l }) => l);

    // ── Destinatarios ──
    const destinatarios = soloA.length
      ? soloA
      : [
          ...new Set([
            ...separarCorreos(Deno.env.get("ANOMALIA_CORREOS_REPORTE") ?? LISTA_BASE_DEFECTO),
            ...SIEMPRE,
            ...lideres.flatMap((l) => l.correos),
          ]),
        ];
    if (!destinatarios.length) return json({ ok: false, error: "No hay destinatarios" }, 500);

    const fechaReporte = ddmmyyyy(hoy);
    const html = construirHtml({ hoy, fechaReporte, fechaLimite: ddmmyyyy(limite), resumen, grupos, lideres });
    const texto = [
      "Estimados líderes,",
      "",
      "Por favor revisar el estatus de las tarjetas de anomalías.",
      "",
      `Atrasado: ${resumen.atrasado}`,
      `En Proceso: ${resumen.enProceso}`,
      `Vencen hoy: ${resumen.vencenHoy}`,
      "",
      "Gracias.",
    ].join("\n");

    const asunto = `Revisión de Anomalías ${fechaReporte}${soloA.length ? " [PRUEBA]" : ""}`;
    if (soloGenerar) {
      console.log("Reporte generado (lo envía Apps Script):", destinatarios.length, "destinatarios", resumen);
      return json({ ok: true, enviado: false, asunto, html, texto, destinatarios, resumen, lideres });
    }

    const info = await enviarGmail(destinatarios, asunto, html, texto);

    console.log("Reporte enviado:", info.messageId, destinatarios.length, "destinatarios", resumen);
    return json({ ok: true, enviado: true, asunto, resumen, destinatarios, lideres });
  } catch (e) {
    console.error("reporte-diario-anomalias:", e);
    return json({ error: (e as Error).message }, 500);
  }
});
