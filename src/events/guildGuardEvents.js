// src/events/guildGuardEvents.js
const { AuditLogEvent, EmbedBuilder, Colors } = require('discord.js');
const EnhancedGuard = require('../guard/enhancedGuard');
const CONFIG = require('../config/constants');
const { ROLES } = CONFIG;
const logger = require('../utils/logger');

module.exports = {
    name: 'clientReady', // Discord.js v15 uyumluluğu
    once: true,
    execute(client) {
        const guard = new EnhancedGuard(client);

        // Unified punisher supporting mode: role|ban|timeout|none
        const roleSnapshots = require('../guard/roleSnapshots');
        
        // Helper: Audit log'dan executor'ü bul (fallback stratejisiyle - geliştirilmiş)
        async function getExecutorFromAuditLog(guild, eventType, maxRetries = 2) {
            try {
                for (let attempt = 0; attempt < maxRetries; attempt++) {
                    if (attempt > 0) {
                        // Retry öncesi kısa bekleme (artırılmış)
                        await new Promise(r => setTimeout(r, 500 + (attempt * 200)));
                    }
                    
                    const auditLogs = await guild.fetchAuditLogs({ limit: 10, type: eventType }).catch(() => null);
                    if (!auditLogs?.entries) continue;
                    
                    const now = Date.now();
                    const window = 15000; // 15 saniye pencere
                    
                    // İlk executor'ü bul (en yakın zaman içinde)
                    for (const entry of auditLogs.entries.values()) {
                        if (entry.executor && entry.executor.id !== client.user.id) {
                            const age = now - (entry.createdTimestamp || 0);
                            if (age < window) {
                                return { 
                                    executor: entry.executor, 
                                    entry: entry,
                                    reason: entry.reason || 'Belirtilmedi',
                                    age: age
                                };
                            }
                        }
                    }
                }
            } catch (e) {
                logger.error('Guard:AuditLog', `Executor bulma hatası: ${e.message}`, client);
            }
            return { executor: null, entry: null, reason: null, age: null };
        }
        
        // Ensure unregistered role cannot view any channel in a guild
        async function ensureUnregisteredHidden(guild) {
            try {
                const roleId = ROLES.UNREGISTERED_ROLE || null;
                if (!roleId) return false;
                const role = guild.roles.cache.get(roleId) || await guild.roles.fetch(roleId).catch(() => null);
                if (!role) return false;

                // Bot needs ManageChannels & ManageRoles to edit overwrites
                const botMember = guild.members.me || await guild.members.fetch(client.user.id).catch(() => null);
                if (!botMember) return false;

                for (const ch of guild.channels.cache.values()) {
                    try {
                        // Skip if channel deleted or inaccessible
                        if (!ch || !ch.permissionOverwrites) continue;

                        const existing = ch.permissionOverwrites.cache.get(role.id);
                        // If existing explicitly denies view/connect, skip
                        const needUpdate = !(existing && (
                            (existing.deny?.bitfield ?? 0n) & (BigInt(1) << 10n)
                        ));

                        if (needUpdate) {
                            // Deny view/connect/send/read
                            const perms = {
                                ViewChannel: false,
                                SendMessages: false,
                                ReadMessageHistory: false,
                                Connect: false
                            };
                            await ch.permissionOverwrites.edit(role.id, perms).catch(() => {});
                        }
                    } catch (e) {}
                }
                return true;
            } catch (e) {
                return false;
            }
        }
        async function punishExecutor(guild, executor, member, actionDesc, actionType = 'role') {
            try {
                const punishMode = CONFIG.PUNISHMENTS?.[actionType] || CONFIG.PUNISHMENTS?.[actionType?.toUpperCase?.()] || 'role';
                const guardLogId = CONFIG.getLogChannelId('GUARD_LOG');
                const guardLog = guardLogId ? guild.channels.cache.get(guardLogId) || await guild.channels.fetch(guardLogId).catch(() => null) : null;

                if (punishMode === 'none') {
                    if (guardLog && guardLog.isTextBased()) guardLog.send(`ℹ️ Guard: ${executor.tag} için ceza devre dışı (action=${actionType})`).catch(() => {});
                    return;
                }

                if (punishMode === 'ban') {
                    await member.ban({ reason: `Guard: ${actionDesc}` }).catch(() => {});
                    if (guardLog && guardLog.isTextBased()) {
                        const embed = new EmbedBuilder()
                            .setTitle('Guard - Kullanıcı banlandı')
                            .setColor(0xED4245) // Discord red (yumuşak kırmızı)
                            .setDescription(`${executor.tag} banlandı\n${actionDesc}`)
                            .setTimestamp();
                        guardLog.send({ embeds: [embed] }).catch(() => {});
                    }
                    return;
                }

                if (punishMode === 'timeout') {
                    await member.timeout((CONFIG.UNREGISTERED_TIMEOUT_SECONDS || 3600) * 1000, `Guard: ${actionDesc}`).catch(() => {});
                    if (guardLog && guardLog.isTextBased()) {
                        const embed = new EmbedBuilder()
                            .setTitle('Guard - Kullanıcı timeoutlandı')
                            .setColor(0xFEE75C) // Discord yellow (yumuşak sarı)
                            .setDescription(`${executor.tag} timeoutlandı\n${actionDesc}`)
                            .setTimestamp();
                        guardLog.send({ embeds: [embed] }).catch(() => {});
                    }
                    return;
                }

                // default: role punish
                // snapshot current roles
                await roleSnapshots.snapshotRoles(member).catch(() => {});

                const roleId = ROLES.UNREGISTERED_ROLE;
                const unregRole = roleId ? (guild.roles.cache.get(roleId) || await guild.roles.fetch(roleId).catch(() => null)) : null;
                if (!unregRole) {
                    if (guardLog && guardLog.isTextBased()) guardLog.send(`⚠️ Guard: Kayıtsız rolü sunucuda bulunamadı.`).catch(() => {});
                    return;
                }

                // check bot perms
                const botMember = guild.members.me || await guild.members.fetch(client.user.id).catch(() => null);
                if (!botMember || !botMember.permissions.has('ManageRoles') || botMember.roles.highest.position <= unregRole.position) {
                    if (guardLog && guardLog.isTextBased()) guardLog.send(`⚠️ Guard: ${executor.tag} için kayıtsız rolü verilemedi (bot yetkisi/rol yetersiz).`).catch(() => {});
                    return;
                }

                await member.roles.set([unregRole], `Guard: ${actionDesc}`).catch(() => {});

                if (guardLog && guardLog.isTextBased()) {
                    const preRolesCount = Array.isArray(member.roles?.cache)
                        ? member.roles.cache.filter(r => r.id !== guild.id).size
                        : (member.roles?.cache ? member.roles.cache.filter(r => r.id !== guild.id).size : 0);

                    const embed = new EmbedBuilder()
                        .setTitle('Guard - Kayıtsız rolü uygulandı')
                        .setColor(0xFEE75C) // Discord yellow (yumuşak sarı)
                        .setAuthor({ name: `${executor.tag}`, iconURL: member.user.displayAvatarURL?.() })
                        .addFields(
                            { name: 'Executor', value: `${executor.tag} (${executor.id})`, inline: true },
                            { name: 'Eylem', value: actionType || actionDesc, inline: true },
                            { name: 'Neden', value: actionDesc, inline: false },
                            { name: 'Önceki roller', value: `${preRolesCount}`, inline: true },
                            { name: 'Sunucu', value: `${guild.name} (${guild.id})`, inline: true }
                        )
                        .setTimestamp();
                    guardLog.send({ embeds: [embed] }).catch(() => {});
                }

                // schedule restore if configured
                const timeoutSec = CONFIG.UNREGISTERED_TIMEOUT_SECONDS || 0;
                if (timeoutSec > 0) {
                    setTimeout(async () => {
                        try {
                            await roleSnapshots.restoreRoles(guild, member.id).catch(() => {});
                        } catch (e) {}
                    }, timeoutSec * 1000);
                }
            } catch (e) {
                logger.error('Guard:PunishExecutor', e, client);
            }
        }

        // Webhook olayları - webhook oluşturmaya karşı koruma
        client.on('webhookCreate', async webhook => {
            try {
                const guild = webhook.guild;
                if (!guild) return;
                
                // Audit log'dan executor'ü bul (fallback ile)
                const { executor, entry, reason } = await getExecutorFromAuditLog(guild, AuditLogEvent.WebhookCreate);
                
                if (!executor || executor.id === client.user.id) return;
                
                // Rate limit kontrolü ve ceza
                if (guard.isRateLimited(guild.id, executor.id, 'WEBHOOK')) {
                    const member = await guild.members.fetch(executor.id).catch(() => null);
                    if (member) {
                        const desc = reason ? `Webhook: ${webhook.name || 'unnamed'} - Reason: ${reason}` : `Webhook spam: ${webhook.name || 'unnamed'}`;
                        await punishExecutor(guild, executor, member, desc, 'WEBHOOK');
                    }
                }
            } catch (err) {
                logger.error('Guard:Webhook', err, client);
            }
        });

        // Üye olayları
        client.on('guildMemberAdd', async member => {
            try {
                const guild = member.guild;
                if (!guild) return;

                // İlk olarak mevcut raid kontrolleri
                await guard.checkRaidAttempt(guild, member).catch(() => {});

                // Apply unregistered role immediately
                const roleId = ROLES.UNREGISTERED_ROLE;
                const unregRole = roleId ? (guild.roles.cache.get(roleId) || await guild.roles.fetch(roleId).catch(() => null)) : null;
                if (unregRole && member.manageable) {
                    await member.roles.add(unregRole, 'Guard: Yeni üye - Kayıtsız rolü verildi').catch(() => {});
                }

                // Ensure unregistered role cannot see channels (run opportunistically)
                ensureUnregisteredHidden(guild).catch(() => {});

                // Send DM verification with a button
                try {
                    const { EmbedBuilder, ActionRowBuilder, ButtonBuilder, ButtonStyle } = require('discord.js');
                    const embed = new EmbedBuilder()
                        .setTitle('Hoşgeldin')
                        .setDescription('Sunucuya hoşgeldin. Doğrulamak için aşağıdaki butona tıkla.')
                        .setColor(0x5865F2) // Discord blurple (yumuşak mavi)
                        .setTimestamp();

                    const btn = new (require('discord.js').ActionRowBuilder)().addComponents(
                        new (require('discord.js').ButtonBuilder)()
                            .setCustomId(`guard_verify:${guild.id}:${member.id}`)
                            .setLabel('Doğrula ✅')
                            .setStyle(ButtonStyle.Success)
                    );

                    await member.send({ embeds: [embed], components: [btn] }).catch(() => {});
                } catch (e) {}
            } catch (e) {
                logger.error('Guard:GuildMemberAdd', e, client);
            }
        });

        // Ban olayları
        client.on('guildBanAdd', async (ban) => {
            try {
                const guild = ban.guild;
                // Executor'ü audit log'dan bul (fallback ile)
                const { executor, reason } = await getExecutorFromAuditLog(guild, AuditLogEvent.MemberBanAdd);
                
                if (!executor || executor.id === client.user.id) return; // Bot'un ban'ı kontrol etme

                // Rate limit kontrolü ve ceza
                if (guard.isRateLimited(guild.id, executor.id, 'BAN')) {
                    // Rate limit aşıldı - executor'e UNREGISTERED_ROLE ver
                    const member = await guild.members.fetch(executor.id).catch(() => null);
                    if (member) {
                        const desc = reason ? `Ban spamı - Hedef: ${ban.user.tag} (${reason})` : `Ban spamı - Hedef: ${ban.user.tag}`;
                        await punishExecutor(guild, executor, member, desc, 'BAN');
                    }
                }
            } catch (err) {
                logger.error('Guard:Ban', err, client);
            }
        });

        // Kick olayları
        client.on('guildMemberRemove', async member => {
            try {
                const guild = member.guild;
                // Executor'ü audit log'dan bul (fallback ile)
                const { executor, reason } = await getExecutorFromAuditLog(guild, AuditLogEvent.MemberKick);
                
                if (!executor || executor.id === client.user.id) return; // Bot'un kick'ini kontrol etme

                // Rate limit kontrolü ve ceza
                if (guard.isRateLimited(guild.id, executor.id, 'KICK')) {
                    // Rate limit aşıldı - executor'e UNREGISTERED_ROLE ver
                    const executorMember = await guild.members.fetch(executor.id).catch(() => null);
                    if (executorMember) {
                        const desc = reason ? `Kick spamı - Hedef: ${member.user.tag} (${reason})` : `Kick spamı - Hedef: ${member.user.tag}`;
                        await punishExecutor(guild, executor, executorMember, desc, 'KICK');
                    }
                }
            } catch (err) {
                logger.error('Guard:Kick', err, client);
            }
        });

        // Kanal olayları - silinirse restore et ve executor'ü mute et
        client.on('channelDelete', async channel => {
            try {
                const guild = channel.guild;
                
                // Snapshot al (geri yükleme için)
                await roleSnapshots.snapshotChannels(guild).catch(() => null);
                
                // Executor'ü audit log'dan bul (fallback ile)
                const { executor, reason } = await getExecutorFromAuditLog(guild, AuditLogEvent.ChannelDelete);
                
                if (!executor || executor.id === client.user.id) return;

                // Kanal silme rate limit kontrolü
                if (guard.isRateLimited(guild.id, executor.id, 'CHANNEL_DELETE')) {
                    // Executor'e UNREGISTERED_ROLE ver
                    const member = await guild.members.fetch(executor.id).catch(() => null);
                    if (member) {
                        const desc = reason ? `Kanal silme spamı: ${channel.name} (${reason})` : `Kanal silme spamı: ${channel.name}`;
                        await punishExecutor(guild, executor, member, desc, 'CHANNEL_DELETE');
                    }
                }

                // Kanal otomatik restore (özelleştirilmiş): özellikleri, kategori, pozisyon ve izinleri koru
                try {
                    // Hazır verileri topla (channel silinmeden önce)
                    const overwrites = channel.permissionOverwrites.cache.map((o) => ({
                        id: o.id,
                        type: o.type,
                        allow: o.allow.bitfield, // BigInt olarak kalacak
                        deny: o.deny.bitfield,   // BigInt olarak kalacak
                    }));

                    const createData = {
                        name: channel.name,
                        type: channel.type,
                        topic: channel.topic || undefined,
                        nsfw: channel.nsfw || false,
                        bitrate: channel.bitrate || undefined,
                        userLimit: channel.userLimit || undefined,
                        rateLimitPerUser: channel.rateLimitPerUser || 0,
                        permissionOverwrites: overwrites.length > 0 ? overwrites : undefined,
                        parent: channel.parentId || undefined,
                        reason: 'Guard: Kanal otomatik restore',
                    };

                    const restoredChannel = await guild.channels.create(createData).catch(() => null);
                    if (restoredChannel) {
                        // Pozisyonu ayarla (setPosition bazen sınırlı izin ister)
                        try {
                            if (typeof channel.position === 'number') await restoredChannel.setPosition(channel.position).catch(() => {});
                        } catch (e) {}

                        // Log gönder
                        const guardLogId = CONFIG.getLogChannelId('GUARD_LOG');
                        const guardLog = guardLogId ? guild.channels.cache.get(guardLogId) || await guild.channels.fetch(guardLogId).catch(() => null) : null;
                        const embed = new EmbedBuilder()
                            .setTitle('Guard - Kanal Restore Edildi')
                            .setColor(0x57F287) // Discord green (yumuşak yeşil)
                            .setAuthor({ name: `Kanal: ${channel.name}`, iconURL: guild.iconURL?.({ size: 64 }) })
                            .setThumbnail(guild.iconURL({ dynamic: true }))
                            .addFields(
                                { name: '📝 Eski Kanal', value: `\`${channel.name}\`\nID: \`${channel.id}\``, inline: true },
                                { name: '🔄 Yeniden Oluşturuldu', value: `\`${restoredChannel.name}\`\nID: \`${restoredChannel.id}\``, inline: true },
                                { name: '📁 Kategori', value: channel.parentId ? `<#${channel.parentId}>` : 'Yok', inline: true },
                                { name: '📍 Pozisyon', value: `${channel.position ?? 'Bilinmiyor'}`, inline: true },
                                { name: '🔐 İzin Overwrites', value: `${overwrites.length || 0} adet`, inline: true },
                                { name: '👤 Yürütücü', value: executor ? `${executor.tag} (\`${executor.id}\`)` : 'Bilinmiyor', inline: true }
                            )
                            .setFooter({ text: `Guard otomatik restore sistemi` })
                            .setTimestamp();

                        if (guardLog && guardLog.isTextBased()) guardLog.send({ embeds: [embed] }).catch(() => {});

                        logger.info('Guard:ChannelRestore', `Kanal ${channel.name} otomatik restore edildi: ${restoredChannel.id}`, client);
                    }
                } catch (err) {
                    logger.error('Guard:ChannelRestore', err, client);
                }
            } catch (err) {
                logger.error('Guard:ChannelDelete', err, client);
            }
        });

        // Rol olayları - silinirse restore et ve executor'ü mute et
        client.on('roleDelete', async role => {
            try {
                const guild = role.guild;
                
                // Snapshot al (geri yükleme için) - hem guild hem de server roles
                await roleSnapshots.snapshotGuild(guild).catch(() => null);
                await roleSnapshots.snapshotServerRoles(guild).catch(() => null);
                
                // Executor'ü audit log'dan bul (fallback ile)
                const { executor, reason } = await getExecutorFromAuditLog(guild, AuditLogEvent.RoleDelete);
                
                if (!executor || executor.id === client.user.id) return;

                // Rol silme rate limit kontrolü
                if (guard.isRateLimited(guild.id, executor.id, 'ROLE_DELETE')) {
                    // Executor'e UNREGISTERED_ROLE ver
                    const member = await guild.members.fetch(executor.id).catch(() => null);
                    if (member) {
                        const desc = reason ? `Rol silme spamı: ${role.name} (${reason})` : `Rol silme spamı: ${role.name}`;
                        await punishExecutor(guild, executor, member, desc, 'ROLE_DELETE');
                    }
                }

                // Rol otomatik restore (isim, izinler, renk ve pozisyon korunur)
                try {
                    // Managed rol kontrolü
                    if (role.managed) {
                        logger.warn('Guard:RoleRestore', `Managed rol geri yüklenemez: ${role.name}`, client);
                        return;
                    }

                    const restoredRole = await guild.roles.create({
                        name: role.name || 'yeniden-oluşturulan-rol',
                        color: role.color || undefined,
                        hoist: role.hoist || false,
                        mentionable: role.mentionable || false,
                        permissions: role.permissions?.bitfield || role.permissions || 0n,
                        icon: role.icon || undefined,
                        unicodeEmoji: role.unicodeEmoji || undefined,
                        reason: 'Guard: Rol otomatik restore'
                    }).catch((err) => {
                        logger.error('Guard:RoleRestore:Create', `Rol oluşturma hatası: ${err.message}`, client);
                        return null;
                    });

                    if (restoredRole) {
                        // Pozisyon mümkünse ayarla
                        try {
                            if (typeof role.position === 'number') await restoredRole.setPosition(role.position).catch(() => {});
                        } catch (e) {}

                        const guardLogId = CONFIG.getLogChannelId('GUARD_LOG');
                        const guardLog = guardLogId ? guild.channels.cache.get(guardLogId) || await guild.channels.fetch(guardLogId).catch(() => null) : null;
                        const perms = restoredRole.permissions?.toArray ? restoredRole.permissions.toArray().slice(0, 6).join(', ') : String(restoredRole.permissions ?? '');
                        const embed = new EmbedBuilder()
                            .setTitle('Guard - Rol Restore Edildi')
                            .setColor(0x57F287) // Discord green (yumuşak yeşil)
                            .setAuthor({ name: `Rol: ${role.name}`, iconURL: guild.iconURL?.({ size: 64 }) })
                            .setThumbnail(guild.iconURL({ dynamic: true }))
                            .addFields(
                                { name: '👤 Eski Rol', value: `\`${role.name}\`\nID: \`${role.id}\``, inline: true },
                                { name: '🔄 Yeniden Oluşturuldu', value: `\`${restoredRole.name}\`\nID: \`${restoredRole.id}\``, inline: true },
                                { name: '📍 Pozisyon', value: `${role.position ?? 'Bilinmiyor'}`, inline: true },
                                { name: '🎨 Renk', value: role.color ? `#${role.color.toString(16).padStart(6, '0')}` : 'Varsayılan', inline: true },
                                { name: '🔐 Örnek İzinler', value: perms ? `\`${perms}\`` : 'Bilinmiyor', inline: false },
                                { name: '👤 Yürütücü', value: executor ? `${executor.tag} (\`${executor.id}\`)` : 'Bilinmiyor', inline: true }
                            )
                            .setFooter({ text: `Guard otomatik restore sistemi` })
                            .setTimestamp();

                        if (guardLog && guardLog.isTextBased()) guardLog.send({ embeds: [embed] }).catch(() => {});

                        logger.info('Guard:RoleRestore', `Rol ${role.name} otomatik restore edildi: ${restoredRole.id}`, client);
                    }
                } catch (err) {
                    logger.error('Guard:RoleRestore', err, client);
                }
            } catch (err) {
                logger.error('Guard:RoleDelete', err, client);
            }
        });
        
        // Yeni olaylar: kanal/rol oluşturma ve izin değişiklikleri
        // Kanal oluşturma - izinsiz oluşturmalara karşı
        client.on('channelCreate', async channel => {
            try {
                const guild = channel.guild;
                if (!guild) return;
                const { executor, reason } = await getExecutorFromAuditLog(guild, AuditLogEvent.ChannelCreate);
                if (!executor || executor.id === client.user.id) return;

                // Muafiyetler: sunucu sahibi, bot sahibi, protected ids
                if (executor.id === guild.ownerId) return;
                if (CONFIG.BOT_OWNER_ID && executor.id === CONFIG.BOT_OWNER_ID) return;
                if (CONFIG.isProtectedId && CONFIG.isProtectedId(executor.id)) return;

                // Rate limit kontrolü ve ceza
                if (guard.isRateLimited(guild.id, executor.id, 'CHANNEL_CREATE')) {
                    const member = await guild.members.fetch(executor.id).catch(() => null);
                    if (member) {
                        const desc = reason ? `Kanal oluşturuldu: ${channel.name} (${reason})` : `Kanal oluşturuldu: ${channel.name}`;
                        await punishExecutor(guild, executor, member, desc, 'CHANNEL_CREATE');
                    }
                }

                // Log
                const guardLogId = CONFIG.getLogChannelId('GUARD_LOG');
                const guardLog = guardLogId ? guild.channels.cache.get(guardLogId) || await guild.channels.fetch(guardLogId).catch(() => null) : null;
                const embed = new EmbedBuilder()
                    .setTitle('Guard - Kanal Oluşturuldu')
                    .setColor(0xFEE75C) // Discord yellow (yumuşak sarı)
                    .setDescription(`İzinsiz kanal oluşturma tespit edildi: **${channel.name}**`)
                    .setThumbnail(guild.iconURL({ dynamic: true }))
                    .addFields(
                        { name: '👤 Oluşturan', value: `${executor.tag}\n\`${executor.id}\``, inline: true },
                        { name: '📝 Kanal', value: `\`${channel.name}\`\nID: \`${channel.id}\``, inline: true },
                        { name: '🏷️ Tip', value: channel.type === 0 ? 'Metin' : channel.type === 2 ? 'Ses' : channel.type === 4 ? 'Kategori' : `Tip ${channel.type}`, inline: true },
                        { name: '🆔 Sunucu', value: `${guild.name}\n\`${guild.id}\``, inline: true },
                        { name: '📅 Sebep', value: reason || 'Belirtilmedi', inline: true }
                    )
                    .setFooter({ text: `Guard koruma sistemi` })
                    .setTimestamp();
                if (guardLog && guardLog.isTextBased()) guardLog.send({ embeds: [embed] }).catch(() => {});
            } catch (err) {
                logger.error('Guard:ChannelCreate', err, client);
            }
        });

        // Kanal güncelleme - izin/overwrite değişikliklerine karşı
        client.on('channelUpdate', async (oldChannel, newChannel) => {
            try {
                const guild = newChannel.guild;
                if (!guild) return;

                // Compare permission overwrites
                const serializeOverwrites = (ch) => {
                    const map = {};
                    for (const o of ch.permissionOverwrites.cache.values()) {
                        // BigInt değerlerini string'e çevir (JSON.stringify için)
                        map[o.id] = { 
                            allow: String(o.allow.bitfield), 
                            deny: String(o.deny.bitfield), 
                            type: o.type 
                        };
                    }
                    return map;
                };

                const oldMap = serializeOverwrites(oldChannel);
                const newMap = serializeOverwrites(newChannel);
                const oldJson = JSON.stringify(oldMap);
                const newJson = JSON.stringify(newMap);

                if (oldJson === newJson) return; // sadece overwrite değişmemişse ignore

                const { executor, reason } = await getExecutorFromAuditLog(guild, AuditLogEvent.ChannelUpdate);
                if (!executor || executor.id === client.user.id) return;

                if (executor.id === guild.ownerId) return;
                if (CONFIG.BOT_OWNER_ID && executor.id === CONFIG.BOT_OWNER_ID) return;
                if (CONFIG.isProtectedId && CONFIG.isProtectedId(executor.id)) return;

                // Rate limit kontrolü ve ceza
                if (guard.isRateLimited(guild.id, executor.id, 'CHANNEL_UPDATE')) {
                    const member = await guild.members.fetch(executor.id).catch(() => null);
                    if (member) {
                        const desc = reason ? `Kanal izinleri güncellendi: ${newChannel.name} (${reason})` : `Kanal izinleri güncellendi: ${newChannel.name}`;
                        await punishExecutor(guild, executor, member, desc, 'CHANNEL_UPDATE');
                    }
                }

                const guardLogId = CONFIG.getLogChannelId('GUARD_LOG');
                const guardLog = guardLogId ? guild.channels.cache.get(guardLogId) || await guild.channels.fetch(guardLogId).catch(() => null) : null;
                const embed = new EmbedBuilder()
                    .setTitle('Guard - Kanal İzinleri Değişti')
                    .setColor(0xFEE75C) // Discord yellow (yumuşak sarı)
                    .setDescription(`Kanal izinleri değişikliği tespit edildi: **${newChannel.name}**`)
                    .setThumbnail(guild.iconURL({ dynamic: true }))
                    .addFields(
                        { name: '👤 Yürütücü', value: `${executor.tag}\n\`${executor.id}\``, inline: true },
                        { name: '📝 Kanal', value: `\`${newChannel.name}\`\nID: \`${newChannel.id}\``, inline: true },
                        { name: '🔐 Overwrites (Eski)', value: `${Object.keys(oldMap).length} adet`, inline: true },
                        { name: '🔐 Overwrites (Yeni)', value: `${Object.keys(newMap).length} adet`, inline: true },
                        { name: '📅 Sebep', value: reason || 'Belirtilmedi', inline: true }
                    )
                    .setFooter({ text: `Guard koruma sistemi` })
                    .setTimestamp();
                if (guardLog && guardLog.isTextBased()) guardLog.send({ embeds: [embed] }).catch(() => {});
            } catch (err) {
                logger.error('Guard:ChannelUpdate', err, client);
            }
        });

        // Rol oluşturma - izinsiz oluşturmalara karşı
        client.on('roleCreate', async role => {
            try {
                const guild = role.guild;
                if (!guild) return;
                const { executor, reason } = await getExecutorFromAuditLog(guild, AuditLogEvent.RoleCreate);
                if (!executor || executor.id === client.user.id) return;
                if (executor.id === guild.ownerId) return;
                if (CONFIG.BOT_OWNER_ID && executor.id === CONFIG.BOT_OWNER_ID) return;
                if (CONFIG.isProtectedId && CONFIG.isProtectedId(executor.id)) return;

                // Rate limit kontrolü ve ceza
                if (guard.isRateLimited(guild.id, executor.id, 'ROLE_CREATE')) {
                    const member = await guild.members.fetch(executor.id).catch(() => null);
                    if (member) {
                        const desc = reason ? `Rol oluşturuldu: ${role.name} (${reason})` : `Rol oluşturuldu: ${role.name}`;
                        await punishExecutor(guild, executor, member, desc, 'ROLE_CREATE');
                    }
                }

                const guardLogId = CONFIG.getLogChannelId('GUARD_LOG');
                const guardLog = guardLogId ? guild.channels.cache.get(guardLogId) || await guild.channels.fetch(guardLogId).catch(() => null) : null;
                const embed = new EmbedBuilder()
                    .setTitle('Guard - Rol Oluşturuldu')
                    .setColor(0xFEE75C) // Discord yellow (yumuşak sarı)
                    .setDescription(`İzinsiz rol oluşturma tespit edildi: **${role.name}**`)
                    .setThumbnail(guild.iconURL({ dynamic: true }))
                    .addFields(
                        { name: '👤 Oluşturan', value: `${executor.tag}\n\`${executor.id}\``, inline: true },
                        { name: '👤 Rol', value: `\`${role.name}\`\nID: \`${role.id}\``, inline: true },
                        { name: '🎨 Renk', value: role.color ? `#${role.color.toString(16).padStart(6, '0')}` : 'Varsayılan', inline: true },
                        { name: '🆔 Sunucu', value: `${guild.name}\n\`${guild.id}\``, inline: true },
                        { name: '📅 Sebep', value: reason || 'Belirtilmedi', inline: true }
                    )
                    .setFooter({ text: `Guard koruma sistemi` })
                    .setTimestamp();
                if (guardLog && guardLog.isTextBased()) guardLog.send({ embeds: [embed] }).catch(() => {});
            } catch (err) {
                logger.error('Guard:RoleCreate', err, client);
            }
        });

        // Rol güncelleme - izin değişikliklerine karşı
        client.on('roleUpdate', async (oldRole, newRole) => {
            try {
                const guild = newRole.guild;
                if (!guild) return;
                // Eğer izinler değişmemişse ignore
                const oldPerm = typeof oldRole.permissions?.bitfield !== 'undefined' ? String(oldRole.permissions.bitfield) : String(oldRole.permissions || '');
                const newPerm = typeof newRole.permissions?.bitfield !== 'undefined' ? String(newRole.permissions.bitfield) : String(newRole.permissions || '');
                if (oldPerm === newPerm) return;

                const { executor, reason } = await getExecutorFromAuditLog(guild, AuditLogEvent.RoleUpdate);
                if (!executor || executor.id === client.user.id) return;
                if (executor.id === guild.ownerId) return;
                if (CONFIG.BOT_OWNER_ID && executor.id === CONFIG.BOT_OWNER_ID) return;
                if (CONFIG.isProtectedId && CONFIG.isProtectedId(executor.id)) return;

                // Rate limit kontrolü ve ceza
                if (guard.isRateLimited(guild.id, executor.id, 'ROLE_UPDATE')) {
                    const member = await guild.members.fetch(executor.id).catch(() => null);
                    if (member) {
                        const desc = reason ? `Rol izinleri güncellendi: ${newRole.name} (${reason})` : `Rol izinleri güncellendi: ${newRole.name}`;
                        await punishExecutor(guild, executor, member, desc, 'ROLE_UPDATE');
                    }
                }

                const guardLogId = CONFIG.getLogChannelId('GUARD_LOG');
                const guardLog = guardLogId ? guild.channels.cache.get(guardLogId) || await guild.channels.fetch(guardLogId).catch(() => null) : null;
                const oldPerms = (oldRole.permissions?.toArray?.() || []).slice(0, 6);
                const newPerms = (newRole.permissions?.toArray?.() || []).slice(0, 6);
                
                const embed = new EmbedBuilder()
                    .setTitle('Guard - Rol İzinleri Değişti')
                    .setColor(0xFEE75C) // Discord yellow (yumuşak sarı)
                    .setDescription(`Rol izinleri değişikliği tespit edildi: **${newRole.name}**`)
                    .setThumbnail(guild.iconURL({ dynamic: true }))
                    .addFields(
                        { name: '👤 Yürütücü', value: `${executor.tag}\n\`${executor.id}\``, inline: true },
                        { name: '👤 Rol', value: `\`${newRole.name}\`\nID: \`${newRole.id}\``, inline: true },
                        { name: '🔐 Eski İzinler (Örnek)', value: oldPerms.length > 0 ? `\`${oldPerms.join(', ')}\`` : 'Bilinmiyor', inline: false },
                        { name: '🔐 Yeni İzinler (Örnek)', value: newPerms.length > 0 ? `\`${newPerms.join(', ')}\`` : 'Bilinmiyor', inline: false },
                        { name: '📅 Sebep', value: reason || 'Belirtilmedi', inline: true }
                    )
                    .setFooter({ text: `Guard koruma sistemi` })
                    .setTimestamp();
                if (guardLog && guardLog.isTextBased()) guardLog.send({ embeds: [embed] }).catch(() => {});
            } catch (err) {
                logger.error('Guard:RoleUpdate', err, client);
            }
        });

        // Sunucu güncellemeleri (isim, ikon, banner, vb.) - izinsiz değişikliklere karşı koruma
        client.on('guildUpdate', async (oldGuild, newGuild) => {
            try {
                const guild = newGuild;
                
                // Snapshot al (geri yükleme için)
                await roleSnapshots.snapshotGuild(newGuild).catch(() => null);
                
                // Eğer isim, ikon veya banner değiştiyse audit log'dan executor bul
                const changed = [];
                if (oldGuild.name !== newGuild.name) changed.push('name');
                if (oldGuild.icon !== newGuild.icon) changed.push('icon');
                if ((oldGuild.banner || null) !== (newGuild.banner || null)) changed.push('banner');

                if (!changed.length) return;

                const auditLogs = await guild.fetchAuditLogs({ limit: 1, type: AuditLogEvent.GuildUpdate }).catch(() => null);
                const logEntry = auditLogs?.entries?.first();
                const executor = logEntry?.executor;
                if (!executor || executor.id === client.user.id) return;

                // Rate limit kontrolü (sunucu güncelleme için 'GUILD_UPDATE')
                if (guard.isRateLimited(guild.id, executor.id, 'GUILD_UPDATE')) {
                    const member = await guild.members.fetch(executor.id).catch(() => null);
                    if (member) await punishExecutor(guild, executor, member, `Guild update: ${changed.join(', ')}`, 'GUILD_UPDATE');
                }

                // Log embed gönder
                const guardLogId = CONFIG.getLogChannelId('GUARD_LOG');
                const guardLog = guardLogId ? guild.channels.cache.get(guardLogId) || await guild.channels.fetch(guardLogId).catch(() => null) : null;
                const changedEmojis = {
                    name: '📝',
                    icon: '🖼️',
                    banner: '🎨'
                };
                
                const embed = new EmbedBuilder()
                    .setTitle('Guard - Sunucu Ayarları Güncellendi')
                    .setColor(0xFEE75C) // Discord yellow (yumuşak sarı)
                    .setDescription(`Sunucu ayarları değişikliği tespit edildi`)
                    .setThumbnail(guild.iconURL({ dynamic: true }))
                    .addFields(
                        { name: '👤 Yürütücü', value: `${executor.tag}\n\`${executor.id}\``, inline: true },
                        { name: '🆔 Sunucu', value: `${guild.name}\n\`${guild.id}\``, inline: true },
                        { name: '📋 Değişenler', value: changed.map(c => `${changedEmojis[c] || '•'} ${c}`).join('\n') || 'Bilinmiyor', inline: false }
                    )
                    .setFooter({ text: `Guard koruma sistemi` })
                    .setTimestamp();
                if (guardLog && guardLog.isTextBased()) guardLog.send({ embeds: [embed] }).catch(() => {});
            } catch (err) {
                logger.error('Guard:GuildUpdate', err, client);
            }
        });
    },
};