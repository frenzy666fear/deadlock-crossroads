'use strict';
const http=require('node:http'), fs=require('node:fs'), path=require('node:path'), crypto=require('node:crypto'), E=require('./engine'), C=require('./community');
const PORT=Number(process.env.PORT||3000), BASE=(process.env.BASE_URL||process.env.RENDER_EXTERNAL_URL||'http://localhost:'+PORT).replace(/\/$/,''), origin=new URL(BASE).origin, endpoint='https://steamcommunity.com/openid/login', db=path.join(__dirname,'rooms.json'), enabled=process.env.ENABLE_GAME_CREATE==='1';
let rooms=fs.existsSync(db)?JSON.parse(fs.readFileSync(db,'utf8')):[];const pending=new Map(), locks=new Set(), cache=new Map(), limits=new Map();const token=()=>crypto.randomBytes(24).toString('hex');
async function persist(){if(!C.persistent()){fs.writeFileSync(db+'.tmp',JSON.stringify(rooms,null,2),{mode:0o600});fs.renameSync(db+'.tmp',db)}await C.save(rooms)}
function cookies(req){return Object.fromEntries((req.headers.cookie||'').split(';').map(s=>s.trim().split('=')).filter(a=>a.length===2))}
function cookie(name,value,age){return name+'='+value+'; Path=/; HttpOnly; SameSite=Lax; Max-Age='+age+(BASE.startsWith('https:')?'; Secure':'')}
function send(res,status,data){res.writeHead(status,{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store'});res.end(JSON.stringify(data))}
function redirect(res,url,ck){res.writeHead(302,{Location:url,...(ck?{'Set-Cookie':ck}:{})});res.end()}
function error(msg,status=400){throw Object.assign(Error(msg),{status})}
async function body(req){let s='';for await(const chunk of req){s+=chunk;if(s.length>16384)error('Запрос слишком большой',413)}try{return JSON.parse(s||'{}')}catch{error('Некорректный JSON')}}
async function remote(url,opts={}){const r=await fetch(url,{...opts,signal:AbortSignal.timeout(15000)});if(!r.ok)error('Внешний API: '+r.status,502);return r.json()}
function limit(key,seconds,max){let now=Date.now(),a=limits.get(key)||[];a=a.filter(t=>now-t<seconds*1000);if(a.length>=max)error('Слишком много запросов',429);a.push(now);limits.set(key,a)}
function getRoom(id){let r=rooms.find(r=>r.id===id);if(!r)error('Комната не найдена',404);return r}
function safeRoom(r){return {...r,party:r.party?{party_code:r.party.party_code,party_id:r.party.party_id}:null}}
function requireUser(u){if(!u)error('Войдите через Steam',401)}


function avatarHash(value){try{let u=new URL(value);if(!['http:','https:'].includes(u.protocol)||!['avatars.steamstatic.com','avatars.akamai.steamstatic.com','avatars.cloudflare.steamstatic.com','steamcdn-a.akamaihd.net','cdn.akamai.steamstatic.com','media.steampowered.com'].includes(u.hostname))return '';return (u.pathname.match(/\/([a-f0-9]{40})(?:_full|_medium)?\.jpg$/i)?.[1]||'').toLowerCase()}catch{return ''}}
function xmlValue(xml,key){let m=xml.match(new RegExp('<'+key+'(?:\\s[^>]*)?>([\\s\\S]*?)<\\/'+key+'>','i'));if(!m)return '';let v=m[1].trim();if(v.startsWith('<![CDATA[')&&v.endsWith(']]>'))return v.slice(9,-3);return v.replace(/&(?:amp|lt|gt|quot|apos|#\d+|#x[0-9a-f]+);/gi,x=>{let named={'&amp;':'&','&lt;':'<','&gt;':'>','&quot;':'"','&apos;':"'",};if(named[x])return named[x];let n=x.startsWith('&#x')?parseInt(x.slice(3,-1),16):parseInt(x.slice(2,-1),10);return Number.isInteger(n)&&n>0&&n<=0x10ffff?String.fromCodePoint(n):''})}
async function steamProfile(id){
 let p={id,name:'Steam '+id.slice(-6),avatarHash:'',profileLoaded:false};
 if(process.env.STEAM_API_KEY){try{let data=await remote('https://api.steampowered.com/ISteamUser/GetPlayerSummaries/v2/?'+new URLSearchParams({key:process.env.STEAM_API_KEY,steamids:id}),{signal:AbortSignal.timeout(6000)});let q=data.response?.players?.find(x=>x.steamid===id);if(q?.personaname){p.name=String(q.personaname).slice(0,100);p.avatarHash=avatarHash(q.avatarfull||q.avatarmedium||q.avatar);p.profileLoaded=true;return p}}catch{}}
 try{let response=await fetch('https://steamcommunity.com/profiles/'+id+'/?xml=1',{headers:{Accept:'application/xml,text/xml'},signal:AbortSignal.timeout(7000),redirect:'error'});if(response.ok){let xml=await response.text();if(xml.length<250000&&xmlValue(xml,'steamID64')===id){let name=xmlValue(xml,'steamID');if(name){p.name=name.slice(0,100);p.avatarHash=avatarHash(xmlValue(xml,'avatarFull')||xmlValue(xml,'avatarMedium')||xmlValue(xml,'avatarIcon'));p.profileLoaded=true;return p}}}}catch{}
 try{let response=await fetch('https://steamcommunity.com/profiles/'+id+'/',{headers:{Accept:'text/html','Accept-Language':'en'},signal:AbortSignal.timeout(6000),redirect:'error'});if(response.ok){let html=await response.text();let m=html.match(/<meta\s+property=["']og:title["']\s+content=["']([^"']*)["']/i), a=html.match(/<meta\s+property=["']og:image["']\s+content=["']([^"']*)["']/i);let name=m?.[1]?.replace(/^Steam Community\s*::\s*/,'').replace(/&amp;/g,'&').replace(/&#39;/g,"'").replace(/&quot;/g,'"').trim();if(name&&name!=='Steam Community'&&name!=='Error'){p.name=name.slice(0,100);p.avatarHash=avatarHash(a?.[1]||'');p.profileLoaded=true}}}catch{}
 return p
}
const avatarCache=new Map();
async function steamAvatar(hash,res){if(!/^[a-f0-9]{40}$/.test(hash||''))return send(res,404,{error:'Avatar not available'});let item=avatarCache.get(hash);if(!item){let rr=await fetch('https://avatars.steamstatic.com/'+hash+'_full.jpg',{signal:AbortSignal.timeout(6000),redirect:'error'});if(!rr.ok||!/^image\/jpeg/i.test(rr.headers.get('content-type')||''))return send(res,404,{error:'Avatar not available'});let bytes=Buffer.from(await rr.arrayBuffer());if(bytes.length>500000)return send(res,404,{error:'Avatar too large'});item=bytes;if(avatarCache.size>=150)avatarCache.delete(avatarCache.keys().next().value);avatarCache.set(hash,item)}res.writeHead(200,{'Content-Type':'image/jpeg','Cache-Control':'public,max-age=86400'});return res.end(item)}
let mascotCache=null;
async function mascot(res){if(!mascotCache){try{const url='https://deadlock.wiki/Special:FilePath/Pocket_Render.png';const r=await fetch(url,{signal:AbortSignal.timeout(9000),redirect:'follow'});if(r.ok&&/^image\/png/i.test(r.headers.get('content-type')||'')&&new URL(r.url).hostname.endsWith('deadlock.wiki')){const bytes=Buffer.from(await r.arrayBuffer());if(bytes.length<4000000&&bytes.length>100)mascotCache=bytes}}catch{}}if(!mascotCache)return portrait('Pocket',res);res.writeHead(200,{'Content-Type':'image/png','Cache-Control':'public,max-age=86400'});return res.end(mascotCache)}

let heroMeta=null, heroMetaUntil=0, heroMetaPromise=null; const portraits=new Map();
async function getHeroMeta(){
 if(heroMeta&&Date.now()<heroMetaUntil)return heroMeta;
 if(!heroMetaPromise)heroMetaPromise=(async()=>{try{let data=await remote('https://assets.deadlock-api.com/v2/heroes');if(!Array.isArray(data))throw Error('Invalid heroes');heroMeta=data;heroMetaUntil=Date.now()+3600000;return data}catch{return heroMeta||[]}finally{heroMetaPromise=null}})();
 return heroMetaPromise;
}
function allowedAsset(v){if(typeof v!=='string')return false;try{const u=new URL(v);return u.protocol==='https:'&&['assets-bucket.deadlock-api.com','assets.deadlock-api.com','cdn.deadlock-api.com'].includes(u.hostname)&&/\.(webp|png|jpe?g)(?:$|\?)/i.test(v)}catch{return false}}
async function portrait(name,res){
 if(!E.heroes.includes(name))return send(res,404,{error:'Unknown hero'});
 if(portraits.has(name)){const x=portraits.get(name);res.writeHead(200,{'Content-Type':x.type,'Cache-Control':'public,max-age=86400'});return res.end(x.bytes)}
 const h=(await getHeroMeta()).find(x=>String(x.name).toLowerCase()===name.toLowerCase()), im=h?.images||{};
 const slug=name.toLowerCase().replace(/ & /g,'_').replace(/ /g,'_');
 const base='https://raw.githubusercontent.com/0xThiagoAmaral/deadlock-open-assets/main/images/deadlock/';
 const urls=[im.icon_hero_card_webp,im.icon_hero_card,im.icon_image_small_webp,im.icon_image_small,im.icon_image_webp,im.icon_image,...Object.entries(im).filter(([k])=>/card|portrait|icon/i.test(k)).map(([,v])=>v)].filter(allowedAsset);
 if(name==='Pocket'){urls.push(base+'heroes_card/synth.png',base+'heroes_circle/synth.png');}else urls.push(base+'heroes_card/'+slug+'.png',base+'heroes_circle/'+slug+'.png');
 for(const url of [...new Set(urls)].slice(0,8)){try{const rr=await fetch(url,{signal:AbortSignal.timeout(6000),redirect:'error'});let type=rr.headers.get('content-type')||'';if(!rr.ok)continue;if(!/^image\/(png|webp|jpeg)/i.test(type)&&!url.endsWith('.png'))continue;const bytes=Buffer.from(await rr.arrayBuffer());if(bytes.length>2000000||bytes.length<32)continue;if(!/^image\//.test(type))type='image/png';portraits.set(name,{bytes,type});res.writeHead(200,{'Content-Type':type,'Cache-Control':'public,max-age=86400'});return res.end(bytes)}catch{}}
 return send(res,404,{error:'Portrait unavailable'});
}


const ratingCache=new Map();
async function statRating(id){
 if(!process.env.STATLOCKER_API_KEY||!/^\d{17}$/.test(id))return null;
 const n=BigInt(id)-76561197960265728n;if(n<1n||n>4294967295n)return null;
 const key=n.toString(),cached=ratingCache.get(key);if(cached&&cached.exp>Date.now())return cached.data;
 try{const rr=await fetch('https://statlocker.gg/api/public/profile/'+key,{headers:{'X-API-Key':process.env.STATLOCKER_API_KEY,Accept:'application/json'},signal:AbortSignal.timeout(8000),redirect:'error'});if(!rr.ok)return null;const p=await rr.json();if(String(p.accountId)!==key)return null;
 const validRank=v=>Number.isInteger(v)&&v>=11&&v<=116&&v%10>=1&&v%10<=6;
 const ranked=p.season1?.ranked, data={valveRank:validRank(p.valveRankNumber)&&p.valveCalibrationGamesLeft===0?p.valveRankNumber:null,pp:ranked?.calibrated&&Number.isFinite(ranked.ppScore)?ranked.ppScore:null,rankNumber:ranked?.calibrated&&validRank(ranked.rankNumber)?ranked.rankNumber:null,source:'statlocker',updatedAt:Date.now()};
 if(ratingCache.size>=2000)ratingCache.delete(ratingCache.keys().next().value);ratingCache.set(key,{data,exp:Date.now()+300000});return data;
 }catch{return null}
}
async function captainRatings(r){const ids=r.captains.slice();let data=await Promise.all(ids.map(statRating));if(r.phase==='waiting'&&ids.every((id,i)=>r.captains[i]===id))r.captainRatings=data}


const localArt=new Map();
function serveArt(p,res){
 const file=p==='/assets/pocket-lounge.webp'?'pocket-lounge':p==='/assets/hero-roster.webp'?'hero-roster':p==='/assets/city-window.webp'?'city-window':null;
 if(!file)return false;
 let bytes=localArt.get(file);
 if(!bytes){const full=path.join(__dirname,file+'.webp');bytes=fs.existsSync(full)?fs.readFileSync(full):Buffer.from(fs.readFileSync(path.join(__dirname,file+'.b64'),'utf8').trim(),'base64');if(bytes.toString('ascii',0,4)!=='RIFF'||bytes.toString('ascii',8,12)!=='WEBP')error('Asset not available',500);localArt.set(file,bytes)}
 res.writeHead(200,{'Content-Type':'image/webp','Cache-Control':'public,max-age=0,must-revalidate','Content-Length':bytes.length});res.end(bytes);return true;
}

const server=http.createServer(async(req,res)=>{res.setHeader('X-Content-Type-Options','nosniff');res.setHeader('X-Frame-Options','DENY');res.setHeader('Referrer-Policy','no-referrer');try{let u=new URL(req.url,BASE),p=u.pathname,ck=cookies(req),session=C.readSession(ck.sid),user=session?C.self(session.id):null;
if(req.method==='POST'&&req.headers.origin!==origin)error('Недопустимый источник запроса',403);
if(req.method==='GET'&&p.startsWith('/assets/')&&serveArt(p,res))return;
if(req.method==='GET'&&p==='/api/avatar')return await steamAvatar(u.searchParams.get('hash'),res);
if(req.method==='GET'&&p==='/api/mascot')return await mascot(res);
if(req.method==='GET'&&p==='/api/portrait')return await portrait(u.searchParams.get('hero'),res);
if(req.method==='GET'&&(p==='/'||p==='/engine.js')){let f=p==='/'?'index.html':'engine.js';res.writeHead(200,{'Content-Type':p==='/'?'text/html; charset=utf-8':'application/javascript; charset=utf-8'});return res.end(fs.readFileSync(path.join(__dirname,f)))}
if(p==='/auth/steam'&&req.method==='GET'){limit('login:'+req.socket.remoteAddress,60,10);let state=token(),returnTo=BASE+'/auth/steam/return?state='+state;pending.set(state,{exp:Date.now()+600000,returnTo});let q=new URLSearchParams({'openid.ns':'http://specs.openid.net/auth/2.0','openid.mode':'checkid_setup','openid.return_to':returnTo,'openid.realm':BASE+'/','openid.identity':'http://specs.openid.net/auth/2.0/identifier_select','openid.claimed_id':'http://specs.openid.net/auth/2.0/identifier_select'});return redirect(res,endpoint+'?'+q,cookie('oid',state,600))}
if(p==='/auth/steam/return'&&req.method==='GET'){let state=u.searchParams.get('state'),attempt=pending.get(state);if(!attempt||state!==ck.oid||attempt.exp<Date.now())error('Сессия входа истекла',403);pending.delete(state);let q=u.searchParams,claim=q.get('openid.claimed_id')||'',id=claim.match(/^https:\/\/steamcommunity\.com\/openid\/id\/(\d{17})$/);let signed=(q.get('openid.signed')||'').split(',');if(!id||q.get('openid.identity')!==claim||q.get('openid.op_endpoint')!==endpoint||q.get('openid.return_to')!==attempt.returnTo||q.get('openid.mode')!=='id_res'||!['op_endpoint','claimed_id','identity','return_to','response_nonce','assoc_handle'].every(x=>signed.includes(x)))error('Некорректный ответ Steam',403);let nonce=q.get('openid.response_nonce')||'',stamp=Date.parse(nonce.slice(0,20));if(!Number.isFinite(stamp)||Math.abs(Date.now()-stamp)>600000)error('Ответ Steam устарел',403);let verify=new URLSearchParams();for(let [k,v] of q)if(k.startsWith('openid.'))verify.set(k,v);verify.set('openid.mode','check_authentication');let answer=await fetch(endpoint,{method:'POST',body:verify,signal:AbortSignal.timeout(15000)});if(!answer.ok||!/^is_valid:true\s*$/m.test(await answer.text()))error('Steam не подтвердил вход',403);let account=C.rememberSteam(await steamProfile(id[1]));C.refreshRooms(account.id,rooms);C.revokeSession(ck.sid);let sid=token(),age=C.issueSession(sid,account.id);await persist();return redirect(res,'/',[cookie('sid',sid,age),cookie('oid','',0)])}
if(p==='/auth/logout'&&req.method==='POST'){if(C.revokeSession(ck.sid))await persist();res.setHeader('Set-Cookie',cookie('sid','',0));return send(res,200,{ok:true})}

if(p==='/api/session'&&req.method==='GET'){if(user&&C.renewSession(ck.sid)){await persist();res.setHeader('Set-Cookie',cookie('sid',ck.sid,C.SESSION_AGE/1000))}return send(res,200,{server:true,user,gameCreate:enabled,twitchEnabled:C.twitchConfigured(),persistent:C.persistent(),statlockerEnabled:!!process.env.STATLOCKER_API_KEY})}
if(p==='/auth/twitch'&&req.method==='GET'){requireUser(user);limit('twitch:'+user.id,60,8);return redirect(res,C.twitchStart(user.id,ck.sid,BASE))}
if(p==='/auth/twitch/return'&&req.method==='GET'){requireUser(user);try{await C.twitchFinish(user.id,ck.sid,BASE,u.searchParams);C.refreshRooms(user.id,rooms);await persist();return redirect(res,'/?view=profile&twitch=linked')}catch(e){return redirect(res,'/?view=profile&twitch=error')}}
if(p==='/api/profile'&&req.method==='POST'){requireUser(user);let b=await body(req);let next;if(b.type==='display')next=C.changeDisplay(user.id,b.value);else if(b.type==='unlink')next=C.unlink(user.id);else error('Неизвестное действие');C.refreshRooms(user.id,rooms);await persist();return send(res,200,next)}
if(p==='/api/admin/users'){requireUser(user);if(req.method==='GET')return send(res,200,C.listUsers(user.id));if(req.method==='POST'){if(C.role(user.id)!=='creator')error('Доступ запрещён',403);let b=await body(req);C.changeRole(user.id,String(b.id),b.role);C.refreshRooms(String(b.id),rooms);await persist();return send(res,200,C.listUsers(user.id))}}
if(p==='/api/events'){if(req.method==='GET')return send(res,200,C.listEvents(user?.id));if(req.method==='POST'){requireUser(user);let b=await body(req),e=C.createEvent(user.id,b);await persist();return send(res,201,e)}}
let scheduled=p.match(/^\/api\/events\/([a-f0-9]{36})$/);
if(scheduled&&req.method==='POST'){requireUser(user);let b=await body(req),e=C.changeEvent(user.id,scheduled[1],b,rooms,E);await persist();return send(res,200,e)}

if(p==='/api/rooms'){if(req.method==='GET')return send(res,200,rooms.filter(r=>!r.privateRoom||r.players.some(x=>x.id===user?.id)).map(safeRoom));if(req.method==='POST'){requireUser(user);limit('create:'+user.id,3600,12);let b=await body(req);if(typeof b.name!=='string'||!b.name.trim()||b.name.length>60||!['Европа','Северная Америка','Азия'].includes(b.region))error('Некорректные настройки');let r=E.make({id:crypto.randomBytes(6).toString('hex').toUpperCase(),name:b.name.trim(),mode:'combined',region:b.region,owner:{id:user.id,name:user.name,avatarHash:user.avatarHash,twitchAvatar:user.twitchAvatar,role:user.role},privateRoom:b.privateRoom===true});rooms.unshift(r);await persist();return send(res,201,safeRoom(r))}}
let match=p.match(/^\/api\/room\/([A-F0-9]{12})(?:\/(action|game))?$/);if(match){let r=getRoom(match[1]);if(!match[2]&&req.method==='GET')return send(res,200,safeRoom(r));if(req.method==='POST'){requireUser(user);let b=await body(req);if(match[2]==='action'){if(!['join','leave','captains','ratings','firstplayer','start','choose','coin','confirmcoin','result'].includes(b.type))error('Неизвестное действие');if(b.type==='ratings'){if(r.owner.id!==user.id||r.phase!=='waiting')error('Недоступно',403);limit('ratings:'+user.id,60,8);if((r.captains||[]).every(Boolean))await captainRatings(r);}else{E.act(r,b,{id:user.id,name:user.name,avatarHash:user.avatarHash,twitchAvatar:user.twitchAvatar,role:user.role},Date.now(),()=>crypto.randomInt(2));if(b.type==='captains')await captainRatings(r);}await persist();return send(res,200,safeRoom(r))}if(match[2]==='game'){if(!enabled)error('Интеграция выключена',403);if(r.owner.id!==user.id||r.phase!=='ready'||r.party||locks.has(r.id))error('Недоступно',403);limit('game:'+user.id,3600,3);locks.add(r.id);try{const data=await remote('https://api.deadlock-api.com/v1/matches/custom/create',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({game_mode:'normal',server_region:({'Европа':'europe','Северная Америка':'us_east','Азия':'singapore'})[r.region],is_publicly_visible:false,cheats_enabled:false,duplicate_heroes_enabled:false,min_roster_size:12})});if(!data.party_code||!data.party_id)error('API не вернул код комнаты',502);r.party={party_code:String(data.party_code),party_id:String(data.party_id)};await persist();return send(res,200,safeRoom(r))}finally{locks.delete(r.id)}}}}
let stat=p.match(/^\/api\/stats\/(\d{1,10})$/);if(stat&&req.method==='GET'){if(Number(stat[1])<1||Number(stat[1])>4294967295)error('Некорректный ID');let key=stat[1],c=cache.get(key);if(c&&c.exp>Date.now())return send(res,200,c.data);limit('stats:'+req.socket.remoteAddress,60,15);let data=await remote('https://api.deadlock-api.com/v1/players/'+key+'/match-history');if(!Array.isArray(data))error('Неожиданный формат API',502);data=data.sort((a,b)=>b.start_time-a.start_time).slice(0,30);cache.set(key,{exp:Date.now()+120000,data});return send(res,200,data)}
send(res,404,{error:'Не найдено'});
}catch(e){send(res,e.status||400,{error:e.message||'Ошибка сервера'})}});
setInterval(()=>{let now=Date.now();for(let [k,v] of pending)if(v.exp<now)pending.delete(k);if(C.pruneSessions(now))persist().catch(()=>console.error('Session cleanup save failed'));for(let [k,v] of cache)if(v.exp<now)cache.delete(k);for(let [k,v] of limits)if(!v.some(t=>t>now-3600000))limits.delete(k)},60000).unref();C.init(rooms).then(()=>server.listen(PORT,process.env.HOST||'0.0.0.0',()=>console.log('Crossroads: '+BASE))).catch(e=>{console.error('Database initialization failed');process.exit(1)});
