(function(root){
const heroes=['Abrams','Bebop','Calico','Dynamo','Grey Talon','Haze','Holliday','Infernus','Ivy','Kelvin','Lady Geist','Lash','McGinnis','Mirage','Mo & Krill','Paradox','Pocket','Seven','Shiv','Sinclair','Vindicta','Viscous','Warden','Wraith','Yamato','Vyper'];
const names=['Mercury','Bishop','North','Rook','Sable','Kite','Warden','Morrow','Atlas','Noir','Vesper','Crow'];
const snake=[0,1,1,0,0,1,1,0,0,1];
const captainOrder=[['ban',0],['ban',1],['ban',0],['ban',1],['ban',0],['ban',1],...Array.from({length:12},(_,i)=>['pick',[0,1,1,0][i%4]])];
function make({id,name,mode,region,owner,privateRoom=false,demo=false}){return {id,name,mode:'combined',region,owner,privateRoom,demo,captains:[null,null],players:[owner],teams:[[],[]],picks:[[],[]],bans:[[],[]],log:[],phase:'waiting',step:0,created:Date.now(),deadline:0,party:null,score:null};}
function demoRoom(mode='immortal'){let owner={id:'local',name:'Вы',rating:0};let r=make({id:'DEMO',name:'Ночной сбор',mode,region:'Европа',owner,demo:true});r.players=names.map((name,i)=>({id:i?'bot'+i:'local',name:i?name:'Вы',rating:3120-i*77}));return r;}
function order(r){return r.phase==='players'?snake.map(t=>['player',t]):captainOrder;}
function current(r){return ['players','heroes'].includes(r.phase)?order(r)[r.step]||null:null;}
function fail(msg){throw Error(msg);}
function act(r,a,user,now=Date.now()){
const owner=r.owner.id===user.id, isDemo=r.demo&&owner;
if(a.type==='join'){if(r.phase!=='waiting')fail('Драфт уже начался');if(r.players.some(p=>p.id===user.id))return r;if(r.players.length>=12)fail('Лобби заполнено');r.players.push(user);return r;}
if(a.type==='leave'){if(r.phase!=='waiting'||owner)fail('Нельзя покинуть это лобби сейчас');r.players=r.players.filter(p=>p.id!==user.id);r.captains=(r.captains||[null,null]).map(id=>id===user.id?null:id);return r;}
if(a.type==='captains'){if(!owner||r.phase!=='waiting')fail('Только организатор может назначить капитанов');if(!Array.isArray(a.ids)||a.ids.length!==2||a.ids[0]===a.ids[1]||!a.ids.every(id=>r.players.some(p=>p.id===id)))fail('Выберите двух разных участников');r.captains=a.ids.slice();return r;}
if(a.type==='start'){if(!owner||r.phase!=='waiting'||r.players.length!==12)fail('Нужно 12 игроков и разрешение организатора');const captains=r.captains||[];if(captains.length!==2||captains[0]===captains[1]||!captains.every(id=>r.players.some(p=>p.id===id)))fail('Назначьте двух капитанов');r.teams=captains.map(id=>[r.players.find(p=>p.id===id)]);r.mode='combined';r.phase='players';r.step=0;r.deadline=now+45000;return r;}
if(a.type==='choose'){const c=current(r);if(!c)fail('Нет активного выбора');const [kind,t]=c;if(!isDemo&&r.teams[t][0]?.id!==user.id)fail('Сейчас ход другого капитана');if(kind==='player'){const p=r.players.find(p=>p.id===a.value);if(!p||r.teams.flat().some(p=>p.id===a.value))fail('Игрок уже выбран');r.teams[t].push(p);}else{if(!heroes.includes(a.value)||[...r.picks.flat(),...r.bans.flat()].includes(a.value))fail('Герой недоступен');(kind==='ban'?r.bans:r.picks)[t].push(a.value);}r.log.push({kind,t,value:a.value});r.step++;if(r.step===order(r).length){if(r.phase==='players'){r.phase='heroes';r.step=0;r.deadline=now+45000;}else{r.phase='ready';r.deadline=0;}}else r.deadline=now+45000;return r;}
if(a.type==='result'){if(!owner||r.phase!=='ready')fail('Матч не готов');let x=Number(a.a),y=Number(a.b),duration=Number(a.duration);if(!Number.isInteger(x)||!Number.isInteger(y)||x<0||y<0||x>999||y>999||!Number.isInteger(duration)||duration<1||duration>300||![0,1].includes(a.winner))fail('Проверьте счёт, победителя и длительность');r.score={a:x,b:y,winner:a.winner,duration};r.phase='finished';r.finished=now;return r;}
fail('Неизвестное действие');}
const api={heroes,make,demoRoom,current,act,order};if(typeof module!=='undefined')module.exports=api;else root.Engine=api;
})(globalThis);
