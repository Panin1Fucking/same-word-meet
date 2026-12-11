Page({
  data: { theme: '', seconds: 0, joinCode: '', word: '', room: null, busy: false, remaining: 0, cardHeight: 700, timers: [{label:'不限时',value:0},{label:'30 秒',value:30},{label:'60 秒',value:60}] },
  onLoad(query) { if (query.room) { this.setData({joinCode:query.room}); this.joinRoom(); } },
  onShow() { if (this.data.room) this.startPolling(); },
  onHide() { this.stopPolling(); },
  onUnload() { this.stopPolling(); },
  onTheme(e) { this.setData({theme:e.detail.value}); },
  onTimer(e) { this.setData({seconds:Number(e.currentTarget.dataset.value)}); },
  onCode(e) { this.setData({joinCode:e.detail.value.replace(/\D/g,'')}); },
  onWord(e) { this.setData({word:e.detail.value}); },
  async api(action, extra = {}) {
    const env = getApp().globalData.cloudEnv;
    const response = await wx.cloud.callFunction({name:'game',data:{action,...extra},...(env ? {config:{env}} : {})});
    if (!response.result || response.result.error) throw new Error(response.result ? response.result.error : '服务暂不可用');
    return response.result;
  },
  showError(error) { wx.showToast({title:error.message || '连接失败，请稍后重试',icon:'none',duration:3000}); },
  async createRoom() {
    if(this.data.busy)return;
    this.setData({busy:true});
    try { this.applyRoom(await this.api('create',{theme:this.data.theme,seconds:this.data.seconds})); this.startPolling(); }
    catch(e){this.showError(e);}finally{this.setData({busy:false});}
  },
  async joinRoom() {
    if(this.data.busy)return;
    if(!/^\d{6}$/.test(this.data.joinCode))return wx.showToast({title:'请输入 6 位房间码',icon:'none'});
    this.setData({busy:true});
    try {this.applyRoom(await this.api('join',{code:this.data.joinCode}));this.startPolling();}
    catch(e){this.showError(e);}finally{this.setData({busy:false});}
  },
  applyRoom(room) {
    const previous=this.data.room;
    const changed=!previous || previous.round !== room.round;
    this.setData({room,lastWords:room.history.length ? room.history[room.history.length-1].words : [],...(changed ? {word:''} : {})});
    this.tick();
    if(room.status==='success'||room.status==='timeout')this.stopPolling();
  },
  tick(){const r=this.data.room;if(r && r.deadline)this.setData({remaining:Math.max(0,Math.ceil((r.deadline-(Date.now()+(this.clockOffset||0)))/1000))});},
  startPolling(){this.stopPolling();this.refresh();this.poll=setInterval(()=>this.refresh(),2000);this.ticker=setInterval(()=>this.tick(),1000);},
  stopPolling(){clearInterval(this.poll);clearInterval(this.ticker);},
  async refresh(){if(this.fetching||!this.data.room)return;this.fetching=true;const code=this.data.room.code;try{const r=await this.api('get',{code});if(this.data.room && this.data.room.code===code){this.clockOffset=r.serverTime-Date.now();this.applyRoom(r);}}catch(e){if(!this.pollErrorShown){this.showError(e);this.pollErrorShown=true;}}finally{this.fetching=false;}},
  async submitWord(){
    const room=this.data.room;if(!room||this.data.busy||room.submitted||!this.data.word.trim())return;
    this.setData({busy:true});try{this.applyRoom(await this.api('submit',{code:room.code,round:room.round,word:this.data.word}));}catch(e){this.showError(e);}finally{this.setData({busy:false});}
  },
  copyCode(){wx.setClipboardData({data:this.data.room.code});},
  goHome(){this.stopPolling();this.setData({room:null,word:''});},
  onShareAppMessage(){const r=this.data.room;const active=r&&(r.status==='waiting'||r.status==='playing');return{title:active?'来「同词相遇」，看看我们几轮能想到一起': '同词相遇：从两个念头，走向同一个词',path:active?'/pages/index/index?room='+r.code:'/pages/index/index'};},
  makeCard(){
    const r=this.data.room;const height=420+r.history.length*64;
    this.setData({cardHeight:height},()=>{
      const ctx=wx.createCanvasContext('trail',this);ctx.setFillStyle('#f6f3eb');ctx.fillRect(0,0,600,height);ctx.setFillStyle('#345845');ctx.setFontSize(42);ctx.fillText('同词相遇。',44,76);ctx.setFontSize(18);ctx.fillText(r.status==='success'?'经过 '+r.history.length+' 轮，我们想到了一起。':'这次的联想，留给下次继续。',44,120);
      r.history.forEach((row,i)=>{const y=180+i*64;ctx.setFillStyle('#8b9689');ctx.setFontSize(16);ctx.fillText(String(row.round).padStart(2,'0'),44,y);ctx.setFillStyle('#345845');ctx.setFontSize(20);ctx.fillText(this.cardWord(row.words[0]),98,y);ctx.setFillStyle('#9aa58d');ctx.fillText('···',292,y);ctx.setFillStyle('#345845');ctx.fillText(this.cardWord(row.words[1]),340,y);});
      ctx.setFillStyle('#345845');ctx.setFontSize(28);ctx.fillText(r.status==='success'?'相遇在「'+this.cardWord(r.match)+'」':'两个念头，一次相遇。',44,height-150);ctx.setFillStyle('#8b9689');ctx.setFontSize(17);ctx.fillText('来微信小程序「同词相遇」，找找你的默契。',44,height-70);
      ctx.draw(false,()=>{wx.canvasToTempFilePath({canvasId:'trail',width:600,height,destWidth:1200,destHeight:height*2,success:res=>wx.previewImage({urls:[res.tempFilePath]}),fail:e=>this.showError(e)},this);});
    });
  },
  cardWord(word){return Array.from(word).length>9?Array.from(word).slice(0,8).join('')+'…':word;}
});
