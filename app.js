const BOT = "learnen_for_family_bot";
const CACHE_BUST = "20261223b";
const GIST_MARKER = "english_learning_bot_dict.json";
const GIST_QUEUE_FILE = "web_queue.json";
const GIST_STATE_FILE = "bot_state.json";

const tg = window.Telegram && window.Telegram.WebApp;
const inTelegram = !!(tg && tg.initData && tg.initData.length > 0);
if (inTelegram) {
  tg.ready();
  tg.expand();
}

const params = new URLSearchParams(location.search);
const startParam = (tg && tg.initDataUnsafe && tg.initDataUnsafe.start_param) || params.get("startapp") || "";

// null — предмет ще не обрано; "eng" — англійська, "math" / "ukr" / "lit" — ключі subjects_data.json
const state = {
  subject: null,
  subjects: null,
  tab: "nmt",
  data: { words: {}, texts: {} },
  nmt: null,
  bot: null,
  translateCache: {},
  wordTap: true,
  activeWordEl: null,
  syncBusy: false,
  syncAgain: false,
  syncTimer: null,
  syncMsg: "",
  dictQuiz: null,
  showSyncSetup: false,
  // NMT variant view
  view: null,
  timerHandle: null,
  // Vocab / Bot subviews
  vocabTopicId: null,
  vocabQuiz: null,
  grammarTopicId: null,
  grammarMode: "theory",
  grammarQuiz: null,
  search: "",
  levelFilter: "ALL",
};

const appEl = document.getElementById("app");
const sheetEl = document.getElementById("sheet");

const esc = s => String(s ?? "").replace(/[&<>"]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));

// nmt_progress_v1 — кращі результати, nmt_tests_v1 — розпочаті тести; ключ — "math_3"
function readStore(name) {
  try { return JSON.parse(localStorage.getItem(name) || "{}"); } catch { return {}; }
}
function writeStore(name, key, obj) {
  try { localStorage.setItem(name, JSON.stringify({ ...readStore(name), [key]: obj })); } catch {}
}
const saveTest = v => writeStore("nmt_tests_v1", `${v.source}_${v.v}`, v);

/* ==================== LOCAL DICT & GITHUB GIST SYNC ==================== */

function getSyncCfg() {
  try {
    return Object.assign({ user: "", uid: "", token: "", gistId: "" }, JSON.parse(localStorage.getItem("bot_sync_v1") || "{}"));
  } catch {
    return { user: "", uid: "", token: "", gistId: "" };
  }
}
function saveSyncCfg(cfg) {
  try { localStorage.setItem("bot_sync_v1", JSON.stringify(cfg)); } catch {}
}

function bootstrapSyncIdentity() {
  let cfg = getSyncCfg();
  let changed = false;
  if (location.hash.startsWith("#sync=")) {
    try {
      const b64 = location.hash.slice(6).replace(/-/g, "+").replace(/_/g, "/");
      const raw = decodeURIComponent(escape(atob(b64)));
      const parsed = JSON.parse(raw);
      if (parsed.t) { cfg.token = parsed.t; changed = true; }
      if (parsed.g) { cfg.gistId = parsed.g; changed = true; }
      if (parsed.u) { cfg.user = parsed.u; changed = true; }
      if (parsed.uid) { cfg.uid = String(parsed.uid); changed = true; }
      history.replaceState(null, "", location.pathname + location.search);
    } catch {}
  }
  const uParam = params.get("u");
  if (uParam && /^\d+$/.test(uParam)) {
    if (cfg.uid !== uParam) { cfg.uid = uParam; changed = true; }
    if (!cfg.user) { cfg.user = uParam; changed = true; }
  }
  if (inTelegram && tg.initDataUnsafe && tg.initDataUnsafe.user && tg.initDataUnsafe.user.id) {
    const tgUid = String(tg.initDataUnsafe.user.id);
    if (cfg.uid !== tgUid) { cfg.uid = tgUid; changed = true; }
    if (!cfg.user) { cfg.user = tg.initDataUnsafe.user.username || tgUid; changed = true; }
  }
  if (changed) saveSyncCfg(cfg);
}

function getLocalDict() {
  try {
    return Object.assign({ pending: [], deleted: [], botWords: [], acked: [] }, JSON.parse(localStorage.getItem("bot_dict_v1") || "{}"));
  } catch {
    return { pending: [], deleted: [], botWords: [], acked: [] };
  }
}
function saveLocalDict(d) {
  try { localStorage.setItem("bot_dict_v1", JSON.stringify(d)); } catch {}
}

function effectiveSyncUser() {
  const cfg = getSyncCfg();
  return (cfg.uid || cfg.user || "").trim();
}

function allDictWords() {
  const d = getLocalDict();
  const ackSet = new Set(d.acked || []);
  const delSet = new Set((d.deleted || []).map(x => String(x.en || "").toLowerCase()));
  const byKey = new Map();
  for (const item of d.pending || []) {
    const k = String(item.en || "").toLowerCase();
    if (!k || delSet.has(k)) continue;
    byKey.set(k, { en: item.en, ru: item.ru, synced: ackSet.has(item.id), id: item.id });
  }
  for (const pair of d.botWords || []) {
    const en = pair[0], ru = pair[1];
    const k = String(en || "").toLowerCase();
    if (!k || delSet.has(k)) continue;
    byKey.set(k, { en, ru, synced: true });
  }
  return Array.from(byKey.values());
}

function isWordInDict(en) {
  const k = String(en || "").toLowerCase();
  return allDictWords().some(w => w.en.toLowerCase() === k);
}

function updateDictTabBadge() {
  const el = document.getElementById("tab-dict-badge");
  if (!el) return;
  const words = allDictWords();
  const pendingCnt = words.filter(w => !w.synced).length;
  el.textContent = words.length ? ` (${words.length}${pendingCnt ? "·↑" + pendingCnt : ""})` : "";
}

async function sha256Hex12(str) {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(str));
  return Array.from(new Uint8Array(buf)).map(b => b.toString(16).padStart(2, "0")).join("").slice(0, 12);
}

function ghHeaders(token) {
  return {
    Authorization: `Bearer ${token}`,
    Accept: "application/vnd.github+json",
    "X-GitHub-Api-Version": "2022-11-28",
  };
}

async function ensureSyncGist(cfg) {
  if (cfg.gistId) return cfg.gistId;
  const r = await fetch("https://api.github.com/gists?per_page=100", { headers: ghHeaders(cfg.token), cache: "no-store" });
  if (!r.ok) throw new Error(`GitHub HTTP ${r.status}`);
  const list = await r.json();
  for (const g of list) {
    if (g.files && g.files[GIST_MARKER]) {
      cfg.gistId = g.id;
      saveSyncCfg(cfg);
      return cfg.gistId;
    }
  }
  const cr = await fetch("https://api.github.com/gists", {
    method: "POST",
    headers: { ...ghHeaders(cfg.token), "Content-Type": "application/json" },
    body: JSON.stringify({
      description: "English Learning Bot Dictionary Sync (secret)",
      public: false,
      files: {
        [GIST_MARKER]: { content: JSON.stringify({ schema: 1, app: BOT }) },
        [GIST_QUEUE_FILE]: { content: JSON.stringify({ pending: [], deleted: [] }) },
        [GIST_STATE_FILE]: { content: JSON.stringify({ acked: [], dicts: {} }) },
      },
    }),
  });
  if (!cr.ok) throw new Error(`Create gist HTTP ${cr.status}`);
  const created = await cr.json();
  cfg.gistId = created.id;
  saveSyncCfg(cfg);
  return cfg.gistId;
}

const onDictTab = () => state.subject === "eng" && state.tab === "dict" && !state.view;

async function syncDictWithGit(silent = true) {
  const cfg = getSyncCfg();
  if (!cfg.token) return false;
  if (state.syncBusy) { state.syncAgain = true; return false; }
  state.syncBusy = true;
  clearTimeout(state.syncTimer);
  if (!silent) { state.syncMsg = "Синхронізую з GitHub…"; if (onDictTab()) renderCurrent(); }
  try {
    const gistId = await ensureSyncGist(cfg);
    const r = await fetch(`https://api.github.com/gists/${gistId}`, { headers: ghHeaders(cfg.token), cache: "no-store" });
    if (r.status === 404) {
      cfg.gistId = "";
      saveSyncCfg(cfg);
      throw new Error("Gist не знайдено — спробуй ще раз");
    }
    if (!r.ok) throw new Error(`GitHub HTTP ${r.status}`);
    const gist = await r.json();
    const files = gist.files || {};

    let botState = { acked: [], dicts: {}, hashes: {} };
    try { botState = JSON.parse((files[GIST_STATE_FILE] && files[GIST_STATE_FILE].content) || "{}"); } catch {}
    const acked = new Set(botState.acked || []);

    let remoteQueue = { pending: [], deleted: [] };
    try { remoteQueue = JSON.parse((files[GIST_QUEUE_FILE] && files[GIST_QUEUE_FILE].content) || "{}"); } catch {}

    // Resolve numeric uid from @username hash if needed
    let resolvedUid = cfg.uid;
    if (!resolvedUid && cfg.user) {
      const cleanU = cfg.user.trim().replace(/^@/, "").toLowerCase();
      if (/^\d+$/.test(cleanU)) {
        resolvedUid = cleanU;
      } else if (botState.hashes && crypto && crypto.subtle) {
        const h12 = await sha256Hex12(cleanU);
        if (botState.hashes[h12]) resolvedUid = botState.hashes[h12];
      }
      if (resolvedUid) { cfg.uid = resolvedUid; saveSyncCfg(cfg); }
    }

    let local = getLocalDict();
    const uKey = effectiveSyncUser();
    // Keep only un-acked items from remote + local
    const mergedPendingMap = new Map();
    for (const it of [...(remoteQueue.pending || []), ...(local.pending || [])]) {
      if (!it || !it.id || acked.has(it.id)) continue;
      if (!it.user && uKey) it.user = uKey;
      mergedPendingMap.set(it.id, it);
    }
    const mergedDeletedMap = new Map();
    for (const it of [...(remoteQueue.deleted || []), ...(local.deleted || [])]) {
      if (!it || !it.id || acked.has(it.id)) continue;
      if (!it.user && uKey) it.user = uKey;
      mergedDeletedMap.set(it.id, it);
    }

    const newPending = Array.from(mergedPendingMap.values());
    const newDeleted = Array.from(mergedDeletedMap.values());
    const newQueueStr = JSON.stringify({ pending: newPending, deleted: newDeleted });
    const oldQueueStr = JSON.stringify({ pending: remoteQueue.pending || [], deleted: remoteQueue.deleted || [] });

    if (newQueueStr !== oldQueueStr) {
      const pr = await fetch(`https://api.github.com/gists/${gistId}`, {
        method: "PATCH",
        headers: { ...ghHeaders(cfg.token), "Content-Type": "application/json" },
        body: JSON.stringify({ files: { [GIST_QUEUE_FILE]: { content: newQueueStr } } }),
      });
      if (!pr.ok) throw new Error(`Збереження в GitHub HTTP ${pr.status}`);
    }

    local = getLocalDict(); // поки чекали GitHub, слова могли додати або видалити
    local.acked = Array.from(acked);
    local.pending = (local.pending || []).filter(it => it && !acked.has(it.id));
    local.deleted = (local.deleted || []).filter(it => it && !acked.has(it.id));
    // порожнього словничка бот у списку не має: видалили останнє слово — видаляємо й тут
    if (resolvedUid && botState.dicts) local.botWords = botState.dicts[resolvedUid] || [];
    saveLocalDict(local);
    updateDictTabBadge();

    const unsynced = allDictWords().filter(w => !w.synced).length;
    if (unsynced) state.syncTimer = setTimeout(syncDictWithGit, 35000); // бот забирає слова раз на 30 с
    state.syncMsg = !resolvedUid ? `⚠️ Бот не знає користувача «${cfg.user}»: перевір нік або натисни /start у боті.` : unsynced
      ? `✅ Збережено в GitHub Gist (${unsynced} очікує переносу в бот — бот забере за ~15–30 с)`
      : `✅ Синхронізовано з ботом (${allDictWords().length} сл.)`;
    return true;
  } catch (e) {
    state.syncMsg = `⚠️ ${e.message || e}`;
    return false;
  } finally {
    state.syncBusy = false;
    // фонова синхронізація не перемальовує сторінку, поки людина друкує
    if (onDictTab() && !(silent && document.activeElement?.tagName === "INPUT")) renderCurrent();
    if (state.syncAgain) { state.syncAgain = false; syncDictWithGit(); }
  }
}

function addWordToDict(en, ru) {
  const cleanEn = String(en || "").trim();
  const cleanRu = String(ru || "").trim();
  if (!cleanEn || !cleanRu) return false;
  const local = getLocalDict();
  local.deleted = (local.deleted || []).filter(x => String(x.en || "").toLowerCase() !== cleanEn.toLowerCase());
  if (!isWordInDict(cleanEn)) {
    const id = Date.now().toString(36) + "_" + Math.random().toString(36).slice(2, 7);
    local.pending.unshift({ id, user: effectiveSyncUser(), en: cleanEn, ru: cleanRu, ts: Date.now() });
  }
  saveLocalDict(local);
  updateDictTabBadge();
  const cfg = getSyncCfg();
  if (cfg.token && effectiveSyncUser()) syncDictWithGit(true);
  return true;
}

function removeWordFromDict(en) {
  const k = String(en || "").toLowerCase();
  const local = getLocalDict();
  const wasInBot = (local.botWords || []).some(p => String(p[0] || "").toLowerCase() === k);
  local.pending = (local.pending || []).filter(x => String(x.en || "").toLowerCase() !== k);
  local.botWords = (local.botWords || []).filter(p => String(p[0] || "").toLowerCase() !== k);
  if (wasInBot || getSyncCfg().token) { // з токеном слово вже могло піти в чергу для бота
    const id = "del_" + Date.now().toString(36) + "_" + Math.random().toString(36).slice(2, 6);
    local.deleted = (local.deleted || []).filter(x => String(x.en || "").toLowerCase() !== k);
    local.deleted.push({ id, user: effectiveSyncUser(), en });
  }
  saveLocalDict(local);
  updateDictTabBadge();
  const cfg = getSyncCfg();
  if (cfg.token && effectiveSyncUser()) syncDictWithGit(true);
}

function initTheme() {
  if (inTelegram && tg.colorScheme) {
    document.documentElement.dataset.theme = tg.colorScheme;
    return;
  }
  try { // сховище браузера може бути заборонене
    const saved = localStorage.getItem("bot_theme");
    if (saved) document.documentElement.dataset.theme = saved;
  } catch {}
}
function toggleTheme() {
  const next = document.documentElement.dataset.theme === "dark" ? "light" : "dark";
  document.documentElement.dataset.theme = next;
  try { localStorage.setItem("bot_theme", next); } catch {}
}

async function fetchJson(file) {
  const r = await fetch(`${file}?v=${CACHE_BUST}`);
  if (!r.ok) throw new Error(`HTTP ${r.status} for ${file}`);
  return r.json();
}

const DATA_FILES = { data: "data.json", nmt: "nmt_data.json", subjects: "subjects_data.json", bot: "bot_data.json" };
const loading = {};
// Кожен файл вантажимо один раз; після невдачі наступний виклик пробує знову
function load(key) {
  if (!loading[key]) {
    loading[key] = fetchJson(DATA_FILES[key]).then(d => { state[key] = d; });
    loading[key].catch(() => { delete loading[key]; });
  }
  return loading[key];
}
const isOtherSubject = key => ["math", "ukr", "lit"].includes(key);

/* ==================== WORD TRANSLATION SHEET ==================== */

async function translateWord(key) {
  await load("data").catch(() => {});
  if (state.data.words && state.data.words[key]) return state.data.words[key];
  if (state.translateCache[key]) return state.translateCache[key];
  try {
    const r = await fetch("https://translate.googleapis.com/translate_a/single?client=gtx&sl=en&tl=ru&dt=t&dt=bd&q=" + encodeURIComponent(key));
    const d = await r.json();
    const v = [d[0][0][0].toLowerCase()].concat(d[1] && d[1][0] ? d[1][0][1].slice(0, 3).map(t => t.toLowerCase()) : []);
    return (state.translateCache[key] = [key, [...new Set(v)].join(", ")]);
  } catch {
    return [key, null];
  }
}

function hideSheet() {
  sheetEl.style.display = "none";
  if (state.activeWordEl) state.activeWordEl.classList.remove("on");
  state.activeWordEl = null;
}

let cardSeq = 0;
async function showWordCard(key, target, closable) {
  const seq = ++cardSeq;
  target.innerHTML = `<div class="en">${esc(key)}</div><div class="ru muted">перекладаю…</div>`;
  const [en, ru] = await translateWord(key);
  if (seq !== cardSeq) return; // вже натиснули інше слово
  const renderCard = () => {
    const saved = isWordInDict(en);
    const cfg = getSyncCfg();
    const note = saved
      ? (cfg.token && effectiveSyncUser() ? "Збережено · автоматично переноситься в бота" : "Збережено в «📒 Словничок» на сайті")
      : "";
    target.innerHTML = `
      <div class="en">${esc(en)}</div>
      <div class="ru">${ru ? esc(ru) : '<span class="muted">переклад зараз недоступний</span>'}</div>
      ${note ? `<div class="muted small" style="margin-top:4px;">${note}</div>` : ""}
      <div class="task-actions">
        ${ru ? (saved
          ? `<button class="btn sm ok" id="w-open-dict">✅ У словничку (${allDictWords().length})</button>
             <button class="btn sm secondary" id="w-del">🗑 Прибрати</button>`
          : `<button class="btn sm" id="w-add">➕ У словничок</button>`) : ""}
        <button class="btn sm secondary" id="w-close">${closable ? "Сховати" : "Закрити"}</button>
      </div>`;
    const addBtn = target.querySelector("#w-add");
    if (addBtn) addBtn.onclick = () => { addWordToDict(en, ru); renderCard(); };
    const delBtn = target.querySelector("#w-del");
    if (delBtn) delBtn.onclick = () => { removeWordFromDict(en); renderCard(); };
    const openDictBtn = target.querySelector("#w-open-dict");
    if (openDictBtn) openDictBtn.onclick = () => {
      if (closable) hideSheet();
      stopTimer();
      state.view = null;
      state.subject = "eng";
      state.tab = "dict";
      if (!closable) startFullApp();
      else renderCurrent();
    };
    target.querySelector("#w-close").onclick = () => (closable ? hideSheet() : (inTelegram ? tg.close() : null));
  };
  renderCard();
}

function linkEnglishWords(root) {
  if (!state.wordTap || !root || isOtherSubject(state.subject)) return;
  const targets = root.querySelectorAll(".word-zone");
  for (const zone of targets) {
    const walker = document.createTreeWalker(zone, NodeFilter.SHOW_TEXT);
    const nodes = [];
    let cur;
    while ((cur = walker.nextNode())) {
      if (cur.parentElement && cur.parentElement.closest(".w-link, script, style, button, input")) continue;
      if (/[A-Za-z]{2,}/.test(cur.nodeValue)) nodes.push(cur);
    }
    for (const node of nodes) {
      const txt = node.nodeValue;
      const frag = document.createDocumentFragment();
      let last = 0;
      const re = /[A-Za-z]{2,}/g;
      let m;
      while ((m = re.exec(txt))) {
        if (m.index > last) frag.appendChild(document.createTextNode(txt.slice(last, m.index)));
        const sp = document.createElement("span");
        sp.className = "w-link";
        sp.textContent = m[0];
        frag.appendChild(sp);
        last = m.index + m[0].length;
      }
      if (last < txt.length) frag.appendChild(document.createTextNode(txt.slice(last)));
      node.parentNode.replaceChild(frag, node);
    }
  }
}

document.addEventListener("click", e => {
  const w = e.target.closest(".w-link");
  if (!w) return;
  e.stopPropagation();
  if (state.activeWordEl) state.activeWordEl.classList.remove("on");
  state.activeWordEl = w;
  w.classList.add("on");
  sheetEl.style.display = "block";
  showWordCard(w.textContent.toLowerCase(), sheetEl, true);
});

window.onTaskImgError = function (img) {
  const box = document.createElement("div");
  box.className = "img-fallback";
  box.textContent = "Зображення з zno.osvita.ua зараз не завантажилось. Переглянь пояснення нижче — там вказані ключові фрази й відповідь.";
  img.replaceWith(box);
};

function fixImgTags(htmlStr) {
  return (htmlStr || "").replace(/<img\b[^>]*>/gi, tag => {
    if (tag.includes("onerror=")) return tag;
    return tag.replace(/>$/, ' onerror="onTaskImgError(this)">');
  });
}

/* ==================== LEGACY MINI APP MODES ==================== */

function renderLegacyWord(key) {
  appEl.className = "wrap mini-mode";
  appEl.innerHTML = `<div class="card" id="mini-card"></div>
    <div class="task-actions"><button class="btn secondary block" id="open-full">🌐 Відкрити повну веб-версію НМТ</button></div>`;
  showWordCard(key, appEl.querySelector("#mini-card"), false);
  appEl.querySelector("#open-full").onclick = () => {
    history.replaceState(null, "", location.pathname);
    startFullApp();
  };
}

function renderLegacyReader(id) {
  const t = state.data.texts[id];
  appEl.className = "wrap mini-mode";
  if (!t) {
    appEl.innerHTML = `<div class="card">Текст не знайдено. <button class="btn sm" id="go-home">На головну</button></div>`;
    appEl.querySelector("#go-home").onclick = () => startFullApp();
    return;
  }
  appEl.innerHTML = `
    <div class="card">
      <h1>📖 ${esc(t.title)}</h1>
      <div class="muted small">Натисни на будь-яке англійське слово — покажу переклад.</div>
    </div>
    <div class="passage-box word-zone" style="white-space:pre-wrap;">${esc(t.text)}</div>
    <button class="btn secondary block" id="open-full">🌐 Відкрити усі тести НМТ з поясненнями</button>`;
  linkEnglishWords(appEl);
  appEl.querySelector("#open-full").onclick = () => startFullApp();
}

/* ==================== TOP SHELL ==================== */

function stopTimer() {
  if (state.timerHandle) {
    clearInterval(state.timerHandle);
    state.timerHandle = null;
  }
}

function renderShell(contentHtml) {
  const words = allDictWords();
  const pendingCnt = words.filter(w => !w.synced).length;
  const dictBadge = words.length ? ` (${words.length}${pendingCnt ? "·↑" + pendingCnt : ""})` : "";
  const eng = state.subject === "eng";
  const other = isOtherSubject(state.subject) && state.subjects && state.subjects[state.subject];
  const brand = other ? `${other.icon} ${esc(other.title)}` : (eng ? "🇬🇧 English Bot" : "🇺🇦 Підготовка до НМТ");
  const tabs = !eng ? [] : [
    ["nmt", "🇺🇦 НМТ 2027"],
    ["dict", `📒 Словничок<span id="tab-dict-badge">${dictBadge}</span>`],
    ["vocab", "📚 Лексика НМТ"],
    ["grammar", "🧩 Граматика"],
    ["verbs", "⚡️ Дієслова"],
    ["words", "🧠 Слова"],
  ];
  appEl.className = state.view ? "wrap in-variant" : "wrap";
  appEl.innerHTML = `
    <header class="topbar">
      <div class="topbar-row">
        <div class="brand" id="go-brand">${brand} <span class="badge bot">Web</span></div>
        <div class="topbar-actions">
          ${state.subject ? `<button class="chip-btn" id="change-subject">🔁 Предмет</button>` : ""}
          ${eng ? `<button class="chip-btn ${state.wordTap ? "on" : ""}" id="toggle-word-tap" title="Переклад англійських слів по натисканню">
            🔤 Переклад: ${state.wordTap ? "ВКЛ" : "ВИКЛ"}
          </button>` : ""}
          <button class="chip-btn" id="toggle-theme" title="Змінити тему">🌓</button>
        </div>
      </div>
      ${tabs.length ? `<nav class="nav-tabs">
        ${tabs.map(([id, label]) => `<button class="tab-btn ${state.tab === id ? "active" : ""}" data-tab="${id}">${label}</button>`).join("")}
      </nav>` : ""}
    </header>
    <main id="main-view">${contentHtml}</main>
  `;

  appEl.querySelector("#go-brand").onclick = () => {
    state.view = null;
    state.tab = "nmt";
    renderCurrent();
  };
  const changeBtn = appEl.querySelector("#change-subject");
  if (changeBtn) changeBtn.onclick = () => {
    state.view = null;
    state.subject = null;
    renderCurrent();
  };
  const tapBtn = appEl.querySelector("#toggle-word-tap");
  if (tapBtn) tapBtn.onclick = () => {
    state.wordTap = !state.wordTap;
    if (!state.wordTap) hideSheet();
    renderCurrent();
  };
  appEl.querySelector("#toggle-theme").onclick = toggleTheme;
  appEl.querySelectorAll("[data-tab]").forEach(btn => {
    btn.onclick = () => {
      state.view = null;
      state.tab = btn.dataset.tab;
      state.search = "";
      renderCurrent();
    };
  });
}

/* ==================== SUBJECT PICKER ==================== */

const SUBJECT_CARDS = [
  ["eng", "🇬🇧", "Англійська мова", "20 варіантів НМТ, граматика, лексика, словничок"],
  ["math", "📐", "Математика", "20 варіантів НМТ з розборами"],
  ["ukr", "✍️", "Українська мова", "20 варіантів НМТ з розборами"],
  ["lit", "📜", "Українська література", "20 варіантів НМТ з розборами"],
];

function renderSubjectPicker() {
  renderShell(`
    <div class="card"><h1>Який предмет вивчаємо?</h1><div class="muted">Предмет можна змінити будь-коли кнопкою «🔁 Предмет» угорі.</div></div>
    <div class="topic-grid">
      ${SUBJECT_CARDS.map(([key, icon, title, note]) => `
        <button class="card topic-card subject-card" data-subject="${key}">
          <span class="subject-icon">${icon}</span>
          <span><strong>${title}</strong><br><span class="muted small">${note}</span></span>
        </button>`).join("")}
    </div>`);
  document.querySelectorAll("[data-subject]").forEach(b => {
    b.onclick = () => { state.subject = b.dataset.subject; state.tab = "nmt"; renderCurrent(); };
  });
  load("subjects"); // поки людина обирає — щоб предмет відкрився одразу
  load("nmt");
}

/* ==================== NMT HUB & VARIANT VIEW ==================== */

function renderSubjectHub() {
  const s = state.subjects[state.subject];
  renderShell(`
    <div class="card">
      <h1>${s.icon} Підготовка до НМТ з ${esc(s.from)}</h1>
      <div class="muted">Авторські тренувальні варіанти у форматі НМТ з відповідями та поясненням до кожного завдання.</div>
      <div class="exp-box">${s.info_html}</div>
    </div>
    <div class="variant-grid">${s.variants.map(v => renderVariantCard(v, state.subject)).join("")}</div>
    <div class="task-actions"><a class="btn sm secondary" href="${esc(s.more)}" target="_blank" rel="noopener">Більше тестів на osvita.ua ↗</a></div>`);
  bindVariantCards(document.getElementById("main-view"));
}

function bindVariantCards(main) {
  main.querySelectorAll("[data-open-var]").forEach(btn => {
    btn.onclick = () => {
      const [source, v, mode] = btn.dataset.openVar.split(":");
      openVariant(source, Number(v), mode, true);
    };
  });
}

function variantProgressText(source, v) {
  const prog = readStore("nmt_progress_v1")[`${source}_${v}`];
  if (!prog) return "";
  const total = prog.total || 32;
  if (prog.nmtScore) return `<span class="badge ok">Кращий: ${prog.score}/${total} · ${prog.nmtScore} б.</span>`;
  return `<span class="badge ok">${prog.score}/${total}</span>`;
}

function renderVariantCard(vObj, source) {
  const badge = vObj.is_new ? '<span class="badge new">нове</span>' : "";
  const prog = variantProgressText(source, vObj.v);
  const count = flattenItems(vObj).length;
  const test = readStore("nmt_tests_v1")[`${source}_${vObj.v}`];
  const testLabel = test && !test.finished ? `▶️ Продовжити (${Object.keys(test.answers).length}/${count})` : "📝 Пройти тест";
  const srcNote = `${count} завдань · ${source === "osvita" ? "з поясненнями" : "авторський тест бота"}`;
  return `
    <div class="card variant-card">
      <div>
        <div class="variant-head">
          <h3>${esc(vObj.title)} ${badge}</h3>
          ${prog}
        </div>
        <div class="muted small">${srcNote}</div>
      </div>
      <div class="variant-actions">
        <button class="btn sm" data-open-var="${source}:${vObj.v}:study">📖 З поясненнями</button>
        <button class="btn sm secondary" data-open-var="${source}:${vObj.v}:test">${testLabel}</button>
      </div>
    </div>`;
}

function renderNmtHub() {
  const nmt = state.nmt;
  const html = `
    <div class="card">
      <div class="variant-head">
        <div>
          <h1>🇺🇦 Підготовка до НМТ 2027 з англійської</h1>
          <div class="muted">${nmt.osvita.length + nmt.bot.length} варіантів у форматі НМТ з відповідями та поясненням до кожного завдання.</div>
        </div>
      </div>
      <div class="task-actions">
        <button class="btn sm secondary" id="toggle-nmt-info">📋 Що буде на НМТ і поради</button>
      </div>
      <div id="nmt-info-box" class="exp-box hidden">${nmt.info_html}</div>
    </div>

    <h2>Тренувальні мультитести НМТ (${nmt.osvita.length} варіантів)</h2>
    <div class="variant-grid">
      ${nmt.osvita.map(v => renderVariantCard(v, "osvita")).join("")}
    </div>

    <h2 style="margin-top:20px;">Авторські тести бота (${nmt.bot.length} варіантів)</h2>
    <div class="variant-grid">
      ${nmt.bot.map(v => renderVariantCard(v, "bot")).join("")}
    </div>
  `;
  renderShell(html);
  const main = document.getElementById("main-view");
  main.querySelector("#toggle-nmt-info").onclick = () => {
    main.querySelector("#nmt-info-box").classList.toggle("hidden");
  };
  bindVariantCards(main);
  load("bot"); // граматика, дієслова й слова відкриються одразу
}

function findVariant(source, v) {
  const list = isOtherSubject(source) ? state.subjects[source].variants : (source === "bot" ? state.nmt.bot : state.nmt.osvita);
  return list.find(x => x.v === v);
}

function flattenItems(variant) {
  const out = [];
  for (const b of variant.blocks) {
    for (const it of b.items) {
      out.push({ block: b, item: it });
    }
  }
  return out;
}

// Розпочатий тест продовжується з того ж місця; restart — кнопки «Пройти тест»: завершений починають спочатку
function openVariant(source, v, mode = "study", restart = false) {
  stopTimer();
  state.subject = isOtherSubject(source) ? source : "eng";
  state.tab = "nmt";
  const saved = mode === "test" && readStore("nmt_tests_v1")[`${source}_${v}`];
  state.view = saved && !(restart && saved.finished) ? saved : {
    source,
    v,
    mode,
    blockFilter: 0,
    showAnswers: true,
    curIdx: 0,
    answers: {},   // n -> letter
    revealed: {},  // n -> true
    expOpen: {},   // n -> true
    finished: false,
    secsLeft: (state.nmt?.minutes || 60) * 60,
    timerHidden: false,
  };
  renderCurrent();
}

function startVariantTimer() {
  const end = Date.now() + state.view.secsLeft * 1000; // за годинником: у згорнутій вкладці тики рідшають
  state.timerHandle = setInterval(() => {
    const v = state.view;
    if (!v || v.mode !== "test" || v.finished) return;
    v.secsLeft = Math.max(0, Math.round((end - Date.now()) / 1000));
    const tEl = document.getElementById("test-timer");
    if (tEl) tEl.textContent = `⏱ ${formatTime(v.secsLeft)}`;
    if (v.secsLeft === 0) finishTest();
  }, 1000);
}

function formatTime(secs) {
  const m = Math.floor(secs / 60);
  const s = secs % 60;
  return `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
}

// Бали як на НМТ: вибір — 1, відповідність — по 1 за пару, відповідь числом — 2
const maxPoints = item => (item.rows ? item.rows.length : item.input ? 2 : 1);
const parseNum = s => { const t = String(s || "").trim().replace(",", ".").replace(/[−–]/g, "-"); return t ? Number(t) : NaN; };
function itemPoints(item, answer) {
  if (item.rows) return [...item.ans].filter((l, i) => (answer || "")[i] === l).length;
  if (item.input) return parseNum(answer) === parseNum(item.ans) ? 2 : 0;
  return (answer || "").toUpperCase() === item.ans.toUpperCase() ? 1 : 0;
}
const isRight = (item, answer) => itemPoints(item, answer) === maxPoints(item);
const scaleFor = source => (isOtherSubject(source) ? state.subjects[source].scale : state.nmt.scale);

function answerLabel(item) {
  if (item.rows) return item.rows.map((_, i) => `${i + 1} — ${item.ans[i]}`).join(", ");
  const opt = item.opts.find(o => o.l === item.ans);
  return opt && opt.t ? `${item.ans} — ${opt.t}` : item.ans;
}

// Англійська: блоки, де відповідь — літера A–H, а варіанти спільні для всіх завдань блоку (у тестах бота вони в самому тексті)
const MATCH_BLOCKS = [1, 3, 4];

// Завдання на відповідність і з відповіддю числом (англійська таких не має)
function renderSpecialItem(item, answer, revealed, active) {
  if (item.input) {
    const cls = revealed && active ? (isRight(item, answer) ? "correct" : "wrong") : "";
    return active ? `<input class="search-input num-input ${cls}" id="num-answer" inputmode="text" autocomplete="off" aria-label="Відповідь числом" placeholder="Твоя відповідь числом" value="${esc(answer)}" ${revealed ? "disabled" : ""}>` : "";
  }
  return `
    <div class="shared-opts">${item.opts.map(o => `<div class="shared-opt-row"><span class="opt-marker">${esc(o.l)}</span><span>${esc(o.t)}</span></div>`).join("")}</div>
    ${item.rows.map((row, i) => `
      <div class="match-row">
        <div class="match-label"><strong>${i + 1}.</strong> ${esc(row)}</div>
        <div class="letter-grid match-grid">${item.opts.map(o => {
          const picked = (answer || "")[i] === o.l;
          const cls = revealed ? (o.l === item.ans[i] ? "correct" : picked ? "wrong" : "") : picked ? "selected" : "";
          return `<button class="letter-btn ${cls}" data-row="${i}" data-letter="${esc(o.l)}" aria-label="${i + 1} — ${esc(o.l)}" ${revealed || !active ? "disabled" : ""}>${esc(o.l)}</button>`;
        }).join("")}</div>
      </div>`).join("")}`;
}

function scoreVariant(variant, answers) {
  const items = flattenItems(variant).map(x => x.item);
  const score = items.reduce((sum, it) => sum + itemPoints(it, answers[it.n]), 0);
  const total = items.reduce((sum, it) => sum + maxPoints(it), 0);
  const nmtScore = Number(scaleFor(state.view.source)[String(score)] || 0);
  return { score, total, pct: Math.round((score / total) * 100), nmtScore };
}

function finishTest() {
  const v = state.view;
  if (!v || v.finished) return;
  v.finished = true;
  stopTimer();
  const variant = findVariant(v.source, v.v);
  const res = scoreVariant(variant, v.answers);
  const prev = readStore("nmt_progress_v1")[`${v.source}_${v.v}`];
  if (!prev || res.score >= prev.score) {
    writeStore("nmt_progress_v1", `${v.source}_${v.v}`, res);
  }
  renderCurrent();
  showTask(document.querySelector(".result-banner"));
}

function renderExpBox(item) {
  const srcLabel = item.exp_src === "osvita"
    ? '<span class="badge osvita">Пояснення osvita.ua</span>'
    : '<span class="badge bot">Розбір бота</span>';
  return `
    <div class="exp-box">
      <div class="exp-head"><span>💡 Пояснення</span>${srcLabel}</div>
      <div class="exp-text">${esc(item.exp)}</div>
    </div>`;
}

// Завдання — одразу під липкою панеллю з номерами, якщо воно сховане або надто низько
function showTask(el) {
  const panel = document.querySelector(".subbar").offsetHeight + 8;
  const top = el.getBoundingClientRect().top;
  if (top < panel || top > window.innerHeight / 2) window.scrollBy({ top: top - panel, behavior: "smooth" });
}

function renderStudyView(variant) {
  const v = state.view;
  const blocks = v.blockFilter ? variant.blocks.filter(b => b.no === v.blockFilter) : variant.blocks;
  const flat = flattenItems(variant);

  const subbar = `
    <div class="subbar">
      <div class="subbar-top">
        <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
          <button class="btn sm secondary" id="back-hub">← Усі варіанти</button>
          <strong>${esc(variant.title)}</strong>
          ${variant.source === "zno.osvita.ua" ? `<span class="badge">osvita.ua</span>` : `<span class="badge bot">бот</span>`}
        </div>
        <div class="seg">
          <button class="${v.mode === "study" ? "active" : ""}" data-switch-mode="study">📖 З поясненнями</button>
          <button class="${v.mode === "test" ? "active" : ""}" data-switch-mode="test">📝 Режим тесту</button>
        </div>
      </div>
      <div class="block-filters">
        <button class="chip-btn ${v.showAnswers ? "on" : ""}" id="toggle-all-ans">
          ${v.showAnswers ? "👁 Відповіді й пояснення: ВИДНО" : "🙈 Відповіді й пояснення: СХОВАНО"}
        </button>
        <button class="chip-btn ${v.blockFilter === 0 ? "on" : ""}" data-bfilter="0">Усі (1–${flat.length})</button>
        ${variant.blocks.map(b => `<button class="chip-btn ${v.blockFilter === b.no ? "on" : ""}" data-bfilter="${b.no}">${esc(b.range)}</button>`).join("")}
      </div>
      <div class="q-nav">
        ${flat.map(({ item }) => {
          const userAns = v.answers[item.n];
          let cls = "";
          if (userAns) cls = isRight(item, userAns) ? "right" : "wrong";
          return `<button class="q-pill ${cls}" data-jump="${item.n}">${item.n}</button>`;
        }).join("")}
      </div>
    </div>`;

  const body = blocks.map(b => {
    const isMatch = MATCH_BLOCKS.includes(b.no);
    const sharedOpts = b.items[0].opts;
    const legendHtml = isMatch && sharedOpts.some(o => o.t) ? `
      <div class="shared-opts word-zone">
        ${sharedOpts.map(o => `<div class="shared-opt-row"><span class="opt-marker">${esc(o.l)}</span><span>${esc(o.t)}</span></div>`).join("")}
      </div>` : "";

    return `
      <section class="block-section" id="block-${b.no}">
        <div class="card">
          <h2>${esc(b.title)}</h2>
          <div class="muted">${esc(b.instr)}</div>
        </div>
        ${b.shared_html ? `<div class="passage-box word-zone">${fixImgTags(b.shared_html)}</div>` : ""}
        ${legendHtml}
        ${b.items.map(it => {
          const ansText = answerLabel(it);
          let optsHtml = "";
          if (it.rows || it.input) {
            optsHtml = renderSpecialItem(it, "", v.showAnswers, false);
          } else if (isMatch) {
            optsHtml = `<div class="letter-grid">${it.opts.map(o => {
              const cls = v.showAnswers && o.l === it.ans ? "correct" : "";
              return `<span class="letter-btn ${cls}" style="cursor:default;">${esc(o.l)}</span>`;
            }).join("")}</div>`;
          } else {
            optsHtml = `<div class="opts-list word-zone">${it.opts.map(o => {
              const cls = v.showAnswers && o.l === it.ans ? "correct" : "";
              return `<div class="opt-item static ${cls}"><span class="opt-marker">${esc(o.l)}</span><span class="opt-text">${esc(o.t || o.l)}</span></div>`;
            }).join("")}</div>`;
          }
          return `
            <article class="task-card" id="task-${it.n}">
              <div class="task-header">
                <span class="task-num">Завдання ${it.n}</span>
                ${v.showAnswers ? `<span class="badge ok">Відповідь: ${esc(it.rows ? [...it.ans].join(" ") : it.ans)}</span>` : ""}
              </div>
              ${it.html ? `<div class="task-html word-zone">${fixImgTags(it.html)}</div>` : ""}
              ${it.prompt ? `<div class="task-prompt word-zone">${esc(it.prompt)}</div>` : ""}
              ${optsHtml}
              ${v.showAnswers ? `<div class="answer-line">✅ Правильна відповідь: ${esc(ansText)}</div>${renderExpBox(it)}` : ""}
            </article>`;
        }).join("")}
      </section>`;
  }).join("");

  renderShell(subbar + body);
  const main = document.getElementById("main-view");
  linkEnglishWords(main);
  bindCommonVariantEvents(main, variant);

  main.querySelector("[data-bfilter].on").scrollIntoView({ block: "nearest", inline: "nearest" }); // на телефоні фільтри в один рядок
  main.querySelector("#toggle-all-ans").onclick = () => {
    // без пояснень сторінка в рази коротша — лишаємо на екрані те саме завдання
    const panel = main.querySelector(".subbar").getBoundingClientRect().bottom;
    const cur = [...main.querySelectorAll(".task-card")].find(el => el.getBoundingClientRect().bottom > panel);
    const top = Math.max(panel + 8, cur.getBoundingClientRect().top);
    v.showAnswers = !v.showAnswers;
    renderCurrent();
    window.scrollBy(0, document.getElementById(cur.id).getBoundingClientRect().top - top);
  };
  main.querySelectorAll("[data-bfilter]").forEach(btn => {
    btn.onclick = () => {
      v.blockFilter = Number(btn.dataset.bfilter);
      renderCurrent();
      showTask(document.querySelector(".block-section"));
    };
  });
  main.querySelectorAll("[data-jump]").forEach(btn => {
    btn.onclick = async () => {
      const n = Number(btn.dataset.jump);
      if (v.blockFilter !== 0) {
        v.blockFilter = 0;
        await renderCurrent();
      }
      const el = document.getElementById(`task-${n}`);
      if (el) showTask(el);
    };
  });
}

function renderTestView(variant) {
  const v = state.view;
  const flat = flattenItems(variant);
  v.curIdx = Math.min(v.curIdx, flat.length - 1); // збережений тест міг бути довшим за оновлений варіант
  const { block, item } = flat[v.curIdx];
  const userAns = v.answers[item.n] || "";
  const isRevealed = !!v.revealed[item.n] || v.finished;
  const showExp = !!v.expOpen[item.n] || v.finished;
  const answeredCount = Object.keys(v.answers).length;
  if (!v.finished && !state.timerHandle) startVariantTimer();
  if (answeredCount || v.finished) saveTest(v);

  let resultBanner = "";
  if (v.finished) {
    const res = scoreVariant(variant, v.answers);
    const scaleLine = res.nmtScore
      ? `📈 Бал НМТ (шкала 100–200): <strong>${res.nmtScore} з 200</strong>`
      : `⚠️ Поріг НМТ — ${Math.min(...Object.keys(scaleFor(v.source)).map(Number))} балів (його не подолано).`;
    resultBanner = `
      <div class="result-banner">
        <div class="score-big">${res.score} з ${res.total} (${res.pct}%)</div>
        <div style="margin:6px 0 10px;">${scaleLine}</div>
        <div class="task-actions">
          <button class="btn sm" id="review-all-btn">📖 Переглянути всі розбори (${flat.length})</button>
          <button class="btn sm secondary" id="restart-test-btn">🔄 Пройти ще раз</button>
        </div>
      </div>`;
  }

  const subbar = `
    <div class="subbar">
      <div class="subbar-top">
        <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
          <button class="btn sm secondary" id="back-hub">← Усі варіанти</button>
          <strong>${esc(variant.title)}</strong>
          <span class="badge">${answeredCount}/${flat.length}</span>
          ${!v.finished ? `<span class="badge ${v.timerHidden ? "hidden" : ""}" id="test-timer">⏱ ${formatTime(v.secsLeft)}</span>` : ""}
        </div>
        <div class="seg">
          <button class="${v.mode === "study" ? "active" : ""}" data-switch-mode="study">📖 З поясненнями</button>
          <button class="${v.mode === "test" ? "active" : ""}" data-switch-mode="test">📝 Режим тесту</button>
        </div>
      </div>
      <div class="q-nav">
        ${flat.map((entry, idx) => {
          const n = entry.item.n;
          const ua = v.answers[n];
          let cls = idx === v.curIdx ? "current" : "";
          if (idx !== v.curIdx) {
            if (v.revealed[n] || v.finished) {
              cls = isRight(entry.item, ua) ? "right" : (ua ? "wrong" : "");
            } else if (ua) {
              cls = "answered";
            }
          }
          return `<button class="q-pill ${cls}" data-goto="${idx}">${n}</button>`;
        }).join("")}
      </div>
    </div>`;

  const optsHtml = item.rows || item.input ? renderSpecialItem(item, userAns, isRevealed, true) : MATCH_BLOCKS.includes(block.no) ? `
    ${item.opts.some(o => o.t) ? `<div class="shared-opts word-zone">
      ${item.opts.map(o => `<div class="shared-opt-row"><span class="opt-marker">${esc(o.l)}</span><span>${esc(o.t)}</span></div>`).join("")}
    </div>` : ""}
    <div class="muted small" style="margin-bottom:4px;">Обери відповідь:</div>
    <div class="letter-grid">
      ${item.opts.map(o => {
        let cls = "";
        if (isRevealed) {
          if (o.l === item.ans) cls = "correct";
          else if (o.l === userAns) cls = "wrong";
        } else if (o.l === userAns) cls = "selected";
        return `<button class="letter-btn ${cls}" data-pick="${esc(o.l)}" ${isRevealed ? "disabled" : ""}>${esc(o.l)}</button>`;
      }).join("")}
    </div>` : `
    <div class="opts-list word-zone">
      ${item.opts.map(o => {
        let cls = "";
        if (isRevealed) {
          if (o.l === item.ans) cls = "correct";
          else if (o.l === userAns) cls = "wrong";
        } else if (o.l === userAns) cls = "selected";
        return `<button class="opt-item ${cls}" data-pick="${esc(o.l)}" ${isRevealed ? "disabled" : ""}>
          <span class="opt-marker">${esc(o.l)}</span><span class="opt-text">${esc(o.t || o.l)}</span>
        </button>`;
      }).join("")}
    </div>`;

  const ansLabel = answerLabel(item);

  const body = `
    ${resultBanner}
    <div class="card">
      <div class="muted small"><strong>${esc(block.title)}</strong> · ${esc(block.instr)}</div>
    </div>
    ${block.shared_html ? `<div class="passage-box word-zone">${fixImgTags(block.shared_html)}</div>` : ""}
    <div class="task-card">
      <div class="task-header">
        <span class="task-num">Завдання ${item.n} з ${flat.length}</span>
        ${!v.finished ? `<button class="chip-btn" id="toggle-timer">${v.timerHidden ? "⏱ Показати таймер" : "🙈 Сховати таймер"}</button>` : ""}
      </div>
      ${item.html ? `<div class="task-html word-zone">${fixImgTags(item.html)}</div>` : ""}
      ${item.prompt ? `<div class="task-prompt word-zone">${esc(item.prompt)}</div>` : ""}
      ${optsHtml}
      ${isRevealed ? `<div class="answer-line">✅ Правильна відповідь: ${esc(ansLabel)}</div>` : ""}
      ${showExp ? renderExpBox(item) : ""}
      <div class="task-actions">
        ${v.curIdx > 0 ? `<button class="btn sm secondary" id="prev-q">← Назад</button>` : ""}
        ${!isRevealed ? `<button class="btn sm secondary" id="check-q">👁 Показати відповідь</button>` : ""}
        ${!showExp ? `<button class="btn sm secondary" id="exp-q">💡 Читати пояснення</button>` : ""}
        ${v.curIdx < flat.length - 1 ? `<button class="btn sm" id="next-q">Наступне →</button>` : ""}
        ${!v.finished ? `<button class="btn sm ok" id="finish-q">🏁 Завершити тест</button>` : ""}
      </div>
    </div>`;

  renderShell(subbar + body);
  const main = document.getElementById("main-view");
  linkEnglishWords(main);
  bindCommonVariantEvents(main, variant);

  const pill = main.querySelector(".q-pill.current"); // на телефоні номери в один рядок
  pill.parentElement.scrollLeft = pill.offsetLeft - pill.parentElement.clientWidth / 2;
  const goTo = idx => {
    v.curIdx = idx;
    renderCurrent();
    // перше завдання блоку показуємо разом з його текстом
    showTask(document.querySelector(flat[idx].block === block ? ".task-card" : "#main-view > .card"));
  };
  main.querySelectorAll("[data-goto]").forEach(btn => {
    btn.onclick = () => goTo(Number(btn.dataset.goto));
  });
  main.querySelectorAll("[data-pick]").forEach(btn => {
    btn.onclick = () => {
      if (isRevealed) return;
      v.answers[item.n] = btn.dataset.pick;
      renderCurrent();
    };
  });
  main.querySelectorAll("[data-row]").forEach(btn => {
    btn.onclick = () => {
      const cur = [...(v.answers[item.n] || "-".repeat(item.rows.length))];
      cur[Number(btn.dataset.row)] = btn.dataset.letter;
      v.answers[item.n] = cur.join("");
      renderCurrent();
    };
  });
  const numEl = main.querySelector("#num-answer");
  if (numEl) numEl.oninput = () => {
    if (numEl.value.trim()) v.answers[item.n] = numEl.value;
    else delete v.answers[item.n];
    saveTest(v);
  };
  const checkBtn = main.querySelector("#check-q");
  if (checkBtn) checkBtn.onclick = () => { v.revealed[item.n] = true; renderCurrent(); };
  const expBtn = main.querySelector("#exp-q");
  if (expBtn) expBtn.onclick = () => { v.expOpen[item.n] = true; renderCurrent(); };
  const prevBtn = main.querySelector("#prev-q");
  if (prevBtn) prevBtn.onclick = () => goTo(v.curIdx - 1);
  const nextBtn = main.querySelector("#next-q");
  if (nextBtn) nextBtn.onclick = () => goTo(v.curIdx + 1);
  const finBtn = main.querySelector("#finish-q");
  if (finBtn) finBtn.onclick = finishTest;
  const togTimer = main.querySelector("#toggle-timer");
  if (togTimer) togTimer.onclick = () => { v.timerHidden = !v.timerHidden; renderCurrent(); };
  const revAll = main.querySelector("#review-all-btn");
  if (revAll) revAll.onclick = () => { v.mode = "study"; v.showAnswers = true; renderCurrent(); };
  const restBtn = main.querySelector("#restart-test-btn");
  if (restBtn) restBtn.onclick = () => openVariant(v.source, v.v, "test", true);
}

function bindCommonVariantEvents(main, variant) {
  main.querySelector("#back-hub").onclick = () => {
    state.view = null;
    renderCurrent();
  };
  main.querySelectorAll("[data-switch-mode]").forEach(btn => {
    btn.onclick = () => {
      const mode = btn.dataset.switchMode;
      if (state.view.mode === mode) return;
      // після розборів щойно завершеного тесту повертаємось до його результату
      if (mode === "test") return openVariant(state.view.source, state.view.v, mode, !state.view.finished);
      state.view.mode = mode;
      renderCurrent();
    };
  });
}

/* ==================== NMT VOCABULARY TAB ==================== */

function renderVocabTab() {
  const nmt = state.nmt;
  const topic = nmt.vocab.find(t => t.id === state.vocabTopicId);
  if (!topic) {
    renderShell(`
      <div class="card"><h1>📚 Лексика за темами НМТ</h1><div class="muted">Обери тему — список слів та швидкий квіз.</div></div>
      <div class="topic-grid">
        ${nmt.vocab.map(t => `<div class="card topic-card" data-vt="${esc(t.id)}"><strong>${esc(t.title)}</strong><div class="muted small">${t.words.length} слів</div></div>`).join("")}
      </div>`);
    document.querySelectorAll("[data-vt]").forEach(c => {
      c.onclick = () => { state.vocabTopicId = c.dataset.vt; state.vocabQuiz = null; renderCurrent(); };
    });
    return;
  }

  if (state.vocabQuiz) {
    const q = state.vocabQuiz;
    renderShell(`
      <div class="card">
        <button class="btn sm secondary" id="v-back">← До слів теми</button>
        <h2 style="margin-top:10px;">${esc(topic.title)} · Квіз</h2>
        <div class="en" style="margin:10px 0;">${esc(q.prompt)}</div>
        <div class="opts-list">
          ${q.options.map((opt, idx) => {
            let cls = "";
            if (q.picked !== null) {
              if (idx === q.correctIdx) cls = "correct";
              else if (idx === q.picked) cls = "wrong";
            }
            return `<button class="opt-item ${cls}" data-vq="${idx}" ${q.picked !== null ? "disabled" : ""}>${esc(opt)}</button>`;
          }).join("")}
        </div>
        ${q.picked !== null ? `<div class="task-actions"><button class="btn sm" id="v-next">➡️ Наступне слово</button></div>` : ""}
      </div>`);
    document.getElementById("v-back").onclick = () => { state.vocabQuiz = null; renderCurrent(); };
    document.querySelectorAll("[data-vq]").forEach(b => {
      b.onclick = () => { q.picked = Number(b.dataset.vq); renderCurrent(); };
    });
    const next = document.getElementById("v-next");
    if (next) next.onclick = () => { startVocabQuiz(topic); renderCurrent(); };
    return;
  }

  renderShell(`
    <div class="card">
      <div class="subbar-top">
        <button class="btn sm secondary" id="vt-list">← Усі теми</button>
        <button class="btn sm" id="vt-quiz">🎯 Тест на слова теми</button>
      </div>
      <h1 style="margin-top:12px;">${esc(topic.title)}</h1>
      <div class="vocab-table">
        ${topic.words.map(([en, ua]) => `<div class="vocab-row"><span class="vocab-en">${esc(en)}</span><span class="vocab-ua">${esc(ua)}</span></div>`).join("")}
      </div>
    </div>`);
  document.getElementById("vt-list").onclick = () => { state.vocabTopicId = null; renderCurrent(); };
  document.getElementById("vt-quiz").onclick = () => { startVocabQuiz(topic); renderCurrent(); };
}

function shuffle(list) {
  const a = [...list];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

// pairs — [запитання, відповідь]; варіанти з однаковим текстом зливаються в один
function makeQuiz(pairs) {
  const picks = [...new Map(shuffle(pairs).map(p => [p[1], p])).values()].slice(0, 4);
  const options = shuffle(picks);
  return { prompt: picks[0][0], options: options.map(p => p[1]), correctIdx: options.indexOf(picks[0]), picked: null };
}

function startVocabQuiz(topic) {
  const reverse = Math.random() < 0.5;
  state.vocabQuiz = makeQuiz(topic.words.map(([en, ua]) => (reverse ? [ua, en] : [en, ua])));
}

/* ==================== GRAMMAR TAB ==================== */

function renderGrammarTab() {
  const bot = state.bot;
  const topic = bot.grammar_topics.find(t => t.id === state.grammarTopicId);
  if (!topic) {
    const filterTopics = q => bot.grammar_topics.filter(t => !q || t.title.toLowerCase().includes(q));
    const renderCards = list => list.map(t => {
      const qcnt = (bot.grammar_questions[t.id] || []).length;
      return `<div class="card topic-card" data-gt="${esc(t.id)}"><strong>${esc(t.title)}</strong><div class="muted small">${qcnt} питань з поясненнями</div></div>`;
    }).join("");
    const bindCards = grid => grid.querySelectorAll("[data-gt]").forEach(c => {
      c.onclick = () => { state.grammarTopicId = c.dataset.gt; state.grammarMode = "theory"; state.grammarQuiz = null; renderCurrent(); };
    });
    renderShell(`
      <div class="card">
        <h1>🧩 Граматика і часи (з поясненнями)</h1>
        <div class="muted">19 тем та 560 тестових запитань із детальним граматичним розбором кожного правила.</div>
      </div>
      <input class="search-input" id="g-search" placeholder="Пошук теми (Present, Passive, Modals...)" value="${esc(state.search)}">
      <div class="topic-grid" id="g-grid">${renderCards(filterTopics(state.search.trim().toLowerCase()))}</div>`);
    const sEl = document.getElementById("g-search");
    const grid = document.getElementById("g-grid");
    bindCards(grid);
    sEl.oninput = () => {
      state.search = sEl.value;
      grid.innerHTML = renderCards(filterTopics(state.search.trim().toLowerCase()));
      bindCards(grid);
    };
    return;
  }

  const qs = bot.grammar_questions[topic.id] || [];

  const header = `
    <div class="card">
      <div class="subbar-top">
        <button class="btn sm secondary" id="g-back">← Усі теми</button>
        <div class="seg">
          <button class="${state.grammarMode === "theory" ? "active" : ""}" data-gm="theory">📖 Правило</button>
          <button class="${state.grammarMode === "review" ? "active" : ""}" data-gm="review">💡 Усі тести з поясненнями</button>
          <button class="${state.grammarMode === "quiz" ? "active" : ""}" data-gm="quiz">🎯 Пройти тест</button>
        </div>
      </div>
      <h1 style="margin-top:12px;">${esc(topic.title)}</h1>
    </div>`;

  let body = "";
  if (state.grammarMode === "theory") {
    body = `<div class="passage-box">${topic.description}</div>`;
  } else if (state.grammarMode === "review") {
    body = qs.map((q, i) => `
      <div class="task-card">
        <div class="task-num" style="margin-bottom:6px;">Питання ${i + 1} з ${qs.length}</div>
        <div class="task-prompt">${esc(q.question)}</div>
        <div class="opts-list">
          ${q.options.map((opt, idx) => `<div class="opt-item static ${opt === q.correct ? "correct" : ""}"><span class="opt-marker">${"ABCD"[idx]}</span><span>${esc(opt)}</span></div>`).join("")}
        </div>
        <div class="exp-box"><div class="exp-head"><span>💡 Пояснення</span></div><div class="exp-text">${esc(q.explanation)}</div></div>
      </div>`).join("");
  } else {
    if (!state.grammarQuiz) {
      const shuffledQs = shuffle(qs).map(q => ({ ...q, shuffledOpts: shuffle(q.options) }));
      state.grammarQuiz = { list: shuffledQs, idx: 0, score: 0, picked: null };
    }
    const gq = state.grammarQuiz;
    if (gq.idx >= gq.list.length) {
      const pct = Math.round((gq.score / gq.list.length) * 100);
      body = `<div class="result-banner"><div class="score-big">${gq.score} з ${gq.list.length} (${pct}%)</div>
        <div class="task-actions" style="margin-top:12px;"><button class="btn sm" id="g-retry">🔄 Ще раз</button><button class="btn sm secondary" id="g-rev">💡 Дивитись розбори</button></div></div>`;
    } else {
      const cur = gq.list[gq.idx];
      body = `
        <div class="task-card">
          <div class="task-header"><span class="task-num">Питання ${gq.idx + 1} з ${gq.list.length}</span><span class="badge">Рахунок: ${gq.score}</span></div>
          <div class="task-prompt">${esc(cur.question)}</div>
          <div class="opts-list">
            ${cur.shuffledOpts.map((opt, idx) => {
              let cls = "";
              if (gq.picked !== null) {
                if (opt === cur.correct) cls = "correct";
                else if (opt === gq.picked) cls = "wrong";
              }
              return `<button class="opt-item ${cls}" data-ga="${esc(opt)}" ${gq.picked !== null ? "disabled" : ""}>
                <span class="opt-marker">${"ABCD"[idx]}</span><span>${esc(opt)}</span></button>`;
            }).join("")}
          </div>
          ${gq.picked !== null ? `<div class="exp-box"><div class="exp-head"><span>💡 Пояснення</span></div><div class="exp-text">${esc(cur.explanation)}</div></div>
            <div class="task-actions"><button class="btn sm" id="g-next">➡️ Далі</button></div>` : ""}
        </div>`;
    }
  }

  renderShell(header + body);
  document.getElementById("g-back").onclick = () => { state.grammarTopicId = null; renderCurrent(); };
  document.querySelectorAll("[data-gm]").forEach(b => {
    b.onclick = () => { state.grammarMode = b.dataset.gm; if (state.grammarMode === "quiz") state.grammarQuiz = null; renderCurrent(); };
  });
  document.querySelectorAll("[data-ga]").forEach(b => {
    b.onclick = () => {
      const gq = state.grammarQuiz;
      if (gq.picked !== null) return;
      gq.picked = b.dataset.ga;
      if (gq.picked === gq.list[gq.idx].correct) gq.score++;
      renderCurrent();
    };
  });
  const gn = document.getElementById("g-next");
  if (gn) gn.onclick = () => { state.grammarQuiz.idx++; state.grammarQuiz.picked = null; renderCurrent(); };
  const gr = document.getElementById("g-retry");
  if (gr) gr.onclick = () => { state.grammarQuiz = null; renderCurrent(); };
  const grev = document.getElementById("g-rev");
  if (grev) grev.onclick = () => { state.grammarMode = "review"; renderCurrent(); };
}

/* ==================== VERBS & WORDS TABS ==================== */

function renderVerbsTab() {
  const bot = state.bot;
  const filterVerbs = q => bot.verbs.filter(v => !q || v.v1.includes(q) || v.v2.includes(q) || v.v3.includes(q) || v.translation.toLowerCase().includes(q));
  const renderRows = list => list.map(v => `
    <div class="card" style="margin-bottom:0;">
      <div class="vocab-en">${esc(v.v1)} — ${esc(v.v2)} — ${esc(v.v3)}</div>
      <div class="muted small" style="margin:3px 0;">${esc(v.translation)}</div>
      <div class="small" style="font-style:italic;">${esc(v.example)}</div>
    </div>`).join("");
  renderShell(`
    <div class="card">
      <h1>⚡️ Неправильні дієслова (${bot.verbs.length})</h1>
      <div class="muted">3 форми + переклад і приклад вживання.</div>
    </div>
    <input class="search-input" id="vb-search" placeholder="Пошук (go, went, бути...)" value="${esc(state.search)}">
    <div class="vocab-table" id="vb-grid">${renderRows(filterVerbs(state.search.trim().toLowerCase()))}</div>`);
  const sEl = document.getElementById("vb-search");
  const grid = document.getElementById("vb-grid");
  sEl.oninput = () => {
    state.search = sEl.value;
    grid.innerHTML = renderRows(filterVerbs(state.search.trim().toLowerCase()));
  };
}

function renderWordsTab() {
  const bot = state.bot;
  const levels = ["ALL", "A1", "A2", "B1", "B2"];
  const filterWords = () => {
    const q = state.search.trim().toLowerCase();
    return bot.words.filter(w =>
      (state.levelFilter === "ALL" || w.level === state.levelFilter) &&
      (!q || w.word.toLowerCase().includes(q) || w.translation.toLowerCase().includes(q))
    );
  };
  const renderRows = filtered => filtered.slice(0, 120).map(w => `
    <div class="card" style="margin-bottom:0;">
      <div class="variant-head"><strong class="vocab-en">${esc(w.word)}</strong><span class="badge">${esc(w.level)}</span></div>
      <div class="muted small">${esc(w.transcription)}</div>
      <div style="margin:4px 0;">${esc(w.translation)}</div>
      <div class="muted small" style="font-style:italic;">${esc(w.example)}</div>
    </div>`).join("");
  const initList = filterWords();
  renderShell(`
    <div class="card">
      <h1>🧠 Слова бота (${bot.words.length})</h1>
      <div class="block-filters">
        ${levels.map(lv => `<button class="chip-btn ${state.levelFilter === lv ? "on" : ""}" data-lv="${lv}">${lv === "ALL" ? "Усі рівні" : lv}</button>`).join("")}
      </div>
    </div>
    <input class="search-input" id="wd-search" placeholder="Пошук слова або перекладу..." value="${esc(state.search)}">
    <div class="vocab-table" id="wd-grid">${renderRows(initList)}</div>
    <div class="muted small" id="wd-more" style="margin-top:10px;">${initList.length > 120 ? `Показано перші 120 із ${initList.length}. Уточни пошук вище.` : ""}</div>`);
  const sEl = document.getElementById("wd-search");
  const grid = document.getElementById("wd-grid");
  const more = document.getElementById("wd-more");
  sEl.oninput = () => {
    state.search = sEl.value;
    const list = filterWords();
    grid.innerHTML = renderRows(list);
    more.textContent = list.length > 120 ? `Показано перші 120 із ${list.length}. Уточни пошук вище.` : "";
  };
  document.querySelectorAll("[data-lv]").forEach(b => {
    b.onclick = () => { state.levelFilter = b.dataset.lv; renderCurrent(); };
  });
}

/* ==================== MY DICTIONARY & SYNC TAB ==================== */

function makeShareSyncUrl() {
  const cfg = getSyncCfg();
  const payload = { t: cfg.token, g: cfg.gistId, u: cfg.user, uid: cfg.uid };
  const b64 = btoa(unescape(encodeURIComponent(JSON.stringify(payload))))
    .replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  return `${location.origin}${location.pathname}#sync=${b64}`;
}

function buildDictAddCommand(words) {
  return "/dict_add " + words.map(w => `${w.en} - ${w.ru}`).join("; ");
}

function startDictQuiz(words) {
  if (words.length < 4) return;
  state.dictQuiz = makeQuiz(words.map(w => [w.en, w.ru]));
}

function renderDictTab() {
  const cfg = getSyncCfg();
  const words = allDictWords();
  const pendingWords = words.filter(w => !w.synced);
  const connected = !!(cfg.token && effectiveSyncUser());

  if (state.dictQuiz) {
    const q = state.dictQuiz;
    renderShell(`
      <div class="card">
        <button class="btn sm secondary" id="dq-back">← До словничка</button>
        <h2 style="margin-top:10px;">🧠 Тренування свого словничка</h2>
        <div class="en" style="margin:10px 0;">${esc(q.prompt)}</div>
        <div class="opts-list">
          ${q.options.map((opt, idx) => {
            let cls = "";
            if (q.picked !== null) {
              if (idx === q.correctIdx) cls = "correct";
              else if (idx === q.picked) cls = "wrong";
            }
            return `<button class="opt-item ${cls}" data-dq="${idx}" ${q.picked !== null ? "disabled" : ""}>${esc(opt)}</button>`;
          }).join("")}
        </div>
        ${q.picked !== null ? `<div class="task-actions"><button class="btn sm" id="dq-next">➡️ Наступне слово</button></div>` : ""}
      </div>`);
    document.getElementById("dq-back").onclick = () => { state.dictQuiz = null; renderCurrent(); };
    document.querySelectorAll("[data-dq]").forEach(b => {
      b.onclick = () => { q.picked = Number(b.dataset.dq); renderCurrent(); };
    });
    const next = document.getElementById("dq-next");
    if (next) next.onclick = () => { startDictQuiz(words); renderCurrent(); };
    return;
  }

  const showSetup = !connected || state.showSyncSetup;
  const setupHtml = showSetup ? `
    <div style="margin-top:12px;padding-top:12px;border-top:1px solid var(--border);">
      <div class="small"><strong>Як увімкнути автоперенос у бот через GitHub Gist (1 раз на браузер):</strong></div>
      <div class="muted small" style="margin:4px 0 8px;">
        1) Натисни кнопку нижче та згенеруй токен (права лише на <code>gist</code>).<br>
        2) Вкажи свій Telegram <code>@username</code> або ID та встав токен — після цього слова самі переноситимуться в бот без кнопок «Відкрити бот».
      </div>
      <div class="task-actions" style="margin-top:6px;">
        <a class="btn sm secondary" href="https://github.com/settings/tokens/new?description=EnglishBot+Dict+Sync&scopes=gist" target="_blank" rel="noopener">
          🔑 Створити Git-токен (тільки gist)
        </a>
      </div>
      <div style="margin-top:8px;">
        <label class="small muted">Твій Telegram @username або ID:</label>
        <input class="field" id="sync-user" placeholder="наприклад: my_name або 123456789" value="${esc(cfg.user || cfg.uid || "")}">
      </div>
      <div style="margin-top:8px;">
        <label class="small muted">GitHub Token (scope: gist):</label>
        <input class="field" id="sync-token" type="password" placeholder="ghp_..." value="${esc(cfg.token || "")}">
      </div>
      <div class="task-actions">
        <button class="btn sm" id="sync-save">✅ Зберегти й синхронізувати</button>
        ${connected ? `<button class="btn sm secondary" id="sync-disconnect">Відключити</button>` : ""}
      </div>
    </div>` : "";

  const syncCard = `
    <div class="card sync-banner ${connected ? "ok" : ""}">
      <div class="subbar-top">
        <div>
          <strong>${connected ? "🟢 Гіт-синхронізація увімкнена" : "🟡 Словничок зберігається тут на сайті"}</strong>
          <div class="muted small">
            ${connected
              ? `Акаунт: <b>${esc(cfg.user || cfg.uid)}</b> · слова автоматично переносяться в бота`
              : "Натискай будь-які слова у текстах — вони одразу падають сюди, без переходу в Telegram."}
          </div>
        </div>
        ${connected ? `<span class="badge ok">GitHub Gist</span>` : `<span class="badge warn">Локально</span>`}
      </div>
      ${state.syncMsg ? `<div class="small" style="margin-top:8px;">${esc(state.syncMsg)}</div>` : ""}
      <div class="task-actions">
        ${connected ? `
          <button class="btn sm" id="sync-now" ${state.syncBusy ? "disabled" : ""}>🔄 Синхронізувати зараз</button>
          <button class="btn sm secondary" id="sync-share">🔗 Посилання для телефону</button>
          <button class="btn sm ghost" id="sync-toggle">${state.showSyncSetup ? "Сховати налаштування" : "⚙️ Налаштування"}</button>
        ` : ""}
        ${pendingWords.length ? `<button class="btn sm secondary" id="dict-copy-cmd">📋 Скопіювати ${pendingWords.length} сл. для /dict_add</button>` : ""}
      </div>
      ${setupHtml}
    </div>`;

  const filterList = q => allDictWords().filter(w => !q || w.en.toLowerCase().includes(q) || w.ru.toLowerCase().includes(q));
  const renderRows = list => {
    if (!list.length) {
      return `<div class="card muted">Словничок поки порожній. Відкрий будь-який варіант НМТ і натисни на незнайоме англійське слово в тексті → «➕ У словничок».</div>`;
    }
    return `<div style="display:flex;flex-direction:column;gap:8px;">
      ${list.map(w => `
        <div class="dict-row">
          <div class="dict-meta">
            <div><strong class="vocab-en">${esc(w.en)}</strong> ${w.synced ? '<span class="badge osvita">у боті</span>' : '<span class="badge warn">очікує</span>'}</div>
            <div class="vocab-ua">${esc(w.ru)}</div>
          </div>
          <div class="dict-actions">
            <button class="btn sm secondary" data-del-word="${esc(w.en)}" title="Видалити слово">🗑</button>
          </div>
        </div>`).join("")}
    </div>`;
  };

  renderShell(`
    <div class="card">
      <div class="subbar-top">
        <div>
          <h1>📒 Мій словничок (${words.length})</h1>
          <div class="muted small">${pendingWords.length ? `Нових для переносу в бот: ${pendingWords.length}` : "Усі слова синхронізовано"}</div>
        </div>
        ${words.length >= 4 ? `<button class="btn sm" id="dq-start">🧠 Тренувати слова</button>` : ""}
      </div>
    </div>
    ${syncCard}
    <input class="search-input" id="dict-search" placeholder="Пошук у моєму словничку..." value="${esc(state.search)}">
    <div id="dict-list">${renderRows(filterList(state.search.trim().toLowerCase()))}</div>`);

  const bindDel = root => root.querySelectorAll("[data-del-word]").forEach(b => {
    b.onclick = () => { removeWordFromDict(b.dataset.delWord); renderCurrent(); };
  });
  const listEl = document.getElementById("dict-list");
  bindDel(listEl);

  const sEl = document.getElementById("dict-search");
  sEl.oninput = () => {
    state.search = sEl.value;
    listEl.innerHTML = renderRows(filterList(state.search.trim().toLowerCase()));
    bindDel(listEl);
  };

  const dqStart = document.getElementById("dq-start");
  if (dqStart) dqStart.onclick = () => { startDictQuiz(words); renderCurrent(); };

  const copyBtn = document.getElementById("dict-copy-cmd");
  if (copyBtn) copyBtn.onclick = async () => {
    const cmd = buildDictAddCommand(pendingWords);
    try {
      await navigator.clipboard.writeText(cmd);
      state.syncMsg = `📋 Скопійовано команду для бота (${pendingWords.length} сл.) — встав у чат з ботом 1 повідомленням!`;
    } catch {
      state.syncMsg = cmd;
    }
    renderCurrent();
  };

  const syncNow = document.getElementById("sync-now");
  if (syncNow) syncNow.onclick = () => syncDictWithGit(false);

  const syncToggle = document.getElementById("sync-toggle");
  if (syncToggle) syncToggle.onclick = () => { state.showSyncSetup = !state.showSyncSetup; renderCurrent(); };

  const syncShare = document.getElementById("sync-share");
  if (syncShare) syncShare.onclick = async () => {
    const url = makeShareSyncUrl();
    try {
      await navigator.clipboard.writeText(url);
      state.syncMsg = "🔗 Посилання скопійовано! Відкрий його 1 раз на телефоні або в іншому браузері — синхронізація увімкнеться автоматично.";
    } catch {
      state.syncMsg = url;
    }
    renderCurrent();
  };

  const syncSave = document.getElementById("sync-save");
  if (syncSave) syncSave.onclick = async () => {
    const uVal = (document.getElementById("sync-user").value || "").trim().replace(/^@/, "");
    const tVal = (document.getElementById("sync-token").value || "").trim();
    if (!uVal || !tVal) {
      state.syncMsg = "⚠️ Вкажи свій Telegram @username (або ID) і GitHub Gist токен.";
      renderCurrent();
      return;
    }
    const nextCfg = {
      user: uVal,
      uid: /^\d+$/.test(uVal) ? uVal : "",
      token: tVal,
      gistId: "",
    };
    saveSyncCfg(nextCfg);
    state.showSyncSetup = false;
    await syncDictWithGit(false);
  };

  const syncDisc = document.getElementById("sync-disconnect");
  if (syncDisc) syncDisc.onclick = () => {
    saveSyncCfg({ user: cfg.user, uid: cfg.uid, token: "", gistId: "" });
    state.showSyncSetup = false;
    state.syncMsg = "Синхронізацію вимкнено (локальні слова збережено).";
    renderCurrent();
  };
}

/* ==================== ROUTER ==================== */

const ENG_TABS = ["nmt", "dict", "vocab", "grammar", "verbs", "words"];

// Адреса екрана: #/ — вибір предмета, #/math — його варіанти, #/grammar/articles — вкладка й тема, #/v/math/3/test
function screenHash() {
  if (state.view) return `#/v/${state.view.source}/${state.view.v}/${state.view.mode}`;
  if (!state.subject) return "#/";
  if (isOtherSubject(state.subject)) return `#/${state.subject}`;
  const topic = { vocab: state.vocabTopicId, grammar: state.grammarTopicId }[state.tab];
  return `#/${state.tab}${topic ? `/${topic}` : ""}`;
}

function openFromHash() {
  const m = location.hash.match(/^#\/v\/(osvita|bot|math|ukr|lit)\/(\d+)(?:\/(study|test))?/);
  if (m) return openVariant(m[1], Number(m[2]), m[3]);
  const [, key, topic] = location.hash.split("/");
  state.view = state.vocabQuiz = state.grammarQuiz = state.dictQuiz = null;
  state.grammarMode = "theory";
  state.subject = isOtherSubject(key) ? key : ENG_TABS.includes(key) ? "eng" : null;
  if (state.subject === "eng") state.tab = key;
  if (key === "vocab") state.vocabTopicId = topic;
  if (key === "grammar") state.grammarTopicId = topic;
  renderCurrent();
}

window.addEventListener("popstate", () => {
  if (location.hash.startsWith("#sync=")) return location.reload(); // посилання синхронізації читаємо під час старту
  hideSheet();
  state.search = "";
  openFromHash();
});

// Який файл потрібен екрану, щоб його намалювати
function screenData() {
  if (state.view) return isOtherSubject(state.view.source) ? "subjects" : "nmt";
  if (!state.subject) return null;
  if (isOtherSubject(state.subject)) return "subjects";
  return { nmt: "nmt", vocab: "nmt", grammar: "bot", verbs: "bot", words: "bot" }[state.tab];
}

let renderSeq = 0;
async function renderCurrent() {
  const seq = ++renderSeq;
  if (state.view?.mode !== "test" || state.view.finished) stopTimer();
  const hash = screenHash();
  if (!history.state) history.replaceState(1, "", hash); // перший екран: «Назад» з нього веде з сайту
  else if (hash !== location.hash) {
    history.pushState(1, "", hash);
    hideSheet();
    window.scrollTo(0, 0);
  }
  const file = screenData();
  if (file && !state[file]) {
    renderShell('<div class="card muted">Завантаження…</div>');
    const failed = await load(file).then(() => false, () => true);
    if (seq !== renderSeq) return; // вже відкрили інший екран
    if (failed) {
      renderShell(`<div class="card">⚠️ Не вдалося завантажити дані. Перевір інтернет.
        <div class="task-actions"><button class="btn sm" id="load-retry">🔄 Спробувати ще раз</button></div></div>`);
      document.getElementById("load-retry").onclick = renderCurrent;
      return;
    }
  }
  if (state.view) {
    const variant = findVariant(state.view.source, state.view.v);
    if (!variant) { state.view = null; history.replaceState(null, ""); return renderCurrent(); }
    if (state.view.mode === "test") renderTestView(variant);
    else renderStudyView(variant);
    return;
  }
  if (!state.subject) return renderSubjectPicker();
  if (isOtherSubject(state.subject)) return renderSubjectHub();
  if (state.tab === "nmt") return renderNmtHub();
  if (state.tab === "dict") return renderDictTab();
  if (state.tab === "vocab") return renderVocabTab();
  if (state.tab === "grammar") return renderGrammarTab();
  if (state.tab === "verbs") return renderVerbsTab();
  if (state.tab === "words") return renderWordsTab();
}

function startFullApp() {
  if (location.hash.startsWith("#/")) return openFromHash();
  const vParam = Number(params.get("v"));
  if (vParam >= 1 && vParam <= 10) { openVariant("osvita", vParam, "study"); return; }
  if (startParam.startsWith("nmt_v")) {
    const num = Number(startParam.slice(5));
    if (num >= 1 && num <= 10) { openVariant("osvita", num, "study"); return; }
  }
  if (ENG_TABS.includes(startParam)) {
    state.subject = "eng";
    state.tab = startParam;
  }
  renderCurrent();
}

(async () => {
  initTheme();
  bootstrapSyncIdentity();
  if (getSyncCfg().token && effectiveSyncUser()) syncDictWithGit(true);
  const dictionary = load("data").catch(() => {});
  if (startParam.startsWith("w_")) return renderLegacyWord(startParam.slice(2));
  if (startParam.startsWith("t_")) { await dictionary; return renderLegacyReader(startParam.slice(2)); }
  startFullApp();
})();
