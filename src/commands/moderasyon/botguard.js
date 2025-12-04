// src/commands/moderasyon/botguard.js
const {
  Collection,
  Events,
  AuditLogEvent,
  PermissionFlagsBits,
} = require('discord.js');
const { LOG_CHANNELS, PROTECTED_IDS } = require('../../config/constants');
const logger = require('../../utils/logger');

// PROTECTED_IDS’in ilk elemanını bot üyesi kabul ediyoruz (senin verdiğin ID ile uyumlu)
const BOT_ID = String((PROTECTED_IDS && PROTECTED_IDS[0]) || '1322599455421104201');

// İlk görülen durumu kilitle (takma ad + roller)
const STRICT_LOCK = true;

// Döngü ve “spam rollback” önlemek için throttle penceresi
const RESTORE_THROTTLE_MS = 1500;

// Self-heal periyodu (rol/nick bozulursa düzeltir)
const SELF_HEAL_INTERVAL_MS = 60_000;

const log = {
  info: (...a) => {
    logger.info('BotGuard', a.join(' '), null);
  },
  warn: (...a) => {
    logger.warn('BotGuard', a.join(' '), null);
  },
  error: (...a) => {
    logger.error('BotGuard', a.join(' '), null);
  },
};

async function sendGuardLog(guild, payload) {
  try {
    const chId = LOG_CHANNELS?.GUARD_LOG || LOG_CHANNELS?.BOT_LOG;
    if (!chId) return;
    const ch =
      guild.channels.cache.get(chId) ||
      (await guild.channels.fetch(chId).catch(() => null));
    if (ch) await ch.send(payload).catch(() => {});
  } catch {}
}

// Audit Log’tan işlemi kimin yaptığına bakar (son 15 sn)
async function findExecutor(guild, type, targetId) {
  try {
    if (!guild.members.me?.permissions?.has(PermissionFlagsBits.ViewAuditLog)) {
      return null;
    }
    const fetched = await guild
      .fetchAuditLogs({ type, limit: 8 })
      .catch(() => null);
    if (!fetched) return null;

    const now = Date.now();
    // Discord.js v14’te fetched.entries bir Collection’dır
    const entry = [...fetched.entries.values()].find((e) => {
      const okTarget = e?.target?.id === targetId;
      const fresh = now - (e?.createdTimestamp || 0) < 15_000;
      return okTarget && fresh;
    });
    return entry?.executor ?? null;
  } catch {
    return null;
  }
}

function register(client, externalLogger) {
  const logger = externalLogger || log;

  // guildId -> { nick: string|null, roles: Set<string> }
  const desiredState = new Collection();
  // guildId -> son restore time (ms)
  const restoring = new Map();

  function isThrottled(guildId) {
    const last = restoring.get(guildId) || 0;
    return Date.now() - last < RESTORE_THROTTLE_MS;
  }
  function markRestored(guildId) {
    restoring.set(guildId, Date.now());
  }

  async function captureDesiredForGuild(guild) {
    const me = await guild.members.fetch(BOT_ID).catch(() => null);
    if (!me) return;

    // İlk yakaladığını kilitle (STRICT_LOCK true ise)
    const prev = desiredState.get(guild.id);
    desiredState.set(guild.id, {
      nick: STRICT_LOCK ? me.nickname ?? null : prev?.nick ?? me.nickname ?? null,
      roles: new Set(
        me.roles.cache
          .filter((r) => r.id !== guild.id) // @everyone hariç
          .map((r) => r.id)
      ),
    });
  }

  const onReady = async () => {
    for (const [, guild] of client.guilds.cache) {
      await captureDesiredForGuild(guild);
    }
    logger.info(`[BotGuard] Kilitlenen guild sayısı: ${desiredState.size}`);
  };

  // v14 & v15 uyumlu tetikleme
  client.once?.('ready', onReady);
  client.once?.(Events.ClientReady ?? 'clientReady', onReady);

  client.on(Events.GuildCreate ?? 'guildCreate', async (guild) => {
    await captureDesiredForGuild(guild);
    logger.info(`[BotGuard] Yeni guild kilitlendi: ${guild.name}`);
  });

  // Nick / Rol değişimlerini izler
  client.on(
    Events.GuildMemberUpdate ?? 'guildMemberUpdate',
    async (oldMember, newMember) => {
      try {
        if (!newMember?.guild) return;
        if (newMember.id !== BOT_ID) return; // sadece bot üyesini koruyoruz
        const guild = newMember.guild;
        const guildId = guild.id;

        if (!desiredState.has(guildId)) {
          await captureDesiredForGuild(guild);
        }
        const desired = desiredState.get(guildId);
        if (!desired) return;

        if (isThrottled(guildId)) return;

        const me = guild.members.me;
        const canNick = me?.permissions?.has(PermissionFlagsBits.ManageNicknames);
        const canRoles = me?.permissions?.has(PermissionFlagsBits.ManageRoles);

        const currentNick = newMember.nickname ?? null;
        const currentRoles = new Set(
          newMember.roles.cache.filter((r) => r.id !== guild.id).map((r) => r.id)
        );

        const nickChanged = desired.nick !== currentNick;

        let rolesChanged = false;
        if (desired.roles.size !== currentRoles.size) {
          rolesChanged = true;
        } else {
          for (const id of desired.roles) {
            if (!currentRoles.has(id)) {
              rolesChanged = true;
              break;
            }
          }
        }

        if (!nickChanged && !rolesChanged) return;

        // Kim değiştirdi (best-effort)
        const byNick = nickChanged
          ? await findExecutor(guild, AuditLogEvent.MemberUpdate, BOT_ID)
          : null;
        const byRoles = rolesChanged
          ? await findExecutor(guild, AuditLogEvent.MemberRoleUpdate, BOT_ID)
          : null;

        // Hemen throttle’a işaretle — olası event döngülerini kes
        markRestored(guildId);

        // Önce roller (hiyerarşi önemli)
        if (rolesChanged) {
          if (canRoles) {
            await newMember.roles
              .set(Array.from(desired.roles))
              .catch(() => {});
            await sendGuardLog(guild, {
              embeds: [
                {
                  title: '🛡️ BotGuard: Roller geri alındı',
                  color: 0xf59e0b,
                  description:
                    'Botun rol seti değiştirildi, eski haline getirildi.',
                  fields: [
                    {
                      name: 'Sunucu',
                      value: `${guild.name} (\`${guild.id}\`)`,
                    },
                    {
                      name: 'Değiştiren',
                      value: byRoles
                        ? `${byRoles.tag} (\`${byRoles.id}\`)`
                        : 'Bilinmiyor',
                      inline: true,
                    },
                  ],
                  timestamp: new Date().toISOString(),
                },
              ],
            });
            // Eğer yürütücü bulunmuşsa, uyarı gönder ve 10 dk timeout uygula (yetki varsa)
            try {
              if (byRoles && byRoles.id && byRoles.id !== client.user?.id && byRoles.id !== guild.ownerId) {
                const offender = await guild.members.fetch(byRoles.id).catch(() => null);
                if (offender) {
                  try {
                    await offender.send('Uyarı: Sunucuda korunan bot üzerinde izinsiz rol değişikliği tespit edildi. 10 dakika boyunca timeoutlandınız.').catch(() => {});
                  } catch {}
                  if (me?.permissions?.has(PermissionFlagsBits.ModerateMembers)) {
                    try { await offender.timeout(10 * 60 * 1000, 'Unauthorized role change on protected bot'); } catch (err) { /* ignore */ }
                  }
                }
              }
            } catch (err) { 
              logger.error('BotGuard:RolePunitive', err, client);
            }
          } else {
            await sendGuardLog(guild, {
              embeds: [
                {
                  title: '⚠️ BotGuard: Roller değişti ama geri alınamadı',
                  color: 0xdc2626,
                  description:
                    'Botta ManageRoles izni yok veya rol hiyerarşisi engelliyor.',
                  fields: [
                    {
                      name: 'Sunucu',
                      value: `${guild.name} (\`${guild.id}\`)`,
                    },
                    {
                      name: 'Değiştiren',
                      value: byRoles
                        ? `${byRoles.tag} (\`${byRoles.id}\`)`
                        : 'Bilinmiyor',
                      inline: true,
                    },
                  ],
                  timestamp: new Date().toISOString(),
                },
              ],
            });
            // Eğer roller geri alınamadıysa bile yürütücü bulunmuşsa uyar ve timeout dene
            try {
              if (byRoles && byRoles.id && byRoles.id !== client.user?.id && byRoles.id !== guild.ownerId) {
                const offender = await guild.members.fetch(byRoles.id).catch(() => null);
                if (offender) {
                  try { await offender.send('Uyarı: Sunucuda korunan bot üzerinde izinsiz rol değişikliği tespit edildi. Roller geri alınamadı ancak bu işlem yetkisizdir. 10 dakika boyunca timeout uygulanabilir.').catch(() => {}); } catch {}
                  if (me?.permissions?.has(PermissionFlagsBits.ModerateMembers)) {
                    try { await offender.timeout(10 * 60 * 1000, 'Unauthorized role change on protected bot'); } catch (err) { /* ignore */ }
                  }
                }
              }
            } catch (err) { 
              logger.error('BotGuard:RolePunitive:NoPerm', err, client);
            }
          }
        }

        // Sonra nick
        if (nickChanged) {
          if (canNick) {
            await newMember.setNickname(desired.nick).catch(() => {});
            await sendGuardLog(guild, {
              embeds: [
                {
                  title: '🛡️ BotGuard: İsim/Nick geri alındı',
                  color: 0x3b82f6,
                  description:
                    'Botun takma adı değiştirildi, eski haline getirildi.',
                  fields: [
                    {
                      name: 'Beklenen',
                      value: `${desired.nick ?? '— (takma ad yok)'}`,
                      inline: true,
                    },
                    {
                      name: 'Yakalanan',
                      value: `${currentNick ?? '—'}`,
                      inline: true,
                    },
                    {
                      name: 'Değiştiren',
                      value: byNick
                        ? `${byNick.tag} (\`${byNick.id}\`)`
                        : 'Bilinmiyor',
                      inline: true,
                    },
                  ],
                  timestamp: new Date().toISOString(),
                },
              ],
            });
          } else {
            await sendGuardLog(guild, {
              embeds: [
                {
                  title: '⚠️ BotGuard: Nick değişti ama geri alınamadı',
                  color: 0xdc2626,
                  description: 'Botta ManageNicknames izni yok.',
                  fields: [
                    {
                      name: 'Beklenen',
                      value: `${desired.nick ?? '— (takma ad yok)'}`,
                      inline: true,
                    },
                    {
                      name: 'Yakalanan',
                      value: `${currentNick ?? '—'}`,
                      inline: true,
                    },
                    {
                      name: 'Değiştiren',
                      value: byNick
                        ? `${byNick.tag} (\`${byNick.id}\`)`
                        : 'Bilinmiyor',
                      inline: true,
                    },
                  ],
                  timestamp: new Date().toISOString(),
                },
              ],
            });
          }
        }
      } catch (e) {
        logger.error('[BotGuard] guildMemberUpdate işlem hatası:', e);
      }
    }
  );

  // Periyodik self-heal: roller/nick bozulmuşsa düzelt
  setInterval(async () => {
    try {
      for (const [, guild] of client.guilds.cache) {
        const st = desiredState.get(guild.id);
        if (!st) continue;
        const member = await guild.members.fetch(BOT_ID).catch(() => null);
        if (!member) continue;

        const me = guild.members.me;
        const canNick = me?.permissions?.has(PermissionFlagsBits.ManageNicknames);
        const canRoles = me?.permissions?.has(PermissionFlagsBits.ManageRoles);

        // Nick düzelt
        const currentNick = member.nickname ?? null;
        if (st.nick !== currentNick && canNick) {
          // throttle koy
          if (!isThrottled(guild.id)) {
            markRestored(guild.id);
            await member.setNickname(st.nick).catch(() => {});
          }
        }

        // Roller düzelt
        const currentRoles = new Set(
          member.roles.cache.filter((r) => r.id !== guild.id).map((r) => r.id)
        );
        let rolesChanged = st.roles.size !== currentRoles.size;
        if (!rolesChanged) {
          for (const id of st.roles) {
            if (!currentRoles.has(id)) {
              rolesChanged = true;
              break;
            }
          }
        }
        if (rolesChanged && canRoles) {
          if (!isThrottled(guild.id)) {
            markRestored(guild.id);
            await member.roles.set(Array.from(st.roles)).catch(() => {});
          }
        }
      }
    } catch (e) {
      logger.error('[BotGuard] self-heal hata:', e);
    }
  }, SELF_HEAL_INTERVAL_MS);

  logger.info('[BotGuard] Korumalar aktif (taç sahibi dahil).');
}

module.exports = { register };
