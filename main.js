"use strict";
const {app, BrowserWindow, shell, Menu, dialog, screen} = require("electron");
const path = require("path");
const fs = require("fs");
const crypto = require("crypto");
const net = require("net");
const {Store, readConfig, writeConfig} = require("./store");
const server = require("./server");

if (!app.requestSingleInstanceLock()) { app.quit(); }
let win = null;
app.on("second-instance", () => { if (win) { if (win.isMinimized()) win.restore(); win.focus(); } });

const portFree = port => new Promise(ok => { const s = net.createServer(); s.once("error", () => ok(false)); s.once("listening", () => s.close(() => ok(true))); s.listen(port, "127.0.0.1"); });
const mcpScript = () => app.isPackaged ? path.join(process.resourcesPath, "mcp", "mcp.js") : path.join(__dirname, "mcp.js");
const mcpConfig = () => ({command: process.execPath, args: [mcpScript()], env: {ELECTRON_RUN_AS_NODE: "1"}});

function claudeConfigFiles() {
  const out = [];
  if (process.env.APPDATA) out.push(path.join(process.env.APPDATA, "Claude", "claude_desktop_config.json"));
  if (process.env.LOCALAPPDATA) {
    try { for (const d of fs.readdirSync(path.join(process.env.LOCALAPPDATA, "Packages"))) if (/^Claude_/i.test(d) || /^AnthropicPBC/i.test(d)) out.push(path.join(process.env.LOCALAPPDATA, "Packages", d, "LocalCache", "Roaming", "Claude", "claude_desktop_config.json")); } catch (e) {}
  }
  if (process.platform === "darwin") out.push(path.join(app.getPath("home"), "Library", "Application Support", "Claude", "claude_desktop_config.json"));
  return out;
}
function installMcp() {
  const files = claudeConfigFiles(); if (!files.length) return {ok: false, message: "Dossier de configuration de Claude introuvable."};
  const existing = files.filter(f => fs.existsSync(path.dirname(f)));
  const targets = existing.length ? existing : [files[0]]; const done = [];
  for (const f of targets) {
    let cfg = {};
    if (fs.existsSync(f)) { try { cfg = JSON.parse(fs.readFileSync(f, "utf8")); } catch (e) { return {ok: false, message: "Le fichier " + f + " n'est pas un JSON valide. Corrigez-le puis réessayez."}; } fs.copyFileSync(f, f + ".avant-registre.bak"); }
    cfg.mcpServers = {...(cfg.mcpServers || {}), "registre-collecte": mcpConfig()};
    fs.mkdirSync(path.dirname(f), {recursive: true}); fs.writeFileSync(f, JSON.stringify(cfg, null, 2)); done.push(f);
  }
  return {ok: true, files: done, message: "Registre Collecte est ajouté à Claude. Quittez complètement Claude puis rouvrez-le pour l'activer."};
}

async function boot() {
  let cfg = readConfig();
  if (!cfg) cfg = {token: crypto.randomBytes(24).toString("hex"), port: 47821, dataDir: path.join(app.getPath("documents"), "Registre Collecte")};
  if (!(await portFree(cfg.port))) { for (let p = 47822; p < 47900; p++) if (await portFree(p)) { cfg.port = p; break; } }
  writeConfig(cfg);
  const store = new Store(cfg.dataDir);
  if (store.isEmpty()) {
    const seed = app.isPackaged ? path.join(process.resourcesPath, "seed.json") : path.join(__dirname, "seed.json");
    try { const d = JSON.parse(fs.readFileSync(seed, "utf8")); store.importDocs(d.docs || d); } catch (e) {}
  }
  const srv = await server.start({store, cfg, uiDir: path.join(__dirname, "ui"), hooks: {
    version: app.getVersion(), reveal: f => shell.showItemInFolder(f), openFolder: d => shell.openPath(d), mcpConfig, installMcp,
  }});
  const origin = "http://127.0.0.1:" + cfg.port;
  // fenêtre adaptée à l'écran : taille et position mémorisées, sinon 90 % de la zone utile, maximisée sur les petits écrans
  const wa = screen.getPrimaryDisplay().workArea; const sb = cfg.window;
  const visible = sb && screen.getAllDisplays().some(d => sb.x >= d.workArea.x - 50 && sb.y >= d.workArea.y - 50 && sb.x + 200 <= d.workArea.x + d.workArea.width && sb.y + 100 <= d.workArea.y + d.workArea.height);
  const b = visible ? sb : {width: Math.round(Math.min(1500, wa.width * 0.9)), height: Math.round(Math.min(980, wa.height * 0.9))};
  win = new BrowserWindow({...b, ...(visible ? {} : {center: true}), minWidth: 360, minHeight: 480, show: false, title: "Registre Collecte", backgroundColor: "#F3F5EF", icon: path.join(__dirname, "ui", "icon.png"), webPreferences: {contextIsolation: true, sandbox: true}});
  if ((visible && sb.maximized) || (!visible && (wa.width < 1440 || wa.height < 860))) win.maximize();
  win.once("ready-to-show", () => win.show());
  const remember = () => { if (win.isDestroyed()) return; const r = win.getNormalBounds(); cfg.window = {...r, maximized: win.isMaximized()}; writeConfig(cfg); };
  let rt; ["resize", "move", "maximize", "unmaximize"].forEach(ev => win.on(ev, () => { clearTimeout(rt); rt = setTimeout(remember, 600); }));
  win.on("close", remember);
  // zoom de base selon la densité de l'écran (portables 1366 px, écrans 4K)
  win.webContents.on("did-finish-load", () => { const w = screen.getDisplayMatching(win.getBounds()).workAreaSize.width; win.webContents.setZoomFactor(w < 1300 ? 0.9 : w > 2400 ? 1.15 : 1); });
  win.webContents.setWindowOpenHandler(({url}) => {
    if (url.startsWith(origin + "/_blob/")) return {action: "allow", overrideBrowserWindowOptions: {width: 1000, height: 800, title: "Pièce justificative", autoHideMenuBar: true}};
    if (/^https?:/.test(url)) shell.openExternal(url);
    return {action: "deny"};
  });
  win.webContents.on("will-navigate", (e, url) => { if (!url.startsWith(origin)) { e.preventDefault(); if (/^https?:/.test(url)) shell.openExternal(url); } });
  Menu.setApplicationMenu(Menu.buildFromTemplate([
    {label: "Fichier", submenu: [
      {label: "Ouvrir le dossier des données", click: () => shell.openPath(cfg.dataDir)},
      {label: "Ouvrir les sauvegardes", click: () => shell.openPath(store.backupDir)},
      {type: "separator"}, {role: "quit", label: "Quitter"}]},
    {label: "Affichage", submenu: [{role: "reload", label: "Actualiser"}, {role: "togglefullscreen", label: "Plein écran"}, {role: "zoomIn", label: "Zoom avant"}, {role: "zoomOut", label: "Zoom arrière"}, {role: "resetZoom", label: "Taille normale"}, {type: "separator"}, {role: "toggleDevTools", label: "Outils de développement"}]},
    {label: "Aide", submenu: [
      {label: "Mot de passe oublié (réinitialiser un administrateur)…", click: async () => {
        const r = await dialog.showMessageBox(win, {type: "warning", buttons: ["Continuer", "Annuler"], defaultId: 1, cancelId: 1, title: "Réinitialiser un mot de passe",
          message: "Réinitialiser le mot de passe d'un administrateur ?", detail: "Cette action est possible uniquement depuis ce PC et sera inscrite dans le journal de sécurité. Le lien reste valable 10 minutes."});
        if (r.response === 0) win.loadURL(origin + "/?reset=" + srv.issueResetToken());
      }},
      {type: "separator"},{label: "À propos", click: () => dialog.showMessageBox(win, {title: "Registre Collecte", message: "Registre Collecte " + app.getVersion(), detail: "Données : " + cfg.dataDir + "\nAPI locale : " + origin + "/api/v1/"})}]},
  ]));
  win.loadURL(origin + "/");
  setupUpdates();
}
// mises à jour automatiques depuis les versions publiées sur GitHub
function setupUpdates() {
  if (!app.isPackaged) return;
  let autoUpdater; try { ({autoUpdater} = require("electron-updater")); } catch (e) { return; }
  autoUpdater.autoDownload = true; autoUpdater.autoInstallOnAppQuit = true;
  autoUpdater.on("update-downloaded", async info => {
    const r = await dialog.showMessageBox(win, {type: "info", buttons: ["Redémarrer maintenant", "Plus tard"], defaultId: 0, cancelId: 1, title: "Mise à jour prête",
      message: "La version " + info.version + " de Registre Collecte est prête.", detail: "Vos données ne sont pas touchées. Si vous choisissez « Plus tard », elle s'installera à la prochaine fermeture de l'application."});
    if (r.response === 0) autoUpdater.quitAndInstall();
  });
  autoUpdater.on("error", () => {}); // hors ligne : on réessaiera plus tard
  const check = () => autoUpdater.checkForUpdates().catch(() => {});
  setTimeout(check, 8000); setInterval(check, 6 * 3600e3);
}
app.whenReady().then(boot).catch(e => { dialog.showErrorBox("Registre Collecte", "Démarrage impossible : " + (e?.message || e)); app.quit(); });
app.on("window-all-closed", () => app.quit());
