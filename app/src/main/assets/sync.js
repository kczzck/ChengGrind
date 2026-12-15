/* ChengGrind 手动同步。作为普通 script 加载，复用 app.js 的 state、Store 和返回键。 */
(() => {
  'use strict';
  const BACK = 'chenggrind_sync_undo_v1', LIMIT = 16 * 1024 * 1024;
  const json = JSON.stringify, keys = Object.keys;
  class SyncError extends Error {}
  function check(ok, msg = '学习数据格式或引用有误，已停止同步') {
    if (!ok) throw new SyncError(msg);
  }
  // 同一套规则分别投影本机数据和外部输入。只构造白名单内的新对象。
  const test = predicate => v => { check(predicate(v)); return v; };
  const str = test(v => typeof v === 'string');
  const id = test(v => (typeof v === 'string' || Number.isSafeInteger(v)) &&
    String(v).trim() && String(v).length <= 256 && !(v in Object.prototype) && v !== 'prototype');
  const num = test(v => Number.isSafeInteger(v) && v >= 0);
  const bool = test(v => typeof v === 'boolean');
  const bit = test(v => v === 0 || v === 1 || typeof v === 'boolean');
  const day = test(v => typeof v === 'string' && /^\d{4}-\d\d-\d\d$/.test(v) &&
    Number.isFinite(Date.parse(v)) && new Date(v).toISOString().startsWith(v));
  const one = s => test(v => s.split(' ').includes(v));
  const type = one('SINGLE MULTIPLE JUDGE SHORT BLANK CLOZE');
  const cause = one('unknown misread guess'), conf = one(' sure unsure');
  const list = f => v => { check(Array.isArray(v)); return v.map(x => f(x)); };
  function object(v) { check(v && typeof v === 'object' && !Array.isArray(v)); }
  const dict = (f, key = id) => v => {
    object(v);
    const out = {};
    for (const k of keys(v)) { id(k); key(k); out[k] = f(v[k], k); }
    return out;
  };
  const shape = (required, optional = {}) => v => {
    object(v);
    const out = {};
    for (const k of keys(required)) out[k] = required[k](v[k]);
    for (const k of keys(optional)) if (v[k] !== undefined) out[k] = optional[k](v[k]);
    return out;
  };
  const question = shape({id, number:str, type, question:str, options:list(shape({key:id,text:str})),
    answer:list(str), analysis:str}, {variantOf:id});
  const banks = list(shape({id,name:str,questions:list(question)}));
  const answer = shape({sel:list(id),correct:bool}, {text:str,ts:num,conf,cause,logged:bool,cleared:bool});
  const causes = dict(num,cause);
  function history(x) {
    check(Array.isArray(x) && x.length >= 2 && x.length <= 4);
    return x.map((v,i) => [num,bit,num,str][i](v));
  }
  const stat = shape({n:num,ok:num}, {ts:num,iv:num,due:day,firstDay:day,streakOk:num,ms:num,tn:num,
    lucky:num,lastConf:conf,clearedAt:num,toughRun:num,mastered:bool,cause:causes,lastCause:cause,
    firstOk:bit,firstTs:num,h:list(history)});
  const miss = shape({n:num,cleared:bool}, {last:num,clearTs:num,reviveAt:v=>v===0?0:day(v),src:str,
    built:bit,reviveCount:num,reviveFail:num,okRun:num});
  const types = dict(v=>{
    check(Array.isArray(v) && v.length===2 && num(v[1]) <= num(v[0])); return v.slice();
  }, k=>k==='OTHER'||type(k));
  const journal = dict(shape({n:num,ok:num,fresh:num,ms:num,causes,types},
    {fn:num,fok:v=>v===null?null:num(v),ftypes:types}),day);
  const fields = shape({activeBankId:id,answers:dict(dict(answer)),progress:dict(num),
    orderedRuns:dict(shape({ids:list(id),index:num})),randomRuns:dict(shape({ids:list(id),index:num,answers:dict(answer)})),
    practiceLastMode:dict(one('ordered random')),review:dict(dict(answer)),reviewLast:dict(id),
    favorites:dict(bool),today:shape({date:day,count:num}),stats:dict(dict(stat)),journal,
    notes:dict(dict(shape({text:str,ts:num}))),plans:dict(shape({date:day,reserve:num})),
    recent:list(shape({ms:num,ok:bool}))}, {lastPos:shape({bankId:id,qid:id}),miss:dict(dict(miss))});
  function snapshot(src, local=false) {
    const bs=banks(src.banks), d=fields(local?src:src.data), live=new Map(), all=new Set();
    check(bs.length && bs.some(b=>b.id===d.activeBankId),'题库或当前题库无效');
    for(const b of bs){
      const k=String(b.id), ids=new Set();
      check(!live.has(k) && !['__fav__','__wrong__'].includes(k) && b.name.trim());
      live.set(k,ids);
      for(const q of b.questions){
        check(q.question.trim() && !ids.has(String(q.id)), '题干为空或同库题目 ID 重复');
        ids.add(String(q.id));all.add(String(q.id));
        check(new Set(q.options.map(o=>String(o.key))).size===q.options.length,'选项编号重复');
      }
    }
    if(!d.miss)d.miss={};
    for(const k in d.stats)for(const s of Object.values(d.stats[k]))check(s.ok<=s.n);
    for(const j of Object.values(d.journal))check(j.ok<=j.n && j.fresh<=j.n);
    check(d.recent.length<=60);
    // 删除题目/题库后老版本可能保留失效的位置。只在本机副本中清理，不接受外部悬空引用。
    function keep(map,k,valid){if(valid)return true;check(local);delete map[k];return false;}
    for(const k in d.progress)check(live.has(k) && d.progress[k]<=live.get(k).size);
    for(const map of [d.orderedRuns,d.randomRuns])for(const k in map){
      const r=map[k], ids=live.get(k);
      check(ids && r.index<r.ids.length && new Set(r.ids.map(String)).size===r.ids.length);
      if(local){
        const valid=q=>ids.has(String(q)), next=r.ids.slice(r.index).find(valid);
        r.ids=r.ids.filter(valid);
        if(!keep(map,k,r.ids.length))continue;
        r.index=next===undefined?r.ids.length-1:r.ids.indexOf(next);
      }
      const set=new Set(r.ids.map(String));
      check([...set].every(q=>ids.has(q)));
      for(const q in r.answers)keep(r.answers,q,set.has(q));
    }
    for(const k in d.practiceLastMode)keep(d.practiceLastMode,k,live.has(k) && (d.practiceLastMode[k]!=='random'||d.randomRuns[k]));
    for(const k in d.plans)check(live.has(k));
    for(const q in d.favorites)keep(d.favorites,q,all.has(q));
    for(const map of [d.answers,d.notes,d.review,d.reviewLast])for(const k in map){
      const review=map===d.review||map===d.reviewLast;
      const ids=map===d.answers && ['__fav__','__wrong__'].includes(k)?all:live.get(review?k.split('::')[0]:k);
      if(!keep(map,k,ids && (!review||k.includes('::'))))continue;
      if(map===d.reviewLast)keep(map,k,ids.has(String(map[k])));
      else for(const q in map[k])keep(map[k],q,ids.has(q));
    }
    if(d.lastPos)keep(d,'lastPos',live.get(String(d.lastPos.bankId))?.has(String(d.lastPos.qid)));
    return {app:'ChengGrind',sync:1,at:local?Date.now():num(src.at),banks:bs,data:d};
  }
  function encode(s){const text=json(s);check(new Blob([text]).size<=LIMIT,'快照超过 16 MiB');return text;}
  function decode(text,undo=false){
    check(new Blob([text]).size<=LIMIT,'快照超过 16 MiB');
    let s;
    try{s=JSON.parse(text.replace(/^\uFEFF/,''),(k,v)=>{if(k)id(k);return v;});}
    catch(_){throw new SyncError('文件损坏或不是有效的 JSON');}
    check(s?.app==='ChengGrind' && s.sync===1 && s.data && s.at>0 && s.at<8640000000000000,'请选择「跨设备同步」导出的快照');
    const clean=snapshot(s);
    check(undo||total(clean)>0,'不能从空题库覆盖');return clean;
  }
  const total=s=>s.banks.reduce((n,b)=>n+b.questions.length,0);
  function current(){flushSave();return snapshot(state,true);}
  function unchanged(s){const now=current();now.at=s.at;check(json(now)===json(s),'本机进度已更改，请重新预览');}

  // Store.set 可能回退至 localStorage，或仅写入内存镜像；提交后须读回并等待异步桥。
  async function flush(){
    if(Store.flushAsync)await Store.flushAsync();
    if(window.NativeStore?.flush)await window.NativeStore.flush();
    const p=window.CGPWAStore;
    check(!p||p.mode==='local'||!p.lastError,'存储未就绪或已满，请检查后重试');
  }
  async function put(key,text){
    if(text)check(Store.set(key,text),'本机空间不足，无法保存');else Store.del(key);
    await flush();
    check((Store.get(key)||'')===text,'本机写入校验失败');
  }
  async function apply(before,next){
    unchanged(before);
    const backup=encode(before), previous=Store.get(BACK)||'';
    await flush();
    try{await put(BACK,backup);}
    catch(_){throw new SyncError('无法保存回滚副本，本机未覆盖。请检查可用空间');}
    unchanged(before);
    const oldBanks=Store.get(LS_BANKS)||'',oldData=Store.get(LS_KEY)||'';
    const data={...next.data,lastPos:next.data.lastPos};
    if(data.today.date!==todayStr())data.today={date:todayStr(),count:0};
    const light={...data,settings:state.settings,chats:state.chats,activeChatId:state.activeChatId};
    // 本地私有字段只进入应用自身的 LS_KEY，不进入回滚文件或传输层。
    try{
      await put(LS_BANKS,json(next.banks));
      await put(LS_KEY,json(light));
    }catch(_){
      let failed=false;
      for(const [k,v] of [[LS_KEY,oldData],[LS_BANKS,oldBanks]]){
        try{await put(k,v);}catch(_){failed=true;}
      }
      if(failed)throw new SyncError('写入异常，请保留本机回滚副本，释放空间后恢复');
      if(previous)try{await put(BACK,previous);}catch(_){}
      throw new SyncError('写入失败，已还原本机数据');
    }
    session=null;
    Object.assign(state,data,{banks:next.banks});
    try{
      cancelQuestionMotion();ui.aiDraft=null;ui.showAnalysis=false;
      const strip=document.getElementById('heat-strip');if(strip)delete strip.dataset.key;
      renderAll();go('home');
    }catch(_){location.reload();}
  }

  function config(url,user,password){
    let u;
    try{u=new URL(url.trim());}catch(_){}
    check(u?.protocol==='https:' && !u.username && !u.password && !u.hash && !u.search && !u.pathname.endsWith('/'),
      '填写 HTTPS 文件地址，不含账号、密码、参数或片段');
    check(!user.includes(':') && (!password||user),'请检查 WebDAV 用户名');
    const headers={};
    if(user){
      const bytes=new TextEncoder().encode(user+':'+password);
      headers.Authorization='Basic '+btoa(String.fromCharCode(...bytes));
    }
    return {url:u.href,headers};
  }
  async function dav(c,signal,body,condition){
    const headers={...c.headers,...condition};
    if(body)headers['Content-Type']='application/json; charset=utf-8';
    const r=await fetch(c.url,{method:body?'PUT':'GET',headers,body,signal,
      credentials:'omit',redirect:'error',cache:'no-store',referrerPolicy:'no-referrer'});
    if(!body && r.status===404)return null;
    check(r.status!==412,'云端已变化，请重新预览');
    check(body?[200,201,204].includes(r.status):r.status===200,
      `WebDAV ${r.status} · 请检查文件地址、目录和读写权限`);
    if(body)return;
    check(Number(r.headers.get('content-length'))<=LIMIT,'云端快照超过 16 MiB');
    let text='';
    if(r.body?.getReader){
      const rd=r.body.getReader(), decoder=new TextDecoder('utf-8',{fatal:true});let n=0;
      for(;;){const {value,done}=await rd.read();if(done)break;
        n+=value.length;if(n>LIMIT){await rd.cancel();throw new SyncError('云端快照超过 16 MiB');}
        text+=decoder.decode(value,{stream:true});}
      text+=decoder.decode();
    }else text=await r.text();
    return {text,s:decode(text),tag:r.headers.get('etag')};
  }
  async function upload(c,signal,local,remote){
    let condition;
    if(!remote)condition={'If-None-Match':'*'};
    else if(/^"[^"]*"$/.test(remote.tag))condition={'If-Match':remote.tag};
    else check((await dav(c,signal))?.text===remote.text,'云端已变化，请重新预览');
    unchanged(local);
    await dav(c,signal,encode(local),condition);
  }
  async function exportFile(s){
    check(total(s)>0,'题库为空，暂不导出');
    const name='chenggrind-sync-'+s.at+'.json',text=encode(s);
    if(window.ChengGrindIOSExport){await window.ChengGrindIOSExport(name,text);return '已调用系统导出';}
    if(window.CGPWAExport){const r=await window.CGPWAExport(name,text);check(r.ok,'未导出文件');return r.where;}
    if(window.NativeUI?.saveToDownload){
      const path=await window.NativeUI.saveToDownload(name,text);check(path,'保存失败，请检查下载目录');return '已保存到 '+path;
    }
    const a=document.createElement('a'),url=URL.createObjectURL(new Blob([text],{type:'application/json'}));
    a.href=url;a.download=name;document.body.appendChild(a);a.click();a.remove();
    setTimeout(()=>URL.revokeObjectURL(url),30000);return '已请求下载 '+name;
  }

  function summary(label,s){
    if(!s)return label+' · 尚无文件';
    const d=s.data,k=d.activeBankId,b=s.banks.find(b=>b.id===k);
    const rand=d.practiceLastMode[k]==='random',run=(rand?d.randomRuns:d.orderedRuns)[k];
    const at=run?run.index:Math.min(d.progress[k]||0,b.questions.length-1);
    const q=run?b.questions.find(x=>x.id===run.ids[at]):b.questions[at];
    const count=map=>Object.values(map).reduce((n,r)=>n+keys(r).length,0);
    const done=count(d.answers)+count(d.review)+Object.values(d.randomRuns).reduce((n,r)=>n+keys(r.answers).length,0);
    return `${label} · ${new Date(s.at).toLocaleString()}\n${s.banks.length} 库 · ${total(s)} 题 · ${done} 条作答 · ${keys(d.journal).length} 天日志\n${b.name} · ${rand?'随机':'顺序'} ${q?(at+1)+'/'+(run?run.ids:b.questions).length+(q.number?'（题号 '+q.number+'）':''):'暂无题目'}`;
  }
  let modal=null;
  function close(){
    if(!modal)return false;
    const m=modal;modal=null;
    m.abort?.abort();m.el.remove();m.focus?.focus();return true;
  }
  function open(){
    if(modal)return;
    const el=document.createElement('div');
    const m=modal={el,focus:document.activeElement};
    el.id='cg-sync-sheet';el.className='sheet';el.style.zIndex='190';
    el.innerHTML=`<div class="sheet-card" role="dialog" aria-modal="true" aria-labelledby="cg-sync-title" style="max-width:520px;overflow-wrap:anywhere;overscroll-behavior:contain;line-height:1.55">
      <style>#cg-sync-sheet [hidden]{display:none!important}#cg-sync-sheet input:not([type=file]){display:block;width:100%;min-width:0;padding:11px;margin:7px 0;border-radius:12px;border:1px solid var(--line);background:var(--card2);color:var(--text);font-size:16px}#cg-sync-sheet :disabled{opacity:.55}#cg-sync-sheet p{margin:12px 0}#cg-sync-sheet pre{white-space:pre-wrap;font:inherit;padding:12px;background:var(--card2);border-radius:12px}</style>
      <div class="row-between"><strong id="cg-sync-title">跨设备同步</strong><button class="mini-link" id="cg-close">关闭</button></div>
      <div id="cg-main">
        <p class="muted small">手动同步题库、练习位置、作答、收藏、笔记与统计。设置、AI 密钥和聊天仅保留在本机。</p>
        <b>WebDAV</b> · HTTPS 文件地址
        <input type="url" aria-label="WebDAV 文件地址" id="cg-url" placeholder="https://…/ChengGrind.json" autocomplete="off" spellcheck="false" maxlength="2048">
        <input id="cg-user" aria-label="WebDAV 用户名" placeholder="用户名（可选）" autocomplete="off" maxlength="256" autocapitalize="off">
        <input id="cg-pass" aria-label="WebDAV 应用密码" type="password" placeholder="应用密码（本次使用）" autocomplete="off" maxlength="1024">
        <div class="btn-row"><button class="btn primary" id="cg-up">上传到云端</button><button class="btn" id="cg-down">下载到本机</button></div>
        <p class="small muted">两台设备填写同一文件地址，目录须已存在。仅连接可信服务器，密码不保存。</p>
        <b>同步文件</b> · JSON
        <div class="btn-row"><button class="btn" id="cg-out">导出文件</button><button class="btn" id="cg-in">导入文件</button></div>
        <input type="file" id="cg-file" accept=".json,application/json" hidden>
        <p class="small muted">快照未加密，最大 16 MiB。请妥善保管，只导入可信文件。</p>
        <button class="row-item" id="cg-undo"><span>恢复覆盖前的数据</span><em>本机回滚</em></button>
      </div>
      <div id="cg-preview" hidden><p class="muted small" id="cg-dest"></p><pre id="cg-local"></pre><pre id="cg-other"></pre>
        <p id="cg-warning"></p><div class="btn-row"><button class="btn" id="cg-no">取消</button><button class="btn primary" id="cg-yes"></button></div>
      </div><p role="status" aria-live="polite" id="cg-msg"></p>
    </div>`;
    const get=k=>el.querySelector('#cg-'+k),main=get('main'),preview=get('preview'),msg=get('msg');
    function home(){main.hidden=false;preview.hidden=true;get('yes').onclick=null;get('undo').hidden=!Store.get(BACK);msg.textContent='';}
    async function run(fn,network=false){
      if(m.busy||modal!==m)return;
      m.busy=true;
      const ac=m.abort=new AbortController(),timer=network?setTimeout(()=>ac.abort(),45000):0;
      const inputs=el.querySelectorAll('button:not(#cg-close),input');
      inputs.forEach(e=>e.disabled=true);msg.textContent=network?'正在连接 WebDAV…':'正在处理…';
      try{const result=await fn(ac.signal);msg.textContent=result||'';}
      catch(err){msg.textContent=err instanceof SyncError?err.message:network?'连接失败或超时，请检查网络、证书和跨域权限':'操作失败，请检查文件或存储空间';}
      finally{clearTimeout(timer);m.busy=false;inputs.forEach(e=>e.disabled=false);msg.scrollIntoView({block:'nearest'});}
    }
    function show(other,label,url='',send=null){
      if(modal!==m)return;
      const local=current();
      if(send)check(total(local)>0,'题库为空，暂不上传');
      get('local').textContent=summary('本机',local);get('other').textContent=summary(label,other);
      get('dest').textContent=url||'确认前不会修改本机';
      get('warning').textContent=send?(other?'云端快照将被整份覆盖，不合并。':'将在云端创建同步文件。'):
        '将替换本机题库和学习记录，不合并。覆盖前保留一份本机回滚副本，替换上次副本。';
      get('yes').textContent=send?(other?'覆盖云端':'确认上传'):'覆盖本机';
      get('yes').onclick=()=>run(async signal=>{
        if(send)await send(signal,local);else await apply(local,other);
        home();return send?'上传成功':'已恢复，可从本机回滚';
      },!!send);
      main.hidden=true;preview.hidden=false;el.firstChild.scrollTop=0;get('no').focus();
    }
    function web(up){run(async signal=>{
      const c=config(get('url').value,get('user').value.trim(),get('pass').value);
      const r=await dav(c,signal);
      check(up||r,'云端还没有同步文件');
      show(r?.s,'云端',c.url,up?(sig,s)=>upload(c,sig,s,r):null);
    },true);}
    get('up').onclick=()=>web(true);get('down').onclick=()=>web(false);
    get('out').onclick=()=>run(()=>exportFile(current()));
    const file=get('file');get('in').onclick=()=>{file.value='';file.click();};
    file.onchange=()=>{const f=file.files[0];if(f)run(async()=>{
      check(f.size<=LIMIT,'文件超过 16 MiB');
      const text=await new Promise((resolve,reject)=>{
        const reader=new FileReader();reader.onload=()=>resolve(reader.result);reader.onerror=reject;reader.readAsText(f);
      });
      show(decode(text),'文件',f.name);
    });};
    get('undo').onclick=()=>run(()=>show(decode(Store.get(BACK),true),'回滚副本'));
    get('no').onclick=home;get('close').onclick=close;
    el.onclick=e=>{if(e.target===el)close();};el.onkeydown=e=>{if(e.key==='Escape')close();};
    document.body.appendChild(el);home();get('close').focus();
  }
  window.CGSync={open,close};
  function init(){
    if(typeof SHEET_CLOSERS!=='undefined')SHEET_CLOSERS['cg-sync-sheet']=close;
    let entry=document.getElementById('me-sync');
    const backup=document.getElementById('me-backup');
    if(!entry && backup){
      entry=document.createElement('button');entry.className='row-item';entry.id='me-sync';
      entry.innerHTML='<span>跨设备同步</span><em>WebDAV / 文件</em>';backup.before(entry);
    }
    if(entry)entry.onclick=open;
  }
  if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',init);else init();
})();
