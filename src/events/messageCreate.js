// src/events/messageCreate.js
const {
  PermissionFlagsBits,
  EmbedBuilder,
  Colors,
} = require('discord.js');

const {
  PREFIX,
  PROTECTED_IDS = [],
  LOG_CHANNELS = {},
  BOT_OWNER_ID = null,
} = require('../config/constants');

const logger = require('../utils/logger');

const { commands, aliases } = require('../handlers/commandHandler');
const EnhancedGuard = require('../guard/enhancedGuard');

// opsiyonel whitelist yöneticileri
let GuardWhitelist = null;
try { GuardWhitelist = require('../db/models/GuardWhitelist'); } catch {}
let allowlistMgr = null;
try { ({ allowlistMgr } = require('../guard/allowlistMgr')); } catch {}

const RUNNING_FLAG = Symbol('runningMsgCmd');
const cooldowns = new Map(); // key: cmdName:userId -> untilTs

// Guard instance for command spam
const guard = new EnhancedGuard({ guilds: { cache: new Map() } });

// Memory leak önleme: Eski cooldown'ları temizle (her 5 dakikada bir)
setInterval(() => {
  const now = Date.now();
  for (const [key, until] of cooldowns.entries()) {
    if (until < now) cooldowns.delete(key);
  }
}, 5 * 60 * 1000);

/* ---------------- utils ---------------- */
const wait = (ms) => new Promise(r => setTimeout(r, ms));

function getCooldownKey(cmdName, userId) { return `${cmdName}:${userId}`; }
function getCooldownLeft(cmdName, userId) {
  const left = (cooldowns.get(getCooldownKey(cmdName, userId)) || 0) - Date.now();
  return left > 0 ? left : 0;
}
function armCooldown(cmdName, userId, seconds) {
  const s = Number(seconds || 0);
  if (!s) return;
  const until = Date.now() + s * 1000;
  const key = getCooldownKey(cmdName, userId);
  cooldowns.set(key, until);
  setTimeout(() => cooldowns.delete(key), s * 1000 + 500);
}

function safeHas(me, perm) {
  try { return !!me?.permissions?.has?.(perm); } catch { return false; }
}

async function safeDelete(msg, reason) {
  try { await msg.delete().catch(() => {}); } catch {}
}

async function safeDM(user, content) {
  try { await user.send(content).catch(() => {}); } catch {}
}

async function sendGuardLog(guild, embed) {
  try {
    const chId = LOG_CHANNELS.GUARD_LOG || LOG_CHANNELS.BOT_LOG;
    if (!chId) return;
    const ch = guild.channels.cache.get(chId) || await guild.channels.fetch(chId).catch(() => null);
    if (!ch) return;
    await ch.send({ embeds: [embed] }).catch(() => {});
  } catch {}
}

function guardEmbed(title, lines, color = Colors.Orange) {
  return new EmbedBuilder()
    .setTitle(title)
    .setColor(color)
    .setDescription(lines.join('\n'))
    .setTimestamp();
}

// Bot sahibi kontrolü
function isBotOwner(userId) {
  try {
    if (!BOT_OWNER_ID) return false;
    if (Array.isArray(BOT_OWNER_ID)) {
      return BOT_OWNER_ID.some(id => String(userId) === String(id));
    }
    return String(userId) === String(BOT_OWNER_ID);
  } catch {
    return false;
  }
}

async function isWhitelisted(guildId, userId, actionKey = 'all') {
  // Bot sahibi her zaman muaf - EN ÖNCE
  if (isBotOwner(userId)) return true;
  
  // DB modeli
  try {
    if (GuardWhitelist?.isWhitelisted) {
      return !!(await GuardWhitelist.isWhitelisted(guildId, userId, actionKey));
    }
    if (GuardWhitelist?.findOne) {
      const doc = await GuardWhitelist.findOne({
        guildId,
        userId,
        $or: [{ [`permissions.${actionKey}`]: true }, { 'permissions.all': true }]
      }).lean().exec();
      if (doc) return true;
    }
  } catch {}
  // allowlist yöneticisi
  try {
    if (allowlistMgr) {
      const r = await allowlistMgr.isAllowed({ guildId, userId, roleIds: [], isBot: false });
      if (r?.ok) return true;
    }
  } catch {}
  return false;
}

function resolveCommand(cmdName) {
  const byName = commands.get(cmdName);
  if (byName) return byName;
  const real = aliases?.get?.(cmdName);
  if (real) return commands.get(real);
  return null;
}

async function incrementVoiceWarn(guildId, userId, reason, meta) {
  try {
    const warnings = require('../db/voiceWarnings');
    if (typeof warnings.warn === 'function') {
      const result = await warnings.warn(guildId, userId, { reason, meta });
      return result?.count || 0;
    }
  } catch {}
  return 0;
}

/* ---------------- main handler ---------------- */
module.exports = {
  name: 'messageCreate',
  once: false,

  async execute(client, message) {
    try {
      // DMs/bot mesajlarını yoksay
      if (!message.guild || message.author.bot) return;

      const guild = message.guild;
      const me = guild.members.me;

      /* ===== Protected mention guard ===== */
      try {
        const protectedIds = PROTECTED_IDS.map(String);
        const mentioned = message.mentions?.users;
        if (mentioned?.size) {
          const hit = mentioned.find(u => protectedIds.includes(String(u.id)));
          if (hit) {
            // whitelist değilse sil + uyar + log
            const wl = await isWhitelisted(guild.id, message.author.id, 'mentionProtected');
            if (!wl) {
              await safeDelete(message, 'Guard: protected mention');
              const count = await incrementVoiceWarn(guild.id, message.author.id, 'mention_protected', {
                target: hit.id,
                channelId: message.channelId,
                mid: message.id
              });
              await safeDM(message.author,
                `Uyarı: Bu kullanıcıyı etiketleyemezsiniz.\n` +
                `Hedef: <@${hit.id}>\n` +
                `Uyarı sayısı: **${count}/3**`
              );

              // Otomatik timeout
              if (count >= 3 && safeHas(me, PermissionFlagsBits.ModerateMembers)) {
                const m = await guild.members.fetch(message.author.id).catch(() => null);
                if (m) {
                  await m.timeout(10 * 60 * 1000, 'Guard: 3 uyarı (protected mention)').catch(() => {});
                  // sıfırla
                  try {
                    const warn = require('../db/voiceWarnings');
                    if (warn?.reset) await warn.reset(guild.id, message.author.id);
                  } catch {}
                }
              }

              // Log
              const emb = guardEmbed('🛡️ Guard: Protected Mention Engellendi', [
                `• Yazan: ${message.author.tag} (\`${message.author.id}\`)`,
                `• Hedef: <@${hit.id}> (\`${hit.id}\`)`,
                `• Kanal: <#${message.channelId}>`,
                `• İçerik: ${message.content?.length ? '```' + message.content.slice(0, 800) + '```' : '_yok_'}`
              ], Colors.Red);
              emb.setURL?.(message.url);
              await sendGuardLog(guild, emb);

              return; // mesaj komut olsa bile devam etme
            }
          }
        }
      } catch (e) {
        logger.error('[messageCreate] mention guard failed', e, client).catch(() => {});
      }

      /* ===== Prefix/Command handling ===== */
      const prefix = String(PREFIX || '.'); // fallback
      if (!message.content?.startsWith(prefix)) return;

      // basic parsing
      const raw = message.content.slice(prefix.length).trim();
      if (!raw.length) return;

      const parts = raw.split(/\s+/g);
      const cmdName = (parts.shift() || '').toLowerCase();
      if (!cmdName) return;

      const cmd = resolveCommand(cmdName);
      if (!cmd) return;

      // anti double-exec on same message
      if (message[RUNNING_FLAG]) return;
      message[RUNNING_FLAG] = true;

      // Check for command spam
      const spamCheck = guard.isCommandSpamming(message.guild.id, message.author.id);
      if (spamCheck.blocked) {
        const remaining = Math.ceil(spamCheck.remainingMs / 1000);
        try {
          await message.reply({ content: `Çok hızlı komut kullanıyorsun! 🚫 ${remaining} saniye sonra tekrar dene.` });
        } catch {}
        delete message[RUNNING_FLAG];
        return;
      }

      // cooldown
      const left = getCooldownLeft(cmd.name, message.author.id);
      if (left > 0) {
        const sec = Math.ceil(left / 1000);
        try {
          await message.reply({ content: `Bu komutu biraz yavaş kullan 😅 **${sec} sn** sonra tekrar dene.` });
        } catch {}
        delete message[RUNNING_FLAG];
        return;
      }

      // modOnly kontrol
      if (cmd.modOnly) {
        const member = message.member;
        const isMod =
          member?.permissions?.has(PermissionFlagsBits.KickMembers) ||
          member?.permissions?.has(PermissionFlagsBits.BanMembers) ||
          member?.permissions?.has(PermissionFlagsBits.ModerateMembers) ||
          member?.permissions?.has(PermissionFlagsBits.Administrator);
        if (!isMod) {
          try { await message.reply({ content: 'Bu komutu kullanmak için yetkin yok.' }); } catch {}
          return;
        }
      }

      // guildOnly default: true (mesaj zaten guild’de)
      // arg kontrol (opsiyonel)
      if (cmd.minArgs && parts.length < cmd.minArgs) {
        try { await message.reply({ content: `Kullanım: ${prefix}${cmd.name} ${cmd.usage || ''}`.trim() }); } catch {}
        return;
      }

      // execute güvenli sarmalayıcı
      try {
        // Eğer komut prefix ile kullanılmak üzere bir `execute` sağlamıyorsa, kibarca bildir
        if (typeof cmd.execute !== 'function') {
          try { await message.reply({ content: 'Bu komut prefix ile kullanılamaz.' }); } catch {}
        } else {
          // bazı komutlar (vakit alan) typing göstermek isteyebilir
          if (cmd.typing) { try { await message.channel.sendTyping(); } catch {} }

          // Eski message-komutu imzası: (client, message, args)
          await Promise.resolve(cmd.execute(client, message, parts));
        }

      } catch (err) {
        logger.error('[messageCreate] command error', err, client).catch(() => {});
        try {
          await message.reply({ content: 'Komut çalıştırılırken hata oluştu.' });
        } catch {}
      } finally {
        // İstatistikleri güncelle
        try {
          await client.stats.trackCommand(cmd.name, message.guild);
        } catch (err) {
          logger.error('Komut istatistiği güncellenirken hata:', err);
        }

        armCooldown(cmd.name, message.author.id, cmd.cooldown || 0);
        // flag temizle (aynı mesajda tekrar tetikleme olmasın ama yine de temiz tutalım)
        try { delete message[RUNNING_FLAG]; } catch {}
      }

    } catch (e) {
      logger.error('[messageCreate] fatal error', e, client).catch(() => {});
      // son çare: sessizce yut
    }
  }
};
