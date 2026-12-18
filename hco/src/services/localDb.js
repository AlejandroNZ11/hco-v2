import Dexie from 'dexie';

export const localDb = new Dexie('HCO_OfflineDB');

localDb.version(4).stores({
  usuarios: 'id, dni, usuario, estado', 
  areas: 'id, nombre',
  cargos: 'id, nombre',
  jefes: 'id, nombre',
  roles: 'id, nombre', 
  sync_queue: '++id, tabla, operacion, payload',

  // Tablas locales para Cuadro Q
  cuadro_q: 'id, id_cuadro_q, estado, area_error, fecha_registro',

  // Tablas locales para MHE (PIV)
  inspecciones: 'id, equipo_id, usuario_id, fecha_hora, estado_proceso, _sincronizado',
  respuestas_inspeccion: '++local_id, inspeccion_id, item_id, _sincronizado',
  categorias_equipos: 'id, nombre',
  equipos: 'id, serie, categoria_id',
  items_checklist: 'id, categoria_id, seccion',

  // Tabla local para Tarjetas de Sugerencias
  tarjetas_sugerencias: 'id, id_sugerencia, estado, area_registro_id, area_responsable_id, usuario_registro_id, responsable_id, fecha_registro, _sincronizado'
});

// v5: Préstamos de pallets offline (lectura en caché + cola de escrituras en sync_queue)
// Clave = uuid del préstamo. Los creados sin internet usan uuid 'local_...' hasta sincronizar.
localDb.version(5).stores({
  prestamos: 'uuid, id_prestamo, estado, fecha_entrega, _sincronizado'
});

// v6: Oficina Logística (puestos del plano isométrico con estado en vivo)
// Clave = código del puesto ('A1', 'B3'...). Cambios offline van a sync_queue como UPSERT.
localDb.version(6).stores({
  oficina_puestos: 'id, empleado_id, estado, _sincronizado'
});

// v7: Toma de Lotes (pedido + SKU cargados por Excel, lotes tomados en piso)
// Clave = 'PEDIDO|SKU' → un pedido no puede repetir SKU. Cambios offline van a sync_queue.
localDb.version(7).stores({
  toma_lotes: 'id, pedido, sku, ruta, fecha_registro, _sincronizado'
});

// v8: Seguridad. Borra la contraseña (`cl`) que versiones anteriores guardaban en la caché local
// de empleados y en la cola offline. Se ejecuta una sola vez por navegador al abrir la app.
localDb.version(8).stores({}).upgrade(async (tx) => {
  await tx.table('usuarios').toCollection().modify((u) => {
    delete u.cl;
  });
  await tx.table('sync_queue').toCollection().modify((item) => {
    if (item?.payload && typeof item.payload === 'object') delete item.payload.cl;
  });
});

// v9: Fase 2 (Egress). Marca de la última sincronización de cada tabla grande: con ella solo se
// piden a Supabase las filas que cambiaron (ver services/syncIncremental.js).
localDb.version(9).stores({
  sync_meta: 'tabla'
});

// v10: Fase 3 (Egress). Caché local de LUP: se descarga completa una vez y luego solo cambios.
localDb.version(10).stores({
  lup: 'id, fecha_registro'
});

// v11: Tarjetas de Anomalías (migradas desde Apps Script). Clave = uuid; las registradas sin
// internet usan 'local_...' hasta sincronizar (la foto viaja en la cola y se sube a Drive al volver).
localDb.version(11).stores({
  tarjetas_anomalias: 'id, id_anomalia, estado, tipo_tarjeta, responsable_cierre_id, usuario_asignado_id, usuario_registro_id, fecha_registro, _sincronizado'
});

// v12: Conteo Cíclico (migrado desde Apps Script).
//   ciclico_fichas  → cabecera de fichas (lista; abre al instante y sin internet)
//   ciclico_conteo  → líneas del conteo ciego que el contador tiene abiertas, con lo que va
//                     escribiendo (_estado: 'pendiente' | 'cola' | 'ok'). Nada se pierde si se
//                     cae el internet, se cierra la app o se apaga el celular.
//   ciclico_maestro → SKU → descripción / UM / factor para "Agregar línea" sin internet.
localDb.version(12).stores({
  ciclico_fichas: 'load_code, order_status, registry_date, _sincronizado',
  ciclico_conteo: 'uuid, load_code, [load_code+conteo], _estado',
  ciclico_maestro: 'sku_code'
});

// v13: Auditoría Retail (migrada desde el módulo propio de Auditoria Retail).
//   retail_clientes → tarjetas de clientes + estado (abre al instante y sin internet)
//   retail_conteo   → líneas que escanea el auditor (_estado: 'pendiente' | 'cola' | 'ok').
//                     Clave = uuid generado en el celular: reintentar nunca duplica.
//   retail_reporte  → último reporte descargado por cliente (para verlo sin internet)
//   retail_maestra  → maestra de SKU (búsqueda local)
localDb.version(13).stores({
  retail_clientes: 'id, codigo',
  retail_conteo: 'uuid, client_id, [client_id+auditor_id], _estado',
  retail_reporte: 'id, client_id',
  retail_maestra: 'id, stock_number'
});

// v14: Stock del almacén (Almacén 3D → Stock). Copia local de stock_almacen para no volver a
//   descargarlo (egress) cada vez que se abre: solo se baja de nuevo cuando hay una carga nueva.
//   stock_almacen → filas del stock · stock_meta → { k: 'carga', id } versión guardada
localDb.version(14).stores({
  stock_almacen: 'id',
  stock_meta: 'k'
});

// v15: VAS · Fechas de vencimiento. Copia local de vas_vencimientos guardada en UN registro
//   { k: 'base', hash, texto } (la consulta es al instante y sin internet). Solo se vuelve a
//   descargar cuando el hash de la última carga en Supabase es distinto (ver vencimientosService.js).
localDb.version(15).stores({
  vas_venc_cache: 'k'
});
