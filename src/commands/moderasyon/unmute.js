// src/commands/moderasyon/unmute.js
/**
 * @fileoverview Unmute komutu - Kullanıcıların susturmasını kaldırma
 * @module commands/moderasyon/unmute
 */

const {
  PermissionFlagsBits,
  EmbedBuilder,
  SlashCommandBuilder,
} = require('discord.js');
const { LOG_CHANNELS, BOT_OWNER_ID } = require('../../config/constants');
const logger = require('../../utils/logger');
const rateLimiter = require('../../utils/rateLimiter');
const { safeDm } = require('../../utils/modHelpers');

const COLOR_OK  = 0x22c55e;
const COLOR_ERR = 0xef4444;

const ok  = (t, d) => new EmbedBuilder().setColor(COLOR_OK).setTitle(t).setDescription(d).setTimestamp();
const err = (t, d) => new EmbedBuilder().setColor(COLOR_ERR).setTitle(t).setDescription(d).setTimestamp();

function canActUnmute(moderator, target, me) {
  if (!target) return { ok: false, why: 'Hedef bulunamadı veya sunucuda değil.' };

  if (!moderator.permissions.has(PermissionFlagsBits.ModerateMembers))
    return { ok: false, why: 'Bu komut için **ModerateMembers** izni gerekiyor.' };

  if (!me.permissions.has(PermissionFlagsBits.ModerateMembers))
    return { ok: false, why: 'Botun **ModerateMembers** izni yok.' };

  if (moderator.id === target.id) return { ok: false, why: 'Kendi susturmanı kaldırmana gerek yok 🙂' };
  if (target.id === moderator.guild.ownerId) return { ok: false, why: 'Sunucu sahibinin susturmasını kaldıramazsın.' };

  if (moderator.roles.highest.comparePositionTo(target.roles.highest) <= 0 &&
      moderator.id !== moderator.guild.ownerId) {
    return { ok: false, why: 'Hedefin rolü seninle eşit veya daha yüksek.' };
  }
  if (me.roles.highest.comparePositionTo(target.roles.highest) <= 0) {
    return { ok: false, why: 'Hedefin rolü botunkinden yüksek/eşit.' };
  }

  if (typeof target.timeout !== 'function') {
    return { ok: false, why: 'Bu sunucuda/sürümde **timeout** API’si desteklenmiyor.' };
  }
  return { ok: true };
}

/**
 * Rate limit kontrolü
 * @param {string} userId - Kullanıcı ID
 * @param {string} guildId - Guild ID
 * @returns {{ allowed: boolean, remaining: number, resetAt: number }}
 */
function checkRateLimit(userId, guildId) {
  return rateLimiter.checkUser(userId, 'unmute', 10, 10000); // 10 saniyede max 10 unmute
}

async function tryDM(user, guildName) {
  await safeDm(user, `**${guildName}** sunucusunda susturman kaldırıldı.`);
}

async function sendLog(guild, payload) {
  try {
    const id =
      LOG_CHANNELS?.TIMEOUT_LOG     ||
      LOG_CHANNELS?.MUTE_HUMMER_LOG ||
      LOG_CHANNELS?.BOT_LOG;
    if (!id) return;
    const ch = guild.channels.cache.get(id) || await guild.channels.fetch(id).catch(()=>null);
    if (ch) await ch.send(payload).catch(()=>{});
  } catch {}
}

/* ---------------- Prefix ----------------
 * Kullanım: .unmute @kullanici  |  .unmute 123456789012345678
 */
/**
 * Prefix komut handler
 * @param {import('discord.js').Client} client - Discord client
 * @param {import('discord.js').Message} message - Mesaj objesi
 * @param {string[]} args - Komut argümanları
 * @returns {Promise<void>}
 */
async function execute(client, message, args = []) {
  try {
    if (!message.guild)
      return message.reply({ embeds: [err('Geçersiz Yer', 'Bu komut sadece sunucularda kullanılabilir.')] });
    
    // Rate limit kontrolü (bot sahibi hariç)
    if (String(message.author.id) !== String(BOT_OWNER_ID)) {
      const rateCheck = checkRateLimit(message.author.id, message.guild.id);
      if (!rateCheck.allowed) {
        return message.reply({ 
          embeds: [err('Rate Limit', `Çok hızlı! Lütfen ${Math.ceil((rateCheck.resetAt - Date.now()) / 1000)} saniye bekleyin.`)] 
        });
      }
    }

  const target =
    message.mentions.members.first() ||
    (args[0] && message.guild.members.cache.get(args[0])) ||
    null;

  const act = canActUnmute(message.member, target, message.guild.members.me);
  if (!act.ok) return message.channel.send({ embeds: [err('İşlem Gerçekleşmedi', act.why)] });

  if (!target)
    return message.channel.send({ embeds: [err('Hedef Bulunamadı', 'Lütfen **etiketle** ya da **ID** ver.')] });

  const isMuted = typeof target.isCommunicationDisabled === 'function'
    ? target.isCommunicationDisabled()
    : false;

  if (!isMuted) {
    return message.channel.send({ embeds: [err('Susturmalı Değil', 'Kullanıcı şu an timeout durumunda görünmüyor.')] });
  }

  // DM (sessiz)
  await tryDM(target.user, message.guild.name);

  try {
    // discord.js v14: timeout(null) -> kaldırır
    await target.timeout(null, `Unmuted by ${message.author.tag} (${message.author.id})`);

    // Muted rolü kaldır
    const mutedRole = message.guild.roles.cache.find(r => r.name.toLowerCase() === 'muted');
    if (mutedRole && target.roles.cache.has(mutedRole.id)) {
      await target.roles.remove(mutedRole, `Unmute by ${message.author.tag}`);
    }

    // Susturulmuş kullanıcı sayısı
    const mutedCount = message.guild.members.cache.filter(m => 
      typeof m.isCommunicationDisabled === 'function' && m.isCommunicationDisabled()
    ).size;
    
    const emb = ok('Susturma Kaldırıldı',
      `Hedef: **${target.user.tag} \`${target.id}\`**`
    )
    .addFields(
      { name: 'Yetkili', value: `${message.author.tag} \`${message.author.id}\``, inline: true },
      { name: 'Kalan Susturulmuş', value: `${mutedCount}`, inline: true },
      { name: 'Tarih', value: `<t:${Math.floor(Date.now() / 1000)}:F>`, inline: true }
    );

    await message.channel.send({ embeds: [emb] });
    await sendLog(message.guild, { embeds: [emb] });
  } catch (e) {
    logger.error('Unmute:Execute', e, client);
    await message.channel.send({ embeds: [err('Hata', 'Susturma kaldırılırken hata oluştu (izin/hiyerarşi/RateLimit).')] });
  }
  } catch (e) {
    logger.error('Unmute:Execute:Outer', e, client);
    await message.channel.send({ embeds: [err('Hata', 'Bir hata oluştu.')] }).catch(() => {});
  }
}

/* ---------------- Slash ---------------- */
const data = new SlashCommandBuilder()
  .setName('unmute')
  .setDescription('Kullanıcının susturmasını (timeout) kaldırır')
  .addUserOption(o => o
    .setName('kullanici')
    .setDescription('Susturması kaldırılacak kullanıcı')
    .setRequired(true))
  .setDefaultMemberPermissions(PermissionFlagsBits.ModerateMembers);

/**
 * Slash komut handler
 * @param {import('discord.js').ChatInputCommandInteraction} interaction - Interaction objesi
 * @returns {Promise<void>}
 */
async function slashExecute(interaction) {
  try {
    if (!interaction.memberPermissions.has(PermissionFlagsBits.ModerateMembers))
      return interaction.reply({ embeds: [err('Yetki Yok', 'Bu komut için **ModerateMembers** izni gerekiyor.')], ephemeral: true });

    if (!interaction.guild.members.me.permissions.has(PermissionFlagsBits.ModerateMembers))
      return interaction.reply({ embeds: [err('Bot İzni Eksik', 'Botun **ModerateMembers** izni yok.')], ephemeral: true });
    
    // Rate limit kontrolü (bot sahibi hariç)
    if (String(interaction.user.id) !== String(BOT_OWNER_ID)) {
      const rateCheck = checkRateLimit(interaction.user.id, interaction.guild.id);
      if (!rateCheck.allowed) {
        return interaction.reply({ 
          embeds: [err('Rate Limit', `Çok hızlı! Lütfen ${Math.ceil((rateCheck.resetAt - Date.now()) / 1000)} saniye bekleyin.`)],
          ephemeral: true 
        });
      }
    }

  const member = interaction.options.getMember('kullanici');
  if (!member)
    return interaction.reply({ embeds: [err('Hedef Bulunamadı', 'Kullanıcı bulunamadı.')], ephemeral: true });

  if (typeof member.timeout !== 'function')
    return interaction.reply({ embeds: [err('Destek Yok', 'Bu sunucuda/sürümde **timeout** API’si desteklenmiyor.')], ephemeral: true });

  const isMuted = typeof member.isCommunicationDisabled === 'function'
    ? member.isCommunicationDisabled()
    : false;

  if (!isMuted)
    return interaction.reply({ embeds: [err('Susturmalı Değil', 'Kullanıcı şu an timeout durumunda değil.')], ephemeral: true });

  await interaction.deferReply();

  // DM (sessiz)
  await tryDM(member.user, interaction.guild.name);

  try {
    await member.timeout(null, `Unmuted by ${interaction.user.tag} (${interaction.user.id})`);

    // Muted rolü kaldır
    const mutedRole = interaction.guild.roles.cache.find(r => r.name.toLowerCase() === 'muted');
    if (mutedRole && member.roles.cache.has(mutedRole.id)) {
      await member.roles.remove(mutedRole, `Unmute by ${interaction.user.tag}`);
    }

    // Susturulmuş kullanıcı sayısı
    const mutedCount = interaction.guild.members.cache.filter(m => 
      typeof m.isCommunicationDisabled === 'function' && m.isCommunicationDisabled()
    ).size;
    
    const emb = ok('Susturma Kaldırıldı',
      `Hedef: **${member.user.tag} \`${member.id}\`**`
    )
    .addFields(
      { name: 'Yetkili', value: `${interaction.user.tag} \`${interaction.user.id}\``, inline: true },
      { name: 'Kalan Susturulmuş', value: `${mutedCount}`, inline: true },
      { name: 'Tarih', value: `<t:${Math.floor(Date.now() / 1000)}:F>`, inline: true }
    );

    await interaction.editReply({ embeds: [emb] });
    await sendLog(interaction.guild, { embeds: [emb] });
  } catch (e) {
    logger.error('Unmute:SlashExecute', e, interaction.client);
    await interaction.editReply({ embeds: [err('Hata', 'Susturma kaldırılırken hata oluştu.')] });
  }
  } catch (e) {
    logger.error('Unmute:SlashExecute:Outer', e, interaction.client);
    if (interaction.replied || interaction.deferred) {
      await interaction.editReply({ embeds: [err('Hata', 'Bir hata oluştu.')] }).catch(() => {});
    } else {
      await interaction.reply({ embeds: [err('Hata', 'Bir hata oluştu.')], ephemeral: true }).catch(() => {});
    }
  }
}

module.exports = {
  name: 'unmute',
  description: 'Kullanıcının susturmasını kaldırır',
  aliases: ['unsilence'],
  async execute(client, message, args) { return execute(client, message, args); },
  data,
  async slashExecute(interaction) { return slashExecute(interaction); }
};
