/* 每个题库独立规划；专项练习共用本次会话的临时答案。 */
function beginSubset(bankId, ids, title) {
  const b = state.banks.find(x=>x.id===bankId);
  if (!b) return toast('找不到题库');
  const live=new Set(b.questions.map(q=>q.id));
  const list=ids.filter(id=>live.has(id));
  if(!list.length) return toast('暂无可练习的题目');
  state.activeBankId=b.id;
  window._draft={};
  session={bankId:b.id,ids:list,index:0,mode:'ordered',scope:WRONG_SCOPE,temp:{},title};
  go('practice');renderPractice();scrollToCard();
}
window.Plan=(()=>{
  const layer=()=>$('#plan-sheet');
  const close=()=>layer().classList.add('hidden');
  function show(title,body){
    const panel=layer().querySelector('.sheet-card');
    panel.innerHTML=`<div class="row-between"><strong>${title}</strong><button class="mini-link" id="plan-close">关闭</button></div><div class="muted small pl-bank"></div>${body}`;
    panel.querySelector('.pl-bank').textContent=bank().name;
    $('#plan-close').onclick=close;
    layer().classList.remove('hidden');panel.scrollTop=0;
  }
  const daysLeft=date=>Math.round((Date.parse(date)-Date.parse(todayStr()))/86400000);
  const countdown=d=>d>0?`距考试 ${d} 天`:d===0?'今天考试':'考试已结束';
  function quota(b,plan){
    const s=state.stats[b.id]||{},today=todayStr();
    const left=daysLeft(plan.date), days=Math.max(1,left-plan.reserve);
    let done=0;
    const fresh=[];
    for(const q of b.questions){const r=s[q.id];if(!r||!r.n)fresh.push(q.id);else if(r.firstDay===today)done++;}
    const count=left<0?0:Math.ceil((fresh.length+done)/days);
    const todo=Math.max(0,count-done);
    return {left,done,fresh,count,todo,ids:fresh.slice(0,todo),due:dueList(b.id)};
  }
  function editor(){
    const b=bank(),p=state.plans[b.id];
    show('考试倒计时与学习计划',`<label class="pl-label">考试日期<input type="date" id="plan-date" min="${todayStr()}" max="2099-12-31"></label>
      <label class="pl-label">考前留几天集中复习<select id="plan-reserve">${[0,1,2,3,5,7,10,14].map(n=>`<option value="${n}">${n?n+' 天':'不预留'}</option>`).join('')}</select></label>
      <p id="pl-preview" class="pl-tint"></p><p class="small muted">按剩余未做题数逐日调整，不含考试当天。进入冲刺期后，剩下的新题会列为补做。计划仅用于这个题库，不修改首页的每日总目标。</p>
      <button class="btn primary" id="plan-save">保存计划</button>${p?'<button class="btn ghost" id="plan-remove">取消这份计划</button>':''}`);
    const date=$('#plan-date'), reserve=$('#plan-reserve');
    date.value=p?p.date:'';reserve.value=p?String(p.reserve):'0';
    function preview(){
      const d=daysLeft(date.value),n=+reserve.value;
      const invalid=!date.value||!date.validity.valid||!Number.isFinite(d)||d<0||n>Math.max(0,d-1);
      $('#plan-save').disabled=invalid;
      $('#pl-preview').textContent=invalid?(date.value&&d>=0?'请减少预留天数，至少留一天学习新题。':'请选择今天或之后的考试日期。'):
        `${countdown(d)} · 还剩 ${quota(b,{date:date.value,reserve:n}).fresh.length} 道新题 · ${d?'今天建议新学':'可补做'} ${quota(b,{date:date.value,reserve:n}).todo} 题`;
    }
    date.oninput=reserve.onchange=preview;preview();
    $('#plan-save').onclick=()=>{state.plans[b.id]={date:date.value,reserve:+reserve.value};save();renderHome();open();};
    if(p)$('#plan-remove').onclick=()=>{delete state.plans[b.id];save();close();renderHome();toast('已取消计划，学习记录保留');};
  }
  function open(){
    const b=bank(),p=state.plans[b.id]; if(!p)return editor();
    const v=quota(b,p),active=v.left>=0;
    show(countdown(v.left),`<p class="small muted" id="pl-when"></p><div class="pl-tint">已学习 ${b.questions.length-v.fresh.length} / ${b.questions.length} 题
      <progress max="${Math.max(1,b.questions.length)}" value="${b.questions.length-v.fresh.length}"></progress>
      ${active?`今天已学新题 ${v.done} 道 · ${v.left<=p.reserve?'可补做':'还需新学'} ${v.todo} 道`:'可修改日期，开始下一轮备考'}</div>
      <p class="small muted">优先复习到期题，再完成新题。答错的题会再次进入复习队列。</p>
      <button class="btn primary" id="plan-new" ${!v.todo?'disabled':''}>${active?(v.todo?`练今日新题 · ${v.todo}`:'今日新题已完成'):'计划已结束'}</button>
      <button class="btn ghost" id="plan-due" ${v.due.length?'':'disabled'}>到期复习 · ${v.due.length}</button><button class="btn ghost" id="plan-edit">修改计划</button>`);
    $('#pl-when').textContent=`${p.date} · 考前预留 ${p.reserve} 天复习`;
    $('#plan-edit').onclick=editor;
    $('#plan-new').onclick=()=>{close();state.activeBankId=b.id;session={bankId:b.id,ids:v.ids,index:0,mode:'ordered',scope:b.id,title:'今日新题'};window._draft={};go('practice');renderPractice();scrollToCard();};
    $('#plan-due').onclick=()=>{close();startDueReview();};
  }
  function groups(b){
    const stats=state.stats[b.id]||{},sets=[[],[],[],[]];
    b.questions.forEach(q=>{
      const s=stats[q.id];if(!s)return;
      const n=s.n-s.ok, item={q,s,n};
      if(s.mastered||(!('mastered' in s)&&s.clearedAt>=s.ts)){if(n||s.lucky)sets[3].push(item);return;}
      if(n>=5)sets[0].push(item);else if(n>=2)sets[1].push(item);
      if(s.lucky)sets[2].push(item);
    });return sets;
  }
  function tough(tab=0){
    const b=bank(),sets=groups(b),names=['顽固','易错','蒙对','已掌握'],list=sets[tab].sort((a,b)=>b.n-a.n||b.s.ts-a.s.ts);
    show('顽固错题本',`<div class="pl-tabs">${names.map((n,i)=>`<button class="chip ${i===tab?'on':''}">${n} ${sets[i].length}</button>`).join('')}</div>
      <p class="muted small">${['累计答错至少 5 次','累计答错 2–4 次','曾选择「不确定」并答对','曾经答错或蒙对，后来已巩固'][tab]}。专项练习连续答对 3 次归入已掌握，再答错会重新分类。</p>
      <button class="btn primary" id="pl-drill" ${list.length?'':'disabled'}>${list.length?'开始专项练习 · '+list.length+' 题':'此分类暂无题目'}</button><div id="pl-list"></div>`);
    $$('#plan-sheet .pl-tabs button').forEach((e,i)=>e.onclick=()=>tough(i));
    const run=ids=>{close();beginSubset(b.id,ids,names[tab]+'复习');session.tough=true;};
    $('#pl-drill').onclick=()=>run(list.map(i=>i.q.id));
    list.forEach(({q,n,s})=>{const row=document.createElement('button');row.className='pl-item';row.innerHTML='<span></span><small></small>';row.firstChild.textContent=q.question;row.lastChild.textContent=`错 ${n} 次 · 蒙对 ${s.lucky||0} 次 · 专项连对 ${Math.min(3,s.toughRun||0)}/3`;
      row.onclick=()=>run([q.id]);$('#pl-list').append(row);});
  }
  function refresh(){
    const b=bank();if(!b)return;
    const p=state.plans[b.id];
    $('#pl-title').textContent=p?countdown(daysLeft(p.date)):'考试倒计时';
    $('#pl-task').textContent=p?(daysLeft(p.date)<0?'修改计划':`待学新题 ${quota(b,p).todo} 道`):'设置学习计划';
    $('#pl-hard').textContent='顽固错题'+(groups(b)[0].length?' · '+groups(b)[0].length:'');
  }
  function init(){
    $('#pl-home').onclick=open;$('#pl-hard').parentNode.onclick=()=>tough();
    $('#pl-cal').onclick=()=>Insights.open('calendar');$('#pl-report').onclick=()=>Insights.open('report');$('#pl-notes').onclick=()=>Memo.open();
    layer().onclick=e=>{if(e.target===layer())close()};
    document.addEventListener('visibilitychange',()=>{if(!document.hidden&&__curTab==='home')renderHome()});
  }
  return {init,refresh,open,tough};
})();
