'use strict';
let started=false;
window.addEventListener('message',async e=>{
 if(started||e.source!==parent||e.data?.kind!=='sdc-ocr-start')return;
 started=true;const {job,bytes,type}=e.data;
 const send=(kind,extra={})=>parent.postMessage({kind,job,...extra},e.origin);
 let worker;
 try{
  if(!globalThis.Tesseract)throw Error('OCR library unavailable');
  worker=await Tesseract.createWorker(['jpn','eng'],1,{
   workerPath:'https://cdn.jsdelivr.net/npm/tesseract.js@6.0.1/dist/worker.min.js',
   corePath:'https://cdn.jsdelivr.net/npm/tesseract.js-core@6.0.0',
   cacheMethod:'none',
   logger:m=>send('sdc-ocr-progress',{progress:m.progress}),
   errorHandler:()=>send('sdc-ocr-error')
  });
  await worker.setParameters({tessedit_pageseg_mode:'11',preserve_interword_spaces:'1'});
  const result=await worker.recognize(new Blob([bytes],{type}));
  send('sdc-ocr-result',{text:result.data.text||''});
 }catch{send('sdc-ocr-error');}finally{if(worker)await worker.terminate();}
});