const { SlashCommandBuilder, EmbedBuilder, PermissionFlagsBits, ActionRowBuilder, ButtonBuilder, ButtonStyle } = require('discord.js');
const { restoreGuild, snapshotGuild } = require('../../guard/roleSnapshots');
const { LOG_CHANNELS } = require('../../config/constants');
const logger = require('../../utils/logger');
const fs = require('fs');
const path = require('path');

// Snapshot dosyası yolu
const GUILD_SNAPSHOT_FILE = path.resolve(__dirname, '..', '..', 'backups', 'guard-guild-snapshots.json');

// Snapshot bilgilerini oku
function getSnapshotInfo(guildId) {
  try {
    if (!fs.existsSync(GUILD_SNAPSHOT_FILE)) {
      return null;
    }
    const data = JSON.parse(fs.readFileSync(GUILD_SNAPSHOT_FILE, 'utf8'));
    const entry = data[guildId];
    if (!entry) return null;
    
    return {
      data: entry.data || {},
      timestamp: entry.ts || Date.now()
    };
  } catch (e) {
    return null;
  }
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

// Doğrulama seviyesi formatı
function formatVerificationLevel(level) {
  const levels = {
    0: 'Yok',
    1: 'Düşük',
    2: 'Orta',
    3: 'Yüksek',
    4: 'Çok Yüksek'
  };
  return levels[level] || `Seviye ${level}`;
}

// İçerik filtresi formatı
function formatContentFilter(level) {
  const filters = {
    0: 'Yok',
    1: 'Üyeler olmadan',
    2: 'Tüm üyeler'
  };
  return filters[level] || `Filtre ${level}`;
}

// Bildirim seviyesi formatı
function formatNotificationLevel(level) {
  const levels = {
    0: 'Tüm mesajlar',
    1: 'Sadece bahsedilmeler'
  };
  return levels[level] || `Seviye ${level}`;
}

// Ortak onay embed'i oluştur
function createConfirmEmbed(guild, snapshotInfo, user) {
  const embed = new EmbedBuilder()
    .setColor('#FFFF00')
    .setTitle('⚠️ Guild Ayarlarını Geri Yükle')
    .setDescription('Sunucu ayarlarını snapshot\'tan geri yüklemek istediğinizden emin misiniz?')
    .setFooter({ text: 'Bu işlem geri alınamaz' })
    .setTimestamp();

  if (snapshotInfo && snapshotInfo.data) {
    const data = snapshotInfo.data;
    embed.addFields(
      {
        name: '📊 Snapshot Bilgileri',
        value: `**Alınma Tarihi:** ${formatDate(snapshotInfo.timestamp)}`,
        inline: false
      },
      {
        name: '📋 Geri Yüklenecek Ayarlar',
        value: `**Sunucu Adı:** ${data.name || 'Mevcut ad korunacak'}\n**Doğrulama Seviyesi:** ${formatVerificationLevel(data.verificationLevel)}\n**İçerik Filtresi:** ${formatContentFilter(data.explicitContentFilter)}\n**Mesaj Bildirimleri:** ${formatNotificationLevel(data.defaultMessageNotifications)}\n**Tercih Edilen Dil:** ${data.preferredLocale || 'Mevcut dil'}\n**AFK Timeout:** ${data.afkTimeout ? `${data.afkTimeout / 60} dakika` : 'Yok'}`,
        inline: false
      }
    );
  } else {
    embed.setDescription('❌ Bu sunucu için snapshot bulunamadı.\n\n**Not:**\n• Sunucu ayarları değiştiğinde otomatik snapshot alınır\n• `.guildsil` komutu kullanıldığında sunucu ayarları snapshot\'a kaydedilir');
  }

  embed.addFields({
    name: 'ℹ️ Bu İşlem',
    value: '• Mevcut sunucu ayarlarını değiştirir\n• Snapshot\'ta kayıtlı ayarları geri yükler\n• Sunucu adı, doğrulama seviyesi ve diğer ayarlar güncellenir',
    inline: false
  });

  return embed;
}

// Prefix command desteği
async function executeMessage(client, message, args = []) {
    if (!message.guild) {
        return message.reply('❌ Bu komut sadece sunucularda kullanılabilir.');
    }
    
    if (!message.member.permissions.has(PermissionFlagsBits.Administrator)) {
        return message.reply('❌ Bu komutu kullanmak için **Administrator** izni gerekli.');
    }

    // Snapshot bilgilerini al
    const snapshotInfo = getSnapshotInfo(message.guild.id);
    
    if (!snapshotInfo) {
        const noSnapshotEmbed = createConfirmEmbed(message.guild, snapshotInfo, message.author);
        return message.reply({ embeds: [noSnapshotEmbed] });
    }

    const confirmEmbed = createConfirmEmbed(message.guild, snapshotInfo, message.author);

    const confirmButton = new ButtonBuilder()
        .setCustomId(`restore_guild_confirm_${message.author.id}_${Date.now()}`)
        .setLabel('✅ Evet, Geri Yükle')
        .setStyle(ButtonStyle.Danger);

    const cancelButton = new ButtonBuilder()
        .setCustomId(`restore_guild_cancel_${message.author.id}_${Date.now()}`)
        .setLabel('❌ İptal')
        .setStyle(ButtonStyle.Secondary);

    const previewButton = new ButtonBuilder()
        .setCustomId(`restore_guild_preview_${message.author.id}_${Date.now()}`)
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
            if (btn.customId.includes('restore_guild_preview')) {
                await btn.deferReply({ ephemeral: true });
                
                const data = snapshotInfo.data;
                const currentGuild = message.guild;
                
                const previewEmbed = new EmbedBuilder()
                    .setColor('#0099FF')
                    .setTitle('👁️ Detaylı Ayarlar Önizlemesi')
                    .setDescription('**Mevcut vs Snapshot Karşılaştırması:**\n\n')
                    .addFields(
                        {
                            name: '📝 Sunucu Adı',
                            value: `**Mevcut:** ${currentGuild.name}\n**Snapshot:** ${data.name || 'Yok'}`,
                            inline: true
                        },
                        {
                            name: '🔒 Doğrulama Seviyesi',
                            value: `**Mevcut:** ${formatVerificationLevel(currentGuild.verificationLevel)}\n**Snapshot:** ${formatVerificationLevel(data.verificationLevel)}`,
                            inline: true
                        },
                        {
                            name: '🛡️ İçerik Filtresi',
                            value: `**Mevcut:** ${formatContentFilter(currentGuild.explicitContentFilter)}\n**Snapshot:** ${formatContentFilter(data.explicitContentFilter)}`,
                            inline: true
                        },
                        {
                            name: '🔔 Mesaj Bildirimleri',
                            value: `**Mevcut:** ${formatNotificationLevel(currentGuild.defaultMessageNotifications)}\n**Snapshot:** ${formatNotificationLevel(data.defaultMessageNotifications)}`,
                            inline: true
                        },
                        {
                            name: '🌍 Tercih Edilen Dil',
                            value: `**Mevcut:** ${currentGuild.preferredLocale || 'Varsayılan'}\n**Snapshot:** ${data.preferredLocale || 'Varsayılan'}`,
                            inline: true
                        },
                        {
                            name: '⏱️ AFK Timeout',
                            value: `**Mevcut:** ${currentGuild.afkTimeout ? `${currentGuild.afkTimeout / 60} dakika` : 'Yok'}\n**Snapshot:** ${data.afkTimeout ? `${data.afkTimeout / 60} dakika` : 'Yok'}`,
                            inline: true
                        }
                    )
                    .setFooter({ text: `Snapshot: ${formatDate(snapshotInfo.timestamp)}` })
                    .setTimestamp();

                await btn.editReply({ embeds: [previewEmbed] });
                return;
            }

            if (btn.customId.includes('restore_guild_confirm')) {
                await btn.deferUpdate();
                
                try {
                    // Progress mesajı
                    const progressEmbed = new EmbedBuilder()
                        .setColor('#0099FF')
                        .setTitle('⏳ Guild Ayarları Geri Yükleniyor...')
                        .setDescription('Lütfen bekleyin, bu işlem biraz zaman alabilir.')
                        .setTimestamp();
                    
                    await confirmMessage.edit({ embeds: [progressEmbed], components: [] });

                    // Guild ayarlarını geri yükle
                    logger.info(`[RESTORE] ${message.author.tag} (${message.author.id}) - restoreGuild çağrılıyor, guild: ${message.guild.id}`, client);
                    const startTime = Date.now();
                    const success = await restoreGuild(message.guild);
                    const duration = ((Date.now() - startTime) / 1000).toFixed(1);
                    
                    logger.info(`[RESTORE] Sonuç: success=${success}, süre=${duration}s`, client);

                    if (success) {
                        const successEmbed = new EmbedBuilder()
                            .setColor('#00FF00')
                            .setTitle('✅ Guild Ayarları Başarıyla Geri Yüklendi')
                            .addFields(
                                { name: '⏱️ Süre', value: `${duration} saniye`, inline: true },
                                { name: '✅ Durum', value: 'Başarılı', inline: true }
                            )
                            .setDescription('Sunucu ayarları başarıyla geri yüklendi!')
                            .setFooter({ text: `İşlem: ${message.author.tag} • ${formatDate(Date.now())}` })
                            .setTimestamp();

                        await confirmMessage.edit({ embeds: [successEmbed], components: [] });

                        // Log kanalına gönder
                        try {
                            const logChannel = await message.guild.channels.fetch(LOG_CHANNELS.GUARD_LOG || LOG_CHANNELS.BOT_LOG).catch(() => null);
                            if (logChannel) {
                                const logEmbed = new EmbedBuilder()
                                    .setColor('#00FF00')
                                    .setTitle('📋 Guild Ayarları Geri Yüklendi')
                                    .addFields(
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

                        logger.info(`[RESTORE] ${message.author.tag} - Guild ayarlarını geri yükledi (${duration}s)`, client);
                    } else {
                        const failedEmbed = new EmbedBuilder()
                            .setColor('#FF0000')
                            .setTitle('❌ Hata')
                            .setDescription('Guild snapshot\'u bulunamadı veya geri yükleme başarısız oldu.\n\n**Olası Nedenler:**\n• Snapshot dosyası bozuk\n• Bot\'un yeterli izni yok\n• Discord API hatası')
                            .setTimestamp();

                        await confirmMessage.edit({ embeds: [failedEmbed], components: [] });
                    }
                } catch (error) {
                    logger.error('[RESTORE] Guild ayarlarını geri yükleme hatası', error, client);
                    
                    const errorEmbed = new EmbedBuilder()
                        .setColor('#FF0000')
                        .setTitle('❌ Hata Oluştu')
                        .setDescription(`Guild ayarları geri yükleme sırasında bir hata oluştu:\n\`\`\`${error.message}\`\`\``)
                        .addFields({
                            name: '🔧 Çözüm Önerileri',
                            value: '• Bot\'un "Sunucuyu Yönet" iznine sahip olduğundan emin olun\n• Snapshot dosyasının bozuk olmadığını kontrol edin\n• Discord API durumunu kontrol edin',
                            inline: false
                        })
                        .setTimestamp();

                    await confirmMessage.edit({ embeds: [errorEmbed], components: [] }).catch(() => {});
                }
            } else if (btn.customId.includes('restore_guild_cancel')) {
                await btn.deferUpdate();
                
                const cancelEmbed = new EmbedBuilder()
                    .setColor('#FFFF00')
                    .setTitle('⛔ İptal Edildi')
                    .setDescription('Guild ayarları geri yükleme işlemi iptal edildi.')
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
  name: 'restore-guild',
  description: 'Guild ayarlarını geri yükle',
  category: 'moderasyon',
  aliases: ['sunucuyu-geri-yükle', 'sunucuyugeri'],
  modOnly: true,
  async execute(client, message, args) {
      return executeMessage(client, message, args);
  },
  data: new SlashCommandBuilder()
    .setName('restore-guild')
    .setDescription('Guild ayarlarını geri yükle')
    .setDefaultMemberPermissions(PermissionFlagsBits.Administrator),

  async slashExecute(interaction) {
    const guild = interaction.guild;

    if (!interaction.member.permissions.has(PermissionFlagsBits.Administrator)) {
      return interaction.reply({
        embeds: [
          new EmbedBuilder()
            .setColor('#FF0000')
            .setTitle('❌ İzin Yok')
            .setDescription('Bu komutu kullanmak için **Administrator** izni gerekli.')
        ],
        ephemeral: true
      });
    }

    // Snapshot bilgilerini al
    const snapshotInfo = getSnapshotInfo(guild.id);
    
    if (!snapshotInfo) {
        const noSnapshotEmbed = createConfirmEmbed(guild, snapshotInfo, interaction.user);
        return interaction.reply({ embeds: [noSnapshotEmbed], ephemeral: false });
    }

    const confirmEmbed = createConfirmEmbed(guild, snapshotInfo, interaction.user);

    const confirmButton = new ButtonBuilder()
      .setCustomId(`restore_guild_confirm_${interaction.user.id}_${Date.now()}`)
      .setLabel('✅ Evet, Geri Yükle')
      .setStyle(ButtonStyle.Danger);

    const cancelButton = new ButtonBuilder()
      .setCustomId(`restore_guild_cancel_${interaction.user.id}_${Date.now()}`)
      .setLabel('❌ İptal')
      .setStyle(ButtonStyle.Secondary);

    const previewButton = new ButtonBuilder()
      .setCustomId(`restore_guild_preview_${interaction.user.id}_${Date.now()}`)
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
      if (btn.customId.includes('restore_guild_preview')) {
        await btn.deferReply({ ephemeral: true });
        
        const data = snapshotInfo.data;
        const currentGuild = guild;
        
        const previewEmbed = new EmbedBuilder()
          .setColor('#0099FF')
          .setTitle('👁️ Detaylı Ayarlar Önizlemesi')
          .setDescription('**Mevcut vs Snapshot Karşılaştırması:**\n\n')
          .addFields(
            {
              name: '📝 Sunucu Adı',
              value: `**Mevcut:** ${currentGuild.name}\n**Snapshot:** ${data.name || 'Yok'}`,
              inline: true
            },
            {
              name: '🔒 Doğrulama Seviyesi',
              value: `**Mevcut:** ${formatVerificationLevel(currentGuild.verificationLevel)}\n**Snapshot:** ${formatVerificationLevel(data.verificationLevel)}`,
              inline: true
            },
            {
              name: '🛡️ İçerik Filtresi',
              value: `**Mevcut:** ${formatContentFilter(currentGuild.explicitContentFilter)}\n**Snapshot:** ${formatContentFilter(data.explicitContentFilter)}`,
              inline: true
            },
            {
              name: '🔔 Mesaj Bildirimleri',
              value: `**Mevcut:** ${formatNotificationLevel(currentGuild.defaultMessageNotifications)}\n**Snapshot:** ${formatNotificationLevel(data.defaultMessageNotifications)}`,
              inline: true
            },
            {
              name: '🌍 Tercih Edilen Dil',
              value: `**Mevcut:** ${currentGuild.preferredLocale || 'Varsayılan'}\n**Snapshot:** ${data.preferredLocale || 'Varsayılan'}`,
              inline: true
            },
            {
              name: '⏱️ AFK Timeout',
              value: `**Mevcut:** ${currentGuild.afkTimeout ? `${currentGuild.afkTimeout / 60} dakika` : 'Yok'}\n**Snapshot:** ${data.afkTimeout ? `${data.afkTimeout / 60} dakika` : 'Yok'}`,
              inline: true
            }
          )
          .setFooter({ text: `Snapshot: ${formatDate(snapshotInfo.timestamp)}` })
          .setTimestamp();

        await btn.editReply({ embeds: [previewEmbed] });
        return;
      }

      if (btn.customId.includes('restore_guild_confirm')) {
        await btn.deferUpdate();

        try {
          const progressEmbed = new EmbedBuilder()
            .setColor('#0099FF')
            .setTitle('⏳ Guild Ayarları Geri Yükleniyor...')
            .setDescription('Lütfen bekleyin, bu işlem biraz zaman alabilir.')
            .setTimestamp();

          await interaction.editReply({ embeds: [progressEmbed], components: [] });

          logger.info(`[RESTORE] ${interaction.user.tag} (${interaction.user.id}) - restoreGuild çağrılıyor, guild: ${guild.id}`, interaction.client);
          const startTime = Date.now();
          const success = await restoreGuild(guild);
          const duration = ((Date.now() - startTime) / 1000).toFixed(1);
          logger.info(`[RESTORE] Sonuç: success=${success}, süre=${duration}s`, interaction.client);

          if (success) {
            const successEmbed = new EmbedBuilder()
              .setColor('#00FF00')
              .setTitle('✅ Guild Ayarları Başarıyla Geri Yüklendi')
              .addFields(
                { name: '⏱️ Süre', value: `${duration} saniye`, inline: true },
                { name: '✅ Durum', value: 'Başarılı', inline: true }
              )
              .setDescription('Sunucu ayarları başarıyla geri yüklendi!')
              .setFooter({ text: `İşlem: ${interaction.user.tag} • ${formatDate(Date.now())}` })
              .setTimestamp();

            await interaction.editReply({ embeds: [successEmbed], components: [] });

            try {
              const logChannel = await guild.channels.fetch(LOG_CHANNELS.GUARD_LOG || LOG_CHANNELS.BOT_LOG).catch(() => null);
              if (logChannel) {
                const logEmbed = new EmbedBuilder()
                  .setColor('#00FF00')
                  .setTitle('📋 Guild Ayarları Geri Yüklendi')
                  .addFields(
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

            logger.info(`[RESTORE] ${interaction.user.tag} - Guild ayarlarını geri yükledi (${duration}s)`, interaction.client);
          } else {
            const failedEmbed = new EmbedBuilder()
              .setColor('#FF0000')
              .setTitle('❌ Hata')
              .setDescription('Guild snapshot\'u bulunamadı veya geri yükleme başarısız oldu.\n\n**Olası Nedenler:**\n• Snapshot dosyası bozuk\n• Bot\'un yeterli izni yok\n• Discord API hatası')
              .setTimestamp();

            await interaction.editReply({ embeds: [failedEmbed], components: [] });
          }
        } catch (error) {
          logger.error('[RESTORE] Guild ayarlarını geri yükleme hatası', error, interaction.client);
          
          const errorEmbed = new EmbedBuilder()
            .setColor('#FF0000')
            .setTitle('❌ Hata Oluştu')
            .setDescription(`Guild ayarları geri yükleme sırasında bir hata oluştu:\n\`\`\`${error.message}\`\`\``)
            .addFields({
              name: '🔧 Çözüm Önerileri',
              value: '• Bot\'un "Sunucuyu Yönet" iznine sahip olduğundan emin olun\n• Snapshot dosyasının bozuk olmadığını kontrol edin\n• Discord API durumunu kontrol edin',
              inline: false
            })
            .setTimestamp();

          await interaction.editReply({ embeds: [errorEmbed], components: [] });
        }
      } else if (btn.customId.includes('restore_guild_cancel')) {
        await btn.deferUpdate();
        
        const cancelEmbed = new EmbedBuilder()
          .setColor('#FFFF00')
          .setTitle('⛔ İptal Edildi')
          .setDescription('Guild ayarları geri yükleme işlemi iptal edildi.')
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
