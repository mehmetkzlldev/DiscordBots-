// src/db/models/VoiceWarning.js
const mongoose = require('mongoose');

const MAX_HISTORY = Number(process.env.VOICE_WARN_HISTORY_MAX || 50); // reasons/metas tutulacak maksimum eleman
const DEFAULT_COOLDOWN_MS = Number(process.env.VOICE_WARN_COOLDOWN_MS || 10_000); // aynı kullanıcıya ardışık uyarı süzgeci

const MetaSchema = new mongoose.Schema(
  {
    at:   { type: Date, default: Date.now, index: true },
    data: { type: mongoose.Schema.Types.Mixed, default: {} },
  },
  { _id: false }
);

const VoiceWarningSchema = new mongoose.Schema(
  {
    guildId:     { type: String, index: true, required: true },
    userId:      { type: String, index: true, required: true },

    // uyarı sayacı
    count:       { type: Number, default: 0, min: 0 },

    // geçmiş
    reasons:     { type: [String], default: [] },      // en yeni sona eklenir
    metas:       { type: [MetaSchema], default: [] },  // { at, data } şeklinde

    lastWarning: { type: Date, default: null, index: true },

    // opsiyonel: decay için hatırlatıcı
    lastDecayAt: { type: Date, default: null },
  },
  {
    collection: 'voice_warnings',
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
    },
    toObject: { virtuals: true }
  }
);

/* ---------- Indexler ---------- */
VoiceWarningSchema.index({ guildId: 1, userId: 1 }, { unique: true });     // tek kayıt
VoiceWarningSchema.index({ guildId: 1, count: -1, lastWarning: -1 });      // top offenders sorgusu için
VoiceWarningSchema.index({ guildId: 1, lastWarning: -1 });                  // recent warnings sorgusu için
VoiceWarningSchema.index({ lastDecayAt: 1 });                              // decay işlemleri için
VoiceWarningSchema.index({ guildId: 1, count: -1 });                       // leaderboard
VoiceWarningSchema.index({ guildId: 1, lastWarning: -1 });                 // son uyarıya göre sıralama

/* ---------- Sanal Alanlar ---------- */
VoiceWarningSchema.virtual('lastHuman').get(function () {
  const d = this.lastWarning instanceof Date ? this.lastWarning : (this.lastWarning ? new Date(this.lastWarning) : null);
  if (!d) return '—';
  const diff = Date.now() - d.getTime();
  const s = Math.floor(diff / 1000);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const ss = s % 60;
  const parts = [];
  if (h) parts.push(`${h} sa`);
  if (m) parts.push(`${m} dk`);
  parts.push(`${ss} sn`);
  return parts.join(' ');
});

VoiceWarningSchema.virtual('recentReasons').get(function () {
  return (this.reasons || []).slice(-5); // son 5 sebep
});

/* ---------- Yardımcılar ---------- */
function trimHistory(arr, max) {
  if (!Array.isArray(arr)) return [];
  if (arr.length <= max) return arr;
  // baştan kırp (en eskiler gider)
  return arr.slice(arr.length - max);
}

/* ---------- Hooks ---------- */
// reasons/metas kapasite sınırı
VoiceWarningSchema.pre('save', function (next) {
  this.reasons = trimHistory(this.reasons, MAX_HISTORY);
  this.metas   = trimHistory(this.metas,   MAX_HISTORY);
  if (this.count < 0) this.count = 0;
  next();
});

/* ---------- Statikler / API ---------- */

/**
 * Atomik uyarı ekle (upsert)
 * @param {Object} p
 * @param {string} p.guildId
 * @param {string} p.userId
 * @param {string} [p.reason]
 * @param {Object} [p.meta]      - serbest biçimli metadata (ör. { moderatorId, channelId })
 * @param {Date}   [p.at]
 * @param {number} [p.cooldownMs] - aynı kullanıcıya bu süreden kısa aralıkta uyarı eklemez (spam’i keser)
 * @param {number} [p.historyCap] - reasons/metas kapasitesi (varsayılan MAX_HISTORY)
 * @returns {Promise<Document>} güncel doküman
 */
VoiceWarningSchema.statics.warn = async function ({
  guildId, userId, reason = null, meta = null, at = new Date(),
  cooldownMs = DEFAULT_COOLDOWN_MS, historyCap = MAX_HISTORY,
}) {
  const doc = await this.findOne({ guildId, userId }).exec();

  // cooldown kontrolü
  if (doc?.lastWarning) {
    const delta = at.getTime() - new Date(doc.lastWarning).getTime();
    if (delta < cooldownMs) {
      // cooldown içinde: sadece metas/reasons eklemek istiyorsan burayı özelleştirebilirsin
      // Şimdilik: hiçbir şey yapma, mevcut dokümanı döndür
      return doc;
    }
  }

  const $push = {};
  if (reason) $push.reasons = { $each: [String(reason)], $slice: -historyCap };
  if (meta)   $push.metas   = { $each: [{ at, data: meta }], $slice: -historyCap };

  const update = {
    $inc: { count: 1 },
    $set: { lastWarning: at },
    ...(Object.keys($push).length ? { $push } : {})
  };

  return this.findOneAndUpdate(
    { guildId, userId },
    update,
    { new: true, upsert: true, setDefaultsOnInsert: true }
  ).lean({ getters: true, virtuals: true }).exec();
};

/**
 * Decay (azaltma) — örn. her çağrıda belirli miktar düş
 * @param {Object} p
 * @param {string} p.guildId
 * @param {string} p.userId
 * @param {number} [p.by=1]  - ne kadar azaltılsın
 * @param {number} [p.min=0] - alt sınır
 */
VoiceWarningSchema.statics.decay = async function ({ guildId, userId, by = 1, min = 0 }) {
  const doc = await this.findOne({ guildId, userId }).exec();
  if (!doc) return null;
  const next = Math.max(min, (doc.count || 0) - Math.max(0, by));
  doc.count = next;
  doc.lastDecayAt = new Date();
  return doc.save();
};

/** Kullanıcı istatistiği */
VoiceWarningSchema.statics.getStats = async function ({ guildId, userId }) {
  const doc = await this.findOne({ guildId, userId }).lean({ getters: true, virtuals: true }).exec();
  if (!doc) return { guildId, userId, count: 0, lastWarning: null, recentReasons: [] };
  return {
    guildId, userId,
    count: doc.count || 0,
    lastWarning: doc.lastWarning || null,
    lastHuman: doc.lastHuman || '—',
    recentReasons: (doc.recentReasons || []),
  };
};

/** En çok uyarı alanlar (leaderboard) */
VoiceWarningSchema.statics.topOffenders = async function ({ guildId, limit = 10 }) {
  return this.find({ guildId })
    .sort({ count: -1, lastWarning: -1 })
    .limit(Math.max(1, limit | 0))
    .lean({ getters: true, virtuals: true })
    .exec();
};

/** Reset (tam sıfırla veya kısmi) */
VoiceWarningSchema.statics.reset = async function ({
  guildId, userId, keepHistory = false
}) {
  if (keepHistory) {
    return this.findOneAndUpdate(
      { guildId, userId },
      { $set: { count: 0 } },
      { new: true }
    ).exec();
  }
  return this.findOneAndUpdate(
    { guildId, userId },
    { $set: { count: 0, reasons: [], metas: [], lastWarning: null, lastDecayAt: null } },
    { new: true }
  ).exec();
};

/** Son N uyarıyı getir */
VoiceWarningSchema.statics.recent = async function ({ guildId, userId, limit = 5 }) {
  const doc = await this.findOne({ guildId, userId }).lean().exec();
  if (!doc) return [];
  const rs = Array.isArray(doc.reasons) ? doc.reasons.slice(-limit) : [];
  const ms = Array.isArray(doc.metas)   ? doc.metas.slice(-limit)   : [];
  // zaman bilgisi varsa metas’a bak, yoksa reasons’i göster
  return ms.length ? ms : rs.map(r => ({ at: doc.lastWarning, data: { reason: r } }));
};

module.exports = mongoose.models.VoiceWarning || mongoose.model('VoiceWarning', VoiceWarningSchema);
