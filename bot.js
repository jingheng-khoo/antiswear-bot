
const { default: makeWASocket, useMultiFileAuthState, DisconnectReason, fetchLatestBaileysVersion } = require('@whiskeysockets/baileys');
const pino = require('pino');
const fs = require('fs');
const express = require('express');
const QRCode = require('qrcode');
const bannedWords = [
    'fuck',
    'shit',
    'bitch',
    'fvck',
    'fxck',
    'bich',
    'fck',
    'fucking',
    'fvcking',
    'fxcking',
    'cibai',
    'shyt',
    'nigglet',
    'nigger'
];
let allGroups = {}, lastResetDate = new Date().toDateString();
if (fs.existsSync('swearCounts.json')) { const s = JSON.parse(fs.readFileSync('swearCounts.json')); allGroups = s.allGroups||{}; lastResetDate = s.lastResetDate||lastResetDate; }
const saveCounts = () => fs.writeFileSync('swearCounts.json', JSON.stringify({allGroups,lastResetDate},null,2));
const checkReset = () => { const t = new Date().toDateString(); if (t!==lastResetDate){ allGroups={}; lastResetDate=t; saveCounts(); } };
let names = {}; if (fs.existsSync('names.json')) { try{ names=JSON.parse(fs.readFileSync('names.json')); }catch(e){} }
const saveNames = () => fs.writeFileSync('names.json', JSON.stringify(names));
let muted = {}; if (fs.existsSync('muted.json')) { try{ const r=JSON.parse(fs.readFileSync('muted.json')); for(let g in r){ muted[g]=r[g].map(x=>typeof x==='string'?{id:x,until:null}:x); } }catch(e){} }
const saveMuted = () => fs.writeFileSync('muted.json', JSON.stringify(muted));
const parseDur = s => { const m=(s||'').toLowerCase().match(/^(\d+)(s|m|h|d)$/); if(!m) return null; return parseInt(m[1])*{s:1000,m:60000,h:3600000,d:86400000}[m[2]]; };
const fmtLeft = ms => { if(ms<=0) return 'expired'; const s=Math.floor(ms/1000); if(s<60) return s+'s'; const m=Math.floor(s/60); if(m<60) return m+'m'; const h=Math.floor(m/60); if(h<24) return h+'h '+(m%60)+'m'; return Math.floor(h/24)+'d '+(h%24)+'h'; };
const stillMuted = e => e && (e.until===null || Date.now()<e.until);
let currentQR=null;
const app=express();
app.get('/',(req,res)=>{ if(!currentQR) return res.send('<h2>Bot is already connected! ✅</h2>'); res.send(`<h2>Scan in WhatsApp</h2><img src="/qr.png" style="width:300px">`); });
app.get('/qr.png',async(req,res)=>{ if(!currentQR) return res.status(404).send('No QR'); res.type('png').send(await QRCode.toBuffer(currentQR)); });
app.listen(process.env.PORT||3000,()=>console.log('QR page ready'));
async function startBot(){
const {state,saveCreds}=await useMultiFileAuthState('auth');
const {version}=await fetchLatestBaileysVersion();
const sock=makeWASocket({version,logger:pino({level:'silent'}),printQRInTerminal:false,auth:state,browser:['Chrome','Mac','1.0']});
sock.ev.on('creds.update',saveCreds);
sock.ev.on('connection.update',u=>{ const {connection,lastDisconnect,qr}=u; if(qr) currentQR=qr; if(connection==='open'){ currentQR=null; console.log('Swear tracker bot is ready!'); setInterval(checkReset,60000); } if(connection==='close'){ if(lastDisconnect?.error?.output?.statusCode!==DisconnectReason.loggedOut) startBot(); } });
sock.ev.on('messages.upsert',async({messages})=>{
try{
const msg=messages[0]; if(!msg.message) return;
const gid=msg.key.remoteJid; if(!gid.endsWith('@g.us')) return;
checkReset(); if(!allGroups[gid]) allGroups[gid]={}; if(!muted[gid]) muted[gid]=[];
const counts=allGroups[gid]; const isMe=msg.key.fromMe; const sid=isMe?sock.user.id:(msg.key.participant||msg.key.remoteJid);
const sname=msg.pushName||(isMe?'Me':sid.split('@')[0]); names[sid]=sname; saveNames();
muted[gid]=muted[gid].filter(e=>stillMuted(e)); saveMuted();
const text=msg.message.conversation||msg.message.extendedTextMessage?.text||''; const cmd=text.trim();
const mentioned=msg.message.extendedTextMessage?.contextInfo?.mentionedJid||[];
const isAdmin=async()=>{ if(isMe) return true; try{ const m=await sock.groupMetadata(gid); const p=m.participants.find(x=>x.id===sid); return p&&(p.admin==='admin'||p.admin==='superadmin'); }catch(e){ return false; } };
if(cmd.startsWith('!mute ')||cmd.startsWith('!unmute ')||cmd==='!mutelist'){
const ad=await isAdmin(); if(!ad){ await sock.sendMessage(gid,{text:'Only group admins can use this command.'},{quoted:msg}); return; }
if(cmd==='!mutelist'){ const a=muted[gid].filter(e=>stillMuted(e)); if(!a.length){ await sock.sendMessage(gid,{text:'No one is muted.'},{quoted:msg}); return; } let r='*🔇 Muted:*\n\n'; for(let e of a) r+=`- ${names[e.id]||e.id.split('@')[0]}${e.until?` - ${fmtLeft(e.until-Date.now())} left`:' - forever'}\n`; await sock.sendMessage(gid,{text:r},{quoted:msg}); return; }
if(!mentioned.length){ await sock.sendMessage(gid,{text:'Tag someone! Example: !mute @John 10m'},{quoted:msg}); return; }
const tid=mentioned[0]; const tname=names[tid]||tid.split('@')[0];
if(cmd.startsWith('!mute ')){ const parts=cmd.split(/\s+/); const ta=parts[parts.length-1]; const isTime=/^(\d+)(s|m|h|d)$/i.test(ta)&&parts.length>2; if(parts.length>2&&!isTime){ await sock.sendMessage(gid,{text:'Time format wrong! Use: !mute @John 10m, 1h, 30s, 1d'},{quoted:msg}); return; } const dur=isTime?parseDur(ta):null; muted[gid]=muted[gid].filter(e=>e.id!==tid); const until=dur?Date.now()+dur:null; muted[gid].push({id:tid,until}); saveMuted(); await sock.sendMessage(gid,{text:`🔇 ${tname} muted${dur?` for ${ta}`:' forever'}.`},{quoted:msg}); if(dur) setTimeout(async()=>{ muted[gid]=muted[gid].filter(e=>e.id!==tid||(e.until&&e.until>Date.now())); saveMuted(); try{ await sock.sendMessage(gid,{text:`🔊 ${tname} auto-unmuted.`}); }catch(e){} },dur); return; }
if(cmd.startsWith('!unmute ')){ muted[gid]=muted[gid].filter(e=>e.id!==tid); saveMuted(); await sock.sendMessage(gid,{text:`🔊 ${tname} unmuted.`},{quoted:msg}); return; }
}
const me=muted[gid].find(e=>e.id===sid); if(me&&stillMuted(me)&&!isMe){ try{ await sock.sendMessage(gid,{delete:msg.key}); }catch(e){} return; }
if(cmd==='!menu'||cmd==='!swearlist'||cmd==='!mywords'||cmd==='!reset'){ const ad=await isAdmin(); if(!ad){ await sock.sendMessage(gid,{text:'Only group admins can use this command.'},{quoted:msg}); return; } if(cmd==='!menu'){ await sock.sendMessage(gid,{text:`*🤖 Bot Menu*\n\n*Everyone:*\n!mywords - check your swear count\n!menu - show this menu\n\n*Admins:*\n!swearlist - today's leaderboard\n!reset - reset leaderboard\n!mutelist - who is muted\n!mute @person 10m / 1h / 1d - mute someone\n!unmute @person - unmute someone\n\nSwears are auto-deleted + counted!`},{quoted:msg}); return; } if(cmd==='!swearlist'){ const s=Object.entries(counts).sort((a,b)=>b[1]-a[1]).slice(0,10); if(!s.length){ await sock.sendMessage(gid,{text:'No one has sworn yet today. Clean group! ✨'},{quoted:msg}); return; } let r=`*🏆 Today's Swear Leaderboard*\n\n`; try{ const m=await sock.groupMetadata(gid); r=`*🏆 Today's Swear Leaderboard*\n*Group: ${m.subject}*\n\n`; }catch(e){} for(let i=0;i<s.length;i++) r+=`${i+1}. ${names[s[i][0]]||s[i][0].split('@')[0]} - ${s[i][1]} times\n`; r+=`\nResets at midnight!`; await sock.sendMessage(gid,{text:r},{quoted:msg}); return; } if(cmd==='!mywords'){ await sock.sendMessage(gid,{text:`You have sworn ${counts[sid]||0} time(s) today.`},{quoted:msg}); return; } if(cmd==='!reset'){ allGroups[gid]={}; saveCounts(); await sock.sendMessage(gid,{text:"Today's leaderboard reset!"},{quoted:msg}); return; } }
const low=text.toLowerCase(); if(bannedWords.some(w=>new RegExp(`\\b${w}\\b`,'i').test(low))){ counts[sid]=(counts[sid]||0)+1; saveCounts(); console.log(`+1 for ${sname} - ${counts[sid]} - deleting swear`); try{ if(!isMe) await sock.sendMessage(gid,{delete:msg.key}); }catch(e){ console.log('Delete swear failed: '+e.message); } }
}catch(e){ console.log('Error:',e.message); }
});
}
startBot();
