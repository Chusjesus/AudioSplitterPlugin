/* Audio Splitter — interfaz */
(function () {
  "use strict";
  var AS = window.AS, E = AS.engine, U = AS.updater;
  var path = AS.node.path, fs = AS.node.fs, os = AS.node.os;
  var $ = function (id) { return document.getElementById(id); };

  // ---------------------------------------------------------- datos --
  var COLORS = {
    voz: "#FF7AB6", musica: "#5EEAD4", ruido: "#FBBF24", eco: "#93C5FD",
    bateria: "#F87171", bajo: "#A3E635", guitarra: "#FB923C", piano: "#D8B4FE", otros: "#94A3B8"
  };
  var LABEL = {
    voz: "Voz", musica: "Música", ruido: "Ruido", eco: "Eco y reverb",
    bateria: "Batería", bajo: "Bajo", guitarra: "Guitarra", piano: "Piano", otros: "Otros"
  };
  var MODES = {
    vm:    { name: "Voz + Música", desc: "Lo más común: la voz por un lado, todo lo demás por otro.", base: ["voz", "musica"], clean: true, musica: "Música y fondo" },
    full:  { name: "Video completo", desc: "Voz, música y efectos, ruido y eco, cada uno aparte.", base: ["voz", "musica", "ruido", "eco"], clean: false, musica: "Música y efectos" },
    "4s":  { name: "4 instrumentos", desc: "Voz, batería, bajo y otros.", base: ["voz", "bateria", "bajo", "otros"], clean: true },
    "6s":  { name: "6 instrumentos", desc: "Como el de 4, más guitarra y piano.", base: ["voz", "bateria", "bajo", "guitarra", "piano", "otros"], clean: true },
    clean: { name: "Solo limpiar voz", desc: "Quita ruido y eco sin separar música. Ideal para entrevistas.", base: ["voz"], clean: true, voz: "Voz limpia", wide: true }
  };
  var DEFAULT_KEEP = { vm: ["voz", "musica"], full: ["voz", "musica", "ruido", "eco"], "4s": ["voz", "bateria", "bajo", "otros"], "6s": ["voz", "bateria", "bajo", "guitarra", "piano", "otros"], clean: ["voz"] };

  var stored = AS.store.get("settings", null);
  var hadSettings = !!stored;          // quien ya usaba el panel antes de la v0.2 (Chus)
  var S = stored || {};
  S.mode = S.mode || "vm";
  S.keep = S.keep || JSON.parse(JSON.stringify(DEFAULT_KEEP));
  S.denoise = S.denoise || false;
  S.denoiseLevel = S.denoiseLevel || "normal";
  S.dereverb = !!S.dereverb;
  S.dest = S.dest || "timeline";
  S.mute = S.mute !== undefined ? S.mute : true;
  S.quality = S.quality || "normal";
  S.format = S.format || "wav";
  S.save = S.save || "project";          // project | source | custom
  S.customDirs = S.customDirs || {};     // carpeta elegida, por proyecto
  S.fixedDir = S.fixedDir || "";         // carpeta fija (asistente)
  S.forceCPU = !!S.forceCPU;
  if (S.tsMode === undefined) S.tsMode = hadSettings;
  if (S.setupDone === undefined) S.setupDone = hadSettings;
  if (!S.naming) S.naming = hadSettings
    ? { preset: "prefix", prefix: "GenAI_VO_AudioSplitter", template: "{clip}_{tipo}", lang: "en" }
    : { preset: "clip", prefix: "AudioSplitter", template: "{clip}_{tipo}", lang: "es" };
  function save() { AS.store.set("settings", S); }
  save();

  var clips = [];
  var busy = false, cancelled = false;
  var lastOutDir = "";
  var projectPath = "";
  var seqName = "";

  // ---------------------------------------------------------- utilidades --
  function esc(s) { return String(s).replace(/[&<>"]/g, function (c) { return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]; }); }
  function rgba(hex, a) {
    var n = parseInt(hex.slice(1), 16);
    return "rgba(" + (n >> 16 & 255) + "," + (n >> 8 & 255) + "," + (n & 255) + "," + a + ")";
  }
  function fmtDur(s) {
    s = Math.max(0, Math.round(s));
    var m = Math.floor(s / 60), r = s % 60;
    return m + ":" + (r < 10 ? "0" : "") + r;
  }
  var toastTimer = null;
  function toast(msg, bad) {
    var t = $("toast");
    t.textContent = msg; t.className = "toast" + (bad ? " bad" : ""); t.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { t.hidden = true; }, bad ? 9000 : 4200);
  }
  function safeName(s) { return String(s).replace(/[\\/:*?"<>|]+/g, " ").replace(/\s+/g, " ").trim().slice(0, 80) || "clip"; }

  // ---------------------------------------------------------- nombres --
  var PRESETS = { prefix: "{prefijo}_{tipo}_{n}", clip: "{clip}_{tipo}", clipn: "{clip}_{tipo}_{n}" };
  var TIPO_EJ = { en: ["Voice", "Music"], es: ["Voz", "Musica"] };
  function templateOf(n) {
    n = n || S.naming;
    return n.preset === "custom" ? (String(n.template || "").trim() || "{clip}_{tipo}") : PRESETS[n.preset] || PRESETS.clip;
  }
  function cleanTok(v) { return String(v || "").replace(/\.[A-Za-z0-9]{2,6}$/, "").replace(/[\\/:*?"<>|]+/g, "_").replace(/\s+/g, " ").trim(); }
  function today() { var d = new Date(); return d.getFullYear() + "-" + ("0" + (d.getMonth() + 1)).slice(-2) + "-" + ("0" + d.getDate()).slice(-2); }
  // Llena todo menos {tipo} y {n}, que los pone el motor
  function fillTemplate(tpl, clipName, n) {
    n = n || S.naming;
    var vals = {
      "{prefijo}": cleanTok(n.prefix) || "AudioSplitter",
      "{clip}": cleanTok(clipName) || "clip",
      "{proyecto}": cleanTok(projectPath ? path.basename(projectPath) : "") || "Proyecto",
      "{secuencia}": cleanTok(seqName) || "Secuencia",
      "{fecha}": today()
    };
    var out = tpl;
    Object.keys(vals).forEach(function (k) { out = out.split(k).join(vals[k]); });
    out = out.replace(/_{2,}/g, "_").replace(/^[_\s-]+|[_\s-]+$/g, "");
    if (out.indexOf("{tipo}") < 0) out += "_{tipo}";
    return out;
  }
  function tsActive() { return S.tsMode && !!tsScan().dir; }
  function nameTemplateFor(clipName) {
    if (tsActive()) {
      var ts = tsScan();
      return "GenAI_VO_AdobePodcast" + (ts.code ? "_" + ts.code.job + "_" + ts.code.brand : "") + "_{tipo}_{n}";
    }
    return fillTemplate(templateOf(), clipName);
  }
  function previewName(tpl, tipo, num) { return tpl.split("{tipo}").join(tipo).split("{n}").join(num || "001"); }
  function langFor() { return tsActive() ? "en" : (S.naming.lang || "es"); }

  // Stems disponibles según modo y limpieza
  function stemsFor(mode) {
    var m = MODES[mode], list = m.base.slice();
    if (m.clean && mode !== "clean") {
      if (S.denoise) list.push("ruido");
      if (S.dereverb) list.push("eco");
    }
    if (mode === "clean") {
      if (S.denoise || !S.dereverb) list.push("ruido");
      if (S.dereverb) list.push("eco");
    }
    return list;
  }
  function stemLabel(mode, k) {
    var m = MODES[mode];
    if (k === "musica" && m.musica) return m.musica;
    if (k === "voz" && m.voz) return m.voz;
    return LABEL[k];
  }
  function activeKeep() {
    var avail = stemsFor(S.mode);
    return (S.keep[S.mode] || []).filter(function (k) { return avail.indexOf(k) >= 0; });
  }

  // ---------------------------------------------------------- render --
  function renderModes() {
    var html = "";
    Object.keys(MODES).forEach(function (k) {
      var m = MODES[k];
      var bars = m.base.concat(k === "full" || k === "clean" ? ["ruido", "eco"] : []).map(function (s) {
        return '<i style="background:' + COLORS[s] + '"></i>';
      }).join("");
      html += '<button class="mode' + (S.mode === k ? " on" : "") + (m.wide ? " wide" : "") + '" data-mode="' + k + '">' +
        '<div class="bars">' + bars + "</div><b>" + m.name + "</b><small>" + m.desc + "</small></button>";
    });
    $("modes").innerHTML = html;
  }

  function renderStems() {
    var avail = stemsFor(S.mode), keep = activeKeep();
    $("stems").innerHTML = avail.map(function (k) {
      var c = COLORS[k];
      return '<button class="stem' + (keep.indexOf(k) >= 0 ? " on" : "") + '" data-stem="' + k + '" style="--c:' + c +
        ";--cbg:" + rgba(c, 0.15) + ";--cbd:" + rgba(c, 0.45) + '"><span class="sw"></span>' + stemLabel(S.mode, k) + "</button>";
    }).join("");
    var q = '<button data-q="voz">Solo voz</button>';
    if (avail.indexOf("musica") >= 0) q += '<button data-q="musica">Solo música</button>';
    q += '<button data-q="all">Todo</button>';
    $("quick").innerHTML = q;
  }

  function renderClean() {
    var m = MODES[S.mode];
    $("cleanBody").hidden = !m.clean;
    $("cleanIncluded").hidden = m.clean;
    $("optDenoise").checked = S.mode === "clean" ? (S.denoise || !S.dereverb) : S.denoise;
    $("optDereverb").checked = S.dereverb;
    $("denoiseLevelRow").hidden = !$("optDenoise").checked;
    setSeg("segDenoise", S.denoiseLevel);
  }

  function setSeg(id, v) {
    Array.prototype.forEach.call($(id).querySelectorAll("button"), function (b) { b.classList.toggle("on", b.getAttribute("data-v") === v); });
  }

  function renderDest() {
    setSeg("segDest", S.dest);
    setSeg("segQuality", S.quality);
    setSeg("segFormat", S.format);
    $("optMute").checked = S.mute;
    $("muteRow").hidden = S.dest !== "timeline";
    $("optCPU").checked = S.forceCPU;
    $("optTS").checked = S.tsMode;
  }

  function renderClips() {
    var sum = $("clipSummary"), list = $("clipList");
    if (!clips.length) {
      sum.className = "clip-summary empty";
      sum.textContent = "Selecciona uno o más clips en la timeline";
      list.innerHTML = "";
    } else {
      var total = clips.reduce(function (a, c) { return a + (c.out - c["in"]) / (Math.abs(c.speed) || 1); }, 0);
      sum.className = "clip-summary";
      sum.innerHTML = "<b>" + clips.length + (clips.length === 1 ? " clip" : " clips") + "</b> · " + fmtDur(total) + " de audio";
      var show = clips.slice(0, 4).map(function (c) {
        var a = c.type === "Audio";
        return '<li><span class="ct ' + (a ? "a" : "v") + '">' + (a ? "A" : "V") + '</span><span class="nm">' + esc(c.name) +
          '</span><span class="du">' + fmtDur((c.out - c["in"]) / (Math.abs(c.speed) || 1)) + "</span></li>";
      });
      if (clips.length > 4) show.push('<li class="more">y ' + (clips.length - 4) + " más</li>");
      var odd = clips.filter(function (c) { return Math.abs(c.speed - 1) > 0.001 || c.reversed; }).length;
      list.innerHTML = show.join("") + (odd ? '<div class="clip-warn">⚠ ' + odd + " clip(s) con velocidad cambiada: los stems salen a velocidad normal.</div>" : "");
    }
    updateRunButton();
    if (!$("main").hidden) renderSave();
  }

  function updateRunButton() {
    var keep = activeKeep();
    var b = $("runBtn");
    b.disabled = busy || !clips.length || !keep.length;
    var n = clips.length;
    $("runLabel").textContent = !n ? "Selecciona clips para separar" :
      !keep.length ? "Elige al menos un stem" :
      (S.mode === "clean" ? "Limpiar " : "Separar ") + n + (n === 1 ? " clip" : " clips");
  }

  // ---------------------------------------------------------- dónde guardar --
  function projKey() { return (projectPath || "(sin guardar)").toLowerCase(); }
  function projectRoot() {
    var ts = tsAudioDir();
    if (ts) return ts;
    return projectPath ? path.join(path.dirname(projectPath), "Audio Splitter")
                       : path.join(os.homedir(), "Documents", "Audio Splitter");
  }
  // Job de TubeScience: <job>\01_Project_Files\...\proyecto.prproj  ->  <job>\04_Audio\01_Production_Audio
  function findChild(dir, re) {
    try {
      var items = fs.readdirSync(dir);
      for (var i = 0; i < items.length; i++) {
        if (re.test(items[i]) && fs.statSync(path.join(dir, items[i])).isDirectory()) return path.join(dir, items[i]);
      }
    } catch (e) {}
    return "";
  }
  var tsCache = { key: null, dir: "", code: null };
  function tsScan() {
    if (!S.tsMode) return { key: projectPath, dir: "", code: null };
    if (tsCache.key === projectPath) return tsCache;
    tsCache = { key: projectPath, dir: "", code: null };
    if (!projectPath) return tsCache;
    var dir = path.dirname(projectPath), found = "", names = [path.basename(projectPath)];
    for (var up = 0; up < 5 && dir; up++) {
      names.push(path.basename(dir));
      var audio = findChild(dir, /^04[\s_-]*audio$/i);
      if (audio) { found = findChild(audio, /^01[\s_-]*production[\s_-]*audio$/i); if (found) break; }
      var parent = path.dirname(dir);
      if (parent === dir) break;
      dir = parent;
    }
    tsCache.dir = found;
    // Número de job y marca: "J1958_FRMDG_Upgrade_..." -> J1958 / FRMDG
    for (var i = 0; i < names.length && found; i++) {
      var m = names[i].match(/(?:^|[^A-Za-z0-9])(J\d{3,6})[\s_-]+([A-Za-z0-9]{2,12})/i) || names[i].match(/^(J\d{3,6})[\s_-]+([A-Za-z0-9]{2,12})/i);
      if (m) { tsCache.code = { job: m[1].toUpperCase(), brand: m[2].toUpperCase() }; break; }
    }
    return tsCache;
  }
  function tsAudioDir() { return tsScan().dir; }
  function customDir() { return S.customDirs[projKey()] || S.fixedDir || ""; }
  function renderSave() {
    setSeg("segSave", S.save);
    var el = $("savePath"), txt = "", missing = false;
    var isTS = S.save === "project" && !!tsAudioDir();
    if (S.save === "project") txt = projectRoot() + (projectPath ? "" : "  (guarda el proyecto primero)");
    else if (S.save === "source") txt = "La misma carpeta donde está cada clip original";
    else { txt = customDir(); if (!txt) { txt = "Elige una carpeta para este proyecto"; missing = true; } }
    el.textContent = txt;
    el.title = txt;
    el.className = "path" + (missing ? " missing" : S.save === "source" ? " note" : "");
    var ts = tsScan();
    $("tsBadge").hidden = !ts.dir;
    if (ts.dir) {
      $("tsBadge").innerHTML = "✓ Job de TubeScience" + (ts.code ? " <b>" + esc(ts.code.job) + " · " + esc(ts.code.brand) + "</b>" : " (no encontré el número de job en el nombre)") +
        "<small>Premiere: bin 04_Audio › 04_Voiceover" + (isTS ? " · Disco: 04_Audio › 01_Production_Audio" : "") + "</small>";
    }
    var sample = clips[0] ? clips[0].name : "Entrevista.mp4";
    $("namePreview").textContent = previewName(nameTemplateFor(sample), TIPO_EJ[langFor()][0]) + "." + S.format;
    $("nameHint").textContent = tsActive() ? "Job de TS: GenAI_VO_AdobePodcast_…" : previewName(fillTemplate(templateOf(), "Entrevista"), TIPO_EJ[S.naming.lang || "es"][0]);
    $("pickDir").hidden = S.save !== "custom";
    $("pickDir").textContent = customDir() ? "Cambiar" : "Elegir";
  }
  async function pickFolder() {
    var start = customDir() || (projectPath ? path.dirname(projectPath) : "");
    var picked = "";
    try {
      if (window.cep && window.cep.fs && window.cep.fs.showOpenDialogEx) {
        var r = window.cep.fs.showOpenDialogEx(false, true, "Elige dónde guardar los audios separados", start);
        if (r && r.data && r.data.length) picked = r.data[0];
        else if (r && r.err === 0) return ""; // canceló
      }
    } catch (e) {}
    if (!picked) {
      var h = await AS.hostJSON("AS_pickFolder(" + AS.jsStr(start) + ")");
      picked = h && h.ok ? h.path : "";
    }
    if (picked) {
      S.customDirs[projKey()] = picked; save();
      toast("Los audios de este proyecto se guardarán en: " + picked);
    }
    renderSave();
    return picked;
  }
  function outDirFor(c) {
    if (S.save === "source") return path.dirname(c.path);
    if (S.save === "custom") return customDir();
    return projectRoot();
  }
  async function refreshProject() {
    var info = await AS.hostJSON("AS_info()");
    if (info && info.ok && info.projectPath !== projectPath) { projectPath = info.projectPath || ""; renderSave(); }
  }

  function renderAll() { renderModes(); renderStems(); renderClean(); renderDest(); renderSave(); renderClips(); }

  // ---------------------------------------------------------- selección --
  var polling = null;
  async function readSelection(manual) {
    if (busy) return;
    var r = await AS.hostJSON("AS_selection()");
    if (!r || !r.ok) {
      clips = [];
      if (manual) toast(r && r.code === "no_sequence" ? "Abre una secuencia primero." : "No pude leer la selección.", true);
    } else {
      seqName = r.sequence || seqName;
      if (r.projectPath !== undefined && r.projectPath !== projectPath) { projectPath = r.projectPath; renderSave(); }
      var key = JSON.stringify(r.items.map(function (c) { return c.nodeId + c["in"] + c.out; }));
      if (key === JSON.stringify(clips.map(function (c) { return c.nodeId + c["in"] + c.out; })) && !manual) return;
      clips = r.items;
    }
    renderClips();
  }

  // ---------------------------------------------------------- separar --
  function setProgress(label, frac, clipText) {
    if (label) $("progStep").textContent = label;
    var p = Math.max(0, Math.min(1, frac || 0));
    $("progBar").style.width = (p * 100).toFixed(1) + "%";
    $("progPct").textContent = Math.round(p * 100) + "%";
    if (clipText !== undefined) $("progClip").textContent = clipText;
  }

  function showDock(which) {
    $("runIdle").hidden = which !== "idle";
    $("runBusy").hidden = which !== "busy";
    $("runDone").hidden = which !== "done";
  }

  async function run() {
    await readSelection(true);
    if (!clips.length || busy) return;
    var keep = activeKeep();
    if (!keep.length) return;
    busy = true; cancelled = false;
    updateRunButton();
    showDock("busy");
    setProgress("Preparando…", 0, "");

    await refreshProject();
    if (S.save === "custom" && !customDir()) {
      var picked = await pickFolder();
      if (!picked) { busy = false; showDock("idle"); updateRunButton(); toast("Elige una carpeta para guardar los audios."); return; }
    }
    var modeName = MODES[S.mode].name;
    var jobClips = clips.map(function (c, i) {
      return { id: i, name: c.name, path: c.path, "in": c["in"], out: c.out, outdir: outDirFor(c), name_template: nameTemplateFor(c.name) };
    });
    lastOutDir = jobClips[0].outdir;
    var cleanOn = $("optDenoise").checked;
    var job = {
      mode: S.mode, keep: keep,
      naming: { lang: langFor() },
      denoise: cleanOn ? S.denoiseLevel : "off",
      dereverb: S.dereverb,
      quality: S.quality, format: S.format,
      clips: jobClips
    };

    var N = jobClips.length, cur = 0, step = 0, nsteps = 1, pct = 0, stepLabel = "";
    var results = {}, problems = [];
    function refresh() {
      setProgress(stepLabel, (cur + (step + pct) / nsteps) / N, "Clip " + (cur + 1) + " de " + N + " · " + (jobClips[cur] ? jobClips[cur].name : ""));
    }

    var res = await E.separate(job, function (ev) {
      if (ev.ev === "start") { nsteps = ev.steps || 1; }
      else if (ev.ev === "clip") { cur = ev.i; step = 0; pct = 0; refresh(); }
      else if (ev.ev === "step") { step = ev.s; nsteps = ev.n; pct = 0; stepLabel = ev.label; refresh(); }
      else if (ev.ev === "download") { stepLabel = "Descargando modelo (solo la primera vez)…"; pct = 0; refresh(); }
      else if (ev.ev === "pct") { pct = ev.p; refresh(); }
      else if (ev.ev === "clip_done") { results[ev.i] = ev.files; }
      else if (ev.ev === "error") { problems.push((jobClips[ev.i] ? jobClips[ev.i].name : "Clip") + ": " + ev.msg); }
      else if (ev.ev === "fatal") { problems.push("Motor: " + ev.msg); }
    }, { cpu: S.forceCPU });

    if (cancelled) {
      busy = false; showDock("idle"); updateRunButton();
      toast("Cancelado.");
      return;
    }
    if (res.code !== 0 && !Object.keys(results).length && !problems.length) {
      problems.push("El motor se cerró (código " + res.code + "). " + (res.err || "").split(/\r?\n/).filter(Boolean).slice(-2).join(" "));
    }

    // Importar a Premiere
    var items = [];
    Object.keys(results).forEach(function (i) {
      var c = clips[i];
      items.push({
        nodeId: c.nodeId, name: c.name, start: c.start, end: c.end, track: c.track,
        binName: c.name.replace(/\.[^.]+$/, "") + " · " + modeName,
        files: results[i].map(function (f) { return { path: f.path, label: f.label }; })
      });
    });
    var placed = { imported: 0, placed: 0, problems: [] };
    if (items.length) {
      setProgress("Importando a Premiere…", 1);
      var payload = JSON.stringify({ toTimeline: S.dest === "timeline", muteOriginal: S.dest === "timeline" && S.mute, tsBins: tsActive(), items: items });
      placed = await AS.hostJSON("AS_place(" + AS.jsStr(payload) + ")");
      if (!placed || !placed.ok) { problems.push("Premiere: " + (placed && placed.msg)); placed = { imported: 0, placed: 0, problems: [] }; }
    }

    busy = false;
    var allProblems = problems.concat(placed.problems || []);
    $("doneText").textContent = placed.imported
      ? placed.imported + (placed.imported === 1 ? " pista lista" : " pistas listas") + (S.dest === "timeline" ? " · " + placed.placed + " en la timeline" : " en el proyecto")
      : "No salió ninguna pista";
    $("doneProblems").innerHTML = allProblems.slice(0, 5).map(function (p) { return "<li>⚠ " + esc(p) + "</li>"; }).join("");
    showDock("done");
    updateRunButton();
  }

  // ---------------------------------------------------------- motor --
  function showEngine(st) {
    var chip = $("engineChip");
    if (!st.installed) { chip.className = "chip-status bad"; $("engineText").textContent = "Motor no instalado"; return; }
    if (st.cuda) { chip.className = "chip-status ok"; $("engineText").textContent = (st.gpu || "GPU").replace(/NVIDIA GeForce /i, ""); }
    else { chip.className = "chip-status warn"; $("engineText").textContent = "Procesador"; }
    if (st.cuda && S.forceCPU) { chip.className = "chip-status warn"; $("engineText").textContent = "Procesador (forzado)"; }
    chip.title = "Motor listo · " + (st.gpu || "") + " · PyTorch " + (st.torch || "") + " · audio-separator " + (st.separator || "");
  }

  function showSetup(st) {
    $("setup").hidden = false; $("main").hidden = true; $("dock").hidden = true;
    if (st.installed && st.outdated) {
      $("setupTitle").textContent = "Hay que actualizar el motor";
      $("setupText").textContent = "Esta versión de Audio Splitter necesita librerías nuevas. Solo se descarga lo que cambió.";
      $("installBtn").textContent = "Actualizar motor";
    }
    $("setupSteps").innerHTML = E.installSteps.map(function (s) {
      return '<li id="st-' + s.id + '"><span class="st"></span>' + s.label + "</li>";
    }).join("");
    $("wizard").hidden = true;
    describeComputer();
    $("tabs").hidden = false;
    if (tab !== "split") applyTab();
  }
  async function describeComputer() {
    var el = $("gpuInfo");
    try {
      var g = await E.detectGPU(), plan = E.torchPlan(g), free = await E.freeGB();
      var html = "Tu tarjeta: <b>" + esc(g.name || "no detectada") + "</b>" + (g.vramGB ? " (" + g.vramGB + " GB)" : "") + "<br>";
      html += plan.cuda ? '<span class="good">✓ La IA usará tu tarjeta: va rápido.</span>'
                        : '<span class="meh">● La IA usará el procesador: funciona, pero más lento.</span>';
      if (plan.why && plan.cuda) html += '<br><span class="meh">' + esc(plan.why) + "</span>";
      if (!plan.cuda && plan.why) html += "<br><small>" + esc(plan.why) + "</small>";
      if (free >= 0 && free < 7) html += '<br><span class="meh">⚠ Solo tienes ' + free + " GB libres; se necesitan unos 6 GB.</span>";
      el.innerHTML = html;
    } catch (e) { el.textContent = ""; }
  }

  function showMain() {
    $("setup").hidden = true; $("wizard").hidden = true; $("main").hidden = false; $("dock").hidden = false;
    if (tab !== "split") { applyTab(); }
    $("tabs").hidden = false;
    renderAll();
    refreshProject();
    readSelection(false);
    clearInterval(polling);
    polling = setInterval(function () { if (!busy && document.visibilityState !== "hidden") readSelection(false); }, 1800);
  }

  async function install() {
    var btn = $("installBtn");
    btn.disabled = true; btn.textContent = "Instalando… no cierres Premiere";
    var logEl = $("setupLog"), lines = [];
    try {
      var st = await E.install({
        step: function (id, state) { var li = $("st-" + id); if (li) li.className = state; },
        log: function (l) { lines.push(l.slice(0, 200)); if (lines.length > 6) lines.shift(); logEl.textContent = lines.join("\n"); }
      });
      st.installed = true;
      showEngine(st);
      toast("¡Motor instalado! Ya puedes separar.");
      showMain();
    } catch (e) {
      btn.disabled = false; btn.textContent = "Reintentar";
      logEl.textContent = String(e.message || e).slice(0, 600);
      toast("La instalación se detuvo. Revisa el mensaje y reintenta.", true);
    }
  }

  // ---------------------------------------------------------- updates --
  var pendingUpdate = null;
  async function checkUpdates(manual) {
    var r = await U.check();
    if (!r.configured) { if (manual) toast("Las actualizaciones se activan cuando conectemos el repositorio de GitHub."); return; }
    if (r.error) { if (manual) toast(r.error, true); return; }
    if (r.available) {
      pendingUpdate = r;
      $("updVer").textContent = "v" + r.remote;
      $("updateBar").hidden = false;
      if (manual) toast("Versión " + r.remote + " disponible" + (r.notes ? ": " + r.notes : ""));
    } else if (manual) toast("Ya tienes la última versión (" + U.localVersion() + ").");
  }
  async function applyUpdate() {
    if (!pendingUpdate || busy) return;
    $("updBtn").disabled = true; $("updBtn").textContent = "Actualizando…";
    try {
      await U.apply(pendingUpdate);
      toast("Actualizado a " + pendingUpdate.remote + ". Recargando…");
      setTimeout(function () { location.reload(); }, 900);
    } catch (e) {
      $("updBtn").disabled = false; $("updBtn").textContent = "Actualizar";
      toast(e.message || String(e), true);
    }
  }

  function renderUpdHint() {
    var c = U.config();
    $("updHint").textContent = c.owner ? "Desde GitHub: " + c.owner + "/" + c.repo + (U.hasToken() ? " · con token" : "") : "Sin configurar";
    $("tokenInput").placeholder = U.hasToken() ? "Token guardado (pega otro para cambiarlo, vacío para borrar)" : "Token de GitHub (solo si el repo es privado)";
  }

  // ---------------------------------------------------------- asistente --
  var W = null, wStep = 1, wFromGear = false;
  function showWizard(fromGear) {
    wFromGear = !!fromGear;
    W = {
      save: S.save === "custom" && !S.fixedDir && S.customDirs[projKey()] ? "custom" : S.save,
      fixedDir: S.fixedDir || customDir(),
      naming: JSON.parse(JSON.stringify(S.naming)),
      dest: S.dest, mute: S.mute, format: S.format
    };
    wStep = 1;
    $("wizard").hidden = false; $("setup").hidden = true; $("main").hidden = true; $("dock").hidden = true;
    $("tabs").hidden = true; $("speedTab").hidden = true; $("mixTab").hidden = true;
    $("wizHello").hidden = wFromGear;
    $("wCancel").hidden = !wFromGear;
    $("wPrefix").value = W.naming.prefix || "";
    $("wTemplate").value = W.naming.template || "{clip}_{tipo}";
    renderWizard();
  }
  function setChoice(id, v) {
    Array.prototype.forEach.call($(id).querySelectorAll(".choice"), function (b) { b.classList.toggle("on", b.getAttribute("data-v") === v); });
  }
  function renderWizard() {
    Array.prototype.forEach.call(document.querySelectorAll(".wiz-step"), function (el) { el.hidden = +el.getAttribute("data-step") !== wStep; });
    Array.prototype.forEach.call($("wizDots").children, function (d, i) { d.classList.toggle("on", i < wStep); });
    $("wizKicker").textContent = (wFromGear ? "Configuración" : "Bienvenido") + " · " + wStep + " de 3";
    $("wBack").style.display = wStep > 1 ? "" : "none";
    $("wNext").textContent = wStep < 3 ? "Siguiente" : (wFromGear ? "Guardar" : "Listo, empezar");
    // Paso 1
    setChoice("wSave", W.save);
    $("wFixedLine").hidden = W.save !== "custom";
    $("wFixedPath").textContent = W.fixedDir || "Ninguna carpeta elegida";
    $("wFixedPath").className = "path" + (W.fixedDir ? "" : " missing");
    $("wPick").textContent = W.fixedDir ? "Cambiar" : "Elegir";
    // Paso 2
    setChoice("wName", W.naming.preset);
    setSeg("wLang", W.naming.lang || "es");
    $("wPrefixRow").hidden = W.naming.preset !== "prefix";
    $("wCustomRow").hidden = W.naming.preset !== "custom";
    var t = TIPO_EJ[W.naming.lang || "es"];
    var ex = function (preset) { return "<code>" + esc(previewName(fillTemplate(PRESETS[preset], "Entrevista.mp4", W.naming), t[0])) + ".wav</code>"; };
    $("exPrefix").innerHTML = ex("prefix");
    $("exClip").innerHTML = ex("clip");
    $("exClipn").innerHTML = ex("clipn");
    var tpl = fillTemplate(templateOf(W.naming), "Entrevista.mp4", W.naming);
    var html = "Así se van a llamar, por ejemplo:<br><code>" + esc(previewName(tpl, t[0], "001")) + ".wav</code><br><code>" +
      esc(previewName(tpl, t[1], tpl.indexOf("{n}") >= 0 ? "001" : "")) + ".wav</code>";
    if (W.naming.preset === "custom" && templateOf(W.naming).indexOf("{tipo}") < 0) html += '<br><span class="warn">Le agrego el tipo al final para que los archivos no se encimen.</span>';
    if (tpl.indexOf("{n}") < 0) html += "<br><small>Si ya existe un archivo igual, se le agrega (2), (3)…</small>";
    $("wPreview").innerHTML = html;
    // Paso 3
    setChoice("wDest", W.dest);
    $("wMuteRow").hidden = W.dest !== "timeline";
    $("wMute").checked = W.mute;
    setSeg("wFormat", W.format);
  }
  async function wizardPick() {
    var picked = "";
    try {
      if (window.cep && window.cep.fs && window.cep.fs.showOpenDialogEx) {
        var r = window.cep.fs.showOpenDialogEx(false, true, "Elige la carpeta para tus audios separados", W.fixedDir || "");
        if (r && r.data && r.data.length) picked = r.data[0];
        else if (r && r.err === 0) return;
      }
    } catch (e) {}
    if (!picked) { var h = await AS.hostJSON("AS_pickFolder(" + AS.jsStr(W.fixedDir || "") + ")"); picked = h && h.ok ? h.path : ""; }
    if (picked) { W.fixedDir = picked; renderWizard(); }
  }
  function wizardNext() {
    if (wStep === 1 && W.save === "custom" && !W.fixedDir) { toast("Elige la carpeta, o escoge otra opción."); return wizardPick(); }
    if (wStep === 2) {
      W.naming.prefix = $("wPrefix").value.trim() || "AudioSplitter";
      W.naming.template = $("wTemplate").value.trim() || "{clip}_{tipo}";
    }
    if (wStep < 3) { wStep++; renderWizard(); return; }
    // Guardar
    S.save = W.save;
    if (W.save === "custom") S.fixedDir = W.fixedDir;
    S.naming = W.naming;
    S.dest = W.dest; S.mute = W.mute; S.format = W.format;
    S.setupDone = true;
    save();
    toast(wFromGear ? "Configuración guardada." : "¡Listo! Configuración guardada.");
    var st = E.state();
    $("wizard").hidden = true;
    if (!st.installed || st.outdated) showSetup(st); else showMain();
  }
  function bindWizard() {
    $("wSave").addEventListener("click", function (e) {
      var b = e.target.closest(".choice"); if (!b) return;
      W.save = b.getAttribute("data-v"); renderWizard();
      if (W.save === "custom" && !W.fixedDir) wizardPick();
    });
    $("wPick").addEventListener("click", wizardPick);
    $("wName").addEventListener("click", function (e) {
      var b = e.target.closest(".choice"); if (!b) return;
      W.naming.preset = b.getAttribute("data-v"); renderWizard();
      if (W.naming.preset === "prefix") $("wPrefix").focus();
      if (W.naming.preset === "custom") $("wTemplate").focus();
    });
    $("wPrefix").addEventListener("input", function () { W.naming.prefix = this.value; renderWizard(); });
    $("wTemplate").addEventListener("input", function () { W.naming.template = this.value; renderWizard(); });
    $("wTokens").addEventListener("click", function (e) {
      var b = e.target.closest("button"); if (!b) return;
      var inp = $("wTemplate"), tok = b.getAttribute("data-t");
      var v = inp.value, a = inp.selectionStart != null ? inp.selectionStart : v.length, z = inp.selectionEnd != null ? inp.selectionEnd : v.length;
      var sep = a > 0 && !/[_\s-]$/.test(v.slice(0, a)) ? "_" : "";
      inp.value = v.slice(0, a) + sep + tok + v.slice(z);
      inp.focus(); inp.selectionStart = inp.selectionEnd = a + sep.length + tok.length;
      W.naming.template = inp.value; renderWizard();
    });
    $("wLang").addEventListener("click", function (e) {
      var b = e.target.closest("button"); if (!b) return;
      W.naming.lang = b.getAttribute("data-v"); renderWizard();
    });
    $("wDest").addEventListener("click", function (e) {
      var b = e.target.closest(".choice"); if (!b) return;
      W.dest = b.getAttribute("data-v"); renderWizard();
    });
    $("wMute").addEventListener("change", function () { W.mute = this.checked; });
    $("wFormat").addEventListener("click", function (e) {
      var b = e.target.closest("button"); if (!b) return;
      W.format = b.getAttribute("data-v"); renderWizard();
    });
    $("wBack").addEventListener("click", function () { if (wStep > 1) { wStep--; renderWizard(); } });
    $("wNext").addEventListener("click", wizardNext);
    $("wCancel").addEventListener("click", function () {
      var st = E.state();
      $("wizard").hidden = true;
      if (!st.installed || st.outdated) showSetup(st); else showMain();
    });
  }

  // ---------------------------------------------------------- eventos --
  function bind() {
    $("modes").addEventListener("click", function (e) {
      var b = e.target.closest(".mode"); if (!b) return;
      S.mode = b.getAttribute("data-mode"); save();
      renderModes(); renderStems(); renderClean(); updateRunButton();
    });
    $("stems").addEventListener("click", function (e) {
      var b = e.target.closest(".stem"); if (!b) return;
      var k = b.getAttribute("data-stem"), keep = activeKeep(), i = keep.indexOf(k);
      if (i >= 0) keep.splice(i, 1); else keep.push(k);
      S.keep[S.mode] = keep; save(); renderStems(); updateRunButton();
    });
    $("quick").addEventListener("click", function (e) {
      var b = e.target.closest("button"); if (!b) return;
      var q = b.getAttribute("data-q");
      S.keep[S.mode] = q === "all" ? stemsFor(S.mode) : [q];
      save(); renderStems(); updateRunButton();
    });
    $("optDenoise").addEventListener("change", function () {
      S.denoise = this.checked;
      if (S.mode === "clean" && !S.denoise && !S.dereverb) { S.dereverb = true; toast("En este modo hay que dejar al menos una limpieza activa."); }
      save(); renderClean(); renderStems(); updateRunButton();
    });
    $("optDereverb").addEventListener("change", function () {
      S.dereverb = this.checked; save(); renderClean(); renderStems(); updateRunButton();
    });
    function segBind(id, key, after) {
      $(id).addEventListener("click", function (e) {
        var b = e.target.closest("button"); if (!b) return;
        S[key] = b.getAttribute("data-v"); save(); setSeg(id, S[key]); if (after) after();
      });
    }
    segBind("segDenoise", "denoiseLevel");
    segBind("segDest", "dest", renderDest);
    segBind("segQuality", "quality");
    segBind("segFormat", "format", renderSave);
    $("optMute").addEventListener("change", function () { S.mute = this.checked; save(); });
    $("optCPU").addEventListener("change", function () {
      S.forceCPU = this.checked; save(); showEngine(E.state());
      toast(S.forceCPU ? "Usará solo el procesador (más lento, pero sin errores de tarjeta)." : "Volverá a usar tu tarjeta de video.");
    });
    $("optTS").addEventListener("change", function () { S.tsMode = this.checked; save(); tsCache.key = null; renderSave(); });
    $("reconfigBtn").addEventListener("click", function () { showWizard(true); });
    $("gearBtn").addEventListener("click", function () { if (!busy) showWizard(true); });
    $("refreshBtn").addEventListener("click", function () {
      var b = this; b.classList.remove("spin"); void b.offsetWidth; b.classList.add("spin");
      readSelection(true);
    });
    $("runBtn").addEventListener("click", run);
    $("cancelBtn").addEventListener("click", function () { cancelled = true; E.cancel(); $("progStep").textContent = "Cancelando…"; });
    $("doneOk").addEventListener("click", function () { showDock("idle"); readSelection(true); });
    $("doneOpen").addEventListener("click", function () { if (lastOutDir) AS.openFolder(lastOutDir); });
    $("openOutBtn").addEventListener("click", function () {
      if (S.save === "project") return AS.openFolder(projectRoot());
      if (S.save === "custom") return customDir() ? AS.openFolder(customDir()) : pickFolder();
      if (lastOutDir) return AS.openFolder(lastOutDir);
      if (clips.length) return AS.openFolder(path.dirname(clips[0].path));
      toast("Selecciona un clip para saber cuál es su carpeta.");
    });
    $("segSave").addEventListener("click", function (e) {
      var b = e.target.closest("button"); if (!b) return;
      S.save = b.getAttribute("data-v"); save(); renderSave();
      if (S.save === "custom" && !customDir()) pickFolder();
    });
    $("pickDir").addEventListener("click", function () { pickFolder(); });
    $("openModelsBtn").addEventListener("click", function () { AS.openFolder(E.base); });
    $("installBtn").addEventListener("click", install);
    $("checkUpd").addEventListener("click", function () { checkUpdates(true); });
    $("updBtn").addEventListener("click", applyUpdate);
    $("tokenSave").addEventListener("click", function () {
      var v = $("tokenInput").value;
      try { U.saveToken(v); } catch (e) { toast("No pude guardar el token.", true); return; }
      $("tokenInput").value = "";
      renderUpdHint();
      if (v.trim()) { toast("Token guardado solo en esta PC. Revisando…"); checkUpdates(true); }
      else toast("Token borrado.");
    });
    $("engineChip").addEventListener("click", async function () {
      var st = E.state();
      if (!st.installed) return;
      $("engineText").textContent = "Probando…";
      var t = await E.selftest();
      if (t && t.ok) { st.cuda = t.cuda; st.gpu = t.gpu; st.torch = t.torch; st.separator = t.audio_separator; showEngine(st); toast(t.cuda ? "Motor listo en " + t.gpu + " (" + t.vram_gb + " GB)." : "Motor listo, usando el procesador."); }
      else { showEngine(st); toast("El motor no respondió bien. Prueba reinstalarlo.", true); }
    });
  }

  // ---------------------------------------------------------- pestañas --
  var tab = AS.store.get("tab", "split");
  function showSplit() {
    var st = E.state();
    if (!st.installed || st.outdated) showSetup(st); else showMain();
  }
  function applyTab() {
    var wizardOpen = !$("wizard").hidden;
    $("tabs").hidden = wizardOpen;
    Array.prototype.forEach.call($("tabs").querySelectorAll("button"), function (b) { b.classList.toggle("on", b.getAttribute("data-tab") === tab); });
    if (wizardOpen) { $("speedTab").hidden = true; $("mixTab").hidden = true; return; }
    var other = { speed: "speedTab", mix: "mixTab" };
    Object.keys(other).forEach(function (k) {
      $(other[k]).hidden = tab !== k;
      var mod = k === "speed" ? AS.speed : AS.mix;
      if (mod) { if (tab === k) mod.activate(); else mod.deactivate(); }
    });
    if (other[tab]) { $("setup").hidden = true; $("main").hidden = true; $("dock").hidden = true; }
  }
  AS.ui = { toast: toast, esc: esc, setSeg: setSeg, isBusy: function () { return busy; } };

  // ---------------------------------------------------------- inicio --
  async function init() {
    $("verTag").textContent = U.localVersion();
    renderUpdHint();
    await AS.reloadHost();
    bind();
    bindWizard();
    $("tabs").addEventListener("click", function (e) {
      var b = e.target.closest("button"); if (!b) return;
      tab = b.getAttribute("data-tab"); AS.store.set("tab", tab);
      if (tab === "split") showSplit();
      applyTab();
    });
    Array.prototype.forEach.call(document.querySelectorAll(".verTag2"), function (el) { el.textContent = U.localVersion(); });
    var st = E.state();
    showEngine(st);
    if (!S.setupDone) showWizard(false);
    else if (!st.installed || st.outdated) showSetup(st);
    else showMain();
    applyTab();
    var last = AS.store.get("lastUpdateCheck", 0);
    if (Date.now() - last > 6 * 3600 * 1000) setTimeout(function () { checkUpdates(false); }, 2500);
  }
  init();
})();
