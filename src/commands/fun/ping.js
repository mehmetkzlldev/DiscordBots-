// src/commands/fun/ping.js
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

// Profesyonel & mat renk
const ACCENT = 0x5865F2; // Discord blurple (yumuşak mavi)
const ID_REFRESH = 'ping_refresh';
const ID_TOGGLE  = 'ping_toggle';
const ID_STATS = 'ping_stats';
const COOLDOWN_MS = 2000;
const INTERACT_MS = 45_000;

const cooldown = new Map();

// İstatistik takibi
const pingStats = new Map(); // userId -> { count: 0, avgRtt: 0, minRtt: Infinity, maxRtt: 0 }

/* ---------------- Helpers ---------------- */
/**
 * Milisaniyeyi formatla
 * @param {number} ms - Milisaniye
 * @returns {string}
 */
function fmtMs(ms) { 
  return `${Math.max(0, ms | 0)} ms`; 
}

/**
 * Uptime'ı formatla
 * @param {number} ms - Milisaniye
 * @returns {string}
 */
function fmtUptime(ms) {
  const s = Math.floor(ms / 1000);
  const d  = Math.floor(s / 86400);
  const h  = Math.floor((s % 86400) / 3600);
  const m  = Math.floor((s % 3600) / 60);
  const ss = s % 60;
  const parts = [];
  if (d) parts.push(`${d} g`);
  if (h) parts.push(`${h} sa`);
  if (m) parts.push(`${m} dk`);
  parts.push(`${ss} sn`);
  return parts.join(' ');
}

/**
 * Byte'ı formatla
 * @param {number} n - Byte sayısı
 * @returns {string}
 */
function fmtBytes(n) {
  const u = ['B','KB','MB','GB','TB'];
  let i = 0; let x = n;
  while (x >= 1024 && i < u.length - 1) { x /= 1024; i++; }
  return `${x.toFixed(1)} ${u[i]}`;
}

/**
 * Shard bilgisi al
 * @param {import('discord.js').Client} client - Discord client
 * @returns {{cur: number, total: number}}
 */
function shardInfo(client) {
  const cur = client?.shard?.ids?.[0] ?? 0;
  const total = client?.shard?.count ?? client?.ws?.shards?.size ?? 1;
  return { cur, total };
}

/**
 * Event loop lag ölç
 * @param {number} sampleMs - Örnekleme süresi
 * @returns {Promise<number>}
 */
async function measureEventLoopLag(sampleMs = 150) {
  // Basit ELL ölçümü: setTimeout drift ortalaması
  const start = performance.now();
  let sum = 0, cnt = 0;
  while (performance.now() - start < sampleMs) {
    const t = performance.now();
    await new Promise(r => setTimeout(r, 10));
    const drift = performance.now() - t - 10;
    sum += Math.max(0, drift);
    cnt++;
  }
  return cnt ? (sum / cnt) : 0;
}

/**
 * CPU kullanımını ölç
 * @param {number} ms - Ölçüm süresi
 * @returns {Promise<number>}
 */
async function measureCpu(ms = 200) {
  const p0 = process.cpuUsage();
  await new Promise(r => setTimeout(r, ms));
  const p1 = process.cpuUsage(p0);
  // user+system mikrosaniye -> yüzdelik (tek proses CPU)
  const micro = p1.user + p1.system;
  const percent = (micro / 1000) / ms; // ms/ms
  return Math.min(100, Math.max(0, percent * 100));
}

/**
 * Database ping'i dene
 * @returns {Promise<{ok: boolean, ms: number|null}>}
 */
async function tryDbPing() {
  // Mongoose opsiyonel
  try {
    const mongoose = require('mongoose');
    if (mongoose?.connection?.readyState === 1 && mongoose.connection.db) {
      const t0 = Date.now();
      // Bazı sürümlerde .admin().ping() yerine command({ ping: 1 }) çalışır
      const admin = mongoose.connection.db.admin();
      const pingPromise = (typeof admin?.ping === 'function')
        ? admin.ping()
        : (typeof mongoose.connection.db?.command === 'function')
          ? mongoose.connection.db.command({ ping: 1 })
          : Promise.reject(new Error('no_ping_method'));
      
      await Promise.race([
        pingPromise,
        new Promise((_, rej) => setTimeout(() => rej(new Error('db_timeout')), 2000))
      ]);
      return { ok: true, ms: Date.now() - t0 };
    }
  } catch (err) {
    logger.warn('Ping:tryDbPing', err, null);
  }
  return { ok: false, ms: null };
}

/* ---------------- Embeds ---------------- */
/**
 * Embed oluştur - geliştirilmiş
 * @param {Object} options - Embed seçenekleri
 * @returns {EmbedBuilder}
 */
function buildEmbed({ compact, wsPing, rtt, startedAt, mem, rss, cpuPct, ellMs, shard, node, platform, dbPingMs, requesterTag, client, showStats = false }) {
  const eb = new EmbedBuilder()
    .setColor(ACCENT)
    .setTitle('🏓 Pong!')
    .setDescription(compact ? 'Canlı gecikme' : 'Canlı gecikme ve sistem durumu')
    .addFields(
      { name: 'WebSocket', value: fmtMs(wsPing), inline: true },
      { name: 'Round-Trip', value: fmtMs(rtt), inline: true },
      { name: 'Uptime', value: fmtUptime(Date.now() - startedAt), inline: true },
    )
    .setFooter({ text: requesterTag })
    .setTimestamp();

    if (!compact) {
      // Bot istatistikleri
      const guildCount = client.guilds.cache.size;
      const userCount = client.guilds.cache.reduce((acc, g) => acc + g.memberCount, 0);
      const channelCount = client.channels.cache.size;
      const commandCount = client.commands?.size || 0;
      
      eb.addFields(
        { name: 'Bellek (heap)', value: `${fmtBytes(mem.heapUsed)} / ${fmtBytes(mem.heapTotal)}`, inline: true },
        { name: 'Bellek (RSS)', value: fmtBytes(rss), inline: true },
        { name: 'CPU', value: `${cpuPct.toFixed(1)}%`, inline: true },
        { name: 'Event-Loop Lag', value: fmtMs(ellMs), inline: true },
        { name: 'Shard', value: `${shard.cur + 1}/${shard.total}`, inline: true },
        { name: 'Çevre', value: `${node} • ${platform}`, inline: true },
      );
      
      // Bot istatistikleri (guild, user, channel, command sayıları)
      eb.addFields(
        { name: 'Sunucular', value: `${guildCount}`, inline: true },
        { name: 'Kullanıcılar', value: `${userCount.toLocaleString('tr-TR')}`, inline: true },
        { name: 'Kanallar', value: `${channelCount}`, inline: true },
        { name: 'Komutlar', value: `${commandCount}`, inline: true },
      );
      
      if (dbPingMs != null) {
        eb.addFields({ name: 'DB Ping', value: fmtMs(dbPingMs), inline: true });
      }
    }

    // İstatistik ekle (eğer yeterli veri varsa)
    if (showStats) {
      const stats = pingStats.get(requesterTag.split('#')[0]) || { count: 0, avgRtt: 0, minRtt: Infinity, maxRtt: 0 };
      if (stats.count > 0) {
        eb.addFields({
          name: '📊 Ping İstatistikleri',
          value: `**Toplam:** ${stats.count} ping\n**Ortalama:** ${fmtMs(stats.avgRtt)}\n**En Düşük:** ${fmtMs(stats.minRtt === Infinity ? 0 : stats.minRtt)}\n**En Yüksek:** ${fmtMs(stats.maxRtt)}`,
          inline: false
        });
      }
    }

  return eb;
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
    .setTitle('📊 Ping İstatistikleri')
    .setDescription(`${userTag} için ping istatistikleri`)
    .setTimestamp();

  embed.addFields({
    name: '📈 Genel',
    value: `**Toplam Ping:** ${stats.count || 0}\n**Ortalama RTT:** ${fmtMs(stats.avgRtt || 0)}\n**En Düşük RTT:** ${fmtMs(stats.minRtt === Infinity ? 0 : stats.minRtt)}\n**En Yüksek RTT:** ${fmtMs(stats.maxRtt || 0)}`,
    inline: false
  });

  return embed;
}

/**
 * Butonlar oluştur
 * @param {Object} options - Buton seçenekleri
 * @returns {ActionRowBuilder}
 */
function buttons({ compact, userId }) {
  return new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId(ID_REFRESH)
      .setLabel('🔄 Yenile')
      .setStyle(ButtonStyle.Primary),
    new ButtonBuilder()
      .setCustomId(ID_TOGGLE)
      .setLabel(compact ? '📊 Detaylar' : '📉 Kısalt')
      .setStyle(ButtonStyle.Secondary),
    new ButtonBuilder()
      .setCustomId(`${ID_STATS}:${userId}`)
      .setLabel('📈 İstatistikler')
      .setStyle(ButtonStyle.Secondary)
  );
}

/* ---------------- Measure & Edit ---------------- */
/**
 * Ölçüm yap ve mesajı düzenle
 * @param {Object} options - Ölçüm seçenekleri
 * @returns {Promise<void>}
 */
async function measureAndEdit({ client, msg, startTs, compact, requesterTag, requesterId, showStats = false }) {
  const wsPing = client.ws.ping ?? 0;
  const rtt = Date.now() - startTs;
  const mem = process.memoryUsage();
  const rss = mem.rss;
  const shard = shardInfo(client);
  const node = process.version;
  const platform = `${process.platform} ${process.arch}`;

  // İstatistik güncelle
  if (requesterId) {
    const stats = pingStats.get(requesterId) || { count: 0, avgRtt: 0, minRtt: Infinity, maxRtt: 0 };
    stats.count++;
    stats.minRtt = Math.min(stats.minRtt, rtt);
    stats.maxRtt = Math.max(stats.maxRtt, rtt);
    stats.avgRtt = ((stats.avgRtt * (stats.count - 1)) + rtt) / stats.count;
    pingStats.set(requesterId, stats);
  }

  // Paralel ölçümler
  const [ellMs, cpuPct, dbRes] = await Promise.all([
    measureEventLoopLag(150),
    measureCpu(200),
    tryDbPing(),
  ]);

  const embed = buildEmbed({
    compact,
    wsPing,
    rtt,
    startedAt: client.readyTimestamp || Date.now(),
    mem,
    rss,
    cpuPct,
    ellMs,
    shard,
    node,
    platform,
    dbPingMs: dbRes.ok ? dbRes.ms : null,
    requesterTag,
    client,
    showStats
  });

  const payload = { 
    content: null, 
    embeds: [embed], 
    components: [buttons({ compact, userId: requesterId })] 
  };

  if ('editReply' in msg && typeof msg.editReply === 'function') {
    return msg.editReply(payload);
  }
  return msg.edit(payload);
}

/* ---------------- Controller ---------------- */
/**
 * Ping komutunu çalıştır
 * @param {Object} options - Komut seçenekleri
 * @returns {Promise<void>}
 */
async function runPing({ client, interactionOrMessage, compactDefault, useEphemeral }) {
  let compact = !!compactDefault;
  const startTs = Date.now();
  const requesterId = interactionOrMessage.user?.id || interactionOrMessage.author?.id;
  const requesterTag = interactionOrMessage.user?.tag || interactionOrMessage.author?.tag || 'unknown';
  let showStats = false;

  // Ön mesaj
  let sent;
  if ('deferReply' in interactionOrMessage) {
    await interactionOrMessage.deferReply({ ephemeral: !!useEphemeral }).catch(() => {});
    sent = interactionOrMessage;
  } else {
    sent = await interactionOrMessage.reply({ content: '⏱️ Ölçülüyor…' });
  }

  // İlk ölçüm
  await measureAndEdit({ client, msg: sent, startTs, compact, requesterTag, requesterId, showStats });

  // Collector
  const msgObj = 'fetchReply' in interactionOrMessage
    ? await interactionOrMessage.fetchReply()
    : sent;

  const collector = msgObj.createMessageComponentCollector({
    componentType: ComponentType.Button,
    time: INTERACT_MS
  });

  collector.on('collect', async (i) => {
    if (i.customId.startsWith(ID_STATS)) {
      if (i.user.id !== requesterId) {
        return i.reply({ content: '❌ Bu buton sana ait değil.', ephemeral: true });
      }
      try {
        const stats = pingStats.get(requesterId) || { count: 0, avgRtt: 0, minRtt: Infinity, maxRtt: 0 };
        const statsEmbed = buildStatsEmbed(stats, requesterTag);
        await i.reply({ embeds: [statsEmbed], ephemeral: true });
      } catch (err) {
        logger.error('Ping:Stats', err, i.client);
        await i.reply({ content: '❌ İstatistikler gösterilirken hata oluştu.', ephemeral: true }).catch(() => {});
      }
      return;
    }

    if (![ID_REFRESH, ID_TOGGLE].includes(i.customId)) return;
    if (i.user.id !== requesterId) {
      return i.reply({ content: '❌ Bu buton sana ait değil 🙂', ephemeral: true });
    }
    await i.deferUpdate().catch(() => {});
    if (i.customId === ID_TOGGLE) {
      compact = !compact;
    }
    await measureAndEdit({ client, msg: msgObj, startTs: Date.now(), compact, requesterTag, requesterId, showStats });
  });

  collector.on('end', async () => {
    try {
      const rows = msgObj.components.map(r => ActionRowBuilder.from(r));
      rows.forEach(row => row.components.forEach(c => c.setDisabled(true)));
      await msgObj.edit({ components: rows });
    } catch (err) {
      logger.warn('Ping:DisableButtons', err, null);
    }
  });
}

/* ---------------- Prefix Wrapper ---------------- */
/**
 * Prefix komut handler
 * @param {import('discord.js').Client} client - Discord client
 * @param {import('discord.js').Message|import('discord.js').ChatInputCommandInteraction} interactionOrMessage - Mesaj veya interaction
 * @param {string[]} args - Komut argümanları
 * @returns {Promise<void>}
 */
async function execute(client, interactionOrMessage, args = []) {
  // Rate limiting
  const requesterId = interactionOrMessage.user?.id || interactionOrMessage.author?.id;
  const rateLimitKey = `ping:${interactionOrMessage.guild?.id || 'dm'}:${requesterId}`;
  const rateCheck = rateLimiter.check(rateLimitKey, 15, 60000);
  if (!rateCheck.allowed) {
    const remaining = Math.ceil((rateCheck.resetAt - Date.now()) / 1000);
    const replyFn = interactionOrMessage.reply || interactionOrMessage.editReply;
    return replyFn(`⏱️ Çok hızlı! Lütfen ${remaining} saniye bekleyin.`);
  }

  // cooldown sadece prefix için
  if (!('deferReply' in interactionOrMessage)) {
    const uid = interactionOrMessage.author.id;
    const last = cooldown.get(uid) || 0;
    const now = Date.now();
    if (now - last < COOLDOWN_MS) {
      const left = Math.ceil((COOLDOWN_MS - (now - last)) / 1000);
      return interactionOrMessage.reply(`⏱️ Yavaş 🙂 ${left} sn sonra tekrar dene.`);
    }
    cooldown.set(uid, now);
  }

  const isInteraction = 'deferReply' in interactionOrMessage;
  // prefix'te ephemeral yok; slash'ta kullanıcı seçebilir
  const compactDefault = true; // ilk görünüm daha sade
  const useEphemeral = isInteraction ? (interactionOrMessage.options?.getBoolean?.('gizli') ?? true) : false;

  try {
    await runPing({ client, interactionOrMessage, compactDefault, useEphemeral });
    logger.info(`[PING] ${requesterId} - Ping komutu çalıştırıldı`, client);
  } catch (err) {
    logger.error('Ping:Execute', err, client);
    const replyFn = interactionOrMessage.reply || interactionOrMessage.editReply;
    await replyFn('❌ Ping ölçümü sırasında bir hata oluştu.').catch(() => {});
  }
}

/* ---------------- Slash ---------------- */
const data = new SlashCommandBuilder()
  .setName('ping')
  .setDescription('Bot gecikmesi ve sistem durumu')
  .addBooleanOption(o =>
    o.setName('gizli')
     .setDescription('Yanıtı sadece sen gör (ephemeral)')
     .setRequired(false)
  );

/**
 * Slash komut handler
 * @param {import('discord.js').ChatInputCommandInteraction} interaction - Interaction objesi
 * @returns {Promise<void>}
 */
async function slashExecute(interaction) {
  return execute(interaction.client, interaction);
}

module.exports = {
  name: 'ping',
  description: 'Gecikme testi (RTT, WS ping, uptime, bellek, CPU, event-loop, shard) + Detaylar/Yenile',
  category: 'fun',
  aliases: ['pong', 'latency'],
  cooldown: 2,
  execute,
  data,
  slashExecute,
};
