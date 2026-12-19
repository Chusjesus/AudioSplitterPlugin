/* Audio Splitter — pestaña "Velocidad y tono"
 * Acelerar un clip sube el tono de la voz. Para compensar, el Pitch Shifter
 * se pone en ratio = 1 / velocidad (lo mismo que la calculadora de
 * theaudioarchive.com con Speed IPS: Current 1 -> Goal velocidad, pero en negativo).
 */
(function () {
  "use strict";
  var AS = window.AS;
  var $ = function (id) { return document.getElementById(id); };
  var ui = function () { return AS.ui; };

  var P = AS.store.get("speedSettings", null) || {};
  P.mode = P.mode || "fix";
  P.pct = P.pct || "108.16";
  P.dur = P.dur || "";
  P.high = P.high !== undefined ? P.high : true;
  P.recent = P.recent || [];
  function save() { AS.store.set("speedSettings", P); }

  var CHIPS = [105, 108, 110, 112, 115, 120, 125];
  var clips = [], fps = 30, busy = false, timer = null, active = false;

  // ---------------------------------------------------------- matemáticas --
  // Cuánto sube el tono una velocidad s, y cómo se escribe la compensación
  function shiftOf(s) {
    var cents = 1200 * Math.log(s) / Math.LN2;           // lo que sube (136 para 1.0816)
    var neg = -cents, st = neg < 0 ? Math.ceil(neg / 100) : Math.floor(neg / 100);
    var c = Math.round(neg - st * 100);
    if (Math.abs(c) === 100) { st += c > 0 ? 1 : -1; c = 0; }
    return { cents: cents, semis: cents / 100, compSt: st, compC: c, ratio: 1 / s };
  }
  function fmtComp(s) {
    var x = shiftOf(s);
    var sg = function (n) { return (n > 0 ? "+" : n < 0 ? "−" : "") + Math.abs(n); };
    return sg(x.compSt) + " st  " + sg(x.compC) + " c";
  }
  function fmtPct(s) { return (Math.round(s * 10000) / 100).toString() + " %"; }
  function parsePct(v) {
    v = String(v || "").replace(",", ".").replace("%", "").trim();
    var n = parseFloat(v);
    if (!(n > 0)) return null;
    return n > 3 ? n / 100 : n;   // 108.16 -> 1.0816 ; 1.0816 se queda
  }
  function parseDur(v) {
    v = String(v || "").trim().replace(",", ".");
    if (!v) return null;
    if (/[:;]/.test(v)) {
      var p = v.split(/[:;]/).map(function (x) { return parseInt(x, 10) || 0; });
      while (p.length < 4) p.unshift(0);
      return p[0] * 3600 + p[1] * 60 + p[2] + p[3] / Math.round(fps);
    }
    var n = parseFloat(v);
    return n > 0 ? n : null;
  }
  function inRange(s) { return s >= 0.5 && s <= 2; }

  // Velocidad que tendrá cada clip según el modo
  function targetSpeed(c) {
    if (P.mode === "fix") return c.speed;
    if (P.mode === "pct") return parsePct(P.pct);
    var T = parseDur(P.dur);
    if (!T) return null;
    var srcLen = (c.end - c.start) * c.speed;
    return srcLen / T;
  }
  function corrected(c) {
    return c.hasPitch && c.ratio && Math.abs(c.ratio - 1 / c.speed) < 0.002;
  }

  // ---------------------------------------------------------- render --
  function render() {
    var esc = ui().esc;
    ui().setSeg("spMode", P.mode);
    $("spFixPane").hidden = P.mode !== "fix";
    $("spPctPane").hidden = P.mode !== "pct";
    $("spDurPane").hidden = P.mode !== "dur";
    $("spHigh").checked = P.high;
    if (document.activeElement !== $("spPctIn")) $("spPctIn").value = P.pct;
    if (document.activeElement !== $("spDurIn")) $("spDurIn").value = P.dur;
    var chips = CHIPS.slice();
    P.recent.forEach(function (r) { if (chips.indexOf(r) < 0) chips.push(r); });
    $("spChips").innerHTML = chips.map(function (c) {
      return '<button data-p="' + c + '" class="' + (parsePct(P.pct) === c / 100 ? "on" : "") + '">' + c + " %</button>";
    }).join("");

    // Lista de clips
    var sum = $("spSummary"), list = $("spList");
    if (!clips.length) {
      sum.className = "clip-summary empty";
      sum.textContent = "Selecciona uno o más clips de audio en la timeline";
      list.innerHTML = "";
    } else {
      sum.className = "clip-summary";
      sum.innerHTML = "<b>" + clips.length + (clips.length === 1 ? " clip" : " clips") + "</b> de audio";
      var rows = clips.slice(0, 6).map(function (c) {
        var t = targetSpeed(c), st = "", cls = "";
        if (P.mode === "fix") {
          if (Math.abs(c.speed - 1) < 0.00005 && !c.hasPitch) { st = "Al 100 %: no necesita corrección"; }
          else if (corrected(c)) { st = "✓ Ya corregido (" + fmtComp(c.speed) + ")"; cls = "ok"; }
          else if (c.hasPitch) { st = "Tiene Pitch Shifter desajustado → " + fmtComp(c.speed); cls = "warn"; }
          else { st = "Se le pondrá Pitch Shifter " + fmtComp(c.speed); cls = "todo"; }
        } else if (!t) { st = P.mode === "dur" ? "Escribe la duración" : "Escribe la velocidad"; }
        else if (!inRange(t)) { st = "Quedaría a " + fmtPct(t) + ": fuera del rango del Pitch Shifter (50–200 %)"; cls = "warn"; }
        else {
          st = fmtPct(c.speed) + " → " + fmtPct(t) + " · Pitch " + fmtComp(t); cls = "todo";
          if (t < c.speed - 0.0001) { st += " · se alarga: puede chocar con el clip siguiente"; cls = "warn"; }
        }
        if (c.reversed) { st += " · en reversa"; }
        return '<li><span class="nm">' + esc(c.name) + '</span><span class="sp">' + fmtPct(c.speed) + '</span><span class="st ' + cls + '">' + st + "</span></li>";
      });
      if (clips.length > 6) rows.push('<li class="more">y ' + (clips.length - 6) + " más</li>");
      list.innerHTML = rows.join("");
    }

    // Cálculo como en la calculadora
    var calc = $("spCalc"), s = null;
    if (P.mode === "pct") s = parsePct(P.pct);
    if (P.mode === "dur" && clips.length === 1) s = targetSpeed(clips[0]);
    if (s) {
      var x = shiftOf(s);
      calc.hidden = false;
      calc.innerHTML = "Velocidad <b>" + s.toFixed(4) + "×</b> sube la voz <b>" + x.semis.toFixed(2) + " semitonos</b> (" + Math.round(x.cents) + " cents)" +
        '<span class="big">Pitch Shifter: ' + fmtComp(s) + "</span>" +
        (inRange(s) ? "" : '<span class="warn">El Pitch Shifter solo corrige entre 50 % y 200 %.</span>');
    } else calc.hidden = true;

    // Botón
    var b = $("spRun"), n = clips.length, ok = n > 0;
    if (P.mode !== "fix") ok = ok && clips.every(function (c) { var t = targetSpeed(c); return t && inRange(t); });
    b.disabled = busy || !ok;
    b.textContent = busy ? "Aplicando…" : !n ? "Selecciona clips de audio" :
      P.mode === "fix" ? "Corregir tono de " + n + (n === 1 ? " clip" : " clips") :
      P.mode === "pct" ? (parsePct(P.pct) ? "Poner a " + fmtPct(parsePct(P.pct)) + " y corregir " + n + (n === 1 ? " clip" : " clips") : "Escribe la velocidad") :
      (parseDur(P.dur) ? "Ajustar duración y corregir " + n + (n === 1 ? " clip" : " clips") : "Escribe la duración");
  }

  // ---------------------------------------------------------- Premiere --
  async function read(manual) {
    if (busy) return;
    var r = await AS.hostJSON("AS_speedSelection()");
    if (!r || !r.ok) {
      clips = [];
      if (manual) ui().toast(r && r.code === "no_sequence" ? "Abre una secuencia primero." : "No pude leer la selección.", true);
    } else {
      fps = r.fps || 30;
      var key = JSON.stringify(r.items), old = JSON.stringify(clips);
      if (key === old && !manual) return;
      clips = r.items;
    }
    render();
  }

  async function run() {
    if (busy || !clips.length) return;
    var items = clips.map(function (c) {
      var t = targetSpeed(c);
      return { nodeId: c.nodeId, speed: P.mode === "fix" ? null : Math.round(t * 1e6) / 1e6 };
    });
    if (P.mode === "pct") {
      var pc = Math.round(parsePct(P.pct) * 10000) / 100;
      if (CHIPS.indexOf(pc) < 0) { P.recent = [pc].concat(P.recent.filter(function (x) { return x !== pc; })).slice(0, 3); save(); }
    }
    busy = true; render();
    $("spResult").hidden = true;
    var res = await AS.hostJSON("AS_speedPitch(" + AS.jsStr(JSON.stringify({ items: items, highPrecision: P.high, fps: fps })) + ")");
    busy = false;
    var box = $("spResult");
    if (!res || !res.ok) {
      box.innerHTML = "⚠ Premiere no respondió: " + ui().esc(res && res.msg || "");
    } else {
      var good = res.results.filter(function (r) { return r.ok; }).length;
      var bad = res.results.filter(function (r) { return !r.ok; });
      box.innerHTML = '<div class="done-head"><span class="ok-dot">' + (bad.length ? "!" : "✓") + "</span><span>" +
        good + " de " + res.results.length + (res.results.length === 1 ? " clip listo" : " clips listos") + "</span></div>" +
        (bad.length ? '<ul class="problems">' + bad.slice(0, 5).map(function (r) {
          var c = clips.filter(function (x) { return x.nodeId === r.nodeId; })[0];
          return "<li>⚠ " + ui().esc((c ? c.name : "Clip") + ": " + r.msg) + "</li>";
        }).join("") + "</ul>" : "");
      // Actualiza la lista con lo que quedó
      res.results.forEach(function (r) {
        if (!r.info) return;
        for (var i = 0; i < clips.length; i++) if (clips[i].nodeId === r.nodeId) clips[i] = r.info;
      });
    }
    box.hidden = false;
    render();
  }

  // ---------------------------------------------------------- eventos --
  function bind() {
    $("spMode").addEventListener("click", function (e) {
      var b = e.target.closest("button"); if (!b) return;
      P.mode = b.getAttribute("data-v"); save(); $("spResult").hidden = true; render();
    });
    $("spChips").addEventListener("click", function (e) {
      var b = e.target.closest("button"); if (!b) return;
      P.pct = b.getAttribute("data-p"); save(); render();
    });
    $("spPctIn").addEventListener("input", function () { P.pct = this.value; save(); render(); });
    $("spDurIn").addEventListener("input", function () { P.dur = this.value; save(); render(); });
    $("spHigh").addEventListener("change", function () { P.high = this.checked; save(); });
    $("spRun").addEventListener("click", run);
    $("spRefresh").addEventListener("click", function () {
      var b = this; b.classList.remove("spin"); void b.offsetWidth; b.classList.add("spin");
      read(true);
    });
  }

  AS.speed = {
    activate: function () {
      if (active) return;
      active = true; render(); read(false);
      clearInterval(timer);
      timer = setInterval(function () { if (active && !busy && document.visibilityState !== "hidden") read(false); }, 1500);
    },
    deactivate: function () { active = false; clearInterval(timer); },
    _math: { shiftOf: shiftOf, fmtComp: fmtComp, parsePct: parsePct, parseDur: parseDur }
  };
  bind();
  render();
})();
// Si el panel abrió directo en esta pestaña
if (window.AS && AS.speed && !document.getElementById("speedTab").hidden) AS.speed.activate();
