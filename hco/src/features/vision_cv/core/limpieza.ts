/**
 * Limpieza de los datos locales de Visión IA (base `HCO_VisionCV`), usada por la escoba
 * «Limpiar Caché y Actualizar» de la cabecera. Se importa de forma diferida para no cargar el
 * módulo de visión al abrir la app.
 */
import { visionDb } from './db';

/** Eventos de Visión guardados en este equipo que aún no llegaron completos a Supabase/Drive. */
export async function contarVisionSinSubir(): Promise<number> {
  try {
    return await visionDb.eventos.where('sync_status').notEqual('synced').count();
  } catch {
    return 0;
  }
}

/**
 * Borra la base local de Visión (eventos, fotos, cooldowns, referencias, caché de configuración)
 * y la línea/zonas de la página de pruebas. Se detiene antes la sincronización para que no quede
 * una conexión abierta que bloquee el borrado.
 */
export async function borrarDatosVisionLocal(): Promise<void> {
  try {
    const { syncService } = await import('../sync/syncService');
    syncService.stop();
  } catch {
    /* si el servicio no cargó, no hay nada que detener */
  }
  await visionDb.delete();
  try {
    localStorage.removeItem('vision-cv-prueba-geometria');
  } catch {
    /* almacenamiento no disponible */
  }
}
