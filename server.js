"use strict";
// Serveur local : interface, comptes et sessions, API de données (interface) et API métier v1 (outils externes).
const http = require("http");
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const {TOOLS} = require("./logic");
const {writeConfig, rid} = require("./store");

const MIME = {".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8", ".woff2": "font/woff2", ".json": "application/json", ".png": "image/png", ".jpg": "image/jpeg", ".pdf": "application/pdf", ".webp": "image/webp"};
const ROLES = {admin: "Administrateur", saisie: "Saisie", lecture: "Lecture seule"};
const ABS_MS = 12 * 3600e3;
const hashPw = (pw, salt) => crypto.scryptSync(String(pw), salt, 64, {N: 16384, r: 8, p: 1}).toString("hex");
const safeEq = (a, b) => { const x = Buffer.from(a, "hex"), y = Buffer.from(b, "hex"); return x.length === y.length && crypto.timingSafeEqual(x, y); };
const ALPH = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
const newCode = () => Array.from({length: 4}, () => Array.from(crypto.randomBytes(5), b => ALPH[b % ALPH.length]).join("")).join("-");
const normCode = c => String(c || "").toUpperCase().replace(/[^A-Z0-9]/g, "");
const pwRule = pw => String(pw || "").length >= 8 ? null : "Le mot de passe doit contenir au moins 8 caractères.";

function start({store, cfg, uiDir, hooks}) {
  const clients = new Set();
  const broadcast = () => { for (const c of clients) { try { c.res.write("data: change\n\n"); } catch (e) {} } };
  let lastStamp = store.stamp;
  fs.watchFile(store.file, {interval: 1000}, () => { if (store.fileStamp() !== lastStamp) { store.reload(); lastStamp = store.stamp; broadcast(); } });
  const changed = () => { lastStamp = store.stamp; broadcast(); };
  const saveCfg = () => writeConfig(cfg);
  if (cfg.lockMinutes == null) cfg.lockMinutes = 15;
  if (cfg.mcpEnabled == null) cfg.mcpEnabled = true;
  if (cfg.apiEnabled == null) cfg.apiEnabled = true;
  saveCfg();

  /* ---------- correction : dépenses et ventes ne sont rattachées à aucun collecteur ---------- */
  (() => {
    const fixed = {};
    for (const [k, d] of Object.entries(store.data.docs)) {
      const m = k.match(/^campaigns\/([^/]+)\/ops\/[^/]+$/);
      if (m && (d.type === "depense" || d.type === "vente") && d.collectorId) { d.collectorId = ""; (fixed[m[1]] = fixed[m[1]] || []).push(d.ref || k); }
    }
    for (const [cid, refs] of Object.entries(fixed)) store.data.docs["campaigns/" + cid + "/journal/" + rid("j")] = {at: new Date().toISOString(), by: "systeme", action: "correction", summary: "Collecteur retiré de " + refs.length + " dépense(s) ou vente(s) générale(s) : " + refs.join(", "), changes: []};
    if (Object.keys(fixed).length) store.save();
  })();

  /* ---------- comptes ---------- */
  const users = () => store.list("users").map(d => ({id: d.id, ...d.data}));
  const pub = u => ({id: u.id, name: u.name, login: u.login, role: u.role, roleLabel: ROLES[u.role], disabled: !!u.disabled, createdAt: u.createdAt, lastLogin: u.lastLogin || "", hasRecovery: !!u.rhash});
  const secLog = (event, u, detail = "") => {
    store.set("securite/" + rid("s"), {at: new Date().toISOString(), event, uid: u?.id || "", login: u?.login || "", detail});
    const all = store.list("securite").sort((a, b) => (a.data.at || "").localeCompare(b.data.at || ""));
    if (all.length > 1000) { all.slice(0, all.length - 1000).forEach(d => delete store.data.docs["securite/" + d.id]); store.save(); }
  };
  const sessions = new Map(); const fails = new Map(); const resetTokens = new Map();
  const withCode = () => { const code = newCode(); const rsalt = crypto.randomBytes(16).toString("hex"); return {code, fields: {rsalt, rhash: hashPw(normCode(code), rsalt)}}; };
  const tooMany = (res, key) => { const f = fails.get(key) || {n: 0, until: 0}; if (f.until > Date.now()) { json(res, 429, {code: "locked", message: "Trop d'essais. Réessayez dans " + Math.ceil((f.until - Date.now()) / 60e3) + " min."}); return null; } return f; };
  const failed = (key, f) => { f.n++; if (f.n >= 5) f.until = Date.now() + Math.min(60, 5 * 2 ** (f.n - 5)) * 60e3; fails.set(key, f); };
  const cookies = req => Object.fromEntries(String(req.headers.cookie || "").split(";").map(s => s.trim().split("=")).filter(x => x[0]).map(([k, ...v]) => [k, decodeURIComponent(v.join("="))]));
  function sessionOf(req) {
    const sid = cookies(req).rc_sid; const s = sid && sessions.get(sid); if (!s) return null;
    const now = Date.now();
    if (now - s.last > cfg.lockMinutes * 60e3 || now - s.created > ABS_MS) { sessions.delete(sid); return null; }
    const u = store.get("users/" + s.uid); if (!u || u.disabled) { sessions.delete(sid); return null; }
    s.last = now; return {sid, user: {id: s.uid, ...u}};
  }
  const openSession = (res, u) => {
    const sid = crypto.randomBytes(32).toString("hex"); sessions.set(sid, {uid: u.id, created: Date.now(), last: Date.now()});
    res.setHeader("Set-Cookie", "rc_sid=" + sid + "; HttpOnly; SameSite=Strict; Path=/");
  };
  const touchPing = s => { if (s) sessions.get(s.sid).last = Date.now(); };

  /* ---------- outils ---------- */
  const json = (res, code, obj) => { res.writeHead(code, {"Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store"}); res.end(obj === undefined ? "" : JSON.stringify(obj)); };
  const body = req => new Promise((ok, ko) => { const ch = []; let n = 0; req.on("data", c => { n += c.length; if (n > 60e6) { ko({code: "too_large", message: "Fichier trop volumineux"}); req.destroy(); } else ch.push(c); }); req.on("end", () => ok(Buffer.concat(ch))); req.on("error", ko); });
  const jbody = async req => { const b = (await body(req)).toString("utf8"); return b ? JSON.parse(b) : {}; };
  const deny = (res, msg) => json(res, 403, {code: "invalid_argument", message: msg || "Votre rôle ne permet pas cette action."});
  const PRIVATE = /^(users|securite)(\/|$)/;

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, "http://localhost");
    const p = decodeURIComponent(url.pathname);
    res.setHeader("X-Content-Type-Options", "nosniff");
    try {
      /* --- fichiers publics : page et ressources --- */
      if (req.method === "GET" && (p === "/" || p === "/index.html")) {
        const html = fs.readFileSync(path.join(uiDir, "index.html"), "utf8").replace("<!--DESKTOP-->", "<script>window.__DESKTOP__=" + JSON.stringify({version: hooks.version}) + "</script>");
        res.writeHead(200, {"Content-Type": MIME[".html"], "Cache-Control": "no-store", "Content-Security-Policy": "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; connect-src 'self'; frame-ancestors 'none'"});
        return res.end(html);
      }
      if (p === "/favicon.ico") { res.writeHead(200, {"Content-Type": "image/png"}); return fs.createReadStream(path.join(uiDir, "icon.png")).pipe(res); }
      if (req.method === "GET" && p.startsWith("/ui/")) {
        const f = path.normalize(path.join(uiDir, p.slice(4)));
        if (!f.startsWith(uiDir) || !fs.existsSync(f)) return json(res, 404, {code: "not_found"});
        res.writeHead(200, {"Content-Type": MIME[path.extname(f)] || "application/octet-stream"}); return fs.createReadStream(f).pipe(res);
      }

      /* --- API métier v1 : jeton d'API --- */
      if (p.startsWith("/api/v1/")) {
        const h = req.headers.authorization || "";
        if (!cfg.apiEnabled) return json(res, 403, {code: "disabled", message: "L'API est désactivée dans Paramètres > Sécurité."});
        if (!(h.length === 7 + cfg.token.length && crypto.timingSafeEqual(Buffer.from(h), Buffer.from("Bearer " + cfg.token)))) return json(res, 401, {code: "unauthorized", message: "Jeton d'API manquant ou invalide (en-tête Authorization: Bearer <jeton>)."});
        const name = p.slice(8).replace(/\/$/, "");
        if (name === "" || name === "outils") return json(res, 200, Object.entries(TOOLS).map(([n, t]) => ({outil: n, description: t.description, parametres: t.input})));
        const t = TOOLS[name]; if (!t) return json(res, 404, {code: "not_found", message: "Outil inconnu : " + name});
        let args = Object.fromEntries(url.searchParams);
        if (req.method === "POST") args = {...args, ...(await jbody(req))};
        const by = String(req.headers["x-auteur"] || "api").replace(/[^\w .-]/g, "").slice(0, 40) || "api";
        const out = await t.run(store, args, by); changed(); return json(res, 200, out);
      }

      /* --- authentification --- */
      if (p === "/api/auth/state") { const s = sessionOf(req); return json(res, 200, {setup: users().length === 0, user: s ? pub(s.user) : null, lockMinutes: cfg.lockMinutes}); }
      if (p === "/api/auth/setup" && req.method === "POST") {
        if (users().length) return deny(res, "Un administrateur existe déjà.");
        const b = await jbody(req); const e = pwRule(b.password); if (e) return json(res, 400, {code: "invalid_argument", message: e});
        if (!b.name || !b.login) return json(res, 400, {code: "invalid_argument", message: "Indiquez un nom et un identifiant."});
        const salt = crypto.randomBytes(16).toString("hex"); const id = "u-" + crypto.randomBytes(6).toString("hex");
        const rc = withCode();
        const u = {name: String(b.name).trim(), login: String(b.login).trim().toLowerCase(), role: "admin", salt, hash: hashPw(b.password, salt), ...rc.fields, disabled: false, createdAt: new Date().toISOString(), lastLogin: new Date().toISOString()};
        store.set("users/" + id, u); secLog("création administrateur", {id, ...u}); openSession(res, {id}); return json(res, 200, {user: pub({id, ...u}), recoveryCode: rc.code});
      }
      // récupération par code (chaque compte a son code, à usage unique)
      if (p === "/api/auth/recover" && req.method === "POST") {
        const b = await jbody(req); const login = String(b.login || "").trim().toLowerCase(); const key = "rec:" + login;
        const f = tooMany(res, key); if (!f) return;
        const u = users().find(x => x.login === login);
        const ok = u && !u.disabled && u.rhash && safeEq(hashPw(normCode(b.code), u.rsalt), u.rhash);
        if (!ok) { failed(key, f); secLog("échec de récupération", u || {login}); await new Promise(r => setTimeout(r, 400)); return json(res, 401, {code: "unauthorized", message: "Identifiant ou code de récupération incorrect."}); }
        const e = pwRule(b.password); if (e) return json(res, 400, {code: "invalid_argument", message: e});
        const salt = crypto.randomBytes(16).toString("hex"); const rc = withCode();
        store.update("users/" + u.id, {salt, hash: hashPw(b.password, salt), ...rc.fields, lastLogin: new Date().toISOString()});
        for (const [k, v] of sessions) if (v.uid === u.id) sessions.delete(k);
        fails.delete(key); fails.delete(login); secLog("mot de passe récupéré par code", u);
        openSession(res, u); return json(res, 200, {user: pub(u), recoveryCode: rc.code});
      }
      // réinitialisation depuis le PC (menu Aide de l'application, jeton à usage unique)
      if (p === "/api/auth/local-reset" && req.method === "GET") {
        const t = resetTokens.get(url.searchParams.get("t")); if (!t || t < Date.now()) return json(res, 401, {code: "unauthorized", message: "Lien de réinitialisation expiré. Relancez-le depuis le menu Aide."});
        return json(res, 200, {admins: users().filter(u => u.role === "admin").map(u => ({id: u.id, name: u.name, login: u.login}))});
      }
      if (p === "/api/auth/local-reset" && req.method === "POST") {
        const b = await jbody(req); const t = resetTokens.get(b.token);
        if (!t || t < Date.now()) return json(res, 401, {code: "unauthorized", message: "Lien de réinitialisation expiré. Relancez-le depuis le menu Aide."});
        const u = store.get("users/" + b.uid); if (!u || u.role !== "admin") return json(res, 400, {code: "invalid_argument", message: "Compte administrateur introuvable."});
        const e = pwRule(b.password); if (e) return json(res, 400, {code: "invalid_argument", message: e});
        resetTokens.delete(b.token);
        const salt = crypto.randomBytes(16).toString("hex"); const rc = withCode();
        store.update("users/" + b.uid, {salt, hash: hashPw(b.password, salt), ...rc.fields, disabled: false, lastLogin: new Date().toISOString()});
        for (const [k, v] of sessions) if (v.uid === b.uid) sessions.delete(k);
        fails.clear(); secLog("mot de passe réinitialisé depuis le PC", {id: b.uid, ...u});
        openSession(res, {id: b.uid}); return json(res, 200, {user: pub({id: b.uid, ...u}), recoveryCode: rc.code});
      }
      if (p === "/api/auth/login" && req.method === "POST") {
        const b = await jbody(req); const login = String(b.login || "").trim().toLowerCase();
        const f = fails.get(login) || {n: 0, until: 0};
        if (f.until > Date.now()) return json(res, 429, {code: "locked", message: "Trop d'essais. Réessayez dans " + Math.ceil((f.until - Date.now()) / 60e3) + " min."});
        const u = users().find(x => x.login === login);
        const ok = u && !u.disabled && safeEq(hashPw(b.password || "", u.salt), u.hash);
        if (!ok) {
          f.n++; if (f.n >= 5) { f.until = Date.now() + Math.min(60, 5 * 2 ** (f.n - 5)) * 60e3; } fails.set(login, f);
          secLog("échec de connexion", u || {login}, f.until > Date.now() ? "compte bloqué temporairement" : "");
          await new Promise(r => setTimeout(r, 400));
          return json(res, 401, {code: "unauthorized", message: u && u.disabled ? "Ce compte est désactivé." : "Identifiant ou mot de passe incorrect."});
        }
        fails.delete(login); store.update("users/" + u.id, {lastLogin: new Date().toISOString()}); secLog("connexion", u);
        openSession(res, u); return json(res, 200, {user: pub(u)});
      }

      const s = sessionOf(req);
      if (!s) return json(res, 401, {code: "unauthorized", message: "Session expirée. Reconnectez-vous."});
      const me = s.user; const isAdmin = me.role === "admin"; const canWrite = me.role !== "lecture";

      if (p === "/api/auth/logout" && req.method === "POST") { sessions.delete(s.sid); secLog(url.searchParams.get("auto") ? "verrouillage automatique" : "déconnexion", me); res.setHeader("Set-Cookie", "rc_sid=; Max-Age=0; Path=/"); return json(res, 200, {ok: true}); }
      if (p === "/api/auth/ping") return json(res, 200, {ok: true});
      if (p === "/api/auth/recovery-code" && req.method === "POST") {
        const b = await jbody(req);
        if (!safeEq(hashPw(b.current || "", me.salt), me.hash)) return json(res, 400, {code: "invalid_argument", message: "Mot de passe actuel incorrect."});
        const rc = withCode(); store.update("users/" + me.id, rc.fields); secLog("nouveau code de récupération", me); return json(res, 200, {recoveryCode: rc.code});
      }
      if (p === "/api/auth/names") return json(res, 200, Object.fromEntries(users().map(u => [u.id, u.name])));
      if (p === "/api/auth/password" && req.method === "POST") {
        const b = await jbody(req);
        if (!safeEq(hashPw(b.current || "", me.salt), me.hash)) return json(res, 400, {code: "invalid_argument", message: "Mot de passe actuel incorrect."});
        const e = pwRule(b.next); if (e) return json(res, 400, {code: "invalid_argument", message: e});
        const salt = crypto.randomBytes(16).toString("hex"); store.update("users/" + me.id, {salt, hash: hashPw(b.next, salt)});
        for (const [k, v] of sessions) if (v.uid === me.id && k !== s.sid) sessions.delete(k);
        secLog("mot de passe modifié", me); return json(res, 200, {ok: true});
      }
      if (p.startsWith("/api/auth/") && !isAdmin) return deny(res, "Réservé à l'administrateur.");
      if (p === "/api/auth/users" && req.method === "GET") return json(res, 200, users().map(pub));
      if (p === "/api/auth/users" && req.method === "POST") {
        const b = await jbody(req); const login = String(b.login || "").trim().toLowerCase();
        if (!b.name || !login) return json(res, 400, {code: "invalid_argument", message: "Indiquez un nom et un identifiant."});
        if (!/^[a-z0-9._-]{2,40}$/.test(login)) return json(res, 400, {code: "invalid_argument", message: "Identifiant : lettres minuscules, chiffres, point ou tiret."});
        if (users().some(u => u.login === login)) return json(res, 400, {code: "invalid_argument", message: "Cet identifiant existe déjà."});
        if (!ROLES[b.role]) return json(res, 400, {code: "invalid_argument", message: "Rôle inconnu."});
        const e = pwRule(b.password); if (e) return json(res, 400, {code: "invalid_argument", message: e});
        const salt = crypto.randomBytes(16).toString("hex"); const id = "u-" + crypto.randomBytes(6).toString("hex");
        const rc = withCode();
        const u = {name: String(b.name).trim(), login, role: b.role, salt, hash: hashPw(b.password, salt), ...rc.fields, disabled: false, createdAt: new Date().toISOString(), createdBy: me.id};
        store.set("users/" + id, u); secLog("compte créé", me, u.name + " (" + login + ", " + ROLES[b.role] + ")"); changed(); return json(res, 200, {...pub({id, ...u}), recoveryCode: rc.code});
      }
      if (p.startsWith("/api/auth/users/") && req.method === "PATCH") {
        const id = p.slice(16); const u = store.get("users/" + id); if (!u) return json(res, 404, {code: "not_found"});
        const b = await jbody(req); const up = {}; const det = [];
        if (b.role && ROLES[b.role] && b.role !== u.role) { up.role = b.role; det.push("rôle " + ROLES[b.role]); }
        if (typeof b.disabled === "boolean" && b.disabled !== !!u.disabled) { up.disabled = b.disabled; det.push(b.disabled ? "désactivé" : "réactivé"); }
        if (b.name && b.name !== u.name) { up.name = String(b.name).trim(); det.push("nom " + up.name); }
        if (b.password) { const e = pwRule(b.password); if (e) return json(res, 400, {code: "invalid_argument", message: e}); up.salt = crypto.randomBytes(16).toString("hex"); up.hash = hashPw(b.password, up.salt); det.push("mot de passe réinitialisé"); }
        const after = {...u, ...up};
        if (u.role === "admin" && (after.role !== "admin" || after.disabled) && users().filter(x => x.role === "admin" && !x.disabled).length <= 1) return json(res, 400, {code: "invalid_argument", message: "Il faut garder au moins un administrateur actif."});
        store.update("users/" + id, up);
        if (up.disabled || up.hash || up.role) for (const [k, v] of sessions) if (v.uid === id && k !== s.sid) sessions.delete(k);
        secLog("compte modifié", me, u.name + " : " + det.join(", ")); changed(); return json(res, 200, pub({id, ...after}));
      }
      if (p === "/api/auth/log") return json(res, 200, store.list("securite").map(d => d.data).sort((a, b) => (b.at || "").localeCompare(a.at || "")).slice(0, 200));
      if (p === "/api/auth/settings" && req.method === "POST") {
        const b = await jbody(req); const det = [];
        if ([5, 10, 15, 30, 60].includes(b.lockMinutes) && b.lockMinutes !== cfg.lockMinutes) { cfg.lockMinutes = b.lockMinutes; det.push("verrouillage après " + b.lockMinutes + " min"); }
        if (typeof b.mcpEnabled === "boolean" && b.mcpEnabled !== cfg.mcpEnabled) { cfg.mcpEnabled = b.mcpEnabled; det.push("accès de Claude " + (b.mcpEnabled ? "activé" : "désactivé")); }
        if (typeof b.apiEnabled === "boolean" && b.apiEnabled !== cfg.apiEnabled) { cfg.apiEnabled = b.apiEnabled; det.push("API " + (b.apiEnabled ? "activée" : "désactivée")); }
        if (b.regenToken) { cfg.token = crypto.randomBytes(24).toString("hex"); det.push("nouveau jeton d'API"); }
        saveCfg(); if (det.length) secLog("sécurité modifiée", me, det.join(", "));
        return json(res, 200, {lockMinutes: cfg.lockMinutes, mcpEnabled: cfg.mcpEnabled, apiEnabled: cfg.apiEnabled});
      }

      /* --- temps réel --- */
      if (p === "/api/events") {
        res.writeHead(200, {"Content-Type": "text/event-stream", "Cache-Control": "no-store", Connection: "keep-alive"}); res.write("retry: 3000\n\n");
        const c = {res, sid: s.sid}; clients.add(c);
        const ka = setInterval(() => { if (!sessions.has(s.sid)) { res.end(); return; } res.write(": ok\n\n"); }, 20000);
        req.on("close", () => { clients.delete(c); clearInterval(ka); }); return;
      }
      /* --- pièces --- */
      if (req.method === "GET" && p.startsWith("/_blob/")) {
        const a = store.assetPath(p.slice(7)); if (!a || !fs.existsSync(a.abs)) return json(res, 404, {code: "not_found"});
        res.writeHead(200, {"Content-Type": a.ctype, "Cache-Control": "private, no-store"}); return fs.createReadStream(a.abs).pipe(res);
      }
      /* --- documents (interface) --- */
      if (p.startsWith("/api/db/")) {
        const dp = p.slice(8); if (PRIVATE.test(dp)) return deny(res, "Accès refusé.");
        const segs = dp.split("/"); const odd = segs.length % 2 === 1;
        if (req.method === "GET") { if (odd) return json(res, 200, store.list(dp)); const d = store.get(dp); return json(res, 200, d ? {id: segs[segs.length - 1], data: d} : null); }
        if (!canWrite) return deny(res, "Votre compte est en lecture seule.");
        if (segs.length === 2 && segs[0] === "campaigns" && !isAdmin) return deny(res, "Seul l'administrateur modifie les campagnes et leurs paramètres.");
        if (req.method === "PUT") { store.set(dp, await jbody(req)); changed(); return json(res, 200, {ok: true}); }
        if (req.method === "PATCH") { store.update(dp, await jbody(req)); changed(); return json(res, 200, {ok: true}); }
        if (req.method === "DELETE") { store.delete(dp); changed(); return json(res, 200, {ok: true}); }
      }
      if (p === "/api/assets" && req.method === "POST") {
        if (!canWrite) return deny(res, "Votre compte est en lecture seule.");
        const ctype = String(req.headers["content-type"] || "").split(";")[0];
        if (!/^(image\/(jpeg|png|webp|gif)|application\/pdf)$/.test(ctype)) return json(res, 400, {code: "unsupported_type", message: "Utilisez une image (JPG, PNG) ou un PDF."});
        const r = store.addAsset(await body(req), ctype, decodeURIComponent(req.headers["x-name"] || ""), decodeURIComponent(req.headers["x-folder"] || ""));
        r.url = "/_blob/" + r.id; changed(); return json(res, 200, r);
      }
      if (p === "/api/export" && req.method === "POST") {
        const name = path.basename(decodeURIComponent(req.headers["x-filename"] || "export.bin")).replace(/[<>:"\\|?*]/g, "_");
        const f = path.join(store.exportsDir, name); fs.writeFileSync(f, await body(req)); hooks.reveal(f);
        return json(res, 200, {status: "saved", path: f});
      }
      if (!isAdmin) return deny(res, "Réservé à l'administrateur.");
      if (p === "/api/info") return json(res, 200, {version: hooks.version, dataDir: store.dir, port: cfg.port, token: cfg.token, mcp: hooks.mcpConfig(), apiBase: "http://127.0.0.1:" + cfg.port + "/api/v1/", lockMinutes: cfg.lockMinutes, mcpEnabled: cfg.mcpEnabled, apiEnabled: cfg.apiEnabled});
      if (p === "/api/open" && req.method === "POST") { const what = url.searchParams.get("what"); hooks.openFolder(what === "pieces" ? store.piecesDir : what === "exports" ? store.exportsDir : what === "backups" ? store.backupDir : store.dir); return json(res, 200, {ok: true}); }
      if (p === "/api/mcp/install" && req.method === "POST") { const r = hooks.installMcp(); if (r.ok) secLog("Claude connecté", me); return json(res, 200, r); }
      json(res, 404, {code: "not_found"});
    } catch (e) {
      const code = e?.code || "error";
      json(res, code === "not_found" ? 404 : code === "invalid_argument" || code === "unsupported_type" ? 400 : 500, {code, message: e?.message || String(e)});
    }
  });
  return new Promise((ok, ko) => { server.on("error", ko); server.listen(cfg.port, "127.0.0.1", () => ok({server, broadcast,
    issueResetToken: () => { const t = crypto.randomBytes(24).toString("hex"); resetTokens.set(t, Date.now() + 10 * 60e3); return t; },
    hasCode: () => users().every(u => u.rhash) })); });
}
module.exports = {start};
