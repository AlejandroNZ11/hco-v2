import { useCallback, useEffect, useRef, useState } from 'react';
import { useSupabaseRealtime } from './useSupabaseRealtime';
import {
  TABLA_MODULOS_CONFIG,
  aplicarFilas,
  guardarCacheModulosConfig,
  leerCacheModulosConfig,
  obtenerModulosConfig,
} from '../services/modulosConfigService';

/**
 * Configuración de módulos (activo / horario), compartida por el menú y "Editar módulos".
 * Arranca con la última copia guardada en el equipo; si no carga, se queda con esa copia (o vacía:
 * todos los módulos visibles). Los cambios de otros usuarios llegan en vivo.
 */
export function useModulosConfig() {
  const [config, setConfig] = useState(leerCacheModulosConfig);
  const [cargado, setCargado] = useState(false);
  const [error, setError] = useState('');
  const turno = useRef(0);
  const cargando = useRef(false);

  const cargar = useCallback(() => {
    const miTurno = ++turno.current;
    const siVigente = (fn) => (valor) => {
      if (miTurno !== turno.current) return; // ya hay una carga más nueva
      cargando.current = false;
      fn(valor);
    };
    cargando.current = true;
    return obtenerModulosConfig().then(
      siVigente((nueva) => {
        setConfig(nueva);
        setCargado(true);
        setError('');
      }),
      siVigente((err) => setError(err.message))
    );
  }, []);

  const aplicar = useCallback((filas) => {
    setConfig((actual) => aplicarFilas(actual, filas));
    if (cargando.current) cargar(); // la carga en camino puede ser más vieja que estas filas
  }, [cargar]);

  useEffect(() => {
    cargar();
    window.addEventListener('online', cargar);
    return () => window.removeEventListener('online', cargar);
  }, [cargar]);

  useEffect(() => {
    if (cargado) guardarCacheModulosConfig(config);
  }, [cargado, config]);

  // Solo se abre el canal si la tabla ya respondió (el SQL podría no estar ejecutado)
  useSupabaseRealtime(
    TABLA_MODULOS_CONFIG,
    ({ nuevo }) => (nuevo ? aplicar([nuevo]) : cargar()),
    { enabled: cargado, onReconectar: cargar }
  );

  return { config, cargado, error, cargar, aplicar };
}
