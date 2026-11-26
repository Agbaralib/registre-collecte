// Adaptateur : connexion par compte, puis même API que la version web (window.claude.use) branchée sur le serveur local.
(function () {
  const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({"&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"}[c]));
  const api = async (m, p, body) => {
    const r = await fetch(p, {method: m, credentials: "same-origin", headers: {"Content-Type": "application/json"}, body: body === undefined ? undefined : JSON.stringify(body)});
    const j = await r.json().catch(() => null);
    if (r.status === 401 && !p.startsWith("/api/auth/")) { location.reload(); }
    if (!r.ok) throw {code: (j && j.code) || "unavailable", message: (j && j.message) || r.statusText};
    return j;
  };
  window.__deskApi = api;

  /* ---------- écran de connexion ---------- */
  const css = `.lg-wrap{position:fixed;inset:0;z-index:100;background:var(--bg);display:flex;align-items:center;justify-content:center;padding:16px;overflow-y:auto}
  .lg{width:100%;max-width:400px;background:var(--surface);border:1px solid var(--line);border-radius:14px;padding:28px;display:flex;flex-direction:column;gap:14px;box-shadow:var(--shadow)}
  .lg h1{font-family:var(--f-display);font-size:1.4rem;margin:0}.lg p{margin:0;color:var(--muted);font-size:.9rem}
  .lg label{font-size:.8rem;font-weight:600;color:var(--muted);display:flex;flex-direction:column;gap:5px}
  .lg input{padding:10px 12px;border:1px solid var(--line);border-radius:8px;background:var(--bg);font:inherit;color:var(--ink)}
  .lg button{padding:11px;border:0;border-radius:8px;background:var(--accent);color:var(--accent-ink);font:inherit;font-weight:700;cursor:pointer}
  .lg button:disabled{opacity:.6}.lg .err{color:var(--bad);font-size:.85rem;min-height:1.2em}
  .lg select{padding:10px 12px;border:1px solid var(--line);border-radius:8px;background:var(--bg);font:inherit;color:var(--ink)}
  .lg .lk{color:var(--accent);font-size:.88rem;text-align:center;font-weight:600}.lg .small{font-size:.8rem}
  .lg .rc{font-family:var(--f-mono);font-size:1.25rem;letter-spacing:.06em;text-align:center;padding:14px;border-radius:10px;background:var(--accent-soft);user-select:all;overflow-wrap:anywhere}
  .lg .mark{width:44px;height:44px;border-radius:11px;background:var(--accent);display:grid;place-items:center}`;
  const MARK = '<div class="mark"><svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="var(--accent-ink)" stroke-width="2" stroke-linecap="round"><path d="M5 19C5 10 11 5 20 4c-1 9-6 15-15 15z"/><path d="M5 19l8-8"/></svg></div>';
  const pwFields = (l1, ac) => '<label>' + l1 + '<input id="lg_pw" type="password" required autocomplete="' + ac + '"></label>' + (ac === "new-password" ? '<label>Confirmer le mot de passe<input id="lg_pw2" type="password" required autocomplete="new-password"></label>' : "");
  function showLogin(state) {
    return new Promise(resolve => {
      const st = document.createElement("style"); st.textContent = css; document.head.appendChild(st);
      const w = document.createElement("div"); w.className = "lg-wrap"; document.body.appendChild(w);
      const $ = id => w.querySelector("#" + id);
      const resetToken = new URLSearchParams(location.search).get("reset");
      const finish = async (r, pw) => {
        let code = r.recoveryCode;
        if (!code && r.user && !r.user.hasRecovery && pw) { try { code = (await api("POST", "/api/auth/recovery-code", {current: pw})).recoveryCode; } catch (e) {} }
        if (resetToken) history.replaceState(null, "", "/");
        if (!code) { w.remove(); resolve(r.user); return; }
        w.innerHTML = '<div class="lg">' + MARK + '<h1>Votre code de récupération</h1><p>Si vous oubliez votre mot de passe, ce code permet de le changer. Notez-le sur papier ou dans un endroit sûr, hors de ce PC. Il ne sera plus affiché.</p>' +
          '<div class="rc">' + esc(code) + '</div><p>Chaque code ne sert qu\'une fois. Après usage, un nouveau code vous est donné.</p><button type="button" id="lg_ok">J\'ai noté le code</button></div>';
        $("lg_ok").focus(); $("lg_ok").onclick = () => { w.remove(); resolve(r.user); };
      };
      const form = (html, submit) => {
        w.innerHTML = '<form class="lg" autocomplete="on">' + MARK + html + '<div class="err" role="alert" id="lg_err"></div></form>';
        const f = w.querySelector("form"); const first = f.querySelector("input,select"); first && first.focus();
        f.addEventListener("submit", async e => {
          e.preventDefault(); const err = $("lg_err"); const btn = f.querySelector('button[type="submit"]'); err.textContent = "";
          if ($("lg_pw2") && $("lg_pw").value !== $("lg_pw2").value) { err.textContent = "Les deux mots de passe ne correspondent pas."; return; }
          btn.disabled = true;
          try { await submit(); } catch (x) { err.textContent = x.message || "Opération impossible."; btn.disabled = false; }
        });
        w.querySelectorAll("[data-go]").forEach(b => b.onclick = () => views[b.dataset.go]());
      };
      const views = {
        setup: () => form('<h1>Bienvenue</h1><p>Créez le compte administrateur. Il protège l\'accès aux chiffres, aux pièces et aux paramètres.</p>' +
          '<label>Nom complet<input id="lg_name" required autocomplete="name"></label><label>Identifiant<input id="lg_login" required autocomplete="username" autocapitalize="none" spellcheck="false"></label>' +
          pwFields("Mot de passe", "new-password") + '<p>Au moins 8 caractères. Un code de récupération vous sera donné à l\'étape suivante.</p><button type="submit">Créer le compte</button>',
          async () => finish(await api("POST", "/api/auth/setup", {name: $("lg_name").value, login: $("lg_login").value, password: $("lg_pw").value}))),
        login: () => form('<h1>Registre Collecte</h1><p>' + (state.expired ? "Session verrouillée. " : "") + 'Connectez-vous pour continuer.</p>' +
          '<label>Identifiant<input id="lg_login" required autocomplete="username" autocapitalize="none" spellcheck="false"></label>' + pwFields("Mot de passe", "current-password") +
          '<button type="submit">Se connecter</button><a href="#" class="lk" data-go="forgot">Mot de passe oublié ?</a>',
          async () => { const pw = $("lg_pw").value; await finish(await api("POST", "/api/auth/login", {login: $("lg_login").value, password: pw}), pw); }),
        forgot: () => form('<h1>Mot de passe oublié</h1><p>Entrez votre identifiant et votre code de récupération, puis choisissez un nouveau mot de passe.</p>' +
          '<label>Identifiant<input id="lg_login" required autocomplete="username" autocapitalize="none" spellcheck="false"></label><label>Code de récupération<input id="lg_code" required autocomplete="off" autocapitalize="characters" spellcheck="false" placeholder="XXXXX-XXXXX-XXXXX-XXXXX"></label>' +
          pwFields("Nouveau mot de passe", "new-password") + '<button type="submit">Changer le mot de passe</button>' +
          '<p class="small">Pas de code ? Un administrateur peut vous donner un nouveau mot de passe dans Paramètres. Si c\'est le mot de passe administrateur qui est perdu, utilisez sur ce PC le menu <b>Aide &gt; Mot de passe oublié</b> de l\'application.</p><a href="#" class="lk" data-go="login">Retour à la connexion</a>',
          async () => finish(await api("POST", "/api/auth/recover", {login: $("lg_login").value, code: $("lg_code").value, password: $("lg_pw").value}))),
        reset: async () => {
          let info; try { info = await api("GET", "/api/auth/local-reset?t=" + encodeURIComponent(resetToken)); }
          catch (e) { history.replaceState(null, "", "/"); form('<h1>Lien expiré</h1><p>' + esc(e.message) + '</p><button type="submit">Retour</button>', async () => views.login()); return; }
          form('<h1>Réinitialiser un administrateur</h1><p>Réinitialisation lancée depuis ce PC. Elle sera inscrite dans le journal de sécurité.</p>' +
            '<label>Compte<select id="lg_uid">' + info.admins.map(a => '<option value="' + esc(a.id) + '">' + esc(a.name) + " (" + esc(a.login) + ")</option>").join("") + '</select></label>' +
            pwFields("Nouveau mot de passe", "new-password") + '<button type="submit">Enregistrer et se connecter</button><a href="#" class="lk" data-go="login">Annuler</a>',
            async () => finish(await api("POST", "/api/auth/local-reset", {token: resetToken, uid: $("lg_uid").value, password: $("lg_pw").value})));
        },
      };
      w.addEventListener("click", e => { if (e.target.closest(".lk")) e.preventDefault(); });
      (state.setup ? views.setup : resetToken ? views.reset : views.login)();
    });
  }

  /* ---------- session ---------- */
  const ready = (async () => {
    const st = await api("GET", "/api/auth/state");
    const user = st.user || await showLogin({...st, expired: sessionStorage.getItem("rc_locked") === "1"});
    sessionStorage.removeItem("rc_locked");
    window.__AUTH__ = {user, lockMinutes: st.lockMinutes};
    // verrouillage après inactivité
    let last = Date.now(), lastPing = 0;
    const act = () => { last = Date.now(); if (last - lastPing > 60e3) { lastPing = last; api("GET", "/api/auth/ping").catch(() => {}); } };
    ["mousemove", "keydown", "pointerdown", "wheel", "touchstart"].forEach(ev => addEventListener(ev, act, {passive: true}));
    setInterval(() => { if (Date.now() - last > st.lockMinutes * 60e3) window.__lock(true); }, 15e3);
    return user;
  })();
  window.__lock = async auto => { try { await fetch("/api/auth/logout" + (auto ? "?auto=1" : ""), {method: "POST"}); } catch (e) {} sessionStorage.setItem("rc_locked", auto ? "1" : "0"); location.reload(); };

  /* ---------- données ---------- */
  const listeners = new Set();
  ready.then(() => { const es = new EventSource("/api/events"); es.onmessage = () => listeners.forEach(f => f()); });
  const meta = {fromCache: false, hasPendingWrites: false};
  const snap = docs => ({docs: docs.map(d => ({id: d.id, exists: true, data: () => d.data, metadata: meta})), size: docs.length, empty: !docs.length, docChanges: () => [], metadata: meta});
  const rnd = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
  function query(col, ord, lim) {
    const run = async () => {
      let docs = await api("GET", "/api/db/" + col) || [];
      if (ord) docs.sort((a, b) => { const x = a.data[ord[0]] ?? "", y = b.data[ord[0]] ?? ""; return (x < y ? -1 : x > y ? 1 : 0) * (ord[1] === "desc" ? -1 : 1); });
      if (lim) docs = docs.slice(0, lim);
      return snap(docs);
    };
    return {
      orderBy: (f, d) => query(col, [f, d || "asc"], lim), limit: n => query(col, ord, n), where: () => query(col, ord, lim), get: run,
      onSnapshot(next, err) { let alive = true, busy = false, again = false;
        const f = async () => { if (busy) { again = true; return; } busy = true; try { const s = await run(); if (alive) next(s); } catch (e) { err && err(e); } busy = false; if (again) { again = false; f(); } };
        listeners.add(f); f(); return () => { alive = false; listeners.delete(f); }; },
    };
  }
  function doc(p) {
    return {id: p.split("/").pop(), path: p,
      get: async () => { const r = await api("GET", "/api/db/" + p); return {id: p.split("/").pop(), exists: !!r, data: () => r ? r.data : undefined, metadata: meta}; },
      set: d => api("PUT", "/api/db/" + p, d), update: d => api("PATCH", "/api/db/" + p, d), delete: () => api("DELETE", "/api/db/" + p),
      collection: s => coll(p + "/" + s)};
  }
  function coll(c) { return Object.assign(query(c), {path: c, doc: id => doc(c + "/" + (id || rnd())), add: async d => { const r = doc(c + "/" + rnd()); await r.set(d); return r; }}); }
  const db = {collection: coll, doc};
  let names = {}; const FIXED = {claude: "Claude", api: "API", "import": "Import du tableur", systeme: "Correction automatique"};
  const loadNames = () => api("GET", "/api/auth/names").then(n => { names = n; }).catch(() => {});
  const role = () => window.__AUTH__.user.role;
  const user = {id: async () => window.__AUTH__.user.id, isOwner: async () => role() === "admin", canEdit: async () => role() === "admin", can: async c => c === "data.write" || c === "assets.write" ? role() !== "lecture" : role() === "admin",
    me: async () => ({id: window.__AUTH__.user.id, name: window.__AUTH__.user.name, isOwner: role() === "admin", canEdit: role() === "admin", email: null, avatarUrl: "", color: "#2C6648"}),
    profiles: async ids => { await loadNames(); return Object.fromEntries([].concat(ids).map(i => [i, {id: i, name: names[i] || FIXED[i] || (/^u_/.test(i) ? "Utilisateur web" : i), avatarUrl: "", color: "#888", email: null, isMe: i === window.__AUTH__.user.id, guest: false}])); }};
  const assets = {upload: async (blob, o = {}) => {
    const r = await fetch("/api/assets", {method: "POST", headers: {"Content-Type": o.type || blob.type, "X-Name": encodeURIComponent(o.name || ""), "X-Folder": encodeURIComponent(o.folder || "")}, body: blob});
    const j = await r.json(); if (!r.ok) throw j; return j; }, list: async () => ({assets: [], usage: {}}), delete: async () => ({deleted: false})};
  const downloads = {save: async ({filename, data}) => {
    const r = await fetch("/api/export", {method: "POST", headers: {"X-Filename": encodeURIComponent(filename)}, body: data instanceof Blob ? data : new Blob([data])});
    const j = await r.json(); if (!r.ok) throw j; return j; }};
  const caps = {db, user, assets, downloads};
  window.claude = {use: async n => { await ready; if (n === "assets" && role() === "lecture") return null; return caps[n] || null; }};
})();
