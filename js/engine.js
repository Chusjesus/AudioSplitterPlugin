/* Audio Splitter — instalación y ejecución del motor de IA */
(function () {
  "use strict";
  var AS = window.AS;
  var fs = AS.node.fs, path = AS.node.path, cp = AS.node.cp;

  var DEPS_VERSION = 1; // súbelo cuando cambien las librerías de Python
  var PY_VERSION = "3.12";
  var SEPARATOR_PKG = "audio-separator==0.49.1";
  var TORCH_INDEX = "https://download.pytorch.org/whl/";
  var UV_ZIP = "https://github.com/astral-sh/uv/releases/latest/download/uv-x86_64-pc-windows-msvc.zip";
  var DEFAULT_MODELS = ["vocals_mel_band_roformer.ckpt"];

  var BASE = path.join(process.env.LOCALAPPDATA || path.join(AS.node.os.homedir(), "AppData", "Local"), "Programs", "AudioSplitter");
  var E = (AS.engine = {
    base: BASE,
    py: path.join(BASE, "env", "Scripts", "python.exe"),
    uv: path.join(BASE, "uv", "uv.exe"),
    models: path.join(BASE, "models"),
    jobs: path.join(BASE, "jobs"),
    script: path.join(AS.extRoot, "engine", "splitter.py"),
    stateFile: path.join(BASE, "installed.json"),
    child: null
  });

  function mkdirp(d) { try { fs.mkdirSync(d, { recursive: true }); } catch (e) {} }
  function readJSON(p) { try { return JSON.parse(fs.readFileSync(p, "utf8")); } catch (e) { return null; } }

  E.state = function () {
    var st = readJSON(E.stateFile);
    if (!st || !fs.existsSync(E.py)) return { installed: false };
    st.installed = true;
    st.outdated = (st.deps || 0) < DEPS_VERSION;
    return st;
  };

  function uvEnv() {
    var env = Object.assign({}, process.env);
    env.UV_PYTHON_INSTALL_DIR = path.join(BASE, "python");
    env.UV_CACHE_DIR = path.join(BASE, "cache");
    env.UV_LINK_MODE = "copy";
    env.UV_NO_PROGRESS = "1";
    env.PYTHONIOENCODING = "utf-8";
    env.PYTHONUNBUFFERED = "1";
    return env;
  }

  // Corre un programa y manda cada línea (stdout y stderr) a onLine
  E.run = function (cmd, args, opts) {
    opts = opts || {};
    return new Promise(function (resolve) {
      var out = "", err = "";
      var child;
      try {
        child = cp.spawn(cmd, args, { cwd: opts.cwd || BASE, env: opts.env || uvEnv(), windowsHide: true });
      } catch (e) { return resolve({ code: -1, out: "", err: String(e) }); }
      if (opts.track) E.child = child;
      function feed(buf, isErr) {
        var s = buf.toString("utf8");
        if (isErr) err += s; else out += s;
        if (err.length > 200000) err = err.slice(-100000);
        if (opts.onLine) s.split(/[\r\n]+/).forEach(function (l) { if (l.trim()) opts.onLine(l, isErr); });
      }
      child.stdout.on("data", function (b) { feed(b, false); });
      child.stderr.on("data", function (b) { feed(b, true); });
      child.on("error", function (e) { resolve({ code: -1, out: out, err: err + "\n" + e.message }); });
      child.on("close", function (code) { if (opts.track) E.child = null; resolve({ code: code, out: out, err: err }); });
    });
  };

  function ps(command) {
    return E.run("powershell.exe", ["-NoProfile", "-ExecutionPolicy", "Bypass", "-Command", command]);
  }
  function q(p) { return "'" + String(p).replace(/'/g, "''") + "'"; }
  function findFile(dir, name) {
    var items = [];
    try { items = fs.readdirSync(dir); } catch (e) { return null; }
    for (var i = 0; i < items.length; i++) {
      var p = path.join(dir, items[i]);
      try {
        if (fs.statSync(p).isDirectory()) { var r = findFile(p, name); if (r) return r; }
        else if (items[i].toLowerCase() === name) return p;
      } catch (e) {}
    }
    return null;
  }

  // ---- Tarjeta de video ----
  // Regresa { nvidia, name, driver, vramGB, all: [nombres de todas las tarjetas] }
  E.detectGPU = async function () {
    var info = { nvidia: false, name: "", driver: 0, vramGB: 0, all: [] };
    var smi = await E.run("nvidia-smi", ["--query-gpu=name,driver_version,memory.total", "--format=csv,noheader,nounits"], { cwd: AS.node.os.tmpdir() });
    if (smi.code === 0 && smi.out.trim()) {
      var p = smi.out.trim().split(/\r?\n/)[0].split(",").map(function (x) { return x.trim(); });
      info.nvidia = true; info.name = p[0]; info.driver = parseFloat(p[1]) || 0; info.vramGB = Math.round((parseFloat(p[2]) || 0) / 102.4) / 10;
    }
    var ps = await E.run("powershell.exe", ["-NoProfile", "-Command", "(Get-CimInstance Win32_VideoController | Select-Object -ExpandProperty Name) -join '|'"], { cwd: AS.node.os.tmpdir() });
    if (ps.code === 0) info.all = ps.out.trim().split("|").filter(Boolean);
    if (!info.nvidia) info.name = info.all.filter(function (n) { return !/basic|virtual|remote|parsec|meta/i.test(n); })[0] || info.all[0] || "";
    return info;
  };
  // Qué versión de PyTorch conviene según la tarjeta y el driver de NVIDIA
  E.torchPlan = function (g) {
    if (!g.nvidia) return { cuda: false, why: "Sin tarjeta NVIDIA: se usará el procesador." };
    // Tarjetas muy viejas (Kepler: GTX 6xx/7xx) ya no las soporta PyTorch
    if (/\bGTX?\s*[67]\d\d\b|\bGT\s*\d{3}\b|Quadro\s*K\d/i.test(g.name)) return { cuda: false, why: "Tu tarjeta (" + g.name + ") es muy antigua para la IA: se usará el procesador." };
    // Maxwell/Pascal (GTX 9xx, 10xx) solo funcionan con la versión cu126
    var oldArch = /GTX?\s*(9\d\d|10\d\d)|Quadro\s*[MP]\d|TITAN\s*X\b|MX\s*\d{3}/i.test(g.name);
    if (!oldArch && (/RTX\s*50\d\d/i.test(g.name) || g.driver >= 570)) return { cuda: true, index: "cu128" };
    if (g.driver >= 528) return { cuda: true, index: "cu126" };
    if (g.driver >= 452) return { cuda: true, index: "cu118", why: "Driver de NVIDIA algo viejo: conviene actualizarlo." };
    return { cuda: false, why: "Driver de NVIDIA muy viejo (" + g.driver + "): se usará el procesador. Actualízalo para usar la tarjeta." };
  };
  // Espacio libre (GB) en el disco donde se instala el motor
  E.freeGB = async function () {
    var drive = (BASE.match(/^([A-Za-z]):/) || [])[1] || "C";
    var r = await E.run("powershell.exe", ["-NoProfile", "-Command", "[math]::Round((Get-PSDrive " + drive + ").Free/1GB,1)"], { cwd: AS.node.os.tmpdir() });
    var n = parseFloat(r.out);
    return isNaN(n) ? -1 : n;
  };

  E.installSteps = [
    { id: "uv", label: "Descargar el instalador" },
    { id: "py", label: "Instalar Python (privado, no toca tu sistema)" },
    { id: "gpu", label: "Revisar tu tarjeta de video" },
    { id: "torch", label: "Instalar PyTorch (lo más pesado, ~3 GB)" },
    { id: "sep", label: "Instalar el separador de audio" },
    { id: "test", label: "Probar el motor" },
    { id: "model", label: "Descargar el modelo de voz (~900 MB)" }
  ];

  // ui: { step(id, state), log(line) }
  E.install = async function (ui) {
    mkdirp(BASE); mkdirp(E.models); mkdirp(E.jobs);
    var env = uvEnv();
    var log = function (l) { ui.log(l); };
    var fail = function (id, msg) { ui.step(id, "fail"); throw new Error(msg); };

    // 1. uv
    ui.step("uv", "run");
    if (!fs.existsSync(E.uv)) {
      var zip = path.join(BASE, "uv.zip");
      var r = await E.run("curl.exe", ["-L", "--fail", "--silent", "--show-error", "-o", zip, UV_ZIP], { onLine: log });
      if (r.code !== 0) fail("uv", "No se pudo descargar uv. ¿Hay internet?\n" + r.err);
      r = await ps("Expand-Archive -Force -LiteralPath " + q(zip) + " -DestinationPath " + q(path.join(BASE, "uv_tmp")));
      if (r.code !== 0) fail("uv", "No se pudo descomprimir uv.\n" + r.err);
      var found = findFile(path.join(BASE, "uv_tmp"), "uv.exe");
      if (!found) fail("uv", "No encontré uv.exe dentro del zip.");
      mkdirp(path.dirname(E.uv));
      fs.copyFileSync(found, E.uv);
    }
    ui.step("uv", "ok");

    // 2. Python + entorno
    ui.step("py", "run");
    if (!fs.existsSync(E.py)) {
      var r2 = await E.run(E.uv, ["venv", path.join(BASE, "env"), "--python", PY_VERSION, "--python-preference", "only-managed"], { env: env, onLine: log });
      if (r2.code !== 0 || !fs.existsSync(E.py)) fail("py", "No se pudo crear el entorno de Python.\n" + r2.err.slice(-800));
    }
    ui.step("py", "ok");

    // 3. GPU
    ui.step("gpu", "run");
    var g = await E.detectGPU();
    var plan = E.torchPlan(g);
    var gpuName = plan.cuda ? g.name : "";
    log(g.nvidia ? "Tarjeta: " + g.name + " · " + g.vramGB + " GB · driver " + g.driver : "Tarjeta: " + (g.name || "no detectada"));
    if (plan.why) log(plan.why);
    ui.step("gpu", "ok");

    // 4. PyTorch
    ui.step("torch", "run");
    var targs = ["pip", "install", "--python", E.py, "torch"];
    if (plan.cuda) targs.push("--index-url", TORCH_INDEX + plan.index);
    var r4 = await E.run(E.uv, targs, { env: env, onLine: log });
    if (r4.code !== 0) fail("torch", "Falló la instalación de PyTorch.\n" + r4.err.slice(-800));
    ui.step("torch", "ok");

    // 5. audio-separator
    ui.step("sep", "run");
    var pkg = SEPARATOR_PKG.replace("==", gpuName ? "[gpu]==" : "[cpu]==");
    var r5 = await E.run(E.uv, ["pip", "install", "--python", E.py, pkg, "imageio-ffmpeg", "audioread"], { env: env, onLine: log });
    if (r5.code !== 0) fail("sep", "Falló la instalación del separador.\n" + r5.err.slice(-800));
    ui.step("sep", "ok");

    // 6. Prueba
    ui.step("test", "run");
    var st = await E.selftest();
    if (!st || !st.ok) fail("test", "El motor no pasó la prueba: " + JSON.stringify(st));
    if (gpuName && !st.cuda) log("Aviso: PyTorch no ve la tarjeta; funcionará, pero lento.");
    ui.step("test", "ok");

    // 7. Modelo principal
    ui.step("model", "run");
    var r7 = await E.run(E.py, ["-u", E.script, "--fetch"].concat(DEFAULT_MODELS).concat(["--models", E.models]), { env: env, onLine: log });
    if (r7.code !== 0) fail("model", "No se pudo descargar el modelo.\n" + r7.err.slice(-800));
    ui.step("model", "ok");

    var state = { deps: DEPS_VERSION, installedAt: new Date().toISOString(), gpu: st.gpu || g.name || "", cuda: !!st.cuda, torch: st.torch, separator: st.audio_separator };
    fs.writeFileSync(E.stateFile, JSON.stringify(state, null, 2));
    return state;
  };

  E.selftest = async function () {
    var r = await E.run(E.py, ["-u", E.script, "--selftest"]);
    var line = (r.out || "").split(/\r?\n/).filter(function (l) { return l.indexOf('"selftest"') >= 0; })[0];
    try { return JSON.parse(line); } catch (e) { return { ok: false, err: (r.err || "").slice(-500) }; }
  };

  // Corre un trabajo de separación. on(evento) recibe los eventos JSON del motor
  // y on({ev:"pct", p}) con el avance del paso actual.
  E.separate = function (job, on, opts) {
    opts = opts || {};
    mkdirp(E.jobs);
    job.models_dir = E.models;
    var jf = path.join(E.jobs, "job-" + Date.now() + ".json");
    fs.writeFileSync(jf, JSON.stringify(job), "utf8");
    var lastPct = -1;
    var env = uvEnv();
    if (opts.cpu) env.CUDA_VISIBLE_DEVICES = "-1";
    return E.run(E.py, ["-u", E.script, "--job", jf], {
      track: true,
      env: env,
      onLine: function (line, isErr) {
        if (!isErr && line.charAt(0) === "{") {
          try { on(JSON.parse(line)); } catch (e) {}
          return;
        }
        var m = line.match(/(\d{1,3})%\|/g);
        if (m) {
          var p = parseInt(m[m.length - 1], 10);
          if (p !== lastPct) { lastPct = p; on({ ev: "pct", p: p / 100 }); }
        }
      }
    }).then(function (r) {
      try { fs.unlinkSync(jf); } catch (e) {}
      return r;
    });
  };

  // ---- ffmpeg para medir niveles (no necesita el motor de IA) ----
  var ffCache = null;
  E.findFfmpeg = function () {
    if (ffCache && fs.existsSync(ffCache)) return ffCache;
    var c = [path.join(BASE, "env", "Scripts", "ffbin", "ffmpeg.exe"), path.join(BASE, "ffmpeg", "ffmpeg.exe")];
    try {
      var bdir = path.join(BASE, "env", "Lib", "site-packages", "imageio_ffmpeg", "binaries");
      fs.readdirSync(bdir).forEach(function (f) { if (/^ffmpeg.*\.exe$/i.test(f)) c.push(path.join(bdir, f)); });
    } catch (e) {}
    for (var i = 0; i < c.length; i++) if (fs.existsSync(c[i])) return (ffCache = c[i]);
    return null;
  };
  // Si no hay motor instalado, baja solo ffmpeg (~30 MB) desde PyPI
  E.ensureFfmpeg = async function (log) {
    var have = E.findFfmpeg();
    if (have) return have;
    var dir = path.join(BASE, "ffmpeg");
    mkdirp(dir);
    log && log("Descargando ffmpeg (una sola vez, ~30 MB)…");
    var r = await E.run("curl.exe", ["-sL", "--fail", "https://pypi.org/pypi/imageio-ffmpeg/json"], { cwd: dir });
    if (r.code !== 0) throw new Error("No pude consultar PyPI para descargar ffmpeg.");
    var url = "";
    try { (JSON.parse(r.out).urls || []).forEach(function (u) { if (/win_amd64\.whl$/.test(u.filename)) url = u.url; }); } catch (e) {}
    if (!url) throw new Error("No encontré ffmpeg para Windows.");
    var zip = path.join(dir, "ff.zip");
    r = await E.run("curl.exe", ["-L", "--fail", "-sS", "-o", zip, url], { cwd: dir });
    if (r.code !== 0) throw new Error("No se pudo descargar ffmpeg.");
    r = await ps("Expand-Archive -Force -LiteralPath " + q(zip) + " -DestinationPath " + q(path.join(dir, "x")));
    if (r.code !== 0) throw new Error("No se pudo descomprimir ffmpeg.");
    var exe = null;
    (function walk(d) {
      try { fs.readdirSync(d).forEach(function (f) { var p = path.join(d, f); if (fs.statSync(p).isDirectory()) walk(p); else if (/^ffmpeg.*\.exe$/i.test(f)) exe = p; }); } catch (e) {}
    })(path.join(dir, "x"));
    if (!exe) throw new Error("El paquete de ffmpeg no trae el ejecutable.");
    fs.copyFileSync(exe, path.join(dir, "ffmpeg.exe"));
    try { fs.unlinkSync(zip); } catch (e) {}
    return E.findFfmpeg();
  };
  // Mide el pico (dB) y el volumen percibido (LUFS) del tramo usado de un archivo
  E.measure = async function (file, tin, tout) {
    var ff = await E.ensureFfmpeg();
    var args = ["-hide_banner", "-nostats", "-nostdin"];
    if (tin > 0) args.push("-ss", tin.toFixed(4));
    args.push("-i", file);
    if (tout > tin) args.push("-t", (tout - tin).toFixed(4));
    args.push("-vn", "-map", "0:a:0", "-af", "ebur128=peak=true:framelog=quiet,volumedetect", "-f", "null", "-");
    var r = await E.run(ff, args, { cwd: AS.node.os.tmpdir() });
    var t = r.err || "";
    var pk = t.match(/max_volume:\s*(-?[\d.]+|-inf) dB/), lu = t.match(/I:\s*(-?[\d.]+|-inf) LUFS/), tp = t.match(/Peak:\s*(-?[\d.]+|-inf) dBFS/);
    var num = function (m) { return m && m[1] !== "-inf" ? parseFloat(m[1]) : null; };
    if (!pk) return { ok: false, err: (t.split(/\r?\n/).filter(Boolean).slice(-1)[0] || "sin audio") };
    return { ok: true, peak: num(pk), lufs: num(lu), truePeak: num(tp) };
  };

  E.cancel = function () {
    if (!E.child) return;
    try { cp.spawn("taskkill", ["/PID", String(E.child.pid), "/T", "/F"], { windowsHide: true }); } catch (e) {}
  };
})();
