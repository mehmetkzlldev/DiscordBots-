// src/guard/enhancedGuard.js
const { 
    PermissionFlagsBits, 
    AuditLogEvent, 
    EmbedBuilder,
    Colors
} = require('discord.js');

const CONFIG = require('../config/constants');
const { LOG_CHANNELS, ROLES, PUNISHMENTS, UNREGISTERED_TIMEOUT_SECONDS, COMMAND_SPAM_LIMIT, COMMAND_SPAM_WINDOW_MS, BOT_OWNER_ID } = CONFIG;
const logger = require('../utils/logger');

// Bot sahibi kontrolü
function isBotOwner(userId) {
  try {
    if (!BOT_OWNER_ID) return false;
    if (Array.isArray(BOT_OWNER_ID)) {
      return BOT_OWNER_ID.some(id => String(userId) === String(id));
    }
    return String(userId) === String(BOT_OWNER_ID);
  } catch {
    return false;
  }
}

// Rate limit ayarları
const RATE_LIMIT = {
    BAN: { count: 5, time: 10000 }, // 10 saniyede max 5 ban
    KICK: { count: 5, time: 10000 }, // 10 saniyede max 5 kick
    CHANNEL_DELETE: { count: 3, time: 5000 }, // 5 saniyede max 3 kanal silme
    ROLE_DELETE: { count: 3, time: 5000 }, // 5 saniyede max 3 rol silme
    WEBHOOK: { count: 3, time: 5000 }, // 5 saniyede max 3 webhook
    CHANNEL_CREATE: { count: 1, time: 10000 }, // 10 saniyede max 1 kanal (ilk = ceza)
    CHANNEL_UPDATE: { count: 5, time: 10000 }, // 10 saniyede max 5 kanal güncelleme
    ROLE_CREATE: { count: 5, time: 10000 }, // 10 saniyede max 5 rol oluşturma
    ROLE_UPDATE: { count: 5, time: 10000 }, // 10 saniyede max 5 rol güncelleme
};

// Şüpheli eylem sayaçları
const actionCounts = new Map();

// Komut spam cooldown (kullanıcılar kimin komutu kilitli olduğu)
const commandSpamCooldowns = new Map(); // key: `${guildId}:${userId}`, value: cooldown-end-time

// Memory leak önleme: Eski kayıtları temizle (her 10 dakikada bir)
setInterval(() => {
  const now = Date.now();
  const maxAge = 60 * 60 * 1000; // 1 saat
  
  // actionCounts temizleme
  for (const [key, data] of actionCounts.entries()) {
    if (now - data.timestamp > maxAge) {
      actionCounts.delete(key);
    }
  }
  
  // commandSpamCooldowns temizleme
  for (const [key, endTime] of commandSpamCooldowns.entries()) {
    if (endTime < now) {
      commandSpamCooldowns.delete(key);
    }
  }
}, 10 * 60 * 1000);

// Sunucu güvenlik seviyeleri
const SECURITY_LEVELS = {
    LOW: 1,      // Temel koruma
    MEDIUM: 2,   // Orta seviye koruma
    HIGH: 3,     // Yüksek güvenlik
    LOCKDOWN: 4  // Tam kilit
};

class EnhancedGuard {
    constructor(client) {
        this.client = client;
        this.securityLevel = SECURITY_LEVELS.MEDIUM; // Varsayılan güvenlik seviyesi
    }

    // Rate limit kontrolü
    isRateLimited(guildId, userId, actionType) {
        // Bot sahibi kontrolü - EN ÖNCE
        if (isBotOwner(userId)) return false;
        
        const key = `${guildId}:${userId}:${actionType}`;
        const now = Date.now();
        
        if (!actionCounts.has(key)) {
            actionCounts.set(key, { count: 1, timestamp: now });
            return false;
        }

        const data = actionCounts.get(key);
        const limit = RATE_LIMIT[actionType];

        if (now - data.timestamp > limit.time) {
            // Zaman aşımı - sayacı sıfırla
            data.count = 1;
            data.timestamp = now;
            return false;
        }

        data.count++;
        if (data.count > limit.count) {
            this.punishRateLimit(guildId, userId, actionType);
            return true;
        }

        return false;
    }

    // Rate limit aşımında cezalandırma
    async punishRateLimit(guildId, userId, actionType) {
        // Bot sahibi kontrolü - EN ÖNCE
        if (isBotOwner(userId)) {
            await this.sendLog(this.client.guilds.cache.get(guildId), {
                embeds: [
                    new EmbedBuilder()
                        .setColor(Colors.Yellow)
                        .setTitle('⚠️ Guard: Bot Sahibi Rate Limit')
                        .setDescription(`Bot sahibi rate limit kontrolünden muaf tutuldu.`)
                        .addFields([
                            { name: 'Eylem', value: actionType, inline: true },
                            { name: 'Kullanıcı', value: `<@${userId}>`, inline: true }
                        ])
                        .setTimestamp()
                ]
            });
            return;
        }

        const guild = this.client.guilds.cache.get(guildId);
        if (!guild) return;

        const member = await guild.members.fetch(userId).catch(() => null);
        if (!member) return;

        // Ceza uygula
        try {
            const punishMode = (PUNISHMENTS && (PUNISHMENTS[actionType] || PUNISHMENTS[actionType?.toUpperCase?.()])) || 'role';
            if (punishMode === 'ban') {
                await member.ban({ reason: `Guard: ${actionType} rate limit aşımı` });
            } else if (punishMode === 'timeout') {
                await member.timeout(1000 * 60 * 60, `Guard: ${actionType} rate limit aşımı`);
            } else if (punishMode === 'role') {
                // snapshot roles then set UNREGISTERED_ROLE
                try {
                    const roleSnapshots = require('./roleSnapshots');
                    await roleSnapshots.snapshotRoles(member).catch(() => {});
                    const unreg = ROLES.UNREGISTERED_ROLE;
                    if (unreg) await member.roles.set([unreg], `Guard: ${actionType} rate limit aşımı`).catch(() => {});
                    // schedule restore
                    if (UNREGISTERED_TIMEOUT_SECONDS > 0) {
                        setTimeout(async () => {
                            try {
                                await roleSnapshots.restoreRoles(guild, member.id).catch(() => {});
                            } catch (e) {}
                        }, UNREGISTERED_TIMEOUT_SECONDS * 1000);
                    }
                } catch (e) {}
            }

            // Log gönder
            this.sendLog(guild, {
                embeds: [
                    new EmbedBuilder()
                        .setColor(Colors.Red)
                        .setTitle('🛡️ Guard: Rate Limit Aşımı')
                        .setDescription(`${member.user.tag} (${member.id}) kullanıcısı ${actionType} rate limitini aştı.`)
                        .addFields([
                            { name: 'Eylem', value: actionType, inline: true },
                            { name: 'Ceza', value: String(punishMode || 'role'), inline: true }
                        ])
                        .setTimestamp()
                ]
            });
        } catch (error) {
            logger.error('Guard ceza uygulamada hata:', error);
        }
    }

    // Şüpheli webhook kontrolü
    async checkSuspiciousWebhook(webhook) {
        const suspiciousWords = ['raid', 'hack', 'nuke', 'crash', 'spam'];
        const name = webhook.name.toLowerCase();
        
        if (suspiciousWords.some(word => name.includes(word))) {
            try {
                await webhook.delete('Guard: Şüpheli webhook ismi');
                this.sendLog(webhook.guild, {
                    embeds: [
                        new EmbedBuilder()
                            .setColor(Colors.Yellow)
                            .setTitle('🛡️ Guard: Şüpheli Webhook')
                            .setDescription(`Şüpheli webhook silindi: ${webhook.name}`)
                            .addFields([
                                { name: 'Kanal', value: webhook.channel.name, inline: true },
                                { name: 'ID', value: webhook.id, inline: true }
                            ])
                            .setTimestamp()
                    ]
                });
            } catch (error) {
                logger.error('Webhook silmede hata:', error);
            }
        }
    }

    // Antiraid kontrolü
    async checkRaidAttempt(guild, member) {
        // Bot sahibi kontrolü - EN ÖNCE
        if (isBotOwner(member.id)) return;
        
        const RAID_THRESHOLD = 10; // 10 saniye içinde
        const RAID_COUNT = 5;      // 5 yeni üye
        
        const key = `raid:${guild.id}`;
        const now = Date.now();
        
        if (!actionCounts.has(key)) {
            actionCounts.set(key, { count: 1, timestamp: now });
            return;
        }

        const data = actionCounts.get(key);
        
        if (now - data.timestamp > RAID_THRESHOLD * 1000) {
            data.count = 1;
            data.timestamp = now;
            return;
        }

        data.count++;
        if (data.count >= RAID_COUNT) {
            // Raid tespit edildi
            this.enableRaidProtection(guild);
        }
    }

    // Raid koruması
    async enableRaidProtection(guild) {
        if (!guild.available) return;

        try {
            // Sunucuyu korumaya al
            this.securityLevel = SECURITY_LEVELS.LOCKDOWN;
            
            // Tüm kanalları kilitle
            await Promise.all(guild.channels.cache.map(channel => {
                if (channel.isTextBased()) {
                    return channel.permissionOverwrites.edit(guild.roles.everyone, {
                        SendMessages: false
                    });
                }
            }));

            // Log gönder
            this.sendLog(guild, {
                embeds: [
                    new EmbedBuilder()
                        .setColor(Colors.Red)
                        .setTitle('🚨 RAID KORUMASI AKTİF')
                        .setDescription('Olası raid girişimi tespit edildi. Sunucu koruma moduna alındı.')
                        .addFields([
                            { name: 'Güvenlik Seviyesi', value: 'LOCKDOWN', inline: true },
                            { name: 'Durum', value: 'Tüm kanallar kilitlendi', inline: true }
                        ])
                        .setTimestamp()
                ]
            });

            // 5 dakika sonra korumayı kaldır
            setTimeout(() => this.disableRaidProtection(guild), 5 * 60 * 1000);
        } catch (error) {
            logger.error('Raid koruması etkinleştirmede hata:', error);
        }
    }

    // Raid korumasını kaldır
    async disableRaidProtection(guild) {
        if (!guild.available) return;

        try {
            this.securityLevel = SECURITY_LEVELS.MEDIUM;
            
            // Kanalların kilidini aç
            await Promise.all(guild.channels.cache.map(channel => {
                if (channel.isTextBased()) {
                    return channel.permissionOverwrites.edit(guild.roles.everyone, {
                        SendMessages: null
                    });
                }
            }));

            // Log gönder
            this.sendLog(guild, {
                embeds: [
                    new EmbedBuilder()
                        .setColor(Colors.Green)
                        .setTitle('🛡️ Raid Koruması Kaldırıldı')
                        .setDescription('Sunucu normal güvenlik seviyesine döndü.')
                        .addFields([
                            { name: 'Güvenlik Seviyesi', value: 'MEDIUM', inline: true },
                            { name: 'Durum', value: 'Kanallar açıldı', inline: true }
                        ])
                        .setTimestamp()
                ]
            });
        } catch (error) {
            logger.error('Raid koruması kaldırmada hata:', error);
        }
    }

    // Log gönderme
    async sendLog(guild, payload) {
        try {
            const logChannelId = LOG_CHANNELS?.GUARD_LOG || LOG_CHANNELS?.BOT_LOG;
            if (!logChannelId) return;

            const logChannel = guild.channels.cache.get(logChannelId) || 
                             await guild.channels.fetch(logChannelId).catch(() => null);
            
            if (logChannel) {
                // Enrich embeds with guild icon and footer when possible
                try {
                    if (payload && Array.isArray(payload.embeds) && payload.embeds.length) {
                        const enriched = payload.embeds.map((e) => {
                            try {
                                if (e && typeof e.setThumbnail === 'function') {
                                    e.setThumbnail(guild.iconURL?.({ size: 64 }) || null);
                                    e.setFooter?.({ text: `Sunucu: ${guild.id}` });
                                }
                            } catch (err) {}
                            return e;
                        });
                        await logChannel.send({ ...payload, embeds: enriched });
                        return;
                    }
                } catch (err) {}

                await logChannel.send(payload);
            }
        } catch (error) {
            logger.error('Guard log gönderiminde hata:', error);
        }
    }

    // Komut spam kontrolü
    isCommandSpamming(guildId, userId) {
        // Bot sahibi kontrolü - EN ÖNCE
        if (isBotOwner(userId)) return { blocked: false };
        
        const key = `${guildId}:${userId}`;
        const now = Date.now();
        
        // Cooldown kontrolü: kullanıcı hâlen cooldown'da mı?
        const cooldownEnd = commandSpamCooldowns.get(key);
        if (cooldownEnd && now < cooldownEnd) {
            return { blocked: true, remainingMs: cooldownEnd - now };
        }
        
        // Cooldown süresi geçtiyse temizle
        if (cooldownEnd && now >= cooldownEnd) {
            commandSpamCooldowns.delete(key);
        }

        if (!actionCounts.has(key)) {
            actionCounts.set(key, { count: 1, timestamp: now });
            return { blocked: false };
        }

        const data = actionCounts.get(key);
        
        // Zaman penceresi geçtiyse sayacı sıfırla
        if (now - data.timestamp > COMMAND_SPAM_WINDOW_MS) {
            data.count = 1;
            data.timestamp = now;
            return { blocked: false };
        }

        data.count++;
        if (data.count > COMMAND_SPAM_LIMIT) {
            // Spam tespiti - cooldown başlat
            const cooldownMs = CONFIG.COMMAND_SPAM_COOLDOWN_MS || 60000;
            commandSpamCooldowns.set(key, now + cooldownMs);
            
            // Ceza uygula (eğer ayarlanmışsa)
            if (CONFIG.COMMAND_SPAM_PUNISH && CONFIG.COMMAND_SPAM_PUNISH !== 'none') {
                this.punishCommandSpam(guildId, userId).catch(err => {
                    logger.error('Command spam cezası uygulanırken hata:', err);
                });
            }
            
            return { blocked: true, spamDetected: true, remainingMs: cooldownMs };
        }

        return { blocked: false };
    }

    // Komut spam cezası
    async punishCommandSpam(guildId, userId) {
        // Bot sahibi kontrolü - EN ÖNCE
        if (isBotOwner(userId)) {
            await this.sendLog(this.client.guilds.cache.get(guildId), {
                embeds: [
                    new EmbedBuilder()
                        .setColor(Colors.Yellow)
                        .setTitle('⚠️ Guard: Bot Sahibi Komut Spam')
                        .setDescription(`Bot sahibi komut spam kontrolünden muaf tutuldu.`)
                        .addFields([
                            { name: 'Kullanıcı', value: `<@${userId}>`, inline: true }
                        ])
                        .setTimestamp()
                ]
            });
            return;
        }

        const guild = this.client?.guilds?.cache?.get(guildId);
        if (!guild) return;

        const member = await guild.members.fetch(userId).catch(() => null);
        if (!member) return;

        const punishMode = CONFIG.COMMAND_SPAM_PUNISH || 'none';
        
        try {
            if (punishMode === 'ban') {
                await member.ban({ reason: 'Guard: Komut spam' });
            } else if (punishMode === 'timeout') {
                await member.timeout(60 * 60 * 1000, 'Guard: Komut spam');
            } else if (punishMode === 'role') {
                const roleSnapshots = require('./roleSnapshots');
                await roleSnapshots.snapshotRoles(member).catch(() => {});
                const unreg = ROLES.UNREGISTERED_ROLE;
                if (unreg) {
                    await member.roles.set([unreg], 'Guard: Komut spam').catch(() => {});
                }
            }
        } catch (error) {
            logger.error('Komut spam cezası uygulanırken hata:', error);
        }
    }

    // Komut spam için cooldown temizle (manuel reset)
    clearCommandSpamCooldown(guildId, userId) {
        const key = `${guildId}:${userId}`;
        commandSpamCooldowns.delete(key);
        actionCounts.delete(key);
    }
}

module.exports = EnhancedGuard;