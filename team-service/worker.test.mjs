import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {DatabaseSync} from 'node:sqlite';
import {test} from 'node:test';
import worker from './worker.mjs';
test('bounded auth, free-plan traffic, concurrency and idempotent deposits',async()=>{
 const sqlite=new DatabaseSync(':memory:');
 sqlite.exec(readFileSync(new URL('./schema.sql',import.meta.url),'utf8'));
 let reads=0,writes=0,authCalls=0,ipAllowed=true;
 const DB={prepare(sql){return {bind(...args){
  const q=sqlite.prepare(sql);
  return {first:async()=>{reads++;return q.get(...args)||null;},run:async()=>{writes++;return {meta:q.run(...args)};}};
 }};}};
 const env={DB,SITE_ORIGIN:'https://calculator.test',TEAM_PEPPER:'local-test-not-a-secret-'.repeat(3),
  IP_LIMIT:{limit:async()=>({success:ipAllowed})},
  AUTH_LIMIT:{limit:async()=>({success:++authCalls<=3})}};
 const send=async(body,method='POST',origin=env.SITE_ORIGIN)=>{
  const r=await worker.fetch(new Request('https://test-worker.test/api/team',{method,headers:{Origin:origin,'Content-Type':'application/json'},...(method==='POST'&&{body:JSON.stringify(body)})}),env);
  return {status:r.status,head:r.headers,body:r.status===204?null:await r.json()};
 };
 const preflight=await send(null,'OPTIONS');assert.equal(preflight.status,204);
 assert.equal(preflight.head.get('Access-Control-Max-Age'),'600');assert.equal(authCalls,0);assert.equal(reads,0);
 assert.equal((await send({action:'read'},'POST','https://wrong.test')).status,404);
 assert.equal((await send({action:'create',team:'一文字QA',pass:'🔑'})).status,400);
 assert.equal((await send({action:'join',team:'一文字QA',pass:'あ'})).status,400);
 assert.equal(authCalls,0);
 const credentials={team:'無料QA',pass:'あ🔑'};
 const created=await send({action:'create',...credentials});assert.equal(created.status,201);
 assert.equal((await send({action:'join',...credentials,pass:'あ🔒'})).status,401);
 const joined=await send({action:'join',...credentials});assert.equal(joined.status,200);
 const token=joined.body.token;
 const limited=await send({action:'join',...credentials});assert.equal(limited.status,429);assert.equal(limited.head.get('Retry-After'),'60');
 const beforeInvalid=reads;
 const wrong=token.replace(/.$/,c=>c==='a'?'b':'a');
 assert.equal((await send({action:'read',token:wrong})).body.error,'expired');assert.equal(reads,beforeInvalid);
 for(let i=0;i<30;i++)assert.equal((await send({action:'read',token})).status,200);
 assert.equal(authCalls,4);
 const noOpWrites=writes;
 assert.equal((await send({action:'save',token,revision:0,stock:[]})).status,200);assert.equal(writes,noOpWrites);
 const saved=await send({action:'save',token,revision:0,stock:[['電子基板','3']]});assert.equal(saved.body.revision,1);
 assert.equal((await send({action:'save',token,revision:0,stock:[]})).status,409);
 const deposit={action:'deposit',token,id:crypto.randomUUID(),material:'電子基板',quantity:'12'};
 assert.deepEqual((await send(deposit)).body.stock,[['電子基板','15']]);
 const unchanged=writes;assert.deepEqual((await send(deposit)).body.stock,[['電子基板','15']]);assert.equal(writes,unchanged);
 authCalls=0;
 const longPass={team:'従来QA',pass:'PrivateTestingPassphrase1234'};
 assert.equal((await send({action:'create',...longPass})).status,201);
 assert.equal((await send({action:'join',...longPass})).status,200);
 ipAllowed=false;assert.equal((await send({action:'read',token})).status,429);
});
