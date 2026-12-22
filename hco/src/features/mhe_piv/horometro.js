// Reglas del horómetro, compartidas por el checklist y la corrección de horómetros.
// Un equipo trabaja como máximo 15 h por día, así que el valor debe ser igual o mayor al anterior (puede repetirse si casi no se usó) y como
// máximo anterior + 15 h por cada día desde el checklist anterior (mínimo 1 día).
// Sin anterior el tope es 5 dígitos.
export const HORAS_MAX_POR_DIA = 15;
export const HOROMETRO_MAXIMO = 99999;

// Redondeo a 2 decimales: evita valores como 115.10000000000001
export const redondear = (n) => Math.round(n * 100) / 100;

// fecha_hora ya está en hora Lima: se toma el día tal cual, sin pasar a UTC
const diaUtc = (fechaHora) => {
  const [a, m, d] = String(fechaHora || '').slice(0, 10).split('-').map(Number);
  return a && m && d ? Date.UTC(a, m - 1, d) : null;
};

/** Días calendario entre dos checklists (mínimo 1). Sin `hasta` se cuenta hasta hoy. */
const diasEntre = (desde, hasta) => {
  const hoy = new Date();
  const inicio = diaUtc(desde);
  const fin = hasta ? diaUtc(hasta) : Date.UTC(hoy.getFullYear(), hoy.getMonth(), hoy.getDate());
  if (inicio === null || fin === null) return 1;
  return Math.max(1, Math.round((fin - inicio) / 86400000));
};

export const topeHorometro = (anterior, fechaAnterior, fechaActual) => {
  const a = parseFloat(anterior);
  if (isNaN(a)) return HOROMETRO_MAXIMO;
  return Math.min(HOROMETRO_MAXIMO, redondear(a + HORAS_MAX_POR_DIA * diasEntre(fechaAnterior, fechaActual)));
};

export const explicarSaltoHorometro = (anterior, fechaAnterior, fechaActual) => {
  const dias = diasEntre(fechaAnterior, fechaActual);
  const detalle = dias > 1 ? ` (${HORAS_MAX_POR_DIA} h x ${dias} días)` : '';
  return `anterior ${anterior} + ${HORAS_MAX_POR_DIA * dias} h${detalle}`;
};
