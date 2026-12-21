const { default: makeWASocket, useMultiFileAuthState, DisconnectReason } = require('@whiskeysockets/baileys');
const pino = require('pino');
const fs = require('fs');

// ============ SETTINGS ============
const DATA_FILE = './data.json';
const MUTED_FILE = './muted.json';

// ONLY these groups allowed - replace with your IDs from !id
const ALLOWED_GROUPS = [
  '120363405788242376@g.us',
  '120363422736525373@g.us',
  '120363431396707641@g.us'
];

const SWEAR_WORDS = [
  'fuck', 'shit', 'bitch', 'crap', 'bastard', 'asshole',
  'dick', 'pussy', 'whore', 'slut', 'fucker', 'motherfucker',
  'bullshit', 'cock', 'wank', 'knn', 'ccb', 'cb', 'wtf', 'nigger',
  'nigga', 'faggot', 'retard', 'kys', 'siao', 'lancau', 'pukimak',
  'pundek', 'cheebye', 'chee bye', 'kanina', 'kaninabuch', 'punde',
  'babi', 'bodoh', 'anjing', 'bangsat', 'sial', 'cilaka', 'gila babi'
];

// ============ DATA ============
let data = {};
if (fs.existsSync(DATA_FILE)) {
  try { data = JSON.parse(fs.readFileSync(DATA_FILE, 'utf8')); } catch { data = {}; }
}
let muted = {};
if (fs.existsSync(MUTED_FILE)) {
  try { muted = JSON.parse(fs.readFileSync(MUTED_FILE, 'utf8')); } catch { muted = {}; }
}
function saveData() { fs.writeFileSync(DATA_FILE, JSON.stringify(data, null, 2)); }
function saveMuted() { fs.writeFileSync(MUTED_FILE, JSON.stringify(muted, null, 2)); }

function parseDur(str) {
  if (!str) return 0;
  const m = str.toLowerCase().match(/^(\d+)([smhd])$/);
  if (!m) return 0;
  const n = parseInt(m[1]);
  const mult = { s: 1000, m: 60 * 1000, h: 60 * 60 * 1000, d: 24 * 60 * 60 * 1000 };
  return n * mult[m[2]];
}
function formatDur(ms) {
  if (ms <= 0) return '0s';
  const s = Math.floor(ms / 1000);
  if (s < 60) return s + 's';
  const m = Math.floor(s / 60);
  if (m < 60) return m + 'm';
  const h = Math.floor(m / 60);
  if (h < 24) return h + 'h';
  return Math.floor(h / 24) + 'd';
}

async function startBot() {
  const { state, saveCreds } = await useMultiFileAuthState('auth');
  const sock = makeWASocket({
    auth: state,
    logger: pino({ level: 'silent' }),
    browser: ['Swear Bot', 'Chrome', '1.0.0'],
  });

  sock.ev.on('creds.update', saveCreds);

  sock.ev.on('connection.update', (update) => {
    const { connection, lastDisconnect, qr } = update;
    if (qr) console.log('SCAN THIS QR:', qr);
    if (connection === 'close') {
      const shouldReconnect = lastDisconnect?.error?.output?.statusCode !== DisconnectReason.loggedOut;
      console.log('Connection closed, reconnecting:', shouldReconnect);
      if (shouldReconnect) startBot();
    } else if (connection === 'open') {
      console.log('Swear tracker bot is ready!');
    }
  });

  sock.ev.on('messages.upsert', async ({ messages }) => {
    for (const msg of messages) {
      try {
        if (!msg.message) continue;
        // NOTE: fromMe check REMOVED on purpose - bot responds to itself too

        const jid = msg.key.remoteJid;
        const sender = msg.key.participant || msg.key.remoteJid;

        // --- GROUP WHITELIST ---
        // If ALLOWED_GROUPS is empty, allow all. If you filled it, only those groups work.
        if (ALLOWED_GROUPS.length > 0 && !ALLOWED_GROUPS.includes(jid)) return;

        // Get text
        const text = msg.message.conversation
          || msg.message.extendedTextMessage?.text
          || msg.message.imageMessage?.caption
          || msg.message.videoMessage?.caption
          || '';
        const lower = text.toLowerCase().trim();
        const cmd = lower.split(' ')[0];

        // --- !id command - get group ID ---
        if (text.trim() === '!id') {
          await sock.sendMessage(jid, { text: `Group ID:\n${jid}` });
          continue;
        }

        const isGroup = jid.endsWith('@g.us');

        // --- MUTE CHECK: delete messages from muted users ---
        if (isGroup && muted[jid] && muted[jid][sender]) {
          const until = muted[jid][sender];
          if (Date.now() < until) {
            try { await sock.sendMessage(jid, { delete: msg.key }); } catch {}
            continue;
          } else {
            delete muted[jid][sender];
            saveMuted();
          }
        }

        // --- Get group metadata for admin check ---
        let isAdmin = false;
        let isBotAdmin = false;
        let metadata = null;
        if (isGroup) {
          try {
            metadata = await sock.groupMetadata(jid);
            const me = metadata.participants.find(p => p.id === sender);
            isAdmin = !!(me && (me.admin === 'admin' || me.admin === 'superadmin'));
            const botId = sock.user.id.split(':')[0] + '@s.whatsapp.net';
            const bot = metadata.participants.find(p => p.id === botId || p.id === sock.user.id);
            isBotAdmin = !!(bot && (bot.admin === 'admin' || bot.admin === 'superadmin'));
          } catch {}
        }

        // --- COMMANDS ---
        if (cmd === '!menu' || cmd === '!help') {
          await sock.sendMessage(jid, { text:
`🤬 *SWEAR TRACKER BOT*

!count - your swear count
!leaderboard / !lb - top swearers
!menu - this menu
!id - get group ID
!reset - reset all counts (admin only)
!mute @user 1m / 1h / 1d - mute someone (admin)
!unmute @user - unmute (admin)
!mutelist - list muted (admin)`
          });
          continue;
        }

        if (cmd === '!count') {
          const count = (data[jid] && data[jid][sender]) || 0;
          await sock.sendMessage(jid, { text: `You have sworn ${count} time(s) 🤬` });
          continue;
        }

        if (cmd === '!leaderboard' || cmd === '!lb') {
          const groupData = data[jid] || {};
          const sorted = Object.entries(groupData).sort((a, b) => b[1] - a[1]).slice(0, 10);
          if (sorted.length === 0) {
            await sock.sendMessage(jid, { text: 'No swears yet. Clean group 😇' });
          } else {
            let txt = '🏆 *SWEAR LEADERBOARD* 🏆\n\n';
            sorted.forEach(([user, count], i) => {
              txt += `${i + 1}. @${user.split('@')[0]} - ${count}\n`;
            });
            await sock.sendMessage(jid, { text: txt, mentions: sorted.map(([u]) => u) });
          }
          continue;
        }

        if (cmd === '!reset') {
          if (!isAdmin) { await sock.sendMessage(jid, { text: 'Only admins can reset.' }); continue; }
          data[jid] = {};
          saveData();
          await sock.sendMessage(jid, { text: 'Counts reset! ✅' });
          continue;
        }

        if (cmd === '!mute' || cmd === '!unmute' || cmd === '!mutelist') {
          if (!isAdmin) { await sock.sendMessage(jid, { text: 'Only admins can do that.' }); continue; }

          if (cmd === '!mutelist') {
            const list = muted[jid] || {};
            const entries = Object.entries(list).filter(([_, until]) => Date.now() < until);
            if (entries.length === 0) {
              await sock.sendMessage(jid, { text: 'No one is muted.' });
            } else {
              let txt = '🔇 *MUTED LIST*\n\n';
              entries.forEach(([u, until]) => { txt += `@${u.split('@')[0]} - ${formatDur(until - Date.now())} left\n`; });
              await sock.sendMessage(jid, { text: txt, mentions: entries.map(([u]) => u) });
            }
            continue;
          }

          if (cmd === '!mute') {
            const mentioned = msg.message.extendedTextMessage?.contextInfo?.mentionedJid || [];
            const parts = lower.split(/\s+/);
            const durStr = parts[parts.length - 1];
            const ms = parseDur(durStr);
            if (mentioned.length === 0 || !ms) {
              await sock.sendMessage(jid, { text: 'Usage: !mute @user 1m / 1h / 1d\nExample: !mute @John 10m' });
              continue;
            }
            const target = mentioned[0];
            if (!muted[jid]) muted[jid] = {};
            muted[jid][target] = Date.now() + ms;
            saveMuted();
            await sock.sendMessage(jid, { text: `@${target.split('@')[0]} muted for ${formatDur(ms)} 🔇`, mentions: [target] });
            continue;
          }

          if (cmd === '!unmute') {
            const mentioned = msg.message.extendedTextMessage?.contextInfo?.mentionedJid || [];
            if (mentioned.length === 0) {
              await sock.sendMessage(jid, { text: 'Usage: !unmute @user' });
              continue;
            }
            const target = mentioned[0];
            if (muted[jid]) delete muted[jid][target];
            saveMuted();
            await sock.sendMessage(jid, { text: `@${target.split('@')[0]} unmuted ✅`, mentions: [target] });
            continue;
          }
        }

        // --- SWEAR DETECTION ---
        const foundSwear = SWEAR_WORDS.some(w => lower.includes(w));
        if (foundSwear && isGroup) {
          if (!data[jid]) data[jid] = {};
          data[jid][sender] = (data[jid][sender] || 0) + 1;
          saveData();
          const count = data[jid][sender];

          // Delete if bot is admin
          if (isBotAdmin) {
            try { await sock.sendMessage(jid, { delete: msg.key }); } catch {}
          }

          await sock.sendMessage(jid, {
            text: `@${sender.split('@')[0]} no swearing! Count: ${count} 🤬`,
            mentions: [sender]
          });
        }

      } catch (e) {
        console.log('Error:', e.message);
      }
    }
  });
}

startBot();
