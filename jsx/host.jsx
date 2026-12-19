// Audio Splitter — lado de Premiere (ExtendScript, ES3)
// Layon Studio · VibeCoded by Chus with Claude Opus 5.5

var AS_VERSION = "0.4.0";

// ---------- JSON mínimo (ExtendScript no siempre trae JSON) ----------
function AS_q(s) {
    s = String(s);
    var out = '"';
    for (var i = 0; i < s.length; i++) {
        var c = s.charAt(i), code = s.charCodeAt(i);
        if (c === '"') out += '\\"';
        else if (c === "\\") out += "\\\\";
        else if (c === "\n") out += "\\n";
        else if (c === "\r") out += "\\r";
        else if (c === "\t") out += "\\t";
        else if (code < 32) out += "\\u" + ("000" + code.toString(16)).slice(-4);
        else out += c;
    }
    return out + '"';
}
function AS_str(v) {
    if (v === null || v === undefined) return "null";
    var t = typeof v;
    if (t === "number") return isFinite(v) ? String(v) : "null";
    if (t === "boolean") return v ? "true" : "false";
    if (t === "string") return AS_q(v);
    if (v instanceof Array) {
        var a = [];
        for (var i = 0; i < v.length; i++) a.push(AS_str(v[i]));
        return "[" + a.join(",") + "]";
    }
    var p = [];
    for (var k in v) if (v.hasOwnProperty(k)) p.push(AS_q(k) + ":" + AS_str(v[k]));
    return "{" + p.join(",") + "}";
}
function AS_parse(s) { try { return eval("(" + s + ")"); } catch (e) { return null; } }
function AS_err(code, msg) { return AS_str({ ok: false, code: code, msg: msg || code }); }
function AS_norm(p) { return String(p || "").replace(/\\/g, "/").toLowerCase(); }

// ---------- Info del proyecto ----------
function AS_info() {
    var proj = app.project;
    var seq = proj ? proj.activeSequence : null;
    return AS_str({
        ok: true,
        version: AS_VERSION,
        projectPath: proj ? String(proj.path || "") : "",
        projectName: proj ? String(proj.name || "") : "",
        sequence: seq ? String(seq.name) : ""
    });
}

// Abre el selector de carpetas de Windows
function AS_pickFolder(start) {
    var f = null;
    try {
        var base = start ? new Folder(start) : null;
        f = (base && base.exists) ? base.selectDlg("Elige dónde guardar los audios separados") : Folder.selectDialog("Elige dónde guardar los audios separados");
    } catch (e) {}
    return AS_str({ ok: !!f, path: f ? String(f.fsName) : "" });
}

// Busca en qué pista de audio está un clip (por nodeId)
function AS_audioTrackOf(seq, nodeId) {
    for (var t = 0; t < seq.audioTracks.numTracks; t++) {
        var clips = seq.audioTracks[t].clips;
        for (var c = 0; c < clips.numItems; c++) {
            if (clips[c].nodeId === nodeId) return t;
        }
    }
    return -1;
}

// ---------- Selección en la timeline ----------
function AS_selection() {
    var seq = app.project.activeSequence;
    if (!seq) return AS_err("no_sequence", "Abre una secuencia");
    var sel;
    try { sel = seq.getSelection(); } catch (e) { return AS_err("no_selection", String(e)); }
    var byKey = {}, order = [];
    for (var i = 0; i < sel.length; i++) {
        var t = sel[i];
        if (!t || !t.projectItem) continue;
        var mt = String(t.mediaType || "");
        if (mt !== "Audio" && mt !== "Video") continue;
        var path = "";
        try { path = t.projectItem.getMediaPath(); } catch (e1) {}
        if (!path) continue; // gráficos, secuencias anidadas, etc.
        var speed = 1;
        try { speed = t.getSpeed(); } catch (e2) {}
        var rev = false;
        try { rev = t.isSpeedReversed() ? true : false; } catch (e3) {}
        var item = {
            nodeId: String(t.nodeId),
            name: String(t.name),
            path: String(path),
            type: mt,
            "in": t.inPoint.seconds,
            out: t.outPoint.seconds,
            start: t.start.seconds,
            end: t.end.seconds,
            track: mt === "Audio" ? AS_audioTrackOf(seq, t.nodeId) : -1,
            speed: speed,
            reversed: rev
        };
        // Un clip de video y su audio vinculado cuentan como uno; preferimos el de audio
        var key = AS_norm(path) + "|" + Math.round(item.start * 1000) + "|" + Math.round(item["in"] * 1000);
        if (!byKey[key]) { byKey[key] = item; order.push(key); }
        else if (mt === "Audio" && byKey[key].type !== "Audio") { byKey[key] = item; }
    }
    var items = [];
    for (var k = 0; k < order.length; k++) items.push(byKey[order[k]]);
    return AS_str({ ok: true, sequence: String(seq.name), projectPath: String(app.project.path || ""), items: items });
}

// ---------- Importar y colocar ----------
function AS_findBin(parent, name) {
    for (var i = 0; i < parent.children.numItems; i++) {
        var c = parent.children[i];
        if (c.type === ProjectItemType.BIN && c.name === name) return c;
    }
    return null;
}
function AS_getBin(parent, name) {
    return AS_findBin(parent, name) || parent.createBin(name);
}
// Busca un bin cuyo nombre cumpla el patrón; si no hay, lo crea con el nombre dado
function AS_getBinLike(parent, re, name) {
    for (var i = 0; i < parent.children.numItems; i++) {
        var c = parent.children[i];
        if (c.type === ProjectItemType.BIN && re.test(String(c.name))) return c;
    }
    return parent.createBin(name);
}
function AS_findByPath(bin, path) {
    var want = AS_norm(path);
    for (var i = 0; i < bin.children.numItems; i++) {
        var c = bin.children[i];
        if (c.type === ProjectItemType.BIN) continue;
        try { if (AS_norm(c.getMediaPath()) === want) return c; } catch (e) {}
    }
    return null;
}
function AS_trackFree(track, s, e) {
    var clips = track.clips;
    for (var i = 0; i < clips.numItems; i++) {
        var c = clips[i];
        if (c.start.seconds < e - 0.0005 && c.end.seconds > s + 0.0005) return false;
    }
    return true;
}
function AS_addAudioTrack(seq) {
    app.enableQE();
    var qs = qe.project.getActiveSequence();
    var before = seq.audioTracks.numTracks;
    // (video, tras video, audio, tipo de audio, tras audio)
    qs.addTracks(0, 0, 1, 1, before);
    return seq.audioTracks.numTracks > before ? seq.audioTracks[seq.audioTracks.numTracks - 1] : null;
}
function AS_pickTrack(seq, from, s, e, used) {
    for (var t = Math.max(0, from); t < seq.audioTracks.numTracks; t++) {
        if (used[t]) continue;
        if (AS_trackFree(seq.audioTracks[t], s, e)) return t;
    }
    var nt = AS_addAudioTrack(seq);
    return nt ? seq.audioTracks.numTracks - 1 : -1;
}
function AS_muteOriginal(seq, nodeId) {
    var n = 0;
    for (var t = 0; t < seq.audioTracks.numTracks; t++) {
        var clips = seq.audioTracks[t].clips;
        for (var c = 0; c < clips.numItems; c++) {
            var ci = clips[c];
            if (ci.nodeId === nodeId) { ci.disabled = true; n++; }
        }
    }
    if (n) return n;
    // Si se eligió el clip de video, desactivamos su audio vinculado
    for (var v = 0; v < seq.videoTracks.numTracks; v++) {
        var vc = seq.videoTracks[v].clips;
        for (var j = 0; j < vc.numItems; j++) {
            if (vc[j].nodeId !== nodeId) continue;
            try {
                var linked = vc[j].getLinkedItems();
                for (var l = 0; l < linked.numItems; l++) {
                    if (String(linked[l].mediaType) === "Audio") { linked[l].disabled = true; n++; }
                }
            } catch (e) {}
        }
    }
    return n;
}

// json: { binName, toTimeline, muteOriginal, items:[{nodeId,name,start,track,files:[{path,label}]}] }
function AS_place(json) {
    var job = AS_parse(json);
    if (!job) return AS_err("bad_json");
    var proj = app.project;
    var root = null, tsBin = null;
    if (job.tsBins) {
        var audioBin = AS_getBinLike(proj.rootItem, /^04[\s_-]*audio$/i, "04_Audio");
        tsBin = AS_getBinLike(audioBin, /^04[\s_-]*voice[\s_-]*over$/i, "04_Voiceover");
    } else {
        root = AS_getBin(proj.rootItem, "Audio Splitter");
    }
    var seq = proj.activeSequence;
    var placed = 0, imported = 0, problems = [];
    for (var i = 0; i < job.items.length; i++) {
        var it = job.items[i];
        var bin = tsBin || AS_getBin(root, it.binName || it.name);
        var paths = [];
        for (var f = 0; f < it.files.length; f++) paths.push(it.files[f].path);
        proj.importFiles(paths, true, bin, false);
        var used = {};
        if (it.track >= 0) used[it.track] = true;
        for (var g = 0; g < it.files.length; g++) {
            var pi = AS_findByPath(bin, it.files[g].path);
            if (!pi) { problems.push(it.files[g].label + ": no se pudo importar"); continue; }
            imported++;
            if (!job.toTimeline || !seq) continue;
            var dur = 0;
            try { dur = pi.getOutPoint().seconds - pi.getInPoint().seconds; } catch (e0) {}
            if (!(dur > 0)) dur = it.end - it.start;
            var s = it.start, e = it.start + dur;
            var ti = AS_pickTrack(seq, it.track >= 0 ? it.track + 1 : 0, s, e, used);
            if (ti < 0) { problems.push(it.files[g].label + ": no hubo pista libre"); continue; }
            used[ti] = true;
            var tm = new Time();
            tm.seconds = s;
            try { seq.audioTracks[ti].overwriteClip(pi, tm); placed++; }
            catch (e1) { problems.push(it.files[g].label + ": " + e1); }
        }
        if (job.toTimeline && job.muteOriginal && seq) {
            try { AS_muteOriginal(seq, it.nodeId); } catch (e2) {}
        }
    }
    return AS_str({ ok: true, imported: imported, placed: placed, problems: problems });
}

// =====================================================================
//  Velocidad y tono (v0.3)
//  Pitch Shifter guarda "Transpose Ratio" normalizado: (ratio - 0.5) / 1.5
//  Para compensar una velocidad s, ratio = 1 / s.
// =====================================================================
var AS_PITCH_MATCH = "164b4e8a-7105-406b-b23b-1ef2cc4d8957";
var AS_PITCH_NAMES = ["Pitch Shifter", "Cambio de tono", "Cambiador de tono", "Desplazador de tono", "Cambio de afinación"];

function AS_isPitch(comp) {
    var mn = String(comp.matchName || ""), dn = String(comp.displayName || "");
    if (mn === AS_PITCH_MATCH) return true;
    for (var i = 0; i < AS_PITCH_NAMES.length; i++) if (dn === AS_PITCH_NAMES[i]) return true;
    return /pitch\s*shift/i.test(dn);
}
function AS_findPitch(item) {
    try {
        for (var c = 0; c < item.components.numItems; c++) {
            if (AS_isPitch(item.components[c])) return item.components[c];
        }
    } catch (e) {}
    return null;
}
function AS_ratioProp(comp) {
    var props = comp.properties;
    for (var p = 0; p < props.numItems; p++) {
        if (/transpo|ratio|transp/i.test(String(props[p].displayName))) return props[p];
    }
    return props.numItems > 1 ? props[1] : null;
}
function AS_findAudioByNode(seq, nodeId) {
    for (var t = 0; t < seq.audioTracks.numTracks; t++) {
        var clips = seq.audioTracks[t].clips;
        for (var c = 0; c < clips.numItems; c++) {
            if (clips[c].nodeId === nodeId) return { item: clips[c], track: t, index: c };
        }
    }
    return null;
}
function AS_clipInfo(seq, item, track) {
    var speed = 1;
    try { speed = item.getSpeed(); } catch (e) {}
    var ratio = null, comp = AS_findPitch(item);
    if (comp) {
        var rp = AS_ratioProp(comp);
        try { if (rp) ratio = rp.getValue() * 1.5 + 0.5; } catch (e2) {}
    }
    var rev = false;
    try { rev = item.isSpeedReversed() ? true : false; } catch (e3) {}
    return {
        nodeId: String(item.nodeId), name: String(item.name), track: track,
        start: item.start.seconds, end: item.end.seconds,
        inPoint: item.inPoint.seconds, outPoint: item.outPoint.seconds,
        speed: speed, reversed: rev, hasPitch: !!comp, ratio: ratio
    };
}

// Clips de audio seleccionados (si eliges un video, toma su audio vinculado)
function AS_speedSelection() {
    var seq = app.project.activeSequence;
    if (!seq) return AS_err("no_sequence", "Abre una secuencia");
    var sel;
    try { sel = seq.getSelection(); } catch (e) { return AS_err("no_selection", String(e)); }
    var seen = {}, out = [];
    function add(item) {
        if (!item || seen[item.nodeId]) return;
        var f = AS_findAudioByNode(seq, item.nodeId);
        if (!f) return;
        seen[item.nodeId] = true;
        out.push(AS_clipInfo(seq, f.item, f.track));
    }
    for (var i = 0; i < sel.length; i++) {
        var t = sel[i];
        if (!t) continue;
        if (String(t.mediaType) === "Audio") add(t);
        else {
            try {
                var linked = t.getLinkedItems();
                for (var l = 0; l < linked.numItems; l++) if (String(linked[l].mediaType) === "Audio") add(linked[l]);
            } catch (e2) {}
        }
    }
    var fps = 30;
    try { fps = 1 / seq.getSettings().videoFrameRate.seconds; } catch (e3) {}
    return AS_str({ ok: true, fps: fps, items: out });
}

// ---- QE: encontrar el mismo clip en el DOM no documentado ----
function AS_qeSecs(v) {
    if (v === null || v === undefined) return NaN;
    if (typeof v === "number") return v;
    if (v.secs !== undefined) return parseFloat(v.secs);
    if (v.seconds !== undefined) return parseFloat(v.seconds);
    return parseFloat(v);
}
function AS_qeItem(track, item) {
    app.enableQE();
    var qs = qe.project.getActiveSequence();
    var qt = qs.getAudioTrackAt(track);
    var want = item.start.seconds, best = null, bestD = 1e9;
    for (var i = 0; i < qt.numItems; i++) {
        var q = qt.getItemAt(i);
        if (!q || String(q.type) === "Empty") continue;
        var d = Math.abs(AS_qeSecs(q.start) - want);
        if (String(q.name) === String(item.name)) d -= 0.0001;
        if (d < bestD) { bestD = d; best = q; }
    }
    return bestD < 0.05 ? best : null;
}
function AS_qePitchEffect() {
    app.enableQE();
    for (var i = 0; i < AS_PITCH_NAMES.length; i++) {
        try { var fx = qe.project.getAudioEffectByName(AS_PITCH_NAMES[i]); if (fx) return fx; } catch (e) {}
    }
    try {
        var list = qe.project.getAudioEffectList();
        for (var j = 0; j < list.length; j++) {
            if (/pitch\s*shift|cambi\w* de tono|desplaz\w* de tono/i.test(String(list[j]))) return qe.project.getAudioEffectByName(list[j]);
        }
    } catch (e2) {}
    return null;
}

// Pone (o actualiza) el Pitch Shifter con el ratio dado
function AS_setPitch(seq, nodeId, ratio, highPrecision) {
    var f = AS_findAudioByNode(seq, nodeId);
    if (!f) return "no encontré el clip";
    var comp = AS_findPitch(f.item);
    if (!comp) {
        var q = AS_qeItem(f.track, f.item);
        if (!q) return "no pude ubicar el clip para agregar el efecto";
        var fx = AS_qePitchEffect();
        if (!fx) return "no encontré el efecto Pitch Shifter";
        q.addAudioEffect(fx);
        f = AS_findAudioByNode(seq, nodeId);
        comp = f ? AS_findPitch(f.item) : null;
        if (!comp) return "Premiere no agregó el Pitch Shifter";
    }
    var rp = AS_ratioProp(comp);
    if (!rp) return "no encontré el control de tono";
    var r = Math.max(0.5, Math.min(2, ratio));
    rp.setValue((r - 0.5) / 1.5, true);
    if (highPrecision) {
        try {
            for (var p = 0; p < comp.properties.numItems; p++) {
                if (/precision|precisi/i.test(String(comp.properties[p].displayName))) { comp.properties[p].setValue(1, true); break; }
            }
        } catch (e) {}
    }
    var got = rp.getValue() * 1.5 + 0.5;
    return Math.abs(got - r) < 0.001 ? "" : "el tono quedó en " + got.toFixed(4) + " en vez de " + r.toFixed(4);
}

function AS_tc(secs, fps) {
    var f = Math.round(secs * fps), fr = Math.round(fps);
    var ff = f % fr, s = Math.floor(f / fr), hh = Math.floor(s / 3600), mm = Math.floor(s / 60) % 60, ss = s % 60;
    var p = function (n) { return (n < 10 ? "0" : "") + n; };
    var sep = Math.abs(fps - 29.97) < 0.01 || Math.abs(fps - 59.94) < 0.01 ? ";" : ":";
    return p(hh) + sep + p(mm) + sep + p(ss) + sep + p(ff);
}

// Cambia la velocidad (QE, no documentado) y la verifica
function AS_setSpeed(seq, nodeId, speed, fps) {
    var f = AS_findAudioByNode(seq, nodeId);
    if (!f) return "no encontré el clip";
    var cur = 1;
    try { cur = f.item.getSpeed(); } catch (e) {}
    if (Math.abs(cur - speed) < 0.00005) return "";
    var srcLen = (f.item.end.seconds - f.item.start.seconds) * cur;
    var newDur = srcLen / speed;
    var q = AS_qeItem(f.track, f.item);
    if (!q) return "no pude ubicar el clip para cambiar la velocidad";
    var tries = [AS_tc(newDur, fps), ""];
    for (var i = 0; i < tries.length; i++) {
        try { q.setSpeed(speed, tries[i], false, false, false); } catch (e2) {}
        var g = AS_findAudioByNode(seq, nodeId);
        var now = 1;
        try { now = g.item.getSpeed(); } catch (e3) {}
        if (Math.abs(now - speed) < 0.0005) return "";
        q = AS_qeItem(f.track, g ? g.item : f.item) || q;
    }
    return "Premiere no aceptó el cambio de velocidad (¿se encima con el clip siguiente?)";
}

// json: { items:[{nodeId, speed|null}], highPrecision, fps }
//   speed null  -> solo corrige el tono con la velocidad actual
function AS_speedPitch(json) {
    var job = AS_parse(json);
    if (!job) return AS_err("bad_json");
    var seq = app.project.activeSequence;
    if (!seq) return AS_err("no_sequence", "Abre una secuencia");
    var results = [];
    for (var i = 0; i < job.items.length; i++) {
        var it = job.items[i], msg = "", sp = null;
        try {
            if (it.speed) msg = AS_setSpeed(seq, it.nodeId, it.speed, job.fps || 30);
            var f = AS_findAudioByNode(seq, it.nodeId);
            if (!msg && f) {
                sp = f.item.getSpeed();
                if (Math.abs(sp - 1) < 0.00005 && !AS_findPitch(f.item)) msg = "";
                else msg = AS_setPitch(seq, it.nodeId, 1 / sp, job.highPrecision);
            }
        } catch (e) { msg = String(e); }
        var after = AS_findAudioByNode(seq, it.nodeId);
        results.push({ nodeId: it.nodeId, ok: !msg, msg: msg, info: after ? AS_clipInfo(seq, after.item, after.track) : null });
    }
    return AS_str({ ok: true, results: results });
}

// =====================================================================
//  Mezcla (v0.4): niveles por tipo de audio
//  Volume > Level: valor interno v  <->  dB = 20*log10(v) + 15   (0.17783 = 0 dB)
// =====================================================================
function AS_lvlToDb(v) { return v > 0 ? 20 * Math.log(v) / Math.LN10 + 15 : -200; }
function AS_dbToLvl(db) { return Math.pow(10, (db - 15) / 20); }
function AS_volumeProp(item) {
    try {
        for (var c = 0; c < item.components.numItems; c++) {
            var comp = item.components[c];
            if (/Internal Volume/i.test(String(comp.matchName)) || /^(Volume|Volumen)$/i.test(String(comp.displayName))) {
                for (var p = 0; p < comp.properties.numItems; p++) {
                    if (/level|nivel/i.test(String(comp.properties[p].displayName))) return comp.properties[p];
                }
                return comp.properties.numItems > 1 ? comp.properties[1] : null;
            }
        }
    } catch (e) {}
    return null;
}
function AS_findComp(item, re) {
    try { for (var c = 0; c < item.components.numItems; c++) if (re.test(String(item.components[c].displayName))) return item.components[c]; } catch (e) {}
    return null;
}
// Nivel actual: estático, o el keyframe más alto si tiene keyframes
function AS_levelInfo(prop) {
    if (!prop) return { db: 0, keyed: false };
    var keyed = false;
    try { keyed = prop.isTimeVarying(); } catch (e) {}
    if (!keyed) return { db: AS_lvlToDb(prop.getValue()), keyed: false };
    var keys = prop.getKeys(), mx = -200;
    for (var k = 0; k < keys.length; k++) mx = Math.max(mx, AS_lvlToDb(prop.getValueAtKey(keys[k])));
    return { db: mx, keyed: true, keys: keys.length };
}

// scope: "selection" | "sequence". Guarda el proyecto para poder leer las etiquetas.
function AS_mixInfo(scope) {
    var proj = app.project, seq = proj.activeSequence;
    if (!seq) return AS_err("no_sequence", "Abre una secuencia");
    var saved = false;
    try { proj.save(); saved = true; } catch (e0) {}
    var items = [], seen = {};
    function add(item, t) {
        if (!item || seen[item.nodeId] || !item.projectItem) return;
        var path = "";
        try { path = item.projectItem.getMediaPath(); } catch (e) {}
        if (!path) return;
        seen[item.nodeId] = true;
        var lv = AS_levelInfo(AS_volumeProp(item));
        items.push({
            nodeId: String(item.nodeId), name: String(item.name), path: String(path), track: t,
            trackName: String(seq.audioTracks[t].name || ("A" + (t + 1))),
            start: item.start.seconds, end: item.end.seconds, "in": item.inPoint.seconds, out: item.outPoint.seconds,
            levelDb: lv.db, keyed: lv.keyed, hasEq: !!AS_findComp(item, /graphic equalizer|ecualizador gr/i)
        });
    }
    if (scope === "sequence") {
        for (var t = 0; t < seq.audioTracks.numTracks; t++) {
            var tr = seq.audioTracks[t];
            var muted = false;
            try { muted = tr.isMuted(); } catch (e1) {}
            if (muted) continue;
            for (var c = 0; c < tr.clips.numItems; c++) if (!tr.clips[c].disabled) add(tr.clips[c], t);
        }
    } else {
        var sel = seq.getSelection();
        for (var i = 0; i < sel.length; i++) {
            var s = sel[i];
            if (!s) continue;
            var f = AS_findAudioByNode(seq, s.nodeId);
            if (f) add(f.item, f.track);
            else {
                try {
                    var linked = s.getLinkedItems();
                    for (var l = 0; l < linked.numItems; l++) { var g = AS_findAudioByNode(seq, linked[l].nodeId); if (g) add(g.item, g.track); }
                } catch (e2) {}
            }
        }
    }
    // Cortes de video (para reconocer efectos de transición)
    var cuts = [];
    for (var v = 0; v < seq.videoTracks.numTracks; v++) {
        var vc = seq.videoTracks[v].clips;
        for (var j = 0; j < vc.numItems; j++) { cuts.push(Math.round(vc[j].start.seconds * 100) / 100); cuts.push(Math.round(vc[j].end.seconds * 100) / 100); }
    }
    return AS_str({ ok: true, saved: saved, projectPath: String(proj.path || ""), sequence: String(seq.name), sequenceId: String(seq.sequenceID || seq.name), cuts: cuts, items: items });
}

function AS_setLevelDb(prop, newDb, keyed) {
    var cap = 6, got = Math.min(cap, newDb);
    if (!keyed) { prop.setValue(AS_dbToLvl(got), true); return got; }
    // Con keyframes: mueve todos por igual para conservar fades
    var keys = prop.getKeys(), mx = -200, k;
    for (k = 0; k < keys.length; k++) mx = Math.max(mx, AS_lvlToDb(prop.getValueAtKey(keys[k])));
    var delta = got - mx;
    for (k = 0; k < keys.length; k++) {
        var cur = AS_lvlToDb(prop.getValueAtKey(keys[k]));
        prop.setValueAtKey(keys[k], AS_dbToLvl(Math.min(cap, cur + delta)), true);
    }
    return got;
}
function AS_addEq(seq, f, eq) {
    var comp = AS_findComp(f.item, /graphic equalizer|ecualizador gr/i);
    if (!comp) {
        var q = AS_qeItem(f.track, f.item);
        if (!q) return "no pude ubicar el clip para el EQ";
        var fx = null, names = ["Graphic Equalizer (10 Bands)", "Ecualizador gráfico (10 bandas)"];
        for (var i = 0; i < names.length && !fx; i++) { try { fx = qe.project.getAudioEffectByName(names[i]); } catch (e) {} }
        if (!fx) return "no encontré el ecualizador de 10 bandas";
        q.addAudioEffect(fx);
        f = AS_findAudioByNode(seq, f.item.nodeId);
        comp = f ? AS_findComp(f.item, /graphic equalizer|ecualizador gr/i) : null;
        if (!comp) return "Premiere no agregó el ecualizador";
    }
    for (var p = 0; p < comp.properties.numItems; p++) {
        var nm = String(comp.properties[p].displayName);
        if (eq.hasOwnProperty(nm)) { try { comp.properties[p].setValue(eq[nm], true); } catch (e2) {} }
    }
    return "";
}

// json: { items:[{nodeId, levelDb, eq:bool}], eq:{ "EQ Band 1":0.5, ... } }
function AS_mixApply(json) {
    var job = AS_parse(json);
    if (!job) return AS_err("bad_json");
    var seq = app.project.activeSequence;
    if (!seq) return AS_err("no_sequence", "Abre una secuencia");
    var res = [];
    for (var i = 0; i < job.items.length; i++) {
        var it = job.items[i], msg = "", got = null;
        try {
            var f = AS_findAudioByNode(seq, it.nodeId);
            if (!f) msg = "no encontré el clip";
            else {
                var prop = AS_volumeProp(f.item);
                if (!prop) msg = "el clip no tiene control de volumen";
                else {
                    var keyed = false;
                    try { keyed = prop.isTimeVarying(); } catch (e) {}
                    got = AS_setLevelDb(prop, it.levelDb, keyed);
                    if (it.levelDb > 6.05) msg = "necesitaba +" + it.levelDb.toFixed(1) + " dB; Premiere solo deja +6 en Volumen. Súbele el resto con G (Audio Gain).";
                }
                if (it.eq && job.eq) {
                    f = AS_findAudioByNode(seq, it.nodeId);
                    var e2 = AS_addEq(seq, f, job.eq);
                    if (e2) msg = msg ? msg + " · " + e2 : e2;
                }
            }
        } catch (e3) { msg = String(e3); }
        res.push({ nodeId: it.nodeId, ok: !msg, warn: msg, levelDb: got });
    }
    return AS_str({ ok: true, results: res });
}
