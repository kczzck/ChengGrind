/* ChengGrind · 学习增强模块（2.7.0）
 * 首次作答统计 / 掌握度 / 错题总账与复活 / 考前冲刺 / 每日结算 / 单题档案 / AI 诊断
 * 只读写 state，不改题库；所有新字段都进 saveNow 的轻量对象。
 */
window.Study2 = (() => {
  const DEF = { masteryOn: true, reviveOn: true, settleOn: true, sprintOn: true, diagOn: true, pairsOn: true, blind: false, reviveDays: 7 };
  const S = () => state.settings || (state.settings = {});
  const feat = k => (S()[k] === undefined ? DEF[k] : !!S()[k]);
  const D = 86400000;
  const dayNo = s => (s ? Math.round(Date.parse(s + 'T00:00:00') / D) : 0);
  const addDay = n => dayStr(n);
  const esc = t => String(t == null ? '' : t).replace(/[&<>"]/g, c => ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;'}[c]));
  const cut = (s, n) => { s = String(s || '').replace(/\s+/g, ' '); return s.length > n ? s.slice(0, n) + '…' : s; };
  const pct = (a, b) => (b ? Math.round(a * 100 / b) + '%' : '—');
  const mmss = ms => { const t = Math.max(0, Math.round(ms / 1000)); return t >= 60 ? Math.floor(t / 60) + '分' + String(t % 60).padStart(2, '0') + '秒' : t + '秒'; };
  const bankOf = id => state.banks.find(b => b.id === id);
  const sheet = () => $('#study2-sheet');

  /* ================= 错题总账 ================= */
  /** state.miss[bid][qid] = {n 错次, last 上次错, cleared, clearTs, reviveAt, src} */
  function ensure() {
    state.miss = state.miss || {};
    (state.banks || []).forEach(b => {
      const m = state.miss[b.id] || (state.miss[b.id] = {});
      const a = (state.answers && state.answers[b.id]) || {};
      // 旧随机练习/复习记录里的错题也并入总账（这些记录本来就存在，只是以前不进错题本）
      const importAnswers = (ans, src) => {
        for (const qid in (ans || {})) {
          const r = ans[qid];
          if (!r || r.correct || r.cleared || m[qid]) continue;
          m[qid] = {n: 1, last: r.ts || Date.now(), cleared: false, clearTs: 0, src, built: 1};
        }
      };
      const rr = (state.randomRuns || {})[b.id];
      if (rr && rr.answers) importAnswers(rr.answers, '随机');
      Object.keys(state.review || {}).forEach(k => { if (k.indexOf(b.id + '::') === 0) importAnswers(state.review[k], '复习'); });
      b.questions.forEach(q => {
        const r = a[q.id];
        if (!r || m[q.id]) return;
        // 旧数据迁移：只在能确定时记账，避免凭空造错题
        if (!r.correct) m[q.id] = {n: 1, last: r.ts || Date.now(), cleared: !!r.cleared, clearTs: r.cleared ? (r.ts || 0) : 0, src: '旧记录', built: 1};
        else if (r.cleared) m[q.id] = {n: 1, last: r.ts || 0, cleared: true, clearTs: r.ts || 0, src: '旧记录', built: 1};
      });
    });
  }

  function tidy() {
    ensure();
    Object.keys(state.miss || {}).forEach(bid => {
      const m = state.miss[bid];
      Object.keys(m).forEach(qid => { const r = m[qid]; if (!r || !(r.n > 0) && r.cleared) delete m[qid]; });
    });
  }

  function missOf(bid, qid) {
    ensure();
    const m = state.miss[bid] || (state.miss[bid] = {});
    return m[qid] || null;
  }

  /** 任意模式答错/答对都进同一本账 */
  function mark(bid, qid, ok, mode) {
    if (!bid || !qid) return;
    ensure();
    const m = state.miss[bid] || (state.miss[bid] = {});
    const rec = m[qid];
    if (ok && !rec) return;            // 没做错过的题不进错题本
    const r = rec || (m[qid] = {n: 0, cleared: false});
    r.src = mode || '练习';
    if (!ok) {
      r.n = (r.n || 0) + 1;
      r.last = Date.now();
      if (r.cleared) r.reviveFail = (r.reviveFail || 0) + 1; // 复活抽查又错
      r.cleared = false;
      r.clearTs = 0;
      r.reviveAt = 0;
    } else if (!r.cleared) {
      r.okRun = (r.okRun || 0) + 1;
    }
    saveDebounced();
  }

  /** 连对达标：移出错题本，并排一次复活抽查 */
  function clear(bid, qid) {
    ensure();
    const rec = (state.miss[bid] || {})[qid];
    if (!rec || rec.cleared) return;
    rec.cleared = true;
    rec.clearTs = Date.now();
    rec.okRun = 0;
    rec.reviveCount = rec.reviveCount || 0;
    rec.reviveAt = dayNo(todayStr()) + Math.max(1, Number(S().reviveDays || 7));
    rec.reviveAt = dayStrFromNo(rec.reviveAt);
  }
  const dayStrFromNo = n => { const d = new Date(n * D); return dateStr(d); };

  function wrongIds(bid) {
    ensure();
    const b = bankOf(bid), m = state.miss[bid] || {};
    if (!b) return [];
    return b.questions.filter(q => m[q.id] && !m[q.id].cleared).map(q => q.id);
  }

  function wrongInfo(bid) {
    ensure();
    const b = bankOf(bid), m = state.miss[bid] || {};
    const t = todayStr();
    let total = 0, fresh = 0, repeat = 0, reviveReady = 0;
    (b ? b.questions : []).forEach(q => {
      const r = m[q.id]; if (!r) return;
      if (!r.cleared) { total++; if (r.last && dateStr(new Date(r.last)) === t) fresh++; if ((r.n || 0) >= 2) repeat++; }
      else if (r.reviveAt && r.reviveAt <= t) reviveReady++;
    });
    return {total, fresh, repeat, reviveReady, cleared: Object.values(m).filter(r => r && r.cleared).length};
  }

  function reviveIds(bid) {
    ensure();
    const b = bankOf(bid), m = state.miss[bid] || {}, t = todayStr();
    if (!b) return [];
    return b.questions.filter(q => { const r = m[q.id]; return r && r.cleared && r.reviveAt && r.reviveAt <= t; }).map(q => q.id);
  }

  /* ================= 掌握度 ================= */
  const LEVELS = [
    {k: 0, key: 'weak', name: '薄弱', color: '#ff5d5d'},
    {k: 1, key: 'fuzzy', name: '模糊', color: '#f0a437'},
    {k: 2, key: 'familiar', name: '熟悉', color: '#4d9dff'},
    {k: 3, key: 'master', name: '已掌握', color: '#3fce87'},
    {k: 4, key: 'new', name: '未学习', color: '#6b7686'}
  ];

  function score(st) {
    if (!st || !st.n) return null;
    const acc = st.ok / st.n;
    const h = Array.isArray(st.h) ? st.h : [];
    const lastK = h.slice(-3);
    const recent = lastK.length ? lastK.filter(x => x[1]).length / lastK.length : acc;
    const f = st.firstOk === undefined ? 0.6 : st.firstOk ? 1 : 0.25;
    let sc = 100 * (acc * 0.4 + recent * 0.4 + f * 0.2);
    if (st.lucky) sc -= Math.min(18, st.lucky * 6);
    if (st.due && st.due < todayStr()) sc -= 12;
    if (h.length && !h[h.length - 1][1]) sc -= 15;
    if (st.n === 1) sc = Math.min(sc, 62);
    return Math.max(0, Math.min(100, Math.round(sc)));
  }

  function levelOf(st) {
    const sc = score(st);
    if (sc === null) return LEVELS[4];
    // 已掌握必须跨天：至少两次作答、命中不同天、不是靠猜
    const h = Array.isArray(st.h) ? st.h : [];
    const days = new Set(h.filter(x => x[1]).map(x => dateStr(new Date(x[0]))));
    const spaced = days.size >= 2 || (st.n >= 2 && st.firstDay && st.firstDay !== todayStr() && st.ok > st.n * 0.7);
    if (sc >= 85 && st.n >= 2 && spaced && !st.lucky) return LEVELS[3];
    if (sc >= 68) return LEVELS[2];
    if (sc >= 42) return LEVELS[1];
    return LEVELS[0];
  }

  function summary(bid) {
    const b = bankOf(bid), st = (state.stats[bid] || {});
    const out = {total: 0, learn: 0, master: 0, familiar: 0, fuzzy: 0, weak: 0, new: 0, fresh: 0, byType: {}, ids: {}};
    if (!b) return out;
    out.total = b.questions.length;
    b.questions.forEach(q => {
      const L = levelOf(st[q.id]);
      out[L.key]++;
      if (L.key !== 'new') {
        out.learn++;
        const t = TYPE_NAME[q.type] || '其他';
        const o = out.byType[t] || (out.byType[t] = {n: 0, m: 0, score: 0});
        o.n++; o.score += (score(st[q.id]) || 0);
        if (L.key === 'master') o.m++;
      }
    });
    return out;
  }

  function masteryRate(bid) {
    const s = summary(bid);
    return s.total ? Math.round((s.master + s.familiar) * 100 / s.total) : 0;
  }

  /* ================= 会话钩子 ================= */
  function onJudge(q, ok, spent, sess) {
    if (!sess) return;
    sess.tally = sess.tally || {n: 0, right: 0, wrong: 0, ms: 0, best: 0, run: 0};
    const t = sess.tally;
    t.n++; t.ms += spent || 0;
    if (ok) { t.right++; t.run++; t.best = Math.max(t.best, t.run); }
    else { t.wrong++; t.run = 0; sess.wrongIds = (sess.wrongIds || []).concat([q.id]); }
    const st = (state.stats[sess.bankId] || {})[q.id];
    if (st && st.n === 1 && st.firstOk === 1) t.newFirst = (t.newFirst || 0) + 1;
    if (!sess.startedAt) sess.startedAt = Date.now();
    saveDebounced();
    // 整轮答完 → 结算
    if (feat('settleOn') && sess.mode !== 'exam' && !sess.settled) {
      const a = sessionAnswers();
      if (sess.ids.length >= 5 && sess.ids.every(id => a[id])) {
        sess.settled = true;
        setTimeout(() => showSettle(sess), 900);
      }
    }
  }

  function sessionStats(sess) {
    const a = answersFor(sess);
    let right = 0, wrong = 0, ms = 0, n = 0;
    sess.ids.forEach(id => { const r = a[id]; if (!r) return; n++; if (r.correct) right++; else wrong++; ms += (r.spent || 0); });
    return {n, right, wrong, ms};
  }
  function answersFor(sess) {
    if (!sess) return {};
    if (sess.mode === 'random' && sess.run) return sess.run.answers || {};
    if (sess.scope) return (state.review && state.review[reviewKey(sess)]) || {};
    return (state.answers && state.answers[sess.bankId]) || {};
  }

  /* ================= 结算页 ================= */
  function showSettle(sess) {
    const t = sess.tally || {n: 0, right: 0, wrong: 0, ms: 0, best: 0};
    const acc = t.n ? Math.round(t.right * 100 / t.n) : 0;
    const avg = t.n ? Math.round(t.ms / t.n) : 0;
    const wrongIds = (sess.wrongIds || []).slice();
    const newMaster = t.newFirst || 0;
    const revived = (sess.revived || []).length;
    openSheet(`<div class="s2-settle">
      <div class="s2-settle-kicker">${sess.title ? esc(sess.title) : '本轮练习'}</div>
      <div class="s2-settle-title">今日练习完成</div>
      <div class="s2-ring" style="--p:${acc}"><b>${acc}%</b><small>正确率</small></div>
      <div class="s2-settle-nums"><span><b>${t.right}</b>正确</span><span><b>${t.wrong}</b>错误</span><span><b>${esc(mmss(t.ms))}</b>用时</span></div>
      <div class="s2-settle-grid">
        <div><small>完成题目</small><b>${t.n} 题</b></div>
        <div><small>平均耗时</small><b>${esc(mmss(avg))}</b></div>
        <div><small>最高连对</small><b>${t.best || 0} 题</b></div>
        <div><small>首次答对</small><b>${newMaster} 题</b></div>
        <div><small>消灭错题</small><b>${revived} 题</b></div>
        <div><small>今日累计</small><b>${(state.today && state.today.count) || 0} 题</b></div>
      </div>
      <div class="s2-settle-acts">
        ${wrongIds.length ? `<button class="btn primary" id="s2-settle-wrong">复习本轮错题 · ${wrongIds.length}</button>` : ''}
        <button class="btn ghost" id="s2-settle-close">收起</button>
      </div>
    </div>`);
    const w = $('#s2-settle-wrong');
    if (w) w.onclick = () => { closeSheet(); beginSubset(sess.bankId, wrongIds, '本轮错题'); };
    $('#s2-settle-close').onclick = closeSheet;
    try { if (window.sfx && S().sound) sfx('combo'); } catch (e) {}
  }

  /* ================= 弹层 ================= */
  function openSheet(html) {
    const el = sheet();
    if (!el) return;
    el.firstElementChild.innerHTML = html;
    el.classList.remove('hidden');
    el.firstElementChild.scrollTop = 0;
    el.onclick = e => { if (e.target === el) closeSheet(); };
  }
  function closeSheet() { const el = sheet(); if (el) el.classList.add('hidden'); }

  /* ================= 徽标/入口刷新 ================= */
  function refresh() {
    const paint = (el,on) => { el.classList.toggle('on',on); el.setAttribute('aria-pressed',String(on)); };
    $$('[data-feat]').forEach(el=>paint(el,feat(el.dataset.feat)));
    $$('[data-s2days]').forEach(el=>paint(el,+el.dataset.s2days===Number(S().reviveDays||7)));
    $('#revive-caption').classList.toggle('hidden',!feat('reviveOn'));
    $('#revive-days-row').classList.toggle('hidden',!feat('reviveOn'));
    $('#pl-mastery').classList.toggle('hidden',!feat('masteryOn'));
    $('#pl-sprint').classList.toggle('hidden',!feat('sprintOn'));
    for(const id of ['s2-mastery','s2-sprint','s2-revive-run','s2-diag']) $('#'+id).classList.toggle('hidden',!bank());

    const b = state.banks.find(x => x.id === state.activeBankId);
    if (!b) return;
    const w = wrongInfo(b.id);
    const badge = $('#s2-revive-n');
    if (badge) { badge.textContent = w.reviveReady ? String(w.reviveReady) : ''; badge.classList.toggle('hidden', !w.reviveReady); }
    const mr = $('#s2-mastery-rate');
    if (mr) mr.textContent = feat('masteryOn') ? masteryRate(b.id) + '%' : '';
    const toggle = (sel, on) => { const el = $(sel); if (el) el.classList.toggle('hidden', !on); };
    toggle('#pl-mastery', feat('masteryOn'));
    toggle('#pl-sprint', feat('sprintOn'));
    toggle('#s2-mastery', feat('masteryOn'));
    toggle('#s2-sprint', feat('sprintOn'));
    toggle('#s2-revive-run', feat('reviveOn'));
    toggle('#s2-diag', feat('diagOn'));
    const tw = $('#tile-wrong');
    if (tw) tw.textContent = String(w.total);
    const hw = $('#home-wrong-count');
    if (hw) hw.textContent = String(w.total);
  }

  function saveDebounced() {
    clearTimeout(saveDebounced.t);
    saveDebounced.t = setTimeout(() => { try { save(); } catch (e) {} }, 800);
  }

  return {ensure, tidy, mark, clear, wrongIds, wrongInfo, reviveIds, levelOf, score, summary, masteryRate, onJudge, showSettle, refresh, closeSheet, openSheet, feat, get: k => (S()[k] === undefined ? DEF[k] : S()[k]), LEVELS, _score: score};
})();/* ---------- 掌握度面板 ---------- */
window.Study2.showMastery = function () {
  const S2 = window.Study2;
  const b = state.banks.find(x => x.id === state.activeBankId);
  if (!b) { toast('还没有题库'); return; }
  const s = S2.summary(b.id);
  const rate = s.total ? Math.round((s.master + s.familiar) * 100 / s.total) : 0;
  const bar = S2.LEVELS.filter(L => L.key !== 'new').map(L => {
    const n = s[L.key] || 0;
    return n ? `<i style="width:${n * 100 / s.total}%;background:${L.color}" title="${L.name} ${n}"></i>` : '';
  }).join('') + (s.new ? `<i style="width:${s.new * 100 / s.total}%;background:#3b4351"></i>` : '');
  const types = Object.entries(s.byType).sort((a, b2) => a[1].score / a[1].n - b2[1].score / b2[1].n);
  const stMap = state.stats[b.id] || {};
  const need = b.questions.map(q => ({q, sc: S2._score(stMap[q.id]), L: S2.levelOf(stMap[q.id])}))
    .filter(x => x.sc !== null && x.L.key !== 'master' && x.L.key !== 'new')
    .sort((x, y) => x.sc - y.sc).slice(0, 12);
  const ids = need.filter(x => x.L.key === 'weak' || x.L.key === 'fuzzy').slice(0, 20).map(x => x.q.id);
  const el = $('#study2-sheet');
  el.firstElementChild.innerHTML = `<div class="row-between"><strong>知识掌握度</strong><button class="mini-link" id="s2-close">关闭</button></div>
    <p class="muted small">${esc(b.name)} · 共 ${s.total} 题</p>
    <div class="s2-big"><b>${rate}%</b><small>掌握率（已掌握 + 熟悉）</small></div>
    <div class="s2-bar">${bar}</div>
    <div class="s2-legend">${S2.LEVELS.map(L => `<span><i style="background:${L.color}"></i>${L.name} ${s[L.key] || 0}</span>`).join('')}</div>
    <p><b>按题型</b></p>
    ${types.map(([k, o]) => `<div class="row-between"><span>${esc(k)} · ${o.m}/${o.n} 已掌握</span><b>${Math.round(o.score / o.n)} 分</b></div><progress value="${o.score / o.n}" max="100"></progress>`).join('') || '<p class="muted small">还没有可判断的记录。</p>'}
    <p><b>最该补的 ${need.length} 题</b></p>
    ${need.map(x => `<button class="s2-line" data-q="${esc(x.q.id)}"><span class="s2-dot" style="background:${x.L.color}"></span><span class="s2-line-t">${esc(cut(x.q.question, 42))}</span><b>${x.sc}</b></button>`).join('') || '<p class="muted small">暂无。</p>'}
    ${ids.length ? `<button class="btn primary" id="s2-mastery-run">练这些薄弱题 · ${ids.length}</button>` : ''}
    <p class="small muted">掌握度综合历史正确率、最近三次表现、首次作答、蒙对次数与复习间隔；单次快速答对不会直接算已掌握，需要隔天再做对。</p>`;
  el.classList.remove('hidden');
  el.firstElementChild.scrollTop = 0;
  el.onclick = e => { if (e.target === el) el.classList.add('hidden'); };
  $('#s2-close').onclick = () => el.classList.add('hidden');
  el.querySelectorAll('[data-q]').forEach(x => x.onclick = () => { el.classList.add('hidden'); S2.showProfile(x.dataset.q,b.id); });
  const run = $('#s2-mastery-run');
  if (run) run.onclick = () => { el.classList.add('hidden'); beginSubset(b.id, ids, '薄弱专项'); };
};

/* ---------- 考前冲刺 ---------- */
window.Study2.showSprint = function () {
  const S2 = window.Study2;
  const b = state.banks.find(x => x.id === state.activeBankId);
  if (!b) { toast('还没有题库'); return; }
  const plan = (state.plans || {})[b.id];
  const days = plan && plan.date ? Math.round((Date.parse(plan.date) - Date.parse(todayStr())) / 86400000) : null;
  const st = state.stats[b.id] || {}, mm = (state.miss && state.miss[b.id]) || {};
  const pools = {wrong: [], lucky: [], due: [], fresh: [], weak: []};
  b.questions.forEach(q => {
    const r = st[q.id], m = mm[q.id];
    if (m && !m.cleared && (m.n || 0) >= 2) pools.wrong.push(q.id);
    if (r && r.lucky && (!m || m.cleared)) pools.lucky.push(q.id);
    if (r && r.due && r.due <= todayStr()) pools.due.push(q.id);
    if (!r || !r.n) pools.fresh.push(q.id);
    if (r && r.n && S2.levelOf(r).key === 'weak') pools.weak.push(q.id);
  });
  const order = days !== null && days <= 7 ? ['wrong', 'lucky', 'due', 'weak', 'fresh'] : ['due', 'wrong', 'fresh', 'lucky', 'weak'];
  let size = days === null ? 40 : days <= 3 ? 60 : days <= 7 ? 60 : days <= 14 ? 40 : 20;
  const seen = new Set(), ids = [];
  order.forEach(k => pools[k].forEach(id => { if (ids.length < size && !seen.has(id)) { seen.add(id); ids.push(id); } }));
  const total = {wrong: pools.wrong.length, lucky: pools.lucky.length, due: pools.due.length, fresh: pools.fresh.length, weak: pools.weak.length};
  const avg = Math.max(12000, (() => { const r = state.recent || []; if (!r.length) return 22000; return r.reduce((a, x) => a + (x.ms || 0), 0) / r.length; })());
  const est = Math.ceil(ids.length * avg / 60000);
  const el = $('#study2-sheet');
  el.firstElementChild.innerHTML = `<div class="row-between"><strong>考前冲刺</strong><button class="mini-link" id="s2-close">关闭</button></div>
    <div class="s2-big"><b>${days === null ? '未设计划' : days > 0 ? days + ' 天' : days === 0 ? '今天' : '已过'}</b><small>${days === null ? '设置考试日期后按剩余天数调整配比' : '距离考试'}</small></div>
    <div class="s2-settle-grid">
      <div><small>高频错题</small><b>${total.wrong}</b></div>
      <div><small>侥幸答对</small><b>${total.lucky}</b></div>
      <div><small>到期复习</small><b>${total.due}</b></div>
      <div><small>薄弱题</small><b>${total.weak}</b></div>
      <div><small>剩余新题</small><b>${total.fresh}</b></div>
      <div><small>预计用时</small><b id="sp-est" data-avg="${avg}">${est} 分</b></div>
    </div>
    <div class="chip-row" id="s2-sprint-size">${[20, 40, 60].map(n => `<button class="chip ${n === size ? 'on' : ''}" data-size="${n}">${n} 题</button>`).join('')}</div>
    <p class="pl-tint">${ids.length ? `已挑出 ${ids.length} 题：先错题和到期复习，再补新题。` : '当前题库已经有足够记录，去刷几题再来。'}</p>
    ${ids.length ? `<div class="s2-preview">${ids.slice(0, 5).map(id => { const q = b.questions.find(x => x.id === id); return `<div class="s2-line"><span class="s2-line-t">${esc(cut(q ? q.question : id, 40))}</span></div>`; }).join('')}<div class="muted small">…</div></div>` : ''}
    <button class="btn primary" id="s2-sprint-run" ${ids.length ? '' : 'disabled'}>开始冲刺练习</button>`;
  el.classList.remove('hidden');
  el.onclick = e => { if (e.target === el) el.classList.add('hidden'); };
  $('#s2-close').onclick = () => el.classList.add('hidden');
  el.querySelectorAll('[data-size]').forEach(x => x.onclick = () => { S2._size = +x.dataset.size; S2.showSprint2(+x.dataset.size); });
  const run = $('#s2-sprint-run');
  if (run) run.onclick = () => { el.classList.add('hidden'); const s = beginSubset(b.id, ids, '考前冲刺'); };
};

/* 重新计算指定题量的冲刺包 */
window.Study2.showSprint2 = function (size) {
  const S2 = window.Study2;
  const b = state.banks.find(x => x.id === state.activeBankId); if (!b) return;
  const st = state.stats[b.id] || {}, mm = (state.miss && state.miss[b.id]) || {};
  const plan = (state.plans || {})[b.id];
  const days = plan && plan.date ? Math.round((Date.parse(plan.date) - Date.parse(todayStr())) / 86400000) : null;
  const pools = {wrong: [], lucky: [], due: [], fresh: [], weak: []};
  b.questions.forEach(q => {
    const r = st[q.id], m = mm[q.id];
    if (m && !m.cleared && (m.n || 0) >= 2) pools.wrong.push(q.id);
    if (r && r.lucky && (!m || m.cleared)) pools.lucky.push(q.id);
    if (r && r.due && r.due <= todayStr()) pools.due.push(q.id);
    if (!r || !r.n) pools.fresh.push(q.id);
    if (r && r.n && S2.levelOf(r).key === 'weak') pools.weak.push(q.id);
  });
  const order = days !== null && days <= 7 ? ['wrong', 'lucky', 'due', 'weak', 'fresh'] : ['due', 'wrong', 'fresh', 'lucky', 'weak'];
  const seen = new Set(), ids = [];
  order.forEach(k => pools[k].forEach(id => { if (ids.length < size && !seen.has(id)) { seen.add(id); ids.push(id); } }));
  const el = $('#study2-sheet');
  el.querySelectorAll('[data-size]').forEach(x => x.classList.toggle('on', +x.dataset.size === size));
  $('#sp-est').textContent = Math.ceil(ids.length * +$('#sp-est').dataset.avg/60000)+' 分';
  el.querySelector('.pl-tint').textContent = ids.length ? `已挑出 ${ids.length} 题：先错题和到期复习，再补新题。` : '当前没有可用的冲刺题。';
  if(el.querySelector('.s2-preview')) el.querySelector('.s2-preview').innerHTML = ids.slice(0, 5).map(id => { const q = b.questions.find(x => x.id === id); return `<div class="s2-line"><span class="s2-line-t">${esc(cut(q ? q.question : id, 40))}</span></div>`; }).join('') + '<div class="muted small">…</div>';
  const run = $('#s2-sprint-run');
  run.disabled = !ids.length;
  run.onclick = () => { el.classList.add('hidden'); beginSubset(b.id, ids, '考前冲刺'); };
};

/* ---------- 单题成长档案 ---------- */
window.Study2.showProfile = function (qid, selectedBank) {
  const S2 = window.Study2;
  const bid = selectedBank || (session && session.bankId) || state.activeBankId;
  const b = state.banks.find(x => x.id === bid);
  const q = b && b.questions.find(x => x.id === qid);
  const st = (state.stats[bid] || {})[qid] || {};
  const L = S2.levelOf(st);
  const h = Array.isArray(st.h) ? st.h.slice().reverse() : [];
  const notes = (state.notes[bid] || {})[qid] || '';
  const miss = (state.miss && state.miss[bid] || {})[qid];
  const el = $('#study2-sheet');
  el.firstElementChild.innerHTML = `<div class="row-between"><strong>单题成长档案</strong><button class="mini-link" id="s2-close">关闭</button></div>
    <p class="muted small">${esc(cut(q ? q.question : '题目', 60))}</p>
    <div class="s2-big"><b style="color:${L.color}">${L.name}</b><small>${S2._score(st) === null ? '还没有作答记录' : '掌握度 ' + S2._score(st) + ' 分'}</small></div>
    <div class="s2-settle-grid">
      <div><small>累计作答</small><b>${st.n || 0} 次</b></div>
      <div><small>全部正确率</small><b>${pct(st.ok || 0, st.n || 0)}</b></div>
      <div><small>首次作答</small><b>${st.firstOk === 1 ? '答对' : st.firstOk === 0 ? '答错' : '未知'}</b></div>
      <div><small>平均耗时</small><b>${st.tn ? esc(mmss(st.ms / st.tn)) : '—'}</b></div>
      <div><small>错题次数</small><b>${miss ? (miss.n || 0) : 0} 次</b></div>
      <div><small>下次复习</small><b>${st.due || '—'}</b></div>
    </div>
    <p><b>答题记录</b></p>
    ${h.length ? h.map(x => `<div class="s2-hist ${x[1] ? 'ok' : 'no'}"><span>${esc(dateStr(new Date(x[0])))}</span><b>${x[1] ? '✓ 正确' : '✗ 错误'}</b><small>${esc(mmss(x[2] || 0))}${x[3] ? ' · ' + esc(x[3]) : ''}</small></div>`).join('') : '<p class="muted small">旧记录未保存逐次明细，从 2.7.0 起开始记录。</p>'}
    ${notes ? `<p><b>我的笔记</b></p><div class="pl-tint">${esc(notes)}</div>` : ''}
    <button class="btn ghost" id="s2-prof-run">单独练这道</button>`;
  el.classList.remove('hidden');
  el.firstElementChild.scrollTop = 0;
  el.onclick = e => { if (e.target === el) el.classList.add('hidden'); };
  $('#s2-close').onclick = () => el.classList.add('hidden');
  $('#s2-prof-run').onclick = () => { el.classList.add('hidden'); beginSubset(bid, [qid], '单题重练'); };
};

/* ---------- AI 学习诊断 ---------- */
window.Study2.diag = async function () {
  const S2 = window.Study2;
  const b = state.banks.find(x => x.id === state.activeBankId);
  if (!b) { toast('还没有题库'); return; }
  if (!aiReady()) { toast('先在「我的 → AI 接口」填好 Key'); return; }
  const st = state.stats[b.id] || {}, mm = (state.miss && state.miss[b.id]) || {};
  let fn = 0, fok = 0, unknown = 0, lucky = 0, over = 0, totalMs = 0, tn = 0;
  const typeAgg = {};
  b.questions.forEach(q => {
    const r = st[q.id]; if (!r || !r.n) return;
    if (r.firstOk === 1) { fn++; fok++; } else if (r.firstOk === 0) fn++; else unknown++;
    if (r.lucky) lucky += r.lucky;
    if (r.due && r.due <= todayStr()) over++;
    if (r.tn) { totalMs += r.ms; tn += r.tn; }
    const k = TYPE_NAME[q.type] || '其他', o = typeAgg[k] || (typeAgg[k] = {n: 0, ok: 0});
    o.n += r.n; o.ok += r.ok;
  });
  const weak = b.questions.map(q => ({q, r: st[q.id]})).filter(x => x.r && S2.levelOf(x.r).key === 'weak')
    .sort((x, y) => (S2._score(x.r) || 0) - (S2._score(y.r) || 0)).slice(0, 15);
  const payload = {
    题库: b.name, 总题数: b.questions.length,
    首次作答: {覆盖: fn, 答对: fok, 未知: unknown, 首次正确率: pct(fok, fn)},
    全部作答: {次数: Object.values(st).reduce((a, r) => a + (r.n || 0), 0), 正确率: pct(Object.values(st).reduce((a, r) => a + (r.ok || 0), 0), Object.values(st).reduce((a, r) => a + (r.n || 0), 0))},
    蒙对次数: lucky, 到期未复习: over, 平均每题秒: tn ? Math.round(totalMs / tn / 1000) : null,
    题型: Object.fromEntries(Object.entries(typeAgg).map(([k, o]) => [k, pct(o.ok, o.n)])),
    薄弱题样例: weak.map(x => cut(x.q.question, 50)),
    错因: (Object.values(state.journal || {}).reduce((a, d) => { for (const [k, v] of Object.entries((d && d.causes) || {})) a[k] = (a[k] || 0) + v; return a; }, {}))
  };
  const el = $('#study2-sheet');
  el.firstElementChild.innerHTML = `<div class="row-between"><strong>AI 学习诊断</strong><button class="mini-link" id="s2-close">关闭</button></div><p class="muted small">正在把本机统计（不含题干全文和 Key）发给已配置的 AI…</p><div class="s2-loading">分析中…</div>`;
  el.classList.remove('hidden');
  $('#s2-close').onclick = () => el.classList.add('hidden');
  let out = '';
  try {
    const r = await aiChat([
      {role: 'system', content: '你是备考教练。根据用户提供的真实统计数据做诊断，只能引用给出的数字，禁止编造题目内容或数据。用简洁中文，分「结论」「问题」「建议」三段，每段 2-4 条，不要使用 Markdown 星号。'},
      {role: 'user', content: '这是我从刷题软件导出的统计：\n' + JSON.stringify(payload, null, 1)}
    ], {temperature: 0.3});
    out = (r && r.trim()) || 'AI 没有返回内容。';
  } catch (e) { out = '诊断失败：' + e.message; }
  el.firstElementChild.innerHTML = `<div class="row-between"><strong>AI 学习诊断</strong><button class="mini-link" id="s2-close">关闭</button></div>
    <div class="pl-tint small">数据：首次正确率 ${pct(fok, fn)}（覆盖 ${fn} 题${unknown ? '，旧记录 ' + unknown + ' 题未区分' : ''}）· 蒙对 ${lucky} 次 · 到期 ${over} 题</div>
    <div class="s2-diag">${esc(out).replace(/\n/g, '<br>')}</div>
    ${weak.length ? `<button class="btn primary" id="s2-diag-run">练这 ${Math.min(weak.length, 20)} 道薄弱题</button>` : ''}
    <p class="small muted">AI 依据本地统计生成，可能有误；结论里的数字都来自上方统计。</p>`;
  el.firstElementChild.scrollTop = 0;
  $('#s2-close').onclick = () => el.classList.add('hidden');
  const run = $('#s2-diag-run');
  if (run) run.onclick = () => { el.classList.add('hidden'); beginSubset(b.id, weak.slice(0, 20).map(x => x.q.id), '薄弱专项'); };
};

/* ---------- 设置与入口绑定 ---------- */
function bindStudy2() {
  if (!window.Study2) return;
  const S2 = window.Study2;
  try { S2.tidy(); } catch (e) {}
  const set = (k, v) => { state.settings[k] = v; save(); S2.refresh(); renderHabits && renderHabits(); renderMeSummaries && renderMeSummaries(); };
  $$('[data-feat]').forEach(el => el.onclick = () => set(el.dataset.feat, !S2.feat(el.dataset.feat)));
  $$('[data-s2days]').forEach(el => el.onclick = () => set('reviveDays', Number(el.dataset.s2days)));
  const open = (id, fn) => { const el = $(id); if (el) el.onclick = fn; };
  open('#s2-mastery', S2.showMastery);
  open('#s2-sprint', S2.showSprint);
  open('#s2-pin', () => {
    if (!window.NativeUI || !window.NativeUI.pinWidget) { toast('网页预览里没有桌面小组件，请用安卓版'); return; }
    try { pushWidget(); if(window.NativeUI.pinWidget()!=='requested') toast('请长按桌面 → 小组件 → ChengGrind 今日'); } catch (e) { toast('添加失败：' + e.message); }
  });
  const syncOpen = () => { if (window.CGSync) CGSync.open(); else toast('同步模块没加载'); };
  open('#me-sync', syncOpen);
  open('#s2-diag', S2.diag);
  open('#s2-revive-run', () => {
    const b = state.banks.find(x => x.id === state.activeBankId); if (!b) return;
    const ids = S2.reviveIds(b.id);
    if (!ids.length) { toast('还没有到期的复活抽查'); return; }
    const s = beginSubset(b.id, ids, '复活抽查');
    if (s) s.revived = ids;
  });
  open('#pl-sprint', () => (S2.feat('sprintOn') ? S2.showSprint() : S2.showSprint()));
  open('#pl-mastery', S2.showMastery);
  S2.refresh();
}

/* 供面板复用的小工具（与模块内同名，作用域独立） */
function esc(t){ return String(t == null ? '' : t).replace(/[&<>"]/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c])); }
function cut(s, n){ s = String(s || '').replace(/\s+/g, ' '); return s.length > n ? s.slice(0, n) + '…' : s; }
function pct(a, b){ return b ? Math.round(a * 100 / b) + '%' : '—'; }
function mmss(ms){ const t = Math.max(0, Math.round(ms / 1000)); return t >= 60 ? Math.floor(t / 60) + '分' + String(t % 60).padStart(2, '0') + '秒' : t + '秒'; }
