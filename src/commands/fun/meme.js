// src/commands/fun/meme.js
const axios = require('axios');
const {
  EmbedBuilder,
  SlashCommandBuilder,
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  ComponentType,
} = require('discord.js');

const logger = require('../../utils/logger');
const rateLimiter = require('../../utils/rateLimiter');

const COOLDOWN_MS = 3000;
const INTERACT_MS = 60_000;
// Profesyonel & mat renk
const ACCENT = 0xEB459E; // Discord fuchsia (yumuşak pembe)

// ----- Sadece Türkçe havuz -----
// .env ile MEME_SUBS_TR / MEME_SUBS_TR_NSFW override edebilirsin (virgülle)
/**
 * Environment variable'dan liste al
 * @param {string} name - Env değişken adı
 * @param {string[]} fallbackArr - Varsayılan değer
 * @returns {string[]}
 */
function envList(name, fallbackArr) {
  const v = process.env[name];
  if (!v) return fallbackArr;
  return v.split(',').map(s => s.trim()).filter(Boolean);
}

// Varsayılan TR subreddit havuzları (NSFW kanalında NSFW havuzu da açılır)
const TR_SFW_DEFAULT  = ['trmemes', 'TurkeyJerky', 'turkmemes', 'TURKEYMEMES'];
const TR_NSFW_DEFAULT = ['trmemes', 'TurkeyJerky', 'turkmemes', 'TURKEYMEMES']; // İstersen ayrı set yap

const TR_SFW  = envList('MEME_SUBS_TR', TR_SFW_DEFAULT).map(s=>s.replace(/^r\//i,''));
const TR_NSFW = envList('MEME_SUBS_TR_NSFW', TR_NSFW_DEFAULT).map(s=>s.replace(/^r\//i,''));

// İzinli TR havuzunun birleşimi (kullanıcı özel subreddit isterse buna dahil olmalı)
const ALLOWED_TR_SET = new Set([...TR_SFW, ...TR_NSFW].map(s => s.toLowerCase()));

// ----- yardımcılar -----
const cooldown = new Map();

// İstatistik takibi - geliştirilmiş
const memeStats = new Map(); // userId -> { total: 0, favorites: [], subreddits: {}, lastViewed: [] }
const IMG_EXT = ['.png', '.jpg', '.jpeg', '.webp', '.gif'];

const sleep = (ms) => new Promise(r => setTimeout(r, ms));

/**
 * URL'nin görsel uzantısı var mı kontrol et
 * @param {string} url - Kontrol edilecek URL
 * @returns {boolean}
 */
function hasImageExt(url = '') {
  if (!url || typeof url !== 'string') return false;
  const u = url.toLowerCase();
  return IMG_EXT.some(ext => u.endsWith(ext));
}

/**
 * Video veya galeri URL'si mi kontrol et
 * @param {string} url - Kontrol edilecek URL
 * @returns {boolean}
 */
function looksLikeVideoOrGallery(url = '') {
  if (!url || typeof url !== 'string') return false;
  const u = url.toLowerCase();
  return u.endsWith('.mp4') || u.endsWith('.webm') || u.endsWith('.mov') || u.includes('/gallery/');
}

/**
 * URL'nin görsel olduğundan emin ol
 * @param {string} url - Kontrol edilecek URL
 * @returns {Promise<string|null>}
 */
async function ensureImageUrl(url) {
  if (!url || looksLikeVideoOrGallery(url)) return null;
  if (hasImageExt(url)) return url;

  try {
    const head = await axios.head(url, { timeout: 7000, maxRedirects: 3, validateStatus: s => s < 500 });
    const ct = (head.headers['content-type'] || '').toLowerCase();
    if (ct.startsWith('image/')) return url;
  } catch (err) {
    logger.warn('Meme:ensureImageUrl:HEAD', err, null);
  }
  
  try {
    const get = await axios.get(url, { timeout: 9000, responseType: 'arraybuffer', maxRedirects: 3, validateStatus: s => s < 500 });
    const ct = (get.headers['content-type'] || '').toLowerCase();
    if (ct.startsWith('image/')) return url;
  } catch (err) {
    logger.warn('Meme:ensureImageUrl:GET', err, null);
  }
  
  return null;
}

/**
 * Subreddit adını temizle
 * @param {string} input - Subreddit inputu
 * @returns {string}
 */
function sanitizeSub(input = '') {
  if (!input || typeof input !== 'string') return '';
  return input.replace(/^r\//i, '').trim().toLowerCase();
}

/**
 * NSFW durumuna göre havuz seç
 * @param {Object} options - Seçenekler
 * @param {boolean} options.nsfw - NSFW kanalı mı
 * @returns {string[]}
 */
function pickPool({ nsfw }) {
  return (nsfw ? TR_NSFW.slice() : TR_SFW.slice());
}

/**
 * Embed oluştur - geliştirilmiş
 * @param {Object} options - Embed seçenekleri
 * @returns {EmbedBuilder}
 */
function buildEmbed({ title, imageUrl, subreddit, ups, author, postLink, requesterTag, userId }) {
  const footerBits = [];
  if (subreddit) footerBits.push(`r/${subreddit}`);
  if (typeof ups === 'number') footerBits.push(`⬆️ ${ups}`);
  if (author) footerBits.push(`u/${author}`);
  let footer = footerBits.join(' • ') || 'meme-api';
  
  // İstatistik ekle - geliştirilmiş
  const stats = memeStats.get(userId) || { total: 0, favorites: [], subreddits: {}, lastViewed: [] };
  if (stats.total > 0) {
    footer += ` • ${stats.total} meme`;
    if (stats.favorites.length > 0) {
      footer += ` • ${stats.favorites.length} ⭐`;
    }
  }
  footer += ` • ${requesterTag}`;

  const embed = new EmbedBuilder()
    .setColor(ACCENT)
    .setTitle(title ? String(title).slice(0, 200) : 'Meme')
    .setURL(postLink || null)
    .setImage(imageUrl)
    .setFooter({ text: footer })
    .setTimestamp();

  // İstatistik bilgisi ekle (eğer yeterli veri varsa)
  if (stats.total > 5) {
    const topSubs = Object.entries(stats.subreddits || {})
      .sort((a, b) => b[1] - a[1])
      .slice(0, 3)
      .map(([sub, count]) => `r/${sub}: ${count}`)
      .join(', ');
    
    if (topSubs) {
      embed.addFields({
        name: '📊 İstatistikler',
        value: `**Toplam:** ${stats.total} meme\n**Favoriler:** ${stats.favorites.length}\n**En Çok:** ${topSubs}`,
        inline: false
      });
    }
  }

  return embed;
}

/**
 * Kontrol butonları oluştur
 * @param {string} postLink - Post linki
 * @param {string} userId - Kullanıcı ID
 * @param {string} memeId - Meme ID
 * @returns {ActionRowBuilder}
 */
function buildControls(postLink, userId, memeId) {
  const row = new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId('meme_refresh')
      .setLabel('🔄 Yeni Meme')
      .setStyle(ButtonStyle.Primary),
    new ButtonBuilder()
      .setCustomId(`meme_favorite:${userId}:${Buffer.from(memeId || '').toString('base64').slice(0, 50)}`)
      .setLabel('⭐ Favoriye Ekle')
      .setStyle(ButtonStyle.Secondary),
    new ButtonBuilder()
      .setCustomId(`meme_stats:${userId}`)
      .setLabel('📊 İstatistikler')
      .setStyle(ButtonStyle.Secondary)
  );
  
  if (postLink) {
    row.addComponents(
      new ButtonBuilder()
        .setStyle(ButtonStyle.Link)
        .setLabel('🔗 Kaynak')
        .setURL(postLink)
    );
  }
  
  return row;
}

// ----- Sağlayıcılar -----
// 1) meme-api (hızlı)  2) Reddit JSON fallback (daha sağlam)
/**
 * Meme API'den meme çek
 * @param {Object} options - Seçenekler
 * @param {string} options.subreddit - Subreddit adı
 * @returns {Promise<Object>}
 */
async function fetchFromMemeApi({ subreddit }) {
  const url = subreddit
    ? `https://meme-api.com/gimme/${encodeURIComponent(subreddit)}`
    : 'https://meme-api.com/gimme';

  try {
    const { data } = await axios.get(url, { timeout: 12000, maxRedirects: 3 });
    const img = await ensureImageUrl(data?.url);
    if (!img) throw new Error('non_image');

    return {
      id: data?.postLink || data?.url || `${data?.subreddit}:${data?.title}`,
      imageUrl: img,
      title: data?.title || 'Meme',
      subreddit: data?.subreddit || subreddit || null,
      ups: typeof data?.ups === 'number' ? data.ups : null,
      author: data?.author || null,
      postLink: data?.postLink || null,
      nsfw: !!data?.nsfw,
      spoiler: !!data?.spoiler
    };
  } catch (err) {
    logger.warn('Meme:fetchFromMemeApi', err, null);
    throw err;
  }
}

// Reddit fallback: hot.json'dan görsel post seç
/**
 * Reddit'ten direkt meme çek
 * @param {Object} options - Seçenekler
 * @param {string} options.subreddit - Subreddit adı
 * @returns {Promise<Object>}
 */
async function fetchFromReddit({ subreddit }) {
  const sub = subreddit || (pickPool({ nsfw: false })[0] || 'trmemes');
  const url = `https://www.reddit.com/r/${encodeURIComponent(sub)}/hot.json?limit=100`;
  
  try {
    const { data } = await axios.get(url, {
      timeout: 12000,
      headers: { 'User-Agent': 'DiscordBot/1.0 (by mehmetkzll)' },
      validateStatus: s => s < 500
    });
    
    const children = data?.data?.children || [];
    const items = children
      .map(c => c?.data)
      .filter(Boolean)
      .filter(d => d.post_hint === 'image' && !looksLikeVideoOrGallery(d.url_overridden_by_dest || d.url))
      .map(d => ({
        id: d.name || d.permalink || d.id,
        imageUrl: d.url_overridden_by_dest || d.url,
        title: d.title,
        subreddit: d.subreddit,
        ups: d.ups,
        author: d.author,
        postLink: d.permalink ? `https://reddit.com${d.permalink}` : null,
        nsfw: !!d.over_18,
        spoiler: !!d.spoiler
      }));

    if (!items.length) throw new Error('reddit_empty');
    // rastgele seç
    return items[(Math.random() * items.length) | 0];
  } catch (err) {
    logger.warn('Meme:fetchFromReddit', err, null);
    throw err;
  }
}

// Tekrarsız akıllı fetch: TR havuzu + NSFW filtresi + kullanıcı isteği + fallback
const recentIds = new Map(); // channelId -> Set(last ids)
const MAX_RECENT = 20;

/**
 * Son görüntülenen meme ID'sini ekle
 * @param {string} channelId - Kanal ID
 * @param {string} id - Meme ID
 */
function pushRecent(channelId, id) {
  if (!id) return;
  const set = recentIds.get(channelId) || new Set();
  set.add(id);
  while (set.size > MAX_RECENT) {
    // en eskiyi sil (Set iter order)
    const first = set.values().next().value;
    set.delete(first);
  }
  recentIds.set(channelId, set);
}

/**
 * Meme daha önce görüntülendi mi kontrol et
 * @param {string} channelId - Kanal ID
 * @param {string} id - Meme ID
 * @returns {boolean}
 */
function seen(channelId, id) {
  return id && (recentIds.get(channelId)?.has(id) || false);
}

/**
 * Akıllı meme çekme - tekrarsız, NSFW filtrelenmiş
 * @param {Object} options - Seçenekler
 * @param {string} options.channelId - Kanal ID
 * @param {string} options.desiredSub - İstenen subreddit
 * @param {boolean} options.allowNsfw - NSFW'a izin ver
 * @returns {Promise<Object>}
 */
async function fetchMemeSmart({ channelId, desiredSub, allowNsfw }) {
  const trySubs = [];
  if (desiredSub) {
    const s = sanitizeSub(desiredSub);
    if (ALLOWED_TR_SET.has(s)) trySubs.push(s);
  }
  // Havuzdan karıştır
  const pool = pickPool({ nsfw: !!allowNsfw });
  while (pool.length) {
    const pick = pool.splice((Math.random() * pool.length) | 0, 1)[0];
    if (pick) trySubs.push(pick);
  }

  let lastErr = null;
  // Önce meme-api ile dene
  for (const sub of trySubs) {
    try {
      const m = await fetchFromMemeApi({ subreddit: sub });
      if (!allowNsfw && m.nsfw) { lastErr = new Error('filtered_nsfw'); continue; }
      if (m.spoiler) { lastErr = new Error('filtered_spoiler'); continue; }
      if (seen(channelId, m.id)) { lastErr = new Error('duplicate'); continue; }
      return m;
    } catch (e) {
      lastErr = e;
      await sleep(120);
    }
  }
  // Hâlâ yoksa Reddit fallback
  for (const sub of trySubs) {
    try {
      const m = await fetchFromReddit({ subreddit: sub });
      if (!allowNsfw && m.nsfw) { lastErr = new Error('filtered_nsfw'); continue; }
      if (m.spoiler) { lastErr = new Error('filtered_spoiler'); continue; }
      if (seen(channelId, m.id)) { lastErr = new Error('duplicate'); continue; }
      return m;
    } catch (e) {
      lastErr = e;
      await sleep(120);
    }
  }

  throw (lastErr || new Error('no_meme'));
}

/**
 * İstatistik embed'i oluştur
 * @param {Object} stats - İstatistik verisi
 * @param {string} userTag - Kullanıcı etiketi
 * @returns {EmbedBuilder}
 */
function buildStatsEmbed(stats, userTag) {
  const embed = new EmbedBuilder()
    .setColor(ACCENT)
    .setTitle('📊 Meme İstatistikleri')
    .setDescription(`${userTag} için meme istatistikleri`)
    .setTimestamp();

  embed.addFields({
    name: '📈 Genel',
    value: `**Toplam Görüntülenen:** ${stats.total || 0}\n**Favori Sayısı:** ${stats.favorites?.length || 0}`,
    inline: true
  });

  if (stats.subreddits && Object.keys(stats.subreddits).length > 0) {
    const topSubs = Object.entries(stats.subreddits)
      .sort((a, b) => b[1] - a[1])
      .slice(0, 5)
      .map(([sub, count]) => `**r/${sub}:** ${count}`)
      .join('\n');
    
    embed.addFields({
      name: '🏆 En Çok Görüntülenen Subreddit\'ler',
      value: topSubs || 'Henüz veri yok',
      inline: false
    });
  }

  if (stats.favorites && stats.favorites.length > 0) {
    embed.addFields({
      name: '⭐ Favoriler',
      value: `${stats.favorites.length} meme favorilerinde`,
      inline: true
    });
  }

  return embed;
}

/**
 * Meme mesajı gönder ve interaktif butonları yönet
 * @param {Object} options - Seçenekler
 * @param {import('discord.js').User} options.author - İsteyen kullanıcı
 * @param {import('discord.js').TextChannel} options.channel - Hedef kanal
 * @param {string} options.desiredSub - İstenen subreddit
 * @returns {Promise<void>}
 */
async function sendMemeMessage({ author, channel, desiredSub }) {
  const channelIsNsfw = !!channel.nsfw;
  const meme = await fetchMemeSmart({
    channelId: channel.id,
    desiredSub,
    allowNsfw: channelIsNsfw
  });

  // İstatistik güncelle - geliştirilmiş
  const stats = memeStats.get(author.id) || { total: 0, favorites: [], subreddits: {}, lastViewed: [] };
  stats.total = (stats.total || 0) + 1;
  
  // Subreddit istatistiği
  if (meme.subreddit) {
    stats.subreddits = stats.subreddits || {};
    stats.subreddits[meme.subreddit] = (stats.subreddits[meme.subreddit] || 0) + 1;
  }
  
  // Son görüntülenenler (max 10)
  stats.lastViewed = stats.lastViewed || [];
  stats.lastViewed.unshift({
    title: meme.title,
    subreddit: meme.subreddit,
    url: meme.postLink,
    timestamp: Date.now()
  });
  if (stats.lastViewed.length > 10) stats.lastViewed.pop();
  
  memeStats.set(author.id, stats);

  const embed = buildEmbed({
    title: meme.title,
    imageUrl: meme.imageUrl,
    subreddit: meme.subreddit,
    ups: meme.ups,
    author: meme.author,
    postLink: meme.postLink,
    requesterTag: author.tag,
    userId: author.id
  });

  const components = [buildControls(meme.postLink, author.id, meme.id)];
  const sent = await channel.send({ embeds: [embed], components });

  // "Yeni meme" butonu
  pushRecent(channel.id, meme.id);

  const collector = sent.createMessageComponentCollector({
    componentType: ComponentType.Button,
    time: INTERACT_MS
  });

  collector.on('collect', async (i) => {
    if (i.customId === 'meme_refresh') {
      if (i.user.id !== author.id) {
        return i.reply({ content: '❌ Bu buton sana ait değil.', ephemeral: true });
      }
      try {
        await i.deferUpdate();
        const next = await fetchMemeSmart({
          channelId: channel.id,
          desiredSub,
          allowNsfw: channelIsNsfw
        });
        pushRecent(channel.id, next.id);
        
        const nextStats = memeStats.get(author.id) || { total: 0, favorites: [], subreddits: {}, lastViewed: [] };
        nextStats.total = (nextStats.total || 0) + 1;
        
        if (next.subreddit) {
          nextStats.subreddits = nextStats.subreddits || {};
          nextStats.subreddits[next.subreddit] = (nextStats.subreddits[next.subreddit] || 0) + 1;
        }
        
        memeStats.set(author.id, nextStats);
        
        const nextEmbed = buildEmbed({
          title: next.title,
          imageUrl: next.imageUrl,
          subreddit: next.subreddit,
          ups: next.ups,
          author: next.author,
          postLink: next.postLink,
          requesterTag: author.tag,
          userId: author.id
        });
        await sent.edit({ embeds: [nextEmbed], components: [buildControls(next.postLink, author.id, next.id)] });
      } catch (err) {
        logger.error('Meme:Refresh', err, i.client);
        await i.followUp({ content: '❌ Yeni meme gelmedi, tekrar dene.', ephemeral: true }).catch(()=>{});
      }
    } else if (i.customId.startsWith('meme_favorite')) {
      if (i.user.id !== author.id) {
        return i.reply({ content: '❌ Bu buton sana ait değil.', ephemeral: true });
      }
      try {
        const userStats = memeStats.get(author.id) || { total: 0, favorites: [], subreddits: {}, lastViewed: [] };
        const memeId = Buffer.from(i.customId.split(':')[2], 'base64').toString();
        if (!userStats.favorites.includes(memeId)) {
          userStats.favorites.push(memeId);
          if (userStats.favorites.length > 20) userStats.favorites.shift(); // Max 20 favori
          memeStats.set(author.id, userStats);
          await i.reply({ content: '✅ ⭐ Favorilere eklendi!', ephemeral: true });
        } else {
          await i.reply({ content: 'ℹ️ Bu meme zaten favorilerinde!', ephemeral: true });
        }
      } catch (err) {
        logger.error('Meme:Favorite', err, i.client);
        await i.reply({ content: '❌ Favori eklenirken hata oluştu.', ephemeral: true }).catch(()=>{});
      }
    } else if (i.customId.startsWith('meme_stats')) {
      if (i.user.id !== author.id) {
        return i.reply({ content: '❌ Bu buton sana ait değil.', ephemeral: true });
      }
      try {
        const userStats = memeStats.get(author.id) || { total: 0, favorites: [], subreddits: {}, lastViewed: [] };
        const statsEmbed = buildStatsEmbed(userStats, author.tag);
        await i.reply({ embeds: [statsEmbed], ephemeral: true });
      } catch (err) {
        logger.error('Meme:Stats', err, i.client);
        await i.reply({ content: '❌ İstatistikler gösterilirken hata oluştu.', ephemeral: true }).catch(()=>{});
      }
    }
  });

  collector.on('end', async () => {
    try {
      const rows = sent.components.map(r => ActionRowBuilder.from(r));
      rows.forEach(row => row.components.forEach(c => c.setDisabled(true)));
      await sent.edit({ components: rows });
    } catch (err) {
      logger.warn('Meme:DisableButtons', err, null);
    }
  });
}

/* ---------------- Prefix ---------------- */
/**
 * Prefix komut handler
 * @param {import('discord.js').Client} client - Discord client
 * @param {import('discord.js').Message} message - Mesaj objesi
 * @param {string[]} args - Komut argümanları
 * @returns {Promise<void>}
 */
async function executeMessage(client, message, args) {
  // Rate limiting
  const rateLimitKey = `meme:${message.guild?.id || 'dm'}:${message.author.id}`;
  const rateCheck = rateLimiter.check(rateLimitKey, 10, 60000);
  if (!rateCheck.allowed) {
    const remaining = Math.ceil((rateCheck.resetAt - Date.now()) / 1000);
    return message.reply(`⏱️ Çok hızlı! Lütfen ${remaining} saniye bekleyin.`);
  }

  // Cooldown (ek koruma)
  const last = cooldown.get(message.author.id) || 0;
  const now = Date.now();
  if (now - last < COOLDOWN_MS) {
    const left = Math.ceil((COOLDOWN_MS - (now - last)) / 1000);
    return message.reply(`⏱️ Yavaş 🙂 ${left} sn sonra tekrar dene.`);
  }
  cooldown.set(message.author.id, now);

  const requested = sanitizeSub(args?.[0] || '');
  if (requested && !ALLOWED_TR_SET.has(requested)) {
    return message.reply(
      `❌ Sadece **Türkçe** havuzdan seçim yapılıyor.\n\n**İzinli örnekler:** ${[...ALLOWED_TR_SET].slice(0,6).map(s=>'`r/'+s+'`').join(', ')}`
    );
  }

  try {
    await sendMemeMessage({
      author: message.author,
      channel: message.channel,
      desiredSub: requested || null
    });
    logger.info(`[MEME] ${message.author.tag} (${message.author.id}) - Meme gösterildi: ${requested || 'random'}`, client);
  } catch (err) {
    logger.error('Meme:Execute', err, client);
    await message.reply('❌ Meme alınırken sorun oldu. Başka bir subreddit dene ya da biraz sonra tekrar dene.');
  }
}

/* ---------------- Slash ---------------- */
const data = new SlashCommandBuilder()
  .setName('meme')
  .setDescription('Türkçe meme göster (NSFW/video filtreli, butonla yenile)')
  .addStringOption(o =>
    o.setName('subreddit')
      .setDescription('İsteğe bağlı: r/subreddit (sadece TR havuzundan)')
      .setRequired(false)
  );

/**
 * Slash komut handler
 * @param {import('discord.js').ChatInputCommandInteraction} interaction - Interaction objesi
 * @returns {Promise<void>}
 */
async function executeInteraction(interaction) {
  // Rate limiting
  const rateLimitKey = `meme:${interaction.guild?.id || 'dm'}:${interaction.user.id}`;
  const rateCheck = rateLimiter.check(rateLimitKey, 10, 60000);
  if (!rateCheck.allowed) {
    const remaining = Math.ceil((rateCheck.resetAt - Date.now()) / 1000);
    return interaction.reply({
      content: `⏱️ Çok hızlı! Lütfen ${remaining} saniye bekleyin.`,
      ephemeral: true
    });
  }

  const requested = sanitizeSub(interaction.options.getString('subreddit') || '');
  if (requested && !ALLOWED_TR_SET.has(requested)) {
    return interaction.reply({
      content: `❌ Sadece **Türkçe** havuzdan seçim yapılıyor.\n\n**İzinli örnekler:** ${[...ALLOWED_TR_SET].slice(0,6).map(s=>'`r/'+s+'`').join(', ')}`,
      ephemeral: true
    });
  }

  try {
    await interaction.deferReply();
    await sendMemeMessage({
      author: interaction.user,
      channel: interaction.channel,
      desiredSub: requested || null
    });
    // sendMemeMessage kendi mesajını gönderir; deferred'i düzenlememek için boş dön
    await interaction.deleteReply().catch(() => {});
    logger.info(`[MEME] ${interaction.user.tag} (${interaction.user.id}) - Slash meme gösterildi: ${requested || 'random'}`, interaction.client);
  } catch (err) {
    logger.error('Meme:SlashExecute', err, interaction.client);
    try {
      await interaction.editReply({ content: '❌ Meme alınırken sorun oldu. Lütfen tekrar deneyin.' });
    } catch {}
  }
}

module.exports = {
  name: 'meme',
  description: 'Türkçe meme göster (NSFW/video filtreli, butonla yenile)',
  category: 'fun',
  aliases: ['mem', 'mim'],
  cooldown: 3,
  async execute(client, message, args) { 
    return executeMessage(client, message, args); 
  },
  data,
  async slashExecute(interaction) { 
    return executeInteraction(interaction); 
  }
};
