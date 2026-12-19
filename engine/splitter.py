# Audio Splitter — motor de separación
# Layon Studio · VibeCoded by Chus with Claude Opus 5.5
#
# Uso:
#   python splitter.py --job job.json      -> separa los clips del trabajo
#   python splitter.py --selftest          -> revisa Python, GPU y ffmpeg
#   python splitter.py --fetch MODELO ...  -> descarga modelos por adelantado
#
# Habla con el panel por stdout, una línea JSON por evento.
# El progreso fino (barras de tqdm) sale por stderr y el panel lo lee.

import argparse
import glob
import json
import logging
import os
import re
import shutil
import subprocess
import sys
import tempfile
import time
import traceback
import warnings

warnings.filterwarnings("ignore")

ENGINE_VERSION = "0.1.0"
HERE = os.path.dirname(os.path.abspath(__file__))


def emit(ev, **kw):
    kw["ev"] = ev
    sys.stdout.write(json.dumps(kw, ensure_ascii=False) + "\n")
    sys.stdout.flush()


# ---------------------------------------------------------------- ffmpeg --
def ensure_ffmpeg():
    """audio-separator necesita un 'ffmpeg' en el PATH. Usamos el de imageio-ffmpeg."""
    if shutil.which("ffmpeg"):
        return shutil.which("ffmpeg")
    import imageio_ffmpeg

    src = imageio_ffmpeg.get_ffmpeg_exe()
    bindir = os.path.join(os.path.dirname(sys.executable), "ffbin")
    os.makedirs(bindir, exist_ok=True)
    dst = os.path.join(bindir, "ffmpeg.exe" if os.name == "nt" else "ffmpeg")
    if not os.path.exists(dst):
        shutil.copyfile(src, dst)
        if os.name != "nt":
            os.chmod(dst, 0o755)
    os.environ["PATH"] = bindir + os.pathsep + os.environ.get("PATH", "")
    return dst


def run_quiet(cmd):
    flags = 0x08000000 if os.name == "nt" else 0  # CREATE_NO_WINDOW
    p = subprocess.run(cmd, stdout=subprocess.PIPE, stderr=subprocess.PIPE, creationflags=flags)
    if p.returncode != 0:
        tail = p.stderr.decode("utf-8", "ignore").strip().splitlines()[-3:]
        raise RuntimeError("ffmpeg: " + " | ".join(tail))


def extract_audio(ffmpeg, src, t_in, t_out, dst):
    """Saca solo el tramo usado en la timeline, en estéreo 44.1 kHz."""
    cmd = [ffmpeg, "-hide_banner", "-nostdin", "-y"]
    if t_in and t_in > 0:
        cmd += ["-ss", "%.6f" % t_in]
    cmd += ["-i", src]
    if t_out and t_out > (t_in or 0):
        cmd += ["-t", "%.6f" % (t_out - (t_in or 0))]
    cmd += ["-vn", "-sn", "-dn", "-ac", "2", "-ar", "44100", "-c:a", "pcm_s24le", dst]
    run_quiet(cmd)
    if not os.path.exists(dst) or os.path.getsize(dst) < 1024:
        raise RuntimeError("El clip no tiene audio que se pueda leer.")


# ----------------------------------------------------------------- modelos --
M_VOCALS = "vocals_mel_band_roformer.ckpt"  # Voz / resto (el mejor en voz)
M_DEMUCS4 = "htdemucs_ft.yaml"  # Voz, batería, bajo, otros
M_DEMUCS6 = "htdemucs_6s.yaml"  # + guitarra y piano
M_DENOISE = "denoise_mel_band_roformer_aufr33_sdr_27.9959.ckpt"
M_DENOISE_STRONG = "denoise_mel_band_roformer_aufr33_aggr_sdr_27.9768.ckpt"
M_DEREVERB = "dereverb_mel_band_roformer_anvuew_sdr_19.1729.ckpt"

# Nombre de stem del modelo (minúsculas) -> clave nuestra
STEM_MAP = {
    "vocals": "voz",
    "instrumental": "musica",
    "other": "musica",
    "drums": "bateria",
    "bass": "bajo",
    "guitar": "guitarra",
    "piano": "piano",
    "dry": "voz",
    "noreverb": "voz",
    "no reverb": "voz",
    "reverb": "eco",
    "noise": "ruido",
    "no noise": "voz",
}

LABELS = {
    "voz": "Voz",
    "musica": "Música",
    "musica_fx": "Música y efectos",
    "ruido": "Ruido",
    "eco": "Eco y reverb",
    "bateria": "Batería",
    "bajo": "Bajo",
    "otros": "Otros",
    "guitarra": "Guitarra",
    "piano": "Piano",
}


class Engine:
    def __init__(self, models_dir, out_format, quality):
        self.models_dir = models_dir
        self.fmt = out_format.upper()
        self.quality = quality
        self.cache = {}
        self.ffmpeg = ensure_ffmpeg()
        import torch

        self.cuda = torch.cuda.is_available()

    def separator(self, model, workdir):
        from audio_separator.separator import Separator

        sep = self.cache.get(model)
        if sep is None:
            hi = self.quality == "max"
            sep = Separator(
                log_level=logging.WARNING,
                model_file_dir=self.models_dir,
                output_dir=workdir,
                output_format=self.fmt,
                normalization_threshold=1.0,
                amplification_threshold=0.0,
                use_autocast=self.cuda,
                demucs_params={
                    "segment_size": "Default",
                    "shifts": 2 if hi else 1,
                    "overlap": 0.5 if hi else 0.25,
                    "segments_enabled": True,
                },
                mdxc_params={
                    "segment_size": 256,
                    "override_model_segment_size": False,
                    "batch_size": None,
                    "overlap": 8 if hi else None,
                    "pitch_shift": 0,
                },
            )
            need_dl = not os.path.exists(os.path.join(self.models_dir, model))
            if need_dl:
                emit("download", model=model)
            sep.load_model(model_filename=model)
            self.cache[model] = sep
        sep.output_dir = workdir
        if getattr(sep, "model_instance", None) is not None:
            sep.model_instance.output_dir = workdir
        return sep

    def split(self, model, src, workdir):
        """Corre un modelo. Regresa {clave: ruta} usando los nombres de stem."""
        os.makedirs(workdir, exist_ok=True)
        before = set(glob.glob(os.path.join(workdir, "*")))
        files = self.separator(model, workdir).separate(src) or []
        paths = []
        for f in files:
            p = f if os.path.isabs(f) else os.path.join(workdir, f)
            if os.path.exists(p):
                paths.append(p)
        if not paths:  # por si la librería cambia lo que regresa
            paths = [p for p in glob.glob(os.path.join(workdir, "*")) if p not in before]
        out = {}
        for p in paths:
            # El nombre puede traer varios "(stem)" si viene de un paso anterior: usamos el último
            found = re.findall(r"_\(([^)]+)\)_", os.path.basename(p))
            if not found:
                continue
            key = STEM_MAP.get(found[-1].strip().lower())
            if key == "musica" and model in (M_DENOISE, M_DENOISE_STRONG):
                key = "ruido"  # en el modelo de ruido, "other" es el ruido
            if key == "musica" and model in (M_DEMUCS4, M_DEMUCS6):
                key = "otros"
            if key:
                out[key] = p
        return out


def plan_for(job):
    """Lista de pasos [(modelo, entrada, etiqueta)] según el modo."""
    mode = job["mode"]
    keep = set(job.get("keep") or [])
    dn = job.get("denoise", "off")
    dr = bool(job.get("dereverb"))
    if mode == "full":
        dn = dn if dn != "off" else "normal"
        dr = True
    if mode == "clean" and dn == "off" and not dr:
        dn = "normal"
    wants_voice = bool(keep & {"voz", "ruido", "eco"}) or not keep
    steps = []
    if mode in ("vm", "full"):
        steps.append((M_VOCALS, "mix", "Separando voz y música"))
    elif mode == "4s":
        steps.append((M_DEMUCS4, "mix", "Separando instrumentos (4)"))
    elif mode == "6s":
        steps.append((M_DEMUCS6, "mix", "Separando instrumentos (6)"))
    first_voice = "mix" if mode == "clean" else "voz"
    if wants_voice and dn != "off":
        steps.append((M_DENOISE_STRONG if dn == "strong" else M_DENOISE, first_voice, "Quitando ruido de la voz"))
        first_voice = "voz"
    if wants_voice and dr:
        steps.append((M_DEREVERB, first_voice, "Quitando eco y reverb"))
    return steps


def safe_name(s):
    s = re.sub(r'[\\/:*?"<>|]+', " ", s).strip()
    return re.sub(r"\s+", " ", s)[:80] or "clip"


TYPE_NAMES = {
    "voz": "Voice",
    "musica": "Music",
    "musica_fx": "MusicFX",
    "ruido": "Noise",
    "eco": "Reverb",
    "bateria": "Drums",
    "bajo": "Bass",
    "guitarra": "Guitar",
    "piano": "Piano",
    "otros": "Other",
}


TYPE_NAMES_ES = {
    "voz": "Voz",
    "musica": "Musica",
    "musica_fx": "MusicaFX",
    "ruido": "Ruido",
    "eco": "Reverb",
    "bateria": "Bateria",
    "bajo": "Bajo",
    "guitarra": "Guitarra",
    "piano": "Piano",
    "otros": "Otros",
}


def safe_file(s):
    s = re.sub(r'[\\/:*?"<>|]+', "_", s)
    s = re.sub(r"\s+", " ", s).strip().rstrip(". ")
    return s[:150] or "audio"


def numbered_path(outdir, name, ext):
    """Si el nombre trae {n}, usa el siguiente número libre (001, 002…) en la carpeta."""
    if "{n}" not in name:
        return unique_path(os.path.join(outdir, name + ext))
    pre, post = name.split("{n}", 1)
    post = post.replace("{n}", "")
    rx = re.compile(r"^" + re.escape(pre) + r"(\d{3,})" + re.escape(post) + r"\.[A-Za-z0-9]+$", re.I)
    top = 0
    try:
        for f in os.listdir(outdir):
            m = rx.match(f)
            if m:
                top = max(top, int(m.group(1)))
    except OSError:
        pass
    return unique_path(os.path.join(outdir, "%s%03d%s%s" % (pre, top + 1, post, ext)))


def friendly_error(msg):
    low = msg.lower()
    if "out of memory" in low or "outofmemory" in low:
        return ("La tarjeta de video se quedó sin memoria. Prueba con Calidad normal, o activa "
                "'Usar solo el procesador' en Opciones avanzadas.")
    if "no kernel image" in low or "cuda error" in low or "cudnn" in low:
        return ("La tarjeta de video no pudo con este modelo (puede ser muy antigua o el driver está viejo). "
                "Actualiza el driver de NVIDIA o activa 'Usar solo el procesador' en Opciones avanzadas.")
    if "no space left" in low or "errno 28" in low:
        return "Ya no hay espacio en el disco."
    if "permission denied" in low or "errno 13" in low:
        return "No tengo permiso para escribir en esa carpeta. Elige otra en el paso 5."
    return msg


def unique_path(path):
    if not os.path.exists(path):
        return path
    base, ext = os.path.splitext(path)
    n = 2
    while os.path.exists("%s (%d)%s" % (base, n, ext)):
        n += 1
    return "%s (%d)%s" % (base, n, ext)


def run_job(job):
    models_dir = job["models_dir"]
    os.makedirs(models_dir, exist_ok=True)
    eng = Engine(models_dir, job.get("format", "wav"), job.get("quality", "normal"))
    steps = plan_for(job)
    keep = job.get("keep") or []
    clips = job["clips"]
    emit("start", clips=len(clips), steps=len(steps) + 1, gpu=eng.cuda)
    ext = "." + job.get("format", "wav").lower()
    ok = 0
    for i, clip in enumerate(clips):
        emit("clip", i=i, name=clip["name"])
        tmp = tempfile.mkdtemp(prefix="audiosplitter_")
        try:
            emit("step", i=i, s=0, n=len(steps) + 1, label="Leyendo el audio del clip")
            mix = os.path.join(tmp, "mix.wav")
            extract_audio(eng.ffmpeg, clip["path"], clip.get("in"), clip.get("out"), mix)
            stems = {"mix": mix}
            for s, (model, src_key, label) in enumerate(steps):
                emit("step", i=i, s=s + 1, n=len(steps) + 1, label=label)
                src = stems.get(src_key)
                if not src:
                    continue
                res = eng.split(model, src, os.path.join(tmp, "s%d" % s))
                # Los pasos de limpieza reemplazan la voz y agregan ruido/eco
                stems.update(res)
            if job["mode"] == "full" and "musica" in stems:
                stems["musica_fx"] = stems.pop("musica")
            if job["mode"] == "clean":
                stems.pop("musica", None)

            outdir = clip["outdir"]
            os.makedirs(outdir, exist_ok=True)
            base = safe_name(os.path.splitext(clip["name"])[0])
            written = []
            for key in ["voz", "musica", "musica_fx", "bateria", "bajo", "guitarra", "piano", "otros", "ruido", "eco"]:
                if key not in stems:
                    continue
                k_keep = "musica" if key == "musica_fx" else key
                if keep and k_keep not in keep:
                    continue
                label = LABELS[key]
                tpl = clip.get("name_template")
                if tpl:
                    if "{tipo}" not in tpl:
                        tpl += "_{tipo}"
                    lang = (job.get("naming") or {}).get("lang", "en")
                    tname = (TYPE_NAMES_ES if lang == "es" else TYPE_NAMES)[key]
                    dst = numbered_path(outdir, safe_file(tpl.replace("{tipo}", tname)), ext)
                else:
                    dst = unique_path(os.path.join(outdir, "%s [%s]%s" % (base, label, ext)))
                shutil.move(stems[key], dst)
                written.append({"key": k_keep, "label": label, "path": dst})
            if not written:
                raise RuntimeError("No salió ningún stem de los que elegiste.")
            emit("clip_done", i=i, files=written)
            ok += 1
        except Exception as e:  # noqa
            emit("error", i=i, msg=friendly_error(str(e)), trace=traceback.format_exc()[-1500:])
        finally:
            shutil.rmtree(tmp, ignore_errors=True)
    emit("done", ok=ok, total=len(clips))


def selftest():
    info = {"python": sys.version.split()[0], "engine": ENGINE_VERSION}
    try:
        import torch

        info["torch"] = torch.__version__
        info["cuda"] = torch.cuda.is_available()
        if info["cuda"]:
            info["gpu"] = torch.cuda.get_device_name(0)
            info["vram_gb"] = round(torch.cuda.get_device_properties(0).total_memory / 1e9, 1)
    except Exception as e:
        info["torch_error"] = str(e)
    try:
        from audio_separator.separator import Separator  # noqa
        from importlib.metadata import version

        info["audio_separator"] = version("audio-separator")
    except Exception as e:
        info["separator_error"] = str(e)
    try:
        info["ffmpeg"] = bool(ensure_ffmpeg())
    except Exception as e:
        info["ffmpeg_error"] = str(e)
    info["ok"] = bool(info.get("torch") and info.get("audio_separator") and info.get("ffmpeg"))
    emit("selftest", **info)


def fetch(models_dir, names):
    eng = Engine(models_dir, "wav", "normal")
    tmp = tempfile.mkdtemp(prefix="audiosplitter_")
    for n in names:
        emit("download", model=n)
        eng.separator(n, tmp)
        emit("fetched", model=n)
    shutil.rmtree(tmp, ignore_errors=True)
    emit("done", ok=len(names), total=len(names))


if __name__ == "__main__":
    ap = argparse.ArgumentParser()
    ap.add_argument("--job")
    ap.add_argument("--selftest", action="store_true")
    ap.add_argument("--fetch", nargs="*")
    ap.add_argument("--models")
    a = ap.parse_args()
    try:
        if a.selftest:
            selftest()
        elif a.fetch:
            fetch(a.models, a.fetch)
        elif a.job:
            with open(a.job, "r", encoding="utf-8") as fh:
                run_job(json.load(fh))
        else:
            ap.print_help()
    except Exception as e:
        emit("fatal", msg=str(e), trace=traceback.format_exc()[-2000:])
        sys.exit(1)
