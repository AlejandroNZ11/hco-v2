import { leerExcelVencimientos } from './vencimientosExcel';

// Lee el Excel fuera del hilo principal: la pantalla no se traba con archivos de cientos de miles de filas.
self.onmessage = async (e) => {
  try {
    const { buffer, nombre } = e.data;
    const res = await leerExcelVencimientos(buffer, nombre, (texto) => self.postMessage({ progreso: texto }));
    self.postMessage({ ok: res });
  } catch (err) {
    self.postMessage({ error: err?.message || 'No se pudo leer el archivo.' });
  }
};
