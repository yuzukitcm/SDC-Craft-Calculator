'use strict';
const teamWorkspace=(()=>{
 const cfg=()=>window.SDC_TEAM_API;
 const pendingKey=()=>PERSONAL_STOCK_KEY+':pending-team-deposit-v1';
 let session=null, stock=new Map(), revision=0, busy=false, dirty=false, shown=false;
 const messages={auth:'チーム名か合言葉が違います。',expired:'参加の有効期限が切れました。退出してから入り直してください。',unavailable:'チーム在庫に一時的につながりません。表示中の在庫や個人在庫はそのままです。',exists:'同じ名前のチームがあります。「参加」を選ぶか、別の名前を使ってください。',stale:'別のメンバーが更新しました。最新の在庫を確認してください。',limit:'操作が多すぎます。1分ほど待ってからやり直してください。',invalid:'入力内容を確認してください。',capacity:'共有在庫の上限を超えます。'};
 async function api(action,auth,params={}){
  const r=await fetch(cfg(),{
   method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({action,...(auth.token?{token:auth.token}:{team:auth.team,pass:auth.pass}),...params}),
   cache:'no-store',credentials:'omit',redirect:'error',referrerPolicy:'no-referrer',signal:AbortSignal.timeout(10000)
  });
  let result;
  try{result=await r.json();}catch{result={};}
  if(!r.ok){
   const code=result?.error||(r.status===429?'limit':r.status>=500?'unavailable':'connection');
   const e=Error(messages[code]||'共有在庫に接続できませんでした。');e.code=code;throw e;
  }
  if(!Number.isSafeInteger(result.revision)||!Array.isArray(result.stock))throw Error('共有在庫の応答を確認できませんでした。');
  return result;
 }
 function accept(result){revision=result.revision;stock=new Map(result.stock);dirty=false;}
 function renderTeam(){
  if(shown){if(session&&!busy)paint();return;}shown=true;paint();
 }
 function leaveLocal(){
  session=null;stock=new Map();revision=0;dirty=false;shown=false;
  $('hiddenTeamPanel')?.replaceChildren();
 }
 function paint(note=''){
  const root=$('hiddenTeamPanel');root.replaceChildren();
  const card=el('div','panel team-stock-card'),status=el('p','muted',note);status.setAttribute('role','status');
  root.append(el('h2','','チーム在庫'),card);
  const buttons=el('div','personal-stock-buttons');
  function run(task){
   return async()=>{
    if(busy)return;busy=true;
    for(const node of card.querySelectorAll('button,input,select'))node.disabled=true;
    let recoverFocus=null;
    try{await task();}
    catch(error){status.textContent=error.code?error.message:(error.message.includes('ください')||error.message.includes('でした')?error.message:'接続を確認できませんでした。もう一度お試しください。');recoverFocus=error.focus;}
    finally{busy=false;for(const node of card.querySelectorAll('button,input,select'))node.disabled=false;recoverFocus?.focus();}
   };
  }
  if(!cfg()){card.append(el('p','muted','チーム在庫の接続先はまだ設定されていません。個人在庫はいつもどおり使えます。'));return;}
  if(!session){
   const name=el('input'),pass=el('input'),form=el('form','team-access');
   Object.assign(name,{type:'text',maxLength:48,required:true,autocomplete:'off'});
   Object.assign(pass,{type:'password',minLength:2,maxLength:128,required:true,autocomplete:'new-password'});
   const nameLabel=el('label','','チーム名'),passLabel=el('label','','合言葉（2文字以上）');
   nameLabel.append(name);passLabel.append(pass);
   const enter=action=>run(async()=>{
    if(!name.value.trim()||[...pass.value].length<2){status.textContent='チーム名と2文字以上の合言葉を入力してください。';return;}
    const auth={team:name.value.trim(),pass:pass.value}, result=await api(action,auth);
    if(typeof result.token!=='string')throw Error('参加の確認ができませんでした。');
    session={team:result.name,token:result.token};pass.value='';
    accept(result);paint(action==='create'?'チームを作成しました。':'共有在庫を読み込みました。');
   });
   const join=btn('参加','primary',enter('join'));join.type='submit';join.onclick=null;
   form.onsubmit=e=>{e.preventDefault();enter('join')();};
   buttons.append(join,btn('チームを作る','subtle-button',enter('create')));
   form.append(nameLabel,passLabel,buttons);
   card.append(el('p','muted','初めてなら「チームを作る」、既存チームなら同じチーム名と合言葉で「参加」。メンバーは誰でもチーム在庫を編集できます。'),form,status);return;
  }
  card.append(el('h3','',session.team),status);
  const search=el('input');Object.assign(search,{type:'search',placeholder:'共有素材を検索',autocomplete:'off'});search.setAttribute('aria-label','共有素材を検索');
  const grid=el('div','inventory-grid');
  const names=new Set(stock.keys());
  for(const category of visibleCategories(data,'hidden'))for(const recipe of category.recipes){
   const plan=stockBatchPlan([{recipe,q:1n}],data);
   for(const name of plan.raw.keys())names.add(name);
   for(const name of plan.intermediateNeeds.keys())names.add(name);
  }
  const fields=new Map();
  for(const name of [...names].sort((a,b)=>a.localeCompare(b,'ja'))){
   const field=el('label','inventory-field'),input=el('input');
   Object.assign(input,{type:'text',inputMode:'numeric',autocomplete:'off',placeholder:'0',value:stock.get(name)||''});
   input.maxLength=32;input.setAttribute('aria-label',name+'のチーム在庫');
   input.oninput=()=>{
    // Keep an invalid draft visible instead of treating pasted text as a request to remove inventory.
    const value=input.value;stock.set(name,value);dirty=true;
    status.textContent='共有在庫に未保存の変更があります。';
    input.setAttribute('aria-invalid',String(stockAmount(value)===null));
   };
   field.append(el('span','',name),input);grid.append(field);fields.set(name,field);
  }
  search.oninput=()=>{
   const terms=stockPickerTerms(search.value);
   for(const [name,field] of fields)field.hidden=!stockPickerMatches(searchKey(name),terms);
  };
  function savedEntries(){
   const rows=[];
   for(const [name,value] of stock){
    const n=stockAmount(value);
    if(n===null||String(n).length>32){
     const field=fields.get(name);
     if(field?.hidden){search.value='';search.oninput();}
     const input=field?.querySelector('input');
     input?.setAttribute('aria-invalid','true');
     const error=Error(name+'：数量は0以上の整数で入力してください。共有在庫は変更していません。');
     error.focus=input;throw error;
    }
    if(n>0n)rows.push([name,String(n)]);
   }
   return rows;
  }
  buttons.append(
   btn('共有在庫を保存','primary',run(async()=>{if(!dirty){status.textContent='保存する変更はありません。';return;}accept(await api('save',session,{revision,stock:savedEntries()}));paint('共有在庫を保存しました。');})),
   btn('最新を読み込む','subtle-button',run(async()=>{if(dirty&&!confirm('共有在庫の未保存の変更を破棄しますか？'))return;accept(await api('read',session));paint('最新の共有在庫を読み込みました。');})),
   btn('退出','subtle-button',()=>{if(!dirty||confirm('共有在庫の未保存の変更を破棄しますか？')){session=null;stock=new Map();dirty=false;paint();}})
  );
  card.append(el('p','muted','数量を直したら「共有在庫を保存」。ほかの人の変更を見るには「最新を読み込む」を押してください。'),search,grid,buttons);
  const transfer=el('details','team-transfer'),heading=el('summary','','個人在庫から移す'),select=el('select'),qty=el('input');
  select.setAttribute('aria-label','移す素材');Object.assign(qty,{type:'text',inputMode:'numeric',maxLength:32,placeholder:'移す個数',autocomplete:'off'});qty.setAttribute('aria-label','移す個数');
  const chooseMaterial=el('option','','素材を選ぶ');chooseMaterial.value='';select.append(chooseMaterial);
  try{
   for(const [name,n] of sorted(readPersonalStock())){const option=el('option','',name+'（個人：'+fmt(BigInt(n))+'）');option.value=name;select.append(option);}
  }catch{}
  async function deposit(){
   if(dirty)throw Error('先に共有在庫の変更を保存してください。');
   const work=async()=>{
    const key=pendingKey();
    let pending=JSON.parse(localStorage.getItem(key)||'null');
    if(pending&&pending.team!==session.team)throw Error('未確認の移動があります。元のチームで再確認してください。');
    if(!pending){
     const personal=readPersonalStock(),material=select.value,amount=stockAmount(qty.value);
     const before=BigInt(personal.get(material)||'0');
     if(stockAmount(stockReverse.stock.get(material))!==before)throw Error('先に個人在庫の変更を保存してください。');
     if(!material||amount===null||amount<1n||amount>before)throw Error('移す個数は、保存済みの個人在庫の範囲で入力してください。');
     pending={team:session.team,id:crypto.randomUUID(),material,quantity:String(amount),before:String(before),after:String(before-amount)};
     localStorage.setItem(key,JSON.stringify(pending));
    }
    const {id,material,quantity}=pending;
    let result;
    try{result=await api('deposit',session,{id,material,quantity});}
    catch(error){
     // Reusing the ID prevents duplicate additions when the original response is lost.
     if(error.code==='capacity'||error.code==='invalid')localStorage.removeItem(key);
     if(!error.code)throw Error('移動結果を確認できませんでした。同じチームで「移動を再確認」を押してください。');
     throw error;
    }
    const personal=readPersonalStock(),current=personal.get(material)||'0';
    if(current!==pending.before&&current!==pending.after)throw Error('チームへの追加は済みましたが、個人在庫が別の操作で変わりました。個人側の数を確認してください。');
    if(current===pending.before){
     if(pending.after==='0')personal.delete(material);else personal.set(material,pending.after);
     writePersonalStock(personal);
    }
    if(pending.after==='0')stockReverse.stock.delete(material);else stockReverse.stock.set(material,pending.after);
    localStorage.removeItem(key);
    accept(result);paint(material+'を '+fmt(BigInt(quantity))+'個、チームに移しました。');
   };
   if(navigator.locks)await navigator.locks.request('sdc-team-personal-transfer',work);else await work();
  }
  let pending=false;try{pending=!!localStorage.getItem(pendingKey());}catch{}
  const move=btn(pending?'移動を再確認':'チームへ移す','primary',run(async()=>{
   try{await deposit();}finally{try{if(localStorage.getItem(pendingKey()))move.textContent='移動を再確認';}catch{}}
  }));
  select.onchange=()=>{qty.value='';};
  const max=btn('MAX','subtle-button',()=>{
   try{
    const amount=readPersonalStock().get(select.value);
    if(!amount){status.textContent='先に移す素材を選んでください。';return;}
    qty.value=amount;qty.focus();
    status.textContent='保存済みの個人在庫を個数欄に入れました。まだ移していません。';
   }catch{status.textContent='保存済みの個人在庫を読み込めませんでした。';}
  });
  const quantityRow=el('div','team-transfer-quantity');quantityRow.append(qty,max);
  transfer.append(heading,el('p','muted','「手持ち素材登録」で保存した素材を移せます。MAXは全個数を入力するだけ。「チームへ移す」を押すと、個人から減り、チームに増えます。'),select,quantityRow,move);
  if(pending)transfer.open=true;
  card.append(transfer);
 }
 return {open:renderTeam,reset:leaveLocal};
})();
