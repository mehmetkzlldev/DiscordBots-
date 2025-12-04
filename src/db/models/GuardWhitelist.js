// src/db/models/GuardWhitelist.js
const { Schema, model } = require('mongoose');

const GuardWhitelistSchema = new Schema(
  {
    guildId: { type: String, required: true, index: true },
    userId:  { type: String, required: true, index: true },

    // Hangi korumalardan muaf? (true/false)
    permissions: {
      // Kanal korumaları
      channelCreate: { type: Boolean, default: false },
      channelDelete: { type: Boolean, default: false },
      channelUpdate: { type: Boolean, default: false },

      // Rol korumaları
      roleCreate:    { type: Boolean, default: false },
      roleDelete:    { type: Boolean, default: false },
      roleUpdate:    { type: Boolean, default: false },

      // Moderasyon korumaları
      ban:     { type: Boolean, default: false },
      kick:    { type: Boolean, default: false },
      webhook: { type: Boolean, default: false },

      // Guild korumaları
      guildUpdate:  { type: Boolean, default: false }, // sunucu ayar değişikliği
      vanityUpdate: { type: Boolean, default: false }, // özel url değişikliği
      emojiUpdate:  { type: Boolean, default: false }, // emoji ekle/sil/düzenle
      botAdd:       { type: Boolean, default: false }, // bota davet
      memberAdmin:  { type: Boolean, default: false }, // yönetici verme

      all: { type: Boolean, default: false } // tüm korumalardan muaf
    },

    addedBy: { type: String, required: true }, // ekleyen yetkili ID
    addedAt: { type: Date, default: Date.now }
  },
  {
    collection: 'guard_whitelist',
    timestamps: true
  }
);

// Tek seferde birden fazla izin güncelle
GuardWhitelistSchema.methods.updatePermissions = function (perms = {}) {
  Object.assign(this.permissions, perms);
  const values = Object.entries(this.permissions)
    .filter(([k]) => k !== 'all')
    .map(([, v]) => !!v);

  if (values.length && values.every(v => v === true)) {
    this.permissions.all = true;
  } else if (values.some(v => v === false)) {
    this.permissions.all = false;
  }
  return this.save();
};

// Dahili: alias eşleştirme tablosu
const PERM_ALIASES = {
  // auditlog event → whitelist alanı
  memberBanAdd: 'ban',
  memberKick:   'kick',
  webhookCreate:'webhook',

  // ekstra olası anahtarlar (serverGuard ile hizalı kalır)
  channelCreate: 'channelCreate',
  channelDelete: 'channelDelete',
  channelUpdate: 'channelUpdate',

  roleCreate: 'roleCreate',
  roleDelete: 'roleDelete',
  roleUpdate: 'roleUpdate',

  guildUpdate:  'guildUpdate',
  vanityUpdate: 'vanityUpdate',
  emojiUpdate:  'emojiUpdate',
  botAdd:       'botAdd',
  memberAdmin:  'memberAdmin'
};

// Kullanıcının belirli bir koruma için muaf olup olmadığını kontrol et
GuardWhitelistSchema.statics.isWhitelisted = async function (guildId, userId, permissionKey) {
  const doc = await this.findOne({ guildId, userId }).lean().exec();
  if (!doc) return false;

  if (doc.permissions?.all) return true;

  // Bilinmeyen anahtar gelirse alias tablosu ile eşle
  const key = PERM_ALIASES[permissionKey] ?? permissionKey;

  if (typeof doc.permissions?.[key] === 'boolean') {
    return !!doc.permissions[key];
  }

  // Bulunamazsa güvenlik için false dön
  return false;
};

module.exports = model('GuardWhitelist', GuardWhitelistSchema);
