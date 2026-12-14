window.Memo=(()=>{
 const sheet=()=>$('#memo-sheet'),note=(b,q)=>state.notes[b.id]?.[q.id];
 let cancel=null;
 function close(){if(cancel)cancel.abort();cancel=null;sheet().classList.add('hidden');sheet().firstElementChild.innerHTML='';}
 function panel(title,body,back=close){
   close();const c=sheet().firstElementChild;
   c.innerHTML=`<div class="row-between"><strong>${title}</strong><button class="mini-link" id="memo-close">${back===close?'关闭':'返回'}</button></div>${body}`;
   $('#memo-close').onclick=back;sheet().classList.remove('hidden');c.scrollTop=0;
 }
 function store(b,q,text){
   if(!state.banks.includes(b)||!b.questions.includes(q))return toast('题目已变动，请重新打开');
   const set=state.notes[b.id]||(state.notes[b.id]={});
   if(text)set[q.id]={text,ts:Date.now()};else delete set[q.id];
   save();flushSave();if(__curTab==='practice'&&session)refresh();
 }
 function edit(b,q,back=close){
   const old=note(b,q);
   panel('刷题笔记','<p class="small muted" id="memo-q"></p><textarea id="memo-input" placeholder="写下考点、易错点或口诀…"></textarea><button class="btn primary" id="memo-save">保存笔记</button>'+(old?'<button class="btn ghost" id="memo-del">删除笔记</button>':'')+(back!==close?'<button class="btn ghost" id="memo-jump">重练这道题</button>':''),back);
   $('#memo-q').textContent=q.question;
   const box=$('#memo-input');box.value=old?.text||'';
   $('#memo-save').onclick=()=>{if(!box.value.trim())return toast('先写点内容');store(b,q,box.value.trim());back();toast('已保存笔记')};
   if(old)$('#memo-del').onclick=e=>{const el=e.currentTarget;if(!el.dataset.sure){el.dataset.sure='1';el.textContent='确认删除这条笔记？';return;}store(b,q,'');back()};
   if($('#memo-jump'))$('#memo-jump').onclick=()=>{close();beginSubset(b.id,[q.id],'笔记复习')};
 }
 async function rhyme(b,q){
   if(!aiReady())return toast('请先在「我的 → AI 接口」配置模型');
   if(!q.answer.join('').trim())return toast('请先补充参考答案');
   panel('AI 记忆口诀','<p id="memo-preview" class="pl-tint">正在编口诀…</p><p class="small muted">由 AI 生成，请对照题库核实。</p><button class="btn primary" id="memo-add" disabled>追加到笔记</button><button class="btn ghost" id="memo-retry" disabled>换一个</button>');
   const preview=$('#memo-preview'),retry=$('#memo-retry'),add=$('#memo-add');
   retry.onclick=()=>rhyme(b,q);const ac=cancel=new AbortController();
   try{
    const text=(await aiChat([{role:'system',content:'给这道题编一句简洁顺口的中文记忆口诀，再用一句话解释口诀与正确知识的对应关系。只记知识，不背选项字母。保留条件、数字和否定词，不确定就明确说明。只用纯文本。'}, {role:'user',content:JSON.stringify({题目:q.question,选项:q.options,正确答案:q.answer,解析:q.analysis})}],{signal:ac.signal})).trim();
    if(!text)throw Error('没有返回口诀');if(ac.signal.aborted)return;
    preview.textContent=text;add.disabled=false;
    add.onclick=()=>{store(b,q,[note(b,q)?.text,'【AI 口诀】'+text].filter(Boolean).join('\n\n'));close();toast('口诀已追加到笔记')};
   }catch(e){preview.textContent='生成失败，请检查网络和模型设置后重试。'}finally{retry.disabled=false;}
 }
 function refresh(){const q=curQ(),b=state.banks.find(x=>x.id===session.bankId);if(!q||!b)return;
   const n=note(b,q),blocked=session.mode==='exam'&&!session.examSubmitted;
   $('#memo-actions').hidden=blocked;$('#memo-inline').hidden=blocked||!n;
   $('#memo-inline').textContent=n&&!blocked?'我的笔记 · '+dateStr(new Date(n.ts))+'\n'+n.text:'';
   $('#memo-write').textContent=n?'编辑笔记':'写笔记';$('#memo-write').onclick=()=>edit(b,q);$('#memo-ai').onclick=()=>rhyme(b,q);
 }
 function open(key=''){
  panel('刷题笔记','<input id="memo-filter" type="search" placeholder="搜笔记、题干或题库"><button class="btn ghost" id="memo-run"></button><div id="memo-list"></div>');
  const input=$('#memo-filter');input.value=key;
  const rows=[];for(const b of state.banks){if(state.notes[b.id])for(const q of b.questions){const n=note(b,q);if(n)rows.push({b,q,n});}}
  rows.sort((a,b)=>b.n.ts-a.n.ts);
  input.oninput=()=>{
   const k=input.value.trim().toLowerCase(),box=$('#memo-list'),run=$('#memo-run');box.textContent='';
   const ids=[];
   for(const {b,q,n} of rows){
     if(![b.name,q.question,n.text].join(' ').toLowerCase().includes(k))continue;
     if(b===bank())ids.push(q.id);
     const row=document.createElement('button');row.className='pl-item';row.innerHTML='<small></small><span></span><span></span>';
     row.children[0].textContent=b.name+' · '+dateStr(new Date(n.ts));row.children[1].textContent=q.question;row.children[2].textContent=n.text;
     row.onclick=()=>edit(b,q,()=>open(input.value));box.append(row);
   }
   if(!box.children.length)box.textContent=k?'没有匹配的笔记':'答题后在解析下方点「写笔记」，也可以保存 AI 口诀。';
   run.textContent=`复习当前题库的笔记题 · ${ids.length}`;run.disabled=!ids.length;run.onclick=()=>{close();beginSubset(bank().id,ids,'笔记复习')};
  };input.oninput();
 }
 function init(){SHEET_CLOSERS['memo-sheet']=close;sheet().onclick=e=>{if(e.target===sheet())close()}}
 return {open:()=>open(),refresh,init};
})();
