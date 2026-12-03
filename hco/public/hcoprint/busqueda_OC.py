# -*- coding: utf-8 -*-
r"""
==============================================================================
 BUSCADOR & IMPRESOR DE PDFs  —  CMA CGM (herramienta interna)
==============================================================================
 Carpeta de trabajo :  %USERPROFILE%\Downloads\archivos   (incluye subcarpetas)
 Visor/Impresión    :  %LOCALAPPDATA%\SumatraPDF\SumatraPDF.exe

 REGLAS DE IMPRESIÓN (por defecto; configurables desde la web HCO):
   1 página   ->  normal (una cara)
   2 páginas  ->  dúplex (ambas caras)
   3 páginas  ->  págs. 1-2 dúplex  +  pág. 3 normal
   4 o más    ->  2 páginas por cara y ambas caras (4 págs. por hoja física)
   Modos disponibles por tramo: simplex, duplex, mixto, nup, nup_simplex.
   Llegan como hcoprint://abrir/?r=simplex,duplex,mixto,nup y se guardan en
   %APPDATA%\buscador_pdf_impresion\config.json

 POKA-YOKES incluidos:
   * La primera vez instala automáticamente las librerías (Flask, pypdf).
   * Crea la carpeta %USERPROFILE%\Downloads\archivos si no existe.
   * Busca SumatraPDF en varias rutas y avisa claramente si no lo encuentra.
   * Búsqueda tolerante: ignora mayúsculas/minúsculas, espacios, guiones y
     ".pdf"; acepta coincidencia parcial del nombre.
   * Detecta PDFs corruptos o cifrados y los reporta sin detener la búsqueda.
   * El plan de impresión se muestra y se debe CONFIRMAR antes de imprimir.
   * El servidor recalcula las páginas en el momento de imprimir (no confía
     en lo que envía el navegador).
   * Solo se pueden imprimir/abrir archivos DENTRO de la carpeta permitida.
   * Los archivos ya impresos quedan marcados para evitar dobles impresiones.
   * Los temporales 2-por-cara se borran automáticamente tras imprimir.
   * SIN VENTANA NEGRA: si se ejecuta con consola (cmd), se relanza solo con
     pythonw.exe y cierra la consola. Los mensajes se guardan en
     %TEMP%\buscador_pdf_impresion.log (útil si algo falla).
   * UNA SOLA COPIA: si el buscador ya está abierto (puertos 5050-5059),
     no se levanta otro servidor; solo se abre el navegador en el existente.
     (Útil cuando se lanza varias veces desde el botón de la web HCO).

 USO:
   Doble clic en buscador_pdf_impresion.py
   (o bien:  python buscador_pdf_impresion.py)
   (o desde la web HCO: botón «Abrir Buscador PDF» -> protocolo hcoprint://)
   -> Abre automáticamente:  http://127.0.0.1:5050
   -> No aparece ninguna ventana de consola.

 VARIABLES DE ENTORNO OPCIONALES (solo si necesitas personalizar):
   BUSCADOR_BASE_DIR        = otra carpeta base de búsqueda (tiene prioridad)
   BUSCADOR_SUMATRA         = ruta completa a SumatraPDF.exe
   BUSCADOR_KEEP_CONSOLE=1  = conserva la consola visible (para depurar)

 COMPARTIR CON OTRAS PERSONAS (opcional):
   a) SOLO UN ARCHIVO (recomendado): este .py genera en su carpeta el
      archivo "instalador_buscador.bat" con la aplicacion ENTERA
      embebida dentro (base64). Envia SOLO ese .bat: instala la ultima
      version de Python y SumatraPDF si faltan, luego las librerias,
      extrae el .py embebido y ejecuta la aplicacion.
   b) Con .py solo : la otra persona necesita Python 3.8+ instalado.
                (la primera ejecución instala las librerías sola)
   c) Con .exe : en tu PC ejecuta una sola vez:
                pip install pyinstaller
                pyinstaller --onefile --noconsole --name BuscadorPDF buscador_pdf_impresion.py
                -> genera dist\BuscadorPDF.exe : funciona en PCs SIN Python.
==============================================================================
"""

import base64
import importlib
import os
import shutil
import subprocess
import sys
import threading
import time
import webbrowser
from pathlib import Path

__version__ = "1.6.0"

# ---------------------------------------------------------------------------
# 1) AUTO-INSTALACIÓN DE LIBRERÍAS (solo la primera vez)
# ---------------------------------------------------------------------------
REQUIRED = {"flask": "Flask", "pypdf": "pypdf"}


def _alert(message) -> None:
    """Aviso emergente de Windows (necesario cuando no hay consola visible)."""
    if os.name == "nt":
        try:
            import ctypes
            ctypes.windll.user32.MessageBoxW(0, message[:900],
                                             "Buscador & Impresor de PDFs", 0x10)
        except Exception:
            pass


def _ensure_dependencies() -> None:
    missing = []
    for module, package in REQUIRED.items():
        try:
            importlib.import_module(module)
        except ImportError:
            missing.append(package)
    if not missing:
        return
    if getattr(sys, "frozen", False):  # ejecutable .exe: no se puede instalar
        _alert("Faltan librerías dentro del ejecutable:\n" + ", ".join(missing))
        sys.exit(1)
    print("=" * 70)
    print(" PRIMERA EJECUCIÓN — instalando librerías necesarias...")
    print("   ->", ", ".join(missing))
    print("=" * 70)
    for package in missing:
        try:
            subprocess.check_call([sys.executable, "-m", "pip", "install", package])
        except subprocess.CalledProcessError:
            msg = ("No se pudo instalar: " + package +
                   "\n\nInstálalo manualmente y vuelve a ejecutar:\n" +
                   "    pip install " + package)
            print("\n[ERROR]", msg)
            _alert(msg)
            sys.exit(1)
    print(" Librerías instaladas correctamente. Continuando...\n")


_ensure_dependencies()

# Imports después de la auto-instalación
from flask import Flask, jsonify, render_template_string, request  # noqa: E402
from pypdf import PdfReader, PdfWriter, Transformation              # noqa: E402

# ---------------------------------------------------------------------------
# 2) CONFIGURACIÓN DE RUTAS
# ---------------------------------------------------------------------------
_USERPROFILE = os.environ.get("USERPROFILE") or str(Path.home())
_LOCALAPPDATA = os.environ.get("LOCALAPPDATA") or str(Path.home() / "AppData" / "Local")

# Carpeta base de búsqueda: %USERPROFILE%\Downloads\archivos
# Se puede cambiar desde la propia interfaz web y la elección queda guardada
# para la próxima ejecución (archivo de configuración en %APPDATA%).
_DEFAULT_BASE = Path(_USERPROFILE) / "Downloads" / "archivos"
_CURRENT_BASE = None  # carpeta activa (se carga la primera vez que se use)


def _default_base_dir() -> Path:
    return _DEFAULT_BASE


def _config_path() -> Path:
    """Archivo donde se guarda la carpeta elegida desde la web."""
    appdata = os.environ.get("APPDATA") or str(Path.home() / "AppData" / "Roaming")
    return Path(appdata) / "buscador_pdf_impresion" / "config.json"


def _load_config() -> dict:
    """Lee config.json (carpeta base + reglas de impresión)."""
    try:
        import json
        cp = _config_path()
        if cp.is_file():
            data = json.loads(cp.read_text(encoding="utf-8-sig"))  # tolera BOM (Notepad/PowerShell)
            return data if isinstance(data, dict) else {}
    except Exception:
        pass
    return {}


def _save_config(**changes) -> None:
    """Actualiza solo las claves indicadas de config.json (no borra las demás)."""
    try:
        import json
        data = _load_config()
        data.update(changes)
        _config_path().parent.mkdir(parents=True, exist_ok=True)
        _config_path().write_text(json.dumps(data, indent=2, ensure_ascii=False),
                                  encoding="utf-8")
    except Exception:
        pass  # si no se puede guardar, al menos aplica para esta sesión


def get_base_dir() -> Path:
    """Carpeta de búsqueda activa.
    Prioridad: variable de entorno > carpeta guardada desde la web >
    %USERPROFILE%\\Downloads\\archivos."""
    global _CURRENT_BASE
    if _CURRENT_BASE is not None:
        return _CURRENT_BASE
    _CURRENT_BASE = _default_base_dir()
    if os.environ.get("BUSCADOR_BASE_DIR"):
        _CURRENT_BASE = Path(os.environ["BUSCADOR_BASE_DIR"])
    else:
        saved = _load_config().get("base_dir")
        if saved:
            _CURRENT_BASE = Path(saved)
    return _CURRENT_BASE


def clean_path_input(raw) -> str:
    """Limpia una ruta pegada por el usuario.

    Poka-yoke: al copiar una ruta desde Propiedades > Seguridad o desde algunos
    programas, Windows añade caracteres INVISIBLES (p. ej. U+202A) que hacen
    que la ruta sea inválida aunque se vea bien. También quita comillas,
    espacios duros y espacios/puntos sobrantes al final."""
    import unicodedata
    text = str(raw or "").replace("\u00a0", " ")
    text = "".join(ch for ch in text if unicodedata.category(ch) not in ("Cf", "Cc"))
    text = text.strip().strip('"').strip("'").strip()
    if len(text) > 3:                       # "C:\" se deja tal cual
        text = text.rstrip(" .\\/")
    return os.path.expandvars(text)


def set_base_dir(new_dir) -> Path:
    """Cambia la carpeta de búsqueda y la guarda para la próxima ejecución."""
    global _CURRENT_BASE
    p = Path(clean_path_input(new_dir))
    _CURRENT_BASE = p
    _save_config(base_dir=str(p))
    return p


# ---------------------------------------------------------------------------
# 2.1) REGLAS DE IMPRESIÓN CONFIGURABLES
#      Se eligen por tramo de páginas: 1, 2, 3 y 4-o-más.
#      Se pueden cambiar desde la web HCO (viajan en hcoprint://abrir/?r=...)
#      y quedan guardadas en config.json de este usuario de Windows.
# ---------------------------------------------------------------------------
PRINT_MODES = {
    "simplex": "Normal · una cara",
    "duplex": "Dúplex · ambas caras",
    "mixto": "Dúplex + última hoja normal",
    "nup": "2 páginas por cara · dúplex (4 pág/hoja)",
    "nup_simplex": "2 páginas por cara · una cara",
}
RULE_BUCKETS = ("1", "2", "3", "4")          # "4" = 4 páginas o más
DEFAULT_RULES = {"1": "simplex", "2": "duplex", "3": "mixto", "4": "nup"}
_CURRENT_RULES = None


def _clean_rules(raw):
    """Valida reglas recibidas (dict o lista de 4). Devuelve dict o None."""
    if isinstance(raw, str):
        raw = [x.strip() for x in raw.split(",")]
    if isinstance(raw, (list, tuple)):
        if len(raw) != len(RULE_BUCKETS):
            return None
        raw = dict(zip(RULE_BUCKETS, raw))
    if not isinstance(raw, dict):
        return None
    rules = {}
    for b in RULE_BUCKETS:
        mode = str(raw.get(b, "")).strip().lower()
        if mode not in PRINT_MODES:
            return None
        rules[b] = mode
    return rules


def get_rules() -> dict:
    """Reglas activas: las guardadas en config.json o las de fábrica."""
    global _CURRENT_RULES
    if _CURRENT_RULES is None:
        _CURRENT_RULES = _clean_rules(_load_config().get("rules")) or dict(DEFAULT_RULES)
    return _CURRENT_RULES


def set_rules(raw):
    """Aplica y guarda nuevas reglas. Devuelve el dict aplicado o None si es inválido."""
    global _CURRENT_RULES
    rules = _clean_rules(raw)
    if rules is None:
        return None
    _CURRENT_RULES = rules
    _save_config(rules=rules)
    return rules

# Ruta esperada de SumatraPDF (se buscan alternativas automáticamente)
_SUMATRA_EXPECTED = Path(_LOCALAPPDATA) / "SumatraPDF" / "SumatraPDF.exe"

# Ventana oculta para subprocesos en Windows (evita parpadeo de consolas)
_NO_WINDOW = 0x08000000 if os.name == "nt" else 0  # subprocess.CREATE_NO_WINDOW

# Tamaño de hoja A4 apaisada en puntos PDF (para el modo 2 páginas por cara)
A4_LAND_W, A4_LAND_H = 841.89, 595.28

MAX_LISTA_COMPLETA = 1000   # límite de seguridad del modo "Todos los PDF"
MAX_COPIAS = 20             # límite de copias por PDF en una impresión
MAX_ARCHIVOS_POR_LOTE = 200 # límite de seguridad por impresión


def find_sumatra():
    """Localiza SumatraPDF.exe en las rutas habituales."""
    candidates = []
    override = os.environ.get("BUSCADOR_SUMATRA")
    if override:
        candidates.append(Path(override))
    candidates.append(_SUMATRA_EXPECTED)
    for env in ("ProgramFiles", "ProgramFiles(x86)", "ProgramW6432"):
        base = os.environ.get(env)
        if base:
            candidates.append(Path(base) / "SumatraPDF" / "SumatraPDF.exe")
    which = shutil.which("SumatraPDF.exe") or shutil.which("SumatraPDF")
    if which:
        candidates.append(Path(which))
    for c in candidates:
        try:
            if c.is_file():
                return c
        except OSError:
            continue
    return None


SUMATRA = find_sumatra()

# Caché de impresoras. Solo se guarda cuando la consulta salió bien, para que
# un fallo (p. ej. impresora de red caída) se pueda reintentar con «↻».
_PRINTERS_CACHE = None          # (lista, predeterminada, origen)
_PRINTERS_LOCK = threading.Lock()


def _printers_winapi():
    """Impresoras vía API de Windows (winspool.drv): instantáneo, sin PowerShell.

    Lista las locales y las conexiones de red del usuario SIN contactar a los
    servidores de impresión, así una impresora de red apagada no lo cuelga."""
    import ctypes
    from ctypes import wintypes

    winspool = ctypes.WinDLL("winspool.drv")
    enum = winspool.EnumPrintersW
    enum.argtypes = [wintypes.DWORD, wintypes.LPWSTR, wintypes.DWORD, ctypes.c_void_p,
                     wintypes.DWORD, ctypes.POINTER(wintypes.DWORD), ctypes.POINTER(wintypes.DWORD)]
    enum.restype = wintypes.BOOL

    class PRINTER_INFO_4(ctypes.Structure):
        _fields_ = [("pPrinterName", wintypes.LPWSTR),
                    ("pServerName", wintypes.LPWSTR),
                    ("Attributes", wintypes.DWORD)]

    flags = 0x00000002 | 0x00000004      # PRINTER_ENUM_LOCAL | PRINTER_ENUM_CONNECTIONS
    needed, returned = wintypes.DWORD(0), wintypes.DWORD(0)
    enum(flags, None, 4, None, 0, ctypes.byref(needed), ctypes.byref(returned))
    names = []
    if needed.value:
        buf = ctypes.create_string_buffer(needed.value)
        if not enum(flags, None, 4, buf, needed, ctypes.byref(needed), ctypes.byref(returned)):
            raise ctypes.WinError()
        items = ctypes.cast(buf, ctypes.POINTER(PRINTER_INFO_4))
        names = [items[i].pPrinterName for i in range(returned.value) if items[i].pPrinterName]

    default = None
    get_default = winspool.GetDefaultPrinterW
    get_default.argtypes = [wintypes.LPWSTR, ctypes.POINTER(wintypes.DWORD)]
    get_default.restype = wintypes.BOOL
    size = wintypes.DWORD(0)
    get_default(None, ctypes.byref(size))
    if size.value:
        name = ctypes.create_unicode_buffer(size.value)
        if get_default(name, ctypes.byref(size)):
            default = name.value or None
    return sorted(set(names), key=str.lower), default


def _printers_powershell():
    """Respaldo: una sola llamada a PowerShell (impresoras + predeterminada)."""
    script = ("[Console]::OutputEncoding=[Text.Encoding]::UTF8;"
              "Get-CimInstance Win32_Printer | ForEach-Object { "
              "($(if ($_.Default) {'*'} else {'-'})) + $_.Name }")
    out = subprocess.run(["powershell", "-NoProfile", "-NonInteractive",
                          "-ExecutionPolicy", "Bypass", "-Command", script],
                         capture_output=True, text=True, encoding="utf-8",
                         timeout=15, creationflags=_NO_WINDOW).stdout or ""
    names, default = [], None
    for line in out.splitlines():
        line = line.strip()
        if len(line) < 2:
            continue
        names.append(line[1:])
        if line[0] == "*":
            default = line[1:]
    return sorted(set(names), key=str.lower), default


def get_printers(refresh=False):
    """Impresoras instaladas + predeterminada. Devuelve (lista, predeterminada).

    1º API de Windows (rápida); si falla o no devuelve nada, PowerShell."""
    info = get_printers_info(refresh)
    return info["printers"], info["default"]


def get_printers_info(refresh=False) -> dict:
    global _PRINTERS_CACHE
    with _PRINTERS_LOCK:
        if _PRINTERS_CACHE is not None and not refresh:
            printers, default, source = _PRINTERS_CACHE
            return {"printers": printers, "default": default, "source": source, "error": None}
        if os.name != "nt":
            return {"printers": [], "default": None, "source": None, "error": "Solo Windows"}
        errors = []
        for source, fn in (("windows", _printers_winapi), ("powershell", _printers_powershell)):
            try:
                printers, default = fn()
            except Exception as exc:          # API bloqueada, PowerShell restringido, timeout…
                errors.append("{}: {}".format(source, exc))
                print("  Impresoras ({}) falló: {}".format(source, exc))
                continue
            if printers:
                _PRINTERS_CACHE = (printers, default, source)
                return {"printers": printers, "default": default, "source": source, "error": None}
            errors.append("{}: sin impresoras".format(source))
        return {"printers": [], "default": None, "source": None,
                "error": "No se pudo obtener la lista de impresoras ({})".format("; ".join(errors))}


# ---------------------------------------------------------------------------
# 3) BÚSQUEDA Y PÁGINAS
# ---------------------------------------------------------------------------
def ensure_base_dir() -> None:
    """Poka-yoke: crea la carpeta de trabajo si no existe."""
    try:
        get_base_dir().mkdir(parents=True, exist_ok=True)
    except OSError:
        pass


def _compact(text: str) -> str:
    """Clave de comparación: solo minúsculas y alfanuméricos.

    Hace que 'OC 12345', 'OC_12.345' y 'oc-12345' coincidan entre sí.
    """
    return "".join(ch for ch in text.lower() if ch.isalnum())


def normalize_query(raw: str) -> str:
    """Limpia un nombre buscado: quita comillas, espacios y sufijo .pdf."""
    q = (raw or "").strip().strip('"').strip("'").strip()
    if q.lower().endswith(".pdf"):
        q = q[:-4].strip()
    return q


def list_pdfs(base=None) -> list:
    """Todos los PDF de la carpeta base (recorrido recursivo)."""
    if base is None:
        base = get_base_dir()
    try:
        if not base.is_dir():
            return []
    except OSError:
        return []
    files = []
    # os.walk (no rglob): si una subcarpeta no se puede leer —permisos,
    # rutas muy largas, archivos de OneDrive/SharePoint solo en la nube— la
    # salta y sigue con las demás en vez de cortar toda la búsqueda.
    for root, _dirs, names in os.walk(str(base), onerror=lambda exc: None):
        for name in names:
            if name.lower().endswith(".pdf"):
                files.append(Path(root) / name)
    files.sort(key=lambda p: str(p).lower())
    return files


def count_pages(path):
    """Número de páginas de un PDF. Devuelve (páginas, error)."""
    try:
        reader = PdfReader(str(path))
        if reader.is_encrypted:
            try:
                reader.decrypt("")
            except Exception:
                return None, "PDF protegido con contraseña"
        return len(reader.pages), None
    except Exception as exc:  # PDF corrupto, ilegible, etc.
        return None, "PDF ilegible ({})".format(type(exc).__name__)


# ---------------------------------------------------------------------------
# 3.1) ÍNDICE EN MEMORIA + CACHÉ DE PÁGINAS  (búsqueda rápida)
#      * La carpeta se recorre UNA vez (al arrancar) y se refresca en segundo
#        plano; buscar ya no vuelve a recorrer miles de subcarpetas.
#      * Los nombres se normalizan una sola vez (no por cada número buscado).
#      * Las páginas de cada PDF se guardan por (tamaño, fecha) en disco: un PDF
#        ya contado no se vuelve a abrir (en OneDrive abrirlo = descargarlo).
# ---------------------------------------------------------------------------
INDEX_MAX_AGE = 30          # s: pasado esto, el índice se refresca en segundo plano
INDEX_RETRY_MISSING = 15    # s: si falta algo y el índice tiene más de esto, se relee
PAGE_WORKERS = 8            # PDFs leídos a la vez para contar páginas

_INDEX_LOCK = threading.Lock()
_INDEX = {"base": None, "built": 0.0, "files": [], "by_compact": {}, "refreshing": False}

_PAGES_LOCK = threading.Lock()
_PAGES_CACHE = None         # {ruta: [tamaño, mtime_ns, páginas, error]}
_PAGES_DIRTY = False


def _pages_cache_path() -> Path:
    return _config_path().with_name("paginas_cache.json")


def _load_pages_cache() -> dict:
    global _PAGES_CACHE
    if _PAGES_CACHE is None:
        try:
            import json
            data = json.loads(_pages_cache_path().read_text(encoding="utf-8"))
            _PAGES_CACHE = data if isinstance(data, dict) else {}
        except Exception:
            _PAGES_CACHE = {}
    return _PAGES_CACHE


def _save_pages_cache() -> None:
    """Guarda la caché de páginas (solo si cambió). Se limita a 50 000 PDFs."""
    global _PAGES_DIRTY
    with _PAGES_LOCK:
        if not _PAGES_DIRTY or _PAGES_CACHE is None:
            return
        data = dict(list(_PAGES_CACHE.items())[-50000:])
        _PAGES_DIRTY = False
    try:
        import json
        path = _pages_cache_path()
        path.parent.mkdir(parents=True, exist_ok=True)
        tmp = path.with_suffix(".tmp")
        tmp.write_text(json.dumps(data, ensure_ascii=False), encoding="utf-8")
        os.replace(tmp, path)
    except Exception:
        pass


def count_pages_cached(path):
    """Como count_pages, pero reutiliza el resultado si el PDF no cambió."""
    global _PAGES_DIRTY
    key = str(path)
    try:
        st = os.stat(key)
        sig = [st.st_size, st.st_mtime_ns]
    except OSError:
        return count_pages(path)
    with _PAGES_LOCK:
        hit = _load_pages_cache().get(key)
    if hit and hit[:2] == sig:
        return hit[2], hit[3]
    pages, error = count_pages(path)
    with _PAGES_LOCK:
        cache = _load_pages_cache()
        cache.pop(key, None)                  # al final = más reciente
        cache[key] = sig + [pages, error]
        _PAGES_DIRTY = True
    return pages, error


def _build_index(base):
    files = list_pdfs(base)
    entries = [(p, _compact(p.stem)) for p in files]
    by_compact = {}
    for p, c in entries:
        by_compact.setdefault(c, []).append(p)
    return {"base": str(base), "built": time.time(), "files": entries,
            "by_compact": by_compact}


def _refresh_index_async(base) -> None:
    def work():
        try:
            fresh = _build_index(base)
            with _INDEX_LOCK:
                if _INDEX["base"] == fresh["base"]:
                    _INDEX.update(fresh)
        finally:
            with _INDEX_LOCK:
                _INDEX["refreshing"] = False
    with _INDEX_LOCK:
        if _INDEX["refreshing"]:
            return
        _INDEX["refreshing"] = True
    threading.Thread(target=work, daemon=True).start()


def get_index(base=None, force=False) -> dict:
    """Índice de PDFs de la carpeta base.

    Si ya existe se devuelve al instante (y se refresca en segundo plano si
    es viejo). Solo se espera el recorrido la primera vez o con force=True."""
    if base is None:
        base = get_base_dir()
    with _INDEX_LOCK:
        same = _INDEX["base"] == str(base) and _INDEX["built"]
        if same and not force:
            snapshot = dict(_INDEX)
            stale = time.time() - _INDEX["built"] > INDEX_MAX_AGE
        else:
            snapshot = None
    if snapshot is not None:
        if stale:
            _refresh_index_async(base)
        return snapshot
    fresh = _build_index(base)
    with _INDEX_LOCK:
        _INDEX.update(fresh)
        return dict(_INDEX)


def invalidate_index() -> None:
    with _INDEX_LOCK:
        _INDEX.update(base=None, built=0.0, files=[], by_compact={})


def warm_up() -> None:
    """Al arrancar: arma el índice en segundo plano para que la primera
    búsqueda ya sea instantánea."""
    def work():
        try:
            ensure_base_dir()
            get_index()
        except Exception:
            pass
    threading.Thread(target=work, daemon=True).start()


def rule_for(pages):
    """Regla de impresión según el número de páginas (reglas configurables)."""
    bucket = str(min(max(int(pages), 1), 4))
    mode = get_rules().get(bucket, DEFAULT_RULES[bucket])
    text = PRINT_MODES[mode]
    if mode == "mixto":                       # texto concreto para este PDF
        if pages == 1:
            text = "Normal · una cara"
        elif pages % 2 == 0:
            text = "Dúplex · ambas caras"
        else:
            text = "Págs 1-{} dúplex + pág {} normal".format(pages - 1, pages)
    return {"key": mode, "text": text}


def _found_row(query, path, base, pages_info=None):
    pages, error = pages_info if pages_info else count_pages_cached(path)
    rule = rule_for(pages) if pages else {"key": "error", "text": "No imprimible"}
    try:
        rel = str(path.relative_to(base))
    except ValueError:
        rel = str(path)
    return {
        "query": query,
        "name": path.name,
        "path": str(path),
        "rel_dir": rel,
        "pages": pages,
        "error": error,
        "rule_key": rule["key"],
        "rule_text": rule["text"],
    }


def _match(qc, index):
    """Mejor PDF para la consulta normalizada qc (exacta o parcial)."""
    if not qc:
        return None
    exact = index["by_compact"].get(qc)
    if exact:
        return min(exact, key=lambda p: len(str(p)))
    best = None
    for p, c in index["files"]:               # nombres ya normalizados
        if qc in c and (best is None or (len(p.stem), str(p)) < (len(best.stem), str(best))):
            best = p
    return best


def _count_many(paths) -> dict:
    """Cuenta páginas de varios PDFs a la vez (con caché)."""
    paths = list(dict.fromkeys(paths))
    if not paths:
        return {}
    if len(paths) == 1:
        return {paths[0]: count_pages_cached(paths[0])}
    from concurrent.futures import ThreadPoolExecutor
    with ThreadPoolExecutor(max_workers=min(PAGE_WORKERS, len(paths))) as pool:
        return dict(zip(paths, pool.map(count_pages_cached, paths)))


def search(queries, all_mode=False, base=None, fresh=False):
    """Busca los nombres indicados entre los PDF de la carpeta base.

    Devuelve {"found": [filas], "missing": [consultas]}.
    """
    if base is None:
        base = get_base_dir()
    index = get_index(base, force=fresh)   # fresh: «Volver a buscar» relee la carpeta

    matches = []                               # [(consulta, ruta)]
    missing = []
    if all_mode:
        matches = [(p.stem, p) for p, _c in index["files"][:MAX_LISTA_COMPLETA]]
    else:
        seen_queries = set()
        pending = []
        for raw in queries:
            q = normalize_query(raw)
            if not q or q.lower() in seen_queries:
                continue
            seen_queries.add(q.lower())
            pending.append((q, _compact(q)))
        unresolved = []
        for q, qc in pending:
            match = _match(qc, index)
            if match is None:
                unresolved.append((q, qc))
            else:
                matches.append((q, match))
        # Poka-yoke: si falta algo y el índice no es recién hecho, se relee la
        # carpeta una vez (p. ej. la OC se acaba de subir) antes de darla por faltante.
        if unresolved and time.time() - index["built"] > INDEX_RETRY_MISSING:
            index = get_index(base, force=True)
            for q, qc in unresolved:
                match = _match(qc, index)
                if match is None:
                    missing.append({"query": q})
                else:
                    matches.append((q, match))
        else:
            missing = [{"query": q} for q, _qc in unresolved]

    pages = _count_many([m for _q, m in matches])
    found_rows = {}
    for q, match in matches:
        existing = found_rows.get(str(match))
        if existing:                           # otro nombre -> mismo archivo
            existing["query"] += " / " + q
        else:
            found_rows[str(match)] = _found_row(q, match, base, pages[match])
    threading.Thread(target=_save_pages_cache, daemon=True).start()

    return {
        "found": sorted(found_rows.values(), key=lambda r: r["name"].lower()),
        "missing": missing,
        "pdf_total": len(index["files"]),
    }


# ---------------------------------------------------------------------------
# 4) IMPRESIÓN CON SUMATRAPDF
# ---------------------------------------------------------------------------
NUP_MARGIN = 14          # pt (~5 mm) alrededor de cada página en «2 por cara»
NUP_BORDER_WIDTH = 0.8   # pt: grosor del borde de página (print page border)


def _draw_page_borders(writer, sheet, rects) -> None:
    """Print page border: dibuja un marco fino alrededor de cada página
    reducida, como la opción de Word/Adobe al imprimir 2 páginas por hoja."""
    if not rects:
        return
    from pypdf.generic import ContentStream, FloatObject
    content = sheet.get_contents()
    if content is None:
        content = ContentStream(None, writer)
    ops = content.operations
    ops.append(([], b"q"))
    ops.append(([FloatObject(0), FloatObject(0), FloatObject(0)], b"RG"))
    ops.append(([FloatObject(NUP_BORDER_WIDTH)], b"w"))
    for x, y, w, h in rects:
        ops.append(([FloatObject(round(x, 2)), FloatObject(round(y, 2)),
                     FloatObject(round(w, 2)), FloatObject(round(h, 2))], b"re"))
    ops.append(([], b"S"))
    ops.append(([], b"Q"))
    content.operations = ops
    sheet.replace_contents(content)


def make_nup(src_path, out_dir):
    """Reacomoda el PDF a 2 páginas por cara (hoja A4 apaisada).

    Se imprime luego en dúplex => 4 páginas de contenido por hoja física.
    """
    reader = PdfReader(str(src_path))
    if reader.is_encrypted:
        try:
            reader.decrypt("")
        except Exception as exc:
            raise RuntimeError("PDF protegido: {}".format(exc))
    writer = PdfWriter()
    n = len(reader.pages)
    slot_w = A4_LAND_W / 2.0
    margin = NUP_MARGIN                       # deja aire para que el borde no se corte
    for i in range(0, n, 2):
        sheet = writer.add_blank_page(width=A4_LAND_W, height=A4_LAND_H)
        borders = []
        for k in (0, 1):
            idx = i + k
            if idx >= n:
                break
            src = reader.pages[idx]
            pw, ph = float(src.mediabox.width), float(src.mediabox.height)
            if pw <= 0 or ph <= 0:
                continue
            scale = min((slot_w - 2 * margin) / pw, (A4_LAND_H - 2 * margin) / ph)
            tx = k * slot_w + (slot_w - pw * scale) / 2.0
            ty = (A4_LAND_H - ph * scale) / 2.0
            sheet.merge_transformed_page(
                src, Transformation().scale(scale).translate(tx, ty))
            borders.append((tx, ty, pw * scale, ph * scale))
        _draw_page_borders(writer, sheet, borders)
    safe_stem = "".join(ch if ch.isalnum() or ch in "-_." else "_"
                        for ch in src_path.stem[:60])
    out_path = out_dir / (safe_stem + "__2up.pdf")
    with open(out_path, "wb") as fh:
        writer.write(fh)
    return out_path


def build_print_jobs(path, pages, tmp_dir, mode=None):
    """Traduce el modo de impresión a trabajos SumatraPDF.

    Cada trabajo = (print-settings, archivo a imprimir).
    """
    if mode is None:
        mode = rule_for(pages)["key"]
    if mode == "simplex":
        return [("simplex", path)]
    if mode == "duplex":
        return [("duplex", path)]
    if mode == "mixto":                       # pares dúplex + última hoja normal
        if pages == 1:
            return [("simplex", path)]
        if pages % 2 == 0:
            return [("duplex", path)]
        return [("1-{},duplex".format(pages - 1), path),
                ("{},simplex".format(pages), path)]
    if mode == "nup_simplex":
        return [("simplex", make_nup(path, tmp_dir))]
    return [("duplex", make_nup(path, tmp_dir))]      # "nup"


def send_to_printer(pdf_path, printer, settings):
    """Envía un trabajo silencioso a la impresora con SumatraPDF."""
    target = ["-print-to", printer] if printer else ["-print-to-default"]
    cmd = [
        str(SUMATRA),
        *target,
        "-silent",
        "-print-settings", settings,
        "-exit-when-done",
        str(pdf_path),
    ]
    result = subprocess.run(cmd, capture_output=True, text=True, timeout=300,
                            creationflags=_NO_WINDOW)
    if result.returncode != 0:
        raise RuntimeError("SumatraPDF código {}: {}".format(
            result.returncode, (result.stderr or result.stdout or "").strip()[:200]))


def safe_under_base(path_str):
    """Poka-yoke: solo se aceptan rutas dentro de la carpeta base activa."""
    base = get_base_dir().resolve()
    try:
        p = Path(path_str).resolve()
        p.relative_to(base)
    except (ValueError, OSError) as exc:
        raise ValueError("Ruta fuera de la carpeta permitida") from exc
    if not p.is_file():
        raise FileNotFoundError("El archivo ya no existe")
    return p


# ---------------------------------------------------------------------------
# 5) INTERFAZ WEB (Bootstrap 5 + Tailwind + Bootstrap Icons por CDN)
# ---------------------------------------------------------------------------
HTML_PAGE = r"""<!doctype html>
<html lang="es">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Buscador &amp; Impresor de PDFs · HCO</title>
<link rel="preconnect" href="https://fonts.googleapis.com">
<link href="https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600;700;800&display=swap" rel="stylesheet">
<link href="https://cdn.jsdelivr.net/npm/bootstrap@5.3.3/dist/css/bootstrap.min.css" rel="stylesheet">
<link href="https://cdn.jsdelivr.net/npm/bootstrap-icons@1.11.3/font/bootstrap-icons.min.css" rel="stylesheet">
<style>
  /* Misma línea visual que HCO (Tracking LUP / MHE / Anomalías) */
  body { font-family:'Inter','Segoe UI',Arial,sans-serif; background:#f4f7fb; color:#102033; }

  .hco-topbar { background:linear-gradient(90deg,#0b2a55 0%,#0f4c81 100%); color:#fff;
                padding:10px 16px; display:flex; align-items:center; gap:12px; }
  .hco-topbar .logo { width:36px; height:36px; border-radius:10px; background:#fff; color:#e30613;
                      display:grid; place-items:center; font-size:20px; flex-shrink:0; }
  .hco-topbar .ttl { font-weight:800; font-size:15px; line-height:1.1; }
  .hco-topbar .sub { font-size:11px; opacity:.8; }

  .page { padding:12px 14px 20px; }

  .card-hco { background:#fff; border:1px solid #e2e8f0; border-radius:14px;
              box-shadow:0 2px 8px rgba(15,23,42,.03); }

  /* 1. TÍTULO + KPI */
  .top-summary-grid { display:grid; grid-template-columns:1fr auto; gap:12px; margin-bottom:12px; }
  .hero-card { padding:16px 18px; display:flex; flex-direction:column; justify-content:center; min-width:0; }
  .module-pill { background:#eef2f8; color:#1e3a6d; padding:3px 10px; border-radius:999px; font-size:10px;
                 font-weight:800; letter-spacing:.4px; margin-bottom:6px; align-self:flex-start; }
  .hero-card h1 { margin:0 0 4px; font-size:20px; font-weight:800; color:#0b2239; }
  .hero-card p { margin:0; color:#64748b; font-size:12.5px; line-height:1.4; }
  .kpi-container-card { padding:10px; display:flex; gap:8px; }
  .kpi-blue-box { background:linear-gradient(180deg,#0d5cab 0%,#094787 100%); color:#fff; border-radius:10px;
                  min-width:105px; padding:10px 12px; display:flex; flex-direction:column; align-items:center;
                  justify-content:center; text-align:center; box-shadow:0 4px 10px rgba(9,71,135,.18); }
  .kpi-box-title { font-size:9.5px; font-weight:800; text-transform:uppercase; letter-spacing:.3px;
                   opacity:.95; margin-bottom:4px; }
  .kpi-box-value { font-size:26px; font-weight:800; line-height:1; }

  /* 2. BARRA DE CONFIGURACIÓN */
  .config-bar { padding:10px 14px; margin-bottom:12px; display:flex; flex-wrap:wrap; gap:10px; align-items:center; }
  .cfg-chip { display:inline-flex; align-items:center; gap:6px; height:34px; padding:0 12px; border-radius:8px;
              background:#f8fafc; border:1px solid #dbe2ea; font-size:12px; font-weight:600; color:#1e293b;
              max-width:420px; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
  .cfg-chip.ok { background:#dcfce7; border-color:#bbf7d0; color:#166534; }
  .cfg-chip.bad { background:#fee2e2; border-color:#fecaca; color:#b91c1c; }
  .cfg-label { font-size:11px; font-weight:700; color:#334155; }
  #selPrinter { height:34px; font-size:12px; border-radius:8px; border-color:#dbe2ea; background-color:#f8fafc;
                width:auto; min-width:240px; }

  /* BOTONES */
  .btn-hco, .btn-hco-sec, .btn-hco-red { height:34px; padding:0 14px; border-radius:8px; font-size:12px;
      font-weight:700; display:inline-flex; align-items:center; gap:6px; white-space:nowrap; }
  .btn-hco { background:#0f4c81; color:#fff; border:none; }
  .btn-hco:hover:not(:disabled) { background:#145d9b; color:#fff; }
  .btn-hco-sec { background:#fff; color:#0f4c81; border:1px solid #cbd5e1; }
  .btn-hco-sec:hover:not(:disabled) { background:#f1f5f9; color:#0f4c81; }
  .btn-hco-red { background:#e30613; color:#fff; border:none; }
  .btn-hco-red:hover:not(:disabled) { background:#c10510; color:#fff; }
  .btn-hco-red:disabled, .btn-hco:disabled { background:#cbd5e1; color:#64748b; }

  /* PANELES */
  .panel { padding:14px 16px; }
  .panel-title { font-size:13px; font-weight:800; color:#0b2239; letter-spacing:.3px; margin:0;
                 text-transform:uppercase; }
  .panel-sub { font-size:12px; color:#64748b; margin:4px 0 10px; }
  #txtQueries { font-size:13px; border-radius:10px; border-color:#dbe2ea; background:#f8fafc; }
  #txtQueries:focus { background:#fff; border-color:#0f4c81; box-shadow:none; }

  .list-box { flex-grow:1; overflow:auto; padding:6px 2px; max-height:calc(100vh - 470px); min-height:260px; }
  .badge-count { background:#0f4c81; color:#fff; border-radius:999px; padding:2px 10px; font-size:11px; font-weight:800; }
  .badge-pages { background:#0b2239; color:#fff; border-radius:999px; padding:2px 10px;
                 font-size:11px; font-weight:700; white-space:nowrap; }
  .badge-rule { border-radius:999px; padding:2px 10px; font-size:11px; font-weight:700; white-space:nowrap; }
  .rule-simplex { background:#e0f2fe; color:#075985; }
  .rule-duplex { background:#e0e7ff; color:#3730a3; }
  .rule-mixto  { background:#f3e8ff; color:#6b21a8; }
  .rule-nup    { background:#fef3c7; color:#92400e; }
  .rule-nup_simplex { background:#dcfce7; color:#166534; }
  .rule-error  { background:#fee2e2; color:#b91c1c; }
  .badge-printed { background:#0f766e; color:#fff; border-radius:999px; padding:2px 10px;
                   font-size:11px; font-weight:700; white-space:nowrap; }
  .badge-pending { background:#fef3c7; color:#92400e; border-radius:999px; padding:2px 10px;
                   font-size:11px; font-weight:800; }
  .row-item { border-bottom:1px solid #f1f5f9; }
  .row-item:hover { background:#f8fafc; }
  .qty-box { display:inline-flex; align-items:center; gap:4px; margin:0 4px 0 0;
             font-size:11px; font-weight:700; color:#38596e; }
  .qty-file { width:54px; height:28px; border:1px solid #cbd5e1; border-radius:8px;
              text-align:center; font-weight:700; font-size:12.5px; color:#0b2239; background:#f8fafc; }
  .qty-file:focus { outline:none; border-color:#0f4c81; background:#fff; }
  .badge-copies { background:#fef3c7; color:#92400e; border-radius:999px; padding:2px 8px;
                  font-size:11px; font-weight:700; }
  .icon-btn { border:none; background:transparent; color:#0f4c81; border-radius:8px; padding:4px 7px; }
  .icon-btn:hover { background:#eef2f8; }
  .empty-state { color:#64748b; border:2px dashed #dbe2ea; border-radius:12px;
                 padding:28px 16px; text-align:center; font-size:13px; }
  .plan-file { border-left:3px solid #0f4c81; }

  /* REGLAS */
  .rules-bar { padding:10px 14px; margin-top:12px; display:flex; flex-wrap:wrap; gap:8px; align-items:center; }
  .rules-bar .cfg-label { margin-right:4px; }

  #alertZone .alert { font-size:12.5px; border-radius:12px; padding:10px 14px; margin-bottom:12px;
                      border:1px solid #fecaca; background:#fef2f2; color:#991b1b; }
  #alertZone code { font-size:11.5px; }

  .modal-header-hco { background:linear-gradient(90deg,#0b2a55 0%,#0f4c81 100%); color:#fff;
                      border-radius:14px 14px 0 0; }

  @media (max-width: 992px) {
    .top-summary-grid { grid-template-columns:1fr; }
    .kpi-container-card { overflow-x:auto; }
    .list-box { max-height:none; }
  }
</style>
</head>
<body class="d-flex flex-column min-vh-100">

<header class="hco-topbar">
  <div class="logo"><i class="bi bi-file-earmark-pdf-fill"></i></div>
  <div>
    <div class="ttl">HCO · Buscador &amp; Impresor de PDFs</div>
    <div class="sub">Herramienta local · se ejecuta en esta laptop</div>
  </div>
</header>

<main class="page flex-grow-1 container-fluid">
  <!-- 1. TÍTULO + KPI -->
  <div class="top-summary-grid">
    <section class="card-hco hero-card">
      <span class="module-pill">EXCELENCIA OPERATIVA / IMPRESIÓN</span>
      <h1>Buscador e Impresor de PDFs</h1>
      <p>Pega los números de orden o nombres de archivo, revisa el plan de impresión y envíalo a la
         impresora con SumatraPDF según las reglas configuradas en HCO.</p>
    </section>
    <section class="card-hco kpi-container-card">
      <div class="kpi-blue-box"><span class="kpi-box-title">PDF en carpeta</span><strong class="kpi-box-value" id="kpiTotal">0</strong></div>
      <div class="kpi-blue-box"><span class="kpi-box-title">Encontrados</span><strong class="kpi-box-value" id="kpiFound">0</strong></div>
      <div class="kpi-blue-box"><span class="kpi-box-title">Pendientes</span><strong class="kpi-box-value" id="kpiMissing">0</strong></div>
      <div class="kpi-blue-box"><span class="kpi-box-title">Impresos</span><strong class="kpi-box-value" id="kpiPrinted">0</strong></div>
    </section>
  </div>

  <!-- 2. CONFIGURACIÓN: CARPETA · SUMATRA · IMPRESORA -->
  <section class="card-hco config-bar">
    <span class="cfg-label">Carpeta</span>
    <span class="cfg-chip" id="chipFolder" title="Carpeta de búsqueda"><i class="bi bi-folder2-open"></i>…</span>
    <button type="button" id="btnEditPath" class="btn-hco-sec" title="Cambiar la carpeta de búsqueda">
      <i class="bi bi-pencil-square"></i> Cambiar carpeta
    </button>
    <span class="cfg-label ms-lg-3">SumatraPDF</span>
    <span class="cfg-chip" id="chipSumatra"><i class="bi bi-printer"></i>…</span>
    <span class="cfg-label ms-lg-auto">Impresora</span>
    <select id="selPrinter" class="form-select form-select-sm" disabled>
      <option value="">Buscando impresoras…</option>
    </select>
    <button type="button" id="btnRefreshPrinters" class="btn-hco-sec" title="Volver a buscar impresoras">
      <i class="bi bi-arrow-clockwise"></i>
    </button>
  </section>

  <div id="alertZone"></div>

  <!-- 3. BÚSQUEDA -->
  <section class="card-hco panel mb-3">
    <div class="d-flex align-items-baseline justify-content-between flex-wrap gap-2">
      <h2 class="panel-title"><i class="bi bi-search me-1"></i> 1 · Buscar archivos</h2>
      <span class="small text-secondary" id="hintTotal"></span>
    </div>
    <p class="panel-sub">
      Pega los <b>números de orden o nombres de archivo</b> (uno por línea). Se busca en la carpeta
      configurada, incluyendo todas sus subcarpetas.
    </p>
    <textarea id="txtQueries" class="form-control mb-2" rows="4" spellcheck="false"
      placeholder="4501234567&#10;OC-2026-001&#10;orden_compra_abc&#10;…"></textarea>
    <div class="d-flex gap-2 flex-wrap align-items-center">
      <button id="btnSearch" class="btn-hco-red"><i class="bi bi-search"></i> Buscar</button>
      <button id="btnAll" class="btn-hco"><i class="bi bi-stack"></i> Todos los PDF</button>
      <button id="btnClear" class="btn-hco-sec"><i class="bi bi-eraser"></i> Limpiar</button>
      <span class="small ms-auto text-secondary">Atajo: <b>Ctrl + Enter</b></span>
    </div>
  </section>

  <div class="row g-3">
    <!-- 4. ENCONTRADOS -->
    <div class="col-xl-8 col-lg-7">
      <section class="card-hco panel d-flex flex-column h-100">
        <div class="d-flex align-items-center gap-2 pb-2 border-bottom">
          <h2 class="panel-title"><i class="bi bi-check-circle-fill me-1" style="color:#16a34a;"></i> Encontrados</h2>
          <span class="badge-count" id="countFound">0</span>
          <div class="form-check ms-auto mb-0">
            <input class="form-check-input" type="checkbox" id="chkAll">
            <label class="form-check-label small fw-semibold" for="chkAll">Seleccionar todo</label>
          </div>
        </div>
        <div id="listFound" class="list-box"></div>
        <div class="pt-2 border-top">
          <button id="btnPrintSelected" class="btn-hco-red w-100 justify-content-center" style="height:40px;font-size:13px;" disabled>
            <i class="bi bi-printer-fill"></i> Imprimir seleccionados (<span id="selCount">0</span>)
          </button>
        </div>
      </section>
    </div>

    <!-- 5. NO ENCONTRADOS -->
    <div class="col-xl-4 col-lg-5">
      <section class="card-hco panel d-flex flex-column h-100">
        <div class="d-flex align-items-center gap-2 pb-2 border-bottom">
          <h2 class="panel-title"><i class="bi bi-clock-history me-1" style="color:#b45309;"></i> No encontrados</h2>
          <span class="badge-pending" id="countMissing">0</span>
          <div class="ms-auto d-flex gap-2">
            <button id="btnRescanPending" class="btn-hco-sec" title="Vuelve a buscar los pendientes">
              <i class="bi bi-arrow-clockwise"></i> Volver a buscar
            </button>
            <button id="btnCopyPending" class="btn-hco-sec" title="Copiar lista al portapapeles">
              <i class="bi bi-clipboard"></i>
            </button>
          </div>
        </div>
        <div id="listMissing" class="list-box"></div>
        <div class="pt-2 border-top small text-secondary">
          <i class="bi bi-info-circle me-1"></i>
          Cuando suban la orden de compra a la carpeta, presiona <b>«Volver a buscar»</b>.
        </div>
      </section>
    </div>
  </div>

  <!-- 6. REGLAS ACTIVAS (se actualizan solas cuando cambian en HCO) -->
  <section class="card-hco rules-bar">
    <span class="cfg-label"><i class="bi bi-sliders me-1"></i>Reglas activas:</span>
    <span id="legendRules" class="d-flex flex-wrap gap-2"></span>
    <span class="small text-secondary ms-auto">Se configuran en HCO › Buscador e Impresor PDF</span>
  </section>
</main>

<footer class="text-center py-2 small text-secondary">
  HCO · Herramienta interna · BETTER WAYS
</footer>

<!-- MODAL DE CONFIRMACIÓN -->
<div class="modal fade" id="printModal" data-bs-backdrop="static" tabindex="-1">
  <div class="modal-dialog modal-lg modal-dialog-scrollable">
    <div class="modal-content" style="border:none;border-radius:14px;">
      <div class="modal-header modal-header-hco">
        <h5 class="modal-title fw-bold"><i class="bi bi-printer-fill me-2"></i>Confirmar impresión</h5>
        <button type="button" class="btn-close btn-close-white" data-bs-dismiss="modal" id="modalCloseBtn"></button>
      </div>
      <div class="modal-body" id="modalBody"></div>
      <div class="modal-footer" id="modalFooter">
        <button class="btn-hco-sec" data-bs-dismiss="modal">Cancelar</button>
        <button id="btnConfirmPrint" class="btn-hco-red">
          <i class="bi bi-printer-fill"></i> Confirmar impresión
        </button>
      </div>
    </div>
  </div>
</div>

<!-- MODAL CAMBIAR CARPETA -->
<div class="modal fade" id="pathModal" tabindex="-1">
  <div class="modal-dialog modal-dialog-centered">
    <div class="modal-content" style="border:none;border-radius:14px;">
      <div class="modal-header modal-header-hco">
        <h5 class="modal-title fw-bold"><i class="bi bi-folder2-open me-2"></i>Carpeta de búsqueda</h5>
        <button type="button" class="btn-close btn-close-white" data-bs-dismiss="modal"></button>
      </div>
      <div class="modal-body">
        <label for="txtPath" class="form-label small fw-semibold">
          Ruta completa de la carpeta (se crea si no existe; acepta %USERPROFILE%):
        </label>
        <input id="txtPath" class="form-control" spellcheck="false" autocomplete="off"
               placeholder="C:\Users\usuario\Downloads\archivos">
        <div id="pathError" class="d-none mt-2 small"
             style="white-space:pre-line;overflow-wrap:anywhere;background:#fef2f2;border:1px solid #fecaca;color:#991b1b;border-radius:10px;padding:8px 10px;"></div>
        <div class="small mt-2 text-secondary">
          <i class="bi bi-lightbulb me-1"></i>Tip: en el Explorador de archivos haz clic en la barra de dirección
          de la carpeta, copia (Ctrl+C) y pega aquí. Sirven carpetas de OneDrive/SharePoint y de red.
        </div>
        <div class="small mt-2 text-secondary">
          <i class="bi bi-info-circle me-1"></i>La carpeta queda guardada para las próximas ejecuciones.
          Al cambiarla, la lista de resultados se limpia (pertenecen a la carpeta anterior).
        </div>
      </div>
      <div class="modal-footer">
        <button id="btnResetPath" class="btn-hco-sec" title="Vuelve a %USERPROFILE%\Downloads\archivos">
          Ruta por defecto
        </button>
        <button id="btnSavePath" class="btn-hco">
          <i class="bi bi-check2"></i> Guardar
        </button>
      </div>
    </div>
  </div>
</div>

<!-- AVISO FLOTANTE -->
<div id="toast" class="position-fixed bottom-0 end-0 p-3" style="z-index:2000;">
  <div id="toastBox" class="toast align-items-center text-white border-0 rounded-3"
       role="alert" style="background:#0f4c81;">
    <div class="d-flex">
      <div class="toast-body fw-semibold" id="toastMsg"></div>
      <button type="button" class="btn-close btn-close-white me-2 m-auto" data-bs-dismiss="toast"></button>
    </div>
  </div>
</div>

<script src="https://cdn.jsdelivr.net/npm/bootstrap@5.3.3/dist/js/bootstrap.bundle.min.js"></script>
<script>
"use strict";

const MAX_COPIAS = 20;
const state = { found: {}, missing: [], printed: {}, copies: {}, sumatraOk: false, printing: false, baseDir: "",
                rulesSig: "", modes: null, lastSearch: null };
const $ = (id) => document.getElementById(id);

async function api(url, body) {
  const opts = body
    ? { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }
    : {};
  const r = await fetch(url, opts);
  const data = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(data.error || "Error del servidor");
  return data;
}

function toast(msg, type) {
  const box = $("toastBox");
  box.style.background = type === "error" ? "#b91c1c" : type === "warn" ? "#b45309" : "#0f4c81";
  $("toastMsg").textContent = msg;
  bootstrap.Toast.getOrCreateInstance(box, { delay: 3800 }).show();
}

function showAlert(html) {
  const div = document.createElement("div");
  div.className = "alert alert-danger d-flex align-items-start gap-2 shadow-sm";
  div.innerHTML = '<i class="bi bi-exclamation-triangle-fill mt-1"></i><div>' + html + "</div>";
  $("alertZone").appendChild(div);
}

async function loadStatus() {
  try {
    const s = await api("/api/status");
    $("alertZone").innerHTML = "";        // evita avisos duplicados al recargar el estado
    state.baseDir = s.base_dir;
    $("chipFolder").innerHTML = '<i class="bi bi-folder2-open"></i>' +
      s.base_dir.split("\\").slice(-2).join("\\");
    $("chipFolder").title = s.base_dir;
    state.sumatraOk = s.sumatra_ok;
    $("chipSumatra").className = "cfg-chip " + (s.sumatra_ok ? "ok" : "bad");
    $("chipSumatra").innerHTML = s.sumatra_ok
      ? '<i class="bi bi-check-circle-fill"></i> Instalado'
      : '<i class="bi bi-x-circle-fill"></i> No encontrado';
    $("chipSumatra").title = s.sumatra || s.sumatra_expected;
    if (!s.sumatra_ok) {
      showAlert("<b>SumatraPDF no encontrado.</b> Se esperaba en:<br><code>" +
        s.sumatra_expected + "</code><br>Instálalo ahí o define la variable <code>BUSCADOR_SUMATRA</code> con la ruta completa.");
    }
    $("hintTotal").textContent = s.pdf_total + " PDF en la carpeta";
    $("kpiTotal").textContent = s.pdf_total;
    state.modes = s.modes;
    state.rulesSig = JSON.stringify(s.rules);
    renderLegend(s.rules, s.modes);
  } catch (e) {
    toast("No se pudo consultar el estado: " + e.message, "error");
  }
}

// Impresoras: se cargan aparte para que nunca bloqueen el resto de la pantalla
const LS_PRINTER = "hcoBuscadorImpresora";

function printerLabel() {
  const sel = $("selPrinter");
  return sel.value || "Predeterminada de Windows";
}

async function loadPrinters(refresh) {
  const sel = $("selPrinter");
  const btn = $("btnRefreshPrinters");
  sel.disabled = true; btn.disabled = true;
  sel.innerHTML = '<option value="">Buscando impresoras…</option>';
  btn.innerHTML = '<span class="spinner-border spinner-border-sm"></span>';
  try {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 30000);
    const r = await fetch("/api/printers" + (refresh ? "?refresh=1" : ""), { signal: ctrl.signal });
    clearTimeout(timer);
    const data = await r.json();
    sel.innerHTML = "";
    const def = document.createElement("option");
    def.value = "";
    def.textContent = "Predeterminada de Windows" + (data.default ? " (" + data.default + ")" : "");
    sel.appendChild(def);
    const saved = localStorage.getItem(LS_PRINTER);
    (data.printers || []).forEach((p) => {
      const o = document.createElement("option");
      o.value = p;
      o.textContent = p + (p === data.default ? "  ★" : "");
      sel.appendChild(o);
    });
    // Recordar la última impresora elegida; si no, la predeterminada
    if (saved && (data.printers || []).includes(saved)) sel.value = saved;
    else if (data.default && (data.printers || []).includes(data.default)) sel.value = data.default;
    if (data.error) {
      toast("No se pudo leer la lista de impresoras. Se usará la predeterminada de Windows.", "warn");
      sel.title = data.error;
    } else {
      sel.title = (data.printers || []).length + " impresoras encontradas";
      if (refresh) toast((data.printers || []).length + " impresoras encontradas.", "ok");
    }
  } catch (e) {
    sel.innerHTML = '<option value="">Predeterminada de Windows</option>';
    toast("Windows tardó demasiado en responder con las impresoras. Pulsa ↻ para reintentar.", "warn");
  } finally {
    sel.disabled = false; btn.disabled = false;
    btn.innerHTML = '<i class="bi bi-arrow-clockwise"></i>';
  }
}

const RULE_BADGE = { simplex: "rule-simplex", duplex: "rule-duplex", mixto: "rule-mixto",
                     nup: "rule-nup", nup_simplex: "rule-nup_simplex", error: "rule-error" };

function renderLegend(rules, modes) {
  if (!rules || !modes) return;
  const tramos = [["1", "1 pág"], ["2", "2 págs"], ["3", "3 págs"], ["4", "4+ págs"]];
  $("legendRules").innerHTML = tramos.map(([k, label]) =>
    '<span class="badge-rule ' + (RULE_BADGE[rules[k]] || "rule-error") + '">' +
    label + " → " + (modes[rules[k]] || rules[k]) + "</span>").join("");
}

function renderFound() {
  const box = $("listFound");
  const items = Object.values(state.found).sort((a, b) => a.name.localeCompare(b.name));
  $("countFound").textContent = items.length;
  $("kpiFound").textContent = items.length;
  $("kpiPrinted").textContent = Object.keys(state.printed).length;
  if (!items.length) {
    box.innerHTML = '<div class="empty-state">Aún no hay resultados.<br>Pega nombres y presiona <b>Buscar</b>.</div>';
    updateSelCount(); return;
  }
  box.innerHTML = items.map((f) => {
    const printed = state.printed[f.path];
    const dis = f.error ? "opacity-50" : "";
    return '<div class="row-item d-flex align-items-start gap-2 px-2 py-2 rounded ' + dis + '">' +
      '<input class="form-check-input mt-2 sel-file" type="checkbox" data-path="' + encodeURIComponent(f.path) + '"' +
      (f.error ? " disabled" : "") + (printed ? " checked" : "") + ">" +
      '<div class="flex-grow-1 min-w-0">' +
        '<div class="fw-semibold text-truncate" title="' + f.path.replace(/"/g, "&quot;") + '">' + f.name + "</div>" +
        '<div class="small text-truncate" style="color:#638AA8;">' + f.rel_dir + "</div>" +
        (f.error ? '<div class="small" style="color:#b91c1c;">⚠ ' + f.error + "</div>" : "") +
      "</div>" +
      '<div class="d-flex flex-column gap-1 align-items-end flex-shrink-0">' +
        '<div class="d-flex gap-1">' +
          '<span class="badge-pages">' + (f.pages == null ? "?" : f.pages) + " pág.</span>" +
          '<span class="badge-rule ' + RULE_BADGE[f.rule_key] + '">' + f.rule_text + "</span>" +
        "</div>" +
        '<div class="d-flex gap-1 align-items-center">' +
          (f.error ? "" :
            '<label class="qty-box" title="Cantidad de copias de este PDF">' +
              '<span>Cant.</span>' +
              '<input type="number" class="qty-file" min="1" max="' + MAX_COPIAS + '" step="1" value="' +
                getCopies(f.path) + '" data-path="' + encodeURIComponent(f.path) + '">' +
            "</label>") +
          (printed ? '<span class="badge-printed"><i class="bi bi-check2"></i> Impreso ' + printed + "</span>" : "") +
          '<button class="icon-btn" title="Ver archivo" onclick="viewFile(\'' + encodeURIComponent(f.path) + '\')"><i class="bi bi-eye"></i></button>' +
          (f.error ? "" : '<button class="icon-btn" title="Imprimir solo este" onclick="printOne(\'' + encodeURIComponent(f.path) + '\')"><i class="bi bi-printer"></i></button>') +
        "</div>" +
      "</div>" +
    "</div>";
  }).join("");
  updateSelCount();
}

function renderMissing() {
  const box = $("listMissing");
  $("countMissing").textContent = state.missing.length;
  $("kpiMissing").textContent = state.missing.length;
  if (!state.missing.length) {
    box.innerHTML = '<div class="empty-state">Sin pendientes.<br>Los archivos que no se encuentren aparecerán aquí.</div>';
    return;
  }
  box.innerHTML = state.missing.map((q) =>
    '<div class="row-item d-flex align-items-center gap-2 px-2 py-2 rounded">' +
      '<i class="bi bi-hourglass-split" style="color:#9a6b00;"></i>' +
      '<span class="fw-semibold text-truncate flex-grow-1" title="' + q.replace(/"/g, "&quot;") + '">' + q + "</span>" +
      '<span class="badge-pending">pendiente</span>' +
    "</div>").join("");
}

function updateSelCount() {
  const n = document.querySelectorAll(".sel-file:checked").length;
  $("selCount").textContent = n;
  $("btnPrintSelected").disabled = !state.sumatraOk || n === 0 || state.printing;
}

function getCopies(path) {
  const n = parseInt(state.copies[path], 10);
  return n >= 1 && n <= MAX_COPIAS ? n : 1;
}

function setCopiesFromInput(input) {
  const path = decodeURIComponent(input.dataset.path);
  let n = parseInt(input.value, 10);
  if (!(n >= 1)) n = 1;                     // poka-yoke: vacío / 0 / negativo -> 1
  if (n > MAX_COPIAS) n = MAX_COPIAS;
  input.value = n;
  state.copies[path] = n;
}

function selectedPaths() {
  return [...document.querySelectorAll(".sel-file:checked")]
    .map((i) => decodeURIComponent(i.dataset.path));
}

async function doSearch(opts) {
  const all = !!(opts && opts.all);
  const merge = !!(opts && opts.merge);
  const queries = (opts && opts.queries) ||
    $("txtQueries").value.split("\n").map((s) => s.trim()).filter(Boolean);

  if (!all && !queries.length) {
    toast("Escribe al menos un nombre o usa «Todos los PDF».", "warn");
    return;
  }
  if (!all && queries.length > 2000) {
    toast("Máximo 2000 nombres por búsqueda.", "warn");
    return;
  }
  const btn = all ? $("btnAll") : $("btnSearch");
  btn.disabled = true;
  btn.innerHTML = '<span class="spinner-border spinner-border-sm me-1"></span> Buscando…';
  try {
    const data = await api("/api/search", { queries: queries, all: all, fresh: merge });
    if (!merge) state.lastSearch = { queries: queries, all: all };
    const newFound = {};
    data.found.forEach((f) => (newFound[f.path] = f));
    state.found = merge ? Object.assign(state.found, newFound) : newFound;
    state.missing = data.missing.map((m) => m.query);
    renderFound(); renderMissing();
    toast("Encontrados: " + data.found.length + " · Pendientes: " + state.missing.length, "ok");
  } catch (e) {
    toast(e.message, "error");
  } finally {
    btn.disabled = false;
    btn.innerHTML = all
      ? '<i class="bi bi-stack me-1"></i> Todos los PDF'
      : '<i class="bi bi-search me-1"></i> Buscar';
  }
}

async function viewFile(encPath) {
  try { await api("/api/open", { path: decodeURIComponent(encPath) }); }
  catch (e) { toast(e.message, "error"); }
}

function openPrintModal(paths) {
  const rows = paths.map((p) => {
    const f = state.found[p];
    return '<li class="plan-file ps-2 my-2 py-1">' +
      "<b>" + (f ? f.name : p) + "</b> — " + (f ? f.pages : "?") + " pág. → " +
      '<span class="badge-rule ' + (f ? RULE_BADGE[f.rule_key] : "rule-error") + '">' +
      (f ? f.rule_text : "desconocido") + "</span>" +
      ' <span class="badge-copies">× ' + getCopies(p) + (getCopies(p) === 1 ? " copia" : " copias") + "</span>" +
      (state.printed[p] ? ' <span class="badge-printed">ya impreso antes</span>' : "") +
      "</li>";
  }).join("");
  const totalCopias = paths.reduce((acc, p) => acc + getCopies(p), 0);
  $("modalBody").innerHTML =
    "<p class='mb-2'>Se enviarán a la impresora <b>" + printerLabel() + "</b> " +
    "(" + totalCopias + (totalCopias === 1 ? " impresión" : " impresiones") + " en total):</p>" +
    '<ul class="list-unstyled mb-0">' + rows + "</ul>";
  $("modalFooter").style.display = "";
  $("btnConfirmPrint").onclick = () => executePrint(paths);
  bootstrap.Modal.getOrCreateInstance($("printModal")).show();
}

async function executePrint(paths) {
  if (state.printing) return;
  state.printing = true;
  $("btnConfirmPrint").disabled = true;
  $("modalFooter").style.display = "none";
  $("modalBody").innerHTML =
    '<div class="text-center py-4">' +
    '<div class="spinner-border mb-3" style="color:#0f4c81;"></div>' +
    '<div class="fw-semibold">Imprimiendo ' + paths.length + " archivo" + (paths.length > 1 ? "s" : "") +
    "…<br><span class='small' style='color:#638AA8;'>No cierres esta ventana.</span></div></div>";
  try {
    const copies = {};
    paths.forEach((p) => (copies[p] = getCopies(p)));
    const data = await api("/api/print", { files: paths, copies: copies, printer: $("selPrinter").value });
    const now = new Date().toLocaleTimeString("es", { hour: "2-digit", minute: "2-digit" });
    const html = data.results.map((r) =>
      '<div class="d-flex align-items-start gap-2 py-1 ' + (r.status === "ok" ? "" : "text-danger") + '">' +
      (r.status === "ok"
        ? '<i class="bi bi-check-circle-fill" style="color:#248280;"></i>'
        : '<i class="bi bi-x-circle-fill"></i>') +
      "<div><b>" + r.name + "</b> · " + r.pages + " pág. · " + r.rule_text +
      " · × " + (r.copies || 1) +
      (r.status === "ok" ? "" : "<br><span class='small'>" + r.detail + "</span>") +
      "</div></div>").join("");
    const okN = data.results.filter((r) => r.status === "ok").length;
    $("modalBody").innerHTML =
      "<p class='fw-bold mb-2'>" + okN + " de " + data.results.length + " enviados a imprimir.</p>" + html;
    data.results.forEach((r) => {
      if (r.status === "ok") state.printed[r.path] = now;
    });
    renderFound();
    toast(okN === data.results.length ? "¡Impresión enviada!" : "Impresión completada con errores.",
          okN === data.results.length ? "ok" : "warn");
  } catch (e) {
    $("modalBody").innerHTML =
      '<div class="alert alert-danger mb-0"><i class="bi bi-exclamation-triangle me-2"></i>' + e.message + "</div>";
    toast(e.message, "error");
  } finally {
    state.printing = false;
    $("btnConfirmPrint").disabled = false;
    updateSelCount();
  }
}

function printOne(encPath) {
  const p = decodeURIComponent(encPath);
  if (!state.sumatraOk) { toast("SumatraPDF no está disponible.", "error"); return; }
  openPrintModal([p]);
}

function setPathError(msg) {
  const box = $("pathError");
  box.textContent = msg || "";
  box.classList.toggle("d-none", !msg);
}

async function changePath(body) {
  if (state.savingPath) return;
  state.savingPath = true;
  setPathError("");
  const btn = $("btnSavePath");
  const btnReset = $("btnResetPath");
  btn.disabled = true; btnReset.disabled = true;
  btn.innerHTML = '<span class="spinner-border spinner-border-sm"></span> Revisando carpeta…';
  try {
    const data = await api("/api/base_dir", body);
    const m = bootstrap.Modal.getInstance($("pathModal")); if (m) m.hide();
    state.found = {};
    state.missing = [];
    state.lastSearch = null;
    await loadStatus();
    renderFound(); renderMissing();
    toast("Carpeta guardada · " + data.pdf_total + " PDF dentro.", "ok");
  } catch (e) {
    // El error se muestra DENTRO del modal (no solo en un aviso que desaparece)
    setPathError(e.message === "Failed to fetch"
      ? "No hay conexión con el buscador. ¿Se cerró el programa?"
      : e.message);
  } finally {
    state.savingPath = false;
    btn.disabled = false; btnReset.disabled = false;
    btn.innerHTML = '<i class="bi bi-check2"></i> Guardar';
  }
}

// Reglas en vivo: si cambian desde HCO, se actualiza la leyenda y el plan de impresión
async function watchRules() {
  try {
    const r = await api("/api/rules");
    const sig = JSON.stringify(r.rules);
    if (state.rulesSig && sig !== state.rulesSig) {
      state.rulesSig = sig;
      renderLegend(r.rules, r.modes || state.modes);
      toast("Reglas de impresión actualizadas desde HCO.", "ok");
      if (state.lastSearch && !state.printing) {
        const data = await api("/api/search", state.lastSearch);
        state.found = {};
        data.found.forEach((f) => (state.found[f.path] = f));
        state.missing = data.missing.map((m) => m.query);
        renderFound(); renderMissing();
      }
    }
  } catch (e) { /* el servidor puede estar ocupado imprimiendo */ }
}

document.addEventListener("DOMContentLoaded", () => {
  loadStatus();
  loadPrinters(false);
  $("btnRefreshPrinters").onclick = () => loadPrinters(true);
  $("selPrinter").addEventListener("change", (e) => {
    if (e.target.value) localStorage.setItem(LS_PRINTER, e.target.value);
    else localStorage.removeItem(LS_PRINTER);
  });
  setInterval(watchRules, 3000);
  $("btnEditPath").onclick = () => {
    $("txtPath").value = state.baseDir || "";
    setPathError("");
    bootstrap.Modal.getOrCreateInstance($("pathModal")).show();
  };
  $("pathModal").addEventListener("shown.bs.modal", () => { $("txtPath").focus(); $("txtPath").select(); });
  $("btnSavePath").onclick = () => {
    const v = $("txtPath").value.trim();
    if (!v) { setPathError("Escribe la ruta de la carpeta."); return; }
    changePath({ path: v });
  };
  $("txtPath").addEventListener("keydown", (e) => {
    if (e.key === "Enter") { e.preventDefault(); $("btnSavePath").click(); }
  });
  $("btnResetPath").onclick = () => changePath({ default: true });
  $("btnSearch").onclick = () => doSearch();
  $("btnAll").onclick = () => doSearch({ all: true });
  $("btnClear").onclick = () => { $("txtQueries").value = ""; $("txtQueries").focus(); };
  $("txtQueries").addEventListener("keydown", (e) => {
    if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) { e.preventDefault(); doSearch(); }
  });
  $("btnRescanPending").onclick = () => {
    if (!state.missing.length) { toast("No hay pendientes que rebuscar.", "warn"); return; }
    doSearch({ queries: [...state.missing], merge: true });
  };
  $("btnCopyPending").onclick = async () => {
    if (!state.missing.length) { toast("No hay pendientes.", "warn"); return; }
    try { await navigator.clipboard.writeText(state.missing.join("\n")); toast("Pendientes copiados al portapapeles."); }
    catch (e) { toast("No se pudo copiar.", "error"); }
  };
  $("btnPrintSelected").onclick = () => {
    const paths = selectedPaths();
    if (!paths.length) { toast("Selecciona al menos un archivo.", "warn"); return; }
    if (!state.sumatraOk) { toast("SumatraPDF no está disponible.", "error"); return; }
    openPrintModal(paths);
  };
  $("chkAll").onchange = (e) => {
    document.querySelectorAll(".sel-file:not(:disabled)").forEach((c) => (c.checked = e.target.checked));
    updateSelCount();
  };
  $("listFound").addEventListener("change", (e) => {
    if (e.target.classList.contains("qty-file")) { setCopiesFromInput(e.target); return; }
    updateSelCount();
  });
  $("listFound").addEventListener("input", (e) => {
    if (e.target.classList.contains("qty-file") && e.target.value !== "") {
      const n = parseInt(e.target.value, 10);
      if (n >= 1 && n <= MAX_COPIAS) state.copies[decodeURIComponent(e.target.dataset.path)] = n;
    }
  });
  $("modalCloseBtn").addEventListener("click", () => {
    const m = bootstrap.Modal.getInstance($("printModal")); if (m) m.hide();
  });
});
</script>
</body>
</html>
"""


app = Flask(__name__)


@app.get("/")
def home():
    return render_template_string(HTML_PAGE)


@app.get("/api/printers")
def api_printers():
    """Impresoras por separado del estado: si Windows tarda, el resto de la
    pantalla no se queda esperando. ?refresh=1 vuelve a consultar."""
    return jsonify(get_printers_info(refresh=request.args.get("refresh") == "1"))


@app.get("/api/status")
def api_status():
    ensure_base_dir()
    try:
        pdf_total = len(get_index()["files"])
    except Exception:
        pdf_total = 0
    return jsonify({
        "app": "buscador_pdf_impresion",
        "version": __version__,
        "base_dir": str(get_base_dir()),
        "base_ok": get_base_dir().is_dir(),
        "pdf_total": pdf_total,
        "sumatra": str(SUMATRA) if SUMATRA else None,
        "sumatra_expected": str(_SUMATRA_EXPECTED),
        "sumatra_ok": SUMATRA is not None,
        "rules": get_rules(),
        "rules_default": DEFAULT_RULES,
        "modes": PRINT_MODES,
    })


@app.get("/api/rules")
def api_rules_get():
    """Reglas activas (la interfaz las consulta para actualizarse sola)."""
    return jsonify({"rules": get_rules(), "modes": PRINT_MODES})


@app.post("/api/rules")
def api_rules():
    """Cambia las reglas de impresión (las envía la web HCO o otra copia)."""
    data = request.get_json(silent=True) or {}
    raw = DEFAULT_RULES if data.get("default") else data.get("rules")
    rules = set_rules(raw)
    if rules is None:
        return jsonify({"error": "Reglas inválidas"}), 400
    return jsonify({"ok": True, "rules": rules})


@app.get("/api/ping")
def api_ping():
    """Respuesta mínima y rápida: la usa main() para detectar si ya hay
    una copia abierta (sin consultar impresoras ni recorrer la carpeta)."""
    return jsonify({"app": "buscador_pdf_impresion", "version": __version__})


# Marca del clic que abrió ESTA copia (hcoprint://abrir/?t=...). La web HCO la
# usa para reconocer la copia nueva y no confundirla con una que se está cerrando.
LAUNCH_TOKEN = ""
_GIF_1PX = base64.b64decode("R0lGODlhAQABAIAAAP///wAAACH5BAEAAAAALAAAAAABAAEAAAICRAEAOw==")


@app.get("/api/lanzado/<token>.gif")
def api_lanzado(token):
    """Imagen 1x1 si el token coincide con el clic que abrió esta copia (404 si no).
    Se responde con imagen porque la web HCO puede leer si cargó o no."""
    if not LAUNCH_TOKEN or token != LAUNCH_TOKEN:
        return ("", 404)
    resp = app.response_class(_GIF_1PX, mimetype="image/gif")
    resp.headers["Cache-Control"] = "no-store"
    return resp


@app.post("/api/search")
def api_search():
    data = request.get_json(silent=True) or {}
    all_mode = bool(data.get("all"))
    queries = data.get("queries") or []
    if not isinstance(queries, list):
        return jsonify({"error": "Consulta inválida"}), 400
    ensure_base_dir()
    return jsonify(search(queries, all_mode=all_mode, fresh=bool(data.get("fresh"))))


@app.post("/api/base_dir")
def api_base_dir():
    """Cambia la carpeta de búsqueda desde la web (y la guarda)."""
    data = request.get_json(silent=True) or {}
    if data.get("default"):
        target = _default_base_dir()
    else:
        cleaned = clean_path_input(data.get("path"))
        if not cleaned:
            return jsonify({"error": "Escribe la ruta de la carpeta."}), 400
        if len(cleaned) > 1000:
            return jsonify({"error": "La ruta es demasiado larga."}), 400
        if os.name == "nt" and not os.path.isabs(cleaned):
            return jsonify({"error": "Escribe la ruta completa, empezando por la unidad "
                                      "(ej. C:\\Users\\...\\archivos) o \\\\servidor\\carpeta."}), 400
        target = Path(cleaned)

    # Poka-yoke: validar ANTES de guardar; no se guarda una carpeta inaccesible
    try:
        if target.exists() and not target.is_dir():
            return jsonify({"error": "La ruta es un archivo, no una carpeta:\n" + str(target)}), 400
        target.mkdir(parents=True, exist_ok=True)
        if not target.is_dir():
            raise OSError("no existe")
        os.listdir(str(target))             # ¿se puede leer?
    except PermissionError:
        return jsonify({"error": "No tienes permiso para leer esta carpeta:\n" + str(target)}), 400
    except OSError as exc:
        return jsonify({"error": "La carpeta no existe y no se pudo crear. Revisa que la ruta "
                                  "sea correcta y que la unidad esté disponible:\n" + str(target)
                                  + "\n(" + (exc.strerror or str(exc)) + ")"}), 400

    p = set_base_dir(target)
    invalidate_index()
    return jsonify({"ok": True, "base_dir": str(p),
                    "pdf_total": len(get_index(p, force=True)["files"])})


@app.post("/api/open")
def api_open():
    data = request.get_json(silent=True) or {}
    try:
        path = safe_under_base(data.get("path", ""))
    except (ValueError, FileNotFoundError) as exc:
        return jsonify({"error": str(exc)}), 400
    if os.name != "nt":
        return jsonify({"ok": True, "note": "Vista previa solo en Windows"})
    os.startfile(str(path))  # noqa: S606 (se validó que está dentro de la carpeta)
    return jsonify({"ok": True})


@app.post("/api/print")
def api_print():
    if SUMATRA is None:
        return jsonify({"error": "SumatraPDF no encontrado. Se esperaba en: "
                                  + str(_SUMATRA_EXPECTED)}), 400

    data = request.get_json(silent=True) or {}
    files = data.get("files") or []
    printer = (data.get("printer") or "").strip()
    copies_map = data.get("copies") if isinstance(data.get("copies"), dict) else {}
    if not isinstance(files, list) or not files:
        return jsonify({"error": "No se recibieron archivos"}), 400
    if len(files) > MAX_ARCHIVOS_POR_LOTE:
        return jsonify({"error": "Máximo {} archivos por lote".format(MAX_ARCHIVOS_POR_LOTE)}), 400
    if printer.startswith("("):
        printer = ""
    # Sin impresora elegida (o lista no disponible): SumatraPDF usa la
    # predeterminada de Windows con -print-to-default.

    # Poka-yoke: el servidor recalcula páginas y valida cada ruta
    jobs = []
    for raw in files:
        try:
            path = safe_under_base(raw)
        except (ValueError, FileNotFoundError) as exc:
            return jsonify({"error": "Archivo rechazado: {}".format(exc)}), 400
        pages, error = count_pages_cached(path)
        if pages is None:
            return jsonify({"error": "{}: {}".format(path.name, error)}), 400
        try:
            copies = int(copies_map.get(raw, 1))
        except (TypeError, ValueError):
            copies = 1
        if not 1 <= copies <= MAX_COPIAS:
            return jsonify({"error": "{}: la cantidad debe ser de 1 a {}".format(
                path.name, MAX_COPIAS)}), 400
        jobs.append((path, pages, copies))

    results = []
    ok_count = 0
    import tempfile
    with tempfile.TemporaryDirectory(prefix="buscador_pdf_") as tmp:
        tmp_dir = Path(tmp)
        for path, pages, copies in jobs:
            rule = rule_for(pages)
            entry = {
                "path": str(path),
                "name": path.name,
                "pages": pages,
                "copies": copies,
                "rule_key": rule["key"],
                "rule_text": rule["text"],
                "status": "ok",
                "detail": "",
            }
            try:
                # Cada copia es un juego completo (1-2-3, 1-2-3…): nunca se mezclan
                # hojas entre copias aunque el plan tenga varios trabajos (mixto).
                plan = build_print_jobs(path, pages, tmp_dir, rule["key"])
                for _ in range(copies):
                    for settings, target in plan:
                        send_to_printer(target, printer, settings)
                ok_count += 1
            except Exception as exc:
                entry["status"] = "error"
                entry["detail"] = str(exc)[:300]
            results.append(entry)

    return jsonify({"ok": ok_count == len(results),
                    "printer": printer or "(predeterminada de Windows)",
                    "results": results})


# ---------------------------------------------------------------------------
# 5.5) INSTALADOR TODO-EN-UNO (.bat) EMBEBIDO
#      Este .py genera "instalador_buscador.bat" con la aplicacion ENTERA
#      embebida dentro (base64). Se envia SOLO ese .bat: instala Python y
#      SumatraPDF si faltan, extrae el .py y lo ejecuta. UN solo archivo.
# ---------------------------------------------------------------------------
INSTALLER_BAT_TEMPLATE = r"""@echo off
rem =====================================================================
rem  BUSCADOR & IMPRESOR DE PDFs  -  INSTALADOR TODO-EN-UNO  -  CMA CGM
rem =====================================================================
rem  UN SOLO ARCHIVO: la aplicacion completa va EMBEBIDA aqui dentro
rem  (codificada en base64). Generado automaticamente por busqueda_OC.py;
rem  no lo copies ni edites a mano (el marcador __B64__ se rellena al
rem  generarlo). Para regenerarlo: borralo y ejecuta el .py de nuevo.
rem
rem  USO: doble clic. NO necesita ningun otro archivo.
rem  Hace TODO automaticamente y muestra el avance en esta ventana:
rem    [1/4] PYTHON      - si falta: instala la ULTIMA version estable
rem    [2/4] SUMATRAPDF  - si falta: lo instala (winget o portable)
rem    [3/4] LIBRERIAS   - Flask + pypdf
rem    [4/4] APLICACION  - la ejecuta y abre el navegador
rem
rem  POKA-YOKES:
rem    * Descubre solo la version mas nueva de Python (endoflife.date)
rem      y la instala con winget o descarga directa de python.org.
rem    * No usa el falso "python" de Microsoft Store (que no funciona).
rem    * Exige Python 3.8 o superior; si el existente es mas viejo,
rem      instala el nuevo y usa ese.
rem    * Si winget no existe o falla, descarga directo (SumatraPDF en
rem      version portable: no requiere permisos de administrador).
rem    * Maximo 2 intentos de instalacion; si no se puede, dice que hacer.
rem    * La app arranca con pythonw: sin ventana negra de consola.
rem =====================================================================

setlocal EnableExtensions EnableDelayedExpansion
title Buscador - Impresor de PDFs (Instalador)
color 0B
cd /d "%~dp0"

rem --- Descubrir la ULTIMA version estable de Python (automatico) ------
set "PY_LATEST=3.15.2"
for /f "delims=" %%V in ('powershell -NoProfile -Command "try { ((Invoke-RestMethod 'https://endoflife.date/api/python.json') | Sort-Object {[version]$_.cycle} -Descending | Select-Object -First 1).latest } catch { }"') do if not "%%V"=="" set "PY_LATEST=%%V"
for /f "tokens=1,2,3 delims=." %%A in ('echo %PY_LATEST%') do (
    set "PY_FULL=%%A.%%B.%%C"
    set "PY_MIN=%%B"
)
set "PY_WINGET=Python.Python.3.%PY_MIN%"
set "PYTHON_URL=https://www.python.org/ftp/python/%PY_FULL%/python-%PY_FULL%-amd64.exe"
set "SUMATRA_URL=https://www.sumatrapdfreader.org/dl/rel/3.6/SumatraPDF-3.6-64.zip"

cls
echo.
echo  =================================================================
echo    BUSCADOR ^& IMPRESOR DE PDFs  -  CMA CGM  (BETTER WAYS)
echo  =================================================================
echo     Instalador de un clic: deja todo listo automaticamente.
echo  =================================================================
echo.

rem ============================ [1/4] PYTHON ==========================
call :detect_python
if not defined PYEXE goto python_install
"%PYEXE%" -c "import sys; sys.exit(0 if sys.version_info>=(3,8) else 1)" >nul 2>&1
if errorlevel 1 goto python_install
echo  [1/4] Python OK - ya esta instalado.
goto after_python

:python_install
set "PY_INTENTOS=0"
:python_retry
echo  [1/4] Python NO encontrado - INSTALANDO, espera unos minutos...
echo        Version objetivo: %PY_LATEST%
echo.
call :install_python
set /a PY_INTENTOS+=1
call :detect_python
if not defined PYEXE goto python_check
"%PYEXE%" -c "import sys; sys.exit(0 if sys.version_info>=(3,8) else 1)" >nul 2>&1
if not errorlevel 1 goto python_ok
:python_check
echo        Python todavia no esta disponible...
if %PY_INTENTOS% GEQ 2 goto :error_python
goto python_retry

:python_ok
echo  [1/4] Python instalado correctamente.
:after_python

rem ========================== [2/4] SUMATRAPDF ========================
call :detect_sumatra
if defined SUMATRA goto sumatra_ok
echo  [2/4] SumatraPDF NO encontrado - INSTALANDO...
echo.
call :install_sumatra
call :detect_sumatra
if not defined SUMATRA goto :error_sumatra
echo  [2/4] SumatraPDF instalado correctamente.
goto after_sumatra
:sumatra_ok
echo  [2/4] SumatraPDF OK - ya esta instalado.
:after_sumatra

rem =========================== [3/4] LIBRERIAS ========================
echo  [3/4] Verificando librerias - Flask + pypdf...
"%PYEXE%" -m pip --version >nul 2>&1
if errorlevel 1 "%PYEXE%" -m ensurepip --upgrade >nul 2>&1
"%PYEXE%" -m pip install --disable-pip-version-check --no-warn-script-location flask pypdf
if errorlevel 1 goto :error_libs
echo        Librerias listas.

rem =========================== [4/4] APLICACION =======================
echo  [4/4] Todo listo - extrayendo la aplicacion embebida...
(
__B64__
) > "%TEMP%\buscador_b64.txt"
certutil -f -decode "%TEMP%\buscador_b64.txt" "%~dp0busqueda_OC.py" >nul
del "%TEMP%\buscador_b64.txt" >nul
if not exist "%~dp0busqueda_OC.py" goto :error_decode
set "PYWEXE=!PYEXE:python.exe=pythonw.exe!"
if not exist "!PYWEXE!" set "PYWEXE=!PYEXE!"
start "" "!PYWEXE!" "%~dp0busqueda_OC.py"

echo  =================================================================
echo    LISTO - El navegador se abrira en unos segundos.
echo    Si Windows Firewall pregunta, elige  "Permitir acceso".
echo    Esta ventana se cerrara sola...
echo  =================================================================
timeout /t 5 >nul
exit /b 0

rem ======================= SUBRUTINAS =================================

:detect_python
set "PYEXE="
rem Instalaciones conocidas, la mas reciente primero (por fecha):
for /f "delims=" %%F in ('dir /b /o-d "%LOCALAPPDATA%\Programs\Python\Python3*\python.exe" 2^>nul') do (
    if not defined PYEXE set "PYEXE=%LOCALAPPDATA%\Programs\Python\%%F"
)
for /f "delims=" %%F in ('dir /b /o-d "%ProgramFiles%\Python3*\python.exe" 2^>nul') do (
    if not defined PYEXE set "PYEXE=%ProgramFiles%\%%F"
)
for /f "delims=" %%F in ('dir /b /o-d "%ProgramFiles(x86)%\Python3*\python.exe" 2^>nul') do (
    if not defined PYEXE set "PYEXE=%ProgramFiles(x86)%\%%F"
)
rem "python" en el PATH (evita el falso acceso de Microsoft Store):
python -c "print(1)" >nul 2>&1 && if not defined PYEXE set "PYEXE=python"
goto :eof

:install_python
where winget >nul 2>&1
if errorlevel 1 goto install_python_manual
echo        - Instalando Python %PY_LATEST% con winget (%PY_WINGET%)...
winget install -e --id %PY_WINGET% --scope user --silent --accept-source-agreements --accept-package-agreements
call :detect_python
if defined PYEXE goto :eof
:install_python_manual
echo        - Descargando Python %PY_LATEST% desde python.org...
powershell -NoProfile -Command "[Net.ServicePointManager]::SecurityProtocol=[Net.SecurityProtocolType]::Tls12; try { Invoke-WebRequest -Uri '%PYTHON_URL%' -OutFile \"$env:TEMP\python-setup.exe\" -UseBasicParsing } catch { exit 1 }"
if errorlevel 1 goto :eof
echo        - Instalando Python en silencio, 1 a 2 minutos...
"%TEMP%\python-setup.exe" /quiet InstallAllUsers=0 PrependPath=1 Include_launcher=1 Include_test=0 Include_doc=0
del "%TEMP%\python-setup.exe" >nul 2>&1
goto :eof

:detect_sumatra
set "SUMATRA="
if exist "%LOCALAPPDATA%\SumatraPDF\SumatraPDF.exe" set "SUMATRA=%LOCALAPPDATA%\SumatraPDF\SumatraPDF.exe"
if not defined SUMATRA if exist "%ProgramFiles%\SumatraPDF\SumatraPDF.exe" set "SUMATRA=%ProgramFiles%\SumatraPDF\SumatraPDF.exe"
if not defined SUMATRA if exist "%ProgramFiles(x86)%\SumatraPDF\SumatraPDF.exe" set "SUMATRA=%ProgramFiles(x86)%\SumatraPDF\SumatraPDF.exe"
goto :eof

:install_sumatra
where winget >nul 2>&1
if errorlevel 1 goto install_sumatra_zip
echo        - Instalando SumatraPDF con winget...
winget install -e --id SumatraPDF.SumatraPDF --silent --accept-source-agreements --accept-package-agreements
call :detect_sumatra
if defined SUMATRA goto :eof
:install_sumatra_zip
echo        - Descargando SumatraPDF portable, sin permisos de admin...
powershell -NoProfile -Command "[Net.ServicePointManager]::SecurityProtocol=[Net.SecurityProtocolType]::Tls12; try { Invoke-WebRequest -Uri '%SUMATRA_URL%' -OutFile \"$env:TEMP\sumatra.zip\" -UseBasicParsing; Expand-Archive -Path \"$env:TEMP\sumatra.zip\" -DestinationPath \"$env:LOCALAPPDATA\SumatraPDF\" -Force } catch { exit 1 }"
if errorlevel 1 goto :eof
del "%TEMP%\sumatra.zip" >nul 2>&1
goto :eof

rem ======================= ERRORES ====================================

:error_python
color 0C
echo.
echo  ERROR: no se pudo instalar Python automaticamente.
echo  Instalalo manualmente desde:  https://www.python.org/downloads/
echo  Marca la casilla "Add python.exe to PATH" durante la instalacion
echo  y vuelve a ejecutar este instalador.
echo.
pause
exit /b 1

:error_sumatra
color 0C
echo.
echo  ERROR: no se pudo instalar SumatraPDF automaticamente.
echo  Descargalo de:  https://www.sumatrapdfreader.org/download-free-pdf-viewer
echo  instalalo en su carpeta por defecto y vuelve a ejecutar
echo  este instalador.
echo.
pause
exit /b 1

:error_libs
color 0C
echo.
echo  ERROR: no se pudieron instalar las librerias - Flask + pypdf.
echo  Revisa la conexion a internet y vuelve a intentarlo.
echo.
pause
exit /b 1

:error_decode
color 0C
echo.
echo  ERROR: no se pudo extraer la aplicacion embebida.
echo  El archivo instalador_buscador.bat puede estar corrupto o
echo  incompleto por la transferencia. Pide que te lo envien de nuevo.
echo.
pause
exit /b 1
"""


def _write_installer_bat() -> None:
    """Genera instalador_buscador.bat TODO-EN-UNO junto a este archivo.

    El .bat lleva la aplicacion completa embebida en base64: se envia SOLO
    ese archivo y funciona en PCs sin Python ni nada instalado."""
    if getattr(sys, "frozen", False):
        return                      # ejecutable .exe: no aplica
    try:
        src = Path(__file__).read_bytes()
        b64 = base64.b64encode(src).decode("ascii")
        lines = "\n".join("echo " + b64[i:i + 100]
                          for i in range(0, len(b64), 100))
        bat = INSTALLER_BAT_TEMPLATE.replace("__B64__", lines)
        target = Path(__file__).resolve().parent / "instalador_buscador.bat"
        target.write_text(bat, encoding="ascii", newline="\r\n")
    except Exception:
        pass


# ---------------------------------------------------------------------------
# 6) ARRANQUE
# ---------------------------------------------------------------------------
PORT_RANGE = range(5050, 5060)


def _has_console() -> bool:
    """¿Se está ejecutando con una ventana de consola (cmd) visible?"""
    if os.name != "nt":
        return False
    try:
        import ctypes
        return bool(ctypes.windll.kernel32.GetConsoleWindow())
    except Exception:
        return False


def _relaunch_without_console() -> None:
    """Poka-yoke: si hay ventana de consola (cmd), se relanza el script con
    pythonw.exe —el Python sin ventana— y se cierra la consola actual.
    Así nunca aparece la ventana negra al ejecutar el programa."""
    if os.name != "nt":
        return
    if os.environ.get("BUSCADOR_KEEP_CONSOLE"):
        return
    if not _has_console():
        return                      # ya corre sin consola (pythonw): nada que hacer
    exe = Path(sys.executable or "")
    pythonw = exe.with_name("pythonw.exe")
    if not pythonw.is_file():
        return                      # pythonw no disponible -> continúa con consola
    subprocess.Popen(
        [str(pythonw), os.path.abspath(sys.argv[0] or __file__)] + sys.argv[1:],
        env=dict(os.environ, BUSCADOR_KEEP_CONSOLE="1"),
        creationflags=_NO_WINDOW, close_fds=True)
    sys.exit(0)


def _setup_windowless_logging() -> None:
    """Bajo pythonw no existe consola: se registran los mensajes en un log."""
    if sys.stdout is not None:
        return
    import tempfile
    try:
        fh = open(Path(tempfile.gettempdir()) / "buscador_pdf_impresion.log",
                  "w", encoding="utf-8", buffering=1)
        sys.stdout = fh
        sys.stderr = fh
    except Exception:
        pass


def _open_browser(url):
    try:
        webbrowser.open(url)
    except Exception:
        pass


def _win32():
    """kernel32 con firmas declaradas (handles de 64 bits correctos)."""
    import ctypes
    from ctypes import wintypes
    k32 = ctypes.WinDLL("kernel32", use_last_error=True)
    k32.OpenProcess.restype = wintypes.HANDLE
    k32.OpenProcess.argtypes = [wintypes.DWORD, wintypes.BOOL, wintypes.DWORD]
    k32.CloseHandle.argtypes = [wintypes.HANDLE]
    k32.TerminateProcess.argtypes = [wintypes.HANDLE, wintypes.UINT]
    k32.WaitForSingleObject.argtypes = [wintypes.HANDLE, wintypes.DWORD]
    k32.WaitForSingleObject.restype = wintypes.DWORD
    k32.QueryFullProcessImageNameW.argtypes = [
        wintypes.HANDLE, wintypes.DWORD, wintypes.LPWSTR, ctypes.POINTER(wintypes.DWORD)]
    k32.CreateMutexW.restype = wintypes.HANDLE
    k32.CreateMutexW.argtypes = [ctypes.c_void_p, wintypes.BOOL, wintypes.LPCWSTR]
    k32.ReleaseMutex.argtypes = [wintypes.HANDLE]
    return k32


def _launch_lock():
    """Poka-yoke: candado de Windows para que dos clics seguidos en
    «Abrir Buscador PDF» no levanten dos copias a la vez."""
    if os.name != "nt":
        return None
    try:
        k32 = _win32()
        handle = k32.CreateMutexW(None, False, "Local\\HCO_BuscadorPDF_arranque")
        if not handle:
            return None
        if k32.WaitForSingleObject(handle, 45000) in (0, 0x80):   # propio / abandonado
            return handle
        k32.CloseHandle(handle)
    except Exception:
        pass
    return None


def _launch_unlock(handle) -> None:
    if not handle:
        return
    try:
        k32 = _win32()
        k32.ReleaseMutex(handle)
        k32.CloseHandle(handle)
    except Exception:
        pass


def _listening_pids(ports) -> dict:
    """{puerto: pid} de los puertos en escucha, leído directo de Windows
    (sin PowerShell ni netstat, que cambia de idioma)."""
    result = {}
    if os.name != "nt":
        return result
    try:
        import ctypes
        import socket
        from ctypes import wintypes

        class _Row(ctypes.Structure):
            _fields_ = [("state", wintypes.DWORD), ("local_addr", wintypes.DWORD),
                        ("local_port", wintypes.DWORD), ("remote_addr", wintypes.DWORD),
                        ("remote_port", wintypes.DWORD), ("pid", wintypes.DWORD)]

        iphlp = ctypes.WinDLL("iphlpapi.dll")
        size = wintypes.DWORD(0)
        buf = None
        for _ in range(4):                       # la tabla puede crecer entre llamadas
            buf = ctypes.create_string_buffer(max(size.value, 4) + 4096)
            size = wintypes.DWORD(len(buf))
            # AF_INET = 2, TCP_TABLE_OWNER_PID_LISTENER = 3
            if iphlp.GetExtendedTcpTable(buf, ctypes.byref(size), False, 2, 3, 0) == 0:
                break
        else:
            return result
        count = ctypes.cast(buf, ctypes.POINTER(wintypes.DWORD))[0]
        rows = (_Row * count).from_address(ctypes.addressof(buf) + ctypes.sizeof(wintypes.DWORD))
        wanted = set(ports)
        for row in rows:
            port = socket.ntohs(row.local_port & 0xFFFF)
            if port in wanted and row.pid:
                result[port] = row.pid
    except Exception:
        pass
    return result


def _process_image(pid) -> str:
    """Ruta del .exe de un proceso ('' si no se puede leer)."""
    try:
        import ctypes
        from ctypes import wintypes
        k32 = _win32()
        handle = k32.OpenProcess(0x1000, False, pid)   # QUERY_LIMITED_INFORMATION
        if not handle:
            return ""
        try:
            buf = ctypes.create_unicode_buffer(1024)
            size = wintypes.DWORD(1024)
            if k32.QueryFullProcessImageNameW(handle, 0, buf, ctypes.byref(size)):
                return buf.value
        finally:
            k32.CloseHandle(handle)
    except Exception:
        pass
    return ""


def _kill_process(pid) -> bool:
    """Cierra un proceso y espera a que libere su puerto."""
    try:
        k32 = _win32()
        handle = k32.OpenProcess(0x0001 | 0x00100000, False, pid)   # TERMINATE | SYNCHRONIZE
        if not handle:
            return False
        try:
            ok = bool(k32.TerminateProcess(handle, 0))
            k32.WaitForSingleObject(handle, 5000)
            return ok
        finally:
            k32.CloseHandle(handle)
    except Exception:
        return False


def _probe_port(port) -> dict:
    """¿Qué hay en el puerto? Distingue esta versión, versiones antiguas
    (sin /api/ping) y copias colgadas que no responden."""
    import json
    import urllib.error
    import urllib.request
    url = "http://127.0.0.1:{}".format(port)
    info = {"port": port, "url": url, "ours": False, "version": None, "responsive": False}
    try:
        with urllib.request.urlopen(url + "/api/ping", timeout=2) as resp:
            data = json.loads(resp.read().decode("utf-8") or "{}")
        info["responsive"] = True
        if data.get("app") == "buscador_pdf_impresion":
            info["ours"] = True
            info["version"] = data.get("version")
            return info
    except urllib.error.HTTPError:
        info["responsive"] = True            # responde, pero sin /api/ping
    except Exception:
        pass
    try:                                     # versiones antiguas: se reconoce la página
        with urllib.request.urlopen(url + "/", timeout=2) as resp:
            head = resp.read(6000).decode("utf-8", "ignore")
        info["responsive"] = True
        if "Buscador" in head and "PDF" in head:
            info["ours"] = True
    except urllib.error.HTTPError:
        info["responsive"] = True
    except Exception:
        pass
    return info


def _scan_instances() -> list:
    """Todas las copias del buscador en 5050-5059 (actuales, antiguas o colgadas)."""
    own_pid = os.getpid()
    own_exe = Path(sys.executable or "").name.lower()
    found = []
    for port, pid in sorted(_listening_pids(PORT_RANGE).items()):
        if pid == own_pid:
            continue
        exe = Path(_process_image(pid)).name.lower()
        is_python = exe.startswith("python") or (exe and exe == own_exe)
        if not is_python:
            continue                         # nunca tocamos programas ajenos
        info = _probe_port(port)
        info["pid"] = pid
        if info["ours"] or not info["responsive"]:
            found.append(info)
    return found


def _cleanup_instances() -> None:
    """Poka-yoke UNA SOLA COPIA: cada clic en «Abrir Buscador PDF» cierra
    TODAS las copias que Flask dejó abiertas en 5050-5059 (actuales, antiguas,
    duplicadas o colgadas) para que solo quede la copia nueva."""
    for inst in _scan_instances():
        closed = _kill_process(inst["pid"])
        print("  Copia anterior en {} (v{}, pid {}) {}".format(
            inst["url"], inst["version"] or "antigua", inst["pid"],
            "cerrada" if closed else "NO se pudo cerrar"))


def _token_from_argv() -> str:
    """Marca del clic: hcoprint://abrir/?r=...&t=<token> (solo letras/números)."""
    from urllib.parse import parse_qs, urlparse
    for arg in sys.argv[1:]:
        if not arg.lower().startswith("hcoprint:"):
            continue
        try:
            value = (parse_qs(urlparse(arg).query).get("t") or [""])[0]
        except Exception:
            value = ""
        value = "".join(ch for ch in value if ch.isalnum())[:64]
        if value:
            return value
    return ""


def _rules_from_argv():
    """Reglas enviadas por la web HCO: hcoprint://abrir/?r=simplex,duplex,mixto,nup

    Windows pasa la URL completa como argumento. Devuelve dict validado o None."""
    from urllib.parse import parse_qs, urlparse
    for arg in sys.argv[1:]:
        if not arg.lower().startswith("hcoprint:"):
            continue
        try:
            values = parse_qs(urlparse(arg).query).get("r")
        except Exception:
            values = None
        if values:
            return _clean_rules(values[0])
    return None



def _ensure_protocol() -> None:
    """Poka-yoke: registra/repara hcoprint:// (HKCU, sin admin) apuntando a
    ESTE archivo, para que el botón de la web HCO siempre lo encuentre."""
    if os.name != "nt":
        return
    try:
        import winreg
        if getattr(sys, "frozen", False):
            command = '"{}" "%1"'.format(sys.executable)
        else:
            exe = Path(sys.executable)
            pyw = exe.with_name("pythonw.exe")
            command = '"{}" "{}" "%1"'.format(pyw if pyw.is_file() else exe,
                                              Path(__file__).resolve())
        base = r"Software\Classes\hcoprint"
        with winreg.CreateKey(winreg.HKEY_CURRENT_USER, base) as k:
            winreg.SetValueEx(k, "", 0, winreg.REG_SZ, "URL:Buscador PDF HCO")
            winreg.SetValueEx(k, "URL Protocol", 0, winreg.REG_SZ, "")
        with winreg.CreateKey(winreg.HKEY_CURRENT_USER, base + r"\shell\open\command") as k:
            try:
                current = winreg.QueryValueEx(k, "")[0]
            except OSError:
                current = None
            if current != command:
                winreg.SetValueEx(k, "", 0, winreg.REG_SZ, command)
    except Exception as exc:
        print("  No se pudo registrar hcoprint:// :", exc)


def main():
    _relaunch_without_console()      # nunca muestra la ventana negra
    _setup_windowless_logging()
    for stream in (sys.stdout, sys.stderr):   # consolas cp1252: nunca fallar al imprimir ✗ —
        try:
            stream.reconfigure(errors="replace")
        except Exception:
            pass
    _ensure_protocol()               # el botón de la web siempre apunta aquí

    # Reglas enviadas desde la web HCO (si vienen en el protocolo)
    web_rules = _rules_from_argv()
    if web_rules:
        set_rules(web_rules)
        print("  Reglas recibidas de la web: {}".format(web_rules))

    global LAUNCH_TOKEN
    LAUNCH_TOKEN = _token_from_argv()

    # Poka-yoke UNA SOLA COPIA: se cierran TODAS las copias anteriores
    # (5050-5059) y se levanta solo esta, la correcta.
    lock = _launch_lock()
    try:
        _cleanup_instances()
    except Exception as exc:
        print("  No se pudieron revisar copias anteriores:", exc)

    import socket
    from werkzeug.serving import make_server
    server = None
    try:
        _write_installer_bat()       # genera instalador_buscador.bat si falta
        ensure_base_dir()
        for candidate in PORT_RANGE:     # poka-yoke: busca un puerto libre
            with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as sock:
                if sock.connect_ex(("127.0.0.1", candidate)) == 0:
                    continue
            try:
                server = make_server("127.0.0.1", candidate, app, threaded=True)
                port = candidate
                break
            except OSError:
                continue
    finally:
        _launch_unlock(lock)         # el puerto ya está tomado: otro clic lo verá
    if server is None:
        _alert("No hay puertos libres entre 5050 y 5059.")
        return
    warm_up()                        # índice listo antes de la primera búsqueda
    url = "http://127.0.0.1:{}".format(port)
    print("=" * 70)
    print("  BUSCADOR & IMPRESOR DE PDFs v{}  —  CMA CGM".format(__version__))
    print("=" * 70)
    print("  Carpeta de búsqueda : {}".format(get_base_dir()))
    print("  SumatraPDF          : {}".format(SUMATRA if SUMATRA else "NO ENCONTRADO ✗"))
    print("  Interfaz            : {}".format(url))
    print("  Reglas              : {}".format(get_rules()))
    print("=" * 70)
    print("  Abre el navegador en unos segundos (Ctrl+C para salir)\n")
    threading.Timer(1.0, _open_browser, args=(url,)).start()
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    except Exception as exc:
        _alert("Ocurrió un error inesperado:\n\n" + str(exc))
        raise


if __name__ == "__main__":
    main()
