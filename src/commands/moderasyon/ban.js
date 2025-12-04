// src/commands/moderasyon/ban.js
/**
 * @fileoverview Ban komutu - Kullanıcıları sunucudan yasaklama
 * @module commands/moderasyon/ban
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
const { sanitizeReason } = require('../../utils/modHelpers');

// Profesyonel & mat renkler
const ACCENT_OK  = 0x57F287; // Discord green (yumuşak yeşil)
const ACCENT_ERR = 0xED4245; // Discord red (yumuşak kırmızı)
const PROMPT_MS  = 30_000;

// Hızlı sebep seçenekleri (sebep yazılmazsa çıkar)
const QUICK_REASONS = [
  { id: 'adv', label: 'Reklam', reason: 'Reklam / izinsiz tanıtım' },
  { id: 'ins', label: 'Hakaret', reason: 'Hakaret / toksik davranış' },
  { id: 'spm', label: 'Spam', reason: 'Spam / flood / raid' },
  { id: 'nsf', label: 'NSFW', reason: 'Uygunsuz (NSFW) içerik' },
  { id: 'oth', label: 'Diğer…', reason: null },
];

const ok  = (t, d) => new EmbedBuilder().setColor(ACCENT_OK).setTitle(t).setDescription(d).setTimestamp();
const err = (t, d) => new EmbedBuilder().setColor(ACCENT_ERR).setTitle(t).setDescription(d).setTimestamp();

async function sendLog(guild, payload) {
  try {
    const id = LOG_CHANNELS?.BAN_HUMMER_LOG || LOG_CHANNELS?.CEZALI_LOG || LOG_CHANNELS?.BOT_LOG;
    if (!id) return;
    const ch = guild.channels.cache.get(id) || await guild.channels.fetch(id).catch(() => null);
    if (ch) await ch.send(payload).catch(() => {});
  } catch {}
}

// Hiyerarşi / izin kontrolleri (member varsa kontrol edilir; ID-ban’da member olmayabilir)
function canAct(mod, targetMember, me) {
  if (!me.permissions.has(PermissionFlagsBits.BanMembers)) return { ok: false, why: 'Botun **Yasakla (Ban)** izni yok.' };
  if (!targetMember) return { ok: true }; // ID-ban: hiyerarşi kontrol edemeyiz
  if (mod.id === targetMember.id) return { ok: false, why: 'Kendini yasaklayamazsın.' };
  if (targetMember.id === mod.guild.ownerId) return { ok: false, why: 'Sunucu sahibini yasaklayamazsın.' };

  // Mod > Hedef ve Bot > Hedef olmalı
  if (mod.roles.highest.comparePositionTo(targetMember.roles.highest) <= 0 && mod.id !== mod.guild.ownerId) {
    return { ok: false, why: 'Hedefin rolü seninle eşit veya daha yüksek.' };
  }
  if (me.roles.highest.comparePositionTo(targetMember.roles.highest) <= 0) {
    return { ok: false, why: 'Hedefin rolü botunkinden yüksek/eşit.' };
  }
  if (!targetMember.bannable) return { ok: false, why: 'Bu kullanıcı banlanamıyor (yetki/hiyerarşi).' };
  return { ok: true };
}

// .ban <@kullanıcı|id> [ -d 0-7 | 0-7 ] [sebep]  |  sebep yoksa butonla seçtirir
function parseFlags(args) {
  let deleteDays = 0;
  let idx = 0;

  if (args[0] && /^-d$/i.test(args[0]) && args[1] && /^([0-7])$/.test(args[1])) {
    deleteDays = parseInt(args[1], 10); idx = 2;
  } else if (args[0] && /^([0-7])$/.test(args[0])) {
    deleteDays = parseInt(args[0], 10); idx = 1;
  }

  const rest = args.slice(idx).join(' ').trim();
  const reason = rest ? rest.split('|')[0].trim() : '';
  return { deleteDays, reason };
}

function quickRow() {
  const row = new ActionRowBuilder();
  QUICK_REASONS.forEach(q =>
    row.addComponents(
      new ButtonBuilder()
        .setCustomId(`banr_${q.id}`)
        .setLabel(q.label)
        .setStyle(q.id === 'oth' ? ButtonStyle.Secondary : ButtonStyle.Danger)
    )
  );
  return row;
}

async function askQuickReason(message, moderatorId) {
  const prompt = await message.channel.send({
    embeds: [ok('Sebep Seç', 'Sebep vermedin. Hızlı bir sebep seç veya **Diğer…** ile yazacaksın. (30 sn)')],
    components: [quickRow()]
  });

  try {
    const i = await prompt.awaitMessageComponent({
      componentType: ComponentType.Button,
      time: PROMPT_MS,
      filter: it => it.user.id === moderatorId && it.customId.startsWith('banr_')
    });

    await i.deferUpdate().catch(() => {});
    const code = i.customId.replace('banr_', '');
    const choice = QUICK_REASONS.find(r => r.id === code);
    if (!choice) return { reason: 'Belirtilmedi', cleanup: prompt };

    if (choice.reason) {
      return { reason: choice.reason, cleanup: prompt };
    }

    // “Diğer…”: metin gir
    const ask = await message.channel.send('Sebebi yaz (30 sn içinde).');
    const coll = await message.channel.awaitMessages({
      max: 1, time: PROMPT_MS, errors: ['time'],
      filter: m => m.author.id === moderatorId && m.content?.trim()
    }).catch(() => null);
    const typed = coll?.first()?.content?.trim();
    return { reason: typed || 'Belirtilmedi', cleanup: prompt, extraCleanup: ask };
  } catch {
    return { reason: 'Belirtilmedi', cleanup: prompt };
  }
}

async function tryDM(user, guildName, reason) {
  try { await user.send(`**${guildName}** sunucusundan yasaklandın.\nSebep: ${reason}`); } catch {}
}

/**
 * Rate limit kontrolü
 * @param {string} userId - Kullanıcı ID
 * @param {string} guildId - Guild ID
 * @returns {{ allowed: boolean, remaining: number, resetAt: number }}
 */
function checkRateLimit(userId, guildId) {
  return rateLimiter.checkUser(userId, 'ban', 5, 10000); // 10 saniyede max 5 ban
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
    
    if (!message.member.permissions.has(PermissionFlagsBits.BanMembers))
      return message.reply({ embeds: [err('Yetki Yok', 'Bu komut için **Üye Yasaklama** izni gerekiyor.')] });
    if (!message.guild.members.me.permissions.has(PermissionFlagsBits.BanMembers))
      return message.reply({ embeds: [err('Bot İzni Eksik', 'Botun **Üye Yasaklama** izni yok.')] });

  // hedef: mention > id (input validation)
  const mention = message.mentions.members.first();
  const idCandidate = !mention && args[0] && /^\d{17,20}$/.test(String(args[0]).trim()) ? String(args[0]).trim() : null;

  let targetMember = mention || (idCandidate ? message.guild.members.cache.get(idCandidate) : null);
  if (!targetMember && idCandidate) {
    try { targetMember = await message.guild.members.fetch(idCandidate); } catch {}
  }

  const argStart = mention ? 1 : (idCandidate ? 1 : 0);
  const { deleteDays, reason: parsedReason } = parseFlags(args.slice(argStart));
  
  // Input validation: deleteDays
  if (deleteDays < 0 || deleteDays > 7) {
    return message.reply({ embeds: [err('Geçersiz Değer', 'Mesaj silme günü 0-7 arasında olmalı.')] });
  }
  
  // Reason sanitization
  let reason = parsedReason ? sanitizeReason(parsedReason) : null;

  // Sebep yoksa hızlı seçim akışı
  let promptCleanup = null, extraCleanup = null;
  if (!reason) {
    const res = await askQuickReason(message, message.author.id);
    reason = res.reason;
    promptCleanup = res.cleanup;
    extraCleanup = res.extraCleanup || null;
  }

  // DM - mümkünse (ID-ban’da sadece user fetch ile)
  let userObj = targetMember?.user || null;
  if (!userObj && idCandidate) {
    userObj = await client.users.fetch(idCandidate).catch(() => null);
  }
  if (userObj) await tryDM(userObj, message.guild.name, reason);

  // Hiyerarşi (member varsa)
  const act = canAct(message.member, targetMember, message.guild.members.me);
  if (!act.ok) {
    if (promptCleanup) { try { await promptCleanup.delete(); } catch {} }
    if (extraCleanup) { try { await extraCleanup.delete(); } catch {} }
    return message.channel.send({ embeds: [err('İşlem Gerçekleşmedi', act.why)] });
  }

  // Ban uygula (member varsa member.ban, yoksa id-ban)
  try {
    const auditReason = `${reason} | By ${message.author.tag} (${message.author.id})`;
    if (targetMember) {
      await targetMember.ban({ reason: auditReason, deleteMessageDays: deleteDays });
    } else if (idCandidate) {
      await message.guild.members.ban(idCandidate, { reason: auditReason, deleteMessageDays: deleteDays });
    } else {
      return message.channel.send({ embeds: [err('Hedef Bulunamadı', 'Etiket veya geçerli bir ID ver.')] });
    }

    const targetTag = userObj ? `${userObj.tag} \`${userObj.id}\`` : (idCandidate ? `\`${idCandidate}\`` : 'Bilinmiyor');
    
    // Ban istatistikleri (guild bazlı)
    const banCount = await message.guild.bans.fetch().then(bans => bans.size).catch(() => 0);
    
    const emb = ok('Yasaklandı',
      `Hedef: **${targetTag}**\nSilinen mesaj günleri: **${deleteDays}**\nSebep: **${reason}**`
    )
    .addFields(
      { name: 'Yetkili', value: `${message.author.tag} \`${message.author.id}\``, inline: true },
      { name: 'Toplam Ban', value: `${banCount}`, inline: true },
      { name: 'Tarih', value: `<t:${Math.floor(Date.now() / 1000)}:F>`, inline: true }
    );

    await message.channel.send({ embeds: [emb] }); // reply yerine send
    await sendLog(message.guild, { embeds: [emb] });
  } catch (e) {
    logger.error('Ban:Execute', e, client);
    await message.channel.send({ embeds: [err('Hata', 'Yasaklama sırasında hata oluştu (izin/hiyerarşi/RateLimit).')] });
  } finally {
    if (promptCleanup) { try { await promptCleanup.delete(); } catch {} }
    if (extraCleanup) { try { await extraCleanup.delete(); } catch {} }
  }
  } catch (e) {
    logger.error('Ban:Execute:Outer', e, client);
    await message.channel.send({ embeds: [err('Hata', 'Bir hata oluştu.')] }).catch(() => {});
  }
}

/* ---------------- Slash ---------------- */
const data = new SlashCommandBuilder()
  .setName('ban')
  .setDescription('Belirtilen kullanıcıyı sunucudan yasaklar')
  .addUserOption(o => o.setName('kullanici').setDescription('Yasaklanacak kullanıcı').setRequired(true))
  .addIntegerOption(o => o.setName('sil').setDescription('Kaç gün mesaj silinsin? (0-7)').setMinValue(0).setMaxValue(7))
  .addStringOption(o => o.setName('sebep').setDescription('Yasaklanma sebebi'))
  .addBooleanOption(o => o.setName('dm').setDescription('Kullanıcıya DM gönder (varsayılan: evet)'))
  .setDefaultMemberPermissions(PermissionFlagsBits.BanMembers);

/**
 * Slash komut handler
 * @param {import('discord.js').ChatInputCommandInteraction} interaction - Interaction objesi
 * @returns {Promise<void>}
 */
async function slashExecute(interaction) {
  try {
    if (!interaction.memberPermissions.has(PermissionFlagsBits.BanMembers))
      return interaction.reply({ embeds: [err('Yetki Yok', 'Bu komut için **Üye Yasaklama** izni gerekiyor.')], ephemeral: true });
    if (!interaction.guild.members.me.permissions.has(PermissionFlagsBits.BanMembers))
      return interaction.reply({ embeds: [err('Bot İzni Eksik', 'Botun **Üye Yasaklama** izni yok.')], ephemeral: true });
    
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
  let deleteDays = interaction.options.getInteger('sil') ?? 0;
  let reason = interaction.options.getString('sebep') || 'Belirtilmedi';
  const wantDM = interaction.options.getBoolean('dm');
  
  // Input validation: deleteDays
  if (deleteDays < 0 || deleteDays > 7) {
    return interaction.reply({ embeds: [err('Geçersiz Değer', 'Mesaj silme günü 0-7 arasında olmalı.')], ephemeral: true });
  }
  
  // Reason sanitization
  reason = sanitizeReason(reason);

  if (!member) return interaction.reply({ embeds: [err('Hedef Bulunamadı', 'Kullanıcı bulunamadı (ID-ban için prefix komutu kullan).')], ephemeral: true });

  const act = canAct(interaction.member, member, interaction.guild.members.me);
  if (!act.ok) return interaction.reply({ embeds: [err('İşlem Gerçekleşmedi', act.why)], ephemeral: true });

  await interaction.deferReply();

  if (wantDM !== false) await tryDM(member.user, interaction.guild.name, reason);

  try {
    await member.ban({ reason: `${reason} | By ${interaction.user.tag} (${interaction.user.id})`, deleteMessageDays: deleteDays });

    // Ban istatistikleri (guild bazlı)
    const banCount = await interaction.guild.bans.fetch().then(bans => bans.size).catch(() => 0);
    
    const emb = ok('Yasaklandı',
      `Hedef: **${member.user.tag} \`${member.id}\`**\nSilinen mesaj günleri: **${deleteDays}**\nSebep: **${reason}**`
    )
    .addFields(
      { name: 'Yetkili', value: `${interaction.user.tag} \`${interaction.user.id}\``, inline: true },
      { name: 'Toplam Ban', value: `${banCount}`, inline: true },
      { name: 'Tarih', value: `<t:${Math.floor(Date.now() / 1000)}:F>`, inline: true }
    );

    await interaction.editReply({ embeds: [emb] });
    await sendLog(interaction.guild, { embeds: [emb] });
  } catch (e) {
    logger.error('Ban:SlashExecute', e, interaction.client);
    await interaction.editReply({ embeds: [err('Hata', 'Yasaklama sırasında hata oluştu.')] });
  }
  } catch (e) {
    logger.error('Ban:SlashExecute:Outer', e, interaction.client);
    if (interaction.replied || interaction.deferred) {
      await interaction.editReply({ embeds: [err('Hata', 'Bir hata oluştu.')] }).catch(() => {});
    } else {
      await interaction.reply({ embeds: [err('Hata', 'Bir hata oluştu.')], ephemeral: true }).catch(() => {});
    }
  }
}

module.exports = {
  name: 'ban',
  description: 'Kullanıcıyı sunucudan yasaklar (ID-ban destekli, hızlı sebep seçimi, loglu)',
  aliases: [],
  async execute(client, message, args) { return execute(client, message, args); },
  data,
  async slashExecute(interaction) { return slashExecute(interaction); }
};
