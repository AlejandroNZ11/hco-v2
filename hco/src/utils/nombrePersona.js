// Estándar de nombres de personas: "Apellido Apellido, Nombre Nombre"
// Ej.: "Acosta Moreno, Alberto Percy" o "Acosta Moreno, Alberto"

// Parte de apellidos/nombres compuestos ("De La Cruz Rojas"): no cuentan como un apellido aparte
const PARTICULAS = new Set(['de', 'del', 'la', 'las', 'los', 'san', 'santa', 'da', 'das', 'do', 'dos', 'di', 'van', 'von', 'der', 'y', 'e']);

const enPalabras = (texto) => String(texto || '').trim().split(/\s+/).filter(Boolean);
const esParticula = (palabra) => PARTICULAS.has(palabra.toLowerCase());
const contar = (palabras) => palabras.filter((p) => !esParticula(p)).length;

/** Quita espacios de más, deja "coma + espacio" y pone Mayúscula Inicial en cada palabra. */
export const formatearNombrePersona = (texto) =>
  String(texto || '')
    .normalize('NFC')
    .replace(/[’‘´`]/g, "'")
    .toLowerCase()
    .split(',')
    .map((parte) => enPalabras(parte).join(' ').replace(/(^|[\s'-])(\p{L})/gu, (_, antes, letra) => antes + letra.toUpperCase()))
    .join(', ')
    .trim();

/** Sin coma y con 3+ palabras: propone la coma después del segundo apellido. */
const sugerirComa = (palabras) => {
  let apellidos = 0;
  const corte = palabras.findIndex((p) => !esParticula(p) && ++apellidos === 2) + 1;
  if (!corte || !contar(palabras.slice(corte))) return '';
  return `${palabras.slice(0, corte).join(' ')}, ${palabras.slice(corte).join(' ')}`;
};

/**
 * Revisa un nombre contra el estándar.
 * errores: impiden guardar. avisos: solo piden revisar. pasos: lista de control en pantalla.
 */
export const validarNombrePersona = (texto) => {
  const formateado = formatearNombrePersona(texto);
  const partes = formateado.split(',');
  const comas = partes.length - 1;
  const apellidos = enPalabras(partes[0]);
  const nombres = enPalabras(partes.slice(1).join(' '));
  const todas = [...apellidos, ...nombres];
  const errores = [];
  const avisos = [];
  let sugerencia = '';

  if (formateado) {
    if (/[^\p{L}\p{M}\s,'-]/u.test(formateado)) {
      errores.push('Use solo letras: sin números, puntos ni símbolos.');
    } else if (todas.some((p) => !/^\p{L}[\p{L}\p{M}]*(?:['-]\p{L}[\p{L}\p{M}]*)*$/u.test(p))) {
      errores.push('Hay un guion o apóstrofo mal colocado.');
    }

    if (comas === 0) {
      errores.push('Falta la coma (,) entre los apellidos y los nombres.');
      sugerencia = sugerirComa(apellidos);
    } else if (comas > 1) {
      errores.push('Use una sola coma: después de los apellidos.');
    } else {
      if (contar(apellidos) < 2) errores.push('Escriba los dos apellidos antes de la coma.');
      if (contar(nombres) < 1) errores.push('Escriba al menos un nombre después de la coma.');
      if (contar(apellidos) > 2) avisos.push('Hay más de dos apellidos: revise que la coma esté en su lugar.');
      if (contar(nombres) > 2) avisos.push('Hay más de dos nombres: revise que esté bien escrito.');
    }

    if (todas.some((p) => p.length === 1 && !esParticula(p))) {
      errores.push('No use iniciales: escriba los apellidos y nombres completos.');
    }
    if (/(\p{L})\1\1/u.test(formateado.toLowerCase())) {
      errores.push('Hay una letra repetida tres veces o más: revise la escritura.');
    }
  }

  return {
    formateado,
    errores,
    avisos,
    sugerencia,
    valido: Boolean(formateado) && errores.length === 0,
    pasos: [
      { texto: 'Dos apellidos', ok: contar(apellidos) >= 2 },
      { texto: 'Una coma', ok: comas === 1 },
      { texto: 'Uno o dos nombres', ok: comas === 1 && contar(nombres) >= 1 },
    ],
  };
};
