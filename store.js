"use strict";
// Stockage local : un fichier JSON de documents (chemin -> données), écrit de façon atomique,
// avec sauvegarde quotidienne. Partagé entre l'application et le serveur MCP.
const fs = require("fs");
const path = require("path");
const os = require("os");
const crypto = require("crypto");

function configDir() {
  const base = process.env.APPDATA || (process.platform === "darwin" ? path.join(os.homedir(), "Library", "Application Support") : path.join(os.homedir(), ".config"));
  return path.join(base, "Registre Collecte");
}
function readConfig() {
  try { return JSON.parse(fs.readFileSync(path.join(configDir(), "config.json"), "utf8")); } catch (e) { return null; }
}
function writeConfig(cfg) {
  fs.mkdirSync(configDir(), {recursive: true});
  fs.writeFileSync(path.join(configDir(), "config.json"), JSON.stringify(cfg, null, 2));
}
const pad = n => String(n).padStart(2, "0");
const today = () => { const d = new Date(); return d.getFullYear() + "-" + pad(d.getMonth() + 1) + "-" + pad(d.getDate()); };
const rid = (p = "") => p + Date.now().toString(36) + crypto.randomBytes(4).toString("hex");
const segOk = s => /^[A-Za-z0-9_\-.~:@+]{1,200}$/.test(s) && s !== "." && s !== "..";

class Store {
  constructor(dataDir) {
    this.dir = dataDir;
    this.baseDir = path.join(dataDir, "Base");
    this.file = path.join(this.baseDir, "registre.json");
    this.backupDir = path.join(dataDir, "Sauvegardes");
    this.piecesDir = path.join(dataDir, "Pieces");
    this.exportsDir = path.join(dataDir, "Exports");
    for (const d of [this.baseDir, this.backupDir, this.piecesDir, this.exportsDir]) fs.mkdirSync(d, {recursive: true});
    this.stamp = "";
    this.data = {version: 1, docs: {}, assets: {}};
    this.reload(true);
  }
  fileStamp() { try { const s = fs.statSync(this.file); return s.mtimeMs + ":" + s.size; } catch (e) { return ""; } }
  reload(force) {
    const st = this.fileStamp();
    if (!force && st === this.stamp) return false;
    if (st) {
      try { const d = JSON.parse(fs.readFileSync(this.file, "utf8")); this.data = {version: 1, docs: {}, assets: {}, ...d}; }
      catch (e) { /* fichier en cours d'écriture : on garde la version en mémoire */ return false; }
    }
    this.stamp = st; return true;
  }
  isEmpty() { return Object.keys(this.data.docs).length === 0; }
  save() {
    const tmp = this.file + ".tmp-" + process.pid;
    fs.writeFileSync(tmp, JSON.stringify(this.data));
    fs.renameSync(tmp, this.file);
    this.stamp = this.fileStamp();
    this.backup();
  }
  backup() {
    const f = path.join(this.backupDir, "registre-" + today() + ".json");
    try { fs.copyFileSync(this.file, f); } catch (e) { return; }
    try {
      const all = fs.readdirSync(this.backupDir).filter(n => /^registre-\d{4}-\d\d-\d\d\.json$/.test(n)).sort();
      all.slice(0, Math.max(0, all.length - 90)).forEach(n => fs.unlinkSync(path.join(this.backupDir, n)));
    } catch (e) {}
  }
  check(p, parity) {
    const segs = String(p).split("/");
    if (!segs.every(segOk)) throw {code: "invalid_argument", message: "Chemin invalide : " + p};
    if (parity === "doc" && segs.length % 2 !== 0) throw {code: "invalid_argument", message: "Un document a un nombre pair de segments : " + p};
    if (parity === "col" && segs.length % 2 !== 1) throw {code: "invalid_argument", message: "Une collection a un nombre impair de segments : " + p};
  }
  list(col) {
    this.reload(); this.check(col, "col");
    const pre = col + "/"; const out = [];
    for (const [k, v] of Object.entries(this.data.docs)) if (k.startsWith(pre) && !k.slice(pre.length).includes("/")) out.push({id: k.slice(pre.length), data: v});
    return out;
  }
  get(p) { this.reload(); this.check(p, "doc"); return this.data.docs[p] ?? null; }
  set(p, d) {
    this.check(p, "doc");
    if (!d || typeof d !== "object" || Array.isArray(d)) throw {code: "invalid_argument", message: "Le document doit être un objet"};
    this.reload(); this.data.docs[p] = JSON.parse(JSON.stringify(d)); this.save();
  }
  update(p, partial) {
    this.check(p, "doc"); this.reload();
    const cur = this.data.docs[p];
    if (!cur) throw {code: "invalid_argument", message: "Document introuvable : " + p};
    const merge = (a, b) => { for (const [k, v] of Object.entries(b)) { if (v && typeof v === "object" && !Array.isArray(v) && a[k] && typeof a[k] === "object" && !Array.isArray(a[k])) merge(a[k], v); else a[k] = v; } };
    merge(cur, JSON.parse(JSON.stringify(partial))); this.save();
  }
  delete(p) { this.check(p, "doc"); this.reload(); if (p in this.data.docs) { delete this.data.docs[p]; this.save(); } }
  importDocs(docs) { this.reload(); Object.assign(this.data.docs, docs); this.save(); }

  // Pièces justificatives rangées dans Pieces/<CODE>/<dossier>/<nom>
  addAsset(buf, ctype, name, folder) {
    const id = crypto.randomBytes(16).toString("hex");
    const ext = ctype === "application/pdf" ? "pdf" : ctype === "image/png" ? "png" : ctype === "image/webp" ? "webp" : "jpg";
    const clean = s => String(s || "").split("/").map(x => x.replace(/[^A-Za-z0-9_\-. ]/g, "_").replace(/^\.+/, "")).filter(Boolean).join("/");
    const rel = path.join(clean(folder) || "_Divers", clean(name) || (id + "." + ext));
    let abs = path.join(this.piecesDir, rel);
    if (fs.existsSync(abs)) abs = abs.replace(/(\.[a-z0-9]+)?$/i, "_" + id.slice(0, 6) + "$1");
    fs.mkdirSync(path.dirname(abs), {recursive: true});
    fs.writeFileSync(abs, buf);
    this.reload();
    this.data.assets[id] = {rel: path.relative(this.piecesDir, abs), ctype, size: buf.length, at: new Date().toISOString()};
    this.save();
    return {id, url: "/_blob/" + id, sizeBytes: buf.length, contentType: ctype};
  }
  assetPath(id) { this.reload(); const a = this.data.assets[id]; return a ? {abs: path.join(this.piecesDir, a.rel), ctype: a.ctype} : null; }
}

module.exports = {Store, configDir, readConfig, writeConfig, rid, today};
