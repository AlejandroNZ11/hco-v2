import { useEffect, useState } from 'react';
import { Outlet, useLocation } from 'react-router-dom';
import PantallaMantenimiento from './PantallaMantenimiento';
import { moduloDeRuta } from '../features/dashboard/modulosCatalogo';
import { useModulosConfig } from '../hooks/useModulosConfig';
import { estaDisponible, minutosEnLima } from '../utils/horarioModulos';

function Puerta({ modulo }) {
  const { config, cargado, error } = useModulosConfig();
  const [minuto, setMinuto] = useState(() => minutosEnLima(new Date()));
  const [admitido, setAdmitido] = useState(false);

  // Al llegar la hora de inicio, el módulo se abre solo
  useEffect(() => {
    const t = setInterval(() => setMinuto(minutosEnLima(new Date())), 10000);
    return () => clearInterval(t);
  }, []);

  const disponible = estaDisponible(modulo, config[modulo.id], minuto);

  // Quien ya entró no sale al terminar el horario: perdería lo que está registrando.
  // Solo cuenta como entrada con la configuración del servidor (o si no se pudo consultar).
  if (!admitido && disponible && (cargado || error)) setAdmitido(true);

  if (admitido || disponible) return <Outlet />;
  return <PantallaMantenimiento titulo={modulo.title} config={config[modulo.id]} />;
}

/** Envuelve todas las rutas: un módulo desactivado o fuera de horario muestra el aviso. */
export default function PuertaModulos() {
  const { pathname, search } = useLocation();
  const modulo = moduloDeRuta(pathname, search);
  if (!modulo || modulo.siempreActivo) return <Outlet />;
  return <Puerta key={modulo.id} modulo={modulo} />;
}
