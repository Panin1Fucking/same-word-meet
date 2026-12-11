// Local contract tests; cloud platform behavior still requires two-account testing.
const {test}=require('node:test');
const assert=require('node:assert/strict');
const vm=require('node:vm');
const fs=require('node:fs');
function setup(){
  const rooms=new Map();let user='alice';let now=1000000;
  const clone=v=>JSON.parse(JSON.stringify(v));
  const collection={
    async add({data}){if(rooms.has(data._id))throw Error('duplicate');rooms.set(data._id,clone(data));},
    doc(id){return{async get(){return{data:rooms.has(id)?clone(rooms.get(id)):null};},async set({data}){rooms.set(id,{...clone(data),_id:id});}}}
  };
  const db={collection:()=>collection,runTransaction:fn=>fn(db)};
  const cloud={init(){},database:()=>db,getWXContext:()=>({OPENID:user}),openapi:{security:{msgSecCheck:async()=>({result:{suggest:'pass'}})}}};
  const context={require:name=>name==='wx-server-sdk'?cloud:require(name),exports:{},Date:{now:()=>now},console:{error(){}}};
  vm.runInNewContext(fs.readFileSync(require.resolve('../cloudfunctions/game/index.js'),'utf8'),context);
  return{call:async(uid,event)=>{user=uid;return clone(await context.exports.main(event));},advance:ms=>{now+=ms;}};
}
test('two-player rounds protect words, reject outsiders and converge',async()=>{
  const s=setup();const r=await s.call('alice',{action:'create',theme:'夏天',seconds:0});assert.equal(r.status,'waiting');
  assert.equal((await s.call('bob',{action:'join',code:r.code})).status,'playing');
  assert.ok((await s.call('charlie',{action:'join',code:r.code})).error);
  const first=await s.call('alice',{action:'submit',code:r.code,round:1,word:'海浪'});assert.equal(first.submitted,true);assert.equal(first.history.length,0);assert.equal(JSON.stringify(first).includes('海浪'),false);
  await s.call('alice',{action:'submit',code:r.code,round:1,word:'覆盖'});
  const other=await s.call('bob',{action:'get',code:r.code});assert.equal(other.opponentSubmitted,true);assert.equal(JSON.stringify(other).includes('海浪'),false);
  const second=await s.call('bob',{action:'submit',code:r.code,round:1,word:'晚风'});assert.deepEqual(second.history[0].words,['海浪','晚风']);assert.equal(second.round,2);
  assert.ok((await s.call('alice',{action:'submit',code:r.code,round:1,word:'过期'})).error);
  await s.call('alice',{action:'submit',code:r.code,round:2,word:' 夏天 '});
  const end=await s.call('bob',{action:'submit',code:r.code,round:2,word:'夏天'});assert.equal(end.status,'success');assert.equal(end.match,'夏天');
});
test('server deadline ends round and hides unpaired word',async()=>{
  const s=setup();const r=await s.call('alice',{action:'create',seconds:30});await s.call('bob',{action:'join',code:r.code});
  await s.call('alice',{action:'submit',code:r.code,round:1,word:'秘密'});s.advance(30001);
  const end=await s.call('bob',{action:'submit',code:r.code,round:1,word:'秘密'});assert.equal(end.status,'timeout');assert.equal(end.history.length,0);assert.equal(JSON.stringify(end).includes('秘密'),false);
  s.advance(24*60*60*1000);assert.ok((await s.call('alice',{action:'get',code:r.code})).error);
});
