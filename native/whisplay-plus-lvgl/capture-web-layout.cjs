const fs=require('fs'), path=require('path'), http=require('http'),os=require('os');
const {spawn}=require('child_process');
const {WebSocketServer,WebSocket}=require('ws');
const root=path.resolve(__dirname,'../..');
const assets=path.join(__dirname,'assets');
const out=fs.mkdtempSync(path.join(os.tmpdir(),'whisplay-web-reference-'));
console.log('Reference screenshots',out);
const icons=require(root+'/dist/core/app-studio/studio').appIconChoices;
const apps=[{id:'00000000-0000-4000-8000-000000000001',title:'Timer',icon:{symbol:'timer',color:'teal'},revision:1},{id:'00000000-0000-4000-8000-000000000002',title:'Notes',icon:{symbol:'initial',color:'blue'},revision:1}];
const server=http.createServer((req,res)=>{
 let file=decodeURIComponent(req.url.split('?')[0]);if(file==='/')file='/index.html';
 let local=file.startsWith('/emoji-svg/')?root+'/python/emoji_svg/'+path.basename(file):root+'/web/whisplay-hat-plus'+file;
 if(!fs.existsSync(local))local=root+'/web/shared'+file;
 if(!fs.existsSync(local)){res.statusCode=404;res.end();return;}
 const ext=path.extname(local);res.setHeader('Content-Type',{'.js':'text/javascript','.css':'text/css','.html':'text/html','.svg':'image/svg+xml','.png':'image/png'}[ext]||'text/plain');
 fs.createReadStream(local).pipe(res);
});
new WebSocketServer({server,path:'/ws'}).on('connection',ws=>{
 const send=x=>ws.send(JSON.stringify(x));
 send({type:'state',payload:{ready:true,status:'idle',emoji:'😴',text:'Long Press the button to say something.',network_connected:true,battery_level:85,battery_color:'#44f28a',RGB:'#000055',camera_available:true}});
 ws.on('message',data=>{
  const q=JSON.parse(data);
  if(q.type==='studio_list')send({type:'studio_list',available:true,coding:{provider:'mock',model:'Test model'},icons,apps});
  if(q.type==='get_volume')send({type:'volume',percent:50});
  if(q.type==='get_auto_listening')send({type:'auto_listening',enabled:false});
  if(q.type==='get_ui_mode')send({type:'ui_mode',mode:'web'});
  if(q.type==='get_conversations')send({type:'conversations',conversations:{activeId:'one',canCreate:true,entries:[{id:'one',title:'New chat',createdAt:1700000000000}]} ,messages:[]});
  if(q.type==='studio_session')send({type:'studio_session',session:{id:q.id,title:'Timer',icon:apps[0].icon,revision:1,messages:[]}});
 });
});
let chrome;
(async()=>{
 await new Promise(r=>server.listen(19882,'127.0.0.1',r));
 if(!process.env.LVGL_REFERENCE_EXTERNAL)chrome=spawn(process.env.CHROME_BINARY || 'chromium',['--headless=new','--disable-gpu','--no-first-run','--no-default-browser-check','--remote-debugging-port=19883','--user-data-dir='+path.join(out,'profile'),'about:blank'],{stdio:'ignore'});
 let tabs;
 for(let i=0;i<300;i++){try{tabs=await(await fetch('http://127.0.0.1:19883/json')).json();break;}catch{await new Promise(r=>setTimeout(r,100));}}
 if(!Array.isArray(tabs) || !tabs.some(t=>t.type==='page'))throw Error('Reference browser DevTools endpoint is unavailable');
 const ws=new WebSocket(tabs.find(t=>t.type==='page').webSocketDebuggerUrl);
 await new Promise(r=>ws.on('open',r));let id=0;const pending=new Map();
 ws.on('message',raw=>{const m=JSON.parse(raw);if(m.id){const p=pending.get(m.id);pending.delete(m.id);m.error?p.reject(Error(JSON.stringify(m.error))):p.resolve(m.result);}});
 const call=(method,params={})=>new Promise((resolve,reject)=>{let n=++id;pending.set(n,{resolve,reject});ws.send(JSON.stringify({id:n,method,params}));});
 const js=async expression=>{
  const response=await call('Runtime.evaluate',{expression,returnByValue:true,awaitPromise:true});
  if(response.exceptionDetails)throw Error(response.exceptionDetails.exception?.description || response.exceptionDetails.text);
  return response.result.value;
 };
 const wait=ms=>new Promise(r=>setTimeout(r,ms));
 await call('Page.enable');await call('Runtime.enable');
 const manifest={};
 for(const [w,h] of [[480,640],[640,480]]){
  const size=w+'x'+h;manifest[size]={};
  await call('Emulation.setDeviceMetricsOverride',{width:w,height:h,deviceScaleFactor:1,mobile:false});
  await call('Page.navigate',{url:'http://127.0.0.1:19882/'});await wait(900);
  await js('localStorage.clear();document.body.dataset.rotation="0"');
  // The first page can paint before App Studio and conversations reveal controls.
  await js(`(async()=>{
   await document.fonts.ready;
   for(let i=0;i<300;i++){
    const tabs=document.querySelector('.main-tabs');
    const conversations=document.getElementById('conversationBtn');
    if(tabs && !tabs.hidden && conversations && !conversations.hidden &&
       document.querySelectorAll('#studioApps .studio-card').length===3)return true;
    await new Promise(resolve=>setTimeout(resolve,50));
   }
   throw Error('Reference UI did not finish initializing');
  })()`);
  await wait(200);
  const capture=async name=>{
   await wait(350);
   const geometry=await js(`(()=>{
    const result={};
    const elements=[...document.querySelectorAll('[id],.menu-panel,.menu-header,.menu-label,.studio-card,.studio-card-icon,.studio-card-title,.studio-card-hint,.menu-section,.volume-control,.rotation-options,.studio-composer,.status-icons,.battery')];
    for(const e of elements){
     const r=e.getBoundingClientRect(),s=getComputedStyle(e);
     const overlay=e.closest('.menu-overlay');
     if(overlay && !overlay.classList.contains('open'))continue;
     if(!r.width||!r.height||s.visibility==='hidden'||s.display==='none'||r.bottom<=0||r.top>=innerHeight)continue;
     const key=e.id||'.'+e.className.split(' ').join('.');
     if(!result[key])result[key]=[];
     result[key].push({x:r.x,y:r.y,w:r.width,h:r.height,text:e.childElementCount?'':e.textContent,font:parseFloat(s.fontSize),weight:s.fontWeight,color:s.color,background:s.backgroundColor,radius:s.borderRadius,border:s.borderColor,padding:[s.paddingTop,s.paddingRight,s.paddingBottom,s.paddingLeft],lineHeight:s.lineHeight,scrollHeight:e.scrollHeight});
    }return result;
   })()`);
   if(name==='chat')for(const key of ['chatPage','chatTab','appsTab','conversationBtn','emojiText']){
    if(!geometry[key]?.length)throw Error('Missing ready-state geometry: '+size+' '+key);
   }
   manifest[size][name]=geometry;
   const skins=name==='chat'?['recordBtn','menuBtn','conversationBtn','cameraEntryBtn']:name==='session'?['studioVoice']:[];
   for(const key of skins){
    const r=geometry[key]?.[0];if(!r)continue;
    const x=Math.round(r.x),y=Math.round(r.y),width=Math.round(r.x+r.w)-x,height=Math.round(r.y+r.h)-y;
    const image=await call('Page.captureScreenshot',{format:'png',clip:{x,y,width,height,scale:1}});
    fs.writeFileSync(path.join(assets,size+'-'+key+'.png'),Buffer.from(image.data,'base64'));
   }
   const shot=await call('Page.captureScreenshot',{format:'png'});fs.writeFileSync(out+'/reference-'+size+'-'+name+'.png',Buffer.from(shot.data,'base64'));
  };
  await capture('chat');
  await js('document.getElementById("menuBtn").click()');await capture('settings');
  await js('document.getElementById("menuClose").click();document.getElementById("conversationBtn").click()');await capture('conversations');
  await js('document.getElementById("conversationClose").click();document.getElementById("appsTab").click()');await capture('apps');
  await js('document.getElementById("studioAdd").click()');await capture('session');
  await js('document.getElementById("studioSettingsButton").click()');await capture('app_settings');
 }
 fs.writeFileSync(path.join(assets,'web-layout.json'),JSON.stringify(manifest,null,2));
 console.log('Captured original web layout at both screen orientations');
 ws.close();chrome?.kill();server.close();
 process.exit(0);
})().catch(e=>{console.error(e);chrome?.kill();server.close();process.exit(1)});
