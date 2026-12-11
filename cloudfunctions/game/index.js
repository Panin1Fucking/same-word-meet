const cloud = require('wx-server-sdk');
const crypto = require('crypto');
cloud.init({env:cloud.DYNAMIC_CURRENT_ENV});
const db=cloud.database();
const collection='word_meet_rooms';
function clean(value,max){return typeof value==='string'?value.trim().normalize('NFC').slice(0,max):'';}
function view(r,uid){return{code:r._id,theme:r.theme,seconds:r.seconds,players:r.members.length,status:r.status,round:r.round,deadline:r.status==='playing'?r.deadline:0,submitted:Object.prototype.hasOwnProperty.call(r.pending,uid),opponentSubmitted:r.members.some(id=>id!==uid&&Object.prototype.hasOwnProperty.call(r.pending,id)),history:r.history,match:r.match||'',serverTime:Date.now()};}
exports.main=async(event)=>{
  const uid=cloud.getWXContext().OPENID;
  if(!uid)return{error:'请在微信中登录后使用'};
  try{
    if(event.action==='create'){
      const theme=clean(event.theme,20);const seconds=[0,30,60].includes(event.seconds)?event.seconds:0;
      if(theme)await checkText(theme,uid);
      for(let attempt=0;attempt<5;attempt++){
        const code=String(crypto.randomInt(100000,1000000));
        const r={_id:code,theme,seconds,members:[uid],status:'waiting',round:1,deadline:0,pending:{},history:[],createdAt:Date.now()};
        try { await db.collection(collection).add({data:r}); return view(r,uid); }
        catch(error) { if(!/duplicate|already exist|E11000/i.test(error.message || ''))throw error; }
      }
      throw new Error('创建繁忙，请重试');
    }
    if(!['join','get','submit'].includes(event.action))throw new Error('不支持的操作');
    if(!/^\d{6}$/.test(event.code))throw new Error('房间码无效');
    const word=clean(event.word,20);
    if(event.action==='submit'){if(!word)throw new Error('请先写下一个词');await checkText(word,uid);}
    return await db.runTransaction(async tx=>{
      const ref=tx.collection(collection).doc(event.code);
      const snap=await ref.get();const r=snap.data;
      if(!r||Date.now()-r.createdAt>24*60*60*1000)throw new Error('房间不存在或已过期');
      let dirty=false;
      if(!r.members.includes(uid)){
        if(event.action!=='join')throw new Error('请先加入房间');
        if(r.members.length>=2||r.status!=='waiting')throw new Error('房间已满');
        r.members.push(uid);r.status='playing';r.deadline=r.seconds?Date.now()+r.seconds*1000:0;dirty=true;
      }
      if(r.status==='playing'&&r.deadline&&Date.now()>=r.deadline){r.status='timeout';r.pending={};dirty=true;}
      if(event.action==='submit'&&r.status==='playing'){
        if(event.round!==r.round)throw new Error('本轮已结束，请刷新后继续');
        if(!Object.prototype.hasOwnProperty.call(r.pending,uid)){
          r.pending[uid]=word;dirty=true;
          if(r.members.every(id=>Object.prototype.hasOwnProperty.call(r.pending,id))){
            const words=r.members.map(id=>r.pending[id]);r.history.push({round:r.round,words});r.pending={};
            if(words[0]===words[1]){r.status='success';r.match=words[0];}
            else if(r.history.length>=50){r.status='timeout';}
            else{r.round++;r.deadline=r.seconds?Date.now()+r.seconds*1000:0;}
          }
        }
      }
      if(dirty){const {_id,...data}=r;await ref.set({data});}
      return view(r,uid);
    });
  }catch(e){console.error(e);return{error:e.message && !e.message.includes('database')?e.message:'服务暂不可用，请检查云端配置'};}
};
async function checkText(content,openid){const result=await cloud.openapi.security.msgSecCheck({openid,scene:2,version:2,content});if(result.errCode || !result.result || result.result.suggest!=='pass')throw new Error('这个内容暂时无法使用，请换个词');}
