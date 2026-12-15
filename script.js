'use strict';
// 設定：GitHub Pagesの公開ブランチと入力上限。
const BRANCH='main', MAX=999999, PREFIX='sdc-craft:'+location.pathname+':';
const $=id=>document.getElementById(id), fmt=n=>n.toLocaleString('ja-JP');
let data=null, baseline=null, editTarget=null, busy=false, totals=new Map(), inputs=[];
let pendingPublish=null, pageCheckId=0;
let pendingAction=null,confirmationInvoker=null;
const BLACK_ONLY=new URLSearchParams(location.search).get('view')==='black';
const RECIPE_SAVED_KEY=PREFIX+'recipe-saved';
let extraUnlocked=false,activeMode=BLACK_ONLY?'hidden':'normal';
let queuedRecipeRefresh=false,lastRecipeRefresh=0;
const modeQuantities={normal:new Map(),hidden:new Map()},modeCraftDrafts={normal:new Map(),hidden:new Map()};
const categoryFilters={normal:null,hidden:null};
// 文字列はtextContentで表示し、レシピにHTMLを混入させない。
function el(tag,cls='',text=''){const e=document.createElement(tag);e.className=cls;e.textContent=text;return e;}
function btn(text,cls,fn){const e=el('button',cls,text);e.type='button';e.onclick=fn;return e;}
function notice(id,text,type=''){const e=$(id);e.textContent=text;e.className='notice '+type;e.hidden=!text;}
function status(text,type=''){notice('status',text,type);}
function storageGet(k){try{return localStorage.getItem(PREFIX+k)||'';}catch{return '';}}
function storageSet(k,v){try{if(v)localStorage.setItem(PREFIX+k,v);else localStorage.removeItem(PREFIX+k);return true;}catch{status('ブラウザに設定を保存できませんでした。','error');return false;}}
// レシピの入力検証。素材数は正の整数、名前は空欄不可。
// 重量はkgで最大3桁の小数（1g単位）。未設定と0kgを区別する。
function weightGrams(value){
 if(value===null||value===undefined||String(value).trim()==='')return null;
 if(typeof value==='string'&&value.startsWith('invalid-g:'))throw Error('素材重量は0〜999999000の整数（g）で入力してください。');
 if(!['string','number'].includes(typeof value)||!/^\d+(?:\.\d{1,3})?$/.test(String(value).trim()))throw Error('重量は0以上、小数第3位までの数値（kg）にしてください。');
 const [whole,fraction='']=String(value).trim().split('.');
 const g=BigInt(whole)*1000n+BigInt(fraction.padEnd(3,'0'));
 if(g>999999000n)throw Error('素材1個の重量は999999kg以下にしてください。');
 return g;
}
function formatKg(g){
 // 1kg未満はg、1kg以上はkgで表示する。コピー結果も共通。
 if(g<1000n)return fmt(g)+' g';
 const whole=g/1000n,fraction=String(g%1000n).padStart(3,'0').replace(/0+$/,'');
 return fmt(whole)+(fraction?'.'+fraction:'')+' kg';
}
function allCategories(d){return [...(d?.categories||[]),...(d?.hiddenCategories||[])];}
function visibleCategories(d,mode=activeMode){return mode==='hidden'?(d?.hiddenCategories||[]):(d?.categories||[]);}
function materialNames(d){
 const used=allCategories(d).flatMap(c=>c.recipes.flatMap(r=>r.materials.map(m=>String(m.name||'').trim()).filter(Boolean)));
 const registered=Array.isArray(d?.materialCatalog)?d.materialCatalog:[];
 const weighted=Object.keys(d?.materialWeights||{});
 return [...new Set([...registered,...weighted,...used].filter(n=>typeof n==='string'&&n.trim()).map(n=>n.trim()))].sort((a,b)=>a.localeCompare(b,'ja'));
}
function addMaterialToCatalog(d,raw){
 const name=String(raw??'').trim();
 if(!name)throw Error('素材名を入力してください。');
 if(materialNames(d).includes(name))return false;
 (d.materialCatalog??=[]).push(name);
 return true;
}
// レシピから外した素材も、登録済み候補として残す。
function retainMaterialNames(d,previous){
 const remaining=new Set(materialNames(d));
 for(const name of previous)if(!remaining.has(name)){(d.materialCatalog??=[]).push(name);remaining.add(name);}
}
function validate(source){
 const name=(v,label)=>{if(typeof v!=='string'||!v.trim())throw Error(label+'を入力してください。');return v.trim();};
 if(!Array.isArray(source?.categories))throw Error('カテゴリデータが不正です。');
 const normalizeCategories=categories=>categories.map((c,i)=>{const cn=name(c?.name,'カテゴリ'+(i+1)+'の名前');if(!Array.isArray(c.recipes))throw Error(cn+'のパーツ一覧が不正です。');return {name:cn,recipes:c.recipes.map((r,j)=>{const rn=name(r?.name,'パーツ'+(j+1)+'の名前');if(!Array.isArray(r.materials)||!r.materials.length)throw Error(rn+'に素材を追加してください。');return {name:rn,description:String(r.description??'').trim(),...(r.highlight===true?{highlight:true}:{}),...validatedLaborField(r.labor,rn),materials:r.materials.map(m=>{const mn=name(m?.name,rn+'の素材名'), a=Number(m.amount);if(!['string','number'].includes(typeof m.amount)||String(m.amount).trim()===''||!Number.isSafeInteger(a)||a<1||a>MAX)throw Error(rn+' / '+mn+'の必要数は1〜'+MAX+'の整数にしてください。');return {name:mn,amount:a};})};})};});
 const result={categories:normalizeCategories(source.categories)};
 if(source.hiddenCategories!==undefined){if(!Array.isArray(source.hiddenCategories))throw Error('隠しカテゴリのデータが不正です。');if(source.hiddenCategories.length)result.hiddenCategories=normalizeCategories(source.hiddenCategories);}
 const weights=Object.create(null);
 const original=source.materialWeights;
 if(original!==undefined&&(!original||typeof original!=='object'||Array.isArray(original)))throw Error('素材重量の設定形式が不正です。');
 for(const n of Object.keys(original||{}).sort((a,b)=>a.localeCompare(b,'ja'))){const g=weightGrams(original[n]);if(g!==null)weights[n]=Number(g)/1000;}
 if(Object.keys(weights).length)result.materialWeights=weights;
 if(source.materialCatalog!==undefined){if(!Array.isArray(source.materialCatalog))throw Error('素材登録一覧の形式が不正です。');const catalog=[...new Set(source.materialCatalog.map(v=>name(v,'登録素材名')))].sort((a,b)=>a.localeCompare(b,'ja'));if(catalog.length)result.materialCatalog=catalog;}
 if(source.extraCode!==undefined){
  if(typeof source.extraCode!=='string')throw Error('合言葉を文字列で入力してください。');
  const code=normalizedExtraCode(source.extraCode);
  if(!code||code.length>80)throw Error('合言葉は1〜80文字で入力してください。');
  if(code!==DEFAULT_EXTRA_CODE)result.extraCode=code;
 }
 const quoteCategories=[];
 if(source.quoteCategories!==undefined){
  if(!Array.isArray(source.quoteCategories))throw Error('見積もりカテゴリの形式が不正です。');
  for(const raw of source.quoteCategories){
   const n=name(raw,'見積もりカテゴリ名');
   if(n.length>80||n==='すべて'||n==='未分類')throw Error('見積もりカテゴリ名が不正です：'+n);
   if(quoteCategories.includes(n))throw Error('見積もりカテゴリが重複しています：'+n);
   quoteCategories.push(n);
  }
  if(quoteCategories.length)result.quoteCategories=quoteCategories;
 }
 if(source.quoteCatalog!==undefined){
  if(!Array.isArray(source.quoteCatalog))throw Error('見積もり項目の形式が不正です。');
  const names=new Set();
  const catalog=source.quoteCatalog.map(item=>{
   const n=name(item?.name,'見積もり項目名'),p=quotePrice(item?.price);
   if(p===null)throw Error(n+'の単価は0〜999999999999円の整数にしてください。');
   const category=item.category===undefined?'':String(item.category).trim();
   if(category&&!quoteCategories.includes(category))throw Error(n+'の見積もりカテゴリを確認してください。');
   const key=JSON.stringify([category,n]);
   if(names.has(key))throw Error('同じ見積もりカテゴリ内で項目名が重複しています：'+n);names.add(key);
   return {name:n,price:Number(p),...(category?{category}:{}),...(item.highlight===true?{highlight:true}:{})};
  });
  if(catalog.length)result.quoteCatalog=catalog;
 }
 return result;
}
const DEFAULT_EXTRA_CODE='黒市民';
function normalizedExtraCode(value){return String(value??'').trim();}
function configuredExtraCode(d){return d?.extraCode===undefined?DEFAULT_EXTRA_CODE:normalizedExtraCode(d.extraCode);}
function unlockMarker(code){return 'code:'+code;}
function isUnlockStored(stored,code){return stored===unlockMarker(code)||(stored==='1'&&code===DEFAULT_EXTRA_CODE);}
const snapshot=d=>JSON.stringify(d);
const craftQuantity=value=>{
 const n=stockAmount(value);return n===null||n>BigInt(MAX)?null:Number(n);
};
function preservedCraftDrafts(){
 const unique=preservedQuantities(),drafts=new Map();
 for(const entry of inputs){
  const key=entryKey(entry.category,entry.recipe);
  if(entry.invalid&&unique.has(key))drafts.set(key,entry.input.value);
 }
 return drafts;
}
// 公開リポジトリから認証なしで最新レシピを取得。Pages再公開を待たない。
// 管理者トークンは一切送信しない。API制限や通信障害時はRaw、最後にPagesへ切り替える。
const PUBLIC_API='https://api.github.com/repos/yuzukitcm/SDC-Craft-Calculator/contents/recipes.json';
const PUBLIC_RAW='https://raw.githubusercontent.com/yuzukitcm/SDC-Craft-Calculator/main/recipes.json';
async function publicJSON(url,api=false){
 const controller=new AbortController(),timer=setTimeout(()=>controller.abort(),6500);
 try{
  const r=await fetch(url,{cache:'no-store',credentials:'omit',signal:controller.signal,headers:api?{Accept:'application/vnd.github+json'}:{}});
  if(!r.ok)throw Error('HTTP '+r.status);
  const body=await r.json();
  if(api){if(body.type!=='file'||body.encoding!=='base64'||!body.content)throw Error('GitHubデータ形式が不正です');return validate(JSON.parse(decode(body.content)));}
  return validate(body);
 }finally{clearTimeout(timer);}
}
async function loadWithSource(){
 const t=Date.now();
 try{return {data:await publicJSON(PUBLIC_API+'?ref=main&t='+t,true),source:'api'};}catch{}
 try{return {data:await publicJSON(PUBLIC_RAW+'?t='+t),source:'raw'};}catch{}
 return {data:await publicJSON('./recipes.json?t='+t),source:'pages'};
}
async function load(){return (await loadWithSource()).data;}
function sourceMessage(result){
 const e=$('recipeSource');if(!e)return;
 e.className='muted '+(result.source==='api'?'':'fallback');
 e.textContent=result.source==='api'?'GitHubから取得済み':result.source==='raw'?'GitHubから取得済み（キャッシュ遅延の可能性あり）':'GitHub直接取得に失敗：公開済みデータを表示中';
}
// 同じカテゴリ・パーツ名が一意の場合だけ、更新前に入力した個数を引き継ぐ。
const entryKey=(category,recipe)=>JSON.stringify([category,recipe.name]);
function preservedQuantities(){
 const counts=new Map(),values=new Map();
 for(const i of inputs){const k=entryKey(i.category,i.recipe);counts.set(k,(counts.get(k)||0)+1);values.set(k,i.q);}
 for(const [k,n] of counts)if(n!==1)values.delete(k);
 return values;
}
let recipeNoticeTimer;
function blackRecipeNotice(){
 if(!BLACK_ONLY)return;
 const status=$('recipeSource');
 clearTimeout(recipeNoticeTimer);
 status.classList.add('recipe-manual-live');
 recipeNoticeTimer=setTimeout(()=>status.classList.remove('recipe-manual-live'),5500);
}
async function refreshViewer({silent=false,urgent=false}={}){
 const button=$('refreshRecipes'),e=$('recipeSource');
 if(inventoryEditBlocker?.()){
  if(!silent){e.textContent='手持ち素材の入力を確定してから、もう一度更新してください。';blackRecipeNotice();}
  return;
 }
 if(button.disabled){if(urgent)queuedRecipeRefresh=true;return;}
 lastRecipeRefresh=Date.now();
 button.disabled=true;if(!silent){e.textContent='最新レシピを取得中…';blackRecipeNotice();}
 try{
  const result=await loadWithSource();
  if(snapshot(result.data)!==snapshot(data)){
   // Editing may have started while the recipe request was in flight.
   if(inventoryEditBlocker?.()){
    if(!silent){e.textContent='手持ち素材の入力を確定してから、もう一度更新してください。';blackRecipeNotice();}
    return;
   }
   if(!BLACK_ONLY&&configuredExtraCode(result.data)!==configuredExtraCode(data)){lockExtra();}
   const saved=preservedQuantities(),drafts=preservedCraftDrafts(),counts=new Map(),scroll=$('recipes').scrollTop;
   for(const c of visibleCategories(result.data))for(const r of c.recipes){const k=entryKey(c.name,r);counts.set(k,(counts.get(k)||0)+1);}
   for(const k of saved.keys())if(counts.get(k)!==1){saved.delete(k);drafts.delete(k);}
   data=result.data;
   viewer(saved,drafts);$('recipes').scrollTop=scroll;
   if(!BLACK_ONLY){renderQuoteCatalog();updateQuote();}
  }
  sourceMessage(result);
 }catch{if(!silent){e.className='muted fallback';e.textContent='更新できませんでした。現在のレシピを保持しています。';}}
 finally{
  button.disabled=false;
  if(!silent)blackRecipeNotice();
  if(queuedRecipeRefresh){queuedRecipeRefresh=false;void refreshViewer({silent:true,urgent:true});}
 }
}
function watchPublishedRecipes(){
 const check=()=>{if(document.visibilityState==='visible'&&Date.now()-lastRecipeRefresh>=15000)void refreshViewer({silent:true});};
 lastRecipeRefresh=Date.now();
 window.addEventListener('storage',e=>{if(e.key===RECIPE_SAVED_KEY&&e.newValue)void refreshViewer({silent:true,urgent:true});});
 document.addEventListener('visibilitychange',check);
 window.addEventListener('pageshow',e=>{if(e.persisted)check();});
 setInterval(check,75000);
}
function announceRecipeSave(target){
 if(target!==siteTarget())return;
 try{localStorage.setItem(RECIPE_SAVED_KEY,String(Date.now()));}catch{}
}
// 閲覧画面：各パーツの個数から素材を合算する。BigIntで整数精度を保持。
function compute(entries,weights={},source=null){
 let plan=null;const map=new Map(),intermediates=new Map(),warnings=new Set();let count=0n,grams=0n;const missing=[];
 if(source){
  plan=stockBatchPlan(entries,source);
  for(const [name,n] of plan.raw)map.set(name,n);
  for(const [name,n] of plan.intermediates)intermediates.set(name,n);
  for(const name of plan.warnings)warnings.add(name);
 }
 for(const {recipe,q} of entries){
  if(!q)continue;const qty=BigInt(q);count+=qty;
  if(!source)for(const [name,n] of stockMaterials(recipe))map.set(name,(map.get(name)||0n)+n*qty);
 }
 if(weights!==null)for(const [name,amount] of map){const g=Object.hasOwn(weights,name)?weightGrams(weights[name]):null;if(g===null)missing.push(name);else grams+=g*amount;}
 return {map,count,grams,missing,intermediates,warnings,plan};
}
function sorted(map){return [...map].sort((a,b)=>a[0].localeCompare(b[0],'ja'));}
// 公開画面の検索・選択中フィルターは通常/隠しごとに独立。計算対象は全入力のまま。
const viewerFilters={normal:{query:'',selected:false},hidden:{query:'',selected:false}};
function searchKey(s){return String(s??'').normalize('NFKC').toLowerCase().replace(/[\u30a1-\u30f6]/g,c=>String.fromCharCode(c.charCodeAt(0)-0x60));}
function matchesViewerSearch(entry,query){
 const terms=searchKey(query).trim().split(/\s+/).filter(Boolean);
 const hay=searchKey([entry.recipe.name,entry.category,entry.recipe.description,...entry.recipe.materials.map(m=>m.name)].join(' '));
 return terms.every(t=>hay.includes(t));
}
function viewerEntryShown(entry,category,filters){
 return (category===null||entry.categoryKey===category)&&(!filters.selected||entry.q>0||entry.invalid)&&matchesViewerSearch(entry,filters.query);
}
function updateViewerFilters(scroll=false){
 const filters=viewerFilters[activeMode],category=categoryFilters[activeMode],root=$('recipes');
 let shown=0,selected=0;
 const sections=new Map();
 for(const entry of inputs){
  if(entry.q>0)selected++;
  const visible=viewerEntryShown(entry,category,filters);entry.card.hidden=!visible;
  if(visible){shown++;sections.set(entry.section,(sections.get(entry.section)||0)+1);}
 }
 for(const section of root.querySelectorAll('.category[data-category-key]')){
  const count=sections.get(section)||0;
  const categoryAllowed=categoryShown(section.dataset.categoryKey,category);
  section.hidden=!categoryAllowed||((filters.query.trim()||filters.selected)&&!count);
  const label=section.querySelector('.category-part-count');if(label)label.textContent=fmt(count)+' パーツ';
 }
 $('viewerEmpty').hidden=shown>0||!inputs.length;
 $('selectedPartCount').textContent=fmt(selected);
 $('selectedOnly').setAttribute('aria-pressed',String(filters.selected));
 $('clearPartSearch').hidden=!filters.query;
 $('viewerResult').textContent=fmt(shown)+' / '+fmt(inputs.length)+' パーツを表示';
 $('categoryFilterNote').hidden=!inputs.some(e=>e.q>0&&e.card.hidden);
 if(scroll)root.scrollTop=0;
}
// 小さなウィンドウでは同じDOMをタブで切り替える。個数・検索・カテゴリ・集計は保持。
const compactViewerQuery='(max-width:800px), (max-height:440px)';
const blackCompactViewerQuery='(max-width:900px), (max-height:540px)';
function isCompactViewer(){return window.matchMedia(activeMode==='hidden'?blackCompactViewerQuery:compactViewerQuery).matches;}
function setCompactViewerPane(pane,focus=false){
 const summary=pane==='summary';
 $('viewer').classList.toggle('compact-summary-active',summary);
 $('compactParts').setAttribute('aria-pressed',String(!summary));
 $('compactSummary').setAttribute('aria-pressed',String(summary));scheduleMaterialFit();
 if(focus&&isCompactViewer()){
  $('compactViewerNav').scrollIntoView({block:'start'});
  if(summary)$('materialSummary').focus({preventScroll:true});
  else $('compactParts').focus({preventScroll:true});
 }
}
let craftMaterialBreakdown=false;
function initViewerControls(){
 initMaterialFit();
 $('toggleMaterialBreakdown').onclick=()=>{
  craftMaterialBreakdown=!craftMaterialBreakdown;
  recalc();
 };
 $('compactParts').onclick=()=>setCompactViewerPane('parts',true);
 $('compactSummary').onclick=()=>setCompactViewerPane('summary',true);
 const search=$('partSearch');search.oninput=()=>{viewerFilters[activeMode].query=search.value;updateViewerFilters(true);};
 $('clearPartSearch').onclick=()=>{search.value='';viewerFilters[activeMode].query='';updateViewerFilters(true);search.focus();};
 $('selectedOnly').onclick=()=>{
  const f=viewerFilters[activeMode];f.selected=!f.selected;
  if(f.selected){f.query='';search.value='';applyCategoryFilter(null,false);}
  updateViewerFilters(true);
 };
 $('jumpToSummary').onclick=()=>{if(isCompactViewer())setCompactViewerPane('summary',true);else{$('materialSummary').scrollIntoView({block:'start'});$('materialSummary').focus({preventScroll:true});}};
 $('backToParts').onclick=()=>{if(isCompactViewer())setCompactViewerPane('parts',true);else{$('craft-heading').scrollIntoView({block:'start'});search.focus({preventScroll:true});}};
}
// 必要素材の欄だけを実寸で調整。全件を表示し、最小可読サイズでも入らなければ枠を伸ばす。
const materialFitModes=['normal','compact','dense','tight'];
let materialFitFrame=0,materialFitObserver=null;
function chooseMaterialFit(available,measure){
 let height=0;
 for(const mode of materialFitModes){height=measure(mode);if(height<=available+1)return {mode,height,overflow:false};}
 return {mode:'tight',height,overflow:true};
}
function fitMaterialSummary(){
 const viewer=$('viewer'),panel=$('materialSummary');
 if(!viewer||viewer.hidden||!panel||!panel.getClientRects().length)return;
 const compact=isCompactViewer();
 // Single-column black mode uses natural scrolling rather than shrinking the text to fit.
 if(compact&&activeMode==='hidden'){
  panel.dataset.materialFit='normal';viewer.classList.remove('material-summary-overflow');
  viewer.style.removeProperty('--material-summary-needed');return;
 }
 const top=Math.max(8,panel.getBoundingClientRect().top);
 const footer=document.querySelector('footer'),extra=viewer.querySelector('.extra-access');
 const reserve=compact?14:(window.innerHeight>=681?(footer?.getBoundingClientRect().height||0)+(extra?.getBoundingClientRect().height||0)+20:16);
 const available=Math.max(0,(document.documentElement.clientHeight||window.innerHeight)-top-reserve);
 const result=chooseMaterialFit(available,mode=>{
  panel.dataset.materialFit=mode;return Math.ceil(panel.getBoundingClientRect().height);
 });
 viewer.classList.toggle('material-summary-overflow',result.overflow);
 if(result.overflow)viewer.style.setProperty('--material-summary-needed',result.height+'px');else viewer.style.removeProperty('--material-summary-needed');
}
function scheduleMaterialFit(){
 if(materialFitFrame)return;
 materialFitFrame=requestAnimationFrame(()=>{materialFitFrame=0;fitMaterialSummary();});
}
function initMaterialFit(){
 window.addEventListener('resize',scheduleMaterialFit);
 if(typeof ResizeObserver==='function'){
  let width=-1;
  materialFitObserver=new ResizeObserver(entries=>{
   if(entries.some(entry=>entry.target!==$('materialSummary')||Math.abs(entry.contentRect.width-width)>1)){
    const panel=entries.find(entry=>entry.target===$('materialSummary'));if(panel)width=panel.contentRect.width;
    scheduleMaterialFit();
   }
  });
  for(const node of [$('materialSummary'),$('publicTabs'),$('viewer').querySelector('.craft-heading'),$('weightNote')])if(node)materialFitObserver.observe(node);
 }
 if(document.fonts?.ready)document.fonts.ready.then(scheduleMaterialFit);
}
function recalc(){
 const hidden=activeMode==='hidden',r=compute(inputs,hidden?null:data?.materialWeights,hidden?data:null);totals=r.map;
 $('summaryTitle').textContent=hidden?'必要な原材料の合計':'必要素材の合計';
 const split=hidden&&craftMaterialBreakdown,toggle=$('toggleMaterialBreakdown');
 toggle.hidden=!hidden;toggle.setAttribute('aria-pressed',String(split));
 $('craftIntermediates').hidden=split||!r.intermediates.size;
 $('craftIntermediatesLabel').textContent='作る中間素材（'+fmt(r.intermediates.size)+'種類）';
 const intermediateRows=$('craftIntermediatesList');intermediateRows.replaceChildren();
 for(const [name,amount] of sorted(r.intermediates))intermediateRows.append(intermediateRow(name,amount,data));
 const warning=$('craftExpansionWarning');warning.hidden=!r.warnings.size;warning.textContent=expansionWarning(r.warnings);
 $('count').textContent=fmt(r.count);$('types').textContent=fmt(totals.size);$('compactMaterialCount').textContent=fmt(totals.size);
 $('craftWeight').hidden=$('mobileWeight').hidden=hidden;
 if(!hidden){
  $('total').textContent=r.missing.length?(r.grams>0n?formatKg(r.grams)+' ＋ 未設定':'未設定'):formatKg(r.grams);
  $('weightNote').textContent=r.missing.length?'重量未設定：'+r.missing.join('、'):'素材をすべて持つための重量';
  $('mobileWeight').textContent='必要空き重量：'+$('total').textContent;
 }
 renderCraftLabor(r.count>0n);
 const list=$('totals');list.replaceChildren();
 if(r.count===0n||(!split&&!totals.size))list.append(el('p','empty','作成するパーツを選択してください。'));
 else if(split)renderMaterialBreakdown(list,r.plan,data);
 else for(const [name,amount] of sorted(totals))list.append(craftMaterialRow(name,amount));
 const invalid=inputs.filter(entry=>entry.invalid),notice=$('craftQuantityError');
 notice.hidden=!invalid.length;
 notice.textContent=invalid.length?'作成個数を確認：'+invalid.slice(0,2).map(entry=>entry.recipe.name).join('・')+(invalid.length>2?' ほか':'')+'。修正までは前の個数で表示します。':'';
 $('copy').disabled=!totals.size||Boolean(invalid.length);$('reset').disabled=r.count===0n&&!invalid.length;$('copyStatus').textContent='';
 $('mobileCount').textContent=fmt(r.count)+' 個選択中';$('mobileSummaryBar').hidden=nonCraftWorkspace()||r.count===0n;
 updateViewerFilters();scheduleMaterialFit();
}
function craftMaterialRow(name,amount){
 const row=el('div','material');
 row.append(el('span','material-name',name),el('strong','',fmt(amount)));
 return row;
}
function renderMaterialBreakdown(list,plan,source){
 function group(title,items,bodyFor=craftMaterialRow){
  const section=el('section','material-split-group'),titleNode=el('h3','',title);
  section.append(titleNode);
  for(const [name,count] of sorted(items))section.append(bodyFor(name,count));
  if(!items.size)section.append(el('p','muted','なし'));
  return section;
 }
 list.append(group('必要な中間素材',plan.intermediateNeeds,(name,needed)=>{
  const card=el('div','material-split-item'),produced=plan.intermediates.get(name);
  card.append(craftMaterialRow(name,needed));
  if(produced>needed)card.append(el('small','muted','まとめて作ると '+fmt(produced)+' 個（余り '+fmt(produced-needed)+' 個）'));
  for(const method of alternativeCrafts(name,source))
   card.append(el('small','muted','別レシピ（参考・合計に含めない）：'+method));
  return card;
 }));
 list.append(group('それ以外の素材（直接使う分）',plan.directRaw));
 const usedForIntermediate=new Map();
 for(const [name,count] of plan.raw){
  const rest=count-(plan.directRaw.get(name)??0n);
  if(rest>0n)usedForIntermediate.set(name,rest);
 }
 if(usedForIntermediate.size){
  const more=el('details','craft-intermediates material-split-raw');
  more.append(el('summary','','中間素材を作るための原材料（'+fmt(usedForIntermediate.size)+'種類）'));
  const rows=el('div','material-split-group');
  for(const [name,count] of sorted(usedForIntermediate))rows.append(craftMaterialRow(name,count));
  more.append(rows);list.append(more);
 }
}
// 黒市民向け：同じ名前の必要素材を合算して、在庫の最小商を求める。
const stockReverse={stock:new Map(),parts:[],loaded:false};
const PERSONAL_STOCK_KEY='sdc-craft:'+location.pathname.replace(/(?:\/index\.html|\/)?$/,'/')+':personal-stock-v1';
let hiddenWorkspaceView='craft';
// Stock fields are not login fields: discard unexpected non-numeric text, even if injected by autofill.
function stockFieldValue(input){
 const value=input.value.normalize('NFKC');
 if(!/^[0-9,.+\- ]*$/.test(value)){input.value='';return '';}
 return input.value;
}
function stockAmount(raw){
 const value=String(raw??'').normalize('NFKC').trim();
 if(!value)return 0n;
 if(!/^(?:\d+|\d{1,3}(?:,\d{3})+)$/.test(value))return null;
 return BigInt(value.replaceAll(',',''));
}
// Parse integer additions/subtractions without executing the entered text.
function personalStockTotal(raw,base){
 const value=raw.normalize('NFKC').replaceAll('−','-').trim();
 if(!value)return 0n;
 const terms=value.matchAll(/([+-]?)\s*(\d{1,3}(?:,\d{3})+|\d+)\s*/g);
 let end=0,total=/^[+-]/.test(value)?base:0n;
 for(const match of terms){
  if(match.index!==end||(end&&!match[1]))return null;
  const n=stockAmount(match[2]);
  if(n===null||String(n).length>32)return null;
  total+=match[1]==='-'?-n:n;end+=match[0].length;
 }
 return end===value.length&&total>=0n&&String(total).length<=32?total:null;
}
// Personal stock stays in this browser profile; never include it in recipe publishing or URLs.
function readPersonalStock(){
 const value=localStorage.getItem(PERSONAL_STOCK_KEY);
 if(value===null)return new Map();
 const rows=JSON.parse(value);
 if(!Array.isArray(rows)||rows.some(row=>!Array.isArray(row)||row.length!==2||typeof row[0]!=='string'||!row[0].trim()||typeof row[1]!=='string'||!/^[1-9]\d{0,31}$/.test(row[1])))throw Error('Invalid stored stock');
 return new Map(rows);
}
function writePersonalStock(stock){
 const rows=[];
 for(const [name,value] of stock){
  const n=stockAmount(value);
  if(n===null||String(n).length>32)return null;
  if(n>0n)rows.push([name,String(n)]);
 }
 if(rows.length)localStorage.setItem(PERSONAL_STOCK_KEY,JSON.stringify(rows));
 else localStorage.removeItem(PERSONAL_STOCK_KEY);
 return rows.length;
}
// Expand finished parts all the way to raw materials. Intermediate stock is not assumed.
function stockMaterials(recipe){
 const result=new Map();
 for(const {name,amount} of recipe.materials)result.set(name,(result.get(name)||0n)+BigInt(amount));
 return result;
}
// Blank means unknown; explicit zero is a valid cost.
function validatedLaborField(raw,name){
 const v=typeof raw==='string'?raw.normalize('NFKC').trim():raw;
 if(v===undefined||v===null||v==='')return {};
 if(!['string','number'].includes(typeof v)||!/^\d+$/.test(String(v))||!Number.isSafeInteger(Number(v))||Number(v)>MAX)throw Error(name+'の労働力は0〜'+MAX+'の整数にしてください。');
 return {labor:Number(v)};
}
function recipeLabor(recipe){
 const field=validatedLaborField(recipe.labor,recipe.name);
 if(field.labor!==undefined)return BigInt(field.labor);
 const note=String(recipe.description??'').normalize('NFKC').trim();
 const match=note.match(/^労働力\s*[:：]?\s*(\d{1,3}(?:,\d{3})+|\d+)\s*(?:ポイント)?$/);
 return match?BigInt(match[1].replaceAll(',','')):null;
}
const laborLabel='必要労働力の合計';
const laborBreakdownLabels={selected:'選んだパーツを作る分',intermediate:'中間素材を作る分'};
function laborLines(plan){
 return [laborLabel+'：'+formatLabor(plan),...Object.entries(laborBreakdownLabels).map(([key,label])=>'  '+label+'：'+formatLabor(plan[key])),'労働力ポーション（500回復／本）：'+formatPotions(plan)];
}
function formatLabor(plan,multiplier=1n){
 if(!plan.unknown.size)return fmt(plan.amount*multiplier);
 return (plan.known?'登録済み '+fmt(plan.amount*multiplier)+' ／ ':'')+'未設定：'+[...plan.unknown].join('、');
}
const POTION_RECOVERY=500n;
let refreshStockLabor=null,refreshStockInputs=null,refreshInventoryEditor=null,inventoryEditBlocker=null;
function formatPotions(plan,multiplier=1n,available=stockAmount($('laborAvailable').value)){
 if(available===null)return '現在の労働力は0以上の整数で入力';
 const deficit=plan.amount*multiplier-available;
 const bottles=deficit>0n?(deficit+POTION_RECOVERY-1n)/POTION_RECOVERY:0n;
 if(plan.unknown.size)return bottles>0n?'少なくとも '+fmt(bottles)+' 本（未設定分を除く）':'未確定（労働力未設定あり）';
 return fmt(bottles)+' 本';
}
function renderCraftLabor(hasSelection){
 const labor=$('laborSummary');labor.hidden=activeMode!=='hidden'||!hasSelection;
 if(labor.hidden)return;
 const plan=selectedLabor(inputs,data);
 $('laborTotal').textContent=formatLabor(plan);
 $('laborSelected').textContent=formatLabor(plan.selected);
 $('laborIntermediate').textContent=formatLabor(plan.intermediate);
 $('potionTotal').textContent=formatPotions(plan);
}
let recipeSource,recipeLookup;
function expansionWarning(warnings){
 return warnings.size?'レシピの競合や循環で展開できない素材（必要素材にそのまま計上）：'+[...warnings].join('、'):'';
}
function recipeOutputName(name){
 const match=name.normalize('NFKC').trim().match(/^(.+?)\s*[x×]\s*([1-9]\d*)$/iu);
 return match?{base:match[1].trim(),output:BigInt(match[2])}:null;
}
function stockRecipeIndex(categories){
 const rows=new Map(),ambiguous=new Set(),batches=new Map(),variants=new Map(),spellings=new Map();
 const key=name=>name.normalize('NFKC').trim().toLowerCase().replace(/\s+/g,'');
 const signature=materials=>JSON.stringify([...materials].sort(([a],[b])=>a<b?-1:a>b?1:0).map(([name,n])=>[name,String(n)]));
 function register(into,name,row,conflicts){
  const old=into.get(name);
  if(!old||row.output<old.output){into.set(name,row);conflicts.delete(name);return;}
  if(row.output!==old.output)return;
  if(old.signature!==row.signature){conflicts.add(name);return;}
  if(old.labor!==row.labor)into.set(name,{...old,labor:null});
 }
 const batchConflicts=new Set();
 for(const category of categories)for(const recipe of category.recipes){
  const materials=stockMaterials(recipe),named=recipeOutputName(recipe.name);
  const noteOutput=String(recipe.description??'').normalize('NFKC').trim().match(/^[x×]\s*([1-9]\d*)$/iu);
  const row={materials,signature:signature(materials),output:named?.output??(noteOutput?BigInt(noteOutput[1]):1n),labor:recipeLabor(recipe)};
  // Differing exact recipes are ambiguous (including differing declared outputs).
  const prior=rows.get(recipe.name);
  if(prior&&prior.output!==row.output)ambiguous.add(recipe.name);
  else if(!ambiguous.has(recipe.name))register(rows,recipe.name,row,ambiguous);
  if(named){
   register(batches,named.base,row,batchConflicts);
   if(!variants.has(named.base))variants.set(named.base,new Map());
   variants.get(named.base).set(recipe.name,row);
  }
 }
 for(const [name,row] of batches)if(!rows.has(name)&&!ambiguous.has(name)){
  if(batchConflicts.has(name))ambiguous.add(name);else rows.set(name,row);
 }
 for(const name of new Set([...rows.keys(),...ambiguous])){
  const k=key(name);const old=spellings.get(k);
  spellings.set(k,old===undefined?name:old===name?old:null);
 }
 return {rows,ambiguous,variants,resolve(name){
  if(rows.has(name)||ambiguous.has(name))return {name,row:ambiguous.has(name)?null:rows.get(name),blocked:ambiguous.has(name)};
  const alias=spellings.get(key(name));
  if(alias===undefined)return {name};
  if(alias===null)return {name,blocked:true};
  return {name:alias,row:ambiguous.has(alias)?null:rows.get(alias),blocked:ambiguous.has(alias)};
 }};
}
function currentStockIndex(source){
 if(source!==recipeSource||!recipeLookup){
  recipeSource=source;recipeLookup=stockRecipeIndex(allCategories(source));
 }
 return recipeLookup;
}
function alternativeCrafts(name,source){
 const index=currentStockIndex(source),selected=index.resolve(name).row;
 if(!selected)return [];
 const shown=new Set();
 return [...(index.variants.get(name)||[])].flatMap(([label,row])=>{
  if(index.ambiguous.has(label)||row.output===selected.output)return [];
  const id=row.output+':'+row.signature;
  if(shown.has(id))return [];
  shown.add(id);
  const inputs=sorted(row.materials).map(([material,n])=>material+' × '+fmt(n)).join(' ＋ ');
  const restricted=name==='電子基板'&&row.materials.has('暗号スティック')?'（暗号スティックは入手手段が限定）':'';
  return [inputs+' → '+fmt(row.output)+'個'+restricted];
 });
}
function intermediateRow(name,count,source){
 const row=el('li');row.append(el('span','',name),el('strong','','× '+fmt(count)));
 for(const method of alternativeCrafts(name,source)){
  const note=el('small','craft-alt-note');
  note.append(el('b','','別レシピ（参考・合計に含めない）'),el('span','',method));
  row.append(note);
 }
 return row;
}
function intermediateCopyLines(items,source){
 return items.flatMap(([name,n])=>[name+' × '+fmt(n),...alternativeCrafts(name,source).map(method=>'  別レシピ（参考・合計に含めない）：'+method)]);
}
function stockBatchPlan(picks,source,multiplier=1n){
 const index=currentStockIndex(source),raw=new Map(),directRaw=new Map(),intermediates=new Map(),intermediateNeeds=new Map(),warnings=new Set(),demand=new Map();
 const laborBucket=()=>({amount:0n,known:false,unknown:new Set()});
 const labor={...laborBucket(),selected:laborBucket(),intermediate:laborBucket()};
 function add(map,name,q){map.set(name,(map.get(name)||0n)+q);}
 function spend(bucket,name,amount,q){
  if(amount==null){labor.unknown.add(name);bucket.unknown.add(name);return;}
  const cost=amount*q;
  labor.known=bucket.known=true;labor.amount+=cost;bucket.amount+=cost;
 }
 const edges=new Map(),visited=new Set(),path=[],cycles=new Set(),order=[];
 function scan(name){
  const resolved=index.resolve(name),id=resolved.name;
  const at=path.indexOf(id);
  if(at>=0){for(const node of path.slice(at))cycles.add(node);return;}
  if(visited.has(id)||!resolved.row)return;
  path.push(id);
  const children=[...resolved.row.materials].map(([child,q])=>[index.resolve(child),q]);
  edges.set(id,children);
  for(const [child] of children)scan(child.name);
  path.pop();visited.add(id);order.push(resolved);
 }
 function require(part,q,fromSelection=false){
  if(part.blocked||cycles.has(part.name)){warnings.add(part.name);spend(labor.intermediate,part.name,null,q);}
  if(!part.row||cycles.has(part.name)){
   add(raw,part.name,q);
   if(fromSelection)add(directRaw,part.name,q);
  }else add(demand,part.name,q);
 }
 const direct=[];
 for(const {recipe,q} of picks){
  const count=BigInt(q)*multiplier;if(count<=0n)continue;
  spend(labor.selected,recipe.name,recipeLabor(recipe),count);
  for(const [name,n] of stockMaterials(recipe)){
   direct.push([index.resolve(name),n*count]);scan(name);
  }
 }
 for(const [part,q] of direct)require(part,q,true);
 // Parents precede children, so shared intermediate demand is rounded just once.
 for(const {name,row} of order.reverse()){
  const needed=demand.get(name);if(!needed)continue;
  const crafts=(needed+row.output-1n)/row.output;
  intermediateNeeds.set(name,needed);add(intermediates,name,crafts*row.output);spend(labor.intermediate,name,row.labor,crafts);
  for(const [child,n] of edges.get(name))require(child,n*crafts);
 }
 return {raw,directRaw,intermediates,intermediateNeeds,warnings,labor};
}
function selectedLabor(entries,source){return stockBatchPlan(entries,source).labor;}
function inventoryKeypad(){
 const dialog=el('dialog','inventory-keypad');
 dialog.setAttribute('aria-labelledby','inventoryKeypadTitle');
 const heading=el('h3');heading.id='inventoryKeypadTitle';
 const expression=el('input','inventory-keypad-expression');
 Object.assign(expression,{type:'text',inputMode:'none',autocomplete:'off',maxLength:256,placeholder:'0'});
 expression.setAttribute('aria-label','電卓の式');
 const result=el('p','inventory-keypad-result');result.id='inventoryKeypadResult';result.setAttribute('role','status');
 expression.setAttribute('aria-describedby',result.id);
 const keys=el('div','inventory-keypad-keys'),actions=el('div','inventory-keypad-actions');
 let base=0n,apply=null,replaceNext=false;
 const total=()=>personalStockTotal(expression.value,base);
 function preview(){
  const n=total();
  result.textContent=n===null?'数字と＋・−で、0以上になるように入力してください。':'合計：'+String(n);
  expression.setAttribute('aria-invalid',String(n===null));
  return n;
 }
 function calculate(){
  const n=preview();
  if(n===null)return;
  expression.value=String(n);replaceNext=true;preview();
 }
 function key(symbol){
  const value=expression.value;
  if(symbol==='='){calculate();return;}
  if(symbol==='C')expression.value='';
  else if(symbol==='⌫')expression.value=value.slice(0,-1);
  else if(symbol==='+'||symbol==='-')expression.value=value.trimEnd().replace(/[+＋−－-]$/,'')+symbol;
  else if(replaceNext)expression.value=symbol;
  else if(value.length<expression.maxLength)expression.value=value+symbol;
  replaceNext=false;preview();
 }
 for(const [symbol,label] of [
  ['7'],['8'],['9'],['+','足す'],
  ['4'],['5'],['6'],['-','引く'],
  ['1'],['2'],['3'],['⌫','1文字消す'],
  ['C','式をクリア'],['0'],['=','イコール']
 ]){
  const control=btn(symbol==='+'?'＋':symbol==='-'?'−':symbol,'inventory-keypad-key',()=>key(symbol));
  control.type='button';if(label)control.setAttribute('aria-label',label);
  if(symbol==='=')control.classList.add('inventory-keypad-equals');
  keys.append(control);
 }
 expression.oninput=()=>{replaceNext=false;preview();};
 expression.onkeydown=e=>{
  if(!e.isComposing&&e.key==='Enter'){e.preventDefault();calculate();expression.select();}
 };
 const cancel=btn('キャンセル','subtle-button',()=>dialog.close());
 const use=btn('この数を反映','primary',()=>{
  const n=preview();
  if(n===null){expression.focus();return;}
  apply?.(String(n));dialog.close();
 });
 cancel.type=use.type='button';
 actions.append(cancel,use);dialog.append(heading,expression,result,keys,actions);
 dialog.addEventListener('close',()=>{apply=null;});
 return {dialog,open(name,value,current,onApply){
  if(dialog.open)return;
  heading.textContent=name+'の電卓';base=stockAmount(current)??0n;apply=onApply;
  expression.value=value;replaceNext=!value||stockAmount(value)!==null;preview();
  dialog.showModal();expression.focus();expression.select();
 }};
}
// Dedicated editor shares stock with the reverse calculator, not with the public recipe catalog.
function renderInventoryEditor(categories){
 const root=$('inventoryEditor');root.replaceChildren();refreshInventoryEditor=null;inventoryEditBlocker=null;
 if(activeMode!=='hidden'||!extraUnlocked)return;
 const status=el('p','muted personal-stock-status');status.id='inventoryStatus';status.setAttribute('role','status');
 if(!stockReverse.loaded){
  stockReverse.loaded=true;
  try{stockReverse.stock=readPersonalStock();}
  catch{status.textContent='このブラウザの保存データを読み込めませんでした。';}
 }
 const search=el('input');Object.assign(search,{id:'inventorySearch',type:'search',placeholder:'素材名で検索（例：プラスチック）',autocomplete:'off',maxLength:120});
 search.setAttribute('aria-label','手持ち素材を検索');
 const tally=el('p','muted inventory-tally');tally.setAttribute('role','status');
 const grid=el('div','inventory-grid inventory-editor-grid'),controls=el('div','inventory-controls'),actions=el('div','personal-stock-buttons');
 let only=false,intermediateOnly=false,materialNames,fields=new Map();
 const intermediateNames=new Set(),keypad=inventoryKeypad();
 const initializedNames=()=>{
  if(materialNames)return materialNames;
  materialNames=new Set();
  for(const category of categories)for(const recipe of category.recipes){
   const plan=stockBatchPlan([{recipe,q:1n}],data);
   for(const name of plan.raw.keys())materialNames.add(name);
   // Use the same canonical names as recipe expansion, including nested and batch recipes.
   for(const name of plan.intermediateNeeds.keys()){materialNames.add(name);intermediateNames.add(name);}
  }
  return materialNames;
 };
 function applyFilter(){
  const terms=stockPickerTerms(search.value);let shown=0;
  for(const [name,row] of fields){
   const value=stockReverse.stock.get(name)??'';
   row.label.hidden=!stockPickerMatches(row.key,terms)||(intermediateOnly&&!intermediateNames.has(name))||(only&&!row.dirty&&stockAmount(value)===0n);
   if(!row.label.hidden)shown++;
  }
  tally.textContent=shown?fmt(shown)+' / '+fmt(fields.size)+' 種類':'該当する素材はありません。';
 }
 const entered=btn('入力済みだけ','subtle-button',()=>{
  only=!only;entered.setAttribute('aria-pressed',String(only));applyFilter();
 });
 entered.setAttribute('aria-pressed','false');
 const intermediateFilter=btn('中間素材のみ','subtle-button',()=>{
  intermediateOnly=!intermediateOnly;intermediateFilter.setAttribute('aria-pressed',String(intermediateOnly));applyFilter();
 });
 intermediateFilter.setAttribute('aria-pressed','false');
 const invalidStockMessage='0以上の整数になるように、数字と＋・−を入力してください。';
 function commit(name,row){
  if(!row.dirty)return true;
  const {input}=row;
  const total=personalStockTotal(input.value,stockAmount(stockReverse.stock.get(name))??0n);
  input.setAttribute('aria-invalid',String(total===null));
  if(total===null){status.textContent=invalidStockMessage;return false;}
  row.dirty=false;input.value=input.value.trim()?String(total):'';
  if(input.value)stockReverse.stock.set(name,input.value);else stockReverse.stock.delete(name);
  status.textContent='変更はまだ保存していません。';
  return true;
 }
 const save=btn('手持ち素材を保存','primary',()=>{
  try{
   for(const [name,row] of fields)if(!commit(name,row)){
    status.textContent=invalidStockMessage+' 前の保存は変更していません。';
    if(row.label.hidden){
     search.value='';only=intermediateOnly=false;
     entered.setAttribute('aria-pressed','false');intermediateFilter.setAttribute('aria-pressed','false');applyFilter();
    }
    status.textContent=name+'：'+status.textContent;
    row.input.focus();
    return;
   }
   const count=writePersonalStock(stockReverse.stock);
   status.textContent=count===null?'手持ち数は0以上の整数で入力してください。前の保存は変更していません。':count?'このブラウザに '+fmt(count)+'種類を保存しました。':'このブラウザの保存データを消去しました。';
   if(count===null)for(const row of fields.values())if(!row.label.hidden&&row.input.getAttribute('aria-invalid')==='true'){row.input.focus();break;}
  }catch{status.textContent='このブラウザに保存できませんでした。';}
 });
 const restore=btn('保存した数を読み込む','subtle-button',()=>{
  try{
   const saved=readPersonalStock();
   if(!saved.size){status.textContent='このブラウザには保存データがありません。';return;}
   stockReverse.stock=saved;for(const row of fields.values())row.dirty=false;refresh();
   status.textContent=fmt(saved.size)+'種類の手持ち素材を読み込みました。';
  }catch{status.textContent='このブラウザの保存データを読み込めませんでした。';}
 });
 const clear=btn('入力欄を空にする','subtle-button',()=>{
  stockReverse.stock.clear();for(const row of fields.values())row.dirty=false;refresh();
  status.textContent='入力をクリアしました。保存済みの数は変更していません。';
 });
 function refresh(){
  const names=[...new Set([...initializedNames(),...stockReverse.stock.keys()])].sort((a,b)=>a.localeCompare(b,'ja'));
  if(names.length!==fields.size||names.some(name=>!fields.has(name))){
   grid.replaceChildren();fields=new Map();
   for(const name of names){
    const label=el('div','inventory-field inventory-editor-field'),input=el('input'),entry=el('div','inventory-entry');
    const row={label,input,key:searchKey(name),dirty:false};
    Object.assign(input,{type:'text',inputMode:'numeric',autocomplete:'off',maxLength:256,placeholder:'0'});
    input.setAttribute('aria-label',name+'の登録数');input.setAttribute('aria-describedby','inventoryArithmeticHelp inventoryStatus');
    function changed(){
     row.dirty=true;input.removeAttribute('aria-invalid');
     status.textContent='変更はまだ保存していません。';
    }
    input.oninput=changed;
    input.onblur=()=>commit(name,row);
    input.onkeydown=e=>{
     if(e.isComposing||e.keyCode===229)return;
     if(e.key==='Escape'&&row.dirty){
      e.preventDefault();row.dirty=false;input.value=stockReverse.stock.get(name)??'';
      input.removeAttribute('aria-invalid');status.textContent='この欄の編集を取り消しました。';return;
     }
     if(e.key!=='Enter')return;
     e.preventDefault();
     if(!commit(name,row))return;
     const visible=[...fields.values()].filter(item=>!item.label.hidden);
     const next=visible[visible.findIndex(item=>item.input===input)+1]?.input;
     if(next){next.focus();next.select();}else save.focus();
    };
    entry.append(input);
    for(const [symbol,operator,action] of [['＋','+','足す'],['−','-','引く']]){
     const operatorButton=btn(symbol,'inventory-operator',()=>{
      const next=input.value.replace(/[+＋−－-]\s*$/,'').trimEnd()+operator;
      if(next.length>input.maxLength)return;
      input.value=next;input.focus();input.setSelectionRange(next.length,next.length);changed();
     });
     operatorButton.type='button';operatorButton.setAttribute('aria-label',name+'に'+action);
     operatorButton.addEventListener('mousedown',e=>e.preventDefault());
     entry.append(operatorButton);
    }
    const calculator=btn('電卓','inventory-operator inventory-open-keypad',()=>{
     keypad.open(name,input.value,stockReverse.stock.get(name),value=>{
      input.value=value;changed();commit(name,row);
     });
    });
    calculator.type='button';calculator.setAttribute('aria-label',name+'の電卓');
    entry.append(calculator);
    const caption=el('span','inventory-field-name',name);
    if(intermediateNames.has(name))caption.append(el('small','inventory-kind','中間素材'));
    label.append(caption,entry);grid.append(label);fields.set(name,row);
   }
  }
  for(const [name,row] of fields)if(!row.dirty){
   row.input.value=stockReverse.stock.get(name)??'';
   row.input.setAttribute('aria-invalid',String(stockAmount(row.input.value)===null));
  }
  applyFilter();
 }
 search.oninput=applyFilter;
 search.onkeydown=e=>{
  if(e.key!=='Enter'||e.isComposing||e.keyCode===229)return;
  e.preventDefault();
  const first=[...fields.values()].find(item=>!item.label.hidden)?.input;
  if(first){first.focus();first.select();}
 };
 controls.append(search,entered,intermediateFilter);actions.append(save,restore,clear);
 const help=el('p','muted','「電卓」で計算するか、数量欄に 120+80−30 と直接入力できます。空欄は0です。');help.id='inventoryArithmeticHelp';
 root.append(el('p','muted','素材の数を入力し、下の「手持ち素材を保存」を押してください。保存先はこのブラウザだけです。'),help,controls,tally,grid,actions,status,keypad.dialog);
 refreshInventoryEditor=refresh;
 inventoryEditBlocker=()=>keypad.dialog.open||[...fields.values()].some(row=>row.dirty)||(hiddenWorkspaceIs('inventory')&&root.contains(document.activeElement)&&document.activeElement===search);
 if(hiddenWorkspaceIs('inventory'))refresh();
}
function stockPickerTerms(value){return searchKey(value).trim().split(/\s+/).filter(Boolean);}
function stockPickerMatches(key,terms){return terms.every(term=>key.includes(term));}
function stockBatchLimit(stock,one,planAt){
 const have=new Map();
 for(const name of one.raw.keys()){
  const amount=stockAmount(stock.get(name));if(amount===null)return null;
  have.set(name,amount);
 }
 if(!have.size)return {count:0n,have};
 const enough=plan=>[...plan.raw].every(([name,n])=>(have.get(name)??0n)>=n);
 if(!enough(one))return {count:0n,have};
 let lo=1n,hi=2n;
 while(enough(planAt(hi))){lo=hi;hi*=2n;}
 while(hi-lo>1n){const mid=(lo+hi)/2n;if(enough(planAt(mid)))lo=mid;else hi=mid;}
 return {count:lo,have};
}
function renderStockReverse(root,categories){
 refreshStockLabor=refreshStockInputs=null;
 if(activeMode!=='hidden'||!extraUnlocked)return;
 const card=el('article','panel stock-reverse'),form=el('div','stock-pro-form'),overview=el('div','stock-pro-overview');
 const picker=el('div','stock-part-picker'),partRows=el('div','stock-part-rows');
 const list=el('div','stock-reverse-fields'),result=el('p','stock-reverse-result'),next=el('p','stock-pro-next'),shortages=el('ul','stock-pro-shortages');
 const labor=el('div','stock-pro-labor'),potions=el('p','stock-pro-potions');
 const laborValues=new Map();
 for(const [key,label] of [['total',laborLabel],...Object.entries(laborBreakdownLabels)]){
  const secondary=key==='total'?'':'labor-breakdown';
  const value=el('strong',secondary);
  laborValues.set(key,value);labor.append(el('span',secondary,label),value);
 }
 const status=el('p','muted stock-pro-status'),fallback=el('textarea','stock-pro-copy');
 const stepsTitle=el('p','stock-pro-steps-title','作る中間素材'),steps=el('ul','stock-pro-shortages stock-pro-intermediates'),warning=el('p','muted stock-pro-warning');
 card.id='stockReverse';result.setAttribute('role','status');status.setAttribute('role','status');
 Object.assign(fallback,{readOnly:true,rows:4,hidden:true});fallback.setAttribute('aria-label','コピー用のクラフト内訳');
 const entries=new Map(),groups=[],occurrences=new Map(),groupByKey=new Map();
 for(const [ci,c] of categories.entries()){
  const group={name:c.name,options:[],tone:'category-color-'+(ci%6)};
  for(const recipe of c.recipes){
   const identity=JSON.stringify([c.name,recipe.name]),occurrence=occurrences.get(identity)||0;
   occurrences.set(identity,occurrence+1);
   const key=JSON.stringify([identity,occurrence]);
   entries.set(key,recipe);groupByKey.set(key,group);group.options.push([key,recipe.name]);
  }
  if(group.options.length)groups.push(group);
 }
 const empty=()=>({key:'',goal:''});
 stockReverse.parts=stockReverse.parts.filter(p=>!p.key||entries.has(p.key));
 if(!stockReverse.parts.length)stockReverse.parts.push(empty());
 let fields=new Map(),rows=[],latest=null,copyLines=[];
 const addPart=btn('＋ パーツを追加','subtle-button',()=>{
  const existing=rows.find(row=>!row.pick.key);
  if(existing){existing.summary.focus();existing.menu.open=true;return;}
  stockReverse.parts.push(empty());renderPicks();
  const row=rows.at(-1);row.summary.focus();row.menu.open=true;
 });
 const copyButton=btn('クラフト内訳をコピー','',async()=>{
  if(!copyLines.length)return;
  const value=copyLines.join('\n');
  try{await navigator.clipboard.writeText(value);status.textContent='クラフト内訳をコピーしました。';}
  catch{fallback.hidden=false;fallback.value=value;fallback.focus();fallback.select();status.textContent='選択したテキストをコピーしてください。';}
 });
 const apply=btn('最大数をクラフトに反映','primary',()=>{
  if(!latest?.apply.length)return;
  for(const {entry,q} of latest.apply)entry.update(Number(q));
  setHiddenWorkspaceView('craft');$('hiddenCraftView').focus({preventScroll:true});
 });
 const openInventory=btn('手持ち素材をまとめて登録','subtle-button',()=>{
  setHiddenWorkspaceView('inventory');$('inventorySearch')?.focus();
 });
 const reset=btn('在庫をクリア','subtle-button',()=>{
  stockReverse.stock.clear();refreshStockInputs();
  status.textContent='手持ち数の入力をクリアしました。保存済みの数は変更していません。';
 });
 const actions=el('div','stock-pro-actions');actions.append(apply,copyButton,reset);
 function displayRows(parent,items){
  for(const [name,count] of items){const li=el('li');li.append(el('span','',name),el('strong','','× '+fmt(count)));parent.append(li);}
 }
 function refreshOutcome(){
  const selected=rows.filter(row=>entries.has(row.pick.key)),multi=selected.length>1;
  latest=null;copyLines=[];labor.hidden=potions.hidden=true;status.textContent='';fallback.hidden=true;
  shortages.replaceChildren();steps.replaceChildren();stepsTitle.hidden=steps.hidden=true;warning.textContent='';next.textContent='';
  apply.disabled=copyButton.disabled=true;apply.textContent=multi?'最大セット数をクラフトに反映':'最大数をクラフトに反映';
  reset.disabled=!stockReverse.stock.size&&!fields.size;
  let invalid=false;
  const picks=selected.map(row=>{
   const raw=row.pick.goal.trim(),q=raw?stockAmount(raw):1n,valid=q!==null&&q>0n&&q<=BigInt(MAX);
   row.goal.setAttribute('aria-invalid',String(!valid));invalid||=!valid;
   return {recipe:entries.get(row.pick.key),q:multi&&valid?q:1n,target:raw&&valid?q:null};
  });
  for(const row of rows){
   const isSelected=entries.has(row.pick.key);
   row.goalLabel.textContent=multi?'1セットの個数':'作りたい個数（任意）';
   row.goal.placeholder=multi?'未入力なら1個':'未入力なら次の1個';
   row.goal.disabled=!isSelected;row.resetGoal.disabled=!isSelected||!row.goal.value;
   if(!isSelected)row.goal.removeAttribute('aria-invalid');
  }
  if(!picks.length){result.textContent=entries.size?'パーツを選ぶと素材の入力欄が出ます。':'逆算できるレシピがありません。';return;}
  const p=stockBatchPlan(picks,data);
  warning.textContent=expansionWarning(p.warnings);
  for(const [name,{input,amount}] of fields){
   amount.textContent=(multi?'1セットに ':'1個に ')+fmt(p.raw.get(name))+' 必要';
   input.setAttribute('aria-invalid',String(stockAmount(stockReverse.stock.get(name))===null));
  }
  if(multi&&invalid){
   result.textContent='各パーツの個数は1〜'+fmt(MAX)+'個の整数で入力してください。';
   for(const {amount} of fields.values())amount.textContent='';
   return;
  }
  const planAt=n=>n===1n?p:stockBatchPlan(picks,data,n);
  const summary=stockBatchLimit(stockReverse.stock,p,planAt);
  if(!summary){result.textContent='在庫は0以上の整数で入力してください。';return;}
  const units=multi?' セット':' 個';
  result.textContent='素材だけなら最大 '+fmt(summary.count)+units+'作れます';
  const amounts=picks.map(({recipe,q})=>({entry:inputs.find(item=>item.recipe===recipe),q:q*summary.count}));
  if(summary.count>0n&&amounts.every(({entry,q})=>entry&&q<=BigInt(MAX))){
   latest={apply:amounts};apply.disabled=false;apply.textContent=fmt(summary.count)+units+'をクラフトに反映';
  }
  if(invalid){next.textContent='目標は1〜'+fmt(MAX)+'個の整数で入力してください。';return;}
  const requested=multi?1n:picks[0].target??(summary.count+1n);
  const targetPlan=planAt(requested);
  const missing=sorted(targetPlan.raw).map(([name,n])=>[name,n-(summary.have.get(name)??0n)]).filter(([,n])=>n>0n);
  const builds=sorted(targetPlan.intermediates);
  next.textContent=(multi?'入力した内訳（1セット）':fmt(requested)+' 個分')+'：'+(missing.length?'追加で集める原材料':'原材料はそろっています');
  displayRows(shortages,missing);for(const [name,n] of builds)steps.append(intermediateRow(name,n,data));stepsTitle.hidden=steps.hidden=!builds.length;
  for(const [key,value] of laborValues)value.textContent=formatLabor(key==='total'?targetPlan.labor:targetPlan.labor[key]);
  potions.textContent='労働力ポーション（500回復／本）：'+formatPotions(targetPlan.labor);
  labor.hidden=potions.hidden=false;copyButton.disabled=false;
  copyLines=[...picks.map(({recipe,q})=>recipe.name+' × '+fmt(q*requested)),next.textContent,...laborLines(targetPlan.labor),...(builds.length?['【作る中間素材】',...intermediateCopyLines(builds,data)]:[]),...(missing.length?['【追加で集める原材料】',...missing.map(([name,n])=>name+' × '+fmt(n))]:[]),...(warning.textContent?[warning.textContent]:[])];
 }
 function renderFields(){
  const names=new Map();
  for(const {pick} of rows){
   const recipe=entries.get(pick.key);if(!recipe)continue;
   for(const [name] of stockBatchPlan([{recipe,q:1n}],data).raw)names.set(name,0n);
  }
  list.replaceChildren();fields=new Map();
  for(const [name] of sorted(names)){
   const row=el('label','stock-reverse-field'),title=el('span','',name),input=el('input'),amount=el('small','muted');
   Object.assign(input,{type:'text',inputMode:'numeric',autocomplete:'off',maxLength:32,placeholder:'0',value:stockReverse.stock.get(name)??''});
   input.setAttribute('aria-label',name+'の手持ち数');title.append(amount);
   input.oninput=input.onchange=()=>{stockReverse.stock.set(name,stockFieldValue(input));refreshOutcome();};
   row.append(title,input);list.append(row);fields.set(name,{input,amount});
  }
  refreshOutcome();
 }
 function syncOptions(){
  const used=new Set(stockReverse.parts.map(p=>p.key).filter(Boolean));
  addPart.disabled=!entries.size||used.size>=entries.size;
  for(const {pick,choice,badge,options,clear} of rows){
   const group=groupByKey.get(pick.key);
   choice.textContent=entries.get(pick.key)?.name??'パーツを選択';
   badge.hidden=!group;badge.textContent=group?.name??'';
   badge.className='stock-part-badge '+(group?.tone??'');
   clear.hidden=!pick.key;
   for(const [key,option] of options){
    option.disabled=key!==pick.key&&used.has(key);
    option.setAttribute('aria-pressed',String(key===pick.key));
   }
  }
 }
 function renderPicks(){
  partRows.replaceChildren();rows=[];
  for(const [i,pick] of stockReverse.parts.entries()){
   const row=el('div','stock-part-row'),field=el('div','stock-reverse-select'),name=el('span','','パーツ '+(i+1));
   const menu=el('details','stock-part-menu'),summary=el('summary','stock-part-summary'),choice=el('span','stock-part-choice'),badge=el('span','stock-part-badge');
   name.id='stockPartLabel-'+i;choice.id='stockPartChoice-'+i;
   summary.setAttribute('aria-labelledby',name.id+' '+choice.id);summary.append(choice,badge);
   const options=new Map(),panel=el('div','stock-part-options');
   const toolbar=el('div','stock-part-toolbar'),searchRow=el('div','stock-part-search-row'),search=el('input','stock-part-search'),categories=el('div','stock-part-filters');
   const tally=el('p','stock-part-tally muted'),results=el('div','stock-part-results'),emptyText=el('p','muted stock-part-no-results');
   Object.assign(search,{type:'search',placeholder:'パーツ名で検索',autocomplete:'off',maxLength:120,disabled:!entries.size});
   search.setAttribute('aria-label','パーツ '+(i+1)+'の名前を検索');
   categories.setAttribute('role','group');categories.setAttribute('aria-label','カテゴリで絞り込む');
   tally.setAttribute('role','status');
   let categoryFilter=null;
   const filterButtons=[],groupViews=[];
   function addFilter(label,tone,size,key){
    const tab=btn(label,'stock-part-filter '+tone,()=>{
     categoryFilter=key;applyFilter();
    });
    tab.append(el('span','stock-part-count',fmt(size)));
    filterButtons.push([tab,key]);categories.append(tab);
   }
   addFilter('すべて','',entries.size,null);
   const resetSearch=btn('クリア','subtle-button stock-part-search-clear',()=>{search.value='';applyFilter();search.focus();});
   search.oninput=applyFilter;search.onsearch=applyFilter;
   searchRow.append(search,resetSearch);
   function choose(key){pick.key=key;menu.open=false;summary.focus();syncOptions();renderFields();}
   const clear=btn('選択を解除','subtle-button stock-part-clear',()=>choose(''));
   for(const [ci,{name,options:choices,tone}] of groups.entries()){
    addFilter(name,tone,choices.length,ci);
    const group=el('div','stock-part-group '+tone),heading=el('div','stock-part-heading',name),count=el('span','stock-part-count');
    heading.id='stockPartGroup-'+i+'-'+ci;heading.append(count);
    group.setAttribute('role','group');group.setAttribute('aria-labelledby',heading.id);group.append(heading);
    const items=el('div','stock-part-items'),candidates=[];
    for(const [key,title] of choices){
     const option=btn(title,'stock-part-option',()=>choose(key));
     options.set(key,option);items.append(option);candidates.push([option,searchKey(title)]);
    }
    group.append(items);results.append(group);groupViews.push({group,count,candidates});
   }
   results.append(emptyText);
   function applyFilter(){
    const terms=stockPickerTerms(search.value);
    let visible=0;
    for(const [tab,key] of filterButtons)tab.setAttribute('aria-pressed',String(key===categoryFilter));
    for(const [ci,{group,count,candidates}] of groupViews.entries()){
     const active=categoryFilter===null||categoryFilter===ci;
     let matches=0;
     for(const [option,key] of candidates){
      option.hidden=!active||!stockPickerMatches(key,terms);
      if(!option.hidden)matches++;
     }
     group.hidden=!matches;count.textContent=fmt(matches);visible+=matches;
    }
    tally.textContent=fmt(visible)+' / '+fmt(entries.size)+' 件';
    emptyText.hidden=Boolean(visible);
    emptyText.textContent=entries.size?'該当するパーツがありません。検索語かカテゴリを変えてください。':'選べるパーツはありません。';
    resetSearch.disabled=!search.value;
    results.scrollTop=0;
   }
   toolbar.append(searchRow,categories,tally,clear);panel.append(toolbar,results);applyFilter();
   menu.append(summary,panel);field.append(name,menu);
   menu.addEventListener('toggle',()=>{
    if(menu.open)for(const other of rows)if(other.menu!==menu)other.menu.open=false;
   });
   menu.addEventListener('keydown',event=>{
    if(event.key==='Escape'&&menu.open){event.preventDefault();menu.open=false;summary.focus();}
   });
   menu.addEventListener('focusout',event=>{
    if(event.relatedTarget&&!menu.contains(event.relatedTarget))menu.open=false;
   });
   const goalField=el('div','stock-reverse-select'),goalLabel=el('label'),goalRow=el('div','stock-pro-goal-row'),goal=el('input');
   goal.id='stockReverseGoal'+(i?'-'+i:'');goalLabel.htmlFor=goal.id;
   Object.assign(goal,{type:'text',inputMode:'numeric',autocomplete:'off',maxLength:12,value:pick.goal});
   goal.oninput=goal.onchange=()=>{pick.goal=stockFieldValue(goal);refreshOutcome();};
   const resetGoal=btn('個数をリセット','subtle-button',()=>{goal.value='';goal.oninput();goal.focus({preventScroll:true});});
   const remove=btn('削除','subtle-button stock-remove-part',()=>{
    stockReverse.parts.splice(i,1);if(!stockReverse.parts.length)stockReverse.parts.push(empty());
    renderPicks();rows[Math.min(i,rows.length-1)].summary.focus({preventScroll:true});
   });
   remove.setAttribute('aria-label','パーツ '+(i+1)+'を削除');remove.hidden=stockReverse.parts.length===1;
   goalRow.append(goal,resetGoal);goalField.append(goalLabel,goalRow);
   row.append(field,goalField,remove);partRows.append(row);
   rows.push({pick,menu,summary,choice,badge,options,clear,goal,goalLabel,resetGoal});
  }
  syncOptions();renderFields();
 }
 picker.append(partRows,addPart,openInventory);form.append(picker,list);overview.append(result,next,labor,potions,shortages,stepsTitle,steps,warning);
 card.append(el('h3','','手持ち素材から逆算'),el('p','muted','パーツを選び、原材料の手持ち数を入れると、最大でいくつ作れるか分かります。複数パーツは1セットとして数えます。中間素材は作る前提で、手持ち分は差し引きません。'),form,overview,actions,status,fallback);
 root.append(card);refreshStockLabor=refreshOutcome;
 refreshStockInputs=()=>{
  for(const [name,{input}] of fields)input.value=stockReverse.stock.get(name)??'';
  refreshOutcome();
 };
 renderPicks();
}
// カテゴリ選択は表示のみ。全パーツの入力・素材合計はそのまま保持する。
const categoryKey=(c,i)=>JSON.stringify([c.name,i]);
function activeCategory(categories,chosen){
 return categories.some((c,i)=>categoryKey(c,i)===chosen)?chosen:null;
}
function categoryShown(key,filter){return filter===null||key===filter;}
function applyCategoryFilter(chosen,scroll=true){
 const categories=visibleCategories(data),filter=activeCategory(categories,chosen);
 categoryFilters[activeMode]=filter;
 const root=$('recipes');
 for(const button of $('categoryNav').querySelectorAll('button'))button.setAttribute('aria-pressed',String(button.dataset.categoryKey===(filter??'')));
 updateViewerFilters(scroll);
}
function renderCategoryNav(categories){
 const nav=$('categoryNav');nav.replaceChildren();
 const heading=el('span','category-nav-label','カテゴリ');nav.append(heading);
 const all=btn('すべて','category-tab',()=>applyCategoryFilter(null));
 all.dataset.categoryKey='';all.append(el('span','category-tab-count',String(categories.reduce((sum,c)=>sum+c.recipes.length,0))));
 nav.append(all);
 for(const [i,c] of categories.entries()){
  const key=categoryKey(c,i),button=btn(c.name,'category-tab category-color-'+(i%6),()=>applyCategoryFilter(key));
  button.dataset.categoryKey=key;button.append(el('span','category-tab-count',String(c.recipes.length)));nav.append(button);
 }
 nav.hidden=categories.length===0;
 applyCategoryFilter(categoryFilters[activeMode],false);
}
function craftQuantityControls(recipe,category,card,section,initial,draft){
 const input=el('input'),control=el('div','quantity'),wrap=el('div','quantity-wrap');
 Object.assign(input,{type:'text',inputMode:'numeric',maxLength:24,autocomplete:'off',value:String(initial)});
 input.setAttribute('aria-label',recipe.name+'の作成個数');
 const error=el('small','craft-quantity-error','0〜'+fmt(MAX)+'の整数を入力してください。');
 error.id='craft-quantity-error-'+inputs.length;
 error.hidden=true;input.setAttribute('aria-describedby',error.id);
 const entry={recipe,category,categoryKey:section.dataset.categoryKey,q:initial,input,card,section,invalid:false};
 const minus=btn('−','',()=>update(entry.q-1)),plus=btn('+','primary',()=>update(entry.q+1));
 minus.setAttribute('aria-label',recipe.name+'を1個減らす');plus.setAttribute('aria-label',recipe.name+'を1個増やす');
 function paint(){
  input.setAttribute('aria-invalid',String(entry.invalid));
  error.hidden=!entry.invalid;
  card.classList.toggle('selected',entry.q>0);
  minus.disabled=entry.q===0;plus.disabled=entry.q===MAX;
 }
 function update(value,sync=true){
  const n=craftQuantity(value);
  entry.invalid=n===null;
  if(n!==null){entry.q=n;if(sync)input.value=String(n);}
  paint();recalc();
 }
 entry.update=update;
 input.oninput=e=>{if(!e.isComposing)update(input.value,false);};
 input.oncompositionend=()=>update(input.value,false);
 input.onblur=()=>update(input.value);
 input.onkeydown=e=>{
  if(e.isComposing||e.keyCode===229)return;
  if(e.key==='Escape'&&entry.invalid){e.preventDefault();update(entry.q);}
  if(e.key==='Enter'){e.preventDefault();update(input.value);}
 };
 if(draft!==undefined){input.value=draft;entry.invalid=true;}
 paint();inputs.push(entry);
 control.append(minus,input,plus);wrap.append(el('span','quantity-label','作成個数'),control,error);
 return wrap;
}
function viewer(saved=new Map(),drafts=new Map()){const root=$('recipes');root.replaceChildren();inputs=[];const categories=visibleCategories(data);$('partSearch').value=viewerFilters[activeMode].query;const noMatch=el('p','empty viewer-empty','該当するパーツがありません。検索・カテゴリを変更してください。');noMatch.id='viewerEmpty';noMatch.hidden=true;root.append(noMatch);if(!categories.length)root.append(el('p','empty',activeMode==='hidden'?'専用レシピはまだ登録されていません。':'公開レシピはありません。'));for(const [ci,c] of categories.entries()){const section=el('section','category category-color-'+(ci%6)), grid=el('div','cards');section.dataset.categoryKey=categoryKey(c,ci);const heading=el('h3','category-heading');heading.append(el('span','category-title',c.name),el('span','category-part-count',fmt(c.recipes.length)+' パーツ'));section.append(heading,grid);if(!c.recipes.length)grid.append(el('p','empty','パーツが登録されていません。'));for(const recipe of c.recipes){const card=el('article','card'+(recipe.highlight===true?' featured-part':''));const partTitle=el('h4','part-title');partTitle.append(el('span','part-title-name',recipe.name));card.append(partTitle);if(recipe.description)card.append(el('p','muted',recipe.description));const tags=el('div','tags');for(const m of recipe.materials){const tag=el('span','tag');tag.append(el('span','tag-name',m.name),el('strong','tag-amount','× '+fmt(m.amount)));tags.append(tag);}const key=entryKey(c.name,recipe);card.append(tags,craftQuantityControls(recipe,c.name,card,section,saved.get(key)||0,drafts.get(key)));grid.append(card);}root.append(section);}const toolGrid=$('hiddenToolGrid');toolGrid.replaceChildren();renderInventoryEditor(categories);renderStockReverse(toolGrid,categories);renderCategoryNav(categories);recalc();}
// 合言葉は公開サイトの演出用であり、認証やアクセス制御ではない。
// 一度解除したブラウザでは状態だけを保存する。秘密情報には使用しない。
function extraCodeMatches(value,source=data){return normalizedExtraCode(value)===configuredExtraCode(source);}
function hiddenWorkspaceIs(view){return activeMode==='hidden'&&extraUnlocked&&hiddenWorkspaceView===view;}
function nonCraftWorkspace(){return hiddenWorkspaceIs('tools')||hiddenWorkspaceIs('inventory')||hiddenWorkspaceIs('team');}
function setupBlackCompactHeader(){
 const recipeRefresh=$('publicRecipeRefresh');
 document.querySelector('.hidden-hero-identity').append(recipeRefresh);
 $('publicTabs').querySelector('.public-heading-left').classList.add('visually-hidden');
 const workbar=el('div','black-workbar'),labor=el('details','black-labor-disclosure');
 labor.id='blackLaborDisclosure';
 const summary=el('summary','','労働力');
 summary.append(el('span','black-labor-current',''));
 labor.append(summary,$('laborAvailability'));
 workbar.append($('compactViewerNav'),labor);
 $('hiddenWorkspaceNav').after(workbar);
 labor.addEventListener('toggle',scheduleMaterialFit);
}
function syncHiddenWorkspace(){
 const hidden=activeMode==='hidden'&&extraUnlocked,tools=hiddenWorkspaceIs('tools'),inventory=hiddenWorkspaceIs('inventory'),team=hiddenWorkspaceIs('team'),other=tools||inventory||team,view=$('viewer');
 $('hiddenWorkspaceNav').hidden=!hidden;$('laborAvailability').hidden=!hidden||inventory||team;
 if(BLACK_ONLY)$('blackLaborDisclosure').hidden=$('laborAvailability').hidden;
 $('hiddenToolsPanel').hidden=!tools;$('hiddenInventoryPanel').hidden=!inventory;$('hiddenTeamPanel').hidden=!team;
 $('hiddenCraftView').setAttribute('aria-pressed',String(!other));
 $('hiddenToolsView').setAttribute('aria-pressed',String(tools));
 $('hiddenInventoryView').setAttribute('aria-pressed',String(inventory));
 $('hiddenTeamView').setAttribute('aria-pressed',String(team));
 view.querySelector('.craft-heading').hidden=other;
 view.querySelector('.layout').hidden=other;
 $('compactViewerNav').hidden=other;
 $('mobileSummaryBar').hidden=other||!inputs.some(entry=>entry.q>0);
}
function setHiddenWorkspaceView(view){
 if(activeMode!=='hidden'||!extraUnlocked)return;
 hiddenWorkspaceView=view;
 if(view==='tools')refreshStockInputs?.();
 if(view==='inventory')refreshInventoryEditor?.();
 if(view==='team')teamWorkspace.open();
 setCompactViewerPane('parts');
 syncHiddenWorkspace();
 scheduleMaterialFit();
}
function modeButtons(){
 $('extraLocked').hidden=extraUnlocked;$('extraUnlocked').hidden=!extraUnlocked;
 $('normalMode').setAttribute('aria-pressed',String(activeMode==='normal'));
 $('hiddenMode').setAttribute('aria-pressed',String(activeMode==='hidden'));
 $('craft-heading').textContent=activeMode==='hidden'?'黒市民専用クラフト一覧':'クラフト一覧';
 $('viewer').classList.toggle('hidden-mode',activeMode==='hidden');
 syncHiddenWorkspace();
}
function restoreModeQuantities(mode){
 const saved=new Map(modeQuantities[mode]),counts=new Map();
 for(const c of visibleCategories(data,mode))for(const r of c.recipes){const k=entryKey(c.name,r);counts.set(k,(counts.get(k)||0)+1);}
 for(const k of saved.keys())if(counts.get(k)!==1)saved.delete(k);
 return saved;
}
function switchMode(mode){
 if((BLACK_ONLY&&mode!=='hidden')||(mode==='hidden'&&!extraUnlocked))return;
 if(mode===activeMode){modeButtons();return;}
 modeQuantities[activeMode]=preservedQuantities();modeCraftDrafts[activeMode]=preservedCraftDrafts();
 activeMode=mode;setCompactViewerPane('parts');modeButtons();const quantities=restoreModeQuantities(mode);viewer(quantities,new Map([...modeCraftDrafts[mode]].filter(([key])=>quantities.has(key))));$('recipes').scrollTop=0;
}
function lockExtra(){
 teamWorkspace.reset();
 stockReverse.stock.clear();stockReverse.loaded=false;stockReverse.parts=[];hiddenWorkspaceView='craft';$('laborAvailable').value='';$('laborAvailable').removeAttribute('aria-invalid');
 switchMode('normal');
 extraUnlocked=false;modeQuantities.hidden.clear();modeCraftDrafts.hidden.clear();categoryFilters.hidden=null;viewerFilters.hidden={query:'',selected:false};
 try{localStorage.removeItem(PREFIX+'extraUnlocked');}catch{}
 $('extraCode').value='';$('extraEntry').hidden=true;$('showExtra').setAttribute('aria-expanded','false');$('extraMessage').textContent='';modeButtons();
}
function initExtra(){
 extraUnlocked=isUnlockStored(storageGet('extraUnlocked'),configuredExtraCode(data));
 if(extraUnlocked){try{localStorage.setItem(PREFIX+'extraUnlocked',unlockMarker(configuredExtraCode(data)));}catch{}}
 $('showExtra').onclick=()=>{const entry=$('extraEntry');entry.hidden=!entry.hidden;$('showExtra').setAttribute('aria-expanded',String(!entry.hidden));if(!entry.hidden)$('extraCode').focus();};
 const unlock=()=>{
  if(!extraCodeMatches($('extraCode').value)){$('extraMessage').textContent='合言葉が違います。';return;}
  extraUnlocked=true;try{localStorage.setItem(PREFIX+'extraUnlocked',unlockMarker(configuredExtraCode(data)));}catch{}
  $('extraCode').value='';$('extraMessage').textContent='';$('extraEntry').hidden=true;
  $('showExtra').setAttribute('aria-expanded','false');
  switchMode('hidden');
 };
 $('unlockExtra').onclick=unlock;
 $('extraCode').addEventListener('keydown',e=>{if(e.key==='Enter'&&!e.isComposing&&e.keyCode!==229){e.preventDefault();unlock();}});
 $('normalMode').onclick=()=>switchMode('normal');
 $('hiddenMode').onclick=()=>switchMode('hidden');
 $('lockExtra').onclick=lockExtra;
 modeButtons();
}
function craftCopyText(entries,doc,hidden){
 const r=compute(entries,hidden?null:doc?.materialWeights,hidden?doc:null);
 const lines=[hidden?'【黒市民専用・必要な原材料の合計】':'【必要素材の合計】',...sorted(r.map).map(([n,a])=>n+' × '+fmt(a))];
 if(r.intermediates.size)lines.push('【作る中間素材】',...intermediateCopyLines(sorted(r.intermediates),doc));
 if(r.warnings.size)lines.push(expansionWarning(r.warnings));
 if(hidden)lines.push(...laborLines(selectedLabor(entries,doc)));
 else lines.push('必要空き重量：'+(r.missing.length?(r.grams>0n?formatKg(r.grams)+' ＋ ':'')+'未設定（'+r.missing.join('、')+'）':formatKg(r.grams)));
 return lines.join('\n');
}
async function copy(){if(inputs.some(entry=>entry.invalid)||!totals.size)return;const text=craftCopyText(inputs,data,activeMode==='hidden');try{await navigator.clipboard.writeText(text);$('copyStatus').textContent='コピーしました。';scheduleMaterialFit();}catch{prompt('以下をコピーしてください。',text);}}
// 管理画面：編集内容は公開前でも端末内に保存する。トークンは下書きに含めない。
const siteTarget=()=>location.hostname.endsWith('.github.io')?(location.hostname.slice(0,-10)+'/'+(location.pathname.split('/').filter(Boolean)[0]||location.hostname)).toLowerCase():'';
const currentTarget=()=>($('owner').value.trim()+'/'+$('repo').value.trim()).toLowerCase();
const draftKey=t=>'draft:'+t;
const dirty=()=>{if(!data)return false;try{return snapshot(validate(data))!==baseline;}catch{return true;}};
function draftState(){
 const e=$('draftState'); if(!e)return;
 e.className='muted '+(dirty()?'dirty':'clean');
 e.textContent=!data?'未取得':dirty()?'未公開の変更あり':'保存済みデータ';
}
function rememberDraft(){
 draftState();
 if(!data||!editTarget||!baseline)return;
 try{
  if(dirty())localStorage.setItem(PREFIX+draftKey(editTarget),JSON.stringify({target:editTarget,base:baseline,data,at:Date.now()}));
  else localStorage.removeItem(PREFIX+draftKey(editTarget));
 }catch{ $('draftState').textContent='下書きを保存できません。JSONを書き出してください。';$('draftState').className='muted dirty'; }
}
function closeConfirmation(){pendingPublish=null;$('saveConfirm').hidden=true;closeAction();}
function edited(){
 closeConfirmation();rememberDraft();pageCheckId++;
 $('publishInfo').className='muted pending';
 $('publishInfo').textContent=dirty()?'現在の編集はまだ公開されていません。公開（保存）を押してください。':'';
 if(dirty())status('未公開の変更があります。下書きはこのブラウザに保存されます。');
 else status('変更内容は保存済みデータと同じです。');
}
function readDraft(t){
 try{const d=JSON.parse(storageGet(draftKey(t))||'null');return d&&d.target===t&&typeof d.base==='string'&&Array.isArray(d.data?.categories)?d:null;}catch{return null;}
}
function field(label,value,fn,type='text'){
 const wrap=el('label','',label),input=el('input');input.type=type;input.value=value??'';
 if(type==='number'){input.min='1';input.max=String(MAX);input.step='1';input.inputMode='numeric';}
 input.oninput=()=>{fn(input.value);edited();};
 wrap.append(input);return wrap;
}
function change(fn,selector){if(busy)return;const previous=materialNames(data);fn();retainMaterialNames(data,previous);edited();editor();if(selector){const item=document.querySelector(selector);if(item){item.scrollIntoView({block:'nearest'});item.querySelector('input,select')?.focus({preventScroll:true});}}}
// ブラウザ標準confirmは埋め込みブラウザで抑止されることがあるため使わない。
function closeAction(){pendingAction=null;$('actionConfirm').hidden=true;}
function askAction(title,detail,fn,label='削除する'){
 if(busy)return;
 closeConfirmation();
 pendingAction=fn;confirmationInvoker=document.activeElement;
 $('actionTitle').textContent=title;$('actionDetail').textContent=detail;
 $('confirmAction').textContent=label;$('actionConfirm').hidden=false;
 $('actionConfirm').scrollIntoView({block:'nearest'});$('cancelAction').focus({preventScroll:true});
}
function runAction(){
 if(busy||!pendingAction)return;
 const action=pendingAction;closeAction();
 try{void action();}catch(e){status('操作に失敗しました：'+e.message,'error');}
}
function del(text,fn,detail=()=>'',kind=text){
 return btn(text,'danger',()=>askAction(kind+'しますか？',detail(),()=>{
  change(fn);status(kind+'しました。公開（保存）を押すと全員に反映されます。','success');
 }));
}
function add(text,fn,selector){return btn(text,'',()=>change(fn,selector));}
function newRecipe(){return {name:'新しいパーツ',description:'',materials:[{name:'',amount:1}]};}
// パーツの並べ替え：カテゴリ内だけで移動し、レシピ内容は変更しない。
// slotは移動前の配列における挿入位置（0〜length）。
function movePart(recipes,from,slot){
 if(!Array.isArray(recipes)||!Number.isInteger(from)||!Number.isInteger(slot)||from<0||from>=recipes.length||slot<0||slot>recipes.length)return -1;
 const to=slot>from?slot-1:slot;
 if(to===from)return -1;
 const [part]=recipes.splice(from,1);recipes.splice(to,0,part);return to;
}
let partDrag=null;
function clearPartDrag(){
 partDrag=null;
 document.querySelectorAll('#editor .dragging,#editor .drop-before,#editor .drop-after').forEach(node=>node.classList.remove('dragging','drop-before','drop-after'));
}
function reorderPart(ci,from,slot,focusControl='handle'){
 const category=allCategories(data)[ci];if(busy||!category)return;
 const to=movePart(category.recipes,from,slot);
 clearPartDrag();
 if(to<0)return;
 edited();editor();
 const card=$('recipe-'+ci+'-'+to);
 if(card){
  card.scrollIntoView({block:'nearest'});
  const control=card.querySelector('[data-order-control="'+focusControl+'"]');
  (control&&!control.disabled?control:card.querySelector('[data-order-control="handle"]'))?.focus({preventScroll:true});
 }
 status('パーツの順番を変更しました。「公開（保存）」で全員に反映できます。');
}
function partOrderControls(card,ci,ri,r,c){
 const row=el('div','part-order');
 const handle=btn('⠿ ドラッグで移動','drag-handle',()=>{});
 handle.draggable=true;handle.dataset.orderControl='handle';
 handle.setAttribute('aria-label',r.name+'をドラッグして並べ替え。キーボードは上下移動ボタンを使用');
 handle.title='ここをつかんで上下にドラッグ';
 handle.addEventListener('dragstart',e=>{
  if(busy){e.preventDefault();return;}
  clearPartDrag();partDrag={ci,ri};
  e.dataTransfer.effectAllowed='move';
  e.dataTransfer.setData('text/plain','sdc-part:'+ci+':'+ri);
  if(e.dataTransfer.setDragImage)e.dataTransfer.setDragImage(card,Math.min(60,card.offsetWidth),20);
  card.classList.add('dragging');
 });
 handle.addEventListener('dragend',clearPartDrag);
 const label=el('span','part-order-number',(ri+1)+' / '+c.recipes.length);
 const up=btn('↑','order-button',()=>reorderPart(ci,ri,ri-1,'up'));
 const down=btn('↓','order-button',()=>reorderPart(ci,ri,ri+2,'down'));
 up.dataset.orderControl='up';down.dataset.orderControl='down';
 up.setAttribute('aria-label',r.name+'を上に移動');down.setAttribute('aria-label',r.name+'を下に移動');
 up.title='上へ移動';down.title='下へ移動';
 up.disabled=ri===0;down.disabled=ri===c.recipes.length-1;
 row.append(handle,label,up,down);
 const allowed=()=>!busy&&partDrag&&partDrag.ci===ci&&partDrag.ri!==ri;
 const slotAt=e=>{const box=card.getBoundingClientRect();return e.clientY<box.top+box.height/2?ri:ri+1;};
 card.addEventListener('dragover',e=>{
  if(!allowed())return;
  e.preventDefault();e.dataTransfer.dropEffect='move';
  document.querySelectorAll('#editor .drop-before,#editor .drop-after').forEach(node=>node.classList.remove('drop-before','drop-after'));
  card.classList.add(slotAt(e)===ri?'drop-before':'drop-after');
 });
 card.addEventListener('dragleave',e=>{if(!card.contains(e.relatedTarget)){card.classList.remove('drop-before','drop-after');}});
 card.addEventListener('drop',e=>{
  if(!allowed())return;
  e.preventDefault();e.stopPropagation();
  const from=partDrag.ri,slot=slotAt(e);reorderPart(ci,from,slot);
 });
 return row;
}
// 管理画面はグラム入力、JSONは旧版互換のkg、計算内部は整数グラム。
function weightInputValue(value){
 if(value===undefined||value===null||value==='')return '';
 if(typeof value==='string'&&value.startsWith('invalid-g:'))return value.slice(10);
 try{return String(weightGrams(value)??'');}catch{return '';}
}
function weightInputToStored(raw){
 const value=String(raw).trim();
 if(value==='')return null;
 if(!/^\d+$/.test(value)||Number(value)>999999000)return 'invalid-g:'+raw;
 return Number(value)/1000;
}
// 管理画面だけで使う素材登録・プルダウン。
function registerMaterial(){
 if(busy||!data)return;
 const field=$('newMaterialName'),message=$('materialRegisterStatus'),name=field.value.trim();
 try{
  if(!addMaterialToCatalog(data,name)){message.textContent='「'+name+'」はすでに登録されています。';return;}
  edited();editor();field.value='';message.textContent='「'+name+'」を登録しました。パーツの素材名から選べます。公開（保存）で確定します。';field.focus();
 }catch(e){message.textContent=e.message;}
}
function matchMaterialNames(names,query,limit=8){
 const typed=String(query??'').trim(),key=searchKey(typed).replace(/\s+/g,'');
 if(!key)return [];
 return names.map(name=>{
  const k=searchKey(name).replace(/\s+/g,'');
  const rank=name===typed?0:k===key?1:k.startsWith(key)?2:k.includes(key)?3:4;
  return {name,rank};
 }).filter(x=>x.rank<4).sort((a,b)=>a.rank-b.rank||a.name.localeCompare(b.name,'ja')).slice(0,limit).map(x=>x.name);
}
function materialField(material){
 const wrap=el('div','material-name-editor'),label=el('label','material-input-label','素材名'),input=el('input','material-name-input');
 Object.assign(input,{type:'text',value:material.name??'',autocomplete:'off',placeholder:'素材名を入力・検索',spellcheck:false,disabled:busy});
 const bar=el('div','material-input-bar'),matches=el('div','material-match'),choices=el('div','material-match-choices');
 const status=el('p','muted material-direct-status');status.setAttribute('role','status');status.hidden=true;
 const hint=el('p','muted material-match-hint');hint.setAttribute('role','status');
 choices.setAttribute('role','group');choices.setAttribute('aria-label','登録済みの素材候補');
 let options=[],listAll=false;
 function setOpen(on){matches.hidden=!on;browse.setAttribute('aria-expanded',String(on));}
 function pending(){return input.value.trim()!==String(material.name??'').trim();}
 function finish(name,create=false){
  if(busy||!name)return;
  const previous=materialNames(data),isNew=create&&addMaterialToCatalog(data,name);
  material.name=name;retainMaterialNames(data,previous);
  input.value=name;delete input.dataset.materialPending;addNew.hidden=true;setOpen(false);
  status.hidden=false;status.textContent=isNew?'「'+name+'」を登録して選択しました。':'「'+name+'」を選択しました。';
  edited();renderWeights();input.focus();
 }
 function showCandidates(all=false){
  listAll=all;
  const typed=input.value.trim(),known=materialNames(data);
  const names=all||!typed?known:matchMaterialNames(known,typed);
  choices.replaceChildren();
  hint.textContent=names.length?(all||!typed?'登録済みの素材一覧':'登録済みの候補'):'一致する素材なし。新しい名前なら「新規登録」を押してください。';
  options=names.map(name=>btn(name,'material-match-option',()=>finish(name)));
  for(const [i,option] of options.entries()){
   option.onkeydown=e=>{
    const t=e.key==='ArrowDown'?options[i+1]:e.key==='ArrowUp'?(options[i-1]||input):null;
    if(t){e.preventDefault();t.focus();}
   };
   choices.append(option);
  }
  setOpen(true);
 }
 const browse=btn('▾','material-browse',()=>{
  if(busy)return;
  if(!matches.hidden&&listAll){setOpen(false);return;}
  showCandidates(true);
 });
 browse.setAttribute('aria-label','登録済み素材の一覧');browse.setAttribute('aria-expanded','false');browse.disabled=busy;
 const addNew=btn('新規登録','',()=>finish(input.value.trim(),true));addNew.hidden=true;addNew.disabled=busy;
 function onType(){
  const typed=input.value.trim(),dirtyName=pending(),known=materialNames(data);
  if(dirtyName)input.dataset.materialPending='true';else delete input.dataset.materialPending;
  addNew.hidden=!typed||known.includes(typed);status.hidden=!dirtyName;
  status.textContent=typed?'候補を選ぶか、新規登録してください。':'素材名を入力してください。';
  showCandidates();
 }
 input.oninput=onType;input.oncompositionend=onType;
 input.onkeydown=e=>{
  if(e.isComposing||e.keyCode===229)return;
  if(e.key==='ArrowDown'){
   if(matches.hidden)showCandidates();
   if(options.length){e.preventDefault();options[0].focus();}
  }
  if(e.key==='Enter'){
   e.preventDefault();
   const typed=input.value.trim();if(!typed)return;
   if(materialNames(data).includes(typed))finish(typed);
   else if(!matches.hidden&&options.length)options[0].focus();
  }
 };
 wrap.onkeydown=e=>{
  if(e.key!=='Escape'||e.isComposing)return;
  if(matches.hidden&&!pending())return;
  e.preventDefault();input.value=material.name??'';delete input.dataset.materialPending;
  addNew.hidden=status.hidden=true;setOpen(false);input.focus();
 };
 wrap.onfocusout=e=>{if(!wrap.contains(e.relatedTarget))setOpen(false);};
 matches.hidden=true;
 label.append(input);bar.append(label,browse,addNew);matches.append(hint,choices);wrap.append(bar,matches,status);
 return wrap;
}
function checkPendingMaterialNames(){
 const input=$('editor').querySelector('input[data-material-pending="true"]');
 if(input){input.focus();throw Error('手入力した素材名を、候補から選ぶか新規登録してください。');}
}
function renderWeights(){
 const root=$('weightEditor');root.replaceChildren();
 if(!data)return;
 const names=materialNames(data);
 if(!names.length){root.append(el('p','muted','新しい素材名を登録するとここに表示されます。'));return;}
 for(const name of names){
  const row=el('label','weight-editor-row');
  const title=el('span','weight-editor-name',name);
  const input=el('input');input.type='text';input.inputMode='numeric';input.pattern='[0-9]*';input.placeholder='未設定';input.disabled=busy;
  const weights=data.materialWeights;
  input.value=weights&&Object.hasOwn(weights,name)?weightInputValue(weights[name]):'';
  input.setAttribute('aria-label',name+'の1個あたり重量（g）');
  input.oninput=()=>{
   if(!data.materialWeights)data.materialWeights=Object.create(null);
   // JSONから復元した辞書も安全に更新する。
   const stored=weightInputToStored(input.value);
   const invalid=typeof stored==='string';input.setAttribute('aria-invalid',String(invalid));
   if(stored===null)delete data.materialWeights[name];else Object.defineProperty(data.materialWeights,name,{value:stored,writable:true,enumerable:true,configurable:true});
   if(!Object.keys(data.materialWeights).length)delete data.materialWeights;
   edited();
  };
  if(typeof weights?.[name]==='string'&&weights[name].startsWith('invalid-g:'))input.setAttribute('aria-invalid','true');
  row.append(title,input,el('span','muted','g'));root.append(row);
 }
}
// 任意のパーツを強調する。選択数・並び順・素材集計とは独立した設定。
function setPartHighlight(recipe,enabled){
 if(enabled)recipe.highlight=true;else delete recipe.highlight;
}
function highlightField(recipe,card){
 const label=el('label','highlight-setting'),input=el('input');input.type='checkbox';input.checked=recipe.highlight===true;input.disabled=busy;
 input.setAttribute('aria-label',recipe.name+'を使用画面で強調する');
 const caption=el('span','highlight-setting-label','★ 使用画面で強調する');
 input.onchange=()=>{
  if(busy)return;
  setPartHighlight(recipe,input.checked);
  card.classList.toggle('featured-editor',input.checked);
  edited();
 };
 label.append(input,caption);
 card.classList.toggle('featured-editor',input.checked);
 return label;
}
// 管理画面のタブとカテゴリ絞り込みは表示のみ。データ・下書きは全タブ共通。
let adminTab='normal';
const adminCategoryFilters={normal:null,hidden:null};
const adminTabs=['normal','hidden','materials','quote','settings'];
function adminGroupCategories(d,tab){return tab==='hidden'?(d?.hiddenCategories||[]):(d?.categories||[]);}
function validAdminCategory(categories,choice){return categories.includes(choice)?choice:null;}
function applyAdminCategoryFilter(choice,redraw=true){
 if(!['normal','hidden'].includes(adminTab))return;
 const categories=adminGroupCategories(data,adminTab);
 adminCategoryFilters[adminTab]=validAdminCategory(categories,choice);
 if(redraw)renderAdminNavigation();
}
function renderAdminNavigation(){
 const recipeTab=adminTab==='normal'||adminTab==='hidden';
 const group=adminGroupCategories(data,adminTab);
 const selected=validAdminCategory(group,adminCategoryFilters[adminTab]);
 if(recipeTab)adminCategoryFilters[adminTab]=selected;
 $('adminRecipePane').hidden=!recipeTab;$('adminMaterialPane').hidden=adminTab!=='materials';$('adminSettingsPane').hidden=adminTab!=='settings';$('adminQuotePane').hidden=adminTab!=='quote';$('adminQuoteCount').textContent=String(data?.quoteCatalog?.length||0);
 $('addCategory').hidden=adminTab!=='normal';$('addHiddenCategory').hidden=adminTab!=='hidden';
 $('adminHiddenNotice').hidden=adminTab!=='hidden';
 $('adminRecipeTitle').textContent=adminTab==='hidden'?'隠しレシピ':'通常レシピ';
 $('adminRecipeHint').textContent=adminTab==='hidden'?'専用レシピの編集・画像取り込みはこちら。':'カテゴリを選んでパーツを追加・編集できます。';
 $('adminNormalCount').textContent=String(adminGroupCategories(data,'normal').reduce((n,c)=>n+c.recipes.length,0));
 $('adminHiddenCount').textContent=String(adminGroupCategories(data,'hidden').reduce((n,c)=>n+c.recipes.length,0));
 $('adminMaterialCount').textContent=String(materialNames(data).length);
 for(const button of $('adminTabs').querySelectorAll('button')){
  button.setAttribute('aria-pressed',String(button.dataset.adminTab===adminTab));button.disabled=busy;
 }
 const nav=$('adminCategoryNav');nav.replaceChildren();
 if(recipeTab){
  const all=btn('すべて','admin-category-tab',()=>applyAdminCategoryFilter(null));
  all.setAttribute('aria-pressed',String(!selected));all.append(el('span','category-tab-count',String(group.reduce((n,c)=>n+c.recipes.length,0))));nav.append(all);
  for(const c of group){
   const i=allCategories(data).indexOf(c),button=btn(c.name||'未入力のカテゴリ','admin-category-tab category-color-'+(i%6),()=>applyAdminCategoryFilter(c));
   button.setAttribute('aria-pressed',String(selected===c));button.append(el('span','category-tab-count',String(c.recipes.length)));nav.append(button);
  }
 }
 for(const [i,c] of allCategories(data).entries()){
  const box=$('category-'+i);if(box)box.hidden=!recipeTab||!group.includes(c)||(selected!==null&&selected!==c);
 }
 const empty=$('adminRecipeEmpty');if(empty){empty.hidden=!recipeTab||group.length!==0;empty.textContent=data?'カテゴリを追加してレシピを登録してください。':'レシピを取得するとここに表示されます。';}
}
function switchAdminTab(tab){
 if(busy||!adminTabs.includes(tab)||tab===adminTab)return;
 closeConfirmation();adminTab=tab;renderAdminNavigation();
}
function addAdminCategory(tab){
 if(busy||!data)return;
 const c={name:tab==='hidden'?'新しい隠しカテゴリ':'新しいカテゴリ',recipes:[]};
 adminTab=tab;adminCategoryFilters[tab]=c;
 const i=tab==='hidden'?allCategories(data).length:data.categories.length;
 change(()=>{if(tab==='hidden')(data.hiddenCategories??=[]).push(c);else data.categories.push(c);},'#category-'+i);
}
function editor(){
 closeAction();const root=$('editor');clearPartDrag();root.replaceChildren();const empty=el('p','panel empty','');empty.id='adminRecipeEmpty';root.append(empty);
 for(const id of ['addCategory','addHiddenCategory','publish','export','registerMaterial','newMaterialName','adminExtraCode'])$(id).disabled=!data||busy;
 $('checkPages').disabled=!baseline||busy;draftState();$('adminExtraCode').value=data?configuredExtraCode(data):'';renderWeights();renderAdminQuote();if(!data){renderAdminNavigation();return;}
 for(const [ci,c] of allCategories(data).entries()){
  const hidden=ci>=data.categories.length;
  const box=el('section','category-editor'+(hidden?' hidden-category':''));box.id='category-'+ci;
  const categoryBanner=el('div','admin-category-banner category-color-'+(ci%6));categoryBanner.append(el('strong','',c.name),el('span','',fmt(c.recipes.length)+' パーツ ・ '+(hidden?'隠し計算機専用':'通常計算機')));box.append(categoryBanner);
  box.append(field('カテゴリ名',c.name,v=>{c.name=v;categoryBanner.querySelector('strong').textContent=v||'未入力のカテゴリ';renderAdminNavigation();}));
  const bar=el('div','toolbar');
  const addPart=()=>add('＋ パーツ追加',()=>c.recipes.push(newRecipe()),'#category-'+ci+' .recipe-editor:last-of-type');
  bar.append(addPart());if(hidden)bar.append(btn('画像からパーツ追加','',()=>openOCR(c,null)));bar.append(del('カテゴリ削除',()=>{const group=hidden?data.hiddenCategories:data.categories;group.splice(hidden?ci-data.categories.length:ci,1);if(hidden&&!group.length)delete data.hiddenCategories;},()=>c.name+'（カテゴリ内の全パーツも削除されます）'));box.append(bar);
  if(c.recipes.length>1)box.append(el('p','muted order-hint','⠿ をドラッグして同じカテゴリ内のパーツを並べ替え。上下ボタンでも移動できます。'));

  for(const [ri,r] of c.recipes.entries()){
   const rb=el('section','recipe-editor');rb.id='recipe-'+ci+'-'+ri;
   rb.append(partOrderControls(rb,ci,ri,r,c),highlightField(r,rb));
   if(hidden)rb.append(btn('画像から素材を読み取る','ocr-open',()=>openOCR(c,r)));
   rb.append(field('パーツ名',r.name,v=>r.name=v),field('説明（任意）',r.description,v=>r.description=v));
   if(hidden){
    const laborField=field('1回のクラフトに必要な労働力（任意）',r.labor,v=>{if(v==='')delete r.labor;else r.labor=v;},'number');
    const laborInput=laborField.querySelector('input');laborInput.min='0';
    const inherited=recipeLabor({name:r.name,description:r.description});
    laborInput.placeholder=inherited===null?'未設定（不要なら0）':'説明の値：'+fmt(inherited);
    rb.append(laborField);
   }
   for(const [mi,m] of r.materials.entries()){
    const row=el('div','material-editor');row.append(materialField(m),field('必要数',m.amount,v=>m.amount=v,'number'),del('削除',()=>r.materials.splice(mi,1),()=>r.name+' / '+(m.name||'未入力の素材'),'素材を削除'));rb.append(row);
   }
   const b=el('div','toolbar');
   b.append(add('＋ 素材追加',()=>r.materials.push({name:'',amount:1}),'#recipe-'+ci+'-'+ri+' .material-editor:last-of-type'),add('パーツを複製',()=>{const clone=JSON.parse(JSON.stringify(r));clone.name=r.name+'（コピー）';c.recipes.splice(ri+1,0,clone);},'#recipe-'+ci+'-'+(ri+1)),del('パーツ削除',()=>c.recipes.splice(ri,1),()=>r.name));
   rb.append(b);box.append(rb);
  }
  const bottom=el('div','bottom-add');bottom.append(addPart());box.append(bottom);root.append(box);
 }
 renderAdminNavigation();
}
// トークンはブラウザ内にのみ保存し、GitHub公式API以外に送らない。
// #admin を知られても、有効な書き込みトークンなしに公開保存はできない。
function config(){const token=$('token').value.trim(),owner=$('owner').value.trim(),repo=$('repo').value.trim();if(!token)throw Error('GitHubトークンを入力してください。');if(!/^[a-zA-Z0-9-]+$/.test(owner)||!/^[a-zA-Z0-9._-]+$/.test(repo)||['.','..'].includes(repo))throw Error('owner・repoを正しく入力してください。');const target=(owner+'/'+repo).toLowerCase();return {token,owner,repo,target,url:'https://api.github.com/repos/'+encodeURIComponent(owner)+'/'+encodeURIComponent(repo)+'/contents/recipes.json'};}
function apiError(r,d){const msg=JSON.stringify(d).toLowerCase();if(r.status===401)return 'トークンが無効、または有効期限切れです。';if(r.status===403)return r.headers.get('x-ratelimit-remaining')==='0'||msg.includes('rate limit')?'API利用制限に達しました。':'権限不足です。ContentsのRead and write、リポジトリルールを確認してください。';if(r.status===404)return 'リポジトリ・main・recipes.jsonが見つからないか、権限がありません。';if(r.status===409||(r.status===422&&msg.includes('sha')))return 'SHA不一致または更新競合です。最新レシピを取得してください。';if(r.status===422)return '更新が拒否されました。ブランチ保護や入力内容を確認してください。';if(r.status===429)return 'API利用制限に達しました。';return 'GitHub APIエラー：HTTP '+r.status;}
async function request(c,method='GET',body){const headers={Accept:'application/vnd.github+json',Authorization:'Bearer '+c.token,'X-GitHub-Api-Version':'2022-11-28'};const options={method,headers,cache:'no-store',redirect:'error'};if(body){headers['Content-Type']='application/json';options.body=JSON.stringify(body);}let r;const controller=new AbortController(),timer=setTimeout(()=>controller.abort(),25000);options.signal=controller.signal;try{r=await fetch(c.url+(method==='GET'?'?ref='+BRANCH+'&t='+Date.now():''),options);}catch{throw Error('GitHubとの通信に失敗しました。タイムアウトの場合は再度保存すると登録済みか確認できます');}finally{clearTimeout(timer);}const result=await r.json().catch(()=>({}));if(!r.ok)throw Error(apiError(r,result));return result;}
// UTF-8をBase64へ変換。日本語・絵文字も文字化けしない。
function encode(s){const bytes=new TextEncoder().encode(s);let binary='';for(let i=0;i<bytes.length;i+=8192)binary+=String.fromCharCode(...bytes.subarray(i,i+8192));return btoa(binary);}
function decode(s){return new TextDecoder('utf-8',{fatal:true}).decode(Uint8Array.from(atob(s.replace(/\s/g,'')),c=>c.charCodeAt(0)));}
async function remote(c){const f=await request(c);if(f.type!=='file'||!f.sha||f.encoding!=='base64'||!f.content)throw Error('GitHub上のJSONを取得できません。ファイル形式・サイズを確認してください。');return {sha:f.sha,data:validate(JSON.parse(decode(f.content)))};}
// 通信中は二重保存を防止。失敗しても編集・下書きは保持する。
async function exclusive(fn){
 if(busy)return;busy=true;for(const x of $('admin').querySelectorAll('input,button,select'))x.disabled=true;
 try{await fn();}catch(e){status('処理に失敗しました：'+(e.message||'不明なエラー')+'。未公開の編集は保持されます。','error');}
 finally{busy=false;for(const x of $('admin').querySelectorAll('input,button,select'))x.disabled=false;editor();}
}
function adopt(remoteData,target){if(ocrTarget)closeOCR();data=remoteData;adminCategoryFilters.normal=null;adminCategoryFilters.hidden=null;baseline=snapshot(data);editTarget=target;rememberDraft();notice('load','');}
async function latest(auto=false,confirmed=false){
 if(busy)return;
 if(!auto&&dirty()&&!confirmed){askAction('未公開の下書きを破棄しますか？','GitHubの最新レシピを取得すると、現在の未公開変更が失われます。',()=>latest(false,true),'破棄して取得');return;}
 await exclusive(async()=>{
  const c=config();status('GitHubの最新レシピを取得しています…');
  const r=await remote(c), now=snapshot(r.data);
  if(auto){
   const draft=readDraft(c.target);
   if(draft){
    data=draft.data;baseline=draft.base;editTarget=c.target;
    let same=false;try{same=snapshot(validate(data))===now;}catch{}
    if(same){adopt(r.data,c.target);status('最新レシピを取得しました。下書きの内容は公開済みです。','success');return;}
    if(draft.base!==now){status('下書きを復元しました。ただしGitHubにも別の変更があります。上書き防止のため公開できません。JSONを書き出してから最新レシピを取得してください。','error');return;}
    rememberDraft();status('最新レシピに対する未公開の下書きを復元しました。続けて編集・公開できます。','success');return;
   }
  }
  const oldTarget=editTarget;
  adopt(r.data,c.target);
  if(!auto&&oldTarget&&oldTarget!==c.target){/* 別リポジトリの下書きは保持 */ }
  status('GitHubの最新レシピを取得しました。続けて追加・編集できます。','success');
 });
}
// 公開サイトの比較は保存済みの版に対してだけ行う。未公開の編集を反映済みと表示しない。
async function checkPublished(base=baseline,target=editTarget){
 const info=$('publishInfo'), id=++pageCheckId;
 if(dirty()){info.className='muted pending';info.textContent='未公開の編集があります。先に公開（保存）してください。';return;}
 if(!base||target!==siteTarget()){info.className='muted';info.textContent='このPagesサイトと保存先が異なるため、公開反映の比較はできません。';return;}
 info.className='muted';info.textContent='公開サイトへの反映を確認しています…';
 try{
  const result=await loadWithSource();
  if(id!==pageCheckId||dirty())return;
  const matched=snapshot(result.data)===base;
  info.className='muted '+(matched?'confirmed':'pending');
  info.textContent=matched?'使用画面の取得先で保存したレシピを確認しました。最新版の使用画面を開き直すか「最新レシピを取得」を押してください。':'GitHubに保存済み。使用画面の取得先にまだ反映されていません（通信・キャッシュの遅延）。後で再確認してください。';
 }catch{if(id===pageCheckId){info.className='muted pending';info.textContent='公開サイトへの反映を確認できませんでした。GitHubの保存結果とは別です。';}}
}
// 最初のクリックでページ内確認を表示する。window.confirmは使わない。
function publish(){
 if(busy||!data)return;
 closeConfirmation();
 try{
  checkPendingMaterialNames();
  const c=config(),clean=validate(data);
  if(editTarget!==c.target)throw Error('保存先が変わっています。先にGitHubから最新レシピを取得してください。');
  pendingPublish={target:c.target,wanted:snapshot(clean)};
  const count=allCategories(clean).reduce((sum,category)=>sum+category.recipes.length,0);
  $('confirmDetails').textContent=c.owner+'/'+c.repo+' / '+BRANCH+' ・ '+count+'パーツ';
  $('saveConfirm').hidden=false;confirmationInvoker=document.activeElement;
  $('publishInfo').textContent='';
  status('公開するには、上の「はい、公開する」を押してください。');
  $('saveConfirm').scrollIntoView({block:'nearest'});$('confirmPublish').focus({preventScroll:true});
 }catch(e){status('保存できません：'+e.message,'error');}
}
async function executePublish(){
 if(busy||!pendingPublish||!data)return;
 let c,clean;
 try{
  checkPendingMaterialNames();
  c=config();clean=validate(data);
  if(editTarget!==c.target||pendingPublish.target!==c.target||pendingPublish.wanted!==snapshot(clean))throw Error('編集内容または保存先が変わりました。もう一度公開（保存）を押してください。');
 }catch(e){closeConfirmation();status('保存できません：'+e.message,'error');return;}
 closeConfirmation();pageCheckId++;
 $('publishInfo').textContent='';
 await exclusive(async()=>{
  status('保存中… GitHubの現在のデータを確認しています。');
  const r=await remote(c),wanted=snapshot(clean),actual=snapshot(r.data);
  if(actual===wanted){
   adopt(r.data,c.target);
   announceRecipeSave(c.target);
   status('保存済みです。変更内容はすでにGitHubに登録されています。','success');
   void checkPublished();return;
  }
  if(actual!==baseline)throw Error('GitHubに別の更新があります。下書きは保持されています。JSONを書き出してから最新レシピを取得し、必要な変更を追加してください。');
  const json=JSON.stringify(clean,null,2)+'\n';
  if(new TextEncoder().encode(json).length>1000000)throw Error('JSONは1MB以下にしてください。');
  status('保存中… GitHubにレシピを送信しています。');
  const saved=await request(c,'PUT',{message:'クラフトレシピを更新',content:encode(json),sha:r.sha,branch:BRANCH});
  adopt(clean,c.target);
  announceRecipeSave(c.target);
  const stamp=new Date().toLocaleString('ja-JP',{hour12:false}),commit=String(saved?.commit?.sha||'').slice(0,7);
  status('保存しました！ GitHubへの登録完了。\n'+stamp+(commit?' / '+commit:'')+'\n続けてレシピを追加・保存できます。','success');
  $('draftState').textContent='保存完了';
  void checkPublished();
 });
}
function exportJSON(){
 try{
  // 編集途中の空欄も含めて復旧用に書き出せる。
  let clean;try{clean=validate(data);}catch{clean=data;}
  const json=JSON.stringify(clean,null,2)+'\n',url=URL.createObjectURL(new Blob([json],{type:'application/json;charset=utf-8'})),a=el('a');
  a.href=url;a.download='recipes.json';document.body.append(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(url),1000);
  status('編集中のレシピをJSONに書き出しました。','success');
 }catch(e){status(e.message,'error');}
}
// 隠しレシピ限定。画像は別のサンドボックス内でOCRし、管理トークンにアクセスさせない。
let ocrTarget=null,ocrImage=null,ocrURL=null,ocrFrame=null,ocrTimer=null,ocrJob=0,ocrRows=[],ocrCrop=null,ocrPartCrop=null,ocrRegion='materials',ocrPointer=null;

// 登録済みの正式名称を優先。短い名称や僅差の候補は自動置換しない。
function ocrNameKey(s){return String(s??'').normalize('NFKC').replace(/\s+/g,'').toLowerCase();}
function ocrComparisonKey(s){return ocrNameKey(s).replace(/[\u30a1-\u30f6]/g,c=>String.fromCharCode(c.charCodeAt(0)-0x60));}
function ocrDistance(a,b){
 let row=Array.from({length:b.length+1},(_,i)=>i);
 for(let i=0;i<a.length;i++){const next=[i+1];for(let k=0;k<b.length;k++)next.push(Math.min(next[k]+1,row[k+1]+1,row[k]+(a[i]===b[k]?0:1)));row=next;}
 return row[b.length];
}
function matchRegisteredName(raw,known){
 const key=ocrComparisonKey(String(raw??'').replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu,''));if(!key)return {kind:'empty',name:'',suggestions:[]};
 const aliasKey=key.replace(/[\s・]/g,'');
 const aliases={'ぶらすてっく':'プラスチック','ぶらすちっく':'プラスチック','ぷらすてっく':'プラスチック','ぷらすていっく':'プラスチック'};
 const alias=aliases[aliasKey];if(alias&&known.includes(alias))return {kind:'near',name:alias,suggestions:[alias]};
 const exact=known.filter(n=>ocrComparisonKey(n)===key);
 if(exact.length===1)return {kind:'exact',name:exact[0],suggestions:[]};
 if(exact.length>1)return {kind:'ambiguous',name:'',suggestions:exact};
 const ranked=[...new Set(known)].map(name=>({name,d:ocrDistance(key,ocrComparisonKey(name))})).sort((a,b)=>a.d-b.d);
 const best=ranked[0],limit=key.length>=8?2:1;
 if(best&&key.length>=4&&ocrComparisonKey(best.name).length>=4&&best.d<=limit&&(!ranked[1]||ranked[1].d>best.d))
  return {kind:'near',name:best.name,suggestions:[best.name]};
 const suggestions=ranked.filter(x=>x.d<=1&&key.length>=2).slice(0,3).map(x=>x.name);
 return {kind:'unknown',name:String(raw??'').trim(),suggestions};
}

function normalizeOCRName(value){return String(value??'').normalize('NFKC').replace(/\s+/g,'').toLowerCase();}
function isOCRMaterialName(name){
 return Boolean(name&&/[\p{L}]/u.test(name)&&!/(?:所持|労働|重量|数量|作成|出力|合計|必要数|素材不足|クラフト|レシピ|検索|不足しています|^素材$|^total$|^weight$)/i.test(name));
}
function parseOCRText(text,known=[],ratioOnly=false){
 const byName=new Map(known.map(n=>[normalizeOCRName(n),n])),rows=[],unmatched=[];
 const cleanName=n=>n.trim().replace(/^[・●○▪■\-\s]+/,'').trim();
 let pendingName=null;
 for(const raw of String(text).split(/\r?\n/)){
  const line=raw.normalize('NFKC').trim();if(!line)continue;
  // FiveM素材欄は「所持数/必要数」。右側だけを使用する。
  const ratio=line.match(/^(.*?)\s*([0-9][0-9,]*)\s*[/／]\s*([0-9][0-9,]*)\s*(?:個|本|枚)?$/);
  if(ratio){
   const rawName=cleanName(ratio[1]),name=byName.get(normalizeOCRName(rawName))||rawName||pendingName;
   const amount=Number(ratio[3].replace(/,/g,''));
   if(rawName&&pendingName)unmatched.push(pendingName);pendingName=null;
   if(isOCRMaterialName(name)&&Number.isSafeInteger(amount)&&amount>=1&&amount<=MAX)rows.push({name,amount});
   else unmatched.push(raw);
   continue;
  }
  if(ratioOnly){
   const rawName=cleanName(line),recognized=byName.get(normalizeOCRName(rawName));
   // 未登録の素材名も、次の行が数値比なら候補にする（確認後にだけ登録）。
   const possible=recognized||(isOCRMaterialName(rawName)&&!/[\d/:×*]/.test(rawName)&&rawName.length<=80?rawName:null);
   if(pendingName)unmatched.push(pendingName);pendingName=possible;
   if(!possible)unmatched.push(raw);
   continue;
  }
  if(/\d\s*[/／]\s*\d/.test(line)){unmatched.push(raw);continue;}
  let match=line.match(/^(.+?)\s*(?:[×xX*✕:：]\s*|\s+)([0-9][0-9,]*)\s*(?:個|本|枚|pcs)?$/i);
  let n,a;
  if(match){n=cleanName(match[1]);a=Number(match[2].replace(/,/g,''));}
  else{
   match=line.match(/^([0-9][0-9,]*)\s*(?:個|本|枚)?\s*[×xX*✕:：]?\s+(.+)$/i);
   if(match){a=Number(match[1].replace(/,/g,''));n=cleanName(match[2]);}
   else{
    // 日本語OCRが文字間に空白を挿入した場合も、登録済み素材と厳密に照合する。
    const compact=normalizeOCRName(line);
    for(const [key,name] of [...byName].sort((a,b)=>b[0].length-a[0].length)){
     if(compact.startsWith(key)){const tail=compact.slice(key.length).match(/^[×x*✕:：]?([0-9][0-9,]*)(?:個|本|枚)?$/);if(tail){n=name;a=Number(tail[1].replace(/,/g,''));break;}}
    }
   }
  }
  if(!n||!Number.isSafeInteger(a)||a<1||a>MAX||/^(?:合計|総数|重量|必要空き重量|所持数|必要数|total|weight)$/i.test(n)){unmatched.push(raw);continue;}
  rows.push({name:byName.get(normalizeOCRName(n))||n,amount:a});
 }
 if(pendingName)unmatched.push(pendingName);
 return {rows,unmatched};
}
function checkedOCRMaterials(rows,known){
 if(!rows.length)throw Error('素材候補を追加してください。');
 const map=new Map();
 for(const row of rows){
  const raw=String(row.name??'').trim(),match=matchRegisteredName(raw,known),name=match.kind==='exact'||match.kind==='near'?match.name:raw,amount=Number(row.amount);
  if(!name||!String(row.amount??'').trim()||!Number.isSafeInteger(amount)||amount<1||amount>MAX)throw Error('素材名と必要数（正の整数）を確認してください。');
  if(match.kind==='ambiguous')throw Error('素材名の候補を確認してください：'+raw);
  if(match.kind!=='exact'&&match.kind!=='near'&&!row.allowNew)throw Error('未登録素材「'+raw+'」は新規登録を許可してください。');
  const total=(map.get(name)||0)+amount;if(total>MAX)throw Error(name+'の合計個数が上限を超えています。');map.set(name,total);
 }
 return [...map].map(([name,amount])=>({name,amount}));
}
function stopOCR(){
 ocrJob++;clearTimeout(ocrTimer);ocrTimer=null;if(ocrFrame){ocrFrame.remove();ocrFrame=null;}
 $('ocrScan').disabled=!ocrImage;
}
function closeOCR(){
 stopOCR();ocrTarget=null;ocrImage=null;ocrRows=[];
 if(ocrURL){URL.revokeObjectURL(ocrURL);ocrURL=null;}
 $('ocrPreview').removeAttribute('src');$('ocrPreviewWrap').hidden=true;$('ocrSelection').hidden=true;ocrCrop=null;ocrPartCrop=null;ocrPointer=null;$('ocrFile').value='';$('ocrPartSelection').hidden=true;$('ocrPartStatus').textContent='';
 $('ocrPanel').hidden=true;
}
function placeholderOCRPartName(name){return !String(name??'').trim()||String(name).trim()==='新しいパーツ';}
function shouldFillOCRPartName(current,initial){return placeholderOCRPartName(current)||String(current).trim()===String(initial??'').trim();}
let ocrRecognizedPart='',ocrPartInputAtScan='';
function receiveOCRPartName(value,note=''){
 const part=String(value||'').trim().slice(0,150);
 if(!part||placeholderOCRPartName(part))return false;
 ocrRecognizedPart=part;
 const input=$('ocrPartName');
 if(shouldFillOCRPartName(input.value,ocrPartInputAtScan))input.value=part;
 $('ocrUsePartName').hidden=input.value===part;
 $('ocrPartStatus').textContent='読み取り候補：'+part+(note?' / '+String(note).slice(0,180):'');
 return true;
}
function openOCR(category,recipe){
 if(busy||!data?.hiddenCategories?.includes(category))return;
 if(adminTab!=='hidden')switchAdminTab('hidden');
 closeOCR();ocrTarget={category,recipe};$('ocrTarget').textContent=category.name+' / '+(recipe?recipe.name+'（素材を置換）':'新規パーツ');
 $('ocrPartName').value=placeholderOCRPartName(recipe?.name)?'':recipe.name;ocrRecognizedPart='';$('ocrUsePartName').hidden=true;$('ocrPartStatus').textContent='画像の出力アイテム欄から読み取ります。';$('ocrText').value='';$('ocrStatus').textContent='画像を貼り付けてください。';$('ocrUnmatched').textContent='';
 renderOCRRows();$('ocrPanel').hidden=false;$('ocrScan').disabled=true;
 $('ocrPanel').scrollIntoView({block:'start'});$('ocrDrop').focus({preventScroll:true});
}
function acceptOCRImage(file){
 if(!ocrTarget||busy)return;
 if(!file||!/^image\/(?:png|jpeg|webp|bmp|gif)$/.test(file.type)||file.size>20*1024*1024){$('ocrStatus').textContent='PNG・JPEG・WebP等の20MB以下の画像を選択してください。';return;}
 stopOCR();if(ocrURL)URL.revokeObjectURL(ocrURL);
 ocrImage=file;ocrURL=URL.createObjectURL(file);$('ocrPreview').src=ocrURL;$('ocrPreviewWrap').hidden=false;ocrRows=[];$('ocrText').value='';$('ocrUnmatched').textContent='';renderOCRRows();resetOCRCrop();
 $('ocrScan').disabled=false;$('ocrStatus').textContent='画像を受け付けました。「画像を読み取る」を押してください。';
}
function registerOCRMaterials(d,materials){
 const added=[];
 for(const m of materials)if(addMaterialToCatalog(d,m.name))added.push(m.name);
 return added;
}
function ocrNewNames(rows,known){
 const found=new Map();
 for(const row of rows){const n=String(row.name??'').trim(),key=normalizeOCRName(n),match=matchRegisteredName(n,known);if(n&&row.allowNew&&match.kind==='unknown'&&!found.has(key))found.set(key,n);}
 return [...found.values()];
}
function updateOCRNewSummary(){
 const names=ocrNewNames(ocrRows,materialNames(data));
 $('ocrNewSummary').textContent=names.length?'適用時に新規登録：'+names.join('、')+'（重量は未設定）':'';
}
function reconcileOCRRow(row,known){
 const raw=String(row.name??'').trim(),match=matchRegisteredName(raw,known);
 if(match.kind==='exact'||match.kind==='near'){
  if(match.kind==='near'&&raw!==match.name)row.note=[row.note,'登録素材「'+match.name+'」に照合（元の認識：'+raw+'）。画像で確認してください。'].filter(Boolean).join(' / ');
  row.name=match.name;row.allowNew=false;
 }
 return match;
}
function renderOCRRows(){
 const root=$('ocrRows');root.replaceChildren();const known=materialNames(data);for(const row of ocrRows)reconcileOCRRow(row,known);updateOCRNewSummary();
 if(!ocrRows.length){root.append(el('p','muted','素材候補はまだありません。'));return;}
 for(const [i,row] of ocrRows.entries()){
  const line=el('div','ocr-row'),name=el('input'),amount=el('input');
  name.value=row.name;name.placeholder='素材名を確認';name.setAttribute('aria-label','素材候補'+(i+1)+'の名前');name.setAttribute('list','ocrKnownNames');
  amount.type='number';amount.min='1';amount.max=String(MAX);amount.step='1';amount.value=row.amount;amount.placeholder='要確認';amount.setAttribute('aria-label','素材候補'+(i+1)+'の必要数');
  const approval=el('label','ocr-new-approval'),check=el('input');check.type='checkbox';check.checked=Boolean(row.allowNew);approval.append(check,el('span','','新規登録を許可（登録済みにない場合のみ）'));
  const hint=el('small','ocr-row-note',row.note||'');
  const updateChoice=()=>{
   const m=matchRegisteredName(row.name,known);
   approval.hidden=m.kind!=='unknown'||!String(row.name).trim();
   if(approval.hidden){row.allowNew=false;check.checked=false;}
   hint.textContent=[row.note,m.suggestions.length?'登録済み候補：'+m.suggestions.join(' / '):''].filter(Boolean).join(' / ');
   hint.hidden=!hint.textContent;
   updateOCRNewSummary();
  };
  name.oninput=()=>{row.name=name.value;row.allowNew=false;check.checked=false;row.note='';updateChoice();};
  name.onchange=()=>{reconcileOCRRow(row,known);name.value=row.name;updateChoice();};
  check.onchange=()=>{row.allowNew=check.checked;updateOCRNewSummary();};
  amount.oninput=()=>row.amount=amount.value;
  line.append(name,amount,btn('削除','danger',()=>{ocrRows.splice(i,1);renderOCRRows();}),approval,hint);root.append(line);updateChoice();
 }
 const options=el('datalist');options.id='ocrKnownNames';for(const n of materialNames(data)){const op=el('option');op.value=n;options.append(op);}root.append(options);
}
function extractOCR(ratioOnly=false){
 const result=parseOCRText($('ocrText').value,materialNames(data),ratioOnly);ocrRows=result.rows;
 $('ocrUnmatched').textContent=result.unmatched.length?'要確認・未抽出の行：'+result.unmatched.join(' / '):'';
 renderOCRRows();$('ocrStatus').textContent=ocrRows.length+'件の素材候補を抽出しました。画像と照合してください。';
}
async function scanOCR(){
 if(!ocrImage||!ocrTarget||busy)return;
 stopOCR();const job=ocrJob,file=ocrImage;ocrPartInputAtScan=$('ocrPartName').value;ocrRecognizedPart='';$('ocrUsePartName').hidden=true;$('ocrScan').disabled=true;$('ocrStatus').textContent='OCRエンジンを読み込んでいます…';
 try{
  const prepared=await prepareOCRImage(file,ocrCrop);const bytes=await prepared.arrayBuffer();const partBytes=ocrPartCrop?await (await prepareOCRImage(file,ocrPartCrop)).arrayBuffer():null;const headerBytes=$('ocrMode').value==='game'?await (await prepareOCRImage(file,{x:.392,y:.301,w:.23,h:.035})).arrayBuffer():null;if(job!==ocrJob)return;
  const frame=el('iframe');frame.hidden=true;frame.setAttribute('sandbox','allow-scripts');frame.title='画像文字認識';ocrFrame=frame;
  frame.onload=()=>{if(job!==ocrJob)return;frame.contentWindow.postMessage({kind:'sdc-ocr-start',job,bytes,partBytes,headerBytes,type:prepared.type,mode:$('ocrMode').value,known:materialNames(data),tightCrop:$('ocrMode').value==='game'&&ocrCrop?.x===.424&&ocrCrop?.w===.194,knownParts:[...new Set([...allCategories(data).flatMap(c=>c.recipes.map(r=>r.name)),...materialNames(data)])]},'*',[bytes,...(partBytes?[partBytes]:[]),...(headerBytes?[headerBytes]:[])]);};
  frame.src='ocr-frame.html?v=7';document.body.append(frame);
  ocrTimer=setTimeout(()=>{if(job===ocrJob){stopOCR();$('ocrStatus').textContent='読み取りがタイムアウトしました。画像を小さくするか、文字を手入力してください。';}},180000);
 }catch(e){if(job===ocrJob){stopOCR();$('ocrStatus').textContent='画像を読み込めませんでした。';}}
}
function applyOCR(){
 if(busy||!ocrTarget)return;
 try{
  const target=ocrTarget,name=$('ocrPartName').value.trim();if(placeholderOCRPartName(name))throw Error('正しいパーツ名を入力してください。');
  if(!data?.hiddenCategories?.includes(target.category)||(target.recipe&&!target.category.recipes.includes(target.recipe)))throw Error('対象レシピが変更されました。開き直してください。');
  const materials=checkedOCRMaterials(ocrRows,materialNames(data));
  const commit=()=>{
   if(busy||ocrTarget!==target||!data?.hiddenCategories?.includes(target.category)||(target.recipe&&!target.category.recipes.includes(target.recipe)))return;
   closeOCR();
   let added=[];
   change(()=>{added=registerOCRMaterials(data,materials);if(target.recipe){target.recipe.name=name;target.recipe.materials=materials;}else target.category.recipes.push({name,description:'',materials});});
   status('画像の素材をレシピに反映しました。'+(added.length?'\n新規素材 '+added.length+'種類を自動登録：'+added.join('、')+'。重量は「素材・重量」タブで設定できます。':'\n既存の素材を使用しました。')+'\n公開（保存）で確定してください。','success');
  };
  if(target.recipe)askAction('既存の素材を置き換えますか？',name+'の素材を確認済みの'+materials.length+'種類に変更します。',commit,'適用する');else commit();
 }catch(e){$('ocrStatus').textContent=e.message;}
}
// 範囲指定・拡大・明暗補正は端末内。画像の素材欄以外をOCRに渡さない。
function defaultOCRCrop(mode){return mode==='game'?{x:.424,y:.559,w:.194,h:.18}:null;}
function defaultOCRPartCrop(mode){return mode==='game'?{x:.425,y:.377,w:.19,h:.024}:null;}
function showOCRCrop(){
 for(const [id,box] of [['ocrSelection',ocrCrop],['ocrPartSelection',ocrPartCrop]]){
  const mark=$(id);mark.hidden=!box;
  if(box){mark.style.left=(box.x*100)+'%';mark.style.top=(box.y*100)+'%';mark.style.width=(box.w*100)+'%';mark.style.height=(box.h*100)+'%';}
 }
 $('ocrSelectMaterials').setAttribute('aria-pressed',String(ocrRegion==='materials'));$('ocrSelectPart').setAttribute('aria-pressed',String(ocrRegion==='part'));
}
function resetOCRCrop(){ocrCrop=defaultOCRCrop($('ocrMode').value);ocrPartCrop=defaultOCRPartCrop($('ocrMode').value);ocrRegion='materials';showOCRCrop();}
function cropPoint(e){
 const rect=$('ocrPreview').getBoundingClientRect();
 return {x:Math.min(1,Math.max(0,(e.clientX-rect.left)/rect.width)),y:Math.min(1,Math.max(0,(e.clientY-rect.top)/rect.height))};
}
async function prepareOCRImage(file,crop){
 const image=await createImageBitmap(file);
 try{
  const box=crop||{x:0,y:0,w:1,h:1};
  const x=Math.floor(box.x*image.width),y=Math.floor(box.y*image.height);
  const w=Math.max(1,Math.min(image.width-x,Math.ceil(box.w*image.width))),h=Math.max(1,Math.min(image.height-y,Math.ceil(box.h*image.height)));
  const scale=Math.min(5,Math.max(1,2100/w),3400/Math.max(w,h));
  const canvas=el('canvas');canvas.width=Math.max(1,Math.round(w*scale));canvas.height=Math.max(1,Math.round(h*scale));
  const ctx=canvas.getContext('2d',{willReadFrequently:true});ctx.imageSmoothingQuality='high';ctx.drawImage(image,x,y,w,h,0,0,canvas.width,canvas.height);
  return await new Promise((resolve,reject)=>canvas.toBlob(blob=>blob?resolve(blob):reject(Error('画像の変換に失敗')),'image/png'));
 }finally{image.close();}
}
function clipboardImage(clipboard){
 for(const item of Array.from(clipboard?.items||[]))if(item.kind==='file'&&item.type.startsWith('image/')){const file=item.getAsFile();if(file)return file;}
 return Array.from(clipboard?.files||[]).find(f=>f.type.startsWith('image/'))||null;
}
async function pasteOCRImage(){
 if(!ocrTarget||busy)return;
 try{
  if(!navigator.clipboard?.read)throw Error('clipboard');
  for(const item of await navigator.clipboard.read())for(const type of item.types)if(type.startsWith('image/')){acceptOCRImage(await item.getType(type));return;}
  $('ocrStatus').textContent='画像データがありません。Discordの「画像をコピー」を使ってください（リンクのコピーは不可）。';
 }catch{$('ocrDrop').focus();$('ocrStatus').textContent='貼り付け欄をクリックして Ctrl＋V を押してください。クリップボードの読み取り許可が必要な場合があります。';}
}
function initOCR(){
 $('ocrUsePartName').onclick=()=>{if(ocrRecognizedPart){$('ocrPartName').value=ocrRecognizedPart;$('ocrUsePartName').hidden=true;}};
 $('ocrClose').onclick=closeOCR;$('ocrScan').onclick=scanOCR;$('ocrParse').onclick=()=>extractOCR();
 $('ocrAddRow').onclick=()=>{ocrRows.push({name:'',amount:1});renderOCRRows();};
 $('ocrApply').onclick=applyOCR;$('ocrFile').onchange=e=>acceptOCRImage(e.target.files[0]);
 $('ocrPaste').onclick=pasteOCRImage;$('ocrMode').onchange=resetOCRCrop;$('ocrResetCrop').onclick=resetOCRCrop;
 $('ocrSelectMaterials').onclick=()=>{ocrRegion='materials';showOCRCrop();};$('ocrSelectPart').onclick=()=>{ocrRegion='part';showOCRCrop();};
 document.addEventListener('paste',e=>{
  if(!ocrTarget||adminTab!=='hidden'||$('ocrPanel').hidden||busy)return;
  const file=clipboardImage(e.clipboardData);
  if(file){e.preventDefault();acceptOCRImage(file);}
  else if(e.target===$('ocrDrop')){$('ocrStatus').textContent='画像データが見つかりません。画像そのものをコピーしてください。';}
 });
 const preview=$('ocrPreview');
 preview.addEventListener('pointerdown',e=>{if(!ocrImage||e.button!==0)return;e.preventDefault();ocrPointer=cropPoint(e);preview.setPointerCapture(e.pointerId);});
 preview.addEventListener('pointermove',e=>{if(!ocrPointer)return;const p=cropPoint(e);const box={x:Math.min(p.x,ocrPointer.x),y:Math.min(p.y,ocrPointer.y),w:Math.abs(p.x-ocrPointer.x),h:Math.abs(p.y-ocrPointer.y)};if(ocrRegion==='part')ocrPartCrop=box;else ocrCrop=box;showOCRCrop();});
 preview.addEventListener('pointerup',()=>{ocrPointer=null;const box=ocrRegion==='part'?ocrPartCrop:ocrCrop;if(box&&(box.w<.008||box.h<.008)){if(ocrRegion==='part')ocrPartCrop=defaultOCRPartCrop($('ocrMode').value);else ocrCrop=defaultOCRCrop($('ocrMode').value);showOCRCrop();}});
 preview.addEventListener('pointercancel',()=>{ocrPointer=null;resetOCRCrop();});
 const drop=$('ocrDrop');drop.addEventListener('dragover',e=>{e.preventDefault();});
 drop.addEventListener('drop',e=>{e.preventDefault();acceptOCRImage(e.dataTransfer.files[0]);});
 window.addEventListener('message',e=>{
  if(!ocrFrame||e.source!==ocrFrame.contentWindow||e.origin!=='null'||!e.data||e.data.job!==ocrJob)return;
  if(e.data.kind==='sdc-ocr-progress'){$('ocrStatus').textContent=String(e.data.stage||'読み取り中…').slice(0,100)+' '+Math.round(Math.min(1,Math.max(0,Number(e.data.progress)||0))*100)+'%';}
  else if(e.data.kind==='sdc-ocr-part'){receiveOCRPartName(e.data.partName,e.data.partNote);}
  else if(e.data.kind==='sdc-ocr-result'){
   const text=String(e.data.text||'').slice(0,100000);stopOCR();$('ocrText').value=text;
   if(!receiveOCRPartName(e.data.partName,e.data.partNote)&&!ocrRecognizedPart)$('ocrPartStatus').textContent='パーツ名を読み取れませんでした。金色の枠を調整するか手入力してください。';
   if(Array.isArray(e.data.rows)&&e.data.rows.length){
    ocrRows=e.data.rows.slice(0,40).map(r=>({name:String(r.name||'').slice(0,150),amount:Number.isSafeInteger(r.amount)&&r.amount>0&&r.amount<=MAX?r.amount:'',note:String(r.note||'').slice(0,200)}));
    $('ocrUnmatched').textContent=String(e.data.warning||'').slice(0,2000);
    renderOCRRows();$('ocrStatus').textContent=ocrRows.length+'行を検出しました。空欄・要確認の項目を画像と照合してください。';
   }else{extractOCR($('ocrMode').value==='game');$('ocrUnmatched').textContent='行分離で確実に読み取れなかったため、通常OCRの候補を表示しています。 '+$('ocrUnmatched').textContent;}
  }
  else if(e.data.kind==='sdc-ocr-error'){stopOCR();$('ocrStatus').textContent='OCRの読み取りに失敗しました。通信状況を確認するか、文字を手入力してください。';}
 });
}
// 見積もり：クラフトとは独立した公開項目、整数円で計算。空欄を0円とみなさない。
function quoteInteger(raw){
 if(!['number','string'].includes(typeof raw)||!String(raw).trim())return null;
 return coinAmount(raw);
}
function quotePrice(raw){
 const v=quoteInteger(raw);return v!==null&&v<=999999999999n?v:null;
}
function quoteQty(raw){
 const v=quoteInteger(raw);return v!==null&&v>=1n&&v<=BigInt(MAX)?v:null;
}
function quoteCalculation(rows){
 let total=0n,invalid=0;const lines=[];
 for(const row of rows){
  const name=String(row.name??'').trim(),price=quotePrice(row.price),q=quoteQty(row.qty);
  if(!name||price===null||q===null){invalid++;lines.push(null);continue;}
  const amount=price*q;total+=amount;lines.push({name,price,q,amount,category:quoteItemCategory(row)});
 }
 return {total,invalid,lines};
}
let quoteRows=[],quoteCategoryFilter=null,adminQuoteFilter=null;
// 計算機全体の切替。クラフトと見積の入力状態は独立して保持する。
function showPublicTab(tab){
 const craft=tab==='craft',quote=tab==='quote',coin=tab==='coin';
 $('viewer').hidden=!craft||!data;$('quoteViewer').hidden=!quote;$('coinViewer').hidden=!coin;
 $('load').hidden=!craft||Boolean(data);
 $('tabCraft').setAttribute('aria-pressed',String(craft));$('tabQuote').setAttribute('aria-pressed',String(quote));$('tabCoin').setAttribute('aria-pressed',String(coin));
 $('publicRecipeRefresh').hidden=!craft||!data;
 $('craft-heading').textContent=coin?'コイン計算':quote?'見積もり計算':activeMode==='hidden'?'黒市民専用クラフト一覧':'クラフト一覧';
 $('calculatorTitle').textContent=coin?'コイン計算機':quote?'見積計算機':'クラフト素材計算機';
 document.title='SDC | '+(craft?'素材計算':$('calculatorTitle').textContent);
 if(quote){renderQuoteCatalog();updateQuote();}
 if(coin)updateCoin();
 if(craft)scheduleMaterialFit();
}
function quoteCategoryNames(d){return Array.isArray(d?.quoteCategories)?d.quoteCategories:[];}
function quoteItemCategory(item){return item?.category||'';}
function quoteCatalogEntries(d,filter=null){
 return (d?.quoteCatalog||[]).map((item,index)=>({item,index})).filter(({item})=>filter===null||quoteItemCategory(item)===filter);
}
function validQuoteFilter(d,filter){return filter===null||filter===''||quoteCategoryNames(d).includes(filter)?filter:null;}
function renderQuoteNav(id,filter,onSelect,admin=false){
 const root=$(id);root.replaceChildren();const names=quoteCategoryNames(data),items=data?.quoteCatalog||[];
 const unclassified=items.filter(item=>!quoteItemCategory(item)).length;
 const groups=[{name:'すべて',value:null,count:items.length,color:0},...names.map((name,i)=>({name,value:name,count:quoteCatalogEntries(data,name).length,color:i%6}))];
 if(admin||unclassified||filter==='')groups.push({name:'未分類',value:'',count:unclassified,color:5});
 for(const group of groups){
  const button=btn(group.name,'quote-category-tab category-color-'+group.color,()=>onSelect(group.value));
  button.setAttribute('aria-pressed',String(filter===group.value));button.append(el('span','category-tab-count',String(group.count)));button.disabled=admin&&busy;root.append(button);
 }
}
// 料金表上で直接数量を変更する。カテゴリ絞り込みは表示のみ。
const quoteControls=new Map(),quoteQuantityDrafts=new Map();
const quoteCatalogKey=item=>JSON.stringify([quoteItemCategory(item),item.name]);
function quoteSelectedRow(key){return quoteRows.find(row=>row.catalogKey===key);}
function catalogQuantity(raw){
 const n=String(raw??'').trim();
 if(!n)return 0;
 const value=quoteInteger(n);
 return value===null||value>BigInt(MAX)?null:Number(value);
}
function setCatalogQuantity(item,raw){
 const key=quoteCatalogKey(item),q=catalogQuantity(raw),existing=quoteSelectedRow(key);
 if(q===null){quoteQuantityDrafts.set(key,{name:item.name,raw});return null;}
 quoteQuantityDrafts.delete(key);
 if(!q){if(existing)quoteRows.splice(quoteRows.indexOf(existing),1);}
 else if(existing)existing.qty=String(q);
 else quoteRows.push({catalogKey:key,name:item.name,category:quoteItemCategory(item),price:String(item.price),qty:String(q)});
 return q;
}
function updateQuoteControls(){
 for(const [key,{row,input,minus,plus}] of quoteControls){
  const q=catalogQuantity(quoteSelectedRow(key)?.qty);
  const draft=quoteQuantityDrafts.get(key);
  if(input!==document.activeElement)input.value=draft?.raw??String(q);
  input.setAttribute('aria-invalid',String(Boolean(draft)));
  row.classList.toggle('quote-picked',q>0);minus.disabled=q===0;plus.disabled=q>=MAX;
 }
}
function renderQuoteCatalog(){
 quoteCategoryFilter=validQuoteFilter(data,quoteCategoryFilter);
 renderQuoteNav('quoteCategoryNav',quoteCategoryFilter,value=>{quoteCategoryFilter=value;renderQuoteCatalog();});
 const root=$('quotePriceList');root.replaceChildren();quoteControls.clear();
 const validKeys=new Set((data?.quoteCatalog??[]).map(quoteCatalogKey));
 for(const key of quoteQuantityDrafts.keys())if(!validKeys.has(key))quoteQuantityDrafts.delete(key);
 const entries=quoteCatalogEntries(data,quoteCategoryFilter);
 if(!entries.length){root.append(el('p','empty','このカテゴリには見積もり項目が登録されていません。'));return;}
 const groups=new Map();
 for(const category of [...quoteCategoryNames(data),'']){const list=entries.filter(({item})=>quoteItemCategory(item)===category);if(list.length)groups.set(category,list);}
 for(const [category,list] of groups){
  const idx=quoteCategoryNames(data).indexOf(category),panel=el('section','quote-price-panel category-color-'+(idx<0?5:idx%6));
  const title=el('h3','quote-price-heading');title.append(el('span','',category||'未分類'),el('span','quote-panel-count',list.length+' 項目'));panel.append(title);
  for(const {item} of list){
   const key=quoteCatalogKey(item),selected=quoteSelectedRow(key),row=el('div','quote-price-row');
   row.classList.toggle('quote-featured',item.highlight===true);
   const name=el('strong','quote-price-name',item.name),price=el('span','quote-price-value',fmt(selected?selected.price:item.price)+' 円');
   const qty=el('div','quote-price-quantity'),input=el('input');input.type='text';input.inputMode='numeric';input.maxLength=24;input.autocomplete='off';input.value=quoteQuantityDrafts.get(key)?.raw??String(catalogQuantity(selected?.qty));input.setAttribute('aria-label',item.name+'の数量');input.setAttribute('aria-describedby','quoteWarning');
   const change=v=>{const q=setCatalogQuantity(item,v);if(q!==null)input.value=String(q);price.textContent=fmt(quoteSelectedRow(key)?.price??item.price)+' 円';updateQuote();};
   const minus=btn('−','',()=>change(catalogQuantity(quoteSelectedRow(key)?.qty)-1)),plus=btn('＋','primary',()=>change(catalogQuantity(quoteSelectedRow(key)?.qty)+1));
   minus.setAttribute('aria-label',item.name+'を1減らす');plus.setAttribute('aria-label',item.name+'を1増やす');
   input.addEventListener('input',()=>{setCatalogQuantity(item,input.value);updateQuote();});
   input.addEventListener('blur',()=>change(input.value));
   input.addEventListener('keydown',e=>{
    if(e.isComposing)return;
    if(e.key==='Escape'&&quoteQuantityDrafts.has(key)){e.preventDefault();change(catalogQuantity(quoteSelectedRow(key)?.qty));}
    if(e.key==='Enter'){e.preventDefault();change(input.value);}
   });
   qty.append(minus,input,plus);row.append(name,price,qty);panel.append(row);quoteControls.set(key,{row,input,minus,plus});
  }
  root.append(panel);
 }
 updateQuoteControls();
}
function renderQuoteRows(){
 const root=$('quoteRows');root.replaceChildren();
 if(!quoteRows.some(row=>!row.catalogKey))root.append(el('p','muted','必要な場合だけ自由入力を追加できます。'));
 for(const [i,row] of quoteRows.entries()){
  if(row.catalogKey)continue;
  const card=el('div','quote-row'),name=el('input'),price=el('input'),qty=el('input');
  const labeled=(label,input)=>{const wrap=el('label','',label);wrap.append(input);return wrap;};
  name.value=row.name;name.placeholder='例：作業名・パーツ名';name.setAttribute('aria-label','項目'+(i+1)+'の名前');
  price.value=row.price;price.inputMode='numeric';price.placeholder='円';price.setAttribute('aria-label','項目'+(i+1)+'の単価');
  qty.value=row.qty;qty.inputMode='numeric';qty.setAttribute('aria-label','項目'+(i+1)+'の数量');
  const subtotal=el('strong','quote-subtotal');subtotal.id='quoteSubtotal-'+i;row.subtotalNode=subtotal;
  row.manualInputs={name,price,qty};
  for(const [input,key] of [[name,'name'],[price,'price'],[qty,'qty']]){
   input.setAttribute('aria-describedby','quoteWarning');
   input.oninput=()=>{row[key]=input.value;updateQuote();};
  }
  const bottom=el('div','quote-row-bottom');bottom.append(el('span','muted','小計'),subtotal,btn('削除','danger',()=>{quoteRows.splice(quoteRows.indexOf(row),1);renderQuoteRows();}));
  if(row.category)card.append(el('span','quote-row-category',row.category));card.append(labeled('項目名',name),labeled('単価（円）',price),labeled('数量',qty),bottom);root.append(card);
 }
 updateQuote();
}
function updateQuote(){
 const result=quoteCalculation(quoteRows);
 $('quoteTotal').textContent=fmt(result.total)+' 円';$('quoteSelectedCount').textContent=fmt(result.lines.filter(Boolean).length);updateQuoteControls();
 const warnings=[];
 if(quoteQuantityDrafts.size)warnings.push([...quoteQuantityDrafts.values()].map(d=>d.name).slice(0,2).join('・')+'：数量は0〜'+fmt(MAX)+'の整数です。修正するまで前の数量で表示します。');
 if(result.invalid)warnings.push('自由入力 '+result.invalid+'件の項目名・単価・数量を確認してください。入力が正しい項目のみ合計しています。');
 $('quoteWarning').textContent=warnings.join(' ');
 $('quoteCopy').disabled=!quoteRows.length||result.invalid>0||quoteQuantityDrafts.size>0;
 $('quoteReset').disabled=!quoteRows.length&&!quoteQuantityDrafts.size;
 for(const row of quoteRows){
  if(row.catalogKey||!row.manualInputs)continue;
  const {name,price,qty}=row.manualInputs;
  name.setAttribute('aria-invalid',String(!row.name.trim()));
  price.setAttribute('aria-invalid',String(quotePrice(row.price)===null));
  qty.setAttribute('aria-invalid',String(quoteQty(row.qty)===null));
 }
 for(const [i,line] of result.lines.entries()){const target=quoteRows[i].subtotalNode;if(target)target.textContent=line?fmt(line.amount)+' 円':'未入力';}renderQuoteDetails(result);
 $('quoteStatus').textContent='';$('quoteCopyFallback').hidden=true;
}
async function copyQuote(){
 const result=quoteCalculation(quoteRows);if(!quoteRows.length||result.invalid||quoteQuantityDrafts.size)return;
 const text=['【SDC お見積もり】',...result.lines.map(l=>(l.category?'【'+l.category+'】 ':'')+l.name+'：'+fmt(l.price)+' 円 × '+fmt(l.q)+' ＝ '+fmt(l.amount)+' 円'),'合計：'+fmt(result.total)+' 円'].join('\n');
 try{await navigator.clipboard.writeText(text);$('quoteStatus').textContent='見積もりをコピーしました。';}
 catch{$('quoteCopyFallback').hidden=false;$('quoteCopyText').value=text;$('quoteCopyText').focus();$('quoteCopyText').select();$('quoteStatus').textContent='自動コピーできない場合は選択した文字をコピーしてください。';}
}
function renderQuoteDetails(result){
 const root=$('quoteDetailRows');root.replaceChildren();
 if(!quoteRows.length){root.append(el('p','muted','選択中の項目はありません。'));return;}
 for(const [i,row] of quoteRows.entries()){
  const line=result.lines[i],wrap=el('div','quote-detail-line'),name=el('span','',row.name||'未入力の項目');
  const amount=el('strong','',line?fmt(line.q)+' × '+fmt(line.price)+' 円 ＝ '+fmt(line.amount)+' 円':'未入力');
  const remove=btn('削除','',()=>{if(row.catalogKey)quoteQuantityDrafts.delete(row.catalogKey);quoteRows.splice(quoteRows.indexOf(row),1);renderQuoteCatalog();renderQuoteRows();});
  wrap.append(name,amount,remove);root.append(wrap);
 }
}
// コインは1会計ごとに150万円につき1枚、最大20枚。整数演算で切り捨て。
const COIN_UNIT=1500000n,COIN_MAX=20n;
function coinAmount(raw){
 const value=String(raw??'').normalize('NFKC').trim();
 if(!value)return 0n;
 if(!/^(?:\d+|\d{1,3}(?:,\d{3})+)$/.test(value))return null;
 return BigInt(value.replace(/,/g,''));
}
function coinCalculation(amount){
 const earned=amount/COIN_UNIT,count=earned>COIN_MAX?COIN_MAX:earned;
 return {count,capped:count===COIN_MAX,next:count===COIN_MAX?null:(count+1n)*COIN_UNIT-amount};
}
function updateCoin(){
 const input=$('coinAmount'),amount=coinAmount(input.value),valid=amount!==null;
 const result=valid?coinCalculation(amount):null;
 $('coinInputError').textContent=valid?'':'0以上の整数の円金額を入力してください。';
 input.setAttribute('aria-invalid',String(!valid));
 $('coinCount').textContent=valid?fmt(result.count):'—';
 const progress=$('coinProgress');progress.setAttribute('aria-valuenow',String(result?.count??0n));
 for(const [i,dot] of Array.from(progress.children).entries())dot.classList.toggle('earned',valid&&BigInt(i)<result.count);
 $('coinNext').textContent=!valid?'会計金額を確認してください。':result.capped?'お渡しは20枚まで': 'あと '+fmt(result.next)+' 円で'+fmt(result.count+1n)+'枚';
 $('coinLimit').hidden=!result?.capped;
 $('coinCopy').disabled=!valid||!input.value.trim();
 $('coinCopyStatus').textContent='';$('coinCopyFallback').hidden=true;
 const q=quoteCalculation(quoteRows),quoteInvalid=q.invalid>0||quoteQuantityDrafts.size>0,available=quoteRows.length>0&&!quoteInvalid;
 $('coinUseQuote').disabled=!available;
 $('coinQuoteHint').textContent=available?'現在の見積もり合計：'+fmt(q.total)+' 円':quoteInvalid?'見積計算に直す項目があります。修正後に取り込めます。':'見積計算で項目を選ぶと、会計金額に取り込めます。';
}
async function copyCoin(){
 const amount=coinAmount($('coinAmount').value);if(amount===null||!$('coinAmount').value.trim())return;
 const text='【SDC コイン計算】\n会計金額：'+fmt(amount)+' 円\nお渡しコイン：'+fmt(coinCalculation(amount).count)+' 枚';
 try{await navigator.clipboard.writeText(text);$('coinCopyStatus').textContent='計算結果をコピーしました。';}
 catch{$('coinCopyFallback').hidden=false;$('coinCopyText').value=text;$('coinCopyText').focus();$('coinCopyText').select();$('coinCopyStatus').textContent='選択した文字をコピーしてください。';}
}
function initCoin(){
 $('tabCoin').onclick=()=>showPublicTab('coin');
 const input=$('coinAmount');
 input.oninput=updateCoin;
 input.onblur=()=>{const amount=coinAmount(input.value);if(amount!==null&&input.value.trim())input.value=fmt(amount);};
 $('coinUseQuote').onclick=()=>{const q=quoteCalculation(quoteRows);if(quoteRows.length&&!q.invalid&&!quoteQuantityDrafts.size){input.value=fmt(q.total);updateCoin();}};
 $('coinReset').onclick=()=>{input.value='';updateCoin();input.focus();};
 $('coinCopy').onclick=copyCoin;
 const progress=$('coinProgress');for(let i=0;i<Number(COIN_MAX);i++)progress.append(el('span','coin-dot'));
 updateCoin();
}
function initQuote(){
 $('tabCraft').onclick=()=>showPublicTab('craft');$('tabQuote').onclick=()=>showPublicTab('quote');
 $('quoteToggleDetails').onclick=()=>{const p=$('quoteDetails');p.hidden=!p.hidden;$('quoteToggleDetails').setAttribute('aria-expanded',String(!p.hidden));};
 $('quoteAddManual').onclick=()=>{quoteRows.push({name:'',price:'',qty:'1'});renderQuoteRows();$('quoteRows').lastElementChild?.querySelector('input')?.focus();};
 $('quoteReset').onclick=()=>{quoteRows=[];quoteQuantityDrafts.clear();renderQuoteCatalog();renderQuoteRows();};$('quoteCopy').onclick=copyQuote;
 renderQuoteCatalog();renderQuoteRows();initCoin();
}
function checkQuoteCategory(d,raw,old=''){
 const n=String(raw??'').trim();
 if(!n||n.length>80||n==='すべて'||n==='未分類')throw Error('カテゴリ名は1〜80文字で、すべて・未分類以外にしてください。');
 if(n!==old&&quoteCategoryNames(d).includes(n))throw Error('同じカテゴリ名が登録されています。');
 return n;
}
function renameQuoteCategory(d,old,raw){
 const n=checkQuoteCategory(d,raw,old);
 const i=quoteCategoryNames(d).indexOf(old);if(i<0)throw Error('カテゴリが見つかりません。');
 d.quoteCategories[i]=n;for(const item of d.quoteCatalog||[])if(quoteItemCategory(item)===old)item.category=n;
 return n;
}
function removeQuoteCategory(d,category){
 // 削除で同じ名称が未分類に重複する場合は、先に項目の移動を求める。
 const moved=quoteCatalogEntries(d,category).map(x=>String(x.item.name).trim());
 const unclassified=new Set(quoteCatalogEntries(d,'').map(x=>String(x.item.name).trim()));
 if(moved.some(n=>unclassified.has(n))||new Set(moved).size!==moved.length)throw Error('未分類に同名項目があります。先に項目名を変更するか別カテゴリへ移してください。');
 const i=quoteCategoryNames(d).indexOf(category);if(i>=0)d.quoteCategories.splice(i,1);
 for(const item of d.quoteCatalog||[])if(quoteItemCategory(item)===category)delete item.category;
}
// 見積もりの並び順は既存の配列順に保存。別カテゴリの項目は変更しない。
let quoteDrag=null;
function orderedQuoteEntries(d,filter){
 if(filter!==null)return quoteCatalogEntries(d,filter);
 return [...quoteCategoryNames(d),''].flatMap(c=>quoteCatalogEntries(d,c));
}
function moveQuoteOrder(d,kind,category,from,slot){
 const list=kind==='category'?d.quoteCategories:d.quoteCatalog;
 if(!Array.isArray(list))return -1;
 const indices=kind==='category'?list.map((_,i)=>i):list.map((item,i)=>quoteItemCategory(item)===category?i:-1).filter(i=>i>=0);
 const ordered=indices.map(i=>list[i]);
 if(!Number.isInteger(from)||!Number.isInteger(slot)||from<0||from>=ordered.length||slot<0||slot>ordered.length)return -1;
 const target=slot>from?slot-1:slot;
 if(target===from)return -1;
 const [item]=ordered.splice(from,1);ordered.splice(target,0,item);
 for(let i=0;i<indices.length;i++)list[indices[i]]=ordered[i];
 return target;
}
function clearQuoteDrag(){
 quoteDrag=null;document.querySelectorAll('#adminQuotePane .quote-dragging,#adminQuotePane .quote-drop-before,#adminQuotePane .quote-drop-after').forEach(node=>node.classList.remove('quote-dragging','quote-drop-before','quote-drop-after'));
}
function reorderQuote(kind,category,from,slot,focus='handle'){
 if(busy||!data)return;
 const to=moveQuoteOrder(data,kind,category,from,slot);clearQuoteDrag();
 if(to<0)return;
 edited();renderAdminQuote();
 const card=Array.from($('adminQuotePane').querySelectorAll('[data-quote-order-kind]')).find(node=>node.dataset.quoteOrderKind===kind&&node.dataset.quoteOrderCategory===category&&Number(node.dataset.quoteOrderIndex)===to);
 if(card){card.scrollIntoView({block:'nearest'});const control=card.querySelector('[data-quote-control="'+focus+'"]');(control&&!control.disabled?control:card.querySelector('[data-quote-control="handle"]'))?.focus({preventScroll:true});}
 status((kind==='category'?'カテゴリ':'見積もり項目')+'の順番を変更しました。「公開（保存）」で反映できます。');
}
function quoteOrderControls(card,kind,category,index,length,label){
 card.dataset.quoteOrderKind=kind;card.dataset.quoteOrderCategory=category;card.dataset.quoteOrderIndex=String(index);
 const bar=el('div','quote-order-controls'),handle=btn('⠿ ドラッグで移動','drag-handle',()=>{});
 handle.draggable=!busy;handle.disabled=busy;handle.dataset.quoteControl='handle';handle.setAttribute('aria-label',label+'をドラッグして移動');handle.title='ここをつかんで上下にドラッグ';
 const up=btn('↑','order-button',()=>reorderQuote(kind,category,index,index-1,'up')),down=btn('↓','order-button',()=>reorderQuote(kind,category,index,index+2,'down'));
 up.disabled=busy||index===0;down.disabled=busy||index===length-1;up.dataset.quoteControl='up';down.dataset.quoteControl='down';up.setAttribute('aria-label',label+'を上へ移動');down.setAttribute('aria-label',label+'を下へ移動');
 bar.append(handle,el('span','part-order-number',(index+1)+' / '+length),up,down);
 handle.addEventListener('dragstart',e=>{
  if(busy){e.preventDefault();return;}
  clearQuoteDrag();quoteDrag={kind,category,index};e.dataTransfer.effectAllowed='move';e.dataTransfer.setData('text/plain','sdc-quote-order');
  if(e.dataTransfer.setDragImage)e.dataTransfer.setDragImage(card,Math.min(60,card.offsetWidth),20);card.classList.add('quote-dragging');
 });
 handle.addEventListener('dragend',clearQuoteDrag);
 const allowed=()=>!busy&&quoteDrag&&quoteDrag.kind===kind&&quoteDrag.category===category&&quoteDrag.index!==index;
 const slotAt=e=>{const rect=card.getBoundingClientRect();return e.clientY<rect.top+rect.height/2?index:index+1;};
 card.addEventListener('dragover',e=>{if(!allowed())return;e.preventDefault();e.dataTransfer.dropEffect='move';document.querySelectorAll('#adminQuotePane .quote-drop-before,#adminQuotePane .quote-drop-after').forEach(node=>node.classList.remove('quote-drop-before','quote-drop-after'));card.classList.add(slotAt(e)===index?'quote-drop-before':'quote-drop-after');});
 card.addEventListener('dragleave',e=>{if(!card.contains(e.relatedTarget))card.classList.remove('quote-drop-before','quote-drop-after');});
 card.addEventListener('drop',e=>{if(!allowed())return;e.preventDefault();e.stopPropagation();const from=quoteDrag.index,slot=slotAt(e);reorderQuote(kind,category,from,slot);});
 return bar;
}
function quoteHighlightField(item,card){
 const label=el('label','highlight-setting quote-highlight-setting'),input=el('input');
 input.type='checkbox';input.checked=item.highlight===true;input.disabled=busy;
 input.setAttribute('aria-label',(item.name||'見積もり項目')+'を使用画面で強調する');
 label.append(input,el('span','highlight-setting-label','使用画面で強調する'));
 card.classList.toggle('quote-featured-editor',input.checked);
 input.onchange=()=>{if(busy)return;setPartHighlight(item,input.checked);card.classList.toggle('quote-featured-editor',input.checked);edited();};
 return label;
}
function renderAdminQuote(){
 const root=$('adminQuoteRows'),categoryRoot=$('adminQuoteCategories');clearQuoteDrag();root.replaceChildren();categoryRoot.replaceChildren();
 for(const id of ['adminQuoteAdd','addQuoteCategory','newQuoteCategory'])$(id).disabled=!data||busy;
 adminQuoteFilter=validQuoteFilter(data,adminQuoteFilter);
 for(const [categoryIndex,category] of quoteCategoryNames(data).entries()){
  const box=el('div','quote-category-edit'),input=el('input');input.value=category;input.maxLength=80;input.setAttribute('aria-label',category+'のカテゴリ名');
  const rename=btn('名前変更','',()=>{if(busy)return;try{const n=checkQuoteCategory(data,input.value,category);if(n===category)return;change(()=>{renameQuoteCategory(data,category,n);if(adminQuoteFilter===category)adminQuoteFilter=n;});}catch(e){status(e.message,'error');}});
  const remove=btn('削除','danger',()=>askAction('見積もりカテゴリを削除しますか？',category+'の項目は削除せず、未分類へ移動します。',()=>{
   try{change(()=>{removeQuoteCategory(data,category);if(adminQuoteFilter===category)adminQuoteFilter='';});}catch(e){status(e.message,'error');}
  }));
  box.append(input,rename,remove);for(const e of box.querySelectorAll('input,button'))e.disabled=busy;box.prepend(quoteOrderControls(box,'category','',categoryIndex,quoteCategoryNames(data).length,category));categoryRoot.append(box);
 }
 renderQuoteNav('adminQuoteCategoryNav',adminQuoteFilter,value=>{if(busy)return;adminQuoteFilter=value;renderAdminQuote();},true);
 const entries=orderedQuoteEntries(data,adminQuoteFilter);
 if(!entries.length)root.append(el('p','empty','このカテゴリに見積もり項目はまだ登録されていません。'));
 let lastCategory=null;
 for(const {item:row,index:i} of entries){
  const category=quoteItemCategory(row),siblings=quoteCatalogEntries(data,category),index=siblings.findIndex(entry=>entry.item===row);
  if(category!==lastCategory){root.append(el('h4','quote-admin-group-heading',category||'未分類'));lastCategory=category;}
  const box=el('div','quote-admin-row'),categoryLabel=el('label','quote-admin-category','カテゴリ'),select=el('select');
  const unc=el('option','','未分類');unc.value='';select.append(unc);
  for(const n of quoteCategoryNames(data)){const option=el('option','',n);option.value=n;select.append(option);}
  select.value=quoteItemCategory(row);select.onchange=()=>change(()=>{if(select.value)row.category=select.value;else delete row.category;});
  categoryLabel.append(select);
  const name=field('項目名',row.name,v=>row.name=v),price=field('単価（円）',row.price,v=>row.price=v);
  price.querySelector('input').inputMode='numeric';
  box.append(categoryLabel,name,price,del('削除',()=>data.quoteCatalog.splice(i,1),()=>row.name||'未入力の項目','見積もり項目を削除'),quoteHighlightField(row,box));
  for(const e of box.querySelectorAll('input,button,select'))e.disabled=busy;box.prepend(quoteOrderControls(box,'item',category,index,siblings.length,row.name||'未入力の項目'));root.append(box);
 }
}
function addQuoteCategory(){
 if(busy||!data)return;
 try{const input=$('newQuoteCategory'),n=checkQuoteCategory(data,input.value);change(()=>{(data.quoteCategories??=[]).push(n);adminQuoteFilter=n;});input.value='';}
 catch(e){status(e.message,'error');}
}
function admin(){
 const host=location.hostname.endsWith('.github.io')?location.hostname.slice(0,-10):'',repo=location.pathname.split('/').filter(Boolean)[0]||(host?host+'.github.io':'');
 for(const [id,def] of [['token',''],['owner',host],['repo',repo]]){
  $(id).value=storageGet(id)||def;$(id).oninput=()=>{closeConfirmation();storageSet(id,$(id).value.trim());};
 }
 editTarget=siteTarget()||currentTarget();
 const draft=readDraft(currentTarget());
 if(draft){data=draft.data;baseline=draft.base;editTarget=draft.target;status('未公開の下書きを復元しました。','success');}
 $('deleteToken').onclick=()=>{askAction('ブラウザからトークンを削除しますか？','GitHub上のトークンは失効しません。',()=>{$('token').value='';if(storageSet('token',''))status('ブラウザからトークンを削除しました。GitHub側では失効していません。','success');});$('actionConfirm').scrollIntoView({block:'nearest'});};
 $('confirmAction').onclick=runAction;$('cancelAction').onclick=()=>{const anchor=confirmationInvoker;closeAction();status('操作をキャンセルしました。');anchor?.focus();};
 $('latest').onclick=()=>{closeConfirmation();return latest(false);};$('publish').onclick=publish;$('export').onclick=exportJSON;
 $('confirmPublish').onclick=executePublish;$('cancelPublish').onclick=()=>{const anchor=confirmationInvoker;closeConfirmation();status('公開をキャンセルしました。編集中の内容は保持されています。');anchor?.focus();};
 $('checkPages').onclick=()=>checkPublished();
 $('adminExtraCode').oninput=()=>{if(busy||!data)return;data.extraCode=$('adminExtraCode').value;edited();};
 $('adminQuoteAdd').onclick=()=>{if(!busy&&data)change(()=>{(data.quoteCatalog??=[]).push({name:'',price:'',...(adminQuoteFilter?{category:adminQuoteFilter}:{})});});};
 $('addQuoteCategory').onclick=addQuoteCategory;
 $('newQuoteCategory').addEventListener('keydown',e=>{if(e.key==='Enter'&&!e.isComposing){e.preventDefault();addQuoteCategory();}});
 $('registerMaterial').onclick=registerMaterial;
 $('newMaterialName').addEventListener('keydown',e=>{if(e.key==='Enter'){e.preventDefault();registerMaterial();}});
 $('addCategory').onclick=()=>addAdminCategory('normal');
 $('addHiddenCategory').onclick=()=>addAdminCategory('hidden');
 for(const button of $('adminTabs').querySelectorAll('button'))button.onclick=()=>switchAdminTab(button.dataset.adminTab);
 initOCR();editor();
 if($('token').value.trim())latest(true);
}
async function init(){
 const isAdmin=!BLACK_ONLY&&location.hash==='#admin';
 if(isAdmin){const template=$('adminTemplate');template.replaceWith(template.content.cloneNode(true));}
 if(BLACK_ONLY){
  document.body.classList.add('black-only');
  document.title='黒市民専用計算機';
  $('siteFavicon').href='tab-black-v1.svg';
  setupBlackCompactHeader();
 }
 try{
  const result=await loadWithSource();data=result.data;baseline=snapshot(data);notice('load','');if(!isAdmin)sourceMessage(result);
 }catch{notice('load','レシピの読み込みに失敗しました。Pagesの公開状況・recipes.jsonをご確認ください。','error');}
 if(isAdmin){$('admin').hidden=false;admin();return;}
 $('publicTabs').hidden=false;
 if(!BLACK_ONLY)initQuote();
 if(data){
  $('viewer').hidden=false;
  initViewerControls();
  $('hiddenCraftView').onclick=()=>setHiddenWorkspaceView('craft');
  $('hiddenToolsView').onclick=()=>setHiddenWorkspaceView('tools');
  $('hiddenInventoryView').onclick=()=>setHiddenWorkspaceView('inventory');
  $('hiddenTeamView').onclick=()=>setHiddenWorkspaceView('team');
  $('laborAvailable').oninput=()=>{
   const input=$('laborAvailable');stockFieldValue(input);
   const available=stockAmount(input.value);
   input.setAttribute('aria-invalid',String(available===null));
    if(BLACK_ONLY)$('blackLaborDisclosure').querySelector('.black-labor-current').textContent=available>0n?' '+fmt(available):'';
   renderCraftLabor(inputs.some(entry=>entry.q>0));refreshStockLabor?.();scheduleMaterialFit();
  };
  if(BLACK_ONLY){
   // The dedicated public link is independent of the optional main-page passphrase.
   extraUnlocked=true;modeButtons();
  }else initExtra();
  $('refreshRecipes').onclick=()=>refreshViewer();
  $('copy').onclick=copy;$('reset').onclick=()=>{for(const i of inputs)i.update(0);};
  viewer();
  watchPublishedRecipes();
 }
 if(!BLACK_ONLY)showPublicTab('craft');
 else $('publicRecipeRefresh').hidden=!data;
}
window.addEventListener('hashchange',()=>location.reload());init();
