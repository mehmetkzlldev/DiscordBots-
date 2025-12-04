const { SlashCommandBuilder, EmbedBuilder, PermissionFlagsBits, ActionRowBuilder, ButtonBuilder, ButtonStyle } = require('discord.js');
const { restoreServerRoles, snapshotServerRoles } = require('../../guard/roleSnapshots');
const { LOG_CHANNELS } = require('../../config/constants');
const logger = require('../../utils/logger');
const fs = require('fs');
const path = require('path');

// Snapshot dosyası yolu
const SERVER_ROLES_SNAPSHOT_FILE = path.resolve(__dirname, '..', '..', 'backups', 'guard-server-roles-snapshots.json');

// Snapshot bilgilerini oku
function getSnapshotInfo(guildId) {
  try {
    if (!fs.existsSync(SERVER_ROLES_SNAPSHOT_FILE)) {
      return null;
    }
    const data = JSON.parse(fs.readFileSync(SERVER_ROLES_SNAPSHOT_FILE, 'utf8'));
    const entry = data[guildId];
    if (!entry) return null;
    
    return {
      roles: entry.roles || [],
      timestamp: entry.ts || Date.now(),
      roleCount: entry.roles?.length || 0
    };
  } catch (e) {
    return null;
  }
}

// Renk formatı
function formatColor(color) {
  if (!color || color === 0) return 'Varsayılan';
  return `#${color.toString(16).padStart(6, '0').toUpperCase()}`;
}

// Tarih formatı
function formatDate(timestamp) {
  const date = new Date(timestamp);
  return date.toLocaleString('tr-TR', { 
    year: 'numeric', 
    month: 'long', 
    day: 'numeric', 
    hour: '2-digit', 
    minute: '2-digit' 
  });
}

// Rol listesini formatla (max 1024 karakter)
function formatRoleList(roles, existingRoleIds, maxLength = 1024) {
  const missing = roles.filter(r => !existingRoleIds.has(r.id));
  if (missing.length === 0) return 'Geri yüklenecek rol yok';
  
  let text = '';
  const maxShow = 15;
  for (const role of missing.slice(0, maxShow)) {
    const color = formatColor(role.color);
    const emoji = role.unicodeEmoji || (role.icon ? '🎨' : '⚪');
    const hoist = role.hoist ? '📌' : '';
    const mentionable = role.mentionable ? '@' : '';
    text += `${emoji} ${hoist}${mentionable}**${role.name}** (${color})\n`;
    if (text.length > maxLength - 50) {
      text += `\n... ve ${Math.max(0, missing.length - maxShow)} rol daha`;
      break;
    }
  }
  if (missing.length > maxShow && text.length < maxLength - 50) {
    text += `\n... ve ${missing.length - maxShow} rol daha`;
  }
  return text || 'Geri yüklenecek rol yok';
}

// Ortak onay embed'i oluştur
function createConfirmEmbed(guild, snapshotInfo, user) {
  const existingRoleIds = new Set(guild.roles.cache.map(r => r.id));
  const missingRoles = snapshotInfo ? snapshotInfo.roles.filter(r => !existingRoleIds.has(r.id)) : [];
  const missingCount = missingRoles.length;
  const totalInSnapshot = snapshotInfo ? snapshotInfo.roleCount : 0;
  const existingCount = totalInSnapshot - missingCount;

  const embed = new EmbedBuilder()
    .setColor('#FFFF00')
    .setTitle('⚠️ Sunucu Rollerini Geri Yükle')
    .setDescription('Sunucudaki silinen rolleri snapshot\'tan geri yüklemek istediğinizden emin misiniz?')
    .addFields(
      {
        name: '📊 Snapshot Bilgileri',
        value: snapshotInfo 
          ? `**Alınma Tarihi:** ${formatDate(snapshotInfo.timestamp)}\n**Toplam Rol:** ${totalInSnapshot}\n**Mevcut:** ${existingCount}\n**Geri Yüklenecek:** ${missingCount}`
          : 'Snapshot bulunamadı',
        inline: false
      }
    )
    .setFooter({ text: 'Bu işlem geri alınamaz' })
    .setTimestamp();

  if (missingCount > 0 && snapshotInfo) {
    const preview = formatRoleList(snapshotInfo.roles, existingRoleIds, 800);
    embed.addFields({
      name: `📋 Geri Yüklenecek Roller (${missingCount} adet)`,
      value: preview.length > 1024 ? preview.substring(0, 1021) + '...' : preview,
      inline: false
    });
  }

  if (missingCount === 0 && snapshotInfo) {
    embed.setDescription('✅ Tüm roller zaten mevcut! Geri yüklenecek rol bulunmuyor.');
  } else if (!snapshotInfo) {
    embed.setDescription('❌ Bu sunucu için snapshot bulunamadı.\n\n**Not:**\n• Roller silindiğinde otomatik snapshot alınır\n• `.rollerisil` komutu kullanıldığında tüm roller snapshot\'a kaydedilir');
  } else {
    embed.addFields({
      name: 'ℹ️ Bu İşlem',
      value: '• Mevcut rolleri etkilemez\n• Yalnızca snapshot\'ta kayıtlı ve silinmiş rolleri yeniden oluşturur\n• Rol isimleri, renkleri, izinleri ve pozisyonları korunur',
      inline: false
    });
  }

  return embed;
}

// Prefix command desteği
async function executeMessage(client, message, args = []) {
    if (!message.guild) {
        return message.reply('❌ Bu komut sadece sunucularda kullanılabilir.');
    }
    
    if (!message.member.permissions.has(PermissionFlagsBits.ManageRoles)) {
        return message.reply('❌ Bu komutu kullanmak için **Rolleri Yönet** izni gerekli.');
    }

    // Snapshot bilgilerini al
    const snapshotInfo = getSnapshotInfo(message.guild.id);
    const existingRoleIds = new Set(message.guild.roles.cache.map(r => r.id));
    const missingRoles = snapshotInfo ? snapshotInfo.roles.filter(r => !existingRoleIds.has(r.id)) : [];
    
    if (!snapshotInfo || missingRoles.length === 0) {
        const noSnapshotEmbed = createConfirmEmbed(message.guild, snapshotInfo, message.author);
        return message.reply({ embeds: [noSnapshotEmbed] });
    }

    const confirmEmbed = createConfirmEmbed(message.guild, snapshotInfo, message.author);

    const confirmButton = new ButtonBuilder()
        .setCustomId(`restore_roles_confirm_${message.author.id}_${Date.now()}`)
        .setLabel('✅ Evet, Geri Yükle')
        .setStyle(ButtonStyle.Danger)
        .setDisabled(missingRoles.length === 0);

    const cancelButton = new ButtonBuilder()
        .setCustomId(`restore_roles_cancel_${message.author.id}_${Date.now()}`)
        .setLabel('❌ İptal')
        .setStyle(ButtonStyle.Secondary);

    const previewButton = new ButtonBuilder()
        .setCustomId(`restore_roles_preview_${message.author.id}_${Date.now()}`)
        .setLabel('👁️ Detaylı Önizleme')
        .setStyle(ButtonStyle.Primary);

    const row = new ActionRowBuilder().addComponents(confirmButton, cancelButton, previewButton);

    try {
        const confirmMessage = await message.reply({ 
            embeds: [confirmEmbed], 
            components: [row] 
        });

        const filter = (btn) => btn.user.id === message.author.id;
        const collector = confirmMessage.createMessageComponentCollector({ 
            filter, 
            time: 120000, 
            max: 10 
        });

        collector.on('collect', async (btn) => {
            if (btn.customId.includes('restore_roles_preview')) {
                await btn.deferReply({ ephemeral: true });
                
                const previewRoles = missingRoles.slice(0, 25); // Max 25 rol göster
                const previewEmbed = new EmbedBuilder()
                    .setColor('#0099FF')
                    .setTitle('👁️ Detaylı Rol Önizlemesi')
                    .setDescription(`**${missingRoles.length}** rol geri yüklenecek:\n\n`)
                    .setFooter({ text: `Snapshot: ${formatDate(snapshotInfo.timestamp)}` })
                    .setTimestamp();

                let roleList = '';
                for (const role of previewRoles) {
                    const color = formatColor(role.color);
                    const props = [];
                    if (role.hoist) props.push('📌 Ayrı göster');
                    if (role.mentionable) props.push('@ Etiketlenebilir');
                    if (role.unicodeEmoji) props.push(`Emoji: ${role.unicodeEmoji}`);
                    const propsText = props.length > 0 ? ` (${props.join(', ')})` : '';
                    roleList += `**${role.name}**\n• Renk: ${color}\n• Pozisyon: ${role.position}${propsText}\n\n`;
                    if (roleList.length > 1800) {
                        roleList += `\n... ve ${missingRoles.length - previewRoles.length} rol daha`;
                        break;
                    }
                }

                previewEmbed.setDescription(roleList || 'Rol bulunamadı');
                await btn.editReply({ embeds: [previewEmbed] });
                return;
            }

            if (btn.customId.includes('restore_roles_confirm')) {
                await btn.deferUpdate();
                
                try {
                    // Progress mesajı
                    const progressEmbed = new EmbedBuilder()
                        .setColor('#0099FF')
                        .setTitle('⏳ Roller Geri Yükleniyor...')
                        .setDescription(`**${missingRoles.length}** rol geri yükleniyor, lütfen bekleyin.\n\nBu işlem biraz zaman alabilir.`)
                        .addFields({
                            name: '📊 İlerleme',
                            value: '```\n[░░░░░░░░░░] 0%\n```',
                            inline: false
                        })
                        .setTimestamp();
                    
                    await confirmMessage.edit({ embeds: [progressEmbed], components: [] });

                    // Rolleri geri yükle
                    logger.info(`[RESTORE] ${message.author.tag} (${message.author.id}) - restoreServerRoles çağrılıyor, guild: ${message.guild.id}`, client);
                    const startTime = Date.now();
                    const result = await restoreServerRoles(message.guild);
                    const duration = ((Date.now() - startTime) / 1000).toFixed(1);
                    
                    logger.info(`[RESTORE] Sonuç: restored=${result.restored}, failed=${result.failed}, süre=${duration}s`, client);

                    if (result.restored > 0) {
                        const successEmbed = new EmbedBuilder()
                            .setColor('#00FF00')
                            .setTitle('✅ Roller Başarıyla Geri Yüklendi')
                            .addFields(
                                { name: '✅ Geri Yüklenen', value: result.restored.toString(), inline: true },
                                { name: '❌ Başarısız', value: result.failed.toString(), inline: true },
                                { name: '⏱️ Süre', value: `${duration} saniye`, inline: true },
                                { name: '📊 Başarı Oranı', value: `${Math.round((result.restored / (result.restored + result.failed)) * 100)}%`, inline: true }
                            )
                            .setDescription(`**${result.restored}** rol başarıyla geri yüklendi!`)
                            .setFooter({ text: `İşlem: ${message.author.tag} • ${formatDate(Date.now())}` })
                            .setTimestamp();

                        await confirmMessage.edit({ embeds: [successEmbed], components: [] });

                        // Log kanalına gönder
                        try {
                            const logChannel = await message.guild.channels.fetch(LOG_CHANNELS.GUARD_LOG || LOG_CHANNELS.BOT_LOG).catch(() => null);
                            if (logChannel) {
                                const logEmbed = new EmbedBuilder()
                                    .setColor('#00FF00')
                                    .setTitle('📋 Sunucu Rolleri Geri Yüklendi')
                                    .addFields(
                                        { name: '✅ Geri Yüklenen', value: result.restored.toString(), inline: true },
                                        { name: '❌ Başarısız', value: result.failed.toString(), inline: true },
                                        { name: '⏱️ Süre', value: `${duration} saniye`, inline: true },
                                        { name: '👤 İşlem Yapan', value: message.author.toString(), inline: false },
                                        { name: '🆔 Sunucu', value: `${message.guild.name} (\`${message.guild.id}\`)`, inline: false }
                                    )
                                    .setTimestamp();
                                await logChannel.send({ embeds: [logEmbed] });
                            }
                        } catch (logErr) {
                            logger.error('[RESTORE] Log kanalına gönderme hatası', logErr, client);
                        }

                        logger.info(`[RESTORE] ${message.author.tag} - ${result.restored} rol geri yükledi (${result.failed} başarısız, ${duration}s)`, client);
                    } else if (result.failed > 0) {
                        const failedEmbed = new EmbedBuilder()
                            .setColor('#FFA500')
                            .setTitle('⚠️ Roller Geri Yüklenemedi')
                            .addFields(
                                { name: '❌ Başarısız', value: result.failed.toString(), inline: true },
                                { name: '⏱️ Süre', value: `${duration} saniye`, inline: true }
                            )
                            .setDescription(`${result.failed} rol geri yüklenemedi.\n\n**Olası Nedenler:**\n• Bot\'un yeterli izni yok\n• Rol hiyerarşisi sorunu\n• Discord rate limit\n• Rol limiti aşıldı (250 rol)`)
                            .setTimestamp();

                        await confirmMessage.edit({ embeds: [failedEmbed], components: [] });
                    } else {
                        const noRolesEmbed = new EmbedBuilder()
                            .setColor('#FFA500')
                            .setTitle('⚠️ Geri Yüklenecek Rol Bulunamadı')
                            .setDescription('Snapshot\'ta kayıtlı silinen rol bulunamadı veya tüm roller zaten mevcut.\n\n**Not:**\n• Roller silindiğinde otomatik snapshot alınır\n• `.rollerisil` komutu kullanıldığında tüm roller snapshot\'a kaydedilir')
                            .setTimestamp();

                        await confirmMessage.edit({ embeds: [noRolesEmbed], components: [] });
                    }
                } catch (error) {
                    logger.error('[RESTORE] Rolleri geri yükleme hatası', error, client);
                    
                    const errorEmbed = new EmbedBuilder()
                        .setColor('#FF0000')
                        .setTitle('❌ Hata Oluştu')
                        .setDescription(`Rol geri yükleme sırasında bir hata oluştu:\n\`\`\`${error.message}\`\`\``)
                        .addFields({
                            name: '🔧 Çözüm Önerileri',
                            value: '• Bot\'un "Rolleri Yönet" iznine sahip olduğundan emin olun\n• Bot rolünün diğer rolleri yönetebilecek yükseklikte olduğunu kontrol edin\n• Sunucu rol limitini kontrol edin (max 250 rol)',
                            inline: false
                        })
                        .setTimestamp();

                    await confirmMessage.edit({ embeds: [errorEmbed], components: [] }).catch(() => {});
                }
            } else if (btn.customId.includes('restore_roles_cancel')) {
                await btn.deferUpdate();
                
                const cancelEmbed = new EmbedBuilder()
                    .setColor('#FFFF00')
                    .setTitle('⛔ İptal Edildi')
                    .setDescription('Rol geri yükleme işlemi iptal edildi.')
                    .setTimestamp();

                await confirmMessage.edit({ embeds: [cancelEmbed], components: [] });
            }
        });

        collector.on('end', (collected) => {
            if (collected.size === 0) {
                const timeoutEmbed = new EmbedBuilder()
                    .setColor('#FF0000')
                    .setTitle('⏱️ Zaman Aşımı')
                    .setDescription('2 dakika içinde seçim yapılmadı, işlem iptal edildi.')
                    .setTimestamp();

                confirmMessage.edit({ embeds: [timeoutEmbed], components: [] }).catch(() => {});
            }
        });
    } catch (error) {
        logger.error('[RESTORE] Komut çalıştırma hatası', error, client);
        return message.reply('❌ Komut çalıştırılırken bir hata oluştu. Lütfen tekrar deneyin.');
    }
}

module.exports = {
  name: 'restore-roles',
  description: 'Sunucunun silinen rollerini geri yükle',
  category: 'moderasyon',
  aliases: ['rollerigeri-yükle', 'rollerigeri', 'sunucu-rolleri', 'rolgeri'],
  modOnly: true,
  async execute(client, message, args) {
      return executeMessage(client, message, args);
  },
  data: new SlashCommandBuilder()
    .setName('restore-roles')
    .setDescription('Sunucunun silinen rollerini geri yükle')
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageRoles),

  async slashExecute(interaction) {
    const guild = interaction.guild;

    if (!interaction.member.permissions.has(PermissionFlagsBits.ManageRoles)) {
      return interaction.reply({
        embeds: [
          new EmbedBuilder()
            .setColor('#FF0000')
            .setTitle('❌ İzin Yok')
            .setDescription('Bu komutu kullanmak için **Rolleri Yönet** izni gerekli.')
        ],
        ephemeral: true
      });
    }

    // Snapshot bilgilerini al
    const snapshotInfo = getSnapshotInfo(guild.id);
    const existingRoleIds = new Set(guild.roles.cache.map(r => r.id));
    const missingRoles = snapshotInfo ? snapshotInfo.roles.filter(r => !existingRoleIds.has(r.id)) : [];
    
    if (!snapshotInfo || missingRoles.length === 0) {
        const noSnapshotEmbed = createConfirmEmbed(guild, snapshotInfo, interaction.user);
        return interaction.reply({ embeds: [noSnapshotEmbed], ephemeral: false });
    }

    const confirmEmbed = createConfirmEmbed(guild, snapshotInfo, interaction.user);

    const confirmButton = new ButtonBuilder()
      .setCustomId(`restore_roles_confirm_${interaction.user.id}_${Date.now()}`)
      .setLabel('✅ Evet, Geri Yükle')
      .setStyle(ButtonStyle.Danger)
      .setDisabled(missingRoles.length === 0);

    const cancelButton = new ButtonBuilder()
      .setCustomId(`restore_roles_cancel_${interaction.user.id}_${Date.now()}`)
      .setLabel('❌ İptal')
      .setStyle(ButtonStyle.Secondary);

    const previewButton = new ButtonBuilder()
      .setCustomId(`restore_roles_preview_${interaction.user.id}_${Date.now()}`)
      .setLabel('👁️ Detaylı Önizleme')
      .setStyle(ButtonStyle.Primary);

    const row = new ActionRowBuilder().addComponents(confirmButton, cancelButton, previewButton);

    const confirmMessage = await interaction.reply({
      embeds: [confirmEmbed],
      components: [row],
      ephemeral: false,
      fetchReply: true
    });

    const filter = (btn) => btn.user.id === interaction.user.id;
    const collector = confirmMessage.createMessageComponentCollector({ 
      filter, 
      time: 120000, 
      max: 10 
    });

    collector.on('collect', async (btn) => {
      if (btn.customId.includes('restore_roles_preview')) {
        await btn.deferReply({ ephemeral: true });
        
        const previewRoles = missingRoles.slice(0, 25);
        const previewEmbed = new EmbedBuilder()
          .setColor('#0099FF')
          .setTitle('👁️ Detaylı Rol Önizlemesi')
          .setDescription(`**${missingRoles.length}** rol geri yüklenecek:\n\n`)
          .setFooter({ text: `Snapshot: ${formatDate(snapshotInfo.timestamp)}` })
          .setTimestamp();

        let roleList = '';
        for (const role of previewRoles) {
          const color = formatColor(role.color);
          const props = [];
          if (role.hoist) props.push('📌 Ayrı göster');
          if (role.mentionable) props.push('@ Etiketlenebilir');
          if (role.unicodeEmoji) props.push(`Emoji: ${role.unicodeEmoji}`);
          const propsText = props.length > 0 ? ` (${props.join(', ')})` : '';
          roleList += `**${role.name}**\n• Renk: ${color}\n• Pozisyon: ${role.position}${propsText}\n\n`;
          if (roleList.length > 1800) {
            roleList += `\n... ve ${missingRoles.length - previewRoles.length} rol daha`;
            break;
          }
        }

        previewEmbed.setDescription(roleList || 'Rol bulunamadı');
        await btn.editReply({ embeds: [previewEmbed] });
        return;
      }

      if (btn.customId.includes('restore_roles_confirm')) {
        await btn.deferUpdate();

        try {
          const progressEmbed = new EmbedBuilder()
            .setColor('#0099FF')
            .setTitle('⏳ Roller Geri Yükleniyor...')
            .setDescription(`**${missingRoles.length}** rol geri yükleniyor, lütfen bekleyin.\n\nBu işlem biraz zaman alabilir.`)
            .addFields({
              name: '📊 İlerleme',
              value: '```\n[░░░░░░░░░░] 0%\n```',
              inline: false
            })
            .setTimestamp();

          await interaction.editReply({ embeds: [progressEmbed], components: [] });

          logger.info(`[RESTORE] ${interaction.user.tag} (${interaction.user.id}) - restoreServerRoles çağrılıyor, guild: ${guild.id}`, interaction.client);
          const startTime = Date.now();
          const result = await restoreServerRoles(guild);
          const duration = ((Date.now() - startTime) / 1000).toFixed(1);
          logger.info(`[RESTORE] Sonuç: restored=${result.restored}, failed=${result.failed}, süre=${duration}s`, interaction.client);

          if (result.restored > 0) {
            const successEmbed = new EmbedBuilder()
              .setColor('#00FF00')
              .setTitle('✅ Roller Başarıyla Geri Yüklendi')
              .addFields(
                { name: '✅ Geri Yüklenen', value: result.restored.toString(), inline: true },
                { name: '❌ Başarısız', value: result.failed.toString(), inline: true },
                { name: '⏱️ Süre', value: `${duration} saniye`, inline: true },
                { name: '📊 Başarı Oranı', value: `${Math.round((result.restored / (result.restored + result.failed)) * 100)}%`, inline: true }
              )
              .setDescription(`**${result.restored}** rol başarıyla geri yüklendi!`)
              .setFooter({ text: `İşlem: ${interaction.user.tag} • ${formatDate(Date.now())}` })
              .setTimestamp();

            await interaction.editReply({ embeds: [successEmbed], components: [] });

            try {
              const logChannel = await guild.channels.fetch(LOG_CHANNELS.GUARD_LOG || LOG_CHANNELS.BOT_LOG).catch(() => null);
              if (logChannel) {
                const logEmbed = new EmbedBuilder()
                  .setColor('#00FF00')
                  .setTitle('📋 Sunucu Rolleri Geri Yüklendi')
                  .addFields(
                    { name: '✅ Geri Yüklenen', value: result.restored.toString(), inline: true },
                    { name: '❌ Başarısız', value: result.failed.toString(), inline: true },
                    { name: '⏱️ Süre', value: `${duration} saniye`, inline: true },
                    { name: '👤 İşlem Yapan', value: interaction.user.toString(), inline: false },
                    { name: '🆔 Sunucu', value: `${guild.name} (\`${guild.id}\`)`, inline: false }
                  )
                  .setTimestamp();
                await logChannel.send({ embeds: [logEmbed] });
              }
            } catch (logErr) {
              logger.error('[RESTORE] Log kanalına gönderme hatası', logErr, interaction.client);
            }

            logger.info(`[RESTORE] ${interaction.user.tag} - ${result.restored} rol geri yükledi (${result.failed} başarısız, ${duration}s)`, interaction.client);
          } else if (result.failed > 0) {
            const failedEmbed = new EmbedBuilder()
              .setColor('#FFA500')
              .setTitle('⚠️ Roller Geri Yüklenemedi')
              .addFields(
                { name: '❌ Başarısız', value: result.failed.toString(), inline: true },
                { name: '⏱️ Süre', value: `${duration} saniye`, inline: true }
              )
              .setDescription(`${result.failed} rol geri yüklenemedi.\n\n**Olası Nedenler:**\n• Bot'un yeterli izni yok\n• Rol hiyerarşisi sorunu\n• Discord rate limit\n• Rol limiti aşıldı (250 rol)`)
              .setTimestamp();

            await interaction.editReply({ embeds: [failedEmbed], components: [] });
          } else {
            const noRolesEmbed = new EmbedBuilder()
              .setColor('#FFA500')
              .setTitle('⚠️ Geri Yüklenecek Rol Bulunamadı')
              .setDescription('Snapshot\'ta kayıtlı silinen rol bulunamadı veya tüm roller zaten mevcut.\n\n**Not:**\n• Roller silindiğinde otomatik snapshot alınır\n• `.rollerisil` komutu kullanıldığında tüm roller snapshot\'a kaydedilir')
              .setTimestamp();

            await interaction.editReply({ embeds: [noRolesEmbed], components: [] });
          }
        } catch (error) {
          logger.error('[RESTORE] Rolleri geri yükleme hatası', error, interaction.client);
          
          const errorEmbed = new EmbedBuilder()
            .setColor('#FF0000')
            .setTitle('❌ Hata Oluştu')
            .setDescription(`Rol geri yükleme sırasında bir hata oluştu:\n\`\`\`${error.message}\`\`\``)
            .addFields({
              name: '🔧 Çözüm Önerileri',
              value: '• Bot\'un "Rolleri Yönet" iznine sahip olduğundan emin olun\n• Bot rolünün diğer rolleri yönetebilecek yükseklikte olduğunu kontrol edin\n• Sunucu rol limitini kontrol edin (max 250 rol)',
              inline: false
            })
            .setTimestamp();

          await interaction.editReply({ embeds: [errorEmbed], components: [] });
        }
      } else if (btn.customId.includes('restore_roles_cancel')) {
        await btn.deferUpdate();
        
        const cancelEmbed = new EmbedBuilder()
          .setColor('#FFFF00')
          .setTitle('⛔ İptal Edildi')
          .setDescription('Rol geri yükleme işlemi iptal edildi.')
          .setTimestamp();

        await interaction.editReply({ embeds: [cancelEmbed], components: [] });
      }
    });

    collector.on('end', (collected) => {
      if (collected.size === 0) {
        const timeoutEmbed = new EmbedBuilder()
          .setColor('#FF0000')
          .setTitle('⏱️ Zaman Aşımı')
          .setDescription('2 dakika içinde seçim yapılmadı, işlem iptal edildi.')
          .setTimestamp();

        interaction.editReply({ embeds: [timeoutEmbed], components: [] }).catch(() => {});
      }
    });
  }
};
