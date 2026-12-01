# -*- coding: utf-8 -*-
r"""
==============================================================================
 BUSCADOR & IMPRESOR DE PDFs  —  CMA CGM (herramienta interna)
==============================================================================
 Carpeta de trabajo :  %USERPROFILE%\Downloads\archivos   (incluye subcarpetas)
 Visor/Impresión    :  %LOCALAPPDATA%\SumatraPDF\SumatraPDF.exe

 REGLAS DE IMPRESIÓN (automáticas según nº de páginas del PDF):
   1 página   ->  normal (una cara)
   2 páginas  ->  dúplex (ambas caras)
   3 páginas  ->  págs. 1-2 dúplex  +  pág. 3 normal
   4 o más    ->  2 páginas por cara y ambas caras (4 págs. por hoja física)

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
import webbrowser
from pathlib import Path

__version__ = "1.1.0"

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
        try:
            import json
            cp = _config_path()
            if cp.is_file():
                saved = json.loads(cp.read_text(encoding="utf-8")).get("base_dir")
                if saved:
                    _CURRENT_BASE = Path(saved)
        except Exception:
            pass
    return _CURRENT_BASE


def set_base_dir(new_dir) -> Path:
    """Cambia la carpeta de búsqueda y la guarda para la próxima ejecución."""
    global _CURRENT_BASE
    p = Path(os.path.expandvars(str(new_dir).strip().strip('"').strip("'").strip()))
    _CURRENT_BASE = p
    try:
        import json
        _config_path().parent.mkdir(parents=True, exist_ok=True)
        _config_path().write_text(
            json.dumps({"base_dir": str(p)}, indent=2), encoding="utf-8")
    except Exception:
        pass  # si no se puede guardar, al menos aplica para esta sesión
    return p

# Ruta esperada de SumatraPDF (se buscan alternativas automáticamente)
_SUMATRA_EXPECTED = Path(_LOCALAPPDATA) / "SumatraPDF" / "SumatraPDF.exe"

# Ventana oculta para subprocesos en Windows (evita parpadeo de consolas)
_NO_WINDOW = 0x08000000 if os.name == "nt" else 0  # subprocess.CREATE_NO_WINDOW

# Tamaño de hoja A4 apaisada en puntos PDF (para el modo 2 páginas por cara)
A4_LAND_W, A4_LAND_H = 841.89, 595.28

MAX_LISTA_COMPLETA = 1000   # límite de seguridad del modo "Todos los PDF"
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

# Caché de impresoras (se consulta una sola vez a Windows)
_PRINTERS_CACHE = None
_DEFAULT_PRINTER_CACHE = None


def get_printers():
    """Lista de impresoras instaladas + impresora por defecto (Windows)."""
    global _PRINTERS_CACHE, _DEFAULT_PRINTER_CACHE
    if _PRINTERS_CACHE is not None:
        return _PRINTERS_CACHE, _DEFAULT_PRINTER_CACHE

    printers = []
    default = None
    if os.name == "nt":
        try:
            out = subprocess.run(
                ["powershell", "-NoProfile", "-Command",
                 "[Console]::OutputEncoding=[Text.Encoding]::UTF8;"
                 "Get-Printer | Select-Object -ExpandProperty Name"],
                capture_output=True, text=True, timeout=20,
                creationflags=_NO_WINDOW).stdout or ""
            printers = sorted({ln.strip() for ln in out.splitlines() if ln.strip()})
        except Exception:
            printers = []
        try:
            out = subprocess.run(
                ["powershell", "-NoProfile", "-Command",
                 "[Console]::OutputEncoding=[Text.Encoding]::UTF8;"
                 "(Get-CimInstance Win32_Printer | Where-Object Default).Name"],
                capture_output=True, text=True, timeout=20,
                creationflags=_NO_WINDOW).stdout or ""
            default = out.strip() or None
        except Exception:
            default = None
    _PRINTERS_CACHE = printers
    _DEFAULT_PRINTER_CACHE = default
    return printers, default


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
    if not base.is_dir():
        return []
    files = []
    for p in base.rglob("*"):
        try:
            if p.is_file() and p.suffix.lower() == ".pdf":
                files.append(p)
        except OSError:
            continue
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


def rule_for(pages):
    """Regla de impresión según el número de páginas."""
    if pages == 1:
        return {"key": "simplex", "text": "Normal · una cara"}
    if pages == 2:
        return {"key": "duplex", "text": "Dúplex · ambas caras"}
    if pages == 3:
        return {"key": "mixto", "text": "Págs 1-2 dúplex + pág 3 normal"}
    return {"key": "nup", "text": "2 páginas por cara · dúplex (4 pág/hoja)"}


def _found_row(query, path, base):
    pages, error = count_pages(path)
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


def search(queries, all_mode=False, base=None):
    """Busca los nombres indicados entre los PDF de la carpeta base.

    Devuelve {"found": [filas], "missing": [consultas]}.
    """
    if base is None:
        base = get_base_dir()
    pdfs = list_pdfs(base)
    by_compact = {}
    for p in pdfs:
        by_compact.setdefault(_compact(p.stem), []).append(p)

    found_rows = {}
    missing = []

    if all_mode:
        for p in pdfs[:MAX_LISTA_COMPLETA]:
            found_rows[str(p)] = _found_row(p.stem, p, base)
    else:
        seen_queries = set()
        for raw in queries:
            q = normalize_query(raw)
            if not q or q.lower() in seen_queries:
                continue
            seen_queries.add(q.lower())
            qc = _compact(q)
            match = None
            if qc in by_compact:                       # coincidencia exacta
                match = sorted(by_compact[qc], key=lambda p: len(str(p)))[0]
            else:                                      # coincidencia parcial
                cands = [p for p in pdfs if qc and qc in _compact(p.stem)]
                if cands:
                    match = sorted(cands, key=lambda p: (len(p.stem), str(p)))[0]
            if match is None:
                missing.append({"query": q})
            else:
                row = _found_row(q, match, base)
                existing = found_rows.get(str(match))
                if existing:                           # otro nombre -> mismo archivo
                    existing["query"] += " / " + q
                else:
                    found_rows[str(match)] = row

    return {
        "found": sorted(found_rows.values(), key=lambda r: r["name"].lower()),
        "missing": missing,
        "pdf_total": len(pdfs),
    }


# ---------------------------------------------------------------------------
# 4) IMPRESIÓN CON SUMATRAPDF
# ---------------------------------------------------------------------------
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
    for i in range(0, n, 2):
        sheet = writer.add_blank_page(width=A4_LAND_W, height=A4_LAND_H)
        for k in (0, 1):
            idx = i + k
            if idx >= n:
                break
            src = reader.pages[idx]
            pw, ph = float(src.mediabox.width), float(src.mediabox.height)
            if pw <= 0 or ph <= 0:
                continue
            scale = min(slot_w / pw, A4_LAND_H / ph)
            tx = k * slot_w + (slot_w - pw * scale) / 2.0
            ty = (A4_LAND_H - ph * scale) / 2.0
            sheet.merge_transformed_page(
                src, Transformation().scale(scale).translate(tx, ty))
    safe_stem = "".join(ch if ch.isalnum() or ch in "-_." else "_"
                        for ch in src_path.stem[:60])
    out_path = out_dir / (safe_stem + "__2up.pdf")
    with open(out_path, "wb") as fh:
        writer.write(fh)
    return out_path


def build_print_jobs(path, pages, tmp_dir):
    """Traduce la regla de impresión a trabajos SumatraPDF.

    Cada trabajo = (print-settings, archivo a imprimir).
    """
    if pages == 1:
        return [("1,simplex", path)]
    if pages == 2:
        return [("1-2,duplex", path)]
    if pages == 3:
        return [("1-2,duplex", path), ("3,simplex", path)]
    return [("duplex", make_nup(path, tmp_dir))]      # 4 o más


def send_to_printer(pdf_path, printer, settings):
    """Envía un trabajo silencioso a la impresora con SumatraPDF."""
    cmd = [
        str(SUMATRA),
        "-print-to", printer,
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
<title>Buscador &amp; Impresor de PDFs</title>
<link rel="preconnect" href="https://fonts.googleapis.com">
<link href="https://fonts.googleapis.com/css2?family=DM+Sans:wght@400;500;700&display=swap" rel="stylesheet">
<link href="https://cdn.jsdelivr.net/npm/bootstrap@5.3.3/dist/css/bootstrap.min.css" rel="stylesheet">
<link href="https://cdn.jsdelivr.net/npm/bootstrap-icons@1.11.3/font/bootstrap-icons.min.css" rel="stylesheet">
<script src="https://cdn.tailwindcss.com"></script>
<script>tailwind.config = { corePlugins: { preflight: false } };</script>
<style>
  body { font-family:'DM Sans','Segoe UI',Arial,sans-serif; background:#F4F6FB; color:#051039; }
  .card-cma { background:#fff; border:1px solid rgba(5,16,57,.08); border-radius:16px;
              box-shadow:0 8px 24px rgba(5,16,57,.06); }
  .chip { background:rgba(255,255,255,.14); color:#fff; border-radius:999px;
          padding:4px 12px; font-size:12px; white-space:nowrap; }
  .btn-cma-red { background:#FF0000; color:#fff; border:none; border-radius:10px; font-weight:700; }
  .btn-cma-red:hover:not(:disabled) { background:#d40000; color:#fff; }
  .btn-cma-red:disabled { background:#f3b4b4; }
  .btn-cma-blue { background:#051039; color:#fff; border:none; border-radius:10px; font-weight:700; }
  .btn-cma-blue:hover:not(:disabled) { background:#0a1d5c; color:#fff; }
  .btn-cma-ghost { background:#fff; color:#051039; border:1px solid rgba(5,16,57,.25);
                   border-radius:10px; font-weight:600; }
  .btn-cma-ghost:hover:not(:disabled) { background:rgba(5,16,57,.06); }
  .badge-pages { background:#051039; color:#fff; border-radius:999px; padding:2px 10px;
                font-size:12px; font-weight:700; white-space:nowrap; }
  .badge-rule { border-radius:999px; padding:2px 10px; font-size:12px; font-weight:700; white-space:nowrap; }
  .rule-simplex { background:#e0f2fe; color:#075985; }
  .rule-duplex { background:#e0e7ff; color:#3730a3; }
  .rule-mixto  { background:#f3e8ff; color:#6b21a8; }
  .rule-nup    { background:#fef3c7; color:#92400e; }
  .rule-error  { background:#fee2e2; color:#b91c1c; }
  .badge-printed { background:#248280; color:#fff; border-radius:999px; padding:2px 10px;
                   font-size:11px; font-weight:700; white-space:nowrap; }
  .badge-pending { background:#fdf0d5; color:#9a6b00; border-radius:999px; padding:2px 10px;
                   font-size:12px; font-weight:700; }
  .row-item:hover { background:rgba(99,138,168,.08); }
  .icon-btn { border:none; background:transparent; color:#38596E; border-radius:8px; padding:4px 7px; }
  .icon-btn:hover { background:rgba(5,16,57,.08); color:#051039; }
  .empty-state { color:#638AA8; border:2px dashed rgba(99,138,168,.4); border-radius:12px;
                 padding:28px 16px; text-align:center; font-size:14px; }
  .plan-file { border-left:3px solid #051039; }
</style>
</head>
<body class="d-flex flex-column min-vh-100">

<nav class="navbar py-0" style="background:#051039;">
  <div class="container-fluid px-4 py-3 d-flex align-items-center gap-3 flex-wrap">
    <span class="text-white fw-bold" style="font-size:1.1rem; letter-spacing:.5px;">
      <i class="bi bi-file-earmark-pdf-fill me-2" style="color:#FF0000;"></i>
      BUSCADOR &amp; IMPRESOR DE PDFs
    </span>
    <div class="ms-auto d-flex align-items-center gap-2 flex-wrap">
      <span class="chip" id="chipFolder" title="Carpeta de búsqueda"><i class="bi bi-folder2-open me-1"></i>…</span>
      <button type="button" id="btnEditPath" class="chip border-0"
              title="Cambiar la carpeta de búsqueda" style="cursor:pointer; background:rgba(255,255,255,.25);">
        <i class="bi bi-pencil-square me-1"></i>Cambiar carpeta
      </button>
      <span class="chip" id="chipSumatra"><i class="bi bi-printer me-1"></i>…</span>
      <select id="selPrinter" class="form-select form-select-sm"
              style="width:auto; background:#0a1d5c; color:#fff; border-color:#38596E;">
        <option>Cargando impresoras…</option>
      </select>
    </div>
  </div>
</nav>

<div class="container-xl py-4 flex-grow-1">
  <div id="alertZone"></div>

  <!-- PASO 1: BÚSQUEDA -->
  <div class="card-cma p-4 mb-4">
    <div class="d-flex align-items-baseline justify-content-between flex-wrap gap-2 mb-2">
      <h1 class="h6 fw-bold mb-0" style="letter-spacing:1px;">1 · BUSCAR ARCHIVOS</h1>
      <span class="small" style="color:#638AA8;" id="hintTotal"></span>
    </div>
    <p class="small mb-2" style="color:#38596E;">
      Pega los <b>números de orden o nombres de archivo</b> (uno por línea). Se busca dentro de
      <b>%USERPROFILE%\Downloads\archivos</b>, incluyendo todas sus subcarpetas.
      Si la ruta cambia, usa el botón <b>«Cambiar carpeta»</b> de la barra superior.
    </p>
    <textarea id="txtQueries" class="form-control mb-3" rows="5" spellcheck="false"
      placeholder="4501234567&#10;OC-2026-001&#10;orden_compra_abc&#10;…"></textarea>
    <div class="d-flex gap-2 flex-wrap align-items-center">
      <button id="btnSearch" class="btn btn-cma-red px-4">
        <i class="bi bi-search me-1"></i> Buscar
      </button>
      <button id="btnAll" class="btn btn-cma-blue px-3">
        <i class="bi bi-stack me-1"></i> Todos los PDF
      </button>
      <button id="btnClear" class="btn btn-cma-ghost px-3">
        <i class="bi bi-eraser me-1"></i> Limpiar
      </button>
      <span class="small ms-auto" style="color:#638AA8;">Atajo: <b>Ctrl + Enter</b></span>
    </div>
  </div>

  <div class="row g-4">
    <!-- PASO 2: ENCONTRADOS -->
    <div class="col-lg-7">
      <div class="card-cma p-3 d-flex flex-column" style="min-height:430px;">
        <div class="d-flex align-items-center gap-2 px-2 pb-2 border-bottom">
          <h2 class="h6 fw-bold mb-0" style="letter-spacing:1px;">
            <i class="bi bi-check-circle-fill me-1" style="color:#248280;"></i> ENCONTRADOS
          </h2>
          <span class="badge-pages" id="countFound">0</span>
          <div class="form-check ms-auto mb-0">
            <input class="form-check-input" type="checkbox" id="chkAll">
            <label class="form-check-label small" for="chkAll">Seleccionar todo</label>
          </div>
        </div>
        <div id="listFound" class="flex-grow-1 px-1 py-2 overflow-auto" style="max-height:62vh;"></div>
        <div class="px-2 pt-2 border-top">
          <button id="btnPrintSelected" class="btn btn-cma-red w-100 py-2" disabled>
            <i class="bi bi-printer-fill me-1"></i> Imprimir seleccionados (<span id="selCount">0</span>)
          </button>
        </div>
      </div>
    </div>

    <!-- PASO 3: NO ENCONTRADOS -->
    <div class="col-lg-5">
      <div class="card-cma p-3 d-flex flex-column" style="min-height:430px;">
        <div class="d-flex align-items-center gap-2 px-2 pb-2 border-bottom">
          <h2 class="h6 fw-bold mb-0" style="letter-spacing:1px;">
            <i class="bi bi-clock-history me-1" style="color:#9a6b00;"></i> NO ENCONTRADOS
          </h2>
          <span class="badge-pending" id="countMissing">0</span>
          <div class="ms-auto d-flex gap-2">
            <button id="btnRescanPending" class="btn btn-cma-ghost btn-sm px-2" title="Vuelve a buscar los pendientes">
              <i class="bi bi-arrow-clockwise"></i> Volver a buscar
            </button>
            <button id="btnCopyPending" class="btn btn-cma-ghost btn-sm px-2" title="Copiar lista al portapapeles">
              <i class="bi bi-clipboard"></i>
            </button>
          </div>
        </div>
        <div id="listMissing" class="flex-grow-1 px-1 py-2 overflow-auto" style="max-height:62vh;"></div>
        <div class="px-2 pt-2 border-top small" style="color:#638AA8;">
          <i class="bi bi-info-circle me-1"></i>
          Cuando suban la orden de compra a la carpeta, presiona
          <b>«Volver a buscar»</b> y los que ya aparecieron pasarán al panel izquierdo.
        </div>
      </div>
    </div>
  </div>

  <!-- LEYENDA DE REGLAS -->
  <div class="d-flex gap-2 flex-wrap mt-4 justify-content-center">
    <span class="badge-rule rule-simplex">1 pág → normal (una cara)</span>
    <span class="badge-rule rule-duplex">2 págs → dúplex</span>
    <span class="badge-rule rule-mixto">3 págs → 1-2 dúplex + 3 normal</span>
    <span class="badge-rule rule-nup">4+ págs → 2 por cara · dúplex</span>
  </div>
</div>

<footer class="text-center py-3 small" style="color:#38596E;">
  CMA CGM · Herramienta interna · BETTER WAYS
</footer>

<!-- MODAL DE CONFIRMACIÓN -->
<div class="modal fade" id="printModal" data-bs-backdrop="static" tabindex="-1">
  <div class="modal-dialog modal-lg modal-dialog-scrollable">
    <div class="modal-content rounded-4" style="border:none;">
      <div class="modal-header text-white" style="background:#051039; border-radius:16px 16px 0 0;">
        <h5 class="modal-title fw-bold"><i class="bi bi-printer-fill me-2"></i>Confirmar impresión</h5>
        <button type="button" class="btn-close btn-close-white" data-bs-dismiss="modal" id="modalCloseBtn"></button>
      </div>
      <div class="modal-body" id="modalBody"></div>
      <div class="modal-footer" id="modalFooter">
        <button class="btn btn-cma-ghost px-3" data-bs-dismiss="modal">Cancelar</button>
        <button id="btnConfirmPrint" class="btn btn-cma-red px-4">
          <i class="bi bi-printer-fill me-1"></i> Confirmar impresión
        </button>
      </div>
    </div>
  </div>
</div>

<!-- MODAL CAMBIAR CARPETA -->
<div class="modal fade" id="pathModal" tabindex="-1">
  <div class="modal-dialog modal-dialog-centered">
    <div class="modal-content rounded-4" style="border:none;">
      <div class="modal-header text-white" style="background:#051039; border-radius:16px 16px 0 0;">
        <h5 class="modal-title fw-bold"><i class="bi bi-folder2-open me-2"></i>Carpeta de búsqueda</h5>
        <button type="button" class="btn-close btn-close-white" data-bs-dismiss="modal"></button>
      </div>
      <div class="modal-body">
        <label for="txtPath" class="form-label small fw-semibold">
          Ruta completa de la carpeta (se crea si no existe; acepta %USERPROFILE%):
        </label>
        <input id="txtPath" class="form-control" spellcheck="false"
               placeholder="C:\Users\AGHT5ZZ\Downloads\archivos">
        <div class="small mt-2" style="color:#638AA8;">
          <i class="bi bi-info-circle me-1"></i>La carpeta queda guardada para las próximas ejecuciones.
          Al cambiarla, la lista de resultados se limpia (pertenecen a la carpeta anterior).
        </div>
      </div>
      <div class="modal-footer">
        <button id="btnResetPath" class="btn btn-cma-ghost px-3" title="Vuelve a %USERPROFILE%\Downloads\archivos">
          Ruta por defecto
        </button>
        <button id="btnSavePath" class="btn btn-cma-blue px-3">
          <i class="bi bi-check2 me-1"></i> Guardar
        </button>
      </div>
    </div>
  </div>
</div>

<!-- AVISO FLOTANTE -->
<div id="toast" class="position-fixed bottom-0 end-0 p-3" style="z-index:2000;">
  <div id="toastBox" class="toast align-items-center text-white border-0 rounded-3"
       role="alert" style="background:#051039;">
    <div class="d-flex">
      <div class="toast-body fw-semibold" id="toastMsg"></div>
      <button type="button" class="btn-close btn-close-white me-2 m-auto" data-bs-dismiss="toast"></button>
    </div>
  </div>
</div>

<script src="https://cdn.jsdelivr.net/npm/bootstrap@5.3.3/dist/js/bootstrap.bundle.min.js"></script>
<script>
"use strict";

const state = { found: {}, missing: [], printed: {}, sumatraOk: false, printing: false, baseDir: "" };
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
  box.style.background = type === "error" ? "#b91c1c" : type === "warn" ? "#9a6b00" : "#051039";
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
    state.baseDir = s.base_dir;
    $("chipFolder").innerHTML = '<i class="bi bi-folder2-open me-1"></i>' +
      s.base_dir.replace(/\\/g, "…").split("…").slice(-2).join("\\");
    $("chipFolder").title = s.base_dir;
    state.sumatraOk = s.sumatra_ok;
    $("chipSumatra").innerHTML =
      '<i class="bi bi-printer me-1"></i>SumatraPDF ' +
      (s.sumatra_ok ? '<span style="color:#00E0A4;">✓</span>' : '<span style="color:#FF6B6B;">✗</span>');
    if (!s.sumatra_ok) {
      showAlert("<b>SumatraPDF no encontrado.</b> Se esperaba en:<br><code>" +
        s.sumatra_expected + "</code><br>Instálalo ahí o define la variable <code>BUSCADOR_SUMATRA</code> con la ruta completa.");
    }
    $("hintTotal").textContent = s.pdf_total + " PDF en la carpeta";
    const sel = $("selPrinter");
    sel.innerHTML = "";
    (s.printers.length ? s.printers : ["(impresora por defecto)"]).forEach((p) => {
      const o = document.createElement("option");
      o.value = p; o.textContent = p;
      if (p === s.default_printer) o.selected = true;
      sel.appendChild(o);
    });
  } catch (e) {
    toast("No se pudo consultar el estado: " + e.message, "error");
  }
}

const RULE_BADGE = { simplex: "rule-simplex", duplex: "rule-duplex",
                     mixto: "rule-mixto", nup: "rule-nup", error: "rule-error" };

function renderFound() {
  const box = $("listFound");
  const items = Object.values(state.found).sort((a, b) => a.name.localeCompare(b.name));
  $("countFound").textContent = items.length;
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
    const data = await api("/api/search", { queries: queries, all: all });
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
      (state.printed[p] ? ' <span class="badge-printed">ya impreso antes</span>' : "") +
      "</li>";
  }).join("");
  $("modalBody").innerHTML =
    "<p class='mb-2'>Se enviarán a la impresora <b>" + $("selPrinter").value + "</b>:</p>" +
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
    '<div class="spinner-border mb-3" style="color:#051039;"></div>' +
    '<div class="fw-semibold">Imprimiendo ' + paths.length + " archivo" + (paths.length > 1 ? "s" : "") +
    "…<br><span class='small' style='color:#638AA8;'>No cierres esta ventana.</span></div></div>";
  try {
    const data = await api("/api/print", { files: paths, printer: $("selPrinter").value });
    const now = new Date().toLocaleTimeString("es", { hour: "2-digit", minute: "2-digit" });
    const html = data.results.map((r) =>
      '<div class="d-flex align-items-start gap-2 py-1 ' + (r.status === "ok" ? "" : "text-danger") + '">' +
      (r.status === "ok"
        ? '<i class="bi bi-check-circle-fill" style="color:#248280;"></i>'
        : '<i class="bi bi-x-circle-fill"></i>') +
      "<div><b>" + r.name + "</b> · " + r.pages + " pág. · " + r.rule_text +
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

async function changePath(body) {
  try {
    const data = await api("/api/base_dir", body);
    const m = bootstrap.Modal.getInstance($("pathModal")); if (m) m.hide();
    state.found = {};
    state.missing = [];
    await loadStatus();
    renderFound(); renderMissing();
    toast("Carpeta actualizada · " + data.pdf_total + " PDF dentro.", "ok");
  } catch (e) { toast(e.message, "error"); }
}

document.addEventListener("DOMContentLoaded", () => {
  loadStatus();
  $("btnEditPath").onclick = () => {
    $("txtPath").value = state.baseDir || "";
    bootstrap.Modal.getOrCreateInstance($("pathModal")).show();
  };
  $("btnSavePath").onclick = () => {
    const v = $("txtPath").value.trim();
    if (!v) { toast("Escribe la ruta de la carpeta.", "warn"); return; }
    changePath({ path: v });
  };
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
  $("listFound").addEventListener("change", updateSelCount);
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


@app.get("/api/status")
def api_status():
    ensure_base_dir()
    printers, default_printer = get_printers()
    return jsonify({
        "app": "buscador_pdf_impresion",
        "version": __version__,
        "base_dir": str(get_base_dir()),
        "base_ok": get_base_dir().is_dir(),
        "pdf_total": len(list_pdfs()),
        "sumatra": str(SUMATRA) if SUMATRA else None,
        "sumatra_expected": str(_SUMATRA_EXPECTED),
        "sumatra_ok": SUMATRA is not None,
        "printers": printers,
        "default_printer": default_printer,
    })


@app.get("/api/ping")
def api_ping():
    """Respuesta mínima y rápida: la usa main() para detectar si ya hay
    una copia abierta (sin consultar impresoras ni recorrer la carpeta)."""
    return jsonify({"app": "buscador_pdf_impresion", "version": __version__})


@app.post("/api/search")
def api_search():
    data = request.get_json(silent=True) or {}
    all_mode = bool(data.get("all"))
    queries = data.get("queries") or []
    if not isinstance(queries, list):
        return jsonify({"error": "Consulta inválida"}), 400
    ensure_base_dir()
    return jsonify(search(queries, all_mode=all_mode))


@app.post("/api/base_dir")
def api_base_dir():
    """Cambia la carpeta de búsqueda desde la web (y la guarda)."""
    data = request.get_json(silent=True) or {}
    if data.get("default"):
        p = set_base_dir(_default_base_dir())
    else:
        raw = str(data.get("path") or "").strip().strip('"').strip("'").strip()
        if not raw:
            return jsonify({"error": "Escribe una ruta de carpeta"}), 400
        if len(raw) > 500 or "\x00" in raw:
            return jsonify({"error": "Ruta inválida"}), 400
        expanded = os.path.expandvars(raw)
        if os.name == "nt" and not os.path.isabs(expanded):
            return jsonify({"error": "Escribe la ruta completa, ej: "
                                      "C:\\Users\\...\\archivos"}), 400
        p = set_base_dir(raw)
    try:
        ensure_base_dir()
    except Exception as exc:
        return jsonify({"error": "No se pudo crear/acceder a la carpeta: "
                                  + str(exc)}), 400
    return jsonify({"ok": True, "base_dir": str(p),
                    "pdf_total": len(list_pdfs())})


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
    if not isinstance(files, list) or not files:
        return jsonify({"error": "No se recibieron archivos"}), 400
    if len(files) > MAX_ARCHIVOS_POR_LOTE:
        return jsonify({"error": "Máximo {} archivos por lote".format(MAX_ARCHIVOS_POR_LOTE)}), 400
    if not printer or printer.startswith("("):
        printers, default_printer = get_printers()
        printer = default_printer or ""
    if not printer:
        return jsonify({"error": "No hay impresora disponible"}), 400

    # Poka-yoke: el servidor recalcula páginas y valida cada ruta
    jobs = []
    for raw in files:
        try:
            path = safe_under_base(raw)
        except (ValueError, FileNotFoundError) as exc:
            return jsonify({"error": "Archivo rechazado: {}".format(exc)}), 400
        pages, error = count_pages(path)
        if pages is None:
            return jsonify({"error": "{}: {}".format(path.name, error)}), 400
        jobs.append((path, pages))

    results = []
    ok_count = 0
    import tempfile
    with tempfile.TemporaryDirectory(prefix="buscador_pdf_") as tmp:
        tmp_dir = Path(tmp)
        for path, pages in jobs:
            rule = rule_for(pages)
            entry = {
                "path": str(path),
                "name": path.name,
                "pages": pages,
                "rule_key": rule["key"],
                "rule_text": rule["text"],
                "status": "ok",
                "detail": "",
            }
            try:
                for settings, target in build_print_jobs(path, pages, tmp_dir):
                    send_to_printer(target, printer, settings)
                ok_count += 1
            except Exception as exc:
                entry["status"] = "error"
                entry["detail"] = str(exc)[:300]
            results.append(entry)

    return jsonify({"ok": ok_count == len(results),
                    "printer": printer,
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
        [str(pythonw), os.path.abspath(sys.argv[0] or __file__)],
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


def _find_running_instance():
    """Poka-yoke UNA SOLA COPIA: busca en 5050-5059 un buscador ya abierto.

    Devuelve la URL de la copia existente o None. Solo cuenta como copia
    nuestra si /api/ping responde con app == "buscador_pdf_impresion"
    (así no se confunde con otro programa que use el mismo puerto)."""
    import json
    import urllib.request
    for candidate in PORT_RANGE:
        url = "http://127.0.0.1:{}".format(candidate)
        try:
            with urllib.request.urlopen(url + "/api/ping", timeout=0.6) as resp:
                data = json.loads(resp.read().decode("utf-8") or "{}")
            if data.get("app") == "buscador_pdf_impresion":
                return url
        except Exception:
            continue
    return None


def main():
    _relaunch_without_console()      # nunca muestra la ventana negra
    _setup_windowless_logging()

    # Poka-yoke: si ya hay una copia abierta, solo se muestra en el navegador
    existing = _find_running_instance()
    if existing:
        print("  Ya hay un buscador abierto en {} — se reutiliza.".format(existing))
        _open_browser(existing)
        return

    _write_installer_bat()           # genera instalador_buscador.bat si falta
    import socket
    ensure_base_dir()
    port = 5050
    for candidate in PORT_RANGE:     # poka-yoke: busca un puerto libre
        with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as sock:
            if sock.connect_ex(("127.0.0.1", candidate)) != 0:
                port = candidate
                break
    url = "http://127.0.0.1:{}".format(port)
    print("=" * 70)
    print("  BUSCADOR & IMPRESOR DE PDFs v{}  —  CMA CGM".format(__version__))
    print("=" * 70)
    print("  Carpeta de búsqueda : {}".format(get_base_dir()))
    print("  SumatraPDF          : {}".format(SUMATRA if SUMATRA else "NO ENCONTRADO ✗"))
    print("  Interfaz            : {}".format(url))
    print("=" * 70)
    print("  Abre el navegador en unos segundos (Ctrl+C para salir)\n")
    threading.Timer(1.0, _open_browser, args=(url,)).start()
    try:
        app.run(host="127.0.0.1", port=port, debug=False)
    except KeyboardInterrupt:
        pass
    except Exception as exc:
        _alert("Ocurrió un error inesperado:\n\n" + str(exc))
        raise


if __name__ == "__main__":
    main()
