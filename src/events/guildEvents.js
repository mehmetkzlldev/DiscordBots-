// src/events/guildEvents.js
const { Events, ChannelType } = require('discord.js');
const serverGuard = require('../guard/serverGuard');
const logger = require('../utils/logger');

function safeCall(fnName, ...args) {
  const fn = serverGuard && typeof serverGuard[fnName] === 'function' ? serverGuard[fnName] : null;
  if (!fn) return;
  try { return fn(...args); }
  catch (e) {
    if (logger?.error) logger.error('ServerGuard', `[${fnName}] ${e?.message || e}`);
    else {
      const logger = require('../utils/logger');
      logger.error(`ServerGuard:${fnName}`, e, null);
    }
  }
}

const debounceBuckets = new Map();
function debounce(key, ms, job) {
  const t = debounceBuckets.get(key);
  if (t) clearTimeout(t);
  const nt = setTimeout(() => {
    debounceBuckets.delete(key);
    try { job(); }
    catch (e) {
      if (logger?.error) logger.error('Debounce', `[${key}] ${e?.message || e}`);
      else {
        const logger = require('../utils/logger');
        logger.error('Debounce', `${key}: ${e.message || e}`, null);
      }
    }
  }, ms);
  debounceBuckets.set(key, nt);
}

function isGuildChannel(ch) {
  return ch && 'type' in ch && ch.guildId && (
    ch.type === ChannelType.GuildText ||
    ch.type === ChannelType.GuildVoice ||
    ch.type === ChannelType.GuildAnnouncement ||
    ch.type === ChannelType.GuildStageVoice ||
    ch.type === ChannelType.GuildForum ||
    ch.type === ChannelType.GuildMedia ||
    ch.type === ChannelType.GuildCategory
  );
}

// Bot isim koruması için sabit isim
const FIXED_BOT_NAME = 'Kızıl ötesi Baby';
const botNameProtection = new Map(); // guildId -> { originalName, lastCheck }

/**
 * Loader { name, once, execute } bekliyor.
 * ready olduğumuzda tüm guild eventlerini burada kayıt ediyoruz.
 */
module.exports = {
  name: 'clientReady', // Discord.js v15 uyumluluğu
  once: true,

  async execute(client) {
    // ---- Bot Name Protection (Bot ismini koruma) - Başlangıç
    // Bot ready olduğunda tüm guild'lerde sabit ismi ayarla ve kaydet
    try {
      for (const [guildId, guild] of client.guilds.cache) {
        try {
          const botMember = await guild.members.fetch(client.user.id).catch(() => null);
          if (botMember) {
            // Eğer isim farklıysa düzelt
            if (botMember.nickname !== FIXED_BOT_NAME) {
              try {
                await botMember.setNickname(FIXED_BOT_NAME, 'Bot isim koruması: Sabit isim ayarlandı');
              } catch {}
            }
            botNameProtection.set(guildId, {
              originalName: FIXED_BOT_NAME,
              lastCheck: Date.now()
            });
          }
        } catch {}
      }
    } catch (err) {
      logger?.error('Bot isim koruması başlatma hatası', err, client).catch(() => {});
    }

    // ---- Channel
    client.on(Events.ChannelCreate, (channel) => {
      if (!isGuildChannel(channel)) return;
      safeCall('onChannelCreate', channel);
    });

    client.on(Events.ChannelDelete, (channel) => {
      if (!channel?.guildId) return;
      safeCall('onChannelDelete', channel);
    });

    client.on(Events.ChannelUpdate, (oldCh, newCh) => {
      if (!isGuildChannel(newCh)) return;
      safeCall('onChannelUpdate', oldCh, newCh);
    });

    // ---- Role
    client.on(Events.RoleCreate, (role) => {
      if (!role?.guild) return;
      safeCall('onRoleCreate', role);
    });

    client.on(Events.RoleDelete, (role) => {
      if (!role?.guild) return;
      safeCall('onRoleDelete', role);
    });

    client.on(Events.RoleUpdate, (oldRole, newRole) => {
      if (!newRole?.guild) return;
      safeCall('onRoleUpdate', oldRole, newRole);
    });

    // ---- Ban/Kick
    client.on(Events.GuildBanAdd, (ban) => {
      if (!ban?.guild) return;
      safeCall('onGuildBanAdd', ban);
    });

    client.on(Events.GuildBanRemove, (ban) => {
      if (!ban?.guild) return;
      safeCall('onGuildBanRemove', ban);
    });

    // ---- Webhook (çok sık tetiklenebilir; debounce)
    client.on(Events.WebhooksUpdate, (channel) => {
      if (!isGuildChannel(channel)) return;
      const key = `webhook:${channel.guildId}:${channel.id}`;
      debounce(key, 2000, () => safeCall('onWebhooksUpdate', channel));
    });

    // ---- Member Join/Leave
    client.on(Events.GuildMemberAdd, (member) => {
      if (!member?.guild) return;
      
      // Bot yeni bir guild'e eklendiğinde sabit ismini ayarla ve kaydet
      if (member.id === client.user.id) {
        const guildId = member.guild.id;
        
        // İsmi düzelt (async işlem, await kullanmadan)
        if (member.nickname !== FIXED_BOT_NAME) {
          member.setNickname(FIXED_BOT_NAME, 'Bot isim koruması: Sabit isim ayarlandı').catch(() => {});
        }
        
        if (!botNameProtection.has(guildId)) {
          botNameProtection.set(guildId, {
            originalName: FIXED_BOT_NAME,
            lastCheck: Date.now()
          });
        }
      }
      
      try {
        client.stats.trackMemberJoin(member.guild);
      } catch (err) {
        logger.error('Üye katılma istatistiği güncellenirken hata:', err);
      }
      safeCall('onGuildMemberAdd', member);
    });

    client.on(Events.GuildMemberRemove, (member) => {
      if (!member?.guild) return;
      try {
        client.stats.trackMemberLeave(member.guild);
      } catch (err) {
        logger.error('Üye ayrılma istatistiği güncellenirken hata:', err);
      }
      safeCall('onGuildMemberRemove', member);
    });

    // ---- Invite (opsiyonel)
    client.on(Events.InviteCreate, (invite) => {
      if (!invite?.guild) return;
      safeCall('onInviteCreate', invite);
    });

    client.on(Events.InviteDelete, (invite) => {
      if (!invite?.guild) return;
      safeCall('onInviteDelete', invite);
    });

    // ---- Emoji/Sticker (opsiyonel)
    client.on(Events.GuildEmojiCreate, (emoji) => {
      if (!emoji?.guild) return;
      safeCall('onEmojiCreate', emoji);
    });

    client.on(Events.GuildEmojiDelete, (emoji) => {
      if (!emoji?.guild) return;
      safeCall('onEmojiDelete', emoji);
    });

    client.on(Events.GuildEmojiUpdate, (oldEmoji, newEmoji) => {
      if (!newEmoji?.guild) return;
      safeCall('onEmojiUpdate', oldEmoji, newEmoji);
    });

    // ---- Error boundary (client error)
    client.on(Events.Error, (err) => safeCall('onClientError', err));

    // ---- Bot Name Protection (Bot ismini koruma)
    client.on(Events.GuildMemberUpdate, async (oldMember, newMember) => {
      try {
        // Sadece bot'un kendisi için kontrol et
        if (newMember.id !== client.user.id) return;
        if (!newMember.guild) return;

        const guild = newMember.guild;
        const guildId = guild.id;
        
        // Sabit ismi sakla (ilk kez)
        if (!botNameProtection.has(guildId)) {
          botNameProtection.set(guildId, {
            originalName: FIXED_BOT_NAME,
            lastCheck: Date.now()
          });
        }

        const protection = botNameProtection.get(guildId);
        const currentNick = newMember.nickname || null;
        const originalNick = FIXED_BOT_NAME; // Her zaman sabit isim

        // İsim değişmiş mi kontrol et
        if (currentNick !== originalNick) {
          // Anti-loop: Son 2 saniyede kontrol edildiyse atla
          if (Date.now() - protection.lastCheck < 2000) return;
          protection.lastCheck = Date.now();

          // Sabit ismine geri döndür
          try {
            await newMember.setNickname(FIXED_BOT_NAME, 'Bot isim koruması: İzinsiz değişiklik geri alındı');
          } catch (err) {
            // Eğer nickname set edilemezse (izin yoksa), null yap
            try {
              await newMember.setNickname(null, 'Bot isim koruması: İzinsiz değişiklik geri alındı');
            } catch {}
          }

          // Audit log'dan değiştireni bul
          let executor = null;
          try {
            const auditLogs = await guild.fetchAuditLogs({ 
              limit: 5, 
              type: require('discord.js').AuditLogEvent.MemberUpdate 
            }).catch(() => null);
            
            if (auditLogs) {
              const entries = auditLogs.entries.filter(entry => 
                entry.target?.id === client.user.id &&
                entry.changes?.some(change => change.key === 'nick') &&
                Date.now() - entry.createdTimestamp < 10000 // Son 10 saniye
              );
              
              if (entries.length > 0) {
                executor = entries[0].executor;
              }
            }
          } catch {}

          // Değiştirene DM gönder
          if (executor && executor.id !== client.user.id) {
            try {
              await executor.send('La belasını siktigim elleşme');
            } catch (err) {
              // DM gönderilemezse (kapalıysa) sessizce geç
            }
          }

          // Log gönder
          const logChannelId = require('../config/constants').LOG_CHANNELS?.BOT_LOG || 
                               require('../config/constants').LOG_CHANNELS?.GUARD_LOG;
          if (logChannelId) {
            try {
              const logChannel = guild.channels.cache.get(logChannelId) || 
                                await guild.channels.fetch(logChannelId).catch(() => null);
              if (logChannel) {
                const { EmbedBuilder } = require('discord.js');
                const embed = new EmbedBuilder()
                  .setColor(0xED4245) // Discord red (yumuşak kırmızı)
                  .setTitle('Bot İsim Koruması')
                  .setDescription('Bot ismi izinsiz değiştirildi ve geri alındı.')
                  .addFields(
                    { name: 'Sabit İsim', value: 'Kızıl ötesi Baby', inline: true },
                    { name: 'Değiştirilen İsim', value: currentNick || 'Yok', inline: true },
                    { name: 'Değiştiren', value: executor ? `${executor.tag} \`${executor.id}\`` : 'Bilinmiyor', inline: false }
                  )
                  .setTimestamp();
              
                await logChannel.send({ embeds: [embed] }).catch(() => {});
              }
            } catch {}
          }
        }
      } catch (err) {
        logger?.error('Bot isim koruması hatası', err, client).catch(() => {});
      }
    });

    // Bot ready olduğunda tüm guild'lerde orijinal ismi kaydet (execute içinde zaten ready event'inde çalışıyor)
    // Bu yüzden ayrı bir event listener eklemeye gerek yok, execute içinde yapılacak

    (logger?.info || console.log)('[events] guildEvents dinleyicileri kaydedildi.');
  }
};
