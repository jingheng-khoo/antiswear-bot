

const { default: makeWASocket, useMultiFileAuthState, DisconnectReason, fetchLatestBaileysVersion } = require('@whiskeysockets/baileys');
const pino = require('pino');
const fs = require('fs');

const PHONE_NUMBER = '6593877145';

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
    if (today !== lastResetDate) {
        allGroups = {};
        lastResetDate = today;
        saveCounts();
    }
}

// Store names so leaderboard shows names not numbers
let names = {};
if (fs.existsSync('names.json')) {
    try { names = JSON.parse(fs.readFileSync('names.json')); } catch(e) {}
}
function saveNames() {
    fs.writeFileSync('names.json', JSON.stringify(names));
}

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

    // Pairing code - only if not already logged in
    if (!state.creds.registered) {
        setTimeout(async () => {
            try {
                const code = await sock.requestPairingCode(PHONE_NUMBER);
                console.log('PAIRING CODE: ' + code);
            } catch (e) {
                console.log('Pairing failed: ' + e.message);
            }
        }, 3000);
    }

    sock.ev.on('connection.update', (update) => {
        const { connection, lastDisconnect } = update;
        if (connection === 'open') {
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
            if (msg.key.fromMe) return;

            const remoteJid = msg.key.remoteJid;
            if (!remoteJid.endsWith('@g.us')) return; // only groups

            checkDailyReset();
            const groupId = remoteJid;
            if (!allGroups[groupId]) allGroups[groupId] = {};
            const groupCounts = allGroups[groupId];

            const senderId = msg.key.participant || msg.key.remoteJid;
            const senderName = msg.pushName || senderId.split('@')[0];
            names[senderId] = senderName;
            saveNames();

            const text = msg.message.conversation || msg.message.extendedTextMessage?.text || '';
            const command = text.trim();

            // Get group metadata for admin check
            async function isAdmin() {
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
                    // Get group name
                    try {
                        const meta = await sock.groupMetadata(groupId);
                        reply = `*🏆 Today's Swear Leaderboard*\n*Group: ${meta.subject}*\n\n`;
                    } catch(e) {}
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

            // Count swears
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

        } catch (err) {
            console.log('Error:', err.message);
        }
    });
}

startBot();
