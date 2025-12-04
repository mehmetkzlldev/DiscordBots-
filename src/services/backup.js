// src/services/backup.js
const { Guild, Collection, EmbedBuilder, Colors } = require('discord.js');
const fs = require('fs').promises;
const path = require('path');
const logger = require('../utils/logger');

class BackupSystem {
    constructor(client) {
        this.client = client;
        this.backupPath = path.join(process.env.BACKUP_STORAGE_PATH || './backups');
        this.backupInterval = parseInt(process.env.BACKUP_INTERVAL || 43200) * 1000; // 12 saat
        this.retentionDays = parseInt(process.env.BACKUP_RETENTION_DAYS || 30);
        
        this.backupQueue = new Map();
        this.restoreQueue = new Map();
        this.initialize();
    }

    async initialize() {
        try {
            // Backup dizinini oluştur
            await fs.mkdir(this.backupPath, { recursive: true });

            // Otomatik backup'ı başlat
            if (process.env.BACKUP_ENABLED === 'true') {
                this.startAutoBackup();
            }

            logger.info('Backup sistemi başlatıldı');
        } catch (error) {
            logger.error('Backup sistem başlatma hatası:', error);
        }
    }

    startAutoBackup() {
        logger.info('Backup:AutoBackup', `Otomatik backup başlatıldı (${this.backupInterval / 1000 / 60} dakika aralık)`, null);
        
        setInterval(() => {
            const guilds = Array.from(this.client.guilds.cache.values());
            logger.info('Backup:AutoBackup', `${guilds.length} sunucu için otomatik backup başlatılıyor...`, null);
            
            guilds.forEach((guild, index) => {
                // Rate limit'i önlemek için kademeli başlat
                setTimeout(() => {
                    this.createBackup(guild).catch(err => {
                        logger.error('Backup:AutoBackup', `${guild.name} için otomatik backup hatası: ${err.message}`, null);
                    });
                }, index * 5000); // Her sunucu için 5 saniye arayla
            });
        }, this.backupInterval);
    }

    async createBackup(guild) {
        const startTime = Date.now();
        try {
            logger.info('Backup:Create', `Backup başlatılıyor: ${guild.name} (${guild.id})`, null);
            
            // İstatistikler için sayaçlar
            const stats = {
                roles: 0,
                channels: 0,
                emojis: 0,
                bans: 0,
                members: 0
            };

            const backup = {
                timestamp: Date.now(),
                name: guild.name,
                id: guild.id,
                icon: guild.icon,
                banner: guild.banner,
                version: '1.0',
                metadata: {
                    memberCount: guild.memberCount,
                    channelCount: guild.channels.cache.size,
                    roleCount: guild.roles.cache.size,
                    emojiCount: guild.emojis.cache.size
                }
            };

            // Her bir bileşeni yedekle ve istatistik topla
            backup.roles = await this.backupRoles(guild);
            stats.roles = backup.roles.length;
            
            backup.channels = await this.backupChannels(guild);
            stats.channels = backup.channels.length;
            
            backup.emojis = await this.backupEmojis(guild);
            stats.emojis = backup.emojis.length;
            
            backup.settings = await this.backupSettings(guild);
            
            backup.bans = await this.backupBans(guild);
            stats.bans = backup.bans.length;
            
            backup.members = await this.backupMembers(guild);
            stats.members = backup.members.length;

            const fileName = `backup_${guild.id}_${Date.now()}.json`;
            const filePath = path.join(this.backupPath, fileName);

            // Dosyayı yaz
            await fs.writeFile(filePath, JSON.stringify(backup, null, 2));
            
            // Dosya boyutunu hesapla
            const fileStats = await fs.stat(filePath);
            const fileSizeMB = (fileStats.size / (1024 * 1024)).toFixed(2);
            
            // Eski backup'ları temizle
            await this.cleanOldBackups(guild.id);
            
            const duration = ((Date.now() - startTime) / 1000).toFixed(2);
            
            // Geliştirilmiş log gönder
            await this.sendBackupLog(guild, 'Backup Oluşturuldu', fileName, {
                stats,
                duration,
                fileSize: fileSizeMB
            });

            logger.info('Backup:Create', `Backup tamamlandı: ${guild.name} - ${duration}s - ${fileSizeMB}MB`, null);
            return fileName;
        } catch (error) {
            const duration = ((Date.now() - startTime) / 1000).toFixed(2);
            logger.error('Backup:Create', `Backup oluşturma hatası (${duration}s): ${error.message}`, null);
            throw error;
        }
    }

    async restoreBackup(guild, fileName) {
        const startTime = Date.now();
        try {
            const filePath = path.join(this.backupPath, fileName);
            const backup = JSON.parse(await fs.readFile(filePath, 'utf-8'));

            const restoreStats = {
                roles: { total: backup.roles?.length || 0, restored: 0, failed: 0 },
                channels: { total: backup.channels?.length || 0, restored: 0, failed: 0 },
                emojis: { total: backup.emojis?.length || 0, restored: 0, failed: 0 },
                bans: { total: backup.bans?.length || 0, restored: 0, failed: 0 },
                members: { total: backup.members?.length || 0, restored: 0, failed: 0 }
            };

            await this.sendBackupLog(guild, 'Backup Geri Yükleme Başladı', fileName, { stats: restoreStats });

            // Sırayla geri yükle ve istatistik topla
            await this.restoreRoles(guild, backup.roles || [], restoreStats.roles);
            await this.restoreChannels(guild, backup.channels || [], restoreStats.channels);
            await this.restoreEmojis(guild, backup.emojis || [], restoreStats.emojis);
            await this.restoreSettings(guild, backup.settings || {});
            await this.restoreBans(guild, backup.bans || [], restoreStats.bans);
            await this.restoreMembers(guild, backup.members || [], restoreStats.members);

            const duration = ((Date.now() - startTime) / 1000).toFixed(2);
            await this.sendBackupLog(guild, 'Backup Geri Yükleme Tamamlandı', fileName, {
                stats: restoreStats,
                duration
            });
            
            logger.info('Backup:Restore', `Geri yükleme tamamlandı: ${guild.name} - ${duration}s`, null);
            return { success: true, stats: restoreStats, duration };
        } catch (error) {
            const duration = ((Date.now() - startTime) / 1000).toFixed(2);
            logger.error('Backup:Restore', `Geri yükleme hatası (${duration}s): ${error.message}`, null);
            throw error;
        }
    }

    async backupRoles(guild) {
        const roles = [];
        let skippedCount = 0;
        
        guild.roles.cache.forEach(role => {
            try {
                if (role.managed || role.name === '@everyone') {
                    skippedCount++;
                    return;
                }
                roles.push({
                    id: role.id,
                    name: role.name,
                    color: role.color || 0,
                    hoist: role.hoist || false,
                    position: role.position || 0,
                    permissions: String(role.permissions.bitfield), // BigInt -> String
                    mentionable: role.mentionable || false,
                    icon: role.icon || null,
                    unicodeEmoji: role.unicodeEmoji || null
                });
            } catch (e) {
                logger.warn('Backup:BackupRoles', `Rol yedekleme hatası: ${role.name} - ${e.message}`, null);
            }
        });
        
        if (skippedCount > 0) {
            logger.info('Backup:BackupRoles', `${skippedCount} managed/@everyone rol atlandı, ${roles.length} rol yedeklendi`, null);
        }
        
        return roles;
    }

    async backupChannels(guild) {
        const channels = [];
        guild.channels.cache.forEach(channel => {
            try {
                const channelData = {
                    id: channel.id,
                    name: channel.name,
                    type: channel.type,
                    position: channel.position,
                    parent: channel.parent?.id || channel.parent?.name || null,
                    topic: channel.topic || null,
                    nsfw: channel.nsfw || false,
                    bitrate: channel.bitrate || null,
                    userLimit: channel.userLimit || null,
                    rateLimitPerUser: channel.rateLimitPerUser || 0,
                    permissionOverwrites: []
                };

                channel.permissionOverwrites.cache.forEach(perm => {
                    try {
                        channelData.permissionOverwrites.push({
                            id: perm.id,
                            type: perm.type,
                            allow: String(perm.allow.bitfield), // BigInt -> String
                            deny: String(perm.deny.bitfield) // BigInt -> String
                        });
                    } catch (e) {
                        // Permission overwrite hatası - atla
                    }
                });

                channels.push(channelData);
            } catch (e) {
                logger.warn('Backup:BackupChannels', `Kanal yedekleme hatası: ${channel.name} - ${e.message}`, null);
            }
        });
        return channels;
    }

    async backupEmojis(guild) {
        const emojis = [];
        guild.emojis.cache.forEach(emoji => {
            try {
                emojis.push({
                    id: emoji.id,
                    name: emoji.name,
                    url: emoji.url,
                    animated: emoji.animated || false
                });
            } catch (e) {
                logger.warn('Backup:BackupEmojis', `Emoji yedekleme hatası: ${emoji.name} - ${e.message}`, null);
            }
        });
        return emojis;
    }

    async backupSettings(guild) {
        return {
            name: guild.name,
            icon: guild.icon,
            banner: guild.banner,
            splash: guild.splash,
            discoverySplash: guild.discoverySplash,
            // region: guild.region, // Deprecated in Discord.js v14
            verificationLevel: guild.verificationLevel,
            explicitContentFilter: guild.explicitContentFilter,
            defaultMessageNotifications: guild.defaultMessageNotifications,
            systemChannel: guild.systemChannel?.name,
            rulesChannel: guild.rulesChannel?.name,
            publicUpdatesChannel: guild.publicUpdatesChannel?.name,
            preferredLocale: guild.preferredLocale,
            description: guild.description,
            features: [...guild.features]
        };
    }

    async backupBans(guild) {
        try {
            const bans = await guild.bans.fetch();
            return bans.map(ban => ({
                user: ban.user.id,
                username: ban.user.username,
                discriminator: ban.user.discriminator,
                reason: ban.reason || null
            }));
        } catch (error) {
            logger.error('Backup:BackupBans', `Ban yedekleme hatası: ${error.message}`, null);
            return [];
        }
    }

    async backupMembers(guild) {
        const members = [];
        let skippedBots = 0;
        
        guild.members.cache.forEach(member => {
            try {
                if (member.user.bot) {
                    skippedBots++;
                    return;
                }
                members.push({
                    id: member.id,
                    username: member.user.username,
                    discriminator: member.user.discriminator,
                    roles: member.roles.cache
                        .filter(r => r.name !== '@everyone' && !r.managed)
                        .map(r => r.name),
                    nickname: member.nickname || null
                });
            } catch (e) {
                logger.warn('Backup:BackupMembers', `Üye yedekleme hatası: ${member.id} - ${e.message}`, null);
            }
        });
        
        if (skippedBots > 0) {
            logger.info('Backup:BackupMembers', `${skippedBots} bot atlandı, ${members.length} üye yedeklendi`, null);
        }
        
        return members;
    }

    async restoreRoles(guild, roles, stats = null) {
        if (!roles || !Array.isArray(roles)) return;
        
        for (const roleData of roles) {
            try {
                // Eğer rol zaten varsa atla
                const existingRole = guild.roles.cache.find(r => r.name === roleData.name && !r.managed);
                if (existingRole) {
                    if (stats) stats.restored++;
                    continue;
                }

                await guild.roles.create({
                    name: roleData.name,
                    color: roleData.color || undefined,
                    hoist: roleData.hoist || false,
                    position: roleData.position || undefined,
                    permissions: roleData.permissions ? BigInt(roleData.permissions) : 0n,
                    mentionable: roleData.mentionable || false,
                    icon: roleData.icon || undefined,
                    unicodeEmoji: roleData.unicodeEmoji || undefined
                });
                
                if (stats) stats.restored++;
            } catch (error) {
                if (stats) stats.failed++;
                logger.error(`Backup:RestoreRoles`, `${roleData.name} rolü geri yüklenemedi: ${error.message}`, null);
            }
        }
    }

    async restoreChannels(guild, channels, stats = null) {
        if (!channels || !Array.isArray(channels)) return;
        
        // Önce kategorileri oluştur
        const categories = channels.filter(c => c.type === 4);
        for (const categoryData of categories) {
            try {
                // Eğer kategori zaten varsa atla
                const existingCategory = guild.channels.cache.find(c => c.name === categoryData.name && c.type === 4);
                if (existingCategory) {
                    if (stats) stats.restored++;
                    continue;
                }

                // Permission overwrites'ı BigInt'e çevir
                const permissionOverwrites = (categoryData.permissionOverwrites || []).map(po => ({
                    id: po.id,
                    type: po.type,
                    allow: po.allow ? BigInt(po.allow) : 0n,
                    deny: po.deny ? BigInt(po.deny) : 0n
                }));

                await guild.channels.create({
                    name: categoryData.name,
                    type: categoryData.type,
                    permissionOverwrites: permissionOverwrites.length > 0 ? permissionOverwrites : undefined
                });
                
                if (stats) stats.restored++;
            } catch (error) {
                if (stats) stats.failed++;
                logger.error(`Backup:RestoreChannels`, `${categoryData.name} kategorisi geri yüklenemedi: ${error.message}`, null);
            }
        }

        // Sonra diğer kanalları
        const others = channels.filter(c => c.type !== 4);
        for (const channelData of others) {
            try {
                // Eğer kanal zaten varsa atla
                const existingChannel = guild.channels.cache.find(c => c.name === channelData.name && c.type === channelData.type);
                if (existingChannel) {
                    if (stats) stats.restored++;
                    continue;
                }

                const parent = guild.channels.cache.find(c => c.name === channelData.parent);
                
                // Permission overwrites'ı BigInt'e çevir
                const permissionOverwrites = (channelData.permissionOverwrites || []).map(po => ({
                    id: po.id,
                    type: po.type,
                    allow: po.allow ? BigInt(po.allow) : 0n,
                    deny: po.deny ? BigInt(po.deny) : 0n
                }));

                const created = await guild.channels.create({
                    name: channelData.name,
                    type: channelData.type,
                    parent: parent?.id,
                    topic: channelData.topic || undefined,
                    nsfw: channelData.nsfw || false,
                    bitrate: channelData.bitrate || undefined,
                    userLimit: channelData.userLimit || undefined,
                    rateLimitPerUser: channelData.rateLimitPerUser || 0,
                    permissionOverwrites: permissionOverwrites.length > 0 ? permissionOverwrites : undefined
                });

                // Pozisyonu ayarla (eğer mümkünse)
                if (created && Number.isFinite(channelData.position)) {
                    await created.setPosition(channelData.position).catch(() => {});
                }
                
                if (stats) stats.restored++;
            } catch (error) {
                if (stats) stats.failed++;
                logger.error(`Backup:RestoreChannels`, `${channelData.name} kanalı geri yüklenemedi: ${error.message}`, null);
            }
        }
    }

    async restoreEmojis(guild, emojis, stats = null) {
        if (!emojis || !Array.isArray(emojis)) return;
        
        for (const emojiData of emojis) {
            try {
                // Eğer emoji zaten varsa atla
                const existingEmoji = guild.emojis.cache.find(e => e.name === emojiData.name);
                if (existingEmoji) {
                    if (stats) stats.restored++;
                    continue;
                }
                
                await guild.emojis.create({
                    attachment: emojiData.url,
                    name: emojiData.name
                });
                
                if (stats) stats.restored++;
            } catch (error) {
                if (stats) stats.failed++;
                logger.error(`Backup:RestoreEmojis`, `${emojiData.name} emojisi geri yüklenemedi: ${error.message}`, null);
            }
        }
    }

    async restoreSettings(guild, settings) {
        try {
            // İsim
            if (settings.name && settings.name !== guild.name) {
                await guild.setName(settings.name).catch(() => {});
            }

            // İkon
            if (settings.icon) {
                await guild.setIcon(settings.icon).catch(() => {});
            }

            // Banner
            if (settings.banner) {
                await guild.setBanner(settings.banner).catch(() => {});
            }

            // Splash
            if (settings.splash) {
                await guild.setSplash(settings.splash).catch(() => {});
            }
            
            // Doğrulama seviyesi
            if (settings.verificationLevel !== undefined) {
                await guild.setVerificationLevel(settings.verificationLevel).catch(() => {});
            }

            // İçerik filtresi
            if (settings.explicitContentFilter !== undefined) {
                await guild.setExplicitContentFilter(settings.explicitContentFilter).catch(() => {});
            }

            // Mesaj bildirimleri
            if (settings.defaultMessageNotifications !== undefined) {
                await guild.setDefaultMessageNotifications(settings.defaultMessageNotifications).catch(() => {});
            }
            
            // Sistem kanalı
            if (settings.systemChannel) {
                const channel = guild.channels.cache.find(c => c.name === settings.systemChannel);
                if (channel) {
                    await guild.setSystemChannel(channel).catch(() => {});
                }
            }

            // Kurallar kanalı
            if (settings.rulesChannel) {
                const channel = guild.channels.cache.find(c => c.name === settings.rulesChannel);
                if (channel) {
                    await guild.setRulesChannel(channel).catch(() => {});
                }
            }

            // Public updates kanalı
            if (settings.publicUpdatesChannel) {
                const channel = guild.channels.cache.find(c => c.name === settings.publicUpdatesChannel);
                if (channel) {
                    await guild.setPublicUpdatesChannel(channel).catch(() => {});
                }
            }

            // Tercih edilen dil
            if (settings.preferredLocale) {
                await guild.setPreferredLocale(settings.preferredLocale).catch(() => {});
            }

            // Açıklama
            if (settings.description) {
                await guild.setDescription(settings.description).catch(() => {});
            }
        } catch (error) {
            logger.error('Backup:RestoreSettings', `Sunucu ayarları geri yüklenemedi: ${error.message}`, null);
        }
    }

    async restoreBans(guild, bans, stats = null) {
        if (!bans || !Array.isArray(bans)) return;
        
        for (const banData of bans) {
            try {
                // Kullanıcı zaten banlı mı kontrol et
                const existingBan = await guild.bans.fetch(banData.user).catch(() => null);
                if (existingBan) {
                    if (stats) stats.restored++;
                    continue;
                }

                await guild.members.ban(banData.user, { reason: banData.reason || 'Backup geri yükleme' }).catch(() => {});
                
                if (stats) stats.restored++;
            } catch (error) {
                if (stats) stats.failed++;
                logger.error(`Backup:RestoreBans`, `${banData.user} yasağı geri yüklenemedi: ${error.message}`, null);
            }
        }
    }

    async restoreMembers(guild, members, stats = null) {
        if (!members || !Array.isArray(members)) return;
        
        for (const memberData of members) {
            try {
                const member = await guild.members.fetch(memberData.id).catch(() => null);
                if (!member) {
                    if (stats) stats.failed++;
                    continue;
                }

                // Rolleri geri yükle
                const roles = memberData.roles
                    .map(roleName => guild.roles.cache.find(r => r.name === roleName))
                    .filter(r => r && !r.managed && r.id !== guild.id); // Managed ve @everyone hariç

                if (roles.length > 0) {
                    await member.roles.set(roles).catch(() => {});
                }

                // Nickname geri yükle
                if (memberData.nickname && memberData.nickname !== member.nickname) {
                    await member.setNickname(memberData.nickname).catch(() => {});
                }
                
                if (stats) stats.restored++;
            } catch (error) {
                if (stats) stats.failed++;
                logger.error(`Backup:RestoreMembers`, `${memberData.id} üyesi geri yüklenemedi: ${error.message}`, null);
            }
        }
    }

    async cleanOldBackups(guildId) {
        try {
            const files = await fs.readdir(this.backupPath);
            const now = Date.now();
            const maxAge = this.retentionDays * 24 * 60 * 60 * 1000;
            
            let deletedCount = 0;
            let totalSize = 0;

            for (const file of files) {
                if (file.startsWith(`backup_${guildId}_`)) {
                    const filePath = path.join(this.backupPath, file);
                    const stats = await fs.stat(filePath);

                    if (now - stats.mtimeMs > maxAge) {
                        totalSize += stats.size;
                        await fs.unlink(filePath);
                        deletedCount++;
                        logger.info(`Backup:CleanOld`, `Eski backup silindi: ${file}`, null);
                    }
                }
            }
            
            if (deletedCount > 0) {
                const freedMB = (totalSize / (1024 * 1024)).toFixed(2);
                logger.info(`Backup:CleanOld`, `${deletedCount} eski backup silindi, ${freedMB}MB alan boşaltıldı`, null);
            }
        } catch (error) {
            logger.error('Backup:CleanOld', `Eski backup temizleme hatası: ${error.message}`, null);
        }
    }

    async sendBackupLog(guild, title, fileName, extra = {}) {
        try {
            const embed = new EmbedBuilder()
                .setColor(title.includes('Tamamlandı') ? Colors.Green : title.includes('Başladı') ? Colors.Blue : Colors.Blue)
                .setTitle(`🔄 ${title}`)
                .setDescription(`Sunucu: **${guild.name}**`)
                .setThumbnail(guild.iconURL({ dynamic: true }))
                .addFields([
                    { name: '📄 Dosya', value: `\`${fileName}\``, inline: true },
                    { name: '📅 Tarih', value: `<t:${Math.floor(Date.now() / 1000)}:F>`, inline: true }
                ])
                .setTimestamp();

            // İstatistikler varsa ekle
            if (extra.stats) {
                const stats = extra.stats;
                if (stats.roles) {
                    embed.addFields({
                        name: '👥 Roller',
                        value: `Toplam: ${stats.roles.total || 0} | Başarılı: ${stats.roles.restored || 0} | Başarısız: ${stats.roles.failed || 0}`,
                        inline: true
                    });
                }
                if (stats.channels) {
                    embed.addFields({
                        name: '📁 Kanallar',
                        value: `Toplam: ${stats.channels.total || 0} | Başarılı: ${stats.channels.restored || 0} | Başarısız: ${stats.channels.failed || 0}`,
                        inline: true
                    });
                }
                if (stats.emojis) {
                    embed.addFields({
                        name: '😀 Emojiler',
                        value: `Toplam: ${stats.emojis.total || 0} | Başarılı: ${stats.emojis.restored || 0} | Başarısız: ${stats.emojis.failed || 0}`,
                        inline: true
                    });
                }
                if (stats.bans) {
                    embed.addFields({
                        name: '🔨 Banlar',
                        value: `Toplam: ${stats.bans.total || 0} | Başarılı: ${stats.bans.restored || 0} | Başarısız: ${stats.bans.failed || 0}`,
                        inline: true
                    });
                }
                if (stats.members) {
                    embed.addFields({
                        name: '👤 Üyeler',
                        value: `Toplam: ${stats.members.total || 0} | Başarılı: ${stats.members.restored || 0} | Başarısız: ${stats.members.failed || 0}`,
                        inline: true
                    });
                }
            }

            // Süre ve dosya boyutu varsa ekle
            if (extra.duration) {
                embed.addFields({
                    name: '⏱️ Süre',
                    value: `${extra.duration} saniye`,
                    inline: true
                });
            }
            if (extra.fileSize) {
                embed.addFields({
                    name: '💾 Dosya Boyutu',
                    value: `${extra.fileSize} MB`,
                    inline: true
                });
            }

            const logChannel = guild.channels.cache.find(c => 
                c.name === 'backup-log' || c.name === 'guard-log'
            );
            if (logChannel) {
                await logChannel.send({ embeds: [embed] }).catch(() => {});
            }
        } catch (error) {
            logger.error('Backup:SendLog', `Log gönderme hatası: ${error.message}`, null);
        }
    }
}

module.exports = BackupSystem;