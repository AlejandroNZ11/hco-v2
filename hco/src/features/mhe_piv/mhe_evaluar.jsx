import React, { useState, useEffect } from 'react';
import { useNavigate, useLocation, useSearchParams } from 'react-router-dom';
import Loading from '../../layouts/Loading';
import './mhe_evaluar.css';
import '../usuarios/registra_usuario.css';

// Importamos los servicios de MHE
import { 
  obtenerDatosMaestrosMhe, 
  obtenerUltimaInspeccionEquipo, 
  guardarInspeccionCompleta,
  obtenerInspeccionPorId,
  actualizarInspeccionCompleta
} from '../../services/mheService';
import { crearAnomaliaPorMheInoperativo } from '../../services/anomaliasService';

/** Comprime la foto a JPEG (máx. 1280 px) para subirla rápido a Drive. */
const comprimirImagen = (file, maxWidth = 1280, calidad = 0.75) =>
  new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const img = new Image();
      img.onload = () => {
        const escala = Math.min(1, maxWidth / img.width);
        const canvas = document.createElement('canvas');
        canvas.width = Math.round(img.width * escala);
        canvas.height = Math.round(img.height * escala);
        canvas.getContext('2d').drawImage(img, 0, 0, canvas.width, canvas.height);
        resolve(canvas.toDataURL('image/jpeg', calidad));
      };
      img.onerror = reject;
      img.src = reader.result;
    };
    reader.onerror = reject;
    reader.readAsDataURL(file);
  });

// Leer sesión
function getStoredAuthUser() {
  const raw = localStorage.getItem("authUser") || sessionStorage.getItem("authUser");
  if (!raw) return null;
  try { return JSON.parse(raw); } catch { return null; }
}

const extraerIdDrive = (url) => {
  if (!url) return null;
  const match = url.match(/\/d\/([a-zA-Z0-9_-]+)/) || url.match(/[?&]id=([a-zA-Z0-9_-]+)/);
  return match ? match[1] : null;
};

const convertirDriveUrl = (url) => {
  if (!url) return "";
  if (url.startsWith("data:image/")) return url;
  const driveId = extraerIdDrive(url);
  if (driveId) return `https://drive.google.com/uc?export=view&id=${driveId}`;
  return url;
};

const normalizarTexto = (txt) =>
  (txt || "")
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "");

// Horómetro: un equipo (ej. apilador) no sube más de 2000 h entre inspecciones,
// así que el valor debe ser mayor al anterior y como máximo anterior + 2000.
// Sin anterior (o en edición) el tope es 5 dígitos.
const SALTO_MAX_HOROMETRO = 2000;
const HOROMETRO_MAXIMO = 99999;
const topeHorometro = (anterior) => {
  const a = parseFloat(anterior);
  return anterior === null || isNaN(a) ? HOROMETRO_MAXIMO : a + SALTO_MAX_HOROMETRO;
};

function MheEvaluarContenido() {
  const navigate = useNavigate();
  const location = useLocation();
  const [searchParams] = useSearchParams();

  const inspeccionEditId = searchParams.get('id') || location.state?.inspeccion?.id || null;
  const esModoEdicion = Boolean(inspeccionEditId);

  const [currentUser] = useState(() => getStoredAuthUser());
  const [loading, setLoading] = useState(false);
  
  const [categorias, setCategorias] = useState([]);
  const [todosEquipos, setTodosEquipos] = useState([]);
  const [todasPreguntas, setTodasPreguntas] = useState([]);
  
  const [equipos, setEquipos] = useState([]);
  const [preguntas, setPreguntas] = useState([]);
  
  const [formData, setFormData] = useState({
    categoria_id: "",
    equipo_id: "",
    observaciones: "",
    vb_operador: false
  });

  const [respuestas, setRespuestas] = useState({});
  const [equipoSeleccionado, setEquipoSeleccionado] = useState(null);
  const [checklistAnterior, setChecklistAnterior] = useState(null);
  const [horometroAnterior, setHorometroAnterior] = useState(null);
  const [equipoInoperativoBloqueado, setEquipoInoperativoBloqueado] = useState(false);
  const [fotoAmpliada, setFotoAmpliada] = useState(false);
  // Foto de la inoperatividad: obligatoria cuando el Estado MHE sale INOPERATIVO (va a la tarjeta de anomalía)
  const [fotoInoperatividad, setFotoInoperatividad] = useState('');

  const handleFotoInoperatividad = async (e) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    if (!file.type.startsWith('image/')) {
      return mostrarAviso('warning', 'Archivo inválido', 'Seleccione una imagen.');
    }
    try {
      setFotoInoperatividad(await comprimirImagen(file));
    } catch {
      mostrarAviso('danger', 'Foto no válida', 'No se pudo leer la imagen. Intente tomar la foto nuevamente.');
    }
  };

  // Estado para el Aviso Flotante moderno (estilo Tailwind / Bootstrap 5)
  const [avisoFlotante, setAvisoFlotante] = useState({
    visible: false,
    tipo: 'danger', // 'danger' | 'warning' | 'success' | 'info'
    titulo: '',
    mensaje: '',
    detalleExtra: '',
    onCloseCallback: null
  });

  const mostrarAviso = (tipo, titulo, mensaje, detalleExtra = '', onCloseCallback = null) => {
    setAvisoFlotante({
      visible: true,
      tipo,
      titulo,
      mensaje,
      detalleExtra,
      onCloseCallback
    });
  };

  const cerrarAviso = () => {
    const callback = avisoFlotante.onCloseCallback;
    setAvisoFlotante(prev => ({ ...prev, visible: false, onCloseCallback: null }));
    if (typeof callback === 'function') {
      callback();
    }
  };

  const esPreguntaObservacion = (p) => {
    const texto = normalizarTexto(p?.descripcion);
    return p?.seccion === 'RESUMEN' && (texto.includes('describa') || texto.includes('observacion'));
  };

  const esPreguntaVB = (p) => {
    const texto = normalizarTexto(p?.descripcion);
    return p?.seccion === 'RESUMEN' && texto.includes('vb operador');
  };

  const esPreguntaMedicamentosDetalle = (p) => {
    if (p?.seccion !== 'SALUD') return false;
    const texto = normalizarTexto(p?.descripcion);
    return (
      texto.includes('en caso tu respuesta') ||
      texto.includes('que medicamentos') ||
      texto.includes('por cuanto tiempo')
    );
  };

  const esPreguntaTratamiento = (p) => {
    if (p?.seccion !== 'SALUD' || esPreguntaMedicamentosDetalle(p)) return false;
    const texto = normalizarTexto(p?.descripcion);
    return (
      texto.includes('tratamiento') ||
      texto.includes('medicacion') ||
      texto.includes('somnolencia')
    );
  };

  // Extracción optimizada del horómetro anterior desde la última inspección
  const extraerHorometroDeInspeccion = async (ultimaInsp, listaPreguntas, eqObj = null) => {
    if (!ultimaInsp) {
      const valEq = eqObj?.horometro ?? eqObj?.ultimo_horometro ?? eqObj?.contador;
      return valEq !== undefined && valEq !== null && !isNaN(parseFloat(valEq)) ? parseFloat(valEq) : null;
    }

    const idsContador = (listaPreguntas || [])
      .filter(p => p.seccion === 'CONTADOR')
      .map(p => String(p.id));

    const arrResp = ultimaInsp.respuestas || [];
    if (Array.isArray(arrResp) && arrResp.length > 0) {
      const itemCont = arrResp.find(r => idsContador.includes(String(r.item_id || r.pregunta_id || r.id)));
      const textoResp = itemCont?.respuesta_texto ?? itemCont?.valor ?? itemCont?.respuesta;
      if (textoResp !== undefined && textoResp !== null && String(textoResp).trim() !== "") {
        const val = parseFloat(textoResp);
        if (!isNaN(val)) return val;
      }
    }

    const camposPosibles = ['horometro', 'horometro_inicio', 'contador', 'valor_contador'];
    for (const campo of camposPosibles) {
      if (ultimaInsp[campo] !== undefined && ultimaInsp[campo] !== null && String(ultimaInsp[campo]).trim() !== "") {
        const val = parseFloat(ultimaInsp[campo]);
        if (!isNaN(val)) return val;
      }
    }

    const valEqFallback = eqObj?.horometro ?? eqObj?.ultimo_horometro ?? eqObj?.contador;
    return valEqFallback !== undefined && valEqFallback !== null && !isNaN(parseFloat(valEqFallback)) ? parseFloat(valEqFallback) : null;
  };

  useEffect(() => {
    if (!currentUser) {
      navigate('/');
      return;
    }
    inicializarFormulario();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [currentUser, navigate, inspeccionEditId]);

  const inicializarFormulario = async () => {
    setLoading(true);
    try {
      const data = await obtenerDatosMaestrosMhe();
      setCategorias(data.categorias);
      setTodosEquipos(data.equipos);
      setTodasPreguntas(data.preguntas);

      if (inspeccionEditId) {
        const resultadoInsp = await obtenerInspeccionPorId(inspeccionEditId);
        const inspeccion = resultadoInsp.inspeccion || resultadoInsp;
        const respGuardadas = resultadoInsp.respuestas || resultadoInsp.detalles || [];

        const eqEncontrado = data.equipos.find(eq => String(eq.id) === String(inspeccion.equipo_id));
        const catId = eqEncontrado ? String(eqEncontrado.categoria_id) : "";

        const eqFiltrados = data.equipos.filter(eq => String(eq.categoria_id) === catId);
        const pregFiltradas = data.preguntas.filter(p => String(p.categoria_id) === catId);

        setEquipos(eqFiltrados);
        setPreguntas(pregFiltradas);
        setEquipoSeleccionado(eqEncontrado || null);

        setFormData({
          categoria_id: catId,
          equipo_id: String(inspeccion.equipo_id || ""),
          observaciones: inspeccion.observaciones_generales || "",
          vb_operador: Boolean(inspeccion.vb_operador)
        });

        if (inspeccion.chk_ant_estado || inspeccion.chk_ant_fecha) {
          setChecklistAnterior({
            estado_mhe: inspeccion.chk_ant_estado,
            observaciones_generales: inspeccion.chk_ant_obs,
            fecha_hora: inspeccion.chk_ant_fecha,
            registrado_por_nombre: inspeccion.chk_ant_usuario
          });
        }

        if (inspeccion.equipo_id) {
          try {
            const dataUltima = await obtenerUltimaInspeccionEquipo(inspeccion.equipo_id);
            if (dataUltima) {
              const horoPrevio = await extraerHorometroDeInspeccion(dataUltima, data.preguntas, eqEncontrado);
              setHorometroAnterior(horoPrevio);
            }
          } catch (e) {
            console.error(e);
          }
        }

        const mapaRespuestas = {};
        pregFiltradas.forEach(p => {
          mapaRespuestas[p.id] = {
            valor_estado: "",
            respuesta_texto: esPreguntaObservacion(p) ? (inspeccion.observaciones_generales || "") : ""
          };
        });

        respGuardadas.forEach(r => {
          mapaRespuestas[r.item_id || r.pregunta_id] = {
            valor_estado: r.valor_estado || "",
            respuesta_texto: r.respuesta_texto || r.valor || ""
          };
        });

        setRespuestas(mapaRespuestas);
      }
    } catch (error) {
      mostrarAviso('danger', 'Error al cargar datos', error.message);
    } finally {
      setLoading(false);
    }
  };

  // Verifica si el equipo salió INOPERATIVO en su último checklist y aún no fue habilitado por QHSE/Superadmin
  const verificarSiEquipoEstaBloqueado = (eqObj, ultimaInsp) => {
    if (!ultimaInsp) return false;

    const estadoUltimaInsp = String(ultimaInsp.estado_mhe || '').toUpperCase().trim();
    if (estadoUltimaInsp !== 'INOPERATIVO') return false;

    const estadoOpEquipo = String(
      ultimaInsp?.equipos?.estado_operativo ?? eqObj?.estado_operativo ?? ''
    ).toUpperCase().trim();

    const fechaHabRaw = ultimaInsp?.equipos?.fecha_habilitacion ?? eqObj?.fecha_habilitacion ?? null;

    if (estadoOpEquipo === 'INOPERATIVO') return true;

    if (fechaHabRaw && ultimaInsp.fecha_hora) {
      const tiempoHab = new Date(fechaHabRaw).getTime();
      const tiempoInsp = new Date(ultimaInsp.fecha_hora).getTime();
      if (tiempoHab > tiempoInsp) {
        return false;
      }
    }

    return true;
  };

  const handleCategoriaChange = (e) => {
    const catId = e.target.value;
    
    setFormData({ ...formData, categoria_id: catId, equipo_id: "" });
    setEquipoSeleccionado(null);
    setChecklistAnterior(null);
    setHorometroAnterior(null);
    setEquipoInoperativoBloqueado(false);
    setFotoInoperatividad('');

    if (!catId) {
      setEquipos([]);
      setPreguntas([]);
      setRespuestas({});
      return;
    }

    const eqFiltrados = todosEquipos.filter(eq => String(eq.categoria_id) === String(catId));
    setEquipos(eqFiltrados);

    const pregFiltradas = todasPreguntas.filter(p => String(p.categoria_id) === String(catId));
    setPreguntas(pregFiltradas);

    const initResp = {};
    pregFiltradas.forEach(p => {
      initResp[p.id] = { valor_estado: "", respuesta_texto: "" };
    });
    setRespuestas(initResp);
  };

  const handleEquipoChange = async (e) => {
    const eqId = e.target.value;
    setFormData({ ...formData, equipo_id: eqId });
    
    const eq = equipos.find(x => String(x.id) === String(eqId));
    setEquipoSeleccionado(eq || null);

    setChecklistAnterior(null);
    setHorometroAnterior(null);
    setEquipoInoperativoBloqueado(false);
    if (!eqId) return;

    try {
      const data = await obtenerUltimaInspeccionEquipo(eqId);
      if (data) {
        setChecklistAnterior(data);
        const horoPrevio = await extraerHorometroDeInspeccion(data, todasPreguntas, eq);
        setHorometroAnterior(horoPrevio);

        // Si estamos creando una nueva inspección, validamos si el equipo quedó INOPERATIVO
        if (!esModoEdicion && verificarSiEquipoEstaBloqueado(eq, data)) {
          setEquipoInoperativoBloqueado(true);
          mostrarAviso(
            'danger',
            `Equipo ${eq?.serie || ''} Inoperativo`,
            `Este equipo salió como INOPERATIVO en el Check List Anterior. No se puede realizar otra inspección hasta que el área de QHSE lo habilite como Operativo.`,
            data.observaciones_generales ? `Motivo registrado: "${data.observaciones_generales}"` : ''
          );
        }
      } else {
        const horoPrevio = await extraerHorometroDeInspeccion(null, todasPreguntas, eq);
        setHorometroAnterior(horoPrevio);
      }
    } catch (error) {
      console.error(error.message);
    }
  };

  const pregBateria = preguntas.filter(p => p.seccion === 'BATERIA');
  const pregContador = preguntas.filter(p => p.seccion === 'CONTADOR');
  const pregVisual = preguntas.filter(p => p.seccion === 'VISUAL');
  const pregFunciones = preguntas.filter(p => p.seccion === 'FUNCIONES');
  const pregResumen = preguntas.filter(p => p.seccion === 'RESUMEN');
  const pregSalud = preguntas.filter(p => p.seccion === 'SALUD');

  const preguntasVisualYFunciones = [...pregVisual, ...pregFunciones];
  const hayInoperativoOObservado = preguntasVisualYFunciones.some(
    p => respuestas[p.id]?.valor_estado === 'INOPERATIVO' || respuestas[p.id]?.valor_estado === 'OBSERVADO'
  );
  const todasVisualYFuncionesRespondidas =
    preguntasVisualYFunciones.length > 0 &&
    preguntasVisualYFunciones.every(p => Boolean(respuestas[p.id]?.valor_estado));
  const todosVisualYFuncionesOperativo = todasVisualYFuncionesRespondidas && !hayInoperativoOObservado;

  useEffect(() => {
    if (preguntas.length === 0) return;
    const pregObs = preguntas.find(p => esPreguntaObservacion(p));
    if (!pregObs) return;

    const textoActual = respuestas[pregObs.id]?.respuesta_texto || "";

    if (todosVisualYFuncionesOperativo) {
      if (textoActual === "") {
        setRespuestas(prev => ({
          ...prev,
          [pregObs.id]: { ...(prev[pregObs.id] || { valor_estado: "" }), respuesta_texto: "OPERATIVO" }
        }));
      }
    } else if (hayInoperativoOObservado) {
      if (textoActual === "OPERATIVO") {
        setRespuestas(prev => ({
          ...prev,
          [pregObs.id]: { ...(prev[pregObs.id] || { valor_estado: "" }), respuesta_texto: "" }
        }));
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [todosVisualYFuncionesOperativo, hayInoperativoOObservado]);

  const handleRespuesta = (itemId, valor) => {
    setRespuestas(prev => ({
      ...prev,
      [itemId]: { ...(prev[itemId] || { respuesta_texto: "" }), valor_estado: valor }
    }));
  };

  const handleTextoExtra = (itemId, texto) => {
    setRespuestas(prev => ({
      ...prev,
      [itemId]: { ...(prev[itemId] || { valor_estado: "" }), respuesta_texto: texto }
    }));
  };

  const handleBateriaKeyDown = (e) => {
    if (['-', '+', 'e', 'E', '.', ','].includes(e.key)) {
      e.preventDefault();
    }
  };

  const handleBateriaChange = (itemId, rawValue) => {
    if (rawValue === "") {
      handleTextoExtra(itemId, "");
      return;
    }
    const soloDigitos = rawValue.replace(/\D/g, "");
    if (soloDigitos === "") {
      handleTextoExtra(itemId, "");
      return;
    }
    const numero = parseInt(soloDigitos, 10);
    if (isNaN(numero) || numero < 0 || numero > 100) {
      return;
    }
    handleTextoExtra(itemId, String(numero));
  };

  const handleBateriaBlur = (valorTxt) => {
    if (valorTxt !== "" && !isNaN(Number(valorTxt)) && Number(valorTxt) < 30) {
      mostrarAviso(
        'warning',
        'Nivel de Batería Bajo (< 30%)',
        'Debe cambiar o cargar la batería. No está permitido operar el equipo ni guardar la inspección con menos de 30% de carga.'
      );
    }
  };

  const obtenerRespuestaSiNoSalud = (p) => {
    if (!p) return "";
    const resp = respuestas[p.id];
    if (!resp) return "";

    const txt = (resp.respuesta_texto || "").toUpperCase().trim();
    if (txt === "SI" || txt === "NO") return txt;

    if (esPreguntaTratamiento(p)) {
      if (resp.valor_estado === "INOPERATIVO") return "SI";
      if (resp.valor_estado === "OPERATIVO") return "NO";
    } else {
      if (resp.valor_estado === "OPERATIVO") return "SI";
      if (resp.valor_estado === "INOPERATIVO") return "NO";
    }
    return "";
  };

  const handleRespuestaSalud = (pregunta, opcionSiNo) => {
    const esTratamiento = esPreguntaTratamiento(pregunta);
    const valorEstadoColor = esTratamiento
      ? (opcionSiNo === "SI" ? "INOPERATIVO" : "OPERATIVO")
      : (opcionSiNo === "SI" ? "OPERATIVO" : "INOPERATIVO");

    setRespuestas(prev => {
      const nuevoMapa = {
        ...prev,
        [pregunta.id]: {
          valor_estado: valorEstadoColor,
          respuesta_texto: opcionSiNo
        }
      };

      if (esTratamiento && opcionSiNo === "NO") {
        const pregMed = pregSalud.find(item => esPreguntaMedicamentosDetalle(item));
        if (pregMed) {
          nuevoMapa[pregMed.id] = { valor_estado: "NO_APLICA", respuesta_texto: "" };
        }
      }

      return nuevoMapa;
    });
  };

  const calcularEstadoMaquina = () => {
    const pregVbObj = pregResumen.find(p => esPreguntaVB(p));
    if (pregVbObj && respuestas[pregVbObj.id]?.valor_estado === "INOPERATIVO") {
      return "INOPERATIVO";
    }

    const preguntasMhe = [
      ...pregVisual,
      ...pregFunciones,
      ...pregResumen.filter(p => !esPreguntaObservacion(p))
    ];
    const valoresMhe = preguntasMhe.map(p => respuestas[p.id]?.valor_estado).filter(Boolean);

    if (valoresMhe.includes("INOPERATIVO")) return "INOPERATIVO";
    if (valoresMhe.includes("OBSERVADO")) return "OBSERVADO";
    return "OPERATIVO";
  };

  const preguntasSaludSiNo = pregSalud.filter(p => !esPreguntaMedicamentosDetalle(p));
  const pregTratamientoObj = pregSalud.find(p => esPreguntaTratamiento(p));
  const respuestaTratamiento = obtenerRespuestaSiNoSalud(pregTratamientoObj);

  const calcularEstadoPersonal = () => {
    if (preguntasSaludSiNo.length < 3) return "APTO";

    const r1 = obtenerRespuestaSiNoSalud(preguntasSaludSiNo[0]);
    const r2 = obtenerRespuestaSiNoSalud(preguntasSaludSiNo[1]);
    const r3 = obtenerRespuestaSiNoSalud(preguntasSaludSiNo[2]);

    if (!r1 || !r2 || !r3) return "PENDIENTE";
    if (r1 === "SI" && r2 === "SI" && r3 === "NO") return "APTO";
    return "NO APTO";
  };

  const estadoMheActual = calcularEstadoMaquina();
  const estadoPersonalActual = calcularEstadoPersonal();

  const handleSubmit = async (e) => {
    e.preventDefault();
    if (!formData.equipo_id) {
      return mostrarAviso('warning', 'Equipo requerido', 'Por favor seleccione un equipo antes de continuar.');
    }

    if (!esModoEdicion && equipoInoperativoBloqueado) {
      return mostrarAviso(
        'danger',
        'Equipo Inoperativo Bloqueado',
        'No se puede guardar la inspección porque este equipo se encuentra INOPERATIVO. Debe ser habilitado primero por QHSE en el módulo Tracking MHE.'
      );
    }

    for (const pBat of pregBateria) {
      const valTxt = String(respuestas[pBat.id]?.respuesta_texto || "").trim();
      if (!valTxt) {
        return mostrarAviso('warning', 'Campo requerido', `Por favor ingrese el valor de: "${pBat.descripcion}"`);
      }
      const numBat = Number(valTxt);
      if (isNaN(numBat) || numBat < 0 || numBat > 100) {
        return mostrarAviso('warning', 'Valor inválido', 'El nivel de batería debe estar entre 0% y 100%.');
      }
      if (numBat < 30) {
        return mostrarAviso(
          'danger',
          'Cambiar Batería',
          'No se puede guardar la inspección porque el equipo tiene menos de 30% de carga.'
        );
      }
    }

    for (const pCont of pregContador) {
      const valTxt = String(respuestas[pCont.id]?.respuesta_texto || "").trim();
      if (!valTxt) {
        return mostrarAviso('warning', 'Campo requerido', `Por favor ingrese el valor de: "${pCont.descripcion}"`);
      }
      const numHoro = parseFloat(valTxt);
      if (isNaN(numHoro)) {
        return mostrarAviso('warning', 'Horómetro inválido', 'Por favor ingrese un número de horómetro válido.');
      }

      if (!esModoEdicion && horometroAnterior !== null && !isNaN(parseFloat(horometroAnterior))) {
        const numAnt = parseFloat(horometroAnterior);
        if (numHoro <= numAnt) {
          return mostrarAviso(
            'warning',
            'Horómetro menor o igual al anterior',
            `El Horómetro inicio (${numHoro}) debe ser mayor al Horómetro anterior registrado (${numAnt}).`,
            `Coloque un valor superior a ${numAnt} para poder guardar.`
          );
        }
      }
      const tope = esModoEdicion ? HOROMETRO_MAXIMO : topeHorometro(horometroAnterior);
      if (numHoro > tope) {
        return mostrarAviso(
          'warning',
          'Horómetro demasiado alto',
          tope === HOROMETRO_MAXIMO
            ? `El Horómetro inicio (${numHoro}) no puede tener más de 5 dígitos (máximo ${HOROMETRO_MAXIMO}).`
            : `El Horómetro inicio (${numHoro}) no puede superar ${tope} (anterior ${horometroAnterior} + ${SALTO_MAX_HOROMETRO}).`,
          'Revise el número: probablemente tiene un dígito de más.'
        );
      }
    }

    const pregBotonesMhe = [
      ...pregVisual,
      ...pregFunciones,
      ...pregResumen.filter(p => !esPreguntaObservacion(p))
    ];
    const pregMheFaltante = pregBotonesMhe.find(p => !respuestas[p.id]?.valor_estado);
    if (pregMheFaltante) {
      return mostrarAviso(
        'warning',
        'Checklist Incompleto',
        'Por favor responda todas las preguntas de evaluación del equipo.',
        `Falta responder: "${pregMheFaltante.descripcion}"`
      );
    }

    const pregObs = preguntas.find(p => esPreguntaObservacion(p));
    const textoObs = String(
      pregObs ? respuestas[pregObs.id]?.respuesta_texto || "" : formData.observaciones || ""
    ).trim();

    if (hayInoperativoOObservado && (!textoObs || textoObs.toUpperCase() === "OPERATIVO")) {
      return mostrarAviso(
        'warning',
        'Observación Obligatoria',
        'El campo "Describa las observaciones" es obligatorio porque marcó uno o más puntos en Visual o Funciones como Inoperativo (👎) u Observado (👁️).'
      );
    }

    const pregSaludFaltante = preguntasSaludSiNo.find(p => !obtenerRespuestaSiNoSalud(p));
    if (pregSaludFaltante) {
      return mostrarAviso(
        'warning',
        'Estado de Salud Incompleto',
        'Por favor responda todas las preguntas de la sección Estado de Salud.',
        `Falta responder: "${pregSaludFaltante.descripcion}"`
      );
    }

    const pregMedDetalle = pregSalud.find(p => esPreguntaMedicamentosDetalle(p));
    if (respuestaTratamiento === "SI" && pregMedDetalle) {
      const txtMed = String(respuestas[pregMedDetalle.id]?.respuesta_texto || "").trim();
      if (!txtMed) {
        return mostrarAviso(
          'warning',
          'Detalle de Medicamentos Obligatorio',
          `Por favor complete: "${pregMedDetalle.descripcion}"`
        );
      }
    }

    if (!formData.vb_operador) {
      return mostrarAviso(
        'warning',
        'Conformidad del Operador',
        'Debe marcar la casilla de conformidad (declaración jurada) al final del formulario.'
      );
    }

    // Equipo INOPERATIVO: se crea una tarjeta de anomalía automática, que necesita la foto
    const creaTarjetaAnomalia = !esModoEdicion && calcularEstadoMaquina() === 'INOPERATIVO';
    if (creaTarjetaAnomalia && !fotoInoperatividad) {
      return mostrarAviso(
        'warning',
        'Tome foto de la inoperatividad',
        'El Estado MHE es INOPERATIVO. Antes de guardar, tome una foto que muestre la falla del equipo.',
        'Se creará automáticamente una Tarjeta de Anomalía con esta foto.'
      );
    }

    setLoading(true);

    try {
      const estadoCalculado = calcularEstadoMaquina();
      const estadoPersonalFinal = calcularEstadoPersonal();
      const fotoEquipoHistorial = equipoSeleccionado?.foto_url || null;

      const textoObservacionGeneral = hayInoperativoOObservado
        ? textoObs
        : (textoObs || "OPERATIVO");

      const detalleMedicamentos =
        respuestaTratamiento === "SI" && pregMedDetalle
          ? String(respuestas[pregMedDetalle.id]?.respuesta_texto || "").trim()
          : null;

      const mapaEstadoPersonalBD = {
        "APTO": "OPERATIVO",
        "OBSERVADO": "OBSERVADO",
        "NO APTO": "INOPERATIVO"
      };
      const estadoPersonalParaBD = mapaEstadoPersonalBD[estadoPersonalFinal] || "OPERATIVO";

      const datosInspeccion = {
        area_id: currentUser.area_id, 
        usuario_id: currentUser.id,   
        registrado_por_dni: currentUser.dni,
        registrado_por_nombre: currentUser.nombre,
        equipo_id: formData.equipo_id,
        foto_equipo: fotoEquipoHistorial, 
        observaciones_generales: textoObservacionGeneral,
        entrevista_somnolencia: detalleMedicamentos,
        vb_operador: formData.vb_operador,
        estado_mhe: estadoCalculado,
        estado_personal: estadoPersonalParaBD,
        chk_ant_estado: checklistAnterior?.estado_mhe || null,
        chk_ant_obs: checklistAnterior?.observaciones_generales || null,
        chk_ant_fecha: checklistAnterior?.fecha_hora || null,
        chk_ant_usuario: checklistAnterior?.registrado_por_nombre || null
      };

      const respuestasArray = Object.keys(respuestas).map(itemId => {
        const preg = preguntas.find(p => String(p.id) === String(itemId));
        const pregSeccion = preg?.seccion;
        let finalValorEstado = respuestas[itemId]?.valor_estado || "";
        let finalRespuestaTexto = respuestas[itemId]?.respuesta_texto || "";

        if (
          pregSeccion === 'BATERIA' ||
          pregSeccion === 'CONTADOR' ||
          esPreguntaObservacion(preg) ||
          esPreguntaMedicamentosDetalle(preg)
        ) {
          finalValorEstado = 'NO_APLICA';
        }

        if (esPreguntaObservacion(preg) && !hayInoperativoOObservado && !finalRespuestaTexto.trim()) {
          finalRespuestaTexto = "OPERATIVO";
        }

        if (esPreguntaMedicamentosDetalle(preg) && respuestaTratamiento !== "SI") {
          finalRespuestaTexto = "";
        }

        return {
          item_id: itemId,
          valor_estado: finalValorEstado,
          respuesta_texto: finalRespuestaTexto
        };
      });

      if (esModoEdicion) {
        // Al editar se conserva quién registró (usuario, DNI, nombre y área originales);
        // el editor queda en actualizado_por_* / actualizado_el.
        const datosEdicion = {
          ...datosInspeccion,
          actualizado_por_id: currentUser.id,
          actualizado_por_nombre: currentUser.nombre,
          // Hora local de Lima sin zona, igual que fecha_hora y revisado_el
          actualizado_el: (() => {
            const d = new Date();
            const p = (n) => String(n).padStart(2, '0');
            return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
          })()
        };
        ['area_id', 'usuario_id', 'registrado_por_dni', 'registrado_por_nombre']
          .forEach((campo) => delete datosEdicion[campo]);
        await actualizarInspeccionCompleta(inspeccionEditId, datosEdicion, respuestasArray);
        mostrarAviso(
          'success',
          'Inspección Actualizada',
          'Los cambios de la inspección se guardaron correctamente.',
          `Estado MHE: ${estadoCalculado} | Estado Personal: ${estadoPersonalFinal}`,
          () => navigate('/mhe/tracking_mhe')
        );
      } else {
        await guardarInspeccionCompleta(datosInspeccion, respuestasArray);

        // La inspección ya quedó guardada: si la tarjeta falla, se avisa sin perder el checklist
        let detalleTarjeta = '';
        let tarjetaFallo = false;
        if (creaTarjetaAnomalia) {
          try {
            const tarjeta = await crearAnomaliaPorMheInoperativo({
              usuario: currentUser,
              descripcion: textoObs,
              fotoDataUrl: fotoInoperatividad,
              serieEquipo: equipoSeleccionado?.serie || '',
            });
            detalleTarjeta = tarjeta._sincronizado === false
              ? ' | Tarjeta de anomalía guardada sin conexión (se enviará al recuperar señal)'
              : ` | Tarjeta de anomalía ${tarjeta.id_anomalia} creada`;
          } catch (errTarjeta) {
            console.error('No se pudo crear la tarjeta de anomalía:', errTarjeta);
            tarjetaFallo = true;
            detalleTarjeta = ` | No se pudo crear la tarjeta de anomalía: ${errTarjeta.message}. Regístrela manualmente.`;
          }
        }

        mostrarAviso(
          tarjetaFallo ? 'warning' : 'success',
          'Inspección Registrada',
          'La inspección del equipo ha sido registrada exitosamente.',
          `Estado MHE: ${estadoCalculado} | Estado Personal: ${estadoPersonalFinal}${detalleTarjeta}`,
          () => navigate('/mhe/tracking_mhe')
        );
      }

    } catch (error) {
      console.error(error);
      mostrarAviso('danger', 'Error al guardar', error.message);
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="mhe-evaluar-page">
      {loading && <Loading />}

      {/* AVISO FLOTANTE MODERNO (ESTILO TAILWIND CSS / BOOTSTRAP 5) */}
      {avisoFlotante.visible && (
        <div className="tw-modal-backdrop" onClick={cerrarAviso}>
          <div
            className={`tw-modal-card tw-modal-${avisoFlotante.tipo}`}
            onClick={(e) => e.stopPropagation()}
          >
            <div className="tw-modal-header">
              <div className={`tw-modal-icon-circle ${avisoFlotante.tipo}`}>
                {avisoFlotante.tipo === 'danger' && (
                  <svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
                    <circle cx="12" cy="12" r="10"></circle>
                    <line x1="15" y1="9" x2="9" y2="15"></line>
                    <line x1="9" y1="9" x2="15" y2="15"></line>
                  </svg>
                )}
                {avisoFlotante.tipo === 'warning' && (
                  <svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
                    <path d="M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z"></path>
                    <line x1="12" y1="9" x2="12" y2="13"></line>
                    <line x1="12" y1="17" x2="12.01" y2="17"></line>
                  </svg>
                )}
                {avisoFlotante.tipo === 'success' && (
                  <svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round">
                    <path d="M22 11.08V12a10 10 0 1 1-5.93-9.14"></path>
                    <polyline points="22 4 12 14.01 9 11.01"></polyline>
                  </svg>
                )}
              </div>

              <div className="tw-modal-text">
                <h3 className="tw-modal-title">{avisoFlotante.titulo}</h3>
                <p className="tw-modal-desc">{avisoFlotante.mensaje}</p>
                {avisoFlotante.detalleExtra && (
                  <div className="tw-modal-extra-box">
                    {avisoFlotante.detalleExtra}
                  </div>
                )}
              </div>
            </div>

            <div className="tw-modal-footer">
              <button
                type="button"
                className={`tw-modal-btn ${avisoFlotante.tipo}`}
                onClick={cerrarAviso}
              >
                Entendido
              </button>
            </div>
          </div>
        </div>
      )}

      {/* MODAL PANTALLA COMPLETA PARA VER LA FOTO DEL EQUIPO */}
      {fotoAmpliada && equipoSeleccionado?.foto_url && (
        <div
          className="foto-lightbox-backdrop"
          onClick={() => setFotoAmpliada(false)}
        >
          <div className="foto-lightbox-topbar" onClick={(e) => e.stopPropagation()}>
            <span className="foto-lightbox-title">
              {equipoSeleccionado?.serie || 'Vista previa del equipo'}
            </span>
            <button
              type="button"
              className="foto-lightbox-close"
              onClick={() => setFotoAmpliada(false)}
              title="Cerrar vista ampliada"
            >
              <svg xmlns="http://www.w3.org/2000/svg" width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
                <line x1="18" y1="6" x2="6" y2="18"></line>
                <line x1="6" y1="6" x2="18" y2="18"></line>
              </svg>
            </button>
          </div>

          <div className="foto-lightbox-body" onClick={(e) => e.stopPropagation()}>
            <img
              src={convertirDriveUrl(equipoSeleccionado.foto_url)}
              alt={equipoSeleccionado?.serie || "Equipo ampliado"}
            />
          </div>
        </div>
      )}

      <section className="card mb-4">
        <div className="card-head-modern">
          <div className="card-head-left">
            <h2>{esModoEdicion ? 'Editar Inspección MHE' : 'Inspección MHE'}</h2>
            <p>Operador: <strong>{currentUser?.nombre}</strong></p>
          </div>
          <div className="card-head-right">
            <div className="legend-item"><span className="legend-dot auto"></span><span>Área Automática</span></div>
          </div>
        </div>

        <form onSubmit={handleSubmit}>

          {/* LEYENDA AL INICIO */}
          <div className="leyenda-mhe-box">
            <div className="leyenda-mhe-title">Leyenda:</div>
            <div className="leyenda-mhe-grid">
              <div className="leyenda-mhe-item">
                <svg xmlns="http://www.w3.org/2000/svg" width="18" height="18" viewBox="0 0 24 24" fill="currentColor" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
                  <path d="M14 9V5a3 3 0 0 0-3-3l-4 9v11h11.28a2 2 0 0 0 2-1.7l1.38-9a2 2 0 0 0-2-2.3zM7 22H4a2 2 0 0 1-2-2v-7a2 2 0 0 1 2-2h3"></path>
                </svg>
                <span>Operativo</span>
              </div>

              <div className="leyenda-mhe-item">
                <svg xmlns="http://www.w3.org/2000/svg" width="18" height="18" viewBox="0 0 24 24" fill="currentColor" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
                  <path d="M10 15v4a3 3 0 0 0 3 3l4-9V2H5.72a2 2 0 0 0-2 1.7l-1.38 9a2 2 0 0 0 2 2.3zm7-13h2a2 2 0 0 1 2 2v7a2 2 0 0 1-2 2h-2"></path>
                </svg>
                <span>Inoperativo</span>
              </div>

              <div className="leyenda-mhe-item">
                <svg xmlns="http://www.w3.org/2000/svg" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
                  <path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"></path>
                  <circle cx="12" cy="12" r="3" fill="currentColor"></circle>
                </svg>
                <span>Observado</span>
              </div>

              <div className="leyenda-mhe-item">
                <svg xmlns="http://www.w3.org/2000/svg" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
                  <circle cx="12" cy="12" r="10"></circle>
                  <line x1="4.93" y1="4.93" x2="19.07" y2="19.07"></line>
                </svg>
                <span>No/Aplica</span>
              </div>
            </div>
          </div>
          
          {/* 1. DATOS DEL EQUIPO */}
          <div className="section-title">1. Datos del Equipo</div>
          <div className="split-layout datos-equipo-compact">
            <div className="split-panel panel-inputs">
              <div className="field">
                <label>Tipo de Equipo <span className="field-badge manual">OBLIGATORIO</span></label>
                <select value={formData.categoria_id} onChange={handleCategoriaChange} required>
                  <option value="">Seleccione tipo...</option>
                  {categorias.map(c => <option key={c.id} value={c.id}>{c.nombre}</option>)}
                </select>
              </div>
              <div className="field">
                <label>Serie / Código <span className="field-badge manual">OBLIGATORIO</span></label>
                <select value={formData.equipo_id} onChange={handleEquipoChange} required disabled={!formData.categoria_id}>
                  <option value="">Seleccione equipo...</option>
                  {equipos.map(eq => <option key={eq.id} value={eq.id}>{eq.serie}</option>)}
                </select>
              </div>
            </div>

            <div className="split-panel panel-foto">
              {equipoSeleccionado?.foto_url ? (
                <div
                  className="foto-preview-clickable"
                  onClick={() => setFotoAmpliada(true)}
                  title="Tocar para ver en pantalla completa"
                >
                  <img
                    src={convertirDriveUrl(equipoSeleccionado.foto_url)}
                    alt="Equipo"
                  />
                  <button
                    type="button"
                    className="btn-lupa-overlay"
                    onClick={(e) => {
                      e.stopPropagation();
                      setFotoAmpliada(true);
                    }}
                    title="Ampliar imagen"
                  >
                    <svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round">
                      <circle cx="11" cy="11" r="8"></circle>
                      <line x1="21" y1="21" x2="16.65" y2="16.65"></line>
                      <line x1="11" y1="8" x2="11" y2="14"></line>
                      <line x1="8" y1="11" x2="14" y2="11"></line>
                    </svg>
                    <span>Ampliar</span>
                  </button>
                </div>
              ) : formData.equipo_id ? (
                <div className="foto-preview-placeholder">
                  <img
                    src="/public/img/piv_no_foto.png" // Ajusta la ruta según si está en public o assets (ej: import noFoto from './assets/nofoto.png')
                    alt="Sin foto"
                    style={{ width: '100%', height: '100%', objectFit: 'cover', opacity: 0.7 }}
                  />
                 
                </div>
              ) : (
                <span style={{ fontSize: '13px', color: '#64748b', fontWeight: '600', textAlign: 'center' }}>
                  Seleccione un equipo
                </span>
              )}
            </div>

          </div>

          {/* BANNER DE BLOQUEO ARRIBA (JUSTO DEBAJO DE DATOS DEL EQUIPO) */}
          {!esModoEdicion && equipoInoperativoBloqueado && (
            <div className="alerta-equipo-inoperativo">
              <div className="alerta-inop-icon">
                <svg xmlns="http://www.w3.org/2000/svg" width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.3" strokeLinecap="round" strokeLinejoin="round">
                  <circle cx="12" cy="12" r="10"></circle>
                  <line x1="4.93" y1="4.93" x2="19.07" y2="19.07"></line>
                </svg>
              </div>
              <div className="alerta-inop-content">
                <div className="alerta-inop-header">
                  <strong>EQUIPO INOPERATIVO — NO SE PUEDE INSPECCIONAR</strong>
                  <span className="alerta-inop-pill">BLOQUEADO</span>
                </div>
                <p>
                  El equipo <b>{equipoSeleccionado?.serie}</b> quedó registrado como <b>INOPERATIVO</b> en su último Check List
                  {checklistAnterior?.observaciones_generales ? ` ("${checklistAnterior.observaciones_generales}")` : ''}.
                  Para registrar una nueva evaluación, el personal de <b>QHSE</b> debe habilitarlo primero desde la tabla de <b>Tracking MHE</b>.
                </p>
              </div>
            </div>
          )}

          {preguntas.length > 0 && (
            <>
              {/* 2 Y 3. BATERÍA Y CONTADOR */}
              {(pregBateria.length > 0 || pregContador.length > 0) && (
                <div className="form-grid cols-2" style={{marginTop: '24px'}}>
                  
                  {pregBateria.length > 0 && (
                    <div>
                      <div className="section-title" style={{marginTop: 0}}>2. Carga de Batería</div>
                      {pregBateria.map(p => {
                        const valorTxt = respuestas[p.id]?.respuesta_texto || "";
                        const numero = parseInt(valorTxt, 10);
                        const esBateriaBaja = valorTxt !== '' && !isNaN(numero) && numero < 30;
                        let colorClase = 'bat-default';
                        let anchoBarra = 0;

                        if (valorTxt !== '' && !isNaN(numero)) {
                          colorClase = numero < 30 ? 'bat-rojo' : 'bat-verde';
                          const porcentajeReal = Math.min(Math.max(numero, 0), 100); 
                          anchoBarra = (15 * porcentajeReal) / 100;
                        }

                        return (
                          <div className="field" key={p.id}>
                            <label>{p.descripcion} <span className="field-hint">(Rango permitido: 30% - 100%)</span></label>
                            <div className="input-icon-wrapper">
                              <input 
                                type="number" 
                                placeholder="Ej: 80" 
                                min="0" 
                                max="100"
                                value={valorTxt} 
                                onKeyDown={handleBateriaKeyDown}
                                onChange={(e) => handleBateriaChange(p.id, e.target.value)} 
                                onBlur={() => handleBateriaBlur(valorTxt)}
                                className={esBateriaBaja ? 'input-error-border' : ''}
                                required 
                              />
                              <span className={`icon-suffix ${colorClase}`}>
                                <svg xmlns="http://www.w3.org/2000/svg" width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                                  <rect x="2" y="7" width="16" height="10" rx="2" ry="2"></rect>
                                  <line x1="22" y1="11" x2="22" y2="13"></line>
                                  {valorTxt !== '' && !isNaN(numero) && (
                                    <rect x="4" y="9" width={anchoBarra} height="6" fill="currentColor" stroke="none"></rect>
                                  )}
                                </svg>
                              </span>
                            </div>
                            {esBateriaBaja && (
                              <div className="field-error-msg">
                                ⚠️ <strong>Cambiar batería:</strong> La carga es menor a 30%. No se puede usar el equipo ni guardar la inspección.
                              </div>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  )}

                  {pregContador.length > 0 && (
                    <div>
                      <div className="section-title" style={{marginTop: 0}}>3. Contador / Horómetro</div>
                      {pregContador.map(p => {
                        const valorHoro = respuestas[p.id]?.respuesta_texto || "";
                        
                        const horoInvalido =
                          !esModoEdicion &&
                          valorHoro !== "" &&
                          horometroAnterior !== null &&
                          !isNaN(parseFloat(valorHoro)) &&
                          !isNaN(parseFloat(horometroAnterior)) &&
                          parseFloat(valorHoro) <= parseFloat(horometroAnterior);
                        const topeHoro = esModoEdicion ? HOROMETRO_MAXIMO : topeHorometro(horometroAnterior);
                        const horoAlto = valorHoro !== "" && !isNaN(parseFloat(valorHoro)) && parseFloat(valorHoro) > topeHoro;

                        return (
                          <div className="field" key={p.id}>
                            <label>
                              {p.descripcion}
                              {horometroAnterior !== null && (
                                <span className="horometro-prev-badge">
                                  Anterior: {horometroAnterior}
                                </span>
                              )}
                            </label>
                            <input
                              type="number"
                              step="any"
                              placeholder={horometroAnterior !== null && !esModoEdicion ? `Entre ${horometroAnterior} y ${topeHoro}` : "Ej: 12500"}
                              max={topeHoro}
                              value={valorHoro}
                              onChange={(e) => handleTextoExtra(p.id, e.target.value)}
                              className={horoInvalido || horoAlto ? 'input-error-border' : ''}
                              required
                            />
                            {horoInvalido && (
                              <div className="field-error-msg">
                                ⚠️ El horómetro ({valorHoro}) es menor o igual al anterior ({horometroAnterior}). Debe colocar un valor <strong>mayor a {horometroAnterior}</strong>.
                              </div>
                            )}
                            {horoAlto && (
                              <div className="field-error-msg">
                                ⚠️ El horómetro ({valorHoro}) es demasiado alto. No puede superar <strong>{topeHoro}</strong>
                                {topeHoro === HOROMETRO_MAXIMO ? ' (máximo 5 dígitos)' : ` (anterior ${horometroAnterior} + ${SALTO_MAX_HOROMETRO})`}.
                              </div>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>
              )}

              {/* 4. INSPECCIÓN VISUAL */}
              {pregVisual.length > 0 && (
                <>
                  <div className="section-title">4. Inspección Visual</div>
                  <div className="form-grid cols-2" style={{marginBottom: '24px'}}>
                    {pregVisual.map(p => (
                      <div className="checklist-card-2col" key={p.id}>
                        <div className="checklist-question-2col">{p.descripcion}</div>
                        <div className="checklist-options-2col">
                          <button type="button" className={`icon-btn ${respuestas[p.id]?.valor_estado === 'OPERATIVO' ? 'selected OPERATIVO' : ''}`} onClick={() => handleRespuesta(p.id, 'OPERATIVO')} title="Operativo">
                            <svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round"><path d="M14 9V5a3 3 0 0 0-3-3l-4 9v11h11.28a2 2 0 0 0 2-1.7l1.38-9a2 2 0 0 0-2-2.3zM7 22H4a2 2 0 0 1-2-2v-7a2 2 0 0 1 2-2h3"></path></svg>
                          </button>
                          <button type="button" className={`icon-btn ${respuestas[p.id]?.valor_estado === 'INOPERATIVO' ? 'selected INOPERATIVO' : ''}`} onClick={() => handleRespuesta(p.id, 'INOPERATIVO')} title="Inoperativo">
                            <svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round"><path d="M10 15v4a3 3 0 0 0 3 3l4-9V2H5.72a2 2 0 0 0-2 1.7l-1.38 9a2 2 0 0 0 2 2.3zm7-13h2a2 2 0 0 1 2 2v7a2 2 0 0 1-2 2h-2"></path></svg>
                          </button>
                          <button type="button" className={`icon-btn ${respuestas[p.id]?.valor_estado === 'OBSERVADO' ? 'selected OBSERVADO' : ''}`} onClick={() => handleRespuesta(p.id, 'OBSERVADO')} title="Observado">
                            <svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round"><path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"></path><circle cx="12" cy="12" r="3"></circle></svg>
                          </button>
                          <button type="button" className={`icon-btn ${respuestas[p.id]?.valor_estado === 'NO_APLICA' ? 'selected NO_APLICA' : ''}`} onClick={() => handleRespuesta(p.id, 'NO_APLICA')} title="No Aplica">
                            <svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round"><circle cx="12" cy="12" r="10"></circle><line x1="4.93" y1="4.93" x2="19.07" y2="19.07"></line></svg>
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                </>
              )}

              {/* 5. INSPECCIÓN DE FUNCIONES */}
              {pregFunciones.length > 0 && (
                <>
                  <div className="section-title">5. Inspección de Funciones</div>
                  <div className="form-grid cols-2" style={{marginBottom: '24px'}}>
                    {pregFunciones.map(p => (
                      <div className="checklist-card-2col" key={p.id}>
                        <div className="checklist-question-2col">{p.descripcion}</div>
                        <div className="checklist-options-2col">
                          <button type="button" className={`icon-btn ${respuestas[p.id]?.valor_estado === 'OPERATIVO' ? 'selected OPERATIVO' : ''}`} onClick={() => handleRespuesta(p.id, 'OPERATIVO')} title="Operativo">
                            <svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round"><path d="M14 9V5a3 3 0 0 0-3-3l-4 9v11h11.28a2 2 0 0 0 2-1.7l1.38-9a2 2 0 0 0-2-2.3zM7 22H4a2 2 0 0 1-2-2v-7a2 2 0 0 1 2-2h3"></path></svg>
                          </button>
                          <button type="button" className={`icon-btn ${respuestas[p.id]?.valor_estado === 'INOPERATIVO' ? 'selected INOPERATIVO' : ''}`} onClick={() => handleRespuesta(p.id, 'INOPERATIVO')} title="Inoperativo">
                            <svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round"><path d="M10 15v4a3 3 0 0 0 3 3l4-9V2H5.72a2 2 0 0 0-2 1.7l-1.38 9a2 2 0 0 0 2 2.3zm7-13h2a2 2 0 0 1 2 2v7a2 2 0 0 1-2 2h-2"></path></svg>
                          </button>
                          <button type="button" className={`icon-btn ${respuestas[p.id]?.valor_estado === 'OBSERVADO' ? 'selected OBSERVADO' : ''}`} onClick={() => handleRespuesta(p.id, 'OBSERVADO')} title="Observado">
                            <svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round"><path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"></path><circle cx="12" cy="12" r="3"></circle></svg>
                          </button>
                          <button type="button" className={`icon-btn ${respuestas[p.id]?.valor_estado === 'NO_APLICA' ? 'selected NO_APLICA' : ''}`} onClick={() => handleRespuesta(p.id, 'NO_APLICA')} title="No Aplica">
                            <svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round"><circle cx="12" cy="12" r="10"></circle><line x1="4.93" y1="4.93" x2="19.07" y2="19.07"></line></svg>
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                </>
              )}

              {/* 6. RESUMEN DE LA EVALUACIÓN */}
              {pregResumen.length > 0 && (
                <>
                  <div className="section-title-row">
                    <div className="section-title" style={{marginBottom: 0}}>6. Resumen de la evaluación del equipo</div>
                    <div className="status-pill-wrapper">
                      <span className="status-pill-label">Estado MHE:</span>
                      <span className={`hist-badge ${estadoMheActual}`}>{estadoMheActual}</span>
                    </div>
                  </div>

                  <div className="form-grid cols-2" style={{marginBottom: '24px', marginTop: '12px'}}>
                    {pregResumen.map(p => {
                      const esObservacion = esPreguntaObservacion(p);
                      const esVB = esPreguntaVB(p);
                      const textoObsActual = respuestas[p.id]?.respuesta_texto || "";
                      const faltaObsObligatoria =
                        esObservacion &&
                        hayInoperativoOObservado &&
                        (!textoObsActual.trim() || textoObsActual.trim().toUpperCase() === "OPERATIVO");

                      return (
                        <div className="checklist-card-2col" key={p.id} style={esObservacion ? {flexDirection: 'column', alignItems: 'stretch', gap: '10px'} : {}}>
                          {esObservacion ? (
                            <>
                              <div className="checklist-question-2col" style={{padding: 0, display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '8px'}}>
                                <span>{p.descripcion}</span>
                                {hayInoperativoOObservado ? (
                                  <span className="field-badge manual">OBLIGATORIO</span>
                                ) : (
                                  <span className="field-badge optional-ok">OPCIONAL (OPERATIVO)</span>
                                )}
                              </div>
                              <input 
                                type="text" 
                                placeholder={
                                  hayInoperativoOObservado
                                    ? "Obligatorio: Describa el motivo de Inoperativo u Observado..."
                                    : "OPERATIVO"
                                }
                                value={textoObsActual} 
                                onChange={(e) => handleTextoExtra(p.id, e.target.value)} 
                                className={faltaObsObligatoria ? 'input-error-border' : ''}
                                style={{padding: '8px 12px', borderRadius: '6px', border: '1px solid #cbd5e1', width: '100%', fontSize: '13px', background: '#f8fafc'}}
                              />
                              {faltaObsObligatoria && (
                                <div className="field-error-msg">
                                  ⚠️ Debe describir las observaciones porque marcó ítems con 👎 o 👁️.
                                </div>
                              )}
                            </>
                          ) : (
                            <>
                              <div className="checklist-question-2col">{p.descripcion}</div>
                              <div className="checklist-options-2col">
                                <button type="button" className={`icon-btn ${respuestas[p.id]?.valor_estado === 'OPERATIVO' ? 'selected OPERATIVO' : ''}`} onClick={() => handleRespuesta(p.id, 'OPERATIVO')} title="Operativo">
                                  <svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round"><path d="M14 9V5a3 3 0 0 0-3-3l-4 9v11h11.28a2 2 0 0 0 2-1.7l1.38-9a2 2 0 0 0-2-2.3zM7 22H4a2 2 0 0 1-2-2v-7a2 2 0 0 1 2-2h3"></path></svg>
                                </button>
                                <button type="button" className={`icon-btn ${respuestas[p.id]?.valor_estado === 'INOPERATIVO' ? 'selected INOPERATIVO' : ''}`} onClick={() => handleRespuesta(p.id, 'INOPERATIVO')} title="Inoperativo">
                                  <svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round"><path d="M10 15v4a3 3 0 0 0 3 3l4-9V2H5.72a2 2 0 0 0-2 1.7l-1.38 9a2 2 0 0 0 2 2.3zm7-13h2a2 2 0 0 1 2 2v7a2 2 0 0 1-2 2h-2"></path></svg>
                                </button>
                                {!esVB && (
                                  <button type="button" className={`icon-btn ${respuestas[p.id]?.valor_estado === 'OBSERVADO' ? 'selected OBSERVADO' : ''}`} onClick={() => handleRespuesta(p.id, 'OBSERVADO')} title="Observado">
                                    <svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round"><path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"></path><circle cx="12" cy="12" r="3"></circle></svg>
                                  </button>
                                )}
                              </div>
                            </>
                          )}
                        </div>
                      );
                    })}
                  </div>

                  {/* FOTO DE LA INOPERATIVIDAD (crea la tarjeta de anomalía automática) */}
                  {!esModoEdicion && estadoMheActual === 'INOPERATIVO' && (
                    <div className={`foto-inop-card ${fotoInoperatividad ? 'ok' : 'pendiente'}`}>
                      <div className="foto-inop-head">
                        <span className="foto-inop-icon" aria-hidden="true">📷</span>
                        <div>
                          <strong>Tome foto de la inoperatividad</strong>
                          <p>
                            El Estado MHE es <b>INOPERATIVO</b>. Al guardar se creará automáticamente una
                            Tarjeta de Anomalía (ZONA QHSE · Fuente CHECKLIST) con esta foto y las observaciones.
                          </p>
                        </div>
                        <span className={`field-badge ${fotoInoperatividad ? 'optional-ok' : 'manual'}`}>
                          {fotoInoperatividad ? 'FOTO LISTA' : 'OBLIGATORIO'}
                        </span>
                      </div>

                      {fotoInoperatividad ? (
                        <div className="foto-inop-preview">
                          <img src={fotoInoperatividad} alt="Foto de la inoperatividad" />
                          <div className="foto-inop-actions">
                            <label className="secondary-btn foto-inop-btn">
                              Tomar otra
                              <input type="file" accept="image/*" capture="environment" hidden onChange={handleFotoInoperatividad} />
                            </label>
                            <button type="button" className="secondary-btn foto-inop-btn" onClick={() => setFotoInoperatividad('')}>
                              Quitar
                            </button>
                          </div>
                        </div>
                      ) : (
                        <label className="primary-btn foto-inop-btn">
                          📷 Tomar foto
                          <input type="file" accept="image/*" capture="environment" hidden onChange={handleFotoInoperatividad} />
                        </label>
                      )}
                    </div>
                  )}
                </>
              )}

              {/* 7. ESTADO DE SALUD */}
              {pregSalud.length > 0 && (
                <>
                  <div className="section-title-row">
                    <div className="section-title" style={{marginBottom: 0}}>7. Estado de Salud</div>
                    <div className="status-pill-wrapper">
                      <span className="status-pill-label">Condición:</span>
                      <span className={`salud-badge ${estadoPersonalActual.replace(/\s+/g, '_')}`}>
                        {estadoPersonalActual}
                      </span>
                    </div>
                  </div>

                  <div className="form-grid cols-2" style={{marginBottom: '24px', marginTop: '12px'}}>
                    {pregSalud.map(p => {
                      const esDetalleMed = esPreguntaMedicamentosDetalle(p);
                      const esTratamiento = esPreguntaTratamiento(p);

                      if (esDetalleMed) {
                        if (respuestaTratamiento !== "SI") {
                          return null;
                        }
                        const valorMed = respuestas[p.id]?.respuesta_texto || "";
                        return (
                          <div
                            className="checklist-card-2col salud-med-card"
                            key={p.id}
                            style={{flexDirection: 'column', alignItems: 'stretch', gap: '8px'}}
                          >
                            <div className="checklist-question-2col" style={{padding: 0, display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '8px'}}>
                              <span>{p.descripcion}</span>
                              <span className="field-badge manual">OBLIGATORIO</span>
                            </div>
                            <input
                              type="text"
                              placeholder="Indique qué medicamentos y por cuánto tiempo..."
                              value={valorMed}
                              onChange={(e) => handleTextoExtra(p.id, e.target.value)}
                              className={!valorMed.trim() ? 'input-error-border' : ''}
                              style={{padding: '8px 12px', borderRadius: '6px', border: '1px solid #cbd5e1', width: '100%', fontSize: '13px', background: '#f8fafc'}}
                              required
                            />
                          </div>
                        );
                      }

                      const respSiNo = obtenerRespuestaSiNoSalud(p);

                      const claseBotonSi =
                        respSiNo === "SI"
                          ? `selected ${esTratamiento ? 'INOPERATIVO' : 'OPERATIVO'}`
                          : '';
                      const claseBotonNo =
                        respSiNo === "NO"
                          ? `selected ${esTratamiento ? 'OPERATIVO' : 'INOPERATIVO'}`
                          : '';

                      return (
                        <div className="checklist-card-2col" key={p.id} style={{flexDirection: 'column', alignItems: 'stretch', justifyContent: 'center'}}>
                          <div className="salud-row">
                            <div className="checklist-question-2col">{p.descripcion}</div>
                            <div className="checklist-options-2col">
                              <button
                                type="button"
                                className={`icon-btn ${claseBotonSi}`}
                                onClick={() => handleRespuestaSalud(p, 'SI')}
                                style={{width: 'auto', padding: '0 12px', fontSize: '12px', fontWeight: 'bold'}}
                              >
                                SÍ
                              </button>
                              <button
                                type="button"
                                className={`icon-btn ${claseBotonNo}`}
                                onClick={() => handleRespuestaSalud(p, 'NO')}
                                style={{width: 'auto', padding: '0 12px', fontSize: '12px', fontWeight: 'bold'}}
                              >
                                NO
                              </button>
                            </div>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </>
              )}

              {/* 8. DATOS DEL CHECKLIST ANTERIOR */}
              <div className="section-title">8. Datos del Check List Anterior</div>
              
              {checklistAnterior ? (
                <div className="historial-compact-card">
                  <div className="historial-grid">
                    <div className="hist-item">
                      <span className="hist-label">Estado:</span>
                      <span className={`hist-badge ${checklistAnterior.estado_mhe}`}>
                        {checklistAnterior.estado_mhe === 'OPERATIVO' ? '👍' : checklistAnterior.estado_mhe === 'OBSERVADO' ? '👁️' : '👎'} 
                        {checklistAnterior.estado_mhe}
                      </span>
                    </div>
                    <div className="hist-item">
                      <span className="hist-label">Registrado el:</span>
                      <span className="hist-value">
                        {checklistAnterior.fecha_hora ? new Date(checklistAnterior.fecha_hora).toLocaleString('es-PE', { dateStyle: 'short', timeStyle: 'short' }) : '-'}
                      </span>
                    </div>
                    <div className="hist-item">
                      <span className="hist-label">Operador:</span>
                      <span className="hist-value">{checklistAnterior.registrado_por_nombre || '-'}</span>
                    </div>
                  </div>
                  
                  <div className="hist-item hist-obs">
                    <span className="hist-label">Observación:</span>
                    <span className="hist-value" style={{fontWeight: '500'}}>
                      {checklistAnterior.observaciones_generales || 'Ninguna observación registrada.'}
                    </span>
                  </div>
                </div>
              ) : (
                <div className="historial-compact-card empty">
                  No hay inspecciones previas para este equipo.
                </div>
              )}

              {/* DECLARAR */}
              <label 
                htmlFor="vb_operador" 
                className={`declaracion-card ${formData.vb_operador ? 'is-checked' : ''}`}
              >
                <input 
                  type="checkbox" 
                  id="vb_operador" 
                  checked={formData.vb_operador} 
                  onChange={(e) => setFormData({...formData, vb_operador: e.target.checked})} 
                />
                
                <div className="custom-chk">
                  <svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round">
                    <polyline points="20 6 9 17 4 12"></polyline>
                  </svg>
                </div>

                <div className="declaracion-texto">
                  <span className="declaracion-tag">Conformidad del Operador</span>
                  <p>Declaro que el equipo se encuentra en las condiciones indicadas en este checklist.</p>
                </div>
              </label>

              <div className="submit-row">
                <button type="button" className="secondary-btn" onClick={() => navigate('/mhe/tracking_mhe')}>Cancelar</button>
                <button 
                  type="submit" 
                  className="primary-btn" 
                  disabled={loading || (!esModoEdicion && equipoInoperativoBloqueado)}
                >
                  {esModoEdicion ? 'Actualizar Inspección' : 'Guardar Inspección'}
                </button>
              </div>

            </>
          )}

        </form>
      </section>
    </div>
  );
}

// Envoltorio: los estilos de este módulo solo aplican dentro de este div
export default function MheEvaluar(props) {
  return (
    <div className="hco-scope hco-mhe-evaluar hco-registra-usuario">
      <MheEvaluarContenido {...props} />
    </div>
  );
}
