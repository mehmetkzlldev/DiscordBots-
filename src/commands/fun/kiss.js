// src/commands/fun/kiss.js
const {
  EmbedBuilder,
  SlashCommandBuilder,
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  ComponentType,
  AttachmentBuilder
} = require('discord.js');
const axios = require('axios');

const logger = require('../../utils/logger');
const rateLimiter = require('../../utils/rateLimiter');

// Profesyonel & mat renk
const ACCENT = 0xEB459E; // Discord fuchsia (yumuşak pembe)
const COOLDOWN_MS = 3000;
const INTERACT_MS = 60_000;

const cooldown = new Map();

// İstatistik takibi - geliştirilmiş
const kissStats = new Map(); // userId -> { given: 0, received: 0, total: 0, partners: {}, lastKiss: [] }

// SFW kiss GIF havuzu (stabil)
const KISS_GIFS = [
  'https://media.tenor.com/8kR7b4wKXBgAAAAC/anime-kiss.gif',
  'https://media.tenor.com/gz2Xl8V8M5gAAAAC/kiss-anime.gif',
  'https://media.tenor.com/Nn0c4V2zDhwAAAAC/cute-kiss.gif',
  'https://media.tenor.com/t9Oe4b9q3WQAAAAC/hug-kiss.gif',
  'https://media.tenor.com/4r6y0iH4tUAAAAAC/anime-kiss.gif',
  'https://media.tenor.com/3u3o9kJjYc0AAAAC/kiss-peck.gif',
  'https://media.tenor.com/3x8HfYx0XgkAAAAC/anime-couple-kiss.gif',
  'https://media.tenor.com/8o1n8b3fJgsAAAAC/chu-kiss.gif',
  'https://media.tenor.com/2xk2HfK1bFIAAAAC/chainsaw-man-power.gif' // fun
];

let LAST_GIF = null;

/**
 * GIF seç (tekrar önleme)
 * @returns {string}
 */
function pickGif() {
  if (KISS_GIFS.length === 1) return KISS_GIFS[0];
  let url, tries = 0;
  do { 
    url = KISS_GIFS[(Math.random() * KISS_GIFS.length) | 0]; 
    tries++; 
  } while (url === LAST_GIF && tries < 5);
  LAST_GIF = url;
  return url;
}

const ID_BACK = 'kiss_back';
const ID_NEW  = 'kiss_new';
const ID_STATS = 'kiss_stats';

/**
 * Kullanıcı adını al
 * @param {import('discord.js').User} u - Kullanıcı
 * @returns {string}
 */
const niceName = (u) => u.globalName || u.displayName || u.username;

/**
 * Embed oluştur - geliştirilmiş
 * @param {Object} options - Embed seçenekleri
 * @returns {EmbedBuilder}
 */
function buildEmbed({ fromUser, toUser, note, fileName = 'kiss.gif', showStats = false }) {
  const line1 = `**${niceName(fromUser)}**, **${niceName(toUser)}** kişisine tatlı bir **öpücük** gönderdi 😘`;
  const line2 = note ? `\n> *${note}*` : '';
  
  let footerText = `Başlatan: ${fromUser.tag}`;
  if (showStats) {
    const stats = kissStats.get(fromUser.id) || { given: 0, received: 0, total: 0, partners: {} };
    footerText += ` • Toplam: ${stats.total} öpücük (${stats.given} verdi, ${stats.received} aldı)`;
  }
  
  const embed = new EmbedBuilder()
    .setColor(ACCENT)
    .setAuthor({ name: `${niceName(fromUser)} → ${niceName(toUser)}`, iconURL: fromUser.displayAvatarURL({ size: 128 }) })
    .setDescription(line1 + line2)
    .setImage(`attachment://${fileName}`)
    .setFooter({ text: footerText })
    .setTimestamp();

  // İstatistik ekle (eğer yeterli veri varsa)
  if (showStats) {
    const stats = kissStats.get(fromUser.id) || { given: 0, received: 0, total: 0, partners: {} };
    if (stats.total >= 10) {
      const topPartners = Object.entries(stats.partners || {})
        .sort((a, b) => b[1] - a[1])
        .slice(0, 3)
        .map(([id, count]) => `<@${id}>: ${count}`)
        .join(', ');
      
      if (topPartners) {
        embed.addFields({
          name: '💕 İstatistikler',
          value: `**Toplam:** ${stats.total} öpücük\n**Verdi:** ${stats.given} | **Aldı:** ${stats.received}\n**En Çok:** ${topPartners}`,
          inline: false
        });
      }
    }
  }

  return embed;
}

/**
 * GIF'i indir → attachment; büyükse link fallback
 * @param {Object} options - Mesaj seçenekleri
 * @returns {Promise<Object>}
 */
async function buildKissMessage({ fromUser, toUser, note, gifUrl }) {
  const fileName = 'kiss.gif';
  try {
    const { data, headers } = await axios.get(gifUrl, {
      responseType: 'arraybuffer', 
      timeout: 12000, 
      maxRedirects: 3
    });
    const len = Number(headers['content-length'] || data?.length || 0);
    if (len && len > 10 * 1024 * 1024) throw new Error('too_big');
    const file = new AttachmentBuilder(Buffer.from(data), { name: fileName });
    const embed = buildEmbed({ fromUser, toUser, note, fileName });
    return { embeds: [embed], files: [file] };
  } catch (err) {
    logger.warn('Kiss:buildKissMessage:Fallback', err, null);
    const embed = new EmbedBuilder()
      .setColor(ACCENT)
      .setAuthor({ name: `${niceName(fromUser)} → ${niceName(toUser)}`, iconURL: fromUser.displayAvatarURL({ size: 128 }) })
      .setDescription(`**${niceName(fromUser)}**, **${niceName(toUser)}** kişisine tatlı bir **öpücük** gönderdi 😘` + (note ? `\n> *${note}*` : ''))
      .setImage(gifUrl)
      .setFooter({ text: `Başlatan: ${fromUser.tag}` })
      .setTimestamp();
    return { embeds: [embed] };
  }
}

/**
 * Butonlar oluştur
 * @param {Object} options - Buton seçenekleri
 * @returns {ActionRowBuilder}
 */
function buildButtons({ fromId, toId, responded = false }) {
  return new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId(`${ID_BACK}:${fromId}:${toId}`)
      .setLabel(responded ? '✅ Karşılık verildi' : '💞 Karşılık Ver')
      .setStyle(ButtonStyle.Success)
      .setDisabled(responded),
    new ButtonBuilder()
      .setCustomId(`${ID_NEW}:${fromId}:${toId}`)
      .setLabel('🔄 Yeni GIF')
      .setStyle(ButtonStyle.Secondary),
    new ButtonBuilder()
      .setCustomId(`${ID_STATS}:${fromId}`)
      .setLabel('📊 İstatistikler')
      .setStyle(ButtonStyle.Secondary)
  );
}

/**
 * İstatistik embed'i oluştur
 * @param {Object} stats - İstatistik verisi
 * @param {import('discord.js').User} user - Kullanıcı
 * @returns {EmbedBuilder}
 */
function buildStatsEmbed(stats, user) {
  const embed = new EmbedBuilder()
    .setColor(ACCENT)
    .setTitle('💕 Öpücük İstatistikleri')
    .setDescription(`${user.tag} için öpücük istatistikleri`)
    .setThumbnail(user.displayAvatarURL({ size: 256 }))
    .setTimestamp();

  embed.addFields({
    name: '📈 Genel',
    value: `**Toplam:** ${stats.total || 0} öpücük\n**Verdi:** ${stats.given || 0}\n**Aldı:** ${stats.received || 0}`,
    inline: true
  });

  if (stats.partners && Object.keys(stats.partners).length > 0) {
    const topPartners = Object.entries(stats.partners)
      .sort((a, b) => b[1] - a[1])
      .slice(0, 5)
      .map(([id, count]) => `<@${id}>: **${count}** kez`)
      .join('\n');
    
    embed.addFields({
      name: '💞 En Çok Öpücük Verdiği Kişiler',
      value: topPartners || 'Henüz veri yok',
      inline: false
    });
  }

  if (stats.lastKiss && stats.lastKiss.length > 0) {
    const recent = stats.lastKiss.slice(0, 3)
      .map(k => `<@${k.userId}>`)
      .join(', ');
    
    if (recent) {
      embed.addFields({
        name: '🕐 Son Öpücükler',
        value: recent,
        inline: true
      });
    }
  }

  return embed;
}

/**
 * Tüm butonları devre dışı bırak
 * @param {ActionRowBuilder[]} rows - Buton satırları
 * @returns {ActionRowBuilder[]}
 */
function disableAll(rows) {
  const cloned = rows.map(r => ActionRowBuilder.from(r));
  cloned.forEach(row => row.components.forEach(c => c.setDisabled(true)));
  return cloned;
}

/**
 * Öpücük mesajı gönder ve interaktif butonları yönet
 * @param {Object} options - Seçenekler
 * @returns {Promise<void>}
 */
async function sendKiss({ messageLike, fromUser, toUser, note }) {
  // İstatistik güncelle - geliştirilmiş
  const fromStats = kissStats.get(fromUser.id) || { given: 0, received: 0, total: 0, partners: {}, lastKiss: [] };
  fromStats.given++;
  fromStats.total++;
  
  // Partner istatistiği
  fromStats.partners = fromStats.partners || {};
  fromStats.partners[toUser.id] = (fromStats.partners[toUser.id] || 0) + 1;
  
  // Son öpücükler (max 10)
  fromStats.lastKiss = fromStats.lastKiss || [];
  fromStats.lastKiss.unshift({ userId: toUser.id, timestamp: Date.now() });
  if (fromStats.lastKiss.length > 10) fromStats.lastKiss.pop();
  
  kissStats.set(fromUser.id, fromStats);
  
  const toStats = kissStats.get(toUser.id) || { given: 0, received: 0, total: 0, partners: {}, lastKiss: [] };
  toStats.received++;
  toStats.total++;
  kissStats.set(toUser.id, toStats);
  
  const gif = pickGif();
  const firstPayload = await buildKissMessage({ fromUser, toUser, note, gifUrl: gif });
  
  // Embed'e istatistik ekle
  if (firstPayload.embeds?.[0]) {
    const stats = kissStats.get(fromUser.id) || { given: 0, received: 0, total: 0, partners: {} };
    if (stats.total >= 5) {
      firstPayload.embeds[0] = buildEmbed({ 
        fromUser, toUser, note, 
        fileName: firstPayload.embeds[0].image?.url?.includes('attachment://') ? 'kiss.gif' : undefined,
        showStats: true 
      });
    }
  }

  const sent = await messageLike.reply({
    ...firstPayload,
    components: [buildButtons({ fromId: fromUser.id, toId: toUser.id })]
  });

  const collector = sent.createMessageComponentCollector({
    componentType: ComponentType.Button,
    time: INTERACT_MS
  });

  collector.on('collect', async (i) => {
    const [action, starterId, targetId] = i.customId.split(':');
    const isStarter = i.user.id === starterId;
    const isTarget  = i.user.id === targetId;

    if (action === ID_STATS) {
      if (i.user.id !== starterId) {
        return i.reply({ content: '❌ Bu buton sana ait değil.', ephemeral: true });
      }
      try {
        const userStats = kissStats.get(starterId) || { given: 0, received: 0, total: 0, partners: {}, lastKiss: [] };
        const statsEmbed = buildStatsEmbed(userStats, i.user);
        await i.reply({ embeds: [statsEmbed], ephemeral: true });
      } catch (err) {
        logger.error('Kiss:Stats', err, i.client);
        await i.reply({ content: '❌ İstatistikler gösterilirken hata oluştu.', ephemeral: true }).catch(() => {});
      }
      return;
    }

    if (action === ID_NEW && !isStarter) {
      return i.reply({ content: '❌ Bu buton sadece başlatan kişiye ait 😊', ephemeral: true });
    }
    if (action === ID_BACK && !isTarget) {
      return i.reply({ content: '❌ Karşılık vermek için hedef olmalısın 🙂', ephemeral: true });
    }

    try {
      await i.deferUpdate();

      if (action === ID_NEW) {
        const next = pickGif();
        const nextPayload = await buildKissMessage({ fromUser, toUser, note, gifUrl: next });
        await sent.edit({
          ...nextPayload,
          components: [buildButtons({ fromId: fromUser.id, toId: toUser.id, responded: false })]
        });
        return;
      }

      if (action === ID_BACK) {
        // Karşılık veren kişi için istatistik güncelle
        const backStats = kissStats.get(toUser.id) || { given: 0, received: 0, total: 0, partners: {}, lastKiss: [] };
        backStats.given++;
        backStats.total++;
        backStats.partners = backStats.partners || {};
        backStats.partners[fromUser.id] = (backStats.partners[fromUser.id] || 0) + 1;
        kissStats.set(toUser.id, backStats);

        const fromBackStats = kissStats.get(fromUser.id) || { given: 0, received: 0, total: 0, partners: {}, lastKiss: [] };
        fromBackStats.received++;
        fromBackStats.total++;
        kissStats.set(fromUser.id, fromBackStats);

        const back = pickGif();
        const backPayload = await buildKissMessage({
          fromUser: toUser, toUser: fromUser, note: '💞 Karşı öpücük!', gifUrl: back
        });
        await sent.edit({
          ...backPayload,
          components: [buildButtons({ fromId: fromUser.id, toId: toUser.id, responded: true })]
        });
        collector.stop('done');
        return;
      }
    } catch (err) {
      logger.error('Kiss:ButtonAction', err, i.client);
      await i.followUp({ content: '❌ İşlem sırasında hata oluştu.', ephemeral: true }).catch(() => {});
    }
  });

  collector.on('end', async () => {
    try { 
      await sent.edit({ components: disableAll(sent.components) }); 
    } catch (err) {
      logger.warn('Kiss:DisableButtons', err, null);
    }
  });
}

/* -------- Prefix -------- */
/**
 * Prefix komut handler
 * @param {import('discord.js').Client} client - Discord client
 * @param {import('discord.js').Message} message - Mesaj objesi
 * @param {string[]} args - Komut argümanları
 * @returns {Promise<void>}
 */
async function executeMessage(client, message, args) {
  // Rate limiting
  const rateLimitKey = `kiss:${message.guild?.id || 'dm'}:${message.author.id}`;
  const rateCheck = rateLimiter.check(rateLimitKey, 10, 60000);
  if (!rateCheck.allowed) {
    const remaining = Math.ceil((rateCheck.resetAt - Date.now()) / 1000);
    return message.reply(`⏱️ Çok hızlı! Lütfen ${remaining} saniye bekleyin.`);
  }

  // Cooldown
  const last = cooldown.get(message.author.id) || 0;
  const now = Date.now();
  if (now - last < COOLDOWN_MS) {
    const left = Math.ceil((COOLDOWN_MS - (now - last)) / 1000);
    return message.reply(`⏱️ Yavaş 🙂 ${left} sn sonra tekrar dene.`);
  }
  cooldown.set(message.author.id, now);

  const mention = message.mentions.users.first();
  if (!mention) {
    return message.reply('❌ Kime öpücük göndermek istiyorsun? Birini etiketle.');
  }
  if (mention.id === message.author.id) {
    return message.reply('❌ Kendine öpücük… hmmm, belki aynaya 😄');
  }

  const note = args.slice(1).join(' ').trim() || null;
  if (note && note.length > 500) {
    return message.reply('❌ Not çok uzun! Maksimum 500 karakter.');
  }

  try {
    await sendKiss({ messageLike: message, fromUser: message.author, toUser: mention, note });
    logger.info(`[KISS] ${message.author.tag} (${message.author.id}) - ${mention.tag} (${mention.id})'e öpücük gönderdi`, client);
  } catch (err) {
    logger.error('Kiss:Execute', err, client);
    await message.reply('❌ Öpücük gönderilirken bir hata oluştu. Lütfen tekrar deneyin.');
  }
}

/* -------- Slash -------- */
const data = new SlashCommandBuilder()
  .setName('kiss')
  .setDescription('Bir kullanıcıya tatlı bir öpücük gönder 😘')
  .addUserOption(o => 
    o.setName('kime')
      .setDescription('Etiketle')
      .setRequired(true)
  )
  .addStringOption(o => 
    o.setName('mesaj')
      .setDescription('İsteğe bağlı not/mesaj')
      .setRequired(false)
      .setMaxLength(500)
  );

/**
 * Slash komut handler
 * @param {import('discord.js').ChatInputCommandInteraction} interaction - Interaction objesi
 * @returns {Promise<void>}
 */
async function executeInteraction(interaction) {
  // Rate limiting
  const rateLimitKey = `kiss:${interaction.guild?.id || 'dm'}:${interaction.user.id}`;
  const rateCheck = rateLimiter.check(rateLimitKey, 10, 60000);
  if (!rateCheck.allowed) {
    const remaining = Math.ceil((rateCheck.resetAt - Date.now()) / 1000);
    return interaction.reply({
      content: `⏱️ Çok hızlı! Lütfen ${remaining} saniye bekleyin.`,
      ephemeral: true
    });
  }

  const toUser = interaction.options.getUser('kime');
  if (toUser.id === interaction.user.id) {
    return interaction.reply({ 
      content: '❌ Kendine öpücük… belki aynaya 😄', 
      ephemeral: true 
    });
  }
  
  const note = interaction.options.getString('mesaj') || null;

  try {
    await interaction.deferReply();
    await sendKiss({ messageLike: interaction, fromUser: interaction.user, toUser, note });
    await interaction.deleteReply().catch(() => {});
    logger.info(`[KISS] ${interaction.user.tag} (${interaction.user.id}) - ${toUser.tag} (${toUser.id})'e slash öpücük gönderdi`, interaction.client);
  } catch (err) {
    logger.error('Kiss:SlashExecute', err, interaction.client);
    try {
      await interaction.editReply({ content: '❌ Öpücük gönderilirken bir hata oluştu.' });
    } catch {}
  }
}

module.exports = {
  name: 'kiss',
  description: 'Öpücük (GIF\'li, butonlu, karşılık verme)',
  category: 'fun',
  aliases: ['öp', 'opucuk', 'kisss'],
  cooldown: 3,
  async execute(client, message, args) { 
    return executeMessage(client, message, args); 
  },
  data,
  async slashExecute(interaction) { 
    return executeInteraction(interaction); 
  }
};
