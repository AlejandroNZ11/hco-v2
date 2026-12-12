import { useEffect, useMemo, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { FaHardHat, FaTimes, FaMapMarkerAlt, FaWindowMinimize, FaChevronLeft } from 'react-icons/fa';
import { localDb } from '../../services/localDb';
import { refrescarFichas, registrarCambioRemotoFicha } from '../../services/ciclicoService';
import { useSupabaseRealtime } from '../../hooks/useSupabaseRealtime';
import IndicadorEnVivo from '../../components/IndicadorEnVivo';
import { normalizarUbicacion } from './almacenModelo';
import { obtenerPerfilPorDni } from '../../services/empleadosService';

// Actividad "Cíclico" del Almacén 3D: quién está contando y en qué ubicación, en tiempo real.
// La posición es la ubicación de la última línea que contó (o la primera de la ficha si recién la
// tomó). La calcula el servidor en ciclico_fichas.ultima_ubic, así que llega por el tiempo real
// de las fichas sin abrir las líneas (que son solo para administradores).

const MIN_INACTIVO = 10; // sin contar por más de esto → se ve "inactivo"
const CLAVE_MIN = 'alm_contadores_minimizado';

// Uniforme con el que se dibuja a cada persona en el 3D (empleados.tipo y empleados.rol):
// blue (o rol USUARIO) → polo rojo · ADMIN → polo plomo · SUPERVISOR → chaleco azul marino ·
// SUPERADMIN → polo blanco. Sin datos → polo rojo de operario.
const uniformeDe = (perfil) => {
  const tipo = String(perfil?.tipo || '').trim().toUpperCase();
  const rol = String(perfil?.rol || '').toUpperCase().replace(/[\s_-]/g, '');
  if (tipo === 'BLUE') return 'operario';
  if (rol === 'SUPERADMIN') return 'superadmin';
  if (rol === 'SUPERVISOR') return 'supervisor';
  if (rol === 'ADMIN') return 'admin';
  return 'operario';
};
const NOMBRE_ROL = { USUARIO: 'Operario', ADMIN: 'Administrativo', SUPERVISOR: 'Supervisor', SUPERADMIN: 'Superadmin' };
// Texto del cartel flotante: el cargo del empleado o, si no tiene, su rol
const etiquetaDe = (perfil) => {
  if (perfil?.cargo) return perfil.cargo;
  const rol = String(perfil?.rol || '').toUpperCase().replace(/[\s_-]/g, '');
  return NOMBRE_ROL[rol] || '';
};

const haceTexto = (min) => {
  if (min == null) return '';
  if (min < 1) return 'ahora';
  if (min < 60) return `hace ${Math.floor(min)} min`;
  const h = Math.floor(min / 60);
  return `hace ${h} h ${Math.floor(min % 60)} min`;
};

export default function ContadoresCiclico({ validas, onPersonas, onEnfocar, onCerrar }) {
  const fichas = useLiveQuery(() => localDb.ciclico_fichas.where('order_status').equals(2).toArray(), [], null);
  const [ahora, setAhora] = useState(() => Date.now());

  useEffect(() => {
    refrescarFichas({ forzar: true });
    const t = setInterval(() => setAhora(Date.now()), 30000); // refresca los "hace X min"
    return () => clearInterval(t);
  }, []);

  const estadoRt = useSupabaseRealtime('ciclico_fichas', registrarCambioRemotoFicha, {
    onReconectar: () => refrescarFichas({ forzar: true }),
  });

  const contadores = useMemo(
    () =>
      (fichas || [])
        .map((f) => {
          const ubic = normalizarUbicacion(f.ultima_ubic);
          const ts = f.ultima_ubic_en || f.order_by_desde;
          const min = ts ? Math.max(0, (ahora - new Date(ts).getTime()) / 60000) : null;
          const total = Number(f.lineas) || 0;
          const hechas = f.lineas_pendientes == null ? null : Math.max(0, total - Number(f.lineas_pendientes));
          const pct = hechas == null || !total ? null : Math.round((hechas * 100) / total);
          return {
            id: f.load_code,
            nombre: f.order_by_nombre || f.order_by || 'Sin nombre',
            dni: f.order_by ? String(f.order_by).trim() : null,
            ficha: f.order_group,
            ubic,
            ubicTexto: f.ultima_ubic || '',
            enMapa: !!ubic && validas.has(ubic),
            min,
            inactivo: min != null && min > MIN_INACTIVO,
            pct,
            sinDato: f.ultima_ubic === undefined, // falta correr el SQL de la sección 9
          };
        })
        .sort((a, b) => a.nombre.localeCompare(b.nombre)),
    [fichas, ahora, validas],
  );

  const enMapa = useMemo(() => contadores.filter((c) => c.enMapa), [contadores]);
  const fuera = contadores.filter((c) => !c.enMapa);

  // sexo, tipo y rol de quien cuenta (tabla empleados, por DNI): hombre o mujer y su uniforme en el 3D
  const [perfiles, setPerfiles] = useState({});
  const dnisClave = useMemo(() => [...new Set(enMapa.map((c) => c.dni).filter(Boolean))].sort().join(','), [enMapa]);
  useEffect(() => {
    const faltan = dnisClave ? dnisClave.split(',').filter((d) => !(d in perfiles)) : [];
    if (!faltan.length) return;
    let vivo = true;
    obtenerPerfilPorDni(faltan)
      .then((m) => vivo && setPerfiles((s) => ({ ...s, ...Object.fromEntries(faltan.map((d) => [d, m[d] ?? null])) })))
      .catch(() => {}); // sin permiso o sin conexión: se dibuja el modelo por defecto
    return () => { vivo = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [dnisClave]);

  useEffect(() => {
    onPersonas(
      enMapa.map((c) => ({
        id: c.id,
        nombre: c.nombre,
        ubic: c.ubic,
        inactivo: c.inactivo,
        mujer: /^(f|mujer)/i.test(String(perfiles[c.dni]?.sexo || '').trim()), // Femenino
        uniforme: uniformeDe(perfiles[c.dni]),
        etiqueta: etiquetaDe(perfiles[c.dni]),
        sub: [c.ubic, c.pct != null ? `${c.pct}%` : null, c.inactivo ? 'inactivo' : haceTexto(c.min)].filter(Boolean).join(' · '),
      })),
    );
  }, [enMapa, onPersonas, perfiles]);

  useEffect(() => () => onPersonas(null), [onPersonas]);

  // Minimizado: el panel queda como una tira angosta para ver el mapa completo (se recuerda)
  const [minimizado, setMinimizado] = useState(() => localStorage.getItem(CLAVE_MIN) === '1');
  const cambiarMinimizado = (v) => {
    setMinimizado(v);
    localStorage.setItem(CLAVE_MIN, v ? '1' : '0');
  };

  if (minimizado) {
    return (
      <aside className="alm-panel alm-contadores minimizado">
        <button type="button" className="alm-contadores-abrir" onClick={() => cambiarMinimizado(false)} title="Mostrar quién está contando">
          <FaChevronLeft />
          <FaHardHat />
          <b>{enMapa.length}</b>
          <span>Contando ahora</span>
        </button>
      </aside>
    );
  }

  return (
    <aside className="alm-panel alm-contadores">
      <div className="alm-panel-cab">
        <h3><FaHardHat /> Contando ahora · {enMapa.length}</h3>
        <span className="alm-panel-acciones">
          <button type="button" onClick={() => cambiarMinimizado(true)} title="Minimizar para ver el mapa"><FaWindowMinimize /></button>
          <button type="button" onClick={onCerrar} title="Cerrar actividad"><FaTimes /></button>
        </span>
      </div>
      <div className="alm-contadores-estado">
        <IndicadorEnVivo estado={estadoRt} />
        <span>La posición es la última ubicación contada.</span>
      </div>

      {fichas === null && <p className="alm-ayuda">Cargando…</p>}
      {fichas !== null && !contadores.length && <p className="alm-ayuda">Nadie está contando en este momento.</p>}
      {contadores.some((c) => c.sinDato) && (
        <p className="alm-sin-acceso">Falta ejecutar en Supabase la sección 9 de conteo_ciclico.sql para ver las posiciones.</p>
      )}

      <ul className="alm-contadores-lista">
        {enMapa.map((c) => (
          <li key={c.id} className={c.inactivo ? 'inactivo' : ''} onClick={() => onEnfocar(c.ubic)} title="Ver en el 3D">
            <span className="alm-contador-punto" />
            <div className="alm-contador-info">
              <b>{c.nombre}</b>
              <small>{c.ficha}</small>
              <span className="alm-contador-ubic"><FaMapMarkerAlt /> {c.ubic}</span>
              {c.pct != null && (
                <span className="alm-contador-barra"><i style={{ width: `${c.pct}%` }} /></span>
              )}
            </div>
            <div className="alm-contador-lado">
              {c.pct != null && <b>{c.pct}%</b>}
              <small>{c.inactivo ? 'Inactivo' : haceTexto(c.min)}</small>
            </div>
          </li>
        ))}
      </ul>

      {fuera.length > 0 && (
        <>
          <h4 className="alm-contadores-sub">Fuera del mapa · {fuera.length}</h4>
          <ul className="alm-contadores-lista fuera">
            {fuera.map((c) => (
              <li key={c.id}>
                <span className="alm-contador-punto" />
                <div className="alm-contador-info">
                  <b>{c.nombre}</b>
                  <small>{c.ficha}</small>
                  <span className="alm-contador-ubic">{c.ubicTexto ? `${c.ubicTexto} no existe en el almacén` : 'Sin ubicación todavía'}</span>
                </div>
              </li>
            ))}
          </ul>
        </>
      )}
    </aside>
  );
}
