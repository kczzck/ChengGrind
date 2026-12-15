/* 主动回忆与易混题。宿主完成答题页渲染后调用 Compare.render(q, ans)。 */
window.Compare = (() => {
  'use strict';
  const byId = id => document.getElementById(id);
  const takingExam = () => session?.mode === 'exam' && !session.examSubmitted;
  const allowed = () => {
    const s = state.settings || {};
    if (s.pairs === false) return false;
    return !(s.pairs === undefined && s.pairsOn === false); // 兼容 b:设置页的 pairsOn
  };
  let view, layer, opener, backWrapped = false;

  function node(tag, cls, text) {
    const el = document.createElement(tag);
    if (cls) el.className = cls;
    if (text != null) el.textContent = text;
    return el;
  }
  function button(label, fn, cls = 'cmp-btn') {
    const el = node('button', cls, label);
    el.type = 'button'; el.onclick = fn;
    return el;
  }
  function styles() {
    if (byId('compare-style')) return;
    const css = node('style'); css.id = 'compare-style';
    css.textContent = `
#q-card.cmp-recall #q-options,#q-card.cmp-recall .action-row,#q-card.cmp-recall #result-box{display:none!important}
#cmp-show,#cmp-open,#compare-sheet .cmp-btn{font:600 15px/1.5 inherit;font-family:inherit;font-size:15px;font-weight:600;line-height:1.5;color:var(--text);background:var(--card2);border:1px solid var(--line);border-radius:99px;padding:9px 15px;min-height:42px;cursor:pointer}
#cmp-show,#cmp-open{width:100%;margin-top:14px;border-color:var(--accent)}
#cmp-show{border-radius:17px;padding:17px 10px;background:var(--accent-soft);font-size:17px}
#cmp-show small{display:block;font-size:13px;font-weight:400;margin-bottom:6px}
#compare-sheet{z-index:105;padding-top:calc(12px + var(--safe-top,0px));padding-bottom:calc(12px + var(--safe-bottom,0px));overscroll-behavior:contain}
#compare-sheet .sheet-card{max-height:100%;padding:14px;display:flex;flex-direction:column;overflow:hidden;color:var(--text);background:var(--card)}
#compare-sheet .cmp-bar{display:flex;align-items:center;justify-content:space-between;flex:none;font-size:19px}
#compare-sheet .cmp-nav{margin-top:10px;font-size:13px;font-variant-numeric:tabular-nums;text-align:center;color:var(--muted)}
#compare-sheet .cmp-nav button{padding:6px 12px;font-size:14px;white-space:nowrap}
#compare-sheet button:disabled{opacity:.42}
#compare-sheet .cmp-body{min-height:0;overflow:auto;overscroll-behavior:contain;margin:12px 0;overflow-wrap:anywhere;line-height:1.55}
#compare-sheet .cmp-info{color:var(--muted);font-size:13px}
#compare-sheet .cmp-box{background:var(--card2);border-radius:15px;padding:12px 14px;margin-top:9px}
#compare-sheet .cmp-stem{margin:6px 0;white-space:pre-wrap;font-size:var(--q-size,19px);font-weight:600}
#compare-sheet mark:empty{display:none}
#compare-sheet mark{color:inherit;background:transparent;font-weight:700;padding-bottom:1px;border-bottom:2px solid var(--accent)}
#compare-sheet .cmp-answer{font-size:15px;font-weight:700;white-space:pre-wrap}
#compare-sheet .cmp-opts-title{margin-top:10px;font-size:12px;color:var(--muted)}
#compare-sheet .cmp-opt{padding:6px 9px;margin-top:4px;border-left:3px solid transparent;white-space:pre-wrap;font-size:var(--opt-size,16px)}
#compare-sheet .cmp-right{font-weight:700;border-left-color:var(--green);border-radius:2px}
#compare-sheet .cmp-run{flex:none;width:100%;padding:12px}
@media(min-width:620px){#compare-sheet .cmp-cols{display:flex;gap:12px;align-items:flex-start}#compare-sheet .cmp-cols>.cmp-box{flex:1;min-width:0}#compare-sheet .cmp-cols>.cmp-box+.cmp-box{margin-top:0}}`;
    document.head.append(css);
  }

  // 返回键优先关闭对比层：宿主 SHEET_CLOSERS 不认后加的节点，这里懒包装一次。
  function hookBack() {
    if (backWrapped || typeof window.__onBack !== 'function') return;
    backWrapped = true;
    const inner = window.__onBack;
    window.__onBack = function () {
      if (layer && document.body.contains(layer)) { close(); return true; }
      return inner.apply(this, arguments);
    };
  }

  function render(q, ans) {
    close();
    hookBack();
    const card = byId('q-card'), opts = byId('q-options');
    byId('cmp-show')?.remove(); byId('cmp-open')?.remove();
    card?.classList.remove('cmp-recall');
    const same = view && view.s === session && view.q === q && !view.done;
    const shown = same && view.shown;
    view = null;
    if (!q || takingExam()) return;
    view = {q, s:session, done:!!ans, shown:false};
    // 仅遮住宿主控件，保留乱序、选中状态、提交事件和原有显隐设置。
    if (!ans && state.settings.blind && session?.mode !== 'exam' &&
        q.type !== 'SHORT' && q.options?.length && card && opts) {
      if (shown) { view.shown = true; return; }
      const reveal = button('显示选项', e => {
        if (byId('cmp-show') !== reveal) return;
        view.shown = true;
        card.classList.remove('cmp-recall'); reveal.remove();
        if (!e.detail) opts.querySelector('button')?.focus({preventScroll:true});
      });
      reveal.id = 'cmp-show'; reveal.setAttribute('aria-controls','q-options');
      reveal.prepend(node('small','','先回忆答案，再看选项'));
      card.classList.add('cmp-recall'); opts.before(reveal);
    }
    if (ans && allowed()) {
      styles();
      const btn = button('易混题对比  ›', () => open(q)); btn.id = 'cmp-open';
      const line = byId('answer-line');
      if (line) line.after(btn); else byId('result-box')?.append(btn);
    }
    if (card?.classList.contains('cmp-recall')) styles();
  }

  // 只在打开时扫描本题库。连续二字组为主，单字补足短题和插字情况。
  const clean = q => String(q.question || '').normalize('NFKC').toLowerCase()
    .replace(/[\s，。！？、；：,.!?;:()【】“”‘’_]/g,'');
  function grams(s) {
    const set = new Set();
    for (let i = 1; i < s.length; i++) set.add(s.slice(i-1,i+1));
    return set;
  }
  function dice(a,b) {
    let hits = 0;
    for (const key of a) if (b.has(key)) hits++;
    return 2*hits / (a.size + b.size || 1);
  }
  function matches(q, bank) {
    const base = clean(q), pairs = grams(base), letters = new Set(base), out = [];
    if (!base) return out;
    for (const other of bank.questions) {
      if (q.id === other.id) continue;
      const s = clean(other);
      if (!s || Math.min(base.length,s.length) < .32*Math.max(base.length,s.length)) continue;
      const score = s === base ? 1 : .72*dice(pairs,grams(s)) + .28*dice(letters,new Set(s));
      if (score >= .42) out.push({other,score});
    }
    return out.sort((a,b)=>b.score-a.score).slice(0,5);
  }

  // LCS 标记两侧增删改字；长题只比较公共首尾，避免大段导入文本占用平方级内存。
  function marks(a,b) {
    const x = Array.from(String(a)), y = Array.from(String(b));
    let i = x.length, j = y.length;
    const sameX = new Uint8Array(i), sameY = new Uint8Array(j);
    const keep = () => { sameX[--i] = sameY[--j] = 1; };
    while (i && j && x[i-1] === y[j-1]) keep();
    let k = 0;
    while (k < i && k < j && x[k] === y[k]) {sameX[k] = sameY[k] = 1; k++;}
    if ((i-k+1)*(j-k+1) <= 180000 && i > k && j > k) {
      const w = j-k+1, d = new Uint16Array((i-k+1)*w);
      for (let r = k+1; r <= i; r++) for (let c = k+1; c <= j; c++) {
        const p = (r-k)*w+c-k;
        d[p] = x[r-1] === y[c-1] ? 1+d[p-w-1] : Math.max(d[p-w],d[p-1]);
      }
      while (i > k && j > k) {
        const p = (i-k)*w+j-k;
        if (x[i-1] === y[j-1]) keep();
        else if (d[p-w] > d[p-1]) i--; else j--;
      }
    }
    return [[x,sameX],[y,sameY]];
  }
  function frag(chars,same) {
    const el = document.createDocumentFragment();
    for (let l = 0, r; l < chars.length; l = r) {
      r = l+1;
      while (r < chars.length && same[l] === same[r]) r++;
      const text = chars.slice(l,r).join('');
      el.append(same[l] ? text : node('mark','',text));
    }
    return el;
  }
  function stem(parts) {
    const el = node('div','cmp-stem');
    el.append(frag(parts[0],parts[1]));
    return el;
  }
  /** 同一显示字母的两个选项互相比对，选项里的差异也标出来 */
  const otherLabel = (other,q,key) => {
    const opt = other.options?.find(o => displayKey(other,o.key) === displayKey(q,key));
    return opt ? opt.text : null;
  };

  function describe(q, title, parts, cols, bank, other) {
    const box = node('div','cmp-box');
    const short = q.type === 'SHORT', keys = short ? [] : answerKeys(q);
    const info = title+' · '+(TYPE_NAME[q.type] || q.type)+' #'+(q.number || bank.questions.indexOf(q)+1);
    box.append(node('div','cmp-info',info),stem(parts));
    const order = short ? [] : optionOrder(q);
    const answers = short ? q.answer : keys.map(key => {
      const opt = q.options.find(o => o.key === key);
      return opt ? displayKey(q,key)+'. '+opt.text : key;
    });
    box.append(node('div','cmp-answer','答案：'+(answers.join('、') || '未提供')));
    if (order.length) {
      box.append(node('div','cmp-opts-title','选项'));
      const list = node('div','cmp-opts');
      for (const key of order) {
        const option = q.options.find(o=>o.key === key);
        if (!option) continue;
        const ok = keys.includes(key);
        const row = node('div','cmp-opt'+(ok?' cmp-right':''));
        const text = String(option.text);
        const peer = otherLabel(other,q,key);
        row.append(displayKey(q,key)+'. ');
        const shared = peer == null ? 0 : Array.from(text).filter(ch => peer.includes(ch)).length;
        if (peer != null && peer !== text && shared >= Math.max(2, text.length * 0.4)) {
          const [ownPair] = marks(text,peer);
          row.append(frag(ownPair[0],ownPair[1]));
        } else row.append(text);
        if (ok) row.append('  ✓');
        list.append(row);
      }
      box.append(list);
    }
    cols.append(box);
    return box;
  }

  function close() {
    if (!layer) return false;
    const visible = !layer.classList.contains('hidden');
    layer.remove(); layer = null;
    if (visible && opener?.isConnected) opener.focus({preventScroll:true});
    opener = null;
    return visible;
  }
  function open(q = curQ()) {
    close();
    if (takingExam()) { toast('交卷后才能对比'); return false; }
    if (!allowed()) { toast('易混题对比已关闭'); return false; }
    if (!q || !view?.done || view.q !== q || view.s !== session) {
      toast('请先完成本题'); return false;
    }
    const bank = state.banks.find(b => b.id === session.bankId);
    if (!bank || !bank.questions.includes(q)) { toast('题目已不存在'); return false; }
    const choices = matches(q,bank);
    if (!choices.length) { toast('本题库暂未找到相似题'); return false; }
    cancelQuestionMotion(); styles();
    opener = document.activeElement;
    const sheet = layer = node('div','sheet'); sheet.id = 'compare-sheet';
    const panel = node('div','sheet-card');
    panel.setAttribute('role','dialog'); panel.setAttribute('aria-modal','true');
    panel.setAttribute('aria-label','易混题对比');
    const head = node('div','cmp-bar'), quit = button('关闭',close);
    head.append(node('strong','','易混题对比'),quit);
    const nav = node('div','cmp-bar cmp-nav'), pos = node('span');
    pos.setAttribute('aria-live','polite');
    let at = 0;
    const prev = button('上一题',()=>show(at-1)), next = button('下一题',()=>show(at+1));
    nav.append(prev,pos,next);
    const body = node('div','cmp-body');
    function show(index) {
      const match = choices[index]; if (!match) return;
      at = index;
      const {other,score} = match;
      prev.disabled = at === 0; next.disabled = at+1 === choices.length;
      pos.textContent = `${at+1}/${choices.length} · 相似 ${Math.round(score*100)}%`;
      const cols = node('div','cmp-cols'), [mx,my] = marks(q.question,other.question);
      body.textContent = '';
      body.append(node('div','cmp-info',q.question === other.question ? '题干相同，请核对选项和答案。' : '下划线标出两题不同的字词。'),
        describe(q,'本题',mx,cols,bank,other),describe(other,'相似题',my,cols,bank,q),cols);
      body.scrollTop = 0;
    }
    const ids = [q.id,...choices.map(m=>m.other.id)];
    const run = button(`专项练习 · 共 ${ids.length} 题`,()=>{
      if (sheet !== layer || !close() || takingExam() || !allowed()) return;
      beginSubset(bank.id,ids,'易混题专项');
    },'btn primary cmp-run');
    panel.append(head,nav,body,run); sheet.append(panel);
    sheet.onclick = e => { if (e.target === sheet) close(); };
    sheet.onkeydown = e => {
      if (e.key === 'Escape') close();
      if (e.key === 'Tab' && e.target === (e.shiftKey ? quit : run)) {
        e.preventDefault(); (e.shiftKey ? run : quit).focus();
      }
    };
    show(0); document.body.append(sheet); quit.focus({preventScroll:true});
    return true;
  }
  return {render,open,close};
})();
