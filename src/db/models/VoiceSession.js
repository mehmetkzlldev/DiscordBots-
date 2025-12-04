// src/db/models/VoiceSession.js
const mongoose = require('mongoose');
const { Schema, startSession } = mongoose;
const connection = mongoose.connection;

const VoiceSessionSchema = new Schema(
  {
    guildId:   { type: String, required: true, index: true },
    userId:    { type: String, required: true, index: true },
    channelId: { type: String, required: true, index: true },

    joinAt:    { type: Date,   required: true, default: Date.now, index: true },
    leaveAt:   { type: Date,   default: null, index: true },

    durationMs:{ type: Number, default: 0 },      // leaveAt - joinAt (ms)
    active:    { type: Boolean, default: true },  // tek aktif oturum kuralı

    // Opsiyonel: aktifken “nabız” güncellemesi
    lastSeenAt:{ type: Date, default: Date.now, index: true },
  },
  {
    collection: 'voice_sessions',
    timestamps: { createdAt: 'createdAt', updatedAt: 'updatedAt' },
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

/* ---------------- Indexler ---------------- */

// Tek aktif oturum garantisi (kullanıcı başı)
VoiceSessionSchema.index(
  { guildId: 1, userId: 1, active: 1 },
  { unique: true, partialFilterExpression: { active: true } }
);

// Sorgu hızlandırıcılar
VoiceSessionSchema.index({ guildId: 1, userId: 1, joinAt: -1 });
VoiceSessionSchema.index({ guildId: 1, channelId: 1, active: 1 });
VoiceSessionSchema.index({ guildId: 1, leaveAt: -1, active: 1 });
VoiceSessionSchema.index({ guildId: 1, active: 1, lastSeenAt: -1 });      // Aktif session sorguları için
VoiceSessionSchema.index({ active: 1, lastSeenAt: 1 });                    // Global aktif session sorguları için

/* ---------------- Virtuals ---------------- */

// İnsan okunur süre (kapanmış oturum)
VoiceSessionSchema.virtual('durationHuman').get(function () {
  const ms = Number(this.durationMs || 0);
  if (!ms || ms <= 0) return '0 sn';
  const sec = Math.floor(ms / 1000);
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  const s = sec % 60;
  return [
    h ? `${h} saat` : null,
    m ? `${m} dk`   : null,
    s || (!h && !m) ? `${s} sn` : null
  ].filter(Boolean).join(' ');
});

// Aktifse “şu ana kadar geçen” süreyi hesaplayan yardımcı
VoiceSessionSchema.virtual('durationNow').get(function () {
  const start = this.joinAt ? new Date(this.joinAt).getTime() : null;
  const end   = this.active ? Date.now() : (this.leaveAt ? new Date(this.leaveAt).getTime() : null);
  if (!start || !end) return 0;
  return Math.max(0, end - start);
});

/* ---------------- Hooks ---------------- */

// save: leaveAt varsa duration’ı hesapla
VoiceSessionSchema.pre('save', function (next) {
  if (this.leaveAt && this.joinAt) {
    const diff = this.leaveAt - this.joinAt;
    if (!Number.isFinite(this.durationMs) || this.durationMs <= 0) {
      this.durationMs = Math.max(0, diff);
    }
  }
  if (this.active) this.lastSeenAt = new Date();
  next();
});

// findOneAndUpdate: closing update’larında da duration’ı doldur
VoiceSessionSchema.pre('findOneAndUpdate', function (next) {
  const update = this.getUpdate() || {};
  const $set = update.$set || update;
  const willClose = ($set && $set.active === false) || ('active' in update && update.active === false);
  if (willClose) {
    const leaveAt = $set.leaveAt || update.leaveAt || new Date();
    // durationMs yoksa server-side expr ile hesapla
    if (!('durationMs' in update) && !('durationMs' in ($set || {}))) {
      this.setUpdate({
        ...update,
        $set: {
          ...(update.$set || {}),
          leaveAt,
        },
        $setOnInsert: { ...(update.$setOnInsert || {}) },
        $expr: {
          $cond: [
            { $and: [ '$joinAt', { $gt: [ { $subtract: [ leaveAt, '$joinAt' ] }, 0 ] } ] },
            { $subtract: [ leaveAt, '$joinAt' ] },
            0
          ]
        }
      });
    }
  }
  next();
});

/* ---------------- Statikler / Yardımcılar ---------------- */

// Aktif oturumu başlat: önce var olan aktifi kapat, sonra yenisini aç (atomik değil -> isteğe bağlı txn)
VoiceSessionSchema.statics.start = async function ({ guildId, userId, channelId, at = new Date(), useTransaction = false }) {
  if (useTransaction && connection?.readyState === 1) {
    const session = await startSession();
    try {
      session.startTransaction();
      await this.updateMany(
        { guildId, userId, active: true },
        [
          {
            $set: {
              active: false,
              leaveAt: at,
              durationMs: {
                $cond: [
                  { $gt: [{ $subtract: [at, '$joinAt'] }, 0] },
                  { $subtract: [at, '$joinAt'] },
                  0
                ]
              }
            }
          }
        ],
        { strict: false, session }
      );
      const created = await this.create([{ guildId, userId, channelId, joinAt: at, active: true, lastSeenAt: at }], { session });
      await session.commitTransaction();
      session.endSession();
      return created[0];
    } catch (e) {
      await session.abortTransaction().catch(()=>{});
      session.endSession();
      throw e;
    }
  }

  // Txnsiz hızlı yol
  await this.updateMany(
    { guildId, userId, active: true },
    [
      {
        $set: {
          active: false,
          leaveAt: at,
          durationMs: {
            $cond: [
              { $gt: [{ $subtract: [at, '$joinAt'] }, 0] },
              { $subtract: [at, '$joinAt'] },
              0
            ]
          }
        }
      }
    ],
    { strict: false }
  );
  return this.create({ guildId, userId, channelId, joinAt: at, active: true, lastSeenAt: at });
};

// Yarış koşullarına daha dayanıklı başlatma (upsert): varsa aktifi döndürür, yoksa açar
VoiceSessionSchema.statics.safeStart = async function ({ guildId, userId, channelId, at = new Date() }) {
  // Bir anda iki event gelirse duplicate key patlamasını engeller
  return this.findOneAndUpdate(
    { guildId, userId, active: true },
    {
      $setOnInsert: { guildId, userId, channelId, joinAt: at, active: true, lastSeenAt: at },
      $set: { channelId, lastSeenAt: at }
    },
    { new: true, upsert: true }
  ).exec();
};

// Oturumu bitir (aktif olanı kapat)
VoiceSessionSchema.statics.end = async function ({ guildId, userId, channelId = null, at = new Date() }) {
  const q = { guildId, userId, active: true };
  if (channelId) q.channelId = channelId;

  const sess = await this.findOne(q).exec();
  if (!sess) return null;

  sess.leaveAt = at;
  sess.active = false;
  sess.durationMs = Math.max(0, (sess.leaveAt - sess.joinAt) || 0);
  return sess.save();
};

// Yarış koşullarına dayanıklı bitirme (tek sorgu)
VoiceSessionSchema.statics.safeEnd = async function ({ guildId, userId, channelId = null, at = new Date() }) {
  const q = { guildId, userId, active: true };
  if (channelId) q.channelId = channelId;

  return this.findOneAndUpdate(
    q,
    {
      $set: { active: false, leaveAt: at, lastSeenAt: at },
      $setOnInsert: {}
    },
    { new: true }
  ).exec();
};

// Kanal değişimi: eskisini kapat + yenisini aç (tek işlem, opsiyonel txn)
VoiceSessionSchema.statics.switchChannel = async function ({ guildId, userId, fromChannelId = null, toChannelId, at = new Date(), useTransaction = false }) {
  if (!toChannelId) throw new Error('toChannelId gerekli');
  if (useTransaction && connection?.readyState === 1) {
    const session = await startSession();
    try {
      session.startTransaction();
      const q = { guildId, userId, active: true };
      if (fromChannelId) q.channelId = fromChannelId;
      await this.updateMany(q, [
        {
          $set: {
            active: false,
            leaveAt: at,
            durationMs: {
              $cond: [
                { $gt: [{ $subtract: [at, '$joinAt'] }, 0] },
                { $subtract: [at, '$joinAt'] },
                0
              ]
            }
          }
        }
      ], { session });
      const created = await this.create([{ guildId, userId, channelId: toChannelId, joinAt: at, active: true, lastSeenAt: at }], { session });
      await session.commitTransaction(); session.endSession();
      return created[0];
    } catch (e) { await session.abortTransaction().catch(()=>{}); session.endSession(); throw e; }
  }

  // Txnsiz
  const q = { guildId, userId, active: true };
  if (fromChannelId) q.channelId = fromChannelId;
  await this.updateMany(q, [
    {
      $set: {
        active: false,
        leaveAt: at,
        durationMs: {
          $cond: [
            { $gt: [{ $subtract: [at, '$joinAt'] }, 0] },
            { $subtract: [at, '$joinAt'] },
            0
          ]
        }
      }
    }
  ]);
  return this.create({ guildId, userId, channelId: toChannelId, joinAt: at, active: true, lastSeenAt: at });
};

// Heartbeat: aktif oturumu canlı tut (ör. voiceStateUpdate periyodik)
VoiceSessionSchema.statics.heartbeat = async function ({ guildId, userId, at = new Date() }) {
  return this.updateOne(
    { guildId, userId, active: true },
    { $set: { lastSeenAt: at } }
  ).exec();
};

/* ---- Analitik yardımcılar ---- */

// Kullanıcının toplam ses süresi (ms)
VoiceSessionSchema.statics.totalDuration = async function ({ guildId, userId, since = null, until = null }) {
  const match = { guildId, userId, active: false };
  if (since) match.leaveAt = Object.assign(match.leaveAt || {}, { $gte: since });
  if (until) match.leaveAt = Object.assign(match.leaveAt || {}, { $lte: until });

  const res = await this.aggregate([
    { $match: match },
    { $group: { _id: null, total: { $sum: '$durationMs' } } }
  ]);
  return res?.[0]?.total || 0;
};

// Liderlik tablosu (en çok süre — ms döner)
VoiceSessionSchema.statics.leaderboard = async function ({ guildId, since = null, until = null, limit = 10 }) {
  const match = { guildId, active: false };
  if (since) match.leaveAt = Object.assign(match.leaveAt || {}, { $gte: since });
  if (until) match.leaveAt = Object.assign(match.leaveAt || {}, { $lte: until });

  return this.aggregate([
    { $match: match },
    { $group: { _id: '$userId', totalMs: { $sum: '$durationMs' }, sessions: { $sum: 1 } } },
    { $sort: { totalMs: -1 } },
    { $limit: Math.max(1, limit | 0) }
  ]);
};

// Günlük dağılım (grafik için) — tarih başına toplam ms
VoiceSessionSchema.statics.dailyBreakdown = async function ({ guildId, userId = null, since = null, until = null }) {
  const match = { guildId, active: false };
  if (userId) match.userId = userId;
  if (since) match.leaveAt = Object.assign(match.leaveAt || {}, { $gte: since });
  if (until) match.leaveAt = Object.assign(match.leaveAt || {}, { $lte: until });

  return this.aggregate([
    { $match: match },
    {
      $group: {
        _id: {
          y: { $year: '$leaveAt' },
          m: { $month: '$leaveAt' },
          d: { $dayOfMonth: '$leaveAt' },
        },
        totalMs: { $sum: '$durationMs' }
      }
    },
    { $sort: { '_id.y': 1, '_id.m': 1, '_id.d': 1 } }
  ]);
};

// Son aktif oturum
VoiceSessionSchema.statics.getActive = function ({ guildId, userId }) {
  return this.findOne({ guildId, userId, active: true }).lean({ getters: true, virtuals: true }).exec();
};

module.exports = mongoose.models.VoiceSession || mongoose.model('VoiceSession', VoiceSessionSchema);
