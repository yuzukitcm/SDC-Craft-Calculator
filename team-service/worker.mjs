const utf8=new TextEncoder();
const MAX_ROWS=1000, MAX_BODY=196608;
const goodText=(v,n)=>typeof v==='string'&&v.length>0&&v.length<=n&&!/[\u0000-\u001f\u007f]/u.test(v)&&v===v.trim();
const goodNumber=v=>typeof v==='string'&&/^[1-9][0-9]{0,31}$/.test(v);
const hex=b=>[...new Uint8Array(b)].map(v=>v.toString(16).padStart(2,'0')).join('');
const unhex=s=>Uint8Array.from(s.match(/../g)||[],v=>parseInt(v,16));
async function limitBody(request){
 const reader=request.body?.getReader();if(!reader)throw Error('body');
 let size=0;const chunks=[],decoder=new TextDecoder('utf-8',{fatal:true});
 for(;;){
  const {done,value}=await reader.read();if(done)break;
  size+=value.byteLength;if(size>MAX_BODY){await reader.cancel();throw Error('length');}
  chunks.push(decoder.decode(value,{stream:true}));
 }
 chunks.push(decoder.decode());return JSON.parse(chunks.join(''));
}
function validStock(rows){
 if(!Array.isArray(rows)||rows.length>MAX_ROWS)return false;
 const seen=new Set();
 for(const row of rows){
  if(!Array.isArray(row)||row.length!==2||!goodText(row[0],120)||!goodNumber(row[1])||seen.has(row[0]))return false;
  seen.add(row[0]);
 }
 return true;
}
async function hmac(secret){
 return crypto.subtle.importKey('raw',utf8.encode(secret),{name:'HMAC',hash:'SHA-256'},false,['sign','verify']);
}
const proof=(team,salt,pass)=>utf8.encode(JSON.stringify([team,salt,pass]));
export default {async fetch(request,env){
 const origin=request.headers.get('Origin');
 const headers={'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store','X-Content-Type-Options':'nosniff','Vary':'Origin'};
 if(origin&&origin===env.SITE_ORIGIN)Object.assign(headers,{'Access-Control-Allow-Origin':origin,'Access-Control-Allow-Methods':'POST, OPTIONS','Access-Control-Allow-Headers':'Content-Type'});
 const respond=(status,value)=>new Response(JSON.stringify(value),{status,headers});
 if(origin!==env.SITE_ORIGIN||new URL(request.url).pathname!=='/api/team')return respond(404,{error:'not_found'});
 if(request.method==='OPTIONS')return new Response(null,{status:204,headers});
 if(request.method!=='POST'||!/^application\/json(?:\s*;|$)/i.test(request.headers.get('Content-Type')||''))return respond(415,{error:'json'});
 try{
  if(!env.TEAM_PEPPER||env.TEAM_PEPPER.length<32||!env.IP_LIMIT||!env.TEAM_LIMIT)return respond(503,{error:'unavailable'});
  const ip=request.headers.get('CF-Connecting-IP')||'unknown';
  if(!(await env.IP_LIMIT.limit({key:ip})).success)return respond(429,{error:'limit'});
  let body;try{body=await limitBody(request);}catch{return respond(400,{error:'invalid'});}
  if(!body||typeof body.team!=='string'||body.team.length>128||typeof body.pass!=='string'||body.pass.length<12||body.pass.length>128)return respond(400,{error:'invalid'});
  const name=body.team.normalize('NFKC').trim().replace(/ +/g,' ');
  const team=name.toLowerCase();
  if(!goodText(name,48)||!['create','read','save','deposit'].includes(body.action))return respond(400,{error:'invalid'});
  if(!(await env.TEAM_LIMIT.limit({key:body.action==='create'?'create:'+ip:'team:'+team})).success)return respond(429,{error:'limit'});
  const key=await hmac(env.TEAM_PEPPER), db=env.DB;
  const get=()=>db.prepare('SELECT * FROM teams WHERE team_key=?').bind(team).first();
  const pack=row=>({name:row.team_name,revision:row.revision,stock:JSON.parse(row.inventory)});
  if(body.action==='create'){
   const salt=hex(crypto.getRandomValues(new Uint8Array(16)));
   const signature=hex(await crypto.subtle.sign('HMAC',key,proof(team,salt,body.pass)));
   const result=await db.prepare('INSERT OR IGNORE INTO teams(team_key,team_name,salt,signature) VALUES(?,?,?,?)').bind(team,name,salt,signature).run();
   return result.meta.changes?respond(201,{name,revision:0,stock:[]}):respond(409,{error:'exists'});
  }
  let row=await get();
  if(!row||!await crypto.subtle.verify('HMAC',key,unhex(row.signature),proof(team,row.salt,body.pass)))return respond(401,{error:'auth'});
  if(body.action==='read')return respond(200,pack(row));
  if(body.action==='save'){
   if(!Number.isSafeInteger(body.revision)||body.revision<0||!validStock(body.stock))return respond(400,{error:'invalid'});
   const result=await db.prepare('UPDATE teams SET inventory=?,revision=revision+1 WHERE team_key=? AND revision=?').bind(JSON.stringify(body.stock),team,body.revision).run();
   return result.meta.changes?respond(200,{name:row.team_name,revision:body.revision+1,stock:body.stock}):respond(409,{error:'stale'});
  }
  const {id,material,quantity}=body;
  if(typeof id!=='string'||!/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(id)||!goodText(material,120)||!goodNumber(quantity))return respond(400,{error:'invalid'});
  for(let i=0;i<3;i++){
   const saved=await db.prepare('SELECT material,quantity FROM deposits WHERE team_key=? AND id=?').bind(team,id).first();
   if(saved)return saved.material===material&&saved.quantity===quantity?respond(200,pack(await get())):respond(409,{error:'id'});
   const stock=new Map(JSON.parse(row.inventory));const total=String(BigInt(stock.get(material)||'0')+BigInt(quantity));
   stock.set(material,total);
   const entries=[...stock];
   if(!validStock(entries))return respond(400,{error:'capacity'});
   const payload=JSON.stringify(entries);
   const result=await db.prepare('INSERT OR IGNORE INTO deposits(team_key,id,material,quantity,base_revision,next_inventory) SELECT team_key,?,?,?,revision,? FROM teams WHERE team_key=? AND revision=?').bind(id,material,quantity,payload,team,row.revision).run();
   if(result.meta.changes)return respond(200,{name:row.team_name,revision:row.revision+1,stock:entries});
   row=await get();
  }
  return respond(409,{error:'stale'});
 }catch{return respond(503,{error:'unavailable'});}
}};
