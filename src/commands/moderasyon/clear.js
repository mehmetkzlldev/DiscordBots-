// src/commands/moderasyon/clear.js
/**
 * @fileoverview Clear komutu - Toplu mesaj silme
 * @module commands/moderasyon/clear
 */

const {
  PermissionFlagsBits,
  SlashCommandBuilder,
  EmbedBuilder
} = require('discord.js');
const { LOG_CHANNELS, BOT_OWNER_ID } = require('../../config/constants');
const logger = require('../../utils/logger');
const rateLimiter = require('../../utils/rateLimiter');
const { sanitizeMentions } = require('../../utils/modHelpers');

// Profesyonel & mat renkler
const COLOR_OK  = 0x57F287; // Discord green (yumuşak yeşil)
const COLOR_ERR = 0xED4245; // Discord red (yumuşak kırmızı)
const COLOR_LOG = 0x747F8D; // Soluk gri (log için)

const PREVIEW_LIMIT = 5;   // logda gösterilecek örnek mesaj sayısı
const CONTENT_MAX   = 300; // tek mesaj içerik kısaltma

/**
 * Prefix Kullanımı:
 *   .clear 50                  -> son 50 mesaj arasından uygunsa sil
 *   .clear 200 @uye            -> @uye'nin mesajlarından (14 gün sınırı dâhil)
 *   .clear 100 bots            -> sadece bot mesajları
 *   .clear 150 contains:link   -> "link" içeren mesajlar
 *   .clear 80 includePins      -> pinned mesajları da sil (varsayılan: atlanır)
 *
 * Notlar:
 * - Toplam 500'e kadar; 100'lük sayfalar halinde tarar.
 * - 14 günden eski mesajlar toplu silinemez (skip edilir).
 */

function trunc(s, n) {
  if (!s) return '';
  return s.length > n ? s.slice(0, n) + ' …' : s;
}

function parsePrefixArgs(message, args) {
  // Input validation: amount kontrolü
  let amount = 0;
  if (args[0]) {
    const parsed = parseInt(args[0], 10);
    if (Number.isFinite(parsed) && parsed > 0) {
      amount = Math.max(1, Math.min(500, parsed));
    }
  }
  
  if (!amount || amount <= 0) {
    return { amount: 0, flags: null, error: 'Geçersiz sayı. 1-500 arası bir değer girin.' };
  }

  const mention = message.mentions.users.first();
  const flags = {
    userId: mention?.id || null,
    bots: false,
    contains: null,
    includePins: false,
    embedsOnly: false,
    filesOnly: false,
  };

  for (const raw of args.slice(1)) {
    const t = String(raw).trim();
    // Input sanitization: maksimum uzunluk kontrolü
    if (t.length > 100) continue;
    
    if (t.toLowerCase() === 'bots') flags.bots = true;
    else if (t.toLowerCase() === 'includepins') flags.includePins = true;
    else if (t.toLowerCase() === 'embeds') flags.embedsOnly = true;
    else if (t.toLowerCase() === 'files' || t.toLowerCase() === 'attachments') flags.filesOnly = true;
    else if (t.startsWith('contains:')) {
      // contains değerini sanitize et
      const content = t.slice(9).trim().slice(0, 50);
      if (content.length > 0) flags.contains = content;
    }
    else if (/^\d{17,20}$/.test(t) && !flags.userId) flags.userId = t; // ID ile kullanıcı (17-20 karakter)
  }

  return { amount, flags };
}

// Clear istatistikleri (basit - memory'de)
const clearStats = new Map(); // guildId -> { total: 0, count: 0 }

/**
 * Rate limit kontrolü
 * @param {string} userId - Kullanıcı ID
 * @param {string} guildId - Guild ID
 * @returns {{ allowed: boolean, remaining: number, resetAt: number }}
 */
function checkRateLimit(userId, guildId) {
  return rateLimiter.checkUser(userId, 'clear', 3, 10000); // 10 saniyede max 3 clear
}

function makeSummaryEmbed({ actor, channel, totalTried, totalDeleted, flags, guildId }) {
  // İstatistik güncelle
  const stats = clearStats.get(guildId) || { total: 0, count: 0 };
  stats.total += totalDeleted;
  stats.count++;
  clearStats.set(guildId, stats);
  
  const e = new EmbedBuilder()
    .setColor(COLOR_OK)
    .setTitle('🧹 Temizlik Tamam')
    .setDescription(
      `Kanal: ${sanitizeMentions(channel)}\n` +
      `İsteyen: ${sanitizeMentions(actor.tag)} \`${actor.id}\`\n` +
      `Toplam istenen: **${totalTried}**\n` +
      `Silinen: **${totalDeleted}**`
    )
    .setTimestamp();

  const lines = [];
  if (flags.userId)      lines.push(`• Kullanıcı: <@${flags.userId}>`);
  if (flags.bots)        lines.push(`• Sadece bot mesajları`);
  if (flags.contains)    lines.push(`• İçerik: \`${flags.contains}\``);
  if (flags.includePins) lines.push(`• Pinned mesajlar da silindi`);
  if (flags.embedsOnly)  lines.push(`• Sadece embed içeren mesajlar`);
  if (flags.filesOnly)   lines.push(`• Sadece dosya/ek içeren mesajlar`);
  if (lines.length) e.addFields({ name: 'Filtreler', value: lines.join('\n') });
  
  // İstatistik ekle
  e.addFields({ 
    name: '📊 Sunucu İstatistikleri', 
    value: `Toplam silinen: **${stats.total}** mesaj\nTemizlik sayısı: **${stats.count}**`,
    inline: true
  });

  return e;
}

function makeLogEmbed({ guild, channelId, actor, total, samples }) {
  const sampleLines = samples.map(s =>
    `• **${sanitizeMentions(s.author)}**: ${trunc(sanitizeMentions(s.content || '_(boş)_'), CONTENT_MAX)}`
  );

  return new EmbedBuilder()
    .setColor(COLOR_LOG)
    .setTitle('🧹 Toplu Mesaj Silme (Komut)')
    .setDescription(
      `**Kanal:** <#${channelId}>\n` +
      `**Silici:** ${sanitizeMentions(actor.tag)} \`${actor.id}\` (Bot)\n` +
      `**Toplam:** **${total}** mesaj`
    )
    .addFields(
      { name: `Örnek (${samples.length} / ${total})`, value: sampleLines.join('\n') || '—' }
    )
    .setTimestamp(Date.now());
}

async function sendLog(guild, payload) {
  try {
    const id = LOG_CHANNELS?.CHAT_LOG || LOG_CHANNELS?.BOT_LOG;
    if (!id) return;
    const ch = guild.channels.cache.get(id) || await guild.channels.fetch(id).catch(()=>null);
    if (ch) await ch.send(payload).catch(()=>{});
  } catch {}
}

/**
 * Sadece filtreye uyan mesajları koleksiyonla siler; komut mesajını asla silmez.
 * Silinenlerden örnek mesajlar toplanır (log için).
 * DÖNÜŞ: { deletedTotal: number, samples: Array<{author, content}> }
 */
async function bulkSweep(channel, amount, flags, excludeId) {
  let remaining = amount;
  let deletedTotal = 0;
  let lastId;
  const samples = []; // { author, content }

  while (remaining > 0) {
    const fetchCount = Math.min(100, remaining);
    const batch = await channel.messages.fetch({ limit: fetchCount, before: lastId }).catch(() => null);
    if (!batch || batch.size === 0) break;

    const now = Date.now();
    const toDelete = batch.filter((m) => {
      if (m.id === excludeId) return false; // komut mesajını silme
      if (!flags.includePins && m.pinned) return false;
      if (flags.userId && m.author?.id !== flags.userId) return false;
      if (flags.bots && !m.author?.bot) return false;
      if (flags.contains && !String(m.content || '').toLowerCase().includes(flags.contains.toLowerCase())) return false;
      if (flags.embedsOnly && m.embeds.length === 0) return false;
      if (flags.filesOnly && m.attachments.size === 0) return false;
      if (now - m.createdTimestamp > 14 * 24 * 60 * 60 * 1000) return false; // 14 gün
      return true;
    });

    if (toDelete.size > 0) {
      // Koleksiyonla sil (<=100).
      const res = await channel.bulkDelete(toDelete, true).catch(() => null);
      if (res) {
        deletedTotal += res.size;
        // örnekleri topla (silinenlerden)
        for (const m of res.values()) {
          if (samples.length >= PREVIEW_LIMIT) break;
          const author = m.author ? `${m.author.tag} (${m.author.id})` : 'Bilinmiyor';
          samples.push({ author, content: m.content || '' });
        }
      }
    }

    remaining -= fetchCount;
    lastId = batch.last()?.id;
    if (!lastId) break;
  }

  return { deletedTotal, samples };
}

/* ---------- Prefix ---------- */
/**
 * Prefix komut handler
 * @param {import('discord.js').Client} client - Discord client
 * @param {import('discord.js').Message} message - Mesaj objesi
 * @param {string[]} args - Komut argümanları
 * @returns {Promise<void>}
 */
async function execute(client, message, args = []) {
  try {
    if (!message.guild) return message.reply('Bu komut sadece sunucularda kullanılabilir.');
    
    // Rate limit kontrolü (bot sahibi hariç)
    if (String(message.author.id) !== String(BOT_OWNER_ID)) {
      const rateCheck = checkRateLimit(message.author.id, message.guild.id);
      if (!rateCheck.allowed) {
        return message.reply({ 
          embeds: [new EmbedBuilder().setColor(COLOR_ERR).setTitle('Rate Limit').setDescription(`Çok hızlı! Lütfen ${Math.ceil((rateCheck.resetAt - Date.now()) / 1000)} saniye bekleyin.`)]
        });
      }
    }
    
    if (!message.member.permissions.has(PermissionFlagsBits.ManageMessages))
      return message.reply('Bu komut için **Mesajları Yönet** izni gerekiyor.');
    if (!message.guild.members.me.permissions.has(PermissionFlagsBits.ManageMessages))
      return message.reply('Botun **Mesajları Yönet** izni yok.');

  const parsed = parsePrefixArgs(message, args);
  if (parsed.error) return message.channel.send(parsed.error);
  if (!parsed.amount || !parsed.flags) {
    return message.channel.send('Lütfen 1-500 arasında bir sayı girin.');
  }
  
  const { amount, flags } = parsed;

  try {
    await message.channel.sendTyping();
    const { deletedTotal, samples } = await bulkSweep(message.channel, amount, flags, message.id);

    const emb = makeSummaryEmbed({
      actor: message.author,
      channel: `<#${message.channel.id}>`,
      totalTried: amount,
      totalDeleted: deletedTotal,
      flags,
      guildId: message.guild.id
    });

    // reply yerine send -> message_reference yok, hata yok
    const sent = await message.channel.send({ embeds: [emb] });
    setTimeout(() => sent.delete().catch(() => {}), 5000);

    // CHAT_LOG’a ayrıntılı log (örneklerle)
    const logEmb = makeLogEmbed({
      guild: message.guild,
      channelId: message.channel.id,
      actor: message.author,
      total: deletedTotal,
      samples
    });
    await sendLog(message.guild, { embeds: [logEmb] });
  } catch (err) {
    logger.error('Clear:Execute', err, client);
    // reply de patlamasın; send kullan
    return message.channel.send('Komut çalıştırılırken hata oluştu.').catch(()=>{});
  }
  } catch (err) {
    logger.error('Clear:Execute:Outer', err, client);
    await message.channel.send('Bir hata oluştu.').catch(()=>{});
  }
}

/* ---------- Slash ---------- */
const data = new SlashCommandBuilder()
  .setName('clear')
  .setDescription('Mesajları toplu sil (filtrelerle)')
  .addIntegerOption(o =>
    o.setName('adet').setDescription('Silinecek mesaj sayısı (1-500)').setMinValue(1).setMaxValue(500).setRequired(true))
  .addUserOption(o =>
    o.setName('kullanici').setDescription('Sadece bu kullanıcının mesajları'))
  .addBooleanOption(o =>
    o.setName('bots').setDescription('Sadece bot mesajlarını sil'))
  .addStringOption(o =>
    o.setName('icerik').setDescription('Şunu içeren mesajlar (contains)'))
  .addBooleanOption(o =>
    o.setName('pinleridahil').setDescription('Pinned mesajları da sil'))
  .addBooleanOption(o =>
    o.setName('embedler').setDescription('Sadece embed içeren mesajları sil'))
  .addBooleanOption(o =>
    o.setName('dosyalar').setDescription('Sadece dosya/ek içeren mesajları sil'));

async function slashExecute(interaction) {
  const amount = interaction.options.getInteger('adet', true);
  const user = interaction.options.getUser('kullanici');
  const botsOnly = interaction.options.getBoolean('bots') || false;
  const contains = interaction.options.getString('icerik') || null;
  const includePins = interaction.options.getBoolean('pinleridahil') || false;

  if (!interaction.memberPermissions.has(PermissionFlagsBits.ManageMessages))
    return interaction.reply({ content: 'Bu komut için **Mesajları Yönet** izni gerekiyor.', ephemeral: true });
  if (!interaction.guild.members.me.permissions.has(PermissionFlagsBits.ManageMessages))
    return interaction.reply({ content: 'Botun **Mesajları Yönet** izni yok.', ephemeral: true });

  const embedsOnly = interaction.options.getBoolean('embedler') || false;
  const filesOnly = interaction.options.getBoolean('dosyalar') || false;
  
  const flags = { 
    userId: user?.id || null, 
    bots: botsOnly, 
    contains, 
    includePins,
    embedsOnly,
    filesOnly
  };

  await interaction.deferReply({ ephemeral: true }).catch(()=>{});
  try {
    const { deletedTotal, samples } = await bulkSweep(interaction.channel, amount, flags, null);

    const emb = makeSummaryEmbed({
      actor: interaction.user,
      channel: `<#${interaction.channel.id}>`,
      totalTried: amount,
      totalDeleted: deletedTotal,
      flags,
      guildId: interaction.guild.id
    });
    await interaction.editReply({ embeds: [emb] });

    // CHAT_LOG’a ayrıntılı log (örneklerle)
    const logEmb = makeLogEmbed({
      guild: interaction.guild,
      channelId: interaction.channel.id,
      actor: interaction.user,
      total: deletedTotal,
      samples
    });
    await sendLog(interaction.guild, { embeds: [logEmb] });
  } catch (err) {
    logger.error('Clear:SlashExecute', err, interaction.client);
    await interaction.editReply({ content: 'Mesajlar silinirken hata oluştu.' });
  }
}

module.exports = {
  name: 'clear',
  description: 'Mesajları toplu sil (filtreli, 500’e kadar, 14 gün sınırı, loglu)',
  aliases: ['purge','sil'],
  async execute(client, message, args) { return execute(client, message, args); },
  data,
  async slashExecute(interaction) { return slashExecute(interaction); }
};
