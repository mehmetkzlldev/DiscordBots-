// src/commands/fun/cat.js
const axios = require('axios');
const {
  EmbedBuilder,
  SlashCommandBuilder,
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  ComponentType
} = require('discord.js');

const COOLDOWN_MS = 3000;
const INTERACT_MS = 60_000; // "Yeni kedi" butonu aktif kalma süresi
const ACCENT = 0x22c55e;

const cooldown = new Map();

// --- ufak utils ---
const sleep = (ms) => new Promise(r => setTimeout(r, ms));

// İstatistik takibi
const catStats = new Map(); // userId -> { total: 0, favorites: [] }

function extFromContentType(ct = '') {
  ct = ct.toLowerCase();
  if (ct.includes('gif')) return 'gif';
  if (ct.includes('png')) return 'png';
  if (ct.includes('jpeg') || ct.includes('jpg')) return 'jpg';
  if (ct.includes('webp')) return 'webp';
  return '';
}

function buildEmbed({ url, source, authorTag, userId }) {
  const stats = catStats.get(userId) || { total: 0, favorites: [] };
  const footerText = stats.total > 0 
    ? `${source} • ${authorTag} • Toplam: ${stats.total} kedi görüntülendi • ${stats.favorites.length} favori`
    : `${source} • ${authorTag}`;
  
  return new EmbedBuilder()
    .setColor(ACCENT)
    .setDescription('**Miyav!** 🐾')
    .setImage(url)
    .setFooter({ text: footerText })
    .setTimestamp();
}

function buildControls({ sourceUrl, userId, catUrl }) {
  const row = new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId('cat_refresh')
      .setLabel('Yeni kedi 🐾')
      .setStyle(ButtonStyle.Primary),
    new ButtonBuilder()
      .setCustomId(`cat_favorite:${userId}:${Buffer.from(catUrl).toString('base64').slice(0, 50)}`)
      .setLabel('⭐ Favoriye Ekle')
      .setStyle(ButtonStyle.Secondary)
  );
  // Kaynak linki varsa ekleyelim
  if (sourceUrl) {
    row.addComponents(
      new ButtonBuilder()
        .setStyle(ButtonStyle.Link)
        .setLabel('Kaynak')
        .setURL(sourceUrl)
    );
  }
  return row;
}

// --- kaynaklar ---
// 1) TheCatAPI (isteğe bağlı API anahtarı)
async function fetchFromTheCatAPI() {
  const key = process.env.CAT_API_KEY || process.env.THECATAPI_KEY;
  const url = 'https://api.thecatapi.com/v1/images/search?mime_types=jpg,png,gif,webp&size=med&limit=1';
  const res = await axios.get(url, {
    timeout: 12000,
    headers: key ? { 'x-api-key': key } : {}
  });
  const arr = Array.isArray(res.data) ? res.data : [];
  const item = arr[0];
  const img = item?.url;
  if (!img) throw new Error('no_image');
  return { url: img, source: 'TheCatAPI', sourceUrl: 'https://thecatapi.com/' };
}

// 2) CATAAS (doğrudan görsel döner)
async function fetchFromCataas() {
  // Rastgele görsel; bazen webp/gif olabilir. Uzantısız olsa da Discord embed eder.
  const url = 'https://cataas.com/cat';
  // HEAD ile content-type al (bazı networklerde HEAD blok olabilir → GET fallback)
  let ct = '';
  try {
    const head = await axios.head(url, { timeout: 8000, maxRedirects: 3 });
    ct = head.headers['content-type'] || '';
  } catch {
    const get = await axios.get(url, { timeout: 12000, responseType: 'arraybuffer', maxRedirects: 3 });
    ct = get.headers['content-type'] || '';
  }
  const ext = extFromContentType(ct);
  const finalUrl = ext ? `${url}.${ext}` : url; // çoğu zaman uzantı gerekmez
  return { url: finalUrl, source: 'CATAAS', sourceUrl: 'https://cataas.com' };
}

// 3) aws.random.cat (eski ama hâlâ iş görür)
async function fetchFromAwsRandomCat() {
  const { data } = await axios.get('https://aws.random.cat/meow', { timeout: 12000 });
  if (!data || !data.file) throw new Error('no_file');
  return { url: data.file, source: 'aws.random.cat', sourceUrl: 'https://aws.random.cat' };
}

// tek fonksiyon: sırayla dener
async function fetchCatSmart() {
  const providers = [
    fetchFromTheCatAPI,   // key varsa 1. sırada, yoksa zaten error atar → sıradaki
    fetchFromCataas,
    fetchFromAwsRandomCat
  ];

  let lastErr = null;
  for (const fn of providers) {
    try {
      const out = await fn();
      if (out?.url) return out;
    } catch (e) {
      lastErr = e;
      await sleep(200); // ufak bekleme
    }
  }
  throw (lastErr || new Error('no_provider'));
}

async function sendCatMessage({ author, replyFn }) {
  // kedi çek
  const cat = await fetchCatSmart();
  
  // İstatistik güncelle
  const stats = catStats.get(author.id) || { total: 0, favorites: [] };
  stats.total++;
  catStats.set(author.id, stats);
  
  // embed + kontrol
  const embed = buildEmbed({ url: cat.url, source: cat.source, authorTag: author.tag, userId: author.id });
  const components = [buildControls({ sourceUrl: cat.sourceUrl, userId: author.id, catUrl: cat.url })];

  const sent = await replyFn({ embeds: [embed], components });

  // butonla yenileme
  const collector = sent.createMessageComponentCollector({
    componentType: ComponentType.Button,
    time: INTERACT_MS
  });

  collector.on('collect', async (i) => {
    if (i.customId === 'cat_refresh') {
      if (i.user.id !== author.id) {
        return i.reply({ content: 'Bu buton sana ait değil.', ephemeral: true });
      }
      try {
        await i.deferUpdate();
        const next = await fetchCatSmart();
        const nextStats = catStats.get(author.id) || { total: 0, favorites: [] };
        nextStats.total++;
        catStats.set(author.id, nextStats);
        const nextEmbed = buildEmbed({ url: next.url, source: next.source, authorTag: author.tag, userId: author.id });
        await sent.edit({ embeds: [nextEmbed], components: [buildControls({ sourceUrl: next.sourceUrl, userId: author.id, catUrl: next.url })] });
      } catch (e) {
        await i.followUp({ content: 'Yeni kedi alınamadı, birazdan tekrar dene.', ephemeral: true }).catch(()=>{});
      }
    } else if (i.customId.startsWith('cat_favorite')) {
      if (i.user.id !== author.id) {
        return i.reply({ content: 'Bu buton sana ait değil.', ephemeral: true });
      }
      try {
        const userStats = catStats.get(author.id) || { total: 0, favorites: [] };
        const catUrl = Buffer.from(i.customId.split(':')[2], 'base64').toString();
        if (!userStats.favorites.includes(catUrl)) {
          userStats.favorites.push(catUrl);
          if (userStats.favorites.length > 10) userStats.favorites.shift(); // Max 10 favori
          catStats.set(author.id, userStats);
          await i.reply({ content: '⭐ Favorilere eklendi!', ephemeral: true });
        } else {
          await i.reply({ content: 'Bu kedi zaten favorilerinde!', ephemeral: true });
        }
      } catch (e) {
        await i.reply({ content: 'Favori eklenirken hata oluştu.', ephemeral: true }).catch(()=>{});
      }
    }
  });

  collector.on('end', async () => {
    try {
      const rows = sent.components.map(r => ActionRowBuilder.from(r));
      rows.forEach(row => row.components.forEach(c => c.setDisabled(true)));
      await sent.edit({ components: rows });
    } catch {}
  });
}

/* ----------------- Prefix Komutu ----------------- */
async function executeMessage(client, message) {
  // cooldown
  const last = cooldown.get(message.author.id) || 0;
  const now = Date.now();
  if (now - last < COOLDOWN_MS) {
    const left = Math.ceil((COOLDOWN_MS - (now - last)) / 1000);
    return message.reply(`Yavaş 🙂 ${left} sn sonra tekrar dene.`);
  }
  cooldown.set(message.author.id, now);

  try {
    await sendCatMessage({
      author: message.author,
      replyFn: (payload) => message.reply(payload)
    });
  } catch (err) {
    const logger = require('../../utils/logger');
    logger.error('cat command error', err, client).catch(() => {});
    await message.reply('Kedi alınırken bir sorun oldu. Birazdan tekrar dene.');
  }
}

/* ----------------- Slash Komutu (opsiyonel) ----------------- */
const data = new SlashCommandBuilder()
  .setName('cat')
  .setDescription('Rastgele kedi fotoğrafı (butonla yenile)');

async function executeInteraction(interaction) {
  try {
    await sendCatMessage({
      author: interaction.user,
      replyFn: (payload) => interaction.reply(payload)
    });
  } catch (err) {
    const logger = require('../../utils/logger');
    logger.error('cat slash command error', err, interaction.client).catch(() => {});
    await interaction.reply({ content: 'Kedi alınırken sorun oldu.', ephemeral: true }).catch(()=>{});
  }
}

module.exports = {
  name: 'cat',
  description: 'Rastgele kedi (butonla yenile)',
  aliases: ['kedi','cats'],
  cooldown: 3,
  async execute(client, message) { return executeMessage(client, message); },
  data,
  async slashExecute(interaction) { return executeInteraction(interaction); }
};
