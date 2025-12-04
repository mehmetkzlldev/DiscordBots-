// src/commands/fun/dog.js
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
const INTERACT_MS = 60_000; // "Yeni köpek" butonu aktif kalma süresi
const ACCENT = 0xf59e0b;    // kehribar

const cooldown = new Map();

// İstatistik takibi
const dogStats = new Map(); // userId -> { total: 0, favorites: [] }

// ---- ufak yardımcılar ----
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const IMG_EXT = ['.png', '.jpg', '.jpeg', '.webp', '.gif'];

function hasImageExt(url = '') {
  const lower = url.toLowerCase();
  return IMG_EXT.some(ext => lower.includes(ext));
}
function looksLikeVideo(url = '') {
  const u = url.toLowerCase();
  return u.endsWith('.mp4') || u.endsWith('.webm') || u.endsWith('.mov');
}
async function ensureImageUrl(url) {
  if (!url) return null;
  if (looksLikeVideo(url)) return null;
  if (hasImageExt(url)) return url;

  // uzantı yoksa HEAD dene; bazı CDN’ler HEAD’i engeller → GET (arraybuffer) fallback
  try {
    const head = await axios.head(url, { timeout: 7000, maxRedirects: 3 });
    const ct = (head.headers['content-type'] || '').toLowerCase();
    if (ct.startsWith('image/')) return url;
    return null;
  } catch {
    try {
      const get = await axios.get(url, { timeout: 9000, responseType: 'arraybuffer', maxRedirects: 3 });
      const ct = (get.headers['content-type'] || '').toLowerCase();
      if (ct.startsWith('image/')) return url;
      return null;
    } catch {
      return null;
    }
  }
}

function buildEmbed({ url, source, authorTag, userId }) {
  const stats = dogStats.get(userId) || { total: 0, favorites: [] };
  const footerText = stats.total > 0 
    ? `${source} • ${authorTag} • Toplam: ${stats.total} köpek görüntülendi • ${stats.favorites.length} favori`
    : `${source} • ${authorTag}`;
  
  return new EmbedBuilder()
    .setColor(ACCENT)
    .setDescription('**Hav!** 🐶')
    .setImage(url)
    .setFooter({ text: footerText })
    .setTimestamp();
}
function buildControls({ sourceUrl, userId, dogUrl }) {
  const row = new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId('dog_refresh').setLabel('Yeni köpek 🐶').setStyle(ButtonStyle.Primary),
    new ButtonBuilder()
      .setCustomId(`dog_favorite:${userId}:${Buffer.from(dogUrl).toString('base64').slice(0, 50)}`)
      .setLabel('⭐ Favoriye Ekle')
      .setStyle(ButtonStyle.Secondary)
  );
  if (sourceUrl) {
    row.addComponents(
      new ButtonBuilder().setStyle(ButtonStyle.Link).setLabel('Kaynak').setURL(sourceUrl)
    );
  }
  return row;
}

// ---- Sağlayıcılar ----
// 1) Dog CEO
async function fetchFromDogCeo() {
  const { data } = await axios.get('https://dog.ceo/api/breeds/image/random', { timeout: 12000 });
  if (!data || data.status !== 'success' || !data.message) throw new Error('dogceo_bad');
  const url = await ensureImageUrl(data.message);
  if (!url) throw new Error('dogceo_nonimg');
  return { url, source: 'Dog CEO', sourceUrl: 'https://dog.ceo/dog-api/' };
}

// 2) random.dog (video dönebilir → filtrele)
async function fetchFromRandomDog() {
  const { data } = await axios.get('https://random.dog/woof.json', { timeout: 12000 });
  const raw = data?.url;
  const url = await ensureImageUrl(raw);
  if (!url) throw new Error('randomdog_nonimg');
  return { url, source: 'random.dog', sourceUrl: 'https://random.dog/' };
}

// 3) shibe.online (köpek endpoint’i `shibes`, ama çoğu shiba—yedek olarak iyi)
async function fetchFromShibe() {
  const { data } = await axios.get('https://shibe.online/api/shibes?count=1&urls=true&httpsUrls=true', { timeout: 12000 });
  const url = await ensureImageUrl(Array.isArray(data) ? data[0] : null);
  if (!url) throw new Error('shibe_nonimg');
  return { url, source: 'shibe.online', sourceUrl: 'https://shibe.online/' };
}

// zincir — sırayla dener, başarısız olursa devam
async function fetchDogSmart() {
  const providers = [fetchFromDogCeo, fetchFromRandomDog, fetchFromShibe];
  let lastErr = null;
  for (const fn of providers) {
    try {
      const out = await fn();
      if (out?.url) return out;
    } catch (e) {
      lastErr = e;
      await sleep(200);
    }
  }
  throw (lastErr || new Error('no_provider'));
}

async function sendDogMessage({ author, replyFn }) {
  const dog = await fetchDogSmart();
  
  // İstatistik güncelle
  const stats = dogStats.get(author.id) || { total: 0, favorites: [] };
  stats.total++;
  dogStats.set(author.id, stats);
  
  const embed = buildEmbed({ url: dog.url, source: dog.source, authorTag: author.tag, userId: author.id });
  const components = [buildControls({ sourceUrl: dog.sourceUrl, userId: author.id, dogUrl: dog.url })];

  const sent = await replyFn({ embeds: [embed], components });

  // buton ile yenile
  const collector = sent.createMessageComponentCollector({
    componentType: ComponentType.Button,
    time: INTERACT_MS
  });

  collector.on('collect', async (i) => {
    if (i.customId === 'dog_refresh') {
      if (i.user.id !== author.id) {
        return i.reply({ content: 'Bu buton sana ait değil.', ephemeral: true });
      }
      try {
        await i.deferUpdate();
        const next = await fetchDogSmart();
        const nextStats = dogStats.get(author.id) || { total: 0, favorites: [] };
        nextStats.total++;
        dogStats.set(author.id, nextStats);
        const nextEmbed = buildEmbed({ url: next.url, source: next.source, authorTag: author.tag, userId: author.id });
        await sent.edit({ embeds: [nextEmbed], components: [buildControls({ sourceUrl: next.sourceUrl, userId: author.id, dogUrl: next.url })] });
      } catch {
        await i.followUp({ content: 'Yeni köpek alınamadı, birazdan tekrar dene.', ephemeral: true }).catch(()=>{});
      }
    } else if (i.customId.startsWith('dog_favorite')) {
      if (i.user.id !== author.id) {
        return i.reply({ content: 'Bu buton sana ait değil.', ephemeral: true });
      }
      try {
        const userStats = dogStats.get(author.id) || { total: 0, favorites: [] };
        const dogUrl = Buffer.from(i.customId.split(':')[2], 'base64').toString();
        if (!userStats.favorites.includes(dogUrl)) {
          userStats.favorites.push(dogUrl);
          if (userStats.favorites.length > 10) userStats.favorites.shift();
          dogStats.set(author.id, userStats);
          await i.reply({ content: '⭐ Favorilere eklendi!', ephemeral: true });
        } else {
          await i.reply({ content: 'Bu köpek zaten favorilerinde!', ephemeral: true });
        }
      } catch {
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

/* ---------------- Prefix Komutu ---------------- */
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
    await sendDogMessage({
      author: message.author,
      replyFn: (payload) => message.reply(payload)
    });
  } catch (err) {
    const logger = require('../../utils/logger');
    logger.error('dog command error', err, client).catch(() => {});
    await message.reply('Köpek alınırken bir sorun oldu. Birazdan tekrar dene.');
  }
}

/* ---------------- Slash Komutu (opsiyonel) ---------------- */
const data = new SlashCommandBuilder()
  .setName('dog')
  .setDescription('Rastgele köpek fotoğrafı (butonla yenile)');

async function executeInteraction(interaction) {
  try {
    await sendDogMessage({
      author: interaction.user,
      replyFn: (payload) => interaction.reply(payload)
    });
  } catch (err) {
    const logger = require('../../utils/logger');
    logger.error('dog slash command error', err, interaction.client).catch(() => {});
    await interaction.reply({ content: 'Köpek alınırken sorun oldu.', ephemeral: true }).catch(()=>{});
  }
}

module.exports = {
  name: 'dog',
  description: 'Rastgele köpek (butonla yenile)',
  aliases: ['köpek','dogs','doggo'],
  cooldown: 3,
  async execute(client, message) { return executeMessage(client, message); },
  data,
  async slashExecute(interaction) { return executeInteraction(interaction); }
};
