// src/guard/autoRole.js
const { EmbedBuilder, Colors } = require('discord.js');
const logger = require('../utils/logger');

class AutoRole {
    constructor() {
        this.settings = {
            defaultRoles: [], // Otomatik verilecek roller
            timeoutRoles: [], // Belirli süre sonra verilecek roller
            levelRoles: {}, // Seviyeye göre roller
            reactionRoles: new Map() // Tepki ile alınacak roller
        };
        
        this.userJoinTimes = new Map();
        this.userLevels = new Map();
    }

    // Yeni üye geldiğinde
    async handleNewMember(member) {
        try {
            // Katılma zamanını kaydet
            this.userJoinTimes.set(member.id, Date.now());

            // Varsayılan rolleri ver
            for (const roleId of this.settings.defaultRoles) {
                const role = member.guild.roles.cache.get(roleId);
                if (role) {
                    await member.roles.add(role, 'Auto Role: Varsayılan rol');
                }
            }

            // Timeout roller için zamanlayıcı başlat
            this.settings.timeoutRoles.forEach(({ roleId, timeout }) => {
                setTimeout(async () => {
                    const role = member.guild.roles.cache.get(roleId);
                    if (role && member.manageable) {
                        await member.roles.add(role, `Auto Role: ${timeout}ms sonra verilen rol`);
                    }
                }, timeout);
            });

            // Log gönder
            await this.sendLog(member.guild, {
                title: '🎭 Otomatik Rol',
                description: `${member.user.tag} için roller verildi.`,
                color: Colors.Green
            });
        } catch (error) {
            logger.error('Otomatik rol verme hatası:', error);
        }
    }

    // Seviye atlandığında
    async handleLevelUp(member, level) {
        try {
            this.userLevels.set(member.id, level);

            // Seviye rollerini kontrol et
            for (const [reqLevel, roleId] of Object.entries(this.settings.levelRoles)) {
                if (level >= parseInt(reqLevel)) {
                    const role = member.guild.roles.cache.get(roleId);
                    if (role && !member.roles.cache.has(role.id)) {
                        await member.roles.add(role, `Auto Role: Level ${level}`);
                    }
                }
            }

            // Log gönder
            await this.sendLog(member.guild, {
                title: '⭐ Seviye Rolü',
                description: `${member.user.tag} seviye ${level} oldu.`,
                color: Colors.Gold
            });
        } catch (error) {
            logger.error('Seviye rol hatası:', error);
        }
    }

    // Tepki rolü ekle
    async addReactionRole(message, emoji, roleId) {
        try {
            this.settings.reactionRoles.set(`${message.id}:${emoji}`, roleId);
            await message.react(emoji);
        } catch (error) {
            logger.error('Tepki rolü ekleme hatası:', error);
        }
    }

    // Tepki rolü işle
    async handleReaction(reaction, user, add) {
        try {
            const key = `${reaction.message.id}:${reaction.emoji.name}`;
            const roleId = this.settings.reactionRoles.get(key);
            
            if (roleId) {
                const member = reaction.message.guild.members.cache.get(user.id);
                const role = reaction.message.guild.roles.cache.get(roleId);

                if (member && role) {
                    if (add) {
                        await member.roles.add(role, 'Auto Role: Tepki ile rol alma');
                    } else {
                        await member.roles.remove(role, 'Auto Role: Tepki ile rol çıkarma');
                    }
                }
            }
        } catch (error) {
            logger.error('Tepki rolü işleme hatası:', error);
        }
    }

    // Ayarları güncelle
    updateSettings(newSettings) {
        this.settings = {
            ...this.settings,
            ...newSettings
        };
    }

    // Log gönder
    async sendLog(guild, { title, description, color }) {
        try {
            const logChannel = guild.channels.cache.find(c => 
                c.name === 'guard-log' || c.name === 'role-log'
            );
            
            if (logChannel) {
                const embed = new EmbedBuilder()
                    .setColor(color)
                    .setTitle(title)
                    .setDescription(description)
                    .setTimestamp();

                await logChannel.send({ embeds: [embed] });
            }
        } catch (error) {
            logger.error('Rol log gönderme hatası:', error);
        }
    }
}

module.exports = AutoRole;