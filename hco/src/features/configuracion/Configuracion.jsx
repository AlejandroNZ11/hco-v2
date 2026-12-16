import { Link } from "react-router-dom";
import { FaChevronRight, FaThLarge } from "react-icons/fa";

import "./configuracion.css";

// Para agregar una opción: una entrada aquí y su ruta en src/router/configuracionRoutes.jsx
const OPCIONES = [
  {
    titulo: "Editar módulos",
    descripcion: "Activa o desactiva los módulos del menú y define en qué horario se puede entrar.",
    Icon: FaThLarge,
    url: "/configuracion/modulos",
  },
];

export default function Configuracion() {
  return (
    <div className="hco-scope hco-configuracion">
      <div className="cfg-pagina">
        <header className="cfg-cabecera">
          <h1>Configuración</h1>
          <p>Estos cambios se aplican a todos los usuarios.</p>
        </header>

        <nav className="cfg-opciones" aria-label="Opciones de configuración">
          {OPCIONES.map(({ titulo, descripcion, Icon, url }) => (
            <Link key={url} to={url} className="cfg-opcion">
              <span className="cfg-opcion-icono"><Icon /></span>
              <span className="cfg-opcion-texto">
                <strong>{titulo}</strong>
                <span>{descripcion}</span>
              </span>
              <FaChevronRight className="cfg-opcion-flecha" />
            </Link>
          ))}
        </nav>
      </div>
    </div>
  );
}
