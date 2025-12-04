// src/commands/moderasyon/warn.js
/**
 * @fileoverview Warn komutu - Kullanıcıları uyarma
 * @module commands/moderasyon/warn
 */

const {
  PermissionFlagsBits,
  EmbedBuilder,
  SlashCommandBuilder,
} = require('discord.js');
const { LOG_CHANNELS, BOT_OWNER_ID } = require('../../config/constants');
const logger = require('../../utils/logger');
const rateLimiter = require('../../utils/rateLimiter');
const { sanitizeReason, safeDm } = require('../../utils/modHelpers');

// Profesyonel & mat renkler
const COLOR_OK  = 0xFEE75C; // Discord yellow (yumuşak sarı)
const COLOR_ERR = 0xED4245; // Discord red (yumuşak kırmızı)

const ok  = (t, d) => new EmbedBuilder().setColor(COLOR_OK).setTitle(t).setDescription(d).setTimestamp();
const err = (t, d) => new EmbedBuilder().setColor(COLOR_ERR).setTitle(t).setDescription(d).setTimestamp();

function canWarn(moderator, target, me) {
  if (!target) return { ok: false, why: 'Hedef bulunamadı veya sunucuda değil.' };

  // Yetki: KickMembers yeterli (istersen ManageMessages yapabilirsin)
  if (!moderator.permissions.has(PermissionFlagsBits.KickMembers))
    return { ok: false, why: 'Bu komut için **KickMembers** izni gerekiyor.' };

  if (!me.permissions.has(PermissionFlagsBits.SendMessages))
    return { ok: false, why: 'Botun burada mesaj gönderme izni yok.' };

  if (moderator.id === target.id)
    return { ok: false, why: 'Kendini uyaramazsın 🙂' };

  if (target.id === moderator.guild.ownerId)
    return { ok: false, why: 'Sunucu sahibini uyarmazsın.' };

  // Hiyerarşi
  if (moderator.roles.highest.comparePositionTo(target.roles.highest) <= 0 &&
      moderator.id !== moderator.guild.ownerId) {
    return { ok: false, why: 'Hedefin rolü seninle eşit veya daha yüksek.' };
  }
  if (me.roles.highest.comparePositionTo(target.roles.highest) <= 0) {
    return { ok: false, why: 'Hedefin rolü botunkinden yüksek/eşit.' };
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
  return rateLimiter.checkUser(userId, 'warn', 10, 10000); // 10 saniyede max 10 warn
}

async function tryDM(user, guildName, reason) {
  await safeDm(user, 
    `**${guildName}** sunucusunda **uyarı** aldın.\nSebep: ${reason}\n` +
    `Lütfen kurallara uy ve tekrarını yapma.`
  );
}

async function sendLog(guild, payload) {
  try {
    const id = LOG_CHANNELS?.CEZALI_LOG || LOG_CHANNELS?.BOT_LOG;
    if (!id) return;
    const ch = guild.channels.cache.get(id) || await guild.channels.fetch(id).catch(() => null);
    if (ch) await ch.send(payload).catch(() => {});
  } catch {}
}

/* ---------------- Prefix ----------------
 * Kullanım:
 *   .warn @kullanıcı [sebep]
 *   .warn 1234567890 Reklam/spam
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

  if (!target)
    return message.channel.send({ embeds: [err('Hedef Bulunamadı', 'Lütfen uyarılacak kişiyi **etiketle** ya da **ID** ver.')] });

  // Reason sanitization
  const rawReason = args.slice(message.mentions.members.size ? 1 : 1).join(' ').trim();
  const reason = rawReason ? sanitizeReason(rawReason, 512) : 'Belirtilmedi';

  const act = canWarn(message.member, target, message.guild.members.me);
  if (!act.ok) return message.channel.send({ embeds: [err('İşlem Gerçekleşmedi', act.why)] });

  // DM bilgilendirme (sessiz hata)
  await tryDM(target.user, message.guild.name, reason);

  // Public bilgi + log
  // Warn sayısı takibi (basit - sadece gösterim için)
  const warnCount = 1; // İleride DB'ye kaydedilebilir
  
  const emb = ok('Uyarı Verildi',
    `Hedef: **${target.user.tag} \`${target.id}\`**\nSebep: **${reason}**`
  )
  .addFields(
    { name: 'Yetkili', value: `${message.author.tag} \`${message.author.id}\``, inline: true },
    { name: 'Uyarı Sayısı', value: `${warnCount}`, inline: true },
    { name: 'Tarih', value: `<t:${Math.floor(Date.now() / 1000)}:F>`, inline: true }
  )
  .setFooter({ text: 'Not: 3 uyarı sonrası otomatik mute uygulanabilir' });

  try {
    await message.channel.send({ embeds: [emb] });
    await sendLog(message.guild, { embeds: [emb] });
  } catch (e) {
    logger.error('Warn:Execute', e, client);
    await message.channel.send({ embeds: [err('Hata', 'Uyarı anonsu/logu gönderilirken hata oluştu.')] });
  }
  } catch (e) {
    logger.error('Warn:Execute:Outer', e, client);
    await message.channel.send({ embeds: [err('Hata', 'Bir hata oluştu.')] }).catch(() => {});
  }
}

/* ---------------- Slash ----------------
 * /warn kullanıcı:@.. sebep:"metin"
 */
const data = new SlashCommandBuilder()
  .setName('warn')
  .setDescription('Kullanıcıyı uyarır (basit, kayıt tutulmaz)')
  .addUserOption(o =>
    o.setName('kullanici')
     .setDescription('Uyarılacak kullanıcı')
     .setRequired(true)
  )
  .addStringOption(o =>
    o.setName('sebep')
     .setDescription('Uyarı sebebi (örn: spam, hakaret)')
  )
  .setDefaultMemberPermissions(PermissionFlagsBits.KickMembers);

/**
 * Slash komut handler
 * @param {import('discord.js').ChatInputCommandInteraction} interaction - Interaction objesi
 * @returns {Promise<void>}
 */
async function slashExecute(interaction) {
  try {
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
    // Reason sanitization
    const rawReason = interaction.options.getString('sebep');
    const reason = rawReason ? sanitizeReason(rawReason, 512) : 'Belirtilmedi';

  if (!member)
    return interaction.reply({ embeds: [err('Hedef Bulunamadı', 'Kullanıcı bulunamadı.')], ephemeral: true });

  const act = canWarn(interaction.member, member, interaction.guild.members.me);
  if (!act.ok) return interaction.reply({ embeds: [err('İşlem Gerçekleşmedi', act.why)], ephemeral: true });

  await interaction.deferReply();

  // DM bilgilendirme (sessiz)
  await tryDM(member.user, interaction.guild.name, reason);

  // Warn sayısı takibi (basit - sadece gösterim için)
  const warnCount = 1; // İleride DB'ye kaydedilebilir
  
  const emb = ok('Uyarı Verildi',
    `Hedef: **${member.user.tag} \`${member.id}\`**\nSebep: **${reason}**`
  )
  .addFields(
    { name: 'Yetkili', value: `${interaction.user.tag} \`${interaction.user.id}\``, inline: true },
    { name: 'Uyarı Sayısı', value: `${warnCount}`, inline: true },
    { name: 'Tarih', value: `<t:${Math.floor(Date.now() / 1000)}:F>`, inline: true }
  )
  .setFooter({ text: 'Not: 3 uyarı sonrası otomatik mute uygulanabilir' });

  try {
    await interaction.editReply({ embeds: [emb] });
    await sendLog(interaction.guild, { embeds: [emb] });
  } catch (e) {
    logger.error('Warn:SlashExecute', e, interaction.client);
    await interaction.editReply({ embeds: [err('Hata', 'Uyarı anonsu/logu gönderilirken hata oluştu.')] });
  }
  } catch (e) {
    logger.error('Warn:SlashExecute:Outer', e, interaction.client);
    if (interaction.replied || interaction.deferred) {
      await interaction.editReply({ embeds: [err('Hata', 'Bir hata oluştu.')] }).catch(() => {});
    } else {
      await interaction.reply({ embeds: [err('Hata', 'Bir hata oluştu.')], ephemeral: true }).catch(() => {});
    }
  }
}

module.exports = {
  name: 'warn',
  description: 'Kullanıcıyı uyarır (basit)',
  aliases: ['uyar'],
  async execute(client, message, args) { return execute(client, message, args); },
  data,
  async slashExecute(interaction) { return slashExecute(interaction); }
};
