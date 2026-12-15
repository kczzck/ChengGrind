/* ChengGrind · 本地离线刷题 App
 * 答题逻辑：单选/判断点选即判；多选/简答手动提交；本题重练/整库重练当场生效。
 */
const APP_VER = '2.7.1';
const LS_KEY = 'chenggrind_state_v1';
const LEGACY_KEYS = ['shiroha_new_state_v1'];
const LS_BANKS = 'chenggrind_banks_v1';
const LEGACY_BANKS = ['shiroha_banks_backup_v1'];
const FAV_SCOPE = '__fav__';
const WRONG_SCOPE = '__wrong__'; // 错题复习也是独立的一套作答记录，不动主题库
const LS_PREV = 'chenggrind_state_prev_v1';
const LEGACY_PREV = ['shiroha_state_prev_v1']; // 作答记录被清空前的一份快照 // 收藏夹是独立的一套作答状态

/** 存储抽象
 *  · PWA / Safari：window.CGPWAStore（pwa-bridge.js）= IndexedDB 持久化 + 同步内存镜像，
 *    读永远是同步的（异步预载在 boot() 里 await 过），写同时进内存并排队落盘。
 *  · 其它环境保持原逻辑：原生文件桥（Android/iOS WebView）→ localStorage。
 *  需要保证「reload 前数据已落盘」的地方用 Store.flushAsync()。 */
const Store = {
  native: false,
  init() {
    if (window.CGPWAStore) { this.native = false; window.CGPWAStore.init(); return; }
    this.native = !!(window.NativeStore && window.NativeStore.load);
  },
  get(k) {
    if (window.CGPWAStore) return window.CGPWAStore.get(k);
    try { if (this.native) { const v = window.NativeStore.load(k); if (v) return v; } } catch (e) {}
    try { return localStorage.getItem(k) || ''; } catch (e) { return ''; }
  },
  set(k, v) {
    if (window.CGPWAStore) return window.CGPWAStore.set(k, v);
    try { if (this.native && window.NativeStore.save(k, v)) return true; } catch (e) {}
    try { localStorage.setItem(k, v); return true; } catch (e) { return false; }
  },
  del(k) {
    if (window.CGPWAStore) { try { window.CGPWAStore.del(k); } catch (e) {} return; }
    let done = false;
    try { if (this.native && window.NativeStore.remove) done = window.NativeStore.remove(k); } catch (e) {}
    try { if (this.native && !done) window.NativeStore.save(k, ''); } catch (e) {}
    try { localStorage.removeItem(k); } catch (e) {}
  },
  /** PWA：等排队中的写入全部落盘；其它环境没有异步写，直接 resolve */
  flushAsync() {
    return (window.CGPWAStore && window.CGPWAStore.flush) ? window.CGPWAStore.flush() : Promise.resolve();
  }
};

let state = {
  banks: [],            // [{id,name,questions:[{id,number,type,question,options:[{key,text}],answer:[],analysis}]}]
  activeBankId: '',
  answers: {},          // {bankId: {qid: {sel:[], correct:bool, ts}}}
  progress: {},         // 顺序练习的题库下标
  randomRuns: {},       // {bankId: {ids, index, answers}}，随机练习独立于顺序练习
  orderedRuns: {},
  practiceLastMode: {}, // 只记录手动进入的普通练习
  favorites: {},        // {qid:true}
  today: {date:'', count:0},
  settings: {autoNext: true, swipe: true, qSize: 'standard', optSize: 'standard', compact: false, examCount: '20', examOrder: 'shuffle', vibrate: true, vibrateLevel: 'mid', sound: true, combo: true, confidence: true, hesitation: true, wrongOut: 2, negHl: true, chatEmoji: false, ai: {base:'', key:'', model:''}, theme: 'dark', themeHue: 220, customThemeHue: false, qColor: 'default', optColor: 'default', masteryOn: true, reviveOn: true, settleOn: true, sprintOn: true, diagOn: true, pairsOn: true, blind: false, reviveDays: 7},
  stats: {}, notes:{}, journal:{}, plans:{},
  review: {}, reviewLast: {},   // 错题/到期/专项复习的作答记录与上次位置（按 题库::复习类型 存，退出不丢）
  chats: [],
  activeChatId: ''
};

let session = null;     // {bankId, ids:[qid...], index:0, mode:'ordered'|'random'}
let ui = {showAnalysis:false, sheetOpen:false, aiDraft:null, aiLoading:false};

/* ---------- 工具 ---------- */
const $ = s => document.querySelector(s);
const $$ = s => Array.from(document.querySelectorAll(s));
const uid = () => 'q_' + Math.random().toString(36).slice(2, 10);
const todayStr = () => dateStr(new Date()); // 必须用本地日期：toISOString 是 UTC，中国时区会在早上 8 点“换日”
const TYPE_NAME = {SINGLE:'单选题', MULTIPLE:'多选题', JUDGE:'判断题', SHORT:'简答题', BLANK:'填空题', CLOZE:'完形填空'};

function bank() { return state.banks.find(b => b.id === state.activeBankId) || state.banks[0]; }
/** 复习类会话的持久化键：题库 + 复习类型（错题/到期/笔记/专项各存一套，互不串） */
function reviewKey(s) {
  s = s || session;
  return ((s && s.bankId) || state.activeBankId || '') + '::' + ((s && s.title) || '复习');
}
function answersOf(bid, s = session) {
  if (bid === WRONG_SCOPE) {
    const k = reviewKey(s);
    if (!state.review) state.review = {};
    if (!state.review[k]) state.review[k] = {};
    return state.review[k];
  }
  state.answers[bid] = state.answers[bid] || {};
  return state.answers[bid];
}
/** 随机作答只读写当前题库的随机容器，绝不回退到顺序记录。 */
function sessionAnswers(s = session) {
  return s.mode === 'random' ? s.run.answers : answersOf(s.scope || s.bankId, s);
}
function getRandomRun(b) {
  const run = state.randomRuns[b.id];
  return run && Array.isArray(run.ids) && run.ids.length ? run : null;
}
function objectMap(value) {
  return value && typeof value === 'object' && !Array.isArray(value) ? value : {};
}
function repairRandomRuns() {
  state.randomRuns = objectMap(state.randomRuns);
  state.practiceLastMode = objectMap(state.practiceLastMode);
  state.orderedRuns = objectMap(state.orderedRuns);
  const banks = new Map(state.banks.map(b => [b.id, b]));
  for (const bid of Object.keys(state.randomRuns)) {
    const b = banks.get(bid);
    const run = b && getRandomRun(b);
    if (!run) { delete state.randomRuns[bid]; continue; }
    const live = new Set(b.questions.map(q => q.id));
    const seen = new Set();
    const old = run.ids;
    const at = Math.max(0, Math.min(old.length - 1, Number.isInteger(run.index) ? run.index : 0));
    const ids = old.filter(id => {
      if (!live.has(id) || seen.has(id)) return false;
      seen.add(id);
      return true;
    });
    if (!ids.length) { delete state.randomRuns[bid]; continue; }
    const next = old.slice(at).find(id => seen.has(id));
    run.ids = ids;
    run.index = next === undefined ? ids.length - 1 : ids.indexOf(next);
    run.answers = objectMap(run.answers);
    Object.keys(run.answers).forEach(id => { if (!seen.has(id)) delete run.answers[id]; });
  }
}
function randomAnswerCount(runs) {
  return Object.values(objectMap(runs)).reduce((n, run) => n + Object.keys(objectMap(run && run.answers)).length, 0);
}
function wrongList(bid) {
  if (window.Study2) return Study2.wrongIds(bid);
  const b = state.banks.find(x => x.id === bid); const a = state.answers[bid] || {};
  return (b ? b.questions : []).filter(q => a[q.id] && !a[q.id].correct && !a[q.id].cleared).map(q => q.id);
}
function counts(bid) {
  const a = bid===WRONG_SCOPE ? answersOf(bid) : state.answers[bid] || {}; let right = 0, wrong = 0;
  for (const k in a) { if (a[k].correct) right++; else if(!a[k].cleared) wrong++; }
  return {right, wrong, done: Object.keys(a).length};
}

function countIds(a, ids) {
  let right = 0, wrong = 0;
  (ids || []).forEach(id => { const r = a[id]; if (r) { if (r.correct) right++; else wrong++; } });
  return {right, wrong, done: right + wrong};
}

function answerCount(ans) {
  try {
    return Object.keys(ans || {}).reduce((n, k) => n + Object.keys(ans[k] || {}).length, 0);
  } catch (e) { return 0; }
}

let __saveTimer = null, __saveDirty = false;
/** 记录变更：250ms 内的多次作答合并成一次写盘，避免每题全量 JSON + fsync */
function save() {
  __saveDirty = true;
  if (__saveTimer) return;
  __saveTimer = setTimeout(() => { __saveTimer = null; flushSave(); }, 250);
}
function flushSave() {
  if (__saveTimer) { clearTimeout(__saveTimer); __saveTimer = null; }
  if (!__saveDirty) return;
  __saveDirty = false;
  saveNow();
}
window.addEventListener('pagehide', flushSave);
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') flushSave(); });
try { window.flushSave = flushSave; } catch (e) {}

function saveNow() {
  // 只存轻量状态：题库单独存，避免每次作答都重写 1MB+ 的题库导致超配额
  ensureToday();
  try {
    const light = {
      activeBankId: state.activeBankId,
      answers: state.answers,
      progress: state.progress,
      randomRuns: state.randomRuns, orderedRuns: state.orderedRuns, practiceLastMode: state.practiceLastMode,
      favorites: state.favorites,
      today: state.today,
      settings: state.settings,
      stats: state.stats, notes:state.notes, journal:state.journal, plans:state.plans, miss: state.miss || {},
      review: state.review || {}, reviewLast: state.reviewLast || {},
      recent: (state.recent || []).slice(-60),
      activeChatId: state.activeChatId || '',
      chats: (state.chats || []).map(c => ({id:c.id, title:c.title, ts:c.ts, msgs:(c.msgs||[]).slice(-40)})).slice(0, 20)
    };
    // 记录变少（清空/整库重练）之前留一份快照，方便误操作后恢复
    try {
      const prevRaw = Store.get(LS_KEY);
      if (prevRaw) {
        const prev = JSON.parse(prevRaw);
        if (answerCount(prev.answers) > answerCount(light.answers) || randomAnswerCount(prev.randomRuns) > randomAnswerCount(light.randomRuns)) Store.set(LS_PREV, prevRaw);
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

/** 本地日期变了就重置今日计数（App 挂后台过夜也不会串） */
function ensureToday() {
  const d = todayStr();
  if (!state.today || state.today.date !== d) state.today = {date: d, count: 0};
}

/** 迁移完成后的旧文件清理：老 shiroha_* 快照有 600KB+，确认新键都在就删掉 */
function cleanupLegacy() {
  try {
    if (Store.get(LS_KEY) && Store.get(LS_BANKS)) {
      LEGACY_KEYS.concat(LEGACY_BANKS, LEGACY_PREV).forEach(k => { try { Store.del(k); } catch (e) {} });
    }
  } catch (e) {}
}

/** 完整备份对象：题库 + 全部作答记录 + 设置 */
/** 导出/备份用设置副本：AI 接口的 Key 属于凭证，绝不写进导出文件
 *  （base / model 只用于提示用户“该填什么”，Key 一律留空并标记 aiKeyRedacted） */
function settingsForExport() {
  const s = JSON.parse(JSON.stringify(state.settings || {}));
  if (s.ai) {
    const had = !!(s.ai.key && String(s.ai.key).trim());
    s.ai = {base: s.ai.base || '', key: '', model: s.ai.model || ''};
    if (had) s.ai.aiKeyRedacted = true;   // 告诉收件人：这里原本有 Key，被刻意抹掉了
  }
  return s;
}

function backupObject() {
  return {
    app: 'ChengGrind', version: APP_VER, exportedAt: new Date().toISOString(),
    banks: state.banks,
    data: {
      activeBankId: state.activeBankId, answers: state.answers, progress: state.progress,
      randomRuns: state.randomRuns, orderedRuns: state.orderedRuns, practiceLastMode: state.practiceLastMode,
      favorites: state.favorites, today: state.today, settings: settingsForExport(),
      stats: state.stats, notes:state.notes, journal:state.journal, plans:state.plans, miss: state.miss || {}, recent: state.recent, chats: state.chats, activeChatId: state.activeChatId,
      review: state.review || {}, reviewLast: state.reviewLast || {}
    }
  };
}

/** 保存文本文件（iOS：原生 ChengGrindIOSExport 返回 Promise；Android：同步 saveToDownload）
 *  cb(outcome)：{ok:true, where} / {ok:false, cancelled:true} / {ok:false, msg} / null（无原生能力） */
function saveTextFile(name, txt, cb) {
  cb = cb || function () {};
  // PWA（Safari 标签页 / 主屏幕窗口）：系统分享面板（可「存储到文件」）或浏览器下载，
  // 由 pwa-bridge.js 的 CGPWAExport 实现；不再退化成「复制到剪贴板」。
  const PWAX = window.CGPWAExport;
  if (typeof PWAX === 'function') {
    let doneP = false;
    const finishP = o => { if (doneP) return; doneP = true; try { cb(o); } catch (e) { console.log(e); } };
    let retP;
    try { retP = PWAX(name, txt); }
    catch (e) { finishP({ ok: false, msg: (e && e.message) ? e.message : String(e) }); return; }
    Promise.resolve(retP).then(r => {
      if (r === false || r === null) { finishP({ ok: false, cancelled: true }); return; }
      if (r && r.ok === false) { finishP(r.cancelled ? { ok: false, cancelled: true } : { ok: false, msg: r.msg || '导出失败' }); return; }
      const whereP = (typeof r === 'string' && r) ? r : ((r && (r.where || r.path || r.name)) || ('文件 ' + name));
      finishP({ ok: true, where: whereP });
    }, e => finishP({ ok: false, msg: (e && e.message) ? e.message : String(e) }));
    return;
  }
  const IOSX = window.ChengGrindIOSExport;
  if (typeof IOSX === 'function') {
    let done = false;
    const finish = o => { if (done) return; done = true; try { cb(o); } catch (e) { console.log(e); } };
    let ret;
    try { ret = IOSX(name, txt); }
    catch (e) { finish({ ok: false, msg: (e && e.message) ? e.message : String(e) }); return; }
    Promise.resolve(ret).then(r => {
      if (r === false || r === null) { finish({ ok: false, cancelled: true }); return; }
      const where = (typeof r === 'string' && r) ? r : (r && (r.path || r.url || r.name)) || ('文件 App/ChengGrind/' + name);
      finish({ ok: true, where: where });
    }, e => finish({ ok: false, msg: (e && e.message) ? e.message : String(e) }));
    return;
  }
  let where = '';
  try { if (window.NativeUI && window.NativeUI.saveToDownload) where = window.NativeUI.saveToDownload(name, txt) || ''; } catch (e) {}
  cb(where ? { ok: true, where: where } : null);
}

function saveTextFileAsync(name, txt) {
  return new Promise(res => saveTextFile(name, txt, res));
}

function exportBackup() {
  flushSave();
  const name = 'chenggrind-backup-' + dateStr(new Date()) + '.json';
  const txt = JSON.stringify(backupObject());
  saveTextFile(name, txt, out => {
    if (out && out.ok) { toast('已备份到 ' + out.where + '（不含 AI Key）'); return; }
    if (out && out.cancelled) { toast('已取消备份'); return; }
    if (out && out.msg) { toast('备份失败：' + out.msg); return; }
    try { fallbackCopy(txt); } catch (e) { toast('备份失败'); }
  });
}

function restoreFromText(txt) {
  let d = null;
  try { d = JSON.parse(String(txt || '')); } catch (e) { toast('不是有效的 JSON 文件'); return; }
  const banks = (d && Array.isArray(d.banks)) ? d.banks : (Array.isArray(d) ? d : null);
  if (!banks || !banks.length) { toast('这个文件里没有题库'); return; }
  const data = (d && d.data) || {};
  askConfirm('用备份覆盖当前数据？现有题库、作答记录和设置都会被替换（备份含 ' + banks.length + ' 个题库）。', () => {
    try {
      const prevAI = state.settings?.ai;
      state.banks = banks.map(normalizeBank);
      session=null;['notes','journal','plans','review','reviewLast','randomRuns','orderedRuns','practiceLastMode'].forEach(k=>{state[k]=data[k]||{}});
      ['activeBankId','answers','progress','favorites','today','settings','stats','recent','chats','activeChatId','miss'].forEach(k => {
        if (data[k] !== undefined) state[k] = data[k];
      });
      if (!state.banks.some(b => b.id === state.activeBankId)) state.activeBankId = state.banks[0].id;
      if (!state.settings) state.settings = {};
      if (state.settings.shuffleOpt === undefined) state.settings.shuffleOpt = false;
      if (!state.settings.dailyGoal) state.settings.dailyGoal = 50;
      if (state.settings.ai) {
        if (!state.settings.ai.key && prevAI?.key) state.settings.ai.key = prevAI.key;
        delete state.settings.ai.aiKeyRedacted;
      }
      repairRandomRuns();
      ensureToday();
      saveBanks();
      save();
      flushSave();
      toast('恢复完成，正在重载…');
      Store.flushAsync().then(() => location.reload()).catch(() => toast('保存失败，请不要关闭页面'));
    } catch (e) {
      toast('恢复失败：' + e.message);
    }
  });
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
  if (window.__CG_STORE_READY) { try { await window.__CG_STORE_READY; } catch (_) {} }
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
  cleanupLegacy();
  ensureToday();
  if (!state.banks.length) state.banks.push(normalizeBank({id:'bank_empty', name:'空题库', questions:[]}));
  if (!state.activeBankId) state.activeBankId = state.banks[0].id;
  if (state.today.date !== todayStr()) { state.today = {date: todayStr(), count: 0}; }
  if (!state.settings) state.settings = {};
  if (!state.stats) state.stats = {};
  if (state.settings.autoNext === undefined) state.settings.autoNext = true;
  if (state.settings.swipe === undefined) state.settings.swipe = true;
  if (!state.settings.qSize) state.settings.qSize = 'standard';
  if (!state.settings.optSize) state.settings.optSize = 'standard';
  delete state.settings.font;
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
  if (state.settings.shuffleOpt === undefined) state.settings.shuffleOpt = false;
  if (!state.settings.dailyGoal) state.settings.dailyGoal = 50;
  if (!state.settings.ai) state.settings.ai = {base:'', key:'', model:''};
  if (!Array.isArray(state.recent)) state.recent = [];
  if (!Array.isArray(state.chats)) state.chats = [];
  repairRandomRuns();
  backfillDue();
  if (!state.settings.theme) state.settings.theme = 'dark';
  if (state.settings.themeHue === undefined) state.settings.themeHue = hueForTheme(state.settings.theme);
  if (state.settings.customThemeHue === undefined) state.settings.customThemeHue = false;
  if (!state.settings.qColor) state.settings.qColor = 'default';
  if (!state.settings.optColor) state.settings.optColor = 'default';
  Reading.init();Plan.init();Memo.init();
  bindUI();
  applyTheme();
  applyInsets();
  if (typeof ResizeObserver === 'function') new ResizeObserver(measureTabbar).observe($('.tabbar'));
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
let __curTab = null;
const webBackStack = [];
function go(tab, returning = false) {
  const target = document.getElementById('screen-' + tab);
  if (!target || (tab === __curTab && target.classList.contains('on'))) return;
  const previous = __curTab;
  if (!returning) {
    if (tab === 'home') webBackStack.length = 0;
    else if (webBackStack[webBackStack.length - 1] === tab) webBackStack.pop();
    else if (previous) {
      webBackStack.push(previous);
      if (webBackStack.length > 40) webBackStack.shift();
    }
  }
  if (previous === 'practice') {
    cancelQuestionMotion();
    flushSave();
  }
  const old = previous && document.getElementById('screen-' + previous);
  if (old) {
    if (old.contains(document.activeElement)) document.activeElement.blur();
    old.classList.remove('on');
  }
  __curTab = tab;
  target.classList.toggle('practice-enter', tab === 'practice');
  target.classList.add('on');
  $$('.tab').forEach(t => t.classList.toggle('on', t.dataset.tab === tab || (tab === 'practice' && t.dataset.tab === 'setup')));
  if (window.scrollY || window.scrollX) window.scrollTo(0, 0);
  if (tab === 'home') renderHome();
  if (tab === 'me') Study2.refresh();
  if (tab === 'setup') renderSetup();
  if (tab === 'stats') renderStats();
  if (tab === 'chat') renderChat();
  Reading.refresh();
}
function leavePractice() {
  if (session && session.mode === 'exam' && !session.examSubmitted) {
    askConfirm('退出本次考试？已选的答案不会保存。', () => { session = null; go('setup'); });
    return;
  }
  go('setup');
}

/* ---------- 返回键：先关弹层 → 回上一级 → 双击退出 ---------- */
const SHEET_CLOSERS = {
  'study2-sheet': () => Study2.closeSheet(),
  'confirm-sheet': () => closeConfirm(false),
  'rename-sheet': () => closeRename(false),
  'qedit-sheet': () => { qeditTarget = null; $('#qedit-sheet').classList.add('hidden'); },
  'preview-sheet': () => { window._pendingBank = null; $('#preview-sheet').classList.add('hidden'); },
  'exam-sheet': () => $('#exam-sheet').classList.add('hidden'),
  'bank-sheet': () => $('#bank-sheet').classList.add('hidden'),
  'search-sheet': () => closeSearch(),
  'fav-sheet': () => closeFav(),
  'map-sheet': () => $('#map-sheet').classList.add('hidden'),
  'fix-sheet': () => $('#fix-sheet').classList.add('hidden'),
  'chat-hist-sheet': () => $('#chat-hist-sheet').classList.add('hidden'),
  'var-sheet': () => $('#var-sheet').classList.add('hidden'),
  'aiimp-sheet': () => $('#aiimp-sheet').classList.add('hidden'),
  'sheet': () => closeSheet(),
  'night-pop': () => $('#night-pop').classList.add('hidden')
};
/** 找当前最上层还开着的弹层（按 z-index，同层取 DOM 靠后的） */
function topSheet() {
  let best = null, bz = -1;
  $$('.sheet:not(.hidden), .night-mask:not(.hidden)').forEach(el => {
    const z = parseInt(getComputedStyle(el).zIndex, 10);
    const zz = isNaN(z) ? 0 : z;
    if (zz >= bz) { bz = zz; best = el; }
  });
  return best;
}
window.__onBack = function () {
  flushSave();
  const el = topSheet();
  if (el) {
    const f = SHEET_CLOSERS[el.id];
    try { if (f) f(); else el.classList.add('hidden'); } catch (e) { console.log('back close failed', e); }
    return true;
  }
  if (__curTab === 'home') return false;
  const back = () => {
    let previous = webBackStack.pop() || 'home';
    if (previous === 'practice' && !curQ()) previous = 'setup';
    go(previous, true);
    if (previous === 'practice') renderPractice();
  };
  if (__curTab === 'practice' && session && session.mode === 'exam' && !session.examSubmitted) {
    askConfirm('退出本次考试？已选的答案不会保存。', () => { session = null; back(); });
    return true;
  }
  back();
  return true;
};

/* ---------- 首页 ---------- */
const Q_SIZE = {small: '18px', standard: '22px', large: '26px', xlarge: '30px'};
const OPT_SIZE = {small: '15px', standard: '18px', large: '21px'};

const THEME_BARS = {
  paper:{bar:'#F5EBD5',nav:'#FFF8E9'},
  dark:   {bar: '#0E1526', nav: '#0B1220'},
  white:  {bar: '#F4F6FB', nav: '#FFFFFF'},
  green:  {bar: '#08150F', nav: '#071310'},
  blue:   {bar: '#0A1222', nav: '#080F1D'},
  red:    {bar: '#150A0C', nav: '#120A0B'},
  purple: {bar: '#0F0A1A', nav: '#0C0817'}
};

function hueForTheme(th) { return ({paper:38,dark:220,white:220,green:155,blue:220,red:355,purple:265})[th] ?? 220; }
function hsl(h,s,l) { return `hsl(${h} ${s}% ${l}%)`; }
function applyThemeHue() {
  const h = Number(state.settings.themeHue);
  const active = !!state.settings.customThemeHue && Number.isFinite(h) && h >= 0 && h <= 360;
  const hue = active ? h : hueForTheme(state.settings.theme || 'dark');
  const th = state.settings.theme || 'dark';
  const light = th === 'white' || th === 'paper';
  const accent = hsl(hue, 82, light ? 43 : 64);
  const soft = hsl(hue, light ? 58 : 48, light ? 91 : 28);
  const darkBg = hsl(hue, 38, 7), bg = hsl(hue, 36, 9), card = hsl(hue, 34, 13), card2 = hsl(hue, 34, 17);
  const line = hsl(hue, 30, 23), nav = hsl(hue, 36, 6);
  for (const el of [document.documentElement, document.body]) {
    el.style.setProperty('--accent', accent);
    el.style.setProperty('--accent-soft', soft);
    if (active) {
      el.style.setProperty('--bg', light ? hsl(hue, 32, 96) : bg);
      el.style.setProperty('--bg2', light ? '#FFFFFF' : darkBg);
      el.style.setProperty('--card', light ? hsl(hue, 28, 99) : card);
      el.style.setProperty('--card2', light ? hsl(hue, 28, 94) : card2);
      el.style.setProperty('--line', light ? hsl(hue, 24, 84) : line);
    } else {
      ['--bg','--bg2','--card','--card2','--line'].forEach(k => el.style.removeProperty(k));
    }
  }
  if (active) document.body.setAttribute('data-custom-hue', '1');
  else document.body.removeAttribute('data-custom-hue');
  document.body.style.backgroundColor = active ? (light ? hsl(hue, 32, 96) : bg) : '';
  document.body.style.color = '';
  const bars = active ? {bar:light?hsl(hue,32,96):bg,nav:light?'#FFFFFF':nav} : THEME_BARS[th] || THEME_BARS.dark;
  try { if (window.NativeUI && window.NativeUI.setBars) window.NativeUI.setBars(bars.bar, bars.nav); } catch (e) {}
  const slider = $('#theme-hue'); if (slider) slider.value = String(hue);
  const preview = $('#theme-color-preview'); if (preview) preview.style.background = accent;
  return active;
}
function applyTheme() {
  const th = (state.settings && state.settings.theme) || 'dark';
  if (th === 'dark') document.body.removeAttribute('data-theme');
  else document.body.setAttribute('data-theme', th);
  const NAMES = {paper:'护眼',dark:'深色', white:'白色', green:'绿色', blue:'蓝色', red:'红色', purple:'紫色'};
  const custom = applyThemeHue();
  const cur = $('#theme-cur'); if (cur) cur.textContent = custom ? '自定义色' : (NAMES[th] || '深色');
  $$('#theme-row .swatch').forEach(el => el.classList.toggle('on', el.dataset.theme === th));
}

let __vhBase = window.innerHeight;
function syncKbd() {
  const h = window.innerHeight;
  if (h > __vhBase) __vhBase = h;
  const shrink = Math.max(0, __vhBase - h);          // 窗口真的被压缩了多少（adjustResize）
  const kb = Math.max(Number(window.__KB || 0), shrink); // 键盘实际高度（来自原生 insets 或窗口差）
  const on = kb > 120;
  document.documentElement.style.setProperty('--kb', (on ? kb : 0) + 'px');
  document.documentElement.style.setProperty('--vt', (on ? shrink : 0) + 'px');
  document.body.classList.toggle('kbd', on);
}
window.addEventListener('resize', syncKbd);
window.addEventListener('orientationchange', () => { __vhBase = window.innerHeight; syncKbd(); });

function measureTabbar() {
  const nav = $('.tabbar');
  if (nav && nav.offsetHeight) document.documentElement.style.setProperty('--tabh', nav.offsetHeight + 'px');
}
function applyInsets() {
  const root = document.documentElement.style;
  if (window.__SAFE_TOP) root.setProperty('--safe-top', window.__SAFE_TOP);
  if (window.__SAFE_BOTTOM) root.setProperty('--safe-bottom', window.__SAFE_BOTTOM);
  // 原生窗口只在顶部延伸到系统栏下，底部导航区已由系统留出。
  if (Store.native) root.setProperty('--tab-bottom-inset', '0px');
  measureTabbar();
}
window.addEventListener('resize', measureTabbar);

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
  document.body.classList.toggle('compact', !!st.compact);Reading.refresh();
}

function renderAppearance() {
  const st = state.settings || {};
  $$('#q-color-row .swatch').forEach(el => el.classList.toggle('on', (st.qColor || 'default') === el.dataset.qcolor));
  $$('#opt-color-row .swatch').forEach(el => el.classList.toggle('on', (st.optColor || 'default') === el.dataset.optcolor));
  const qcc = $('#q-color-cur'); if (qcc) qcc.textContent = COLOR_NAME[st.qColor || 'default'];
  const occ = $('#opt-color-cur'); if (occ) occ.textContent = COLOR_NAME[st.optColor || 'default'];
  $$('#q-size-row .chip').forEach(el => el.classList.toggle('on', (st.qSize || 'standard') === el.dataset.qsize));
  $$('#opt-size-row .chip').forEach(el => el.classList.toggle('on', (st.optSize || 'standard') === el.dataset.optsize));
  $$('#opt-compact-row .chip').forEach(el => el.classList.toggle('on', String(st.compact ? 1 : 0) === el.dataset.compact));Reading.refresh();
}

function renderStore() {
  const el = $('#me-store');
  if (!el) return;
  const ansTotal = answerCount(state.answers) + randomAnswerCount(state.randomRuns);
  el.textContent = `数据存在${Store.native ? '本机文件' : '本地存储'} · ${ansTotal} 条作答记录 · ${state.banks.length} 个题库`;
  const v = $('#me-ver'); if (v) v.textContent = 'v' + APP_VER;
}

function renderHome() {
  ensureToday();
  renderStore();
  Plan.refresh();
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
  $('#home-start').textContent = canResumeRandom(b) ? '▶ 继续随机练习' : '▶ 继续练习';
  $('#home-today').textContent = `${state.today.count || 0} 题`;
  const dueN = dueList(b.id).length;
  $('#home-wrong').textContent = `${dueN} 题`;
  $('#tile-wrong').textContent = (window.Study2 ? Study2.wrongInfo(b.id).total : wrong);
  $('#tile-fav').textContent = Object.keys(state.favorites).length;
  $('#tile-banks').textContent = state.banks.length;
  $('#tile-done').textContent = done;
  $('#home-sub').textContent = done ? `顺序练习：已答 ${done} 题 · 正确 ${counts(b.id).right} 题` : '继续练习、考试或查看学习记录';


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
let setup = {start:'resume', count:'all', types:{}};
let randomSetup = {count:'all', types:{}};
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
  return b.questions.filter(q => setup.types[q.type] !== false).length;
}

function renderSetup() {
  const b = bank(); if (!b) return;
  $('#setup-bank').textContent = b.name;
  const pg = bankPct(b);
  $('#setup-bank-sub').textContent = `${pg.total} 题 · 顺序练习已做 ${pg.done} 题 · ${pg.pct}%`;
  const pgFill = $('#setup-progress-fill');
  if (pgFill) pgFill.style.width = pg.pct + '%';
  const all = bankAllTimePct(b);
  const sub2 = $('#setup-bank-sub2');
  if (sub2) sub2.textContent = `各模式累计做过 ${all.done} 题 · ${all.pct}%`;
  const pgFill2 = $('#setup-progress2-fill');
  if (pgFill2) pgFill2.style.width = all.pct + '%';
  const types = {};
  b.questions.forEach(q => types[q.type] = (types[q.type] || 0) + 1);
  $('#type-grid').innerHTML = Object.keys(types).map(t =>
    `<button class="chip ${setup.types[t] !== false ? 'on' : ''}" data-type="${t}">${TYPE_NAME[t] || t} ${types[t]}</button>`).join('');
  $$('#type-grid .chip').forEach(el => el.onclick = () => {
    setup.types[el.dataset.type] = setup.types[el.dataset.type] === false;
    renderSetup();
  });
  $$('[data-start]').forEach(el => el.classList.toggle('on', el.dataset.start === setup.start));
  $$('#count-row .chip').forEach(el => el.classList.toggle('on', el.dataset.count === setup.count));
  $$('#exam-count-row .chip').forEach(el => el.classList.toggle('on', (state.settings.examCount || '20') === el.dataset.examcount));
  $$('#exam-order-row .chip').forEach(el => el.classList.toggle('on', (state.settings.examOrder || 'shuffle') === el.dataset.examorder));
  // 题型 / 题量 → 文字状态 + 开始按钮文案
  const tHint = $('#type-hint');
  if (tHint) {
    const chosen = Object.keys(types).filter(t => setup.types[t] !== false).length;
    tHint.textContent = chosen === Object.keys(types).length ? `全部 ${b.questions.length} 题` : `已选 ${chosen} 类`;
  }
  const cHint = $('#count-hint');
  if (cHint) cHint.textContent = setup.count === 'all' ? `全部 ${b.questions.length} 题` : `${setup.count} 题`;
  const cta = $('#start-practice');
  if (cta) {
    const cnt = setup.count === 'all' ? `全部 ${selectedCount()} 题` : `${Math.min(+setup.count, selectedCount())} 题`;
    cta.textContent = `开始顺序练习 · ${cnt}`;
  }
  const startIdx = setup.start === 'zero' ? 0 : (state.progress[b.id] || 0);
  $('#range-hint').textContent = startIdx < b.questions.length ? `起点：第 ${startIdx + 1} 题` : '已到题库末尾';
  renderRandomPanel(b, types);
}

/* ---------- 两种练习独立起点和记录 ---------- */
function renderRandomPanel(b, types) {
  const run = getRandomRun(b);
  const status = $('#random-status');
  const resume = $('#resume-random');
  resume.hidden = !run;
  $('#random-progress').hidden = !run;
  if (run) {
    const n = run.ids.length;
    const {done} = countIds(run.answers, run.ids);
    status.textContent = `本轮已答 ${done} / ${n} 题 · 停在第 ${run.index + 1} 题`;
    resume.textContent = `继续随机练习 · 第 ${run.index + 1} / ${n} 题`;
    $('#random-progress-fill').style.width = (done / n * 100) + '%';
  } else {
    status.textContent = '尚未抽题 · 作答记录与顺序练习分开';
  }
  const row = $('#random-types');
  row.innerHTML = Object.keys(types).map(t => `<button type="button" class="chip ${randomSetup.types[t] !== false ? 'on' : ''}" data-random-type="${escHtml(t)}">${escHtml(TYPE_NAME[t] || t)} ${types[t]}</button>`).join('');
  $('#start-random').textContent = run ? '重新抽题' : '开始随机练习';
  $$('#random-count-row .chip').forEach(el => el.classList.toggle('on', el.dataset.randomCount === randomSetup.count));
}
function startPractice() {
  const b = bank(); if (!b) return;
  const qs = b.questions.filter(q => setup.types[q.type] !== false);
  if (!qs.length) { toast('没有选中的题型'); return; }
  const base = setup.start === 'zero' ? 0 : (state.progress[b.id] || 0);
  const pos = Math.max(0, qs.findIndex(q => b.questions.indexOf(q) >= base));
  const list = setup.count === 'all' ? qs : qs.slice(pos, pos + Number(setup.count));
  state.practiceLastMode[b.id] = 'ordered';
  save();
  openPracticeSession({bankId: b.id, ids: list.map(q => q.id), index: setup.count === 'all' ? pos : 0, mode: 'ordered'});
}
function canResumeRandom(b) {
  return state.practiceLastMode[b.id] === 'random' && !!getRandomRun(b);
}
function continueRandomPractice(b = bank()) {
  const run = b && getRandomRun(b);
  if (!run) return;
  state.practiceLastMode[b.id] = 'random';
  save(); flushSave();
  openPracticeSession({bankId: b.id, ids: run.ids, index: run.index, mode: 'random', run});
}
function startRandomPractice() {
  const b = bank(); if (!b) return;
  const pool = b.questions.filter(q => randomSetup.types[q.type] !== false);
  const qs = Array.from(new Map(pool.map(q => [q.id, q])).values());
  if (!qs.length) { toast('没有选中的题型'); return; }
  const old = getRandomRun(b);
  const n = randomSetup.count === 'all' ? qs.length : Math.min(Number(randomSetup.count), qs.length);
  const start = () => {
    flushSave();
    state.randomRuns[b.id] = {ids: shuffleSpread(qs, n).map(q => q.id), index: 0, answers: {}};
    continueRandomPractice(b);
  };
  if (old) askConfirm('重新抽题？本轮随机题目、作答和续刷位置会被替换，顺序练习不受影响。', start);
  else start();
}
function rememberOrderedRun(s) {
  if (s.mode !== 'ordered' || s.scope) return;
  state.orderedRuns[s.bankId] = {ids:s.ids, index:s.index};
  state.practiceLastMode[s.bankId] = 'ordered';
  save();
}
function resumeLastPractice() {
  const b = bank();
  if (!b?.questions.length) return go('setup');
  if (canResumeRandom(b)) return continueRandomPractice(b);
  const run = state.orderedRuns[b.id];
  if (session?.mode === 'ordered' && !session.scope && session.bankId === b.id && run?.ids === session.ids && curQ()) {
    return openPracticeSession(session);
  }
  const all = b.questions.map(q => q.id);
  if (Array.isArray(run?.ids) && run.ids.length) {
    const live = new Set(all);
    const ids = run.ids.filter(id => live.has(id));
    const at = Math.min(run.ids.length - 1, Math.max(0, Number.isInteger(run.index) ? run.index : 0));
    const next = run.ids.slice(at).find(id => live.has(id));
    if (ids.length) return openPracticeSession({bankId:b.id, ids, index:next === undefined ? ids.length - 1 : ids.indexOf(next), mode:'ordered'});
  }
  if (state.practiceLastMode[b.id] === 'ordered' || state.progress[b.id] > 0) {
    const index = Math.min(all.length - 1, Math.max(0, state.progress[b.id] || 0));
    return openPracticeSession({bankId:b.id, ids:all, index, mode:'ordered'});
  }
  go('setup');
}
function openPracticeSession(s) {
  cancelQuestionMotion();
  session = s;
  rememberOrderedRun(s);
  ui.showAnalysis = false;
  go('practice');
  renderPractice();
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
  openPracticeSession({
    bankId: b.id, ids: qs.map(q => q.id), index: 0, mode: 'exam',
    picks: {}, examSubmitted: false, startTs: Date.now()
  });
}

function submitExam() {
  if (!session || session.mode !== 'exam' || session.examSubmitted) return;
  const b = state.banks.find(x => x.id === session.bankId);
  const a = answersOf(session.bankId);
  ensureToday();
  const answered=session.ids.filter(id=>session.picks[id]?.length).length;
  const examMs=Math.min(600000,Math.round((Date.now()-session.startTs)/Math.max(1,answered)));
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
    const st=state.stats[b.id][id];srsUpdate(st,ok);st.streakOk=ok?(st.streakOk||0)+1:0;
    st.h = Array.isArray(st.h) ? st.h : [];
    st.h.push([Date.now(), ok ? 1 : 0, Math.round(examMs / 1000), '']);
    if (st.h.length > 12) st.h.splice(0, st.h.length - 12);
    if (window.Study2) Study2.mark(b.id, id, ok, '考试');
    Insights.record(q,ok,examMs,st.n===1);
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
  if (window.Study2) { Study2.refresh(); if (Study2.feat('settleOn')) setTimeout(() => Study2.showSettle(session), 700); }
}

function shuffle(a) { for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a; }

// 远离原始相邻题的随机排列。优先选择与上一题在题库中距离较远的题，
// 仍保留完全随机的候选选择，避免每次都生成固定模式；尾部不足时自动回退。
function shuffleSpread(items, count = items.length) {
  const pool = items.map((q, pos) => ({q, pos}));
  const out = [];
  const minGap = Math.max(3, Math.min(12, Math.floor(items.length / 8)));
  let prev = -1;
  while (out.length < count && pool.length) {
    const far = [];
    if (prev >= 0 && pool.length > 4) {
      for (let i = 0; i < pool.length; i++) if (Math.abs(pool[i].pos - prev) >= minGap) far.push(i);
    }
    const at = far.length ? far[Math.floor(Math.random() * far.length)] : Math.floor(Math.random() * pool.length);
    const [pick] = pool.splice(at, 1);
    out.push(pick.q);
    prev = pick.pos;
  }
  return out;
}

/* ---------- 答题页 ---------- */
function curQ() {
  if (!session) return null;
  const b = state.banks.find(x => x.id === session.bankId);
  const id = session.ids[session.index];
  return b ? b.questions.find(q => q.id === id) || null : null;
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

/** 选项展示顺序：开启乱序后按会话缓存，同一题重渲染顺序不变 */
function optionOrder(q) {
  const keys = (q.options || []).map(o => o.key);
  if (!state.settings.shuffleOpt || q.type === 'JUDGE' || keys.length < 3) return keys;
  if (!session) return keys;
  if (!session.optOrders) session.optOrders = {};
  if (!session.optOrders[q.id]) session.optOrders[q.id] = shuffle(keys.slice());
  return session.optOrders[q.id];
}
/** 原选项 key → 界面上显示的字母（乱序后重新按 A/B/C… 排） */
function displayKey(q, key) {
  const o = optionOrder(q);
  const i = o.indexOf(key);
  return i >= 0 ? String.fromCharCode(65 + i) : key;
}

function renderPractice() {
  const q = curQ();
  if (!q) { toast('题目已不存在，请重新选择练习'); return; }

  const b = state.banks.find(x => x.id === session.bankId);
  const isExam = session.mode === 'exam';
  const a = sessionAnswers();
  const ans = isExam && !session.examSubmitted ? null : a[q.id];
  const submitted = !!ans;

  // 随机模式按本次随机队列的当前位置显示进度，不能使用题库原始题号。
  // 顺序模式才显示题库中的原始位置。
  if (session.mode === 'random' || session.scope || session.mode === 'exam') {
    setQProgress(session.index + 1, session.ids.length);
  } else {
    const origPos = b.questions.findIndex(x => x.id === q.id) + 1;
    setQProgress(origPos, b.questions.length);
  }
  state.lastPos = {bankId: session.bankId, qid: q.id};
  if (session.scope === WRONG_SCOPE) { state.reviewLast = state.reviewLast || {}; state.reviewLast[reviewKey()] = q.id; save(); }
  const {right, done} = session.scope || session.mode === 'random' ? countIds(a, session.ids) : counts(session.bankId);
  $('#practice-rate').textContent = (session && session.mode === 'exam') ? '考试中' : (done ? Math.round(right / done * 100) + '%' : '0%');
  $('#q-type').textContent = TYPE_NAME[q.type] || q.type;
  const stAll = (state.stats[session.bankId] || {})[q.id];
  $('#q-stat').textContent = stAll && stAll.n
    ? `历史正确率 ${Math.round(stAll.ok / stAll.n * 100)}% · 做过 ${stAll.n} 次`
    : '历史：没做过';
  $('#btn-cmp').classList.toggle('hidden', !Study2.feat('pairsOn') || (isExam && !session.examSubmitted));
  const statEl = $('#q-stat');
  if (statEl) { statEl.style.cursor = 'pointer'; statEl.onclick = () => { if (window.Study2) Study2.showProfile(q.id); else toast('当前版本不支持单题档案'); }; }
  if (window.Compare && Compare.render) { try { Compare.render(q, ans); } catch (e) { console.log('compare', e); } }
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
      const last = ans.cause;
      $$('#cause-row .cause-chip').forEach(el => el.classList.toggle('on', last === el.dataset.cause));
    }
  }
  $('#btn-fav').classList.toggle('on', !!state.favorites[q.id]);
  $('#btn-fav').textContent = state.favorites[q.id] ? '★' : '☆';

  // 选项（乱序只改展示顺序，答案仍按原 key 对应；文本必须转义，防止题库内容注入）
  const sel = ans ? (ans.sel || []) : ((isExam ? session.picks : session.draft)?.[q.id] || []);
  const wrap = $('#q-options'); wrap.innerHTML = '';
  if (q.type === 'SHORT') {
    const ta = document.createElement('textarea');
    ta.id = 'short-input'; ta.placeholder = '输入你的作答…';
    ta.value = ans ? (ans.text || '') : '';
    ta.disabled = submitted;
    wrap.appendChild(ta);
  } else {
    const order = optionOrder(q);
    const sorted = q.options.slice().sort((a, b) => order.indexOf(a.key) - order.indexOf(b.key));
    sorted.forEach((o, i) => {
      const el = document.createElement('button');
      el.className = 'opt';
      el.dataset.key = o.key;
      const isSel = sel.indexOf(o.key) >= 0;
      if (isSel) el.classList.add('sel');
      if (submitted) {
        if (answerKeys(q).indexOf(o.key) >= 0) el.classList.add('right');
        else if (isSel) el.classList.add('wrong');
      }
      const label = String.fromCharCode(65 + i);
      el.innerHTML = `<span class="k">${escHtml(label)}.</span><span>${escHtml(o.text)}</span>`;
      el.onclick = () => onOption(q, o.key, submitted);
      wrap.appendChild(el);
    });
  }

  // 按钮状态
  const examBtn = $('#btn-exam-submit');
  const sjBox = $('#short-judge');
  if (sjBox) sjBox.classList.add('hidden');
  if (isExam) {
    $('#btn-submit').style.display = 'none';
    $('#btn-analysis').style.display = 'none';
    examBtn.style.display = session.examSubmitted ? 'none' : '';
    $('#btn-redo-one').parentElement.style.display = session.examSubmitted ? '' : 'none';

  } else {
    examBtn.style.display = 'none';
    $('#btn-submit').style.display = (submitted || q.type === 'SHORT') ? 'none' : '';
    if (sjBox) sjBox.classList.toggle('hidden', q.type !== 'SHORT' || submitted);
    $('#btn-analysis').style.display = submitted || ui.showAnalysis ? 'none' : '';
    $('#btn-redo-one').parentElement.style.display = '';
  }
  examBtn.parentElement.style.display = examBtn.style.display;
  const rb = $('#result-box');
  if (submitted) {
    rb.classList.remove('hidden');
    const v = $('#verdict');
    const lucky = ans.correct && (ans.conf ?? (session.mode === 'random' ? '' : stAll?.lastConf)) === 'unsure';
    let vtxt = ans.correct ? (lucky ? '回答正确 · 侥幸' : '回答正确') : '回答错误';
    const outN = Number(state.settings.wrongOut || 0);
    if (session.mode !== 'random' && ans.correct && outN > 0 && stAll && stAll.streakOk > 0 && stAll.streakOk < outN) {
      vtxt += ` · 连对 ${stAll.streakOk}/${outN}`;
    }
    v.textContent = vtxt;
    v.className = 'verdict' + (ans.correct ? '' : ' bad');
    const aks = answerKeys(q);
    const isChoice = q.type === 'SINGLE' || q.type === 'MULTIPLE';
    $('#answer-line').textContent = '正确答案：' + (isChoice
      ? (aks.map(k => displayKey(q, k)).join('、') || '（无）')
      : (q.answer.join('、') || '（无）'));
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
  $('#screen-practice h1').textContent = session.title || (isExam ? '模拟考试' : session.mode === 'random' ? '随机练习' : session.mode === 'ordered' ? '顺序练习' : '练习模式');
  Reading.refresh();Memo.refresh();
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
  if (submitted || sessionAnswers()[q.id]) return;
  if (q.type === 'MULTIPLE') {
    const draft = session.draft || (session.draft = {});
    const cur = (draft[q.id] || []).slice();
    const i = cur.indexOf(key);
    if (i >= 0) cur.splice(i, 1); else cur.push(key);
    draft[q.id] = cur;
    // 预览选中态（用 dataset.key，乱序后 DOM 顺序不再对应 q.options 下标）
    $$('#q-options .opt').forEach((el) => {
      const k = el.dataset.key;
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
    const cur = session.draft?.[q.id] || [];
    if (!cur.length) { toast('先选择答案'); return; }
    judge(q, cur);
  } else if (q.type === 'SHORT') {
    toast('写完后点下面的「答对了 / 没答对」');
  }
}

/** 简答自评：true=答对，false=没答对；只有自评后才记录统计 */
function submitShort(ok) {
  const q = curQ();
  if (!q || q.type !== 'SHORT' || !session) return;
  if (sessionAnswers()[q.id]) return;
  const ta = $('#short-input');
  const txt = ta ? ta.value : '';
  if (!txt.trim()) { toast('先写下你的答案，再自评'); return; }
  judge(q, [], txt, ok === true);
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
  if(!st.n){st.firstDay=todayStr();st.firstOk=ok?1:0;st.firstTs=Date.now();}
  if(!ok){st.toughRun=0;st.mastered=false;}
  else if(session?.tough){st.toughRun=(st.toughRun||0)+1;if(st.toughRun>=3)st.mastered=true;}
  st.n += 1;
  if (ok) st.ok += 1;
  st.ts = Date.now();
  state.stats[bid][qid] = st;
}

function judge(q, sel, text, forced) {
  ensureToday();
  const bid = session.bankId;
  const a = sessionAnswers();
  if (a[q.id]) return;
  let correct;
  if (q.type === 'SHORT') {
    correct = forced === true; // 简答题由「答对了 / 没答对」自评决定，不再一律算对
  } else {
    const A = answerKeys(q).sort().join('|');
    const S = sel.slice().sort().join('|');
    correct = A === S;
  }
  a[q.id] = {sel, text: text || '', correct, ts: Date.now(), conf: session.confSel || ''};
  if (session.draft) delete session.draft[q.id];
  const spent = session.qStart ? Math.min(600000, Date.now() - session.qStart) : 0;
  recordStat(bid, q.id, correct);
  const st = state.stats[bid][q.id];
  a[q.id].logged=true;Insights.record(q,correct,spent,st.n===1);
  // 逐次明细：单题成长档案用，最多留 12 次，控制存档体积
  st.h = Array.isArray(st.h) ? st.h : [];
  st.h.push([Date.now(), correct ? 1 : 0, Math.round(spent / 1000), session.confSel || '']);
  if (st.h.length > 12) st.h.splice(0, st.h.length - 12);
  if (spent) { st.ms = (st.ms || 0) + spent; st.tn = (st.tn || 0) + 1; }
  a[q.id].spent = spent;
  srsUpdate(st, correct);
  // 错题总账：任何模式（顺序/随机/考试/复习）答错都进同一本账
  const ledger = window.Study2;
  if (ledger) {
    ledger.mark(bid, q.id, correct, session.mode === 'random' ? '随机' : session.mode === 'exam' ? '考试' : (session.title || '顺序'));
    const outN = Number(state.settings.wrongOut || 0);
    if (session.mode !== 'random') st.streakOk = correct ? (st.streakOk || 0) + 1 : 0;
    if (correct && outN > 0 && st.streakOk >= outN) {
      const info = ledger.wrongInfo(bid);
      ledger.clear(bid, q.id);
      st.streakOk = 0;
      st.clearedAt = Date.now();
      if (state.answers[bid] && state.answers[bid][q.id]) state.answers[bid][q.id].cleared = true;
      toast(`已移出错题本 · 连对 ${outN} 次 · ${Number(state.settings.reviveDays || 7)} 天后抽查`);
    }
    ledger.onJudge(q, correct, spent, session);
  }

  const conf = session.confSel || '';
  if (correct && conf === 'unsure') {
    st.iv = 1; st.due = dayStr(1); st.lucky = (st.lucky || 0) + 1;
  } else if (correct && conf === 'sure') {
    st.iv = Math.min(60, Math.max(2, Math.round((st.iv || 1) * 3.5)));
    st.due = dayStr(st.iv);
  }
  if (conf && session.mode !== 'random') st.lastConf = conf;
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
    const current = session;
    const token = slideToken;
    const nextIdx = current.index + 1;
    if (nextIdx < current.ids.length) {
      setTimeout(() => {
        if (session === current && __curTab === 'practice' && slideToken === token && session.index === nextIdx - 1) slideTo(1, nextIdx);
      }, 80);
    }
  }
}

/* ---------- 上一题 / 下一题 ---------- */
function setPracticeIndex(s, i) {
  s.index = i;
  rememberOrderedRun(s);
  if (s.mode === 'random' && s.run.index !== i) {
    s.run.index = i;
    save();
  }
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

function cancelQuestionMotion() {
  ++slideToken;
  const card = $('#q-card');
  if (card) resetCardStyle(card);
}
function slideTo(delta, targetIndex) {
  const current = session;
  if (!current || __curTab !== 'practice' || !current.ids[targetIndex]) return;
  const card = $('#q-card');
  const my = ++slideToken;
  if (!card) {
    setPracticeIndex(current, targetIndex); ui.showAnalysis = false; renderPractice(); return;
  }
  resetCardStyle(card);
  void card.offsetWidth;
  const outX = delta > 0 ? -70 : 70;
  const inX = delta > 0 ? 70 : -70;
  card.style.transition = 'transform .10s ease, opacity .10s ease';
  card.style.transform = 'translateX(' + outX + 'px)';
  card.style.opacity = '0';
  setTimeout(function () {
    if (my !== slideToken || session !== current || __curTab !== 'practice') return;
    setPracticeIndex(current, targetIndex);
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
  delete sessionAnswers()[q.id];
  if (session.draft) delete session.draft[q.id];
  if (session.mode === 'ordered' && !session.scope) {
    const b = state.banks.find(x => x.id === bid);
    const orig = b.questions.findIndex(x => x.id === q.id);
    if (orig >= 0) state.progress[bid] = orig;
  }
  save(); renderPractice();
  toast('这一题已重置，可以重新作答');
}

/* ---------- 整库重练 ---------- */
function redoBank() {
  const current = session;
  if (!current || current.mode === 'exam') return;
  if (current.title && current.scope !== WRONG_SCOPE) { toast('今日新题请用本题重练'); return; }
  const b = state.banks.find(x => x.id === current.bankId);
  if (!b) return;
  const scoped = current.scope, random = current.mode === 'random';
  const label = random ? '本轮随机练习的作答记录（顺序练习不受影响）'
    : scoped === FAV_SCOPE ? '收藏夹里的作答记录'
    : scoped === WRONG_SCOPE ? '这次的复习记录'
    : `「${b.name}」的顺序练习记录（随机练习不受影响）`;
  askConfirm(`确定清空${label}？`, () => {
    if (session !== current) return;
    flushSave();
    if (random) current.run.answers = {};
    else if (scoped === WRONG_SCOPE) {
      const key = reviewKey(current);
      state.review[key] = {};
      delete state.reviewLast[key];
    } else state.answers[scoped || b.id] = {};
    if (!scoped && !random) {
      state.progress[b.id] = 0;
      current.ids = b.questions.map(q => q.id);
    }
    current.draft = {};
    cancelQuestionMotion();
    setPracticeIndex(current, 0);
    save(); flushSave();
    closeSheet();
    renderPractice();
    renderHome(); renderSetup();
    toast('已清空当前练习的记录，从头刷');
  });
}

/* ---------- 答题卡 ---------- */
function openSheet() {
  if (!session) return;
  const current = session;
  const b = state.banks.find(x => x.id === current.bankId);
  if (!b) return;
  const random = current.mode === 'random';
  const exam = current.mode === 'exam';
  const takingExam = exam && !current.examSubmitted;
  const a = takingExam ? {} : sessionAnswers(current);
  const {right, wrong, done} = countIds(a, current.ids);
  const n = current.ids.length;
  $('#sheet-title').textContent = random ? '随机练习答题卡' : '练习答题卡';
  $('#sheet-stat').textContent = takingExam
    ? `已选 ${current.ids.filter(id => current.picks[id]?.length).length} / ${n}`
    : `已提交 ${done} / ${n} · 正确 ${right} · 错误 ${wrong}`;
  $('#btn-redo-bank').style.display = exam ? 'none' : '';
  $('#btn-redo-bank').textContent = random ? '↻ 本轮重练' : '↻ 整库重练';
  const grid = $('#sheet-grid');
  const items = document.createDocumentFragment();
  const byId = new Map(b.questions.map((q, i) => [q.id, q.number || i + 1]));
  current.ids.forEach((id, i) => {
    const el = document.createElement('button');
    el.type = 'button';
    el.className = 'cell';
    el.textContent = (random || current.scope) ? i + 1 : (byId.get(id) || i + 1);
    if (i === current.index) el.classList.add('cur');
    else if (a[id]) el.classList.add(a[id].correct ? 'right' : 'wrong');
    el.onclick = () => {
      closeSheet();
      if (session === current && i !== current.index) slideTo(i > current.index ? 1 : -1, i);
    };
    items.appendChild(el);
  });
  grid.textContent = '';
  grid.appendChild(items);
  $('#sheet').classList.remove('hidden');
  $('#sheet-scroll').scrollTop = 0;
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
    el.innerHTML = `${escHtml(String(q.question).slice(0, 46))}<em>第 ${i + 1} 题 · ${TYPE_NAME[q.type] || q.type} · 答案 ${escHtml((q.answer || []).join('、') || '—')}</em>`;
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
function cleanChatReply(text) {
  return String(text || '')
    .replace(/\*\*(.+?)\*\*/gs, '$1')
    .replace(/(^|[\s(])\*([^*\n]+?)\*(?=$|[\s).,，。！？!?])/g, '$1$2')
    .replace(/^\s*\*\s+/gm, '• ')
    .replace(/\*{1,3}/g, '');
}
function renderChatReply(text) {
  const clean = cleanChatReply(text);
  return clean.split('\n').map(line => {
    const trimmed = line.trim();
    if (!trimmed) return '<div class="chat-reply-gap"></div>';
    const important = /^(结论|答案|正确答案|重点|考点|核心|关键点|记住|注意|易错点|总结|口诀|一句话记忆)\s*[:：]/.test(trimmed) || /^(正确答案是|答案是|最重要的是|需要记住|特别注意|简单记为)/.test(trimmed);
    const safe = escHtml(line);
    return important ? `<div class="chat-highlight"><span class="chat-highlight-mark">✦</span><span>${safe}</span></div>` : `<div class="chat-reply-line">${safe}</div>`;
  }).join('');
}
function renderChat() {
  const box = $('#chat-list'); if (!box) return;
  const c = activeChat();
  const emojiBtn = $('#chat-emoji-toggle');
  if (emojiBtn) {
    const enabled = !!state.settings.chatEmoji;
    emojiBtn.textContent = enabled ? '😊 表情开' : '☹️ 表情关';
    emojiBtn.setAttribute('aria-pressed', enabled ? 'true' : 'false');
    emojiBtn.classList.toggle('on', enabled);
  }
  if (!c.msgs.length) {
    const warn = aiReady() ? '' : '<br><span style="color:var(--accent)">还没配置 AI 接口 → 我的 → AI 接口</span>';
    box.innerHTML = '<div class="chat-empty">做题遇到不懂的，直接在这里问。<br>点下面的快捷按钮，会把当前这道题一起带上。<br>聊久了点「＋ 新对话」，上下文从零开始。' + warn + '</div>';
  } else {
    box.innerHTML = c.msgs.map(m => `<div class="msg ${m.role === 'user' ? 'user' : 'ai'}">${m.role === 'assistant' ? renderChatReply(m.content) : escHtml(m.content)}</div>`).join('');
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
    const emojiRule = state.settings.chatEmoji
      ? ' 可以用少量、贴切的表情符号辅助表达，每段最多一个，不要堆叠。'
      : ' 不要输出任何表情符号。';
    const sys = {role: 'system', content: '你是一个学习辅导助手，帮学生解答题目、讲解知识点、梳理思路。回答要短、准、贴题：先给结论，再给 1-3 条理由，必要时点出易错点；不确定就直说，不要编造。格式要求：不要使用 Markdown 星号（* 或 **）做加粗、斜体或项目符号；用纯文本标题、数字序号或短横线组织内容。' + emojiRule};
    const hist = c.msgs.slice(-CHAT_CTX).map(m => ({role: m.role, content: m.content}));
    const reply = await aiChat([sys].concat(hist));
    c.msgs.push({role: 'assistant', content: cleanChatReply(String(reply).trim()), ts: Date.now()});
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
  bindStudy2();
  $$('[data-web-back]').forEach(button => { button.onclick = () => window.__onBack(); });
  const modalBack = $('#web-modal-back');
  const updateModalBack = () => { modalBack.hidden = !topSheet(); };
  new MutationObserver(updateModalBack).observe(document.body, {subtree:true, attributes:true, attributeFilter:['class']});
  updateModalBack();
  $$('.tab').forEach(t => t.onclick = () => {
    const tab = t.dataset.tab;
    if (tab === 'setup' && __curTab === 'practice') leavePractice();
    else if (tab === 'setup') resumeLastPractice();
    else go(tab);
  });
  const rs = $('#me-restore-prev'); if (rs) rs.onclick = restorePrev;
  const g2 = $('#btn-open-guide'); if (g2) g2.onclick = () => go('guide');
  const g3 = $('#btn-guide-back'); if (g3) g3.onclick = window.__onBack;
  const g5 = $('#btn-copy-ai-prompt');
  if (g5) g5.onclick = () => fallbackCopy(AI_PROMPT);
  const g5b = $('#btn-copy-ai-prompt-text');
  if (g5b) g5b.onclick = () => fallbackCopy(AI_PROMPT_TEXT);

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
  if (si) {
    si.addEventListener('focus', () => {
      setTimeout(() => {
        syncKbd();
        const card = si.closest('.sheet-card');
        if (card) card.scrollTop = 0;
      }, 80);
    });
  }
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
  $('#btn-practice-setup').onclick = leavePractice;
  $$('[data-go]').forEach(el => el.onclick = () => {
    const g = el.dataset.go;
    if (g === 'wrong') { go('setup'); setup.start = 'resume'; startWrongReview(); }
    else if (g === 'fav') { openFavSheet(); }
    else if (g === 'banks') { openBankSheet(); }
    else if (g === 'stats') go('stats');
    else go('home');
  });
  $('#home-start').onclick = () => {
    const b = bank();
    if (b && canResumeRandom(b)) continueRandomPractice(b);
    else go('setup');
  };
  $('#home-wrongs').onclick = startWrongReview;
  const statsBack = $('#btn-stats-back');
  if (statsBack) statsBack.onclick = window.__onBack;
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
  const chatEmoji = $('#chat-emoji-toggle');
  if (chatEmoji) chatEmoji.onclick = () => {
    state.settings.chatEmoji = !state.settings.chatEmoji;
    save(); renderChat();
    toast(state.settings.chatEmoji ? 'AI 回复允许使用少量表情' : 'AI 回复已关闭表情');
  };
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
    const ans=sessionAnswers()[q.id];if(!ans||ans.correct)return;
    if(ans.cause)s.cause[ans.cause]=Math.max(0,(s.cause[ans.cause]||0)-1);
    Insights.tag(ans,el.dataset.cause);ans.cause=el.dataset.cause;
    s.cause[el.dataset.cause] = (s.cause[el.dataset.cause] || 0) + 1;
    s.lastCause = el.dataset.cause;
    save(); renderPractice(); renderStudy();
  });

  $$('[data-start]').forEach(el => el.onclick = () => { setup.start = el.dataset.start; renderSetup(); });
  $$('#count-row .chip').forEach(el => el.onclick = () => { setup.count = el.dataset.count; renderSetup(); });
  $$('#theme-row .swatch').forEach(el => el.onclick = () => {
    state.settings.theme = el.dataset.theme;
    state.settings.themeHue = hueForTheme(el.dataset.theme);
    state.settings.customThemeHue = false;
    save(); applyTheme(); renderAppearance();
    toast('已切换到' + (el.getAttribute('aria-label') || '') + '主题');
  });
  const hueSlider = $('#theme-hue');
  if (hueSlider) hueSlider.oninput = () => {
    state.settings.themeHue = Number(hueSlider.value);
    state.settings.customThemeHue = true;
    applyThemeHue();
    renderAppearance();
    const cur = $('#theme-cur'); if (cur) cur.textContent = '自定义色';
    save();
  };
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
  $$('#opt-shuffle-row .chip').forEach(el => el.onclick = () => {
    state.settings.shuffleOpt = el.dataset.optorder === 'shuffle';
    save(); renderHabits();
    if (session && __curTab === 'practice') renderPractice();
    toast(state.settings.shuffleOpt ? '选项已乱序（答案不受影响）' : '选项按题库顺序');
  });
  $$('#goal-row .chip').forEach(el => el.onclick = () => {
    state.settings.dailyGoal = Number(el.dataset.goal) || 50;
    save(); renderHabits(); renderHome();
    toast('每日目标：' + state.settings.dailyGoal + ' 题');
  });
  const sRight = $('#short-right'), sWrong = $('#short-wrong');
  const cmpBtn = $('#btn-cmp');
  if (cmpBtn) cmpBtn.onclick = () => {
    const q = curQ(); if (!q) return;
    if (window.Compare) {
      const ans = sessionAnswers()[q.id];
      if (!ans) { toast('先作答，再看易混题对比'); return; }
      Compare.open(q);
    } else toast('对比模块没加载');
  };
  if (sRight) sRight.onclick = () => submitShort(true);
  if (sWrong) sWrong.onclick = () => submitShort(false);
  const bkBtn = $('#me-backup');
  if (bkBtn) bkBtn.onclick = exportBackup;
  const rsBtn = $('#me-restore-file');
  if (rsBtn) rsBtn.onclick = () => { const f = $('#restore-file'); if (f) f.click(); };
  const rsFile = $('#restore-file');
  if (rsFile) rsFile.onchange = e => {
    const f = e.target.files && e.target.files[0];
    if (!f) return;
    const r = new FileReader();
    r.onload = () => restoreFromText(String(r.result || ''));
    r.readAsText(f);
    e.target.value = '';
  };
  $('#start-practice').onclick = startPractice;
  $('#start-random').onclick = startRandomPractice;
  $('#resume-random').onclick = () => continueRandomPractice();
  $('#random-types').onclick = e => {
    const button = e.target.closest('[data-random-type]');
    if (!button) return;
    const type = button.dataset.randomType;
    randomSetup.types[type] = randomSetup.types[type] === false;
    renderSetup();
  };
  $$('#random-count-row .chip').forEach(el => el.onclick = () => {
    randomSetup.count = el.dataset.randomCount;
    renderSetup();
  });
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
  ['btn-close-sheet', 'btn-close-sheet-top', 'close-sheet-backdrop'].forEach(id => { document.getElementById(id).onclick = closeSheet; });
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
    saveTextFile('chenggrind-banks-' + dateStr(new Date()) + '.json', txt, out => {
      if (out && out.ok) { toast('题库已保存到 ' + out.where); return; }
      if (out && out.cancelled) { toast('已取消保存'); return; }
      if (out && out.msg) { toast('保存失败：' + out.msg); return; }
      try {
        if (navigator.clipboard && navigator.clipboard.writeText) {
          navigator.clipboard.writeText(txt).then(() => toast('题库 JSON 已复制到剪贴板'), () => fallbackCopy(txt));
        } else fallbackCopy(txt);
      } catch (e) { fallbackCopy(txt); }
    });
  };
  $('#me-wipe').onclick = () => {
    askConfirm('清空全部数据（含题库）？', () => {
      if (__saveTimer) { clearTimeout(__saveTimer); __saveTimer = null; }
      __saveDirty = false;
      Store.del(LS_KEY);
      Store.del(LS_BANKS);
      // 同上：删也要等事务提交，否则 reload 后可能把旧数据又读回来
      Store.flushAsync().catch(() => {}).then(() => location.reload());
    });
  };
  $('#rename-no').onclick = () => closeRename(false);
  $('#rename-yes').onclick = () => closeRename(true);
  const renameInput = $('#rename-input');
  if (renameInput) renameInput.addEventListener('keydown', e => {
    if (e.key === 'Enter') { e.preventDefault(); closeRename(true); }
    if (e.key === 'Escape') { e.preventDefault(); closeRename(false); }
  });
  $('#me-clear-one').onclick = () => {
    const b = bank(); if (!b) return;
    askConfirm(`清除「${b.name}」的顺序和随机练习记录及续刷位置？（题库保留）`, () => {
      flushSave();
      state.answers[b.id] = {};
      state.progress[b.id] = 0;
      delete state.randomRuns[b.id];
      delete state.orderedRuns[b.id];
      delete state.practiceLastMode[b.id];
      if (session?.bankId === b.id) session = null;
      save(); flushSave(); renderAll();
      toast('已清除，共 ' + b.questions.length + ' 题，从头刷');
    });
  };
}

const AI_PROMPT = `请生成一个 JSON 文件给我下载：文件名必须是「题库.json」，内容是我下面提供的题目整理成的题库，用于一个刷题 App 导入。

【交付方式（最高优先级，不许打折）】
1. 我要的是一个**文件**（附件 / 下载卡片 / 可点击下载链接），不是贴在聊天里的一段文本，也不是代码块。
2. 如果你有文件生成能力（代码解释器 / 沙盒 / 附件 / 打包下载），请直接用它生成 题库.json 并给出下载入口，不要再把内容用文字复述一遍。
3. 只有当你确认自己完全无法产出文件时，才在回复第一行写「无法生成文件」，紧接着给一个 json 代码块；除此之外一个字都不要多写。
4. 任何情况下都不要出现：以下是、共 N 题、说明、注释、总结、「如需修改请告诉我」这类话。
5. 不要改写、不要润色、不要补充我没给的内容、不要合并或省略题目：原文几道就输出几道。

【每一题的字段】
- type: "SINGLE"（单选）/ "MULTIPLE"（多选）/ "JUDGE"（判断）/ "SHORT"（简答、填空、计算）
- number: 题号，字符串
- question: 题干原文（填空下划线 ____ 原样保留）
- options: 选择题用 [{"key":"A","text":"选项内容"}]；判断题可不写（App 自动补"正确/错误"）
- answer: 数组。单选 ["B"]；多选 ["A","C"]；判断 ["正确"] 或 ["错误"]；填空/简答写参考答案文本
- analysis: 解析，没有就给 ""

【输出前自查】
1. 全部英文双引号，内容里的引号写成 \\"，换行写成 \\n。
2. 最后一个字段后不留逗号，数组元素之间必须有逗号。
3. 括号、方括号成对；不要出现注释、//、/* */。
4. 整段必须能被 JSON.parse 直接解析。

【示例】
[
  {"type":"SINGLE","number":"1","question":"SS4改型电力机车的轴列式是？","options":[{"key":"A","text":"B0-B0"},{"key":"B","text":"2(B0-B0)"},{"key":"C","text":"C0-C0"},{"key":"D","text":"2(C0-C0)"}],"answer":["B"],"analysis":"SS4 改为两节，每节两组三轴转向架。"},
  {"type":"JUDGE","number":"2","question":"总风遮断阀安装在中继阀的管座上。( )","answer":["正确"],"analysis":"接受中立电空阀控制。"}
]

要整理的题目随这条消息一起发给你（附件或正文），请严格按上面的要求处理。`;

const AI_PROMPT_TEXT = `请把我提供的题目整理成一个 JSON 数组，只输出 JSON 文本，我自己另存成 .json 文件。

【输出方式】
1. 只输出一段完整 JSON，放在一个 json 代码块里（或者直接输出裸 JSON），不要生成文件。
2. 除了 JSON 本身，不要写任何说明、标题、统计、「以下是」「共 N 题」之类的话。
3. 不要改写、不要润色、不要补充我没给的内容、不要合并或省略题目：原文几道就输出几道。

【每一题的字段】
- type: "SINGLE"（单选）/ "MULTIPLE"（多选）/ "JUDGE"（判断）/ "SHORT"（简答、填空、计算）
- number: 题号，字符串
- question: 题干原文（填空下划线 ____ 原样保留）
- options: 选择题用 [{"key":"A","text":"选项内容"}]；判断题可不写（App 自动补"正确/错误"）
- answer: 数组。单选 ["B"]；多选 ["A","C"]；判断 ["正确"] 或 ["错误"]；填空/简答写参考答案文本
- analysis: 解析，没有就给 ""

【输出前自查】
1. 全部英文双引号，内容里的引号写成 \\"，换行写成 \\n。
2. 最后一个字段后不留逗号，数组元素之间必须有逗号。
3. 括号、方括号成对；不要出现注释、//、/* */。
4. 整段必须能被 JSON.parse 直接解析。

【示例】
[
  {"type":"SINGLE","number":"1","question":"SS4改型电力机车的轴列式是？","options":[{"key":"A","text":"B0-B0"},{"key":"B","text":"2(B0-B0)"},{"key":"C","text":"C0-C0"},{"key":"D","text":"2(C0-C0)"}],"answer":["B"],"analysis":"SS4 改为两节，每节两组三轴转向架。"},
  {"type":"JUDGE","number":"2","question":"总风遮断阀安装在中继阀的管座上。( )","answer":["正确"],"analysis":"接受中立电空阀控制。"}
]

要整理的题目随这条消息一起发给你（附件或正文），请严格按上面的要求处理。`;

let confirmCb = null;
function deleteBank(bid) {
  const b = state.banks.find(x => x.id === bid);
  if (!b) return;
  state.banks = state.banks.filter(x => x.id !== bid);
  delete state.answers[bid];
  delete state.randomRuns[bid];
  delete state.orderedRuns[bid];
  delete state.practiceLastMode[bid];
  delete state.progress[bid];delete state.notes[bid];delete state.plans[bid];
  if (session && session.bankId === bid) session = null;
  if (state.activeBankId === bid) {
    state.activeBankId = state.banks[0] ? state.banks[0].id : '';
  }
  if (!state.banks.length) {
    state.banks.push(normalizeBank({id: 'bank_empty_' + Date.now(), name: '空题库', questions: []}));
    state.activeBankId = state.banks[0].id;
  }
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
    const run = getRandomRun(b);
    if (run) delete run.answers[q.id];
    if (session?.draft) delete session.draft[q.id];
    if (session?.optOrders) delete session.optOrders[q.id];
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

function highlightSearchText(value, kw) {
  const text = String(value == null ? '' : value);
  if (!kw) return escHtml(text);
  const source = text.toLowerCase(), needle = kw.toLowerCase();
  let out = '', from = 0, at;
  while ((at = source.indexOf(needle, from)) >= 0) {
    out += escHtml(text.slice(from, at)) + '<mark class="search-hit">' + escHtml(text.slice(at, at + kw.length)) + '</mark>';
    from = at + kw.length;
  }
  return out + escHtml(text.slice(from));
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
  if (searchScope === 'wrong') pool = pool.filter(q => ans[q.id] && !ans[q.id].correct && !ans[q.id].cleared);
  else if (searchScope === 'fav') pool = pool.filter(q => state.favorites[q.id]);

  const hits = [];
  pool.forEach(q => {
    const fields = [];
    if (String(q.question || '').toLowerCase().includes(low)) fields.push('题干');
    (q.options || []).forEach((o, i) => {
      if (String(o.text || '').toLowerCase().includes(low)) fields.push('选项 ' + (o.key || String.fromCharCode(65 + i)));
    });
    if ((q.answer || []).join(' ').toLowerCase().includes(low)) fields.push('答案');
    if (String(q.analysis || '').toLowerCase().includes(low)) fields.push('解析');
    if (fields.length) hits.push({q: q, fields: fields});
  });

  $('#search-hint').textContent = hits.length
    ? `找到 ${hits.length} 题` + (hits.length > 60 ? '（只显示前 60 条）' : '')
    : `没有包含「${kw}」的题目，换个词试试`;
  list.innerHTML = '';
  hits.slice(0, 60).forEach(({q, fields}) => {
    const el = document.createElement('button');
    el.className = 'result-item';
    const pos = b.questions.findIndex(x => x.id === q.id) + 1;
    const plain = String(q.question || '');
    const cut = plain.length > 180 ? plain.slice(0, 180) + '…' : plain;
    const questionHtml = highlightSearchText(cut, kw);
    const optionsHtml = (q.options || []).map((o, i) =>
      `<div class="search-option"><b>${escHtml(o.key || String.fromCharCode(65 + i))}.</b> ${highlightSearchText(o.text || '', kw)}</div>`
    ).join('');
    el.innerHTML = `${q.number ? '<b>' + escHtml(q.number) + '.</b> ' : ''}<span class="search-question">${questionHtml}</span>${optionsHtml}<em>第 ${pos} 题 · ${TYPE_NAME[q.type] || q.type} · 命中 ${escHtml(fields.join('、'))}</em>`;
    el.onclick = () => jumpToQuestion(q.id);
    list.appendChild(el);
  });
}

function jumpToQuestion(qid) {
  const b = bank(); if (!b) return;
  const idx = b.questions.findIndex(q => q.id === qid);
  if (idx < 0) return;
  closeSearch();
  closeFav();
  state.practiceLastMode[b.id] = 'ordered';
  save();
  openPracticeSession({bankId: b.id, ids: b.questions.map(q => q.id), index: idx, mode: 'ordered'});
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
    el.innerHTML = `${escHtml(String(q.question).slice(0, 56))}<em>主库第 ${pos} 题 · ${TYPE_NAME[q.type] || q.type} · 收藏夹${mark}</em>`;
    el.onclick = () => {
      const idx = favs.indexOf(q);
      closeFav();
      openPracticeSession({bankId: b.id, ids: favs.map(x => x.id), index: idx, mode: 'fav', scope: FAV_SCOPE});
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
  closeFav();
  openPracticeSession({bankId: b.id, ids: favs.map(q => q.id), index: start, mode: 'fav', scope: FAV_SCOPE});
}

function restorePrev() {
  const raw = Store.get(LS_PREV);
  if (!raw) { toast('没有可恢复的记录'); return; }
  let prev;
  try { prev = JSON.parse(raw); } catch (e) { toast('快照损坏'); return; }
  const n = answerCount(prev.answers) + randomAnswerCount(prev.randomRuns);
  if (!n) { toast('上次快照里没有作答记录'); return; }
  askConfirm(`恢复上次的作答记录（${n} 条）？会覆盖当前的作答记录，题库不动。`, () => {
    state.answers = prev.answers || {};
    state.progress = prev.progress || {};
    if (prev.randomRuns !== undefined) state.randomRuns = prev.randomRuns;
    if (prev.orderedRuns !== undefined) state.orderedRuns = prev.orderedRuns;
    if (prev.practiceLastMode !== undefined) state.practiceLastMode = prev.practiceLastMode;
    repairRandomRuns();
    state.favorites = prev.favorites || {};
    if (prev.stats) state.stats = prev.stats;
    if (prev.today) state.today = prev.today;
    session = null;
    save(); flushSave(); renderAll();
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
    el.innerHTML = `<span class="bank-name">${escHtml(b.name)}</span><em>${b.questions.length} 题 · ${bankPct(b).pct}%${b.id === state.activeBankId ? ' · 当前' : ''}</em>`;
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
  beginSubset(b.id,ids,'错题复习');
}

function renderHabits() {
  document.body.classList.toggle('borderless-options', !!state.settings.borderlessOptions);
  $$('[data-habit]').forEach(el => {
    const on = !!state.settings[el.dataset.habit];
    el.classList.toggle('on', on);
    el.setAttribute('aria-pressed', String(on));
  });
  $$('#vibrate-row .chip').forEach(el => el.classList.toggle('on', vibLevel() === el.dataset.vib));
  $$('#wrongout-row .chip').forEach(el => el.classList.toggle('on', Number(el.dataset.wrongout) === Number(state.settings.wrongOut || 0)));
  $$('#opt-shuffle-row .chip').forEach(el => el.classList.toggle('on', (state.settings.shuffleOpt ? 'shuffle' : 'fixed') === el.dataset.optorder));
  $$('#goal-row .chip').forEach(el => el.classList.toggle('on', Number(state.settings.dailyGoal || 50) === Number(el.dataset.goal)));
}

/* ---------- 我的页折叠 ---------- */
const VIB_NAME = {off:'关', weak:'弱', mid:'中', strong:'强'};
const QSIZE_NAME = {small:'小', standard:'标准', large:'大', xlarge:'特大'};
const THEME_NAME = {paper:'护眼',dark:'深色', white:'白色', green:'绿色', blue:'蓝色', red:'红色', purple:'紫色'};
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
  set('look', `${THEME_NAME[state.settings.theme || 'dark'] || '深色'} · ${state.settings.qPx||QSIZE_NAME[state.settings.qSize] || '标准'}字号`);
  set('ai', aiReady() ? '已配置 · ' + (state.settings.ai || {}).model : '未配置');
  set('tools', `${(state.banks || []).length} 个题库`);
  const b2 = state.banks.find(x => x.id === state.activeBankId);
  const wi = b2 && window.Study2 ? Study2.wrongInfo(b2.id) : {reviveReady: 0, total: 0};
  set('boost', [Study2.feat('masteryOn') && b2 ? '掌握 '+Study2.masteryRate(b2.id)+'%' : '', '错题 '+wi.total, Study2.feat('reviveOn') && wi.reviveReady ? '待抽查 '+wi.reviveReady : ''].filter(Boolean).join(' · '));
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
  beginSubset(b.id,ids,'到期复习');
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
  // PWA：主屏幕独立窗口里 window.open 常被拦；真实 <a target="_blank"> 会交给 Safari 打开
  if (document.documentElement.classList.contains('pwa')) {
    try {
      const a = document.createElement('a');
      a.href = url; a.target = '_blank'; a.rel = 'noopener noreferrer';
      a.style.cssText = 'position:fixed;left:-9999px;top:0;opacity:0';
      document.body.appendChild(a); a.click();
      setTimeout(() => { try { a.remove(); } catch (e) {} }, 1200);
      return;
    } catch (e) {}
  }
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
  let signal = null, timeoutMs = 60000;
  if (opts) {
    for (const k in opts) {
      if (k === 'signal') { signal = opts[k]; continue; }
      if (k === '_timeout') { timeoutMs = Number(opts[k]) || 60000; continue; }
      if (k.charAt(0) === '_') continue;
      body[k] = opts[k];
    }
  }
  // iOS：所有 AI 请求改由原生 HTTPS 通道发出（WKWebView 里本地页面不能直接联网，
  //      也避免 Key 出现在 Web 网络栈里）。CG_IOS_REQ 由 ios/ios-bridge.js 提供。
  if (typeof window.CG_IOS_REQ === 'function') {
    const acI = new AbortController();
    const timerI = setTimeout(() => acI.abort(), timeoutMs);
    let cancelledI = false;
    if (signal) {
      if (signal.aborted) acI.abort();
      else signal.addEventListener('abort', () => { cancelledI = true; acI.abort(); });
    }
    return window.CG_IOS_REQ(url, c.key, body, {timeoutMs: timeoutMs, signal: acI.signal})
      .catch(e => {
        const msg = String((e && e.message) || e || '');
        if (/abort/i.test(msg)) throw new Error(cancelledI ? '已取消' : ('请求超时（' + Math.round(timeoutMs / 1000) + ' 秒）：网络不通或接口地址填错'));
        throw e;
      })
      .finally(() => clearTimeout(timerI));
  }
  // 超时保护：接口卡住时不允许 UI 永远转圈
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), timeoutMs);
  let cancelled = false;
  if (signal) {
    if (signal.aborted) ac.abort();
    else signal.addEventListener('abort', () => { cancelled = true; ac.abort(); });
  }
  // PWA：浏览器直连 HTTPS 接口（不经过任何代理）。前提是接口允许跨域（CORS）。
  return fetch(url, {
    method: 'POST',
    mode: 'cors',
    credentials: 'omit',
    cache: 'no-store',
    headers: {'Content-Type': 'application/json', 'Authorization': 'Bearer ' + c.key},
    body: JSON.stringify(body),
    signal: ac.signal
  }).then(res => {
    if (!res.ok) return res.text().then(t => Promise.reject(new Error('HTTP ' + res.status + ' ' + String(t).slice(0, 200))));
    return res.json();
  }).then(j => {
    const ch = (j.choices && j.choices[0]) || {};
    const txt = (ch.message && ch.message.content) || ch.text || '';
    if (!txt) throw new Error('返回内容为空');
    return txt;
  }).catch(e => {
    if (e && (e.name === 'AbortError' || /abort/i.test(String(e && e.message)))) {
      throw new Error(cancelled ? '已取消' : ('请求超时（' + Math.round(timeoutMs / 1000) + ' 秒）：网络不通或接口地址填错'));
    }
    // 浏览器里 TypeError / Load failed 基本都是「跨域被拒」或「地址不通」。
    // 注意：不回显 URL 和 Key（可能带 token 查询参数）。
    const m = String((e && e.message) || e || '');
    if (e instanceof TypeError || /load failed|network|fetch|failed to fetch|跨域/i.test(m)) {
      throw new Error('连不上 AI 接口：请确认地址可直接访问（HTTPS）且服务端允许浏览器跨域（CORS）访问');
    }
    throw e;
  }).finally(() => clearTimeout(timer));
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
    if(state.notes[b.id])delete state.notes[b.id][q.id];
    cancelQuestionMotion();
    repairRandomRuns();
    if (session?.mode === 'random') {
      const run = getRandomRun(b);
      if (run) { session.run = run; session.ids = run.ids; session.index = run.index; }
      else session = null;
    } else if (session) {
      session.ids = session.ids.filter(id => id !== q.id);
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
          `<span class="txt">${pos}. ${escHtml(sq)}</span><span class="when">${relTime(r.t.ts)}</span></div>`;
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

function pushWidget() {
  try {
    if (!window.NativeUI || !window.NativeUI.widget) return;
    const b = bank();
    const due = b ? dueList(b.id).length : 0;
    window.NativeUI.widget(todayStr(), Math.round(state.today.count || 0), Math.round(state.settings.dailyGoal || 50), Math.round(due));
  } catch (e) { console.log('widget', e); }
}
try { window.pushWidget = pushWidget; } catch (e) {}
window.__widgetRoute = function (r) {
  try { if (r === 'due') { startDueReview(); return 'ok'; } go('home'); return 'ok'; } catch (e) { return 'err'; }
};
function renderAll() { renderHome(); renderSetup(); renderHabits(); renderStudy(); renderAI(); renderMeSummaries(); if (window.Study2) Study2.refresh(); pushWidget(); }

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
try { window.__toast = toast; } catch (e) {}

/* 错误留痕：真机白屏时可以从 files/store_chenggrind_crash_v1.json 里查 */
function logCrash(kind, msg) {
  try {
    const key = 'chenggrind_crash_v1';
    const old = Store.get(key) || '';
    const line = '[' + new Date().toISOString() + '] ' + kind + ': ' + String(msg).slice(0, 600) + '\n';
    Store.set(key, (old + line).slice(-12000));
  } catch (e) {}
}
window.addEventListener('error', e => logCrash('error', (e && e.message || '') + ' @' + (e && e.filename || '') + ':' + (e && e.lineno || 0)));
window.addEventListener('unhandledrejection', e => logCrash('promise', (e && e.reason && (e.reason.stack || e.reason.message)) || (e && e.reason)));


/* ===================== AI 智能导入 ===================== */
/* 上传 PDF / Word / Excel / TXT / JSON → 抽取文本 → AI 按上方格式整理 → 导入题库 → 备份 JSON 到下载目录 */

const AI_IMPORT_PROMPT = [
  '你是题库结构化助手。把用户提供的题库原文转换成严格 JSON 数组，只输出 JSON，不要任何解释，不要 Markdown 代码块。',
  '每个元素字段：{"number":"题号","type":"SINGLE|MULTIPLE|JUDGE|SHORT","question":"题干","options":[{"key":"A","text":"选项"}],"answer":["A"],"analysis":"解析"}',
  '规则：',
  '1. 判断题 options 固定 [{"key":"A","text":"正确"},{"key":"B","text":"错误"}]，answer 用 ["A"] 或 ["B"]。',
  '2. 单选/多选保留全部选项，answer 用大写字母数组，多选如 ["A","C"]。',
  '3. 填空/简答/计算/论述题 type=SHORT，options=[]，answer 放参考答案原文（可多条）。',
  '4. 原文没有解析就填 ""，绝不允许编造解析、答案解析不出来的不要猜。',
  '5. 题号缺失按出现顺序 1、2、3…编号；题号重复也要保留。',
  '6. 必须把本段的每一道题都输出，不许遗漏、不许合并、不许自己出题。',
  '7. 题干里的填空下划线（____）、公式、单位原样保留；选项里的换行压成空格。',
  '8. 如果这段内容里没有题目，输出 []。',
  '9. 输出必须是紧凑 JSON：不要缩进、不要换行排版、不要多余空格，字段顺序按上面的来。'
].join('\n');

const AI_IMPORT_HELP = [
  '<p><b>能转成什么样</b></p>',
  '<p>支持：PDF（有文字层的）、Word(.docx)、Excel(.xlsx/.xls)、TXT / Markdown / CSV / JSON。</p>',
  '<p>转换后每道题固定这几个字段：</p>',
  '<p><code>number</code> 题号 · <code>type</code> SINGLE/MULTIPLE/JUDGE/SHORT · <code>question</code> 题干 · <code>options</code> 选项 · <code>answer</code> 答案 · <code>analysis</code> 解析</p>',
  '<p>导入后会：① 生成一个同名题库并切换过去；② 在「下载/ChengGrind/」放一份标准 JSON，方便以后直接导入或分享。</p>',
  '<p class="muted">注意：扫描版 PDF（整页图片）抽不出文字，需先 OCR 或用图片转文字；AI 转换有概率漏题，导完建议翻一下题数。</p>'
].join('');

function aiimpLog(msg) {
  const el = $('#aiimp-msg');
  if (el) el.innerHTML = msg;
}

function aiimpSafeName(s) {
  return String(s || '题库').replace(/\.[a-z0-9]+$/i, '').replace(/[\\/:*?"<>|\s]+/g, '_').slice(0, 40) || '题库';
}

function aiimpStamp() {
  const d = new Date(), p = n => String(n).padStart(2, '0');
  return d.getFullYear() + p(d.getMonth() + 1) + p(d.getDate()) + '_' + p(d.getHours()) + p(d.getMinutes());
}

/* ---------- ZIP（docx / xlsx 都是 zip） ---------- */
function aiimpZipEntries(buf) {
  const dv = new DataView(buf), u8 = new Uint8Array(buf);
  let eocd = -1;
  const floor = Math.max(0, u8.length - 66000);
  for (let i = u8.length - 22; i >= floor; i--) {
    if (dv.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) throw new Error('不是有效的 Office 文件（zip 结构缺失）');
  const count = dv.getUint16(eocd + 10, true);
  let off = dv.getUint32(eocd + 16, true);
  const out = {};
  const dec = new TextDecoder();
  for (let i = 0; i < count; i++) {
    if (off + 46 > u8.length || dv.getUint32(off, true) !== 0x02014b50) break;
    const method = dv.getUint16(off + 10, true);
    const csize = dv.getUint32(off + 20, true);
    const nlen = dv.getUint16(off + 28, true);
    const elen = dv.getUint16(off + 30, true);
    const clen = dv.getUint16(off + 32, true);
    const lho = dv.getUint32(off + 42, true);
    const name = dec.decode(u8.subarray(off + 46, off + 46 + nlen));
    const lnlen = dv.getUint16(lho + 26, true);
    const lelen = dv.getUint16(lho + 28, true);
    out[name] = { method: method, csize: csize, start: lho + 30 + lnlen + lelen };
    off += 46 + nlen + elen + clen;
  }
  return out;
}

async function aiimpZipRead(buf, entries, name) {
  const e = entries[name];
  if (!e) return '';
  const raw = new Uint8Array(buf, e.start, e.csize);
  let data = raw;
  if (e.method === 8) {
    if (typeof DecompressionStream === 'undefined') throw new Error('系统 WebView 太旧，无法解压 Office 文件（需要 Chromium 80 以上）');
    const stream = new Blob([raw]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
    data = new Uint8Array(await new Response(stream).arrayBuffer());
  } else if (e.method !== 0) {
    throw new Error('不支持的压缩方式：' + e.method);
  }
  return new TextDecoder('utf-8').decode(data);
}

function aiimpXmlText(xml) {
  return xml
    .replace(/<w:p[ >]/g, '\n<w:p ')
    .replace(/<\/w:p>/g, '\n')
    .replace(/<w:tab\/>/g, '\t')
    .replace(/<w:br\/>/g, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&apos;/g, "'")
    .replace(/\n{3,}/g, '\n\n');
}

async function aiimpDocxText(buf) {
  const entries = aiimpZipEntries(buf);
  const xml = await aiimpZipRead(buf, entries, 'word/document.xml');
  if (!xml) throw new Error('Word 文件里找不到正文（word/document.xml）');
  return aiimpXmlText(xml);
}

async function aiimpXlsxText(buf) {
  const entries = aiimpZipEntries(buf);
  const names = Object.keys(entries).filter(n => /^xl\/worksheets\/sheet\d+\.xml$/.test(n)).sort();
  if (!names.length) throw new Error('Excel 文件里找不到工作表');
  let shared = [];
  const ss = await aiimpZipRead(buf, entries, 'xl/sharedStrings.xml');
  if (ss) {
    shared = ss.split(/<si[ >]/).slice(1).map(seg => {
      const parts = seg.match(/<t[^>]*>[\s\S]*?<\/t>/g) || [];
      return parts.map(p => p.replace(/<[^>]+>/g, '')).join('')
        .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
    });
  }
  const lines = [];
  for (const n of names.slice(0, 6)) {
    const xml = await aiimpZipRead(buf, entries, n);
    if (!xml) continue;
    const rows = xml.split(/<row[ >]/).slice(1);
    rows.forEach(r => {
      const cells = [];
      const re = /<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g;
      let m;
      while ((m = re.exec(r))) {
        const attrs = m[1] || '', inner = m[2] || '';
        const tm = /(?:^|\s)t="([^"]+)"/.exec(attrs);
        const t = tm ? tm[1] : '';
        let v = (inner.match(/<v[^>]*>([\s\S]*?)<\/v>/) || [, ''])[1];
        if (t === 's') v = shared[parseInt(v, 10)] || '';
        else if (t === 'inlineStr') v = (inner.match(/<t[^>]*>([\s\S]*?)<\/t>/) || [, ''])[1];
        v = String(v).replace(/<[^>]+>/g, '').replace(/&amp;/g, '&').replace(/\s+/g, ' ').trim();
        if (v) cells.push(v);
      }
      const line = cells.join(' ').trim();
      if (line) lines.push(line);
    });
  }
  return lines.join('\n');
}

/* ---------- PDF 轻量取字（仅文字层） ---------- */
function aiimpPdfUnescape(s) {
  return s.replace(/\\([nrtbf()\\])/g, (m, c) => ({ n: '\n', r: '', t: '\t', b: '', f: '', '(': '(', ')': ')', '\\': '\\' }[c] || c))
    .replace(/\\([0-7]{1,3})/g, (m, o) => String.fromCharCode(parseInt(o, 8)));
}

function aiimpPdfPageText(content) {
  let out = '';
  const segs = content.split(/BT|ET/);
  for (const seg of segs) {
    const parts = [];
    const re = /\(((?:\\.|[^\\()])*)\)\s*(?:Tj|TJ|')|\[((?:[^\]]|\\.)*)\]\s*TJ/g;
    let m;
    while ((m = re.exec(seg))) {
      if (m[1] !== undefined) {
        parts.push(aiimpPdfUnescape(m[1]));
      } else {
        const inner = m[2], ire = /\(((?:\\.|[^\\()])*)\)/g;
        let im;
        while ((im = ire.exec(inner))) parts.push(aiimpPdfUnescape(im[1]));
      }
    }
    if (parts.length) out += parts.join('') + '\n';
  }
  return out;
}

async function aiimpPdfText(buf) {
  const u8 = new Uint8Array(buf);
  const latin = new TextDecoder('latin1').decode(u8);
  let out = '';
  const re = /stream\r?\n?/g;
  let m, guard = 0;
  while ((m = re.exec(latin)) && guard++ < 4000) {
    const start = m.index + m[0].length;
    const end = latin.indexOf('endstream', start);
    if (end < 0) break;
    let chunk = u8.subarray(start, end);
    let txt = '';
    if (typeof DecompressionStream !== 'undefined') {
      try {
        const st = new Blob([chunk]).stream().pipeThrough(new DecompressionStream('deflate'));
        txt = new TextDecoder('latin1').decode(new Uint8Array(await new Response(st).arrayBuffer()));
      } catch (e) { txt = ''; }
    }
    if (!txt) txt = new TextDecoder('latin1').decode(chunk);
    if (/BT|Tj|TJ/.test(txt)) out += aiimpPdfPageText(txt);
    re.lastIndex = end + 9;
  }
  return out;
}

/* ---------- 统一取文本 ---------- */
async function aiimpReadFile(file) {
  const ext = (file.name.split('.').pop() || '').toLowerCase();
  if (['txt', 'md', 'csv', 'json', 'text'].indexOf(ext) >= 0) {
    return await file.text();
  }
  const buf = await file.arrayBuffer();
  if (ext === 'docx') return await aiimpDocxText(buf);
  if (ext === 'xlsx') return await aiimpXlsxText(buf);
  if (ext === 'pdf') return await aiimpPdfText(buf);
  if (ext === 'xls' || ext === 'doc') throw new Error('老版 .xls / .doc 不支持，请用 Excel/Word 另存为 .xlsx / .docx');
  throw new Error('不支持的文件类型 .' + ext);
}

/* ---------- 切段 ---------- */
function aiimpChunks(text, size) {
  const lines = String(text || '').replace(/\r/g, '').split('\n');
  const chunks = [];
  let cur = '';
  for (const line of lines) {
    if (cur.length + line.length + 1 > size && cur.trim()) { chunks.push(cur); cur = ''; }
    cur += line + '\n';
    while (cur.length > size * 1.6) { chunks.push(cur.slice(0, size)); cur = cur.slice(size); }
  }
  if (cur.trim()) chunks.push(cur);
  return chunks;
}

function aiimpParseArray(txt) {
  let s = String(txt || '').trim();
  s = s.replace(/^```[a-zA-Z]*\s*/, '').replace(/```\s*$/, '').trim();
  const a = s.indexOf('['), b = s.lastIndexOf(']');
  if (a >= 0 && b > a) s = s.slice(a, b + 1);
  try { const v = JSON.parse(s); return Array.isArray(v) ? v : (v.questions || []); } catch (e) {}
  try { const v = JSON.parse(sanitizeJson(s)); return Array.isArray(v) ? v : (v.questions || []); } catch (e) {}
  return [];
}

/* 请求参数：官方 DeepSeek 关掉思考模式（题库抽取用不到，慢 2~3 倍） */
function aiimpBodyOpts() {
  const o = { temperature: 0 };
  try {
    const c = (state.settings && state.settings.ai) || {};
    const host = String(c.base || '').toLowerCase();
    if (host.indexOf('api.deepseek.com') >= 0) o.thinking = { type: 'disabled' };
  } catch (e) {}
  return o;
}

/* ---------- 进度与取消 ---------- */
let aiImpJob = null;

function aiimpProgShow(show) {
  const p = $('#aiimp-prog');
  if (p) p.classList.toggle('hidden', !show);
}
function aiimpProgSet(pct, label) {
  const fill = $('#aiimp-fill'), el = $('#aiimp-pct');
  if (fill) fill.style.width = Math.max(0, Math.min(100, pct)) + '%';
  if (el && label != null) el.textContent = label;
}
function aiimpBusy(busy) {
  const inp = $('#aiimp-file'), btn = $('#aiimp-cancel');
  if (inp) inp.disabled = !!busy;
  if (btn) btn.disabled = !busy;
  if (busy) aiimpProgShow(true);
}
function aiimpCancel() {
  if (!aiImpJob) return;
  aiImpJob.cancel = true;
  try { if (aiImpJob.ac) aiImpJob.ac.abort(); } catch (e) {}
  aiimpProgSet(0, '已取消');
  aiimpLog('已取消导入，没有写入任何题库。');
  toast('已取消导入');
  aiimpBusy(false);
  setTimeout(() => { if (!aiImpJob) aiimpProgShow(false); }, 1200);
}

/* ---------- 主流程 ---------- */
async function aiimpRun(file) {
  if (aiImpJob) { toast('还有一次转换在进行中'); return; }
  if (!aiReady()) {
    aiimpLog('还没配置 AI 接口。请先到「我的 → AI 接口」填地址 / Key / 模型，再回来转换。');
    toast('先去「我的 → AI 接口」配置');
    return;
  }
  aiImpJob = { cancel: false, ac: (typeof AbortController !== 'undefined') ? new AbortController() : null };
  const job = aiImpJob;
  const signal = job.ac ? job.ac.signal : undefined;
  aiimpBusy(true);
  aiimpProgSet(3, '读取文件…');

  const stamp = aiimpStamp();
  const baseName = aiimpSafeName(file.name);
  try {
    aiimpLog('正在读取文件：' + file.name + ' …');
    let text = await aiimpReadFile(file);
    if (job.cancel) return;
    text = String(text || '').replace(/[ \t]+\n/g, '\n').trim();
    if (text.length < 20) throw new Error('没抽到文字。如果是扫描版 PDF（整页图片），需要先 OCR');
    const MAX = 400000;
    let truncated = false;
    if (text.length > MAX) { text = text.slice(0, MAX); truncated = true; }

    const chunks = aiimpChunks(text, 4500);
    if (chunks.length > 40) throw new Error('文件太大，切成了 ' + chunks.length + ' 段。请先拆成几个小文件再转');
    aiimpLog('已抽取 ' + text.length + ' 字，分 ' + chunks.length + ' 段交给 AI 整理…');
    aiimpProgSet(8, '已抽取 ' + text.length + ' 字 · 分 ' + chunks.length + ' 段');

    const all = [];
    const t0 = Date.now();
    const CONC = Math.min(4, chunks.length);
    let cursor = 0, doneCount = 0, failed = 0;
    const tick = () => {
      const sec = Math.round((Date.now() - t0) / 1000);
      aiimpProgSet(8 + Math.round(doneCount / chunks.length * 84),
        'AI 整理中 ' + doneCount + ' / ' + chunks.length + ' 段 · ' + sec + ' 秒');
      aiimpLog('AI 正在整理：已完成 ' + doneCount + ' / ' + chunks.length + ' 段 · ' + sec + ' 秒（' + CONC + ' 路并行）');
    };
    tick();
    const worker = async () => {
      while (true) {
        if (job.cancel) return;
        const i = cursor++;
        if (i >= chunks.length) return;
        try {
          const ans = await aiChat([
            { role: 'system', content: AI_IMPORT_PROMPT },
            { role: 'user', content: '题库原文（第 ' + (i + 1) + ' 段，共 ' + chunks.length + ' 段）：\n\n' + chunks[i] }
          ], Object.assign(aiimpBodyOpts(), { signal: signal, _timeout: 150000 }));
          if (job.cancel) return;
          const arr = aiimpParseArray(ans);
          arr.forEach(q => { if (q && (q.question || q.title)) all.push(q); });
        } catch (err) {
          if (job.cancel) return;
          failed++;
        }
        doneCount++;
        tick();
      }
    };
    await Promise.all(Array.from({ length: CONC }, worker));
    if (job.cancel) return;
    if (!all.length) {
      throw new Error(failed === chunks.length
        ? '每一段都请求失败，检查网络或 AI 接口（可能是限流）'
        : 'AI 没有返回可用题目，可能是文件里没有成套题目，或模型改写了格式');
    }

    aiimpProgSet(94, '校验并导入…');
    const seen = {}, qs = [];
    let dup = 0, bad = 0;
    all.forEach(raw => {
      const q = normalizeQ(raw);
      if (!q.question || q.question.length < 2) { bad++; return; }
      const key = q.question.replace(/\s+/g, '').slice(0, 60);
      if (seen[key]) { dup++; return; }
      seen[key] = 1;
      qs.push(q);
    });
    if (!qs.length) throw new Error('整理出来的题目都是空的');

    let name = baseName;
    if (state.banks.some(x => x.name === name)) {
      let n = 2;
      while (state.banks.some(x => x.name === name + '（AI' + n + '）')) n++;
      name = name + '（AI' + n + '）';
    }
    const bank = normalizeBank({ id: 'bank_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6), name: name, questions: qs });
    state.banks.push(bank);
    state.activeBankId = bank.id;
    saveBanks(); save(); renderAll();

    aiimpProgSet(97, '生成 JSON 备份…');
    aiimpLog('已导入「' + escHtml(name) + '」' + qs.length + ' 题，正在生成 JSON 备份…');
    const payload = JSON.stringify({ banks: [{ id: bank.id, name: bank.name, groupName: '未分组', questions: qs }] }, null, 1);
    const fileName = name + '_' + stamp + '.json';
    const expOut = await saveTextFileAsync(fileName, payload);
    let where = '';
    if (expOut && expOut.ok) where = expOut.where;
    else if (expOut && expOut.cancelled) where = '（已取消保存）';
    else {
      try { fallbackCopy(payload); where = '（没拿到存储路径，已把 JSON 复制到剪贴板）'; } catch (e) { where = '（备份失败）'; }
    }

    const lines = [];
    lines.push('<p><b>来源：</b>' + escHtml(file.name) + '</p>');
    lines.push('<p><b>导入：</b>「' + escHtml(name) + '」共 <b>' + qs.length + '</b> 题，已自动切换过去</p>');
    if (dup || bad) lines.push('<p><b>跳过：</b>' + (dup ? '重复 ' + dup + ' 题' : '') + (dup && bad ? ' · ' : '') + (bad ? '无题干 ' + bad + ' 条' : '') + '</p>');
    if (failed) lines.push('<p><b>注意：</b>有 ' + failed + ' 段请求失败，可能少了一部分题</p>');
    if (truncated) lines.push('<p><b>注意：</b>原文超过 40 万字，只转换了前 40 万字</p>');
    lines.push('<p><b>JSON 备份：</b>' + escHtml(where || '未保存') + '</p>');
    lines.push('<p class="muted">这份 JSON 就是本软件的标准格式，以后可以直接在「粘贴题库」里导入或发给别人。AI 转换可能有漏题，建议先翻一遍题数对不对。</p>');
    $('#aiimp-title').textContent = 'AI 导入完成';
    $('#aiimp-sub').textContent = qs.length + ' 题 · 已导入并备份';
    $('#aiimp-body').innerHTML = lines.join('');
    $('#aiimp-sheet').classList.remove('hidden');
    aiimpProgSet(100, '完成 · ' + Math.round((Date.now() - t0) / 1000) + ' 秒');
    aiimpLog('导入完成：' + qs.length + ' 题（' + Math.round((Date.now() - t0) / 1000) + ' 秒）');
    toast('AI 导入完成：' + qs.length + ' 题');
    setTimeout(() => { if (!aiImpJob) aiimpProgShow(false); }, 1500);
  } catch (e) {
    if (job.cancel) return;
    const msg = (e && e.message) ? e.message : String(e);
    aiimpLog('转换失败：' + msg);
    aiimpProgSet(100, '失败');
    toast('转换失败：' + msg.slice(0, 40));
  } finally {
    if (aiImpJob === job) { aiImpJob = null; aiimpBusy(false); }
  }
}

function initAiImport() {
  const inp = $('#aiimp-file');
  if (inp) {
    inp.onchange = ev => {
      const f = ev.target.files && ev.target.files[0];
      ev.target.value = '';
      if (f) aiimpRun(f);
    };
  }
  const help = $('#aiimp-help');
  if (help) help.onclick = () => {
    $('#aiimp-title').textContent = 'AI 导入能做什么';
    $('#aiimp-sub').textContent = '支持的格式与产出';
    $('#aiimp-body').innerHTML = AI_IMPORT_HELP;
    $('#aiimp-sheet').classList.remove('hidden');
  };
  const cancelBtn = $('#aiimp-cancel');
  if (cancelBtn) cancelBtn.onclick = aiimpCancel;
  const close = $('#aiimp-close');
  if (close) close.onclick = () => $('#aiimp-sheet').classList.add('hidden');
}
initAiImport();

boot();