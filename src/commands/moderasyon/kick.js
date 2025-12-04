// src/commands/moderasyon/kick.js
/**
 * @fileoverview Kick komutu - Kullanıcıları sunucudan atma
 * @module commands/moderasyon/kick
 */

const {
  PermissionFlagsBits,
  EmbedBuilder,
  SlashCommandBuilder,
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  ComponentType,
} = require('discord.js');
const { LOG_CHANNELS, BOT_OWNER_ID } = require('../../config/constants');
const logger = require('../../utils/logger');
const rateLimiter = require('../../utils/rateLimiter');
const { sanitizeReason, safeDm } = require('../../utils/modHelpers');

// Profesyonel & mat renkler
const COLOR_OK   = 0x57F287; // Discord green (yumuşak yeşil)
const COLOR_ERR  = 0xED4245; // Discord red (yumuşak kırmızı)
const COLOR_INFO = 0x5865F2; // Discord blurple (yumuşak mavi)
const PROMPT_MS  = 30_000;

/* ---------------- helpers ---------------- */
const ok   = (t, d) => new EmbedBuilder().setColor(COLOR_OK).setTitle(t).setDescription(d).setTimestamp();
const err  = (t, d) => new EmbedBuilder().setColor(COLOR_ERR).setTitle(t).setDescription(d).setTimestamp();
const info = (t, d) => new EmbedBuilder().setColor(COLOR_INFO).setTitle(t).setDescription(d).setTimestamp();

async function sendLog(guild, payload) {
  try {
    const id =
      LOG_CHANNELS?.KICK_HUMMER_LOG ||
      LOG_CHANNELS?.CEZALI_LOG      ||
      LOG_CHANNELS?.BOT_LOG;
    if (!id) return;
    const ch = guild.channels.cache.get(id) || await guild.channels.fetch(id).catch(() => null);
    if (ch) await ch.send(payload).catch(() => {});
  } catch {}
}

function canActKick(moderator, target, me) {
  if (!target) return { ok: false, why: 'Hedef bulunamadı veya sunucuda değil.' };
  if (!me.permissions.has(PermissionFlagsBits.KickMembers)) return { ok: false, why: 'Botun **Kick** izni yok.' };
  if (!moderator.permissions.has(PermissionFlagsBits.KickMembers)) return { ok: false, why: 'Senin **Kick** iznin yok.' };

  if (moderator.id === target.id) return { ok: false, why: 'Kendini atamazsın.' };
  if (target.id === moderator.guild.ownerId) return { ok: false, why: 'Sunucu sahibini atamazsın.' };

  // Mod > Hedef ve Bot > Hedef olmalı
  if (moderator.roles.highest.comparePositionTo(target.roles.highest) <= 0 &&
      moderator.id !== moderator.guild.ownerId) {
    return { ok: false, why: 'Hedefin rolü seninle eşit veya daha yüksek.' };
  }
  if (me.roles.highest.comparePositionTo(target.roles.highest) <= 0) {
    return { ok: false, why: 'Hedefin rolü botunkinden yüksek/eşit.' };
  }
  if (!target.kickable) return { ok: false, why: 'Bu kullanıcı kicklenemiyor (yetki/hiyerarşi).' };
  return { ok: true };
}

function confirmRow(authorId) {
  return new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId(`kick_ok:${authorId}`).setStyle(ButtonStyle.Success).setLabel('✅ Onayla'),
    new ButtonBuilder().setCustomId(`kick_no:${authorId}`).setStyle(ButtonStyle.Danger).setLabel('❌ İptal')
  );
}

async function askConfirm(channel, authorId, targetText, reason) {
  const msg = await channel.send({
    embeds: [info('Kick Onayı',
      `Belirtilen üye **${targetText}** sunucudan **atılacak**.\n` +
      `• Sebep: **${reason}**\n\nOnaylıyor musun? (30 sn)`)],
    components: [confirmRow(authorId)]
  });

  try {
    const i = await msg.awaitMessageComponent({
      componentType: ComponentType.Button,
      time: PROMPT_MS,
      filter: it => it.user.id === authorId && /^kick_(ok|no):/.test(it.customId)
    });
    await i.deferUpdate().catch(() => {});
    const okClicked = i.customId.startsWith('kick_ok:');

    // disable buttons
    try {
      const rows = msg.components.map(r => ActionRowBuilder.from(r));
      rows.forEach(row => row.components.forEach(c => c.setDisabled(true)));
      await msg.edit({ components: rows });
    } catch {}

    return { ok: okClicked };
  } catch {
    try {
      const rows = msg.components.map(r => ActionRowBuilder.from(r));
      rows.forEach(row => row.components.forEach(c => c.setDisabled(true)));
      await msg.edit({ components: rows });
    } catch {}
    return { ok: false, timeout: true };
  }
}

/**
 * Rate limit kontrolü
 * @param {string} userId - Kullanıcı ID
 * @param {string} guildId - Guild ID
 * @returns {{ allowed: boolean, remaining: number, resetAt: number }}
 */
function checkRateLimit(userId, guildId) {
  return rateLimiter.checkUser(userId, 'kick', 5, 10000); // 10 saniyede max 5 kick
}

async function tryDM(user, guildName, reason) {
  await safeDm(user, `**${guildName}** sunucusundan atıldın.\nSebep: ${reason}`);
}

/* ---------------- Prefix ---------------- */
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

    if (!message.member.permissions.has(PermissionFlagsBits.KickMembers))
      return message.reply({ embeds: [err('Yetki Yok', 'Bu komut için **Üye Atma (Kick)** izni gerekiyor.')] });
    if (!message.guild.members.me.permissions.has(PermissionFlagsBits.KickMembers))
      return message.reply({ embeds: [err('Bot İzni Eksik', 'Botun **Üye Atma (Kick)** izni yok.')] });

  // Input validation: ID kontrolü
  const target =
    message.mentions.members.first() ||
    (args[0] && /^\d{17,20}$/.test(String(args[0]).trim()) && message.guild.members.cache.get(String(args[0]).trim())) ||
    null;

  if (!target) {
    return message.channel.send({ embeds: [err('Hedef Bulunamadı',
      'Lütfen atılacak bir kullanıcı **etiketleyin** veya **geçerli bir ID** verin. (Kick için üye sunucuda olmalı)')] });
  }

  // Reason sanitization
  const rawReason = args.slice(message.mentions.members.size ? 1 : 1).join(' ').trim();
  const reason = rawReason ? sanitizeReason(rawReason, 512) : 'Belirtilmedi';

  const act = canActKick(message.member, target, message.guild.members.me);
  if (!act.ok) return message.channel.send({ embeds: [err('İşlem Gerçekleşmedi', act.why)] });

  // Onay ekranı (reply yerine channel.send)
  const conf = await askConfirm(message.channel, message.author.id, `${target.user.tag} \`${target.id}\``, reason);
  if (!conf.ok) {
    const why = conf.timeout ? 'Süre dolduğu için işlem iptal edildi.' : 'İşlem iptal edildi.';
    return message.channel.send({ embeds: [err('İptal', why)] });
  }

  // DM - sessiz
  await tryDM(target.user, message.guild.name, reason);

  try {
    await target.kick(`${reason} | By ${message.author.tag} (${message.author.id})`);
    
    // Kick istatistikleri (guild üye sayısı)
    const memberCount = message.guild.memberCount;
    
    const emb = ok('Atıldı',
      `Hedef: **${target.user.tag} \`${target.id}\`**\nSebep: **${reason}**`
    )
    .addFields(
      { name: 'Yetkili', value: `${message.author.tag} \`${message.author.id}\``, inline: true },
      { name: 'Sunucu Üye Sayısı', value: `${memberCount}`, inline: true },
      { name: 'Tarih', value: `<t:${Math.floor(Date.now() / 1000)}:F>`, inline: true }
    );

    await message.channel.send({ embeds: [emb] });
    await sendLog(message.guild, { embeds: [emb] });
  } catch (e) {
    logger.error('Kick:Execute', e, client);
    await message.channel.send({ embeds: [err('Hata', 'Kullanıcı atılırken hata oluştu (izin/hiyerarşi/RateLimit).')] });
  }
  } catch (e) {
    logger.error('Kick:Execute:Outer', e, client);
    await message.channel.send({ embeds: [err('Hata', 'Bir hata oluştu.')] }).catch(() => {});
  }
}

/* ---------------- Slash ---------------- */
const data = new SlashCommandBuilder()
  .setName('kick')
  .setDescription('Belirtilen kullanıcıyı sunucudan atar')
  .addUserOption(o => o.setName('kullanici').setDescription('Atılacak kullanıcı').setRequired(true))
  .addStringOption(o => o.setName('sebep').setDescription('Atılma sebebi'))
  .setDefaultMemberPermissions(PermissionFlagsBits.KickMembers);

/**
 * Slash komut handler
 * @param {import('discord.js').ChatInputCommandInteraction} interaction - Interaction objesi
 * @returns {Promise<void>}
 */
async function slashExecute(interaction) {
  try {
    if (!interaction.memberPermissions.has(PermissionFlagsBits.KickMembers))
      return interaction.reply({ embeds: [err('Yetki Yok', 'Bu komut için **Üye Atma (Kick)** izni gerekiyor.')], ephemeral: true });
    if (!interaction.guild.members.me.permissions.has(PermissionFlagsBits.KickMembers))
      return interaction.reply({ embeds: [err('Bot İzni Eksik', 'Botun **Üye Atma (Kick)** izni yok.')], ephemeral: true });
    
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
    let reason = interaction.options.getString('sebep') || 'Belirtilmedi';
    reason = sanitizeReason(reason, 512);

  if (!member)
    return interaction.reply({ embeds: [err('Hedef Bulunamadı', 'Kullanıcı bulunamadı (kick için üye sunucuda olmalı).')], ephemeral: true });

  const act = canActKick(interaction.member, member, interaction.guild.members.me);
  if (!act.ok) return interaction.reply({ embeds: [err('İşlem Gerçekleşmedi', act.why)], ephemeral: true });

  // Slash için de onay
  await interaction.reply({
    embeds: [info('Kick Onayı',
      `Belirtilen üye **<@${member.id}>** sunucudan **atılacak**.\n` +
      `• Sebep: **${reason}**\n\nOnaylıyor musun? (30 sn)`)],
    components: [confirmRow(interaction.user.id)]
  });

  const msg = await interaction.fetchReply();
  let okClicked = false, timeout = false;

  try {
    const i = await msg.awaitMessageComponent({
      componentType: ComponentType.Button,
      time: PROMPT_MS,
      filter: it => it.user.id === interaction.user.id && /^kick_(ok|no):/.test(it.customId)
    });
    await i.deferUpdate().catch(() => {});
    okClicked = i.customId.startsWith('kick_ok:');
  } catch {
    timeout = true;
  }

  // disable buttons
  try {
    const rows = msg.components.map(r => ActionRowBuilder.from(r));
    rows.forEach(row => row.components.forEach(c => c.setDisabled(true)));
    await msg.edit({ components: rows });
  } catch {}

  if (!okClicked) {
    const why = timeout ? 'Süre dolduğu için işlem iptal edildi.' : 'İşlem iptal edildi.';
    return interaction.followUp({ embeds: [err('İptal', why)] });
  }

  // DM - sessiz
  await tryDM(member.user, interaction.guild.name, reason);

  try {
    await member.kick(`${reason} | By ${interaction.user.tag} (${interaction.user.id})`);
    
    // Kick istatistikleri (guild üye sayısı)
    const memberCount = interaction.guild.memberCount;
    
    const emb = ok('Atıldı',
      `Hedef: **${member.user.tag} \`${member.id}\`**\nSebep: **${reason}**`
    )
    .addFields(
      { name: 'Yetkili', value: `${interaction.user.tag} \`${interaction.user.id}\``, inline: true },
      { name: 'Sunucu Üye Sayısı', value: `${memberCount}`, inline: true },
      { name: 'Tarih', value: `<t:${Math.floor(Date.now() / 1000)}:F>`, inline: true }
    );

    await interaction.followUp({ embeds: [emb] });
    await sendLog(interaction.guild, { embeds: [emb] });
  } catch (e) {
    logger.error('Kick:SlashExecute', e, interaction.client);
    await interaction.followUp({ embeds: [err('Hata', 'Kullanıcı atılırken hata oluştu.')] });
  }
  } catch (e) {
    logger.error('Kick:SlashExecute:Outer', e, interaction.client);
    if (interaction.replied || interaction.deferred) {
      await interaction.followUp({ embeds: [err('Hata', 'Bir hata oluştu.')] }).catch(() => {});
    } else {
      await interaction.reply({ embeds: [err('Hata', 'Bir hata oluştu.')], ephemeral: true }).catch(() => {});
    }
  }
}

module.exports = {
  name: 'kick',
  description: 'Kullanıcıyı sunucudan atar (onay ekranı + log)',
  aliases: ['at'],
  async execute(client, message, args) { return execute(client, message, args); },
  data,
  async slashExecute(interaction) { return slashExecute(interaction); }
};
