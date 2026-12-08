/* CIED Platform – interfaccia web (nessuna dipendenza esterna).
 * Due ambienti: personale sanitario (#/dashboard, ...) e analista (#/coorte, ...).
 * Tutti i dati arrivano dalle API /api/...; il testo è sempre inserito come testo
 * (mai come HTML), così un valore ricevuto da un dispositivo non può eseguire codice. */
"use strict";

// ---------------------------------------------------------------- utilità
const $app = document.getElementById("app");
const SVGNS = "http://www.w3.org/2000/svg";

function h(tag, attrs, ...kids) {
  const el = document.createElement(tag);
  setAttrs(el, attrs);
  append(el, kids);
  return el;
}
function s(tag, attrs, ...kids) {
  const el = document.createElementNS(SVGNS, tag);
  setAttrs(el, attrs);
  append(el, kids);
  return el;
}
function setAttrs(el, attrs) {
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v === null || v === undefined || v === false) continue;
    if (k.startsWith("on")) el.addEventListener(k.slice(2), v);
    else if (k === "class") el.setAttribute("class", v);
    else if (k === "style") el.setAttribute("style", v);
    else if (k === "value" && "value" in el) el.value = v;
    else if (k === "checked" || k === "disabled" || k === "selected") el[k] = !!v;
    else el.setAttribute(k, v === true ? "" : v);
  }
}
function append(el, kids) {
  for (const k of kids.flat(Infinity)) {
    if (k === null || k === undefined || k === false) continue;
    el.append(k instanceof Node ? k : document.createTextNode(String(k)));
  }
}
const ICON = {
  logo: () => s("svg", {width: 28, height: 28, viewBox: "0 0 28 28", "aria-hidden": "true"},
    s("rect", {width: 28, height: 28, rx: 7, fill: "#0B6E79"}),
    s("path", {d: "M5 15h4l2-5 3 9 2.5-6 1.5 2H23", stroke: "#fff", "stroke-width": 2, fill: "none",
               "stroke-linecap": "round", "stroke-linejoin": "round"})),
  search: () => s("svg", {width: 18, height: 18, viewBox: "0 0 24 24", fill: "none", stroke: "#5B6875",
                          "stroke-width": 2, "aria-hidden": "true"}, s("circle", {cx: 11, cy: 11, r: 7}), s("path", {d: "m20 20-3.5-3.5"})),
  lock: () => s("svg", {width: 18, height: 18, viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", "stroke-width": 2,
                        "aria-hidden": "true"}, s("rect", {x: 5, y: 11, width: 14, height: 9, rx: 2}), s("path", {d: "M8 11V8a4 4 0 0 1 8 0v3"})),
  shield: () => s("svg", {width: 14, height: 14, viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", "stroke-width": 2,
                          "aria-hidden": "true"}, s("path", {d: "M12 3 4 6v6c0 4.5 3.4 8.2 8 9 4.6-.8 8-4.5 8-9V6z"})),
  ok: () => s("svg", {width: 20, height: 20, viewBox: "0 0 24 24", fill: "none", stroke: "#1E7A46", "stroke-width": 2.5,
                      "aria-hidden": "true"}, s("path", {d: "M5 12l5 5L20 7"})),
  bad: () => s("svg", {width: 20, height: 20, viewBox: "0 0 24 24", fill: "none", stroke: "#B42318", "stroke-width": 2.5,
                       "aria-hidden": "true"}, s("circle", {cx: 12, cy: 12, r: 9}), s("path", {d: "M12 7v6M12 16.5v.5"})),
  na: () => s("svg", {width: 20, height: 20, viewBox: "0 0 24 24", fill: "none", stroke: "#5B6875", "stroke-width": 2,
                      "aria-hidden": "true"}, s("circle", {cx: 12, cy: 12, r: 9})),
  ext: () => s("svg", {width: 14, height: 14, viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", "stroke-width": 2,
                       "aria-hidden": "true"}, s("path", {d: "M14 4h6v6M20 4l-9 9M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5"})),
  dot: (color) => s("svg", {width: 10, height: 10, "aria-hidden": "true"}, s("circle", {cx: 5, cy: 5, r: 5, fill: color})),
};

class ApiError extends Error { constructor(msg, status) { super(msg); this.status = status; } }

async function api(path, {method = "GET", body, raw = false} = {}) {
  const opt = {method, headers: {}, credentials: "same-origin"};
  if (body !== undefined) { opt.headers["Content-Type"] = "application/json"; opt.body = JSON.stringify(body); }
  const r = await fetch(path, opt);
  if (r.status === 401 && path !== "/api/login") { state.user = null; location.hash = "#/accesso"; throw new ApiError("Sessione scaduta", 401); }
  if (!r.ok) {
    let msg = `Errore ${r.status}`;
    try { const d = await r.json(); msg = typeof d.detail === "string" ? d.detail : (d.detail || []).map(x => x.msg).join("; ") || msg; } catch (_) {}
    throw new ApiError(msg, r.status);
  }
  return raw ? r : r.json();
}

let toastTimer;
function toast(msg, err = false) {
  const t = document.getElementById("toast");
  t.textContent = msg; t.className = "show" + (err ? " err" : "");
  clearTimeout(toastTimer); toastTimer = setTimeout(() => (t.className = ""), err ? 6000 : 3000);
}

const pad = n => String(n).padStart(2, "0");
const MESI = ["gennaio", "febbraio", "marzo", "aprile", "maggio", "giugno", "luglio", "agosto", "settembre", "ottobre", "novembre", "dicembre"];
const GIORNI = ["Domenica", "Lunedì", "Martedì", "Mercoledì", "Giovedì", "Venerdì", "Sabato"];
function d(iso) { return iso ? new Date(iso.length === 10 ? iso + "T00:00:00" : iso) : null; }
function fDate(iso) { const x = d(iso); return x ? `${pad(x.getDate())}/${pad(x.getMonth() + 1)}/${x.getFullYear()}` : "—"; }
function fTime(iso) { const x = d(iso); return x ? `${pad(x.getHours())}:${pad(x.getMinutes())}` : ""; }
function fDT(iso) { return iso ? `${fDate(iso)} ${fTime(iso)}` : "—"; }
function fRel(iso) {
  const x = d(iso); if (!x) return "—";
  const today = new Date(); today.setHours(0, 0, 0, 0);
  const day = new Date(x); day.setHours(0, 0, 0, 0);
  const diff = Math.round((today - day) / 864e5);
  if (diff === 0) return `oggi ${fTime(iso)}`;
  if (diff === 1) return `ieri ${fTime(iso)}`;
  return `${pad(x.getDate())}/${pad(x.getMonth() + 1)}${x.getFullYear() !== today.getFullYear() ? "/" + x.getFullYear() : ""} ${fTime(iso)}`;
}
function fNum(v, dec) {
  if (v === null || v === undefined || v === "") return "—";
  const n = Number(v);
  const digits = dec ?? (Math.abs(n) >= 100 || Number.isInteger(n) ? 0 : 1);
  return n.toLocaleString("it-IT", {minimumFractionDigits: digits, maximumFractionDigits: digits});
}
function age(birth) {
  const b = d(birth); if (!b) return null;
  const t = new Date(); let a = t.getFullYear() - b.getFullYear();
  if (t.getMonth() < b.getMonth() || (t.getMonth() === b.getMonth() && t.getDate() < b.getDate())) a--;
  return a;
}
function todayISO() { const t = new Date(); return `${t.getFullYear()}-${pad(t.getMonth() + 1)}-${pad(t.getDate())}`; }
function longToday() { const t = new Date(); return `${GIORNI[t.getDay()]} ${t.getDate()} ${MESI[t.getMonth()]} ${t.getFullYear()}`; }
function initials(a, b) { return ((a || "?")[0] + (b || "")[0] || "").toUpperCase(); }
const debounce = (fn, ms = 250) => { let t; return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); }; };

const DEVICE = {PM: "Pacemaker", ICD: "ICD", CRT_D: "CRT-D", CRT_P: "CRT-P", Monitor: "Loop recorder"};
const devLabel = (type, model) => {
  const base = DEVICE[type] || type || "Dispositivo";
  if (!model) return base;
  if (type === "Monitor") return `${base}`;
  if (/\bDR\b|DR-T/.test(model)) return `${base} bicamerale`;
  if (/\bSR\b|SR-T|VR-T|\bVR\b/.test(model)) return `${base} monocamerale`;
  return base;
};
const PRIO = {HIGH: "Rossa", MEDIUM: "Gialla", LOW: "Bassa"};
const prio = p => h("span", {class: "prio " + (p || "LOW")}, h("i"), PRIO[p] || "Da verificare");
const EPISODE = {
  Epis_ATAF: "FA/flutter atriale", Epis_AT: "Tachicardia atriale", Epis_VF: "Fibrillazione ventricolare",
  Epis_VT: "Tachicardia ventricolare", Epis_SVT: "Tachicardia sopraventricolare", Epis_Asystoly: "Pausa/asistolia",
  Epis_Pause: "Pausa", Epis_Brady: "Bradicardia", Epis_HighVentRate: "Frequenza ventricolare elevata",
  Epis_NSVT: "TV non sostenuta", Epis_PatientTrigger: "Registrazione attivata dal paziente",
};
const epLabel = t => EPISODE[t] || (t || "").replace(/^Epis_/, "").replace(/_/g, " ");
const SEX = {M: "M", F: "F", U: "n.d."};
const notifText = n => n.description_short || n.vendor_code || n.universal_code || "Notifica";

// ---------------------------------------------------------------- stato e router
const state = {user: null, counters: null, cohort: {filtri: {periodo: "tutto"}}, icd: "ICD-10-IM"};

function parseHash() {
  const raw = location.hash.replace(/^#\/?/, "");
  const [path, query] = raw.split("?");
  return {parts: path.split("/").filter(Boolean).map(decodeURIComponent), query: new URLSearchParams(query || "")};
}
function go(hash) { if (location.hash === hash) render(); else location.hash = hash; }

const ROUTES = {
  clinico: {
    dashboard: pageDashboard, pazienti: pagePatients, paziente: pagePatient, notifiche: pageNotifications,
    trasmissioni: pageTransmissions, schede: pagePending, scheda: pageImplant, gruppi: pageGroups,
  },
  analista: {
    coorte: pageCohort, misure: p => pageBrowse(p, "v_measurement"), episodi: p => pageBrowse(p, "v_episode"),
    esiti: p => pageBrowse(p, "v_ilr_outcome"), export: pageExport, qualita: pageQuality,
  },
};
const HOME = {clinico: "#/dashboard", analista: "#/coorte"};

async function render() {
  const {parts, query} = parseHash();
  if (!state.user) {
    try { state.user = await api("/api/me"); } catch (_) { state.user = null; }
  }
  if (!state.user) { document.body.className = ""; return pageLogin(); }
  document.body.className = state.user.role;
  const page = ROUTES[state.user.role][parts[0]];
  if (!page) return go(HOME[state.user.role]);
  try {
    await page({parts, query});
  } catch (e) {
    if (e.status === 401) return;
    const main = document.querySelector("main") || $app;
    main.replaceChildren(h("div", {class: "note err", role: "alert"}, e.message));
  }
  window.scrollTo(0, 0);
}
window.addEventListener("hashchange", render);

// ---------------------------------------------------------------- impalcatura
async function shell(active, crumbs) {
  const u = state.user;
  const clin = u.role === "clinico";
  if (clin) { try { state.counters = await api("/api/clinico/contatori"); } catch (_) {} }
  const c = state.counters || {};
  const nav = clin ? [
    ["dashboard", "Dashboard"], ["pazienti", "Pazienti"], ["trasmissioni", "Trasmissioni"],
    ["notifiche", "Notifiche", c.open_notifications ? h("span", {class: "badge red"}, c.open_notifications) : null],
    ["schede", "Schede da completare", c.pending ? h("span", {class: "badge amber"}, c.pending) : null],
    ["gruppi", "Gruppi"],
  ] : [
    ["coorte", "Coorte"], ["misure", "Misure"], ["episodi", "Episodi"], ["esiti", "Esiti loop recorder"],
    ["export", "Export CSV"], ["qualita", "Qualità dei dati"],
  ];
  const syncAge = c.last_sync ? (Date.now() - new Date(c.last_sync)) / 36e5 : null;
  const syncOk = syncAge !== null && syncAge < 26;
  const main = h("main", {id: "main", tabindex: "-1"});
  $app.replaceChildren(
    h("header", {class: "top"},
      h("a", {class: "brand", href: HOME[u.role]}, ICON.logo(), h("b", null, "CIED Platform"), clin ? null : h("span", null, "Analisi")),
      clin ? headerSearch() : null,
      h("div", {class: "who"},
        h("span", {class: "role"}, clin ? "Personale sanitario" : [ICON.shield(), "Analista · dati pseudonimizzati"]),
        h("span", {class: "avatar", "aria-hidden": "true"}, u.initials),
        h("span", null, u.display_name),
        h("button", {class: "linkbtn", onclick: logout, title: "Esci"}, "Esci"))),
    h("div", {class: "shell"},
      h("nav", {class: "side", "aria-label": clin ? "Menu principale" : "Menu analista"},
        nav.map(([k, label, badge]) => h("a", {href: "#/" + k, class: k === active ? "on" : null,
                                              "aria-current": k === active ? "page" : null}, label, badge)),
        clin ? h("div", {class: "sidebox"},
          h("div", {class: "st", style: `color:${syncOk ? "#1E7A46" : "#7A4A00"}`}, ICON.dot(syncOk ? "#1E7A46" : "#D08A00"),
            syncOk ? "Home Monitoring attivo" : "Sincronizzazione da verificare"),
          c.last_sync ? `Ultimo report ricevuto ${fRel(c.last_sync)}` : "Nessun report ricevuto")
        : h("div", {class: "sidebox"}, "Nomi, seriali, ID paziente e link HMSC restano nell'area protetta e non sono mai visibili qui.")),
      main));
  if (crumbs) main.append(h("div", {class: "crumbs"}, crumbs));
  return main;
}

async function logout() {
  await api("/api/logout", {method: "POST"}).catch(() => {});
  state.user = null; state.counters = null;
  go("#/accesso");
}

function headerSearch() {
  const box = h("div", {class: "results hidden", role: "listbox"});
  const input = h("input", {id: "q", type: "search", autocomplete: "off",
                            placeholder: "Cerca per cognome, nome, codice paziente o seriale…"});
  const run = debounce(async () => {
    const q = input.value.trim();
    if (q.length < 2) { box.classList.add("hidden"); return; }
    const r = await api("/api/clinico/pazienti?q=" + encodeURIComponent(q));
    box.replaceChildren(...r.rows.slice(0, 6).map(p => h("a", {href: `#/paziente/${p.patient_no}`, role: "option"},
      h("div", {style: "font-weight:500"}, `${p.name_family || ""} ${p.name_given || ""}`),
      h("div", {class: "sub2"}, `${p.patient_no} · ${SEX[p.sex] || "—"} · ${p.birth_date ? age(p.birth_date) + " a" : ""} · ${p.devices || "nessun dispositivo"}`))),
      r.total > 6 ? h("a", {href: "#/pazienti?q=" + encodeURIComponent(q)}, h("span", {class: "s13"}, `Tutti i ${r.total} risultati`)) : null,
      r.total === 0 ? h("div", {class: "empty"}, "Nessun paziente trovato") : null);
    box.classList.remove("hidden");
  });
  input.addEventListener("input", run);
  input.addEventListener("keydown", e => {
    if (e.key === "Enter") { box.classList.add("hidden"); go("#/pazienti?q=" + encodeURIComponent(input.value.trim())); }
    if (e.key === "Escape") box.classList.add("hidden");
  });
  input.addEventListener("blur", () => setTimeout(() => box.classList.add("hidden"), 200));
  return h("div", {class: "search"}, h("label", {for: "q", class: "sr"}, "Cerca paziente"), ICON.search(), input, box);
}

// ---------------------------------------------------------------- accesso
function pageLogin() {
  const err = h("div", {class: "note err hidden", role: "alert"});
  const user = h("input", {class: "i", id: "u", autocomplete: "username", required: true});
  const pass = h("input", {class: "i", id: "p", type: "password", autocomplete: "current-password", required: true});
  const btn = h("button", {class: "btn primary wide", type: "submit"}, "Accedi");
  const form = h("form", {onsubmit: async e => {
    e.preventDefault(); btn.disabled = true; err.classList.add("hidden");
    try {
      state.user = await api("/api/login", {method: "POST", body: {username: user.value, password: pass.value}});
      go(HOME[state.user.role]);
    } catch (x) { err.textContent = x.message; err.classList.remove("hidden"); btn.disabled = false; pass.select(); }
  }},
    h("div", null, h("label", {class: "f", for: "u"}, "Nome utente"), user),
    h("div", null, h("label", {class: "f", for: "p"}, "Password"), pass), err, btn);
  $app.replaceChildren(h("div", {class: "login"}, h("div", {class: "box"}, h("div", {class: "card"},
    ICON.logo(), h("h1", null, "CIED Platform"),
    h("p", {class: "muted", style: "margin:0"}, "Integrazione dei dati dei dispositivi cardiaci impiantabili"),
    form,
    h("div", {class: "roles"},
      h("div", {class: "c"}, h("b", null, "Personale sanitario"), h("br"), "Dati identificativi, ogni accesso è registrato"),
      h("div", {class: "a"}, h("b", null, "Analista"), h("br"), "Solo dati pseudonimizzati"))))));
  user.focus();
}

// ================================================================ CLINICO
function notifTable(list, {compact = false} = {}) {
  if (!list.length) return h("div", {class: "empty"}, "Nessuna notifica da valutare.");
  return h("div", {class: "tw"}, h("table", {class: "t"},
    h("thead", null, h("tr", null, h("th", null, "Priorità"), h("th", null, "Paziente"), h("th", null, "Dispositivo"),
      h("th", null, "Evento"), h("th", null, compact ? "Ricevuta" : "Aggiornata"), compact ? null : h("th", null, "Stato"), h("th"))),
    h("tbody", null, list.map(n => h("tr", null,
      h("td", null, prio(n.priority)),
      h("td", {style: "white-space:nowrap"}, n.patient_no ? [h("div", {style: "font-weight:500"}, `${n.name_family || ""} ${n.name_given || ""}`),
        h("div", {class: "sub2", style: "white-space:nowrap"}, `${n.patient_no} · ${SEX[n.sex] || "—"} · ${n.birth_date ? age(n.birth_date) + " a" : ""}`)]
        : h("span", {class: "muted"}, "paziente non associato")),
      h("td", {class: "s13"}, devLabel(n.device_type, n.model), h("div", {class: "sub2"}, n.manufacturer_name || "")),
      h("td", null, notifText(n)),
      h("td", {class: "s13 muted", style: "white-space:nowrap"}, fRel(n.update_dtm || n.dtm)),
      compact ? null : h("td", {class: "s13"}, n.is_open ? "da valutare"
        : n.reviewed_by ? `valutata da ${n.reviewed_by}, ${fRel(n.reviewed_at)}` : "vista nel Service Center"),
      h("td", null, n.patient_no ? h("a", {href: `#/paziente/${n.patient_no}`, style: "font-weight:600;font-size:13px"}, "Apri") : null))))));
}

async function pageDashboard() {
  const main = await shell("dashboard");
  const data = await api("/api/clinico/dashboard");
  const k = data.kpi;
  let filter = "ALL";
  const tableBox = h("div");
  const drawTable = () => tableBox.replaceChildren(notifTable(data.notifications.filter(n => filter === "ALL" || n.priority === filter), {compact: true}));
  const segBtn = (key, label) => h("button", {class: "btn sm" + (filter === key ? " on" : ""), "aria-pressed": String(filter === key),
    onclick: e => { filter = key; e.currentTarget.parentNode.querySelectorAll(".btn").forEach(b => { b.classList.toggle("on", b === e.currentTarget); b.setAttribute("aria-pressed", b === e.currentTarget); }); drawTable(); }}, label);
  drawTable();
  main.append(
    h("div", {class: "pagehead"}, h("div", null, h("h1", null, "Dashboard"),
      h("p", null, `${longToday()}${k.last_sync ? " · dati Home Monitoring aggiornati " + fRel(k.last_sync) : ""}`)),
      h("a", {class: "btn primary", href: "#/pazienti"}, "Cerca paziente")),
    h("div", {class: "kpis"},
      kpi("Pazienti seguiti", fNum(k.patients), `${fNum(k.active_devices)} dispositivi attivi`),
      kpi("Notifiche da valutare", fNum(k.open_notifications),
        h("span", null, h("span", {style: "color:#B42318;font-weight:600"}, `${k.open_high} rosse`), " · ",
          h("span", {style: "color:#7A4A00;font-weight:600"}, `${k.open_medium} gialle`))),
      kpi("Trasmissioni ultime 24 h", fNum(k.sessions_24h), `da ${fNum(k.devices_24h)} dispositivi`),
      kpi("Schede impianto da completare", fNum(k.pending), "dispositivi senza scheda clinica")),
    h("div", {class: "cols"},
      h("section", {class: "card flush col-main", style: "gap:0"},
        h("div", {class: "card-head"}, h("h2", null, "Notifiche Home Monitoring da valutare"),
          h("div", {class: "seg"}, segBtn("ALL", "Tutte"), segBtn("HIGH", "Rosse"), segBtn("MEDIUM", "Gialle"))),
        tableBox,
        h("div", {style: "padding:14px 20px", class: "s13"},
          h("a", {href: "#/notifiche"}, k.open_notifications > data.notifications.length ? `Vedi tutte le ${k.open_notifications} notifiche` : "Vai all'elenco delle notifiche"))),
      h("aside", {class: "col-side", style: "gap:24px"},
        h("section", {class: "card"},
          h("h2", null, "Dispositivi senza scheda clinica"),
          h("p", {class: "sub", style: "margin:4px 0 14px;font-size:13px;color:#5B6875"}, "Arrivati da Home Monitoring, manca la scheda d'impianto."),
          data.pending.length ? data.pending.map(p => h("div", {class: "list-row"},
            h("div", null, h("div", {style: "font-weight:500"}, p.patient_no ? `${p.name_family} ${p.name_given}` : "Paziente non indicato"),
              h("div", {class: "sub2"}, `${devLabel(p.device_type, p.model)} · prima trasmissione ${fDate(p.first_session)}`)),
            h("a", {href: `#/scheda/${p.device_pk}`, style: "font-size:13px;font-weight:600"}, "Completa")))
            : h("div", {class: "muted s13"}, "Tutti i dispositivi hanno la scheda clinica."),
          data.pending_total > data.pending.length ? h("div", {class: "list-row s13"},
            h("a", {href: "#/schede"}, `Altri ${data.pending_total - data.pending.length} dispositivi`)) : null),
        h("section", {class: "card"},
          h("h2", {style: "margin-bottom:14px"}, "Ultimi pazienti consultati"),
          data.recent.length ? h("div", {style: "display:flex;flex-direction:column;gap:10px"}, data.recent.map(r =>
            h("a", {href: `#/paziente/${r.patient_no}`, style: "display:flex;justify-content:space-between;color:#17212B;text-decoration:none"},
              h("span", null, `${r.name_family} ${r.name_given}`), h("span", {class: "sub2"}, fRel(r.last_access)))))
            : h("div", {class: "muted s13"}, "Nessun paziente consultato."),
          h("p", {class: "small muted", style: "margin:14px 0 0"}, "Ogni consultazione è registrata nel registro accessi.")))));
}
function kpi(label, value, note) {
  return h("div", {class: "kpi"}, h("div", {class: "l"}, label), h("div", {class: "v"}, value), h("div", {class: "n"}, note));
}

async function pageNotifications({query}) {
  const main = await shell("notifiche");
  const all = query.get("tutte") === "1";
  const p = query.get("priorita") || "";
  const list = await api(`/api/clinico/notifiche?tutte=${all}${p ? "&priorita=" + p : ""}`);
  const link = (lab, a, pr) => h("a", {class: "btn sm" + (a === all && pr === p ? " on" : ""),
    href: `#/notifiche?tutte=${a ? 1 : 0}${pr ? "&priorita=" + pr : ""}`}, lab);
  main.append(
    h("div", {class: "pagehead"}, h("div", null, h("h1", null, "Notifiche"),
      h("p", null, all ? "Tutte le notifiche ricevute da Home Monitoring" : "Coda unica: prima le rosse, poi le gialle; a parità, prima chi aspetta da più tempo"))),
    h("section", {class: "card flush"},
      h("div", {class: "card-head"}, h("div", {class: "seg"}, link("Da valutare", false, ""), link("Rosse", false, "HIGH"),
        link("Gialle", false, "MEDIUM"), link("Tutte, anche valutate", true, "")), h("span", {class: "s13 muted"}, `${list.length} notifiche`)),
      notifTable(list)));
}

async function pageTransmissions() {
  const main = await shell("trasmissioni");
  const list = await api("/api/clinico/trasmissioni");
  main.append(h("div", {class: "pagehead"}, h("div", null, h("h1", null, "Trasmissioni"),
      h("p", null, "Ultimi report ricevuti da Home Monitoring. Un report già presente non viene importato due volte."))),
    h("section", {class: "card flush"}, list.length ? h("div", {class: "tw"}, h("table", {class: "t"},
      h("thead", null, h("tr", null, ["Ricevuta", "Sessione", "Paziente", "Dispositivo", "Tipo", "Valori"].map((x, i) => h("th", {class: i === 5 ? "num" : null}, x)))),
      h("tbody", null, list.map(t => h("tr", {class: t.patient_no ? "click" : null, onclick: () => t.patient_no && go(`#/paziente/${t.patient_no}/trasmissioni`)},
        h("td", {class: "s13 muted"}, fRel(t.received_at)), h("td", {class: "s13"}, fDT(t.session_dtm)),
        h("td", null, t.patient_no ? `${t.name_family} ${t.name_given}` : "—"),
        h("td", {class: "s13"}, `${devLabel(t.device_type, t.model)} · ${t.model || ""}`),
        h("td", {class: "s13"}, t.session_type === "Remote" ? "Remota" : t.session_type === "InClinic" ? "In ambulatorio" : t.session_type || "—"),
        h("td", {class: "num s13"}, t.observations))))))
      : h("div", {class: "empty"}, "Nessuna trasmissione ricevuta. Avvia la sincronizzazione con scripts\\sync_hm.py.")));
}

async function pagePending() {
  const main = await shell("schede");
  const list = await api("/api/clinico/schede-da-completare");
  main.append(h("div", {class: "pagehead"}, h("div", null, h("h1", null, "Schede da completare"),
      h("p", null, "Dispositivi arrivati da Home Monitoring senza scheda d'impianto. Senza scheda mancano indicazione, patologie e terapia NAO."))),
    h("section", {class: "card flush"}, list.length ? h("div", {class: "tw"}, h("table", {class: "t"},
      h("thead", null, h("tr", null, ["Paziente", "Dispositivo", "Prima trasmissione", "Ultima trasmissione", ""].map(x => h("th", null, x)))),
      h("tbody", null, list.map(p => h("tr", null,
        h("td", null, p.patient_no ? [h("div", {style: "font-weight:500"}, `${p.name_family} ${p.name_given}`), h("div", {class: "sub2"}, p.patient_no)] : "—"),
        h("td", {class: "s13"}, `${devLabel(p.device_type, p.model)} · ${p.model || ""}`),
        h("td", {class: "s13"}, fDate(p.first_session)), h("td", {class: "s13"}, fRel(p.last_session)),
        h("td", null, h("a", {class: "btn sm primary", href: `#/scheda/${p.device_pk}`}, "Completa scheda")))))))
      : h("div", {class: "empty"}, "Tutti i dispositivi hanno la scheda clinica.")));
}

// --- pazienti -------------------------------------------------------------
async function pagePatients({query}) {
  const main = await shell("pazienti");
  const opts = await api("/api/clinico/opzioni");
  const f = {q: query.get("q") || "", produttore: query.get("produttore") || "", modello: query.get("modello") || "",
             gruppo: query.get("gruppo") || "", nao: query.get("nao") || ""};
  const page = +(query.get("pagina") || 0);
  const params = new URLSearchParams(Object.entries({...f, pagina: page}).filter(([, v]) => v !== ""));
  const res = await api("/api/clinico/pazienti?" + params);

  const sel = (id, label, items, val) => h("div", null, h("label", {class: "f light", for: id}, label),
    h("select", {class: "i sm", id}, h("option", {value: ""}, "Tutti"),
      items.map(([v, t]) => h("option", {value: v, selected: String(v) === String(val)}, t))));
  const qInput = h("input", {class: "i sm", id: "fq", type: "search", value: f.q, placeholder: "cognome, nome, codice, modello, seriale…"});
  const form = h("form", {class: "card grid filters", style: "margin-bottom:20px;align-items:end", onsubmit: e => {
    e.preventDefault();
    const p = new URLSearchParams();
    for (const [k, id] of [["q", "fq"], ["produttore", "fm"], ["modello", "fmo"], ["gruppo", "fg"], ["nao", "fn"]]) {
      const v = form.querySelector("#" + id).value.trim(); if (v) p.set(k, v);
    }
    go("#/pazienti?" + p);
  }},
    h("div", {style: "grid-column: span 2"}, h("label", {class: "f light", for: "fq"}, "Cerca"), qInput),
    sel("fm", "Produttore", opts.manufacturers.map(m => [m.code, `${m.name} (${m.patients})`]), f.produttore),
    sel("fmo", "Modello", opts.models.map(m => [m.model, `${m.model} (${m.patients})`]), f.modello),
    sel("fg", "Gruppo", opts.groups.map(g => [g.group_pk, `${g.name} (${g.patients})`]), f.gruppo),
    sel("fn", "Terapia NAO", [["SI", "Sì"], ["NO", "No"], ["NON_INDICATO", "Non indicata"]], f.nao),
    h("div", {class: "row"}, h("button", {class: "btn primary sm", type: "submit"}, "Cerca"), h("a", {class: "btn sm", href: "#/pazienti"}, "Azzera")));

  const checks = [];
  const groupSel = h("select", {class: "i sm", style: "width:auto;min-width:200px", "aria-label": "Gruppo"},
    opts.groups.map(g => h("option", {value: g.group_pk}, g.name)));
  const members = async action => {
    const nos = checks.filter(c => c.checked).map(c => +c.value);
    if (!nos.length) return toast("Seleziona almeno un paziente", true);
    if (!groupSel.value) return toast("Crea prima un gruppo nella pagina Gruppi", true);
    try {
      const r = await api(`/api/clinico/gruppi/${groupSel.value}/membri`, {method: "POST", body: {pazienti: nos, azione: action}});
      toast(action === "aggiungi" ? `${r.changed} pazienti aggiunti al gruppo` : `${r.changed} pazienti tolti dal gruppo`);
      render();
    } catch (e) { toast(e.message, true); }
  };
  const pages = Math.max(1, Math.ceil(res.total / res.page_size));
  const pageLink = p => { const q = new URLSearchParams(params); q.set("pagina", p); return "#/pazienti?" + q; };
  main.append(
    h("div", {class: "pagehead"}, h("div", null, h("h1", null, "Pazienti"),
      h("p", null, "Ogni parola cerca l'inizio di cognome, nome, codice paziente, anno di nascita, modello o seriale."))),
    form,
    h("section", {class: "card flush"},
      h("div", {class: "card-head"}, h("h2", null, `${fNum(res.total)} pazienti`),
        h("span", {class: "s13 muted"}, `pagina ${page + 1} di ${pages}`)),
      res.rows.length ? h("div", {class: "tw"}, h("table", {class: "t"},
        h("thead", null, h("tr", null, h("th", null, h("span", {class: "sr"}, "Seleziona")), ["Paziente", "Nascita", "NAO", "Dispositivi", "Gruppi"].map(x => h("th", null, x)))),
        h("tbody", null, res.rows.map(p => {
          const cb = h("input", {type: "checkbox", value: p.patient_no, "aria-label": `Seleziona ${p.name_family} ${p.name_given}`, onclick: e => e.stopPropagation()});
          checks.push(cb);
          return h("tr", {class: "click", onclick: () => go(`#/paziente/${p.patient_no}`)},
            h("td", null, cb),
            h("td", {style: "white-space:nowrap"}, h("div", {style: "font-weight:500"}, `${p.name_family || ""} ${p.name_given || ""}`), h("div", {class: "sub2"}, `${p.patient_no} · ${SEX[p.sex] || "—"}`)),
            h("td", {class: "s13", style: "white-space:nowrap"}, p.birth_date ? `${fDate(p.birth_date)} (${age(p.birth_date)} a)` : "—"),
            h("td", null, p.nao_therapy === true ? h("span", {class: "pill sm nao"}, "Sì") : p.nao_therapy === false ? "No" : h("span", {class: "muted s13"}, "non indicata")),
            h("td", {class: "s13"}, p.devices || "—"), h("td", {class: "s13"}, p.groups || "—"));
        }))))
        : h("div", {class: "empty"}, "Nessun paziente corrisponde alla ricerca. Prova con meno parole o togli un filtro."),
      h("div", {class: "row", style: "padding:14px 20px;border-top:1px solid #EDF0F3;justify-content:space-between"},
        h("div", {class: "row"}, h("span", {class: "s13 muted"}, "Selezionati:"), groupSel,
          h("button", {class: "btn sm", onclick: () => members("aggiungi")}, "Aggiungi al gruppo"),
          h("button", {class: "btn sm", onclick: () => members("rimuovi")}, "Togli dal gruppo")),
        h("div", {class: "row"},
          page > 0 ? h("a", {class: "btn sm", href: pageLink(page - 1)}, "Precedente") : null,
          page + 1 < pages ? h("a", {class: "btn sm", href: pageLink(page + 1)}, "Successiva") : null))));
}

async function pageGroups() {
  const main = await shell("gruppi");
  const groups = await api("/api/clinico/gruppi");
  const name = h("input", {class: "i", id: "gn", required: true, maxlength: 100});
  const desc = h("input", {class: "i", id: "gd", maxlength: 500});
  main.append(
    h("div", {class: "pagehead"}, h("div", null, h("h1", null, "Gruppi"),
      h("p", null, "Gruppi liberi di pazienti (ambulatori, studi). I pazienti si aggiungono dalla pagina Pazienti."))),
    h("div", {class: "cols"},
      h("section", {class: "card flush col-main"}, groups.length ? h("table", {class: "t"},
        h("thead", null, h("tr", null, h("th", null, "Gruppo"), h("th", null, "Descrizione"), h("th", {class: "num"}, "Pazienti"))),
        h("tbody", null, groups.map(g => h("tr", {class: "click", onclick: () => go(`#/pazienti?gruppo=${g.group_pk}`)},
          h("td", {style: "font-weight:500"}, g.name), h("td", {class: "s13 muted"}, g.description || "—"), h("td", {class: "num"}, g.patients)))))
        : h("div", {class: "empty"}, "Nessun gruppo. Creane uno qui accanto.")),
      h("form", {class: "card col-side", onsubmit: async e => {
        e.preventDefault();
        try { await api("/api/clinico/gruppi", {method: "POST", body: {nome: name.value, descrizione: desc.value || null}}); toast("Gruppo creato"); render(); }
        catch (x) { toast(x.message, true); }
      }}, h("h2", null, "Nuovo gruppo"),
        h("div", null, h("label", {class: "f", for: "gn"}, "Nome ", h("span", {class: "req"}, "*")), name),
        h("div", null, h("label", {class: "f", for: "gd"}, "Descrizione"), desc),
        h("button", {class: "btn primary", type: "submit"}, "Crea gruppo"))));
}

// --- scheda paziente ------------------------------------------------------
async function pagePatient({parts}) {
  const no = parts[1];
  const tab = parts[2] || "riepilogo";
  const main = await shell("pazienti", [h("a", {href: "#/pazienti"}, "Pazienti"), " › "]);
  const data = await api(`/api/clinico/pazienti/${no}`);
  const p = data.patient;
  main.querySelector(".crumbs").append(`${p.name_family || ""} ${p.name_given || ""}`);
  const hm = p.devices.find(dv => dv.hmsc_link);
  const sc = p.identifiers.filter(i => i.system === "BIOTRONIK_HMSC");
  const c = data.counts;
  main.append(
    h("div", {class: "note", role: "note"}, ICON.lock(),
      `Stai consultando dati identificativi. L'accesso di ${fRel(data.last_access)} è stato registrato nel registro accessi.`),
    h("section", {class: "card ident"},
      h("div", {class: "who2"}, h("span", {class: "ini", "aria-hidden": "true"}, initials(p.name_given, p.name_family)),
        h("div", null, h("h1", null, `${p.name_family || ""} ${p.name_given || ""}`),
          h("div", {class: "muted", style: "margin-top:4px"}, "Codice paziente ", h("span", {class: "mono", style: "color:#17212B"}, p.patient_no),
            ` · ${SEX[p.sex] || "sesso n.d."} · ${p.birth_date ? `${p.sex === "F" ? "nata" : "nato"} il ${fDate(p.birth_date)} (${age(p.birth_date)} anni)` : "data di nascita n.d."}`),
          sc.length ? h("div", {class: "sub2", style: "margin-top:4px"}, "ID Service Center: ", h("span", {class: "mono"}, sc[0].value),
            sc.length > 1 ? ` · ${sc.length - 1} alias` : "") : null)),
      h("div", {class: "row"},
        p.nao_therapy === true ? h("span", {class: "pill nao"}, "NAO in corso") : p.nao_therapy === false ? h("span", {class: "pill"}, "Nessuna terapia NAO")
          : h("span", {class: "pill", style: "background:#FFF3D6;color:#7A4A00"}, "NAO non indicata"),
        p.groups.map(g => h("span", {class: "pill"}, g.name))),
      h("div", {class: "row", style: "margin-left:auto"},
        h("button", {class: "btn", onclick: () => naoDialog(p)}, "Modifica NAO"),
        hm ? h("a", {class: "btn primary", href: hm.hmsc_link, target: "_blank", rel: "noopener noreferrer"}, "Apri in HMSC", ICON.ext()) : null)),
    h("div", {class: "tabs", role: "tablist"},
      [["riepilogo", "Riepilogo"], ["trasmissioni", `Trasmissioni (${c.sessions})`], ["episodi", `Episodi (${c.episodes})`],
       ["impianti", `Storia impianti (${c.implants})`], ["notifiche", `Notifiche (${c.notifications})`]].map(([k, l]) =>
        h("a", {role: "tab", href: `#/paziente/${no}/${k}`, class: k === tab ? "on" : null, "aria-selected": String(k === tab)}, l))));
  const body = h("div");
  main.append(body);
  if (tab === "riepilogo") return patientSummary(body, data, no);
  if (tab === "trasmissioni") return patientSessions(body, no);
  if (tab === "episodi") return patientEpisodes(body, no);
  if (tab === "impianti") return body.append(h("div", {class: "cols"}, h("div", {class: "col-main"}, implantHistory(data, true)), h("div", {class: "col-side"})));
  if (tab === "notifiche") return patientNotifications(body, no);
}

function measureValue(m) {
  if (m.value_num === null || m.value_num === undefined) {
    const t = {MOS: "OK (MOS)", RRT: "Sostituzione raccomandata", ERI: "Sostituzione raccomandata", EOS: "Fine servizio"}[m.value_text];
    return t || m.value_text || "—";
  }
  const unit = (m.unit || "").replace("{beats}/min", "bpm").replace("Ohm", "Ω");
  return `${fNum(m.value_num)}${unit ? (unit === "%" ? " %" : " " + unit) : ""}`;
}
function patientSummary(body, data, no) {
  const ls = data.last_session;
  const active = data.implants.find(i => !i.explant_date);
  const measures = data.measures.map(m => {
    const up = m.delta !== null && m.label === "Burden FA" && m.delta >= 2;
    return h("div", {class: "measure"}, h("div", {class: "l"}, m.label), h("div", {class: "v"}, measureValue(m)),
      h("div", {class: "d" + (up ? " up" : "")}, m.delta === null ? (m.value_num === null ? "" : "nessun confronto")
        : Math.abs(m.delta) < 0.05 ? "stabile" : `${m.delta > 0 ? "+" : "−"}${fNum(Math.abs(m.delta))} vs trasm. precedente`),
      h("div", {class: "c", title: "Codice IEEE 11073-10103"}, m.term));
  });
  const chartBox = h("div");
  let days = 90;
  const seg = h("div", {class: "seg"}, [[30, "30 g"], [90, "90 g"], [365, "1 anno"]].map(([v, l]) =>
    h("button", {class: "btn xs" + (v === days ? " on" : ""), "aria-pressed": String(v === days), onclick: e => {
      days = v; seg.querySelectorAll(".btn").forEach(b => { b.classList.toggle("on", b === e.currentTarget); b.setAttribute("aria-pressed", b === e.currentTarget); });
      drawBurden();
    }}, l)));
  const drawBurden = async () => {
    const pts = await api(`/api/clinico/pazienti/${no}/burden?giorni=${days}`);
    chartBox.replaceChildren(pts.length ? burdenChart(pts) : h("div", {class: "empty"}, "Il dispositivo non trasmette il burden di FA."));
  };
  drawBurden();

  const reviewNote = h("textarea", {class: "i", id: "nota", rows: 3, maxlength: 2000});
  const open = data.open_notifications;
  body.append(h("div", {class: "cols"},
    h("div", {class: "col-main"},
      h("section", {class: "card"},
        h("div", {class: "card-head"}, h("h2", null, "Ultima trasmissione"),
          h("span", {class: "s13 muted"}, ls ? `Sessione ${fDT(ls.session_dtm)} · ${devLabel(ls.device_type, ls.model)} ${ls.model || ""}` : "")),
        ls ? (measures.length ? h("div", {class: "measures"}, measures) : h("div", {class: "muted"}, "Nessuna delle misure principali è presente in questa trasmissione."))
          : h("div", {class: "muted"}, "Nessuna trasmissione ricevuta per questo paziente."),
        ls ? h("div", {style: "margin-top:14px"}, h("a", {href: `#/paziente/${no}/trasmissioni`, class: "s13"}, "Tutti i valori delle trasmissioni")) : null),
      h("section", {class: "card"},
        h("div", {class: "card-head"}, h("h2", null, "Burden FA"), seg), chartBox),
      episodesCard(no)),
    h("aside", {class: "col-side"},
      active ? h("section", {class: "card"},
        h("h2", {style: "margin-bottom:12px"}, "Impianto attivo"),
        implantKV(active, data.patient.devices.find(dv => dv.device_pk === active.device_pk)),
        h("a", {href: `#/scheda/${active.device_pk}`, style: "display:inline-block;margin-top:14px;font-size:13px;font-weight:600"}, "Aggiorna scheda (diagnosi, espianto)"))
        : null,
      data.pending_devices.length ? h("div", {class: "note warn", style: "margin:0;display:block"},
        h("b", null, "Scheda d'impianto mancante"), h("br"),
        data.pending_devices.map(dv => h("div", {style: "margin-top:6px"}, `${devLabel(dv.device_type, dv.model)} ${dv.model || ""} · `,
          h("a", {href: `#/scheda/${dv.device_pk}`}, "Completa la scheda")))) : null,
      implantHistory(data, false),
      h("section", {class: "card"},
        h("h2", {style: "margin-bottom:12px"}, "Notifiche da valutare"),
        open.length ? [
          h("ul", {style: "margin:0 0 12px;padding:0;list-style:none;display:flex;flex-direction:column;gap:8px"},
            open.map(n => h("li", {class: "row", style: "align-items:flex-start;flex-wrap:nowrap"}, prio(n.priority),
              h("span", {class: "s13"}, `${notifText(n)} · ${fRel(n.update_dtm || n.dtm)}`)))),
          h("label", {for: "nota", class: "s13 muted"}, "Nota di valutazione (facoltativa)"), reviewNote,
          h("button", {class: "btn primary", style: "margin-top:10px", onclick: async e => {
            e.currentTarget.disabled = true;
            try {
              for (const n of open) await api(`/api/clinico/notifiche/${n.notification_pk}/valuta`, {method: "POST", body: {nota: reviewNote.value || null}});
              toast(open.length > 1 ? `${open.length} notifiche segnate come valutate` : "Notifica segnata come valutata");
              render();
            } catch (x) { toast(x.message, true); e.currentTarget.disabled = false; }
          }}, open.length > 1 ? `Segna ${open.length} notifiche come valutate` : "Segna notifica come valutata")]
          : h("div", {class: "muted s13"}, "Nessuna notifica da valutare.")))));
}

function condList(imp, role) {
  const list = imp.conditions.filter(c => c.role === role);
  if (!list.length) return "—";
  return list.map((c, i) => [i ? ", " : "", c.code === "NONE" ? "Nessuna" : c.label, c.code !== "NONE" ? h("span", {class: "mono small muted"}, ` ${c.code}`) : null,
    c.first_diagnosis_date ? h("span", {class: "small muted"}, ` (dal ${fDate(c.first_diagnosis_date)})`) : null]);
}
function implantKV(imp, dev) {
  return h("dl", {class: "kv"},
    h("dt", null, "Tipo"), h("dd", null, `${devLabel(imp.device_type, imp.model)}`),
    h("dt", null, "Modello"), h("dd", null, `${dev ? dev.manufacturer_name : imp.manufacturer} ${imp.model || ""}`),
    dev && dev.serial ? [h("dt", null, "Seriale"), h("dd", {class: "mono"}, dev.serial)] : null,
    h("dt", null, "Impianto"), h("dd", null, fDate(imp.implant_date)),
    h("dt", null, "Indicazione"), h("dd", null, condList(imp, "INDICAZIONE")),
    imp.conditions.some(c => c.role === "SOSPETTA") ? [h("dt", null, "Sospetta"), h("dd", null, condList(imp, "SOSPETTA"))] : null,
    h("dt", null, "Pregresse"), h("dd", null, condList(imp, "PREGRESSA")),
    imp.conditions.some(c => c.role === "DIAGNOSTICATA") ? [h("dt", null, "Diagnosticate"), h("dd", null, condList(imp, "DIAGNOSTICATA"))] : null,
    h("dt", null, "NAO all'impianto"), h("dd", null, imp.nao_at_implant ? "Sì" : "No"),
    imp.explant_date ? [h("dt", null, "Espianto"), h("dd", null, `${fDate(imp.explant_date)} · ${imp.explant_reason || ""}${imp.explant_reason_note ? " (" + imp.explant_reason_note + ")" : ""}`)] : null,
    imp.notes ? [h("dt", null, "Note"), h("dd", null, imp.notes)] : null);
}
function implantHistory(data, detailed) {
  const items = data.implants.map(i => h("li", null, h("span", {class: "dot" + (i.explant_date ? " off" : "")}),
    h("div", null,
      h("div", {style: "font-weight:600"}, `${devLabel(i.device_type, i.model)} · ${i.explant_date ? "espiantato" : "attivo"}`),
      h("div", {class: "s13 muted"}, i.explant_date ? `${fDate(i.implant_date)} – ${fDate(i.explant_date)}` : `dal ${fDate(i.implant_date)}`),
      i.device_type === "Monitor" && i.explant_date ? h("div", {class: "outcome"},
        i.switched_to_cied ? `Determinante: ${i.ilr_decisive ? "sì" : "no"} · passaggio a CIED terapeutico${i.days_to_next !== null ? ` dopo ${i.days_to_next} giorni` : ""}`
          : "Espiantato senza passaggio a un CIED terapeutico") : null,
      detailed ? h("div", {class: "card", style: "margin-top:10px;padding:14px 16px"},
        implantKV(i, data.patient.devices.find(dv => dv.device_pk === i.device_pk)),
        h("a", {href: `#/scheda/${i.device_pk}`, class: "s13", style: "display:inline-block;margin-top:10px;font-weight:600"}, i.explant_date ? "Apri la scheda" : "Aggiorna scheda")) : null)));
  const pend = data.pending_devices.map(dv => h("li", null, h("span", {class: "dot pend"}), h("div", null,
    h("div", {style: "font-weight:600"}, `${devLabel(dv.device_type, dv.model)} · scheda da completare`),
    h("div", {class: "s13"}, h("a", {href: `#/scheda/${dv.device_pk}`}, "Completa la scheda d'impianto")))));
  return h("section", {class: "card"}, h("h2", {style: "margin-bottom:14px"}, "Storia impianti"),
    items.length || pend.length ? h("ol", {class: "timeline"}, pend, items) : h("div", {class: "muted s13"}, "Nessun impianto registrato."));
}

function burdenChart(pts) {
  const W = 720, H = 200, L = 40, R = 10, T = 20, B = 30;
  const max = Math.max(5, ...pts.map(p => p.value_num));
  const top = max <= 10 ? Math.ceil(max / 3) * 3 : max <= 30 ? Math.ceil(max / 10) * 10 : Math.ceil(max / 20) * 20;
  const y = v => T + (H - T - B) * (1 - v / top);
  const n = pts.length, slot = (W - L - R) / Math.max(n, 1), bw = Math.min(38, slot * 0.7);
  const ticks = [0, top / 3, 2 * top / 3, top];
  const labelEvery = Math.max(1, Math.ceil(n / 6));
  const fmtTick = iso => { const x = d(iso); return `${x.getDate()} ${MESI[x.getMonth()].slice(0, 3)}`; };
  const avg = pts.reduce((a, p) => a + p.value_num, 0) / n;
  return s("svg", {class: "chart", viewBox: `0 0 ${W} ${H}`, width: "100%", height: H, role: "img",
                   "aria-label": `Burden FA per trasmissione: ultimo valore ${fNum(pts[n - 1].value_num)} per cento, media ${fNum(avg)} per cento`},
    s("g", {stroke: "#EDF0F3"}, ticks.map(t => s("line", {x1: L, x2: W - R, y1: y(t), y2: y(t)}))),
    ticks.map(t => s("text", {x: L - 8, y: y(t) + 4, "text-anchor": "end"}, `${fNum(t, t % 1 ? 1 : 0)} %`)),
    pts.map((p, i) => {
      const x = L + slot * i + (slot - bw) / 2;
      const recent = i >= n - 3;
      return s("rect", {x, y: y(p.value_num), width: bw, height: Math.max(1, y(0) - y(p.value_num)), rx: 3,
                        fill: recent ? "var(--acc)" : "var(--acc-soft)"},
        s("title", null, `${fDate(p.session_dtm)}: ${fNum(p.value_num)} %`));
    }),
    pts.map((p, i) => i % labelEvery === 0 || i === n - 1
      ? s("text", {x: L + slot * i + slot / 2, y: H - 10, "text-anchor": "middle"}, fmtTick(p.session_dtm)) : null));
}

function episodesCard(no) {
  const box = h("div", {class: "muted s13"}, "Caricamento…");
  api(`/api/clinico/pazienti/${no}/episodi`).then(list => {
    if (!list.length) { box.replaceChildren("Nessun episodio trasmesso."); return; }
    const last = list[0].session_dtm;
    const rows = list.filter(e => e.session_dtm === last);
    box.className = "";
    box.replaceChildren(h("table", {class: "t"},
      h("thead", null, h("tr", null, h("th", null, "Tipo di episodio"), h("th", null, "Periodo"), h("th", {class: "num"}, "Recenti"), h("th", {class: "num"}, "Totali dall'impianto"))),
      h("tbody", null, rows.map(e => h("tr", null, h("td", {style: e.recent_count > 0 ? "font-weight:500" : null}, epLabel(e.episode_type)),
        h("td", {class: "s13 muted"}, e.recent_start ? `${fDate(e.recent_start)} – ${fDate(e.recent_end)}` : "—"),
        h("td", {class: "num"}, fNum(e.recent_count, 0)), h("td", {class: "num muted"}, fNum(e.total_count, 0)))))));
  }).catch(e => box.replaceChildren(e.message));
  return h("section", {class: "card"}, h("div", {class: "card-head"}, h("h2", null, "Episodi dell'ultima trasmissione"),
    h("a", {href: `#/paziente/${no}/episodi`, class: "s13"}, "Storico episodi")), box);
}

async function patientSessions(body, no) {
  const list = await api(`/api/clinico/pazienti/${no}/trasmissioni`);
  const detail = h("div");
  const show = async (t, tr) => {
    body.querySelectorAll("tr.sel").forEach(x => { x.classList.remove("sel"); x.style.background = ""; });
    tr.classList.add("sel"); tr.style.background = "#F4F7F8";
    const vals = await api(`/api/clinico/pazienti/${no}/sessioni/${t.session_pk}`);
    detail.replaceChildren(h("section", {class: "card flush", style: "margin-top:20px"},
      h("div", {class: "card-head"}, h("h2", null, `Valori della trasmissione del ${fDT(t.session_dtm)}`),
        h("span", {class: "s13 muted"}, `${vals.length} valori · codici IEEE 11073-10103`)),
      h("div", {class: "tw"}, h("table", {class: "t dense"},
        h("thead", null, h("tr", null, ["Sezione", "Valore", "Codice", "", ""].map((x, i) => h("th", {class: i === 1 ? "num" : null}, x)))),
        h("tbody", null, vals.map(v => h("tr", null,
          h("td", {class: "s13"}, `${v.section.replace(/^IDC\//, "")}`, h("span", {class: "muted"}, ` / ${v.name}`)),
          h("td", {class: "num"}, v.value_num !== null ? `${fNum(v.value_num, v.value_num % 1 ? 2 : 0)} ${(v.unit || "").replace("{beats}/min", "bpm")}` : v.value_dtm ? fDT(v.value_dtm) : v.value_text),
          h("td", {class: "mono small muted"}, v.term),
          h("td", {class: "small muted"}, v.ieee_code || ""),
          h("td", null, v.is_standard ? null : h("span", {class: "pill sm", title: "Codice proprietario del produttore"}, "BIO")))))))));
    detail.scrollIntoView({behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth", block: "start"});
  };
  body.append(h("section", {class: "card flush"}, list.length ? h("div", {class: "tw"}, h("table", {class: "t"},
    h("thead", null, h("tr", null, ["Sessione", "Dispositivo", "Tipo", "Ricevuta", "Firma", "Valori"].map((x, i) => h("th", {class: i === 5 ? "num" : null}, x)))),
    h("tbody", null, list.map(t => { const tr = h("tr", {class: "click", tabindex: 0, onclick: () => show(t, tr), onkeydown: e => e.key === "Enter" && show(t, tr)},
      h("td", null, fDT(t.session_dtm)), h("td", {class: "s13"}, `${devLabel(t.device_type, t.model)} · ${t.model || ""}`),
      h("td", {class: "s13"}, t.session_type === "Remote" ? "Remota" : t.session_type === "InClinic" ? "In ambulatorio" : t.session_type || "—"),
      h("td", {class: "s13 muted"}, fRel(t.received_at)), h("td", {class: "s13"}, t.signed ? "firmato" : "—"),
      h("td", {class: "num"}, t.n_values)); return tr; }))))
    : h("div", {class: "empty"}, "Nessuna trasmissione.")), detail);
}

async function patientEpisodes(body, no) {
  const list = await api(`/api/clinico/pazienti/${no}/episodi`);
  body.append(h("section", {class: "card flush"}, h("div", {class: "card-head"}, h("h2", null, "Episodi per trasmissione"),
      h("span", {class: "s13 muted"}, "Conteggi trasmessi dal dispositivo (vista v_episode)")),
    list.length ? h("div", {class: "tw"}, h("table", {class: "t"},
      h("thead", null, h("tr", null, h("th", null, "Sessione"), h("th", null, "Tipo di episodio"), h("th", null, "Periodo"),
        h("th", {class: "num"}, "Recenti"), h("th", {class: "num"}, "Totali"))),
      h("tbody", null, list.map(e => h("tr", null, h("td", {class: "s13"}, fDate(e.session_dtm)),
        h("td", {style: e.recent_count > 0 ? "font-weight:500" : null}, epLabel(e.episode_type), h("span", {class: "mono small muted"}, `  ${e.episode_type || ""}`)),
        h("td", {class: "s13 muted"}, e.recent_start ? `${fDate(e.recent_start)} – ${fDate(e.recent_end)}` : "—"),
        h("td", {class: "num"}, fNum(e.recent_count, 0)), h("td", {class: "num muted"}, fNum(e.total_count, 0)))))))
      : h("div", {class: "empty"}, "Nessun episodio trasmesso.")));
}

async function patientNotifications(body, no) {
  const list = await api(`/api/clinico/pazienti/${no}/notifiche`);
  body.append(h("section", {class: "card flush"}, list.length ? h("div", {class: "tw"}, h("table", {class: "t"},
    h("thead", null, h("tr", null, ["Priorità", "Evento", "Codice", "Aggiornata", "Stato"].map(x => h("th", null, x)))),
    h("tbody", null, list.map(n => h("tr", null, h("td", null, prio(n.priority)),
      h("td", null, notifText(n), n.description_long ? h("div", {class: "sub2"}, n.description_long) : null),
      h("td", {class: "mono small muted"}, n.universal_code || ""), h("td", {class: "s13"}, fRel(n.update_dtm || n.dtm)),
      h("td", {class: "s13"}, n.is_open ? h("b", null, "da valutare") : n.reviewed_by
        ? [`valutata da ${n.reviewed_by}, ${fRel(n.reviewed_at)}`, n.review_note ? h("div", {class: "sub2"}, n.review_note) : null]
        : "vista nel Service Center"))))))
    : h("div", {class: "empty"}, "Nessuna notifica per questo paziente.")));
}

function naoDialog(p) {
  const dlg = h("dialog", {"aria-labelledby": "nt"});
  const choice = v => h("label", {class: "choice"}, h("input", {type: "radio", name: "nao", value: v, checked: String(p.nao_therapy) === v}), v === "true" ? "Sì, in terapia NAO" : "No");
  dlg.append(h("form", {method: "dialog", onsubmit: async e => {
    e.preventDefault();
    const v = dlg.querySelector("input[name=nao]:checked");
    if (!v) return toast("Indica se il paziente è in terapia NAO", true);
    try { await api(`/api/clinico/pazienti/${p.patient_no}/nao`, {method: "PUT", body: {nao: v.value === "true"}}); dlg.close(); toast("Terapia NAO aggiornata"); render(); }
    catch (x) { toast(x.message, true); }
  }}, h("h2", {id: "nt"}, "Terapia anticoagulante NAO"),
    h("p", {class: "muted s13", style: "margin:0"}, "Stato attuale del paziente. Il valore indicato all'impianto resta sulla scheda d'impianto."),
    h("fieldset", {class: "plain row"}, h("legend", {class: "sr"}, "Terapia NAO"), choice("true"), choice("false")),
    p.nao_updated_at ? h("div", {class: "small muted"}, `Ultimo aggiornamento ${fDT(p.nao_updated_at)}`) : null,
    h("div", {class: "actions"}, h("button", {class: "btn", type: "button", onclick: () => dlg.close()}, "Annulla"),
      h("button", {class: "btn primary", type: "submit"}, "Salva"))));
  dlg.addEventListener("close", () => dlg.remove());
  document.body.append(dlg); dlg.showModal();
}

// --- scheda di impianto ed espianto -------------------------------------
function conditionPicker({id, label, onPick, exclude = () => false, none = false}) {
  const results = h("div", {class: "results hidden", role: "listbox"});
  const input = h("input", {class: "i", id, type: "search", autocomplete: "off", placeholder: "Cerca nel catalogo per nome o codice ICD…"});
  let items = [], idx = -1;
  const close = () => { results.classList.add("hidden"); idx = -1; };
  const choose = c => { onPick(c); input.value = ""; close(); input.focus(); };
  const run = debounce(async () => {
    const t = input.value.trim();
    if (!t) return close();
    items = (await api(`/api/clinico/catalogo?testo=${encodeURIComponent(t)}&sistema=${encodeURIComponent(state.icd)}${none ? "&nessuna=true" : ""}`)).filter(c => !exclude(c));
    results.replaceChildren(...items.map((c, i) => h("button", {type: "button", role: "option", onmousedown: e => { e.preventDefault(); choose(c); }},
      h("span", {class: "mono s13 muted"}, c.code), h("span", null, c.label))),
      items.length ? null : h("div", {class: "empty"}, `Nessuna voce del catalogo ${state.icd} contiene «${t}».`));
    results.classList.remove("hidden");
  }, 200);
  input.addEventListener("input", run);
  input.addEventListener("keydown", e => {
    const btns = [...results.querySelectorAll("button")];
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault(); idx = Math.max(0, Math.min(btns.length - 1, idx + (e.key === "ArrowDown" ? 1 : -1)));
      btns.forEach((b, i) => b.classList.toggle("on", i === idx));
    } else if (e.key === "Enter") { e.preventDefault(); if (items[Math.max(idx, 0)]) choose(items[Math.max(idx, 0)]); }
    else if (e.key === "Escape") close();
  });
  input.addEventListener("blur", () => setTimeout(close, 150));
  return h("div", {class: "picker"}, h("label", {for: id, class: "sr"}, label), ICON.search(), input, results);
}

async function pageImplant({parts}) {
  const devicePk = parts[1];
  const main = await shell("schede", [h("a", {href: "#/schede"}, "Schede da completare"), " › "]);
  const data = await api(`/api/clinico/dispositivi/${devicePk}/scheda`);
  const dev = data.device, imp = data.implant;
  const isILR = dev.device_type === "Monitor";
  main.querySelector(".crumbs").append(dev.patient_no ? `${dev.name_family} ${dev.name_given}` : "Dispositivo senza paziente");

  // stato del modulo
  const f = {date: dev.implant_dt || "", none: false, preg: [], ind: [], sosp: [], nao: null, note: "",
             ex: {date: "", reason: "", note: "", diag: [], switched: null, next: "", decisive: null}, newDiag: []};
  const mode = !imp ? "new" : imp.explant_date ? "closed" : "open";

  const checksBox = h("ul", {class: "checks"});
  const saveBtn = h("button", {class: "btn primary wide", style: "margin-top:18px", type: "button"},
    mode === "new" ? "Salva scheda" : "Salva aggiornamento");
  const condRow = (c, list, role, withDate, cls) => h("div", {class: "cond" + (cls ? " " + cls : "")},
    h("span", {class: "code"}, c.code), h("span", null, c.label),
    withDate && c.code !== "NONE" ? h("div", {class: "date"}, h("label", {class: "sr", for: `dt-${role}-${c.code}`}, `Prima diagnosi ${c.label}`),
      h("input", {class: "i sm", type: "date", id: `dt-${role}-${c.code}`, max: todayISO(), value: c.date || "",
                  title: "Data della prima diagnosi (facoltativa)", onchange: e => { c.date = e.target.value; refresh(); }}))
      : h("span", {class: "small muted"}, ""),
    h("button", {type: "button", class: "x", "aria-label": `Rimuovi ${c.label}`, onclick: () => { list.splice(list.indexOf(c), 1); draw(); }}, "×"));
  const listBox = (list, role, withDate, cls) => h("div", null, list.map(c => condRow(c, list, role, withDate, cls)));
  const same = list => c => list.some(x => x.code === c.code && x.coding_system === c.coding_system);

  const sections = h("div", {class: "col-main"});
  function draw() {
    sections.replaceChildren();
    append(sections, [
      h("section", {class: "card"},
        h("h2", null, isILR ? "Dispositivo (loop recorder)" : "Dispositivo"),
        h("p", {class: "sub", style: "margin:4px 0 16px;font-size:13px;color:#5B6875"},
          dev.source === "MANUAL" ? "Dispositivo inserito a mano." : "Dati letti dal report IEEE 11073-10103, non modificabili."),
        h("div", {class: "grid", style: "grid-template-columns:repeat(auto-fit,minmax(150px,1fr));gap:12px"},
          [["Tipo", devLabel(dev.device_type, dev.model)], ["Produttore", dev.manufacturer_name], ["Modello", dev.model || "—"],
           ["Seriale", dev.serial || "—", true], ["Prima trasmissione", dev.first_session ? fDT(dev.first_session) : "—"]].map(([l, v, mono]) =>
            h("div", null, h("div", {class: "small muted"}, l), h("div", {class: mono ? "mono" : null, style: "font-weight:500;margin-top:2px"}, v))))),
      mode === "new" ? newImplantSections() : implantSummarySections(),
      mode !== "closed" ? explantSection() : null]);
    refresh();
  }

  function newImplantSections() {
    return [
      h("section", {class: "card"}, h("h2", {style: "margin-bottom:16px"}, "Dati dell'impianto"),
        h("div", {class: "grid"},
          h("div", null, h("label", {class: "f", for: "dimp"}, "Data impianto ", h("span", {class: "req"}, "*")),
            h("input", {class: "i", type: "date", id: "dimp", max: todayISO(), value: f.date, onchange: e => { f.date = e.target.value; refresh(); }})),
          h("div", {style: "grid-column:span 2"}, h("label", {class: "f", for: "note"}, "Note (operatore, centro, dettagli)"),
            h("input", {class: "i", id: "note", maxlength: 2000, value: f.note, oninput: e => (f.note = e.target.value)})))),
      h("section", {class: "card"},
        h("div", {class: "card-head", style: "margin-bottom:4px"}, h("h2", null, "Patologie pregresse ", h("span", {class: "req"}, "*")), h("span", {class: "small muted"}, "ruolo PREGRESSA")),
        h("p", {style: "margin:0 0 14px", class: "s13 muted"}, "Se non ce ne sono, seleziona esplicitamente «Nessuna patologia pregressa»."),
        f.none ? null : conditionPicker({id: "cat-preg", label: "Aggiungi patologia pregressa", exclude: same(f.preg), onPick: c => { f.preg.push({...c}); draw(); }}),
        listBox(f.preg, "PREGRESSA", false),
        h("label", {class: "check", style: "margin-top:10px"}, h("input", {type: "checkbox", checked: f.none, disabled: f.preg.length > 0,
          onchange: e => { f.none = e.target.checked; draw(); }}), "Nessuna patologia pregressa",
          f.preg.length ? h("span", {class: "small muted"}, " (togli prima le patologie indicate)") : null)),
      h("section", {class: "card"},
        h("div", {class: "card-head"}, h("h2", null, "Motivazione dell'impianto ", h("span", {class: "req"}, "*")), h("span", {class: "small muted"}, "ruolo INDICAZIONE")),
        conditionPicker({id: "cat-ind", label: "Aggiungi motivazione", exclude: same(f.ind), onPick: c => { f.ind.push({...c}); draw(); }}),
        listBox(f.ind, "INDICAZIONE", false, "ind")),
      isILR ? h("section", {class: "card"},
        h("div", {class: "card-head", style: "margin-bottom:4px"}, h("h2", null, "Patologia sospetta"), h("span", {class: "small muted"}, "ruolo SOSPETTA · facoltativa")),
        h("p", {style: "margin:0 0 14px", class: "s13 muted"}, "Cosa deve confermare o escludere il loop recorder. All'espianto la piattaforma verifica se il sospetto è stato confermato."),
        conditionPicker({id: "cat-sosp", label: "Aggiungi patologia sospetta", exclude: same(f.sosp), onPick: c => { f.sosp.push({...c}); draw(); }}),
        listBox(f.sosp, "SOSPETTA", false)) : null,
      h("section", {class: "card"},
        h("h2", {style: "margin-bottom:14px"}, "Terapia NAO all'impianto ", h("span", {class: "req"}, "*")),
        h("fieldset", {class: "plain row"}, h("legend", {class: "sr"}, "Terapia NAO all'impianto"),
          ["true", "false"].map(v => h("label", {class: "choice"}, h("input", {type: "radio", name: "nao", checked: String(f.nao) === v,
            onchange: () => { f.nao = v === "true"; refresh(); }}), v === "true" ? "Sì" : "No")),
          f.nao === null ? h("span", {class: "s13", style: "color:#B42318;font-weight:500"}, "Da indicare prima del salvataggio") : null)),
    ];
  }

  function implantSummarySections() {
    const sec = [h("section", {class: "card"}, h("div", {class: "card-head"}, h("h2", null, "Scheda d'impianto"),
      h("span", {class: "small muted"}, `registrata il ${fDate(imp.implant_date)}`)), implantKV(imp, {serial: dev.serial, manufacturer_name: dev.manufacturer_name}))];
    if (mode === "open") sec.push(h("section", {class: "card"},
      h("div", {class: "card-head", style: "margin-bottom:4px"}, h("h2", null, "Aggiungi patologie diagnosticate"), h("span", {class: "small muted"}, "ruolo DIAGNOSTICATA")),
      h("p", {style: "margin:0 0 14px", class: "s13 muted"}, "Patologie emerse durante il monitoraggio (es. FA rilevata dal dispositivo), con la data della prima diagnosi se nota."),
      conditionPicker({id: "cat-new", label: "Aggiungi patologia diagnosticata",
        exclude: c => same(f.newDiag)(c) || imp.conditions.some(x => x.role === "DIAGNOSTICATA" && x.code === c.code),
        onPick: c => { f.newDiag.push({...c}); draw(); }}),
      listBox(f.newDiag, "NUOVA", true)));
    return sec;
  }

  function explantSection() {
    const ex = f.ex, on = !!ex.date;
    const radio = (name, key, label) => h("fieldset", {class: "plain"}, h("legend", null, label, on ? h("span", {class: "req"}, " *") : null),
      h("div", {class: "row"}, ["true", "false"].map(v => h("label", {class: "choice"}, h("input", {type: "radio", name, disabled: !on,
        checked: String(ex[key]) === v, onchange: () => { ex[key] = v === "true"; draw(); }}), v === "true" ? "Sì" : "No"))));
    return h("section", {class: "card dashed"},
      h("div", {class: "card-head", style: "margin-bottom:4px"}, h("h2", null, "Espianto"), h("span", {class: "small muted"}, "facoltativo finché non c'è una data")),
      h("p", {style: "margin:0 0 16px", class: "s13 muted"}, "Inserendo la data di espianto diventano obbligatori i campi qui sotto."),
      h("div", {class: "grid", style: "grid-template-columns:repeat(auto-fit,minmax(220px,1fr))"},
        h("div", null, h("label", {class: "f", for: "desp"}, "Data espianto"),
          h("input", {class: "i", type: "date", id: "desp", value: ex.date, max: todayISO(), min: (imp && imp.implant_date) || f.date || null,
                      onchange: e => { ex.date = e.target.value; draw(); }})),
        h("div", null, h("label", {class: "f", for: "mesp"}, "Motivazione dell'espianto", on ? h("span", {class: "req"}, " *") : null),
          h("select", {class: "i", id: "mesp", disabled: !on, onchange: e => { ex.reason = e.target.value; draw(); }},
            h("option", {value: ""}, "Seleziona…"),
            data.explant_reasons.map(r => h("option", {value: r.code, selected: ex.reason === r.code}, r.label)))),
        ex.reason === "OTHER" ? h("div", null, h("label", {class: "f", for: "nesp"}, "Specifica la motivazione ", h("span", {class: "req"}, "*")),
          h("input", {class: "i", id: "nesp", value: ex.note, maxlength: 500, oninput: e => { ex.note = e.target.value; refresh(); }})) : null),
      on ? h("div", {style: "margin-top:16px"},
        h("div", {class: "f"}, "Patologie diagnosticate ", h("span", {class: "req"}, "*"),
          h("span", {class: "small muted", style: "font-weight:400"}, "  se non ne è emersa nessuna, scrivi «nessuna»")),
        conditionPicker({id: "cat-diag", label: "Aggiungi patologia diagnosticata", none: true,
          exclude: c => same(ex.diag)(c) || (c.code === "NONE" ? ex.diag.length > 0 : ex.diag.some(x => x.code === "NONE")),
          onPick: c => { ex.diag.push({...c}); draw(); }}),
        listBox(ex.diag, "DIAGNOSTICATA", true)) : null,
      h("div", {class: "row", style: "gap:24px;margin-top:18px;align-items:flex-start"},
        radio("pass", "switched", "Passaggio a un altro CIED"),
        isILR && ex.switched ? radio("det", "decisive", "Il loop recorder è stato determinante?") : null,
        ex.switched && data.other_implants.length ? h("div", null, h("label", {class: "f", for: "next"}, "CIED successivo (se già registrato)"),
          h("select", {class: "i", id: "next", style: "min-width:240px", onchange: e => (ex.next = e.target.value)}, h("option", {value: ""}, "Non ancora registrato"),
            data.other_implants.map(o => h("option", {value: o.implant_pk, selected: String(ex.next) === String(o.implant_pk)},
              `${devLabel(o.device_type, o.model)} ${o.model || ""} · ${fDate(o.implant_date)}`)))) : null));
  }

  function checks() {
    const out = [];
    if (mode === "new") {
      out.push([!!f.date, "Data impianto indicata", "Data impianto mancante"]);
      out.push([f.none || f.preg.length > 0, f.none ? "Nessuna patologia pregressa (indicato)" : `Patologie pregresse indicate (${f.preg.length})`, "Patologie pregresse mancanti"]);
      out.push([f.ind.length > 0, "Motivazione dell'impianto indicata", "Motivazione dell'impianto mancante"]);
      out.push([f.nao !== null, "Terapia NAO all'impianto indicata", "Terapia NAO all'impianto mancante"]);
    } else if (mode === "open" && f.newDiag.length) {
      out.push([true, `Nuove patologie diagnosticate (${f.newDiag.length})`]);
    }
    const ex = f.ex;
    if (!ex.date) out.push([null, "Espianto: nessuna data, controlli non richiesti"]);
    else {
      const impDate = (imp && imp.implant_date) || f.date;
      out.push([!impDate || ex.date >= impDate, "Data di espianto successiva all'impianto", "La data di espianto precede l'impianto"]);
      out.push([!!ex.reason, "Motivazione dell'espianto indicata", "Motivazione dell'espianto mancante"]);
      if (ex.reason === "OTHER") out.push([!!ex.note.trim(), "Motivazione «Altro» specificata", "Specifica la motivazione «Altro»"]);
      out.push([ex.diag.length > 0, `Patologie diagnosticate all'espianto (${ex.diag.length})`, "Patologie diagnosticate all'espianto mancanti"]);
      out.push([ex.switched !== null, "Passaggio ad altro CIED indicato", "Indica se c'è stato il passaggio ad altro CIED"]);
      if (isILR && ex.switched) out.push([ex.decisive !== null, "Indicato se il loop recorder è stato determinante", "Indica se il loop recorder è stato determinante"]);
    }
    return out;
  }
  function refresh() {
    const cs = checks();
    checksBox.replaceChildren(...cs.map(([ok, good, bad]) => h("li", {class: ok === null ? "na" : ok ? "" : "bad"},
      ok === null ? ICON.na() : ok ? ICON.ok() : ICON.bad(), h("span", null, ok === false ? bad : good))));
    const nothing = mode === "open" && !f.ex.date && !f.newDiag.length;
    saveBtn.disabled = cs.some(([ok]) => ok === false) || nothing || mode === "closed";
  }

  const cond = c => ({codice: c.code, sistema: c.coding_system, prima_diagnosi: c.date || null});
  saveBtn.addEventListener("click", async () => {
    saveBtn.disabled = true;
    let implantPk = imp && imp.implant_pk;
    try {
      if (mode === "new") {
        const r = await api(`/api/clinico/dispositivi/${devicePk}/impianto`, {method: "POST", body: {
          data_impianto: f.date, nessuna_pregressa: f.none, pregresse: f.preg.map(cond), indicazioni: f.ind.map(cond),
          sospette: f.sosp.map(cond), nao: f.nao, note: f.note || null}});
        implantPk = r.implant_pk;
      }
      if (f.newDiag.length) await api(`/api/clinico/impianti/${implantPk}/diagnosi`, {method: "POST", body: {diagnosticate: f.newDiag.map(cond)}});
      if (f.ex.date) {
        const ex = f.ex;
        try {
          await api(`/api/clinico/impianti/${implantPk}/espianto`, {method: "POST", body: {
            data_espianto: ex.date, motivazione: ex.reason, nota_motivazione: ex.note || null, diagnosticate: ex.diag.map(cond),
            passaggio_altro_cied: ex.switched, impianto_successivo: ex.next ? +ex.next : null, ilr_determinante: ex.decisive}});
        } catch (x) {
          if (mode === "new") { toast(`Scheda d'impianto salvata, ma l'espianto no: ${x.message}`, true); return go(`#/scheda/${devicePk}`); }
          throw x;
        }
      }
      toast(mode === "new" ? "Scheda d'impianto salvata" : "Scheda aggiornata");
      go(dev.patient_no ? `#/paziente/${dev.patient_no}` : "#/schede");
    } catch (x) { toast(x.message, true); refresh(); }
  });

  const icdSeg = h("div", {role: "group", "aria-label": "Sistema di codifica", class: "seg"},
    ["ICD-10-IM", "ICD-9-CM"].map(sys => h("button", {type: "button", class: "btn sm" + (state.icd === sys ? " on" : ""), "aria-pressed": String(state.icd === sys),
      onclick: e => { state.icd = sys; icdSeg.querySelectorAll(".btn").forEach(b => { b.classList.toggle("on", b === e.currentTarget); b.setAttribute("aria-pressed", b === e.currentTarget); }); }}, sys)));
  main.append(
    h("div", {class: "pagehead", style: "margin-bottom:20px"},
      h("div", null, h("h1", null, mode === "new" ? "Scheda impianto" : mode === "open" ? "Aggiorna scheda" : "Scheda impianto (chiusa)"),
        h("p", null, dev.patient_no ? `${dev.name_family} ${dev.name_given} · codice ${dev.patient_no} · ${SEX[dev.sex] || ""} · ${dev.birth_date ? age(dev.birth_date) + " anni" : ""}` : "Paziente non indicato nel report")),
      mode !== "closed" ? icdSeg : null),
    h("div", {class: "cols"}, sections,
      h("aside", {class: "col-side", style: "position:sticky;top:84px"},
        mode !== "closed" ? h("section", {class: "card"}, h("h2", {style: "margin-bottom:14px"}, "Controlli prima del salvataggio"), checksBox, saveBtn,
          h("a", {class: "btn wide", style: "margin-top:8px", href: dev.patient_no ? `#/paziente/${dev.patient_no}` : "#/schede"}, "Annulla"),
          h("p", {class: "small muted", style: "margin:12px 0 0"}, "Le stesse regole sono applicate anche dal database: una scheda incompleta non può essere salvata."))
          : h("section", {class: "card"}, h("h2", null, "Scheda chiusa"), h("p", {class: "s13 muted"}, "Il dispositivo è stato espiantato: la scheda è in sola lettura.")),
        h("section", {class: "card", style: "font-size:13px;color:#5B6875;line-height:1.55"},
          h("h2", {style: "font-size:15px;margin-bottom:8px;color:#17212B"}, "Codifica delle patologie"),
          "Le SDO restano in ICD-9-CM fino al 31/12/2026; dai dimessi del 1° gennaio 2027 si passa a ICD-10-IM. La scheda accetta entrambi i sistemi."))));
  draw();
}

// ================================================================ ANALISTA
let analystOptions = null;
async function getOptions(force) {
  if (!analystOptions || force) analystOptions = await api("/api/analista/opzioni");
  return analystOptions;
}
function filtersForm(opts, onApply) {
  const f = state.cohort.filtri;
  const sel = (key, id, label, items, any = "Tutti") => h("div", null, h("label", {class: "f light", for: id}, label),
    h("select", {class: "i sm", id, onchange: e => { const v = e.target.value; f[key] = v === "" ? null : (["indicazione", "gruppo"].includes(key) ? +v : v); onApply(); }},
      any !== null ? h("option", {value: ""}, any) : null,
      items.map(([v, t]) => h("option", {value: v, selected: String(f[key] ?? "") === String(v)}, t))));
  return h("section", {class: "card grid filters", "aria-label": "Filtri", style: "margin-bottom:20px;padding:16px 20px"},
    sel("tipo", "f1", "Tipo dispositivo", opts.device_types.map(x => [x.value, `${x.label} (${x.n})`])),
    sel("produttore", "f2", "Produttore", opts.manufacturers.map(x => [x.value, x.label])),
    sel("periodo", "f3", "Periodo sessioni", [["tutto", "Tutto"], ["365", "Ultimi 12 mesi"], ["90", "Ultimi 90 giorni"], ["30", "Ultimi 30 giorni"]], null),
    sel("indicazione", "f4", "Indicazione", opts.indications.map(x => [x.value, `${x.code} – ${x.label}`]), "Tutte"),
    sel("nao", "f5", "NAO attuale", [["SI", "Sì"], ["NO", "No"], ["NON_INDICATO", "Non indicata"]], "Indifferente"),
    sel("gruppo", "f6", "Gruppo", opts.groups.map(x => [x.value, `${x.label} (${x.n})`]), "Nessuno"));
}
function filterSummary(opts) {
  const f = state.cohort.filtri, out = [];
  if (f.tipo) out.push((opts.device_types.find(x => x.value === f.tipo) || {}).label || f.tipo);
  if (f.produttore) out.push((opts.manufacturers.find(x => x.value === f.produttore) || {}).label);
  if (f.indicazione) { const i = opts.indications.find(x => x.value === f.indicazione); if (i) out.push(`indicazione ${i.code}`); }
  if (f.nao) out.push({SI: "in NAO", NO: "senza NAO", NON_INDICATO: "NAO non indicata"}[f.nao]);
  if (f.gruppo) { const g = opts.groups.find(x => x.value === f.gruppo); if (g) out.push(`gruppo «${g.label}»`); }
  if (f.periodo && f.periodo !== "tutto") out.push(`sessioni negli ultimi ${f.periodo} giorni`);
  return out.length ? out.join(", ") : "Tutti i pazienti con almeno un dispositivo";
}
const hasFilters = () => Object.entries(state.cohort.filtri).some(([k, v]) => v && !(k === "periodo" && v === "tutto"));

async function pageCohort() {
  const main = await shell("coorte");
  const opts = await getOptions(true);
  let page = 0;
  const content = h("div");
  const sub = h("p");
  const savedSel = h("select", {class: "i sm", style: "width:auto;min-width:180px", "aria-label": "Coorti salvate", onchange: e => {
    const c = opts.saved.find(x => String(x.cohort_pk) === e.target.value);
    if (c) { state.cohort.filtri = {...c.filters}; state.cohort.name = c.name; render(); }
  }}, h("option", {value: ""}, opts.saved.length ? "Coorti salvate…" : "Nessuna coorte salvata"),
    opts.saved.map(c => h("option", {value: c.cohort_pk}, c.name)));
  const load = async () => {
    sub.textContent = filterSummary(opts);
    content.replaceChildren(h("div", {class: "loading"}, "Calcolo della coorte…"));
    const r = await api("/api/analista/coorte", {method: "POST", body: {filtri: state.cohort.filtri, pagina: page}});
    content.replaceChildren(cohortBody(r, () => { page++; load(); }, () => { page--; load(); }, page));
  };
  const saveDialog = () => {
    const dlg = h("dialog");
    const name = h("input", {class: "i", id: "cn", required: true, maxlength: 100, value: state.cohort.name || ""});
    dlg.append(h("form", {onsubmit: async e => {
      e.preventDefault();
      try { await api("/api/analista/coorti", {method: "POST", body: {nome: name.value, filtri: state.cohort.filtri}}); dlg.close();
            state.cohort.name = name.value; toast("Coorte salvata"); render(); } catch (x) { toast(x.message, true); }
    }}, h("h2", null, "Salva coorte"), h("p", {class: "s13 muted", style: "margin:0"}, `Si salvano solo i filtri: ${filterSummary(opts)}.`),
      h("div", null, h("label", {class: "f", for: "cn"}, "Nome"), name),
      h("div", {class: "actions"}, h("button", {class: "btn", type: "button", onclick: () => dlg.close()}, "Annulla"), h("button", {class: "btn primary", type: "submit"}, "Salva"))));
    dlg.addEventListener("close", () => dlg.remove()); document.body.append(dlg); dlg.showModal(); name.focus();
  };
  main.append(
    h("div", {class: "pagehead", style: "margin-bottom:20px"}, h("div", null, h("h1", null, state.cohort.name || "Coorte"), sub),
      h("div", {class: "row"}, savedSel,
        h("button", {class: "btn", onclick: saveDialog}, "Salva coorte"),
        h("a", {class: "btn primary", href: "#/export"}, "Esporta in CSV"))),
    filtersForm(opts, () => { page = 0; state.cohort.name = null; load(); }),
    content,
    h("p", {class: "foot"}, "Età mostrata in fasce di 5 anni. Pseudonimi HMAC-SHA256: lo stesso paziente ha sempre lo stesso pseudonimo."));
  load();
}

function cohortBody(r, next, prev, page) {
  const k = r.kpi, b = r.burden, ilr = r.ilr;
  const pct = (a, t) => t ? Math.round(100 * a / t) : 0;
  const bins = [["<1 %", b.b0], ["1–5 %", b.b1], ["5–10 %", b.b2], ["10–25 %", b.b3], ["25–50 %", b.b4], [">50 %", b.b5]];
  const pages = Math.max(1, Math.ceil(k.patients / r.page_size));
  return h("div", null,
    h("div", {class: "kpis", style: "margin-bottom:20px"},
      kpi("Pazienti in coorte", fNum(k.patients), `su ${fNum(k.total_patients)} totali`),
      kpi("Sessioni", fNum(k.sessions), "una per report: i duplicati sono esclusi dalla chiave naturale"),
      kpi("Osservazioni", k.observations >= 1e6 ? fNum(k.observations / 1e6, 2) + " M" : fNum(k.observations),
          k.sessions ? `≈${fNum(k.observations / k.sessions, 0)} valori per sessione` : "—"),
      kpi("Loop recorder → CIED terapeutico", ilr.total ? `${pct(ilr.to_therapy, ilr.total)} %` : "—",
          ilr.total ? (ilr.median_days !== null ? `mediana ${fNum(ilr.median_days, 0)} giorni` : `${ilr.total} loop recorder`) : "nessun loop recorder nella coorte")),
    h("div", {class: "cols", style: "margin-bottom:20px"},
      h("section", {class: "card", style: "flex:3 1 420px;min-width:0;padding:18px 20px"},
        h("h2", {style: "font-size:16px"}, "Distribuzione del burden FA"),
        h("p", {class: "small muted", style: "margin:2px 0 10px"}, `Pazienti per classe di burden, ultima sessione con il dato (${b.n} pazienti)`),
        b.n ? histogram(bins) : h("div", {class: "empty"}, "Nessun paziente della coorte trasmette il burden FA.")),
      h("section", {class: "card", style: "flex:2 1 300px;min-width:0;padding:18px 20px"},
        h("h2", {style: "font-size:16px"}, "Esiti dei loop recorder"),
        h("p", {class: "small muted", style: "margin:2px 0 16px"}, `Vista v_ilr_outcome · ${ilr.total} impianti`),
        ilr.total ? [
          h("div", {class: "stack", role: "img", "aria-label": `${pct(ilr.to_therapy, ilr.total)} per cento passati a CIED terapeutico, ${pct(ilr.explanted, ilr.total)} per cento espiantati senza passaggio, ${pct(ilr.ongoing, ilr.total)} per cento ancora impiantati`},
            h("div", {style: `width:${pct(ilr.to_therapy, ilr.total)}%;background:var(--acc)`}), h("div", {style: `width:${pct(ilr.explanted, ilr.total)}%;background:#E08A2E`}),
            h("div", {style: `width:${pct(ilr.ongoing, ilr.total)}%;background:#D5DAE1`})),
          h("ul", {class: "legend"},
            [["var(--acc)", "Passati a CIED terapeutico", ilr.to_therapy], ["#E08A2E", "Espiantati senza passaggio", ilr.explanted], ["#D5DAE1", "Ancora impiantati", ilr.ongoing]].map(([c, l, n]) =>
              h("li", null, h("i", {style: `background:${c}`}), h("span", null, l), h("b", {style: "font-weight:600"}, `${n} · ${pct(n, ilr.total)} %`)))),
          ilr.to_therapy ? h("p", {class: "small muted", style: "margin:14px 0 0"}, `Determinante secondo il clinico: ${ilr.decisive} su ${ilr.to_therapy}.`) : null]
          : h("div", {class: "empty"}, "Nessun loop recorder nella coorte."))),
    h("section", {class: "card flush"},
      h("div", {class: "card-head"}, h("h2", {style: "font-size:16px"}, "Pazienti della coorte"),
        h("span", {class: "s13 muted"}, k.patients ? `${page * r.page_size + 1}–${Math.min((page + 1) * r.page_size, k.patients)} di ${fNum(k.patients)}` : "")),
      r.rows.length ? h("div", {class: "tw"}, h("table", {class: "t dense"},
        h("thead", null, h("tr", null, ["Pseudonimo", "Dispositivo", "Sesso", "Età", "Indicazione", "NAO", "Ultima sessione"].map(x => h("th", null, x)), h("th", {class: "num"}, "Burden FA"))),
        h("tbody", null, r.rows.map(x => h("tr", null,
          h("td", {class: "mono s13", title: x.patient_pseudo}, x.patient_pseudo.slice(0, 12)),
          h("td", null, x.device_label || "—"), h("td", null, x.sex || "—"), h("td", null, x.age_band || "—"),
          h("td", {class: "mono s13"}, x.indications || "—"), h("td", null, x.nao_therapy === true ? "Sì" : x.nao_therapy === false ? "No" : "—"),
          h("td", null, x.last_session ? fDate(x.last_session) : "—"),
          h("td", {class: "num"}, x.last_burden !== null ? `${fNum(x.last_burden, 1)} %` : "—"))))))
        : h("div", {class: "empty"}, "Nessun paziente corrisponde ai filtri. Allarga il periodo o togli un filtro."),
      pages > 1 ? h("div", {class: "row", style: "justify-content:flex-end;padding:12px 20px"},
        h("button", {class: "btn sm", disabled: page === 0, onclick: prev}, "Precedente"),
        h("button", {class: "btn sm", disabled: page + 1 >= pages, onclick: next}, "Successiva")) : null));
}

function histogram(bins) {
  const W = 520, H = 210, L = 40, T = 20, B = 30;
  const max = Math.max(1, ...bins.map(b => b[1]));
  const top = Math.ceil(max / 3) * 3 || 3;
  const y = v => T + (H - T - B) * (1 - v / top);
  const slot = (W - L - 10) / bins.length, bw = slot * 0.8;
  return s("svg", {class: "chart", viewBox: `0 0 ${W} ${H}`, width: "100%", height: H, role: "img",
                   "aria-label": "Istogramma del burden FA: " + bins.map(b => `${b[0]} ${b[1]} pazienti`).join(", ")},
    s("g", {stroke: "#EDF0F3"}, [0, top / 3, 2 * top / 3, top].map(t => s("line", {x1: L, x2: W - 10, y1: y(t), y2: y(t)}))),
    [0, top / 3, 2 * top / 3, top].map(t => s("text", {x: L - 8, y: y(t) + 4, "text-anchor": "end"}, fNum(t, 0))),
    bins.map(([l, v], i) => {
      const x = L + slot * i + (slot - bw) / 2;
      return [s("rect", {x, y: y(v), width: bw, height: Math.max(0, y(0) - y(v)), rx: 3, fill: "var(--acc)"}),
        s("text", {x: x + bw / 2, y: y(v) - 6, "text-anchor": "middle", style: "fill:#17212B"}, v),
        s("text", {x: x + bw / 2, y: H - 12, "text-anchor": "middle"}, l)];
    }));
}

const VIEW_TITLES = {
  v_measurement: ["Misure", "Un valore numerico per riga, con il codice IEEE 11073-10103 e il periodo di riferimento."],
  v_episode: ["Episodi", "Conteggi degli episodi aritmici per tipo, per sessione."],
  v_ilr_outcome: ["Esiti loop recorder", "Per ogni loop recorder: espianto, passaggio a CIED terapeutico, tempi e sospetto confermato."],
};
async function pageBrowse({query}, view) {
  const active = {v_measurement: "misure", v_episode: "episodi", v_ilr_outcome: "esiti"}[view];
  const main = await shell(active);
  const opts = await getOptions();
  const page = +(query.get("pagina") || 0);
  const useCohort = query.get("coorte") === "1";
  const r = await api("/api/analista/vista", {method: "POST", body: {vista: view, pagina: page, filtri: useCohort ? state.cohort.filtri : null}});
  const pages = Math.max(1, Math.ceil(r.total / r.page_size));
  const link = (p, c = useCohort) => `#/${active}?pagina=${p}${c ? "&coorte=1" : ""}`;
  const [title, desc] = VIEW_TITLES[view];
  main.append(
    h("div", {class: "pagehead", style: "margin-bottom:20px"}, h("div", null, h("h1", null, title), h("p", null, desc)),
      h("a", {class: "btn primary", href: "#/export"}, "Esporta in CSV")),
    h("div", {class: "note"}, ICON.shield(),
      h("span", null, `Vista `, h("span", {class: "mono"}, `cied.${view}`), ` · ${fNum(r.total)} righe · `,
        useCohort ? `solo la coorte: ${filterSummary(opts)}. ` : "tutti i pazienti. ",
        h("a", {href: link(0, !useCohort)}, useCohort ? "Mostra tutti" : "Limita alla coorte corrente"))),
    h("section", {class: "card flush"},
      r.rows.length ? h("div", {class: "tw"}, h("table", {class: "t dense code"},
        h("thead", null, h("tr", null, r.columns.map(c => h("th", null, c)))),
        h("tbody", null, r.rows.map(row => h("tr", null, row.map(v => h("td", null, v === null ? h("span", {class: "muted"}, "—") : typeof v === "number" ? fNum(v, v % 1 ? 2 : 0) : String(v))))))))
        : h("div", {class: "empty"}, "Nessuna riga."),
      h("div", {class: "row", style: "justify-content:space-between;padding:12px 20px"}, h("span", {class: "s13 muted"}, `pagina ${page + 1} di ${pages}`),
        h("div", {class: "row"}, page > 0 ? h("a", {class: "btn sm", href: link(page - 1)}, "Precedente") : null,
          page + 1 < pages ? h("a", {class: "btn sm", href: link(page + 1)}, "Successiva") : null))),
    h("p", {class: "foot"}, "Le righe sono mostrate come usciranno nel CSV: età al posto dell'anno di nascita, solo l'anno delle date di impianto."));
}

async function pageQuality() {
  const main = await shell("qualita");
  const q = await api("/api/analista/qualita");
  const pct = (a, b) => b ? `${fNum(100 * a / b, 1)} %` : "—";
  const row = (label, value, note, warn) => h("tr", null, h("td", null, label), h("td", {class: "num", style: warn ? "color:#7A4A00;font-weight:600" : null}, value), h("td", {class: "s13 muted"}, note));
  main.append(
    h("div", {class: "pagehead"}, h("div", null, h("h1", null, "Qualità dei dati"),
      h("p", null, `Completezza e coerenza dei dati importati. Ultimo report ricevuto ${q.last_sync ? fRel(q.last_sync) : "mai"}.`))),
    h("div", {class: "kpis"},
      kpi("Pazienti", fNum(q.patients), `${fNum(q.devices)} dispositivi`),
      kpi("Sessioni", fNum(q.sessions), `${fNum(q.observations)} valori`),
      kpi("Codici IEEE ricevuti", fNum(q.terms), `${fNum(q.vendor_terms)} proprietari del produttore`),
      kpi("Dispositivi senza scheda", fNum(q.devices_without_record), "scheda clinica da completare")),
    h("section", {class: "card flush"}, h("table", {class: "t"},
      h("thead", null, h("tr", null, h("th", null, "Controllo"), h("th", {class: "num"}, "Valore"), h("th", null, "Significato"))),
      h("tbody", null,
        row("Dispositivi senza trasmissioni negli ultimi 30 giorni", fNum(q.devices_silent_30d), "possibile problema di trasmissione o dispositivo espiantato", q.devices_silent_30d > 0),
        row("Dispositivi senza scheda clinica", `${fNum(q.devices_without_record)} (${pct(q.devices_without_record, q.devices)})`, "mancano indicazione, patologie e NAO: esclusi dalle analisi cliniche", q.devices_without_record > 0),
        row("Pazienti senza terapia NAO indicata", `${fNum(q.patients_without_nao)} (${pct(q.patients_without_nao, q.patients)})`, "si indica nella scheda d'impianto", q.patients_without_nao > 0),
        row("Pazienti senza anno di nascita", fNum(q.patients_without_birth_year), "età non calcolabile", q.patients_without_birth_year > 0),
        row("Report senza firma digitale", `${fNum(q.unsigned_exports)} di ${fNum(q.exports)}`, "la firma del Service Center non è stata riconosciuta nel file"),
        row("Valori con fuso orario assunto", `${fNum(q.tz_assumed)} (${pct(q.tz_assumed, q.observations)})`, "data senza fuso: si è usato quello della sessione"),
        row("Codici proprietari (non standard)", `${fNum(q.vendor_terms)} di ${fNum(q.terms)}`, "valori del ramo BIO, fuori dal vocabolario IEEE"),
        row("Espianti registrati", fNum(q.explants), ""),
        row("Catalogo patologie", `${fNum(q.icd10_conditions)} ICD-10-IM · ${fNum(q.icd9_conditions)} ICD-9-CM`, "codici da verificare sulla lista ministeriale")))));
}

async function pageExport() {
  const main = await shell("export");
  const opts = await getOptions();
  const views = await api("/api/analista/export/viste");
  const chosen = new Set(["v_measurement", "v_episode", "v_implant"].filter(v => views.some(x => x.name === v)));
  let excel = true, cohort = hasFilters();
  const counts = {};
  const countEls = {};
  const previewBox = h("div"), checkBox = h("ul", {class: "checks"}), summary = h("p", {class: "s13 muted", style: "margin:0 0 12px"});
  const cmd = h("code", {class: "codebox"});
  const selCount = h("span", {class: "s13 muted"});
  const exportBtn = h("button", {class: "btn primary wide", style: "height:48px;font-size:15px"});
  const recentBox = h("div", {style: "display:flex;flex-direction:column;font-size:13px"});
  const body = () => ({viste: [...chosen], excel, filtri: cohort ? state.cohort.filtri : null, etichetta: cohort ? (state.cohort.name || "coorte") : null});

  const shown = views.filter(v => v.is_view || ["notification", "condition", "explant_reason", "term", "observation", "session"].includes(v.name))
    .sort((a, b) => (b.is_view - a.is_view) || a.name.localeCompare(b.name));
  const loadCounts = async () => {
    Object.values(countEls).forEach(e => (e.textContent = "…"));
    const r = await api("/api/analista/export/conteggi", {method: "POST", body: {...body(), viste: shown.map(v => v.name)}});
    Object.assign(counts, r);
    for (const [n, e] of Object.entries(countEls)) e.textContent = r[n] === null ? (cohort ? "non filtrabile" : "—") : `${fNum(r[n])} righe`;
    update();
  };
  const update = async () => {
    const list = [...chosen];
    selCount.textContent = `${list.length} selezionate · schema cied`;
    const blocked = cohort ? list.filter(n => counts[n] === null) : [];
    exportBtn.disabled = !list.length || blocked.length > 0;
    exportBtn.textContent = blocked.length ? `${blocked.join(", ")}: non filtrabile per coorte` : list.length === 1 ? "Esporta 1 vista" : `Esporta ${list.length} viste`;
    const rows = list.reduce((a, n) => a + (counts[n] || 0), 0);
    summary.textContent = list.length ? `${list.length} file CSV in un archivio .zip · ${fNum(rows)} righe in tutto` : "Seleziona almeno una vista.";
    cmd.textContent = `python scripts\\export_csv.py ${list.join(" ")}${excel ? " --excel" : ""}${cohort && state.cohort.filtri.gruppo && Object.keys(state.cohort.filtri).filter(k => state.cohort.filtri[k] && k !== "periodo").length === 1 ? ` --gruppo "${(opts.groups.find(g => g.value === state.cohort.filtri.gruppo) || {}).label}"` : ""}`;
    if (!list.length) { previewBox.replaceChildren(); checkBox.replaceChildren(); return; }
    const [pv, ck] = await Promise.all([
      api("/api/analista/export/anteprima", {method: "POST", body: body()}).catch(e => ({error: e.message})),
      api("/api/analista/export/controllo", {method: "POST", body: body()})]);
    previewBox.replaceChildren(h("section", {class: "card flush"},
      h("div", {class: "card-head"}, h("h2", {style: "font-size:16px"}, `Anteprima · ${list[0]}`), h("span", {class: "s13 muted"}, "prime 5 righe, come nel CSV")),
      pv.error ? h("div", {class: "empty"}, pv.error) : pv.rows.length ? h("div", {class: "tw"}, h("table", {class: "t dense code"},
        h("thead", null, h("tr", null, pv.columns.map(c => h("th", null, c)))),
        h("tbody", null, pv.rows.map(r => h("tr", null, r.map(v => h("td", null, v === null ? "" : String(v)))))))) : h("div", {class: "empty"}, "Nessuna riga da esportare.")));
    const item = (ok, text) => h("li", null, ok ? ICON.ok() : ICON.bad(), h("span", null, text));
    checkBox.replaceChildren(
      item(ck.only_cied, "Solo viste e tabelle dello schema cied"),
      item(!ck.vault_reachable, "Area identificativa (vault) non raggiungibile dal tuo profilo"),
      item(!ck.forbidden_columns.length, ck.forbidden_columns.length ? `Colonne da controllare: ${ck.forbidden_columns.join(", ")}` : "Nessun nome, cognome, seriale, medico o link HMSC"),
      item(ck.generalized_dates, "Età al posto dell'anno di nascita, solo l'anno delle date di impianto"),
      item(true, "Pazienti identificati solo da pseudonimo HMAC"));
  };
  const loadRecent = async () => {
    const list = await api("/api/analista/export/recenti");
    recentBox.replaceChildren(...(list.length ? list.slice(0, 5).map(e => h("div", {style: "padding:10px 0;border-top:1px solid #EDF0F3"},
      h("a", {href: `/api/analista/export/recenti/${encodeURIComponent(e.folder)}`, class: "mono", style: "font-weight:500"}, e.folder),
      h("div", {class: "muted"}, `${e.files.join(", ")} · ${fNum(e.bytes / 1048576, 1)} MB`)))
      : [h("div", {class: "muted"}, "Nessun export ancora.")]));
  };
  exportBtn.addEventListener("click", async () => {
    exportBtn.disabled = true; const label = exportBtn.textContent; exportBtn.textContent = "Esportazione in corso…";
    try {
      const r = await api("/api/analista/export", {method: "POST", body: body(), raw: true});
      const blob = await r.blob();
      const name = (r.headers.get("Content-Disposition") || "").match(/filename="([^"]+)"/)?.[1] || "cied_export.zip";
      const a = h("a", {href: URL.createObjectURL(blob), download: name}); document.body.append(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(a.href), 10000);
      toast(`Esportato: ${name} (copia anche nella cartella export\\web)`);
      loadRecent();
    } catch (x) { toast(x.message, true); }
    exportBtn.textContent = label; exportBtn.disabled = false;
  });

  main.append(
    h("h1", null, "Export CSV"),
    h("p", {class: "muted", style: "margin:6px 0 20px"}, "Scegli le viste da esportare. Il file è generato direttamente da PostgreSQL con COPY."),
    h("div", {class: "cols"},
      h("div", {class: "col-main"},
        h("section", {class: "card", style: "padding:18px 20px"},
          h("div", {class: "card-head", style: "margin-bottom:10px"}, h("h2", {style: "font-size:16px"}, "1. Viste"), selCount),
          shown.map(v => {
            const cnt = h("span", {class: "s13 muted", style: "text-align:right"}, "…");
            countEls[v.name] = cnt;
            return h("label", {class: "viewrow"},
              h("input", {type: "checkbox", checked: chosen.has(v.name), onchange: e => { e.target.checked ? chosen.add(v.name) : chosen.delete(v.name); update(); }}),
              h("span", null, h("span", {class: "mono", style: "font-weight:500"}, v.name), h("span", {style: "display:block", class: "s13 muted"}, v.description)), cnt);
          })),
        h("section", {class: "card", style: "padding:18px 20px"},
          h("h2", {style: "font-size:16px;margin-bottom:14px"}, "2. Formato e filtri"),
          h("fieldset", {class: "plain grid", style: "grid-template-columns:repeat(auto-fit,minmax(240px,1fr));gap:12px;margin-bottom:16px"},
            h("legend", null, "Formato"),
            [[false, "CSV standard", "separatore «,» · UTF-8 · per R, Python, SPSS"], [true, "Excel in italiano", "separatore «;» · BOM UTF-8 · decimali col punto"]].map(([v, t, d2]) =>
              h("label", {class: "fmt"}, h("input", {type: "radio", name: "fmt", checked: excel === v, onchange: () => { excel = v; update(); }}),
                h("span", null, h("span", {style: "font-weight:500"}, t), h("span", {style: "display:block", class: "s13 muted"}, d2))))),
          h("label", {class: "check"}, h("input", {type: "checkbox", checked: cohort, disabled: !hasFilters(), onchange: e => { cohort = e.target.checked; loadCounts(); }}),
            hasFilters() ? `Applica i filtri della coorte${state.cohort.name ? " «" + state.cohort.name + "»" : ""}: ${filterSummary(opts)}` : "Nessun filtro di coorte impostato (si esportano tutti i pazienti)"),
          hasFilters() ? null : h("p", {class: "small muted", style: "margin:4px 0 0"}, h("a", {href: "#/coorte"}, "Imposta i filtri nella pagina Coorte"))),
        previewBox),
      h("aside", {class: "col-side"},
        h("section", {class: "card", style: "padding:18px 20px"}, h("h2", {style: "font-size:16px;margin-bottom:12px"}, "Controllo privacy"), checkBox),
        h("section", {class: "card", style: "padding:18px 20px"}, h("h2", {style: "font-size:16px;margin-bottom:6px"}, "3. Esporta"), summary, exportBtn,
          h("div", {class: "small muted", style: "margin-top:14px"}, "Comando equivalente"), cmd,
          cohort ? h("p", {class: "small muted", style: "margin:8px 0 0"}, "Con i filtri della coorte il comando equivale solo se il filtro è un gruppo.") : null),
        h("section", {class: "card", style: "padding:18px 20px"}, h("h2", {style: "font-size:16px;margin-bottom:12px"}, "Export recenti"), recentBox))));
  loadCounts();
  loadRecent();
}

render();
