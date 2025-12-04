// src/commands/moderasyon/unban.js
const {
  PermissionFlagsBits,
  EmbedBuilder,
  SlashCommandBuilder,
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  ComponentType,
} = require('discord.js');
const { LOG_CHANNELS } = require('../../config/constants');

const ACCENT_OK  = 0x22c55e;
const ACCENT_ERR = 0xef4444;
const PROMPT_MS  = 30_000;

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

function confirmRow(authorId) {
  return new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId(`unban_ok:${authorId}`).setStyle(ButtonStyle.Success).setLabel('✅ Onayla'),
    new ButtonBuilder().setCustomId(`unban_no:${authorId}`).setStyle(ButtonStyle.Danger).setLabel('❌ İptal')
  );
}

async function askConfirm(channel, authorId, targetText, reason) {
  const msg = await channel.send({
    embeds: [new EmbedBuilder()
      .setColor(0x60a5fa)
      .setTitle('Unban Onayı')
      .setDescription(
        `**${targetText}** kullanıcısının banı **kaldırılacak**.\n` +
        `• Sebep: **${reason || 'Belirtilmedi'}**\n\nOnaylıyor musun? (30 sn)`
      )
      .setTimestamp()],
    components: [confirmRow(authorId)]
  });

  try {
    const i = await msg.awaitMessageComponent({
      componentType: ComponentType.Button,
      time: PROMPT_MS,
      filter: it => it.user.id === authorId && /^unban_(ok|no):/.test(it.customId)
    });
    await i.deferUpdate().catch(() => {});
    const okClicked = i.customId.startsWith('unban_ok:');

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

/* ---------------- Prefix ---------------- */
async function execute(client, message, args = []) {
  if (!message.guild) return message.reply({ embeds: [err('Geçersiz Yer', 'Bu komut sadece sunucularda kullanılabilir.')] });
  
  if (!message.member.permissions.has(PermissionFlagsBits.BanMembers))
    return message.reply({ embeds: [err('Yetki Yok', 'Bu komut için **Üye Yasaklama** izni gerekiyor.')] });
  if (!message.guild.members.me.permissions.has(PermissionFlagsBits.BanMembers))
    return message.reply({ embeds: [err('Bot İzni Eksik', 'Botun **Üye Yasaklama** izni yok.')] });

  // Input validation: ID kontrolü
  const idCandidate = args[0] && /^\d{17,20}$/.test(String(args[0]).trim()) ? String(args[0]).trim() : null;
  
  if (!idCandidate) {
    return message.channel.send({ embeds: [err('Hedef Bulunamadı', 'Lütfen banlı kullanıcının **ID**\'sini ver. Örnek: `.unban 123456789012345678`')] });
  }

  // Banlı mı kontrol et
  let banInfo = null;
  try {
    banInfo = await message.guild.bans.fetch(idCandidate);
  } catch {
    return message.channel.send({ embeds: [err('Kullanıcı Bulunamadı', 'Bu ID\'ye sahip kullanıcı banlı değil veya geçersiz ID.')] });
  }

  // Reason sanitization
  const rawReason = args.slice(1).join(' ').trim();
  const reason = rawReason ? String(rawReason).slice(0, 512) : 'Belirtilmedi';

  // Onay ekranı
  const targetText = banInfo.user ? `${banInfo.user.tag} \`${banInfo.user.id}\`` : `\`${idCandidate}\``;
  const conf = await askConfirm(message.channel, message.author.id, targetText, reason);
  
  if (!conf.ok) {
    const why = conf.timeout ? 'Süre dolduğu için işlem iptal edildi.' : 'İşlem iptal edildi.';
    return message.channel.send({ embeds: [err('İptal', why)] });
  }

  try {
    await message.guild.members.unban(idCandidate, `Unban by ${message.author.tag} (${message.author.id}) | ${reason}`);
    
    // Ban istatistikleri
    const banCount = await message.guild.bans.fetch().then(bans => bans.size).catch(() => 0);
    
    const emb = ok('Ban Kaldırıldı',
      `Hedef: **${targetText}**\nSebep: **${reason}**`
    )
    .addFields(
      { name: 'Yetkili', value: `${message.author.tag} \`${message.author.id}\``, inline: true },
      { name: 'Kalan Ban Sayısı', value: `${banCount}`, inline: true },
      { name: 'Tarih', value: `<t:${Math.floor(Date.now() / 1000)}:F>`, inline: true }
    );

    await message.channel.send({ embeds: [emb] });
    await sendLog(message.guild, { embeds: [emb] });
  } catch (e) {
    const logger = require('../../utils/logger');
    logger.error('unban error', e, client);
    await message.channel.send({ embeds: [err('Hata', 'Ban kaldırılırken hata oluştu (izin/RateLimit).')] });
  }
}

/* ---------------- Slash ---------------- */
const data = new SlashCommandBuilder()
  .setName('unban')
  .setDescription('Banlı kullanıcının banını kaldırır')
  .addStringOption(o => 
    o.setName('kullanici_id')
     .setDescription('Banlı kullanıcının ID\'si')
     .setRequired(true)
  )
  .addStringOption(o => 
    o.setName('sebep')
     .setDescription('Unban sebebi')
  )
  .setDefaultMemberPermissions(PermissionFlagsBits.BanMembers);

async function slashExecute(interaction) {
  if (!interaction.memberPermissions.has(PermissionFlagsBits.BanMembers))
    return interaction.reply({ embeds: [err('Yetki Yok', 'Bu komut için **Üye Yasaklama** izni gerekiyor.')], ephemeral: true });
  if (!interaction.guild.members.me.permissions.has(PermissionFlagsBits.BanMembers))
    return interaction.reply({ embeds: [err('Bot İzni Eksik', 'Botun **Üye Yasaklama** izni yok.')], ephemeral: true });

  const idCandidate = interaction.options.getString('kullanici_id', true).trim();
  
  if (!/^\d{17,20}$/.test(idCandidate)) {
    return interaction.reply({ embeds: [err('Geçersiz ID', 'Lütfen geçerli bir kullanıcı ID\'si ver (17-20 karakter).')], ephemeral: true });
  }

  // Banlı mı kontrol et
  let banInfo = null;
  try {
    banInfo = await interaction.guild.bans.fetch(idCandidate);
  } catch {
    return interaction.reply({ embeds: [err('Kullanıcı Bulunamadı', 'Bu ID\'ye sahip kullanıcı banlı değil veya geçersiz ID.')], ephemeral: true });
  }

  const reason = interaction.options.getString('sebep') || 'Belirtilmedi';

  await interaction.reply({
    embeds: [new EmbedBuilder()
      .setColor(0x60a5fa)
      .setTitle('Unban Onayı')
      .setDescription(
        `**${banInfo.user ? `${banInfo.user.tag} \`${banInfo.user.id}\`` : `\`${idCandidate}\``}** kullanıcısının banı **kaldırılacak**.\n` +
        `• Sebep: **${reason}**\n\nOnaylıyor musun? (30 sn)`
      )
      .setTimestamp()],
    components: [confirmRow(interaction.user.id)],
    ephemeral: true
  });

  const msg = await interaction.fetchReply();
  let okClicked = false, timeout = false;

  try {
    const i = await msg.awaitMessageComponent({
      componentType: ComponentType.Button,
      time: PROMPT_MS,
      filter: it => it.user.id === interaction.user.id && /^unban_(ok|no):/.test(it.customId)
    });
    await i.deferUpdate().catch(() => {});
    okClicked = i.customId.startsWith('unban_ok:');
  } catch {
    timeout = true;
  }

  try {
    const rows = msg.components.map(r => ActionRowBuilder.from(r));
    rows.forEach(row => row.components.forEach(c => c.setDisabled(true)));
    await msg.edit({ components: rows });
  } catch {}

  if (!okClicked) {
    const why = timeout ? 'Süre dolduğu için işlem iptal edildi.' : 'İşlem iptal edildi.';
    return interaction.followUp({ embeds: [err('İptal', why)], ephemeral: true });
  }

  try {
    await interaction.guild.members.unban(idCandidate, `Unban by ${interaction.user.tag} (${interaction.user.id}) | ${reason}`);
    
    // Ban istatistikleri
    const banCount = await interaction.guild.bans.fetch().then(bans => bans.size).catch(() => 0);
    
    const emb = ok('Ban Kaldırıldı',
      `Hedef: **${banInfo.user ? `${banInfo.user.tag} \`${banInfo.user.id}\`` : `\`${idCandidate}\``}**\nSebep: **${reason}**`
    )
    .addFields(
      { name: 'Yetkili', value: `${interaction.user.tag} \`${interaction.user.id}\``, inline: true },
      { name: 'Kalan Ban Sayısı', value: `${banCount}`, inline: true },
      { name: 'Tarih', value: `<t:${Math.floor(Date.now() / 1000)}:F>`, inline: true }
    );

    await interaction.followUp({ embeds: [emb] });
    await sendLog(interaction.guild, { embeds: [emb] });
  } catch (e) {
    const logger = require('../../utils/logger');
    logger.error('unban slash error', e, interaction.client);
    await interaction.followUp({ embeds: [err('Hata', 'Ban kaldırılırken hata oluştu.')], ephemeral: true });
  }
}

module.exports = {
  name: 'unban',
  description: 'Banlı kullanıcının banını kaldırır (onay ekranı + log)',
  aliases: ['ban-kaldır', 'bani-kaldir'],
  async execute(client, message, args) { return execute(client, message, args); },
  data,
  async slashExecute(interaction) { return slashExecute(interaction); }
};

