// src/config/constants.js
const { GatewayIntentBits } = require('discord.js');

/* ---------- helpers ---------- */
const toBool = (v, d = false) =>
  v == null ? d : /^(1|true|yes|y|on)$/i.test(String(v).trim());

const toInt = (v, d = 0) => {
  const n = parseInt(v, 10);
  return Number.isFinite(n) ? n : d;
};

const parseCsv = (v) =>
  String(v || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);

const SNOWFLAKE_RE = /^\d{17,20}$/; // pratik aralık
const isSnowflake = (id) => typeof id === 'string' && SNOWFLAKE_RE.test(id);

const unique = (a) => Array.from(new Set(a));

const deepFreeze = (o) => {
  if (o && typeof o === 'object' && !Object.isFrozen(o)) {
    Object.freeze(o);
    for (const k of Object.keys(o)) deepFreeze(o[k]);
  }
  return o;
};

/* ---------- ENV ---------- */
const PREFIX = process.env.PREFIX || '.';
const BOT_OWNER_ID = process.env.BOT_OWNER_ID || null; // tek tanım
const BOT_NICKNAME = process.env.BOT_NICKNAME || null; // config’te kullandığın için eklendi

/** INTENTS
 *  Varsayılan taban intent’lere ek olarak INTENTS_EXTRA ile isim bazlı ekleyebilirsin:
 *  INTENTS_EXTRA=GuildModeration,GuildPresences
 */
const INTENTS_EXTRA = parseCsv(process.env.INTENTS_EXTRA);

/** Voice Guard ayarları */
const VOICE_GUARD_ENABLED = toBool(process.env.VOICE_GUARD_ENABLED, true);
const VOICE_GUARD_RETALIATE_MODE = String(
  process.env.VOICE_GUARD_RETALIATE_MODE || 'both'
).toLowerCase();
const VOICE_GUARD_AUTO_UNMUTE_SECONDS = Math.max(
  0,
  toInt(process.env.VOICE_GUARD_AUTO_UNMUTE_SECONDS, 120)
);

/** Korumalı ID’ler */
const PROTECTED_IDS_ENV = unique(parseCsv(process.env.PROTECTED_IDS));

/** Korumalı otomatik katılınacak kanal (voice) */
const PROTECTED_VOICE_CHANNEL =
  process.env.PROTECTED_VOICE_CHANNEL || '1432123766455930880';

/* ---------- Defaults ---------- */
// SADECE KANALLAR (Snowflake)
const DEFAULT_LOG_CHANNELS = {
  GUARD_LOG: '1434319190331883670',
  VOICE_LOG: '1434319267435642952',
  CHAT_LOG: '1434319292291092561',
  REKLAM_LOG: '1434319308435226644',
  CEZALI_LOG: '1434319327502274602',
  TIMEOUT_LOG: '1434319356271263925',
  BOT_LOG: '1434319409152786442',
  ERROR_LOG: '1434319425955299409',
  YASAKLI_TAG_LOG: '1434319556905668668',
  WELCOME_CHANNEL: '1434319581458989146', // Welcome kartı için
};

// TÜM ROLLER (HUMMER dahil) (Snowflake)
const DEFAULT_ROLES = {
  UNDERWORLD_ROLE: '1434589415564644504',
  MUTED_ROLE: '1434589532379938937',
  SUSPICIOUS_ROLE: '1434589590492024902',
  JAILED_ROLE: '1434589655222976594',
  UNREGISTERED_ROLE: '1433073430391160852', // Kayıtsız cezası

  // HUMMER rollerin yeri:
  MUTE_HUMMER_ROLE: '1434319842932031605',
  REGISTER_HUMMER_ROLE: '1434319873177161738',
  BAN_HUMMER_ROLE: '1434319929502601317',
};

// Hangi eylem için hangi ceza uygulanacağı (role|ban|timeout|none)
const DEFAULT_PUNISHMENTS = {
  BAN: process.env.PUNISH_BAN || 'role',
  KICK: process.env.PUNISH_KICK || 'role',
  CHANNEL_DELETE: process.env.PUNISH_CHANNEL_DELETE || 'role',
  ROLE_DELETE: process.env.PUNISH_ROLE_DELETE || 'role',
  WEBHOOK: process.env.PUNISH_WEBHOOK || 'role',
  GUILD_UPDATE: process.env.PUNISH_GUILD_UPDATE || 'role',
  // Additional actions
  CHANNEL_CREATE: process.env.PUNISH_CHANNEL_CREATE || 'role',
  CHANNEL_UPDATE: process.env.PUNISH_CHANNEL_UPDATE || 'role',
  ROLE_CREATE: process.env.PUNISH_ROLE_CREATE || 'role',
  ROLE_UPDATE: process.env.PUNISH_ROLE_UPDATE || 'role',
};

// Komut spam ayarları (maksimum komut/interaksiyon sayısı ve zaman penceresi)
const COMMAND_SPAM_LIMIT = toInt(process.env.COMMAND_SPAM_LIMIT, 10); // 10 komut
const COMMAND_SPAM_WINDOW_MS = toInt(process.env.COMMAND_SPAM_WINDOW_MS, 10000); // 10 saniyede
const COMMAND_SPAM_COOLDOWN_MS = toInt(
  process.env.COMMAND_SPAM_COOLDOWN_MS,
  60000
); // 1 dakika cooldown
const COMMAND_SPAM_PUNISH = process.env.COMMAND_SPAM_PUNISH || 'none'; // role|ban|timeout|none

// Kayıtsız role uygulandıktan sonra kaç saniye sonra eski rolleri geri alalım (0 = disabled)
const UNREGISTERED_TIMEOUT_SECONDS = toInt(
  process.env.UNREGISTERED_TIMEOUT_SECONDS,
  0
);

/* ---------- Merge + ENV override ---------- */
const LOG_CHANNELS = Object.fromEntries(
  Object.entries(DEFAULT_LOG_CHANNELS).map(([k, def]) => [
    k,
    process.env[`LOG_${k}`] || def,
  ])
);

const ROLES = Object.fromEntries(
  Object.entries(DEFAULT_ROLES).map(([k, def]) => [
    k,
    process.env[`ROLE_${k}`] || def,
  ])
);

// Bazı modüller doğrudan UNDERWORLD_ROLE_ID bekliyor:
const UNDERWORLD_ROLE_ID =
  process.env.UNDERWORLD_ROLE_ID || ROLES.UNDERWORLD_ROLE || null;

const PROTECTED_IDS_DEFAULT = ['1322599455421104201'];
const PROTECTED_IDS = unique([...PROTECTED_IDS_DEFAULT, ...PROTECTED_IDS_ENV]);

/* ---------- Intents ---------- */
const BASE_INTENTS = [
  GatewayIntentBits.Guilds,
  GatewayIntentBits.GuildMessages,
  GatewayIntentBits.GuildMembers,
  GatewayIntentBits.GuildMessageReactions,
  GatewayIntentBits.MessageContent,
  GatewayIntentBits.GuildVoiceStates,
];

const EXTRA_INTENTS_MAP = {
  GuildModeration: GatewayIntentBits.GuildModeration,
  GuildPresences: GatewayIntentBits.GuildPresences,
  // istersen burada genişletebilirsin
};

const DISCORD_INTENTS = unique([
  ...BASE_INTENTS,
  ...INTENTS_EXTRA.map((n) => EXTRA_INTENTS_MAP[n]).filter(Boolean),
]);

/* ---------- Voice Guard ---------- */
const VOICE_GUARD = {
  ENABLED: VOICE_GUARD_ENABLED,
  RETALIATE_MODE: ['mute', 'disconnect', 'both'].includes(
    VOICE_GUARD_RETALIATE_MODE
  )
    ? VOICE_GUARD_RETALIATE_MODE
    : 'both',
  AUTO_UNMUTE_SECONDS: VOICE_GUARD_AUTO_UNMUTE_SECONDS,
};

/* ---------- Yardımcı API ---------- */
function getLogChannelId(name) {
  return LOG_CHANNELS?.[name] || null;
}

function getRoleId(name) {
  return ROLES?.[name] || null;
}

function isProtectedId(id) {
  return PROTECTED_IDS.includes(String(id));
}

function intentNames() {
  // insan okunur liste
  const rev = Object.entries(GatewayIntentBits).reduce((acc, [k, v]) => {
    acc[v] = k;
    return acc;
  }, {});
  return DISCORD_INTENTS.map((b) => rev[b] || String(b));
}

/** Yapılandırma doğrulaması: index’te CONFIG.validateConfig() kullanılıyor. */
function validateConfig() {
  const errors = [];
  const warnings = [];

  const checkIds = (obj, label) => {
    for (const [k, v] of Object.entries(obj)) {
      if (!isSnowflake(v)) errors.push(`${label}.${k} invalid snowflake: ${v}`);
    }
  };

  checkIds(LOG_CHANNELS, 'LOG_CHANNELS');
  checkIds(ROLES, 'ROLES');

  if (!isSnowflake(PROTECTED_VOICE_CHANNEL))
    warnings.push(
      `PROTECTED_VOICE_CHANNEL invalid (snowflake değil): ${PROTECTED_VOICE_CHANNEL}`
    );

  for (const id of PROTECTED_IDS) {
    if (!isSnowflake(id))
      warnings.push(`PROTECTED_IDS invalid snowflake: ${id}`);
  }

  if (
    VOICE_GUARD.AUTO_UNMUTE_SECONDS > 0 &&
    VOICE_GUARD.AUTO_UNMUTE_SECONDS < 10
  ) {
    warnings.push(
      `VOICE_GUARD.AUTO_UNMUTE_SECONDS çok düşük (${VOICE_GUARD.AUTO_UNMUTE_SECONDS}s)`
    );
  }

  // MessageContent intent yoksa uyar (komut/bazı guard’lar etkilenebilir)
  if (!DISCORD_INTENTS.includes(GatewayIntentBits.MessageContent)) {
    warnings.push(
      'MessageContent intent devre dışı — mesaj içeriklerine bağlı komut/guard davranışları çalışmayabilir.'
    );
  }

  return { ok: errors.length === 0, errors, warnings };
}

/* ---------- export ---------- */
const CONFIG = deepFreeze({
  PREFIX,
  DISCORD_INTENTS,
  LOG_CHANNELS,
  ROLES,
  PROTECTED_IDS,
  PROTECTED_VOICE_CHANNEL,
  BOT_NICKNAME,
  VOICE_GUARD,
  UNDERWORLD_ROLE_ID,
  PUNISHMENTS: DEFAULT_PUNISHMENTS,
  UNREGISTERED_TIMEOUT_SECONDS,
  COMMAND_SPAM_LIMIT,
  COMMAND_SPAM_WINDOW_MS,
  COMMAND_SPAM_COOLDOWN_MS,
  COMMAND_SPAM_PUNISH,

  // helpers
  getLogChannelId,
  getRoleId,
  isProtectedId,
  intentNames,
  validateConfig,
  BOT_OWNER_ID,
});

module.exports = CONFIG;
