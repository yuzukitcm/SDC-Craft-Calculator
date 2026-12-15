'use strict';
let started=false;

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

const normalize=s=>String(s||'').normalize('NFKC').replace(/\s+/g,'').toLowerCase();
function canvas(w,h){const c=document.createElement('canvas');c.width=Math.max(1,Math.round(w));c.height=Math.max(1,Math.round(h));return c;}
function section(source,x,y,w,h,variant='soft',pad=12){
 x=Math.max(0,Math.round(x));y=Math.max(0,Math.round(y));w=Math.max(1,Math.min(source.width-x,Math.round(w)));h=Math.max(1,Math.min(source.height-y,Math.round(h)));
 const c=canvas(w+pad*2,h+pad*2),ctx=c.getContext('2d',{willReadFrequently:true});ctx.fillStyle='#fff';ctx.fillRect(0,0,c.width,c.height);ctx.drawImage(source,x,y,w,h,pad,pad,w,h);
 const p=ctx.getImageData(pad,pad,w,h),d=p.data;
 for(let i=0;i<d.length;i+=4){
  const peak=Math.max(d[i],d[i+1],d[i+2]);let v;
  if(variant==='soft')v=255-Math.min(255,Math.max(0,(peak-29)*255/88));
  else if(variant==='hard')v=peak>65?0:255;
  else v=255-Math.min(255,Math.max(0,(peak-48)*255/115));
  d[i]=d[i+1]=d[i+2]=v;d[i+3]=255;
 }
 ctx.putImageData(p,pad,pad);return c;
}
// 左右の文字を別々に検出。素材名の行があれば、数字のOCRに失敗しても候補を残す。
function textBands(source,x0,x1,kind){
 const w=source.width,h=source.height,x=Math.round(w*x0),cw=Math.max(1,Math.round(w*x1)-x);
 const d=source.getContext('2d',{willReadFrequently:true}).getImageData(x,0,cw,h).data;
 const spans=[];let start=-1,last=-1;
 const gap=Math.max(2,Math.round(w*.006)),min=Math.max(2,Math.round(w*.003));
 for(let y=0;y<h;y++){
  let count=0;
  for(let i=0;i<cw;i++){const k=(y*cw+i)*4,r=d[k],g=d[k+1],b=d[k+2],peak=Math.max(r,g,b),low=Math.min(r,g,b);
   if(kind==='name'?(peak>65&&peak-low<48):(peak>58&&(r-g>14||peak-low<42)))count++;
  }
  if(count>=min&&count<cw*.70){
   if(start<0||y-last>gap){if(start>=0)spans.push([start,last]);start=y;}last=y;
  }
 }
 if(start>=0)spans.push([start,last]);
 return spans.filter(([a,b])=>b-a+1>=Math.max(3,w*.009)&&b-a+1<=Math.max(15,w*.085)).slice(0,30);
}
function combineBands(names,nums,w){
 const out=names.map(([a,b])=>({a,b,name:true,num:false}));
 for(const [a,b] of nums){
  const center=(a+b)/2;const hit=out.find(r=>Math.abs((r.a+r.b)/2-center)<w*.04);
  if(hit){hit.a=Math.min(hit.a,a);hit.b=Math.max(hit.b,b);hit.num=true;}
  else out.push({a,b,name:false,num:true});
 }
 return out.sort((a,b)=>a.a-b.a).slice(0,30);
}
function numberPair(text){
 const cleaned=String(text||'').normalize('NFKC').replace(/\s+/g,'').replace(/,/g,'');
 const m=cleaned.match(/^(\d{1,6})\/(\d{1,6})$/);
 return m&&Number(m[2])>0?{owned:Number(m[1]),amount:Number(m[2]),text:cleaned}:null;
}
function choosePair(a,b){
 if(a&&b&&a.amount!==b.amount)return {amount:null,note:'必要数の読み取りが一致しません。画像で確認してください。'};
 if(a||b)return {amount:(a||b).amount,note:(!a||!b)?'必要数は1方式のみで認識。画像と照合してください。':''};
 return {amount:null,note:'必要数を読み取れませんでした。'};
}
function editDistance(a,b){let row=Array.from({length:b.length+1},(_,i)=>i);for(let i=0;i<a.length;i++){const n=[i+1];for(let j=0;j<b.length;j++)n.push(Math.min(n[j]+1,row[j+1]+1,row[j]+(a[i]===b[j]?0:1)));row=n;}return row[b.length];}
function nameResult(results,known){
 const exact=new Map(known.map(n=>[normalize(n),n]));
 const names=results.flatMap(r=>{
  const text=String(r.text||'').normalize('NFKC').replace(/\r?\n/g,' ').trim().replace(/^[・●○▪■\s-]+/,'').trim();
  const jp=text.match(/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}ー][\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}ー\s]+/gu)||[];
  return [...new Set([text,...jp.map(s=>s.trim())])].map(text=>({text,confidence:Number(r.confidence)||0}));
 }).filter(r=>/[\p{L}]/u.test(r.text)&&!/所持|労働|素材不足|^素材$|^必要数$/.test(r.text));
 const matches=[...new Set(names.map(n=>exact.get(normalize(n.text))).filter(Boolean))];
 if(matches.length===1)return {name:matches[0],note:'',exact:true};
 if(matches.length>1)return {name:'',note:'素材名の候補が一致しません：'+matches.join(' / ')};
 names.sort((a,b)=>b.confidence-a.confidence);
 if(!names.length)return {name:'',note:'素材名を確認してください。'};
 const near=[...new Set(names.map(n=>matchRegisteredName(n.text,known)).filter(m=>m.kind==='near').map(m=>m.name))];
 if(near.length===1)return {name:near[0],note:'登録済み名称との類似照合。画像で確認してください。'};
 if(near.length>1)return {name:'',note:'登録済み候補が一致しません：'+near.join(' / ')};
 const raw=names[0].text,match=matchRegisteredName(raw,known);
 return {name:raw,note:'未照合の名称（画像で確認）'+(match.suggestions.length?'。登録済み候補：'+match.suggestions.join(' / '):'')};
}
function reconcileOutputName(output,header,known){
 // An exact, independent heading can correct a small kana prefix read from the output icon.
 // Do not replace a registered output or substitute an unrelated heading for a new part.
 if(!output.name||!header.exact||known.includes(output.name))return output;
 const raw=normalize(output.name), name=normalize(header.name);
 const prefix=raw.endsWith(name)?raw.slice(0,raw.length-name.length):'';
 if(name.length<3||!/^\p{Script=Katakana}{1,2}$/u.test(prefix))return output;
 return {name:header.name,note:'出力欄は「'+output.name+'」。登録済みの見出しと照合しました。画像と照合してください。'};
}
window.addEventListener('message',async e=>{
 if(started||e.source!==parent||e.data?.kind!=='sdc-ocr-start')return;
 started=true;const {job,bytes,partBytes,headerBytes,type,mode,tightCrop}=e.data;
 const known=Array.isArray(e.data.known)?e.data.known.filter(n=>typeof n==='string').slice(0,2000):[];
 let partName='',partNote='';
 const send=(kind,extra={})=>parent.postMessage({kind,job,...(kind==='sdc-ocr-result'?{partName,partNote}:{}),...extra},e.origin);
 let worker,image;let stage='OCRエンジンを読み込んでいます…',structured=false;
 try{
  if(!globalThis.Tesseract)throw Error('OCR library unavailable');
  worker=await Tesseract.createWorker(['jpn','eng'],1,{workerPath:'https://cdn.jsdelivr.net/npm/tesseract.js@6.0.1/dist/worker.min.js',corePath:'https://cdn.jsdelivr.net/npm/tesseract.js-core@6.0.0',cacheMethod:'none',logger:m=>{if(!structured)send('sdc-ocr-progress',{stage,progress:m.progress});}});
  const read=async(c,psm,whitelist='')=>{await worker.setParameters({tessedit_pageseg_mode:String(psm),tessedit_char_whitelist:whitelist,preserve_interword_spaces:'1',user_defined_dpi:'300'});return (await worker.recognize(c)).data;};
  const partKnown=Array.isArray(e.data.knownParts)?e.data.knownParts.filter(n=>typeof n==='string'&&n!=='新しいパーツ').slice(0,2000):[];
  async function readPartRegion(buffer){
   if(!buffer)return {name:'',note:''};
   const bitmap=await createImageBitmap(new Blob([buffer],{type:'image/png'}));
   try{
    const pc=canvas(bitmap.width,bitmap.height);pc.getContext('2d').drawImage(bitmap,0,0);
    const results=[];
    for(const [variant,psm] of [['soft',7],['contrast',7],['hard',8],['soft',13]]){
     const result=await read(section(pc,0,0,pc.width,pc.height,variant,20),psm);
     result.text=String(result.text||'').replace(/(?:[×xX]\s*\d+)\s*$/,'').trim();
     results.push(result);
    }
    return nameResult(results,partKnown);
   }finally{bitmap.close();}
  }
  if(partBytes||headerBytes){
   stage='出力アイテム名を読み取り中…';
   let output={name:'',note:''},header={name:'',note:''};
   try{output=await readPartRegion(partBytes);}catch{}
   if(headerBytes&&(!output.name||!partKnown.includes(output.name))){
    stage='レシピ見出しを照合中…';try{header=await readPartRegion(headerBytes);}catch{}
   }
   output=reconcileOutputName(output,header,partKnown);
   // 出力アイテム名が優先。見出しは出力名を認識できない場合だけ補助として使用。
   if(output.name){partName=output.name;partNote=output.note;if(header.name&&header.name!==output.name)partNote=[partNote,'見出し候補：'+header.name].filter(Boolean).join(' / ');}
   else if(header.name){partName=header.name;partNote='レシピ見出しから取得。出力アイテム名を確認してください。';}
   if(partName)send('sdc-ocr-part',{partName,partNote});
  }
  const file=new Blob([bytes],{type});
  if(mode!=='game'){stage='画像全体を読み取り中…';const result=await read(file,6);send('sdc-ocr-result',{text:result.text||''});return;}
  image=await createImageBitmap(file);const src=canvas(image.width,image.height),ctx=src.getContext('2d',{willReadFrequently:true});ctx.drawImage(image,0,0);
  const w=src.width,h=src.height,left=tightCrop?.005:.14,right=tightCrop?.78:.75,names=textBands(src,left,right-.08,'name'),nums=textBands(src,right,.985,'number'),bands=combineBands(names,nums,w),rows=[],raw=[];
  structured=true;
  for(const [i,{a,b,name:hasName,num:hasNum}] of bands.entries()){
   send('sdc-ocr-progress',{stage:'素材行 '+(i+1)+' / '+bands.length+' を照合中…',progress:i/Math.max(1,bands.length)});
   const height=b-a+1,padding=Math.max(4,Math.round(height*.26)),y=Math.max(0,a-padding),rh=Math.min(h-y,height+padding*2);
   const n1=await read(section(src,w*right,y,w*(.99-right),rh,'soft'),7,'0123456789/,');
   const n2=await read(section(src,w*right,y,w*(.99-right),rh,'hard'),7,'0123456789/,');
   const p1=numberPair(n1.text),p2=numberPair(n2.text);
   // 見出し・罫線は数字の比がない場合に候補にしない。片方で比を認識した行は確認対象。
   if(!p1&&!p2&&!hasName)continue;
   let count=choosePair(p1,p2);
   if(!p1&&!p2){
    const n3=await read(section(src,w*right,y,w*(.99-right),rh,'contrast'),8,'0123456789/,');
    const p3=numberPair(n3.text);if(p3)count={amount:p3.amount,note:'別方式で必要数を認識。画像と照合してください。'};
    else {
     const ambiguous=[n1.text,n2.text,n3.text].map(t=>String(t||'').normalize('NFKC').replace(/\s+/g,'').match(/^07([1-9]\d{0,4})$/)?.[1]).filter(Boolean);
     if(ambiguous.length>=2&&new Set(ambiguous).size===1)count={amount:Number(ambiguous[0]),note:'「/」が7と認識された可能性。必要数を必ず確認してください。'};
    }
   }
   const leftY=Math.max(0,a-Math.round(height*.5)),leftH=Math.min(h-leftY,height+Math.round(height*1.0));
   const name1=await read(section(src,w*left,leftY,w*(right-left-.08),leftH,'soft'),7);
   const name2=await read(section(src,w*left,leftY,w*(right-left-.08),leftH,'contrast'),7);
   let n=nameResult([name1,name2],known);
   if(!known.includes(n.name)){
    const name3=await read(section(src,w*left,leftY,w*(right-left-.08),leftH,'hard'),7);
    n=nameResult([name1,name2,name3],known);
   }
   if(!p1&&!p2&&!n.name&&!hasNum)continue;
   raw.push((n.name||'（素材名不明）')+' '+(p1?.text||p2?.text||(count.amount?'?/ '+count.amount:'?')));
   rows.push({name:n.name,amount:count.amount,note:[n.note,count.note].filter(Boolean).join(' / ')});
  }
  // 全欄OCRも行い、数字行検出で取りこぼした可能性を利用者に通知する。
  structured=false;stage='素材欄全体と照合中…';
  const full=await read(section(src,0,0,w,h,'soft'),6);
  if(rows.length){
   const fullCount=(String(full.text||'').normalize('NFKC').match(/\d+\s*\/\s*\d+/g)||[]).length;
   send('sdc-ocr-result',{rows,text:raw.join('\n')+'\n\n--- 素材欄全体の認識 ---\n'+String(full.text||''),warning:fullCount>rows.length?'全欄OCRに追加の数値が見つかりました。素材の取りこぼしがないか画像と照合してください。':'素材行ごとに認識しました。すべての素材と個数を確認してください。'});
  }else{
   const fallback=await read(section(src,0,0,w,h,'contrast'),11);
   const score=t=>(String(t||'').normalize('NFKC').match(/\d+\s*\/\s*\d+/g)||[]).length;
   send('sdc-ocr-result',{text:score(fallback.text)>score(full.text)?fallback.text:full.text});
  }
 }catch(err){send('sdc-ocr-error');}finally{if(image)image.close();if(worker)await worker.terminate();}
});