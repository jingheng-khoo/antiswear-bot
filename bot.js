
const { Client, LocalAuth } = require('whatsapp-web.js');
const qrcode = require('qrcode-terminal');
const fs = require('fs');

// Your number
const PHONE_NUMBER = '6593877145';

const client = new Client({
    authStrategy: new LocalAuth(),
    webVersionCache: {
        type: 'remote',
        remotePath: 'https://raw.githubusercontent.com/wppconnect-team/wa-version/main/html/2.2412.54.html',
    },
    puppeteer: {
        headless: true,
        args: [
            '--no-sandbox',
            '--disable-setuid-sandbox',
            '--disable-dev-shm-usage',
            '--disable-gpu',
            '--single-process',
            '--no-zygote',
            '--disable-extensions',
            '--disable-background-networking',
            '--disable-sync',
            '--disable-translate',
            '--disable-default-apps',
            '--mute-audio',
            '--no-first-run'
        ]
    }
});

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

async function isSenderAdmin(chat, senderId) {
    const participant = chat.participants.find(p => p.id._serialized === senderId);
    return participant && (participant.isAdmin || participant.isSuperAdmin);
}

client.on('code', code => {
    console.log('PAIRING CODE: ' + code);
});

client.on('qr', qr => {
    console.log('QR_RECEIVED');
    qrcode.generate(qr, { small: true });
});

client.on('ready', () => {
    console.log('Swear tracker bot is ready!');
    setInterval(checkDailyReset, 60 * 1000);
});

client.on('message', async msg => {
    try {
        const chat = await msg.getChat();
        if (!chat.isGroup) return;
        if (msg.fromMe) return;
        checkDailyReset();
        const groupId = chat.id._serialized;
        if (!allGroups[groupId]) allGroups[groupId] = {};
        const groupCounts = allGroups[groupId];

        const command = msg.body.trim();
        if (command === '!swearlist' || command === '!mywords' || command === '!reset') {
            const isAdmin = await isSenderAdmin(chat, msg.author);
            if (!isAdmin) return msg.reply('Only group admins can use this command.');

            if (command === '!swearlist') {
                const sorted = Object.entries(groupCounts).sort((a,b) => b[1]-a[1]).slice(0,10);
                if (sorted.length === 0) return msg.reply('No one has sworn yet today. Clean group! ✨');
                let text = `*🏆 Today's Swear Leaderboard*\n*Group: ${chat.name}*\n\n`;
                let mentions = [];
                for (let i=0; i<sorted.length; i++) {
                    const [userId, count] = sorted[i];
                    const contact = await client.getContactById(userId);
                    const name = contact.pushname || contact.number;
                    text += `${i+1}. ${name} - ${count} times\n`;
                    mentions.push(userId);
                }
                text += `\nResets at midnight!`;
                return chat.sendMessage(text, { mentions });
            }
            if (command === '!mywords') {
                const myCount = groupCounts[msg.author] || 0;
                return msg.reply(`You have sworn ${myCount} time(s) today in this group.`);
            }
            if (command === '!reset') {
                allGroups[groupId] = {};
                saveCounts();
                return msg.reply("Today's leaderboard for this group reset!");
            }
        }

        const text = msg.body.toLowerCase();
        const hasBannedWord = bannedWords.some(word => {
            const regex = new RegExp(`\\b${word}\\b`, 'i');
            return regex.test(text);
        });
        if (hasBannedWord) {
            groupCounts[msg.author] = (groupCounts[msg.author] || 0) + 1;
            saveCounts();
        }
    } catch (err) { console.log('Error:', err.message); }
});

client.initialize().then(async () => {
    setTimeout(async () => {
        try {
            const code = await client.requestPairingCode(PHONE_NUMBER);
            console.log('PAIRING CODE: ' + code);
        } catch (e) {
            console.log('Already logged in or pairing failed: ' + e.message);
        }
    }, 3000);
});
