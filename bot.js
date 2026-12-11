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

// --- Muted users per group ---
let mutedUsers = {};
if (fs.existsSync('muted.json')) { try { mutedUsers = JSON.parse(fs.readFileSync('muted.json')); } catch(e) {} }
function saveMuted() { fs.writeFileSync('muted.json', JSON.stringify(mutedUsers)); }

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

            const remoteJid = msg.key.remoteJid;
            if (!remoteJid.endsWith('@g.us')) return;
            checkDailyReset();
            const groupId = remoteJid;
            if (!allGroups[groupId]) allGroups[groupId] = {};
            if (!mutedUsers[groupId]) mutedUsers[groupId] = [];
            const groupCounts = allGroups[groupId];

            const isMyMessage = msg.key.fromMe;
            const senderId = isMyMessage ? sock.user.id : (msg.key.participant || msg.key.remoteJid);
            const senderName = msg.pushName || (isMyMessage ? 'Me' : senderId.split('@')[0]);
            names[senderId] = senderName; saveNames();

            const text = msg.message.conversation || msg.message.extendedTextMessage?.text || '';
            const command = text.trim();
            const mentioned = msg.message.extendedTextMessage?.contextInfo?.mentionedJid || [];

            async function isAdmin() {
                if (isMyMessage) return true;
                try {
                    const meta = await sock.groupMetadata(groupId);
                    const p = meta.participants.find(x => x.id === senderId);
                    return p && (p.admin === 'admin' || p.admin === 'superadmin');
                } catch (e) { return false; }
            }

            // --- !mute / !unmute / !mutelist ---
            if (command.startsWith('!mute ') || command.startsWith('!unmute ') || command === '!mutelist') {
                const admin = await isAdmin();
                if (!admin) {
                    await sock.sendMessage(group
