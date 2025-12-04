// src/guard/suspiciousAccount.js
const { EmbedBuilder, Colors } = require('discord.js');
const logger = require('../utils/logger');

class SuspiciousAccount {
    constructor() {
        this.suspiciousUsers = new Map();
        this.settings = {
            minAccountAge: 7 * 24 * 60 * 60 * 1000, // 7 gün
            maxJoinCount: 3, // 24 saatte max sunucu giriş sayısı
            suspiciousNames: [
                /discord\.gg/i,
                /[\u200B-\u200D\uFEFF]/g, // Görünmez karakterler
                /^.[0-9]{4}$/, // Tipik bot isimleri
                /^(discord|admin|mod|boost)/i
            ],
            suspiciousAvatars: [
                'default',
                'anime',
                'suspicious'
            ]
        };
    }

    // Şüpheli hesap kontrolü
    async checkAccount(member) {
        try {
            const checks = {
                age: this.checkAccountAge(member),
                name: this.checkUsername(member),
                avatar: this.checkAvatar(member),
                joinPattern: await this.checkJoinPattern(member),
                discriminator: this.checkDiscriminator(member)
            };

            const score = this.calculateThreatScore(checks);
            const isSuspicious = score >= 60; // 60+ puan = şüpheli

            if (isSuspicious) {
                await this.handleSuspiciousAccount(member, score, checks);
            }

            return { suspicious: isSuspicious, score, checks };
        } catch (error) {
            logger.error('Şüpheli hesap kontrolü hatası:', error);
            return { suspicious: false, score: 0, checks: {} };
        }
    }

    // Hesap yaşı kontrolü
    checkAccountAge(member) {
        const accountAge = Date.now() - member.user.createdTimestamp;
        const suspicious = accountAge < this.settings.minAccountAge;
        return {
            suspicious,
            score: suspicious ? 30 : 0,
            details: `Hesap yaşı: ${Math.floor(accountAge / (24 * 60 * 60 * 1000))} gün`
        };
    }

    // Kullanıcı adı kontrolü
    checkUsername(member) {
        const username = member.user.username.toLowerCase();
        const suspicious = this.settings.suspiciousNames.some(pattern => 
            pattern instanceof RegExp ? pattern.test(username) : username.includes(pattern)
        );
        return {
            suspicious,
            score: suspicious ? 20 : 0,
            details: suspicious ? 'Şüpheli kullanıcı adı' : 'Normal kullanıcı adı'
        };
    }

    // Avatar kontrolü
    checkAvatar(member) {
        const hasAvatar = member.user.avatar !== null;
        const suspicious = !hasAvatar || this.settings.suspiciousAvatars.includes(member.user.avatar);
        return {
            suspicious,
            score: suspicious ? 15 : 0,
            details: hasAvatar ? 'Özel avatar var' : 'Varsayılan avatar'
        };
    }

    // Sunucu giriş pattern kontrolü
    async checkJoinPattern(member) {
        const key = `${member.user.id}:joins`;
        const now = Date.now();
        
        let joinHistory = this.suspiciousUsers.get(key) || [];
        joinHistory = joinHistory.filter(time => now - time < 24 * 60 * 60 * 1000);
        joinHistory.push(now);
        
        this.suspiciousUsers.set(key, joinHistory);
        
        const suspicious = joinHistory.length > this.settings.maxJoinCount;
        return {
            suspicious,
            score: suspicious ? 25 : 0,
            details: `Son 24 saatte ${joinHistory.length} sunucu girişi`
        };
    }

    // Discriminator kontrolü
    checkDiscriminator(member) {
        // Ardışık veya tekrar eden rakamlar
        const discriminator = member.user.discriminator;
        const suspicious = /^(.)\1{3}$/.test(discriminator) || // 4444 gibi
                         /^(0123|1234|2345|3456|7890)$/.test(discriminator); // Ardışık
        return {
            suspicious,
            score: suspicious ? 10 : 0,
            details: suspicious ? 'Şüpheli discriminator' : 'Normal discriminator'
        };
    }

    // Tehdit skoru hesaplama
    calculateThreatScore(checks) {
        return Object.values(checks).reduce((total, check) => total + (check.score || 0), 0);
    }

    // Şüpheli hesap işleme
    async handleSuspiciousAccount(member, score, checks) {
        try {
            // Şüpheli rolü ver
            const suspiciousRole = member.guild.roles.cache.find(r => 
                r.name.toLowerCase() === 'suspicious' || r.name.toLowerCase() === 'şüpheli'
            );
            if (suspiciousRole) {
                await member.roles.add(suspiciousRole, 'Şüpheli hesap tespiti');
            }

            // Log gönder
            const embed = new EmbedBuilder()
                .setColor(Colors.Red)
                .setTitle('⚠️ Şüpheli Hesap Tespiti')
                .setDescription(`${member.user.tag} şüpheli aktivite gösteriyor.`)
                .addFields([
                    { name: 'Tehdit Skoru', value: `${score}/100`, inline: true },
                    { name: 'Hesap Yaşı', value: checks.age.details, inline: true },
                    { name: 'Kullanıcı Adı', value: checks.name.details, inline: true },
                    { name: 'Avatar', value: checks.avatar.details, inline: true },
                    { name: 'Giriş Paterni', value: checks.joinPattern.details, inline: true },
                    { name: 'Discriminator', value: checks.discriminator.details, inline: true }
                ])
                .setTimestamp();

            const logChannel = member.guild.channels.cache.find(c => 
                c.name === 'guard-log' || c.name === 'suspicious-log'
            );
            if (logChannel) {
                await logChannel.send({ embeds: [embed] });
            }

            // DM bilgilendirme
            const dmEmbed = new EmbedBuilder()
                .setColor(Colors.Yellow)
                .setTitle('⚠️ Güvenlik Kontrolü')
                .setDescription('Hesabınız güvenlik kontrolünden geçiyor. Lütfen yetkililerin onayını bekleyin.')
                .setTimestamp();

            await member.send({ embeds: [dmEmbed] }).catch(() => {});
        } catch (error) {
            logger.error('Şüpheli hesap işleme hatası:', error);
        }
    }
}

module.exports = SuspiciousAccount;