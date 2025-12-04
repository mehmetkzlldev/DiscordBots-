// src/guard/roleSnapshots.js
const fs = require('fs');
const path = require('path');

const SNAPSHOT_FILE = path.resolve(__dirname, '..', 'backups', 'guard-role-snapshots.json');
const CHANNEL_SNAPSHOT_FILE = path.resolve(__dirname, '..', 'backups', 'guard-channel-snapshots.json');
const GUILD_SNAPSHOT_FILE = path.resolve(__dirname, '..', 'backups', 'guard-guild-snapshots.json');
const SERVER_ROLES_SNAPSHOT_FILE = path.resolve(__dirname, '..', 'backups', 'guard-server-roles-snapshots.json');

function _ensureFile(filePath) {
  const dir = path.dirname(filePath);
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  if (!fs.existsSync(filePath)) fs.writeFileSync(filePath, JSON.stringify({}));
}

function _readAll(filePath) {
  try {
    _ensureFile(filePath);
    return JSON.parse(fs.readFileSync(filePath, 'utf8') || '{}');
  } catch (e) {
    return {};
  }
}

function _writeAll(data, filePath) {
  try {
    _ensureFile(filePath);
    fs.writeFileSync(filePath, JSON.stringify(data, null, 2));
  } catch (e) {
    // ignore
  }
}

function _key(guildId, userId) {
  return `${guildId}:${userId}`;
}

async function snapshotRoles(member) {
  try {
    const guildId = member.guild.id;
    const userId = member.id;
    const roles = member.roles.cache.filter(r => r.id !== member.guild.id).map(r => r.id); // exclude @everyone
    const all = _readAll(SNAPSHOT_FILE);
    all[_key(guildId, userId)] = {
      roles,
      ts: Date.now(),
    };
    _writeAll(all, SNAPSHOT_FILE);
    return true;
  } catch (e) {
    return false;
  }
}

async function restoreRoles(guild, userId) {
  try {
    const all = _readAll(SNAPSHOT_FILE);
    const entry = all[_key(guild.id, userId)];
    if (!entry || !entry.roles) return false;
    const member = await guild.members.fetch(userId).catch(() => null);
    if (!member) return false;
    // Filter roles that still exist in guild
    const validRoles = entry.roles.filter(id => guild.roles.cache.has(id));
    await member.roles.set(validRoles).catch(() => null);
    // remove snapshot after restore
    delete all[_key(guild.id, userId)];
    _writeAll(all, SNAPSHOT_FILE);
    return true;
  } catch (e) {
    return false;
  }
}

// --- KANAL SNAPSHOT'LARI ---
async function snapshotChannels(guild) {
  try {
    const guildId = guild.id;
    const channels = [];
    
    for (const [, channel] of guild.channels.cache) {
      const data = {
        id: channel.id,
        name: channel.name,
        type: channel.type,
        topic: channel.topic,
        nsfw: channel.nsfw,
        parent: channel.parent?.id,
        position: channel.position,
        permissionOverwrites: channel.permissionOverwrites.cache.map(po => ({
          id: po.id,
          type: po.type,
          allow: po.allow.bitfield.toString(),
          deny: po.deny.bitfield.toString(),
        })),
        bitrate: channel.bitrate,
        userLimit: channel.userLimit,
        rtcRegion: channel.rtcRegion,
      };
      channels.push(data);
    }
    
    const all = _readAll(CHANNEL_SNAPSHOT_FILE);
    all[guildId] = {
      channels,
      ts: Date.now(),
    };
    _writeAll(all, CHANNEL_SNAPSHOT_FILE);
    return true;
  } catch (e) {
    const logger = require('../utils/logger');
    logger.error('RoleSnapshots:ChannelSnapshot', e, null);
    return false;
  }
}

async function restoreChannels(guild) {
  try {
    const all = _readAll(CHANNEL_SNAPSHOT_FILE);
    const entry = all[guild.id];
    if (!entry || !entry.channels) return { success: false, created: 0, failed: 0 };
    
    let created = 0, failed = 0;
    
    // Mevcut kanalları kontrol et - sadece silinen kanalları geri yükle
    const existingChannelIds = new Set(guild.channels.cache.map(ch => ch.id));
    
    for (const chData of entry.channels) {
      // Eğer kanal hala varsa atla
      if (existingChannelIds.has(chData.id)) {
        continue;
      }
      
      try {
        // Kanalı yeniden oluştur
        const channel = await guild.channels.create({
          name: chData.name,
          type: chData.type,
          topic: chData.topic || undefined,
          nsfw: chData.nsfw || false,
          parent: chData.parent && guild.channels.cache.has(chData.parent) ? chData.parent : null,
          position: chData.position || undefined,
          bitrate: chData.bitrate || undefined,
          userLimit: chData.userLimit || undefined,
          rtcRegion: chData.rtcRegion || undefined,
        });
        
        // Permission overwrite'ları kopyala
        for (const po of chData.permissionOverwrites || []) {
          try {
            if (guild.roles.cache.has(po.id) || guild.members.cache.has(po.id)) {
              await channel.permissionOverwrites.create(po.id, {
                allow: BigInt(po.allow || '0'),
                deny: BigInt(po.deny || '0'),
              });
            }
          } catch (e) {
            // Permission overwrite hatasını görmezden gel
          }
        }
        
        created++;
      } catch (e) {
        failed++;
        const logger = require('../utils/logger');
        logger.error('RoleSnapshots:ChannelRestore:Create', e, null);
      }
    }
    
    return { success: true, created, failed };
  } catch (e) {
    const logger = require('../utils/logger');
    logger.error('RoleSnapshots:ChannelRestore', e, null);
    return { success: false, created: 0, failed: 0 };
  }
}

// --- GUILD SNAPSHOT'LARI ---
async function snapshotGuild(guild) {
  try {
    const guildId = guild.id;
    const data = {
      name: guild.name,
      icon: guild.iconURL(),
      banner: guild.bannerURL(),
      description: guild.description,
      // region: guild.region, // Deprecated in Discord.js v14
      preferredLocale: guild.preferredLocale,
      verificationLevel: guild.verificationLevel,
      defaultMessageNotifications: guild.defaultMessageNotifications,
      explicitContentFilter: guild.explicitContentFilter,
      afkChannel: guild.afkChannel?.id,
      afkTimeout: guild.afkTimeout,
      systemChannel: guild.systemChannel?.id,
      systemChannelFlags: guild.systemChannelFlags?.bitfield.toString(),
    };
    
    const all = _readAll(GUILD_SNAPSHOT_FILE);
    all[guildId] = {
      data,
      ts: Date.now(),
    };
    _writeAll(all, GUILD_SNAPSHOT_FILE);
    return true;
  } catch (e) {
    const logger = require('../utils/logger');
    logger.error('RoleSnapshots:GuildSnapshot', e, null);
    return false;
  }
}

async function restoreGuild(guild) {
  try {
    const all = _readAll(GUILD_SNAPSHOT_FILE);
    const entry = all[guild.id];
    if (!entry || !entry.data) return false;
    
    const data = entry.data;
    
    // Guild ayarlarını geri yükle
    const editData = {
      name: data.name,
      verificationLevel: data.verificationLevel,
      defaultMessageNotifications: data.defaultMessageNotifications,
      explicitContentFilter: data.explicitContentFilter,
      afkTimeout: data.afkTimeout,
      preferredLocale: data.preferredLocale,
    };
    
    await guild.edit(editData).catch(() => null);
    return true;
  } catch (e) {
    const logger = require('../utils/logger');
    logger.error('RoleSnapshots:GuildRestore', e, null);
    return false;
  }
}

// --- SUNUCU ROLLERİ SNAPSHOT'LARI ---
async function snapshotServerRoles(guild) {
  try {
    const guildId = guild.id;
    const roles = [];
    
    for (const [, role] of guild.roles.cache) {
      // @everyone ve managed rolleri hariç tut
      if (role.id === guild.id || role.managed) continue;
      
      const data = {
        id: role.id,
        name: role.name,
        color: role.color,
        hoist: role.hoist,
        position: role.position,
        permissions: role.permissions?.bitfield?.toString() || '0',
        mentionable: role.mentionable,
        icon: role.icon || null,
        unicodeEmoji: role.unicodeEmoji || null,
      };
      roles.push(data);
    }
    
    const all = _readAll(SERVER_ROLES_SNAPSHOT_FILE);
    all[guildId] = {
      roles,
      ts: Date.now(),
    };
    _writeAll(all, SERVER_ROLES_SNAPSHOT_FILE);
    return true;
  } catch (e) {
    const logger = require('../utils/logger');
    logger.error('RoleSnapshots:ServerRolesSnapshot', e, null);
    return false;
  }
}

async function restoreServerRoles(guild) {
  try {
    const all = _readAll(SERVER_ROLES_SNAPSHOT_FILE);
    const entry = all[guild.id];
    if (!entry || !entry.roles) return { success: false, restored: 0, failed: 0 };
    
    let restored = 0, failed = 0;
    
    // Mevcut rolleri kontrol et - sadece silinen rolleri geri yükle
    const existingRoleIds = new Set(guild.roles.cache.map(r => r.id));
    
    for (const roleData of entry.roles) {
      // Eğer rol hala varsa atla
      if (existingRoleIds.has(roleData.id)) {
        continue;
      }
      
      try {
        // Rolü yeniden oluştur
        const role = await guild.roles.create({
          name: roleData.name,
          color: roleData.color || undefined,
          hoist: roleData.hoist || false,
          permissions: roleData.permissions ? BigInt(roleData.permissions) : 0n,
          mentionable: roleData.mentionable || false,
          icon: roleData.icon || undefined,
          unicodeEmoji: roleData.unicodeEmoji || undefined,
        });
        
        // Pozisyonu ayarla (eğer mümkünse)
        if (Number.isFinite(roleData.position) && roleData.position > 0) {
          try {
            await role.setPosition(roleData.position).catch(() => {});
          } catch (e) {
            // Pozisyon ayarlama hatasını görmezden gel
          }
        }
        
        restored++;
      } catch (e) {
        failed++;
        const logger = require('../utils/logger');
        logger.error('RoleSnapshots:ServerRolesRestore:Create', e, null);
      }
    }
    
    return { success: true, restored, failed };
  } catch (e) {
    const logger = require('../utils/logger');
    logger.error('RoleSnapshots:ServerRolesRestore', e, null);
    return { success: false, restored: 0, failed: 0 };
  }
}

module.exports = {
  snapshotRoles,
  restoreRoles,
  snapshotChannels,
  restoreChannels,
  snapshotGuild,
  restoreGuild,
  snapshotServerRoles,
  restoreServerRoles,
};
