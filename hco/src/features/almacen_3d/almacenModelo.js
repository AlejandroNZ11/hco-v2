// =========================================================================
// MODELO DEL ALMACÉN
// =========================================================================
// Código de ubicación:  RR-PPP-N
//   RR  = rack (2 dígitos)          ej. 07
//   PPP = profundidad (3 dígitos)   ej. 007  (módulo a lo largo del rack)
//   N   = nivel (altura)            ej. 3    (1 = piso)
//
// ALTURA FIJA: cada rack tiene una altura medida en "niveles base"
// (por defecto 6). Si una profundidad tiene otra cantidad de niveles
// (2, 3, 4, 5, 7…), esos niveles se reparten DENTRO de la misma altura,
// no se apilan encima. Ej. 4 niveles en un rack de 6 → alturas 1.5 c/u,
// o personalizadas de abajo hacia arriba "1,1,2,2".
//
// Prioridad de reglas para una profundidad:
//   1. posiciones["07-007"]   (cambio puntual: niveles, alturas, inactiva)
//   2. racksDetalle["07"]     (todo el rack: altura en niveles base, profundidades)
//   3. valores generales
// Luego los puentes quitan la parte de abajo en su rango de profundidades.
// =========================================================================

// Racks de peligrosos según el plano (de la pared del almacén hacia afuera):
// zona de ingreso | P1 | pasillo | P2·P3 | pasillo | P4·P5 | pasillo | P6
//   fila          = en qué fila (contando desde el frente) arranca su profundidad "desde".
//                   P1 arranca en la fila 7 (su 001 queda a la altura del 007 de P2).
//   pasilloAntes  = false → va espalda con espalda con el rack anterior.
const PELIGROSOS_INICIAL = {
  activo: true,
  lado: 'izquierda', // izquierda = pegado al rack 01, derecha = después del último rack
  separacion: 0, // metros entre el pasillo del almacén y el muro de peligrosos (0 = pared compartida)
  zonaIngreso: 6.5, // ancho libre entre la pared y P1 (pasillo de ingreso + antesala)
  antesala: 4.8, // zona de puertas: las puertas quedan a la mitad de este fondo (desde el frente)
  anchoPasilloIngreso: 3, // pasillo al aire libre de la puerta del almacén a la puerta de peligrosos
  adelante: 6, // metros que se corre todo peligrosos hacia el frente (lado del stage)
  racks: [
    { codigo: 'P1', desde: 1, hasta: 12, niveles: 5, fila: 7, pasilloAntes: false },
    { codigo: 'P2', desde: 1, hasta: 18, niveles: 5, fila: 1, pasilloAntes: true },
    { codigo: 'P3', desde: 1, hasta: 18, niveles: 5, fila: 1, pasilloAntes: false },
    { codigo: 'P4', desde: 1, hasta: 18, niveles: 5, fila: 1, pasilloAntes: true },
    { codigo: 'P5', desde: 1, hasta: 18, niveles: 5, fila: 1, pasilloAntes: false },
    { codigo: 'P6', desde: 1, hasta: 18, niveles: 5, fila: 1, pasilloAntes: true },
  ],
};

// Almacén de MÉDICOS, detrás de los racks 01·02 | 03·04 | 05·06 (según el plano).
// De izquierda a derecha en X (lado del rack 01 hacia afuera): M1 | pasillo | M2·M3 | pasillo | M4·M5 | pasillo | M6.
// Adelante (filas 1–14) está el cuarto con los racks 36 (bajo M5) y 37 (bajo M6), con su propia puerta.
//   fila      = fila del almacén de médicos donde arranca su profundidad "desde" (1 = junto al pasillo de atrás).
//   mismaXQue = va en la misma línea (X) que otro rack (36 bajo M5, 37 bajo M6).
const MEDICOS_INICIAL = {
  activo: true,
  x: 0, // metros desde el borde del almacén (lado del rack 01) donde empieza M1
  separacion: 0.3, // metros entre el pasillo de atrás y el muro de médicos
  puertaIngreso: 3.7, // metros desde el borde izquierdo del muro de médicos al centro de la puerta de máquinas (pasillo M1·M2)
  puertaPersonas: 8.5, // metros desde el borde izquierdo del muro de médicos al centro de la puerta de personas (pasillo M3·M4)
  nivelesPorDefecto: 6,
  // cuarto cerrado con puerta adelante (Puerta 1) y atrás (Puerta)
  cuarto: { activo: true, racks: ['36', '37'], hastaFila: 14 },
  racks: [
    { codigo: 'M1', desde: 1, hasta: 30, niveles: 6, fila: 1, pasilloAntes: false },
    { codigo: 'M2', desde: 1, hasta: 16, niveles: 6, fila: 15, pasilloAntes: true },
    { codigo: 'M3', desde: 1, hasta: 16, niveles: 6, fila: 15, pasilloAntes: false },
    { codigo: 'M4', desde: 1, hasta: 15, niveles: 6, fila: 16, pasilloAntes: true },
    { codigo: 'M5', desde: 1, hasta: 14, niveles: 6, fila: 16, pasilloAntes: false },
    { codigo: 'M6', desde: 1, hasta: 15, niveles: 6, fila: 16, pasilloAntes: true },
    { codigo: '36', desde: 1, hasta: 14, niveles: 6, fila: 1, mismaXQue: 'M5' },
    { codigo: '37', desde: 1, hasta: 14, niveles: 6, fila: 1, mismaXQue: 'M6' },
  ],
};

export const pad = (n, largo) => String(n).padStart(largo, '0');

// Racks largos (23 al 32): llegan a la profundidad 054 y tienen un segundo puente por la 044.
const RACKS_LARGOS = Array.from({ length: 10 }, (_, i) => 23 + i);

export const CONFIG_INICIAL = {
  version: 8,
  racks: 35,
  // Pasillo por la parte de atrás de los racks (m, 0 = sin pasillo) y túneles (paso por los puentes).
  anchoPasilloAtras: 3.2,
  tuneles: true,
  // Pasillo entre el stage y el frente de los racks (m). Sigue por las puertas hasta peligrosos.
  pasilloFrente: 1.5,
  profundidades: 44,
  nivelesBase: 6,
  // Pallets que entran en cada ubicación (1 o 2; en puentes puede ser 2, 3 o 4).
  palletsPorUbicacion: 1,
  // Racks después de los cuales hay pasillo. El resto va espalda con espalda (por defecto 01·02 | 03·04 … 35 solo).
  // Antes del rack 01 y después del último siempre hay pasillo.
  pasillosDespuesDe: null, // null = pasillosPares()
  // Cambios por rack: { "07": { profundidades: 35, niveles: 7, pallets: 2 } }  (niveles = altura del rack)
  racksDetalle: Object.fromEntries(RACKS_LARGOS.map((r) => [pad(r, 2), { profundidades: 54 }])),
  // Cambios por profundidad: { "07-007": { niveles: 4, alturas: [1,1,2,2], pallets: 2 }, "10-012": { inactiva: true } }
  posiciones: {},
  // Puentes: paso por debajo del rack, de la profundidad `desde` a `hasta`.
  // nivelesLibres = alto del paso medido en niveles base.
  // racks vacío = todos los racks del almacén principal; para peligrosos se nombran (["P2","P3"]).
  // nivelesArriba = cuántas ubicaciones hay sobre el paso (2, 3 o 4; null = las que salgan de la altura).
  // pallets = pallets por ubicación en el puente (null = los del rack).
  // ubicacionesAncho = cuántas ubicaciones hay a lo ancho sobre el puente. Ej. puente en las posiciones
  // 024–026 con 2: el puente lleva la 024 y la 025 (anchas) y la 026 sigue después del puente
  // (el rack termina una antes, como con una columna). null = una por profundidad.
  // soloVigas = el puente no tiene ubicaciones, solo vigas de amarre: sus posiciones no se cuentan
  // (la numeración sigue después del puente y el rack termina antes, como con una columna).
  puentes: [
    { desde: 20, hasta: 20, nivelesLibres: 2, racks: [], nivelesArriba: null, pallets: null },
    { desde: 44, hasta: 44, nivelesLibres: 2, racks: RACKS_LARGOS, nivelesArriba: null, pallets: null },
    { desde: 3, hasta: 4, nivelesLibres: 2, racks: ['P2', 'P3', 'P4', 'P5'], nivelesArriba: null, pallets: null },
    { desde: 3, hasta: 4, nivelesLibres: 2, racks: ['M5', 'M4'], nivelesArriba: null, pallets: null },
  ],
  // Columnas del edificio: ocupan `ocupa` posiciones del rack desde la posición física `desde`.
  // El rack no se alarga: pierde esas profundidades (la numeración sigue sin saltarse y termina antes)
  // y los puentes se quedan en su sitio. racks vacío = todos los del almacén principal.
  // En peligrosos y médicos se nombran y `desde` se cuenta desde el inicio del rack.
  // tipo: 'columna' o 'muro'.
  columnas: [{ racks: ['M5'], desde: 5, ocupa: 1, tipo: 'columna' }],
  // Rackbays: estantería dentro de un nivel del rack. Ocupa `ocupa` profundidades (2) desde `desde`,
  // en el nivel `nivel` (ese nivel deja de ser ubicación normal) y, con espalda, también el rack de atrás
  // (el que va espalda con espalda) en las mismas profundidades.
  // Tiene sus propias ubicaciones R + rack + profundidad (2 díg.) + nivel: R03043 = rack 03, prof. 04, nivel 3.
  // Es un flow rack: cada profundidad del rackbay es un carril de rodillos, uno al lado del otro a lo largo
  // del rack (01 del lado de la profundidad más baja), que cruza todo el fondo (se carga por la espalda).
  // La numeración sigue en el siguiente rackbay del mismo rack
  // (01–07 en el primero, 08–14 en el segundo…).
  rackbays: [],
  // Rótulo colgado en la punta de cada rack (número con flecha hacia su pasillo).
  rotulos: { activo: true, altura: 4.5, atras: true },
  // ¿Pasillo después del último rack? (el 35 va pegado al muro)
  pasilloAlFinal: false,
  // Ancho del pasillo después del último rack (m, null = el ancho de pasillo normal).
  anchoPasilloFinal: null,
  // Ancho del pasillo al costado del rack 01 (m, null = el ancho de pasillo normal).
  anchoPasilloInicio: null,
  // Líneas peatonales: franja de cebra en el borde exterior (lado del muro) de los pasillos del contorno.
  // atras = pasillos de atrás, frente = pasillo del frente (lado del stage), final = pasillo después del último rack.
  // atrasDesde / atrasHasta = racks entre los que va la franja de atrás (null = todo el ancho).
  // inicio = pasillo al costado del rack 01. tuneles = franja a un lado de cada túnel (ladoTunel 'fondo' o 'frente').
  peatonal: {
    activo: true, ancho: 1.2, atras: true, atrasDesde: null, atrasHasta: 32, frente: true, final: true, inicio: true,
    tuneles: true, anchoTunel: 0.6, ladoTunel: 'fondo',
  },
  // Apiladores (montacargas retráctiles): cuántos en cada pasillo. antesDe = rack que está después del pasillo.
  apiladores: [
    { antesDe: 3, cantidad: 1 },
    { antesDe: 23, cantidad: 2 },
  ],
  // Ubicaciones con enrejado (jaula), por rack y rango de profundidades. hastaNivel = la jaula llega
  // hasta ese nivel (null = toda la altura). Ej. M1 009–010 enrejado hasta el nivel 4 (5 y 6 libres).
  enrejados: [
    { rack: 'P6', desde: 1, hasta: 12, hastaNivel: null },
    { rack: 'M1', desde: 9, hasta: 10, hastaNivel: 4 },
  ],
  medidas: {
    anchoPosicion: 1.2,
    altoNivel: 1.5, // alto de un nivel base
    fondoRack: 1.1,
    pasillo: 3.2,
    espalda: 0.25,
  },
  // Zona de stage al frente (lado de la profundidad 001) con rampas (andenes) en el borde.
  stage: { activo: true, fondo: 15, rampas: 6, anchoRampa: 3.5 },
  // Lean Corner: zona dentro del stage, pegada al muro del lado del rack 01 ('inicio') o del último ('final').
  // Tiene módulos de trabajo (escritorio + silla) en la pared y al fondo, tableros alrededor del logo
  // pintado en el piso, una grilla amarilla, un pasillo peatonal y una puerta en el muro del frente.
  // ancho = metros desde el muro; el fondo es el del stage.
  // giroLogo = giro extra del texto del logo en grados (0 = como en el plano: a lo largo del hexágono, de punta a punta); totem/impresora = tótem HCO e impresora en el hueco entre los módulos 2 y 3.
  leanCorner: {
    activo: true, lado: 'inicio', ancho: 10, logo: '3M', giroLogo: 0, logoColor: '#ef0000', logoFondo: '#ffffff',
    totem: true, totemColor: '#e11d2a', totemTexto: 'HCO', impresora: true,
  },
  // Almacén de peligrosos al costado. Códigos como P2-007-1 (rack P2, profundidad 007, nivel 1).
  peligrosos: PELIGROSOS_INICIAL,
  // Almacén de médicos detrás de los racks. Códigos como M1-009-4 o 36-005-2.
  medicos: MEDICOS_INICIAL,
};

// Pasillo después de cada rack impar: 01 | 02·03 | 04·05 | …
export const pasillosImpares = (racks) => Array.from({ length: racks - 1 }, (_, i) => i + 1).filter((r) => r % 2 === 1);
// Pasillo después de cada rack par: 01·02 | 03·04 | … (el último impar queda solo, ej. 35)
export const pasillosPares = (racks) => Array.from({ length: racks - 1 }, (_, i) => i + 1).filter((r) => r % 2 === 0);

// ---------------------------------------------------------------------------
// Códigos
// ---------------------------------------------------------------------------
// Racks del almacén principal son números (1..35); los de peligrosos y médicos son textos ("P2", "M1", "36").
// "36" y "37" son de médicos: se registran para que leerRack("36") devuelva el texto y no el número.
const CODIGOS_ZONA = new Set();
const registrarZonas = (cfg) => {
  CODIGOS_ZONA.clear();
  [...(cfg.peligrosos?.racks || []), ...(cfg.medicos?.racks || [])].forEach((x) => CODIGOS_ZONA.add(String(x.codigo)));
};
/** ¿Es un rack de peligrosos o de médicos? (no del almacén principal) */
export const esRackPeligrosos = (r) => typeof r === 'string';
export const esRackZona = esRackPeligrosos;
export const codRack = (r) => (esRackPeligrosos(r) ? r : pad(r, 2));
export const leerRack = (t) => {
  const s = String(t).trim().toUpperCase();
  if (/^\d+$/.test(s)) return CODIGOS_ZONA.has(String(+s)) ? String(+s) : +s;
  return s;
};
export const codProf = (p) => pad(p, 3);
export const codigoUbicacion = (r, p, n) => `${codRack(r)}-${codProf(p)}-${n}`;
export const claveProf = (r, p) => `${codRack(r)}-${codProf(p)}`;

/** Código de una ubicación de rackbay: R03043 = rack 03, profundidad 04, nivel 3. */
export const codigoRackbay = (r, pos, n) => `R${codRack(r)}${pad(pos, 2)}${n}`;
/** "R03043", "R03-04-3", "r3 4 3" → { rack, pos, nivel } (o null). */
export const leerCodigoRackbay = (valor) => {
  const t = String(valor ?? '').trim().toUpperCase();
  const m = t.match(/^R(\d{2}|[A-Z]\d)(\d{2})(\d)$/) || t.match(/^R[^A-Z0-9]*(\d{1,2}|[A-Z]\d)[^A-Z0-9]+(\d{1,3})[^A-Z0-9]+(\d)$/);
  return m ? { rack: leerRack(m[1]), pos: +m[2], nivel: +m[3] } : null;
};
export const esCodigoRackbay = (c) => /^R/.test(String(c ?? '').trim().toUpperCase()) && !!leerCodigoRackbay(c);

/** Acepta "07-007-3", "7-7-3", "070073", "P2-007-1", "P20071", "R03043" y devuelve el código normalizado (o null). */
export const normalizarUbicacion = (valor) => {
  const t = String(valor ?? '').trim().toUpperCase();
  if (!t) return null;
  const rb = leerCodigoRackbay(t);
  if (rb) return codigoRackbay(rb.rack, rb.pos, rb.nivel);
  let m = t.match(/^(\d{1,2}|[A-Z][A-Z0-9]{0,3})[^A-Z0-9]+(\d{1,3})[^A-Z0-9]+(\d{1,2})$/);
  if (!m) m = t.match(/^(\d{2}|[A-Z]\d)(\d{3})(\d{1,2})$/);
  if (!m) return null;
  return codigoUbicacion(leerRack(m[1]), +m[2], +m[3]);
};

/**
 * { rack, prof, nivel } de un código. Para un rackbay (R03043) devuelve la profundidad y el nivel
 * del rack donde está el rackbay (con cfg) y en `rackbay` su profundidad y nivel propios.
 */
export const separarCodigo = (codigo, cfg = null) => {
  const rb = leerCodigoRackbay(codigo);
  if (rb) {
    const ubic = cfg ? ubicarRackbay(cfg, rb.rack, rb.pos) : null;
    return { rack: rb.rack, prof: ubic ? ubic.bay.desde : null, nivel: ubic ? ubic.bay.nivel : null, rackbay: { ...rb, bay: ubic?.bay ?? null } };
  }
  const [r, p, n] = codigo.split('-');
  return { rack: leerRack(r), prof: +p, nivel: +n };
};

/** "1,1,2,2" → [1,1,2,2]  (o null si no es válido) */
export const leerAlturas = (texto) => {
  const v = String(texto ?? '').split(/[,;\s]+/).filter(Boolean).map((x) => parseFloat(x.replace(',', '.')));
  return v.length && v.every((x) => Number.isFinite(x) && x > 0) ? v : null;
};

const redondear = (x) => Math.round(x * 1000) / 1000;

// ---------------------------------------------------------------------------
// Configuración
// ---------------------------------------------------------------------------
/** Completa una config guardada con los valores por defecto (y migra versiones viejas). */
export const completarConfig = (c) => {
  const base = { ...CONFIG_INICIAL, ...(c || {}) };
  let pasillos = base.pasillosDespuesDe;
  if (!Array.isArray(pasillos)) {
    // versión 1 usaba "disposicion"
    if (base.disposicion === 'B') pasillos = Array.from({ length: base.racks - 1 }, (_, i) => i + 1).filter((r) => r % 2 === 0);
    else if (base.disposicion === 'C') pasillos = Array.from({ length: base.racks - 1 }, (_, i) => i + 1);
    else pasillos = pasillosPares(base.racks);
  }
  // Antes de la versión 3 peligrosos era un ejemplo: se reemplaza por el del plano.
  const viejo = !c || (c.version ?? 1) < 3;
  const antesV4 = !!c && (c.version ?? 1) < 4;
  const antesV5 = !!c && (c.version ?? 1) < 5;
  const antesV6 = !!c && (c.version ?? 1) < 6;
  // los códigos de médicos se registran antes de leer racks ("36" → texto)
  registrarZonas({ peligrosos: c?.peligrosos || PELIGROSOS_INICIAL, medicos: c?.medicos || MEDICOS_INICIAL });
  let puentesGuardados = Array.isArray(c?.puentes) ? c.puentes : CONFIG_INICIAL.puentes;
  if (viejo && c) puentesGuardados = [...puentesGuardados, ...CONFIG_INICIAL.puentes.filter((b) => b.racks.some(esRackPeligrosos))];
  // v4: base 044; racks 23–32 hasta 054 con un segundo puente en la 044
  let racksDetalle = c ? { ...(c.racksDetalle || {}) } : structuredClone(CONFIG_INICIAL.racksDetalle);
  if (antesV4) {
    if (base.profundidades === 43) base.profundidades = 44;
    RACKS_LARGOS.forEach((r) => {
      const k = pad(r, 2);
      if (!racksDetalle[k]?.profundidades) racksDetalle[k] = { ...racksDetalle[k], profundidades: 54 };
    });
    if (!puentesGuardados.some((b) => +b.desde === 44)) puentesGuardados = [...puentesGuardados, CONFIG_INICIAL.puentes[1]];
    // la foto muestra 23·24 espalda con espalda: 01·02 | 03·04 … 35 solo
    if (JSON.stringify(pasillos) === JSON.stringify(pasillosImpares(base.racks))) pasillos = pasillosPares(base.racks);
  }
  // v6: almacén de médicos (túnel M5·M4 en 003–004)
  if (antesV6 && !puentesGuardados.some((b) => (b.racks || []).map(String).includes('M5'))) puentesGuardados = [...puentesGuardados, CONFIG_INICIAL.puentes[3]];
  const numOpc = (v, min, max) => (v == null || v === '' || !Number.isFinite(+v) ? null : Math.min(max, Math.max(min, Math.round(+v))));
  const puentes = puentesGuardados.map((b) => {
    const desde = +(b.desde ?? b.profundidad ?? 1);
    return {
      desde,
      hasta: Math.max(desde, +(b.hasta ?? desde)),
      nivelesLibres: +(b.nivelesLibres ?? 0),
      racks: (b.racks || []).map(leerRack),
      nivelesArriba: numOpc(b.nivelesArriba, 1, 10),
      pallets: numOpc(b.pallets, 1, 4),
      ubicacionesAncho: numOpc(b.ubicacionesAncho, 1, 10),
      soloVigas: !!b.soloVigas,
    };
  });
  let columnasGuardadas = Array.isArray(c?.columnas) ? c.columnas : CONFIG_INICIAL.columnas;
  if (antesV6 && !columnasGuardadas.some((k) => (k.racks || []).map(String).includes('M5'))) columnasGuardadas = [...columnasGuardadas, ...CONFIG_INICIAL.columnas];
  const columnas = columnasGuardadas.map((k) => ({
    racks: (k.racks || []).map(leerRack),
    tipo: k.tipo === 'muro' ? 'muro' : 'columna',
    // formato anterior: { despuesDe, ancho }
    desde: Math.max(1, Math.round(+(k.desde ?? (+k.despuesDe || 0) + 1) || 1)),
    ocupa: Math.max(1, Math.round(+(k.ocupa ?? k.ancho) || 1)),
  }));
  const pel = { ...PELIGROSOS_INICIAL, ...(viejo ? {} : c?.peligrosos || {}) };
  if (antesV5 && (pel.adelante == null || +pel.adelante === 3)) pel.adelante = PELIGROSOS_INICIAL.adelante; // v5: más abajo
  const normRack = (x, porDefecto) => {
    const desde = Math.max(1, +x.desde || 1);
    const cod = String(x.codigo || porDefecto).toUpperCase();
    return {
      codigo: /^\d+$/.test(cod) ? String(+cod) : cod,
      desde,
      hasta: Math.max(desde, +x.hasta || 1),
      niveles: Math.max(1, +x.niveles || 1),
      fila: Math.max(1, +(x.fila ?? desde) || 1),
      pasilloAntes: x.pasilloAntes !== false,
      pallets: x.pallets ? Math.min(4, Math.max(1, +x.pallets)) : null,
      mismaXQue: x.mismaXQue ? String(x.mismaXQue).toUpperCase() : null,
    };
  };
  pel.racks = (pel.racks || []).map((x) => normRack(x, 'P1'));
  const med = { ...MEDICOS_INICIAL, ...(c?.medicos || {}) };
  med.cuarto = { ...MEDICOS_INICIAL.cuarto, ...(c?.medicos?.cuarto || {}) };
  // v8: el ingreso tiene dos puertas; la de máquinas pasa al pasillo de M1·M2 (antes 5.5, luego 2.9)
  if (!!c && (c.version ?? 1) < 8 && [5.5, 2.9].includes(+med.puertaIngreso)) med.puertaIngreso = MEDICOS_INICIAL.puertaIngreso;
  med.cuarto.racks = (med.cuarto.racks || []).map((x) => String(x).toUpperCase());
  med.racks = (med.racks || []).map((x) => normRack(x, 'M1'));
  let enrejadosGuardados = viejo || !Array.isArray(c?.enrejados) ? CONFIG_INICIAL.enrejados : c.enrejados;
  if (antesV6 && !enrejadosGuardados.some((e) => String(e.rack).toUpperCase() === 'M1')) enrejadosGuardados = [...enrejadosGuardados, CONFIG_INICIAL.enrejados[1]];
  const enrejados = enrejadosGuardados.map((e) => {
    const desde = Math.max(1, +e.desde || 1);
    const hn = +e.hastaNivel;
    return { rack: leerRack(e.rack), desde, hasta: Math.max(desde, +e.hasta || desde), hastaNivel: hn >= 1 ? Math.round(hn) : null };
  });
  const rackbays = (Array.isArray(c?.rackbays) ? c.rackbays : []).map((b) => ({
    rack: leerRack(b.rack ?? 1),
    desde: Math.max(1, Math.round(+b.desde || 1)),
    ocupa: Math.max(1, Math.round(+b.ocupa || 2)),
    nivel: Math.max(1, Math.round(+b.nivel || 2)),
    profundidades: Math.min(99, Math.max(1, Math.round(+b.profundidades || 7))),
    niveles: Math.min(9, Math.max(1, Math.round(+b.niveles || 3))),
    espalda: b.espalda !== false,
    // alturas en niveles base: nivel 1 bajo (pallet en el piso) y alto del rackbay
    altoPiso: +b.altoPiso > 0 ? +b.altoPiso : 0.4,
    alto: +b.alto > 0 ? +b.alto : 1.5,
  }));
  const out = {
    ...base,
    version: 8,
    rackbays,
    anchoPasilloAtras: Math.max(0, +(base.anchoPasilloAtras ?? 3.2) || 0),
    tuneles: base.tuneles !== false,
    medicos: med,
    pasilloFrente: Math.max(0, +(base.pasilloFrente ?? 1.5) || 0),
    enrejados,
    columnas,
    palletsPorUbicacion: Math.min(4, Math.max(1, Math.round(+base.palletsPorUbicacion || 1))),
    rotulos: { ...CONFIG_INICIAL.rotulos, ...(c?.rotulos || {}) },
    pasilloAlFinal: !!base.pasilloAlFinal,
    anchoPasilloFinal: +base.anchoPasilloFinal > 0 ? +base.anchoPasilloFinal : null,
    anchoPasilloInicio: +base.anchoPasilloInicio > 0 ? +base.anchoPasilloInicio : null,
    peatonal: (() => {
      const p = { ...CONFIG_INICIAL.peatonal, ...(c?.peatonal || {}) };
      const rack = (v) => (v == null || v === '' || !(+v >= 1) ? null : Math.round(+v));
      return {
        activo: !!p.activo,
        ancho: +p.ancho > 0 ? +p.ancho : 1.2,
        atras: !!p.atras,
        atrasDesde: rack(p.atrasDesde),
        atrasHasta: rack(p.atrasHasta),
        frente: !!p.frente,
        final: !!p.final,
        inicio: !!p.inicio,
        tuneles: !!p.tuneles,
        anchoTunel: +p.anchoTunel > 0 ? +p.anchoTunel : 0.6,
        ladoTunel: p.ladoTunel === 'frente' ? 'frente' : 'fondo',
      };
    })(),
    apiladores: (Array.isArray(c?.apiladores) ? c.apiladores : CONFIG_INICIAL.apiladores).map((a) => ({
      antesDe: Math.max(1, Math.round(+a.antesDe || 1)),
      cantidad: Math.max(0, Math.round(+a.cantidad || 0)),
    })),
    pasillosDespuesDe: pasillos,
    stage: { ...CONFIG_INICIAL.stage, ...(c?.stage || {}) },
    leanCorner: (() => {
      const l = { ...CONFIG_INICIAL.leanCorner, ...(c?.leanCorner || {}) };
      const color = (v, d) => (/^#[0-9a-f]{6}$/i.test(String(v || '')) ? v : d);
      return {
        activo: l.activo !== false, lado: l.lado === 'final' ? 'final' : 'inicio', ancho: +l.ancho > 2 ? +l.ancho : 10, logo: String(l.logo ?? ''),
        giroLogo: [0, 90, 180, 270].includes(+l.giroLogo) ? +l.giroLogo : 0,
        logoColor: color(l.logoColor, '#ef0000'), logoFondo: color(l.logoFondo, '#ffffff'),
        totem: l.totem !== false, totemColor: color(l.totemColor, '#e11d2a'), totemTexto: String(l.totemTexto ?? 'HCO'), impresora: l.impresora !== false,
      };
    })(),
    peligrosos: pel,
    medidas: { ...CONFIG_INICIAL.medidas, ...(c?.medidas || {}) },
    racksDetalle,
    posiciones: { ...(c?.posiciones || {}) },
    puentes,
  };
  delete out.disposicion;
  registrarZonas(out);
  return out;
};

/** Definición de un rack de peligrosos o de médicos (o null). */
export const rackPeligrosos = (cfg, r) =>
  cfg.peligrosos.racks.find((x) => x.codigo === String(r)) || cfg.medicos?.racks.find((x) => x.codigo === String(r)) || null;
export const rackZona = rackPeligrosos;

/** 'peligrosos' | 'medicos' | null (almacén principal) */
export const zonaDe = (cfg, r) => {
  if (!esRackPeligrosos(r)) return null;
  if (cfg.peligrosos.racks.some((x) => x.codigo === r)) return 'peligrosos';
  if (cfg.medicos?.racks.some((x) => x.codigo === r)) return 'medicos';
  return null;
};

/** Racks de peligrosos que se dibujan (si la zona está activa). */
export const racksPeligrosos = (cfg) => (cfg.peligrosos.activo ? cfg.peligrosos.racks.map((x) => x.codigo) : []);
/** Racks de médicos que se dibujan (si la zona está activa). */
export const racksMedicos = (cfg) => (cfg.medicos?.activo ? cfg.medicos.racks.map((x) => x.codigo) : []);

/** Todos los racks: 1..N del almacén principal + los de peligrosos + los de médicos. */
export const listaRacks = (cfg) => {
  registrarZonas(cfg);
  return [...Array.from({ length: cfg.racks }, (_, i) => i + 1), ...racksPeligrosos(cfg), ...racksMedicos(cfg)];
};

/** Largo del rack en posiciones físicas (sin descontar columnas): 44, 54… */
export const largoRack = (cfg, r) => cfg.racksDetalle[codRack(r)]?.profundidades ?? cfg.profundidades;

/**
 * Columnas o muros que cortan el rack r, ordenados de adelante hacia el fondo.
 * Sin racks = todos los del almacén principal; en peligrosos y médicos hay que nombrarlos.
 */
export const columnasDeRack = (cfg, r) =>
  (cfg.columnas || [])
    .filter((k) => (k.racks?.length ? k.racks.some((x) => String(x) === String(r)) : !esRackPeligrosos(r)))
    .sort((a, b) => a.desde - b.desde);

/** Posiciones físicas del rack que ocupan columnas (dentro de su largo). */
const posicionesColumna = (cfg, r) => {
  const largo = largoRack(cfg, r);
  const ocupadas = new Set();
  columnasDeRack(cfg, r).forEach((k) => {
    for (let f = k.desde; f < k.desde + k.ocupa; f++) if (f <= largo) ocupadas.add(f);
  });
  return ocupadas;
};

/** Última profundidad del rack: el largo menos lo que ocupan las columnas (44 sin columnas → 43 con una). */
/** Puentes del almacén principal con menos ubicaciones a lo ancho que posiciones (ej. 3 posiciones, 2 ubicaciones). */
const puentesAnchos = (cfg, r) =>
  esRackPeligrosos(r)
    ? []
    : cfg.puentes
      .filter((b) => (b.soloVigas || (b.ubicacionesAncho && b.ubicacionesAncho < b.hasta - b.desde + 1)) && puenteAplica(b, r))
      .map((b) => ({ s: b.desde, L: b.hasta - b.desde + 1, N: b.soloVigas ? 0 : b.ubicacionesAncho }));

/**
 * Puentes "solo vigas" del rack r: dónde están (en filas, 0 = el frente) y a qué alturas van las vigas
 * (en niveles base, de abajo hacia arriba). Arrancan arriba del paso libre.
 */
export const puentesSoloVigas = (cfg, r) => {
  const altura = alturaRack(cfg, r);
  return cfg.puentes
    .filter((b) => b.soloVigas && puenteAplica(b, r))
    .map((b) => {
      let inicio;
      let fin;
      if (!esRackPeligrosos(r)) {
        if (b.desde > largoRack(cfg, r)) return null;
        inicio = b.desde - 1;
        fin = Math.min(b.hasta, largoRack(cfg, r));
      } else {
        const d = rackPeligrosos(cfg, r);
        if (!d || b.desde > d.hasta || b.hasta < d.desde) return null;
        inicio = filaDe(cfg, r, Math.max(b.desde, d.desde)) - 1;
        fin = filaDe(cfg, r, Math.min(b.hasta, d.hasta));
      }
      const libres = Math.min(+b.nivelesLibres || 0, altura);
      const k = b.nivelesArriba || Math.max(Math.round(altura - libres), 1);
      const alturas = Array.from({ length: k + 1 }, (_, i) => redondear(libres + (i * (altura - libres)) / k));
      return { puente: b, inicio, ancho: fin - inicio, libres, altura, alturas };
    })
    .filter(Boolean);
};

/** Última profundidad del rack: el largo menos columnas y menos lo que ahorran los puentes con ubicaciones anchas. */
export const profundidadesDeRack = (cfg, r) => {
  if (esRackPeligrosos(r)) return rackPeligrosos(cfg, r)?.hasta ?? 0;
  const largo = largoRack(cfg, r);
  const ahorro = puentesAnchos(cfg, r).filter((b) => b.s <= largo).reduce((s, b) => s + b.L - b.N, 0);
  return largo - posicionesColumna(cfg, r).size - ahorro;
};

/** [primera, última] profundidad del rack. */
export const rangoProfundidades = (cfg, r) =>
  esRackPeligrosos(r) ? [rackPeligrosos(cfg, r)?.desde ?? 1, profundidadesDeRack(cfg, r)] : [1, profundidadesDeRack(cfg, r)];

/** Altura del rack medida en niveles base. */
export const alturaRack = (cfg, r) =>
  esRackPeligrosos(r) ? rackPeligrosos(cfg, r)?.niveles ?? 1 : cfg.racksDetalle[codRack(r)]?.niveles ?? cfg.nivelesBase;

/** ¿El puente aplica a este rack? Vacío = todos los del almacén principal; peligrosos solo si se nombra. */
const puenteAplica = (b, r) => (b.racks?.length ? b.racks.some((x) => String(x) === String(r)) : !esRackPeligrosos(r));

/**
 * Puente en la profundidad p del rack r. En el almacén principal el puente está en una posición
 * física (no se mueve aunque una columna corra la numeración); en peligrosos, por número.
 */
export const puenteEn = (cfg, r, p) => {
  const pos = esRackPeligrosos(r) ? p : filaDe(cfg, r, p);
  return cfg.puentes.find((b) => pos >= b.desde && pos <= b.hasta && puenteAplica(b, r)) || null;
};

/** ¿Hay puente en esta profundidad? (para resaltar el eje). Sin rack = posición del almacén principal. */
export const esProfundidadDePuente = (cfg, p, r = null) =>
  r != null
    ? !!puenteEn(cfg, r, p)
    : cfg.puentes.some((b) => p >= b.desde && p <= b.hasta && (!b.racks?.length || b.racks.some((x) => !esRackPeligrosos(x))));

/** Enrejado de la profundidad (o null). hastaNivel = la jaula llega hasta ese nivel. */
export const enrejadoEn = (cfg, r, p) => cfg.enrejados.find((e) => String(e.rack) === String(r) && p >= e.desde && p <= e.hasta) || null;

// ---------------------------------------------------------------------------
// Rackbays
// ---------------------------------------------------------------------------
/** Rack que va espalda con espalda con r (o null si r tiene pasillo a los dos lados). */
export const rackEspalda = (cfg, r) => {
  if (!esRackPeligrosos(r)) {
    if (r > 1 && !pasilloAntesDe(cfg, r)) return r - 1;
    if (r < cfg.racks && !pasilloAntesDe(cfg, r + 1)) return r + 1;
    return null;
  }
  const zona = zonaDe(cfg, r);
  const lista = (cfg[zona]?.racks || []).filter((x) => !x.mismaXQue);
  const i = lista.findIndex((x) => x.codigo === r);
  if (i < 0) return null;
  if (i > 0 && !lista[i].pasilloAntes) return lista[i - 1].codigo;
  if (lista[i + 1] && !lista[i + 1].pasilloAntes) return lista[i + 1].codigo;
  return null;
};

/**
 * Rackbays del rack r (el dueño), de adelante hacia el fondo, con su numeración:
 * primera / ultima = profundidades propias del rackbay (01–07, luego 08–14…).
 * espaldaDe = rack de atrás que también ocupa (o null).
 */
export const rackbaysDeRack = (cfg, r) => {
  let sig = 1;
  return (cfg.rackbays || [])
    .map((b, indice) => ({ ...b, indice }))
    .filter((b) => String(b.rack) === String(r))
    .sort((a, b) => a.desde - b.desde)
    .map((b) => {
      const o = { ...b, primera: sig, ultima: sig + b.profundidades - 1, espaldaDe: b.espalda ? rackEspalda(cfg, r) : null };
      sig += b.profundidades;
      return o;
    });
};

/** Rackbay del rack r que tiene la profundidad propia pos (R03 + 04 → el que lleva la 04). */
export const ubicarRackbay = (cfg, r, pos) => {
  const bay = rackbaysDeRack(cfg, r).find((b) => pos >= b.primera && pos <= b.ultima);
  return bay ? { bay } : null;
};

/** Rackbay que ocupa la profundidad p del rack r (como dueño o como rack de atrás), o null. */
export const rackbayEn = (cfg, r, p) => {
  for (const b of cfg.rackbays || []) {
    if (p < b.desde || p > b.desde + b.ocupa - 1) continue;
    const propio = String(b.rack) === String(r);
    if (!propio && !(b.espalda && String(rackEspalda(cfg, b.rack)) === String(r))) continue;
    const bay = rackbaysDeRack(cfg, b.rack).find((x) => x.desde === b.desde && x.nivel === b.nivel);
    if (bay) return { ...bay, propio };
  }
  return null;
};

/**
 * Dónde está un rackbay en metros/niveles: X de los racks que cubre, Y (niveles base) del nivel
 * que reemplaza, Z (filas) de sus profundidades (los carriles se reparten en Z).
 * dir = +1 si el pasillo del rack dueño está hacia X menor (las bandejas bajan hacia ese lado), -1 al revés.
 */
export const geometriaRackbay = (cfg, dist, bay) => {
  const xs = dist.racks.filter((x) => String(x.rack) === String(bay.rack) || (bay.espaldaDe != null && String(x.rack) === String(bay.espaldaDe)));
  if (!xs.length) return null;
  const ini = infoProfundidad(cfg, bay.rack, bay.desde);
  const fin = infoProfundidad(cfg, bay.rack, bay.desde + bay.ocupa - 1);
  if (!ini.rackbay) return null;
  const n = bay.nivel;
  return {
    x0: Math.min(...xs.map((x) => x.x0)),
    x1: Math.max(...xs.map((x) => x.x1)),
    y0: ini.bases[n - 1],
    alto: ini.alturas[n - 1],
    z0: ini.span.inicio,
    z1: fin.span.inicio + fin.span.ancho,
    dir: ladoDe(cfg, dist, bay.rack) < 0 ? 1 : -1,
  };
};

/**
 * Posición física (contando desde el frente, 1 = la de adelante) de la profundidad p del rack r.
 * La profundidad ocupa de (fila - 1) a fila, en posiciones. Las columnas se saltan.
 */
export const filaDe = (cfg, r, p) => {
  if (esRackPeligrosos(r)) {
    const d = rackPeligrosos(cfg, r);
    if (!d) return p;
    let rel = p - d.desde + 1; // posición dentro del rack (1 = la primera)
    for (const k of columnasDeRack(cfg, r)) if (k.desde <= rel) rel += k.ocupa;
    const f = d.fila + rel - 1;
    if (zonaDe(cfg, r) === 'medicos') return medicosZ0(cfg) / cfg.medidas.anchoPosicion + f;
    return f - (+cfg.peligrosos.adelante || 0) / cfg.medidas.anchoPosicion;
  }
  // Columnas: se saltan sus posiciones. Puentes con N ubicaciones anchas en L posiciones:
  // las N profundidades se reparten las L posiciones y las siguientes continúan después del puente.
  const cortes = [
    ...columnasDeRack(cfg, r).map((k) => ({ s: k.desde, o: k.ocupa })),
    ...puentesAnchos(cfg, r),
  ].sort((a, b) => a.s - b.s);
  let f = p;
  for (const c of cortes) {
    if (c.s > f) break;
    if (c.o) f += c.o;
    else {
      const k = f - c.s;
      if (k < c.N) return c.s - 1 + ((k + 1) * c.L) / c.N; // ubicación ancha sobre el puente
      f += c.L - c.N;
    }
  }
  return f;
};

/** Fila (0 = el frente del almacén) donde empieza la columna o muro k del rack r. */
export const inicioColumna = (cfg, r, k) => {
  if (!esRackPeligrosos(r)) return k.desde - 1;
  const d = rackPeligrosos(cfg, r);
  if (!d) return k.desde - 1;
  const desplaz = zonaDe(cfg, r) === 'medicos'
    ? medicosZ0(cfg) / cfg.medidas.anchoPosicion
    : -(+cfg.peligrosos.adelante || 0) / cfg.medidas.anchoPosicion;
  return desplaz + d.fila - 1 + k.desde - 1;
};

/** Pallets por ubicación de una profundidad: puntual > puente > rack > general. */
export const palletsDe = (cfg, r, p) => {
  const ov = cfg.posiciones[claveProf(r, p)];
  if (ov?.pallets) return ov.pallets;
  const b = puenteEn(cfg, r, p);
  if (b?.pallets) return b.pallets;
  const det = esRackPeligrosos(r) ? rackPeligrosos(cfg, r) : cfg.racksDetalle[codRack(r)];
  if (det?.pallets) return det.pallets;
  return cfg.palletsPorUbicacion || 1;
};

/**
 * Datos de una profundidad:
 *   niveles   cantidad de niveles (ubicaciones) en la altura del rack
 *   alturas   alto de cada nivel en niveles base, de abajo hacia arriba
 *   bases     dónde empieza cada nivel (en niveles base)
 *   altura    altura total del rack (niveles base)
 *   desde     primer nivel que existe (los de abajo pueden ser puente)
 */
export const infoProfundidad = (cfg, r, p) => {
  const ov = cfg.posiciones[claveProf(r, p)] || {};
  const altura = alturaRack(cfg, r);
  const puente = puenteEn(cfg, r, p);
  const libres = puente ? Math.min(+puente.nivelesLibres || 0, altura) : 0;
  let niveles = ov.niveles ?? altura;
  let alturas;
  const suma = (a) => a.reduce((s, x) => s + x, 0);
  const rbAlt = puente ? null : rackbayEn(cfg, r, p);
  if (Array.isArray(ov.alturas) && ov.alturas.length === niveles && Math.abs(suma(ov.alturas) - altura) < 0.01) alturas = ov.alturas;
  else if (rbAlt && rbAlt.nivel > 1 && rbAlt.nivel <= niveles) {
    // Rackbay: el nivel 1 queda bajo (casi en el piso), el rackbay con su alto y el resto se reparte arriba/abajo.
    const otros = niveles - 2;
    const piso = Math.min(+rbAlt.altoPiso || 0.4, altura * 0.5);
    let alto = otros ? Math.min(+rbAlt.alto || 1.5, altura - piso - 0.3 * otros) : altura - piso;
    alto = Math.max(alto, 0.3);
    const resto = otros ? (altura - piso - alto) / otros : 0;
    alturas = Array.from({ length: niveles }, (_, i) => redondear(i === 0 ? piso : i === rbAlt.nivel - 1 ? alto : resto));
    // que sumen exactamente la altura del rack
    alturas[niveles - 1] = redondear(alturas[niveles - 1] + altura - suma(alturas));
  } else if (ov.niveles == null && puente?.nivelesArriba && libres < altura) {
    // Puente con N ubicaciones arriba: abajo quedan niveles de 1 (el paso), arriba N iguales.
    const abajo = libres > 0 ? Math.max(Math.round(libres), 1) : 0;
    const k = puente.nivelesArriba;
    alturas = [
      ...Array.from({ length: abajo }, () => redondear(libres / abajo)),
      ...Array.from({ length: k }, () => redondear((altura - libres) / k)),
    ];
    niveles = alturas.length;
  } else alturas = Array.from({ length: niveles }, () => redondear(altura / niveles));
  const bases = [];
  alturas.reduce((acc, h) => (bases.push(acc), acc + h), 0);

  let desde = 1;
  while (desde <= niveles && bases[desde - 1] < libres - 0.001) desde++;

  // Espacio que ocupa (en filas, 0 = el frente). Sobre un puente con N ubicaciones a lo ancho,
  // las N primeras profundidades se reparten todo el ancho del puente y el resto queda solo como paso.
  const fin = filaDe(cfg, r, p);
  let span = { inicio: fin - 1, ancho: 1, k: 0, n: 1 };
  let sinArriba = false;
  const L = puente ? puente.hasta - puente.desde + 1 : 1;
  const N = puente?.soloVigas ? 0 : puente?.ubicacionesAncho ? Math.min(puente.ubicacionesAncho, L) : L;
  if (puente && N < L && !esRackPeligrosos(r)) {
    // almacén principal: la numeración continúa después del puente (ver filaDe)
    const k = Math.round(((fin - (puente.desde - 1)) * N) / L) - 1;
    span = { inicio: fin - L / N, ancho: L / N, k, n: N };
  } else if (puente && N < L) {
    const pos = p;
    const k = pos - puente.desde;
    const inicioPuente = esRackPeligrosos(r) ? filaDe(cfg, r, puente.desde) - 1 : puente.desde - 1;
    if (k >= N) {
      sinArriba = true;
      desde = niveles + 1; // sin ubicaciones arriba del paso
    } else span = { inicio: inicioPuente + (k * L) / N, ancho: L / N, k, n: N };
  }
  // rackbay: el nivel que ocupa deja de ser ubicación normal
  const rb = rackbayEn(cfg, r, p);
  const rackbay = rb && !sinArriba && rb.nivel >= desde && rb.nivel <= niveles ? rb : null;
  return {
    span,
    sinArriba,
    rackbay,
    niveles,
    alturas,
    bases,
    altura,
    libres,
    desde,
    puente: !!puente,
    enrejado: !!enrejadoEn(cfg, r, p),
    // la jaula llega hasta el tope de este nivel (null = toda la altura)
    enrejadoHasta: enrejadoEn(cfg, r, p)?.hastaNivel ?? null,
    pallets: palletsDe(cfg, r, p),
    inactiva: !!ov.inactiva || p > profundidadesDeRack(cfg, r) || p < rangoProfundidades(cfg, r)[0],
    cambiada: ov.niveles != null || !!ov.inactiva || !!ov.alturas || !!ov.pallets,
    alturasPersonalizadas: alturas === ov.alturas,
  };
};

/** Lista de todas las ubicaciones válidas (el "catálogo"). */
export const generarCatalogo = (cfg) => {
  const lista = [];
  for (const r of listaRacks(cfg)) {
    const [pD, pH] = rangoProfundidades(cfg, r);
    for (let p = pD; p <= pH; p++) {
      const info = infoProfundidad(cfg, r, p);
      if (info.inactiva) continue;
      for (let n = info.desde; n <= info.niveles; n++) {
        if (info.rackbay?.nivel === n) continue; // ese nivel es del rackbay
        lista.push({ codigo: codigoUbicacion(r, p, n), rack: r, prof: p, nivel: n, pallets: info.pallets });
      }
    }
    // ubicaciones propias de los rackbays del rack: R03013 … R03073
    rackbaysDeRack(cfg, r).forEach((bay) => {
      const host = infoProfundidad(cfg, r, bay.desde);
      if (host.inactiva || !host.rackbay) return;
      for (let pos = bay.primera; pos <= bay.ultima; pos++) {
        for (let n = 1; n <= bay.niveles; n++) lista.push({ codigo: codigoRackbay(r, pos, n), rack: r, prof: pos, nivel: n, pallets: 1, rackbay: bay });
      }
    });
  }
  return lista;
};

/** Altura máxima de rack (niveles base) en todo el almacén. */
export const alturaMaxima = (cfg) => {
  let max = cfg.nivelesBase;
  Object.values(cfg.racksDetalle).forEach((d) => d.niveles && (max = Math.max(max, d.niveles)));
  return max;
};

/** Altura máxima (niveles base) de los racks de una zona ('peligrosos' | 'medicos'). */
export const alturaMaximaZona = (cfg, zona) => Math.max(1, ...(cfg[zona]?.racks || []).map((x) => x.niveles));

export const maxProfundidades = (cfg) => {
  let max = cfg.profundidades;
  Object.values(cfg.racksDetalle).forEach((d) => d.profundidades && (max = Math.max(max, d.profundidades)));
  return max;
};

/** ¿Hay pasillo antes del rack r? (si no, va espalda con espalda con el anterior). */
export const pasilloAntesDe = (cfg, r) =>
  esRackPeligrosos(r) ? rackPeligrosos(cfg, r)?.pasilloAntes !== false : r === 1 || cfg.pasillosDespuesDe.includes(r - 1);

/** Nombre de un pasillo del almacén principal por los racks que lo rodean. */
export const nombrePasillo = (cfg, antesDe) => {
  if (antesDe <= 1) return 'Antes del 01';
  if (antesDe > cfg.racks) return `Después del ${codRack(cfg.racks)}`;
  return `Entre ${codRack(antesDe - 1)} y ${codRack(antesDe)}`;
};

/** Apiladores repartidos a lo largo de su pasillo: [{ numero, x, z, antesDe, pasillo }]. */
const ubicarApiladores = (cfg, pasillos, largo, peatonales = []) => {
  const lista = [];
  (cfg.apiladores || []).forEach((a) => {
    const p = pasillos.find((x) => x.antesDe === a.antesDe);
    if (!p) return;
    // parte libre del pasillo: sin la línea peatonal que corre a lo largo de él
    let x0 = p.x0;
    let x1 = p.x1;
    peatonales.forEach((f) => {
      if (f.eje !== 'z' || f.x0 < p.x0 - 0.01 || f.x1 > p.x1 + 0.01) return;
      if (f.x0 - p.x0 < p.x1 - f.x1) x0 = Math.max(x0, f.x1);
      else x1 = Math.min(x1, f.x0);
    });
    if (x1 - x0 < 0.5) [x0, x1] = [p.x0, p.x1];
    for (let i = 0; i < a.cantidad; i++) {
      lista.push({
        numero: lista.length + 1,
        x: (x0 + x1) / 2,
        z: (largo * (i + 1)) / (a.cantidad + 1),
        antesDe: a.antesDe,
        pasillo: nombrePasillo(cfg, a.antesDe),
        mira: i % 2 ? -1 : 1, // hacia el fondo o hacia el frente
      });
    }
  });
  return lista;
};

/**
 * Posición (metros) de todo: racks, pasillos, stage, rampas y peligrosos.
 * X = racks uno al lado del otro, Z = profundidad (001 al frente), el stage queda en Z negativo.
 */
/** Racks y pasillos del almacén principal en X (de izquierda a derecha). */
const layoutPrincipal = (cfg) => {
  const { fondoRack, pasillo, espalda } = cfg.medidas;
  const racks = [];
  const pasillos = [];
  let x = 0;
  for (let r = 1; r <= cfg.racks; r++) {
    if (pasilloAntesDe(cfg, r)) {
      // el pasillo al costado del rack 01 puede tener su propio ancho
      const w = r === 1 && +cfg.anchoPasilloInicio > 0 ? +cfg.anchoPasilloInicio : pasillo;
      pasillos.push({ x0: x, x1: x + w, antesDe: r });
      x += w;
    } else {
      x += espalda;
    }
    racks.push({ rack: r, x0: x, x1: x + fondoRack });
    x += fondoRack;
  }
  if (cfg.pasilloAlFinal) {
    const w = +cfg.anchoPasilloFinal > 0 ? +cfg.anchoPasilloFinal : pasillo;
    pasillos.push({ x0: x, x1: x + w, antesDe: cfg.racks + 1, final: true });
    x += w;
  } else x += 0.3; // el último rack va pegado al muro
  return { racks, pasillos, ancho: x };
};

/** Racks y pasillos de médicos en X, desde cfg.medicos.x hacia la derecha. */
const layoutMedicos = (cfg) => {
  const { fondoRack, pasillo, espalda } = cfg.medidas;
  const M = cfg.medicos;
  const racks = [];
  const pasillos = [];
  let x = +M.x || 0;
  const x0 = x;
  const enLinea = M.racks.filter((d) => !d.mismaXQue);
  enLinea.forEach((d, i) => {
    if (i > 0) {
      if (d.pasilloAntes) {
        pasillos.push({ x0: x, x1: x + pasillo });
        x += pasillo;
      } else x += espalda;
    }
    racks.push({ rack: d.codigo, x0: x, x1: x + fondoRack });
    x += fondoRack;
  });
  M.racks.filter((d) => d.mismaXQue).forEach((d) => {
    const ref = racks.find((r) => r.rack === d.mismaXQue);
    if (ref) racks.push({ rack: d.codigo, x0: ref.x0, x1: ref.x1 });
  });
  return { racks, pasillos, x0, x1: x };
};

/** Dónde termina (Z, metros) cada rack del almacén principal: su última profundidad. */
const finRack = (cfg, r) => filaDe(cfg, r, profundidadesDeRack(cfg, r)) * cfg.medidas.anchoPosicion;

/** Z (metros) del muro de adelante de médicos: detrás de los racks que tiene delante + pasillo de atrás. */
const cacheMedicos = new WeakMap();
export const medicosZ0 = (cfg) => {
  if (cacheMedicos.has(cfg)) return cacheMedicos.get(cfg);
  const P = layoutPrincipal(cfg);
  const M = layoutMedicos(cfg);
  let fin = 0;
  P.racks.forEach((r) => {
    if (r.x1 > M.x0 - 0.5 && r.x0 < M.x1 + 0.5) fin = Math.max(fin, finRack(cfg, r.rack));
  });
  if (!fin) fin = Math.max(...P.racks.map((r) => finRack(cfg, r.rack)), 0);
  const z0 = fin + (+cfg.anchoPasilloAtras || 0) + (+cfg.medicos.separacion || 0);
  cacheMedicos.set(cfg, z0);
  return z0;
};

/**
 * Lean Corner dentro del stage. Se arma en coordenadas propias y se pasa a metros del almacén:
 *   u = 0..1 desde el muro hacia adentro del stage, v = 0..1 desde el pasillo del frente hacia las rampas.
 * Las proporciones salen del plano (módulos en la pared, logo con tableros, grilla, pasillo y puerta).
 */
const leanCorner = (cfg, s, pf) => {
  const L = cfg.leanCorner;
  if (!L?.activo) return null;
  const W = Math.min(L.ancho, (s.x1 - s.x0) * 0.5);
  const D = s.z1 - s.z0;
  const inicio = L.lado !== 'final';
  const xU = (u) => (inicio ? s.x0 + u * W : s.x1 - u * W);
  const zV = (v) => s.z1 - v * D;
  const pt = (u, v) => ({ x: xU(u), z: zV(v) });
  const rect = (u0, u1, v0, v1) => {
    const [a, b, c, d] = [xU(u0), xU(u1), zV(v0), zV(v1)];
    return { x0: Math.min(a, b), x1: Math.max(a, b), z0: Math.min(c, d), z1: Math.max(c, d) };
  };
  const haciaMuro = inicio ? -1 : 1; // en X
  const modulos = [];
  // módulos en la pared: escritorio contra el muro, silla mirando al muro
  const enPared = (v0, v1, n) => {
    const paso = (v1 - v0) / n;
    for (let i = 0; i < n; i++) {
      const va = v0 + i * paso;
      const c = pt(0.19, va + paso / 2);
      modulos.push({ numero: modulos.length + 1, ...rect(0, 0.155, va, va + paso), silla: { x: c.x, z: c.z, dx: haciaMuro, dz: 0 } });
    }
  };
  enPared(0.052, 0.206, 2);
  enPared(0.36, 0.9, 7);
  // módulos al fondo (contra el muro de las rampas), silla mirando a ese muro
  [[0.481, 0.636], [0.636, 0.79]].forEach(([u0, u1]) => {
    const c = pt((u0 + u1) / 2, 0.9);
    modulos.push({ numero: modulos.length + 1, ...rect(u0, u1, 0.93, 1), silla: { x: c.x, z: c.z, dx: 0, dz: -1 } });
  });
  // tableros alrededor del logo: arriba, a un costado (3) y abajo. eje = largo del tablero
  const tableros = [
    { ...rect(0.415, 0.667, 0.11, 0.13), eje: 'x' }, { ...rect(0.686, 0.946, 0.11, 0.13), eje: 'x' },
    { ...rect(0.933, 0.968, 0.135, 0.27), eje: 'z' }, { ...rect(0.933, 0.968, 0.278, 0.413), eje: 'z' }, { ...rect(0.933, 0.968, 0.42, 0.555), eje: 'z' },
    { ...rect(0.42, 0.67, 0.563, 0.584), eje: 'x' }, { ...rect(0.69, 0.945, 0.563, 0.584), eje: 'x' },
  ];
  const centro = pt(0.662, 0.352);
  const logo = { x: centro.x, z: centro.z, ancho: 0.484 * W, largo: 0.386 * D, texto: L.logo, giro: L.giroLogo, color: L.logoColor, fondo: L.logoFondo };
  // tótem e impresora: contra el muro, en el hueco entre el módulo 2 y el 3 (v 0.206..0.36), mirando hacia adentro
  let totem = null;
  if (L.totem || L.impresora) {
    const zona = rect(0, 0.1, 0.214, 0.352); // franja amarilla en el piso alrededor de ambos
    const tC = pt(0.04, 0.25);
    const iC = pt(0.05, 0.316);
    totem = {
      zona, haciaAdentro: -haciaMuro, color: L.totemColor, texto: L.totemTexto,
      totem: L.totem ? { x: tC.x, z: tC.z } : null,
      impresora: L.impresora ? { x: iC.x, z: iC.z } : null,
    };
  }
  const grilla = { ...rect(0.523, 0.877, 0.606, 0.764), cols: 3, filas: 2 };
  // pasillo peatonal: a lo largo, con diagonales al pasillo del frente y a la puerta
  const ap = Math.min(Math.max(+cfg.peatonal?.ancho || 1.2, 0.6), 0.2 * W);
  const uZ = 0.284;
  const puerta = rect(0.037, 0.222, 0.985, 1);
  const pCentro = pt(0.13, 1);
  const cebras = [
    { a: pt(uZ, 0.01), b: pt(uZ, 0.967), ancho: ap },
    { a: pt(uZ, 0.07), b: { x: xU(0) - haciaMuro * ap / 2, z: pf ? -pf + ap / 2 : s.z1 + 0.5 }, ancho: ap },
    { a: pt(uZ, 0.93), b: { x: pCentro.x, z: pCentro.z + 0.3 }, ancho: ap },
  ];
  const franja = rect(uZ + ap / W / 2, uZ + ap / W / 2 + 0.06, 0.01, 0.98);
  return { ...rect(0, 1, 0, 1), modulos, tableros, logo, grilla, cebras, franja, puerta, haciaMuro, totem };
};

export const distribucion = (cfg) => {
  const { pasillo, anchoPosicion: A } = cfg.medidas;
  const L = layoutPrincipal(cfg);
  const racks = L.racks;
  const pasillos = L.pasillos;
  const anchoPrincipal = L.ancho;
  let filasMax = 0;
  for (let r = 1; r <= cfg.racks; r++) filasMax = Math.max(filasMax, filaDe(cfg, r, profundidadesDeRack(cfg, r)));
  const largo = filasMax * A;
  const { fondoRack, espalda } = cfg.medidas;

  // Pasillos de atrás: una franja detrás de cada rack (y de cada pasillo) donde termina.
  // Los pasillos llegan hasta esa franja.
  const wAtras = Math.max(+cfg.anchoPasilloAtras || 0, 0);
  const finDe = {};
  racks.forEach((r) => { finDe[r.rack] = finRack(cfg, r.rack); });
  pasillos.forEach((p) => {
    const vecinos = [p.antesDe - 1, p.antesDe].filter((r) => finDe[r] != null);
    p.fin = Math.max(...vecinos.map((r) => finDe[r]), 0);
    p.z1 = p.fin + (wAtras || 0.5);
  });
  const pasillosAtras = [];
  if (wAtras) {
    const tramos = [...racks.map((r) => ({ x0: r.x0, x1: r.x1, fin: finDe[r.rack] })), ...pasillos.map((p) => ({ x0: p.x0, x1: p.x1, fin: p.fin }))]
      .sort((a, b) => a.x0 - b.x0);
    tramos.forEach((t, i) => {
      const x1 = tramos[i + 1] ? tramos[i + 1].x0 : anchoPrincipal;
      const ult = pasillosAtras[pasillosAtras.length - 1];
      if (ult && Math.abs(ult.z0 - t.fin) < 0.01 && Math.abs(ult.x1 - t.x0) < 0.5) ult.x1 = x1;
      else pasillosAtras.push({ x0: t.x0, x1, z0: t.fin, z1: t.fin + wAtras });
    });
  }

  // Pasillo al frente de los racks (entre el stage y la profundidad 001)
  const pf = Math.max(+cfg.pasilloFrente || 0, 0);

  // Peligrosos (según el plano), de la pared hacia afuera:
  // zona de ingreso (con antesala al frente) | P1 | pasillo | P2·P3 | pasillo | P4·P5 | pasillo | P6 | muro
  let peligrosos = null;
  const pel = racksPeligrosos(cfg);
  if (pel.length) {
    const P = cfg.peligrosos;
    const izquierda = P.lado === 'izquierda';
    const s = izquierda ? -1 : 1; // hacia dónde crece (afuera del almacén principal)
    const pared = izquierda ? -P.separacion : anchoPrincipal + P.separacion; // muro compartido
    let d = P.zonaIngreso; // distancia desde la pared
    const tramo = (d0, d1) => (izquierda ? { x0: pared - d1, x1: pared - d0 } : { x0: pared + d0, x1: pared + d1 });
    const pelRacks = [];
    const pelPasillos = [];
    pel.forEach((cod, i) => {
      const def = rackPeligrosos(cfg, cod);
      if (i > 0) {
        if (def.pasilloAntes) {
          pelPasillos.push(tramo(d, d + pasillo));
          d += pasillo;
        } else d += espalda;
      }
      pelRacks.push({ rack: cod, ...tramo(d, d + fondoRack) });
      d += fondoRack;
    });
    d += 0.3; // aire hasta el muro exterior
    const filaMax = Math.max(...pel.map((cod) => filaDe(cfg, cod, rangoProfundidades(cfg, cod)[1])));
    const exterior = pared + s * d;
    const z0 = -0.3 - (+P.adelante || 0);
    const z1 = filaMax * A + 0.3;
    peligrosos = {
      x0: Math.min(pared, exterior), x1: Math.max(pared, exterior), pared, exterior, z0, z1, s,
      // zona de ingreso (gris, no es peligrosos) y zona de peligrosos (roja) desde la puerta de ingreso
      lineaIngreso: pared + s * P.zonaIngreso,
      ingreso: tramo(0, P.zonaIngreso),
      rojo: tramo(P.zonaIngreso, d),
      antesala: { ...tramo(0, P.zonaIngreso), z0, z1: z0 + P.antesala },
      // altura (Z) de las dos puertas: en línea con el pasillo del frente, o a la mitad de la zona de puertas
      zPuerta: pf ? -pf / 2 : z0 + P.antesala / 2,
      // pasillo de puerta a puerta (aire libre), centrado en la altura de las puertas
      pasilloIngreso: (() => {
        const zc = pf ? -pf / 2 : z0 + P.antesala / 2;
        const w = Math.max(+P.anchoPasilloIngreso || 0, 0);
        return w ? { ...tramo(0, P.zonaIngreso), z0: zc - w / 2, z1: zc + w / 2 } : null;
      })(),
      racks: pelRacks, pasillos: pelPasillos,
    };
    racks.push(...pelRacks);
  }

  // Médicos (según el plano), detrás de los racks 01–06
  let medicos = null;
  if (racksMedicos(cfg).length) {
    const M = cfg.medicos;
    const lay = layoutMedicos(cfg);
    const z0 = medicosZ0(cfg);
    const filaMax = Math.max(...M.racks.map((x) => filaDe(cfg, x.codigo, x.hasta)));
    const z1 = filaMax * A + 0.3;
    const xm0 = lay.x0 - 0.2;
    const xm1 = lay.x1 + 0.3;
    // cuarto cerrado (36 y 37) con su pasillo y dos puertas
    let cuarto = null;
    const enCuarto = lay.racks.filter((r) => M.cuarto?.racks?.includes(r.rack));
    if (M.cuarto?.activo && enCuarto.length) {
      const cx0 = Math.min(...enCuarto.map((r) => r.x0)) - 0.15;
      const cx1 = Math.max(...enCuarto.map((r) => r.x1)) + 0.15;
      const orden = [...enCuarto].sort((a, b) => a.x0 - b.x0);
      const xPuerta = orden.length > 1 ? (orden[0].x1 + orden[1].x0) / 2 : (cx0 + cx1) / 2;
      cuarto = { x0: Math.max(cx0, xm0), x1: Math.min(cx1, xm1), z0, z1: z0 + (M.cuarto.hastaFila || 14) * A + 0.1, xPuerta };
    }
    // Ingreso: puerta rápida de máquinas (centrada en puertaIngreso) y, a su lado, la puerta de personas
    const xPuerta = xm0 + (+M.puertaIngreso || 0);
    const ANCHO_MAQ = 3;
    const ANCHO_PER = 1;
    // la de personas va donde diga la configuración, salvo que choque con otra puerta o se salga del muro
    const xPer = xm0 + (+M.puertaPersonas || 0);
    const choca = (x, xc, ancho) => Math.abs(x - xc) < ancho / 2 + ANCHO_PER / 2 + 0.3;
    const xPuertaPersonas = M.puertaPersonas != null
      && xPer - ANCHO_PER / 2 > xm0 + 0.3 && xPer + ANCHO_PER / 2 < xm1 - 0.3
      && !choca(xPer, xPuerta, ANCHO_MAQ) && !(cuarto && choca(xPer, cuarto.xPuerta, 2.4))
      ? xPer : null;
    medicos = {
      x0: xm0, x1: xm1, z0, z1,
      xPuerta,
      anchoPuerta: ANCHO_MAQ,
      xPuertaPersonas,
      anchoPuertaPersonas: ANCHO_PER,
      racks: lay.racks,
      pasillos: lay.pasillos.map((p) => ({ ...p, z0: z0 + 0.2, z1: z1 - 0.2 })),
      cuarto,
    };
    racks.push(...lay.racks);
  }

  // Túneles: el paso de personas por debajo de cada puente, de un lado al otro de los racks.
  const tuneles = [];
  if (cfg.tuneles) {
    cfg.puentes.forEach((b) => {
      const aplica = racks.filter((r) => (b.racks?.length ? b.racks.some((x) => String(x) === String(r.rack)) : !esRackPeligrosos(r.rack)));
      if (!aplica.length) return;
      const r0 = aplica[0].rack;
      const zona = esRackPeligrosos(r0);
      const zA = zona ? (filaDe(cfg, r0, b.desde) - 1) * A : (b.desde - 1) * A;
      const zB = zona ? filaDe(cfg, r0, b.hasta) * A : b.hasta * A;
      tuneles.push({
        x0: Math.min(...aplica.map((r) => r.x0)) - (zona ? 0 : 0.2),
        x1: Math.max(...aplica.map((r) => r.x1)) + (zona ? 0 : 0.2),
        z0: zA, z1: zB,
        texto: b.desde === b.hasta ? `Túnel ${pad(b.desde, 3)}` : `Túnel ${pad(b.desde, 3)}-${pad(b.hasta, 3)}`,
      });
    });
  }

  // Stage al frente con rampas repartidas a lo ancho del almacén principal
  let stage = null;
  if (cfg.stage.activo) {
    const { fondo, rampas, anchoRampa } = cfg.stage;
    const z1 = pf ? -pf : -1;
    const z0 = z1 - fondo;
    const n = Math.max(0, rampas | 0);
    // con Lean Corner las rampas se reparten en el resto del muro (no quedan detrás de los módulos)
    const L = cfg.leanCorner;
    const wLean = L?.activo ? Math.min(L.ancho, anchoPrincipal * 0.5) : 0;
    const ra = L?.lado === 'final' ? 0 : wLean;
    const rb = anchoPrincipal - (L?.lado === 'final' ? wLean : 0);
    const paso = n ? (rb - ra) / n : 0;
    stage = {
      x0: 0, x1: anchoPrincipal, z0, z1,
      rampas: Array.from({ length: n }, (_, i) => ({ numero: i + 1, xc: ra + paso * (i + 0.5), ancho: Math.min(anchoRampa, paso * 0.9) })),
    };
  }

  const lean = stage ? leanCorner(cfg, stage, pf) : null;

  // el pasillo del frente llega hasta la puerta de salida a peligrosos
  const frente = pf
    ? {
      x0: peligrosos ? Math.min(0, peligrosos.pared) : 0,
      x1: peligrosos ? Math.max(anchoPrincipal, peligrosos.pared) : anchoPrincipal,
      z0: -pf, z1: 0,
    }
    : null;

  // Líneas peatonales (cebra) pegadas al borde exterior de los pasillos del contorno.
  // eje = hacia dónde se camina ('x' o 'z'); las rayas van de través.
  const peatonales = [];
  const pt = cfg.peatonal;
  if (pt?.activo) {
    const ap = Math.max(+pt.ancho || 0, 0.3);
    if (pt.atras) {
      // solo entre los racks indicados (desde el pasillo antes del rack "desde" hasta el final del rack "hasta")
      const rDesde = racks.find((r) => r.rack === pt.atrasDesde);
      const pDesde = pasillos.find((p) => p.antesDe === pt.atrasDesde);
      const rHasta = racks.find((r) => r.rack === pt.atrasHasta);
      const xa = pDesde ? pDesde.x0 : rDesde ? rDesde.x0 : -Infinity;
      const xb = rHasta ? rHasta.x1 : Infinity;
      const tramosAtras = pasillosAtras
        .map((f) => ({ ...f, x0: Math.max(f.x0, xa), x1: Math.min(f.x1, xb) }))
        .filter((f) => f.x1 - f.x0 > 0.3)
        .sort((a, b) => a.x0 - b.x0);
      tramosAtras.forEach((f) => {
        const w = Math.min(ap, f.z1 - f.z0);
        peatonales.push({ x0: f.x0, x1: f.x1, z0: f.z1 - w, z1: f.z1, eje: 'x' });
      });
      // donde el pasillo de atrás da un escalón (racks largos/cortos), un tramo que une los dos niveles
      // por el lado del rack más corto, pegado al muro del escalón
      tramosAtras.forEach((a, i, arr) => {
        const b = arr[i + 1];
        if (!b || Math.abs(a.z1 - b.z1) < 0.01 || Math.abs(a.x1 - b.x0) > 0.5) return;
        const corto = a.z1 < b.z1 ? a : b;
        const largo = a.z1 < b.z1 ? b : a;
        const w = Math.min(ap, corto.x1 - corto.x0);
        const x0 = corto === b ? b.x0 : a.x1 - w;
        peatonales.push({ x0, x1: x0 + w, z0: corto.z1, z1: largo.z1 - w, eje: 'z' });
      });
    }
    if (pt.frente && frente) {
      const w = Math.min(ap, frente.z1 - frente.z0);
      peatonales.push({ x0: frente.x0, x1: frente.x1, z0: frente.z0, z1: frente.z0 + w, eje: 'x' });
    }
    const fin = pasillos.find((p) => p.final);
    if (pt.final && fin) {
      const w = Math.min(ap, fin.x1 - fin.x0);
      peatonales.push({ x0: fin.x1 - w, x1: fin.x1, z0: frente ? frente.z0 : -0.5, z1: fin.z1, eje: 'z' });
    }
    // pasillo al costado del rack 01, pegado al muro de ese lado
    const ini = pasillos.find((p) => p.antesDe === 1);
    if (pt.inicio && ini) {
      const w = Math.min(ap, ini.x1 - ini.x0);
      peatonales.push({ x0: ini.x0, x1: ini.x0 + w, z0: frente ? frente.z0 : -0.5, z1: ini.z1, eje: 'z' });
    }
    // túneles: franja a un lado del paso (lado del fondo = profundidades mayores, o lado del frente)
    if (pt.tuneles) {
      tuneles.forEach((t) => {
        const w = Math.min(Math.max(+pt.anchoTunel || 0, 0.3), t.z1 - t.z0);
        const z0 = pt.ladoTunel === 'frente' ? t.z0 : t.z1 - w;
        peatonales.push({ x0: t.x0, x1: t.x1, z0, z1: z0 + w, eje: 'x', tunel: true });
      });
    }
  }

  const xMin = Math.min(0, peligrosos?.x0 ?? 0, medicos?.x0 ?? 0);
  const xMax = Math.max(anchoPrincipal, peligrosos?.x1 ?? 0, medicos?.x1 ?? 0);
  const fondo = Math.max(largo, ...pasillosAtras.map((p) => p.z1), ...pasillos.map((p) => p.z1));
  return {
    racks, pasillos, peligrosos, medicos, stage, lean, frente, pasillosAtras, tuneles, peatonales,
    apiladores: ubicarApiladores(cfg, pasillos, largo, peatonales),
    ancho: anchoPrincipal, largo,
    xMin, xMax, zMin: stage ? stage.z0 - 4 : -2, zMax: Math.max(fondo, peligrosos?.z1 ?? 0, medicos?.z1 ?? 0) + 2,
  };
};

// ---------------------------------------------------------------------------
// Ocupación (Excel cargado por el usuario)
// ---------------------------------------------------------------------------
export const ocupacionProfundidad = (cfg, ocupacion, r, p) => {
  const info = infoProfundidad(cfg, r, p);
  let total = 0;
  let ocupadas = 0;
  if (!info.inactiva) {
    for (let n = info.desde; n <= info.niveles; n++) {
      if (info.rackbay?.nivel === n) continue;
      total++;
      if (ocupacion[codigoUbicacion(r, p, n)]) ocupadas++;
    }
  }
  return { total, ocupadas };
};

export const colorOcupacion = (pct) => {
  if (pct == null) return '#cbd5e1';
  if (pct <= 0) return '#e2e8f0';
  if (pct < 0.5) return '#22c55e';
  if (pct < 0.8) return '#eab308';
  return '#ef4444';
};

/** Mapa de calor: de amarillo (pocas) a naranja y rojo oscuro (la que más tiene). n >= 1. */
export const colorCalor = (n, max) => {
  const t = max > 1 ? Math.min(Math.max((n - 1) / (max - 1), 0), 1) : 1;
  const paradas = [[0, [253, 224, 71]], [0.5, [249, 115, 22]], [1, [153, 27, 27]]];
  let k = 0;
  while (k < paradas.length - 2 && t > paradas[k + 1][0]) k++;
  const [t0, c0] = paradas[k];
  const [t1, c1] = paradas[k + 1];
  const f = (t - t0) / (t1 - t0 || 1);
  const c = c0.map((v, i) => Math.round(v + (c1[i] - v) * f));
  return `#${c.map((v) => v.toString(16).padStart(2, '0')).join('')}`;
};

const PALETA = ['#2563eb', '#16a34a', '#d97706', '#9333ea', '#db2777', '#0891b2', '#65a30d', '#dc2626', '#4f46e5', '#0d9488', '#ca8a04', '#7c3aed'];
export const colorCliente = (clientes, cliente) => {
  const i = clientes.indexOf(cliente);
  return i < 0 ? '#64748b' : PALETA[i % PALETA.length];
};

// ¿De qué lado del rack está su pasillo? -1 = hacia X menor, +1 = hacia X mayor
export const ladoDe = (cfg, dist, r) => {
  if (!esRackPeligrosos(r)) return pasilloAntesDe(cfg, r) ? -1 : 1;
  if (zonaDe(cfg, r) === 'medicos') {
    // médicos crece hacia X mayor: con pasillo antes mira hacia X menor; si no, hacia X mayor
    let d = cfg.medicos.racks.find((x) => x.codigo === r);
    if (d?.mismaXQue) d = cfg.medicos.racks.find((x) => x.codigo === d.mismaXQue) || d;
    const enLinea = cfg.medicos.racks.filter((x) => !x.mismaXQue);
    return enLinea.indexOf(d) > 0 && d.pasilloAntes ? -1 : 1;
  }
  // peligrosos crece desde la pared hacia afuera (s): el pasillo queda hacia la pared,
  // salvo los que van espalda con espalda con el anterior (P3, P5), que miran hacia afuera
  const i = cfg.peligrosos.racks.findIndex((x) => x.codigo === r);
  const s = dist.peligrosos?.s ?? 1;
  const haciaPared = i <= 0 || cfg.peligrosos.racks[i].pasilloAntes;
  return haciaPared ? -s : s;
};
