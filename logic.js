"use strict";
// Règles métier partagées par l'API locale (HTTP) et le serveur MCP pour Claude.
const {rid, today} = require("./store");

const TYPES = {
  tranche: {label: "Tranche d'achat", prefix: "ACH", coll: true},
  livraison: {label: "Livraison pesée", prefix: "LIV", coll: true},
  commission: {label: "Commission versée", prefix: "COM", coll: true},
  frais: {label: "Frais collecteur", prefix: "FRC", coll: true},
  depense: {label: "Dépense hors achat", prefix: "DEP", coll: false},
  vente: {label: "Vente", prefix: "VTE", coll: false},
};
const FIELDS = {
  tranche: ["date", "collectorId", "montant", "prixKg", "tauxComm", "etat", "note"],
  livraison: ["date", "collectorId", "kg", "sacs", "note"],
  commission: ["date", "collectorId", "montant", "note"],
  frais: ["date", "collectorId", "montant", "raison", "note"],
  depense: ["date", "montant", "categorie", "raison", "note"],
  vente: ["date", "kg", "prixKg", "acheteur", "note"],
};
const NUMF = new Set(["montant", "prixKg", "tauxComm", "kg", "sacs"]);
const DEFAULT_PARAMS = {venteMin: 250, venteMax: 750, ventePas: 10, achatMin: 100, achatMax: 350, achatPas: 5, prixVenteHyp: 400, tauxPerte: 0.05, commStandard: 20, prixPlafond: 250, loyerMensuel: 20000, moisStockage: 5, magasin: "", debut: "", tauxComm: [20, 15, 10]};
const N = v => (typeof v === "number" && isFinite(v)) ? v : (parseFloat(String(v ?? "").replace(/\s/g, "").replace(",", ".")) || 0);
const err = (message, code = "invalid_argument") => { throw {code, message}; };
const nowISO = () => new Date().toISOString();
const r0 = v => Math.round(v || 0);
const r1 = v => Math.round((v || 0) * 10) / 10;

/* ---------- lecture ---------- */
function campaigns(st) { return st.list("campaigns").map(d => ({id: d.id, ...d.data})); }
function pickCamp(st, c, write) {
  const all = campaigns(st);
  if (!all.length) err("Aucune campagne. Créez-en une avec creer_campagne.", "not_found");
  if (!c) {
    const act = all.filter(x => !x.archived);
    if (write && act.length > 1) err("Plusieurs campagnes actives : précisez le paramètre campagne (" + act.map(x => x.code + " = " + x.name).join(", ") + ").");
    const last = x => ops(st, x.id).reduce((m, o) => (o.createdAt || "") > m ? o.createdAt : m, x.createdAt || "");
    return act.sort((a, b) => last(b).localeCompare(last(a)))[0] || all[0];
  }
  const s = String(c).toLowerCase();
  return all.find(x => x.id.toLowerCase() === s || (x.code || "").toLowerCase() === s || (x.name || "").toLowerCase() === s) ||
    all.find(x => (x.name || "").toLowerCase().includes(s) || (x.produit || "").toLowerCase().includes(s)) || err("Campagne introuvable : " + c, "not_found");
}
const params = camp => { const p = {...DEFAULT_PARAMS, ...(camp.params || {})}; if (camp.params?.venteMin == null && (camp.params?.prixListe || []).length) { p.venteMin = Math.min(...camp.params.prixListe); p.venteMax = Math.max(...camp.params.prixListe); } return p; };
const cols = (st, cid) => st.list("campaigns/" + cid + "/collectors").map(d => ({id: d.id, ...d.data}));
const ops = (st, cid) => st.list("campaigns/" + cid + "/ops").map(d => ({id: d.id, ...d.data}));
function pickCol(st, cid, c) {
  if (!c) return null;
  const s = String(c).toLowerCase(); const all = cols(st, cid);
  return all.find(x => x.id.toLowerCase() === s || (x.name || "").toLowerCase() === s) || all.find(x => (x.name || "").toLowerCase().startsWith(s)) || err("Collecteur introuvable : " + c + ". Collecteurs : " + all.map(x => x.name).join(", "), "not_found");
}
function pickOp(st, cid, ref) {
  const s = String(ref || "").toUpperCase();
  return ops(st, cid).find(o => o.id.toUpperCase() === s || (o.ref || "").toUpperCase() === s) || err("Opération introuvable : " + ref, "not_found");
}

function compute(st, camp) {
  const p = params(camp); const C = cols(st, camp.id); const L = ops(st, camp.id).filter(o => !o.deleted);
  const name = id => C.find(c => c.id === id)?.name || id;
  const by = {}; const ens = id => by[id] || (by[id] = {collecteur: name(id), id, injecte: 0, kgAchetes: 0, kgLivres: 0, sacs: 0, commDue: 0, commVersee: 0, frais: 0});
  C.forEach(c => { if (!c.archived) ens(c.id); });
  let dep = 0, vKg = 0, vMt = 0;
  for (const o of L) {
    if (o.type === "tranche") { const c = ens(o.collectorId); const k = N(o.prixKg) ? N(o.montant) / N(o.prixKg) : 0; c.injecte += N(o.montant); c.kgAchetes += k; c.commDue += k * N(o.tauxComm); }
    else if (o.type === "livraison") { const c = ens(o.collectorId); c.kgLivres += N(o.kg); c.sacs += N(o.sacs); }
    else if (o.type === "commission") ens(o.collectorId).commVersee += N(o.montant);
    else if (o.type === "frais") ens(o.collectorId).frais += N(o.montant);
    else if (o.type === "depense") dep += N(o.montant);
    else if (o.type === "vente") { vKg += N(o.kg); vMt += N(o.kg) * N(o.prixKg); }
  }
  const rows = Object.values(by);
  const t = rows.reduce((a, r) => { for (const k of ["injecte", "kgAchetes", "kgLivres", "sacs", "commDue", "commVersee", "frais"]) a[k] += r[k]; return a; }, {injecte: 0, kgAchetes: 0, kgLivres: 0, sacs: 0, commDue: 0, commVersee: 0, frais: 0});
  const totalInjecte = t.injecte + dep + t.frais; const cout = totalInjecte + t.commDue;
  const enStock = Math.max(0, t.kgLivres - vKg); const vendable = enStock * (1 - N(p.tauxPerte));
  const scen = price => { const recette = vendable * price; const benef = vMt + recette - cout; return {prixVente: price, recette: r0(recette), benefice: r0(benef), rendement_pct: r1(totalInjecte ? benef / totalInjecte * 100 : 0)}; };
  return {
    campagne: camp.name, code: camp.code, produit: camp.produit, archivee: !!camp.archived,
    achats: {stock_achete_kg: r0(t.kgAchetes), prix_moyen_achat: r0(t.kgAchetes ? t.injecte / t.kgAchetes : 0), decaisse_achat: r0(t.injecte), depenses_hors_achat: r0(dep), frais_collecteurs: r0(t.frais), total_injecte: r0(totalInjecte)},
    stock: {livre_kg: r0(t.kgLivres), sacs: t.sacs, non_livre_kg: r0(t.kgAchetes - t.kgLivres), vendu_kg: r0(vKg), en_magasin_kg: r0(enStock), vendable_apres_perte_kg: r0(vendable), taux_perte_pct: r1(N(p.tauxPerte) * 100)},
    commissions: {dues: r0(t.commDue), versees: r0(t.commVersee), en_attente: r0(t.commDue - t.commVersee)},
    cout_total: r0(cout),
    scenario: scen(N(p.prixVenteHyp)), seuil_rentabilite: r0(vendable ? (cout - vMt) / vendable : 0),
    ventes_reelles: {kg: r0(vKg), encaisse: r0(vMt), benefice_reel_a_ce_jour: vKg ? r0(vMt - cout) : null},
    collecteurs: rows.map(r => ({collecteur: r.collecteur, injecte: r0(r.injecte), kg_achetes: r0(r.kgAchetes), prix_moyen: r0(r.kgAchetes ? r.injecte / r.kgAchetes : 0), kg_livres: r0(r.kgLivres), non_livres_kg: r0(r.kgAchetes - r.kgLivres), commission_due: r0(r.commDue), commission_versee: r0(r.commVersee), reste_a_payer: r0(r.commDue - r.commVersee), frais: r0(r.frais)})),
    _scen: scen,
  };
}

/* ---------- écriture ---------- */
function journal(st, cid, entry, by) { st.set("campaigns/" + cid + "/journal/" + rid("j"), {at: nowISO(), by, ...entry}); }
function nextRef(st, cid, type) {
  let max = 0; ops(st, cid).forEach(o => { if (o.type === type && o.ref) { const n = parseInt(o.ref.split("-")[1], 10); if (n > max) max = n; } });
  return TYPES[type].prefix + "-" + String(max + 1).padStart(3, "0");
}
const summary = (st, cid, o) => {
  const c = o.collectorId && TYPES[o.type].coll ? (cols(st, cid).find(x => x.id === o.collectorId)?.name || "") + " · " : "";
  if (o.type === "tranche") return c + N(o.montant) + " CFA à " + N(o.prixKg) + " F/kg";
  if (o.type === "livraison") return c + N(o.kg) + " kg" + (N(o.sacs) ? ", " + o.sacs + " sacs" : "");
  if (o.type === "vente") return N(o.kg) + " kg à " + N(o.prixKg) + " F/kg";
  return c + N(o.montant) + " CFA" + (o.raison ? " · " + o.raison : "");
};
// noms de champs acceptés en français simple
const ALIAS = {prix_kg: "prixKg", prix: "prixKg", taux_commission: "tauxComm", commission: "tauxComm", collecteur: "collectorId", motif: "raison", poids_kg: "kg", quantite_kg: "kg"};
function normInput(st, cid, input, type) {
  const o = {};
  for (let [k, v] of Object.entries(input || {})) {
    k = ALIAS[k] || k;
    if (!FIELDS[type].includes(k)) continue;
    if (k === "collectorId") v = pickCol(st, cid, v)?.id || "";
    else if (NUMF.has(k)) v = v === "" || v == null ? "" : N(v);
    else if (k === "date") { v = String(v || ""); if (/^\d{2}\/\d{2}\/\d{4}$/.test(v)) v = v.split("/").reverse().join("-"); if (v && !/^\d{4}-\d{2}-\d{2}$/.test(v)) err("Date invalide : " + v + " (format AAAA-MM-JJ ou JJ/MM/AAAA)"); }
    else v = String(v ?? "");
    o[k] = v;
  }
  return o;
}
function diff(st, cid, type, a, b) {
  const ch = [];
  for (const f of FIELDS[type]) if (String(a[f] ?? "") !== String(b[f] ?? "")) ch.push({field: f, from: String(a[f] ?? "vide"), to: String(b[f] ?? "vide")});
  return ch;
}
function createOp(st, campArg, type, input, by) {
  if (!TYPES[type]) err("Type inconnu : " + type + ". Types : " + Object.keys(TYPES).join(", "));
  const camp = pickCamp(st, campArg, true); const p = params(camp);
  const o = {type, date: today(), collectorId: "", montant: "", prixKg: "", tauxComm: p.commStandard, etat: "Validé", kg: "", sacs: "", raison: "", categorie: "Divers", acheteur: "", note: "", pieces: [], ...normInput(st, camp.id, input, type)};
  const need = {tranche: ["montant", "prixKg"], livraison: ["kg"], commission: ["montant"], frais: ["montant", "raison"], depense: ["montant", "raison"], vente: ["kg", "prixKg"]}[type];
  const miss = need.filter(f => o[f] === "" || o[f] == null); if (TYPES[type].coll && !o.collectorId) miss.push("collecteur");
  if (miss.length) err("Champs manquants : " + miss.join(", "));
  if (type === "vente") o.montant = N(o.kg) * N(o.prixKg);
  const id = rid("o"); o.ref = nextRef(st, camp.id, type); o.createdAt = nowISO(); o.createdBy = by; o.deleted = false;
  st.set("campaigns/" + camp.id + "/ops/" + id, o);
  journal(st, camp.id, {action: "création", opId: id, opType: type, ref: o.ref, summary: TYPES[type].label + " · " + summary(st, camp.id, o), changes: []}, by);
  return {id, ...o};
}
function updateOp(st, campArg, ref, changes, by) {
  const camp = pickCamp(st, campArg, true); const o = pickOp(st, camp.id, ref);
  const nw = {...o, ...normInput(st, camp.id, changes, o.type), updatedAt: nowISO(), updatedBy: by}; delete nw.id;
  if (o.type === "vente") nw.montant = N(nw.kg) * N(nw.prixKg);
  const ch = diff(st, camp.id, o.type, o, nw); if (!ch.length) return {message: "Aucun changement", ref: o.ref};
  st.set("campaigns/" + camp.id + "/ops/" + o.id, nw);
  journal(st, camp.id, {action: "modification", opId: o.id, opType: o.type, ref: o.ref, summary: TYPES[o.type].label + " · " + summary(st, camp.id, nw), changes: ch}, by);
  return {id: o.id, ...nw};
}
function setDeleted(st, campArg, ref, del, by, reason) {
  const camp = pickCamp(st, campArg, true); const o = pickOp(st, camp.id, ref);
  const nw = {...o, deleted: del}; delete nw.id;
  if (del) { nw.deletedAt = nowISO(); nw.deletedBy = by; } else { nw.restoredAt = nowISO(); nw.restoredBy = by; }
  st.set("campaigns/" + camp.id + "/ops/" + o.id, nw);
  journal(st, camp.id, {action: del ? "suppression" : "restauration", opId: o.id, opType: o.type, ref: o.ref, summary: TYPES[o.type].label + " · " + summary(st, camp.id, nw) + (reason ? " · motif : " + reason : ""), changes: []}, by);
  return {ref: o.ref, supprimee: del};
}
function demoCalc(a) {
  const tranches = a.tranches?.length ? a.tranches : [{montant: a.budget, prix: a.prix_achat}];
  let inj = 0, kg = 0; tranches.forEach(t => { if (N(t.prix) > 0) { inj += N(t.montant); kg += N(t.montant) / N(t.prix); } });
  const pv = N(a.prix_vente); const comm = kg * N(a.commission ?? 15);
  const fixes = N(a.frais) + N(a.depenses) + N(a.loyer_mensuel) * N(a.mois_stockage);
  const f = (1 - N(a.non_livre_pct) / 100) * (1 - N(a.perte_pct ?? 5) / 100);
  const vend = kg * f; const cout = inj + comm + fixes; const recette = vend * pv; const benef = recette - cout;
  return {budget: r0(inj), kg_achetes: r0(kg), prix_moyen_achat: r1(kg ? inj / kg : 0), kg_vendables: r0(vend), commissions: r0(comm), frais_fixes: r0(fixes), cout_total: r0(cout), recette: r0(recette), benefice: r0(benef),
    rendement_sur_cout_pct: r1(cout ? benef / cout * 100 : 0), seuil_vente: r1(vend ? cout / vend : 0), prix_achat_maximum: r1(inj + fixes ? inj * (f * pv - N(a.commission ?? 15)) / (inj + fixes) : 0)};
}

/* ---------- outils (MCP et API HTTP) ---------- */
const S = (props, req = []) => ({type: "object", properties: props, required: req});
const str = d => ({type: "string", description: d}); const num = d => ({type: "number", description: d});
const CAMP = str("Campagne : code (KAR26), id ou nom. Par défaut la campagne active la plus récente.");
const OPFIELDS = {date: str("Date AAAA-MM-JJ ou JJ/MM/AAAA"), collecteur: str("Nom du collecteur"), montant: num("Montant en CFA"), prix_kg: num("Prix en F/kg"), kg: num("Poids en kg"), sacs: num("Nombre de sacs"),
  taux_commission: num("Commission en F/kg (tranche)"), etat: str("Validé, En cours ou Non entamé"), motif: str("Motif (frais, dépense)"), categorie: str("Matériel, Transport, Loyer, Frais de retrait, Commission, Divers"), acheteur: str("Acheteur (vente)"), note: str("Note libre")};

const TOOLS = {
  lister_campagnes: {description: "Liste les campagnes (produit, année, code, archivée).", input: S({}),
    run: st => campaigns(st).map(c => ({id: c.id, nom: c.name, code: c.code, produit: c.produit, annee: c.annee, archivee: !!c.archived}))},
  synthese_campagne: {description: "Tableau de bord d'une campagne : achats, stock, commissions, coût total, scénario de vente, seuil, synthèse par collecteur. Option prix_vente pour simuler un autre prix.", input: S({campagne: CAMP, prix_vente: num("Prix de vente à simuler (F/kg)")}),
    run: (st, a) => { const c = pickCamp(st, a.campagne); const k = compute(st, c); if (a.prix_vente) k.scenario = k._scen(N(a.prix_vente)); delete k._scen; return k; }},
  lister_operations: {description: "Liste les opérations (tranches, livraisons, commissions, frais, dépenses, ventes) avec filtres.", input: S({campagne: CAMP, type: str("tranche, livraison, commission, frais, depense ou vente"), collecteur: str("Nom du collecteur"), depuis: str("Date de début AAAA-MM-JJ"), jusqua: str("Date de fin AAAA-MM-JJ"), inclure_supprimees: {type: "boolean"}, limite: num("Nombre maximum (défaut 200)")}),
    run: (st, a) => { const c = pickCamp(st, a.campagne); const col = a.collecteur ? pickCol(st, c.id, a.collecteur) : null; const C = cols(st, c.id);
      return ops(st, c.id).filter(o => (a.inclure_supprimees || !o.deleted) && (!a.type || o.type === a.type) && (!col || o.collectorId === col.id) && (!a.depuis || (o.date || "") >= a.depuis) && (!a.jusqua || (o.date || "") <= a.jusqua))
        .sort((x, y) => (x.date || "").localeCompare(y.date || "")).slice(-(N(a.limite) || 200))
        .map(o => ({ref: o.ref, id: o.id, type: o.type, date: o.date, collecteur: C.find(x => x.id === o.collectorId)?.name || "", montant: o.montant, prix_kg: o.prixKg, kg: o.type === "tranche" && N(o.prixKg) ? r0(N(o.montant) / N(o.prixKg)) : o.kg, sacs: o.sacs, taux_commission: o.type === "tranche" ? o.tauxComm : undefined, etat: o.type === "tranche" ? o.etat : undefined, motif: o.raison, categorie: o.type === "depense" ? o.categorie : undefined, acheteur: o.acheteur, note: o.note, pieces: (o.pieces || []).length, supprimee: !!o.deleted})); }},
  ajouter_operation: {description: "Ajoute une opération. tranche : collecteur, montant, prix_kg (taux_commission, etat). livraison : collecteur, kg, sacs. commission : collecteur, montant. frais : collecteur, montant, motif. depense : montant, motif, categorie. vente : kg, prix_kg, acheteur. Écrit dans le journal.",
    input: S({campagne: CAMP, type: str("tranche, livraison, commission, frais, depense ou vente"), ...OPFIELDS}, ["type"]),
    run: (st, a, by) => { const {campagne, type, ...rest} = a; return createOp(st, campagne, type, rest, by); }},
  modifier_operation: {description: "Modifie une opération par sa référence (ex. ACH-012). Seuls les champs fournis changent. L'ancienne valeur est gardée dans le journal.",
    input: S({campagne: CAMP, ref: str("Référence (ACH-012) ou id"), ...OPFIELDS}, ["ref"]),
    run: (st, a, by) => { const {campagne, ref, ...rest} = a; return updateOp(st, campagne, ref, rest, by); }},
  supprimer_operation: {description: "Supprime une opération (suppression réversible, visible dans le journal).", input: S({campagne: CAMP, ref: str("Référence ou id"), motif: str("Motif de la suppression")}, ["ref"]),
    run: (st, a, by) => setDeleted(st, a.campagne, a.ref, true, by, a.motif)},
  restaurer_operation: {description: "Restaure une opération supprimée.", input: S({campagne: CAMP, ref: str("Référence ou id")}, ["ref"]),
    run: (st, a, by) => setDeleted(st, a.campagne, a.ref, false, by)},
  lister_collecteurs: {description: "Liste les collecteurs d'une campagne.", input: S({campagne: CAMP}),
    run: (st, a) => cols(st, pickCamp(st, a.campagne).id).map(c => ({id: c.id, nom: c.name, telephone: c.tel, zone: c.zone, archive: !!c.archived}))},
  ajouter_collecteur: {description: "Ajoute un collecteur à une campagne.", input: S({campagne: CAMP, nom: str("Nom"), telephone: str("Téléphone"), zone: str("Zone de collecte")}, ["nom"]),
    run: (st, a, by) => { const c = pickCamp(st, a.campagne, true); const id = String(a.nom).normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/[^A-Za-z0-9]+/g, "-").toLowerCase() + "-" + rid().slice(-4);
      st.set("campaigns/" + c.id + "/collectors/" + id, {name: a.nom, tel: a.telephone || "", zone: a.zone || "", archived: false, createdAt: nowISO(), createdBy: by});
      journal(st, c.id, {action: "création", summary: "Collecteur · " + a.nom, changes: []}, by); return {id, nom: a.nom}; }},
  modifier_parametres: {description: "Modifie les paramètres d'une campagne (prix de vente hypothèse, fourchettes de prix, perte, commission standard, plafond, loyer, mois de stockage, magasin).",
    input: S({campagne: CAMP, prix_vente_hypothese: num("F/kg"), prix_vente_min: num("F/kg"), prix_vente_max: num("F/kg"), pas_vente: num("F/kg"), prix_achat_min: num("F/kg"), prix_achat_max: num("F/kg"), pas_achat: num("F/kg"), taux_perte_pct: num("%"), commission_standard: num("F/kg"), prix_achat_plafond: num("F/kg"), loyer_mensuel: num("CFA"), mois_stockage: num("mois"), magasin: str("Lieu du magasin")}),
    run: (st, a, by) => { const c = pickCamp(st, a.campagne, true); const map = {prix_vente_hypothese: "prixVenteHyp", prix_vente_min: "venteMin", prix_vente_max: "venteMax", pas_vente: "ventePas", prix_achat_min: "achatMin", prix_achat_max: "achatMax", pas_achat: "achatPas", commission_standard: "commStandard", prix_achat_plafond: "prixPlafond", loyer_mensuel: "loyerMensuel", mois_stockage: "moisStockage", magasin: "magasin"};
      const p = params(c); const ch = [];
      for (const [k, f] of Object.entries(map)) if (a[k] != null) { const v = f === "magasin" ? String(a[k]) : N(a[k]); if (String(p[f]) !== String(v)) ch.push({field: f, from: String(p[f]), to: String(v)}); p[f] = v; }
      if (a.taux_perte_pct != null) { ch.push({field: "tauxPerte", from: String(p.tauxPerte), to: String(N(a.taux_perte_pct) / 100)}); p.tauxPerte = N(a.taux_perte_pct) / 100; }
      const d = {...c, params: p}; delete d.id; st.set("campaigns/" + c.id, d);
      journal(st, c.id, {action: "paramètres", summary: "Paramètres de la campagne", changes: ch}, by); return {campagne: c.name, parametres: p}; }},
  creer_campagne: {description: "Crée une campagne (produit, année, code, fourchettes de prix).", input: S({produit: str("Produit, ex. Soja"), annee: num("Année"), code: str("Code court, ex. SOJ27"), magasin: str("Magasin"), prix_achat_min: num("F/kg"), prix_achat_max: num("F/kg"), prix_vente_min: num("F/kg"), prix_vente_max: num("F/kg")}, ["produit"]),
    run: (st, a, by) => { const year = N(a.annee) || new Date().getFullYear(); const code = String(a.code || (a.produit.normalize("NFD").replace(/[^A-Za-z]/g, "").slice(0, 3).toUpperCase() + String(year).slice(2))).replace(/[^A-Za-z0-9]/g, "").toUpperCase();
      const p = {...DEFAULT_PARAMS, magasin: a.magasin || ""}; if (a.prix_achat_min) p.achatMin = N(a.prix_achat_min); if (a.prix_achat_max) { p.achatMax = N(a.prix_achat_max); p.prixPlafond = N(a.prix_achat_max); }
      if (a.prix_vente_min) p.venteMin = N(a.prix_vente_min); if (a.prix_vente_max) p.venteMax = N(a.prix_vente_max); if (a.prix_vente_min && a.prix_vente_max) p.prixVenteHyp = Math.round((p.venteMin + p.venteMax) / 10) * 5;
      if (a.prix_vente_min || a.prix_achat_max) { p.ventePas = 5; p.achatPas = 5; }
      const id = code.toLowerCase() + "-" + rid().slice(-4);
      st.set("campaigns/" + id, {name: "Campagne " + a.produit + " " + year, produit: a.produit, annee: year, code, params: p, archived: false, createdAt: nowISO(), createdBy: by});
      journal(st, id, {action: "création", summary: "Création de la campagne " + a.produit + " " + year, changes: []}, by); return {id, code}; }},
  simuler: {description: "Simule un scénario d'achat et de vente sans rien enregistrer. Donner budget et prix_achat, ou une liste de tranches {montant, prix}.",
    input: S({budget: num("CFA"), prix_achat: num("F/kg"), tranches: {type: "array", items: S({montant: num("CFA"), prix: num("F/kg")})}, prix_vente: num("F/kg"), commission: num("F/kg, défaut 15"), perte_pct: num("défaut 5"), non_livre_pct: num("défaut 0"), frais: num("CFA"), depenses: num("CFA"), loyer_mensuel: num("CFA"), mois_stockage: num("mois")}, ["prix_vente"]),
    run: (st, a) => demoCalc(a)},
  journal: {description: "Dernières entrées du journal des modifications d'une campagne.", input: S({campagne: CAMP, limite: num("défaut 50")}),
    run: (st, a) => { const c = pickCamp(st, a.campagne); return st.list("campaigns/" + c.id + "/journal").map(d => d.data).sort((x, y) => (y.at || "").localeCompare(x.at || "")).slice(0, N(a.limite) || 50); }},
};

module.exports = {TOOLS, TYPES, compute, pickCamp, campaigns};
