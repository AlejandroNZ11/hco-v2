import { parsearAbc } from './abcModelo';

// Lee el Excel ABC fuera del hilo principal: la página no se traba con archivos de cientos de miles de filas.
self.onmessage = (e) => {
  try {
    const { buffer, nombre } = e.data;
    self.postMessage(parsearAbc(buffer, nombre)); // el Map se clona tal cual (structured clone)
  } catch (err) {
    self.postMessage({ error: err.message || 'No se pudo leer el archivo.' });
  }
};
