// Edge Function: reporte-diario-anomalias
// Reporte "Revisión de Anomalías dd/MM/yyyy" (reemplaza al Apps Script RD_enviarCorreoDiario10AM).
// Lo dispara pg_cron de lunes a viernes a las 10:00 de Lima (ver supabase/sql/reporte_diario_anomalias.sql).
//
// Qué incluye: tarjetas SEGURIDAD / OPERACION / NO CONFORME en estado EN PROCESO o ATRASADO cuya
// fecha planificada vigente (3ª ?? 2ª ?? 1ª) ya pasó (Atrasado) o vence entre hoy y hoy + DIAS_EN_PROCESO
// (En proceso). MANTENIMIENTO queda fuera.
//
// A quién va:
//   - Lista base (secreto ANOMALIA_CORREOS_REPORTE, separada por comas).
//   - Jefe directo (empleados.jefe_directo_id → correo_3m, solo si está "Activo") del responsable
//     de cada tarjeta ATRASADA.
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

import { createClient } from "jsr:@supabase/supabase-js@2";
import nodemailer from "npm:nodemailer@6.9.10";

const TZ = "America/Lima";

const LISTA_BASE_DEFECTO =
  "apacostamoreno.cw@mmm.com,lsasari.cw@mmm.com,vmiranda-ceva.cw@mmm.com,clau3.cw@mmm.com," +
  "fmeza-ceva.cw@mmm.com,yramirez2.cw@mmm.com,lgarcialondona.cw@mmm.com,jcelis.cw@mmm.com," +
  "casca.cw@mmm.com,pprivera.cw@mmm.com,ejaquebaca.cw@mmm.com,ayangaligomez.cw@mmm.com," +
  "pveliz.cw@mmm.com,ahuaranca-ceva.cw@mmm.com,kleguia.cw@mmm.com,achoque.cw@mmm.com," +
  "rquispe.cw@mmm.com,bhuamani.cw@mmm.com,jhuarcaya.cw@mmm.com,apicon.cw@mmm.com," +
  "jmendoza.cw@mmm.com,ablassanchez.cw@mmm.com,fnavarro2.cw@mmm.com,jvasquez3.cw@mmm.com," +
  "lfabian.cw@mmm.com,jflores5.cw@mmm.com,evallejosalegre.cw@mmm.com," +
  "lruiz-ceva.cw@mmm.com";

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
  operacion: "OPERACION",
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
  jefe: string;
  correo: string; // vacío = falta correo / jefe inactivo / sin jefe
  motivo?: string;
}

/* ════════════════════════════ HTML ════════════════════════════ */

const F = "font-family:Arial,Helvetica,sans-serif;";

const tarjetaResumen = (titulo: string, valor: number, color: string) =>
  `<td width="33%" valign="top" style="padding:6px;">
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">
      <tr><td bgcolor="${color}" align="center" style="${F}background-color:${color};color:#ffffff;font-size:14px;font-weight:bold;padding:6px;">${esc(titulo)}</td></tr>
      <tr><td bgcolor="${color}" align="center" style="${F}background-color:${color};color:#ffffff;font-size:36px;font-weight:bold;padding:18px 6px;">${valor}</td></tr>
    </table>
  </td>`;

const th = (t: string, w: string) =>
  `<th width="${w}" style="${F}width:${w};padding:6px 8px;border:1px solid #b7b7b7;font-size:12px;text-align:center;color:#ffffff;background-color:#081641;">${esc(t)}</th>`;

const td = (t: string, w: string, align = "center", chip?: string) => {
  const contenido = chip
    ? `<span style="background-color:${chip};color:#000000;font-weight:bold;padding:2px 4px;display:inline-block;">${esc(t)}</span>`
    : esc(t);
  return `<td width="${w}" style="${F}width:${w};padding:5px 8px;border:1px solid #b7b7b7;text-align:${align};vertical-align:middle;font-size:12px;color:#000000;word-break:break-word;">${contenido}</td>`;
};

function tablaSeccion(tituloHtml: string, items: Item[]) {
  if (!items.length) return "";
  const filas = items
    .map((it) => {
      const chip = it.atrasado ? "#ff0000" : "#ffff00";
      return `<tr>
        ${td(it.idAnomalia, "8%")}
        ${td(TIPO_LABEL[it.tipo], "12%", "center", chip)}
        ${td(it.ubicacion, "12%")}
        ${td(it.zona, "10%")}
        ${td(it.descripcion, "27%", "left")}
        ${td(it.responsable, "17%")}
        ${td(ddmmyyyy(it.fechaPlan), "8%")}
        ${td(it.atrasado ? "Atrasado" : "En Proceso", "6%", "center", chip)}
      </tr>`;
    })
    .join("");

  return `<div style="margin-top:26px;margin-bottom:40px;">
    <p style="${F}font-size:18px;color:#2b2b2b;margin:0 0 14px;">${tituloHtml} <span style="color:#64748b;font-size:14px;">(${items.length})</span></p>
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="border-collapse:collapse;table-layout:fixed;width:100%;">
      <tr>
        ${th("ID_anomalia", "8%")}${th("Tipo de Tarjeta", "12%")}${th("Ubicación", "12%")}${th("Zona", "10%")}
        ${th("Descripción", "27%")}${th("Responsable", "17%")}${th("Fecha Plan", "8%")}${th("Estado", "6%")}
      </tr>
      ${filas}
    </table>
  </div>`;
}

function construirHtml(p: {
  fechaReporte: string;
  fechaLimite: string;
  resumen: { atrasado: number; enProceso: number; vencenHoy: number };
  grupos: Record<"atrasado" | "enProceso", Record<TipoKey, Item[]>>;
  lideres: Lider[];
}) {
  const { fechaReporte, fechaLimite, resumen, grupos, lideres } = p;
  const rango = `(vencen del ${fechaReporte} al ${fechaLimite})`;

  const lideresHtml = lideres.length
    ? `<p style="${F}font-size:16px;font-weight:bold;color:#2b2b2b;margin:24px 0 10px;">Líderes con anomalías en estado Atrasado:</p>
       <ul style="${F}margin-top:0;color:#2b2b2b;line-height:1.9;">
         ${lideres
           .map((l) =>
             l.correo
               ? `<li><span style="background-color:#e2e8f0;padding:4px 8px;border-radius:4px;font-weight:bold;">${esc(l.jefe)} – <a href="mailto:${esc(l.correo)}" style="color:#0f4c81;text-decoration:none;">${esc(l.correo)}</a></span></li>`
               : `<li><span style="background-color:#fee2e2;padding:4px 8px;border-radius:4px;font-weight:bold;color:#b91c1c;">⚠️ ${esc(l.jefe)}: ${esc(l.motivo ?? "sin correo_3m")}</span></li>`,
           )
           .join("")}
       </ul>`
    : `<p style="${F}font-size:16px;font-weight:bold;color:#2b2b2b;margin:24px 0 10px;">No hay líderes con anomalías atrasadas.</p>`;

  let secciones =
    tablaSeccion("Tarjetas de <b>seguridad</b> en estado Atrasado", grupos.atrasado.seguridad) +
    tablaSeccion("Tarjetas de <b>operación</b> en estado Atrasado (sin afectación al Radar QHSE)", grupos.atrasado.operacion) +
    tablaSeccion("Tarjetas de <b>no conformidad</b> en estado Atrasado", grupos.atrasado.noConformidad) +
    tablaSeccion(`Tarjetas de <b>seguridad</b> En proceso ${rango}`, grupos.enProceso.seguridad) +
    tablaSeccion(`Tarjetas de <b>operación</b> En proceso ${rango}`, grupos.enProceso.operacion) +
    tablaSeccion(`Tarjetas de <b>no conformidad</b> En proceso ${rango}`, grupos.enProceso.noConformidad);

  if (!secciones) {
    secciones = `<p style="${F}font-size:15px;color:#2b2b2b;margin-top:25px;">No existen anomalías de tipo OPERACION, SEGURIDAD o NO CONFORMIDAD en estado EN PROCESO o ATRASADO con fecha planificada vencida o que venza en los próximos días.</p>`;
  }

  return `<!DOCTYPE html>
<html lang="es"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Revisión de Anomalías</title></head>
<body style="margin:0;padding:0;background-color:#ffffff;">
<div style="${F}background-color:#ffffff;padding:14px;color:#2b2b2b;">
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="border-collapse:collapse;margin:0 0 26px 0;">
    <tr>
      ${tarjetaResumen("ATRASADO", resumen.atrasado, "#d32f2f")}
      ${tarjetaResumen("EN PROCESO", resumen.enProceso, "#3b82f6")}
      ${tarjetaResumen("VENCEN HOY", resumen.vencenHoy, "#f59e0b")}
    </tr>
  </table>

  <p style="${F}font-size:16px;margin:0 0 22px;">Estimados líderes,</p>
  <p style="${F}font-size:16px;margin:0 0 24px;">Por favor revisar el estatus de las tarjetas de anomalías.</p>

  ${lideresHtml}
  ${secciones}

  <div style="${F}margin-top:22px;font-size:14px;color:#2b2b2b;line-height:1.45;">
    <p>Gracias.<br>Saludos cordiales</p>
    <p style="font-size:12px;color:#64748b;">Correo enviado automáticamente desde HCO – Sistema de Tarjetas de Anomalías. Por favor no responder a este correo.</p>
  </div>
</div>
</body></html>`;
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

/* ════════════════════════════ FUNCIÓN ════════════════════════════ */

Deno.serve(async (req) => {
  if (req.method !== "POST") return json({ error: "Método no permitido" }, 405);

  const secreto = Deno.env.get("REPORTE_ANOMALIAS_CRON_SECRET") ?? "";
  if (!secreto || req.headers.get("x-cron-secret") !== secreto) return json({ error: "No autorizado" }, 401);

  try {
    const body = await req.json().catch(() => ({}));
    const forzar = body?.forzar === true;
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
            "usuario_asignado,usuario_asignado_id,fecha_planificada,segunda_fecha_planificada,tercera_fecha_planificada_elevacion",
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
        responsable: a.responsable_cierre || a.usuario_asignado || "",
        responsableId: a.responsable_cierre_id || a.usuario_asignado_id || "",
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

    // ── Jefes directos de los responsables con tarjetas ATRASADAS ──
    const atrasadas = Object.values(grupos.atrasado).flat();
    const idsResp = [...new Set(atrasadas.map((i) => i.responsableId).filter(Boolean))];

    const empleados = new Map<string, { id: string; nombre: string; jefe_directo_id: string | null; correo_3m: string | null; estado: string | null }>();
    const cargarEmpleados = async (ids: string[]) => {
      const faltan = ids.filter((id) => id && !empleados.has(id));
      for (let i = 0; i < faltan.length; i += 200) {
        const { data, error } = await supabase
          .from("empleados")
          .select("id,nombre,jefe_directo_id,correo_3m,estado")
          .in("id", faltan.slice(i, i + 200));
        if (error) throw new Error("Error leyendo empleados: " + error.message);
        for (const e of data ?? []) empleados.set(e.id, e);
      }
    };

    await cargarEmpleados(idsResp);
    await cargarEmpleados(idsResp.map((id) => empleados.get(id)?.jefe_directo_id ?? "").filter(Boolean));

    const lideresMap = new Map<string, Lider>();
    for (const it of atrasadas) {
      const resp = it.responsableId ? empleados.get(it.responsableId) : undefined;
      if (!resp) {
        lideresMap.set("sinresp:" + normalizar(it.responsable), {
          jefe: it.responsable || "Sin responsable",
          correo: "",
          motivo: "responsable no encontrado en empleados",
        });
        continue;
      }
      const jefe = resp.jefe_directo_id ? empleados.get(resp.jefe_directo_id) : undefined;
      if (!jefe) {
        lideresMap.set("sinjefe:" + resp.id, { jefe: resp.nombre, correo: "", motivo: "no tiene jefe directo asignado" });
        continue;
      }
      const correo = String(jefe.correo_3m ?? "").trim().toLowerCase();
      if (normalizar(jefe.estado) !== "activo") {
        lideresMap.set("inactivo:" + jefe.id, { jefe: jefe.nombre, correo: "", motivo: "jefe directo no está Activo" });
      } else if (!correo) {
        lideresMap.set("sincorreo:" + jefe.id, { jefe: jefe.nombre, correo: "", motivo: "jefe directo sin correo_3m" });
      } else {
        lideresMap.set(correo, { jefe: jefe.nombre, correo });
      }
    }
    const lideres = [...lideresMap.values()].sort((a, b) => a.jefe.localeCompare(b.jefe, "es"));

    // ── Destinatarios ──
    const destinatarios = soloA.length
      ? soloA
      : [
          ...new Set([
            ...separarCorreos(Deno.env.get("ANOMALIA_CORREOS_REPORTE") ?? LISTA_BASE_DEFECTO),
            ...lideres.map((l) => l.correo).filter(Boolean),
          ]),
        ];
    if (!destinatarios.length) return json({ ok: false, error: "No hay destinatarios" }, 500);

    const fechaReporte = ddmmyyyy(hoy);
    const html = construirHtml({ fechaReporte, fechaLimite: ddmmyyyy(limite), resumen, grupos, lideres });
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
    const info = await enviarGmail(destinatarios, asunto, html, texto);

    console.log("Reporte enviado:", info.messageId, destinatarios.length, "destinatarios", resumen);
    return json({ ok: true, enviado: true, asunto, resumen, destinatarios, lideres });
  } catch (e) {
    console.error("reporte-diario-anomalias:", e);
    return json({ error: (e as Error).message }, 500);
  }
});
