/** Sin configuración guardada, un módulo está activo y todo el día. */
export const CONFIG_POR_DEFECTO = { activo: true, inicio: null, fin: null };

const FORMATO_LIMA = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'America/Lima',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
});

const aMinutos = (hora) => {
  const [h, m] = hora.split(':').map(Number);
  return h * 60 + m;
};

/** Minutos desde la medianoche en hora de Perú, sin importar la zona horaria del equipo. */
export const minutosEnLima = (fecha) => aMinutos(FORMATO_LIMA.format(fecha));

/** "HH:MM" inicio incluido, fin excluido. Si inicio > fin, el rango cruza la medianoche. */
export const enHorario = ({ inicio, fin }, minuto) => {
  if (!inicio || !fin) return true;
  const desde = aMinutos(inicio);
  const hasta = aMinutos(fin);
  return desde < hasta ? minuto >= desde && minuto < hasta : minuto >= desde || minuto < hasta;
};

/** ¿Se muestra el ícono en este minuto? `config` es la de ese módulo (o undefined). */
export const estaVisible = (modulo, config, minuto) =>
  Boolean(modulo.siempreActivo || !config || (config.activo && enHorario(config, minuto)));
