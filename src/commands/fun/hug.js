// src/commands/fun/hug.js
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

const ACCENT = 0xf472b6; // pembe
const COOLDOWN_MS = 3000;
const INTERACT_MS = 60_000;

const cooldown = new Map();

// İstatistik takibi
const hugStats = new Map(); // userId -> { given: 0, received: 0, total: 0 }

// --- Geniş, SFW GIF havuzu ---
const HUG_GIFS = [
  // anime & cute
  'https://media.tenor.com/ArZgGJgq8tQAAAAC/anime-hug.gif',
  'https://media.tenor.com/tkK8kXgGQ8kAAAAC/hug-anime.gif',
  'https://media.tenor.com/j2Yf_Nxw0G0AAAAC/cute-anime-hug.gif',
  'https://media.tenor.com/0j2wYh0qTd0AAAAC/aharen-san-hug.gif',
  'https://media.tenor.com/4bY3o5ZkQmkAAAAC/anime-couple-hug.gif',
  'https://media.tenor.com/4r6y0iH4tUAAAAAC/hug-anime-girl.gif',
  'https://media.tenor.com/8sH3J1mQ0tEAAAAC/hug-catgirl.gif',
  'https://media.tenor.com/1m3l3oXf2iEAAAAC/anime-hugging.gif',
  // wholesome / cartoon
  'https://media.tenor.com/9m3o0r0y9f0AAAAC/bear-hug.gif',
  'https://media.tenor.com/2n4n8zB8wUsAAAAC/hug.gif',
  'https://media.tenor.com/7zB3m5JtP3kAAAAC/cute-hug.gif',
  'https://media.tenor.com/D2k2G9x4WmwAAA-C/snoopy-hug.gif',
  'https://media.tenor.com/6x7g2xQv2CkAAAAC/winnie-the-pooh-hug.gif',
  'https://media.tenor.com/6QYvDRA3m6gAAAAC/pusheen-hug.gif',
  'https://media.tenor.com/4wz2J7k0D4gAAAAC/peach-and-goma-hug.gif',
  // animals
  'https://media.tenor.com/5lQ9b9cG7F0AAAAC/dog-hug.gif',
  'https://media.tenor.com/0T3w9x9b3-EAAAAC/panda-hug.gif',
  'https://media.tenor.com/8flsQz6n3KAAAAAC/otter-hug.gif',
  'https://media.tenor.com/8qfX2jG8U4kAAAAC/cat-hug.gif',
  // reaction style
  'https://media.tenor.com/3qjvG0f3T1IAAAAC/virtual-hug.gif',
  'https://media.tenor.com/3ZVf0xkB9p8AAAAC/big-hug.gif',
  'https://media.tenor.com/7o8r9i1l1lYAAAAC/friends-hug.gif',
  'https://media.tenor.com/0yHn3b5y-1UAAAAC/bro-hug.gif',
  'https://media.tenor.com/8w7Q8c8R5e0AAAAC/hug-animated.gif',
];

// Anti-tekrar
let LAST_GIF = null;
function pickGif() {
  if (HUG_GIFS.length === 1) return HUG_GIFS[0];
  let url, tries = 0;
  do {
    url = HUG_GIFS[(Math.random() * HUG_GIFS.length) | 0];
    tries++;
  } while (url === LAST_GIF && tries < 5);
  LAST_GIF = url;
  return url;
}

const ID_HUG_BACK = 'hug_back';
const ID_NEW_GIF  = 'hug_new';

function userName(u) {
  return u.globalName || u.displayName || u.username;
}

function buildEmbed({ fromUser, toUser, reason, gifName = 'hug.gif', showStats = false }) {
  const line1 = `**${userName(fromUser)}** → **${userName(toUser)}** kocaman bir **sarılma** gönderdi 🤗`;
  const line2 = reason ? `\n> *${reason}*` : '';
  
  let footerText = `Sarılmayı başlatan: ${fromUser.tag}`;
  if (showStats) {
    const stats = hugStats.get(fromUser.id) || { given: 0, received: 0, total: 0 };
    footerText += ` • Toplam: ${stats.total} sarılma (${stats.given} verdi, ${stats.received} aldı)`;
  }
  
  return new EmbedBuilder()
    .setColor(ACCENT)
    .setAuthor({ name: `${userName(fromUser)} → ${userName(toUser)}`, iconURL: fromUser.displayAvatarURL({ size: 128 }) })
    .setDescription(line1 + line2)
    .setImage(`attachment://${gifName}`) // attachment adı
    .setFooter({ text: footerText })
    .setTimestamp();
}

// GIF’i indirip attachment olarak döndürür; büyükse link fallback
async function buildHugMessage({ fromUser, toUser, reason, gifUrl }) {
  const fileName = 'hug.gif';
  try {
    const { data, headers } = await axios.get(gifUrl, {
      responseType: 'arraybuffer',
      timeout: 12000,
      maxRedirects: 3
    });
    const len = Number(headers['content-length'] || data?.length || 0);
    if (len && len > 10 * 1024 * 1024) throw new Error('too_big'); // 10MB üstü: link fallback

    const file = new AttachmentBuilder(Buffer.from(data), { name: fileName });
    const embed = buildEmbed({ fromUser, toUser, reason, gifName: fileName });
    return { embeds: [embed], files: [file] };
  } catch {
    // Fallback: link olarak setImage (bazı CDN’lerde yine çalışır)
    const embed = new EmbedBuilder()
      .setColor(ACCENT)
      .setAuthor({ name: `${userName(fromUser)} → ${userName(toUser)}`, iconURL: fromUser.displayAvatarURL({ size: 128 }) })
      .setDescription(`**${userName(fromUser)}** → **${userName(toUser)}** kocaman bir **sarılma** gönderdi 🤗` + (reason ? `\n> *${reason}*` : ''))
      .setImage(gifUrl)
      .setFooter({ text: `Sarılmayı başlatan: ${fromUser.tag}` })
      .setTimestamp();
    return { embeds: [embed] };
  }
}

function buildButtons({ fromId, toId, responded = false }) {
  return new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId(`${ID_HUG_BACK}:${fromId}:${toId}`)
      .setLabel(responded ? 'Karşılık verildi' : 'Karşılık Ver 🤗')
      .setStyle(ButtonStyle.Success)
      .setDisabled(responded),
    new ButtonBuilder()
      .setCustomId(`${ID_NEW_GIF}:${fromId}:${toId}`)
      .setLabel('Yeni GIF 🔁')
      .setStyle(ButtonStyle.Secondary)
  );
}

function disableAll(rows) {
  const cloned = rows.map(r => ActionRowBuilder.from(r));
  cloned.forEach(row => row.components.forEach(c => c.setDisabled(true)));
  return cloned;
}

async function sendHug({ messageLike, fromUser, toUser, reason }) {
  // İstatistik güncelle
  const fromStats = hugStats.get(fromUser.id) || { given: 0, received: 0, total: 0 };
  fromStats.given++;
  fromStats.total++;
  hugStats.set(fromUser.id, fromStats);
  
  const toStats = hugStats.get(toUser.id) || { given: 0, received: 0, total: 0 };
  toStats.received++;
  toStats.total++;
  hugStats.set(toUser.id, toStats);
  
  const gif = pickGif();

  const firstPayload = await buildHugMessage({ fromUser, toUser, reason, gifUrl: gif });
  // Embed'e istatistik ekle
  if (firstPayload.embeds?.[0]) {
    const stats = hugStats.get(fromUser.id) || { given: 0, received: 0, total: 0 };
    if (stats.total >= 5) {
      firstPayload.embeds[0] = buildEmbed({ 
        fromUser, toUser, reason, 
        gifName: firstPayload.embeds[0].image?.url?.includes('attachment://') ? 'hug.gif' : undefined,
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

    if (action === ID_NEW_GIF && !isStarter) {
      return i.reply({ content: 'Bu buton sadece sarılmayı başlatan kişiye ait 😊', ephemeral: true });
    }
    if (action === ID_HUG_BACK && !isTarget) {
      return i.reply({ content: 'Karşılık vermek için sarılmanın hedefi olmalısın 🙂', ephemeral: true });
    }

    try {
      await i.deferUpdate();

      if (action === ID_NEW_GIF) {
        const next = pickGif();
        const nextPayload = await buildHugMessage({ fromUser, toUser, reason, gifUrl: next });
        await sent.edit({
          ...nextPayload,
          components: [buildButtons({ fromId: fromUser.id, toId: toUser.id, responded: false })]
        });
        return;
      }

      if (action === ID_HUG_BACK) {
        const backGif = pickGif();
        const backPayload = await buildHugMessage({
          fromUser: toUser, toUser: fromUser, reason: 'Karşı sarılma! 💞', gifUrl: backGif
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
  const last = cooldown.get(message.author.id) || 0;
  const now = Date.now();
  if (now - last < COOLDOWN_MS) {
    const left = Math.ceil((COOLDOWN_MS - (now - last)) / 1000);
    return message.reply(`Yavaş 🙂 ${left} sn sonra tekrar dene.`);
  }
  cooldown.set(message.author.id, now);

  const mention = message.mentions.users.first();
  if (!mention) return message.reply('Kime sarılmak istiyorsun? Birini etiketle.');
  if (mention.id === message.author.id) return message.reply('Kendine sarılmak güzeldir ama başkasına da dene 🤗');

  const reason = args.slice(1).join(' ').trim() || null;
  return sendHug({ messageLike: message, fromUser: message.author, toUser: mention, reason });
}

/* ---------------- Slash (opsiyonel) ---------------- */
const data = new SlashCommandBuilder()
  .setName('hug')
  .setDescription('Bir kullanıcıya sarıl 🤗')
  .addUserOption(o =>
    o.setName('kime').setDescription('Etiketle').setRequired(true)
  )
  .addStringOption(o =>
    o.setName('mesaj').setDescription('İsteğe bağlı not/mesaj').setRequired(false)
  );

async function executeInteraction(interaction) {
  const toUser = interaction.options.getUser('kime');
  if (toUser.id === interaction.user.id) {
    return interaction.reply({ content: 'Kendine sarılmak güzeldir ama başkasına da dene 🤗', ephemeral: true });
  }
  const reason = interaction.options.getString('mesaj') || null;
  return sendHug({ messageLike: interaction, fromUser: interaction.user, toUser, reason });
}

module.exports = {
  name: 'hug',
  description: 'Bir kullanıcıya sarıl (butonlu, GIF’li, karşılık verme destekli)',
  aliases: ['saril','sarıl'],
  cooldown: 3,
  async execute(client, message, args) { return executeMessage(client, message, args); },
  data,
  async slashExecute(interaction) { return executeInteraction(interaction); }
};
