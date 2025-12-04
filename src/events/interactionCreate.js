// src/events/interactionCreate.js
const {
  Collection,
  PermissionFlagsBits,
  ComponentType
} = require('discord.js');
const { commands } = require('../handlers/commandHandler');
const logger = require('../utils/logger');
const EnhancedGuard = require('../guard/enhancedGuard');

// CONFIG güvenli yükleme
let CONFIG = {};
try {
  CONFIG = require('../config/constants');
} catch {
  CONFIG = {};
}

const {
  BOT_OWNER_ID = null,
  DEFAULT_EPHEMERAL = true
} = CONFIG;

const RUNNING_FLAG = Symbol('runningInteraction');
const cooldowns = new Collection(); // key: commandName:userId -> untilMs

// Guard instance for command spam
// Not: client hazır olmadan oluşturulduğu için sadece internal store amaçlı kullanılmalı
const guard = new EnhancedGuard({ guilds: { cache: new Map() } });

/* ================= helpers ================= */
const now = () => Date.now();
const sleep = (ms) => new Promise(r => setTimeout(r, ms)); // ileride işine yarayabilir

function cdKey(cmdName, userId) {
  return `${cmdName}:${userId}`;
}

function cdLeft(cmdName, userId) {
  const left = (cooldowns.get(cdKey(cmdName, userId)) || 0) - now();
  return left > 0 ? left : 0;
}

function armCooldown(cmd, userId) {
  const s = Number(cmd.cooldown || 0);
  if (!s) return;
  const until = now() + s * 1000;
  const key = cdKey(cmd.name, userId);
  cooldowns.set(key, until);
  setTimeout(() => cooldowns.delete(key), s * 1000 + 1000);
}

function safeHas(member, perm) {
  try {
    return !!member?.permissions?.has?.(perm);
  } catch {
    return false;
  }
}

function isOwner(userId) {
  try {
    if (!BOT_OWNER_ID) return false;
    return String(userId) === String(BOT_OWNER_ID);
  } catch {
    return false;
  }
}

/**
 * payload string de olabilir, object de.
 */
async function safeReply(interaction, payload, { ephemeral } = {}) {
  const basePayload = typeof payload === 'string' ? { content: payload } : (payload || {});
  const eph = typeof ephemeral === 'boolean'
    ? ephemeral
    : (interaction.commandName
        ? (basePayload?.ephemeral ?? DEFAULT_EPHEMERAL) // slash default
        : true); // components/modal varsayılan true (güvenli)

  try {
    if (interaction.replied || interaction.deferred) {
      return await interaction
        .followUp({ ...basePayload, ephemeral: eph })
        .catch(() => {});
    }
    return await interaction
      .reply({ ...basePayload, ephemeral: eph })
      .catch(async () => {
        try {
          return await interaction.followUp({ ...basePayload, ephemeral: eph });
        } catch {}
      });
  } catch {}
}

async function safeDefer(interaction, { ephemeral } = {}) {
  const eph = typeof ephemeral === 'boolean' ? ephemeral : DEFAULT_EPHEMERAL;
  try {
    if (!interaction.deferred && !interaction.replied) {
      if (interaction.isMessageComponent?.()) {
        await interaction.deferUpdate().catch(() => {});
      } else {
        await interaction.deferReply({ ephemeral: eph }).catch(() => {});
      }
    }
  } catch {}
}

function buildArgsFromOptions(interaction) {
  const o = interaction.options;
  if (!o) return { subcommand: null, group: null, options: {} };
  let sub = null, group = null;
  try { sub = o.getSubcommand(false) || null; } catch {}
  try { group = o.getSubcommandGroup(false) || null; } catch {}

  const options = {};
  for (const opt of o.data ?? []) {
    // düz ve nested paramları düzleştir
    if (opt.type === 1 /*SUB_COMMAND*/ || opt.type === 2 /*SUB_COMMAND_GROUP*/) {
      for (const p of (opt.options ?? [])) options[p.name] = p.value;
    } else {
      options[opt.name] = opt.value;
    }
  }
  return { subcommand: sub, group, options };
}

/**
 * DM durumunda guildId undefined olmasın diye
 */
function getGuildId(interaction) {
  return interaction.guild?.id || 'dm';
}

/* -------- Component routing helpers --------
   Komut dosyanın export edebileceği opsiyonel handler’lar:
   - onButton(interaction)
   - onSelect(interaction)
   - onModal(interaction)
   - onAutocomplete(interaction)
   - onContext(interaction) // user/message
------------------------------------------------ */
function findCommandByCustomId(customId) {
  if (!customId || typeof customId !== 'string') return null;

  // 1) "name:xxx" prefiksi
  const prefixName = customId.split(':')[0];
  if (prefixName && commands.has(prefixName)) return commands.get(prefixName);

  // 2) registered customIds
  for (const [, cmd] of commands) {
    if (Array.isArray(cmd.customIds) && cmd.customIds.includes(customId)) return cmd;
    if (typeof cmd.matchCustomId === 'function') {
      try {
        if (cmd.matchCustomId(customId)) return cmd;
      } catch {}
    }
  }
  return null;
}

/* ================= permission & rate gates ================= */
function gateChecks(cmd, interaction) {
  const res = { ok: true, reason: null };
  const inGuild = !!interaction.guild;

  if (cmd.guildOnly !== false && !inGuild) {
    res.ok = false; res.reason = 'Bu komut sadece sunucularda kullanılabilir.';
    return res;
  }

  if (cmd.ownerOnly && !isOwner(interaction.user.id)) {
    res.ok = false; res.reason = 'Bu komut sadece bot sahibine açıktır.';
    return res;
  }

  if (cmd.modOnly && inGuild) {
    const m = interaction.member;
    const isMod =
      safeHas(m, PermissionFlagsBits.KickMembers) ||
      safeHas(m, PermissionFlagsBits.BanMembers) ||
      safeHas(m, PermissionFlagsBits.ModerateMembers) ||
      safeHas(m, PermissionFlagsBits.Administrator);
    if (!isMod) {
      res.ok = false; res.reason = 'Bu komutu kullanmak için yetkin yok.';
      return res;
    }
  }

  if (Array.isArray(cmd.userPerms) && inGuild) {
    const m = interaction.member;
    const ok = cmd.userPerms.every(p => safeHas(m, p));
    if (!ok) {
      res.ok = false; res.reason = 'Gerekli kullanıcı izinleri yok.';
      return res;
    }
  }

  if (Array.isArray(cmd.botPerms) && inGuild) {
    const me = interaction.guild?.members?.me;
    const ok = cmd.botPerms.every(p => safeHas(me, p));
    if (!ok) {
      res.ok = false; res.reason = 'Botun gerekli izinleri yok.';
      return res;
    }
  }

  return res;
}

/**
 * Slash & context komutları için ortak rate limit kontrolleri.
 * Owner için spam + cooldown bypass var.
 */
function rateChecks(cmd, interaction) {
  const userId = interaction.user.id;

  // Owner her şeyi bypass edebilir
  if (isOwner(userId)) return { ok: true, reason: null };

  const guildId = getGuildId(interaction);

  // Guard spam kontrolü
  try {
    const spamCheck = guard.isCommandSpamming(guildId, userId);
    if (spamCheck?.blocked) {
      const remaining = Math.ceil(spamCheck.remainingMs / 1000);
      return {
        ok: false,
        reason: `Çok hızlı komut kullanıyorsun! 🚫 ${remaining} saniye sonra tekrar dene.`
      };
    }
  } catch (e) {
    // Guard patlarsa botu düşürmesin
    logger?.warn?.('[interaction] guard spam kontrolü hata verdi:', e);
  }

  // Cooldown kontrolü
  const left = cdLeft(cmd.name, userId);
  if (left > 0) {
    return {
      ok: false,
      reason: `Yavaş 🙂 ${Math.ceil(left / 1000)} sn sonra tekrar dene.`
    };
  }

  return { ok: true, reason: null };
}

/* ================= main ================= */
module.exports = {
  name: 'interactionCreate',
  once: false,

  /**
   * @param {import('discord.js').Client} client
   * @param {import('discord.js').Interaction} interaction
   */
  async execute(client, interaction) {
    const start = now();

    try {
      // Tek-çalıştır koruması
      if (interaction[RUNNING_FLAG]) return;
      interaction[RUNNING_FLAG] = true;

      // Basit trace log
      try {
        const type = interaction.type ?? 'unknown';
        const userTag = interaction.user?.tag || interaction.user?.id || 'unknown-user';
        logger?.debug?.(
          `[interaction] type=${type} user=${userTag} (${interaction.user?.id || 'n/a'})`
        );
      } catch {}

      /* ---------- AUTOCOMPLETE ---------- */
      if (interaction.isAutocomplete?.()) {
        const cmd = commands.get(interaction.commandName);
        if (cmd?.onAutocomplete) {
          try {
            await cmd.onAutocomplete(interaction);
          } catch (e) {
            logger?.error?.('[interaction] autocomplete error:', e?.stack || e);
          }
        } else {
          try { await interaction.respond([]).catch(() => {}); } catch {}
        }
        return;
      }

      /* ---------- CONTEXT MENU (User/Message) ---------- */
      if (interaction.isUserContextMenuCommand?.() || interaction.isMessageContextMenuCommand?.()) {
        const cmd = commands.get(interaction.commandName);
        if (!cmd) return;

        const gates = gateChecks(cmd, interaction);
        if (!gates.ok) {
          await safeReply(interaction, gates.reason);
          return;
        }

        const rate = rateChecks(cmd, interaction);
        if (!rate.ok) {
          await safeReply(interaction, rate.reason);
          return;
        }

        if (cmd.defer !== false) {
          await safeDefer(interaction, { ephemeral: !!cmd.ephemeral });
        }

        try {
          if (typeof cmd.onContext === 'function') {
            await cmd.onContext(interaction);
          } else if (typeof cmd.slashExecute === 'function') {
            // Bazı komutlar context ve slash aynı mantığı kullanabilir
            await cmd.slashExecute(interaction);
          } else if (typeof cmd.execute === 'function') {
            await cmd.execute(client, interaction);
          } else {
            await safeReply(interaction, 'Komut uygun biçimde tanımlı değil.');
          }
        } catch (e) {
          logger?.error?.('[interaction] context error:', e?.stack || e);
          await safeReply(interaction, 'Komut çalıştırılırken hata oluştu.');
        } finally {
          armCooldown(cmd, interaction.user.id);
          try { delete interaction[RUNNING_FLAG]; } catch {}
        }
        return;
      }

      /* ---------- MESSAGE COMPONENTS (Button/Select) ---------- */
      if (interaction.isMessageComponent?.()) {
        const customId = interaction.customId;
        
        // Stats period selection buttons (sadece interaction için, collector'lar kendi handle ediyor)
        if (typeof customId === 'string' && customId.startsWith('stats_period_')) {
          try {
            const parts = customId.split('_');
            const userId = parts[2];
            const period = parts[3];
            
            if (interaction.user.id !== userId) {
              await safeReply(interaction, { content: 'Bu buton sana ait değil 🙂', ephemeral: true });
              return;
            }
            
            // Sadece interaction için defer (message collector'lar kendi handle ediyor)
            if (!interaction.deferred && !interaction.replied) {
              await interaction.deferUpdate().catch(() => {});
            }
            
            // Stats komutunu bul ve showStatsSlash fonksiyonunu çağır
            const statsCmd = commands.get('istatistik');
            if (statsCmd && typeof statsCmd.showStatsSlash === 'function' && interaction.message) {
              await statsCmd.showStatsSlash(interaction, period, client, interaction.message);
            } else if (client.stats && interaction.message) {
              // Fallback: Direkt stats göster
              try {
                const loadingEmbed = new EmbedBuilder()
                  .setColor('#0099FF')
                  .setTitle('⏳ İstatistikler Hesaplanıyor...')
                  .setDescription('Lütfen bekleyin, veriler toplanıyor.')
                  .setTimestamp();
                
                await interaction.message.edit({ embeds: [loadingEmbed] }).catch(() => {});
                
                const stats = await client.stats.getStats(interaction.guild, period);
                if (stats) {
                  const embed = await client.stats.createStatsEmbed(interaction.guild, stats, period);
                  if (embed) {
                    await interaction.message.edit({ embeds: [embed], components: [] }).catch(() => {});
                  }
                } else {
                  const errorEmbed = new EmbedBuilder()
                    .setColor('#FFA500')
                    .setTitle('⚠️ İstatistik Bulunamadı')
                    .setDescription('Bu dönem için istatistik bulunamadı.')
                    .setTimestamp();
                  await interaction.message.edit({ embeds: [errorEmbed], components: [] }).catch(() => {});
                }
              } catch (e) {
                logger?.error?.('[interaction] stats fallback error:', e?.stack || e);
              }
            }
            return;
          } catch (e) {
            logger?.error?.('[interaction] stats button error:', e?.stack || e);
            if (!interaction.deferred && !interaction.replied) {
              await safeReply(interaction, { content: 'İstatistik gösterilirken hata oluştu.', ephemeral: true });
            }
            return;
          }
        }

        // Guard verification button handling (DM verification)
        try {
          if (typeof customId === 'string' && customId.startsWith('guard_verify:')) {
            const parts = customId.split(':'); // guard_verify:guildId:userId
            const guildId = parts[1];
            const targetId = parts[2];
            if (interaction.user.id !== targetId) {
              await safeReply(interaction, { content: 'Bu buton sana ait değil 🙂', ephemeral: true });
              return;
            }
            await interaction.deferUpdate().catch(() => {});
            const guild = client.guilds.cache.get(guildId) ||
              await client.guilds.fetch(guildId).catch(() => null);

            if (!guild) {
              await safeReply(interaction, { content: 'Sunucu bulunamadı.', ephemeral: true });
              return;
            }
            const member = await guild.members.fetch(targetId).catch(() => null);
            if (!member) {
              await safeReply(interaction, { content: 'Sunucuda üye bulunamadı.', ephemeral: true });
              return;
            }

            // Remove unregistered role
            const roleId = CONFIG.ROLES?.UNREGISTERED_ROLE || CONFIG.UNREGISTERED_ROLE;
            if (roleId) {
              const unregRole = guild.roles.cache.get(roleId) ||
                await guild.roles.fetch(roleId).catch(() => null);
              if (unregRole && member.roles.cache.has(unregRole.id) && member.manageable) {
                await member.roles.remove(unregRole, 'Guard: Doğrulama başarılı').catch(() => {});
              }
            }

            // Try to find a sensible member role by common names
            const candidateNames = ['Üye', 'uye', 'Member', 'Kayıtlı', 'Registered', 'Kayıtlı Üye'];
            let memberRole = null;
            for (const name of candidateNames) {
              memberRole = guild.roles.cache.find(
                r => r.name?.toLowerCase?.() === name.toLowerCase()
              );
              if (memberRole) break;
            }
            if (memberRole && member.manageable) {
              await member.roles.add(memberRole, 'Guard: Doğrulama sonrası üye rolü').catch(() => {});
            }

            try {
              await interaction.editReply?.({
                content: 'Doğrulama başarılı! Üye rolleri verildi.',
                components: []
              });
            } catch {}
            return;
          }
        } catch (e) {
          logger?.error?.('[interaction] guard verify handling error:', e);
        }

        const cmd = findCommandByCustomId(customId);
        if (!cmd) return;

        const gates = gateChecks(cmd, interaction);
        if (!gates.ok) {
          await safeReply(interaction, gates.reason);
          return;
        }

        try {
          if (interaction.componentType === ComponentType.Button &&
              typeof cmd.onButton === 'function') {
            await cmd.onButton(interaction);
          } else if (
            (
              interaction.componentType === ComponentType.StringSelect ||
              interaction.componentType === ComponentType.UserSelect ||
              interaction.componentType === ComponentType.RoleSelect ||
              interaction.componentType === ComponentType.ChannelSelect ||
              interaction.componentType === ComponentType.MentionableSelect
            ) &&
            typeof cmd.onSelect === 'function'
          ) {
            await cmd.onSelect(interaction);
          } else {
            // güvenli fallback
            await safeReply(interaction, 'Bu bileşen şu an desteklenmiyor.');
          }
        } catch (e) {
          logger?.error?.('[interaction] component error:', e?.stack || e);
          if (!interaction.replied && !interaction.deferred) {
            await safeReply(interaction, 'Bir hata oluştu.');
          }
        } finally {
          try { delete interaction[RUNNING_FLAG]; } catch {}
        }
        return;
      }

      /* ---------- MODAL SUBMIT ---------- */
      if (interaction.isModalSubmit?.()) {
        const cmd = findCommandByCustomId(interaction.customId);
        if (!cmd) return;

        const gates = gateChecks(cmd, interaction);
        if (!gates.ok) {
          await safeReply(interaction, gates.reason);
          return;
        }

        try {
          if (typeof cmd.onModal === 'function') {
            await cmd.onModal(interaction);
          } else {
            await safeReply(interaction, 'Bu modal için handler tanımlı değil.');
          }
        } catch (e) {
          logger?.error?.('[interaction] modal error:', e?.stack || e);
          await safeReply(interaction, 'Bir hata oluştu.');
        } finally {
          try { delete interaction[RUNNING_FLAG]; } catch {}
        }
        return;
      }

      /* ---------- SLASH (ChatInputCommand) ---------- */
      if (interaction.isChatInputCommand?.()) {
        const cmd = commands.get(interaction.commandName);
        if (!cmd) {
          await safeReply(interaction, 'Bilinmeyen komut.');
          return;
        }

        const gates = gateChecks(cmd, interaction);
        if (!gates.ok) {
          await safeReply(interaction, gates.reason);
          return;
        }

        const rate = rateChecks(cmd, interaction);
        if (!rate.ok) {
          await safeReply(interaction, rate.reason);
          return;
        }

        // Komut argümanlarını çıkar (opsiyonel olarak komuta geçiyoruz)
        const parsed = buildArgsFromOptions(interaction);

        if (cmd.defer !== false) {
          await safeDefer(interaction, { ephemeral: !!cmd.ephemeral });
        }

        try {
          if (typeof cmd.slashExecute === 'function') {
            // İmza 1: slashExecute(interaction, parsedArgs)
            // İmza 2: slashExecute(interaction)
            const takesArgs = cmd.slashExecute.length >= 2;
            await (takesArgs
              ? cmd.slashExecute(interaction, parsed)
              : cmd.slashExecute(interaction));
          } else if (typeof cmd.execute === 'function') {
            await cmd.execute(client, interaction, parsed);
          } else {
            await safeReply(interaction, 'Komut uygun biçimde tanımlı değil.');
          }
        } catch (e) {
          logger?.error?.('[interaction] slash error:', e?.stack || e);
          await safeReply(interaction, 'Komut çalıştırılırken hata oluştu.');
          try { await logger?.error?.('SlashCmd', e, client); } catch {}
        } finally {
          try {
            // Komut kullanım istatistiklerini güncelle
            await client?.stats?.trackCommand?.(cmd.name, interaction.guild);
          } catch (err) {
            logger?.error?.('Komut istatistiği güncellenirken hata:', err);
          }

          armCooldown(cmd, interaction.user.id);
          try { delete interaction[RUNNING_FLAG]; } catch {}
        }
        return;
      }

      // diğer interaction türleri sessizce geçilir
    } catch (err) {
      logger?.error?.('[interactionCreate] fatal:', err?.stack || err);
      try {
        if (interaction && !interaction.replied && !interaction.deferred) {
          await safeReply(interaction, 'Beklenmeyen bir hata oluştu.');
        }
      } catch {}
    } finally {
      try { delete interaction?.[RUNNING_FLAG]; } catch {}
      const elapsed = now() - start;
      try {
        logger?.debug?.(`[interaction] tamamlandı ${elapsed}ms`);
      } catch {}
    }
  }
};
