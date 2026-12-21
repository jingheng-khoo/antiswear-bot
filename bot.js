const { default: makeWASocket, useMultiFileAuthState, DisconnectReason } = require('@whiskeysockets/baileys');
const pino = require('pino');
const fs = require('fs');

const DB_FILE = 'db.json';
let db = { counts: {}, muted: {}, lastReset: new Date().toDateString() };
if (fs.existsSync(DB_FILE)) { try { db = JSON.parse(fs.readFileSync(DB_FILE)); } catch {} }
function saveDb() { fs.writeFileSync(DB_FILE, JSON.stringify(db)); }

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

function parseDur(s) {
  const m = s.match(/^(\d+)(s|m|h|d)$/i);
  if (!m) return 0;
  const n = parseInt(m[1]);
  const u = m[2].toLowerCase();
  if (u === 's') return n * 1000;
  if (u === 'm') return n * 60 * 1000;
  if (u === 'h') return n * 60 * 60 * 1000;
  if (u === 'd') return n * 24 * 60 * 60 * 1000;
  return 0;
}

async function start() {
  const { state, saveCreds } = await useMultiFileAuthState('auth');
  const sock = makeWASocket({ logger: pino({ level: 'silent' }), auth: state, browser: ['Bot', 'Chrome', '1.0'], printQRInTerminal: false });
if (!state.creds.registered) {
  const phone = '6593877145'; // <-- put your bot number here, with country code, no + or spaces. Eg Singapore 65 + 8 digits
  setTimeout(async () => {
    const code = await sock.requestPairingCode(phone);
    console.log('PAIRING CODE:', code);
    console.log('On the bot phone: WhatsApp > Linked Devices > Link a Device > Link with phone number > enter this code');
  }, 3000);
}
  sock.ev.on('creds.update', saveCreds);

  sock.ev.on('connection.update', (u) => {
    const { connection, lastDisconnect } = u;
    if (connection === 'close') {
      const shouldReconnect = lastDisconnect?.error?.output?.statusCode !== DisconnectReason.loggedOut;
      console.log('Connection closed, reconnect:', shouldReconnect);
      if (shouldReconnect) start();
    } else if (connection === 'open') {
      console.log('Swear tracker bot is ready!');
    }
  });

  sock.ev.on('messages.upsert', async ({ messages }) => {
    for (const msg of messages) {
      try {
        if (!msg.message || msg.key.fromMe) continue;
        const gid = msg.key.remoteJid;
        if (!gid.endsWith('@g.us')) continue;

        const text = msg.message.conversation || msg.message.extendedTextMessage?.text || msg.message.imageMessage?.caption || '';
        if (!text) continue;

        const sender = msg.key.participant || msg.key.remoteJid;
        const lower = text.toLowerCase();
        const cmd = lower.trim().split(' ')[0];
        const mentioned = msg.message.extendedTextMessage?.contextInfo?.mentionedJid || [];

        // Get names
        const metadata = await sock.groupMetadata(gid);
        const names = {};
        for (const p of metadata.participants) names[p.id] = p.notify || p.id.split('@')[0];

        // --- EVERYONE COMMANDS ---
        if (cmd === '!menu') {
          await sock.sendMessage(gid, { text: `*🤖 Bot Menu*\n\n*Everyone:*\n!mywords - check your swear count\n!menu - show this menu\n\n*Admins:*\n!swearlist - today's leaderboard\n!reset - reset leaderboard\n!mutelist - who is muted\n!mute @person 10m / 1h / 1d - mute someone\n!unmute @person - unmute someone\n\nSwears are auto-deleted + counted!` }, { quoted: msg });
          return;
        }

        if (cmd === '!mywords') {
          const today = new Date().toDateString();
          if (db.lastReset !== today) { db.counts = {}; db.lastReset = today; saveDb(); }
          const c = db.counts[sender] || 0;
          await sock.sendMessage(gid, { text: `@${sender.split('@')[0]} you have sworn ${c} times today.`, mentions: [sender] }, { quoted: msg });
          return;
        }

        const isAdmin = async () => {
          const meta = await sock.groupMetadata(gid);
          const me = metadata.participants.find(p => p.id === sender);
          return me && (me.admin === 'admin' || me.admin === 'superadmin');
        };

        // --- ADMIN COMMANDS ---
        if (cmd === '!swearlist' || cmd === '!reset') {
          const ad = await isAdmin();
          if (!ad) { await sock.sendMessage(gid, { text: 'Only group admins can use this command.' }, { quoted: msg }); return; }
          if (cmd === '!swearlist') {
            const entries = Object.entries(db.counts).sort((a, b) => b[1] - a[1]);
            if (!entries.length) { await sock.sendMessage(gid, { text: 'No swears today. Clean group! ✨' }, { quoted: msg }); return; }
            let out = '*📊 Today\'s Swear Leaderboard:*\n\n';
            entries.forEach(([id, count], i) => { out += `${i + 1}. @${id.split('@')[0]} - ${count}\n`; });
            await sock.sendMessage(gid, { text: out, mentions: entries.map(e => e[0]) }, { quoted: msg });
            return;
          }
          if (cmd === '!reset') {
            db.counts = {}; db.lastReset = new Date().toDateString(); saveDb();
            await sock.sendMessage(gid, { text: 'Leaderboard reset! ✅' }, { quoted: msg });
            return;
          }
        }

        if (cmd.startsWith('!mute ') || cmd.startsWith('!unmute ') || cmd === '!mutelist') {
          const ad = await isAdmin();
          if (!ad) { await sock.sendMessage(gid, { text: 'Only group admins can use this command.' }, { quoted: msg }); return; }
          if (cmd === '!mutelist') {
            const list = Object.keys(db.muted).filter(id => db.muted[id] > Date.now());
            if (!list.length) { await sock.sendMessage(gid, { text: 'No one is muted right now.' }, { quoted: msg }); return; }
            let out = '*🔇 Muted List:*\n';
            list.forEach(id => { out += `@${id.split('@')[0]} until ${new Date(db.muted[id]).toLocaleTimeString()}\n`; });
            await sock.sendMessage(gid, { text: out, mentions: list }, { quoted: msg });
            return;
          }
          if (cmd.startsWith('!mute ')) {
            if (!mentioned.length) { await sock.sendMessage(gid, { text: 'Tag someone! Example: !mute @John 10m' }, { quoted: msg }); return; }
            const tid = mentioned[0];
            const tname = names[tid] || tid.split('@')[0];
            const parts = cmd.split(/\s+/);
            const ta = parts[parts.length - 1];
            const dur = parseDur(ta);
            if (!dur) { await sock.sendMessage(gid, { text: 'Need a time! Example: !mute @John 10m, 1h, 1d' }, { quoted: msg }); return; }
            db.muted[tid] = Date.now() + dur; saveDb();
            await sock.sendMessage(gid, { text: `🔇 @${tid.split('@')[0]} muted for ${ta}. Their messages will be deleted.` , mentions: [tid] }, { quoted: msg });
            return;
          }
          if (cmd.startsWith('!unmute ')) {
            if (!mentioned.length) { await sock.sendMessage(gid, { text: 'Tag someone! Example: !unmute @John' }, { quoted: msg }); return; }
            const tid = mentioned[0];
            delete db.muted[tid]; saveDb();
            await sock.sendMessage(gid, { text: `🔊 @${tid.split('@')[0]} unmuted.` , mentions: [tid] }, { quoted: msg });
            return;
          }
        }

        // --- SWEAR CHECK + MUTE CHECK ---
        const today = new Date().toDateString();
        if (db.lastReset !== today) { db.counts = {}; db.lastReset = today; saveDb(); }

        // If muted, delete any message
        if (db.muted[sender] && db.muted[sender] > Date.now()) {
          await sock.sendMessage(gid, { delete: msg.key });
          return;
        }

        const found = SWEAR_WORDS.some(w => lower.includes(w));
        if (found) {
          db.counts[sender] = (db.counts[sender] || 0) + 1; saveDb();
          await sock.sendMessage(gid, { delete: msg.key });
          await sock.sendMessage(gid, { text: `@${sender.split('@')[0]} no swearing! Count: ${db.counts[sender]}`, mentions: [sender] });
        }

      } catch (e) { console.log('Error:', e.message); }
    }
  });
}

start();
