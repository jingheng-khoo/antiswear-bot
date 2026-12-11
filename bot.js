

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

// --- Muted users: { groupId: [{ id, until }] } until = timestamp or null = forever ---
let mutedUsers = {};
if (fs.existsSync('muted.json')) { try { 
    const raw = JSON.parse(fs.readFileSync('muted.json'));
    // Migrate old format (array of strings) to new format
    for (let gid in raw) {
        if (Array.isArray(raw[gid]) && raw[gid].length > 0 && typeof raw[gid][0] === 'string') {
            mutedUsers[gid] = raw[gid].map(id => ({ id, until: null }));
        } else {
            mutedUsers[gid] = raw[gid];
        }
    }
} catch(e) {} }
function saveMuted() { fs.writeFileSync('muted.json', JSON.stringify(mutedUsers)); }

function parseDuration(str) {
    if (!str) return null;
    const match = str.toLowerCase().match(/^(\d+)(s|m|h|d)$/);
    if (!match) return null;
    const num = parseInt(match[1]);
    const unit = match[2];
    const mult = { s: 1000,
