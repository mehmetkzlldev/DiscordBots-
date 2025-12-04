// src/commands/moderasyon/mute.js
/**
 * @fileoverview Mute komutu - Kullanıcıları susturma (timeout)
 * @module commands/moderasyon/mute
 */

const {
  PermissionFlagsBits,
  EmbedBuilder,
  SlashCommandBuilder
} = require('discord.js');
const { LOG_CHANNELS, BOT_OWNER_ID } = require('../../config/constants');
const logger = require('../../utils/logger');
const rateLimiter = require('../../utils/rateLimiter');
const { sanitizeReason, safeDm, parseDuration } = require('../../utils/modHelpers');

// Profesyonel & mat renkler
const COLOR_OK  = 0x57F287; // Discord green (yumuşak yeşil)
const COLOR_ERR = 0xED4245; // Discord red (yumuşak kırmızı)

const ok  = (t, d) => new EmbedBuilder().setColor(COLOR_OK).setTitle(t).setDescription(d).setTimestamp();
const err = (t, d) => new EmbedBuilder().setColor(COLOR_ERR).setTitle(t).setDescription(d).setTimestamp();

/**
 * Rate limit kontrolü
 * @param {string} userId - Kullanıcı ID
 * @param {string} guildId - Guild ID
 * @returns {{ allowed: boolean, remaining: number, resetAt: number }}
 */
function checkRateLimit(userId, guildId) {
  return rateLimiter.checkUser(userId, 'mute', 5, 10000); // 10 saniyede max 5 mute
}

// Discord timeout üst sınırı ~28 gün
const MAX_TIMEOUT_MS = 28 * 24 * 60 * 60 * 1000;

// hiyerarşi/izin kontrolü
function canActMute(moderator, target, me) {
  if (!target) return { ok: false, why: 'Hedef bulunamadı veya sunucuda değil.' };
  if (!me.permissions.has(PermissionFlagsBits.ModerateMembers))
    return { ok: false, why: 'Botun **Üyeleri Zaman Aşımına Alma (Moderate)** izni yok.' };
  if (!moderator.permissions.has(PermissionFlagsBits.ModerateMembers))
    return { ok: false, why: 'Bu komut için **ModerateMembers** izni gerekiyor.' };

  if (moderator.id === target.id) return { ok: false, why: 'Kendini susturamazsın.' };
  if (target.id === moderator.guild.ownerId) return { ok: false, why: 'Sunucu sahibini susturamazsın.' };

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

async function tryDM(user, guildName, minutesOrText, reason) {
  const durText = typeof minutesOrText === 'string'
    ? minutesOrText
    : `${minutesOrText} dakika`;
  await safeDm(user, `**${guildName}** sunucusunda **${durText}** süreyle susturuldun.\nSebep: ${reason}`);
}

async function sendLog(guild, payload) {
  try {
    const id =
      LOG_CHANNELS?.MUTE_HUMMER_LOG ||
      LOG_CHANNELS?.TIMEOUT_LOG     ||
      LOG_CHANNELS?.BOT_LOG;
    if (!id) return;
    const ch = guild.channels.cache.get(id) || await guild.channels.fetch(id).catch(()=>null);
    if (ch) await ch.send(payload).catch(()=>{});
  } catch {}
}

/* ---------------- Prefix ----------------
 * Kullanım:
 *   .mute @kullanici 10       -> 10 dk
 *   .mute 123456... 2h Spam   -> 2 saat "Spam"
 *   .mute @kullanici 1d2h     -> 1 gün 2 saat
 * Süre verilmezse varsayılan 10 dk.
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
    if (!message.guild) return message.reply({ embeds: [err('Geçersiz Yer', 'Bu komut sadece sunucularda kullanılabilir.')] });
    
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

  // izinleri erken kontrol
  if (!message.member.permissions.has(PermissionFlagsBits.ModerateMembers))
    return message.channel.send({ embeds: [err('Yetki Yok', 'Bu komut için **ModerateMembers** izni gerekiyor.')] });
  if (!message.guild.members.me.permissions.has(PermissionFlagsBits.ModerateMembers))
    return message.channel.send({ embeds: [err('Bot İzni Eksik', 'Botun **ModerateMembers** izni yok.')] });

  if (!target)
    return message.channel.send({ embeds: [err('Hedef Bulunamadı', 'Lütfen susturulacak kişiyi **etiketle** ya da **ID** ver.')] });

  const rawDur = args[1] || '10'; // varsayılan 10 dk
  const ms = parseDuration(rawDur);
  
  // Input validation: Süre kontrolü
  if (!ms || ms <= 0) {
    return message.channel.send({ embeds: [err('Geçersiz Süre', 'Örnekler: `10`, `15m`, `2h`, `1d2h30m`')] });
  }
  
  // Reason sanitization
  const rawReason = args.slice(2).join(' ').trim();
  const reason = rawReason ? sanitizeReason(rawReason, 512) : 'Belirtilmedi';

  if (!ms) return message.channel.send({ embeds: [err('Geçersiz Süre', 'Örnekler: `10`, `15m`, `2h`, `1d2h30m`')] });
  if (ms > MAX_TIMEOUT_MS)
    return message.channel.send({ embeds: [err('Sınır Aşıldı', 'Discord timeout üst sınırı **28 gün**. Daha kısa bir süre gir.')] });

  const act = canActMute(message.member, target, message.guild.members.me);
  if (!act.ok) return message.channel.send({ embeds: [err('İşlem Gerçekleşmedi', act.why)] });

  // DM bilgilendirme (sessiz)
  await tryDM(target.user, message.guild.name, rawDur, reason);

  try {
    // Discord timeout uygula
    await target.timeout(ms, `${reason} | By ${message.author.tag} (${message.author.id})`);

    // Muted rolü bul veya oluştur
    let mutedRole = message.guild.roles.cache.find(r => r.name.toLowerCase() === 'muted');
    if (!mutedRole) {
      mutedRole = await message.guild.roles.create({
        name: 'Muted',
        color: '#999999',
        permissions: [],
        reason: 'Auto-created by mute command'
      });
    }

    // Muted rolü ver
    await target.roles.add(mutedRole, `Mute: ${reason}`);

    // Kanal yazma izinlerini engelle (optional, timeout zaten yapar ama emin olmak için)
    // for (const [_, channel] of message.guild.channels.cache) {
    //   if (!channel.permissionOverwrites) continue;
    //   await channel.permissionOverwrites.create(target, {
    //     SendMessages: false,
    //     AddReactions: false,
    //     CreatePublicThreads: false,
    //     CreatePrivateThreads: false
    //   }).catch(()=>{});
    // }

    const minutes = Math.max(1, Math.round(ms / 60000));
    const unmuteTime = new Date(Date.now() + ms);
    
    const emb = ok('Susturuldu',
      `Hedef: **${target.user.tag} \`${target.id}\`**\nSüre: **${rawDur}** (~${minutes} dk)\nRol: **Muted** eklenmiştir\nSebep: **${reason}**`
    )
    .addFields(
      { name: 'Yetkili', value: `${message.author.tag} \`${message.author.id}\``, inline: true },
      { name: 'Susturma Bitiş', value: `<t:${Math.floor(unmuteTime.getTime() / 1000)}:R>`, inline: true },
      { name: 'Tarih', value: `<t:${Math.floor(Date.now() / 1000)}:F>`, inline: true }
    );

    await message.channel.send({ embeds: [emb] });
    await sendLog(message.guild, { embeds: [emb] });
  } catch (e) {
    logger.error('Mute:Execute', e, client);
    await message.channel.send({ embeds: [err('Hata', 'Susturma sırasında hata oluştu (izin/hiyerarşi/RateLimit).')] });
  }
  } catch (e) {
    logger.error('Mute:Execute:Outer', e, client);
    await message.channel.send({ embeds: [err('Hata', 'Bir hata oluştu.')] }).catch(() => {});
  }
}

/* ---------------- Slash ----------------
 * /mute kullanıcı:@.. süre: "15m" sebep:"spam"
 * süre verilmezse 10 dk.
 */
const data = new SlashCommandBuilder()
  .setName('mute')
  .setDescription('Kullanıcıyı belirtilen süre susturur (timeout)')
  .addUserOption(o => o.setName('kullanici').setDescription('Susturulacak kullanıcı').setRequired(true))
  .addStringOption(o => o.setName('sure').setDescription('Süre (ör: 10, 15m, 2h, 1d2h30m)'))
  .addStringOption(o => o.setName('sebep').setDescription('Sebep'))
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

    const rawDur = interaction.options.getString('sure') || '10';
    const ms = parseDuration(rawDur);
    
    // Input validation: Süre kontrolü
    if (!ms || ms <= 0) {
      return interaction.reply({ embeds: [err('Geçersiz Süre', 'Örnekler: `10`, `15m`, `2h`, `1d2h30m`')], ephemeral: true });
    }
    
    // Reason sanitization
    const rawReason = interaction.options.getString('sebep');
    const reason = rawReason ? sanitizeReason(rawReason, 512) : 'Belirtilmedi';

  if (!ms) return interaction.reply({ embeds: [err('Geçersiz Süre', 'Örnekler: `10`, `15m`, `2h`, `1d2h30m`')], ephemeral: true });
  if (ms > MAX_TIMEOUT_MS)
    return interaction.reply({ embeds: [err('Sınır Aşıldı', 'Discord timeout üst sınırı **28 gün**.')], ephemeral: true });

  const act = canActMute(interaction.member, member, interaction.guild.members.me);
  if (!act.ok) return interaction.reply({ embeds: [err('İşlem Gerçekleşmedi', act.why)], ephemeral: true });

  await interaction.deferReply();

  // DM bilgilendirme (sessiz)
  await tryDM(member.user, interaction.guild.name, rawDur, reason);

  try {
    // Discord timeout uygula
    await member.timeout(ms, `${reason} | By ${interaction.user.tag} (${interaction.user.id})`);

    // Muted rolü bul veya oluştur
    let mutedRole = interaction.guild.roles.cache.find(r => r.name.toLowerCase() === 'muted');
    if (!mutedRole) {
      mutedRole = await interaction.guild.roles.create({
        name: 'Muted',
        color: '#999999',
        permissions: [],
        reason: 'Auto-created by mute command'
      });
    }

    // Muted rolü ver
    await member.roles.add(mutedRole, `Mute: ${reason}`);

    const minutes = Math.max(1, Math.round(ms / 60000));
    const unmuteTime = new Date(Date.now() + ms);
    
    const emb = ok('Susturuldu',
      `Hedef: **${member.user.tag} \`${member.id}\`**\nSüre: **${rawDur}** (~${minutes} dk)\nRol: **Muted** eklenmiştir\nSebep: **${reason}**`
    )
    .addFields(
      { name: 'Yetkili', value: `${interaction.user.tag} \`${interaction.user.id}\``, inline: true },
      { name: 'Susturma Bitiş', value: `<t:${Math.floor(unmuteTime.getTime() / 1000)}:R>`, inline: true },
      { name: 'Tarih', value: `<t:${Math.floor(Date.now() / 1000)}:F>`, inline: true }
    );

    await interaction.editReply({ embeds: [emb] });
    await sendLog(interaction.guild, { embeds: [emb] });
  } catch (e) {
    logger.error('Mute:SlashExecute', e, interaction.client);
    await interaction.editReply({ embeds: [err('Hata', 'Susturma sırasında hata oluştu.')] });
  }
  } catch (e) {
    logger.error('Mute:SlashExecute:Outer', e, interaction.client);
    if (interaction.replied || interaction.deferred) {
      await interaction.editReply({ embeds: [err('Hata', 'Bir hata oluştu.')] }).catch(() => {});
    } else {
      await interaction.reply({ embeds: [err('Hata', 'Bir hata oluştu.')], ephemeral: true }).catch(() => {});
    }
  }
}

module.exports = {
  name: 'mute',
  description: 'Kullanıcıyı susturur (timeout)',
  aliases: ['sustur'],
  async execute(client, message, args) { return execute(client, message, args); },
  data,
  async slashExecute(interaction) { return slashExecute(interaction); }
};
