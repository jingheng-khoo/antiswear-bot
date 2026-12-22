const { default: makeWASocket, useMultiFileAuthState, DisconnectReason } = require('@whiskeysockets/baileys');
const pino = require('pino');
const fs = require('fs');

// ============ SETTINGS ============
const DATA_FILE = './data.json';
const MUTED_FILE = './muted.json';
const WORDS_FILE = './words.json';
const BOTSTATE_FILE = './botstate.json';
const SPAM_FILE = './spam.json';
const SWEAR_FILE = './swear.json';

const ALLOWED_GROUPS = [];

// Anti-spam settings
const SPAM_LIMIT = 5;
const SPAM_WINDOW = 5000;
const SPAM_MUTE_MS = 60 * 1000;

const DEFAULT_SWEAR_WORDS = [
  'fuck', 'shit', 'bitch', 'crap', 'bastard', 'asshole',
  'dick', 'pussy', 'whore', 'slut', 'fucker', 'motherfucker',
  'bullshit', 'cock', 'wank', 'knn', 'ccb', 'wtf', 'nigger',
  'nigga', 'faggot', 'retard', 'kys', 'siao', 'lancau', 'pukimak',
  'pundek', 'cheebye', 'chee bye', 'kanina', 'kaninabuch', 'punde',
  'babi', 'bodoh', 'anjing', 'bangsat', 'sial', 'cilaka', 'gila babi'
];

// ============ DATA ============
let data = {};
if (fs.existsSync(DATA_FILE)) { try { data = JSON.parse(fs.readFileSync(DATA_FILE, 'utf8')); } catch { data = {}; } }
let muted = {};
if (fs.existsSync(MUTED_FILE)) { try { muted = JSON.parse(fs.readFileSync(MUTED_FILE, 'utf8')); } catch { muted = {}; } }
let SWEAR_WORDS = [...DEFAULT_SWEAR_WORDS];
if (fs.existsSync(WORDS_FILE)) { try { SWEAR_WORDS = JSON.parse(fs.readFileSync(WORDS_FILE, 'utf8')); } catch { SWEAR_WORDS = [...DEFAULT_SWEAR_WORDS]; } }

// !on / !off per group - default OFF
let botState = {};
if (fs.existsSync(BOTSTATE_FILE)) { try { botState = JSON.parse(fs.readFileSync(BOTSTATE_FILE, 'utf8')); } catch { botState = {}; } }

// !spam allow / disallow - default NOT allowed (anti-spam ON)
let spamAllowed = {};
if (fs.existsSync(SPAM_FILE)) { try { spamAllowed = JSON.parse(fs.readFileSync(SPAM_FILE, 'utf8')); } catch { spamAllowed = {}; } }

// !swear allow / disallow - default ALLOWED (no delete/warn)
let swearAllowed = {};
if (fs.existsSync(SWEAR_FILE)) { try { swearAllowed = JSON.parse(fs.readFileSync(SWEAR_FILE, 'utf8')); } catch { swearAllowed = {}; } }

function saveData() { fs.writeFileSync(DATA_FILE, JSON.stringify(data, null, 2)); }
function saveMuted() { fs.writeFileSync(MUTED_FILE, JSON.stringify(muted, null, 2)); }
function saveWords() { fs.writeFileSync(WORDS_FILE, JSON.stringify(SWEAR_WORDS, null, 2)); }
function saveBotState() { fs.writeFileSync(BOTSTATE_FILE, JSON.stringify(botState, null, 2)); }
function saveSpam() { fs.writeFileSync(SPAM_FILE, JSON.stringify(spamAllowed, null, 2)); }
function saveSwear() { fs.writeFileSync(SWEAR_FILE, JSON.stringify(swearAllowed, null, 2)); }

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

const spamTracker = new Map();
const spamWarned = new Map();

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
        if (msg.key.fromMe) continue; // FIX: ignore bot's own messages (fixes !words deleting itself)

        const jid = msg.key.remoteJid;
        const sender = msg.key.participant || msg.key.remoteJid;

        const text = msg.message.conversation
          || msg.message.extendedTextMessage?.text
          || msg.message.imageMessage?.caption
          || msg.message.videoMessage?.caption
          || '';
        const lower = text.toLowerCase().trim();
        const cmd = lower.split(' ')[0];
        const isGroup = jid.endsWith('@g.us');

        // --- !id always works ---
        if (text.trim() === '!id') {
          await sock.sendMessage(jid, { text: `Group ID:\n${jid}` });
          continue;
        }

        if (ALLOWED_GROUPS.length > 0 && !ALLOWED_GROUPS.includes(jid)) return;

        // --- Admin check ---
        let isAdmin = false;
        let isBotAdmin = false;
        if (isGroup) {
          try {
            const metadata = await sock.groupMetadata(jid);
            const senderAlt = msg.key.participantAlt || msg.key.remoteJidAlt || '';
            const senderIds = [sender, senderAlt, msg.key.participant].filter(Boolean);
            const botIds = [sock.user.id, sock.user.id.split(':')[0] + '@s.whatsapp.net', sock.user.lid].filter(Boolean);
            const norm = (id) => id.split('@')[0].split(':')[0];
            const me = metadata.participants.find(p => senderIds.some(s => norm(p.id) === norm(s) || p.id === s || p.lid === s));
            isAdmin = !!(me && (me.admin === 'admin' || me.admin === 'superadmin'));
            const bot = metadata.participants.find(p => botIds.some(b => norm(p.id) === norm(b) || p.id === b || p.lid === b));
            isBotAdmin = !!(bot && (bot.admin === 'admin' || bot.admin === 'superadmin'));
          } catch {}
        }

        // --- !on / !off - works even when bot is OFF ---
        if (lower === '!on' || lower === '!off') {
          if (!isAdmin) { await sock.sendMessage(jid, { text: 'Only admins can do that.' }); continue; }
          if (lower === '!on') {
            botState[jid] = true;
            saveBotState();
            await sock.sendMessage(jid, { text: '✅ Bot ON for this group.' });
          } else {
            botState[jid] = false;
            saveBotState();
            await sock.sendMessage(jid, { text: '❌ Bot OFF for this group. Send !on to turn it back on.' });
          }
          continue;
        }

        // --- Default OFF ---
        if (botState[jid] !== true) return;

        // --- !spam allow / disallow ---
        if (lower === '!spam allow' || lower === '!spam disallow') {
          if (!isAdmin) { await sock.sendMessage(jid, { text: 'Only admins can do that.' }); continue; }
          if (lower === '!spam allow') {
            spamAllowed[jid] = true;
            saveSpam();
            await sock.sendMessage(jid, { text: '✅ Spam ALLOWED here. Anti-spam OFF 😈' });
          } else {
            spamAllowed[jid] = false;
            saveSpam();
            await sock.sendMessage(jid, { text: '✅ Spam DISALLOWED here. Anti-spam ON — 5 msgs in 5 sec = deleted + warn.' });
          }
          continue;
        }
        if (lower === '!spam status') {
          const allowed = spamAllowed[jid] === true; // default false = NOT allowed
          await sock.sendMessage(jid, { text: allowed ? 'Spam is ALLOWED here ❌ anti-spam OFF' : 'Spam is DISALLOWED here ✅ anti-spam ON' });
          continue;
        }

        // --- !swear allow / disallow ---
        if (lower === '!swear allow' || lower === '!swear disallow') {
          if (!isAdmin) { await sock.sendMessage(jid, { text: 'Only admins can do that.' }); continue; }
          if (lower === '!swear allow') {
            swearAllowed[jid] = true;
            saveSwear();
            await sock.sendMessage(jid, { text: '✅ Swearing ALLOWED here. Bot will NOT delete / warn 😈' });
          } else {
            swearAllowed[jid] = false;
            saveSwear();
            await sock.sendMessage(jid, { text: '✅ Swearing DISALLOWED here. Bot WILL delete + warn + count 🤬' });
          }
          continue;
        }
        if (lower === '!swear status') {
          const allowed = swearAllowed[jid] !== false; // default true = ALLOWED
          await sock.sendMessage(jid, { text: allowed ? 'Swearing is ALLOWED here 😈 bot will NOT delete' : 'Swearing is DISALLOWED here 🤬 bot WILL delete + warn' });
          continue;
        }

        // --- MUTE CHECK ---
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

        // --- ANTI-SPAM CHECK ---
        // Default NOT allowed: runs unless you did !spam allow
        if (isGroup && !isAdmin && !lower.startsWith('!') && spamAllowed[jid] !== true) {
          const key = `${jid}|${sender}`;
          const now = Date.now();
          let times = spamTracker.get(key) || [];
          times = times.filter(t => now - t < SPAM_WINDOW);
          times.push(now);
          spamTracker.set(key, times);

          if (times.length >= SPAM_LIMIT) {
            if (isBotAdmin) { try { await sock.sendMessage(jid, { delete: msg.key }); } catch {} }
            spamTracker.set(key, []);
            const warns = (spamWarned.get(key) || 0) + 1;
            spamWarned.set(key, warns);
            if (warns >= 2) {
              if (!muted[jid]) muted[jid] = {};
              muted[jid][sender] = Date.now() + SPAM_MUTE_MS;
              saveMuted();
              spamWarned.set(key, 0);
              await sock.sendMessage(jid, { text: `@${sender.split('@')[0]} muted 1m for spamming 🔇`, mentions: [sender] });
            } else {
              await sock.sendMessage(jid, { text: `@${sender.split('@')[0]} stop spamming! Next time = 1m mute ⚠️`, mentions: [sender] });
            }
            continue;
          }
        }

        // --- COMMANDS ---
        if (cmd === '!menu' || cmd === '!help') {
          await sock.sendMessage(jid, { text:
`🤬 *SWEAR TRACKER BOT*

!count - your swear count
!leaderboard / !lb - top swearers
!menu - this menu
!id - get group ID
!on / !off - turn bot on/off for THIS group (admin)
!spam allow / !spam disallow - allow/disallow spam in THIS group (admin)
!spam status - check spam setting
!swear allow / !swear disallow - allow/disallow swearing in THIS group (admin)
!swear status - check swear setting
!reset - reset all counts (admin only)
!mute @user 1m / 1h / 1d - mute someone (admin)
!unmute @user - unmute (admin)
!mutelist - list muted (admin)
!mute group - lock whole group (admin)
!unmute group - unlock whole group (admin)
!kick @user - kick someone (admin)
!promote @user - make admin (admin)
!demote @user - remove admin (admin)
!addword xxx - add swear word (admin)
!removeword xxx - remove swear word (admin)
!words - list swear words`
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
            sorted.forEach(([user, count], i) => { txt += `${i + 1}. @${user.split('@')[0]} - ${count}\n`; });
            await sock.sendMessage(jid, { text: txt, mentions: sorted.map(([u]) => u) });
          }
          continue;
        }

        if (cmd === '!addword' || cmd === '!removeword' || cmd === '!words') {
          if (!isAdmin) { await sock.sendMessage(jid, { text: 'Only admins can do that.' }); continue; }
          if (cmd === '!words') {
            await sock.sendMessage(jid, { text: `📝 *SWEAR WORDS (${SWEAR_WORDS.length})*\n\n${SWEAR_WORDS.join(', ')}` });
            continue;
          }
          const word = lower.split(/\s+/)[1];
          if (!word) { await sock.sendMessage(jid, { text: `Usage: ${cmd} xxx` }); continue; }
          if (cmd === '!addword') {
            if (SWEAR_WORDS.includes(word)) { await sock.sendMessage(jid, { text: `"${word}" is already in the list.` }); continue; }
            SWEAR_WORDS.push(word);
            saveWords();
            await sock.sendMessage(jid, { text: `✅ Added "${word}" to swear list. Total: ${SWEAR_WORDS.length}` });
            continue;
          }
          if (cmd === '!removeword') {
            if (!SWEAR_WORDS.includes(word)) { await sock.sendMessage(jid, { text: `"${word}" is not in the list.` }); continue; }
            SWEAR_WORDS = SWEAR_WORDS.filter(w => w !== word);
            saveWords();
            await sock.sendMessage(jid, { text: `✅ Removed "${word}" from swear list. Total: ${SWEAR_WORDS.length}` });
            continue;
          }
        }

        if (cmd === '!kick' || cmd === '!promote' || cmd === '!demote') {
          if (!isAdmin) { await sock.sendMessage(jid, { text: 'Only admins can do that.' }); continue; }
          if (!isGroup) { await sock.sendMessage(jid, { text: 'This only works in groups.' }); continue; }
          if (!isBotAdmin) { await sock.sendMessage(jid, { text: 'Bot needs to be admin to do that.' }); continue; }
          const mentioned = msg.message.extendedTextMessage?.contextInfo?.mentionedJid || [];
          if (mentioned.length === 0) { await sock.sendMessage(jid, { text: `Usage: ${cmd} @user` }); continue; }
          const target = mentioned[0];
          try {
            if (cmd === '!kick') {
              await sock.groupParticipantsUpdate(jid, [target], 'remove');
              await sock.sendMessage(jid, { text: `@${target.split('@')[0]} kicked 👋`, mentions: [target] });
            }
            if (cmd === '!promote') {
              await sock.groupParticipantsUpdate(jid, [target], 'promote');
              await sock.sendMessage(jid, { text: `@${target.split('@')[0]} promoted to admin 👑`, mentions: [target] });
            }
            if (cmd === '!demote') {
              await sock.groupParticipantsUpdate(jid, [target], 'demote');
              await sock.sendMessage(jid, { text: `@${target.split('@')[0]} demoted from admin`, mentions: [target] });
            }
          } catch { await sock.sendMessage(jid, { text: 'Failed. Is bot admin?' }); }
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
          if (lower === '!mute group') {
            if (!isGroup) { await sock.sendMessage(jid, { text: 'This only works in groups.' }); continue; }
            if (!isBotAdmin) { await sock.sendMessage(jid, { text: 'Bot needs to be admin to lock the group.' }); continue; }
            try {
              await sock.groupSettingUpdate(jid, 'announcement');
              await sock.sendMessage(jid, { text: '🔒 Group muted. Only admins can send messages now.' });
            } catch { await sock.sendMessage(jid, { text: 'Failed to mute group. Is bot admin?' }); }
            continue;
          }
          if (lower === '!unmute group') {
            if (!isGroup) { await sock.sendMessage(jid, { text: 'This only works in groups.' }); continue; }
            if (!isBotAdmin) { await sock.sendMessage(jid, { text: 'Bot needs to be admin to unlock the group.' }); continue; }
            try {
              await sock.groupSettingUpdate(jid, 'not_announcement');
              await sock.sendMessage(jid, { text: '🔓 Group unmuted. Everyone can send messages now.' });
            } catch { await sock.sendMessage(jid, { text: 'Failed to unmute group. Is bot admin?' }); }
            continue;
          }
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
              await sock.sendMessage(jid, { text: 'Usage: !mute @user 1m / 1h / 1d\nExample: !mute @John 10m\nOr: !mute group' });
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
              await sock.sendMessage(jid, { text: 'Usage: !unmute @user\nOr: !unmute group' });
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
        // Only if swearing is DISALLOWED in this group (default = ALLOWED, so off by default)
        // And never on commands (fixes !words, !addword, etc.)
        const foundSwear = !lower.startsWith('!') && swearAllowed[jid] === false && SWEAR_WORDS.some(w => lower.includes(w));
        if (foundSwear && isGroup) {
          if (!data[jid]) data[jid] = {};
          data[jid][sender] = (data[jid][sender] || 0) + 1;
          saveData();
          const count = data[jid][sender];
          if (isBotAdmin) { try { await sock.sendMessage(jid, { delete: msg.key }); } catch {} }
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
