const BOT = "learnen_for_family_bot";
const CACHE_BUST = "20261212";
const tg = window.Telegram && window.Telegram.WebApp;
if (tg) {
  tg.ready();
  tg.expand();
}

const params = new URLSearchParams(location.search);
const startParam = (tg && tg.initDataUnsafe && tg.initDataUnsafe.start_param) || params.get("startapp") || "";

const state = {
  tab: "nmt",
  data: { words: {}, texts: {} },
  nmt: null,
  bot: null,
  translateCache: {},
  wordTap: true,
  activeWordEl: null,
  // NMT variant view
  view: null, // { source: 'osvita'|'bot', v: number, mode: 'study'|'test', blockFilter: 0, showAnswers: true, curIdx: 0, answers: {}, revealed: {}, expOpen: {}, finished: false, secsLeft: 3600, timerPaused: false, timerHidden: false }
  timerHandle: null,
  // Vocab / Bot subviews
  vocabTopicId: null,
  vocabQuiz: null,
  grammarTopicId: null,
  grammarMode: "theory", // 'theory'|'quiz'|'review'
  grammarQuiz: null,
  verbMode: "list",
  verbQuiz: null,
  wordMode: "list",
  wordQuiz: null,
  search: "",
  levelFilter: "ALL",
};

const appEl = document.getElementById("app");
const sheetEl = document.getElementById("sheet");

const esc = s => String(s ?? "").replace(/[&<>"]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));

function getSavedProgress() {
  try { return JSON.parse(localStorage.getItem("nmt_progress_v1") || "{}"); } catch { return {}; }
}
function saveProgress(key, obj) {
  try {
    const all = getSavedProgress();
    all[key] = obj;
    localStorage.setItem("nmt_progress_v1", JSON.stringify(all));
  } catch {}
}

function initTheme() {
  if (tg && tg.colorScheme) {
    document.documentElement.dataset.theme = tg.colorScheme;
    return;
  }
  const saved = localStorage.getItem("bot_theme");
  if (saved) document.documentElement.dataset.theme = saved;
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

async function ensureNmt() {
  if (!state.nmt) state.nmt = await fetchJson("nmt_data.json");
  return state.nmt;
}
async function ensureBot() {
  if (!state.bot) state.bot = await fetchJson("bot_data.json");
  return state.bot;
}

/* ==================== WORD TRANSLATION SHEET ==================== */

async function translateWord(key) {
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

function addDictLink(key) {
  const url = `https://t.me/${BOT}?start=a_${key}`;
  if (tg) { tg.openTelegramLink(url); tg.close(); } else window.open(url, "_blank");
}

function hideSheet() {
  sheetEl.style.display = "none";
  if (state.activeWordEl) state.activeWordEl.classList.remove("on");
  state.activeWordEl = null;
}

async function showWordCard(key, target, closable) {
  target.innerHTML = `<div class="en">${esc(key)}</div><div class="ru muted">перевожу…</div>`;
  const [en, ru] = await translateWord(key);
  target.innerHTML = `
    <div class="en">${esc(en)}</div>
    <div class="ru">${ru ? esc(ru) : '<span class="muted">переклад зараз недоступний</span>'}</div>
    <div class="task-actions">
      ${ru && /^[a-z]{1,40}$/.test(key) ? '<button class="btn sm" id="w-add">➕ У словничок бота</button>' : ""}
      <button class="btn sm secondary" id="w-close">${closable ? "Сховати" : "Закрити"}</button>
    </div>`;
  const addBtn = target.querySelector("#w-add");
  if (addBtn) addBtn.onclick = () => addDictLink(key);
  target.querySelector("#w-close").onclick = () => (closable ? hideSheet() : (tg ? tg.close() : null));
}

function linkEnglishWords(root) {
  if (!state.wordTap || !root) return;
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
  const tabs = [
    ["nmt", "🇺🇦 НМТ 2027"],
    ["vocab", "📚 Лексика НМТ"],
    ["grammar", "🧩 Граматика"],
    ["verbs", "⚡️ Дієслова"],
    ["words", "🧠 Слова"],
  ];
  appEl.className = "wrap";
  appEl.innerHTML = `
    <header class="topbar">
      <div class="topbar-row">
        <div class="brand" id="go-brand">🇬🇧 English Bot <span class="badge bot">Web</span></div>
        <div class="topbar-actions">
          <button class="chip-btn ${state.wordTap ? "on" : ""}" id="toggle-word-tap" title="Переклад англійських слів по натисканню">
            🔤 Переклад: ${state.wordTap ? "ВКЛ" : "ВИКЛ"}
          </button>
          <button class="chip-btn" id="toggle-theme" title="Змінити тему">🌓</button>
        </div>
      </div>
      <nav class="nav-tabs">
        ${tabs.map(([id, label]) => `<button class="tab-btn ${state.tab === id ? "active" : ""}" data-tab="${id}">${label}</button>`).join("")}
      </nav>
    </header>
    <main id="main-view">${contentHtml}</main>
  `;

  appEl.querySelector("#go-brand").onclick = () => {
    stopTimer();
    state.view = null;
    state.tab = "nmt";
    renderCurrent();
  };
  appEl.querySelector("#toggle-word-tap").onclick = () => {
    state.wordTap = !state.wordTap;
    if (!state.wordTap) hideSheet();
    renderCurrent();
  };
  appEl.querySelector("#toggle-theme").onclick = toggleTheme;
  appEl.querySelectorAll("[data-tab]").forEach(btn => {
    btn.onclick = () => {
      stopTimer();
      hideSheet();
      state.view = null;
      state.tab = btn.dataset.tab;
      state.search = "";
      renderCurrent();
    };
  });
}

/* ==================== NMT HUB & VARIANT VIEW ==================== */

function variantProgressText(source, v) {
  const prog = getSavedProgress()[`${source}_${v}`];
  if (!prog) return "";
  if (prog.nmtScore) return `<span class="badge ok">Кращий: ${prog.score}/32 · ${prog.nmtScore} б.</span>`;
  return `<span class="badge ok">${prog.score}/32</span>`;
}

function renderVariantCard(vObj, source) {
  const badge = vObj.is_new ? '<span class="badge new">нове</span>' : "";
  const prog = variantProgressText(source, vObj.v);
  const srcNote = source === "osvita" ? "32 завдання · з поясненнями" : "32 завдання · авторський тест бота";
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
        <button class="btn sm secondary" data-open-var="${source}:${vObj.v}:test">📝 Пройти тест</button>
      </div>
    </div>`;
}

async function renderNmtHub() {
  renderShell('<div class="card muted">Завантаження тестів НМТ…</div>');
  const nmt = await ensureNmt();
  const html = `
    <div class="card">
      <div class="variant-head">
        <div>
          <h1>🇺🇦 Підготовка до НМТ 2027 з англійської</h1>
          <div class="muted">Усі 10 тренувальних варіантів + 2 авторські тести бота з готовими відповідями та детальними поясненнями до кожного завдання.</div>
        </div>
      </div>
      <div class="task-actions">
        <button class="btn sm secondary" id="toggle-nmt-info">📋 Що буде на НМТ і поради</button>
      </div>
      <div id="nmt-info-box" class="exp-box hidden">${nmt.info_html}</div>
    </div>

    <h2>Тренувальні мультитести НМТ (10 варіантів)</h2>
    <div class="variant-grid">
      ${nmt.osvita.map(v => renderVariantCard(v, "osvita")).join("")}
    </div>

    <h2 style="margin-top:20px;">Авторські тести бота (2 варіанти)</h2>
    <div class="variant-grid">
      ${nmt.bot.map(v => renderVariantCard(v, "bot")).join("")}
    </div>
  `;
  renderShell(html);
  const main = document.getElementById("main-view");
  main.querySelector("#toggle-nmt-info").onclick = () => {
    main.querySelector("#nmt-info-box").classList.toggle("hidden");
  };
  main.querySelectorAll("[data-open-var]").forEach(btn => {
    btn.onclick = () => {
      const [source, v, mode] = btn.dataset.openVar.split(":");
      openVariant(source, Number(v), mode);
    };
  });
}

function findVariant(source, v) {
  const list = source === "bot" ? state.nmt.bot : state.nmt.osvita;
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

function openVariant(source, v, mode = "study") {
  stopTimer();
  hideSheet();
  state.tab = "nmt";
  state.view = {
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
    timerPaused: false,
    timerHidden: false,
  };
  location.hash = `#/v/${source}/${v}/${mode}`;
  if (mode === "test") startVariantTimer();
  renderCurrent();
}

function startVariantTimer() {
  stopTimer();
  state.timerHandle = setInterval(() => {
    const v = state.view;
    if (!v || v.mode !== "test" || v.finished || v.timerPaused) return;
    v.secsLeft = Math.max(0, v.secsLeft - 1);
    const tEl = document.getElementById("test-timer");
    if (tEl) tEl.textContent = formatTime(v.secsLeft);
    if (v.secsLeft === 0) finishTest();
  }, 1000);
}

function formatTime(secs) {
  const m = Math.floor(secs / 60);
  const s = secs % 60;
  return `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
}

function scoreVariant(variant, answers) {
  const flat = flattenItems(variant);
  let score = 0;
  for (const { item } of flat) {
    if ((answers[item.n] || "").toUpperCase() === item.ans.toUpperCase()) score++;
  }
  const nmtScore = score >= 5 ? Number(state.nmt.scale[String(score)] || 0) : 0;
  return { score, total: flat.length, pct: Math.round((score / flat.length) * 100), nmtScore };
}

function finishTest() {
  const v = state.view;
  if (!v || v.finished) return;
  v.finished = true;
  stopTimer();
  const variant = findVariant(v.source, v.v);
  const res = scoreVariant(variant, v.answers);
  const prev = getSavedProgress()[`${v.source}_${v.v}`];
  if (!prev || res.score >= prev.score) {
    saveProgress(`${v.source}_${v.v}`, res);
  }
  renderCurrent();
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
        <button class="chip-btn ${v.blockFilter === 0 ? "on" : ""}" data-bfilter="0">Усі (1–32)</button>
        ${variant.blocks.map(b => `<button class="chip-btn ${v.blockFilter === b.no ? "on" : ""}" data-bfilter="${b.no}">${esc(b.range)}</button>`).join("")}
      </div>
      <div class="q-nav">
        ${flat.map(({ item }) => {
          const userAns = v.answers[item.n];
          let cls = "";
          if (userAns) cls = userAns === item.ans ? "right" : "wrong";
          return `<button class="q-pill ${cls}" data-jump="${item.n}">${item.n}</button>`;
        }).join("")}
      </div>
    </div>`;

  const body = blocks.map(b => {
    const showSharedOpts = b.no === 1 || b.no === 3 || (b.no === 4 && b.items[0]?.opts?.some(o => o.t));
    const sharedOpts = showSharedOpts ? b.items[0].opts : [];
    const legendHtml = sharedOpts.length && sharedOpts.some(o => o.t) ? `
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
          const rightOpt = it.opts.find(o => o.l === it.ans);
          const ansText = rightOpt && rightOpt.t ? `${it.ans} — ${rightOpt.t}` : it.ans;
          const isMatch = b.no === 1 || b.no === 3 || (b.no === 4 && v.source === "osvita");
          let optsHtml = "";
          if (isMatch) {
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
                ${v.showAnswers ? `<span class="badge ok">Відповідь: ${esc(it.ans)}</span>` : ""}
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

  main.querySelector("#toggle-all-ans").onclick = () => {
    v.showAnswers = !v.showAnswers;
    renderCurrent();
  };
  main.querySelectorAll("[data-bfilter]").forEach(btn => {
    btn.onclick = () => {
      v.blockFilter = Number(btn.dataset.bfilter);
      renderCurrent();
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
      if (el) el.scrollIntoView({ behavior: "smooth", block: "start" });
    };
  });
}

function renderTestView(variant) {
  const v = state.view;
  const flat = flattenItems(variant);
  const { block, item } = flat[v.curIdx];
  const userAns = v.answers[item.n] || "";
  const isRevealed = !!v.revealed[item.n] || v.finished;
  const showExp = !!v.expOpen[item.n] || v.finished;
  const answeredCount = Object.keys(v.answers).length;

  let resultBanner = "";
  if (v.finished) {
    const res = scoreVariant(variant, v.answers);
    const scaleLine = res.nmtScore
      ? `📈 Бал НМТ (шкала 100–200): <strong>${res.nmtScore} з 200</strong>`
      : `⚠️ Поріг НМТ — 5 правильних відповідей (його не подолано).`;
    resultBanner = `
      <div class="result-banner">
        <div class="score-big">${res.score} з ${res.total} (${res.pct}%)</div>
        <div style="margin:6px 0 10px;">${scaleLine}</div>
        <div class="task-actions">
          <button class="btn sm" id="review-all-btn">📖 Переглянути всі 32 розбори</button>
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
              cls = ua === entry.item.ans ? "right" : (ua ? "wrong" : "");
            } else if (ua) {
              cls = "answered";
            }
          }
          return `<button class="q-pill ${cls}" data-goto="${idx}">${n}</button>`;
        }).join("")}
      </div>
    </div>`;

  const hasSharedOpts = item.opts.some(o => o.t);
  const showLegend = (block.no === 1 || block.no === 3 || block.no === 4) && hasSharedOpts;

  const optsHtml = showLegend ? `
    <div class="shared-opts word-zone">
      ${item.opts.map(o => `<div class="shared-opt-row"><span class="opt-marker">${esc(o.l)}</span><span>${esc(o.t)}</span></div>`).join("")}
    </div>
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

  const rightOpt = item.opts.find(o => o.l === item.ans);
  const ansLabel = rightOpt && rightOpt.t ? `${item.ans} — ${rightOpt.t}` : item.ans;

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

  main.querySelectorAll("[data-goto]").forEach(btn => {
    btn.onclick = () => { v.curIdx = Number(btn.dataset.goto); renderCurrent(); };
  });
  main.querySelectorAll("[data-pick]").forEach(btn => {
    btn.onclick = () => {
      if (isRevealed) return;
      v.answers[item.n] = btn.dataset.pick;
      renderCurrent();
    };
  });
  const checkBtn = main.querySelector("#check-q");
  if (checkBtn) checkBtn.onclick = () => { v.revealed[item.n] = true; renderCurrent(); };
  const expBtn = main.querySelector("#exp-q");
  if (expBtn) expBtn.onclick = () => { v.expOpen[item.n] = true; renderCurrent(); };
  const prevBtn = main.querySelector("#prev-q");
  if (prevBtn) prevBtn.onclick = () => { v.curIdx = Math.max(0, v.curIdx - 1); renderCurrent(); };
  const nextBtn = main.querySelector("#next-q");
  if (nextBtn) nextBtn.onclick = () => { v.curIdx = Math.min(flat.length - 1, v.curIdx + 1); renderCurrent(); };
  const finBtn = main.querySelector("#finish-q");
  if (finBtn) finBtn.onclick = finishTest;
  const togTimer = main.querySelector("#toggle-timer");
  if (togTimer) togTimer.onclick = () => { v.timerHidden = !v.timerHidden; renderCurrent(); };
  const revAll = main.querySelector("#review-all-btn");
  if (revAll) revAll.onclick = () => { v.mode = "study"; v.showAnswers = true; renderCurrent(); };
  const restBtn = main.querySelector("#restart-test-btn");
  if (restBtn) restBtn.onclick = () => openVariant(v.source, v.v, "test");
}

function bindCommonVariantEvents(main, variant) {
  main.querySelector("#back-hub").onclick = () => {
    stopTimer();
    state.view = null;
    location.hash = "#/nmt";
    renderCurrent();
  };
  main.querySelectorAll("[data-switch-mode]").forEach(btn => {
    btn.onclick = () => {
      const mode = btn.dataset.switchMode;
      if (state.view.mode === mode) return;
      state.view.mode = mode;
      location.hash = `#/v/${state.view.source}/${state.view.v}/${mode}`;
      if (mode === "test" && !state.view.finished) startVariantTimer();
      else stopTimer();
      renderCurrent();
    };
  });
}

/* ==================== NMT VOCABULARY TAB ==================== */

async function renderVocabTab() {
  renderShell('<div class="card muted">Завантаження лексики…</div>');
  const nmt = await ensureNmt();
  if (!state.vocabTopicId) {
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

  const topic = nmt.vocab.find(t => t.id === state.vocabTopicId);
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

function startVocabQuiz(topic) {
  const idxs = topic.words.map((_, i) => i).sort(() => Math.random() - 0.5).slice(0, 4);
  const target = idxs[0];
  const shuffled = [...idxs].sort(() => Math.random() - 0.5);
  const reverse = Math.random() < 0.5;
  state.vocabQuiz = {
    prompt: topic.words[target][reverse ? 1 : 0],
    options: shuffled.map(i => topic.words[i][reverse ? 0 : 1]),
    correctIdx: shuffled.indexOf(target),
    picked: null,
  };
}

/* ==================== GRAMMAR TAB ==================== */

async function renderGrammarTab() {
  renderShell('<div class="card muted">Завантаження граматики…</div>');
  const bot = await ensureBot();
  if (!state.grammarTopicId) {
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

  const topic = bot.grammar_topics.find(t => t.id === state.grammarTopicId);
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
      const shuffledQs = [...qs].sort(() => Math.random() - 0.5).map(q => ({
        ...q,
        shuffledOpts: [...q.options].sort(() => Math.random() - 0.5),
      }));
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

async function renderVerbsTab() {
  renderShell('<div class="card muted">Завантаження дієслів…</div>');
  const bot = await ensureBot();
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

async function renderWordsTab() {
  renderShell('<div class="card muted">Завантаження словника…</div>');
  const bot = await ensureBot();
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

/* ==================== ROUTER ==================== */

async function renderCurrent() {
  if (state.view) {
    await ensureNmt();
    const variant = findVariant(state.view.source, state.view.v);
    if (!variant) { state.view = null; return renderNmtHub(); }
    if (state.view.mode === "test") renderTestView(variant);
    else renderStudyView(variant);
    return;
  }
  if (state.tab === "nmt") return renderNmtHub();
  if (state.tab === "vocab") return renderVocabTab();
  if (state.tab === "grammar") return renderGrammarTab();
  if (state.tab === "verbs") return renderVerbsTab();
  if (state.tab === "words") return renderWordsTab();
}

async function startFullApp() {
  await ensureNmt();
  // Check startapp / hash deep-links
  const hashMatch = location.hash.match(/^#\/v\/(osvita|bot)\/(\d+)(?:\/(study|test))?/);
  if (hashMatch) {
    openVariant(hashMatch[1], Number(hashMatch[2]), hashMatch[3] || "study");
    return;
  }
  const vParam = Number(params.get("v"));
  if (vParam >= 1 && vParam <= 10) { openVariant("osvita", vParam, "study"); return; }
  if (startParam.startsWith("nmt_v")) {
    const num = Number(startParam.slice(5));
    if (num >= 1 && num <= 10) { openVariant("osvita", num, "study"); return; }
  }
  if (startParam === "grammar" || startParam === "vocab" || startParam === "verbs" || startParam === "words") {
    state.tab = startParam;
  }
  renderCurrent();
}

(async () => {
  initTheme();
  try { state.data = await fetchJson("data.json"); } catch {}
  if (startParam.startsWith("w_")) return renderLegacyWord(startParam.slice(2));
  if (startParam.startsWith("t_")) return renderLegacyReader(startParam.slice(2));
  await startFullApp();
})();
