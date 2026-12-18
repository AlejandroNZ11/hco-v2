// Títulos de las columnas del Excel diario (fila 1). Archivo aparte para que la pantalla no cargue
// la librería de Excel: esa solo se descarga dentro del worker al elegir un archivo.
export const COLUMNAS = {
  pais: 'Receiving Country Name',
  sku: 'Legacy Stock Number',
  lote: 'Batch',
  vence: 'Shelf Life Expiration',
};
