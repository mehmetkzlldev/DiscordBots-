// src/services/stats.js
const mongoose = require('mongoose');
const { EmbedBuilder, Colors } = require('discord.js');
const logger = require('../utils/logger');

class StatsSystem {
    constructor(client) {
        this.client = client;
        this.statsCache = new Map();
        this.voiceJoinTimes = new Map(); // guild:user:channel -> timestamp
        this.updateInterval = parseInt(process.env.STATS_UPDATE_INTERVAL || 300) * 1000; // 5 dakika
        
        this.initialize();
    }

    async initialize() {
        // İstatistik modeli
        if (!mongoose.models.Stats) {
            const statsSchema = new mongoose.Schema({
                guildId: { type: String, required: true, index: true },
                date: { type: Date, default: Date.now, index: true },
                messageCount: { type: Number, default: 0 },
                commandCount: { type: Number, default: 0 },
                memberJoins: { type: Number, default: 0 },
                memberLeaves: { type: Number, default: 0 },
                moderationActions: { type: Number, default: 0 },
                securityIncidents: { type: Number, default: 0 },
                voiceMinutes: { type: Number, default: 0 },
                activeUsers: { type: Number, default: 0 },
                mostUsedCommands: [{
                    command: String,
                    count: Number
                }],
                mostActiveChannels: [{
                    channelId: String,
                    messageCount: Number
                }],
                hourlyActivity: [{
                    hour: Number,
                    count: Number
                }]
            });

            // Index optimizasyonları
            statsSchema.index({ guildId: 1, date: -1 }); // getStats sorgusu için
            statsSchema.index({ date: -1 }); // Global tarih sorguları için

            mongoose.model('Stats', statsSchema);
        }

        // Periyodik güncelleme başlat
        if (process.env.STATS_ENABLED === 'true') {
            this.startPeriodicUpdate();
        }
    }

    startPeriodicUpdate() {
        // Memory leak önleme: Cache temizleme (her 24 saatte bir)
        setInterval(() => {
            const now = Date.now();
            const maxAge = 24 * 60 * 60 * 1000; // 24 saat
            
            // Eski voice join time'ları temizle
            for (const [key, timestamp] of this.voiceJoinTimes.entries()) {
                if (now - timestamp > maxAge) {
                    this.voiceJoinTimes.delete(key);
                }
            }
        }, 24 * 60 * 60 * 1000);

        setInterval(() => {
            this.client.guilds.cache.forEach(guild => {
                this.updateStats(guild).catch(err => {
                    logger.error(`${guild.name} için istatistik güncelleme hatası:`, err, this.client).catch(() => {});
                });
            });
        }, this.updateInterval);
    }

    async trackMessage(message) {
        if (message.author.bot) return;

        const key = `${message.guild.id}:messages`;
        const stats = this.statsCache.get(key) || { count: 0, channels: {} };
        
        stats.count++;
        stats.channels[message.channel.id] = (stats.channels[message.channel.id] || 0) + 1;
        
        this.statsCache.set(key, stats);
    }

    async trackCommand(command, guild) {
        const key = `${guild.id}:commands`;
        const stats = this.statsCache.get(key) || { count: 0, commands: {} };
        
        stats.count++;
        stats.commands[command] = (stats.commands[command] || 0) + 1;
        
        this.statsCache.set(key, stats);
    }

    async trackMemberJoin(guild) {
        const key = `${guild.id}:members`;
        const stats = this.statsCache.get(key) || { joins: 0, leaves: 0 };
        stats.joins++;
        this.statsCache.set(key, stats);
    }

    async trackMemberLeave(guild) {
        const key = `${guild.id}:members`;
        const stats = this.statsCache.get(key) || { joins: 0, leaves: 0 };
        stats.leaves++;
        this.statsCache.set(key, stats);
    }

    async trackModeration(action, guild) {
        const key = `${guild.id}:moderation`;
        const stats = this.statsCache.get(key) || { count: 0, actions: {} };
        
        stats.count++;
        stats.actions[action] = (stats.actions[action] || 0) + 1;
        
        this.statsCache.set(key, stats);
    }

    async trackSecurity(incident, guild) {
        const key = `${guild.id}:security`;
        const stats = this.statsCache.get(key) || { count: 0, incidents: {} };
        
        stats.count++;
        stats.incidents[incident] = (stats.incidents[incident] || 0) + 1;
        
        this.statsCache.set(key, stats);
    }

    async trackVoice(member, minutes) {
        const key = `${member.guild.id}:voice`;
        const stats = this.statsCache.get(key) || { total: 0, users: {} };
        
        stats.total += minutes;
        stats.users[member.id] = (stats.users[member.id] || 0) + minutes;
        
        this.statsCache.set(key, stats);
    }

    getVoiceJoinTime(guildId, userId, channelId) {
        const key = `${guildId}:${userId}:${channelId}`;
        return this.voiceJoinTimes.get(key);
    }

    setVoiceJoinTime(guildId, userId, channelId, timestamp) {
        const key = `${guildId}:${userId}:${channelId}`;
        this.voiceJoinTimes.set(key, timestamp);
    }

    async updateStats(guild) {
        try {
            const Stats = mongoose.model('Stats');
            const today = new Date();
            today.setHours(0, 0, 0, 0);

            // Günlük istatistikleri al
            let stats = await Stats.findOne({
                guildId: guild.id,
                date: { $gte: today }
            });

            if (!stats) {
                stats = new Stats({ guildId: guild.id });
            }

            // Cache'den istatistikleri güncelle
            const messageStats = this.statsCache.get(`${guild.id}:messages`) || { count: 0, channels: {} };
            const commandStats = this.statsCache.get(`${guild.id}:commands`) || { count: 0, commands: {} };
            const moderationStats = this.statsCache.get(`${guild.id}:moderation`) || { count: 0, actions: {} };
            const securityStats = this.statsCache.get(`${guild.id}:security`) || { count: 0, incidents: {} };
            const voiceStats = this.statsCache.get(`${guild.id}:voice`) || { total: 0, users: {} };
            const memberStats = this.statsCache.get(`${guild.id}:members`) || { joins: 0, leaves: 0 };

            // İstatistikleri güncelle
            stats.messageCount += messageStats.count;
            stats.commandCount += commandStats.count;
            stats.moderationActions += moderationStats.count;
            stats.securityIncidents += securityStats.count;
            stats.voiceMinutes += voiceStats.total;
            stats.memberJoins += memberStats.joins;
            stats.memberLeaves += memberStats.leaves;

            // En aktif kanalları güncelle
            stats.mostActiveChannels = Object.entries(messageStats.channels)
                .map(([channelId, count]) => ({ channelId, messageCount: count }))
                .sort((a, b) => b.messageCount - a.messageCount)
                .slice(0, 10);

            // En çok kullanılan komutları güncelle
            stats.mostUsedCommands = Object.entries(commandStats.commands)
                .map(([command, count]) => ({ command, count }))
                .sort((a, b) => b.count - a.count)
                .slice(0, 10);

            // Saatlik aktiviteyi güncelle
            const hour = new Date().getHours();
            const hourlyIndex = stats.hourlyActivity.findIndex(h => h.hour === hour);
            if (hourlyIndex === -1) {
                stats.hourlyActivity.push({ hour, count: messageStats.count });
            } else {
                stats.hourlyActivity[hourlyIndex].count += messageStats.count;
            }

            // Aktif kullanıcı sayısını güncelle
            stats.activeUsers = new Set([
                ...Object.keys(messageStats.channels),
                ...Object.keys(voiceStats.users)
            ]).size;

            // Kaydet
            await stats.save();

            // Cache'i temizle
            this.statsCache.delete(`${guild.id}:messages`);
            this.statsCache.delete(`${guild.id}:commands`);
            this.statsCache.delete(`${guild.id}:moderation`);
            this.statsCache.delete(`${guild.id}:security`);
            this.statsCache.delete(`${guild.id}:voice`);
            this.statsCache.delete(`${guild.id}:members`);

            // İstatistik özeti gönder (sadece önemli değişiklikler varsa)
            if (stats.messageCount > 0 || stats.commandCount > 0 || stats.memberJoins > 0 || stats.memberLeaves > 0) {
                await this.sendStatsReport(guild, stats).catch(() => {});
            }
        } catch (error) {
            logger.error('Stats:UpdateStats', `İstatistik güncelleme hatası: ${error.message}`, null);
        }
    }

    async getStats(guild, period = 'day') {
        try {
            // MongoDB bağlantı kontrolü (daha detaylı)
            const connectionState = mongoose.connection.readyState;
            // 0 = disconnected, 1 = connected, 2 = connecting, 3 = disconnecting
            if (connectionState !== 1) {
                logger.warn('Stats:GetStats', `MongoDB bağlantısı yok (state: ${connectionState}), cache verileri kullanılıyor`, null);
                return this.getStatsFromCache(guild, period);
            }

            // Model kontrolü
            let Stats;
            try {
                Stats = mongoose.model('Stats');
            } catch (e) {
                logger.warn('Stats:GetStats', 'Stats modeli bulunamadı, cache verileri kullanılıyor', null);
                return this.getStatsFromCache(guild, period);
            }
            
            if (!Stats) {
                logger.warn('Stats:GetStats', 'Stats modeli null, cache verileri kullanılıyor', null);
                return this.getStatsFromCache(guild, period);
            }

            const now = new Date();
            let startDate;

            switch (period) {
                case 'day':
                    startDate = new Date(now);
                    startDate.setHours(0, 0, 0, 0);
                    break;
                case 'week':
                    startDate = new Date(now);
                    startDate.setDate(startDate.getDate() - 7);
                    break;
                case 'month':
                    startDate = new Date(now);
                    startDate.setMonth(startDate.getMonth() - 1);
                    break;
                default:
                    startDate = new Date(now);
                    startDate.setHours(0, 0, 0, 0);
            }

            // Index kullanımı: guildId + date (timeout ile)
            let stats;
            try {
                stats = await Promise.race([
                    Stats.find({
                        guildId: guild.id,
                        date: { $gte: startDate }
                    })
                    .sort({ date: -1 })
                    .lean() // Sadece okuma için lean
                    .maxTimeMS(5000) // 5 saniye timeout
                    .exec(),
                    // Timeout fallback
                    new Promise((_, reject) => 
                        setTimeout(() => reject(new Error('Query timeout')), 5000)
                    )
                ]);
            } catch (err) {
                // Timeout veya bağlantı hatası durumunda cache'e dön
                const errMsg = err.message || String(err);
                if (err.name === 'MongoServerError' || 
                    err.name === 'MongooseError' || 
                    errMsg.includes('buffering') ||
                    errMsg.includes('timeout') ||
                    errMsg.includes('Operation')) {
                    logger.warn('Stats:GetStats', `MongoDB sorgu hatası: ${errMsg}, cache kullanılıyor`, null);
                    return this.getStatsFromCache(guild, period);
                }
                // Beklenmeyen hata - cache'e dön ama logla
                logger.error('Stats:GetStats', `Beklenmeyen MongoDB hatası: ${errMsg}`, null);
                return this.getStatsFromCache(guild, period);
            }
            
            // Eğer sorgu başarısız olduysa veya boşsa cache'den al
            if (!stats || (Array.isArray(stats) && stats.length === 0)) {
                const cacheStats = this.getStatsFromCache(guild, period);
                // Cache'de de veri yoksa boş sonuç döndür
                if (cacheStats && (cacheStats.messageCount > 0 || cacheStats.commandCount > 0)) {
                    return cacheStats;
                }
                return stats || null;
            }

            const aggregated = this.aggregateStats(stats);
            
            // Eğer veritabanında veri yoksa cache'den al
            if (aggregated.messageCount === 0 && aggregated.commandCount === 0) {
                const cacheStats = this.getStatsFromCache(guild, period);
                if (cacheStats && (cacheStats.messageCount > 0 || cacheStats.commandCount > 0)) {
                    return cacheStats;
                }
            }

            return aggregated;
        } catch (error) {
            logger.error('Stats:GetStats', `Veritabanı hatası: ${error.message}`, null);
            // Hata durumunda cache'den dene
            return this.getStatsFromCache(guild, period);
        }
    }

    getStatsFromCache(guild, period) {
        try {
            const messageStats = this.statsCache.get(`${guild.id}:messages`) || { count: 0, channels: {} };
            const commandStats = this.statsCache.get(`${guild.id}:commands`) || { count: 0, commands: {} };
            const moderationStats = this.statsCache.get(`${guild.id}:moderation`) || { count: 0, actions: {} };
            const securityStats = this.statsCache.get(`${guild.id}:security`) || { count: 0, incidents: {} };
            const voiceStats = this.statsCache.get(`${guild.id}:voice`) || { total: 0, users: {} };
            const memberStats = this.statsCache.get(`${guild.id}:members`) || { joins: 0, leaves: 0 };

            // En aktif kanalları hazırla
            const mostActiveChannels = Object.entries(messageStats.channels)
                .map(([channelId, count]) => ({ channelId, messageCount: count }))
                .sort((a, b) => b.messageCount - a.messageCount)
                .slice(0, 10);

            // En çok kullanılan komutları hazırla
            const mostUsedCommands = Object.entries(commandStats.commands)
                .map(([command, count]) => ({ command, count }))
                .sort((a, b) => b.count - a.count)
                .slice(0, 10);

            return {
                messageCount: messageStats.count || 0,
                commandCount: commandStats.count || 0,
                moderationActions: moderationStats.count || 0,
                securityIncidents: securityStats.count || 0,
                voiceMinutes: voiceStats.total || 0,
                activeUsers: new Set([
                    ...Object.keys(messageStats.channels || {}),
                    ...Object.keys(voiceStats.users || {})
                ]).size,
                memberJoins: memberStats.joins || 0,
                memberLeaves: memberStats.leaves || 0,
                mostUsedCommands,
                mostActiveChannels,
                hourlyActivity: [] // Cache'de saatlik aktivite yok
            };
        } catch (error) {
            logger.error('Stats:GetStatsFromCache', `Cache okuma hatası: ${error.message}`, null);
            return null;
        }
    }

    async createStatsEmbed(guild, stats, period = 'day', compareStats = null) {
        if (!guild || !stats) return null;

        const periodNames = {
            day: 'Günlük',
            week: 'Haftalık',
            month: 'Aylık'
        };

        // Renk hesaplama (aktiviteye göre)
        const totalActivity = (stats.messageCount || 0) + (stats.commandCount || 0);
        let embedColor = Colors.Blue;
        if (totalActivity > 1000) embedColor = Colors.Green;
        else if (totalActivity > 500) embedColor = Colors.Blue;
        else if (totalActivity > 100) embedColor = Colors.Orange;
        else embedColor = Colors.Red;

        const embed = new EmbedBuilder()
            .setColor(embedColor)
            .setTitle(`📊 ${guild.name} - Sunucu İstatistikleri`)
            .setDescription(`${periodNames[period] || 'Günlük'} istatistik raporu${compareStats ? ' (Önceki dönemle karşılaştırma)' : ''}`)
            .setThumbnail(guild.iconURL({ dynamic: true, size: 256 }))
            .setAuthor({ 
                name: guild.name, 
                iconURL: guild.iconURL({ dynamic: true }) 
            });

        // Karşılaştırma fonksiyonu
        const formatWithComparison = (current, previous, emoji, suffix = '') => {
            const curr = current || 0;
            const prev = previous || 0;
            const diff = curr - prev;
            const percent = prev > 0 ? ((diff / prev) * 100).toFixed(1) : (curr > 0 ? '100.0' : '0.0');
            const arrow = diff > 0 ? '📈' : diff < 0 ? '📉' : '➡️';
            const sign = diff > 0 ? '+' : '';
            return `${emoji} **${curr.toLocaleString('tr-TR')}${suffix}**\n${arrow} ${sign}${diff.toLocaleString('tr-TR')} (${percent}%)`;
        };

        // Ana istatistikler (karşılaştırmalı)
        const fields = [];
        
        fields.push({
            name: '💬 Mesaj İstatistikleri',
            value: compareStats 
                ? formatWithComparison(stats.messageCount, compareStats.messageCount, '💬')
                : `💬 **${(stats.messageCount || 0).toLocaleString('tr-TR')}** mesaj`,
            inline: true
        });

        fields.push({
            name: '🤖 Komut İstatistikleri',
            value: compareStats
                ? formatWithComparison(stats.commandCount, compareStats.commandCount, '🤖')
                : `🤖 **${(stats.commandCount || 0).toLocaleString('tr-TR')}** komut`,
            inline: true
        });

        fields.push({
            name: '👥 Kullanıcı İstatistikleri',
            value: compareStats
                ? formatWithComparison(stats.activeUsers, compareStats.activeUsers, '👥')
                : `👥 **${(stats.activeUsers || 0).toLocaleString('tr-TR')}** aktif kullanıcı`,
            inline: true
        });

        // Üye değişimleri
        const netChange = (stats.memberJoins || 0) - (stats.memberLeaves || 0);
        const netChangeCompare = compareStats 
            ? ((stats.memberJoins || 0) - (stats.memberLeaves || 0)) - ((compareStats.memberJoins || 0) - (compareStats.memberLeaves || 0))
            : null;
        
        fields.push({
            name: '📥📤 Üye Değişimleri',
            value: `📥 **+${(stats.memberJoins || 0).toLocaleString('tr-TR')}** katılan\n📤 **-${(stats.memberLeaves || 0).toLocaleString('tr-TR')}** ayrılan\n📊 **${netChange >= 0 ? '+' : ''}${netChange.toLocaleString('tr-TR')}** net${netChangeCompare !== null ? ` (${netChangeCompare >= 0 ? '+' : ''}${netChangeCompare.toLocaleString('tr-TR')})` : ''}`,
            inline: true
        });

        // Moderasyon ve güvenlik
        fields.push({
            name: '🛡️ Moderasyon & Güvenlik',
            value: `🛡️ **${(stats.moderationActions || 0).toLocaleString('tr-TR')}** moderasyon\n⚔️ **${(stats.securityIncidents || 0).toLocaleString('tr-TR')}** güvenlik olayı`,
            inline: true
        });

        // Ses kullanımı
        const voiceHours = stats.voiceMinutes ? Math.round(stats.voiceMinutes / 60) : 0;
        const voiceMinutes = stats.voiceMinutes ? stats.voiceMinutes % 60 : 0;
        fields.push({
            name: '🎤 Ses Kullanımı',
            value: voiceHours > 0 
                ? `🎤 **${voiceHours}** saat **${voiceMinutes}** dakika\n📊 Toplam: **${(stats.voiceMinutes || 0).toLocaleString('tr-TR')}** dakika`
                : '🎤 Ses kullanımı yok',
            inline: true
        });

        embed.addFields(fields);

        // En aktif kanallar (geliştirilmiş)
        if (stats.mostActiveChannels && stats.mostActiveChannels.length > 0) {
            const channelList = stats.mostActiveChannels
                .slice(0, 10)
                .map((c, i) => {
                    try {
                        const channel = guild.channels.cache.get(c.channelId);
                        const channelName = channel ? channel.name : `#${c.channelId}`;
                        const medal = i === 0 ? '🥇' : i === 1 ? '🥈' : i === 2 ? '🥉' : `${i + 1}.`;
                        const percentage = stats.messageCount > 0 
                            ? ((c.messageCount / stats.messageCount) * 100).toFixed(1)
                            : '0.0';
                        return `${medal} ${channel ? `<#${c.channelId}>` : `\`${channelName}\``} → **${c.messageCount.toLocaleString('tr-TR')}** mesaj (${percentage}%)`;
                    } catch {
                        return `${i + 1}. \`#${c.channelId}\` → **${c.messageCount.toLocaleString('tr-TR')}** mesaj`;
                    }
                })
                .join('\n');
            
            const totalChannelMessages = stats.mostActiveChannels.reduce((sum, c) => sum + (c.messageCount || 0), 0);
            embed.addFields([{
                name: `📈 En Aktif Kanallar (Toplam: ${totalChannelMessages.toLocaleString('tr-TR')} mesaj)`,
                value: channelList || 'Veri yok',
                inline: false
            }]);
        }

        // En çok kullanılan komutlar (geliştirilmiş)
        if (stats.mostUsedCommands && stats.mostUsedCommands.length > 0) {
            const totalCommands = stats.mostUsedCommands.reduce((sum, c) => sum + (c.count || 0), 0);
            const commandList = stats.mostUsedCommands
                .slice(0, 10)
                .map((c, i) => {
                    const medal = i === 0 ? '🥇' : i === 1 ? '🥈' : i === 2 ? '🥉' : `${i + 1}.`;
                    const percentage = totalCommands > 0 
                        ? ((c.count / totalCommands) * 100).toFixed(1)
                        : '0.0';
                    return `${medal} \`${c.command}\` → **${c.count.toLocaleString('tr-TR')}** kez (${percentage}%)`;
                })
                .join('\n');
            
            embed.addFields([{
                name: `🔧 En Çok Kullanılan Komutlar (Toplam: ${totalCommands.toLocaleString('tr-TR')} komut)`,
                value: commandList || 'Veri yok',
                inline: false
            }]);
        }

        // Saatlik aktivite grafiği
        if (stats.hourlyActivity && stats.hourlyActivity.length > 0) {
            const maxCount = Math.max(...stats.hourlyActivity.map(h => h.count || 0));
            if (maxCount > 0) {
                const barLength = 15;
                const graphValue = stats.hourlyActivity
                    .sort((a, b) => a.hour - b.hour)
                    .map(h => {
                        const barCount = Math.ceil(((h.count || 0) / maxCount) * barLength);
                        const bar = '█'.repeat(barCount) + '░'.repeat(barLength - barCount);
                        return `${h.hour.toString().padStart(2, '0')}:00 ${bar} ${(h.count || 0).toLocaleString('tr-TR')}`;
                    })
                    .join('\n');

                embed.addFields([{
                    name: '📊 Saatlik Aktivite Grafiği',
                    value: '```\n' + graphValue + '\n```',
                    inline: false
                }]);
            }
        }

        // Ortalama hesaplamaları
        const daysInPeriod = period === 'day' ? 1 : period === 'week' ? 7 : 30;
        const avgMessagesPerDay = daysInPeriod > 0 ? Math.round((stats.messageCount || 0) / daysInPeriod) : 0;
        const avgCommandsPerDay = daysInPeriod > 0 ? Math.round((stats.commandCount || 0) / daysInPeriod) : 0;
        
        if (avgMessagesPerDay > 0 || avgCommandsPerDay > 0) {
            embed.addFields([{
                name: '📊 Ortalama Günlük Aktivite',
                value: `💬 **${avgMessagesPerDay.toLocaleString('tr-TR')}** mesaj/gün\n🤖 **${avgCommandsPerDay.toLocaleString('tr-TR')}** komut/gün`,
                inline: true
            }]);
        }

        // Aktivite skoru
        const activityScore = Math.round(
            ((stats.messageCount || 0) * 1) + 
            ((stats.commandCount || 0) * 2) + 
            ((stats.activeUsers || 0) * 5) +
            ((stats.voiceMinutes || 0) / 10)
        );
        let scoreEmoji = '🔥';
        if (activityScore > 10000) scoreEmoji = '🔥';
        else if (activityScore > 5000) scoreEmoji = '⚡';
        else if (activityScore > 1000) scoreEmoji = '✨';
        else scoreEmoji = '💫';

        embed.addFields([{
            name: `${scoreEmoji} Aktivite Skoru`,
            value: `**${activityScore.toLocaleString('tr-TR')}** puan`,
            inline: true
        }]);

        embed.setFooter({ 
            text: `${periodNames[period] || 'Günlük'} istatistik raporu${compareStats ? ' • Önceki dönemle karşılaştırma' : ''} • Son güncelleme`,
            iconURL: guild.iconURL({ dynamic: true })
        })
        .setTimestamp();

        return embed;
    }

    aggregateStats(stats) {
        if (!stats || !Array.isArray(stats) || stats.length === 0) {
            return {
                messageCount: 0,
                commandCount: 0,
                moderationActions: 0,
                securityIncidents: 0,
                voiceMinutes: 0,
                activeUsers: 0,
                memberJoins: 0,
                memberLeaves: 0,
                mostUsedCommands: [],
                mostActiveChannels: [],
                hourlyActivity: []
            };
        }
        
        return stats.reduce((acc, stat) => ({
            messageCount: acc.messageCount + (stat.messageCount || 0),
            commandCount: acc.commandCount + (stat.commandCount || 0),
            moderationActions: acc.moderationActions + (stat.moderationActions || 0),
            securityIncidents: acc.securityIncidents + (stat.securityIncidents || 0),
            voiceMinutes: acc.voiceMinutes + (stat.voiceMinutes || 0),
            memberJoins: acc.memberJoins + (stat.memberJoins || 0),
            memberLeaves: acc.memberLeaves + (stat.memberLeaves || 0),
            activeUsers: Math.max(acc.activeUsers, stat.activeUsers || 0),
            mostUsedCommands: this.mergeCounts(acc.mostUsedCommands, stat.mostUsedCommands || []),
            mostActiveChannels: this.mergeCounts(acc.mostActiveChannels, stat.mostActiveChannels || []),
            hourlyActivity: this.mergeHourlyActivity(acc.hourlyActivity, stat.hourlyActivity || [])
        }), {
            messageCount: 0,
            commandCount: 0,
            moderationActions: 0,
            securityIncidents: 0,
            voiceMinutes: 0,
            activeUsers: 0,
            memberJoins: 0,
            memberLeaves: 0,
            mostUsedCommands: [],
            mostActiveChannels: [],
            hourlyActivity: []
        });
    }

    mergeCounts(arr1, arr2) {
        if (!arr1 || !Array.isArray(arr1)) arr1 = [];
        if (!arr2 || !Array.isArray(arr2)) arr2 = [];
        
        const merged = [...arr1];
        arr2.forEach(item => {
            if (!item) return;
            
            // Komut veya kanal kontrolü
            const existing = merged.find(e => 
                (e.command && item.command && e.command === item.command) ||
                (e.channelId && item.channelId && e.channelId === item.channelId)
            );
            
            if (existing) {
                existing.count = (existing.count || 0) + (item.count || 0);
            } else {
                merged.push({ ...item });
            }
        });
        return merged
            .filter(item => item && (item.count || 0) > 0)
            .sort((a, b) => (b.count || 0) - (a.count || 0))
            .slice(0, 10);
    }

    mergeHourlyActivity(arr1, arr2) {
        if (!arr1 || !Array.isArray(arr1)) arr1 = [];
        if (!arr2 || !Array.isArray(arr2)) arr2 = [];
        
        const merged = [...arr1];
        arr2.forEach(item => {
            if (!item || typeof item.hour !== 'number') return;
            
            const existing = merged.find(e => e.hour === item.hour);
            if (existing) {
                existing.count = (existing.count || 0) + (item.count || 0);
            } else {
                merged.push({ hour: item.hour, count: item.count || 0 });
            }
        });
        return merged
            .filter(item => item && typeof item.hour === 'number')
            .sort((a, b) => a.hour - b.hour);
    }

    async sendStatsReport(guild, stats) {
        try {
            if (!stats) return;
            
            const embed = new EmbedBuilder()
                .setColor(Colors.Blue)
                .setTitle('📊 Günlük İstatistik Raporu')
                .setDescription(`${guild.name} sunucusu için istatistikler`)
                .setThumbnail(guild.iconURL({ dynamic: true }))
                .addFields([
                    { name: '💬 Mesaj Sayısı', value: (stats.messageCount || 0).toLocaleString('tr-TR'), inline: true },
                    { name: '🤖 Komut Kullanımı', value: (stats.commandCount || 0).toLocaleString('tr-TR'), inline: true },
                    { name: '👥 Aktif Kullanıcılar', value: (stats.activeUsers || 0).toLocaleString('tr-TR'), inline: true },
                    { name: '🛡️ Moderasyon İşlemleri', value: (stats.moderationActions || 0).toLocaleString('tr-TR'), inline: true },
                    { name: '⚔️ Güvenlik Olayları', value: (stats.securityIncidents || 0).toLocaleString('tr-TR'), inline: true },
                    { name: '🎤 Ses Kanalı Kullanımı', value: stats.voiceMinutes ? `${Math.round(stats.voiceMinutes / 60)} saat` : '0 saat', inline: true },
                    { name: '📥 Yeni Üyeler', value: `+${(stats.memberJoins || 0).toLocaleString('tr-TR')}`, inline: true },
                    { name: '📤 Ayrılan Üyeler', value: `-${(stats.memberLeaves || 0).toLocaleString('tr-TR')}`, inline: true },
                    { name: '📊 Net Değişim', value: `${((stats.memberJoins || 0) - (stats.memberLeaves || 0)).toLocaleString('tr-TR')}`, inline: true }
                ])
                .setFooter({ text: 'Otomatik istatistik raporu' })
                .setTimestamp();

            // En aktif kanallar
            if (stats.mostActiveChannels.length > 0) {
                embed.addFields([{
                    name: 'En Aktif Kanallar',
                    value: stats.mostActiveChannels
                        .slice(0, 5)
                        .map((c, i) => `${i + 1}. <#${c.channelId}> - ${c.messageCount} mesaj`)
                        .join('\n')
                }]);
            }

            // En çok kullanılan komutlar
            if (stats.mostUsedCommands.length > 0) {
                embed.addFields([{
                    name: 'En Çok Kullanılan Komutlar',
                    value: stats.mostUsedCommands
                        .slice(0, 5)
                        .map((c, i) => `${i + 1}. ${c.command} - ${c.count} kez`)
                        .join('\n')
                }]);
            }

            // Saatlik aktivite grafiği
            if (stats.hourlyActivity.length > 0) {
                const maxCount = Math.max(...stats.hourlyActivity.map(h => h.count));
                const barLength = 20; // Bar uzunluğu
                let graphValue = stats.hourlyActivity
                    .sort((a, b) => a.hour - b.hour)
                    .map(h => {
                        const barCount = Math.ceil((h.count / maxCount) * barLength);
                        const bar = '█'.repeat(barCount) + '░'.repeat(barLength - barCount);
                        return `${h.hour.toString().padStart(2, '0')}:00 ${bar} ${h.count}`;
                    })
                    .join('\n');

                embed.addFields([{
                    name: 'Saatlik Aktivite',
                    value: '```\n' + graphValue + '\n```'
                }]);
            }

            const logChannel = guild.channels.cache.find(c => 
                c.name === 'stats-log' || c.name === 'guard-log'
            );
            if (logChannel) {
                await logChannel.send({ embeds: [embed] });
            }
        } catch (error) {
            logger.error('İstatistik raporu gönderme hatası:', error);
        }
    }
}

module.exports = StatsSystem;