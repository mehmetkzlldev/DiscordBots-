// src/commands/fun/slap.js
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

const ACCENT = 0xf59e0b; // kehribar
const COOLDOWN_MS = 3000;
const INTERACT_MS = 60_000;

const cooldown = new Map();

// İstatistik takibi
const slapStats = new Map(); // userId -> { given: 0, received: 0, total: 0 }

// SFW slap GIF havuzu (API'siz, stabil)
const SLAP_GIFS = [
  // anime / reaction
  'https://media.tenor.com/3Stmwpb2fwoAAAAC/anime-slap.gif',
  'https://media.tenor.com/3bTxZ8UO8ZQAAAAC/anime-slap.gif',
  'https://media.tenor.com/3b1gZ8rKcDkAAAAC/slap-anime.gif',
  'https://media.tenor.com/Kd0yq3Xb8bUAAAAC/slap.gif',
  'https://media.tenor.com/tJ8nQK8jC7cAAAAC/slap.gif',
  'https://media.tenor.com/9jIYw3e6jVIAAAAC/slap-anime.gif',
  'https://media.tenor.com/0D6g3bP6TqkAAAAC/slap-ouch.gif',
  'https://media.tenor.com/2xk2HfK1bFIAAAAC/chainsaw-man-power.gif',
  'https://media.tenor.com/S8h3t1mWlPAAAAAC/naruto-sakura.gif',
  'https://media.tenor.com/Wg4W3k1aH6kAAAAC/anya-slap.gif',
  // cartoon / fun
  'https://media.tenor.com/2w0d7xH4aQMAAAAC/tom-and-jerry-slap.gif',
  'https://media.tenor.com/3ZpZx2wq0T8AAAAC/spongebob-slap.gif',
  'https://media.tenor.com/2I4k2pL3cJwAAAAC/slap-funny.gif',
];

let LAST_GIF = null;
function pickGif() {
  if (SLAP_GIFS.length === 1) return SLAP_GIFS[0];
  let url, tries = 0;
  do {
    url = SLAP_GIFS[(Math.random() * SLAP_GIFS.length) | 0];
    tries++;
  } while (url === LAST_GIF && tries < 5);
  LAST_GIF = url;
  return url;
}

const ID_BACK = 'slap_back';
const ID_NEW  = 'slap_new';

const niceName = (u) => u.globalName || u.displayName || u.username;

function buildEmbed({ fromUser, toUser, reason, fileName = 'slap.gif', showStats = false }) {
  const line1 = `**${niceName(fromUser)}**, **${niceName(toUser)}** kişisine şakalaşmalı bir **şaplak** attı! 👋`;
  const line2 = reason ? `\n> *${reason}*` : '';
  
  let footerText = `Başlatan: ${fromUser.tag}`;
  if (showStats) {
    const stats = slapStats.get(fromUser.id) || { given: 0, received: 0, total: 0 };
    footerText += ` • Toplam: ${stats.total} şaplak (${stats.given} verdi, ${stats.received} aldı)`;
  }
  
  return new EmbedBuilder()
    .setColor(ACCENT)
    .setAuthor({ name: `${niceName(fromUser)} → ${niceName(toUser)}`, iconURL: fromUser.displayAvatarURL({ size: 128 }) })
    .setDescription(line1 + line2)
    .setImage(`attachment://${fileName}`)
    .setFooter({ text: footerText })
    .setTimestamp();
}

// GIF’i indirip attachment olarak döndür; büyükse link fallback
async function buildSlapMessage({ fromUser, toUser, reason, gifUrl }) {
  const fileName = 'slap.gif';
  try {
    const { data, headers } = await axios.get(gifUrl, {
      responseType: 'arraybuffer',
      timeout: 12000,
      maxRedirects: 3
    });
    const len = Number(headers['content-length'] || data?.length || 0);
    if (len && len > 10 * 1024 * 1024) throw new Error('too_big'); // 10MB üstü: link fallback

    const file = new AttachmentBuilder(Buffer.from(data), { name: fileName });
    const embed = buildEmbed({ fromUser, toUser, reason, fileName });
    return { embeds: [embed], files: [file] };
  } catch {
    const embed = new EmbedBuilder()
      .setColor(ACCENT)
      .setAuthor({ name: `${niceName(fromUser)} → ${niceName(toUser)}`, iconURL: fromUser.displayAvatarURL({ size: 128 }) })
      .setDescription(`**${niceName(fromUser)}**, **${niceName(toUser)}** kişisine şakalaşmalı bir **şaplak** attı! 👋` + (reason ? `\n> *${reason}*` : ''))
      .setImage(gifUrl)
      .setFooter({ text: `Başlatan: ${fromUser.tag}` })
      .setTimestamp();
    return { embeds: [embed] };
  }
}

function buildButtons({ fromId, toId, responded = false }) {
  return new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId(`${ID_BACK}:${fromId}:${toId}`)
      .setLabel(responded ? 'Karşılık verildi' : 'Karşılık Ver 👋')
      .setStyle(ButtonStyle.Danger)
      .setDisabled(responded),
    new ButtonBuilder()
      .setCustomId(`${ID_NEW}:${fromId}:${toId}`)
      .setLabel('Yeni GIF 🔁')
      .setStyle(ButtonStyle.Secondary)
  );
}

function disableAll(rows) {
  const cloned = rows.map(r => ActionRowBuilder.from(r));
  cloned.forEach(row => row.components.forEach(c => c.setDisabled(true)));
  return cloned;
}

async function sendSlap({ messageLike, fromUser, toUser, reason }) {
  // İstatistik güncelle
  const fromStats = slapStats.get(fromUser.id) || { given: 0, received: 0, total: 0 };
  fromStats.given++;
  fromStats.total++;
  slapStats.set(fromUser.id, fromStats);
  
  const toStats = slapStats.get(toUser.id) || { given: 0, received: 0, total: 0 };
  toStats.received++;
  toStats.total++;
  slapStats.set(toUser.id, toStats);
  
  const gif = pickGif();
  const firstPayload = await buildSlapMessage({ fromUser, toUser, reason, gifUrl: gif });
  
  // Embed'e istatistik ekle
  if (firstPayload.embeds?.[0]) {
    const stats = slapStats.get(fromUser.id) || { given: 0, received: 0, total: 0 };
    if (stats.total >= 5) {
      firstPayload.embeds[0] = buildEmbed({ 
        fromUser, toUser, reason, 
        fileName: firstPayload.embeds[0].image?.url?.includes('attachment://') ? 'slap.gif' : undefined,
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

    // Yetki kontrolü
    if (action === ID_NEW && !isStarter) {
      return i.reply({ content: 'Bu buton sadece başlatan kişiye ait 😊', ephemeral: true });
    }
    if (action === ID_BACK && !isTarget) {
      return i.reply({ content: 'Karşılık verebilmek için hedef olmalısın 🙂', ephemeral: true });
    }

    try {
      await i.deferUpdate();

      if (action === ID_NEW) {
        const next = pickGif();
        const nextPayload = await buildSlapMessage({ fromUser, toUser, reason, gifUrl: next });
        await sent.edit({
          ...nextPayload,
          components: [buildButtons({ fromId: fromUser.id, toId: toUser.id, responded: false })]
        });
        return;
      }

      if (action === ID_BACK) {
        // Roller değişsin (hedef → başlatan)
        const back = pickGif();
        const backPayload = await buildSlapMessage({
          fromUser: toUser, toUser: fromUser, reason: 'Karşı şaplak! 😜', gifUrl: back
        });

        await sent.edit({
          ...backPayload,
          components: [buildButtons({ fromId: fromUser.id, toId: toUser.id, responded: true })]
        });
        collector.stop('done');
        return;
      }
    } catch {/* sessiz */}
  });

  collector.on('end', async () => {
    try {
      await sent.edit({ components: disableAll(sent.components) });
    } catch {}
  });
}

/* ---------------- Prefix ---------------- */
async function executeMessage(client, message, args) {
  // cooldown
  const last = cooldown.get(message.author.id) || 0;
  const now = Date.now();
  if (now - last < COOLDOWN_MS) {
    const left = Math.ceil((COOLDOWN_MS - (now - last)) / 1000);
    return message.reply(`Yavaş 🙂 ${left} sn sonra tekrar dene.`);
  }
  cooldown.set(message.author.id, now);

  const mention = message.mentions.users.first();
  if (!mention) return message.reply('Kimi slaplemek istiyorsun? Birini etiketle.');
  if (mention.id === message.author.id) return message.reply('Kendine slap atamazsın 😅');

  const reason = args.slice(1).join(' ').trim() || null;
  return sendSlap({ messageLike: message, fromUser: message.author, toUser: mention, reason });
}

/* ---------------- Slash (opsiyonel) ---------------- */
const data = new SlashCommandBuilder()
  .setName('slap')
  .setDescription('Şakalaşmalı slap komutu 👋')
  .addUserOption(o =>
    o.setName('kime').setDescription('Etiketle').setRequired(true)
  )
  .addStringOption(o =>
    o.setName('mesaj').setDescription('İsteğe bağlı not/mesaj').setRequired(false)
  );

async function executeInteraction(interaction) {
  const toUser = interaction.options.getUser('kime');
  if (toUser.id === interaction.user.id) {
    return interaction.reply({ content: 'Kendine slap atamazsın 😅', ephemeral: true });
  }
  const reason = interaction.options.getString('mesaj') || null;
  return sendSlap({ messageLike: interaction, fromUser: interaction.user, toUser, reason });
}

module.exports = {
  name: 'slap',
  description: 'Şakalaşmalı slap (GIF’li, butonlu, karşılık verme destekli)',
  aliases: ['şaplak','tokat','slp'],
  cooldown: 3,
  async execute(client, message, args) { return executeMessage(client, message, args); },
  data,
  async slashExecute(interaction) { return executeInteraction(interaction); }
};
