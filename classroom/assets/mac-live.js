(()=>{
  const room=window.BotRoomScene;
  const frame=document.querySelector('.room-frame');
  const q=new URLSearchParams(location.search);
  const pubApi=(window.CabinPublication&&window.CabinPublication.macApiBase)||'';
  const API_BASE=(q.get('api')||pubApi||location.origin).replace(/\/$/,'');
  const plan=room.seatPlan;
  // Keyed by seatId ("01".."52"); only real students can come online.
  const seatByNo=new Map(plan.students.map(s=>[s.seatId,{seat:s.seat,seatId:s.seatId,stuNo:s.studentNo,name:s.name,group:s.groupLabel,x:s.x,z:s.z}]));
  let TOTAL=plan.students.length;
  const seatLabel=no=>document.querySelector('#seat-map .seat[data-seat="'+Number(no)+'"]');
  const who=(no,fallback)=>{const s=seatByNo.get(no);return s?(s.stuNo+' '+s.name):(no+'号 '+(fallback||''));};

  document.getElementById('room-title').textContent='且曼教室 · Mac 实时在线大屏';
  document.getElementById('session-title').textContent='开盖自动入座 · 合盖自动离场';
  document.getElementById('present-count').textContent='0 / '+TOTAL+' 人在线 · 🔥 0 专注';
  document.getElementById('lesson-status').dataset.mode='live';

  const AISLE_X=plan.aisleX;
  const AISLE_Z=plan.aisleZ;
  const DOOR={x:(plan.halfWidth||5.9)-0.55,z:-3.74};
  const nodes=[];
  for(let zi=0;zi<AISLE_Z.length;zi++){
    for(let xi=0;xi<AISLE_X.length;xi++){
      nodes.push({id:zi*AISLE_X.length+xi,xi,zi,x:AISLE_X[xi],z:AISLE_Z[zi],edges:[]});
    }
  }
  const addEdge=(a,b,mult=1)=>{
    const w=Math.hypot(nodes[a].x-nodes[b].x,nodes[a].z-nodes[b].z)*mult;
    nodes[a].edges.push({to:b,w});nodes[b].edges.push({to:a,w});
  };
  for(let zi=0;zi<AISLE_Z.length;zi++){
    for(let xi=0;xi<AISLE_X.length;xi++){
      const id=zi*AISLE_X.length+xi;
      if(zi+1<AISLE_Z.length)addEdge(id,(zi+1)*AISLE_X.length+xi,1.0);
      if(xi+1<AISLE_X.length){
        const isMain=(zi===0||zi===AISLE_Z.length-1);
        addEdge(id,zi*AISLE_X.length+(xi+1),isMain?1.0:1.45);
      }
    }
  }
  function nearestNode(x,z){
    let best=0,bestD=Infinity;
    for(const n of nodes){const d=Math.hypot(n.x-x,n.z-z);if(d<bestD){bestD=d;best=n.id;}}
    return best;
  }
  function shortestPath(fromId,toId){
    if(fromId===toId)return [nodes[toId]];
    const dist=Array(nodes.length).fill(Infinity),prev=Array(nodes.length).fill(-1),vis=Array(nodes.length).fill(false);
    dist[fromId]=0;
    for(let step=0;step<nodes.length;step++){
      let u=-1,best=Infinity;
      for(let i=0;i<nodes.length;i++)if(!vis[i]&&dist[i]<best){best=dist[i];u=i;}
      if(u===-1||u===toId)break;
      vis[u]=true;
      for(const e of nodes[u].edges){
        const nd=dist[u]+e.w;
        if(nd<dist[e.to]){dist[e.to]=nd;prev[e.to]=u;}
      }
    }
    const path=[];
    for(let cur=toId;cur!==-1;cur=prev[cur])path.push(nodes[cur]);
    path.reverse();
    return path.length?path:[nodes[toId]];
  }
  const DOOR_NODE=nearestNode(DOOR.x,DOOR.z);

  const actors=new Map();
  let firstSync=true;
  let lastTs=0,raf=0;
  const WALK_SPEED=3.2;

  function syncSceneRoster(){
    const list=[];
    for(const a of actors.values()){
      const isSeated=(a.mode==='seated'||a.mode==='focused');
      const info=seatByNo.get(a.studentNo);
      list.push({
        studentId:'mac-'+a.studentNo,
        studentNo:info?info.stuNo:a.studentNo,
        displayName:info?info.name:(a.displayName||''),
        seat:isSeated?a.seat:null,
        x:a.x,
        z:a.z,
        focusSeconds:a.focusSeconds||0,
        state:a.mode==='focused'?'focused':(isSeated?'seated':'walking')
      });
    }
    room.setOccupants(list);
    for(const no of seatByNo.keys()){
      const a=actors.get(no),el=seatLabel(no);
      if(el)el.dataset.state=a&&a.mode!=='leaving'?(a.mode==='focused'?'focused':'present'):'';
    }
  }

  function stepActors(ts){
    raf=0;
    const dt=lastTs?Math.min(0.25,(ts-lastTs)/1000):0.016;
    lastTs=ts;
    let anyMoving=false,needResync=false;
    for(const [no,a] of actors){
      if(!a.queue.length)continue;
      let remain=WALK_SPEED*dt;
      while(remain>0&&a.queue.length){
        const wp=a.queue[0];
        const dx=wp.x-a.x,dz=wp.z-a.z,d=Math.hypot(dx,dz);
        if(d<=remain){a.x=wp.x;a.z=wp.z;remain-=d;a.queue.shift();}
        else{a.x+=dx/d*remain;a.z+=dz/d*remain;remain=0;}
      }
      if(a.queue.length){
        room.setOccupantPose('mac-'+no,{x:a.x,z:a.z,state:'walking',seat:null,focusSeconds:0});
        anyMoving=true;
      }else{
        if(a.mode==='entering'){
          a.mode=a.pendingFocused?'focused':'seated';
          const s=seatByNo.get(no);
          if(s){a.x=s.x;a.z=s.z;}
          room.setOccupantPose('mac-'+no,{x:a.x,z:a.z,state:a.mode==='focused'?'focused':'seated',seat:a.seat,focusSeconds:a.focusSeconds||0});
        }else if(a.mode==='leaving'){
          actors.delete(no);
          needResync=true;
        }
      }
    }
    if(needResync)syncSceneRoster();
    if(anyMoving)raf=requestAnimationFrame(stepActors);
    else lastTs=0;
  }

  function ensureAnim(){
    if(!raf){lastTs=0;raf=requestAnimationFrame(stepActors);}
  }

  function bringOnline(item,instant=false){
    const no=String(item.seat||'').padStart(2,'0');
    const s=seatByNo.get(no);
    if(!s)return;
    const isFocused=item.status==='focused';
    const focusSec=Number(item.focusSeconds)||(isFocused?300:0);
    const existing=actors.get(no);
    if(existing){
      existing.displayName=item.name||'';
      existing.pendingFocused=isFocused;
      const prevSec=existing.focusSeconds||0;
      existing.focusSeconds=focusSec;
      if(existing.mode==='leaving'){
        const curNode=nearestNode(existing.x,existing.z);
        const seatNode=nearestNode(s.x,s.z);
        existing.mode='entering';
        existing.queue=[...shortestPath(curNode,seatNode).map(n=>({x:n.x,z:n.z})),{x:s.x,z:s.z}];
        ensureAnim();
      }else if(existing.mode==='seated'||existing.mode==='focused'){
        const nextMode=isFocused?'focused':'seated';
        if(existing.mode!==nextMode||prevSec!==focusSec){
          existing.mode=nextMode;
          room.setOccupantPose('mac-'+no,{x:s.x,z:s.z,state:isFocused?'focused':'seated',seat:s.seat,focusSeconds:focusSec});
        }
      }
      return;
    }
    if(instant){
      actors.set(no,{studentNo:no,displayName:item.name||'',seat:s.seat,x:s.x,z:s.z,mode:isFocused?'focused':'seated',pendingFocused:isFocused,focusSeconds:focusSec,queue:[]});
      syncSceneRoster();
      return;
    }
    const seatNode=nearestNode(s.x,s.z);
    const path=shortestPath(DOOR_NODE,seatNode).map(n=>({x:n.x,z:n.z}));
    path.push({x:s.x,z:s.z});
    actors.set(no,{studentNo:no,displayName:item.name||'',seat:s.seat,x:DOOR.x,z:DOOR.z,mode:'entering',pendingFocused:isFocused,focusSeconds:focusSec,queue:path});
    syncSceneRoster();
    ensureAnim();
  }

  function sendOffline(no){
    const a=actors.get(no);
    if(!a||a.mode==='leaving')return;
    const startNode=nearestNode(a.x,a.z);
    const path=shortestPath(startNode,DOOR_NODE).map(n=>({x:n.x,z:n.z}));
    path.push({x:DOOR.x,z:DOOR.z});
    a.mode='leaving';
    a.queue=path;
    room.setOccupantPose('mac-'+no,{x:a.x,z:a.z,state:'walking',seat:null});
    ensureAnim();
  }

  const dmgUrl='https://github.com/LoikStyle/dabing-3d-cabin/releases/download/mac-latest/QiemanSeat-AppleSilicon.dmg';
  const panel=document.createElement('aside');panel.className='ble-live-panel';
  panel.innerHTML=[
    '<div class="ble-live-head"><h2>在线动态</h2><span class="ble-live-state" id="mac-conn">连接中</span></div>',
    '<p class="ble-live-note" id="mac-note">输入个人设备码即可上线；合盖秒级离场，连续操作 5 分钟亮起认真光环。</p>',
    '<div class="ble-live-meta"><span><b id="mac-online">0</b>当前在线</span><span><b id="mac-focused">0</b>认真专注</span><span><b id="mac-total">'+TOTAL+'</b>全班学员</span></div>',
    '<div class="ble-live-feed" id="mac-feed">等待学员 Mac 上线...</div>',
    '<div class="ble-live-actions">',
    '<button type="button" id="mac-pure">纯净投屏模式</button>',
    '<button type="button" id="mac-demo">模拟 8 人进出</button></div>',
    '<div class="ble-live-foot">学员 Mac 客户端（M 芯片直装）：<br><a href="'+dmgUrl+'" target="_blank" rel="noopener" style="display:inline-block;margin-top:6px;padding:6px 10px;border-radius:8px;border:1px solid #d7af7755;background:#493528;color:#fde68a;text-decoration:none;font-weight:600;">⬇ 下载 且曼教室在线.dmg</a></div>'
  ].join('');
  frame.append(panel);

  const restoreBtn=document.createElement('button');
  restoreBtn.textContent='显示侧边栏 (Esc)';
  restoreBtn.className='mac-restore';
  document.body.append(restoreBtn);

  const $=id=>document.getElementById(id);
  const feedLogs=[];
  function pushLog(msg){
    const t=new Date().toTimeString().slice(0,8);
    feedLogs.unshift(`[${t}] ${msg}`);
    if(feedLogs.length>15)feedLogs.pop();
    $('mac-feed').innerHTML=feedLogs.map(x=>`<div>${x}</div>`).join('');
  }

  let pureMode=false;
  function setPure(on){
    pureMode=on;
    document.body.classList.toggle('mac-pure',on);
    window.dispatchEvent(new Event('resize'));
  }
  new ResizeObserver(()=>syncSceneRoster()).observe(document.getElementById('room'));
  $('mac-pure').onclick=()=>setPure(true);
  restoreBtn.onclick=()=>setPure(false);
  window.addEventListener('keydown',e=>{if(e.key==='Escape'&&pureMode)setPure(false);});

  function applyRoster(packet){
    const roster=Array.isArray(packet.roster)?packet.roster:[];
    const onlineSet=new Set();
    let focusedCount=0;
    for(const item of roster){
      const no=String(item.seat||'').padStart(2,'0');
      if(!seatByNo.has(no))continue;
      onlineSet.add(no);
      if(item.status==='focused')focusedCount++;
      const prev=actors.get(no);
      const isNew=!prev||prev.mode==='leaving';
      const becameFocused=!isNew&&item.status==='focused'&&prev.mode!=='focused'&&!prev.pendingFocused;
      bringOnline(item,firstSync);
      if(isNew&&!firstSync)pushLog(`🟢 ${who(no,item.name)} 开盖入座`);
      else if(becameFocused&&!firstSync)pushLog(`🔥 ${who(no,item.name)} 进入专注状态`);
    }
    for(const [no,a] of actors){
      if(!onlineSet.has(no)&&a.mode!=='leaving'){
        sendOffline(no);
        pushLog(`⚪ ${who(no,a.displayName)} 合盖离场`);
      }
    }
    firstSync=false;
    if(Number(packet.studentCount)>0&&packet.studentCount!==TOTAL){TOTAL=packet.studentCount;$('mac-total').textContent=String(TOTAL);}
    $('mac-online').textContent=String(onlineSet.size);
    $('mac-focused').textContent=String(focusedCount);
    document.getElementById('present-count').textContent=`${onlineSet.size} / ${TOTAL} 人在线 · 🔥 ${focusedCount} 专注`;
    if(packet.lastEvent&&packet.lastEvent.text)$('mac-note').textContent=packet.lastEvent.text;
  }

  let source=null,ws=null,wsPing=0,wsRetry=0,closed=false;
  const setConn=(t,ok=false)=>{$('mac-conn').textContent=t;$('mac-conn').classList.toggle('is-connected',ok);};
  const isGithubStatic=/github\.io$/i.test(location.hostname)&&!q.get('api')&&!pubApi;
  function connectWs(){
    if(closed)return;
    const wsUrl=API_BASE.replace(/^http/i,'ws')+'/api/mac/ws';
    try{
      ws=new WebSocket(wsUrl);
      ws.onopen=()=>{
        setConn('云端实时投屏中',true);
        if(wsPing)clearInterval(wsPing);
        wsPing=setInterval(()=>{if(ws&&ws.readyState===1)ws.send('ping');},30000);
      };
      ws.onmessage=e=>{
        if(e.data==='pong')return;
        try{applyRoster(JSON.parse(e.data));}catch{}
      };
      ws.onclose=()=>{
        if(wsPing){clearInterval(wsPing);wsPing=0;}
        if(!closed){setConn('重连中...');wsRetry=setTimeout(connectWs,3000);}
      };
      ws.onerror=()=>{try{ws.close();}catch{}};
    }catch{setConn('连接失败');}
  }
  if(isGithubStatic){
    setConn('待接云端接口');
  }else if(/workers\.dev$/i.test(API_BASE)||q.get('ws')==='1'||pubApi){
    connectWs();
  }else{
    try{
      source=new EventSource(API_BASE+'/mac-events');
      source.onopen=()=>setConn('云端实时投屏中',true);
      source.onmessage=e=>{try{applyRoster(JSON.parse(e.data));}catch{}};
      source.onerror=()=>setConn('连接中断');
    }catch{setConn('不支持 SSE');}
  }

  let demoTimer=0;
  $('mac-demo').onclick=()=>{
    if(demoTimer){clearInterval(demoTimer);demoTimer=0;$('mac-demo').textContent='模拟 8 人进出';return;}
    const demoSeats=[...seatByNo.keys()].filter((_,i)=>i%5===1).slice(0,8);
    let step=0;
    $('mac-demo').textContent='停止模拟';
    pushLog('▶ 启动 8 人进出与专注演示');
    demoTimer=setInterval(()=>{
      const no=demoSeats[step%demoSeats.length];
      if(step<demoSeats.length){
        const demoProfile=[
          {status:'online',sec:0,tag:'🟢',desc:' 开盖入座（演示）'},
          {status:'focused',sec:420,tag:'⚡',desc:' 1档专注·7分钟（演示）'},
          {status:'focused',sec:1200,tag:'🔥',desc:' 2档狂热·20分钟（演示）'},
          {status:'focused',sec:2400,tag:'👑',desc:' 3档至尊神光·40分钟（演示）'}
        ][step%4];
        bringOnline({seat:no,name:seatByNo.get(no).name,status:demoProfile.status,focusSeconds:demoProfile.sec},false);
        pushLog(demoProfile.tag+' '+who(no)+demoProfile.desc);
      }else{
        sendOffline(no);
        pushLog('⚪ '+who(no)+' 合盖离场（演示）');
      }
      step=(step+1)%(demoSeats.length*2);
      const activeList=[...actors.values()].filter(a=>a.mode!=='leaving');
      const fCount=activeList.filter(a=>a.mode==='focused'||a.pendingFocused).length;
      $('mac-online').textContent=String(activeList.length);
      $('mac-focused').textContent=String(fCount);
      document.getElementById('present-count').textContent=`${activeList.length} / ${TOTAL} 人在线 · 🔥 ${fCount} 专注`;
      syncSceneRoster();
    },1200);
  };

  window.addEventListener('beforeunload',()=>{if(raf)cancelAnimationFrame(raf);if(demoTimer)clearInterval(demoTimer);source?.close();},{once:true});
})();
