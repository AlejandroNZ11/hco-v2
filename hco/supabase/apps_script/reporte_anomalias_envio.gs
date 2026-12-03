/************************************************************
 * REPORTE DIARIO DE ANOMALÍAS – envío desde Apps Script
 *
 * Supabase (Edge Function reporte-diario-anomalias) arma el correo: datos, diseño y destinatarios.
 * Apps Script solo lo envía con MailApp, desde la cuenta corporativa dueña del activador,
 * igual que antes (así no lo bloquea el filtro de spam).
 *
 * Puede ir en un proyecto nuevo (pegar todo el archivo y ejecutar RD_instalarTrigger10AM una vez)
 * o en el proyecto antiguo, borrando antes las funciones RD_enviarCorreoDiario10AM y RD_probarCorreoAhora.
 *
 * Configuración (una sola vez):
 *   Configuración del proyecto (engranaje) → Propiedades del script → Agregar:
 *     REPORTE_ANOMALIAS_SECRET = (el mismo valor del secreto REPORTE_ANOMALIAS_CRON_SECRET de Supabase)
 ************************************************************/

var RDS_URL = "https://snzmglvicniapxizcdos.supabase.co/functions/v1/reporte-diario-anomalias";

/** La llama el activador de las 10:00 (lunes a viernes). */
function RD_enviarCorreoDiario10AM(forzarEnvio) {
  RDS_enviar_({ forzar: forzarEnvio === true });
}

/** PRUEBA: envía el reporte solo a este correo (cámbialo si quieres). */
function RD_probarCorreoAhora() {
  RDS_enviar_({ forzar: true, soloA: ["aght5zz@mmm.com"] });
}

/** EJECUTAR UNA SOLA VEZ: crea el activador de lunes a viernes a las 10:00 (Lima). */
function RD_instalarTrigger10AM() {
  ScriptApp.getProjectTriggers().forEach(function (t) {
    if (t.getHandlerFunction() === "RD_enviarCorreoDiario10AM") ScriptApp.deleteTrigger(t);
  });
  [ScriptApp.WeekDay.MONDAY, ScriptApp.WeekDay.TUESDAY, ScriptApp.WeekDay.WEDNESDAY,
   ScriptApp.WeekDay.THURSDAY, ScriptApp.WeekDay.FRIDAY].forEach(function (dia) {
    ScriptApp.newTrigger("RD_enviarCorreoDiario10AM").timeBased()
      .onWeekDay(dia).atHour(10).nearMinute(0).inTimezone("America/Lima").create();
  });
  Logger.log("Activadores creados: lunes a viernes 10:00 (Lima).");
}

function RDS_enviar_(opciones) {
  var secreto = PropertiesService.getScriptProperties().getProperty("REPORTE_ANOMALIAS_SECRET");
  if (!secreto) throw new Error("Falta la propiedad del script REPORTE_ANOMALIAS_SECRET.");

  var payload = { soloGenerar: true, forzar: opciones.forzar === true };
  if (opciones.soloA) payload.soloA = opciones.soloA;

  var resp = UrlFetchApp.fetch(RDS_URL, {
    method: "post",
    contentType: "application/json",
    headers: { "x-cron-secret": secreto },
    payload: JSON.stringify(payload),
    muteHttpExceptions: true
  });

  var codigo = resp.getResponseCode();
  var data = JSON.parse(resp.getContentText() || "{}");

  if (codigo !== 200 || !data.ok) {
    throw new Error("Supabase respondió " + codigo + ": " + resp.getContentText());
  }

  if (!data.html) {
    Logger.log("No se envía: " + (data.motivo || "sin contenido"));
    return;
  }

  MailApp.sendEmail({
    to: data.destinatarios.join(","),
    subject: data.asunto,
    htmlBody: data.html,
    body: data.texto,
    name: "Sistema de Tarjetas de Anomalías"
  });

  Logger.log("Reporte enviado a " + data.destinatarios.length + " destinatarios: " + data.asunto);
}
