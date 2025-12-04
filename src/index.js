// src/index.js
require('dotenv').config();

const os = require('node:os');
const http = require('node:http');
const { performance } = require('node:perf_hooks');
const { Client, GatewayIntentBits, Partials, ActivityType } = require('discord.js');

const { connectMongo, closeMongo, mongoose } = require('./db/mongo');
const { loadCommands } = require('./handlers/commandHandler');
const { loadEvents } = require('./handlers/eventHandler');
const CONFIG = require('./config/constants');
const logger = require('./utils/logger');
const StatsSystem = require('./services/stats');
const BackupSystem = require('./services/backup');

/* ---------------- Süreç Başlatma ---------------- */
process.title = `kizilotesi-bot:${process.env.NODE_ENV || 'geliştirme'}`;

/* ---------------- Temel Gereksinimler ---------------- */
if (!process.env.TOKEN) {
  console.error('[❌] Discord TOKEN\'i bulunamadı!');
  console.error('[ℹ️] Lütfen .env dosyasına TOKEN değerini ekleyin.');
  process.exit(1);
}

/* ---------------- Yapılandırma Kontrolü ---------------- */
{
  const { ok, errors, warnings } = CONFIG.validateConfig();
  if (!ok) {
    console.error('[❌] Yapılandırma hataları:');
    errors.forEach(err => console.error(`  • ${err}`));
    process.exit(1);
  }
  if (warnings.length) {
    console.warn('[⚠️] Yapılandırma uyarıları:');
    warnings.forEach(warn => console.warn(`  • ${warn}`));
  }
}

/* ---------------- Discord İzinleri Kontrolü ---------------- */
const REQUIRED_INTENTS = [
  GatewayIntentBits.Guilds,
  GatewayIntentBits.GuildMembers,
  GatewayIntentBits.GuildVoiceStates,
];
const missing = REQUIRED_INTENTS.filter(i => !CONFIG.DISCORD_INTENTS.includes(i));
if (missing.length) {
  const names = missing.map(x => Object.keys(GatewayIntentBits).find(k => GatewayIntentBits[k] === x)).join(', ');
  logger.warn('Config:Permissions', `Bazı gerekli Discord izinleri eksik: ${names}`, null);
  logger.warn('Config:Permissions', 'Bu izinler olmadan ses ve koruma sistemleri düzgün çalışmayabilir.', null);
}

/* ---------------- Voice preflight (şifreleme kütüphaneleri) ---------------- */
function probeVoiceSupport() {
  let voiceLib = null;
  try { voiceLib = require('@discordjs/voice'); } catch {}
  if (!voiceLib) {
    return { ok: false, reason: '@discordjs/voice yok', report: null };
  }
  let sodiumOk = false, naclOk = false;
  try { require.resolve('libsodium-wrappers'); sodiumOk = true; } catch {}
  try { require.resolve('tweetnacl'); naclOk = true; } catch {}

  let report = '';
  try {
    const { generateDependencyReport } = voiceLib;
    if (typeof generateDependencyReport === 'function') {
      report = '\n' + generateDependencyReport();
    }
  } catch {}

  const ok = (sodiumOk || naclOk);
  const reason = ok ? 'ok' : 'Şifreleme lib yok (libsodium-wrappers veya tweetnacl gerekli)';
  return { ok, reason, report };
}
const VOICE_PROBE = probeVoiceSupport();
globalThis.__VOICE_OK = VOICE_PROBE.ok;
if (!VOICE_PROBE.ok) {
  logger.warn('Voice:Probe', `devre dışı: ${VOICE_PROBE.reason}`, null);
  if (VOICE_PROBE.report) logger.warn('Voice:Probe', `dependency report: ${VOICE_PROBE.report}`, null);
  process.env.PERSISTENT_VOICE = '0';
}

/* ---------------- Client ---------------- */
const client = new Client({
  intents: CONFIG.DISCORD_INTENTS,
  partials: [ Partials.Channel ],
});

// Yeni servisleri başlat
client.stats = new StatsSystem(client);
client.backup = new BackupSystem(client);

// React to runtime config changes pushed from web panel (removed)
const serverGuard = require('./guard/serverGuard');

/* ---------------- Tek örnek / Durum ---------------- */
let booted = false;
let shuttingDown = false;
let lastWsUpTs = Date.now();
let healthServer = null;
let metricsServer = null;
let presenceTimer = null;
let metricsTimer = null;

/* ---------------- Presence helpers ---------------- */
function presenceText() {
  const guilds = client.guilds?.cache?.size ?? 0;
  const users = client.users?.cache?.size ?? 0;
  const upMs = client.readyTimestamp ? (Date.now() - client.readyTimestamp) : 0;
  const upMin = Math.max(1, Math.round(upMs / 60000));
  return [
    { name: `Selam yeşil gözlüm`, type: ActivityType.Watching },
    { name: `${guilds} sunucu | ${users} kullanıcı`, type: ActivityType.Watching },
    { name: `Uptime ${upMin} dk`, type: ActivityType.Playing },
  ];
}
function setPresenceOk() {
  try {
    const list = presenceText();
    client.user?.setPresence({ activities: [list[0]], status: 'online' }).catch(() => {});
  } catch {}
}
function setPresenceDegraded() {
  try {
    client.user?.setPresence({
      activities: [{ name: 'yeniden bağlanıyor…', type: ActivityType.Playing }],
      status: 'dnd',
    }).catch(() => {});
  } catch {}
}
function startPresenceRotation() {
  if (presenceTimer) clearInterval(presenceTimer);
  if (process.env.PRESENCE_ROTATE !== '1') return;
  let idx = 0;
  presenceTimer = setInterval(() => {
    try {
      const list = presenceText();
      const pick = list[idx % list.length];
      client.user?.setPresence({ activities: [pick], status: 'online' }).catch(()=>{});
      idx++;
    } catch {}
  }, Number(process.env.PRESENCE_INTERVAL_MS || 30000));
}

/* ---------------- Metrics helpers ---------------- */
function fmtBytes(n) {
  const u=['B','KB','MB','GB','TB']; let i=0, x=n;
  while (x>=1024 && i<u.length-1){ x/=1024; i++; }
  return `${x.toFixed(1)} ${u[i]}`;
}
async function measureEventLoopLag(sampleMs = 120) {
  const start = performance.now();
  let sum=0, cnt=0;
  while (performance.now() - start < sampleMs) {
    const t = performance.now();
    await new Promise(r => setTimeout(r, 10));
    const drift = performance.now() - t - 10;
    sum += Math.max(0, drift);
    cnt++;
  }
  return cnt ? (sum / cnt) : 0;
}
function wsStatusOk() {
  const s = client.ws?.status; // 5=Disconnected
  return typeof s === 'number' ? (s !== 5) : false;
}

/* ---------------- HTTP: /health & /metrics ---------------- */
function startHealthServer() {
  if (process.env.ENABLE_HEALTH !== '1') return;
  const port = Number(process.env.HEALTH_PORT || 0);
  if (!port) return;
  healthServer = http.createServer(async (_, res) => {
    const up = wsStatusOk();
    res.writeHead(up ? 200 : 503, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({
      durum: up,
      bot: client.user?.tag || null,
      sunucular: client.guilds?.cache?.size || 0,
      baglantiDurumu: client.ws?.status ?? null,
      sonGuncelleme: new Date().toISOString(),
      calismaZamani: Math.floor((Date.now() - client.readyTimestamp) / 1000),
      bellek: Math.round(process.memoryUsage().heapUsed / 1024 / 1024)
    }));
  }).listen(port, () => logger.info('Health', `http://127.0.0.1:${port} up`, null))
    .on('error', (err) => {
      if (err.code === 'EADDRINUSE') {
        logger.warn('Health', `Port ${port} zaten kullanımda, health server başlatılamadı`, null);
      } else {
        logger.error('Health', err, null);
      }
    });
}
function startMetricsServer() {
  if (process.env.ENABLE_METRICS !== '1') return;
  const port = Number(process.env.METRICS_PORT || 0);
  if (!port) return;

  metricsServer = http.createServer(async (req, res) => {
    if (req.url !== '/metrics') { res.writeHead(404); return res.end('not found'); }
    const mem = process.memoryUsage();
    const ell = await measureEventLoopLag(100);
    const shards = [...(client.ws?.shards?.values?.() ?? [])];
    const ping = shards.length ? (shards.reduce((a,s)=>a+(s.ping||0),0)/shards.length) : (client.ws?.ping ?? 0);

    const lines = [
      '# TYPE bot_ws_ping gauge',
      `bot_ws_ping ${Number.isFinite(ping)?ping:0}`,
      '# TYPE bot_event_loop_lag gauge',
      `bot_event_loop_lag ${ell.toFixed(2)}`,
      '# TYPE bot_mem_rss_bytes gauge',
      `bot_mem_rss_bytes ${mem.rss}`,
      '# TYPE bot_mem_heap_used_bytes gauge',
      `bot_mem_heap_used_bytes ${mem.heapUsed}`,
      '# TYPE bot_guilds gauge',
      `bot_guilds ${client.guilds?.cache?.size || 0}`,
      '# TYPE bot_voice_ok gauge',
      `bot_voice_ok ${globalThis.__VOICE_OK ? 1 : 0}`,
    ];
    res.writeHead(200, { 'Content-Type': 'text/plain; version=0.0.4' });
    res.end(lines.join('\n'));
  }).listen(port, () => logger.info('Metrics', `http://127.0.0.1:${port}/metrics up`, null))
    .on('error', (err) => {
      if (err.code === 'EADDRINUSE') {
        logger.warn('Metrics', `Port ${port} zaten kullanımda, metrics server başlatılamadı`, null);
      } else {
        logger.error('Metrics', err, null);
      }
    });
}

/* ---------------- Watchdog ---------------- */
function startGatewayWatchdog() {
  if (process.env.WATCHDOG !== '1') return;
  const maxDownMs = Number(process.env.WATCHDOG_MAX_DOWN_MS || 120000);
  setInterval(() => {
    if (wsStatusOk()) { lastWsUpTs = Date.now(); return; }
    const downFor = Date.now() - lastWsUpTs;
    if (downFor > maxDownMs) {
      logger.error('Watchdog', `WS ${downFor}ms kopuk — çıkılıyor (PM2 restart)`, client);
      process.exit(1);
    }
  }, 5000);
}

/* ---------------- Start sequence ---------------- */
async function start() {
  if (booted) return;
  booted = true;

    try {
    // Mongo bağlantısı opsiyonel hale getirildi: eğer MONGODB_URI/MONGO_URI tanımlıysa bağlanılacak,
    // aksi halde uyarı verilip bot DB olmadan çalışacak (bazı özellikler sınırlı olabilir).
    const mongoEnv = process.env.MONGODB_URI || process.env.MONGO_URI || '';
    if (mongoEnv) {
      logger.info('Mongo', 'MongoDB bağlantısı başlatılıyor...', client);
      const result = await connectMongo();
      if (!result.ok) {
        logger.warn('Mongo', `MongoDB bağlantısı başarısız: ${result.reason || 'bilinmeyen hata'}`, client);
        if (result.error) {
          logger.error('Mongo', `Hata detayı: ${result.error.message || String(result.error)}`, client);
        }
        logger.warn('Mongo', 'Bot DB olmadan devam ediyor. Bazı özellikler çalışmayabilir.', client);
      } else {
        logger.info('Mongo', `MongoDB bağlantısı başarılı! Veritabanı: ${result.dbName || 'kizilotesi'}`, client);
      }
    } else {
      logger.warn('Mongo', 'MONGODB_URI tanımlı değil — MongoDB bağlantısı atlandı. Bazı özellikler (web panel, veri tabanı bağımlı guardlar, stats) çalışmayabilir.', null);
    }

    await loadCommands();
    await loadEvents(client);

    client.once('ready', async () => {
      await logger.info('Bot', `✨ Bot başarıyla aktif edildi: ${client.user?.tag}`, client);
      setPresenceOk();
      startPresenceRotation();
      startHealthServer();
      startMetricsServer();
      startGatewayWatchdog();

      // Periyodik istatistik güncellemesi
      if (metricsTimer) clearInterval(metricsTimer);
      metricsTimer = setInterval(async () => {
        try {
          const mem = process.memoryUsage();
          const uptime = Math.floor((Date.now() - client.readyTimestamp) / 1000);
          const hours = Math.floor(uptime / 3600);
          const minutes = Math.floor((uptime % 3600) / 60);
          const shards = [...(client.ws?.shards?.values?.() ?? [])];
          const ping = shards.length ? (shards.reduce((a,s)=>a+(s.ping||0),0)/shards.length) : (client.ws?.ping ?? 0);
          
          // Geliştirilmiş durum raporu
          const { commands } = require('./handlers/commandHandler');
          const commandCount = commands?.size || 0;
          const guildCount = client.guilds.cache.size;
          const userCount = client.users.cache.size;
          const channelCount = client.channels.cache.size;
          const memRss = Math.round(mem.rss / 1024 / 1024);
          const memHeap = Math.round(mem.heapUsed / 1024 / 1024);
          const memHeapTotal = Math.round(mem.heapTotal / 1024 / 1024);
          const memExternal = Math.round(mem.external / 1024 / 1024);
          const uptimeStr = `${hours} saat ${minutes} dakika`;
          const pingStr = `${Math.round(ping)}ms`;
          
          // Sadece console'a yazdır (logger spam'ını önlemek için)
          // Önemli durumlar için logger kullanılabilir (ör: bellek kritik seviyede)
          if (memRss > 1000 || memHeap > 800) {
            logger.warn('Bot:Status', {
              bellek: `${memRss}MB (Heap: ${memHeap}/${memHeapTotal}MB)`,
              uyari: 'Yüksek bellek kullanımı tespit edildi'
            }, client);
          }
          
          // Console'a yazdır (geliştirilmiş format)
          console.log(
            `\n╔════════════════════════════════════════╗`,
            `\n║  🤖 BOT DURUM RAPORU                  ║`,
            `\n╠════════════════════════════════════════╣`,
            `\n║  📊 İstatistikler:                     ║`,
            `\n║     • Sunucular: ${guildCount.toString().padStart(6)}                    ║`,
            `\n║     • Kullanıcılar: ${userCount.toString().padStart(5)}                  ║`,
            `\n║     • Kanallar: ${channelCount.toString().padStart(6)}                    ║`,
            `\n║     • Komutlar: ${commandCount.toString().padStart(6)}                    ║`,
            `\n║                                        ║`,
            `\n║  💻 Sistem:                            ║`,
            `\n║     • Bellek: ${memRss.toString().padStart(4)}MB (Heap: ${memHeap}/${memHeapTotal}MB)        ║`,
            `\n║     • Çalışma: ${uptimeStr.padEnd(20)}║`,
            `\n║     • Ping: ${pingStr.padEnd(25)}║`,
            `\n║                                        ║`,
            `\n║  🔧 Servisler:                         ║`,
            `\n║     • Ses: ${(globalThis.__VOICE_OK ? '✅ Aktif' : '❌ Devre Dışı').padEnd(28)}║`,
            `\n║     • MongoDB: ${(mongoose?.connection?.readyState === 1 ? '✅ Bağlı' : '❌ Bağlı Değil').padEnd(24)}║`,
            `\n╚════════════════════════════════════════╝`
          );

          // İstatistikleri loglama (DISABLED - gereksiz log spam'ından kaçınmak için)
          // await logger.info('Metrics', {
          //   ping: `${Math.round(ping)}ms`,
          //   bellek: `${Math.round(mem.rss / 1024 / 1024)}MB`,
          //   heap: `${Math.round(mem.heapUsed / 1024 / 1024)}MB`,
          //   calisma_suresi: `${hours}s ${minutes}d`,
          //   sunucular: client.guilds?.cache?.size || 0,
          //   kullanicilar: client.users?.cache?.size || 0,
          //   ses_sistemi: globalThis.__VOICE_OK ? 'aktif' : 'devre_dışı'
          // }, client);
        } catch (err) {
          logger.error('Stats', err, client);
        }
      }, Number(process.env.METRICS_LOG_INTERVAL_MS || 300000)); // Varsayılan: 5 dakika

      // Bot nick (opsiyonel)
      try {
        for (const [, g] of client.guilds.cache) {
          if (g?.members?.me?.manageable && CONFIG.BOT_NICKNAME) {
            await g.members.me.setNickname(CONFIG.BOT_NICKNAME).catch(() => {});
          }
        }
      } catch {}

      if (!globalThis.__VOICE_OK) {
        logger.warn('Voice:Setup', 'Ses sistemi için gerekli kütüphaneler eksik!', null);
        if (VOICE_PROBE.report) logger.warn('Voice:Setup', VOICE_PROBE.report, null);
        logger.warn('Voice:Setup', 'Çözüm: npm i libsodium-wrappers tweetnacl @discordjs/opus prism-media', null);
      } else {
        logger.info('Voice:Setup', 'Ses sistemi hazır.', null);
      }
    });

    client.on('debug', (m) => {
      if (String(m).includes('ready event has been renamed')) {
        logger.warn('Discord:Deprecation', 'discord.js v15: ready -> clientReady', null);
      }
    });

    await logger.info('Boot', `Bot başlatılıyor… [${os.hostname()} | pid:${process.pid}]`, client);

    // Giriş ve yeniden deneme mekanizması
    let attempt = 0;
    for (;;) {
      try {
        logger.info('Bot', 'Discord\'a bağlanılıyor...', null);
        await client.login(process.env.TOKEN);
        logger.info('Bot', 'Discord bağlantısı başarılı!', null);
        break;
      } catch (e) {
        const msg = e?.message || String(e);
        await logger.error('Giriş Başarısız', msg, client);
        if (/invalid token/i.test(msg)) {
          console.error('[HATA] Geçersiz TOKEN. Discord\'a bağlanılamadı.');
          process.exit(1);
        }
        attempt++;
        const wait = Math.min(30000, 1000 * Math.pow(2, attempt));
        logger.warn('Bot:Connection', `Bağlantı başarısız. ${wait/1000} saniye sonra tekrar denenecek.`, null);
        await new Promise(r => setTimeout(r, wait));
      }
    }

  } catch (err) {
    await logger.error('StartupFailure', err, client);
    setTimeout(() => process.exit(1), 250);
  }
}

start();

    /* ---------------- Genel Hata Yakalama ---------------- */
// Çoklu çözümleme spam önleyici:
//  - Varsayılan olarak KAPALI. Etkinleştirmek için .env'ye MULTIRESOLVES_LOG=on ekleyin.
const MULTI_LOG = String(process.env.MULTIRESOLVES_LOG || 'off').toLowerCase() === 'on';
if (MULTI_LOG) {
  const seen = new Map(); // anahtar -> zaman damgası
  const PENCERE_MS = 10_000; // 10 saniye
  process.on('multipleResolves', (tip, _promise, sebep) => {
    try {
      const anahtar = tip + '|' + (sebep && sebep.message ? sebep.message : String(sebep));
      const sonGorulme = seen.get(anahtar) || 0;
      // Son 10 saniye içinde aynı hata geldiyse yoksay
      if (Date.now() - sonGorulme < PENCERE_MS) return;
      seen.set(anahtar, Date.now());
      logger.warn('Process:MultipleResolves', `${tip}: ${sebep?.message || sebep}`, null);
    } catch (err) {
      // Hata işleme sırasındaki hataları sessizce yoksay
      logger.error('Process:ErrorHandler', err, null);
    }
  });
} // Kapalıysa hiçbir şey yapma

process.on('unhandledRejection', async (err) => {
  logger.error('Process:UnhandledRejection', err, null);
  await logger.error('YakalanamayanHata', err, client).catch(() => {});
});

process.on('uncaughtException', async (err) => {
  logger.error('Process:UncaughtException', err, null);
  await logger.error('KritikHata', err, client);
  
  if (!shuttingDown) {
    shuttingDown = true;
    logger.warn('Process:Shutdown', 'Bot güvenli bir şekilde kapatılıyor...', null);
    setTimeout(() => process.exit(1), 250);
  }
});

/* ---------------- Zarif kapanış (PM2) ---------------- */
async function gracefulExit(signal) {
  if (shuttingDown) return;
  shuttingDown = true;
  try {
    await logger.warn('Shutdown', `Sinyal alındı: ${signal} — kapatılıyor…`, client);
    if (metricsTimer) clearInterval(metricsTimer);
    if (presenceTimer) clearInterval(presenceTimer);
    if (healthServer) try { healthServer.close(); } catch {}
    if (metricsServer) try { metricsServer.close(); } catch {}
    await closeMongo?.().catch(() => {});
    await client.destroy();
  } catch {}
  finally {
    setTimeout(() => process.exit(0), 200);
  }
}
process.on('SIGINT',  () => gracefulExit('SIGINT'));
process.on('SIGTERM', () => gracefulExit('SIGTERM'));
process.on('SIGUSR2', () => gracefulExit('SIGUSR2')); // pm2 reload

/* ---------------- Yardımcı ---------------- */
function logInfo(msg) {
  return (logger?.info || console.log)(msg);
}
