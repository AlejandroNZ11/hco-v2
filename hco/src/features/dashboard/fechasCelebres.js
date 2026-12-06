// =========================================================================
// FECHAS CÉLEBRES DEL PERÚ → tema del menú
// Cada fecha define: título, mensaje, emoji, colores de la cabecera y la
// animación decorativa (emojis que caen, suben o cruzan la pantalla).
// Para probar un tema: /menu?fecha=2026-07-28  (o ?fecha=07-28)
// =========================================================================

// --------- utilidades de fecha ---------
const mismoDia = (a, b) =>
  a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();

const sumarDias = (fecha, dias) => {
  const d = new Date(fecha.getFullYear(), fecha.getMonth(), fecha.getDate());
  d.setDate(d.getDate() + dias);
  return d;
};

/** n-ésimo día de la semana del mes (diaSemana: 0=domingo … 6=sábado; mes 0-11). */
const enesimoDiaSemana = (anio, mes, diaSemana, n) => {
  const primero = new Date(anio, mes, 1);
  const offset = (diaSemana - primero.getDay() + 7) % 7;
  return new Date(anio, mes, 1 + offset + (n - 1) * 7);
};

/** Domingo de Pascua (algoritmo de Meeus/Jones/Butcher). */
const domingoPascua = (anio) => {
  const a = anio % 19;
  const b = Math.floor(anio / 100);
  const c = anio % 100;
  const d = Math.floor(b / 4);
  const e = b % 4;
  const f = Math.floor((b + 8) / 25);
  const g = Math.floor((b - f + 1) / 3);
  const h = (19 * a + b - d - g + 15) % 30;
  const i = Math.floor(c / 4);
  const k = c % 4;
  const l = (32 + 2 * e + 2 * i - h - k) % 7;
  const m = Math.floor((a + 11 * h + 22 * l) / 451);
  const mes = Math.floor((h + l - 7 * m + 114) / 31);
  const dia = ((h + l - 7 * m + 114) % 31) + 1;
  return new Date(anio, mes - 1, dia);
};

// --------- temas (colores pastel para que el texto oscuro se siga leyendo) ---------
const T = {
  anioNuevo: {
    colores: ['#b7791f', '#1e1b4b', '#f5d36b'], patron: 'confeti', escena: ['🎆', '🥂', '🎉'],
    titulo: 'Año Nuevo', mensaje: '¡Feliz Año Nuevo! Que este año venga lleno de logros.',
    emoji: '🎆', particulas: ['🎉', '🎊', '✨', '🥂', '⭐'], efecto: 'caer',
    fondo: 'linear-gradient(135deg, #fff7d6 0%, #fdeccf 45%, #e9e4ff 100%)', acento: '#b7791f'
  },
  reyes: {
    colores: ['#7c3aed', '#b45309', '#fcd34d'], patron: 'estrellas', escena: ['👑', '🎁', '⭐'],
    titulo: 'Día de Reyes', mensaje: 'Feliz Bajada de Reyes.',
    emoji: '👑', particulas: ['👑', '⭐', '🎁', '✨'], efecto: 'caer',
    fondo: 'linear-gradient(135deg, #fff6dc 0%, #f3e8ff 55%, #e6efff 100%)', acento: '#7c3aed'
  },
  lima: {
    colores: ['#c8102e', '#7f1d1d', '#f5c518'], patron: 'confeti', escena: ['🏛️', '🎉', '⛲'],
    titulo: 'Aniversario de Lima', mensaje: '¡Feliz aniversario, Lima! Ciudad de los Reyes.',
    emoji: '🏛️', particulas: ['🎉', '🇵🇪', '✨', '🎊'], efecto: 'caer',
    fondo: 'linear-gradient(135deg, #fff1f1 0%, #fffaf0 50%, #fde8e8 100%)', acento: '#c53030'
  },
  candelaria: {
    colores: ['#c2410c', '#be185d', '#facc15'], patron: 'confeti', escena: ['💃', '🎭', '🎺'],
    titulo: 'Virgen de la Candelaria', mensaje: 'Celebramos la Fiesta de la Candelaria en Puno.',
    emoji: '💃', particulas: ['🎭', '💃', '🎺', '✨', '🌸'], efecto: 'caer',
    fondo: 'linear-gradient(135deg, #fff3e0 0%, #fde2f3 50%, #e3f2ff 100%)', acento: '#c2410c'
  },
  piscoSour: {
    colores: ['#4d7c0f', '#365314', '#d9f99d'], patron: 'burbujas', escena: ['🍸', '🍋', '🥂'],
    titulo: 'Día del Pisco Sour', mensaje: '¡Salud! Hoy celebramos nuestro Pisco Sour.',
    emoji: '🍸', particulas: ['🍸', '🍋', '🥂', '✨'], efecto: 'subir',
    fondo: 'linear-gradient(135deg, #f7fbe6 0%, #fffbea 50%, #eef9f1 100%)', acento: '#4d7c0f'
  },
  carnaval: {
    colores: ['#db2777', '#0891b2', '#facc15'], patron: 'confeti', escena: ['🎭', '🎈', '💦'],
    titulo: 'Carnavales', mensaje: '¡Es temporada de carnavales!',
    emoji: '🎭', particulas: ['🎭', '🎊', '🎉', '💦', '🎈'], efecto: 'caer',
    fondo: 'linear-gradient(135deg, #e9fbff 0%, #fff0f8 50%, #f2ffe9 100%)', acento: '#db2777'
  },
  mujer: {
    colores: ['#7e22ce', '#be185d', '#f0abfc'], patron: 'corazones', escena: ['💜', '💐', '🌷'],
    titulo: 'Día Internacional de la Mujer', mensaje: 'Feliz día a todas las mujeres que hacen grande a nuestro equipo.',
    emoji: '💜', particulas: ['💜', '🌷', '🌸', '💐'], efecto: 'subir',
    fondo: 'linear-gradient(135deg, #f6efff 0%, #ffeef6 55%, #f3eaff 100%)', acento: '#7e22ce'
  },
  agua: {
    colores: ['#0369a1', '#0e7490', '#bae6fd'], patron: 'burbujas', escena: ['💧', '🌊', '🐟'],
    titulo: 'Día Mundial del Agua', mensaje: 'Cuidemos el agua: cada gota cuenta.',
    emoji: '💧', particulas: ['💧', '💦', '🌊'], efecto: 'caer',
    fondo: 'linear-gradient(135deg, #e6f7ff 0%, #eefcff 50%, #dff1ff 100%)', acento: '#0369a1'
  },
  semanaSanta: {
    colores: ['#6d28d9', '#4c1d95', '#fde68a'], patron: 'estrellas', escena: ['✝️', '🕊️', '🌿'],
    titulo: 'Semana Santa', mensaje: 'Tiempo de reflexión y unión familiar.',
    emoji: '✝️', particulas: ['🕊️', '🌿', '✨'], efecto: 'subir',
    fondo: 'linear-gradient(135deg, #f8f5ff 0%, #fffaf0 55%, #f1efff 100%)', acento: '#6d28d9'
  },
  pascua: {
    colores: ['#ca8a04', '#15803d', '#f9a8d4'], patron: 'confeti', escena: ['🐣', '🐰', '🥚'],
    titulo: 'Domingo de Resurrección', mensaje: '¡Felices Pascuas!',
    emoji: '🐣', particulas: ['🐣', '🥚', '🌷', '🐰'], efecto: 'caer',
    fondo: 'linear-gradient(135deg, #fffbe6 0%, #f0fff4 50%, #fdf2ff 100%)', acento: '#ca8a04'
  },
  nino: {
    colores: ['#0284c7', '#ea580c', '#fde047'], patron: 'confeti', escena: ['🧸', '🎈', '🪁'],
    titulo: 'Día del Niño Peruano', mensaje: 'Feliz día a todos los niños del Perú.',
    emoji: '🧸', particulas: ['🎈', '🧸', '🪁', '🍭', '⭐'], efecto: 'subir',
    fondo: 'linear-gradient(135deg, #e8f7ff 0%, #fff8e1 50%, #ffeef4 100%)', acento: '#0284c7'
  },
  tierra: {
    colores: ['#15803d', '#0369a1', '#bef264'], patron: 'hojas', escena: ['🌎', '🌱', '🌳'],
    titulo: 'Día de la Tierra', mensaje: 'Hoy y siempre, cuidemos nuestro planeta.',
    emoji: '🌎', particulas: ['🌱', '🍃', '🌿', '🌎'], efecto: 'caer',
    fondo: 'linear-gradient(135deg, #ecfdf3 0%, #f0f9ff 55%, #e9fbe9 100%)', acento: '#15803d'
  },
  trabajo: {
    colores: ['#c2410c', '#1e3a8a', '#fcd34d'], patron: 'confeti', escena: ['👷', '🛠️', '📦'],
    titulo: 'Día del Trabajo', mensaje: 'Feliz día a cada trabajador que mueve nuestra operación.',
    emoji: '👷', particulas: ['👷', '🛠️', '📦', '⭐'], efecto: 'caer',
    fondo: 'linear-gradient(135deg, #fff7e6 0%, #eef6ff 55%, #fff1e0 100%)', acento: '#c2410c'
  },
  madre: {
    colores: ['#be185d', '#9d174d', '#fecdd3'], patron: 'corazones', escena: ['💐', '❤️', '🌹'],
    titulo: 'Día de la Madre', mensaje: 'Feliz día a todas las mamás. ¡Gracias por todo!',
    emoji: '💐', particulas: ['💐', '🌹', '❤️', '🌷', '💖'], efecto: 'subir',
    fondo: 'linear-gradient(135deg, #fff0f5 0%, #fff7fb 50%, #ffe4ef 100%)', acento: '#be185d'
  },
  bandera: {
    colores: ['#c8102e', '#8f0b20', '#ffffff'], patron: 'bandera', escena: ['🇵🇪', '⭐', '🎖️'],
    titulo: 'Día de la Bandera', mensaje: 'Honramos nuestra bandera y a los héroes de Arica.',
    emoji: '🇵🇪', particulas: ['🇵🇪', '⭐'], efecto: 'caer',
    fondo: 'linear-gradient(135deg, #fff0f0 0%, #ffffff 50%, #ffe5e5 100%)', acento: '#c8102e'
  },
  padre: {
    colores: ['#1d4ed8', '#0f172a', '#93c5fd'], patron: 'estrellas', escena: ['👔', '🏆', '💙'],
    titulo: 'Día del Padre', mensaje: 'Feliz día a todos los papás de la familia HCO.',
    emoji: '👔', particulas: ['👔', '🏆', '⭐', '💙'], efecto: 'caer',
    fondo: 'linear-gradient(135deg, #eaf3ff 0%, #f4f8ff 50%, #e3edff 100%)', acento: '#1d4ed8'
  },
  campesino: {
    colores: ['#a16207', '#3f6212', '#fde047'], patron: 'hojas', escena: ['🌽', '🌾', '🥔'],
    titulo: 'Día del Campesino', mensaje: 'Gracias a quienes trabajan nuestra tierra.',
    emoji: '🌽', particulas: ['🌽', '🥔', '🌾', '☀️'], efecto: 'caer',
    fondo: 'linear-gradient(135deg, #fffbe6 0%, #f3fbe9 55%, #fff4dc 100%)', acento: '#a16207'
  },
  sanPedro: {
    colores: ['#0369a1', '#075985', '#fbbf24'], patron: 'burbujas', escena: ['⛵', '🐟', '⚓'],
    titulo: 'San Pedro y San Pablo', mensaje: 'Feliz día a los pescadores del Perú.',
    emoji: '⛵', particulas: ['🐟', '⛵', '🌊', '🔑'], efecto: 'caer',
    fondo: 'linear-gradient(135deg, #e6f6ff 0%, #f0fbff 55%, #e2f0ff 100%)', acento: '#0369a1'
  },
  fap: {
    colores: ['#1e3a8a', '#0c4a6e', '#ffffff'], patron: 'cielo', escena: ['✈️', '☁️', '🇵🇪'],
    titulo: 'Día de la Fuerza Aérea del Perú', mensaje: 'Homenaje a la FAP y al héroe José Quiñones.',
    emoji: '✈️', particulas: ['caza'], efecto: 'volar', // 'caza' = avión de guerra dibujado en SVG
    fondo: 'linear-gradient(135deg, #e8f1ff 0%, #f5f9ff 50%, #dfeaff 100%)', acento: '#1e40af'
  },
  independencia: {
    colores: ['#c8102e', '#8f0b20', '#ffffff'], patron: 'bandera', escena: ['🇵🇪', '🎆', '🎉'],
    titulo: 'Fiestas Patrias', mensaje: '¡Felices Fiestas Patrias! ¡Viva el Perú!',
    emoji: '🇵🇪', particulas: ['🇵🇪', '🎉', '⭐', '🎆'], efecto: 'caer',
    fondo: 'linear-gradient(135deg, #ffecec 0%, #ffffff 48%, #ffe1e1 100%)', acento: '#c8102e'
  },
  junin: {
    colores: ['#b91c1c', '#7f1d1d', '#ffffff'], patron: 'bandera', escena: ['🐎', '🇵🇪', '⚔️'],
    titulo: 'Batalla de Junín', mensaje: 'Recordamos la gesta heroica de Junín.',
    emoji: '🐎', particulas: ['🇵🇪', '⭐'], efecto: 'caer',
    fondo: 'linear-gradient(135deg, #fff0f0 0%, #ffffff 50%, #ffe8e8 100%)', acento: '#b91c1c'
  },
  arequipa: {
    colores: ['#9a3412', '#475569', '#fed7aa'], patron: 'confeti', escena: ['🌋', '🎉', '⛪'],
    titulo: 'Aniversario de Arequipa', mensaje: '¡Feliz aniversario, Ciudad Blanca!',
    emoji: '🌋', particulas: ['🎉', '✨', '🎊'], efecto: 'caer',
    fondo: 'linear-gradient(135deg, #f8fafc 0%, #fff7ed 55%, #eef2ff 100%)', acento: '#9a3412'
  },
  santaRosa: {
    colores: ['#be123c', '#881337', '#fecdd3'], patron: 'corazones', escena: ['🌹', '🌸', '🙏'],
    titulo: 'Santa Rosa de Lima', mensaje: 'Feliz día de Santa Rosa de Lima.',
    emoji: '🌹', particulas: ['🌹', '🌸', '✨'], efecto: 'caer',
    fondo: 'linear-gradient(135deg, #fff0f3 0%, #fff8f9 55%, #ffe8ee 100%)', acento: '#be123c'
  },
  primavera: {
    colores: ['#db2777', '#65a30d', '#fde047'], patron: 'flores', escena: ['🌸', '🦋', '🌼'],
    titulo: 'Día de la Primavera', mensaje: '¡Llegó la primavera! Que florezcan los buenos resultados.',
    emoji: '🌸', particulas: ['🌸', '🌼', '🌷', '🦋', '🌺'], efecto: 'caer',
    fondo: 'linear-gradient(135deg, #fff0f7 0%, #f7ffe9 55%, #fff9e6 100%)', acento: '#db2777'
  },
  senorMilagros: {
    colores: ['#6b21a8', '#3b0764', '#e9d5ff'], patron: 'estrellas', escena: ['💜', '🕯️', '🙏'],
    titulo: 'Mes del Señor de los Milagros', mensaje: 'Octubre, mes morado. Que nos acompañe la fe.',
    emoji: '💜', particulas: ['💜', '🕯️', '🌸'], efecto: 'subir', sutil: true,
    fondo: 'linear-gradient(135deg, #f3ecff 0%, #faf5ff 55%, #ece3ff 100%)', acento: '#6b21a8'
  },
  angamos: {
    colores: ['#1e3a8a', '#0c4a6e', '#c8102e'], patron: 'burbujas', escena: ['⚓', '🚢', '🌊'],
    titulo: 'Combate de Angamos', mensaje: 'Honramos a Miguel Grau, el Caballero de los Mares.',
    emoji: '⚓', particulas: ['⚓', '🌊', '🇵🇪'], efecto: 'caer',
    fondo: 'linear-gradient(135deg, #e7f1ff 0%, #f5f9ff 50%, #e0ecff 100%)', acento: '#1e3a8a'
  },
  criolla: {
    colores: ['#c2410c', '#4c1d95', '#fdba74'], patron: 'estrellas', escena: ['🎸', '🎃', '👻'],
    titulo: 'Canción Criolla y Halloween', mensaje: '¡Feliz Día de la Canción Criolla! … y feliz Halloween 🎃',
    emoji: '🎸', particulas: ['🎸', '🎶', '🎃', '👻', '🦇'], efecto: 'caer',
    fondo: 'linear-gradient(135deg, #fff1e0 0%, #fff8ec 50%, #f3e8ff 100%)', acento: '#c2410c'
  },
  todosSantos: {
    colores: ['#92400e', '#451a03', '#fde68a'], patron: 'estrellas', escena: ['🕯️', '🌼', '✨'],
    titulo: 'Día de Todos los Santos', mensaje: 'Un día para recordar y honrar.',
    emoji: '🕯️', particulas: ['🕯️', '🌼', '✨'], efecto: 'subir', sutil: true,
    fondo: 'linear-gradient(135deg, #fffaf0 0%, #f8f5ff 55%, #fff5e6 100%)', acento: '#92400e'
  },
  difuntos: {
    colores: ['#475569', '#1e293b', '#e9d5ff'], patron: 'estrellas', escena: ['🕊️', '🕯️', '🌼'],
    titulo: 'Día de los Fieles Difuntos', mensaje: 'Recordamos con cariño a quienes ya no están.',
    emoji: '🕊️', particulas: ['🕊️', '🌼', '🕯️'], efecto: 'subir', sutil: true,
    fondo: 'linear-gradient(135deg, #f8fafc 0%, #f5f3ff 55%, #f1f5f9 100%)', acento: '#475569'
  },
  hombre: {
    colores: ['#1d4ed8', '#0c4a6e', '#7dd3fc'], patron: 'estrellas', escena: ['🧔', '🏆', '💙'],
    titulo: 'Día del Hombre', mensaje: 'Feliz día a todos los hombres del equipo.',
    emoji: '🧔', particulas: ['💙', '⭐', '🏆'], efecto: 'caer',
    fondo: 'linear-gradient(135deg, #e9f2ff 0%, #f4f8ff 55%, #e5eeff 100%)', acento: '#1d4ed8'
  },
  inmaculada: {
    colores: ['#1e40af', '#1e3a8a', '#dbeafe'], patron: 'estrellas', escena: ['🤍', '🕊️', '✨'],
    titulo: 'Inmaculada Concepción', mensaje: 'Feliz día de la Inmaculada Concepción.',
    emoji: '🤍', particulas: ['🤍', '✨', '🕊️'], efecto: 'caer', sutil: true,
    fondo: 'linear-gradient(135deg, #f0f7ff 0%, #ffffff 55%, #eaf3ff 100%)', acento: '#1e40af'
  },
  ayacucho: {
    colores: ['#b91c1c', '#7f1d1d', '#ffffff'], patron: 'bandera', escena: ['🇵🇪', '⚔️', '🎖️'],
    titulo: 'Batalla de Ayacucho', mensaje: 'Recordamos la batalla que selló nuestra independencia.',
    emoji: '🇵🇪', particulas: ['🇵🇪', '⭐'], efecto: 'caer',
    fondo: 'linear-gradient(135deg, #fff0f0 0%, #ffffff 50%, #ffe7e7 100%)', acento: '#b91c1c'
  },
  nochebuena: {
    colores: ['#15803d', '#7f1d1d', '#fde047'], patron: 'nieve', escena: ['🎄', '⭐', '🎁'],
    titulo: 'Nochebuena', mensaje: '¡Feliz Nochebuena! Que la pases en familia.',
    emoji: '🎄', particulas: ['❄️', '⭐', '🎁', '🎄', '✨'], efecto: 'caer',
    fondo: 'linear-gradient(135deg, #eafaf0 0%, #fff5f5 55%, #e8f6ee 100%)', acento: '#15803d'
  },
  navidad: {
    colores: ['#b91c1c', '#14532d', '#fde047'], patron: 'nieve', escena: ['🎅', '🎄', '🎁'],
    titulo: 'Navidad', mensaje: '¡Feliz Navidad les desea la familia HCO!',
    emoji: '🎅', particulas: ['❄️', '🎄', '🎁', '⭐', '🎅'], efecto: 'caer',
    fondo: 'linear-gradient(135deg, #fff0f0 0%, #f2fbf5 55%, #ffeaea 100%)', acento: '#b91c1c'
  },
  finAnio: {
    colores: ['#b7791f', '#1e1b4b', '#f5d36b'], patron: 'confeti', escena: ['🥂', '🎆', '🕛'],
    titulo: 'Fin de Año', mensaje: '¡Gracias por este año! Nos vemos en el próximo.',
    emoji: '🥂', particulas: ['🥂', '🎆', '✨', '🎉', '⭐'], efecto: 'caer',
    fondo: 'linear-gradient(135deg, #fff7d6 0%, #f3f0ff 55%, #fff1dc 100%)', acento: '#b7791f'
  }
};

// Fechas fijas: 'MM-DD' → [tema, feriado nacional]
const FIJAS = {
  '01-01': ['anioNuevo', true],
  '01-06': ['reyes', false],
  '01-18': ['lima', false],
  '02-02': ['candelaria', false],
  '03-08': ['mujer', false],
  '03-22': ['agua', false],
  '04-22': ['tierra', false],
  '05-01': ['trabajo', true],
  '06-07': ['bandera', true],
  '06-24': ['campesino', false],
  '06-29': ['sanPedro', true],
  '07-23': ['fap', true],
  '07-28': ['independencia', true],
  '07-29': ['independencia', true],
  '08-06': ['junin', true],
  '08-15': ['arequipa', false],
  '08-30': ['santaRosa', true],
  '09-23': ['primavera', false],
  '10-08': ['angamos', true],
  '10-31': ['criolla', false],
  '11-01': ['todosSantos', true],
  '11-02': ['difuntos', false],
  '11-19': ['hombre', false],
  '12-08': ['inmaculada', true],
  '12-09': ['ayacucho', true],
  '12-24': ['nochebuena', false],
  '12-25': ['navidad', true],
  '12-31': ['finAnio', false]
};

const armar = (clave, feriado, extra = {}) => ({ id: clave, ...T[clave], feriado, ...extra });

/**
 * Tema festivo para una fecha, o null si es un día normal.
 * Prioridad: fecha fija / móvil del día → Semana Santa → temporada (carnavales, octubre morado).
 */
export const obtenerFechaCelebre = (fecha = new Date()) => {
  const anio = fecha.getFullYear();
  const mm = String(fecha.getMonth() + 1).padStart(2, '0');
  const dd = String(fecha.getDate()).padStart(2, '0');

  // 1. Fechas móviles de un día
  if (mismoDia(fecha, enesimoDiaSemana(anio, 1, 6, 1))) return armar('piscoSour', false);   // 1er sábado de febrero
  if (mismoDia(fecha, enesimoDiaSemana(anio, 3, 0, 2))) return armar('nino', false);        // 2do domingo de abril
  if (mismoDia(fecha, enesimoDiaSemana(anio, 4, 0, 2))) return armar('madre', false);       // 2do domingo de mayo
  if (mismoDia(fecha, enesimoDiaSemana(anio, 5, 0, 3))) return armar('padre', false);       // 3er domingo de junio

  // 2. Fechas fijas
  const fija = FIJAS[`${mm}-${dd}`];
  if (fija) return armar(fija[0], fija[1]);

  // 3. Semana Santa (Domingo de Ramos → Domingo de Resurrección)
  const pascua = domingoPascua(anio);
  if (mismoDia(fecha, pascua)) return armar('pascua', false);
  if (mismoDia(fecha, sumarDias(pascua, -3))) return armar('semanaSanta', true, { titulo: 'Jueves Santo' });
  if (mismoDia(fecha, sumarDias(pascua, -2))) return armar('semanaSanta', true, { titulo: 'Viernes Santo' });
  if (fecha >= sumarDias(pascua, -7) && fecha < pascua) return armar('semanaSanta', false);

  // 4. Temporadas (todo el mes / varias semanas)
  if (mm === '10') return armar('senorMilagros', false, { temporada: true });                                 // todo octubre
  if (mm === '02' || (mm === '03' && Number(dd) <= 7)) return armar('carnaval', false, { temporada: true }); // carnavales

  return null;
};

/**
 * Tema del menú: el de HOY; si hoy no hay una fecha propia pero MAÑANA sí, se muestra
 * la víspera ("Mañana se celebra…", con `manana: true`).
 * Prioridad: fecha de hoy → fecha de mañana → temporada de hoy (carnavales / octubre).
 */
export const obtenerTemaMenu = (fecha = new Date()) => {
  const hoy = obtenerFechaCelebre(fecha);
  if (hoy && !hoy.temporada) return hoy;

  const manana = obtenerFechaCelebre(sumarDias(fecha, 1));
  // Mañana cuenta si es una fecha propia, o si mañana EMPIEZA una temporada (p. ej. 30 de setiembre)
  if (manana && (!manana.temporada || !hoy || hoy.id !== manana.id)) {
    return {
      ...manana,
      manana: true,
      tituloOriginal: manana.titulo,
      mensaje: manana.feriado
        ? `Mañana es feriado nacional: ${manana.titulo}. ¡Disfrútalo!`
        : `Prepárate, mañana celebramos: ${manana.titulo}.`
    };
  }
  return hoy;
};

/** Lee ?fecha=AAAA-MM-DD o ?fecha=MM-DD de la URL (para previsualizar temas). */
export const fechaDesdeUrl = (search) => {
  const valor = new URLSearchParams(search).get('fecha');
  if (!valor) return null;
  let m = valor.match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/);
  if (m) return new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), 12);
  m = valor.match(/^(\d{1,2})-(\d{1,2})$/);
  if (m) return new Date(new Date().getFullYear(), Number(m[1]) - 1, Number(m[2]), 12);
  return null;
};
