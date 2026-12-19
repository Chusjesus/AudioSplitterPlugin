/* Audio Splitter — pestaña "Mezcla"
 * Nivela cada clip por tipo (voz, música, efectos, transiciones, ambiente) al pico que marcan las reglas,
 * aplica el EQ "Music" a la música y aprende de las secuencias que ya mezclaste tú.
 * El tipo sale de la etiqueta de Essential Sound (leída del .prproj guardado); si no hay, del nombre,
 * la pista o la duración.
 */
(function () {
  "use strict";
  var AS = window.AS, E = AS.engine;
  var fs = AS.node.fs, path = AS.node.path, zlib = require("zlib");
  var $ = function (id) { return document.getElementById(id); };
  var ui = function () { return AS.ui; };

  var ROLES = {
    dialog: { label: "Voz", color: "#FF7AB6", rule: -4 },
    music: { label: "Música", color: "#5EEAD4", rule: -10 },
    sfx: { label: "Efectos", color: "#FBBF24", rule: -14 },
    trans: { label: "Transiciones", color: "#FB923C", rule: -11 },
    amb: { label: "Ambiente", color: "#93C5FD", rule: -18 }
  };
  var ORDER = ["dialog", "music", "sfx", "trans", "amb"];
  // EQ "Music" de Chus: Graphic Equalizer (10 Bands), valores internos de Premiere
  var MUSIC_EQ = {
    "Accuracy": 0.12099699676037, "Gain": 0.5, "Range": 0.39240506291389,
    "EQ Band 1": 0.5, "EQ Band 2": 0.47857141494751, "EQ Band 3": 0.46428570151329, "EQ Band 4": 0.44999998807907,
    "EQ Band 5": 0.43571427464485, "EQ Band 6": 0.41428571939468, "EQ Band 7": 0.43571427464485,
    "EQ Band 8": 0.45714285969734, "EQ Band 9": 0.47857141494751, "EQ Band 10": 0.5
  };
  var LEARN_K = 6; // cuántos clips "pesan" tus reglas frente a lo aprendido

  var P = AS.store.get("mixSettings", null) || {};
  P.rules = P.rules || {};
  ORDER.forEach(function (r) { if (typeof P.rules[r] !== "number") P.rules[r] = ROLES[r].rule; });
  P.scope = P.scope || "selection";
  P.musicEq = P.musicEq !== undefined ? P.musicEq : true;
  P.useLearned = P.useLearned !== undefined ? P.useLearned : true;
  function save() { AS.store.set("mixSettings", P); }
  var L = AS.store.get("mixLearn", null) || { seqs: {} };
  function saveLearn() { AS.store.set("mixLearn", L); }

  var rows = [], info = null, busy = false, overrides = {}, active = false;

  // ---------------------------------------------------------- aprendizaje --
  function samplesFor(role) {
    var all = [];
    Object.keys(L.seqs).forEach(function (k) { (L.seqs[k].roles[role] || []).forEach(function (v) { all.push(v); }); });
    return all;
  }
  function median(a) { if (!a.length) return null; var s = a.slice().sort(function (x, y) { return x - y; }); var m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; }
  function learned(role) { var s = samplesFor(role); return { n: s.length, med: median(s) }; }
  function targetFor(role) {
    var rule = P.rules[role], l = learned(role);
    if (!P.useLearned || !l.n) return rule;
    return (rule * LEARN_K + l.med * l.n) / (LEARN_K + l.n);
  }

  // ---------------------------------------------------------- .prproj --
  // Lee la etiqueta de Essential Sound y la ganancia (G) de cada clip, por su nodeId
  function readProject(projectPath, nodeIds) {
    var out = {};
    if (!projectPath || !fs.existsSync(projectPath)) return out;
    var raw = fs.readFileSync(projectPath), x;
    try { x = zlib.gunzipSync(raw).toString("utf8"); } catch (e) { x = raw.toString("utf8"); }
    function block(tag, oid) {
      var s = x.indexOf("<" + tag + " ObjectID=\"" + oid + "\"");
      if (s < 0) return "";
      var e = x.indexOf("</" + tag + ">", s);
      return e < 0 ? "" : x.slice(s, e);
    }
    nodeIds.forEach(function (hex) {
      var dec = parseInt(hex, 16), idx = x.indexOf("<ID>" + dec + "</ID>");
      while (idx >= 0) {
        var s = x.lastIndexOf("<AudioClipTrackItem", idx), closed = x.lastIndexOf("</AudioClipTrackItem>", idx);
        if (s >= 0 && s > closed) {
          var e = x.indexOf("</AudioClipTrackItem>", idx), blk = x.slice(s, e), r = {};
          var tag = blk.match(/<ESP\.Tag>([^<]+)<\/ESP\.Tag>/);
          if (tag) r.tag = tag[1].toLowerCase();
          var sub = blk.match(/<SubClip ObjectRef="(\d+)"/);
          if (sub) {
            var sb = block("SubClip", sub[1]), cl = sb.match(/<Clip ObjectRef="(\d+)"/);
            if (cl) {
              var ab = block("AudioClip", cl[1]), g = ab.match(/<Gain>([-\d.eE+]+)<\/Gain>/);
              if (g && parseFloat(g[1]) > 0) r.gainDb = 20 * Math.log(parseFloat(g[1])) / Math.LN10;
            }
          }
          out[hex] = r;
          break;
        }
        idx = x.indexOf("<ID>" + dec + "</ID>", idx + 5);
      }
    });
    return out;
  }

  // ---------------------------------------------------------- tipo de cada clip --
  var KW = {
    dialog: /(^|[^a-z])(vo|voice|voz|dialog|dialogue|ugc|narr|narracion|talent|interview|entrevista|locucion)([^a-z]|$)/i,
    music: /(music|musica|song|cancion|bgm|soundtrack|^es_|artlist|epidemic|beat)/i,
    trans: /(whoosh|swoosh|swish|swipe|riser|transition|transicion|sweep|impact|hit|boom|zoom)/i,
    sfx: /(sfx|fx|click|pop|ding|bell|notif|foley|efecto)/i,
    amb: /(ambience|ambiente|^amb[_ -]|[_ -]amb([_ -.]|$)|room|atmos|crowd|street|calle|rain|lluvia|wind|viento|nature|naturaleza|cafe|bosque|forest|city|ciudad)/i
  };
  function tagToRole(t) {
    if (!t) return null;
    if (/dialog/.test(t)) return "dialog";
    if (/music/.test(t)) return "music";
    if (/sfx/.test(t)) return "sfx";
    if (/amb/.test(t)) return "amb";
    return null;
  }
  function nearCut(r, cuts) {
    for (var i = 0; i < cuts.length; i++) {
      var c = cuts[i];
      if (Math.abs(c - r.start) < 0.3 || Math.abs(c - r.end) < 0.3 || (c > r.start && c < r.end)) return true;
    }
    return false;
  }
  function classify(list, tags, cuts) {
    var trackVotes = {};
    list.forEach(function (r) {
      var t = tags[r.nodeId] || {};
      r.gainDb = t.gainDb || 0;
      var role = tagToRole(t.tag);
      if (role) { r.role = role; r.src = "Premiere"; (trackVotes[r.track] = trackVotes[r.track] || {})[role] = ((trackVotes[r.track] || {})[role] || 0) + 1; }
    });
    list.forEach(function (r) {
      if (!r.role) {
        var nm = r.name.replace(/\.[^.]+$/, "");
        if (KW.dialog.test(nm)) { r.role = "dialog"; r.src = "nombre"; }
        else if (KW.amb.test(nm)) { r.role = "amb"; r.src = "nombre"; }
        else if (KW.music.test(nm)) { r.role = "music"; r.src = "nombre"; }
        else if (KW.trans.test(nm) || KW.sfx.test(nm)) { r.role = "sfx"; r.src = "nombre"; }
        else if (trackVotes[r.track]) {
          var v = trackVotes[r.track], best = Object.keys(v).sort(function (a, b) { return v[b] - v[a]; })[0];
          r.role = best; r.src = "pista";
        } else {
          var d = r.end - r.start;
          if (d < 4) { r.role = "sfx"; r.src = "duración"; }
          else if (d > 25) { r.role = "music"; r.src = "duración"; }
          else { r.role = null; r.src = "?"; }
        }
      }
      // Transiciones: efectos con nombre de transición, o cortos y justo en un corte
      if (r.role === "sfx" && (KW.trans.test(r.name) || ((r.end - r.start) < 2 && nearCut(r, cuts)))) r.role = "trans";
      if (overrides[r.nodeId]) { r.role = overrides[r.nodeId]; r.src = "tú"; }
    });
  }

  function compute(r) {
    r.curPeak = r.peak != null ? r.peak + r.gainDb + r.levelDb : null;
    if (!r.role || r.peak == null) { r.newLevel = null; return; }
    r.target = targetFor(r.role);
    r.newLevel = r.target - r.peak - r.gainDb;
    r.change = r.newLevel - r.levelDb;
  }

  // ---------------------------------------------------------- render --
  function fmtDb(v) { return v == null ? "—" : (v > 0 ? "+" : v < 0 ? "−" : "") + Math.abs(v).toFixed(1); }
  function render() {
    var esc = ui().esc;
    ui().setSeg("mxScope", P.scope);
    $("mxEq").checked = P.musicEq;
    $("mxLearnUse").checked = P.useLearned;
    // Reglas
    $("mxRules").innerHTML = ORDER.map(function (r) {
      var l = learned(r), eff = targetFor(r);
      return '<div class="rule"><span class="dot" style="background:' + ROLES[r].color + '"></span><span class="rl">' + ROLES[r].label + "</span>" +
        '<span class="unit-input small"><input data-rule="' + r + '" type="text" inputmode="decimal" value="' + P.rules[r] + '"><span>dB</span></span>' +
        '<span class="lrn">' + (P.useLearned && l.n ? "→ " + fmtDb(eff) + " <small>(" + l.n + ")</small>" : "") + "</span></div>";
    }).join("");
    var nSeq = Object.keys(L.seqs).length, nClips = ORDER.reduce(function (a, r) { return a + samplesFor(r).length; }, 0);
    $("mxLearnInfo").textContent = nSeq ? "Ha aprendido de " + nSeq + (nSeq === 1 ? " secuencia" : " secuencias") + " (" + nClips + " clips)." : "Todavía no ha aprendido de ninguna secuencia.";

    // Lista
    var list = $("mxList"), sum = $("mxSummary");
    if (!rows.length) {
      sum.className = "clip-summary empty";
      sum.textContent = busy ? "Analizando…" : (P.scope === "selection" ? "Selecciona clips de audio y dale Analizar" : "Dale Analizar para revisar toda la secuencia");
      list.innerHTML = "";
    } else {
      var counts = {};
      rows.forEach(function (r) { counts[r.role || "?"] = (counts[r.role || "?"] || 0) + 1; });
      sum.className = "clip-summary";
      sum.innerHTML = ORDER.concat(["?"]).filter(function (r) { return counts[r]; }).map(function (r) {
        return '<span class="cnt"><i style="background:' + (ROLES[r] ? ROLES[r].color : "#6c6c78") + '"></i>' + (ROLES[r] ? ROLES[r].label : "Sin tipo") + " " + counts[r] + "</span>";
      }).join("");
      var sorted = rows.slice().sort(function (a, b) { return ORDER.indexOf(a.role) - ORDER.indexOf(b.role) || a.start - b.start; });
      list.innerHTML = sorted.slice(0, 40).map(function (r) {
        var col = r.role ? ROLES[r.role].color : "#6c6c78";
        var chg = r.newLevel == null ? (r.err ? '<span class="warn">' + esc(r.err) + "</span>" : r.role ? "…" : '<span class="warn">Elige el tipo</span>')
          : (Math.abs(r.change) < 0.1 ? '<span class="okc">Ya está en su nivel</span>' : "pico " + fmtDb(r.curPeak) + " → " + fmtDb(r.target) + " dB <b>(" + fmtDb(r.change) + ")</b>") +
            (r.newLevel != null && r.newLevel > 6.05 ? '<br><span class="warn">Necesita Volumen ' + fmtDb(r.newLevel) + " dB; Premiere llega a +6. El resto súbelo con G.</span>" : "") +
            (r.keyed ? ' <span class="eqb">· con keyframes: muevo todos igual</span>' : "");
        if (r.done) chg = r.warn ? '<span class="warn">' + esc(r.warn) + "</span>" : '<span class="okc">✓ Listo</span>';
        var eq = r.role === "music" && P.musicEq && !r.hasEq ? ' <span class="eqb">+ EQ Music</span>' : "";
        return '<li><button class="role" data-node="' + r.nodeId + '" style="--c:' + col + '" title="Detectado por: ' + esc(r.src || "") + '">' +
          (r.role ? ROLES[r.role].label : "¿Tipo?") + '</button><span class="nm" title="' + esc(r.name) + '">' + esc(r.name) + '</span><span class="ch">' + chg + eq + "</span></li>";
      }).join("") + (rows.length > 40 ? '<li class="more">y ' + (rows.length - 40) + " más</li>" : "");
    }
    var todo = rows.filter(function (r) { return r.newLevel != null && !r.done; }).length;
    $("mxAnalyze").disabled = busy;
    $("mxAnalyze").textContent = busy ? "Analizando…" : rows.length ? "Volver a analizar" : "Analizar";
    $("mxApply").disabled = busy || !todo;
    $("mxApply").textContent = todo ? "Nivelar " + todo + (todo === 1 ? " clip" : " clips") : "Nivelar";
    $("mxLearn").disabled = busy || !rows.some(function (r) { return r.role && r.curPeak != null; });
  }

  // ---------------------------------------------------------- acciones --
  async function analyze() {
    if (busy) return;
    busy = true; rows = []; $("mxResult").hidden = true; render();
    try {
      var r = await AS.hostJSON("AS_mixInfo(" + AS.jsStr(P.scope) + ")");
      if (!r || !r.ok) throw new Error(r && r.code === "no_sequence" ? "Abre una secuencia primero." : "Premiere no respondió.");
      info = r;
      if (!r.items.length) throw new Error(P.scope === "selection" ? "No hay clips de audio seleccionados." : "La secuencia no tiene audio.");
      if (!r.saved) ui().toast("No pude guardar el proyecto: las etiquetas nuevas quizá no se lean.", true);
      var tags = {};
      try { tags = readProject(r.projectPath, r.items.map(function (i) { return i.nodeId; })); } catch (e) {}
      rows = r.items;
      classify(rows, tags, r.cuts || []);
      render();
      // Medir con ffmpeg, 3 a la vez
      var i = 0;
      async function worker() {
        while (i < rows.length) {
          var row = rows[i++];
          try {
            var m = await E.measure(row.path, row["in"], row.out);
            if (m.ok && m.peak != null) { row.peak = m.peak; row.lufs = m.lufs; } else row.err = "sin audio que medir";
          } catch (e) { row.err = e.message || String(e); }
          compute(row); render();
        }
      }
      await Promise.all([worker(), worker(), worker()]);
    } catch (e) {
      ui().toast(e.message || String(e), true);
    }
    busy = false; render();
  }

  async function apply() {
    var items = rows.filter(function (r) { return r.newLevel != null && !r.done; }).map(function (r) {
      return { nodeId: r.nodeId, levelDb: Math.round(r.newLevel * 100) / 100, eq: r.role === "music" && P.musicEq && !r.hasEq };
    });
    if (!items.length || busy) return;
    busy = true; render();
    var res = await AS.hostJSON("AS_mixApply(" + AS.jsStr(JSON.stringify({ items: items, eq: MUSIC_EQ })) + ")");
    busy = false;
    var box = $("mxResult");
    if (!res || !res.ok) { box.innerHTML = "⚠ Premiere no respondió."; }
    else {
      var warns = 0;
      res.results.forEach(function (x) {
        rows.forEach(function (r) { if (r.nodeId === x.nodeId) { r.done = true; r.warn = x.warn; if (x.warn) warns++; } });
      });
      box.innerHTML = '<div class="done-head"><span class="ok-dot">' + (warns ? "!" : "✓") + "</span><span>" + res.results.length +
        (res.results.length === 1 ? " clip nivelado" : " clips nivelados") + (warns ? " · " + warns + " con aviso" : "") + "</span></div>" +
        '<p class="hint">Escúchalo. Si ajustas algo a mano, dale <b>Aprender de esta secuencia</b> para que la próxima vez lo haga como tú.</p>';
    }
    box.hidden = false;
    render();
  }

  // Guarda cómo quedó cada tipo en esta secuencia (reemplaza lo aprendido antes de esta misma secuencia)
  async function learn() {
    if (busy || !info) return;
    var key = (info.projectPath || "") + "::" + info.sequenceId;
    var roles = {};
    rows.forEach(function (r) {
      if (!r.role || r.peak == null || r.src === "?") return;
      (roles[r.role] = roles[r.role] || []).push(Math.round((r.peak + r.gainDb + r.levelDb) * 10) / 10);
    });
    if (!Object.keys(roles).length) { ui().toast("No hay clips con tipo para aprender.", true); return; }
    var replaced = !!L.seqs[key];
    L.seqs[key] = { at: Date.now(), name: info.sequence, roles: roles };
    var keys = Object.keys(L.seqs).sort(function (a, b) { return L.seqs[b].at - L.seqs[a].at; });
    keys.slice(60).forEach(function (k) { delete L.seqs[k]; }); // máximo 60 secuencias
    saveLearn();
    rows.forEach(compute);
    render();
    ui().toast((replaced ? "Actualicé lo aprendido de " : "Aprendí de ") + "“" + info.sequence + "”.");
  }

  // ---------------------------------------------------------- eventos --
  function bind() {
    $("mxScope").addEventListener("click", function (e) {
      var b = e.target.closest("button"); if (!b) return;
      P.scope = b.getAttribute("data-v"); save(); rows = []; render();
    });
    $("mxAnalyze").addEventListener("click", analyze);
    $("mxApply").addEventListener("click", apply);
    $("mxLearn").addEventListener("click", learn);
    $("mxEq").addEventListener("change", function () { P.musicEq = this.checked; save(); render(); });
    $("mxLearnUse").addEventListener("change", function () { P.useLearned = this.checked; save(); rows.forEach(compute); render(); });
    $("mxReset").addEventListener("click", function () {
      if (!Object.keys(L.seqs).length) return;
      L = { seqs: {} }; saveLearn(); rows.forEach(compute); render(); ui().toast("Borré lo aprendido. Vuelve a tus reglas.");
    });
    $("mxRules").addEventListener("change", function (e) {
      var inp = e.target.closest("input[data-rule]"); if (!inp) return;
      var v = parseFloat(String(inp.value).replace(",", "."));
      if (!isNaN(v) && v <= 0 && v >= -60) { P.rules[inp.getAttribute("data-rule")] = v; save(); }
      rows.forEach(compute); render();
    });
    $("mxList").addEventListener("click", function (e) {
      var b = e.target.closest(".role"); if (!b) return;
      var id = b.getAttribute("data-node"), r = rows.filter(function (x) { return x.nodeId === id; })[0];
      if (!r) return;
      var i = ORDER.indexOf(r.role), next = ORDER[(i + 1) % ORDER.length];
      overrides[id] = next; r.role = next; r.src = "tú"; r.done = false; compute(r); render();
    });
  }

  AS.mix = {
    activate: function () { if (active) return; active = true; render(); },
    deactivate: function () { active = false; },
    _test: { classify: classify, readProject: readProject, targetFor: targetFor }
  };
  bind();
  render();
})();
