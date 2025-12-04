// src/guard/captchaSystem.js
const { EmbedBuilder, Colors, AttachmentBuilder } = require('discord.js');
const { createCanvas, registerFont } = require('canvas');
const logger = require('../utils/logger');

class CaptchaSystem {
    constructor() {
        this.pendingVerifications = new Map();
        this.verifiedUsers = new Set();
        this.settings = {
            timeout: 5 * 60 * 1000, // 5 dakika
            maxAttempts: 3
        };
    }

    // Captcha oluştur
    async createCaptcha() {
        const canvas = createCanvas(300, 100);
        const ctx = canvas.getContext('2d');

        // Arka plan
        ctx.fillStyle = '#2f3136';
        ctx.fillRect(0, 0, canvas.width, canvas.height);

        // Karakterleri oluştur
        const characters = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
        let captchaText = '';
        for (let i = 0; i < 6; i++) {
            captchaText += characters.charAt(Math.floor(Math.random() * characters.length));
        }

        // Metni çiz
        ctx.font = '48px Arial';
        ctx.fillStyle = '#ffffff';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';

        // Her karakteri farklı açıda çiz
        for (let i = 0; i < captchaText.length; i++) {
            const x = 50 + i * 40;
            const y = 50 + Math.random() * 10 - 5;
            const rotation = (Math.random() - 0.5) * 0.4;
            
            ctx.save();
            ctx.translate(x, y);
            ctx.rotate(rotation);
            ctx.fillText(captchaText[i], 0, 0);
            ctx.restore();
        }

        // Karıştırıcı çizgiler
        for (let i = 0; i < 5; i++) {
            ctx.beginPath();
            ctx.strokeStyle = `rgba(255, 255, 255, ${Math.random() * 0.5})`;
            ctx.lineWidth = Math.random() * 2;
            ctx.moveTo(Math.random() * canvas.width, Math.random() * canvas.height);
            ctx.lineTo(Math.random() * canvas.width, Math.random() * canvas.height);
            ctx.stroke();
        }

        return {
            image: canvas.toBuffer(),
            text: captchaText
        };
    }

    // Doğrulama başlat
    async startVerification(member) {
        try {
            if (this.verifiedUsers.has(member.id)) return true;

            const captcha = await this.createCaptcha();
            const attachment = new AttachmentBuilder(captcha.image, { name: 'captcha.png' });

            const embed = new EmbedBuilder()
                .setColor(Colors.Blue)
                .setTitle('🔒 Doğrulama Gerekli')
                .setDescription('Sunucuya erişmek için resimdeki kodu yazın.\nSüre: 5 dakika')
                .setImage('attachment://captcha.png')
                .setTimestamp();

            // DM gönder
            const dm = await member.send({ embeds: [embed], files: [attachment] });

            // Doğrulama bilgilerini kaydet
            this.pendingVerifications.set(member.id, {
                code: captcha.text,
                attempts: 0,
                timestamp: Date.now(),
                messageId: dm.id
            });

            // Timeout başlat
            setTimeout(() => this.handleTimeout(member), this.settings.timeout);

            return false;
        } catch (error) {
            logger.error('Captcha başlatma hatası:', error);
            return true; // Hata durumunda erişime izin ver
        }
    }

    // Kodu kontrol et
    async checkCode(member, code) {
        const verification = this.pendingVerifications.get(member.id);
        if (!verification) return false;

        // Süre kontrolü
        if (Date.now() - verification.timestamp > this.settings.timeout) {
            await this.handleTimeout(member);
            return false;
        }

        // Kod kontrolü
        if (code.toUpperCase() === verification.code) {
            await this.handleSuccess(member);
            return true;
        }

        // Başarısız deneme
        verification.attempts++;
        if (verification.attempts >= this.settings.maxAttempts) {
            await this.handleFailure(member);
            return false;
        }

        // Kalan deneme hakkını bildir
        const embed = new EmbedBuilder()
            .setColor(Colors.Red)
            .setTitle('❌ Yanlış Kod')
            .setDescription(`Kalan deneme hakkı: ${this.settings.maxAttempts - verification.attempts}`)
            .setTimestamp();

        await member.send({ embeds: [embed] }).catch(() => {});
        return false;
    }

    // Başarılı doğrulama
    async handleSuccess(member) {
        try {
            this.pendingVerifications.delete(member.id);
            this.verifiedUsers.add(member.id);

            const embed = new EmbedBuilder()
                .setColor(Colors.Green)
                .setTitle('✅ Doğrulama Başarılı')
                .setDescription('Sunucuya erişiminiz açıldı!')
                .setTimestamp();

            await member.send({ embeds: [embed] }).catch(() => {});

            // Verified rolü ver
            const verifiedRole = member.guild.roles.cache.find(r => 
                r.name.toLowerCase() === 'verified' || r.name.toLowerCase() === 'doğrulanmış'
            );
            if (verifiedRole) {
                await member.roles.add(verifiedRole);
            }

            // Log gönder
            const logChannel = member.guild.channels.cache.find(c => 
                c.name === 'guard-log' || c.name === 'captcha-log'
            );
            if (logChannel) {
                const logEmbed = new EmbedBuilder()
                    .setColor(Colors.Green)
                    .setTitle('✅ Captcha Başarılı')
                    .setDescription(`${member.user.tag} doğrulamayı geçti.`)
                    .setTimestamp();

                await logChannel.send({ embeds: [logEmbed] });
            }
        } catch (error) {
            logger.error('Captcha başarı işleme hatası:', error);
        }
    }

    // Başarısız doğrulama
    async handleFailure(member) {
        try {
            this.pendingVerifications.delete(member.id);

            const embed = new EmbedBuilder()
                .setColor(Colors.Red)
                .setTitle('❌ Doğrulama Başarısız')
                .setDescription('Çok fazla yanlış deneme yaptınız. Lütfen tekrar katılın.')
                .setTimestamp();

            await member.send({ embeds: [embed] }).catch(() => {});
            await member.kick('Captcha: Çok fazla yanlış deneme');

            // Log gönder
            const logChannel = member.guild.channels.cache.find(c => 
                c.name === 'guard-log' || c.name === 'captcha-log'
            );
            if (logChannel) {
                const logEmbed = new EmbedBuilder()
                    .setColor(Colors.Red)
                    .setTitle('❌ Captcha Başarısız')
                    .setDescription(`${member.user.tag} çok fazla yanlış deneme yaptı.`)
                    .setTimestamp();

                await logChannel.send({ embeds: [logEmbed] });
            }
        } catch (error) {
            logger.error('Captcha başarısızlık işleme hatası:', error);
        }
    }

    // Süre aşımı
    async handleTimeout(member) {
        try {
            if (!this.pendingVerifications.has(member.id)) return;
            this.pendingVerifications.delete(member.id);

            const embed = new EmbedBuilder()
                .setColor(Colors.Red)
                .setTitle('⏰ Süre Doldu')
                .setDescription('Doğrulama süresi doldu. Lütfen tekrar katılın.')
                .setTimestamp();

            await member.send({ embeds: [embed] }).catch(() => {});
            await member.kick('Captcha: Süre doldu');

            // Log gönder
            const logChannel = member.guild.channels.cache.find(c => 
                c.name === 'guard-log' || c.name === 'captcha-log'
            );
            if (logChannel) {
                const logEmbed = new EmbedBuilder()
                    .setColor(Colors.Yellow)
                    .setTitle('⏰ Captcha Süresi Doldu')
                    .setDescription(`${member.user.tag} süre içinde doğrulamayı tamamlamadı.`)
                    .setTimestamp();

                await logChannel.send({ embeds: [logEmbed] });
            }
        } catch (error) {
            logger.error('Captcha timeout işleme hatası:', error);
        }
    }
}

module.exports = CaptchaSystem;