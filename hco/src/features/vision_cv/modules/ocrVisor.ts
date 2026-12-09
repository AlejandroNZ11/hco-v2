/**
 * Visor de apuntado del lector OCR: el recuadro donde el operador pone el código o el texto.
 * Lo usan el módulo (para recortar solo esa parte del cuadro) y la UI (para dibujarlo), así lo
 * que se ve dentro del marco es exactamente lo que se lee.
 */
import type { NormBox } from '../core/types';

export type OcrApuntado = 'codigo' | 'texto';

/** Proporción ancho:alto del recuadro en píxeles reales (no normalizados). */
const RATIO: Record<OcrApuntado, number> = { codigo: 2.6, texto: 3.2 };

/**
 * Recuadro centrado para un cuadro de proporción `aspect` (= ancho / alto). Ocupa ~82 % del ancho
 * en vertical (celular) y ~50 % en horizontal, con la forma fija de RATIO.
 */
export function visorBox(aspect: number, modo: OcrApuntado): NormBox {
  const a = aspect > 0 && Number.isFinite(aspect) ? aspect : 16 / 9;
  let w = a < 1 ? 0.82 : 0.5;
  // alto normalizado = (ancho en px / ratio) / alto en px
  let h = (w * a) / RATIO[modo];
  if (h > 0.4) {
    h = 0.4;
    w = (h * RATIO[modo]) / a;
  }
  const x = (1 - w) / 2;
  // un poco arriba del centro: debajo quedan las instrucciones y el botón de captura
  const y = 0.44 - h / 2;
  return [x, y, x + w, y + h];
}
