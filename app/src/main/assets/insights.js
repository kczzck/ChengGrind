window.Insights=(()=>{
 const empty=()=>({n:0,ok:0,ms:0,fresh:0,fn:0,fok:null,types:{},ftypes:{},causes:{}});
 /**
  * first=true 表示这道题的第一次作答。
  * 关键修复：正确率拆成「首次作答」和「重练」两套，反复刷同一题不再抬高首次正确率。
  */
 function norm(d){
   // 旧版本的日记没有 fn/fok/ftypes，补齐后再算，避免抛错导致判题中断
   if(!d.types)d.types={};
   if(!d.causes)d.causes={};
   if(!d.ftypes)d.ftypes={};
   if(d.fn===undefined)d.fn=d.fresh||0;
   if(d.fok===undefined)d.fok=null;
   return d;
 }
 function record(q,ok,ms,first){
   const key=todayStr(), d=norm(state.journal[key]||(state.journal[key]=empty()));
   d.n++;d.ok+=+ok;d.ms+=Math.max(0,ms||0);d.fresh+=+first;
   const k=TYPE_NAME[q.type]?q.type:'OTHER',t=d.types[k]||(d.types[k]=[0,0]);t[0]++;t[1]+=+ok;
   if(first){
     d.fn=(d.fn||0)+1;
     if(d.fok===null||d.fok===undefined)d.fok=0;
     d.fok+=+ok;
     const f=d.ftypes[k]||(d.ftypes[k]=[0,0]);f[0]++;f[1]+=+ok;
   }
 }
 function tag(ans,key){const d=state.journal[dateStr(new Date(ans.ts))];if(!d||!ans.logged)return;
   if(ans.cause)d.causes[ans.cause]=Math.max(0,(d.causes[ans.cause]||0)-1);
   d.causes[key]=(d.causes[key]||0)+1;
 }
 const pct=(n,m)=>m?Math.round(n*100/m)+'%':'—';
 const time=n=>n>=3600000?`${Math.floor(n/3600000)}时${Math.floor(n%3600000/60000)}分`:n>=60000?Math.floor(n/60000)+'分'+Math.floor(n/1000%60)+'秒':Math.round(n/1000)+'秒';
 const grid=d=>`<div class="in-grid">${[[d.n,'作答次数'],[pct(d.ok,d.n),'全部正确率'],[d.fn||0,'首次作答'],[time(d.ms),'答题耗时']].map(([a,b])=>`<div><small>${b}</small><b>${a}</b></div>`).join('')}</div>`;
 /** 首次/重练两套数字，旧数据未区分的单独标注 */
 function split(days){
   let fn=0,fok=0,rn=0,rok=0,legacy=0, n=0,ok=0;
   days.forEach(d=>{
     n+=d.n;ok+=d.ok;
     const dfn=Number(d.fn===undefined?(d.fresh||0):d.fn);
     if(d.fok===null||d.fok===undefined){legacy+=dfn;}
     else {fn+=dfn;fok+=d.fok;}
     rn+=Math.max(0,d.n-dfn);rok+=Math.max(0,d.ok-(d.fok||0));
   });
   return {n,ok,fn,fok,rn,rok,legacy};
 }
 let sel,mode,span;
 const sheet=()=>$('#insights-sheet');
 function paint(){
  const panel=sheet().firstElementChild;
  panel.innerHTML=`<div class="row-between"><div><button class="chip ${mode==='calendar'?'on':''}" id="in-cal">学习日历</button> <button class="chip ${mode==='report'?'on':''}" id="in-rep">学习报告</button></div><button class="mini-link" id="in-close">关闭</button></div><div id="in-main"></div><p class="small muted">正确率已拆分：首次作答只看每道题的第一次，重练单独统计，反复刷同一题不会再抬高首次正确率。旧版本记录无法还原首次对错的部分不计入。</p>`;
  $('#in-close').onclick=()=>sheet().classList.add('hidden');
  $('#in-cal').onclick=()=>open('calendar');$('#in-rep').onclick=()=>open('report');
  const area=$('#in-main'),j=state.journal;
  if(mode==='calendar'){
    const month=sel.slice(0,7),first=new Date(month+'-01T12:00:00');
    const y=first.getFullYear(),m=first.getMonth(),num=new Date(y,m+1,0).getDate();
    let streak=0,i=j[todayStr()]?0:-1;while(j[dayStr(i--)]?.n)streak++;
    let cells='<i></i>'.repeat((first.getDay()+6)%7),days=0;
    for(let k=1;k<=num;k++){
     const s=month+'-'+String(k).padStart(2,'0'),n=j[s]?.n||0;if(n)days++;
     cells+=`<button data-day="${s}" class="lev${n>=50?3:n>=20?2:n?1:0} ${sel===s?'sel':''}" ${s>todayStr()?'disabled':''}>${k}</button>`;
    }
    const day=j[sel]||empty(), sp=split([day]);
    area.innerHTML=`<div class="row-between in-month"><button class="chip" id="in-left">‹</button><b>${y} 年 ${m+1} 月</b><button class="chip" id="in-right" ${month>=todayStr().slice(0,7)?'disabled':''}>›</button></div><div class="in-days">${Array.from('一二三四五六日',s=>`<small>${s}</small>`).join('')+cells}</div><p class="small muted">本月学习 ${days} 天 · 当前连续 ${streak} 天 · 颜色越深练得越多</p><b>${sel}${j[sel]?'':' · 暂无记录'}</b>${grid(day)}
      <div class="s2-split"><span>首次 <b>${pct(sp.fok,sp.fn)}</b> · ${sp.fn} 题</span><span>重练 <b>${pct(sp.rok,sp.rn)}</b> · ${sp.rn} 题</span></div>`;
    const move=n=>{sel=dateStr(new Date(y,m+n,1));if(sel.slice(0,7)===todayStr().slice(0,7))sel=todayStr();paint()};
    $('#in-left').onclick=()=>move(-1);$('#in-right').onclick=()=>move(1);
    area.querySelectorAll('[data-day]').forEach(b=>b.onclick=()=>{sel=b.dataset.day;paint()});
  }else{
   const days=Array.from({length:span},(_,i)=>j[dayStr(i-span+1)]||empty());
   const a=empty();
   days.forEach(d=>{for(const k of ['n','ms','ok','fresh','fn','fok'])if(typeof d[k]==='number')a[k]=(a[k]||0)+d[k];
    for(const [k,[n,v]] of Object.entries(d.types)){const t=a.types[k]||(a.types[k]=[0,0]);t[0]+=n;t[1]+=v;}
    for(const [k,[n,v]] of Object.entries(d.ftypes||{})){const t=a.ftypes[k]||(a.ftypes[k]=[0,0]);t[0]+=n;t[1]+=v;}
    for(const [k,v] of Object.entries(d.causes))a.causes[k]=(a.causes[k]||0)+v;
   });
   const sp=split(days);
   const max=Math.max(1,...days.map(d=>d.n)),types=Object.entries(a.types).sort((x,y)=>x[1][1]/x[1][0]-y[1][1]/y[1][0]);
   const low=types.find(([k,[n,v]])=>n>=3&&v/n<.85);
   const bar=days.map(d=>`<i style="height:${Math.max(4,d.n*100/max)}%;opacity:${d.n?1:.2}"></i>`).join('');
   const ft=Object.entries(a.ftypes).sort((x,y)=>x[1][1]/x[1][0]-y[1][1]/y[1][0]);
   area.innerHTML=`<div class="row-between in-month"><b>学习 ${days.filter(d=>d.n).length} 天</b><div>${[7,30].map(n=>`<button class="chip ${span===n?'on':''}" data-period="${n}">近 ${n} 天</button>`).join(' ')}</div></div>
    <div class="s2-firstrate"><div><small>首次作答正确率</small><b>${pct(sp.fok,sp.fn)}</b><span>${sp.fn} 道题的第一次作答</span></div>
      <div><small>重练正确率</small><b>${pct(sp.rok,sp.rn)}</b><span>再次作答 ${sp.rn} 次</span></div></div>
    ${sp.legacy?`<p class="small muted">另有 ${sp.legacy} 次旧版首次作答未记录对错，未计入首次正确率。</p>`:''}
    ${grid(a)}<div class="in-chart">${bar}</div><div class="row-between muted small"><span>${dayStr(1-span).slice(5)}</span>单日最高 ${max===1&&!a.n?0:max} 次<span>今天</span></div>
    <p><b>题型正确率（首次 / 全部）</b></p>${types.map(([k,[n,v]])=>{const f=a.ftypes[k];return `<div class="row-between"><span>${TYPE_NAME[k]||'其他'} · ${f?pct(f[1],f[0])+' / ':''}${pct(v,n)}</span><b>${v}/${n}</b></div><progress value="${v}" max="${n}"></progress>`}).join('')||'暂无记录'}
    <p><b>错因标记</b></p>不会 ${a.causes.unknown||0} · 看错题 ${a.causes.misread||0} · 蒙的 ${a.causes.guess||0}
    <div class="pl-tint">${low?`先练${TYPE_NAME[low[0]]||'薄弱题型'}，本期 ${low[1][0]} 次作答中错了 ${low[1][0]-low[1][1]} 次。`:(a.n?'建议先完成到期复习，再练新题。':'完成几道题后，回来看看薄弱题型。')}</div>
    <div class="btn-row"><button class="btn ghost" id="in-mastery">知识掌握度</button><button class="btn ghost" id="in-diag">✦ AI 诊断</button></div>`;
   area.querySelectorAll('[data-period]').forEach(el=>el.onclick=()=>{span=+el.dataset.period;paint()});
   const mb=$('#in-mastery'),db=$('#in-diag');
   mb.classList.toggle('hidden',!Study2.feat('masteryOn'));
   if(mb)mb.onclick=()=>{if(window.Study2)Study2.showMastery()};
   if(db)db.onclick=()=>{if(window.Study2)Study2.diag()};
  }
 }
 function open(tab){mode=tab||'report';sel=todayStr();span=7;sheet().classList.remove('hidden');sheet().onclick=e=>{if(e.target===sheet())sheet().classList.add('hidden')};paint();sheet().firstElementChild.scrollTop=0;}
 return {open,tag,record};
})();