// Audio Splitter — lado de Premiere (ExtendScript, ES3)
// Layon Studio · VibeCoded by Chus with Claude Opus 5.5

var AS_VERSION = "0.2.0";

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
