window.Reading=(()=>{
 function init(){
  $('#focus-btn').onclick=()=>{state.settings.focus=!state.settings.focus;save();refresh()};
  for(const k of ['q','opt']){
   const row=$('#'+k+'-size-row');
   row.insertAdjacentHTML('afterend',`<label class="font-slider"><input type="range" aria-label="${k==='q'?'题目':'选项'}字号" min="14" max="${k==='q'?38:32}" id="${k}-range"><output></output></label>`);
   $('#'+k+'-range').oninput=e=>{state.settings[k+'Px']=+e.target.value;refresh();save()};
   row.addEventListener('click',e=>{if(e.target.closest('.chip'))delete state.settings[k+'Px']},true);
  }
  $('#opt-range').parentElement.insertAdjacentHTML('afterend','<div id="size-demo"><b>题目字号预览</b><div>A. 选项字号预览</div></div>');
 }
 function refresh(){
   const st=state.settings,focus=st.focus&&__curTab==='practice';
   document.body.classList.toggle('in-focus',!!focus);
   $('#focus-btn').textContent=focus?'退出专注':'专注';
   for(const [k,table] of [['q',Q_SIZE],['opt',OPT_SIZE]]){
     const slider=$('#'+k+'-range');if(!slider)continue;
     slider.value=st[k+'Px']||parseInt(table[st[k+'Size']]||table.standard);
     slider.nextElementSibling.textContent=slider.value+' px';
     document.documentElement.style.setProperty('--'+k+'-size',slider.value+'px');
     $$('#'+k+'-size-row .chip').forEach(e=>e.classList.toggle('on',table[e.dataset[k+'size']]===slider.value+'px'));
   }
 }
 return {init,refresh};
})();
