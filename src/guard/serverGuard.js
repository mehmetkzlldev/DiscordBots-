// src/guard/serverGuard.js
const {
  AuditLogEvent,
  PermissionFlagsBits,
  EmbedBuilder,
  ChannelType,
  OverwriteType,
  Colors,
} = require('discord.js');

const {
  LOG_CHANNELS,
  ROLES = {},
  UNDERWORLD_ROLE_ID,
  // İsteğe bağlı: saldırı anında kısa süreli kilit (herkesten kritik yetkileri al)
  LOCKDOWN_SECONDS = 300,          // 0 yaparsan devre dışı
  BOT_OWNER_ID = null,
} = require('../config/constants');

const GuardWhitelist = require('../db/models/GuardWhitelist');
const logger = require('../utils/logger'); // <-- ekledim

// Opsiyonel allowlist yöneticisi
let allowlistMgr = null;
try { ({ allowlistMgr } = require('./allowlist')); } catch { /* opsiyonel */ }

// ===== Ayarlar =====
const AUDIT_WAIT_MS   = 350;        // audit log yazımı için kısa bekleme
const AUDIT_WINDOW_MS = 15_000;     // tazelik penceresi
const RESTORE_TTL_MS  = 60 * 60 * 1000;
const THROTTLE_MS     = 1_500;      // aynı hedefte anti-loop
const LOCKDOWN_KEYS   = [
  PermissionFlagsBits.ManageChannels,
  PermissionFlagsBits.ManageRoles,
  PermissionFlagsBits.BanMembers,
  PermissionFlagsBits.KickMembers,
  PermissionFlagsBits.ManageWebhooks,
];

// ===== Dahili durum =====
const backups = new Map(); // key: `channel:<id>` | `role:<id>`  => data
const restoreLocks = new Map(); // key: `${guildId}:${targetId}` -> ts
const guildConfigsCache = new Map(); // guildId -> config (from web panel updates)
function now() { return Date.now(); }
function keyOf(gid, tid) { return `${gid}:${tid}`; }
function isThrottled(gid, tid) { return (now() - (restoreLocks.get(keyOf(gid, tid)) || 0)) < THROTTLE_MS; }
function touch(gid, tid) { restoreLocks.set(keyOf(gid, tid), now()); }

function meHas(guild, ...perms) {
  const me = guild?.members?.me;
  return !!(me && perms.every(p => me.permissions.has(p)));
}
function canModerate(me, target) {
  if (!me || !target) return false;
  if (target.id === target.guild.ownerId) return false; // Discord kuralı: owner’a işlem YOK
  const meTop = me.roles.highest?.position ?? 0;
  const tgTop = target.roles.highest?.position ?? 10_000_000;
  return meTop > tgTop;
}

/* ===================== WHITELIST ===================== */
// Korumalı kullanıcılar için constants
let PROTECTED_USER_IDS = [];
let GUARD_SETTINGS = { alwaysProtect: true };

try {
  const constants = require('./constants');
  PROTECTED_USER_IDS = constants.PROTECTED_USER_IDS || [];
  GUARD_SETTINGS = constants.GUARD_SETTINGS || { alwaysProtect: true };
} catch (e) { /* varsayılan değerleri kullan */ }

// Bot sahibi kontrolü - her yerde kullanılacak
function isBotOwner(userId) {
  try {
    if (!BOT_OWNER_ID) return false;
    // Array kontrolü (birden fazla owner olabilir)
    if (Array.isArray(BOT_OWNER_ID)) {
      return BOT_OWNER_ID.some(id => String(userId) === String(id));
    }
    return String(userId) === String(BOT_OWNER_ID);
  } catch {
    return false;
  }
}

async function isWhitelisted(guildId, userId, actionKey = 'all') {
  // Bot sahibi her zaman muaf - ÖNCE BU KONTROL
  if (isBotOwner(userId)) return true;

  // Önce korumalı ID kontrolü
  if (GUARD_SETTINGS.alwaysProtect && PROTECTED_USER_IDS.includes(String(userId))) {
    return true;
  }

  try {
    if (GuardWhitelist?.isWhitelisted) {
      return !!(await GuardWhitelist.isWhitelisted(guildId, userId, actionKey));
    }
    const doc = await GuardWhitelist.findOne({
      guildId,
      userId,
      $or: [{ [`permissions.${actionKey}`]: true }, { 'permissions.all': true }]
    }).lean().exec();
    if (doc) return true;
  } catch {}
  try {
    if (allowlistMgr) {
      const r = await allowlistMgr.isAllowed({ guildId, userId, roleIds: [], isBot: false });
      if (r?.ok) return true;
    }
  } catch {}
  return false;
}

/* ===================== AUDIT ===================== */
async function findExecutor(guild, targetId, eventType) {
  try {
    if (!meHas(guild, PermissionFlagsBits.ViewAuditLog)) return null;
    await new Promise(r => setTimeout(r, AUDIT_WAIT_MS));
    const logs = await guild.fetchAuditLogs({ type: eventType, limit: 6 }).catch(() => null);
    if (!logs?.entries?.size) return null;
    const t0 = now();
    for (const [, entry] of logs.entries) {
      const fresh = t0 - (entry?.createdTimestamp || 0) < AUDIT_WINDOW_MS;
      const okTarget = entry?.target?.id === targetId;
      if (fresh && okTarget) return entry.executor ?? null;
    }
    // fallback: en taze kayıt (hedef eşleşmese de)
    const first = logs.entries.first();
    if (first && (t0 - (first.createdTimestamp || 0) < AUDIT_WINDOW_MS)) {
      return first.executor ?? null;
    }
  } catch {}
  return null;
}

/* ===================== LOG ===================== */
function logChannel(guild) {
  const id = LOG_CHANNELS?.GUARD_LOG || LOG_CHANNELS?.BOT_LOG;
  if (!id) return null;
  return guild.channels.cache.get(id) || null;
}
async function sendAlert(guild, embed) {
  try {
    const ch = logChannel(guild) || await guild.channels.fetch(LOG_CHANNELS?.GUARD_LOG).catch(() => null);
    if (ch) await ch.send({ embeds: [embed] }).catch(() => {});
  } catch {}
}
function buildEmbed(title, lines, color = Colors.Red) {
  const embed = new EmbedBuilder()
    .setTitle(title)
    .setColor(color)
    .setDescription(lines.join('\n'))
    .setTimestamp();
  return embed;
}

/* ===================== LOCKDOWN (acil fren) ===================== */
const activeLockdowns = new Map(); // guildId -> timeout
async function startLockdown(guild, seconds = Number(LOCKDOWN_SECONDS || 0)) {
  // If seconds not provided, check guild-specific config cache, then default
  try {
    if (!seconds) {
      const cfg = guildConfigsCache.get(guild.id);
      const secFromCfg = cfg?.guard?.punish?.timeoutMs ? Math.floor(Number(cfg.guard.punish.timeoutMs) / 1000) : 0;
      seconds = secFromCfg || Number(LOCKDOWN_SECONDS || 0);
    }
  } catch {}
  if (!seconds) return false;
  try {
    const everyone = guild.roles.everyone;
    if (!everyone?.editable) return false;

    // Yetkileri geçici olarak kıs
    const denyBits = LOCKDOWN_KEYS.reduce((acc, p) => acc | BigInt(p), 0n);
    const cur = everyone.permissions.bitfield;
    const newBits = (BigInt(cur) & ~denyBits); // belirlenen yetkileri herkesden al
    if (newBits !== BigInt(cur)) {
      await everyone.setPermissions(newBits, 'Guard Lockdown').catch(() => {});
    }

    if (!activeLockdowns.has(guild.id)) {
      const t = setTimeout(() => activeLockdowns.delete(guild.id), seconds * 1000);
      activeLockdowns.set(guild.id, t);
    }

    await sendAlert(guild, buildEmbed(
      '🚨 Guard: Lockdown Etkin',
      [
        `Sunucu kritik yetkiler **${seconds} sn** boyunca sınırlandı.`,
        `Owner bile olsa saldırı devam ederse olay kayda geçecek.`
      ],
      Colors.Red
    ));
    return true;
  } catch { return false; }
}

/* ===================== UNDERWORLD + CEZA ===================== */
async function safeGiveUnderworld(guild, member) {
  const uwId = UNDERWORLD_ROLE_ID || ROLES?.UNDERWORLD;
  if (!uwId) return;
  try {
    const me = guild.members.me;
    const r = guild.roles.cache.get(uwId) || await guild.roles.fetch(uwId).catch(() => null);
    if (!me || !r || !r.editable) return;
    if (member.roles.cache.has(uwId)) return;
    if (!canModerate(me, member)) return; // hiyerarşi
    await member.roles.add(r, 'Guard: Underworld rolü verildi').catch(() => {});
  } catch {}
}

async function punishMember(guild, userId, reason) {
  try {
    // Bot sahibi kontrolü - EN ÖNCE
    if (isBotOwner(userId)) {
      await sendAlert(guild, buildEmbed(
        '⚠️ Guard: Bot Sahibi Koruması',
        [
          `Bot sahibi korumalı olduğu için ceza uygulanmadı.`,
          `Hedef: <@${userId}>`,
          `Sebep: ${reason}`
        ],
        Colors.Yellow
      ));
      return false;
    }

    const member = await guild.members.fetch(userId).catch(() => null);
    if (!member) return false;

    const me = guild.members.me;
    const canAct = canModerate(me, member);

    // whitelist ise hiç dokunma
    const wh = await isWhitelisted(guild.id, member.id, 'all');
    if (wh) return false;

    if (canAct) {
      const removable = member.roles.cache.filter(r =>
        r.id !== guild.id && r.editable && !r.managed && (r.position < me.roles.highest.position)
      );
      if (removable.size) await member.roles.remove(removable, reason).catch(() => {});
      await safeGiveUnderworld(guild, member);
      try {
        await member.send(
          `⚠️ Guard tarafından cezalandırıldın.\nSebep: ${reason}\n` +
          `İşlem: Tüm rollerin sıfırlandı${UNDERWORLD_ROLE_ID || ROLES?.UNDERWORLD ? ' + Underworld verildi' : ''}.`
        ).catch(() => {});
      } catch {}
      return true;
    } else {
      // Hiyerarşi/owner engeli → Lockdown tetikle
      await startLockdown(guild);
      await sendAlert(guild, buildEmbed(
        '🛡️ Guard: Ceza Uygulanamadı (Hiyerarşi)',
        [
          `Hedef: ${member.user.tag} (\`${member.id}\`)`,
          `Sebep: ${reason}`,
          `Eylem: **Lockdown** başlatıldı; değişiklikler geri alındı.`
        ],
        Colors.Yellow
      ));
      return false;
    }
  } catch {}
  return false;
}

/* ===================== BACKUP / RESTORE ===================== */
function backupChannel(ch) {
  try {
    if (!ch?.id || !ch?.guildId) return;
    const k = `channel:${ch.id}`;
    const base = {
      id: ch.id,
      guildId: ch.guildId,
      name: ch.name || 'unnamed-channel',
      type: ch.type ?? ChannelType.GuildText,
      topic: ch.topic ?? null,
      nsfw: !!ch.nsfw,
      parentId: ch.parentId ?? null,
      position: Number.isFinite(ch.position) ? ch.position : null,
      rateLimitPerUser: ch.rateLimitPerUser ?? 0,
      overwrites: ch.permissionOverwrites?.cache?.map(ow => ({
        id: ow.id,
        type: ow.type ?? OverwriteType.Role,
        allow: ow.allow?.bitfield?.toString() || '0',
        deny: ow.deny?.bitfield?.toString() || '0'
      })) || []
    };
    if (ch.type === ChannelType.GuildVoice || ch.type === ChannelType.GuildStageVoice) {
      base.bitrate = ch.bitrate ?? null;
      base.userLimit = ch.userLimit ?? null;
    }
    backups.set(k, base);
    setTimeout(() => backups.delete(k), RESTORE_TTL_MS);
  } catch (err) {
    logger.warn('ServerGuard:BackupChannel', `Kanal yedekleme hatası: ${err.message}`, null);
  }
}
function backupRole(role) {
  try {
    if (!role?.id || !role?.guild?.id) return;
    const k = `role:${role.id}`;
    backups.set(k, {
      id: role.id,
      guildId: role.guild.id,
      name: role.name || 'unnamed-role',
      color: role.color ?? 0,
      hoist: !!role.hoist,
      position: Number.isFinite(role.position) ? role.position : 0,
      permissions: role.permissions?.bitfield?.toString() ?? '0',
      mentionable: !!role.mentionable,
      icon: role.icon ?? null,
      unicodeEmoji: role.unicodeEmoji ?? null,
      managed: !!role.managed,
    });
    setTimeout(() => backups.delete(k), RESTORE_TTL_MS);
  } catch (err) {
    logger.warn('ServerGuard:BackupRole', `Rol yedekleme hatası: ${err.message}`, null);
  }
}
async function restoreChannel(guild, oldChannel) {
  const data = backups.get(`channel:${oldChannel.id}`);
  if (!data) {
    logger.warn('ServerGuard:RestoreChannel', `Backup bulunamadı, channelId: ${oldChannel.id}`, null);
    return null;
  }
  try {
    // Eğer kanal zaten varsa atla
    const existingChannel = guild.channels.cache.find(c => c.name === data.name && c.type === data.type);
    if (existingChannel) {
      logger.info('ServerGuard:RestoreChannel', `Kanal zaten mevcut: ${data.name}`, null);
      return existingChannel;
    }

    const opts = {
      name: data.name || 'restored-channel',
      type: data.type ?? ChannelType.GuildText,
      topic: data.topic ?? undefined,
      nsfw: !!data.nsfw,
      parent: data.parentId && guild.channels.cache.has(data.parentId) ? data.parentId : undefined,
      rateLimitPerUser: data.rateLimitPerUser ?? 0,
      permissionOverwrites: (data.overwrites || []).map(ow => ({
        id: ow.id,
        type: ow.type ?? OverwriteType.Role,
        allow: ow.allow ? BigInt(ow.allow) : 0n,
        deny:  ow.deny  ? BigInt(ow.deny)  : 0n
      }))
    };
    if (opts.type === ChannelType.GuildVoice || opts.type === ChannelType.GuildStageVoice) {
      if (data.bitrate)   opts.bitrate = data.bitrate;
      if (data.userLimit) opts.userLimit = data.userLimit;
    }
    const created = await guild.channels.create(opts).catch((err) => {
      logger.error('ServerGuard:RestoreChannel:Create', `Kanal oluşturma hatası: ${err.message}`, null);
      return null;
    });
    if (created && Number.isFinite(data.position)) {
      await created.setPosition(data.position).catch((err) => {
        logger.warn('ServerGuard:RestoreChannel:Position', `Pozisyon ayarlama hatası: ${err.message}`, null);
      });
    }
    return created;
  } catch (err) {
    logger.error('ServerGuard:RestoreChannel', `Genel hata: ${err.message}`, null);
    return null;
  }
}
async function restoreRole(guild, oldRole) {
  const data = backups.get(`role:${oldRole.id}`);
  if (!data) {
    logger.warn(`[RESTORE] restoreRole: Backup bulunamadı, roleId: ${oldRole.id}`, null);
    return null;
  }
  try {
    if (data.managed) {
      logger.warn(`[RESTORE] restoreRole: Managed rol geri yüklenemez, roleId: ${oldRole.id}`, null);
      return null; // managed rol yeniden oluşturulamaz
    }
    
    logger.info(`[RESTORE] restoreRole: Rol oluşturuluyor, name: ${data.name}, id: ${oldRole.id}`, null);
    
    const created = await guild.roles.create({
      name: data.name || 'restored-role',
      color: data.color ?? undefined,
      hoist: !!data.hoist,
      permissions: data.permissions ? BigInt(data.permissions) : 0n,
      mentionable: !!data.mentionable,
      icon: data.icon ?? undefined,
      unicodeEmoji: data.unicodeEmoji ?? undefined
    }).catch((err) => {
      logger.error(`[RESTORE] restoreRole: Rol oluşturma hatası, name: ${data.name}`, err, null);
      return null;
    });
    
    if (created && Number.isFinite(data.position)) {
      await created.setPosition(data.position).catch((err) => {
        logger.warn(`[RESTORE] restoreRole: Pozisyon ayarlama hatası, name: ${data.name}`, err, null);
      });
    }
    
    if (created) {
      logger.info(`[RESTORE] restoreRole: Rol başarıyla oluşturuldu, name: ${created.name}, id: ${created.id}`, null);
    }
    
    return created;
  } catch (err) {
    logger.error(`[RESTORE] restoreRole: Genel hata, roleId: ${oldRole.id}`, err, null);
    return null;
  }
}

/**
 * Tüm rolleri (managed ve @everyone hariç) yedekler.
 * .rollerisil gibi komutlar çağırabilir.
 */
async function backupAllRoles(guild) {
  try {
    if (!guild) return 0;

    const roles = guild.roles.cache.filter(role =>
      !role.managed && role.id !== guild.id
    );

    for (const role of roles.values()) {
      backupRole(role);
    }

    return roles.size;
  } catch {
    return 0;
  }
}

/**
 * Son 1 saat içinde silinen rolleri geri yükler.
 * .restore-roles gibi komutlar burayı kullanabilir.
 */
async function restoreDeletedRoles(guild) {
  const result = { restored: 0, failed: 0 };
  try {
    if (!guild) return result;

    let totalBackups = 0;
    let matchingBackups = 0;
    
    for (const [key, data] of backups.entries()) {
      if (!key.startsWith('role:')) continue;
      totalBackups++;
      if (String(data.guildId) !== String(guild.id)) continue;
      matchingBackups++;

      // aynı ID'ye sahip rol hâlâ varsa atla
      if (guild.roles.cache.has(data.id)) continue;

      const oldRef = { id: data.id };
      const newRole = await restoreRole(guild, oldRef);
      if (newRole) result.restored++;
      else result.failed++;
    }
    
    logger.info(`[RESTORE] restoreDeletedRoles: Toplam backup: ${totalBackups}, Bu sunucu için: ${matchingBackups}, Geri yüklenen: ${result.restored}, Başarısız: ${result.failed}`, null);
  } catch (e) {
    logger.error('[RESTORE] restoreDeletedRoles hatası', e, null);
  }
  return result;
}

/* ===================== API ===================== */
module.exports = {
  // Bot sahibi kontrolü export et
  isBotOwner,
  checkPermissions(guild) {
    return meHas(
      guild,
      PermissionFlagsBits.ViewAuditLog,
      PermissionFlagsBits.ManageChannels,
      PermissionFlagsBits.ManageRoles,
      PermissionFlagsBits.ModerateMembers
    );
  },

  // BURASI ÖNEMLİ: komutların çağıracağı fonksiyonlar
  backupAllRoles,
  restoreDeletedRoles,

  /* -------- Channel Create -------- */
  async onChannelCreate(channel) {
    try {
      const guild = channel?.guild;
      if (!guild || !this.checkPermissions(guild)) return;
      backupChannel(channel);

      if (isThrottled(guild.id, channel.id)) return;
      touch(guild.id, channel.id);

      const exec = await findExecutor(guild, channel.id, AuditLogEvent.ChannelCreate);
      if (!exec) return;
      
      // Bot sahibi kontrolü - EN ÖNCE
      if (isBotOwner(exec.id)) {
        await sendAlert(guild, buildEmbed(
          '✅ Guard: Bot Sahibi İşlemi',
          [
            `Bot sahibi kanal oluşturdu: \`${channel.name}\``,
            `Yürütücü: ${exec.tag} (\`${exec.id}\`)`,
            `İşlem: İzin verildi (bot sahibi korumalı)`
          ],
          Colors.Green
        ));
        return;
      }
      
      if (await isWhitelisted(guild.id, exec.id, 'channelCreate')) return;

      const punished = await punishMember(guild, exec.id, 'Guard: İzinsiz kanal oluşturma');
      await channel.delete('Guard: İzinsiz kanal oluşturma').catch(() => {}); // her hâlükârda sil

      if (punished === false) await startLockdown(guild);

      const embed = buildEmbed(
        '🛡️ Guard: İzinsiz Kanal Oluşturma',
        [
          `• Yürütücü: ${exec.tag} (\`${exec.id}\`)`,
          `• Kanal: \`${channel.name}\``,
          `• İşlem: Kanal silindi${punished ? ', saldırgan cezalandırıldı' : ', ceza uygulanamadı (hiyerarşi) → lockdown'}.`
        ],
        Colors.Orange
      );
      embed.setThumbnail(guild.iconURL({ dynamic: true }));
      embed.addFields([
        { name: '📝 Kanal Tipi', value: channel.type === 0 ? 'Metin' : channel.type === 2 ? 'Ses' : channel.type === 4 ? 'Kategori' : `Tip ${channel.type}`, inline: true },
        { name: '🆔 Kanal ID', value: `\`${channel.id}\``, inline: true }
      ]);
      await sendAlert(guild, embed);
    } catch {}
  },

  /* -------- Channel Delete -------- */
  async onChannelDelete(channel) {
    try {
      const guild = channel?.guild;
      if (!guild || !this.checkPermissions(guild)) return;
      backupChannel(channel);

      if (isThrottled(guild.id, channel.id)) return;
      touch(guild.id, channel.id);

      const exec = await findExecutor(guild, channel.id, AuditLogEvent.ChannelDelete);
      if (!exec) return;
      
      // Bot sahibi kontrolü - EN ÖNCE
      if (isBotOwner(exec.id)) {
        await sendAlert(guild, buildEmbed(
          '✅ Guard: Bot Sahibi İşlemi',
          [
            `Bot sahibi kanal sildi: \`${channel.name}\``,
            `Yürütücü: ${exec.tag} (\`${exec.id}\`)`,
            `İşlem: İzin verildi (bot sahibi korumalı)`
          ],
          Colors.Green
        ));
        return;
      }
      
      if (await isWhitelisted(guild.id, exec.id, 'channelDelete')) return;

      const punished = await punishMember(guild, exec.id, 'Guard: İzinsiz kanal silme');
      const restored = await restoreChannel(guild, channel);

      if (punished === false) await startLockdown(guild);

      const embed = buildEmbed(
        '🛡️ Guard: İzinsiz Kanal Silme',
        [
          `• Yürütücü: ${exec.tag} (\`${exec.id}\`)`,
          `• Silinen: \`${channel.name}\``,
          `• İşlem: Kanal geri açıldı ${restored ? `(\`${restored.name}\`)` : '(başarısız)'}, ` +
          (punished ? 'saldırgan cezalandırıldı.' : 'ceza uygulanamadı (hiyerarşi) → lockdown.')
        ],
        Colors.Orange
      );
      embed.setThumbnail(guild.iconURL({ dynamic: true }));
      embed.addFields([
        { name: '📝 Kanal Tipi', value: channel.type === 0 ? 'Metin' : channel.type === 2 ? 'Ses' : channel.type === 4 ? 'Kategori' : `Tip ${channel.type}`, inline: true },
        { name: '🔄 Restore Durumu', value: restored ? '✅ Başarılı' : '❌ Başarısız', inline: true },
        { name: '⚖️ Ceza Durumu', value: punished ? '✅ Uygulandı' : '❌ Uygulanamadı', inline: true }
      ]);
      await sendAlert(guild, embed);
    } catch {}
  },

  /* -------- Role Create -------- */
  async onRoleCreate(role) {
    try {
      const guild = role?.guild;
      if (!guild || !this.checkPermissions(guild)) return;
      backupRole(role);

      if (isThrottled(guild.id, role.id)) return;
      touch(guild.id, role.id);

      const exec = await findExecutor(guild, role.id, AuditLogEvent.RoleCreate);
      if (!exec) return;
      
      // Bot sahibi kontrolü - EN ÖNCE
      if (isBotOwner(exec.id)) {
        await sendAlert(guild, buildEmbed(
          '✅ Guard: Bot Sahibi İşlemi',
          [
            `Bot sahibi rol oluşturdu: \`${role.name}\``,
            `Yürütücü: ${exec.tag} (\`${exec.id}\`)`,
            `İşlem: İzin verildi (bot sahibi korumalı)`
          ],
          Colors.Green
        ));
        return;
      }
      
      if (await isWhitelisted(guild.id, exec.id, 'roleCreate')) return;

      const punished = await punishMember(guild, exec.id, 'Guard: İzinsiz rol oluşturma');
      await role.delete('Guard: İzinsiz rol oluşturma').catch(() => {});

      if (punished === false) await startLockdown(guild);

      const embed = buildEmbed(
        '🛡️ Guard: İzinsiz Rol Oluşturma',
        [
          `• Yürütücü: ${exec.tag} (\`${exec.id}\`)`,
          `• Rol: \`${role.name}\``,
          `• İşlem: Rol silindi${punished ? ', saldırgan cezalandırıldı' : ', ceza uygulanamadı (hiyerarşi) → lockdown'}.`
        ],
        Colors.Orange
      );
      embed.setThumbnail(guild.iconURL({ dynamic: true }));
      embed.addFields([
        { name: '🎨 Rol Rengi', value: role.color ? `#${role.color.toString(16).padStart(6, '0')}` : 'Varsayılan', inline: true },
        { name: '📍 Pozisyon', value: `${role.position}`, inline: true },
        { name: '⚖️ Ceza Durumu', value: punished ? '✅ Uygulandı' : '❌ Uygulanamadı', inline: true }
      ]);
      await sendAlert(guild, embed);
    } catch {}
  },

  /* -------- Role Delete -------- */
  async onRoleDelete(role) {
    try {
      const guild = role?.guild;
      if (!guild || !this.checkPermissions(guild)) return;
      backupRole(role);

      if (isThrottled(guild.id, role.id)) return;
      touch(guild.id, role.id);

      const exec = await findExecutor(guild, role.id, AuditLogEvent.RoleDelete);
      if (!exec) return;
      
      // Bot sahibi kontrolü - EN ÖNCE
      if (isBotOwner(exec.id)) {
        await sendAlert(guild, buildEmbed(
          '✅ Guard: Bot Sahibi İşlemi',
          [
            `Bot sahibi rol sildi: \`${role.name}\``,
            `Yürütücü: ${exec.tag} (\`${exec.id}\`)`,
            `İşlem: İzin verildi (bot sahibi korumalı)`
          ],
          Colors.Green
        ));
        return;
      }
      
      if (await isWhitelisted(guild.id, exec.id, 'roleDelete')) return;

      const punished = await punishMember(guild, exec.id, 'Guard: İzinsiz rol silme');
      const restored = await restoreRole(guild, role);

      if (punished === false) await startLockdown(guild);

      const embed = buildEmbed(
        '🛡️ Guard: İzinsiz Rol Silme',
        [
          `• Yürütücü: ${exec.tag} (\`${exec.id}\`)`,
          `• Silinen: \`${role.name}\``,
          `• İşlem: Rol geri oluşturuldu ${restored ? `(\`${restored.name}\`)` : '(başarısız)'}, ` +
          (punished ? 'saldırgan cezalandırıldı.' : 'ceza uygulanamadı (hiyerarşi) → lockdown.')
        ],
        Colors.Orange
      );
      embed.setThumbnail(guild.iconURL({ dynamic: true }));
      embed.addFields([
        { name: '🎨 Rol Rengi', value: role.color ? `#${role.color.toString(16).padStart(6, '0')}` : 'Varsayılan', inline: true },
        { name: '🔄 Restore Durumu', value: restored ? '✅ Başarılı' : '❌ Başarısız', inline: true },
        { name: '⚖️ Ceza Durumu', value: punished ? '✅ Uygulandı' : '❌ Uygulanamadı', inline: true }
      ]);
      await sendAlert(guild, embed);
    } catch {}
  },

  /* -------- Ban Add -------- */
  async onGuildBanAdd(ban) {
    try {
      const guild = ban?.guild;
      const user  = ban?.user;
      if (!guild || !user || !this.checkPermissions(guild)) return;

      if (isThrottled(guild.id, user.id)) return;
      touch(guild.id, user.id);

      const exec = await findExecutor(guild, user.id, AuditLogEvent.MemberBanAdd);
      if (!exec) return;
      
      // Bot sahibi kontrolü - EN ÖNCE
      if (isBotOwner(exec.id)) {
        await sendAlert(guild, buildEmbed(
          '✅ Guard: Bot Sahibi İşlemi',
          [
            `Bot sahibi ban attı: ${user.tag}`,
            `Yürütücü: ${exec.tag} (\`${exec.id}\`)`,
            `İşlem: İzin verildi (bot sahibi korumalı)`
          ],
          Colors.Green
        ));
        return;
      }
      
      if (await isWhitelisted(guild.id, exec.id, 'memberBanAdd')) return;

      const punished = await punishMember(guild, exec.id, 'Guard: İzinsiz ban');
      await guild.members.unban(user.id, 'Guard: İzinsiz ban geri alındı').catch(() => {});

      if (punished === false) await startLockdown(guild);

      const embed = buildEmbed(
        '🛡️ Guard: İzinsiz Ban',
        [
          `• Yürütücü: ${exec.tag} (\`${exec.id}\`)`,
          `• Banlanan: ${user.tag} (\`${user.id}\`)`,
          `• İşlem: Ban kaldırıldı${punished ? ', saldırgan cezalandırıldı' : ', ceza uygulanamadı (hiyerarşi) → lockdown'}.`
        ],
        Colors.Orange
      );
      embed.setThumbnail(user.displayAvatarURL({ dynamic: true }));
      embed.addFields([
        { name: '👤 Banlanan Kullanıcı', value: `${user.tag}\n\`${user.id}\``, inline: true },
        { name: '⚖️ Ceza Durumu', value: punished ? '✅ Uygulandı' : '❌ Uygulanamadı', inline: true }
      ]);
      await sendAlert(guild, embed);
    } catch {}
  },

  /* -------- Webhook Create -------- */
  async onWebhookCreate(webhook) {
    try {
      const guild = webhook?.guild;
      if (!guild || !this.checkPermissions(guild)) return;

      if (isThrottled(guild.id, webhook.id)) return;
      touch(guild.id, webhook.id);

      const exec = await findExecutor(guild, webhook.id, AuditLogEvent.WebhookCreate);
      if (!exec) return;
      
      // Bot sahibi kontrolü - EN ÖNCE
      if (isBotOwner(exec.id)) {
        await sendAlert(guild, buildEmbed(
          '✅ Guard: Bot Sahibi İşlemi',
          [
            `Bot sahibi webhook oluşturdu: \`${webhook.name}\``,
            `Yürütücü: ${exec.tag} (\`${exec.id}\`)`,
            `İşlem: İzin verildi (bot sahibi korumalı)`
          ],
          Colors.Green
        ));
        return;
      }
      
      if (await isWhitelisted(guild.id, exec.id, 'webhookCreate')) return;

      await webhook.delete('Guard: İzinsiz webhook oluşturma').catch(() => {});
      const punished = await punishMember(guild, exec.id, 'Guard: İzinsiz webhook oluşturma');

      if (punished === false) await startLockdown(guild);

      const embed = buildEmbed(
        '🛡️ Guard: İzinsiz Webhook',
        [
          `• Yürütücü: ${exec.tag} (\`${exec.id}\`)`,
          `• Webhook: \`${webhook.name}\``,
          `• İşlem: Webhook silindi${punished ? ', saldırgan cezalandırıldı' : ', ceza uygulanamadı (hiyerarşi) → lockdown'}.`
        ],
        Colors.Orange
      );
      embed.setThumbnail(guild.iconURL({ dynamic: true }));
      embed.addFields([
        { name: '🔗 Webhook', value: `\`${webhook.name}\`\nID: \`${webhook.id}\``, inline: true },
        { name: '📝 Kanal', value: webhook.channel ? `<#${webhook.channel.id}>` : 'Bilinmiyor', inline: true },
        { name: '⚖️ Ceza Durumu', value: punished ? '✅ Uygulandı' : '❌ Uygulanamadı', inline: true }
      ]);
      await sendAlert(guild, embed);
    } catch {}
  },
};

// Allow runtime updates from the web panel: update cache so runtime uses new settings
module.exports.onConfigUpdate = function onConfigUpdate(guildId, updated) {
  try {
    if (!guildId) return;
    guildConfigsCache.set(String(guildId), updated || {});
    if (logger && logger.info) logger.info('ServerGuard', `Config güncellendi (panel): ${guildId}`);
  } catch (err) {
    try { if (logger && logger.error) logger.error('ServerGuard:onConfigUpdate', err); } catch {}
  }
};

/* ===================== WELCOME ===================== */
module.exports.onGuildMemberAdd = async function onGuildMemberAdd(member) {
  try {
    if (!member || !member.guild || !member.user) return;

    // Welcome kanalını bul (tanımlanmış kanal ID'si var ise onu kullan)
    let welcomeChannel = null;
    const LOG_CHANNELS = require('../config/constants').LOG_CHANNELS || {};
    
    if (LOG_CHANNELS.WELCOME_CHANNEL) {
      // Tanımlanmış kanala gönder
      welcomeChannel = member.guild.channels.cache.get(LOG_CHANNELS.WELCOME_CHANNEL) ||
                       await member.guild.channels.fetch(LOG_CHANNELS.WELCOME_CHANNEL).catch(() => null);
    }

    // Eğer tanımlanmış kanal yoksa, isimle ara
    if (!welcomeChannel) {
      welcomeChannel = member.guild.channels.cache.find(
        ch => ch.isTextBased() && 
              (ch.name.toLowerCase().includes('welcome') || 
               ch.name.toLowerCase().includes('hoş') ||
               ch.name.toLowerCase().includes('giriş') ||
               ch.name.toLowerCase().includes('geldin'))
      );
    }

    if (!welcomeChannel) return; // Welcome kanalı yoksa pas geç

    try {
      // Canvas ile welcome kartı oluştur
      const { generateWelcomeCard } = require('../services/welcomeCard');
      const cardBuffer = await generateWelcomeCard(member);

      const embed = new EmbedBuilder()
        .setColor('#fbbf24') // Altın
        .setTitle(`Hoş Geldiniz, ${member.user.username}`)
        .setDescription(
          `Merhaba @${member.user.username}! Sunucumuza katıldığınız için teşekkür ederiz. ` +
          `Siz sunucunun **${member.guild.memberCount}**. üyesisiniz.`
        )
        .setThumbnail(member.user.displayAvatarURL({ dynamic: true }))
        .addFields(
          { 
            name: '👤 Üye Bilgisi', 
            value: `${member.user.tag}\n\`${member.user.id}\``, 
            inline: true 
          },
          { 
            name: '📅 Katılma Tarihi', 
            value: `<t:${Math.floor(Date.now() / 1000)}:F>`, 
            inline: true 
          },
          { 
            name: '👥 Toplam Üyeler', 
            value: `${member.guild.memberCount} üye`, 
            inline: true 
          },
          {
            name: 'ℹ️ Sunucu Kuralları',
            value: 'Lütfen kayıtlı kullanıcılarla iletişim kurun. Sunucuda kayıtsız hesaplara mesaj atma izni yoktur.',
            inline: false
          }
        )
        .setImage('attachment://welcome.png')
        .setFooter({ 
          text: `${member.guild.name} • Hoş geldiniz`, 
          iconURL: member.guild.iconURL({ dynamic: true }) 
        })
        .setTimestamp();

      // Kartı ve embed'i gönder
      await welcomeChannel.send({
        embeds: [embed],
        files: [{ attachment: cardBuffer, name: 'welcome.png' }]
      });
    } catch (cardErr) {
      logger.error('WelcomeCard', cardErr, null);
      // Fallback: Profesyonel embed mesaj
      const fallbackEmbed = new EmbedBuilder()
        .setColor('#fbbf24')
        .setTitle(`Hoş Geldiniz, ${member.user.username}`)
        .setDescription(
          `Merhaba @${member.user.username}! Sunucumuza katıldığınız için teşekkür ederiz. ` +
          `Siz sunucunun **${member.guild.memberCount}**. üyesisiniz.`
        )
        .setThumbnail(member.user.displayAvatarURL({ dynamic: true }))
        .addFields(
          { 
            name: '👤 Üye Bilgisi', 
            value: `${member.user.tag}\n\`${member.user.id}\``, 
            inline: true 
          },
          { 
            name: '📅 Katılma Tarihi', 
            value: `<t:${Math.floor(Date.now() / 1000)}:F>`, 
            inline: true 
          },
          { 
            name: '👥 Toplam Üyeler', 
            value: `${member.guild.memberCount} üye`, 
            inline: true 
          },
          {
            name: 'ℹ️ Sunucu Kuralları',
            value: 'Lütfen kayıtlı kullanıcılarla iletişim kurun. Sunucuda kayıtsız hesaplara mesaj atma izni yoktur.',
            inline: false
          }
        )
        .setFooter({ 
          text: `${member.guild.name} • Hoş geldiniz`, 
          iconURL: member.guild.iconURL({ dynamic: true }) 
        })
        .setTimestamp();

      await welcomeChannel.send({ embeds: [fallbackEmbed] }).catch(() => {});
    }
  } catch (err) {
    logger.error('Welcome', err, null);
  }
};
