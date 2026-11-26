"use strict";
// Serveur MCP (stdio) : permet à Claude de lire et modifier le registre.
// Lancé par Claude Desktop avec l'exécutable de l'appli et ELECTRON_RUN_AS_NODE=1.
const path = require("path");
const {Store, readConfig} = require("./store");
const {TOOLS} = require("./logic");

const cfg = readConfig();
let store = null;
function getStore() {
  if (store) return store;
  if (!cfg || !cfg.dataDir) throw {code: "not_ready", message: "Ouvrez une première fois l'application Registre Collecte pour créer la base de données."};
  store = new Store(cfg.dataDir); return store;
}
const send = m => process.stdout.write(JSON.stringify(m) + "\n");
const VERSION = "1.3.0";

async function handle(msg) {
  const {id, method, params} = msg;
  if (id === undefined) return; // notification
  try {
    if (method === "initialize") return send({jsonrpc: "2.0", id, result: {protocolVersion: params?.protocolVersion || "2024-11-05", capabilities: {tools: {}}, serverInfo: {name: "registre-collecte", version: VERSION},
      instructions: "Registre Collecte : campagnes de collecte agricole (karité, soja…) avec collecteurs, tranches d'achat, livraisons, commissions, frais, dépenses et ventes. Montants en CFA, prix en F/kg. Chaque modification est signée « Claude » dans le journal."}});
    if (method === "ping") return send({jsonrpc: "2.0", id, result: {}});
    if (method === "tools/list") return send({jsonrpc: "2.0", id, result: {tools: Object.entries(TOOLS).map(([name, t]) => ({name, description: t.description, inputSchema: t.input}))}});
    if (method === "tools/call") {
      const t = TOOLS[params?.name];
      if (!t) return send({jsonrpc: "2.0", id, result: {isError: true, content: [{type: "text", text: "Outil inconnu : " + params?.name}]}});
      try {
        const live = readConfig();
        if (live && live.mcpEnabled === false) throw {message: "L'accès de Claude est désactivé dans Registre Collecte (Paramètres > Sécurité)."};
        const out = await t.run(getStore(), params.arguments || {}, "claude");
        return send({jsonrpc: "2.0", id, result: {content: [{type: "text", text: JSON.stringify(out, null, 2)}]}});
      } catch (e) { return send({jsonrpc: "2.0", id, result: {isError: true, content: [{type: "text", text: e?.message || String(e)}]}}); }
    }
    if (method === "resources/list") return send({jsonrpc: "2.0", id, result: {resources: []}});
    if (method === "prompts/list") return send({jsonrpc: "2.0", id, result: {prompts: []}});
    send({jsonrpc: "2.0", id, error: {code: -32601, message: "Méthode inconnue : " + method}});
  } catch (e) { send({jsonrpc: "2.0", id, error: {code: -32603, message: e?.message || String(e)}}); }
}
let buf = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", chunk => {
  buf += chunk; let i;
  while ((i = buf.indexOf("\n")) >= 0) {
    const line = buf.slice(0, i).trim(); buf = buf.slice(i + 1);
    if (!line) continue;
    let msg; try { msg = JSON.parse(line); } catch (e) { send({jsonrpc: "2.0", id: null, error: {code: -32700, message: "JSON invalide"}}); continue; }
    if (Array.isArray(msg)) msg.forEach(handle); else handle(msg);
  }
});
process.stdin.on("end", () => process.exit(0));
