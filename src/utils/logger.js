// src/utils/logger.js
/**
 * @fileoverview Logger utility - Merkezi loglama sistemi
 * @module utils/logger
 */

/**
 * @typedef {Object} LoggerOptions
 * @property {boolean} [console=true] - Console'a yazdır
 * @property {boolean} [discord=false] - Discord kanalına gönder
 * @property {string} [level='info'] - Log seviyesi
 */
const { EmbedBuilder, escapeMarkdown } = require('discord.js');
const { LOG_CHANNELS } = require('../config/constants');

/* ======================= Ayarlar & Sabitler ======================= */
const COLORS = Object.freeze({
  ok:    0x22c55e,
  warn:  0xf59e0b,
  err:   0xef4444,
  info:  0x60a5fa,
  debug: 0x94a3b8,
  audit: 0x8b5cf6,
});

const ENV = {
  LOG_TO_DISCORD: process.env.LOG_TO_DISCORD !== '0', // 1 varsayılan
  LOG_LEVEL: (process.env.LOG_LEVEL || 'info').toLowerCase(), // debug|info|warn|error
  MAX_EMBED_DESC: 4000,          // güvenli sınır
  MAX_CODEBLOCK: 1900,
  DISCORD_RATE_MS: 400,          // kanal başına min aralık
  GLOBAL_RATE_MS: 120,           // toplam min aralık
  QUEUE_MAX: 500,                // bekleyen max iş
};

const LEVEL_ORDER = { debug: 10, info: 20, warn: 30, error: 40 };

/* ======================= Yardımcılar ======================= */
const nowIso = () => new Date().toISOString();

const sanitizeMentions = (txt = '') =>
  String(txt)
    .replace(/@everyone/g, '@\u200beveryone')
    .replace(/@here/g, '@\u200bhere');

function clampStr(s, max) {
  s = String(s ?? '');
  return s.length <= max ? s : s.slice(0, max - 1) + '…';
}

function codeBlock(s, lang = '') {
  const safe = String(s ?? '').replace(/```/g, '``\u200b`');
  return '```' + (lang || '') + '\n' + clampStr(safe, ENV.MAX_CODEBLOCK) + '\n```';
}

function redact(s) {
  if (!s) return s;
  let out = String(s);
  // basit token redaksiyonları
  const patterns = [
    /(?<=token[:=]\s*)[A-Za-z0-9\._\-]{20,}/gi,
    /(?<=authorization:\s*bearer\s*)[A-Za-z0-9\._\-]{20,}/gi,
    /(?<=password[:=]\s*)[^\s'"]+/gi,
    /(?<=apikey[:=]\s*)[A-Za-z0-9\._\-]{10,}/gi,
  ];
  for (const re of patterns) out = out.replace(re, '***');
  return out;
}

function normalizeError(err) {
  if (!err) return { message: 'Unknown error', stack: null, name: 'Error' };
  if (err instanceof Error) {
    return { message: String(err.message || err), stack: String(err.stack || ''), name: err.name || 'Error' };
  }
  if (typeof err === 'object') {
    const msg = err.message || JSON.stringify(err);
    return { message: String(msg), stack: String(err.stack || ''), name: err.name || 'Error' };
  }
  return { message: String(err), stack: null, name: 'Error' };
}

/* ======================= Discord Gönderim Katmanı ======================= */
let lastGlobal = 0;
const perChannelLast = new Map();
const queue = [];
let sending = false;

function channelIdForLevel(level) {
  if (!LOG_CHANNELS) return null;
  if (level === 'error' && LOG_CHANNELS.ERROR_LOG) return LOG_CHANNELS.ERROR_LOG;
  if (level === 'warn'  && LOG_CHANNELS.BOT_LOG)   return LOG_CHANNELS.BOT_LOG;
  if (level === 'debug' && LOG_CHANNELS.BOT_LOG)   return LOG_CHANNELS.BOT_LOG;
  if (LOG_CHANNELS.BOT_LOG) return LOG_CHANNELS.BOT_LOG;
  return null;
}

async function sendToDiscord(guild, payload, level = 'info') {
  if (!ENV.LOG_TO_DISCORD) return;
  try {
    const channelId = payload.channelId || channelIdForLevel(level);
    if (!channelId) return;

    const ch = guild.channels.cache.get(channelId) || await guild.channels.fetch(channelId).catch(() => null);
    if (!ch) return;

    // rate limit (kanal ve global)
    const now = Date.now();
    const lastC = perChannelLast.get(channelId) || 0;
    const waitC = Math.max(0, ENV.DISCORD_RATE_MS - (now - lastC));
    const waitG = Math.max(0, ENV.GLOBAL_RATE_MS - (now - lastGlobal));
    const wait = Math.max(waitC, waitG);

    const job = async () => {
      const t0 = Date.now();
      if (wait > 0) await new Promise(r => setTimeout(r, wait));
      await ch.send(payload).catch(() => {});
      perChannelLast.set(channelId, Date.now());
      lastGlobal = Date.now();
      // simple backpressure
      if (Date.now() - t0 < 10) await new Promise(r => setTimeout(r, 10));
    };

    if (queue.length >= ENV.QUEUE_MAX) queue.shift(); // drop oldest
    queue.push(job);
    pumpQueue();
  } catch { /* yut */ }
}

async function pumpQueue() {
  if (sending) return;
  sending = true;
  while (queue.length) {
    const next = queue.shift();
    try { await next(); } catch { /* yut */ }
  }
  sending = false;
}

/* ======================= Embed Fabrikası ======================= */
function baseEmbed({ title, desc, color, actor, target, reason, url, footer, image, thumbnail }) {
  const e = new EmbedBuilder()
    .setColor(color)
    .setTitle(clampStr(sanitizeMentions(title || ''), 256))
    .setDescription(clampStr(sanitizeMentions(desc || ''), ENV.MAX_EMBED_DESC))
    .setTimestamp();

  if (url) e.setURL(url);
  if (footer) e.setFooter({ text: clampStr(String(footer), 2048) });
  if (image) e.setImage(image);
  if (thumbnail) e.setThumbnail(thumbnail);

  if (actor) {
    const tag = actor.tag || actor.user?.tag || String(actor);
    const id  = actor.id || actor.user?.id || String(actor);
    e.addFields({ name: 'Yetkili', value: `${escapeMarkdown(tag)} \`${id}\``, inline: true });
  }
  if (target) {
    const tag = target.tag || target.user?.tag || String(target);
    const id  = target.id || target.user?.id || String(target);
    e.addFields({ name: 'Hedef', value: `${escapeMarkdown(tag)} \`${id}\``, inline: true });
  }
  if (reason) {
    e.addFields({ name: 'Sebep', value: clampStr(String(reason), 1024) });
  }
  return e;
}

function infoEmbed(title, desc)   { return baseEmbed({ title, desc, color: COLORS.info }); }
function warnEmbed(title, desc)   { return baseEmbed({ title, desc, color: COLORS.warn }); }
function errorEmbed(title, desc)  { return baseEmbed({ title, desc, color: COLORS.err }); }
function okEmbed(title, desc)     { return baseEmbed({ title, desc, color: COLORS.ok }); }
function debugEmbed(title, desc)  { return baseEmbed({ title, desc, color: COLORS.debug }); }
function auditEmbed(title, desc)  { return baseEmbed({ title, desc, color: COLORS.audit }); }

/* ======================= Fanout & Top-Level API ======================= */
async function _fanout(client, level, payloadBuilder) {
  if (!client) return;
  for (const [, guild] of client.guilds.cache) {
    try {
      const payload = payloadBuilder(guild);
      if (payload) await sendToDiscord(guild, payload, level);
    } catch { /* yut */ }
  }
}
function levelEnabled(level) {
  return LEVEL_ORDER[level] >= LEVEL_ORDER[ENV.LOG_LEVEL];
}

/** ---- Console formatları ---- */
function cTime() { 
  const d = new Date();
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}:${String(d.getSeconds()).padStart(2, '0')}`;
}

function cLog(prefix, tag, msg, context = null) {
  // Daha temiz format: [HH:MM:SS] LEVEL Tag - Message
  const time = cTime();
  let line = `[${time}] ${prefix.padEnd(5)} ${tag}`;
  
  if (msg) {
    // Mesajı kısalt (çok uzunsa)
    const maxMsgLen = 150;
    const shortMsg = String(msg).length > maxMsgLen 
      ? String(msg).substring(0, maxMsgLen - 3) + '...' 
      : String(msg);
    line += ` - ${shortMsg}`;
  }
  
  // Context bilgilerini sadece önemli olanları göster
  if (context && typeof context === 'object') {
    const important = ['code', 'guilds', 'users', 'uptime'].filter(k => context[k] !== undefined);
    if (important.length > 0) {
      const ctxStr = important.map(k => `${k}=${context[k]}`).join(', ');
      line += ` [${ctxStr}]`;
    }
  }
  
  // stdout coloring minimal
  if (prefix.includes('ERROR')) return console.error(line);
  if (prefix.includes('WARN'))  return console.warn(line);
  if (prefix.includes('DEBUG')) return console.debug ? console.debug(line) : console.log(line);
  return console.log(line);
}

/** logger.debug(tag, msg, client?) */
async function debug(tag, msg, client) {
  if (!levelEnabled('debug')) return;
  cLog('DEBUG', tag, redact(msg));
  const emb = debugEmbed(`🧪 ${tag}`, typeof msg === 'string' ? redact(msg) : 'Debug');
  await _fanout(client, 'debug', () => ({ embeds: [emb] }));
}

/** logger.info(tag, msg, client?) */
async function info(tag, msg, client) {
  if (!levelEnabled('info')) return;
  cLog('INFO', tag, redact(msg));
  const emb = infoEmbed(`ℹ️ ${tag}`, typeof msg === 'string' ? redact(msg) : 'Bilgi');
  await _fanout(client, 'info', () => ({ embeds: [emb] }));
}

/** logger.warn(tag, msg, client?) */
async function warn(tag, msg, client) {
  if (!levelEnabled('warn')) return;
  cLog('WARN', tag, redact(msg));
  const emb = warnEmbed(`⚠️ ${tag}`, typeof msg === 'string' ? redact(msg) : 'Uyarı');
  await _fanout(client, 'warn', () => ({ embeds: [emb] }));
}

/**
 * Hata loglama - Gelişmiş context ile
 * @param {string} tag - Log etiketi
 * @param {Error|string|*} err - Hata objesi veya mesajı
 * @param {import('discord.js').Client|null} client - Discord client (opsiyonel)
 * @returns {Promise<void>}
 */
async function error(tag, err, client) {
  if (!levelEnabled('error')) return;
  const { message, stack, name } = normalizeError(err);
  
  // Gelişmiş context bilgisi
  const context = {
    tag,
    message,
    name,
    timestamp: new Date().toISOString(),
    ...(client && {
      guilds: client.guilds?.cache?.size,
      users: client.users?.cache?.size,
      uptime: client.uptime ? `${Math.floor(client.uptime / 1000)}s` : undefined,
    }),
    ...(err?.code && { code: err.code }),
  };
  
  cLog('ERROR', tag, `${name}: ${message}`, context);

  const e = new EmbedBuilder()
    .setColor(COLORS.err)
    .setTitle(`❌ ${tag}`)
    .setDescription(codeBlock(redact(stack || message), ''))
    .addFields(
      { name: 'Zaman', value: `<t:${Math.floor(Date.now() / 1000)}:F>`, inline: true },
      ...(client?.guilds?.cache?.size ? [{ name: 'Sunucular', value: `${client.guilds.cache.size}`, inline: true }] : []),
      ...(client?.uptime ? [{ name: 'Uptime', value: `${Math.floor(client.uptime / 1000)}s`, inline: true }] : []),
      ...(err?.code ? [{ name: 'Hata Kodu', value: String(err.code), inline: true }] : [])
    )
    .setTimestamp();
  await _fanout(client, 'error', () => ({ embeds: [e] }));
}

/** Audit/Mod/Guard kısa yollar (eski API korunur) */
async function modLog(guild, embed)   { await sendToDiscord(guild, { embeds: [embed] }, 'info'); }
async function guardLog(guild, embed) { await sendToDiscord(guild, { embeds: [embed] }, 'warn'); }
async function errorLog(guild, err) {
  const { message, stack } = normalizeError(err);
  const e = new EmbedBuilder()
    .setColor(COLORS.err)
    .setTitle('Hata')
    .setDescription(codeBlock(redact(stack || message)))
    .setTimestamp();
  await sendToDiscord(guild, { embeds: [e] }, 'error');
}

/** Genel kanala embed/content göndermek için: */
async function guildLog(guild, { level = 'info', embed, content, channelId }) {
  const payload = embed ? { embeds: [embed], channelId } : { content: sanitizeMentions(content || ''), channelId };
  await sendToDiscord(guild, payload, level);
}

/* ======================= Child Logger & Spans ======================= */
/** logger.child({ service: 'Voice', shardId: 0 }) -> {info,warn,error,debug} */
function child(ctx = {}) {
  const prefix = Object.entries(ctx).map(([k, v]) => `${k}=${v}`).join(' ');
  const wrap = (fn) => async (tag, msg, client) => fn(`${prefix} ${tag}`.trim(), msg, client);
  return {
    debug: wrap(debug),
    info: wrap(info),
    warn: wrap(warn),
    error: wrap(error),
  };
}

/** Ölçüm: const t = logger.time('Mongo'); ...; t.end(logger, 'ok'); */
function time(label = 'timing') {
  const t0 = performance.now?.() ?? Date.now();
  return {
    end: async (log = exports, status = 'done', client) => {
      const ms = (performance.now?.() ?? Date.now()) - t0;
      await log.info(label, `${status} in ${ms.toFixed(1)}ms`, client);
      return ms;
    }
  };
}

/** Span: otomatik hata yakalayan sarmalayıcı */
async function withSpan(tag, fn, { client, level = 'info' } = {}) {
  const t = time(tag);
  try {
    const res = await fn();
    await t.end(module.exports, 'ok', client);
    return res;
  } catch (e) {
    await error(tag, e, client);
    throw e;
  }
}

/* ======================= Process Error Hooks (opsiyonel) ======================= */
function attachProcessHandlers(client) {
  process.on('unhandledRejection', (err) => error('UnhandledRejection', err, client));
  process.on('uncaughtException', (err) => error('UncaughtException', err, client));
  // multipleResolves deprecated ama bazı ortamlarda faydalı
  process.on('multipleResolves', (type, _p, reason) => warn('multipleResolves', `${type} ${String(reason)}`, client));
}

/* ======================= Exports ======================= */
module.exports = {
  COLORS,
  // eski API’ler:
  sendLog: guildLog,   // backward-compat ad değişimi yoksa, ihtiyaç halinde kullan
  baseEmbed,           // kendi embedini üretmek isteyenler için
  modLog,
  guardLog,
  errorLog,
  // yeni API:
  debug,
  info,
  warn,
  error,
  guildLog,
  child,
  time,
  withSpan,
  attachProcessHandlers,
};
