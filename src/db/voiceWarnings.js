// src/db/services/voiceWarnings.js
const DEFAULT_HISTORY_MAX = Number(process.env.VOICE_WARN_HISTORY_MAX || 50);
const DEFAULT_COOLDOWN_MS = Number(process.env.VOICE_WARN_COOLDOWN_MS || 10_000);

let Model;
try {
  Model = require('./models/VoiceWarning'); // geliştirilmiş VoiceWarning.js
} catch (e) {
  const logger = require('../utils/logger');
  logger.error('VoiceWarnings:Model', e?.message || e, null);
  Model = null;
}

/* ------------- İç yardımcılar ------------- */
function hasModel() {
  if (!Model) {
    const logger = require('../utils/logger');
    logger.warn('VoiceWarnings', 'Model tanımlı değil; çağrı no-op döner.', null);
    return false;
  }
  return true;
}
function trimArr(arr, max) {
  if (!Array.isArray(arr)) return [];
  return arr.length > max ? arr.slice(-max) : arr;
}

/* ------------- Servis API ------------- */
module.exports = {
  /** Basit sayaç: yoksa 0 döner */
  async getCount(guildId, userId) {
    if (!hasModel()) return 0;
    try {
      const doc = await Model.findOne({ guildId, userId }).lean().exec();
      return doc ? (doc.count || 0) : 0;
    } catch (e) {
      const logger = require('../utils/logger');
      logger.error('VoiceWarnings:GetCount', e, null);
      return 0;
    }
  },

  /** Zengin istatistik: yoksa defaults */
  async getStats(guildId, userId) {
    if (!hasModel()) return { guildId, userId, count: 0, lastWarning: null, lastHuman: '—', recentReasons: [] };
    try {
      // model geliştirildiyse statik fonksiyon var:
      if (typeof Model.getStats === 'function') {
        return await Model.getStats({ guildId, userId });
      }
      const doc = await Model.findOne({ guildId, userId }).lean().exec();
      if (!doc) return { guildId, userId, count: 0, lastWarning: null, lastHuman: '—', recentReasons: [] };
      const reasons = Array.isArray(doc.reasons) ? doc.reasons.slice(-5) : [];
      return {
        guildId, userId,
        count: doc.count || 0,
        lastWarning: doc.lastWarning || null,
        lastHuman: '—',
        recentReasons: reasons,
      };
    } catch (e) {
      const logger = require('../utils/logger');
      logger.error('VoiceWarnings:GetStats', e, null);
      return { guildId, userId, count: 0, lastWarning: null, lastHuman: '—', recentReasons: [] };
    }
  },

  /**
   * Modern, cooldown’lı uyarı ekleme (tercih edilen)
   * - Model.warn varsa onu kullanır (atomik/upsert).
   * - Yoksa geriye dönük uyumlu yoldan işler.
   * Dönen: güncel doc veya özet { count, lastWarning }
   */
  async warn(guildId, userId, { reason = 'warn', meta = {}, cooldownMs = DEFAULT_COOLDOWN_MS, historyCap = DEFAULT_HISTORY_MAX, at = new Date() } = {}) {
    if (!hasModel()) return { count: 0, lastWarning: null };

    // 1) Gelişmiş model varsa
    if (typeof Model.warn === 'function') {
      try {
        const doc = await Model.warn({ guildId, userId, reason, meta, at, cooldownMs, historyCap });
        return { count: doc?.count || 0, lastWarning: doc?.lastWarning || at, doc };
      } catch (e) {
        const logger = require('../utils/logger');
        logger.error('VoiceWarnings:Warn:Model', e, null);
        // fallback’e devam
      }
    }

    // 2) Geriye dönük yol (findOne & cooldown & push slice)
    try {
      const existing = await Model.findOne({ guildId, userId }).exec();
      if (existing?.lastWarning) {
        const delta = at.getTime() - new Date(existing.lastWarning).getTime();
        if (delta < cooldownMs) {
          return { count: existing.count || 0, lastWarning: existing.lastWarning || at, doc: existing };
        }
      }

      const nextReasons = trimArr([...(existing?.reasons || []), String(reason)].filter(Boolean), historyCap);
      const nextMetas   = trimArr([...(existing?.metas || []), { at, data: meta }], historyCap);

      const res = await Model.findOneAndUpdate(
        { guildId, userId },
        { $inc: { count: 1 }, $set: { lastWarning: at, reasons: nextReasons, metas: nextMetas } },
        { upsert: true, new: true, setDefaultsOnInsert: true }
      ).exec();

      return { count: res?.count || 0, lastWarning: res?.lastWarning || at, doc: res };
    } catch (e) {
      const logger = require('../utils/logger');
      logger.error('VoiceWarnings:Warn:Fallback', e, null);
      return { count: 0, lastWarning: null };
    }
  },

  /**
   * Eski API: artırım + reason/meta (geriye dönük uyum)
   * not: meta artık { at, data } formunda saklanır (mümkünse)
   */
  async increment(guildId, userId, reason = 'warn', meta = {}) {
    if (!hasModel()) return 0;

    // Yeni sürümü kullan (cooldown’sız hızlı)
    if (typeof Model.findOneAndUpdate === 'function') {
      try {
        const at = new Date();
        const update = {
          $inc: { count: 1 },
          $set: { lastWarning: at },
          $push: {
            reasons: { $each: [String(reason)], $slice: -DEFAULT_HISTORY_MAX },
            metas:   { $each: [{ at, data: meta }], $slice: -DEFAULT_HISTORY_MAX }
          }
        };
        const res = await Model.findOneAndUpdate(
          { guildId, userId },
          update,
          { upsert: true, new: true, setDefaultsOnInsert: true }
        ).exec();
        return res?.count || 0;
      } catch (e) {
        const logger = require('../utils/logger');
        logger.error('VoiceWarnings:Increment', e, null);
        return 0;
      }
    }

    // Çok eski bir Mongoose ortamıysa:
    return 0;
  },

  /** Son N uyarı / meta (model.recent varsa onu kullanır) */
  async recent(guildId, userId, limit = 5) {
    if (!hasModel()) return [];
    try {
      if (typeof Model.recent === 'function') {
        return await Model.recent({ guildId, userId, limit });
      }
      const doc = await Model.findOne({ guildId, userId }).lean().exec();
      if (!doc) return [];
      const rs = Array.isArray(doc.reasons) ? doc.reasons.slice(-limit) : [];
      const ms = Array.isArray(doc.metas)   ? doc.metas.slice(-limit)   : [];
      return ms.length ? ms : rs.map(r => ({ at: doc.lastWarning, data: { reason: r } }));
    } catch (e) {
      const logger = require('../utils/logger');
      logger.error('VoiceWarnings:Recent', e, null);
      return [];
    }
  },

  /** En çok uyarı alanlar (leaderboard) */
  async top(guildId, limit = 10) {
    if (!hasModel()) return [];
    try {
      if (typeof Model.topOffenders === 'function') {
        return await Model.topOffenders({ guildId, limit });
      }
      // Index kullanımı: guildId + count + lastWarning
      return await Model.find({ guildId })
        .sort({ count: -1, lastWarning: -1 })
        .limit(Math.max(1, limit | 0))
        .lean()
        .select('guildId userId count lastWarning reasons') // Sadece gerekli alanları seç
        .exec();
    } catch (e) {
      const logger = require('../utils/logger');
      logger.error('VoiceWarnings:Top', e, null);
      return [];
    }
  },

  /** Decay (sayacı azalt) */
  async decay(guildId, userId, by = 1, min = 0) {
    if (!hasModel()) return 0;
    try {
      if (typeof Model.decay === 'function') {
        const doc = await Model.decay({ guildId, userId, by, min });
        return doc?.count ?? 0;
      }
      const doc = await Model.findOne({ guildId, userId }).exec();
      if (!doc) return 0;
      doc.count = Math.max(min, (doc.count || 0) - Math.max(0, by));
      await doc.save();
      return doc.count || 0;
    } catch (e) {
      const logger = require('../utils/logger');
      logger.error('VoiceWarnings:Decay', e, null);
      return 0;
    }
  },

  /** Soft reset: count=0 (geçmişi isteğe bağlı korur) */
  async reset(guildId, userId, { keepHistory = true } = {}) {
    if (!hasModel()) return false;
    try {
      if (typeof Model.reset === 'function') {
        await Model.reset({ guildId, userId, keepHistory });
        return true;
      }
      if (keepHistory) {
        await Model.updateOne({ guildId, userId }, { $set: { count: 0 } }, { upsert: true }).exec();
      } else {
        await Model.updateOne(
          { guildId, userId },
          { $set: { count: 0, reasons: [], metas: [], lastWarning: null } },
          { upsert: true }
        ).exec();
      }
      return true;
    } catch (e) {
      const logger = require('../utils/logger');
      logger.error('VoiceWarnings:Reset', e, null);
      return false;
    }
  },

  /** Hard reset: belgeyi siler */
  async hardReset(guildId, userId) {
    if (!hasModel()) return false;
    try {
      await Model.deleteOne({ guildId, userId }).exec();
      return true;
    } catch (e) {
      const logger = require('../utils/logger');
      logger.error('VoiceWarnings:HardReset', e, null);
      return false;
    }
  },

  /** Doğrudan sayaç set et (mod araçları için) */
  async setCount(guildId, userId, count = 0) {
    if (!hasModel()) return 0;
    try {
      const res = await Model.findOneAndUpdate(
        { guildId, userId },
        { $set: { count: Math.max(0, Number(count) || 0) } },
        { upsert: true, new: true, setDefaultsOnInsert: true }
      ).exec();
      return res?.count || 0;
    } catch (e) {
      const logger = require('../utils/logger');
      logger.error('VoiceWarnings:SetCount', e, null);
      return 0;
    }
  },

  /** Indexleri garantiye al (deploy sonrası) */
  async ensureIndexes() {
    if (!hasModel()) return false;
    try {
      await Model.ensureIndexes?.(); // Mongoose 6+
      return true;
    } catch (e) {
      const logger = require('../utils/logger');
      logger.error('VoiceWarnings:EnsureIndexes', e, null);
      return false;
    }
  },
};
