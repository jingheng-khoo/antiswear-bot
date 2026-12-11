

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
    'cibai'
];

let allGroups = {};
let lastResetDate = new Date().toDateString();
if (fs.existsSync('swearCounts.json')) {
    const saved = JSON.parse(fs.readFileSync('swearCounts.json'));
    allGroups = saved.allGroups || {};
    lastResetDate = saved.lastResetDate || lastResetDate;
}
function saveCounts() {
    fs.writeFileSync('swearCounts.json', JSON.stringify({ allGroups, lastResetDate }, null, 2));
}
function checkDailyReset() {
    const today = new Date().toDateString();
    if (today !== lastResetDate) { allGroups = {}; lastResetDate = today; saveCounts(); }
}

let names = {};
if (fs.existsSync('names.json')) { try { names = JSON.parse(fs.readFileSync('names.json')); } catch(e) {} }
function saveNames() { fs.writeFileSync('names.json', JSON.stringify(names)); }

// --- QR web server ---
let currentQR = null;
const app = express();
app.get('/', (req, res) => {
    if (!currentQR) return res.send('<h2>Bot is already connected! ✅</h2><p>No QR needed.</p>');
    res.send(`<h2>Scan this in WhatsApp</h2><p>WhatsApp > Settings > Linked Devices > Link a Device</p><img src="/qr.png" style="width:300px"><p>Refresh if it expires</p>`);
});
app.get('/qr.png', async (req, res) => {
    if (!currentQR) return res.status(404).send('No QR yet');
    const img = await QRCode.toBuffer(currentQR);
    res.type('png').send(img);
});
const PORT = process.env.PORT || 3000;
app.listen(PORT, () => console.log('QR page on port ' + PORT));

async function startBot() {
    const { state, saveCreds } = await useMultiFileAuthState('auth');
    const { version } = await fetchLatestBaileysVersion();

    const sock = makeWASocket({
        version,
        logger: pino({ level: 'silent' }),
        printQRInTerminal: false,
        auth: state,
        browser: ['Chrome', 'Mac', '1.0'],
    });

    sock.ev.on('creds.update', saveCreds);

    sock.ev.on('connection.update', (update) => {
        const { connection, lastDisconnect, qr } = update;
        if (qr) {
            currentQR = qr;
            console.log('New QR ready - open your Render URL to scan it');
        }
        if (connection === 'open') {
            currentQR = null;
            console.log('Swear tracker bot is ready!');
            setInterval(checkDailyReset, 60 * 1000);
        }
        if (connection === 'close') {
            const shouldReconnect = lastDisconnect?.error?.output?.statusCode !== DisconnectReason.loggedOut;
            console.log('Connection closed, reconnecting: ' + shouldReconnect);
            if (shouldReconnect) startBot();
        }
    });

    sock.ev.on('messages.upsert', async ({ messages }) => {
        try {
            const msg = messages[0];
            if (!msg.message) return;
            // FIX: Don't ignore own messages - bot is using my personal number
            // if (msg.key.fromMe) return;

            const remoteJid = msg.key.remoteJid;
            if (!remoteJid.endsWith('@g.us')) return;
            checkDailyReset();
            const groupId = remoteJid;
            if (!allGroups[groupId]) allGroups[groupId] = {};
            const groupCounts = allGroups[groupId];

            const isMyMessage = msg.key.fromMe;
            // If it's my message, sender is me (my own JID), not the group
            const senderId = isMyMessage ? sock.user.id : (msg.key.participant || msg.key.remoteJid);
            const senderName = msg.pushName || (isMyMessage ? 'Me' : senderId.split('@')[0]);
            names[senderId] = senderName; saveNames();

            const text = msg.message.conversation || msg.message.extendedTextMessage?.text || '';
            const command = text.trim();

            async function isAdmin() {
                if (isMyMessage) return true; // I'm the bot owner, always allow me
                try {
                    const meta = await sock.groupMetadata(groupId);
                    const p = meta.participants.find(x => x.id === senderId);
                    return p && (p.admin === 'admin' || p.admin === 'superadmin');
                } catch (e) { return false; }
            }

            if (command === '!swearlist' || command === '!mywords' || command === '!reset') {
                const admin = await isAdmin();
                if (!admin) {
                    await sock.sendMessage(groupId, { text: 'Only group admins can use this command.' }, { quoted: msg });
                    return;
                }
                if (command === '!swearlist') {
                    const sorted = Object.entries(groupCounts).sort((a,b) => b[1]-a[1]).slice(0,10);
                    if (sorted.length === 0) {
                        await sock.sendMessage(groupId, { text: 'No one has sworn yet today. Clean group! ✨' }, { quoted: msg });
                        return;
                    }
                    let reply = `*🏆 Today's Swear Leaderboard*\n\n`;
                    try { const meta = await sock.groupMetadata(groupId); reply = `*🏆 Today's Swear Leaderboard*\n*Group: ${meta.subject}*\n\n`; } catch(e) {}
                    for (let i=0; i<sorted.length; i++) {
                        const [userId, count] = sorted[i];
                        const name = names[userId] || userId.split('@')[0];
                        reply += `${i+1}. ${name} - ${count} times\n`;
                    }
                    reply += `\nResets at midnight!`;
                    await sock.sendMessage(groupId, { text: reply }, { quoted: msg });
                    return;
                }
                if (command === '!mywords') {
                    const myCount = groupCounts[senderId] || 0;
                    await sock.sendMessage(groupId, { text: `You have sworn ${myCount} time(s) today in this group.` }, { quoted: msg });
                    return;
                }
                if (command === '!reset') {
                    allGroups[groupId] = {};
                    saveCounts();
                    await sock.sendMessage(groupId, { text: "Today's leaderboard for this group reset!" }, { quoted: msg });
                    return;
                }
            }

            const lower = text.toLowerCase();
            const hasBanned = bannedWords.some(word => {
                const regex = new RegExp(`\\b${word}\\b`, 'i');
                return regex.test(lower);
            });
            if (hasBanned) {
                groupCounts[senderId] = (groupCounts[senderId] || 0) + 1;
                saveCounts();
                console.log(`+1 for ${senderName} in ${groupId} - total: ${groupCounts[senderId]}`);
            }
        } catch (err) { console.log('Error:', err.message); }
    });
}
startBot();
