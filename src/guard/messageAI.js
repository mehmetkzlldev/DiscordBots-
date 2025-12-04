// src/guard/messageAI.js
const { EmbedBuilder, Colors } = require('discord.js');
const logger = require('../utils/logger');

class MessageAI {
    constructor() {
        this.toxicityPatterns = [
            // Zararlı içerik kalıpları
            /(hack|cheat|exploit|crack)\s*(tool|download|free|working)/i,
            /(keylogger|rat|trojan|malware|virus)\s*(download|free|working)/i,
            /(credit\s*card|bank|account)\s*(hack|crack|steal)/i,
            // Toksik davranış kalıpları
            /kys|neck yourself|end yourself/i,
            // Spam kalıpları
            /(.)\1{9,}/,  // Tekrarlanan karakterler
            /(.+?)\1{4,}/i // Tekrarlanan kelimeler
        ];

        this.spamCache = new Map();
        this.userPatterns = new Map();
        this.similarityThreshold = 0.85;
    }

    // Mesaj analizi
    async analyzeMessage(message) {
        if (message.author.bot) return null;

        try {
            const analysis = {
                toxic: this.checkToxicity(message.content),
                spam: await this.checkSpam(message),
                similarity: await this.checkSimilarity(message),
                sentiment: await this.analyzeSentiment(message.content)
            };

            if (analysis.toxic || analysis.spam || analysis.similarity > this.similarityThreshold) {
                await this.handleThreat(message, analysis);
                return analysis;
            }

            // Kullanıcı mesaj pattern'ini güncelle
            this.updateUserPattern(message);

            return analysis;
        } catch (error) {
            logger.error('Message AI analiz hatası:', error);
            return null;
        }
    }

    // Toksisite kontrolü
    checkToxicity(content) {
        return this.toxicityPatterns.some(pattern => pattern.test(content));
    }

    // Spam kontrolü
    async checkSpam(message) {
        const key = `${message.guild.id}:${message.author.id}`;
        const now = Date.now();

        if (!this.spamCache.has(key)) {
            this.spamCache.set(key, {
                messages: [{ content: message.content, timestamp: now }],
                warnings: 0
            });
            return false;
        }

        const userData = this.spamCache.get(key);
        // Son 30 saniyedeki mesajları tut
        userData.messages = userData.messages.filter(m => now - m.timestamp < 30000);
        userData.messages.push({ content: message.content, timestamp: now });

        // Spam kriterleri
        const messageCount = userData.messages.length;
        const timeSpan = now - userData.messages[0].timestamp;
        const avgInterval = timeSpan / messageCount;

        // 5 saniyede 5 mesaj = spam
        return messageCount >= 5 && avgInterval < 1000;
    }

    // Mesaj benzerlik kontrolü
    async checkSimilarity(message) {
        const key = `${message.guild.id}:${message.author.id}`;
        const pattern = this.userPatterns.get(key);
        
        if (!pattern) return 0;

        return this.calculateSimilarity(message.content, pattern);
    }

    // Duygu analizi
    async analyzeSentiment(content) {
        // Basit duygu analizi (geliştirilebilir)
        const negativeWords = ['kötü', 'berbat', 'rezil', 'iğrenç', 'nefret'];
        const positiveWords = ['iyi', 'güzel', 'harika', 'mükemmel', 'süper'];

        const words = content.toLowerCase().split(/\s+/);
        let score = 0;

        words.forEach(word => {
            if (negativeWords.includes(word)) score--;
            if (positiveWords.includes(word)) score++;
        });

        return score;
    }

    // Tehdit tespiti durumunda işlem
    async handleThreat(message, analysis) {
        try {
            // Mesajı sil
            await message.delete().catch(() => {});

            const embed = new EmbedBuilder()
                .setColor(Colors.Red)
                .setTitle('🤖 AI Guard: Tehdit Tespiti')
                .setDescription(`${message.author.tag} kullanıcısının mesajı silindi.`)
                .addFields([
                    { name: 'Toksisite', value: analysis.toxic ? '⚠️ Yüksek' : '✅ Normal', inline: true },
                    { name: 'Spam', value: analysis.spam ? '⚠️ Tespit Edildi' : '✅ Normal', inline: true },
                    { name: 'Benzerlik', value: `${Math.round(analysis.similarity * 100)}%`, inline: true },
                    { name: 'Duygu Analizi', value: `${analysis.sentiment}`, inline: true }
                ])
                .setTimestamp();

            // Log kanalına gönder
            const logChannel = message.guild.channels.cache.find(c => 
                c.name === 'guard-log' || c.name === 'ai-log'
            );
            if (logChannel) {
                await logChannel.send({ embeds: [embed] });
            }

            // Kullanıcıyı uyar
            const userEmbed = new EmbedBuilder()
                .setColor(Colors.Yellow)
                .setTitle('⚠️ Uyarı')
                .setDescription('Mesajınız uygunsuz içerik nedeniyle silindi.')
                .setTimestamp();

            await message.author.send({ embeds: [userEmbed] }).catch(() => {});
        } catch (error) {
            logger.error('Tehdit işleme hatası:', error);
        }
    }

    // Kullanıcı mesaj pattern'ini güncelle
    updateUserPattern(message) {
        const key = `${message.guild.id}:${message.author.id}`;
        this.userPatterns.set(key, message.content);
    }

    // Metin benzerliği hesaplama (Levenshtein Distance)
    calculateSimilarity(str1, str2) {
        if (str1 === str2) return 1;
        
        const len1 = str1.length;
        const len2 = str2.length;
        const matrix = Array(len2 + 1).fill().map(() => Array(len1 + 1).fill(0));

        for (let i = 0; i <= len1; i++) matrix[0][i] = i;
        for (let j = 0; j <= len2; j++) matrix[j][0] = j;

        for (let j = 1; j <= len2; j++) {
            for (let i = 1; i <= len1; i++) {
                const cost = str1[i - 1] === str2[j - 1] ? 0 : 1;
                matrix[j][i] = Math.min(
                    matrix[j - 1][i] + 1,
                    matrix[j][i - 1] + 1,
                    matrix[j - 1][i - 1] + cost
                );
            }
        }

        return 1 - (matrix[len2][len1] / Math.max(len1, len2));
    }
}

module.exports = MessageAI;