/* ChengGrind · 本地离线刷题 App
 * 答题逻辑：单选/判断点选即判；多选/简答手动提交；本题重练/整库重练当场生效。
 */
const APP_VER = '2.2.9';
const LS_KEY = 'chenggrind_state_v1';
const LEGACY_KEYS = ['shiroha_new_state_v1'];
const LS_BANKS = 'chenggrind_banks_v1';
const LEGACY_BANKS = ['shiroha_banks_backup_v1'];
const FAV_SCOPE = '__fav__';
const WRONG_SCOPE = '__wrong__'; // 错题复习也是独立的一套作答记录，不动主题库
const LS_PREV = 'chenggrind_state_prev_v1';
const LEGACY_PREV = ['shiroha_state_prev_v1']; // 作答记录被清空前的一份快照 // 收藏夹是独立的一套作答状态

/** 存储抽象：优先走原生文件（WebView localStorage 在部分机型不可靠） */
const Store = {
  native: false,
  init() { this.native = !!(window.NativeStore && window.NativeStore.load); },
  get(k) {
    try { if (this.native) { const v = window.NativeStore.load(k); if (v) return v; } } catch (e) {}
    try { return localStorage.getItem(k) || ''; } catch (e) { return ''; }
  },
  set(k, v) {
    try { if (this.native && window.NativeStore.save(k, v)) return true; } catch (e) {}
    try { localStorage.setItem(k, v); return true; } catch (e) { return false; }
  },
  del(k) {
    try { if (this.native) window.NativeStore.save(k, ''); } catch (e) {}
    try { localStorage.removeItem(k); } catch (e) {}
  }
};

let state = {
  banks: [],            // [{id,name,questions:[{id,number,type,question,options:[{key,text}],answer:[],analysis}]}]
  activeBankId: '',
  answers: {},          // {bankId: {qid: {sel:[], correct:bool, ts}}}
  progress: {},         // {bankId: index}
  favorites: {},        // {qid:true}
  today: {date:'', count:0},
  settings: {autoNext: true, swipe: true, qSize: 'standard', optSize: 'standard', compact: false, examCount: '20', examOrder: 'shuffle', vibrate: true, vibrateLevel: 'mid', sound: true, combo: true, confidence: true, hesitation: true, wrongOut: 2, negHl: true, ai: {base:'', key:'', model:''}, theme: 'dark', qColor: 'default', optColor: 'default'},
  stats: {},
  chats: [],
  activeChatId: ''
};

let session = null;     // {bankId, ids:[qid...], index:0, mode:'ordered'|'random'}
let ui = {showAnalysis:false, sheetOpen:false, aiDraft:null, aiLoading:false};

/* ---------- 工具 ---------- */
const $ = s => document.querySelector(s);
const $$ = s => Array.from(document.querySelectorAll(s));
const uid = () => 'q_' + Math.random().toString(36).slice(2, 10);
const todayStr = () => new Date().toISOString().slice(0, 10);
const TYPE_NAME = {SINGLE:'单选题', MULTIPLE:'多选题', JUDGE:'判断题', SHORT:'简答题', BLANK:'填空题', CLOZE:'完形填空'};

function bank() { return state.banks.find(b => b.id === state.activeBankId) || state.banks[0]; }
function answersOf(bid) { state.answers[bid] = state.answers[bid] || {}; return state.answers[bid]; }
/** 当前会话写入哪套作答记录：收藏夹单独一套，默认未作答 */
function scopeOf(session) { return (session && session.scope) ? session.scope : (session ? session.bankId : state.activeBankId); }
function wrongList(bid) {
  const b = state.banks.find(x => x.id === bid); const a = state.answers[bid] || {};
  return (b ? b.questions : []).filter(q => a[q.id] && !a[q.id].correct).map(q => q.id);
}
function counts(bid) {
  const a = state.answers[bid] || {}; let right = 0, wrong = 0;
  for (const k in a) { if (a[k].correct) right++; else wrong++; }
  return {right, wrong, done: right + wrong};
}

function answerCount(ans) {
  try {
    return Object.keys(ans || {}).reduce((n, k) => n + Object.keys(ans[k] || {}).length, 0);
  } catch (e) { return 0; }
}

function save() {
  // 只存轻量状态：题库单独存，避免每次作答都重写 1MB+ 的题库导致超配额
  try {
    const light = {
      activeBankId: state.activeBankId,
      answers: state.answers,
      progress: state.progress,
      favorites: state.favorites,
      today: state.today,
      settings: state.settings,
      stats: state.stats,
      recent: (state.recent || []).slice(-60),
      activeChatId: state.activeChatId || '',
      chats: (state.chats || []).map(c => ({id:c.id, title:c.title, ts:c.ts, msgs:(c.msgs||[]).slice(-40)})).slice(0, 20)
    };
    // 记录变少（清空/整库重练）之前留一份快照，方便误操作后恢复
    try {
      const prevRaw = Store.get(LS_KEY);
      if (prevRaw) {
        const prev = JSON.parse(prevRaw);
        if (answerCount(prev.answers) > answerCount(light.answers)) Store.set(LS_PREV, prevRaw);
      }
    } catch (e) {}
    if (!Store.set(LS_KEY, JSON.stringify(light))) throw new Error('write failed');
  } catch (e) {
    console.log('save state failed', e);
    toast('存储已满，作答可能没保存');
  }
}

function saveBanks() {
  try {
    if (!Store.set(LS_BANKS, JSON.stringify(state.banks))) throw new Error('write failed');
  } catch (e) {
    console.log('save banks failed', e);
    toast('题库太大存不下，请删除多余题库');
  }
}

function bankQuestionTotal() {
  return (state.banks || []).reduce((n, b) => n + ((b.questions || []).length), 0);
}

/** 题库丢失时自愈：先用备份，再用内置种子 */
function ensureBanks() {
  if (bankQuestionTotal() > 0) return false;
  let restored = null;
  try {
    const raw = Store.get(LS_BANKS);
    if (raw) {
      const arr = JSON.parse(raw);
      if (Array.isArray(arr) && arr.length) restored = arr;
    }
  } catch (e) {}
  if (!restored && window.__SEED_BANKS) {
    restored = (window.__SEED_BANKS.banks || window.__SEED_BANKS);
  }
  if (restored && restored.length) {
    state.banks = restored.map(normalizeBank);
    state.activeBankId = state.banks[0].id;
    save();
    return true;
  }
  return false;
}
function migrateLegacyKeys() {
  try {
    if (!Store.get(LS_KEY)) {
      for (const k of LEGACY_KEYS) {
        const v = Store.get(k);
        if (v) { Store.set(LS_KEY, v); break; }
      }
    }
    if (!Store.get(LS_BANKS)) {
      for (const k of LEGACY_BANKS) {
        const v = Store.get(k);
        if (v) { Store.set(LS_BANKS, v); break; }
      }
    }
    if (!Store.get(LS_PREV)) {
      for (const k of LEGACY_PREV) {
        const v = Store.get(k);
        if (v) { Store.set(LS_PREV, v); break; }
      }
    }
  } catch (e) {}
}

function load() {
  migrateLegacyKeys();
  // 迁移旧版：旧版把 banks 整包写在 LS_KEY 里
  try {
    const rawOld = Store.get(LS_KEY);
    if (rawOld) {
      const obj = JSON.parse(rawOld);
      if (obj && obj.banks) {
        if (!Store.get(LS_BANKS)) {
          try { Store.set(LS_BANKS, JSON.stringify(obj.banks)); } catch (e) {}
        }
        delete obj.banks;
        try { Store.set(LS_KEY, JSON.stringify(obj)); } catch (e) {}
      }
      state = Object.assign(state, obj);
    }
  } catch (e) { console.log('load state failed', e); }

  try {
    const rawBanks = Store.get(LS_BANKS);
    if (rawBanks) {
      const arr = JSON.parse(rawBanks);
      if (Array.isArray(arr) && arr.length) state.banks = arr.map(normalizeBank);
    }
  } catch (e) { console.log('load banks failed', e); }
}

/* ---------- 初始化 ---------- */
async function boot() {
  Store.init();
  load();
  // 题库迁移到原生存储（旧版只存在 localStorage 里）
  if (Store.native && state.banks.length && !window.NativeStore.load(LS_BANKS)) saveBanks();
  if (!state.banks.length) {
    try {
      const data = window.__SEED_BANKS || {banks: []};
      state.banks = (data.banks || data).map(normalizeBank);
      state.activeBankId = state.banks[0] ? state.banks[0].id : '';
      saveBanks(); save();
    } catch (e) { console.log('seed failed', e); }
  }
  ensureBanks();
  if (!state.banks.length) state.banks.push(normalizeBank({id:'bank_empty', name:'空题库', questions:[]}));
  if (!state.activeBankId) state.activeBankId = state.banks[0].id;
  if (state.today.date !== todayStr()) { state.today = {date: todayStr(), count: 0}; }
  if (!state.settings) state.settings = {};
  if (!state.stats) state.stats = {};
  if (state.settings.autoNext === undefined) state.settings.autoNext = true;
  if (state.settings.swipe === undefined) state.settings.swipe = true;
  if (!state.settings.qSize) state.settings.qSize = 'standard';
  if (!state.settings.optSize) state.settings.optSize = 'standard';
  if (state.settings.compact === undefined) state.settings.compact = false;
  if (!state.settings.examCount) state.settings.examCount = '20';
  if (!state.settings.examOrder) state.settings.examOrder = 'shuffle';
  if (state.settings.vibrate === undefined) state.settings.vibrate = true;
  if (!state.settings.vibrateLevel) state.settings.vibrateLevel = state.settings.vibrate === false ? 'off' : 'mid';
  if (state.settings.sound === undefined) state.settings.sound = true;
  if (state.settings.combo === undefined) state.settings.combo = true;
  if (state.settings.confidence === undefined) state.settings.confidence = true;
  if (state.settings.hesitation === undefined) state.settings.hesitation = true;
  if (state.settings.wrongOut === undefined) state.settings.wrongOut = 2;
  if (state.settings.negHl === undefined) state.settings.negHl = true;
  if (!state.settings.ai) state.settings.ai = {base:'', key:'', model:''};
  if (!Array.isArray(state.recent)) state.recent = [];
  if (!Array.isArray(state.chats)) state.chats = [];
  backfillDue();
  if (!state.settings.theme) state.settings.theme = 'dark';
  if (!state.settings.qColor) state.settings.qColor = 'default';
  if (!state.settings.optColor) state.settings.optColor = 'default';
  bindUI();
  applyTheme();
  applyInsets();
  applyAppearance();
  bindSwipe();
  renderAll();
  go('home');
  maybeNight();
}

function normalizeBank(b) {
  return {
    id: b.id || ('bank_' + Date.now()),
    name: b.name || '未命名题库',
    questions: (b.questions || []).map(q => normalizeQ(q))
  };
}
function normalizeQ(q) {
  let opts = q.options || [];
  if (Array.isArray(opts) && opts.length && typeof opts[0] === 'string') {
    opts = opts.map((t, i) => ({key: String.fromCharCode(65 + i), text: t}));
  }
  const type = (q.type || guessType(q)).toUpperCase();
  if (type === 'JUDGE' && (!opts || !opts.length)) {
    opts = [{key: 'A', text: '正确'}, {key: 'B', text: '错误'}];
  }
  return {
    id: q.id || uid(),
    number: String(q.number || ''),
    type: type,
    question: q.question || q.title || '',
    options: opts,
    answer: Array.isArray(q.answer) ? q.answer.map(String) : (q.answer ? [String(q.answer)] : []),
    analysis: q.analysis || ''
  };
}
function answerKeys(q) {
  return (q.answer || []).map(a => {
    const s = String(a).trim();
    const byKey = q.options.find(o => String(o.key).toUpperCase() === s.toUpperCase());
    if (byKey) return byKey.key;
    const byText = q.options.find(o => String(o.text).trim() === s);
    if (byText) return byText.key;
    return s;
  });
}

function guessType(q) {
  if (q.answer && q.answer.length > 1) return 'MULTIPLE';
  const o = q.options || [];
  if (o.length === 2) return 'JUDGE';
  return 'SINGLE';
}

/* ---------- 导航 ---------- */
function go(tab) {
  $$('.screen').forEach(s => s.classList.remove('on'));
  const map = {home:'#screen-home', setup:'#screen-setup', practice:'#screen-practice', import:'#screen-import', me:'#screen-me', guide:'#screen-guide', stats:'#screen-stats', chat:'#screen-chat'};
  $(map[tab]).classList.add('on');
  $$('.tab').forEach(t => t.classList.toggle('on', t.dataset.tab === tab || (tab === 'practice' && t.dataset.tab === 'setup')));
  window.scrollTo(0, 0);
  if (tab === 'home') renderHome();
  if (tab === 'setup') renderSetup();
  if (tab === 'stats') renderStats();
  if (tab === 'chat') renderChat();
}

/* ---------- 首页 ---------- */
const Q_SIZE = {small: '18px', standard: '22px', large: '26px', xlarge: '30px'};
const OPT_SIZE = {small: '15px', standard: '18px', large: '21px'};

const THEME_BARS = {
  dark:   {bar: '#0E1526', nav: '#0B1220'},
  white:  {bar: '#F4F6FB', nav: '#FFFFFF'},
  green:  {bar: '#08150F', nav: '#071310'},
  blue:   {bar: '#0A1222', nav: '#080F1D'},
  red:    {bar: '#150A0C', nav: '#120A0B'},
  purple: {bar: '#0F0A1A', nav: '#0C0817'}
};

function applyTheme() {
  const th = (state.settings && state.settings.theme) || 'dark';
  if (th === 'dark') document.body.removeAttribute('data-theme');
  else document.body.setAttribute('data-theme', th);
  const NAMES = {dark:'深色', white:'白色', green:'绿色', blue:'蓝色', red:'红色', purple:'紫色'};
  const cur = $('#theme-cur'); if (cur) cur.textContent = NAMES[th] || '深色';
  const bars = THEME_BARS[th] || THEME_BARS.dark;
  try { if (window.NativeUI && window.NativeUI.setBars) window.NativeUI.setBars(bars.bar, bars.nav); } catch (e) {}
  $$('#theme-row .swatch').forEach(el => el.classList.toggle('on', el.dataset.theme === th));
}

let __vhBase = window.innerHeight;
function syncKbd() {
  const h = window.innerHeight;
  if (h > __vhBase) __vhBase = h;
  const kb = Math.max(Number(window.__KB || 0), Math.max(0, __vhBase - h));
  const on = kb > 120;
  document.documentElement.style.setProperty('--kb', (on ? kb : 0) + 'px');
  document.body.classList.toggle('kbd', on);
}
window.addEventListener('resize', syncKbd);
window.addEventListener('orientationchange', () => { __vhBase = window.innerHeight; syncKbd(); });

function applyInsets() {
  const _tb = document.querySelector('.tabbar');
  if (_tb) document.documentElement.style.setProperty('--tabh', _tb.offsetHeight + 'px');
  try {
    if (window.__SAFE_TOP) document.documentElement.style.setProperty('--safe-top', window.__SAFE_TOP);
    if (window.__SAFE_BOTTOM) document.documentElement.style.setProperty('--safe-bottom', window.__SAFE_BOTTOM);
  } catch (e) {}
}

const COLOR_VAR = {white:'--c-white', green:'--c-green', blue:'--c-blue', red:'--c-red', purple:'--c-purple'};
const COLOR_NAME = {default:'默认', white:'白', green:'绿', blue:'蓝', red:'红', purple:'紫'};

function applyAppearance() {
  const st = state.settings || {};
  const qc = COLOR_VAR[st.qColor];
  const oc = COLOR_VAR[st.optColor];
  if (qc) document.documentElement.style.setProperty('--q-color', `var(${qc})`);
  else document.documentElement.style.removeProperty('--q-color');
  if (oc) document.documentElement.style.setProperty('--opt-color', `var(${oc})`);
  else document.documentElement.style.removeProperty('--opt-color');
  document.documentElement.style.setProperty('--q-size', Q_SIZE[st.qSize] || Q_SIZE.standard);
  document.documentElement.style.setProperty('--opt-size', OPT_SIZE[st.optSize] || OPT_SIZE.standard);
  document.body.classList.toggle('compact', !!st.compact);
}

function renderAppearance() {
  const st = state.settings || {};
  $$('#q-color-row .swatch').forEach(el => el.classList.toggle('on', (st.qColor || 'default') === el.dataset.qcolor));
  $$('#opt-color-row .swatch').forEach(el => el.classList.toggle('on', (st.optColor || 'default') === el.dataset.optcolor));
  const qcc = $('#q-color-cur'); if (qcc) qcc.textContent = COLOR_NAME[st.qColor || 'default'];
  const occ = $('#opt-color-cur'); if (occ) occ.textContent = COLOR_NAME[st.optColor || 'default'];
  $$('#q-size-row .chip').forEach(el => el.classList.toggle('on', (st.qSize || 'standard') === el.dataset.qsize));
  $$('#opt-size-row .chip').forEach(el => el.classList.toggle('on', (st.optSize || 'standard') === el.dataset.optsize));
  $$('#opt-compact-row .chip').forEach(el => el.classList.toggle('on', String(st.compact ? 1 : 0) === el.dataset.compact));
}

function renderStore() {
  const el = $('#me-store');
  if (!el) return;
  const ansTotal = Object.keys(state.answers || {}).reduce((n, k) => n + Object.keys(state.answers[k] || {}).length, 0);
  el.textContent = `数据存在${Store.native ? '本机文件' : '本地存储'} · ${ansTotal} 条作答记录 · ${state.banks.length} 个题库`;
  const v = $('#me-ver'); if (v) v.textContent = 'v' + APP_VER;
}

function renderHome() {
  renderStore();
  renderAppearance();
  const b = bank(); if (!b) return;
  const {wrong, done} = counts(b.id);
  const now = new Date();
  const greetEl = $('#home-greet'), dateEl = $('#home-date');
  if (greetEl) {
    const h = now.getHours();
    greetEl.textContent = h < 5 ? '还没睡' : h < 11 ? '早上好' : h < 14 ? '中午好' : h < 18 ? '下午好' : h < 23 ? '晚上好' : '这么晚了';
  }
  if (dateEl) {
    const wd = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'][now.getDay()];
    dateEl.textContent = `${now.getMonth() + 1}月${now.getDate()}日 · ${wd}`;
  }
  renderHeatStrip(b);
  $('#home-bank').textContent = `${b.name} · ${b.questions.length} 题`;
  $('#home-today').textContent = `${state.today.count || 0} 题`;
  const dueN = dueList(b.id).length;
  $('#home-wrong').textContent = `${dueN} 题`;
  $('#tile-wrong').textContent = wrong;
  $('#tile-fav').textContent = Object.keys(state.favorites).length;
  $('#tile-banks').textContent = state.banks.length;
  $('#tile-done').textContent = done;
  $('#home-sub').textContent = done ? `已答 ${done} 题 · 正确 ${counts(b.id).right} 题` : '继续练习、考试或查看学习记录';


  // 今日目标环
  const goal = state.settings.dailyGoal || 50;
  const todayDone = state.today.count || 0;
  const pct = Math.max(0, Math.min(1, todayDone / goal));
  const ring = $('#hero-ring-fill');
  if (ring) ring.style.strokeDashoffset = String(169.6 * (1 - pct));
  const wrap = document.querySelector('.hero-ring-wrap');
  if (wrap) wrap.classList.toggle('done', pct >= 1);
  const hp = $('#hero-pct'); if (hp) hp.textContent = Math.round(pct * 100) + '%';
  const hd = $('#hero-done'); if (hd) hd.textContent = todayDone;
  const hg = $('#hero-goal'); if (hg) hg.textContent = '/' + goal;
}

/* ---------- 练习设置 ---------- */
let setup = {mode:'ordered', start:'resume', count:'all', types:{}};
/** 题库整体完成度：以作答记录为准 */
function bankPct(b) {
  const total = (b && b.questions || []).length;
  if (!total) return {done: 0, total: 0, pct: 0};
  const c = counts(b.id);
  return {done: c.done, total, pct: Math.round(c.done / total * 100)};
}

/** 累计做过：以 stats 为准，整库重练不会清零 */
function bankAllTimePct(b) {
  const total = (b && b.questions || []).length;
  const st = (state.stats && state.stats[b.id]) || {};
  let done = 0;
  (b.questions || []).forEach(q => { const s = st[q.id]; if (s && s.n > 0) done++; });
  return {done, total, pct: total ? Math.round(done / total * 100) : 0};
}

/** 当前题型勾选下可用的题数 */
function selectedCount() {
  const b = bank(); if (!b) return 0;
  return b.questions.filter(q => setup.types[q.type]).length;
}

function renderSetup() {
  const b = bank(); if (!b) return;
  $('#setup-bank').textContent = b.name;
  const pg = bankPct(b);
  $('#setup-bank-sub').textContent = `${pg.total} 题 · 本轮已做 ${pg.done} 题 · ${pg.pct}%`;
  const pgFill = $('#setup-progress-fill');
  if (pgFill) pgFill.style.width = pg.pct + '%';
  const all = bankAllTimePct(b);
  const sub2 = $('#setup-bank-sub2');
  if (sub2) sub2.textContent = `累计做过 ${all.done} 题 · ${all.pct}% · 重练不清零`;
  const pgFill2 = $('#setup-progress2-fill');
  if (pgFill2) pgFill2.style.width = all.pct + '%';
  const types = {};
  b.questions.forEach(q => types[q.type] = (types[q.type] || 0) + 1);
  if (!Object.keys(setup.types).length) Object.keys(types).forEach(t => setup.types[t] = true);
  $('#type-grid').innerHTML = Object.keys(types).map(t =>
    `<button class="chip ${setup.types[t] ? 'on' : ''}" data-type="${t}">${TYPE_NAME[t] || t} ${types[t]}</button>`).join('');
  $$('#type-grid .chip').forEach(el => el.onclick = () => {
    setup.types[el.dataset.type] = !setup.types[el.dataset.type];
    renderSetup();
  });
  $$('[data-start]').forEach(el => el.classList.toggle('on', el.dataset.start === setup.start));
  $$('[data-mode]').forEach(el => el.classList.toggle('on', el.dataset.mode === setup.mode));
  $$('#count-row .chip').forEach(el => el.classList.toggle('on', el.dataset.count === setup.count));
  $$('#exam-count-row .chip').forEach(el => el.classList.toggle('on', (state.settings.examCount || '20') === el.dataset.examcount));
  $$('#exam-order-row .chip').forEach(el => el.classList.toggle('on', (state.settings.examOrder || 'shuffle') === el.dataset.examorder));
  // 题型 / 题量 → 文字状态 + 开始按钮文案
  const tHint = $('#type-hint');
  if (tHint) {
    const chosen = Object.keys(types).filter(t => setup.types[t]).length;
    tHint.textContent = chosen === Object.keys(types).length ? `全部 ${b.questions.length} 题` : `已选 ${chosen} 类`;
  }
  const cHint = $('#count-hint');
  if (cHint) cHint.textContent = setup.count === 'all' ? `全部 ${b.questions.length} 题` : `${setup.count} 题`;
  const cta = $('#start-practice');
  if (cta) {
    const cnt = setup.count === 'all' ? `全部 ${selectedCount()} 题` : `${Math.min(+setup.count, selectedCount())} 题`;
    cta.textContent = `开始练习 · ${cnt}`;
  }
  const startIdx = setup.start === 'zero' ? 0 : (state.progress[b.id] || 0);
  $('#range-hint').textContent = `本次范围：第 ${startIdx + 1} - ${b.questions.length} 题`;
}

/* ---------- 开始练习 ---------- */
function startPractice(mode) {
  const b = bank(); if (!b) return;
  let qs = b.questions.filter(q => setup.types[q.type] !== false);
  if (!qs.length) { toast('没有选中的题型'); return; }

  let list = qs.slice();
  if (mode === 'random') list = shuffle(list);

  // 顺序模式：从“上次做到的位置”对应的题开始，题干编号仍用题库里的原始题号
  let startPos = 0;
  if (mode !== 'random') {
    const base = setup.start === 'zero' ? 0 : (state.progress[b.id] || 0);
    startPos = list.findIndex(q => {
      const orig = b.questions.indexOf(q);
      return orig >= base;
    });
    if (startPos < 0) startPos = 0;
  }

  if (setup.count !== 'all') {
    const n = parseInt(setup.count, 10);
    list = list.slice(startPos, startPos + n);
    startPos = 0;
  }

  if (!list.length) { toast('这里没有可练的题'); return; }
  session = {bankId: b.id, ids: list.map(q => q.id), index: startPos, mode: mode || 'ordered'};
  go('practice');
  renderPractice();
  scrollToCard();
}

function startExam() {
  const b = bank(); if (!b) return;
  let qs = b.questions.filter(q => setup.types[q.type] !== false);
  if (!qs.length) { toast('没有选中的题型'); return; }
  qs = qs.slice();
  if ((state.settings.examOrder || 'shuffle') === 'shuffle') shuffle(qs);
  const cnt = state.settings.examCount || '20';
  if (cnt !== 'all') qs = qs.slice(0, parseInt(cnt, 10));
  if (!qs.length) { toast('题库为空'); return; }
  session = {
    bankId: b.id, ids: qs.map(q => q.id), index: 0, mode: 'exam',
    picks: {}, examSubmitted: false, startTs: Date.now()
  };
  go('practice'); renderPractice(); scrollToCard();
}

function submitExam() {
  if (!session || session.mode !== 'exam' || session.examSubmitted) return;
  const b = state.banks.find(x => x.id === session.bankId);
  const a = answersOf(session.bankId);
  let right = 0, wrong = 0, blank = 0;
  session.ids.forEach(id => {
    const q = b.questions.find(x => x.id === id);
    if (!q) return;
    const sel = session.picks[id] || [];
    if (!sel.length) { blank++; return; }
    const A = answerKeys(q).sort().join('|');
    const S = sel.slice().sort().join('|');
    const ok = A === S;
    ok ? right++ : wrong++;
    a[id] = {sel: sel, text: '', correct: ok, ts: Date.now()};
    recordStat(session.bankId, id, ok);
  });
  state.today.count = (state.today.count || 0) + (right + wrong);
  session.examSubmitted = true;
  save();
  const total = session.ids.length;
  const score = Math.round(right / Math.max(total, 1) * 100);
  $('#exam-score').textContent = score + ' 分';
  $('#exam-summary').textContent = `共 ${total} 题 · 答对 ${right} · 答错 ${wrong} · 未答 ${blank}`;
  $('#exam-sheet').classList.remove('hidden');
  renderPractice();
  renderHome();
}

function shuffle(a) { for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a; }

/* ---------- 答题页 ---------- */
function curQ() {
  if (!session) return null;
  const b = state.banks.find(x => x.id === session.bankId);
  const id = session.ids[session.index];
  return b.questions.find(q => q.id === id) || null;
}
/** 题目进度条：数字写在填充条上 */
function setQProgress(cur, total) {
  const fill = $('#q-progress-fill');
  const text = $('#q-progress-text');
  if (text) text.textContent = `${cur} / ${total}`;
  if (fill) {
    const pct = total > 0 ? Math.max(0, Math.min(100, (cur / total) * 100)) : 0;
    fill.style.width = pct + '%';
  }
}

/* ---------- 否定词高亮 ---------- */
const NEG_RE = /(不正确|不属于|不允许|不包括|不一定|不是|不会|不能|不得|不应|不准|不可|不必|没有|无需|无须|除了|除外|禁止|错误|不|非(?!常)|未)/g;
function escHtml(s) {
  return String(s).replace(/[&<>"]/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c]));
}
function renderQText(q) {
  const el = $('#q-text');
  const prefix = q.number ? `${q.number}. ` : '';
  if (state.settings.negHl === false) { el.textContent = prefix + q.question; return; }
  el.innerHTML = escHtml(prefix) + escHtml(q.question).replace(NEG_RE, '<em class="neg-hl">$1</em>');
}

function renderPractice() {
  let q = curQ();
  if (!q && session) {
    // 会话里的题 id 失效：按题库重建会话
    const b = state.banks.find(x => x.id === session.bankId);
    if (b && b.questions.length) {
      session = {bankId: b.id, ids: b.questions.map(x => x.id), index: 0, mode: 'ordered'};
      q = curQ();
    }
  }
  if (!q) { toast('题目数据异常，请到「我的」→ 题库管理里切换题库'); return; }
  const b = state.banks.find(x => x.id === session.bankId);
  const isExam = session.mode === 'exam';
  const ans = isExam
    ? (session.examSubmitted ? answersOf(scopeOf(session))[q.id] : null)
    : answersOf(scopeOf(session))[q.id];
  const submitted = !!ans;
  const total = session.ids.length;

  if (session.scope) {
    setQProgress(session.index + 1, session.ids.length);
  } else {
    const origPos = b.questions.findIndex(x => x.id === q.id) + 1;
    setQProgress(origPos, b.questions.length);
  }
  state.lastPos = {bankId: session.bankId, qid: q.id};
  state.settings.lastMode = session.mode || 'ordered';
  save();
  const {right, done} = counts(scopeOf(session));
  $('#practice-rate').textContent = (session && session.mode === 'exam') ? '考试中' : (done ? Math.round(right / done * 100) + '%' : '0%');
  $('#q-type').textContent = TYPE_NAME[q.type] || q.type;
  const stAll = (state.stats[session.bankId] || {})[q.id];
  $('#q-stat').textContent = stAll && stAll.n
    ? `历史正确率 ${Math.round(stAll.ok / stAll.n * 100)}% · 做过 ${stAll.n} 次`
    : '历史：没做过';
  const wrongTimes = stAll ? (stAll.n - stAll.ok) : 0;
  const warn = $('#q-warn');
  if (warn) {
    const isWarn = wrongTimes >= 2 || (stAll && stAll.n >= 2 && stAll.ok / stAll.n <= 0.5);
    warn.classList.toggle('hidden', !isWarn);
    if (isWarn) warn.textContent = `易错 ×${wrongTimes}`;
  }
  renderQText(q);
  if (session.qStartQid !== q.id || !session.qStart) {
    session.qStartQid = q.id; session.qStart = Date.now(); session.confSel = null;
  }
  const confRow = $('#conf-row');
  if (confRow) {
    const showConf = !!state.settings.confidence && !submitted && !isExam;
    confRow.classList.toggle('hidden', !showConf);
    if (showConf) {
      $$('#conf-row .chip').forEach(el => el.classList.toggle('on', session.confSel === el.dataset.conf));
    }
  }
  const causeRow = $('#cause-row');
  if (causeRow) {
    const showCause = submitted && ans && !ans.correct && !isExam;
    causeRow.classList.toggle('hidden', !showCause);
    if (showCause) {
      const cs = (stAll && stAll.cause) || {};
      const last = stAll && stAll.lastCause;
      $$('#cause-row .cause-chip').forEach(el => el.classList.toggle('on', last === el.dataset.cause));
    }
  }
  $('#btn-fav').classList.toggle('on', !!state.favorites[q.id]);
  $('#btn-fav').textContent = state.favorites[q.id] ? '★' : '☆';

  // 选项
  const sel = ans ? ans.sel : (isExam ? (session.picks[q.id] || []) : []);
  const wrap = $('#q-options'); wrap.innerHTML = '';
  if (q.type === 'SHORT') {
    const ta = document.createElement('textarea');
    ta.id = 'short-input'; ta.placeholder = '输入你的作答…';
    ta.value = ans ? (ans.text || '') : '';
    ta.disabled = submitted;
    wrap.appendChild(ta);
  } else {
    q.options.forEach(o => {
      const el = document.createElement('button');
      el.className = 'opt';
      const isSel = sel.indexOf(o.key) >= 0;
      if (isSel) el.classList.add('sel');
      if (submitted) {
        if (answerKeys(q).indexOf(o.key) >= 0) el.classList.add('right');
        else if (isSel) el.classList.add('wrong');
      }
      el.innerHTML = `<span class="k">${o.key}.</span><span>${o.text}</span>`;
      el.onclick = () => onOption(q, o.key, submitted);
      wrap.appendChild(el);
    });
  }

  // 按钮状态
  const examBtn = $('#btn-exam-submit');
  if (isExam) {
    $('#btn-submit').style.display = 'none';
    $('#btn-analysis').style.display = 'none';
    examBtn.style.display = session.examSubmitted ? 'none' : '';
    $('#btn-redo-one').parentElement.style.display = session.examSubmitted ? '' : 'none';

  } else {
    examBtn.style.display = 'none';
    $('#btn-submit').style.display = submitted ? 'none' : '';
    $('#btn-analysis').style.display = submitted || ui.showAnalysis ? 'none' : '';
    $('#btn-redo-one').parentElement.style.display = '';
  }
  const rb = $('#result-box');
  if (submitted) {
    rb.classList.remove('hidden');
    const v = $('#verdict');
    const lucky = ans.correct && stAll && stAll.lastConf === 'unsure';
    let vtxt = ans.correct ? (lucky ? '回答正确 · 侥幸' : '回答正确') : '回答错误';
    const outN = Number(state.settings.wrongOut || 0);
    if (ans.correct && outN > 0 && stAll && stAll.streakOk > 0 && stAll.streakOk < outN) {
      vtxt += ` · 连对 ${stAll.streakOk}/${outN}`;
    }
    v.textContent = vtxt;
    v.className = 'verdict' + (ans.correct ? '' : ' bad');
    $('#answer-line').textContent = '正确答案：' + (q.answer.join('、') || '（无）');
    $('#analysis').textContent = q.analysis || '暂无解析';
    const hasAn = !!(q.analysis && String(q.analysis).trim());
    const anaBtn = $('#btn-ai-ana');
    if (anaBtn && !ui.aiLoading) { anaBtn.textContent = hasAn ? '✦ AI 重写解析' : '✦ AI 生成解析'; anaBtn.disabled = false; }
    const draftBox = $('#ai-ana-draft'), btnRow = $('#ai-ana-row');
    if (draftBox && btnRow) {
      const d = ui.aiDraft;
      if (d && d.qid === q.id) {
        draftBox.classList.remove('hidden');
        btnRow.classList.add('hidden');
        const dt = $('#ai-draft-text'); if (dt) dt.textContent = d.text;
      } else {
        draftBox.classList.add('hidden');
        btnRow.classList.remove('hidden');
      }
    }
  } else {
    rb.classList.add('hidden');
  }
}

function onOption(q, key, submitted) {
  // 考试模式：只记录选择，不判分；可反复更改
  if (session && session.mode === 'exam') {
    if (session.examSubmitted) return;
    if (q.type === 'MULTIPLE') {
      const cur = session.picks[q.id] ? session.picks[q.id].slice() : [];
      const i = cur.indexOf(key);
      if (i >= 0) cur.splice(i, 1); else cur.push(key);
      session.picks[q.id] = cur;
    } else {
      session.picks[q.id] = [key];
    }
    renderPractice();
    return;
  }
  if (submitted) return;
  const bid = session.bankId;
  const a = answersOf(scopeOf(session) || bid);
  if (q.type === 'MULTIPLE') {
    const cur = (a[q.id] && a[q.id].draft) ? a[q.id].draft.slice() : (window._draft && window._draft[q.id] ? window._draft[q.id].slice() : []);
    const i = cur.indexOf(key);
    if (i >= 0) cur.splice(i, 1); else cur.push(key);
    window._draft = window._draft || {}; window._draft[q.id] = cur;
    // 预览选中态
    $$('#q-options .opt').forEach((el, idx) => {
      const k = q.options[idx].key;
      el.classList.toggle('sel', cur.indexOf(k) >= 0);
    });
    return;
  }
  // 单选 / 判断：点选即判
  judge(q, [key]);
}

function submitCurrent() {
  const q = curQ(); if (!q) return;
  if (q.type === 'MULTIPLE') {
    const cur = (window._draft && window._draft[q.id]) || [];
    if (!cur.length) { toast('先选择答案'); return; }
    judge(q, cur);
  } else if (q.type === 'SHORT') {
    const ta = $('#short-input');
    judge(q, [], ta ? ta.value : '');
  }
}

function buzz(kind) {
  const lvl = vibLevel();
  if (lvl === 'off') return;
  try {
    if (!navigator.vibrate) return;
    const ms = lvl === 'strong' ? 34 : lvl === 'weak' ? 8 : 18;
    if (kind === 'ok') navigator.vibrate(ms);
    else navigator.vibrate(lvl === 'strong' ? [0, ms, 55, ms] : [0, ms, 45, ms]);
  } catch (e) {}
}

/** 震动档位：off / weak / mid / strong（兼容老的 settings.vibrate 布尔值） */
function vibLevel() {
  const s = state.settings || {};
  if (s.vibrateLevel) return s.vibrateLevel;
  return s.vibrate === false ? 'off' : 'mid';
}

function recordStat(bid, qid, ok) {
  state.stats[bid] = state.stats[bid] || {};
  const st = state.stats[bid][qid] || {n: 0, ok: 0};
  st.n += 1;
  if (ok) st.ok += 1;
  st.ts = Date.now();
  state.stats[bid][qid] = st;
}

function judge(q, sel, text) {
  const bid = session.bankId;
  const a = answersOf(scopeOf(session) || bid);
  let correct;
  if (q.type === 'SHORT') {
    correct = true; // 简答自评：先记做对，可后续手动改
  } else {
    const A = answerKeys(q).sort().join('|');
    const S = sel.slice().sort().join('|');
    correct = A === S;
  }
  a[q.id] = {sel: sel, text: text || '', correct: correct, ts: Date.now()};
  const spent = session.qStart ? Math.min(600000, Date.now() - session.qStart) : 0;
  recordStat(bid, q.id, correct);
  const st = state.stats[bid][q.id];
  if (spent) { st.ms = (st.ms || 0) + spent; st.tn = (st.tn || 0) + 1; }
  srsUpdate(st, correct);
  // 错题连对移出：在任意作用域连对 N 次，就删掉主题库里那条例「答错」记录，题目退出错题本
  const outN = Number(state.settings.wrongOut || 0);
  st.streakOk = correct ? (st.streakOk || 0) + 1 : 0;
  if (correct && outN > 0 && st.streakOk >= outN) {
    const mainA = state.answers[bid] || {};
    if (mainA[q.id] && !mainA[q.id].correct) {
      delete mainA[q.id];
      st.streakOk = 0;
      st.clearedAt = Date.now();
      toast(`已移出错题本 · 连对 ${outN} 次`);
    }
  }
  const conf = session.confSel || '';
  if (correct && conf === 'unsure') {
    st.iv = 1; st.due = dayStr(1); st.lucky = (st.lucky || 0) + 1;
  } else if (correct && conf === 'sure') {
    st.iv = Math.min(60, Math.max(2, Math.round((st.iv || 1) * 3.5)));
    st.due = dayStr(st.iv);
  }
  if (conf) st.lastConf = conf;
  session.confSel = null;
  if (spent) {
    state.recent = state.recent || [];
    state.recent.push({ms: spent, ok: correct});
    if (state.recent.length > 60) state.recent.splice(0, state.recent.length - 60);
  }
  session.combo = correct ? (session.combo || 0) + 1 : 0;
  session.qStart = Date.now(); session.qStartQid = q.id;
  buzz(correct ? 'ok' : 'bad');
  sfx(correct ? 'ok' : 'bad');
  if (correct && state.settings.combo !== false && [3, 5, 10, 15, 20, 30].indexOf(session.combo) >= 0) {
    toast(`连对 ${session.combo} 题`);
    const fill = $('#q-progress-fill');
    if (fill) { fill.classList.remove('combo'); void fill.offsetWidth; fill.classList.add('combo'); }
  }
  state.today.count = (state.today.count || 0) + 1;
  if (session.mode === 'ordered' && !session.scope) {
    const b = state.banks.find(x => x.id === bid);
    const orig = b.questions.findIndex(x => x.id === q.id);
    if (orig >= 0) state.progress[bid] = Math.max(state.progress[bid] || 0, orig + 1);
  }
  save(); renderPractice();

  // 答对自动下一题
  if (correct && state.settings && state.settings.autoNext) {
    const nextIdx = session.index + 1;
    if (nextIdx < session.ids.length) {
      setTimeout(() => {
        if (session && session.index === nextIdx - 1) slideTo(1, nextIdx);
      }, 80);
    }
  }
}

/* ---------- 上一题 / 下一题 ---------- */
/** 立刻把题目卡片定位到距顶部 40px 处（切题时在卡片透明阶段调用，避免可见跳动） */
function scrollCardInstant() {
  const card = $('#q-card');
  if (!card) return;
  const top = card.getBoundingClientRect().top + window.pageYOffset - 40;
  window.scrollTo(0, Math.max(0, top));
}

/** 进页面时用：等一帧让布局稳定再定位（只滚一次，避免二次跳动） */
function scrollToCard() {
  setTimeout(scrollCardInstant, 40);
}

function move(delta) {
  if (!session) return;
  const n = session.index + delta;
  if (n < 0) { toast('已经是第一题'); return; }
  if (n >= session.ids.length) { toast('已经是最后一题'); return; }
  slideTo(delta, n);
}

/** 切题过场：旧题滑出 → 换内容 → 新题从反方向滑入 */
let slideToken = 0;

function resetCardStyle(card) {
  card.style.transition = '';
  card.style.transform = '';
  card.style.opacity = '';
}

function slideTo(delta, targetIndex) {
  const card = $('#q-card');
  const my = ++slideToken;
  if (!card) {
    session.index = targetIndex; ui.showAnalysis = false; renderPractice(); return;
  }
  resetCardStyle(card);
  void card.offsetWidth;
  const outX = delta > 0 ? -70 : 70;
  const inX = delta > 0 ? 70 : -70;
  card.style.transition = 'transform .10s ease, opacity .10s ease';
  card.style.transform = 'translateX(' + outX + 'px)';
  card.style.opacity = '0';
  setTimeout(function () {
    if (my !== slideToken) return;   // 被后续滑动打断，交给新一轮处理
    session.index = targetIndex;
    ui.showAnalysis = false;
    renderPractice();
    // 切题时保持当前滚动位置不做纵向重定位，避免页面上下跳和底部栏闪
    card.style.transition = 'none';
    card.style.transform = 'translateX(' + inX + 'px)';
    card.style.opacity = '0';
    void card.offsetWidth; // 强制重排，确保动画起点生效
    card.style.transition = 'transform .14s cubic-bezier(.22,.61,.36,1), opacity .14s ease';
    card.style.transform = 'translateX(0)';
    card.style.opacity = '1';
    setTimeout(function () {
      if (my !== slideToken) return;
      resetCardStyle(card);
    }, 170);
  }, 100);
}

/* ---------- 本题重练：当场清掉这题的状态 ---------- */
function redoCurrent() {
  const q = curQ(); if (!q) return;
  const bid = session.bankId;
  delete answersOf(scopeOf(session))[q.id];
  if (window._draft) delete window._draft[q.id];
  // 顺序练习起点回退到这一题
  const b = state.banks.find(x => x.id === bid);
  const orig = b.questions.findIndex(x => x.id === q.id);
  if (orig >= 0) state.progress[bid] = orig;
  save(); renderPractice();
  toast('这一题已重置，可以重新作答');
}

/* ---------- 整库重练 ---------- */
function redoBank() {
  const scoped = session && session.scope;
  const bankId = session ? session.bankId : state.activeBankId;
  const b = state.banks.find(x => x.id === bankId);
  if (!b) return;

  const target = scoped || bankId;
  const label = scoped === FAV_SCOPE ? '收藏夹里的作答记录'
    : scoped === WRONG_SCOPE ? '这次的错题复习记录'
    : `「${b.name}」的全部作答记录`;

  askConfirm(`确定清空${label}？${scoped ? '（主题库的记录不受影响）' : ''}`, () => {
    state.answers[target] = {};
    if (!scoped) state.progress[b.id] = 0;
    window._draft = {};
    save();
    closeSheet();
    if (session) { session.index = 0; renderPractice(); }
    renderHome(); renderSetup();
    toast(scoped ? '复习记录已清空，主题库记录没动' : '整库记录已清空，从头刷');
  });
}

/* ---------- 答题卡 ---------- */
function openSheet() {
  if (!session) return;
  const q = curQ();
  const b = state.banks.find(x => x.id === session.bankId);
  const a = answersOf(scopeOf(session));
  let right = 0, wrong = 0;
  session.ids.forEach(id => { if (a[id]) { a[id].correct ? right++ : wrong++; } });
  const denom = session.scope ? session.ids.length : b.questions.length;
  $('#sheet-stat').textContent = `已提交 ${right + wrong} / ${denom} · 正确 ${right} · 错误 ${wrong}`;
  const grid = $('#sheet-grid'); grid.innerHTML = '';
  let seq = 1;
  session.ids.forEach((id, i) => {
    const el = document.createElement('button');
    el.className = 'cell';
    const qq = b.questions.find(x => x.id === id);
    el.textContent = session.scope ? (seq++) : ((qq && qq.number) ? qq.number : (b.questions.indexOf(qq) + 1));
    if (i === session.index) el.classList.add('cur');
    else if (a[id]) el.classList.add(a[id].correct ? 'right' : 'wrong');
    el.onclick = () => {
      closeSheet();
      const delta = i > session.index ? 1 : -1;
      slideTo(delta, i);
    };
    grid.appendChild(el);
  });
  $('#sheet').classList.remove('hidden');
}
function closeSheet() { $('#sheet').classList.add('hidden'); }

/* ---------- 导入 ---------- */
function sanitizeJson(txt) {
  let t = String(txt || '').replace(/^\uFEFF/, '').trim();
  // 去掉 markdown 代码块围栏
  t = t.replace(/^```[a-zA-Z]*\s*/, '').replace(/```\s*$/, '').trim();
  // 只取最外层的 [ ... ] 或 { ... }
  const si = t.search(/[\[{]/);
  if (si > 0) t = t.slice(si);
  const ei = Math.max(t.lastIndexOf(']'), t.lastIndexOf('}'));
  if (ei >= 0) t = t.slice(0, ei + 1);
  // 中文引号 / 弯引号
  t = t.replace(/[\u201c\u201d]/g, '"').replace(/[\u2018\u2019]/g, "'");
  // 对象/数组尾部的多余逗号
  t = t.replace(/,\s*([}\]])/g, '$1');
  return t;
}

/* ---------- 纯文本题库解析 ---------- */

const RE_QSTART = /^\s*(\d{1,4})\s*[.、．)）]\s*(.+)$/;
const RE_OPT = /^\s*([A-Ha-h])\s*[.、．)）]\s*(.+)$/;
const RE_ANS = /^\s*(?:正确)?(?:答案|参考答案)\s*[:：]\s*(.*)$/;
const RE_ANA = /^\s*(?:解析|分析|答案解析)\s*[:：]?\s*(.*)$/;
const RE_HINT_TYPE = /^\s*[【\[]?\s*(单选|多选|判断|简答|填空)\s*题?\s*[】\]]?\s*$/;

function looksLikeJson(t) {
  const s = String(t || '').trim();
  return s.startsWith('{') || s.startsWith('[') || s.startsWith('```');
}

function isQuestionLine(line) {
  const m = RE_QSTART.exec(line);
  if (!m) return null;
  // 排除“2020. 某年…”这种把年份当题号的情况：题号后面必须不是纯数字
  return { number: m[1], text: m[2].trim() };
}

function parseTextBank(text) {
  const lines = String(text || '').replace(/\r/g, '').split('\n');
  const items = [];
  let cur = null;
  let lastKind = null; // 'q' | 'opt' | 'ana'

  const flush = () => {
    if (!cur) return;
    if (cur.question || cur.options.length) items.push(cur);
    cur = null;
  };

  for (const raw of lines) {
    const line = raw.trim();
    if (!line) { lastKind = cur ? lastKind : null; continue; }

    if (RE_HINT_TYPE.test(line)) continue;

    const q = isQuestionLine(line);
    if (q) {
      flush();
      cur = { number: q.number, question: q.text, options: [], answerRaw: '', analysis: '' };
      lastKind = 'q';
      continue;
    }
    if (!cur) continue;

    const o = RE_OPT.exec(line);
    if (o) {
      cur.options.push({ key: o[1].toUpperCase(), text: o[2].trim() });
      lastKind = 'opt';
      continue;
    }
    const a = RE_ANS.exec(line);
    if (a) { cur.answerRaw = a[1].trim(); lastKind = 'ana'; continue; }
    const an = RE_ANA.exec(line);
    if (an) { cur.analysis = an[1].trim(); lastKind = 'ana'; continue; }

    // 续行：接到题干、选项或解析后面
    if (lastKind === 'opt' && cur.options.length) {
      cur.options[cur.options.length - 1].text += line;
    } else if (lastKind === 'ana' && cur.analysis) {
      cur.analysis += '\n' + line;
    } else if (lastKind === 'q' && !cur.options.length) {
      cur.question += line;
    }
  }
  flush();

  return items.map(normalizeParsed).filter(q => q.question);
}

function normalizeParsed(it) {
  const letters = (it.answerRaw || '').toUpperCase().match(/[A-H]/g) || [];
  let answer = [];
  let type;

  const hasOpts = it.options.length > 0;
  const optTexts = it.options.map(o => o.text.replace(/\s/g, ''));

  if (/^(正确|对|√|是|T|TRUE)$/i.test((it.answerRaw || '').trim())) {
    answer = ['正确']; type = 'JUDGE';
  } else if (/^(错误|错|×|否|F|FALSE)$/i.test((it.answerRaw || '').trim())) {
    answer = ['错误']; type = 'JUDGE';
  } else if (letters.length) {
    answer = letters;
    const twoJudge = hasOpts && it.options.length === 2 &&
      /^(正确|对|√)$/.test(optTexts[0]) && /^(错误|错|×)$/.test(optTexts[1]);
    type = letters.length > 1 ? 'MULTIPLE' : (twoJudge ? 'JUDGE' : 'SINGLE');
  } else if (it.answerRaw) {
    // 答案给的是原文
    const idx = optTexts.indexOf(it.answerRaw.replace(/\s/g, ''));
    answer = idx >= 0 ? [it.options[idx].key] : [it.answerRaw];
    type = hasOpts ? 'SINGLE' : 'SHORT';
  } else {
    answer = [];
    type = hasOpts ? 'SINGLE' : 'SHORT';
  }

  // 两个选项且是 正确/错误 → 判断题
  if (hasOpts && it.options.length === 2 &&
      /^(正确|对)$/.test(optTexts[0]) && /^(错误|错)$/.test(optTexts[1])) {
    type = 'JUDGE';
  }

  return {
    number: it.number,
    type: type,
    question: it.question,
    options: hasOpts ? it.options : undefined,
    answer: answer,
    analysis: it.analysis || ''
  };
}

function previewTextBank(text) {
  const items = parseTextBank(text);
  if (!items.length) {
    $('#import-msg').textContent = '没识别到题目：请确认每道题以「1.」「2、」这样的题号开头';
    return;
  }
  const byType = {SINGLE: 0, MULTIPLE: 0, JUDGE: 0, SHORT: 0};
  let noAnswer = 0, noOpts = 0;
  items.forEach(q => {
    byType[q.type] = (byType[q.type] || 0) + 1;
    if (!q.answer || !q.answer.length) noAnswer++;
    if (q.type !== 'SHORT' && q.type !== 'JUDGE' && (!q.options || !q.options.length)) noOpts++;
  });
  $('#preview-summary').textContent =
    `共 ${items.length} 题 · 单选 ${byType.SINGLE} · 多选 ${byType.MULTIPLE} · 判断 ${byType.JUDGE} · 简答 ${byType.SHORT}`;
  const warns = [];
  if (noAnswer) warns.push(`${noAnswer} 题没识别到答案`);
  if (noOpts) warns.push(`${noOpts} 题没有选项`);
  $('#preview-warn').textContent = warns.length ? '注意：' + warns.join('，') + '（入库后可以再补）' : '';
  const list = $('#preview-list');
  list.innerHTML = '';
  items.slice(0, 20).forEach((q, i) => {
    const el = document.createElement('div');
    el.className = 'result-item';
    el.innerHTML = `${q.question.slice(0, 46)}<em>第 ${i + 1} 题 · ${TYPE_NAME[q.type] || q.type} · 答案 ${q.answer.join('、') || '—'}</em>`;
    list.appendChild(el);
  });
  if (items.length > 20) {
    const more = document.createElement('div');
    more.className = 'muted small';
    more.textContent = `… 其余 ${items.length - 20} 题已识别`;
    list.appendChild(more);
  }
  window._pendingBank = {items, name: '文本导入 ' + new Date().toLocaleString('zh-CN', {month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit'})};
  $('#preview-sheet').classList.remove('hidden');
}

function importText(raw) {
  if (!looksLikeJson(raw)) { previewTextBank(raw); return; }
  const attempts = [sanitizeJson(raw), String(raw || '').trim()];
  let data = null, lastErr = null;
  for (const t of attempts) {
    if (!t) continue;
    try { data = JSON.parse(t); break; } catch (e) { lastErr = e; }
  }
  if (data === null) {
    $('#import-msg').textContent = '导入失败：不是合法 JSON（' + (lastErr ? lastErr.message : '内容为空') +
      '）。提示：让 AI 只输出 JSON 数组，不要带说明文字或代码块。';
    return;
  }
  let banksIn = [];
  if (Array.isArray(data)) {
    if (data.length && data[0] && data[0].questions) banksIn = data;
    else banksIn = [{id: 'bank_' + Date.now(), name: '导入题库 ' + new Date().toLocaleDateString(), questions: data}];
  } else if (data && data.banks) {
    banksIn = data.banks;
  } else if (data && data.questions) {
    banksIn = [data];
  } else {
    $('#import-msg').textContent = '导入失败：没识别到题库结构';
    return;
  }

  const report = [];
  let firstId = '';
  banksIn.forEach(b => {
    const nb = normalizeBank(b);
    if (!nb.questions.length) return;
    // 同名题库不覆盖，改成新的一份，避免“导入了却没变化”
    let name = nb.name;
    if (state.banks.some(x => x.name === name)) {
      let n = 2;
      while (state.banks.some(x => x.name === name + '（导入' + n + '）')) n++;
      name = name + '（导入' + n + '）';
    }
    nb.name = name;
    nb.id = 'bank_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6);
    state.banks.push(nb);
    if (!firstId) firstId = nb.id;
    report.push(`「${name}」${nb.questions.length} 题`);
  });

  if (!report.length) {
    $('#import-msg').textContent = '导入失败：题库是空的';
    return;
  }
  state.activeBankId = firstId;
  saveBanks(); save();
  renderAll();
  $('#import-text').value = '';
  $('#import-msg').textContent = '导入成功：' + report.join('、') + ' · 已切换过去，共 ' + state.banks.length + ' 个题库';
  toast('导入成功：' + report[0]);
  setTimeout(() => go('home'), 600);
}

/* ---------- AI 问答 ---------- */
const CHAT_CTX = 12;          // 每次提问最多带最近 12 条，防止上下文爆表
function chats() { state.chats = state.chats || []; return state.chats; }
function activeChat() {
  const list = chats();
  let c = list.find(x => x.id === state.activeChatId);
  if (!c) { c = {id: uid(), title: '新对话', msgs: [], ts: Date.now()}; list.unshift(c); state.activeChatId = c.id; }
  return c;
}
function newChat() {
  const c = {id: uid(), title: '新对话', msgs: [], ts: Date.now()};
  chats().unshift(c);
  state.chats = chats().slice(0, 20);
  state.activeChatId = c.id;
  save(); renderChat();
  toast('新对话 · 上下文已清空');
}
function chatScroll() { const l = $('#chat-list'); if (l) l.scrollTop = l.scrollHeight; }
function renderChat() {
  const box = $('#chat-list'); if (!box) return;
  const c = activeChat();
  if (!c.msgs.length) {
    const warn = aiReady() ? '' : '<br><span style="color:var(--accent)">还没配置 AI 接口 → 我的 → AI 接口</span>';
    box.innerHTML = '<div class="chat-empty">做题遇到不懂的，直接在这里问。<br>点下面的快捷按钮，会把当前这道题一起带上。<br>聊久了点「＋ 新对话」，上下文从零开始。' + warn + '</div>';
  } else {
    box.innerHTML = c.msgs.map(m => `<div class="msg ${m.role === 'user' ? 'user' : 'ai'}">${escHtml(m.content)}</div>`).join('');
  }
  const ctx = $('#chat-ctx');
  if (ctx) ctx.textContent = c.msgs.length ? `本对话 ${c.msgs.length} 条消息 · 提问时最多带最近 ${CHAT_CTX} 条` : '';
}
function questionContext(kind) {
  const p = state.lastPos;
  const b = p && state.banks.find(x => x.id === p.bankId);
  const q = b && b.questions.find(x => x.id === p.qid);
  if (!q) return '';
  const opts = (q.options || []).map(o => o.key + '. ' + o.text).join('\n');
  const ans = (q.answer || []).join('、');
  const body = `第 ${q.number || '?'} 题：${q.question}${opts ? '\n' + opts : ''}\n正确答案：${ans || '（无）'}${q.analysis ? '\n题库解析：' + q.analysis : ''}`;
  const ask = {explain: '帮我讲讲这道题，为什么是这个答案，考点是什么。', wrong: '这道题我总做错，帮我分析一下容易错在哪。', related: '这道题涉及哪些相关知识点？帮我梳理成几条。'}[kind] || '';
  return ask + '\n\n' + body;
}
async function sendChat() {
  const inp = $('#chat-input');
  const text = (inp.value || '').trim();
  if (!text) return;
  if (!aiReady()) { toast('先在「我的 → AI 接口」里填地址和 Key'); go('me'); return; }
  const c = activeChat();
  c.msgs.push({role: 'user', content: text, ts: Date.now()});
  if (c.title === '新对话') c.title = text.slice(0, 16);
  c.ts = Date.now();
  inp.value = ''; inp.style.height = '44px';
  save(); renderChat(); chatScroll();
  const btn = $('#btn-chat-send'); if (btn) btn.disabled = true;
  const list = $('#chat-list');
  const tip = document.createElement('div');
  tip.className = 'msg ai typing'; tip.textContent = '思考中…';
  list.appendChild(tip); chatScroll();
  try {
    const sys = {role: 'system', content: '你是一个学习辅导助手，帮学生解答题目、讲解知识点、梳理思路。回答要短、准、贴题：先给结论，再给 1-3 条理由，必要时点出易错点；不确定就直说，不要编造。'};
    const hist = c.msgs.slice(-CHAT_CTX).map(m => ({role: m.role, content: m.content}));
    const reply = await aiChat([sys].concat(hist));
    c.msgs.push({role: 'assistant', content: String(reply).trim(), ts: Date.now()});
    save(); renderChat(); chatScroll();
  } catch (e) {
    tip.remove();
    toast('AI 出错：' + e.message);
  } finally { if (btn) btn.disabled = false; }
}
function openChatHistory() {
  const list = chats();
  $('#chat-hist-sub').textContent = `${list.length} 个对话 · 点一条切换`;
  $('#chat-hist-list').innerHTML = list.map(c => {
    const d = new Date(c.ts || Date.now());
    const t = `${d.getMonth() + 1}/${d.getDate()} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
    const on = c.id === state.activeChatId ? ' ·当前' : '';
    return `<button class="row-item" data-cid="${c.id}"><span>${escHtml(c.title || '新对话')}</span><em>${t}${on}</em></button>`;
  }).join('') || '<div class="muted small">还没有对话</div>';
  $$('#chat-hist-list [data-cid]').forEach(el => el.onclick = () => {
    state.activeChatId = el.dataset.cid; save();
    $('#chat-hist-sheet').classList.add('hidden');
    renderChat(); chatScroll();
  });
  $('#chat-hist-sheet').classList.remove('hidden');
}

/* ---------- 事件绑定 ---------- */
function bindUI() {
  $$('.tab').forEach(t => t.onclick = () => {
    const tab = t.dataset.tab;
    if (tab === 'setup') {
      const b = bank();
      const hasLast = state.lastPos && b && state.lastPos.bankId === b.id;
      if (hasLast) resumePractice(); else go('setup');
      return;
    }
    go(tab);
  });
  const rs = $('#me-restore-prev'); if (rs) rs.onclick = restorePrev;
  const g1 = $('#me-guide'); if (g1) g1.onclick = () => go('guide');
  const g2 = $('#btn-open-guide'); if (g2) g2.onclick = () => go('guide');
  const g3 = $('#btn-guide-back'); if (g3) g3.onclick = () => go('me');
  const g5 = $('#btn-copy-ai-prompt');
  if (g5) g5.onclick = () => fallbackCopy(AI_PROMPT);

  const g4 = $('#btn-copy-sample');
  if (g4) g4.onclick = () => {
    const sample = JSON.stringify([
      {type:'SINGLE',number:'1',question:'SS₄改型电力机车的轴列式是？',
       options:[{key:'A',text:'B₀-B₀'},{key:'B',text:'2(B₀-B₀)'},{key:'C',text:'C₀-C₀'},{key:'D',text:'2(C₀-C₀)'}],
       answer:['B'],analysis:'SS₄改为两节，每节两组三轴转向架。'},
      {type:'MULTIPLE',number:'2',question:'下列属于走行部的有？',
       options:['车体','转向架','牵引电机悬挂','受电弓'],answer:['B','C'],analysis:'车体、受电弓不属于走行部。'},
      {type:'JUDGE',number:'3',question:'总风遮断阀安装在中继阀的管座上。( )',
       answer:['正确'],analysis:'接受中立电空阀控制。'},
      {type:'SHORT',number:'4',question:'简述轴列式的含义。',
       answer:['用字母和数字表示机车走行部结构特点的方法']}
    ], null, 1);
    fallbackCopy(sample);
  };

  $('#btn-search').onclick = openSearch;
  $('#btn-close-search').onclick = closeSearch;
  let composing = false;
  const si = $('#search-input');
  si.addEventListener('compositionstart', () => { composing = true; });
  si.addEventListener('compositionend', () => { composing = false; doSearch(si.value); });
  si.oninput = e => { if (!composing) doSearch(e.target.value); };
  si.onkeydown = e => { if (e.key === 'Enter') { try { si.blur(); } catch (err) {} doSearch(si.value); } };
  const goBtn = $('#btn-do-search');
  if (goBtn) goBtn.onclick = () => { try { si.blur(); } catch (err) {} doSearch(si.value); };
  $$('#search-scope-row .chip').forEach(el => el.onclick = () => {
    searchScope = el.dataset.scope;
    $$('#search-scope-row .chip').forEach(x => x.classList.toggle('on', x === el));
    doSearch($('#search-input').value);
  });
  $('#btn-preview-cancel').onclick = () => { window._pendingBank = null; $('#preview-sheet').classList.add('hidden'); };
  $('#btn-preview-ok').onclick = () => {
    const p = window._pendingBank;
    if (!p) return;
    const nb = normalizeBank({name: p.name, questions: p.items});
    nb.id = 'bank_' + Date.now();
    state.banks.push(nb);
    state.activeBankId = nb.id;
    saveBanks(); save(); renderAll();
    $('#preview-sheet').classList.add('hidden');
    $('#import-text').value = '';
    $('#import-msg').textContent = `已导入「${nb.name}」${nb.questions.length} 题`;
    window._pendingBank = null;
    setTimeout(() => go('home'), 500);
  };
  $('#btn-close-fav').onclick = closeFav;
  $('#btn-fav-practice').onclick = startFavPractice;
  const ps = $('#btn-practice-setup');
  if (ps) ps.onclick = () => go('setup');
  $$('[data-go]').forEach(el => el.onclick = () => {
    const g = el.dataset.go;
    if (g === 'wrong') { go('setup'); setup.start = 'resume'; startWrongReview(); }
    else if (g === 'fav') { openFavSheet(); }
    else if (g === 'banks') { go('setup'); }
    else if (g === 'stats') go('stats');
    else go('home');
  });
  $('#home-start').onclick = () => { go('setup'); };
  $('#home-wrongs').onclick = startWrongReview;
  const statsBack = $('#btn-stats-back');
  if (statsBack) statsBack.onclick = () => go('home');
  const dueBox = $('#home-due-box');
  if (dueBox) dueBox.onclick = startDueReview;
  const mapBtn = $('#btn-map');
  if (mapBtn) mapBtn.onclick = openMap;
  const homeMapBtn = $('#home-map-btn');
  if (homeMapBtn) homeMapBtn.onclick = openMap;
  const mapClose = $('#btn-map-close');
  if (mapClose) mapClose.onclick = () => $('#map-sheet').classList.add('hidden');
  const mapGrid = $('#map-grid');
  if (mapGrid) mapGrid.onclick = e => {
    const c = e.target.closest('.map-cell');
    if (c) startAt(+c.dataset.idx);
  };
  const meFix = $('#me-fix');
  if (meFix) meFix.onclick = openFix;
  const fixPrompt = $('#btn-fix-prompt');
  if (fixPrompt) fixPrompt.onclick = () => { fallbackCopy(fixPromptText()); };
  const fixMerge = $('#btn-fix-merge');
  if (fixMerge) fixMerge.onclick = mergeAnalysis;
  const fixClose = $('#btn-fix-close');
  if (fixClose) fixClose.onclick = () => $('#fix-sheet').classList.add('hidden');
  const anaBtn = $('#btn-ai-ana');
  if (anaBtn) anaBtn.onclick = aiMakeAnalysis;
  const qDel = $('#qedit-delete');
  if (qDel) qDel.onclick = deleteCurrentQuestion;
  const anaSave = $('#btn-ai-ana-save');
  if (anaSave) anaSave.onclick = aiSaveAnalysis;
  const anaDiscard = $('#btn-ai-ana-discard');
  if (anaDiscard) anaDiscard.onclick = aiDiscardAnalysis;
  const makeVar = $('#btn-make-var');
  if (makeVar) makeVar.onclick = aiVariants;
  const fixAi = $('#btn-fix-ai');
  if (fixAi) fixAi.onclick = aiFillAnalysis;
  const aiSave = $('#btn-ai-save');
  if (aiSave) aiSave.onclick = saveAI;
  const aiTest = $('#btn-ai-test');
  if (aiTest) aiTest.onclick = testAI;
  bindCollapsibles();
  const gh = $('#about-github');
  if (gh) gh.onclick = () => openExternal('https://github.com/kczzck/ChengGrind');
  const chatSend = $('#btn-chat-send');
  if (chatSend) chatSend.onclick = sendChat;
  const chatNew = $('#btn-chat-new');
  if (chatNew) chatNew.onclick = newChat;
  const chatHist = $('#btn-chat-history');
  if (chatHist) chatHist.onclick = openChatHistory;
  const chatHistClose = $('#btn-chat-hist-close');
  if (chatHistClose) chatHistClose.onclick = () => $('#chat-hist-sheet').classList.add('hidden');
  const chatInp = $('#chat-input');
  if (chatInp) {
    chatInp.addEventListener('focus', () => { window.scrollTo(0, 0); setTimeout(syncKbd, 60); });

    chatInp.addEventListener('input', () => {
      chatInp.style.height = '44px';
      chatInp.style.height = Math.min(110, chatInp.scrollHeight) + 'px';
    });
    chatInp.addEventListener('keydown', e => {
      if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); sendChat(); }
    });
  }
  $$('[data-ask]').forEach(el => el.onclick = () => {
    const txt = questionContext(el.dataset.ask);
    if (!txt) { toast('先去练习页打开一道题'); return; }
    const inp = $('#chat-input'); if (!inp) return;
    inp.value = txt; inp.focus();
    inp.style.height = Math.min(110, inp.scrollHeight) + 'px';
  });
  const hintBtn = $('#habit-hint-btn'), hintBody = $('#habit-hint');
  if (hintBtn && hintBody) {
    hintBtn.onclick = () => {
      const stillCollapsed = hintBody.classList.toggle('collapsed');
      hintBtn.classList.toggle('open', !stillCollapsed);
    };
  }
  const varPrompt = $('#btn-var-prompt');
  if (varPrompt) varPrompt.onclick = () => { fallbackCopy(varPromptText()); };
  const varMerge = $('#btn-var-merge');
  if (varMerge) varMerge.onclick = mergeVariants;
  const varClose = $('#btn-var-close');
  if (varClose) varClose.onclick = () => $('#var-sheet').classList.add('hidden');
  const nightPop = $('#night-pop');
  if (nightPop) {
    const closeNight = () => nightPop.classList.add('hidden');
    const ns = $('#night-sleep'), nm = $('#night-more');
    // 睡了：直接退出 App；网页预览里没有原生桥时退化成关闭弹窗
    if (ns) ns.onclick = () => {
      try {
        if (window.NativeUI && window.NativeUI.exitApp) { window.NativeUI.exitApp(); return; }
      } catch (e) {}
      nightPop.classList.add('hidden');
      toast('网页预览里退不出去，装到手机上会退出 App');
    };
    if (nm) nm.onclick = closeNight;
    nightPop.onclick = (e) => { if (e.target === nightPop) closeNight(); };
  }
  $$('#conf-row .chip').forEach(el => el.onclick = () => {
    if (!session || session.confSel === el.dataset.conf) session.confSel = null;
    else session.confSel = el.dataset.conf;
    renderPractice();
  });
  $$('#cause-row .cause-chip').forEach(el => el.onclick = () => {
    if (!session) return;
    const b = state.banks.find(x => x.id === session.bankId);
    const q = curQ();
    if (!b || !q) return;
    const s = state.stats[b.id] && state.stats[b.id][q.id];
    if (!s) return;
    s.cause = s.cause || {unknown: 0, misread: 0, guess: 0};
    s.cause[el.dataset.cause] = (s.cause[el.dataset.cause] || 0) + 1;
    s.lastCause = el.dataset.cause;
    save(); renderPractice(); renderStudy();
  });

  $$('[data-mode]').forEach(el => el.onclick = () => { setup.mode = el.dataset.mode; renderSetup(); });
  $$('[data-start]').forEach(el => el.onclick = () => { setup.start = el.dataset.start; renderSetup(); });
  $$('#count-row .chip').forEach(el => el.onclick = () => { setup.count = el.dataset.count; renderSetup(); });
  $$('#theme-row .swatch').forEach(el => el.onclick = () => {
    state.settings.theme = el.dataset.theme;
    save(); applyTheme(); renderAppearance();
    toast('已切换到' + (el.getAttribute('aria-label') || '') + '主题');
  });
  $$('#q-color-row .swatch').forEach(el => el.onclick = () => {
    state.settings.qColor = el.dataset.qcolor;
    save(); applyAppearance(); renderAppearance();
  });
  $$('#opt-color-row .swatch').forEach(el => el.onclick = () => {
    state.settings.optColor = el.dataset.optcolor;
    save(); applyAppearance(); renderAppearance();
  });
  $$('#q-size-row .chip').forEach(el => el.onclick = () => {
    state.settings.qSize = el.dataset.qsize; save(); applyAppearance(); renderAppearance();
  });
  $$('#opt-size-row .chip').forEach(el => el.onclick = () => {
    state.settings.optSize = el.dataset.optsize; save(); applyAppearance(); renderAppearance();
  });
  $$('#opt-compact-row .chip').forEach(el => el.onclick = () => {
    state.settings.compact = el.dataset.compact === '1'; save(); applyAppearance(); renderAppearance();
  });
  $$('[data-habit]').forEach(el => el.onclick = () => {
    const k = el.dataset.habit;
    state.settings[k] = !state.settings[k];
    save();
    renderHabits();
    toast(state.settings[k] ? '已开启' : '已关闭');
  });
  $$('#vibrate-row .chip').forEach(el => el.onclick = () => {
    const lv = el.dataset.vib;
    state.settings.vibrateLevel = lv;
    state.settings.vibrate = lv !== 'off';
    save();
    renderHabits();
    buzz('ok');
    toast(lv === 'off' ? '已关闭震动' : (lv === 'weak' ? '震动：弱' : lv === 'strong' ? '震动：强' : '震动：中'));
  });
  $$('#wrongout-row .chip').forEach(el => el.onclick = () => {
    const n = Number(el.dataset.wrongout || 0);
    state.settings.wrongOut = n;
    save(); renderHabits();
    toast(n ? `错题连对 ${n} 次移出` : '已关闭错题自动移出');
  });
  $('#start-practice').onclick = () => startPractice(setup.mode);
  const examToggle = $('#exam-toggle'), examBody = $('#exam-body');
  if (examToggle && examBody) {
    examToggle.onclick = () => {
      const open = examBody.classList.toggle('hidden');
      examToggle.textContent = open ? '展开' : '收起';
    };
  }
  $('#start-exam').onclick = () => startExam();
  $$('#exam-count-row .chip').forEach(el => el.onclick = () => {
    state.settings.examCount = el.dataset.examcount; save(); renderSetup();
  });
  $$('#exam-order-row .chip').forEach(el => el.onclick = () => {
    state.settings.examOrder = el.dataset.examorder; save(); renderSetup();
  });
  $('#btn-exam-submit').onclick = () => {
    const done = Object.keys(session.picks || {}).length;
    askConfirm(`确定交卷？已作答 ${done} / ${session.ids.length} 题`, () => submitExam());
  };
  $('#btn-exam-close').onclick = () => $('#exam-sheet').classList.add('hidden');
  $('#btn-exam-review').onclick = () => {
    $('#exam-sheet').classList.add('hidden');
    session.index = 0;
    renderPractice();
  };
  $('#setup-bank') .onclick = openBankSheet;
  $('#btn-bank-switch').onclick = openBankSheet;
  const meBanks = $('#me-banks'); if (meBanks) meBanks.onclick = openBankSheet;
  $('#btn-close-bank').onclick = () => $('#bank-sheet').classList.add('hidden');
  $('#btn-del-bank').onclick = () => {
    const b = bank();
    if (!b) return;
    askConfirm(`删除题库「${b.name}」（${b.questions.length} 题）？题目和记录都会删除。`, () => deleteBank(b.id));
  };
  $('#confirm-no').onclick = () => closeConfirm(false);
  $('#confirm-yes').onclick = () => closeConfirm(true);

  $('#btn-submit').onclick = submitCurrent;
  $('#btn-analysis').onclick = () => {
    const q = curQ(); if (!q) return;
    $('#result-box').classList.remove('hidden');
    $('#verdict').textContent = '答案';
    $('#verdict').className = 'verdict';
    $('#answer-line').textContent = '正确答案：' + (q.answer.join('、') || '（无）');
    $('#analysis').textContent = q.analysis || '暂无解析';
    $('#btn-analysis').style.display = 'none';
  };
  $('#btn-prev').onclick = () => move(-1);
  $('#btn-next').onclick = () => move(1);
  $('#btn-redo-one').onclick = redoCurrent;
  $('#btn-sheet').onclick = openSheet;
  $('#btn-close-sheet').onclick = closeSheet;
  $('#btn-redo-bank').onclick = redoBank;
  $('#btn-fav').onclick = () => {
    const q = curQ(); if (!q) return;
    if (state.favorites[q.id]) {
      delete state.favorites[q.id];
      delete answersOf(FAV_SCOPE)[q.id];   // 取消收藏，收藏夹里的状态一起清掉
    } else {
      state.favorites[q.id] = true;
      delete answersOf(FAV_SCOPE)[q.id];   // 新收藏，收藏夹里默认未作答
    }
    save(); renderPractice();
  };
  $('#btn-skip').onclick = () => { toast('斩题：已标记'); move(1); };
  $('#btn-edit-q').onclick = openQEditor;
  $$('#qedit-type .chip').forEach(c => c.onclick = () => {
    const vals = qeditOptionValues();
    qeditType = c.dataset.qtype;
    renderQEditOptions(vals);
    syncQEditTypeUI();
  });
  $('#qedit-add-opt').onclick = () => {
    const v = qeditOptionValues(); v.push({text: ''});
    renderQEditOptions(v);
  };
  $('#qedit-save').onclick = saveQEditor;
  $('#qedit-cancel').onclick = () => { $('#qedit-sheet').classList.add('hidden'); qeditTarget = null; };
  $$('#qedit-judge-row .chip').forEach(c => c.onclick = () => {
    $$('#qedit-judge-row .chip').forEach(x => x.classList.toggle('on', x === c));
  });

  $('#btn-import-text').onclick = () => {
    const txt = ($('#import-text').value || '').trim();
    if (!txt) { toast('先粘贴题库 JSON'); return; }
    importText(txt);
  };
  $('#import-file').onchange = e => {
    const f = e.target.files[0]; if (!f) return;
    const r = new FileReader();
    r.onload = () => importText(r.result);
    r.readAsText(f);
  };

  $('#me-export').onclick = () => {
    const txt = JSON.stringify({banks: state.banks});
    try {
      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(txt).then(() => toast('题库 JSON 已复制到剪贴板'), () => fallbackCopy(txt));
      } else fallbackCopy(txt);
    } catch (e) { fallbackCopy(txt); }
  };
  $('#me-wipe').onclick = () => {
    askConfirm('清空全部数据（含题库）？', () => {
      Store.del(LS_KEY);
      Store.del(LS_BANKS);
      location.reload();
    });
  };
  const meRename = $('#me-rename-bank');
  if (meRename) meRename.onclick = () => {
    const b = bank(); if (b) askRename(b);
  };
  $('#rename-no').onclick = () => closeRename(false);
  $('#rename-yes').onclick = () => closeRename(true);
  const renameInput = $('#rename-input');
  if (renameInput) renameInput.addEventListener('keydown', e => {
    if (e.key === 'Enter') { e.preventDefault(); closeRename(true); }
    if (e.key === 'Escape') { e.preventDefault(); closeRename(false); }
  });
  const meDel = $('#me-delete-bank');
  if (meDel) meDel.onclick = () => {
    const b = bank(); if (!b) return;
    askConfirm(`删除题库「${b.name}」（${b.questions.length} 题）？删掉后题目和记录都没了，需要的话重新导入即可。`, () => {
      deleteBank(b.id);
    });
  };
  $('#me-clear-one').onclick = () => {
    const b = bank(); if (!b) return;
    askConfirm(`清除「${b.name}」的全部作答记录？（题库保留）`, () => {
      state.answers[b.id] = {};
      state.progress[b.id] = 0;
      window._draft = {};
      save(); renderAll();
      if (session) { session.index = 0; renderPractice(); }
      toast('已清除，共 ' + b.questions.length + ' 题，从头刷');
    });
  };
}

const AI_PROMPT = `请把我提供的题目整理成 JSON 题库，用于一个刷题 App 导入。

【输出要求】
1. 只输出一个 JSON 数组，不要任何解释文字，不要 markdown 代码块围栏。
2. 用英文双引号，字符串内部的引号用 \" 转义；最后一个字段后面不要留逗号。
3. 每题一个对象，字段如下：
   - type: "SINGLE"（单选）/"MULTIPLE"（多选）/"JUDGE"（判断）/"SHORT"（简答）
   - number: 题号，字符串
   - question: 题干原文
   - options: 选择题用数组，元素 {"key":"A","text":"选项内容"}；判断题可以不写（App 会自动生成"正确/错误"）
   - answer: 数组。单选题写 ["B"]；多选题写 ["A","C"]；判断题写 ["正确"] 或 ["错误"]；简答题写参考答案文本
   - analysis: 解析（没有就给空字符串 ""）
4. 题干、选项、解析保持原文，不要改写、不要补充我没给的内容。
5. 如果原文里没有明确答案，answer 输出空数组 []，不要瞎猜。

【示例】
[
  {"type":"SINGLE","number":"1","question":"SS4改型电力机车的轴列式是？","options":[{"key":"A","text":"B0-B0"},{"key":"B","text":"2(B0-B0)"},{"key":"C","text":"C0-C0"},{"key":"D","text":"2(C0-C0)"}],"answer":["B"],"analysis":"SS4 改为两节，每节两组三轴转向架。"},
  {"type":"JUDGE","number":"2","question":"总风遮断阀安装在中继阀的管座上。( )","answer":["正确"],"analysis":"接受中立电空阀控制。"}
]

【我的题目】
（把题目原文粘贴到这里）`;

let confirmCb = null;
function deleteBank(bid) {
  const b = state.banks.find(x => x.id === bid);
  if (!b) return;
  state.banks = state.banks.filter(x => x.id !== bid);
  delete state.answers[bid];
  delete state.progress[bid];
  if (session && session.bankId === bid) session = null;
  if (state.activeBankId === bid) {
    state.activeBankId = state.banks[0] ? state.banks[0].id : '';
  }
  if (!state.banks.length) {
    state.banks.push(normalizeBank({id: 'bank_empty_' + Date.now(), name: '空题库', questions: []}));
    state.activeBankId = state.banks[0].id;
  }
  window._draft = {};
  saveBanks(); save();
  $('#bank-sheet').classList.add('hidden');
  renderAll();
  go('home');
  toast(`已删除「${b.name}」，剩 ${state.banks.length} 个题库`);
}

let renameTarget = null;

/** 打开重命名弹层 */
function askRename(b) {
  if (!b) return;
  renameTarget = b;
  $('#rename-title').textContent = `重命名题库（${b.questions.length} 题）`;
  const inp = $('#rename-input');
  inp.value = b.name || '';
  $('#rename-sheet').classList.remove('hidden');
  setTimeout(() => { try { inp.focus(); inp.select(); } catch (e) {} }, 80);
}

/** 提交/取消重命名；ok=true 时保存 */
function closeRename(ok) {
  const b = renameTarget;
  const inp = $('#rename-input');
  const raw = (inp.value || '').replace(/\s+/g, ' ').trim();
  if (!ok || !b) { $('#rename-sheet').classList.add('hidden'); renameTarget = null; return; }
  if (!raw) { toast('名字不能为空'); return; }   // 保持弹层与目标，等用户重填
  $('#rename-sheet').classList.add('hidden');
  renameTarget = null;
  if (raw === b.name) return;
  b.name = raw.slice(0, 40);
  saveBanks(); save(); renderAll();
  if (!$('#bank-sheet').classList.contains('hidden')) openBankSheet();
  if (session) renderPractice();
  toast('已改名为「' + b.name + '」');
}

/* ---------- 编辑本题 ---------- */
let qeditTarget = null;   // {bankId, qid}
let qeditType = 'SINGLE';

function openQEditor() {
  const q = curQ(); if (!q) { toast('当前没有题目'); return; }
  const b = state.banks.find(x => x.id === (session ? session.bankId : state.activeBankId));
  if (!b) return;
  qeditTarget = {bankId: b.id, qid: q.id};
  qeditType = (q.type === 'MULTIPLE' || q.type === 'JUDGE' || q.type === 'SHORT') ? q.type : 'SINGLE';
  $('#qedit-question').value = q.question || '';
  $('#qedit-analysis').value = q.analysis || '';
  $('#qedit-answer').value = (q.answer || []).join('、');
  const jchips = $$('#qedit-judge-row .chip');
  const jval = (q.answer || [])[0] || '正确';
  jchips.forEach(c => c.classList.toggle('on', c.dataset.judge === jval));
  renderQEditOptions(q.options || []);
  syncQEditTypeUI();
  $('#qedit-sheet').classList.remove('hidden');
}

function syncQEditTypeUI() {
  $$('#qedit-type .chip').forEach(c => c.classList.toggle('on', c.dataset.qtype === qeditType));
  const showOpts = qeditType !== 'JUDGE' && qeditType !== 'SHORT';
  $('#qedit-opt-wrap').classList.toggle('hidden', !showOpts);
  const isJudge = qeditType === 'JUDGE';
  $('#qedit-judge-row').classList.toggle('hidden', !isJudge);
  $('#qedit-answer').classList.toggle('hidden', isJudge);
  $('#qedit-ans-label').textContent = qeditType === 'SHORT' ? '参考答案' : '答案';
  if (!isJudge) {
    $('#qedit-answer').placeholder = qeditType === 'SHORT'
      ? '参考答案，可留空' : '填选项字母，如 A 或 B、C';
  }
}

function renderQEditOptions(opts) {
  const box = $('#qedit-options');
  if (!box) return;
  box.innerHTML = '';
  let arr = (opts || []).map(o => ({text: (typeof o === 'string') ? o : (o.text || '')}));
  const wantOpts = qeditType === 'SINGLE' || qeditType === 'MULTIPLE';
  if (wantOpts) {
    if (!arr.length) arr = [{text:''},{text:''},{text:''},{text:''}];
    else while (arr.length < 2) arr.push({text:''});
  }
  arr.forEach((o, i) => {
    const row = document.createElement('div');
    row.className = 'qe-opt';
    const k = document.createElement('span');
    k.className = 'qe-key';
    k.textContent = String.fromCharCode(65 + i);
    const inp = document.createElement('input');
    inp.type = 'text'; inp.value = o.text; inp.placeholder = '选项内容';
    inp.autocomplete = 'off';
    const del = document.createElement('button');
    del.className = 'qe-del'; del.textContent = '×';
    del.onclick = () => {
      const vals = qeditOptionValues();
      vals.splice(i, 1);
      renderQEditOptions(vals);
    };
    row.appendChild(k); row.appendChild(inp); row.appendChild(del);
    box.appendChild(row);
  });
}

function qeditOptionValues() {
  return $$('#qedit-options input').map(i => ({text: i.value}));
}

function saveQEditor() {
  const t = qeditTarget; if (!t) { $('#qedit-sheet').classList.add('hidden'); return; }
  const b = state.banks.find(x => x.id === t.bankId);
  const q = b && b.questions.find(x => x.id === t.qid);
  if (!q) { $('#qedit-sheet').classList.add('hidden'); qeditTarget = null; return; }
  const text = ($('#qedit-question').value || '').trim();
  if (!text) { toast('题干不能为空'); return; }

  let options = [];
  if (qeditType === 'JUDGE') {
    options = [{key:'A', text:'正确'}, {key:'B', text:'错误'}];
  } else if (qeditType !== 'SHORT') {
    const vals = qeditOptionValues().map(o => o.text.trim()).filter(Boolean);
    if (vals.length < 2) { toast('至少要有 2 个选项'); return; }
    options = vals.map((v, i) => ({key: String.fromCharCode(65 + i), text: v}));
  }

  let answer = [];
  if (qeditType === 'JUDGE') {
    const on = $('#qedit-judge-row .chip.on');
    answer = [on ? on.dataset.judge : '正确'];
  } else if (qeditType === 'SHORT') {
    const v = ($('#qedit-answer').value || '').trim();
    answer = v ? [v] : [];
  } else {
    const raw = ($('#qedit-answer').value || '').toUpperCase();
    const letters = [];
    for (let i = 0; i < raw.length; i++) {
      const idx = raw.charCodeAt(i) - 65;
      if (idx >= 0 && idx < options.length) {
        const key = String.fromCharCode(65 + idx);
        if (letters.indexOf(key) < 0) letters.push(key);
      }
    }
    if (!letters.length) { toast('答案请填选项字母，如 A 或 B、C'); return; }
    if (qeditType === 'SINGLE' && letters.length > 1) { toast('单选题只能有一个答案'); return; }
    answer = letters.sort();
  }

  const before = JSON.stringify([q.type, (q.options || []).map(o => o.key + ':' + o.text), (q.answer || []), q.question]);
  q.type = qeditType;
  q.question = text;
  q.options = options;
  q.answer = answer;
  q.analysis = ($('#qedit-analysis').value || '').trim();
  const after = JSON.stringify([q.type, q.options.map(o => o.key + ':' + o.text), q.answer, q.question]);

  // 题干/选项/答案变了，旧作答可能已不成立 → 清掉这道题的作答（历史正确率保留）
  if (before !== after) {
    Object.keys(state.answers || {}).forEach(sc => {
      if (state.answers[sc]) delete state.answers[sc][q.id];
    });
    window._draft = {};
  }

  saveBanks(); save();
  $('#qedit-sheet').classList.add('hidden');
  qeditTarget = null;
  renderPractice(); renderAll();
  if (!$('#bank-sheet').classList.contains('hidden')) openBankSheet();
  toast('这道题已保存');
}

function askConfirm(msg, cb) {
  $('#confirm-text').textContent = msg;
  confirmCb = cb;
  $('#confirm-sheet').classList.remove('hidden');
}
function closeConfirm(ok) {
  $('#confirm-sheet').classList.add('hidden');
  const cb = confirmCb; confirmCb = null;
  if (ok && cb) cb();
}

function fallbackCopy(txt) {
  const ta = document.createElement('textarea');
  ta.value = txt; ta.style.position = 'fixed'; ta.style.opacity = '0';
  document.body.appendChild(ta); ta.select();
  try { document.execCommand('copy'); toast('题库 JSON 已复制到剪贴板'); }
  catch (e) { toast('复制失败'); }
  ta.remove();
}

let searchScope = 'all';

function openSearch() {
  $('#search-sheet').classList.remove('hidden');
  $('#search-input').value = '';
  $('#search-results').innerHTML = '';
  $('#search-hint').textContent = '输入关键词开始搜索';
  setTimeout(() => { try { $('#search-input').focus(); } catch (e) {} }, 120);
}

function closeSearch() { $('#search-sheet').classList.add('hidden'); }

/** 这道题在哪个字段命中了关键词 */
function matchField(q, kw) {
  if ((q.question || '').indexOf(kw) >= 0) return '题干';
  const opts = q.options || [];
  for (let i = 0; i < opts.length; i++) {
    if ((opts[i].text || '').indexOf(kw) >= 0) return '选项 ' + (opts[i].key || String.fromCharCode(65 + i));
  }
  if ((q.answer || []).join(' ').indexOf(kw) >= 0) return '答案';
  if ((q.analysis || '').indexOf(kw) >= 0) return '解析';
  return '';
}

function doSearch(kw) {
  kw = (kw || '').trim();
  const b = bank(); if (!b) return;
  const list = $('#search-results');
  if (kw.length < 1) {
    list.innerHTML = '';
    $('#search-hint').textContent = '输入关键词后按搜索，题干 / 选项 / 答案 / 解析都会被检索';
    return;
  }
  const low = kw.toLowerCase();
  const ans = answersOf(b.id);
  let pool = b.questions;
  if (searchScope === 'wrong') pool = pool.filter(q => ans[q.id] && !ans[q.id].correct);
  else if (searchScope === 'fav') pool = pool.filter(q => state.favorites[q.id]);

  const hits = [];
  pool.forEach(q => {
    const f = matchField(q, kw) || matchField(q, kw) || (function () {
      // 大小写不敏感兜底
      const hay = [(q.question || '')].concat((q.options || []).map(o => o.text || []), [q.analysis || '']).join('\n').toLowerCase();
      return hay.indexOf(low) >= 0 ? '题干' : '';
    })();
    if (f) hits.push({q: q, f: f});
  });

  $('#search-hint').textContent = hits.length
    ? `找到 ${hits.length} 题` + (hits.length > 60 ? '（只显示前 60 条）' : '')
    : `没有包含「${kw}」的题目，换个词试试`;
  list.innerHTML = '';
  hits.slice(0, 60).forEach(({q, f}) => {
    const el = document.createElement('button');
    el.className = 'result-item';
    const pos = b.questions.findIndex(x => x.id === q.id) + 1;
    const plain = String(q.question || '');
    const cut = plain.length > 70 ? plain.slice(0, 70) + '…' : plain;
    el.innerHTML = `${q.number ? '<b>' + q.number + '.</b> ' : ''}${cut}<em>第 ${pos} 题 · ${TYPE_NAME[q.type] || q.type} · 命中${f}</em>`;
    el.onclick = () => jumpToQuestion(q.id);
    list.appendChild(el);
  });
}

function jumpToQuestion(qid) {
  const b = bank(); if (!b) return;
  const idx = b.questions.findIndex(q => q.id === qid);
  if (idx < 0) return;
  session = {bankId: b.id, ids: b.questions.map(q => q.id), index: idx, mode: 'ordered'};
  closeSearch();
  closeFav();
  go('practice');
  renderPractice();
  scrollToCard();
}

function openFavSheet() {
  const b = bank(); if (!b) return;
  const favs = b.questions.filter(q => state.favorites[q.id]);
  const fa = answersOf(FAV_SCOPE);
  const d = favs.filter(q => fa[q.id]).length;
  $('#fav-sub').textContent = favs.length
    ? `收藏 ${favs.length} 题 · 收藏夹里已作答 ${d} 题（与主题库记录互不影响）`
    : '还没有收藏，答题时点 ☆ 收藏';
  const list = $('#fav-list');
  list.innerHTML = '';
  favs.forEach(q => {
    const el = document.createElement('button');
    el.className = 'result-item';
    const pos = b.questions.indexOf(q) + 1;
    const st = fa[q.id];
    const mark = st ? (st.correct ? '✓ 答对' : '✗ 答错') : '未作答';
    el.innerHTML = `${q.question.slice(0, 56)}<em>主库第 ${pos} 题 · ${TYPE_NAME[q.type] || q.type} · 收藏夹${mark}</em>`;
    el.onclick = () => {
      const idx = favs.indexOf(q);
      session = {bankId: b.id, ids: favs.map(x => x.id), index: idx, mode: 'fav', scope: FAV_SCOPE};
      closeFav(); go('practice'); renderPractice(); scrollToCard();
    };
    list.appendChild(el);
  });
  $('#fav-sheet').classList.remove('hidden');
}

function closeFav() { $('#fav-sheet').classList.add('hidden'); }

function startFavPractice() {
  const b = bank(); if (!b) return;
  const favs = b.questions.filter(q => state.favorites[q.id]);
  if (!favs.length) { toast('还没有收藏的题'); return; }
  const fa = answersOf(FAV_SCOPE);
  let start = favs.findIndex(q => !fa[q.id]);
  if (start < 0) start = 0;
  session = {bankId: b.id, ids: favs.map(q => q.id), index: start, mode: 'fav', scope: FAV_SCOPE};
  closeFav();
  go('practice');
  renderPractice();
  scrollToCard();
}

function restorePrev() {
  const raw = Store.get(LS_PREV);
  if (!raw) { toast('没有可恢复的记录'); return; }
  let prev;
  try { prev = JSON.parse(raw); } catch (e) { toast('快照损坏'); return; }
  const n = answerCount(prev.answers);
  if (!n) { toast('上次快照里没有作答记录'); return; }
  askConfirm(`恢复上次的作答记录（${n} 条）？会覆盖当前的作答记录，题库不动。`, () => {
    state.answers = prev.answers || {};
    state.progress = prev.progress || {};
    state.favorites = prev.favorites || {};
    if (prev.stats) state.stats = prev.stats;
    if (prev.today) state.today = prev.today;
    save(); renderAll();
    if (session) renderPractice();
    toast('已恢复 ' + n + ' 条作答记录');
  });
}

function openBankSheet() {
  const list = $('#bank-list'); list.innerHTML = '';
  $('#bank-sheet-sub').textContent = `共 ${state.banks.length} 个题库 · 点一行切换`;
  const delBtn = $('#btn-del-bank');
  if (delBtn) {
    const cur = bank();
    delBtn.textContent = cur ? `删除当前题库「${cur.name}」` : '删除当前题库';
  }
  state.banks.forEach(b => {
    const el = document.createElement('button');
    el.className = 'bank-item' + (b.id === state.activeBankId ? ' on' : '');
    el.innerHTML = `<span class="bank-name">${b.name}</span><em>${b.questions.length} 题 · ${bankPct(b).pct}%${b.id === state.activeBankId ? ' · 当前' : ''}</em>`;
    el.onclick = () => {
      state.activeBankId = b.id;
      save();
      $('#bank-sheet').classList.add('hidden');
      renderAll();
      toast('已切换到「' + b.name + '」');
    };
    const del = document.createElement('button');
    del.className = 'bank-del';
    del.textContent = '删';
    del.onclick = (ev) => {
      ev.stopPropagation();
      askConfirm(`删除题库「${b.name}」（${b.questions.length} 题）？`, () => deleteBank(b.id));
    };
    const ren = document.createElement('button');
    ren.className = 'bank-edit';
    ren.textContent = '改名';
    ren.onclick = (ev) => {
      ev.stopPropagation();
      askRename(b);
    };
    el.appendChild(ren);
    el.appendChild(del);
    list.appendChild(el);
  });
  $('#bank-sheet').classList.remove('hidden');
}

/** 直接回到上次做到的那道题 */
function resumePractice() {
  const b = bank();
  if (!b || !b.questions.length) { go('setup'); return; }
  const qs = b.questions;
  let idx = 0;
  const lp = state.lastPos;
  if (lp && lp.bankId === b.id) {
    const i = qs.findIndex(q => q.id === lp.qid);
    if (i >= 0) idx = i;
  }
  session = {bankId: b.id, ids: qs.map(q => q.id), index: idx, mode: (state.settings.lastMode || 'ordered')};
  go('practice');
  renderPractice();
  scrollToCard();
}

function bindSwipe() {
  const el = $('#screen-practice');
  let sx = 0, sy = 0, st = 0, active = false;

  el.addEventListener('touchstart', e => {
    if (!state.settings || state.settings.swipe === false) { active = false; return; }
    if (!e.touches || e.touches.length !== 1) { active = false; return; }
    const t = e.touches[0];
    sx = t.clientX; sy = t.clientY; st = Date.now(); active = true;
  }, {passive: true});

  el.addEventListener('touchend', e => {
    if (!active) return;
    active = false;
    const t = (e.changedTouches && e.changedTouches[0]);
    if (!t) return;
    const dx = t.clientX - sx;
    const dy = t.clientY - sy;
    const dt = Date.now() - st;
    const adx = Math.abs(dx), ady = Math.abs(dy);
    if (dt > 1200) return;                 // 太慢当成拖动/滚动
    if (adx > ady * 1.15) {                // 偏水平才算切题
      const fastFlick = adx >= 26 && dt < 260;   // 快速轻扫
      const longEnough = adx >= 40;              // 正常滑动
      if (fastFlick || longEnough) move(dx < 0 ? 1 : -1);
    }
  }, {passive: true});
}

function startWrongReview() {
  const b = bank(); if (!b) return;
  const ids = wrongList(b.id);
  if (!ids.length) { toast('当前题库还没有错题'); return; }
  session = {bankId: b.id, ids: ids, index: 0, mode: 'wrong', scope: WRONG_SCOPE};
  go('practice'); renderPractice(); scrollToCard();
}

function renderHabits() {
  $$('[data-habit]').forEach(el => el.classList.toggle('on', !!state.settings[el.dataset.habit]));
  $$('#vibrate-row .chip').forEach(el => el.classList.toggle('on', vibLevel() === el.dataset.vib));
  $$('#wrongout-row .chip').forEach(el => el.classList.toggle('on', Number(el.dataset.wrongout) === Number(state.settings.wrongOut || 0)));
}

/* ---------- 我的页折叠 ---------- */
const VIB_NAME = {off:'关', weak:'弱', mid:'中', strong:'强'};
const QSIZE_NAME = {small:'小', standard:'标准', large:'大', xlarge:'特大'};
const THEME_NAME = {dark:'深色', white:'白色', green:'绿色', blue:'蓝色', red:'红色', purple:'紫色'};
function bindCollapsibles() {
  $$('#screen-me .card.coll').forEach(card => {
    const key = card.dataset.card;
    const open = !!(state.settings.meOpen || {})[key];
    card.classList.toggle('open', open);
    const head = card.querySelector('.coll-head');
    if (!head) return;
    head.onclick = () => {
      const on = !card.classList.contains('open');
      card.classList.toggle('open', on);
      state.settings.meOpen = state.settings.meOpen || {};
      state.settings.meOpen[key] = on;
      save();
      if (on) renderMeSummaries();
    };
  });
}
function renderMeSummaries() {
  const set = (k, t) => {
    const el = document.querySelector('.card.coll[data-card="' + k + '"] .coll-sum');
    if (el) el.textContent = t;
  };
  set('habit', `震动 ${VIB_NAME[vibLevel()] || '中'} · 错题${state.settings.wrongOut ? '连对 ' + state.settings.wrongOut + ' 次移出' : '不移出'}`);
  const st = $('#study-time');
  const avg = st ? String(st.textContent || '').split('·')[0].trim() : '';
  set('data', avg || '用时 / 错因 / 复习');
  set('look', `${THEME_NAME[state.settings.theme || 'dark'] || '深色'} · ${QSIZE_NAME[state.settings.qSize] || '标准'}字号`);
  set('ai', aiReady() ? '已配置 · ' + (state.settings.ai || {}).model : '未配置');
  set('tools', `${(state.banks || []).length} 个题库`);
  set('about', 'v' + APP_VER + ' · GitHub');
}


/* ---------- 复习节奏（简化 SRS） ---------- */
function dateStr(d) {
  return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
}
function dayStr(offsetDays) {
  const d = new Date();
  d.setDate(d.getDate() + (offsetDays || 0));
  return dateStr(d);
}
/** 答对：间隔按 1 → 3 → 7 → 18 → 45 天递增；答错：今天重新排队 */
function srsUpdate(st, correct) {
  if (!correct) { st.iv = 1; st.due = dayStr(0); return; }
  const prev = st.iv || 1;
  st.iv = (st.n <= 1) ? 1 : Math.min(60, Math.max(prev + 1, Math.round(prev * 2.5)));
  st.due = dayStr(st.iv);
}
/** 老数据补 due：最后一次作答 + 1 天到期 */
function backfillDue() {
  try {
    Object.keys(state.stats || {}).forEach(bid => {
      const m = state.stats[bid] || {};
      Object.keys(m).forEach(qid => {
        const s = m[qid];
        if (!s || !s.n || s.due) return;
        s.iv = 1;
        s.due = dateStr(new Date((s.ts || Date.now()) + 86400000));
      });
    });
  } catch (e) {}
}

function dueList(bid) {
  const b = state.banks.find(x => x.id === bid);
  if (!b) return [];
  const st = state.stats[bid] || {}, t = dayStr(0);
  return b.questions.filter(q => { const s = st[q.id]; return s && s.due && s.due <= t; }).map(q => q.id);
}
function startDueReview() {
  const b = bank(); if (!b) return;
  const ids = dueList(b.id);
  if (!ids.length) { toast('今天没有到期的复习题'); return; }
  session = {bankId: b.id, ids: ids.slice(), index: 0, mode: 'ordered', scope: b.id, combo: 0};
  go('practice'); renderPractice();
  toast(`本次复习 ${ids.length} 题`);
}

/* ---------- 完成度地图 ---------- */
/** 首页签名条带：整库压成 100 段，取该段平均「记忆温度」 */
function renderHeatStrip(b) {
  const strip = $('#heat-strip');
  if (!strip || !b || !b.questions.length) return;
  const qs = b.questions, n = qs.length, SEG = 100;
  const key = b.id + '|' + n + '|' + dayStr(0);
  if (strip.dataset.key === key) return;
  strip.dataset.key = key;
  const st = state.stats[b.id] || {};
  const today = new Date(dayStr(0) + 'T00:00:00').getTime();
  const per = n / SEG;
  let html = '';
  for (let s = 0; s < SEG; s++) {
    const a2 = Math.floor(s * per), z = Math.min(n, Math.floor((s + 1) * per));
    let sum = 0, cnt = 0;
    for (let i = a2; i < z; i++) {
      const s2 = st[qs[i].id];
      if (!s2 || !s2.n) continue;
      const age = Math.max(0, (today - new Date(dateStr(new Date(s2.ts || Date.now())) + 'T00:00:00').getTime()) / 86400000);
      const iv = Math.max(1, s2.iv || 3);
      sum += Math.max(0, Math.min(1, 1 - age / iv)); cnt++;
    }
    let cls = '';
    if (cnt) {
      const temp = sum / cnt;
      cls = temp > 0.8 ? 'hot' : temp >= 0.55 ? 'warm' : temp >= 0.25 ? 'cool' : 'cold';
    }
    html += '<i class="' + cls + '"></i>';
  }
  strip.innerHTML = html;
}

/** 把题库画成温度格子（首页与弹层共用） */
function fillMap(grid, b) {
  const st = state.stats[b.id] || {}, ans = state.answers[b.id] || {};
  grid.innerHTML = '';
  const frag = document.createDocumentFragment();
  const today = new Date(dayStr(0) + 'T00:00:00').getTime();
  const cnt = {hot: 0, warm: 0, cool: 0, cold: 0, wrong: 0, none: 0};
  b.questions.forEach((q, i) => {
    const el = document.createElement('button');
    const s2 = st[q.id], a = ans[q.id];
    let cls = 'map-cell';
    let tip = `第 ${i + 1} 题`;
    if (s2 && s2.n > 0) {
      const last = new Date(dayStr(0) + 'T00:00:00');
      const lastTs = new Date(s2.ts || Date.now());
      const lastDay = new Date(dateStr(lastTs) + 'T00:00:00').getTime();
      const age = Math.max(0, (today - lastDay) / 86400000);      // 距上次作答天数
      const iv = Math.max(1, s2.iv || 3);                         // 它该保温多久
      const temp = Math.max(0, Math.min(1, 1 - age / iv));        // 1 = 刚答过，0 = 早该复习
      if (temp > 0.8) { cls += ' t-hot'; cnt.hot++; }
      else if (temp >= 0.55) { cls += ' t-warm'; cnt.warm++; }
      else if (temp >= 0.25) { cls += ' t-cool'; cnt.cool++; }
      else { cls += ' t-cold'; cnt.cold++; }
      if (a && !a.correct) { cls += ' is-wrong'; cnt.wrong++; }
      tip = `第 ${i + 1} 题 · ${age < 1 ? '今天做过' : Math.round(age) + ' 天前'} · ${temp >= 0.25 ? '记忆还热' : '该复习了'}`;
    } else {
      cnt.none++;
    }
    el.className = cls;
    el.dataset.idx = i;
    el.title = tip;
    frag.appendChild(el);
  });
  grid.appendChild(frag);
  return cnt;
}

function mapSummary(cnt) {
  return `热 ${cnt.hot} · 温 ${cnt.warm} · 凉 ${cnt.cool} · 该复习 ${cnt.cold} · 未做 ${cnt.none}` +
    (cnt.wrong ? ` · 答错 ${cnt.wrong}` : '');
}

function openMap() {
  const b = bank(); if (!b) return;
  const cnt = fillMap($('#map-grid'), b);
  $('#map-sub').textContent = mapSummary(cnt);
  $('#map-sheet').classList.remove('hidden');
}
function startAt(idx) {
  const b = bank(); if (!b) return;
  $('#map-sheet').classList.add('hidden');
  session = {bankId: b.id, ids: b.questions.map(q => q.id), index: Math.max(0, Math.min(idx, b.questions.length - 1)), mode: 'ordered', combo: 0};
  go('practice'); renderPractice();
}

/* ---------- 补全解析（AI 闭环） ---------- */
const FIX_BATCH = 20;
function missingAnalysis() {
  const b = bank(); if (!b) return [];
  return b.questions.filter(q => !q.analysis || !String(q.analysis).trim());
}
function openFix() {
  const miss = missingAnalysis();
  if (!miss.length) { toast('这个题库的解析是全的'); return; }
  $('#fix-sub').textContent = `缺解析 ${miss.length} 题 · 从第 ${miss[0].number || 1} 题起，每批 20 题`;
  $('#fix-input').value = '';
  $('#fix-sheet').classList.remove('hidden');
}
function fixPromptText() {
  const miss = missingAnalysis().slice(0, FIX_BATCH);
  const items = miss.map(q => {
    const opts = (q.options || []).map(o => o.key + '.' + o.text).join(' | ');
    return `第${q.number || '?'}题（${TYPE_NAME[q.type] || q.type}）：${q.question}` +
      (opts ? `\n选项：${opts}` : '') +
      `\n正确答案：${(q.answer || []).join('、') || '见题干'}`;
  });
  return `你是题库解析撰写助手。为下面 ${miss.length} 道题各写一段 60–150 字的中文解析：说明正确答案为什么对，必要时点出易错点。\n\n只输出 JSON 数组，不要任何解释、不要 markdown 代码块：\n[{"number":"题号","analysis":"解析正文"}]\n\n题目：\n${items.join('\n\n')}`;
}
function applyAnalysis(raw) {
  raw = String(raw || '').trim();
  if (!raw) return 0;
  let arr = null;
  try {
    const m = raw.match(/\[[\s\S]*\]/);
    arr = JSON.parse(m ? m[0] : raw);
  } catch (e) { return -1; }
  if (!Array.isArray(arr)) return -1;
  const b = bank(); if (!b) return 0;
  const byNum = {}, byQ = {};
  b.questions.forEach(q => {
    if (q.number) byNum[String(q.number).trim()] = q;
    byQ[String(q.question || '').slice(0, 20)] = q;
  });
  let n = 0;
  arr.forEach(it => {
    if (!it || !it.analysis) return;
    const key = it.number != null ? String(it.number).trim() : '';
    const q = (key && byNum[key]) || byQ[String(it.question || '').slice(0, 20)];
    if (q) { q.analysis = String(it.analysis).trim(); n++; }
  });
  return n;
}
function mergeAnalysis() {
  const raw = ($('#fix-input').value || '').trim();
  if (!raw) { toast('先粘贴 AI 返回的 JSON'); return; }
  const n = applyAnalysis(raw);
  if (n < 0) { toast('JSON 解析失败'); return; }
  if (!n) { toast('没匹配上题目（检查 number 是否与题库一致）'); return; }
  saveBanks(); save(); renderSetup();
  $('#fix-sheet').classList.add('hidden');
  toast(`已补全 ${n} 题解析`);
}

/* ---------- 内置 AI 通道（OpenAI 兼容） ---------- */
function openExternal(url) {
  try {
    if (window.NativeUI && window.NativeUI.openUrl) { window.NativeUI.openUrl(url); return; }
  } catch (e) {}
  const w = window.open(url, '_blank');
  if (!w) { try { fallbackCopy(url); } catch (e) {} toast('链接已复制，用浏览器打开'); }
}

function aiConf() { return state.settings.ai || {}; }
function aiReady() { const c = aiConf(); return !!(c.base && c.key && c.model); }
function aiChat(messages, opts) {
  const c = aiConf();
  if (!aiReady()) return Promise.reject(new Error('还没配置 AI 接口'));
  const url = String(c.base).replace(/\/+$/, '') + '/chat/completions';
  const body = {model: c.model, messages: messages, temperature: 0.2};
  if (opts) for (const k in opts) body[k] = opts[k];
  return fetch(url, {
    method: 'POST',
    headers: {'Content-Type': 'application/json', 'Authorization': 'Bearer ' + c.key},
    body: JSON.stringify(body)
  }).then(res => {
    if (!res.ok) return res.text().then(t => Promise.reject(new Error('HTTP ' + res.status + ' ' + String(t).slice(0, 120))));
    return res.json();
  }).then(j => {
    const ch = (j.choices && j.choices[0]) || {};
    const txt = (ch.message && ch.message.content) || ch.text || '';
    if (!txt) throw new Error('返回内容为空');
    return txt;
  });
}
function renderAI() {
  const c = aiConf();
  const base = $('#ai-base'), key = $('#ai-key'), model = $('#ai-model'), st = $('#ai-status');
  if (!base) return;
  if (document.activeElement !== base) base.value = c.base || '';
  if (document.activeElement !== key) key.value = c.key || '';
  if (document.activeElement !== model) model.value = c.model || '';
  st.textContent = aiReady()
    ? `已配置 · ${c.model} · 解析和举一反三都走这个接口`
    : '未配置（不填也能用，但解析/举一反三要手动复制提示词）';
}
function saveAI() {
  const c = {base: $('#ai-base').value.trim(), key: $('#ai-key').value.trim(), model: $('#ai-model').value.trim()};
  state.settings.ai = c;
  save(); renderAI();
  toast(aiReady() ? '已保存 · AI 可用' : '已保存（信息不全，暂不可用）');
}
function testAI() {
  saveAI();
  if (!aiReady()) { toast('先把地址 / Key / 模型填全'); return; }
  const st = $('#ai-status');
  st.textContent = '测试中…';
  aiChat([{role:'user', content:'只回复两个字：正常'}]).then(t => {
    st.textContent = '连接正常 · ' + String(t).trim().slice(0, 40);
    toast('连接正常');
  }).catch(e => {
    st.textContent = '连接失败：' + e.message;
    toast('连接失败：' + e.message);
  });
}
async function aiFillAnalysis() {
  if (!aiReady()) { toast('先在「我的 → AI 接口」里填地址和 Key'); return; }
  const st = $('#fix-status');
  let done = 0, rounds = 0, miss = 0;
  st.textContent = '准备中…';
  while (rounds < 80) {
    const left = missingAnalysis();
    if (!left.length) break;
    rounds++;
    st.textContent = `AI 生成中… 第 ${rounds} 批 · 已完成 ${done} 题 · 还剩 ${left.length} 题`;
    try {
      const txt = await aiChat([{role:'user', content: fixPromptText()}]);
      const n = applyAnalysis(txt);
      if (n > 0) {
        done += n; miss = 0;
        saveBanks(); renderSetup();
      } else {
        miss++;
        if (miss >= 2) { st.textContent = `AI 连续 ${miss} 次没解析出题目，已停止`; toast('AI 返回格式不对，换个模型试试'); return; }
      }
    } catch (e) {
      st.textContent = '出错：' + e.message;
      toast('AI 出错：' + e.message);
      return;
    }
  }
  save();
  st.textContent = done ? `完成 · 本轮补了 ${done} 题解析（已保存）` : '没有需要补的解析';
  toast(done ? `已补全 ${done} 题解析` : '解析已经是全的');
}

/* ---------- 变式题（AI 提示词闭环） ---------- */
function openVar() {
  const q = curQ();
  if (!q || !session) { toast('先打开一道题'); return; }
  const b = state.banks.find(x => x.id === session.bankId);
  $('#var-sub').textContent = `依据第 ${q.number || '?'} 题 · 加入「${b ? b.name : '当前题库'}」末尾`;
  $('#var-input').value = '';
  $('#var-sheet').classList.remove('hidden');
}
function varPromptText() {
  const q = curQ(); if (!q) return '';
  const opts = (q.options || []).map(o => o.key + '.' + o.text).join(' | ');
  return `你是命题助手。请依据下面这道题，另出 3 道考查同一知识点、但换情境或换问法的题，难度相当，不要照抄原题干。

原题（第 ${q.number || '?'} 题，${TYPE_NAME[q.type] || q.type}）：
${q.question}${opts ? '\n选项：' + opts : ''}
正确答案：${(q.answer || []).join('、')}

输出要求：
1. 只输出 JSON 数组，不要解释、不要 markdown 代码块
2. 每项字段：question（题干）、type（SINGLE / MULTIPLE / JUDGE）、options（单选多选必填，形如 [{"key":"A","text":"..."}]；判断题不要给 options）、answer（选项 key 数组；判断题写 "正确" 或 "错误"）、analysis（60-120 字解析，说明为什么对、易错在哪）
3. 中文，题干不要带题号，不要重复原题

示例：
[{"question":"...","type":"JUDGE","answer":["正确"],"analysis":"..."}]`;
}
function applyVariants(raw) {
  raw = String(raw || '').trim();
  if (!raw) return 0;
  let arr = null;
  try {
    const m = raw.match(/\[[\s\S]*\]/);
    arr = JSON.parse(m ? m[0] : raw);
  } catch (e) { return -1; }
  if (!Array.isArray(arr) || !arr.length) return -1;
  const b = state.banks.find(x => x.id === session.bankId); if (!b) return 0;
  const src = curQ();
  let maxN = 0;
  b.questions.forEach(x => { const n = parseInt(x.number, 10); if (n > maxN) maxN = n; });
  let n = 0;
  arr.forEach(it => {
    if (!it || !it.question) return;
    const q = normalizeQ(it);
    if (!q.question) return;
    if (q.type !== 'SHORT' && (!q.answer || !q.answer.length)) return;
    q.id = uid();
    q.number = String(++maxN);
    if (src) q.variantOf = src.id;
    b.questions.push(q);
    n++;
  });
  return n;
}
function mergeVariants() {
  const raw = ($('#var-input').value || '').trim();
  if (!raw) { toast('先粘贴 AI 返回的 JSON'); return; }
  const n = applyVariants(raw);
  if (n < 0) { toast('JSON 解析失败'); return; }
  if (!n) { toast('没解析出有效题目（检查 question / answer）'); return; }
  saveBanks(); save(); renderSetup();
  $('#var-sheet').classList.add('hidden');
  toast(`已加入 ${n} 道变式题 · 在题库末尾`);
}
/* ---------- 单题 AI 解析（生成后可选择是否保存） ---------- */
/* ---------- 删除当前题 ---------- */
function deleteCurrentQuestion() {
  const q = curQ();
  if (!q || !session) { toast('先打开一道题'); return; }
  const b = state.banks.find(x => x.id === session.bankId);
  if (!b) return;
  const num = q.number || '?';
  askConfirm(`删除第 ${num} 题？题目和它的作答记录都会消失，不能恢复。`, () => {
    const idx = b.questions.findIndex(x => x.id === q.id);
    if (idx >= 0) b.questions.splice(idx, 1);
    Object.keys(state.answers || {}).forEach(k => { if (state.answers[k]) delete state.answers[k][q.id]; });
    Object.keys(state.favorites || {}).forEach(k => { if (state.favorites[k]) delete state.favorites[k][q.id]; });
    if (state.stats[b.id]) delete state.stats[b.id][q.id];
    if (session) {
      session.ids = (session.ids || []).filter(id => id !== q.id);
      if (!session.ids.length) session = null;
      else if (session.index >= session.ids.length) session.index = session.ids.length - 1;
    }
    if (idx >= 0 && (state.progress[b.id] || 0) > idx) state.progress[b.id] = Math.max(0, state.progress[b.id] - 1);
    saveBanks(); save();
    $('#qedit-sheet').classList.add('hidden');
    if (session) { renderPractice(); renderSetup(); toast('已删除本题'); }
    else { go('setup'); toast('题库空了，换个题库吧'); }
  });
}

function aiAnalysisPrompt(q) {
  const opts = (q.options || []).map(o => o.key + '. ' + o.text).join('\n');
  return `请为下面这道题写一段 60–150 字的中文解析：先说正确答案为什么对，再点出易错点或常见干扰项。只输出解析正文，不要标题、不要 markdown、不要重复题干。\n\n题型：${TYPE_NAME[q.type] || q.type}\n题干：${q.question}${opts ? '\n选项：\n' + opts : ''}\n正确答案：${(q.answer || []).join('、') || '（见题干）'}`;
}
async function aiMakeAnalysis() {
  const q = curQ();
  if (!q || !session) return;
  if (!aiReady()) { toast('先在「我的 → AI 接口」里填地址和 Key'); go('me'); return; }
  if (ui.aiLoading) return;
  ui.aiLoading = true;
  const btn = $('#btn-ai-ana');
  if (btn) { btn.textContent = 'AI 正在写…'; btn.disabled = true; }
  try {
    const txt = await aiChat([
      {role: 'system', content: '你是一个学习辅导助手，负责为题目撰写简洁、准确的中文解析。'},
      {role: 'user', content: aiAnalysisPrompt(q)}
    ]);
    const clean = String(txt).trim().replace(/^```[a-z]*\s*/i, '').replace(/```$/, '').slice(0, 800).trim();
    if (!clean) { toast('AI 返回为空，再试一次'); return; }
    ui.aiDraft = {qid: q.id, text: clean};
  } catch (e) {
    toast('AI 出错：' + e.message);
  } finally {
    ui.aiLoading = false;
    renderPractice();
  }
}
function aiSaveAnalysis() {
  const d = ui.aiDraft; if (!d) return;
  const q = curQ();
  if (!q || q.id !== d.qid) { ui.aiDraft = null; renderPractice(); return; }
  q.analysis = d.text;
  ui.aiDraft = null;
  saveBanks(); save();
  renderPractice();
  toast('解析已保存 · 下次打开就在');
}
function aiDiscardAnalysis() {
  ui.aiDraft = null;
  renderPractice();
  toast('已丢弃，没有保存');
}

async function aiVariants() {
  const q = curQ();
  if (!q || !session) { toast('先打开一道题'); return; }
  if (!aiReady()) { openVar(); toast('先用「AI 接口」配好 Key，或复制提示词手动跑'); return; }
  const btn = $('#btn-make-var');
  const old = btn ? btn.textContent : '';
  if (btn) { btn.textContent = 'AI 正在出题…'; btn.disabled = true; }
  try {
    const txt = await aiChat([{role:'user', content: varPromptText()}]);
    const n = applyVariants(txt);
    if (n > 0) {
      saveBanks(); save(); renderSetup();
      toast(`已加入 ${n} 道变式题 · 在题库末尾`);
    } else {
      toast('AI 返回的格式不对，换个模型再试');
    }
  } catch (e) {
    toast('AI 出错：' + e.message);
  }
  if (btn) { btn.textContent = old; btn.disabled = false; }
}

/* ---------- 音效（Web Audio，无音频文件） ---------- */
let actx = null;
function sfx(kind) {
  if (!state.settings || state.settings.sound === false) return;
  try {
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return;
    if (!actx) actx = new AC();
    if (actx.state === 'suspended') actx.resume();
    const play = (freq, start, dur, type, gain) => {
      const o = actx.createOscillator(), g = actx.createGain(), t0 = actx.currentTime + start;
      o.type = type || 'sine'; o.frequency.value = freq;
      g.gain.setValueAtTime(0.0001, t0);
      g.gain.linearRampToValueAtTime(gain == null ? 0.16 : gain, t0 + 0.012);
      g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
      o.connect(g); g.connect(actx.destination);
      o.start(t0); o.stop(t0 + dur + 0.05);
    };
    if (kind === 'ok') { play(880, 0, 0.10, 'sine', 0.15); play(1320, 0.055, 0.13, 'sine', 0.10); }
    else { play(190, 0, 0.15, 'square', 0.09); play(120, 0.075, 0.20, 'sawtooth', 0.06); }
  } catch (e) {}
}

/* ---------- 学习数据汇总 ---------- */
function renderStudy() {
  const lineT = $('#study-time'), lineC = $('#study-cause'), lineD = $('#study-due');
  if (!lineT) return;
  let ms = 0, cnt = 0;
  const causes = {unknown: 0, misread: 0, guess: 0};
  Object.keys(state.stats || {}).forEach(bid => {
    const m = state.stats[bid] || {};
    Object.keys(m).forEach(qid => {
      const s = m[qid]; if (!s) return;
      if (s.ms && s.tn) { ms += s.ms; cnt += s.tn; }
      if (s.cause) Object.keys(causes).forEach(k => { causes[k] += s.cause[k] || 0; });
    });
  });
  lineT.textContent = cnt ? `平均每题 ${(ms / cnt / 1000).toFixed(1)} 秒 · 已计时 ${cnt} 次` : '平均每题 —（答几题就有数据）';
  const total = causes.unknown + causes.misread + causes.guess;
  lineC.textContent = total
    ? `错因分布：不会 ${Math.round(causes.unknown / total * 100)}% · 看错题 ${Math.round(causes.misread / total * 100)}% · 蒙的 ${Math.round(causes.guess / total * 100)}%`
    : '错因分布：— （答错时可选原因）';
  const b = bank();
  if (b) {
    const t = dayStr(0);
    const st = state.stats[b.id] || {};
    let todayDue = 0, overdue = 0;
    b.questions.forEach(q => {
      const s = st[q.id]; if (!s || !s.due) return;
      if (s.due <= t) { todayDue++; if (s.due < t) overdue++; }
    });
    let lucky = 0;
    Object.keys(st).forEach(qid => { const s2 = st[qid]; if (s2 && s2.lucky) lucky += s2.lucky; });
    lineD.textContent = `待复习：今日到期 ${todayDue} 题${overdue ? `（其中逾期 ${overdue} 题）` : ''}` + (lucky ? ` · 侥幸过 ${lucky} 次` : '');
  }
  renderHesitation();
}

/** 最近几十题的耗时曲线 */
function renderHesitation() {
  const wrap = $('#study-hes-wrap'), svg = $('#study-hes'), label = $('#study-hes-label');
  if (!wrap || !svg) return;
  const on = state.settings.hesitation !== false;
  const rs = (state.recent || []).slice(-30);
  wrap.classList.toggle('hidden', !on);
  if (!on) return;
  if (rs.length < 3) {
    wrap.classList.add('hidden');
    return;
  }
  const W = 300, H = 60, pad = 4;
  const max = Math.max.apply(null, rs.map(r => r.ms)) || 1;
  const min = Math.min.apply(null, rs.map(r => r.ms));
  const span = Math.max(1, max - min);
  const stepX = (W - pad * 2) / Math.max(1, rs.length - 1);
  const pts = rs.map((r, i) => {
    const x = pad + i * stepX;
    const y = H - pad - ((r.ms - min) / span) * (H - pad * 2);
    return {x: x, y: y, ok: r.ok};
  });
  const line = pts.map(p2 => p2.x.toFixed(1) + ',' + p2.y.toFixed(1)).join(' ');
  const dots = pts.map(p2 => `<circle cx="${p2.x.toFixed(1)}" cy="${p2.y.toFixed(1)}" r="2" fill="${p2.ok ? '#3BC98B' : '#FF6B6B'}"></circle>`).join('');
  const avg = rs.reduce((n, r) => n + r.ms, 0) / rs.length;
  svg.innerHTML = `<polyline points="${line}" fill="none" stroke="#5B8CFF" stroke-width="1.6" stroke-linejoin="round"></polyline>${dots}`;
  const lastAvg = avg / 1000;
  label.textContent = `犹豫曲线 · 最近 ${rs.length} 题 · 平均 ${lastAvg.toFixed(1)} 秒 · 慢 ${(max / 1000).toFixed(1)} 秒 / 快 ${(min / 1000).toFixed(1)} 秒`;
}


/* ---------- 学习记录 ---------- */
function dayStrFromTs(ts) {
  return dateStr(new Date(ts || Date.now()));
}
function renderStats() {
  const b = bank(); if (!b) return;
  const ans = state.answers[b.id] || {};
  const ids = Object.keys(ans);
  let right = 0, wrong = 0;
  ids.forEach(id => { ans[id].correct ? right++ : wrong++; });

  // 1) 概览
  const setTxt = (sel, v) => { const el = $(sel); if (el) el.textContent = v; };
  setTxt('#st-total', String(ids.length));
  setTxt('#st-rate', (right + wrong) ? Math.round(right / (right + wrong) * 100) + '%' : '—');
  setTxt('#st-today', String(state.today.count || 0));
  setTxt('#st-bank', `${b.name} · ${b.questions.length} 题 · 答对 ${right} · 答错 ${wrong}`);

  // 2) 最近 7 天
  const days = [];
  const today = new Date(dayStr(0) + 'T00:00:00');
  for (let i = 6; i >= 0; i--) {
    const d = new Date(today); d.setDate(d.getDate() - i);
    const key = dateStr(d);
    let n = 0;
    ids.forEach(id => { if (dayStrFromTs(ans[id].ts) === key) n++; });
    days.push({key: key, n: n, label: (d.getMonth() + 1) + '/' + d.getDate()});
  }
  const maxN = Math.max.apply(null, days.map(d => d.n)) || 1;
  const week = $('#st-week');
  if (week) {
    week.innerHTML = days.map(d => {
      const h = Math.max(4, Math.round(d.n / maxN * 100));
      return `<div class="wb"><i class="${d.n === maxN && d.n > 0 ? 'hi' : ''}" style="height:${h}%"></i><span>${d.label}</span></div>`;
    }).join('');
  }
  const sum7 = days.reduce((n, d) => n + d.n, 0);
  setTxt('#st-week-sum', `这 7 天共作答 ${sum7} 题 · 平均每天 ${Math.round(sum7 / 7)} 题`);

  // 3) 连续天数
  let streak = 0;
  const byDay = {};
  ids.forEach(id => { const k = dayStrFromTs(ans[id].ts); byDay[k] = (byDay[k] || 0) + 1; });
  for (let i = 0; i < 365; i++) {
    const d = new Date(today); d.setDate(d.getDate() - i);
    if (byDay[dateStr(d)]) streak++;
    else if (i === 0) continue;      // 今天还没做不算断
    else break;
  }
  setTxt('#st-streak', String(streak));

  // 4) 复习队列（今天 / 1-3 天 / 4-7 天 / 7 天以后 / 未安排）
  const st = state.stats[b.id] || {};
  const t0 = dayStr(0);
  const buckets = [0, 0, 0, 0, 0];
  b.questions.forEach(q => {
    const s2 = st[q.id];
    if (!s2 || !s2.due) { if (!s2 || !s2.n) buckets[4]++; return; }
    const diff = Math.round((new Date(s2.due + 'T00:00:00') - new Date(t0 + 'T00:00:00')) / 86400000);
    if (diff <= 0) buckets[0]++;
    else if (diff <= 3) buckets[1]++;
    else if (diff <= 7) buckets[2]++;
    else buckets[3]++;
  });
  const labels = ['今天', '1-3 天', '4-7 天', '更久', '未安排'];
  const dueBars = $('#st-due-bars');
  if (dueBars) {
    dueBars.innerHTML = buckets.map((n, i) =>
      `<div class="db ${i === 0 ? 'now' : ''}"><b>${n}</b><i></i><span>${labels[i]}</span></div>`).join('');
  }
  setTxt('#st-due', buckets[0] ? `今天有 ${buckets[0]} 题到期，点首页「继续练习」前先过一遍` : '今天没有到期的题，明天见');

  // 5) 错因
  const causes = {unknown: 0, misread: 0, guess: 0};
  Object.keys(state.stats || {}).forEach(bid => {
    const m = state.stats[bid] || {};
    Object.keys(m).forEach(qid => {
      const s2 = m[qid]; if (!s2 || !s2.cause) return;
      Object.keys(causes).forEach(k => { causes[k] += s2.cause[k] || 0; });
    });
  });
  const cTot = causes.unknown + causes.misread + causes.guess;
  const causeBox = $('#st-cause');
  if (causeBox) {
    if (!cTot) {
      causeBox.innerHTML = '<div class="muted small">还没有错因数据 —— 答错时点一下「不会 / 看错题 / 蒙的」就会统计在这里</div>';
    } else {
      const names = {unknown: '不会', misread: '看错题', guess: '蒙的'};
      causeBox.innerHTML = Object.keys(causes).map(k => {
        const pct = Math.round(causes[k] / cTot * 100);
        return `<div class="cb"><span>${names[k]}</span><div class="track"><i style="width:${pct}%"></i></div><em>${pct}%</em></div>`;
      }).join('');
    }
  }

  // 6) 最近作答
  const recent = ids.map(id => ({id: id, t: ans[id]})).sort((x, y) => (y.t.ts || 0) - (x.t.ts || 0)).slice(0, 20);
  const box = $('#st-recent');
  if (box) {
    if (!recent.length) {
      box.innerHTML = '<div class="muted small">还没有作答记录，去练几题吧</div>';
    } else {
      box.innerHTML = recent.map(r => {
        const q = b.questions.find(x => x.id === r.id);
        if (!q) return '';
        const pos = b.questions.indexOf(q) + 1;
        const sq = String(q.question || '').replace(/\s+/g, ' ').slice(0, 40);
        return `<div class="rec-item"><i class="dotmark ${r.t.correct ? 'ok' : 'bad'}"></i>` +
          `<span class="txt">${pos}. ${sq}</span><span class="when">${relTime(r.t.ts)}</span></div>`;
      }).join('');
    }
  }
  setTxt('#st-recent-sum', `共 ${ids.length} 条`);
}

function relTime(ts) {
  if (!ts) return '';
  const d = Math.floor((Date.now() - ts) / 1000);
  if (d < 60) return '刚刚';
  if (d < 3600) return Math.floor(d / 60) + ' 分钟前';
  if (d < 86400) return Math.floor(d / 3600) + ' 小时前';
  if (d < 86400 * 7) return Math.floor(d / 86400) + ' 天前';
  return dayStrFromTs(ts).slice(5);
}

function renderAll() { renderHome(); renderSetup(); renderHabits(); renderStudy(); renderAI(); renderMeSummaries(); }

/** 23 点后第一次打开，弹一句 */
function maybeNight() {
  try {
    const h = new Date().getHours();
    if (h < 23 && h >= 5) return;
    const key = 'chenggrind_night_' + dayStr(0);
    if (localStorage.getItem(key)) return;
    localStorage.setItem(key, '1');
    setTimeout(() => {
      const pop = $('#night-pop');
      if (pop) pop.classList.remove('hidden');
    }, 600);
  } catch (e) {}
}

let toastTimer = null;
function toast(msg) {
  let el = $('#toast');
  if (!el) {
    el = document.createElement('div');
    el.id = 'toast';
    el.style.cssText = 'position:fixed;left:50%;transform:translateX(-50%);bottom:110px;background:#22304A;color:#E6ECF7;padding:10px 18px;border-radius:999px;font-size:14px;z-index:99;border:1px solid #2C3E63;opacity:0;transition:opacity .2s';
    document.body.appendChild(el);
  }
  el.textContent = msg; el.style.opacity = '1';
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.style.opacity = '0', 1600);
}

boot();