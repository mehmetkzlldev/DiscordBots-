// src/events/voiceStateUpdate.js
const {
  AuditLogEvent,
  PermissionFlagsBits,
  EmbedBuilder,
  Events,
} = require('discord.js');
const logger = require('../utils/logger');

// guard-specific constants (guard-level settings)
const {
  PROTECTED_USER_IDS,
  GUARD_SETTINGS,
  LOG_CHANNELS: GUARD_LOG_CHANNELS,
} = require('../guard/constants');

// global config/constants
const {
  PROTECTED_IDS,
  VOICE_GUARD,
  PROTECTED_VOICE_CHANNEL,
  getLogChannelId,
} = require('../config/constants');

// --- Opsiyonel session modeli ---
let VoiceSession = null;
try { VoiceSession = require('../db/models/VoiceSession'); } catch {}

const COOLDOWN_MS  = 10_000;      // aynı korunan için rate-limit
const AUDIT_WINDOW = 15_000;      // audit tazelik penceresi
const TIMEOUT_MS   = 10 * 60 * 1000;
const AUTO_UNMUTE_DELAY = 500;    // 500ms sonra otomatik unmute/undeafen

const recentKey = new Map();      // `${g}:${protectedId}` -> ts
const handledWarnings = new Set();// `${g}:${executor}:${protected}` (30 sn)
const autoUnmuteQueue = new Map();// Otomatik unmute/undeafen kuyruğu

// Otomatik unmute/undeafen fonksiyonu
async function autoUnmuteUndeafen(member, wasDeaf = false) {
    if (!member?.voice?.channel) return;
    
    // Önceki zamanlayıcıyı iptal et
    const key = `${member.guild.id}:${member.id}`;
    const oldTimer = autoUnmuteQueue.get(key);
    if (oldTimer) clearTimeout(oldTimer);

    // Yeni zamanlayıcı oluştur
    const timer = setTimeout(async () => {
        try {
            if (!member.voice?.channel) return;
            
            // Susturma ve sağırlaştırmayı kaldır
            await member.voice.setMute(false, 'Otomatik koruma - unmute').catch(() => {});
            if (wasDeaf) {
                await member.voice.setDeaf(false, 'Otomatik koruma - undeafen').catch(() => {});
            }

            // Bildirim gönder
            const embed = new EmbedBuilder()
                .setColor(0x00ff00)
                .setTitle('🔊 Otomatik Ses Koruması')
                .setDescription([
                    `Kullanıcı: ${member.user.tag}`,
                    `İşlem: ${wasDeaf ? 'Susturma ve Sağırlaştırma Kaldırıldı' : 'Susturma Kaldırıldı'}`,
                    'Durum: Otomatik düzeltme yapıldı'
                ].join('\n'))
                .setTimestamp();

            await sendLog(member.guild, embed);
        } catch (err) {
            logger.error('VoiceStateUpdate:AutoUnmute', err, client);
        } finally {
            autoUnmuteQueue.delete(key);
        }
    }, AUTO_UNMUTE_DELAY);

    autoUnmuteQueue.set(key, timer);
}

function markHandledWarning(gid, exe, target) {
  const key = `${gid}:${exe}:${target}`;
  handledWarnings.add(key);
  setTimeout(() => handledWarnings.delete(key), 30_000);
  return key;
}

function inCooldown(gid, pid) {
  const key = `${gid}:${pid}`;
  const now = Date.now();
  const last = recentKey.get(key) || 0;
  if (now - last < COOLDOWN_MS) return true;
  recentKey.set(key, now);
  return false;
}

async function sendLog(guild, embedOrPayload) {
  try {
    const chId = LOG_CHANNELS?.GUARD_LOG || LOG_CHANNELS?.BOT_LOG || LOG_CHANNELS?.VOICE_LOG;
    if (!chId) return;
    const ch = guild.channels.cache.get(chId) || await guild.channels.fetch(chId).catch(() => null);
    if (!ch) return;
    if (embedOrPayload instanceof EmbedBuilder) {
      await ch.send({ embeds: [embedOrPayload] }).catch(() => {});
    } else {
      await ch.send(embedOrPayload).catch(() => {});
    }
  } catch {}
}

async function findExecutor(guild, targetId) {
  if (!guild?.members?.me?.permissions?.has(PermissionFlagsBits.ViewAuditLog)) return null;
  const now = Date.now();
  const types = [
    AuditLogEvent.MemberUpdate,
    AuditLogEvent.MemberMove,
    AuditLogEvent.MemberDisconnect,
  ];
  for (const type of types) {
    try {
      const logs = await guild.fetchAuditLogs({ limit: 12, type }).catch(() => null);
      if (!logs?.entries) continue;
      for (const [, e] of logs.entries) {
        const fresh = now - (e?.createdTimestamp || 0) < AUDIT_WINDOW;
        if (fresh && e?.target?.id === targetId) return e.executor ?? null;
      }
    } catch {}
  }
  return null;
}

function formatDuration(ms) {
  if (!ms || ms <= 0) return '0 sn';
  const sec = Math.floor(ms / 1000);
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  const s = sec % 60;
  const parts = [];
  if (h) parts.push(`${h} saat`);
  if (m) parts.push(`${m} dk`);
  if (s || parts.length === 0) parts.push(`${s} sn`);
  return parts.join(' ');
}

/** Yürütücüyü DM ile uyar + (mümkünse) timeout ver. Owner’a timeout verilemez. */
async function handleProtectedUserVoiceAction(guild, executorId, targetId, action) {
  const VoiceWarning = require('../db/models/VoiceWarning');
  
  try {
    // Uyarı kaydını al veya oluştur
    const warning = await VoiceWarning.getOrCreate(guild.id, executorId, targetId);
    
    // Uyarı ekle
    const warningCount = await warning.addWarning(action, `Korumalı kullanıcıya ${action} işlemi`);
    
    // Saldırgan üyeyi bul
    const executor = await guild.members.fetch(executorId).catch(() => null);
    if (!executor) return;

    // DM ile uyar
    try {
      const warningMsg = [
        `⚠️ **Uyarı**: Korumalı bir kullanıcıya "${action}" işlemi uyguladınız.`,
        `Bu ${warningCount}. uyarınız.`,
        warningCount >= 3 ? '🚫 10 dakika timeout alacaksınız!' : `⚠️ 3 uyarıda timeout alırsınız (${3-warningCount} hakkınız kaldı)`
      ].join('\n');
      
      await executor.send(warningMsg).catch(() => {});
    } catch (e) {
      console.error('DM gönderilemedi:', e);
    }

    // 3 uyarıda timeout
    if (warningCount >= 3) {
      if (executor.moderatable) {
        await executor.timeout(10 * 60 * 1000, 'Korumalı kullanıcıya 3 kez müdahale').catch(() => {});
      }
      
      // Log kanalına bildir
      const embed = new EmbedBuilder()
        .setColor(0xff0000)
        .setTitle('🚫 Timeout: Korumalı Kullanıcı İhlali')
        .setDescription([
          `Kullanıcı: ${executor.user.tag} (${executor.id})`,
          `Sebep: Korumalı kullanıcıya ${warningCount} kez müdahale`,
          `Son işlem: ${action}`,
          `Süre: 10 dakika`
        ].join('\n'))
        .setTimestamp();
      
      await sendLog(guild, embed);
    }

    return warning;
  } catch (e) {
    logger.error('VoiceStateUpdate:ProtectedUser', e, client);
    return null;
  }
}

async function punishExecutor(guild, executorUser, reason) {
  try {
    if (!executorUser) return { dm: false, timeout: 'no_executor' };
    if (executorUser.id === guild.client.user?.id) return { dm: false, timeout: 'self' };

    const member = await guild.members.fetch(executorUser.id).catch(() => null);
    if (!member) return { dm: false, timeout: 'not_member' };

    // DM uyarı
    let dmOk = false;
    try {
      await member.send(
        `Uyarı: Korumalı kullanıcıya yetkisiz ses işlemi tespit edildi.\nSebep: ${reason}\nKural: Sahip dahil herkes için korunur.`
      );
      dmOk = true;
    } catch {}

    // Sunucu sahibine timeout mümkün değil (Discord kısıtı)
    if (member.id === guild.ownerId) {
      await sendLog(guild, {
        embeds: [{
          title: '🛡️ VoiceGuard: Sahip ihlali',
          color: 0xF59E0B,
          description: 'Sunucu sahibi işlem yaptı. Timeout atılamaz (Discord kısıtı).',
          fields: [
            { name: 'Yürütücü', value: `${executorUser.tag} (\`${executorUser.id}\`)` },
            { name: 'Sebep', value: reason },
          ],
          timestamp: new Date().toISOString(),
        }]
      });
      return { dm: dmOk, timeout: 'owner_not_allowed' };
    }

    const canTimeout = guild.members.me?.permissions?.has(PermissionFlagsBits.ModerateMembers);
    if (!canTimeout) {
      await sendLog(guild, {
        embeds: [{
          title: '⚠️ VoiceGuard: Timeout verilemedi',
          color: 0xDC2626,
          description: 'ModerateMembers izni yok veya rol hiyerarşisi engeli.',
          fields: [
            { name: 'Yürütücü', value: `${executorUser.tag} (\`${executorUser.id}\`)` },
            { name: 'Sebep', value: reason },
          ],
          timestamp: new Date().toISOString(),
        }]
      });
      return { dm: dmOk, timeout: 'no_perm' };
    }

    try {
      await member.timeout(TIMEOUT_MS, reason);
      await sendLog(guild, {
        embeds: [{
          title: '🛡️ VoiceGuard: Yürütücüye Timeout',
          color: 0x10B981,
          description: 'Korumalı kullanıcıya yetkisiz işlem yapan kişi 10 dk timeoutlandı.',
          fields: [
            { name: 'Yürütücü', value: `${executorUser.tag} (\`${executorUser.id}\`)`, inline: true },
            { name: 'Süre', value: '10 dakika', inline: true },
            { name: 'Sebep', value: reason },
          ],
          timestamp: new Date().toISOString(),
        }]
      });
      return { dm: dmOk, timeout: 'ok' };
    } catch {
      await sendLog(guild, {
        embeds: [{
          title: '⚠️ VoiceGuard: Timeout başarısız',
          color: 0xDC2626,
          description: 'Timeout atılamadı. Muhtemel neden: rol hiyerarşisi.',
          fields: [
            { name: 'Yürütücü', value: `${executorUser.tag} (\`${executorUser.id}\`)` },
            { name: 'Sebep', value: reason },
          ],
          timestamp: new Date().toISOString(),
        }]
      });
      return { dm: dmOk, timeout: 'failed' };
    }
  } catch (e) {
    logger.error('VoiceGuard:PunishExecutor', e, client);
    return { dm: false, timeout: 'error' };
  }
}

module.exports = {
  name: Events.VoiceStateUpdate, // 'voiceStateUpdate'
  once: false,

  async execute(client, oldState, newState) {
    try {
      if (!GUARD_SETTINGS?.voiceProtection?.enabled) return;

      const guild = newState?.guild || oldState?.guild;
      const memberId = newState?.member?.id || newState?.id || oldState?.member?.id || oldState?.id;
      if (!guild || !memberId) return;

      // Korunan kullanıcı kontrolü
      if (PROTECTED_USER_IDS.includes(memberId)) {
        let needsAutoUnmute = false;
        let wasDeaf = false;

        if (oldState?.serverMute !== newState?.serverMute && newState?.serverMute) {
          needsAutoUnmute = true;
        }
        if (oldState?.serverDeaf !== newState?.serverDeaf && newState?.serverDeaf) {
          needsAutoUnmute = true;
          wasDeaf = true;
        }

        if (needsAutoUnmute && newState?.member) {
          // Otomatik düzeltme zamanlayıcısını başlat
          setTimeout(async () => {
            try {
              if (!newState.member.voice?.channel) return;
              
              if (newState.serverMute) {
                await newState.member.voice.setMute(false, 'Otomatik koruma - unmute').catch(() => {});
              }
              if (wasDeaf && newState.serverDeaf) {
                await newState.member.voice.setDeaf(false, 'Otomatik koruma - undeafen').catch(() => {});
              }

              // Log gönder
              const embed = new EmbedBuilder()
                .setColor(0x00ff00)
                .setTitle('🔊 Otomatik Ses Koruması')
                .setDescription([
                  `Kullanıcı: ${newState.member.user.tag}`,
                  `İşlem: ${wasDeaf ? 'Susturma ve Sağırlaştırma Kaldırıldı' : 'Susturma Kaldırıldı'}`,
                  'Durum: Otomatik düzeltme yapıldı'
                ].join('\n'))
                .setTimestamp();

              if (GUARD_SETTINGS.LOG_CHANNELS?.VOICE_LOG) {
                const logChannel = await guild.channels.fetch(GUARD_SETTINGS.LOG_CHANNELS.VOICE_LOG).catch(() => null);
                if (logChannel) await logChannel.send({ embeds: [embed] }).catch(() => {});
              }
            } catch (err) {
              logger.error('VoiceStateUpdate:AutoUnmute', err, client);
            }
          }, 500); // 500ms sonra işlem yap
        }
      }

      // Korunan kullanıcıysa ve susturma/sağırlaştırma yapıldıysa otomatik düzelt
      if (memberId === VOICE_GUARD.PROTECTED_USER_ID) {
        let needsAutoUnmute = false;
        let wasDeaf = false;

        if (oldState?.serverMute !== newState?.serverMute && newState?.serverMute) {
          needsAutoUnmute = true;
        }
        if (oldState?.serverDeaf !== newState?.serverDeaf && newState?.serverDeaf) {
          needsAutoUnmute = true;
          wasDeaf = true;
        }

        if (needsAutoUnmute && newState?.member) {
          // Otomatik düzeltme zamanlayıcısını başlat
          setTimeout(async () => {
            try {
              if (!newState.member.voice?.channel) return;
              
              if (newState.serverMute) {
                await newState.member.voice.setMute(false, 'Otomatik koruma - unmute').catch(() => {});
              }
              if (wasDeaf && newState.serverDeaf) {
                await newState.member.voice.setDeaf(false, 'Otomatik koruma - undeafen').catch(() => {});
              }

              // Log gönder
              const embed = new EmbedBuilder()
                .setColor(0x00ff00)
                .setTitle('🔊 Otomatik Ses Koruması')
                .setDescription([
                  `Kullanıcı: ${newState.member.user.tag}`,
                  `İşlem: ${wasDeaf ? 'Susturma ve Sağırlaştırma Kaldırıldı' : 'Susturma Kaldırıldı'}`,
                  'Durum: Otomatik düzeltme yapıldı'
                ].join('\n'))
                .setTimestamp();

              await sendLog(guild, embed);
            } catch (err) {
              logger.error('VoiceStateUpdate:AutoUnmute', err, client);
            }
          }, 500); // 500ms sonra işlem yap
        }
      }

      // Korunan kullanıcı kontrolü
      const protectedId = VOICE_GUARD?.PROTECTED_USER_ID;
      if (protectedId && memberId === protectedId) {
        // Değişikliği yapan kişiyi bul
        const executor = await findExecutor(guild, protectedId);
        if (!executor || executor.id === protectedId) return; // self-action veya bulunamadı

        // Ses durumu değişikliklerini kontrol et
        let action = null;
        if (oldState.serverMute !== newState.serverMute && newState.serverMute) {
          action = 'susturma';
        }
        else if (oldState.serverDeaf !== newState.serverDeaf && newState.serverDeaf) {
          action = 'sağırlaştırma';
        }
        else if (oldState.channel && !newState.channel) {
          action = 'kanaldan_atma';
        }
        else if (oldState.channel !== newState.channel) {
          action = 'kanal_taşıma';
        }

        if (action) {
          // Saldırgan sesteyse at
          if (executor.voice?.channel && VOICE_GUARD.RETALIATE_MODE !== 'none') {
            await executor.voice.disconnect('Korumalı kullanıcıya müdahale').catch(() => {});
          }

          // VoiceWarning servisini kullan
          const warnings = require('../db/voiceWarnings');
          await warnings.warn(guild.id, executor.id, {
            reason: `Korumalı kullanıcıya ${action}`,
            meta: { action, targetId: protectedId }
          });

          // Uyarı sayısını kontrol et
          const stats = await warnings.getStats(guild.id, executor.id);
          
          // DM ile uyar
          try {
            const warningMsg = [
              `⚠️ **Uyarı**: Korumalı kullanıcıya "${action}" işlemi uyguladınız.`,
              `Bu ${stats.count}. uyarınız.`,
              stats.count >= 3 ? '🚫 10 dakika timeout alacaksınız!' : `⚠️ 3 uyarıda timeout alırsınız (${3-stats.count} hakkınız kaldı)`
            ].join('\n');
            
            await executor.send(warningMsg).catch(() => {});
          } catch (e) {
            logger.error('VoiceStateUpdate:DM', e, client);
          }

          // 3 uyarıda timeout
          if (stats.count >= VOICE_GUARD.MAX_WARNINGS) {
            if (executor.moderatable) {
              const duration = VOICE_GUARD.TIMEOUT_MINUTES * 60 * 1000;
              await executor.timeout(duration, `Korumalı kullanıcıya ${stats.count} kez müdahale`).catch(() => {});
            }
            
            // Log kanalına bildir
            const embed = new EmbedBuilder()
              .setColor(0xff0000)
              .setTitle('🚫 Timeout: Korumalı Kullanıcı İhlali')
              .setDescription([
                `Kullanıcı: ${executor.user.tag} (${executor.id})`,
                `Sebep: Korumalı kullanıcıya ${stats.count} kez müdahale`,
                `Son işlem: ${action}`,
                `Süre: ${GUARD_SETTINGS.voiceProtection.timeoutMinutes} dakika`
              ].join('\n'))
              .setTimestamp();
            
            await sendLog(guild, embed);
          }
        }
      }

      // Ses kullanım istatistiklerini güncelle
      if (oldState?.channelId || newState?.channelId) {
        try {
          // Ses kanalı değişikliklerini izle
          if (oldState?.channelId) {
            // Ses kanalından ayrılma veya kanal değiştirme
            const joinTime = client.stats.getVoiceJoinTime(guild.id, memberId, oldState.channelId);
            if (joinTime) {
              const duration = Math.floor((Date.now() - joinTime) / 1000 / 60); // dakika
              if (duration > 0) {
                await client.stats.trackVoice(newState.member, duration);
              }
            }
          }

          if (newState?.channelId) {
            // Ses kanalına katılma veya kanal değiştirme
            client.stats.setVoiceJoinTime(guild.id, memberId, newState.channelId, Date.now());
          }
        } catch (err) {
          logger.error('Ses istatistiği güncellenirken hata:', err);
        }
      }

      const protectedIds = (PROTECTED_IDS || []).map(String);
      if (!protectedIds.includes(String(memberId))) return;

      // userId’yi başta sabitle (aşağıda her yerde aynı değeri kullan)
      const userId = String(memberId);

      // --- Voice session logging (opsiyonel) ---
      try {
        const joined = !oldState?.channel && !!newState?.channel;
        const left   = !!oldState?.channel && !newState?.channel;
        const moved  = !!oldState?.channel && !!newState?.channel && oldState.channel.id !== newState.channel.id;

        if (left || moved) {
          if (VoiceSession) {
            const q = { guildId: guild.id, userId, active: true };
            if (oldState?.channel?.id) q.channelId = oldState.channel.id;
            const sess = await VoiceSession.findOne(q).exec().catch(() => null);
            if (sess) {
              const leaveAt = new Date();
              const durationMs = leaveAt - sess.joinAt;
              Object.assign(sess, { leaveAt, durationMs, active: false });
              await sess.save().catch(() => {});
              const chId = LOG_CHANNELS?.VOICE_LOG;
              if (chId) {
                const ch = guild.channels.cache.get(chId) || await guild.channels.fetch(chId).catch(() => null);
                if (ch) {
                  const member = await guild.members.fetch(userId).catch(() => null);
                  const tag = member ? member.user.tag : userId;
                  const channelName = oldState?.channel?.name || oldState?.channel?.id || 'Bilinmiyor';
                  await ch.send(`🔊 **Ses oturumu bitti**\n• Kullanıcı: ${member ? `<@${userId}>` : userId} (${tag})\n• Kanal: **${channelName}**\n• Süre: **${formatDuration(durationMs)}**`).catch(() => {});
                }
              }
            }
          }
        }
        if (joined || moved) {
          if (VoiceSession && newState?.channel) {
            await VoiceSession.create({
              guildId: guild.id,
              userId,
              channelId: newState.channel.id,
              joinAt: new Date(),
              active: true,
            }).catch(() => {});
          }
        }
      } catch (e) {
        logger.error('VoiceStateUpdate:VoiceSession', e, client);
      }

      // Bot sesden atıldıysa: rejoin dene + uyar/cezalandır
      try {
        const botId = String(client.user?.id || '');
        const left = !!oldState?.channel && !newState?.channel;
        if (botId && botId === userId && left) {
          const executor = await findExecutor(guild, botId);

          // Rejoin denemesi - hemen tekrar bağlan
          try {
            const voice = (() => { try { return require('@discordjs/voice'); } catch { return null; } })();
            const targetChannelId = oldState?.channel?.id || PROTECTED_VOICE_CHANNEL;
            if (voice && targetChannelId) {
              const channel = await guild.channels.fetch(targetChannelId).catch(() => null);
              if (channel) {
                // Mevcut bağlantıyı temizle
                try {
                  const existing = voice.getVoiceConnection(channel.guild.id);
                  if (existing) {
                    existing.removeAllListeners();
                    existing.destroy().catch(() => {});
                  }
                } catch (e) {}
                
                // Kısa bir gecikme sonrası yeniden bağlan (socket'in kapanması için zaman ver)
                setTimeout(() => {
                  try {
                    const connection = voice.joinVoiceChannel({
                      channelId: channel.id,
                      guildId: channel.guild.id,
                      adapterCreator: channel.guild.voiceAdapterCreator,
                      selfDeaf: false,
                      selfMute: false,
                    });
                    
                    connection.on('error', (err) => {
                      const errMsg = err?.message || String(err);
                      if (errMsg.includes('IP discovery') || errMsg.includes('socket closed')) {
                        logger.warn('VoiceStateUpdate:BotRejoin:IPDiscovery', 'IP discovery hatası - bağlantı temizleniyor', client);
                        try {
                          connection.removeAllListeners();
                          connection.destroy().catch(() => {});
                        } catch (e) {}
                      } else {
                        logger.error('VoiceStateUpdate:BotRejoin:Connection', err, client);
                      }
                    });
                    
                    // VoiceConnectionStatus kontrolü için voice modülünü tekrar al
                    const VoiceStatus = voice.VoiceConnectionStatus || {};
                    connection.on(VoiceStatus.Ready || 'ready', () => {
                      logger.info('VoiceStateUpdate:BotRejoin', `Bot tekrar bağlandı: ${channel.id}`, client);
                    });
                  } catch (e) {
                    const errMsg = e?.message || String(e);
                    if (errMsg.includes('IP discovery') || errMsg.includes('socket closed')) {
                      logger.warn('VoiceStateUpdate:BotRejoin:IPDiscovery', 'IP discovery hatası - daha sonra tekrar denenecek', client);
                    } else {
                      logger.error('VoiceStateUpdate:BotRejoin', e, client);
                    }
                  }
                }, 1000);
              }
            }
          } catch (e) { 
            logger.error('VoiceStateUpdate:BotRejoin', e, client);
          }

          // Bağlantıyı kesen kişiyi cezalandır
          try {
            if (executor && executor.id !== client.user?.id) {
              const offender = await guild.members.fetch(executor.id).catch(() => null);
              if (offender) {
                // Önce DM gönder
                try {
                  await offender.send('la yarragım gözüne mi battı sal botuy').catch(() => {});
                } catch {}
                
                // Bağlantıyı kesen kişinin de bağlantısını kes
                if (offender.voice?.channel && guild.members.me?.permissions?.has(PermissionFlagsBits.MoveMembers)) {
                  try {
                    await offender.voice.disconnect('Bot sesten atıldı - ceza');
                    logger.info('VoiceStateUpdate:Retaliate', `${offender.tag} sesten atıldı (bot sesten attı)`, client);
                  } catch (e) {
                    logger.error('VoiceStateUpdate:Retaliate', e, client);
                  }
                }
                
                // Uyarı sayacı + 3'te timeout (owner hariç)
                const warnings = (() => { try { return require('../db/voiceWarnings'); } catch { return null; } })();
                let count = 0;
                if (warnings?.increment) count = await warnings.increment(guild.id, executor.id, 'bot_kicked', { protected: 'bot' });
                
                if (count >= 3 && guild.members.me?.permissions?.has(PermissionFlagsBits.ModerateMembers) && offender.id !== guild.ownerId) {
                  try { 
                    await offender.timeout(TIMEOUT_MS, '3 uyarı sebebiyle 10 dk timeout'); 
                    await warnings?.reset?.(guild.id, executor.id); 
                  } catch {}
                }
              }
            }
          } catch (e) { logger.error('VoiceStateUpdate:BotKicked:Punitive', e, client); }
        }
      } catch (e) { logger.error('VoiceStateUpdate:BotKicked', e, client); }

      // Cooldown
      if (inCooldown(guild.id, userId)) return;

      // Değişimler
      const serverMuteChanged = (oldState?.serverMute ?? false) !== (newState?.serverMute ?? false);
      const serverDeafChanged = (oldState?.serverDeaf ?? false) !== (newState?.serverDeaf ?? false);
      const disconnected      = !!oldState?.channel && !newState?.channel;

      // Self değişimler (kullanıcının kendi client'ı)
      const selfMuteChanged = (oldState?.selfMute ?? false) !== (newState?.selfMute ?? false);
      const selfDeafChanged = (oldState?.selfDeaf ?? false) !== (newState?.selfDeaf ?? false);
      if ((selfMuteChanged || selfDeafChanged) && !serverMuteChanged && !serverDeafChanged && !disconnected) return;

      // İlgilenilecek bir değişim yoksa çık
      if (!serverMuteChanged && !serverDeafChanged && !disconnected) return;

      // Yürütücüyü bul
      const executorUser = await findExecutor(guild, userId);

      // Whitelist/Bot/Self muafiyet
      const isSelf        = executorUser && executorUser.id === userId;
      const isBotAction   = executorUser && executorUser.id === client.user?.id;
      const isWhitelisted = executorUser && Array.isArray(VOICE_GUARD.WHITELIST_USER_IDS) &&
                            VOICE_GUARD.WHITELIST_USER_IDS.includes(String(executorUser.id));

      // Korunanın durumunu geri al (opsiyonel)
      if (VOICE_GUARD.RESTORE_PROTECTED) {
        const protectedMember = await guild.members.fetch(userId).catch(() => null);
        if (protectedMember?.voice) {
          if (serverMuteChanged && guild.members.me?.permissions?.has(PermissionFlagsBits.MuteMembers)) {
            const want = oldState?.serverMute ?? false;
            try { await protectedMember.voice.setMute(want, 'Guard: protected mute restore'); } catch {}
          }
          if (serverDeafChanged && guild.members.me?.permissions?.has(PermissionFlagsBits.DeafenMembers)) {
            const want = oldState?.serverDeaf ?? false;
            try { await protectedMember.voice.setDeaf(want, 'Guard: protected deaf restore'); } catch {}
          }
        }
      }

      // Server mute/deaf uygulanmışsa: DM + uyarı sayacı + 3’te timeout
      try {
        if ((serverMuteChanged || serverDeafChanged) && executorUser && !isBotAction) {
          const warnKey = `${guild.id}:${executorUser.id}:${userId}`;
          if (!handledWarnings.has(warnKey)) {
            const warnings = (() => { try { return require('../db/voiceWarnings'); } catch { return null; } })();
            let count = 0;
            if (warnings?.increment) {
              const type = serverMuteChanged ? 'server_mute' : 'server_deaf';
              count = await warnings.increment(guild.id, executorUser.id, type, { protectedId: userId });
            }
            try {
              const member = await guild.members.fetch(executorUser.id).catch(() => null);
              if (member) {
                await member.send(`Uyarı: Korumalı kullanıcıya (ID: ${userId}) susturma/sağırlaştırma uygulandı. Bu ${count}/3 uyarınız.`).catch(() => {});
              }
            } catch {}
            if (count >= 3 && guild.members.me?.permissions?.has(PermissionFlagsBits.ModerateMembers) && executorUser.id !== guild.ownerId) {
              try {
                const offender = await guild.members.fetch(executorUser.id).catch(() => null);
                if (offender) {
                  await offender.timeout(TIMEOUT_MS, '3 uyarı sebebiyle 10 dk timeout').catch(() => {});
                  await warnings?.reset?.(guild.id, executorUser.id);
                }
              } catch {}
            }
            markHandledWarning(guild.id, executorUser.id, userId);
          }
        }
      } catch (e) { logger.error('VoiceStateUpdate:MuteDeaf', e, client); }

      // Misilleme (executor seste ise) — self/bot/whitelist MUAF
      let actionTaken = 'none';
      const changes = [];
      if (serverMuteChanged) changes.push(`Sunucu Susturması: \`${oldState?.serverMute ? 'Açık' : 'Kapalı'} ➜ ${newState?.serverMute ? 'Açık' : 'Kapalı'}\``);
      if (serverDeafChanged) changes.push(`Sunucu Sağırlaştırması: \`${oldState?.serverDeaf ? 'Açık' : 'Kapalı'} ➜ ${newState?.serverDeaf ? 'Açık' : 'Kapalı'}\``);
      if (disconnected)      changes.push('Sesten Atma/Çıkarma');

      let executorMember = null;
      if (executorUser) executorMember = await guild.members.fetch(executorUser.id).catch(() => null);

      const retaliationEnabled =
        VOICE_GUARD.RETALIATE_MODE && VOICE_GUARD.RETALIATE_MODE !== 'none' && !(isSelf || isBotAction || isWhitelisted);

      if (retaliationEnabled && executorMember?.voice?.channel) {
        const canMove   = guild.members.me?.permissions?.has(PermissionFlagsBits.MoveMembers);
        const canMute   = guild.members.me?.permissions?.has(PermissionFlagsBits.MuteMembers);

        // Mute
        if ((VOICE_GUARD.RETALIATE_MODE === 'mute' || VOICE_GUARD.RETALIATE_MODE === 'both') && canMute) {
          try {
            await executorMember.voice.setMute(true, `Protected voice action on ${userId} (retaliation:auto-mute)`);
            actionTaken = actionTaken === 'none' ? 'server_muted' : `${actionTaken}+server_muted`;
            const sec = Number(VOICE_GUARD.AUTO_UNMUTE_SECONDS || 0);
            if (sec > 0) setTimeout(async () => { try { await executorMember.voice.setMute(false, 'auto unmute'); } catch {} }, sec * 1000);
          } catch { actionTaken = actionTaken === 'none' ? 'mute_failed' : `${actionTaken}+mute_failed`; }
        }

        // Disconnect
        if ((VOICE_GUARD.RETALIATE_MODE === 'disconnect' || VOICE_GUARD.RETALIATE_MODE === 'both') && canMove) {
          try {
            await executorMember.voice.setChannel(null, `Protected voice action on ${userId} (retaliation:disconnect)`);
            actionTaken = actionTaken === 'none' ? 'disconnected' : `${actionTaken}+disconnected`;
          } catch { actionTaken = actionTaken === 'none' ? 'disconnect_failed' : `${actionTaken}+disconnect_failed`; }
        }
      } else if (!executorUser) {
        actionTaken = 'no_executor';
      } else if (!executorMember?.voice?.channel) {
        actionTaken = 'executor_not_in_voice';
      }

      // Executor seste değilse: uyar + 3’te timeout (owner hariç)
      if (executorUser && (!executorMember || !executorMember.voice?.channel)) {
        const key = `${guild.id}:${executorUser.id}:${userId}`;
        if (!handledWarnings.has(key)) {
          const warnings = (() => { try { return require('../db/voiceWarnings'); } catch { return null; } })();
          let count = 0;
          if (warnings?.increment) {
            count = await warnings.increment(
              guild.id,
              executorUser.id,
              'Protected voice action',
              { protectedId: userId, changes, actionTaken }
            );
          }
          try {
            if (executorMember) {
              await executorMember.send(
                `Uyarı: Korumalı kullanıcıya (ID: \`${userId}\`) yönelik ses işlemi tespit edildi.\n` +
                `${changes.map(c => `• ${c}`).join('\n')}\n` +
                `Bu ${count}/3 uyarınız. 3. uyarıda 10 dk timeout uygulanacaktır.`
              ).catch(() => {});
            }
          } catch {}
          if (count >= 3 && executorMember && guild.members.me?.permissions?.has(PermissionFlagsBits.ModerateMembers) && executorUser.id !== guild.ownerId) {
            try {
              await executorMember.timeout(TIMEOUT_MS, `Protected voice action on ${userId} - 3 warnings`);
              await warnings?.reset?.(guild.id, executorMember.id);
              actionTaken = actionTaken === 'none' ? 'timeout' : `${actionTaken}+timeout`;
            } catch {}
          }
          markHandledWarning(guild.id, executorUser.id, userId);
        }
      }

      // LOG
      const embed = new EmbedBuilder()
        .setTitle('🛡️ VoiceGuard: Korumalı Kullanıcı Üzerinde İşlem')
        .setDescription([
          `**Korumalı ID:** \`${userId}\``,
          `**Değişiklik(ler):**\n${changes.map(c => `• ${c}`).join('\n') || '—'}`,
          `**Yürütücü:** ${executorUser ? `${executorUser.tag} (\`${executorUser.id}\`)` : 'Bulunamadı'}`,
          `**Aksiyon:** ${actionTaken}`,
        ].join('\n'))
        .setColor(0xF59E0B)
        .setTimestamp(new Date());
      await sendLog(guild, embed);
    } catch (err) {
      logger.error('VoiceStateUpdate', err, client);
    }
  },
};
