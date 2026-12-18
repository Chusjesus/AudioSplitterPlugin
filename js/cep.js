/* Audio Splitter — puente con Premiere y Node */
(function () {
  "use strict";
  var AS = (window.AS = window.AS || {});

  AS.node = {
    fs: require("fs"),
    path: require("path"),
    os: require("os"),
    cp: require("child_process")
  };

  // Carpeta de la extensión (donde vive este index.html)
  AS.extRoot = (function () {
    try {
      var p = decodeURIComponent(window.location.pathname);
      if (/^\/[A-Za-z]:/.test(p)) p = p.slice(1); // /C:/... -> C:/...
      return AS.node.path.dirname(p).replace(/\//g, AS.node.path.sep);
    } catch (e) { return ""; }
  })();

  // Ejecuta ExtendScript y regresa una promesa
  AS.host = function (script) {
    return new Promise(function (resolve) {
      if (!window.__adobe_cep__) return resolve(null);
      window.__adobe_cep__.evalScript(script, function (res) { resolve(res); });
    });
  };
  AS.hostJSON = function (script) {
    return AS.host(script).then(function (r) {
      if (!r || r === "EvalScript error.") return { ok: false, msg: "Premiere no respondió (" + r + ")" };
      try { return JSON.parse(r); } catch (e) { return { ok: false, msg: String(r) }; }
    });
  };
  AS.jsStr = function (s) { return JSON.stringify(String(s)); };

  // Recarga host.jsx (así las actualizaciones aplican sin reiniciar Premiere)
  AS.reloadHost = function () {
    var p = AS.node.path.join(AS.extRoot, "jsx", "host.jsx").replace(/\\/g, "/");
    return AS.host("$.evalFile(" + AS.jsStr(p) + ")");
  };

  AS.openFolder = function (dir) {
    try {
      if (!AS.node.fs.existsSync(dir)) AS.node.fs.mkdirSync(dir, { recursive: true });
      AS.node.cp.spawn("explorer.exe", [dir], { detached: true, stdio: "ignore" }).unref();
    } catch (e) {}
  };

  AS.store = {
    get: function (k, d) { try { var v = localStorage.getItem("as." + k); return v === null ? d : JSON.parse(v); } catch (e) { return d; } },
    set: function (k, v) { try { localStorage.setItem("as." + k, JSON.stringify(v)); } catch (e) {} }
  };
})();
