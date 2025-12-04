// src/db/models/GuildConfig.js
const mongoose = require('mongoose');
const { Schema } = mongoose;

/* ========== Alt Şemalar ========== */

// Log kanalları (opsiyonel hepsi)
const LogChannelsSchema = new Schema({
  BOT_LOG:   { type: String, default: null },
  GUARD_LOG: { type: String, default: null },
  ERROR_LOG: { type: String, default: null },
}, { _id: false });

// Guard eylem izinleri
const GuardActionsSchema = new Schema({
  all:           { type: Boolean, default: false }, // hepsi serbest (tehlikeli; whiteliste yakıştırılır)
  channelCreate: { type: Boolean, default: false },
  channelDelete: { type: Boolean, default: false },
  channelUpdate: { type: Boolean, default: false },
  roleCreate:    { type: Boolean, default: false },
  roleDelete:    { type: Boolean, default: false },
  roleUpdate:    { type: Boolean, default: false },
  memberBanAdd:  { type: Boolean, default: false },
  webhookCreate: { type: Boolean, default: false },
}, { _id: false });

// Guard genel ayarları
const GuardSchema = new Schema({
  enabled:          { type: Boolean, default: true },
  nicknameProtect:  { type: Boolean, default: true },
  roleProtect:      { type: Boolean, default: true },
  mentionProtect:   { type: Boolean, default: true },

  // cezalandırma politikası
  punish: {
    mode:      { type: String, enum: ['strip', 'underworld', 'none'], default: 'strip' },
    timeoutMs: { type: Number, default: 10 * 60 * 1000 }, // bazı akışlarda gerekli olabilir
  },

  // anti-fırtına/anti-loop
  throttleMs:       { type: Number, default: 1500 },
  auditWaitMs:      { type: Number, default: 350 },
  auditWindowMs:    { type: Number, default: 15_000 },

  // korunan kullanıcılar (kanallarda, rol/nick vs.)
  protectedIds:     { type: [String], default: [] },

  // underworld rolü
  underworldRoleId: { type: String, default: null },

  // hangi eylemler izleniyor
  actions:          { type: GuardActionsSchema, default: () => ({}) },
}, { _id: false });

// Allowlist (basit; gelişmişi GuardWhitelist modeli ile tutuyorsan yine de işine yarar)
const AllowlistSchema = new Schema({
  users: { type: [String], default: [] }, // userId[]
  roles: { type: [String], default: [] }, // roleId[]
  bots:  { type: [String], default: [] }, // botId[]

  // eylem-bazlı yetki haritası (userId -> actions)
  // ör: { "123": { all:true }, "234": { channelCreate:true, roleDelete:true } }
  permissions: {
    type: Map,
    of: GuardActionsSchema,
    default: () => new Map(),
  },
}, { _id: false });

// Opsiyonel: operasyonel/telemetri ayarları
const OpsSchema = new Schema({
  prefix: { type: String, default: '.', minlength: 1, maxlength: 5 },
  locale: { type: String, default: 'tr' },

  logChannels:  { type: LogChannelsSchema, default: () => ({}) },

  // presence / status
  presenceRotate:       { type: Boolean, default: false },
  presenceIntervalMs:   { type: Number, default: 30_000 },

  // health / metrics / watchdog
  enableHealth:         { type: Boolean, default: false },
  healthPort:           { type: Number, default: 3001 },
  enableMetrics:        { type: Boolean, default: false },
  metricsPort:          { type: Number, default: 9100 },
  watchdog:             { type: Boolean, default: false },
  watchdogMaxDownMs:    { type: Number, default: 120_000 },

  // voice
  persistentVoice:      { type: Boolean, default: false },
  protectedVoiceChannel:{ type: String, default: null },
  voiceSelfDeaf:        { type: Boolean, default: true },
  voiceSelfMute:        { type: Boolean, default: false },

  // bot nick
  botNickname:          { type: String, default: null },
}, { _id: false });

/* ========== Ana Şema ========== */

const GuildConfigSchema = new Schema({
  guildId: {
    type: String,
    required: true,
    unique: true,
    index: true,
    match: [/^\d+$/, 'guildId sayısal olmalı (Snowflake)']
  },

  ops:    { type: OpsSchema,   default: () => ({}) },
  guard:  { type: GuardSchema, default: () => ({}) },
  allowlist: { type: AllowlistSchema, default: () => ({}) },

}, {
  collection: 'guild_configs',
  timestamps: true,
  versionKey: false,
  minimize: true,
  toJSON: {
    virtuals: true,
    transform: (_doc, ret) => {
      ret.id = ret._id;
      delete ret._id;
      return ret;
    }
  }
});

/* ========== İndeksler ========== */
GuildConfigSchema.index({ guildId: 1 }, { unique: true });
GuildConfigSchema.index({ 'guard.protectedIds': 1 });
GuildConfigSchema.index({ 'ops.logChannels.BOT_LOG': 1 });
GuildConfigSchema.index({ 'ops.logChannels.GUARD_LOG': 1 });
GuildConfigSchema.index({ 'ops.logChannels.ERROR_LOG': 1 });
GuildConfigSchema.index({ 'guard.enabled': 1 }); // Guard enabled/disabled sorguları için
GuildConfigSchema.index({ 'allowlist.users': 1 }); // Allowlist user sorguları için
GuildConfigSchema.index({ 'allowlist.roles': 1 }); // Allowlist role sorguları için

/* ========== Yardımcı Metodlar / Statikler ========== */

// Benzerleri birleştir (unique)
function uniq(arr = []) { return Array.from(new Set(arr.map(String))); }

GuildConfigSchema.methods.normalize = function normalize() {
  try {
    if (this.guard?.protectedIds) this.guard.protectedIds = uniq(this.guard.protectedIds);
    if (this.allowlist?.users) this.allowlist.users = uniq(this.allowlist.users);
    if (this.allowlist?.roles) this.allowlist.roles = uniq(this.allowlist.roles);
    if (this.allowlist?.bots)  this.allowlist.bots  = uniq(this.allowlist.bots);
  } catch {}
};

/** getOrCreate(guildId): dokümanı getir veya oluştur */
GuildConfigSchema.statics.getOrCreate = async function (guildId) {
  let doc = await this.findOne({ guildId }).exec();
  if (doc) return doc;
  doc = new this({ guildId });
  await doc.save();
  return doc;
};

/** setPrefix(guildId, prefix) */
GuildConfigSchema.statics.setPrefix = async function (guildId, prefix = '.') {
  prefix = String(prefix || '.').slice(0, 5);
  const update = { $set: { 'ops.prefix': prefix } };
  const doc = await this.findOneAndUpdate({ guildId }, update, { upsert: true, new: true, setDefaultsOnInsert: true }).exec();
  return doc.ops?.prefix || prefix;
};

/** setLogChannel(guildId, key, channelId)  // key: BOT_LOG|GUARD_LOG|ERROR_LOG */
GuildConfigSchema.statics.setLogChannel = async function (guildId, key, channelId) {
  const path = `ops.logChannels.${key}`;
  const update = { $set: { [path]: channelId || null } };
  return this.findOneAndUpdate({ guildId }, update, { upsert: true, new: true, setDefaultsOnInsert: true }).exec();
};

/** toggleGuard(guildId, enabled) */
GuildConfigSchema.statics.toggleGuard = async function (guildId, enabled) {
  return this.findOneAndUpdate(
    { guildId },
    { $set: { 'guard.enabled': !!enabled } },
    { upsert: true, new: true, setDefaultsOnInsert: true }
  ).exec();
};

/** upsertAllowlist(guildId, { users?, roles?, bots? }) */
GuildConfigSchema.statics.upsertAllowlist = async function (guildId, payload = {}) {
  const doc = await this.getOrCreate(guildId);
  if (Array.isArray(payload.users)) doc.allowlist.users = uniq([...(doc.allowlist.users || []), ...payload.users]);
  if (Array.isArray(payload.roles)) doc.allowlist.roles = uniq([...(doc.allowlist.roles || []), ...payload.roles]);
  if (Array.isArray(payload.bots))  doc.allowlist.bots  = uniq([...(doc.allowlist.bots  || []), ...payload.bots ]);
  await doc.save();
  return doc.allowlist;
};

/** isAllowed({ guildId, userId, roleIds = [], isBot = false, actionKey = 'all' }) */
GuildConfigSchema.statics.isAllowed = async function ({
  guildId, userId, roleIds = [], isBot = false, actionKey = 'all'
}) {
  const doc = await this.getOrCreate(guildId);
  const al = doc.allowlist || {};
  // doğrudan eşleşme
  if (isBot && (al.bots || []).includes(String(userId))) return true;
  if ((al.users || []).includes(String(userId))) return true;
  if (roleIds.some(r => (al.roles || []).includes(String(r)))) return true;

  // permissions map: userId -> actions
  const perm = (al.permissions instanceof Map) ? al.permissions.get(String(userId)) : null;
  if (perm) {
    if (perm.all) return true;
    if (perm[actionKey]) return true;
  }
  return false;
};

/* ========== Hooklar ========== */
GuildConfigSchema.pre('save', function (next) {
  try { this.normalize(); } catch {}
  next();
});

/* ========== Export ========== */
module.exports = mongoose.models.GuildConfig || mongoose.model('GuildConfig', GuildConfigSchema);
