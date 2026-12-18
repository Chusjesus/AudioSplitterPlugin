/* Audio Splitter — actualizaciones automáticas desde GitHub
 * Lee version.json de la rama principal y descarga el código como zip.
 * Si el repositorio es privado, usa un token guardado solo en esta PC
 * (%LOCALAPPDATA%\Programs\AudioSplitter\github-token.txt).
 */
(function () {
  "use strict";
  var AS = window.AS;
  var fs = AS.node.fs, path = AS.node.path, os = AS.node.os;

  var U = (AS.updater = {});

  U.localVersion = function () {
    try {
      var xml = fs.readFileSync(path.join(AS.extRoot, "CSXS", "manifest.xml"), "utf8");
      return (xml.match(/ExtensionBundleVersion="([^"]+)"/) || [])[1] || "0.0.0";
    } catch (e) { return "0.0.0"; }
  };

  U.config = function () {
    try { return JSON.parse(fs.readFileSync(path.join(AS.extRoot, "update.json"), "utf8")); }
    catch (e) { return {}; }
  };

  function tokenFile() { return path.join(AS.engine.base, "github-token.txt"); }
  U.hasToken = function () { try { return !!fs.readFileSync(tokenFile(), "utf8").trim(); } catch (e) { return false; } };
  U.saveToken = function (t) {
    fs.mkdirSync(AS.engine.base, { recursive: true });
    t = String(t || "").trim();
    if (t) fs.writeFileSync(tokenFile(), t, "utf8");
    else { try { fs.unlinkSync(tokenFile()); } catch (e) {} }
  };
  function token() { try { return fs.readFileSync(tokenFile(), "utf8").trim(); } catch (e) { return ""; } }

  function curlArgs(extra) {
    var a = ["-sL", "--fail", "--max-time", "120", "-H", "User-Agent: AudioSplitter", "-H", "X-GitHub-Api-Version: 2022-11-28"];
    var t = token();
    if (t) a.push("-H", "Authorization: Bearer " + t);
    return a.concat(extra);
  }
  function api(c, p) { return "https://api.github.com/repos/" + c.owner + "/" + c.repo + p; }

  U.newer = function (a, b) { // ¿a es más nueva que b?
    var pa = String(a).split(".").map(Number), pb = String(b).split(".").map(Number);
    for (var i = 0; i < 3; i++) {
      if ((pa[i] || 0) > (pb[i] || 0)) return true;
      if ((pa[i] || 0) < (pb[i] || 0)) return false;
    }
    return false;
  };

  // Regresa { configured, available, remote, notes, ref } o { error }
  U.check = async function () {
    var c = U.config();
    if (!c.owner || !c.repo) return { configured: false };
    var url = api(c, "/contents/version.json?ref=" + encodeURIComponent(c.branch || "main") + "&t=" + Date.now());
    var r = await AS.engine.run("curl.exe", curlArgs(["-H", "Accept: application/vnd.github.raw", url]), { cwd: os.tmpdir() });
    if (r.code !== 0) {
      return { configured: true, error: token() ? "No pude leer GitHub (¿el token sigue vigente?)" : "No pude leer GitHub. Si el repositorio es privado, guarda un token en Opciones avanzadas." };
    }
    var info;
    try { info = JSON.parse(r.out); } catch (e) { return { configured: true, error: "version.json no es válido" }; }
    AS.store.set("lastUpdateCheck", Date.now());
    return {
      configured: true,
      available: U.newer(info.version, U.localVersion()),
      remote: info.version,
      notes: info.notes || "",
      ref: info.ref || c.branch || "main"
    };
  };

  function q(p) { return "'" + String(p).replace(/'/g, "''") + "'"; }
  function findManifestDir(dir, depth) {
    if (fs.existsSync(path.join(dir, "CSXS", "manifest.xml"))) return dir;
    if (depth <= 0) return null;
    var items = [];
    try { items = fs.readdirSync(dir); } catch (e) { return null; }
    for (var i = 0; i < items.length; i++) {
      var p = path.join(dir, items[i]);
      try { if (fs.statSync(p).isDirectory()) { var r = findManifestDir(p, depth - 1); if (r) return r; } } catch (e) {}
    }
    return null;
  }

  function tail(t) { return String(t || "").trim().split(/\r?\n/).filter(Boolean).slice(-2).join(" "); }
  function bigEnough(f) { try { return fs.statSync(f).size > 1000; } catch (e) { return false; } }

  // Descarga probando varias direcciones y dos descargadores (curl y PowerShell)
  async function download(c, ref, dest, cwd) {
    var t = token(), errs = [];
    var urls = t
      ? [api(c, "/zipball/" + encodeURIComponent(ref))]
      : ["https://codeload.github.com/" + c.owner + "/" + c.repo + "/zip/refs/heads/" + encodeURIComponent(ref),
         api(c, "/zipball/" + encodeURIComponent(ref)),
         "https://github.com/" + c.owner + "/" + c.repo + "/archive/refs/heads/" + encodeURIComponent(ref) + ".zip"];
    for (var i = 0; i < urls.length; i++) {
      try { fs.unlinkSync(dest); } catch (e) {}
      var a = ["-L", "--fail", "-sS", "--retry", "2", "--connect-timeout", "20", "--max-time", "300", "-H", "User-Agent: AudioSplitter"];
      if (t && urls[i].indexOf("api.github.com") >= 0) a.push("-H", "Authorization: Bearer " + t);
      var r = await AS.engine.run("curl.exe", a.concat(["-o", dest, urls[i]]), { cwd: cwd });
      if (r.code === 0 && bigEnough(dest)) return;
      errs.push("curl (" + r.code + "): " + tail(r.err));
    }
    for (var j = 0; j < urls.length; j++) {
      try { fs.unlinkSync(dest); } catch (e) {}
      var hdr = "@{'User-Agent'='AudioSplitter'" + (t ? "; 'Authorization'='Bearer " + t.replace(/'/g, "") + "'" : "") + "}";
      var cmd = "$ProgressPreference='SilentlyContinue'; [Net.ServicePointManager]::SecurityProtocol=[Net.SecurityProtocolType]::Tls12; " +
        "Invoke-WebRequest -UseBasicParsing -Uri " + q(urls[j]) + " -OutFile " + q(dest) + " -Headers " + hdr;
      var r2 = await AS.engine.run("powershell.exe", ["-NoProfile", "-ExecutionPolicy", "Bypass", "-Command", cmd], { cwd: cwd });
      if (r2.code === 0 && bigEnough(dest)) return;
      errs.push("PowerShell: " + tail(r2.err));
    }
    throw new Error("No se pudo descargar la actualización. " + errs.slice(0, 1).concat(errs.slice(-1)).join(" | "));
  }

  // Descarga el código de GitHub y reemplaza los archivos del panel
  U.apply = async function (info) {
    var c = U.config();
    var tmp = path.join(os.tmpdir(), "audiosplitter_update_" + Date.now());
    fs.mkdirSync(tmp, { recursive: true });
    var zip = path.join(tmp, "update.zip");
    await download(c, info.ref || c.branch || "main", zip, tmp);
    var r;
    var out = path.join(tmp, "x");
    r = await AS.engine.run("powershell.exe", ["-NoProfile", "-ExecutionPolicy", "Bypass", "-Command",
      "Expand-Archive -Force -LiteralPath " + q(zip) + " -DestinationPath " + q(out)], { cwd: tmp });
    if (r.code !== 0) throw new Error("No se pudo descomprimir la actualización.");
    var src = findManifestDir(out, 3);
    if (!src) throw new Error("La actualización no trae un panel válido.");
    r = await AS.engine.run("powershell.exe", ["-NoProfile", "-ExecutionPolicy", "Bypass", "-Command",
      "Copy-Item -Recurse -Force -Path " + q(path.join(src, "*")) + " -Destination " + q(AS.extRoot)], { cwd: tmp });
    if (r.code !== 0) throw new Error("No se pudieron copiar los archivos nuevos.\n" + r.err);
    await AS.reloadHost();
    return true;
  };
})();
