const { SlashCommandBuilder, EmbedBuilder, PermissionFlagsBits, ActionRowBuilder, ButtonBuilder, ButtonStyle } = require('discord.js');
const { restoreChannels, snapshotChannels } = require('../../guard/roleSnapshots');
const { LOG_CHANNELS } = require('../../config/constants');
const logger = require('../../utils/logger');
const fs = require('fs');
const path = require('path');

// Snapshot dosyası yolu
const CHANNEL_SNAPSHOT_FILE = path.resolve(__dirname, '..', '..', 'backups', 'guard-channel-snapshots.json');

// Snapshot bilgilerini oku
function getSnapshotInfo(guildId) {
  try {
    if (!fs.existsSync(CHANNEL_SNAPSHOT_FILE)) {
      return null;
    }
    const data = JSON.parse(fs.readFileSync(CHANNEL_SNAPSHOT_FILE, 'utf8'));
    const entry = data[guildId];
    if (!entry) return null;
    
    return {
      channels: entry.channels || [],
      timestamp: entry.ts || Date.now(),
      channelCount: entry.channels?.length || 0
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

// Kanal tipi formatı
function formatChannelType(type) {
  const types = {
    0: '📝 Metin',
    2: '🔊 Ses',
    4: '📁 Kategori',
    5: '📢 Duyuru',
    13: '🎤 Stage',
    15: '📋 Forum',
    16: '📝 Medya'
  };
  return types[type] || `Tip ${type}`;
}

// Progress bar oluştur
function createProgressBar(current, total, width = 20) {
  const percentage = total > 0 ? Math.min(100, Math.round((current / total) * 100)) : 0;
  const filled = Math.round((percentage / 100) * width);
  const empty = width - filled;
  return `[${'█'.repeat(filled)}${'░'.repeat(empty)}] ${percentage}%`;
}

// Kanalları kategorilere göre grupla
function groupChannelsByCategory(channels, guild) {
  const categories = new Map();
  const uncategorized = [];
  
  for (const channel of channels) {
    if (channel.type === 4) {
      // Kategori
      if (!categories.has(channel.id)) {
        categories.set(channel.id, {
          category: channel,
          channels: []
        });
      }
    } else if (channel.parent) {
      // Alt kanal
      const parentId = typeof channel.parent === 'string' ? channel.parent : channel.parent.id || channel.parent;
      if (!categories.has(parentId)) {
        categories.set(parentId, {
          category: null,
          channels: []
        });
      }
      categories.get(parentId).channels.push(channel);
    } else {
      uncategorized.push(channel);
    }
  }
  
  return { categories, uncategorized };
}

// Kanal istatistikleri hesapla
function calculateChannelStats(channels) {
  const stats = {
    byType: {},
    total: channels.length,
    withTopic: 0,
    nsfw: 0,
    withParent: 0,
    voice: 0,
    text: 0
  };
  
  for (const channel of channels) {
    const typeName = formatChannelType(channel.type);
    stats.byType[typeName] = (stats.byType[typeName] || 0) + 1;
    
    if (channel.topic) stats.withTopic++;
    if (channel.nsfw) stats.nsfw++;
    if (channel.parent) stats.withParent++;
    if (channel.type === 2 || channel.type === 13) stats.voice++;
    if (channel.type === 0 || channel.type === 5) stats.text++;
  }
  
  return stats;
}

// Kanal listesini formatla (geliştirilmiş)
function formatChannelList(channels, existingChannelIds, maxLength = 1024, showDetails = false) {
  const missing = channels.filter(ch => !existingChannelIds.has(ch.id));
  if (missing.length === 0) return 'Geri yüklenecek kanal yok';
  
  let text = '';
  const maxShow = showDetails ? 10 : 15;
  const stats = calculateChannelStats(missing);
  
  if (showDetails && missing.length > 0) {
    text += `📊 **İstatistikler:**\n`;
    text += `• Toplam: ${stats.total} kanal\n`;
    text += `• Metin: ${stats.text} | Ses: ${stats.voice}\n`;
    text += `• NSFW: ${stats.nsfw} | Konu: ${stats.withTopic}\n`;
    text += `• Kategorili: ${stats.withParent}\n\n`;
  }
  
  for (const channel of missing.slice(0, maxShow)) {
    const type = formatChannelType(channel.type);
    const parent = channel.parent ? '📁' : '';
    const nsfw = channel.nsfw ? '🔞' : '';
    const topic = channel.topic ? '💬' : '';
    
    if (showDetails) {
      const details = [];
      if (channel.topic) details.push(`Konu: ${channel.topic.substring(0, 25)}...`);
      if (channel.bitrate) details.push(`${channel.bitrate / 1000}kbps`);
      if (channel.userLimit) details.push(`Limit: ${channel.userLimit}`);
      const detailsText = details.length > 0 ? ` (${details.join(', ')})` : '';
      text += `${type} ${parent}${nsfw}${topic} **${channel.name}**${detailsText}\n`;
    } else {
      text += `${type} ${parent}${nsfw} **${channel.name}**\n`;
    }
    
    if (text.length > maxLength - 50) {
      text += `\n... ve ${Math.max(0, missing.length - maxShow)} kanal daha`;
      break;
    }
  }
  if (missing.length > maxShow && text.length < maxLength - 50) {
    text += `\n... ve ${missing.length - maxShow} kanal daha`;
  }
  return text || 'Geri yüklenecek kanal yok';
}

// Ortak onay embed'i oluştur (geliştirilmiş)
function createConfirmEmbed(guild, snapshotInfo, user) {
  const existingChannelIds = new Set(guild.channels.cache.map(ch => ch.id));
  const missingChannels = snapshotInfo ? snapshotInfo.channels.filter(ch => !existingChannelIds.has(ch.id)) : [];
  const missingCount = missingChannels.length;
  const totalInSnapshot = snapshotInfo ? snapshotInfo.channelCount : 0;
  const existingCount = totalInSnapshot - missingCount;
  const stats = missingCount > 0 ? calculateChannelStats(missingChannels) : null;

  const embed = new EmbedBuilder()
    .setColor('#FFFF00')
    .setTitle('⚠️ Kanalları Geri Yükle')
    .setDescription('Sunucudaki silinen kanalları snapshot\'tan geri yüklemek istediğinizden emin misiniz?')
    .setThumbnail(guild.iconURL({ dynamic: true }))
    .addFields(
      {
        name: '📊 Snapshot Bilgileri',
        value: snapshotInfo 
          ? `**Alınma Tarihi:** ${formatDate(snapshotInfo.timestamp)}\n**Toplam Kanal:** ${totalInSnapshot}\n**Mevcut:** ${existingCount}\n**Geri Yüklenecek:** ${missingCount}`
          : 'Snapshot bulunamadı',
        inline: true
      }
    )
    .setFooter({ text: 'Bu işlem geri alınamaz • Dikkatli kullanın' })
    .setTimestamp();

  if (missingCount > 0 && snapshotInfo && stats) {
    embed.addFields({
      name: '📈 İstatistikler',
      value: `• Metin: ${stats.text} | Ses: ${stats.voice}\n• Kategoriler: ${stats.byType['📁 Kategori'] || 0}\n• NSFW: ${stats.nsfw} | Konu: ${stats.withTopic}`,
      inline: true
    });

    const preview = formatChannelList(snapshotInfo.channels, existingChannelIds, 800, false);
    embed.addFields({
      name: `📋 Geri Yüklenecek Kanallar (${missingCount} adet)`,
      value: preview.length > 1024 ? preview.substring(0, 1021) + '...' : preview,
      inline: false
    });
  }

  if (missingCount === 0 && snapshotInfo) {
    embed.setColor('#00FF00');
    embed.setDescription('✅ Tüm kanallar zaten mevcut! Geri yüklenecek kanal bulunmuyor.');
  } else if (!snapshotInfo) {
    embed.setColor('#FF0000');
    embed.setDescription('❌ Bu sunucu için snapshot bulunamadı.\n\n**Not:**\n• Kanallar silindiğinde otomatik snapshot alınır\n• `.kanallarısil` komutu kullanıldığında tüm kanallar snapshot\'a kaydedilir');
  } else {
    embed.addFields({
      name: 'ℹ️ Bu İşlem',
      value: '• Mevcut kanalları etkilemez\n• Yalnızca snapshot\'ta kayıtlı ve silinmiş kanalları yeniden oluşturur\n• Kanal izinleri, ayarları ve pozisyonları korunur\n• Rate limit nedeniyle işlem birkaç dakika sürebilir',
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
    
    if (!message.member.permissions.has(PermissionFlagsBits.Administrator)) {
        return message.reply('❌ Bu komutu kullanmak için **Administrator** izni gerekli.');
    }

    // Snapshot bilgilerini al
    const snapshotInfo = getSnapshotInfo(message.guild.id);
    const existingChannelIds = new Set(message.guild.channels.cache.map(ch => ch.id));
    const missingChannels = snapshotInfo ? snapshotInfo.channels.filter(ch => !existingChannelIds.has(ch.id)) : [];
    
    if (!snapshotInfo || missingChannels.length === 0) {
        const noSnapshotEmbed = createConfirmEmbed(message.guild, snapshotInfo, message.author);
        return message.reply({ embeds: [noSnapshotEmbed] });
    }

    const confirmEmbed = createConfirmEmbed(message.guild, snapshotInfo, message.author);

    const confirmButton = new ButtonBuilder()
        .setCustomId(`restore_channels_confirm_${message.author.id}_${Date.now()}`)
        .setLabel('✅ Evet, Geri Yükle')
        .setStyle(ButtonStyle.Danger)
        .setDisabled(missingChannels.length === 0);

    const cancelButton = new ButtonBuilder()
        .setCustomId(`restore_channels_cancel_${message.author.id}_${Date.now()}`)
        .setLabel('❌ İptal')
        .setStyle(ButtonStyle.Secondary);

    const previewButton = new ButtonBuilder()
        .setCustomId(`restore_channels_preview_${message.author.id}_${Date.now()}`)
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
            if (btn.customId.includes('restore_channels_preview')) {
                await btn.deferReply({ ephemeral: true });
                
                const previewChannels = missingChannels.slice(0, 20);
                const stats = calculateChannelStats(missingChannels);
                const { categories, uncategorized } = groupChannelsByCategory(missingChannels, message.guild);
                
                const previewEmbed = new EmbedBuilder()
                    .setColor('#0099FF')
                    .setTitle('👁️ Detaylı Kanal Önizlemesi')
                    .setDescription(`**${missingChannels.length}** kanal geri yüklenecek`)
                    .setThumbnail(message.guild.iconURL({ dynamic: true }))
                    .addFields({
                        name: '📊 İstatistikler',
                        value: `• Toplam: ${stats.total} kanal\n• Metin: ${stats.text} | Ses: ${stats.voice}\n• Kategoriler: ${stats.byType['📁 Kategori'] || 0}\n• NSFW: ${stats.nsfw} | Konu: ${stats.withTopic}\n• Kategorili: ${stats.withParent}`,
                        inline: true
                    })
                    .setFooter({ text: `Snapshot: ${formatDate(snapshotInfo.timestamp)}` })
                    .setTimestamp();

                let channelList = '';
                let shown = 0;
                const maxShow = 15;
                
                // Kategorilere göre göster
                for (const [catId, group] of categories.entries()) {
                    if (shown >= maxShow) break;
                    
                    if (group.category) {
                        channelList += `\n📁 **${group.category.name}** (Kategori)\n`;
                    }
                    
                    for (const channel of group.channels.slice(0, 3)) {
                        if (shown >= maxShow) break;
                        const type = formatChannelType(channel.type);
                        const props = [];
                        if (channel.topic) props.push(`💬 ${channel.topic.substring(0, 25)}...`);
                        if (channel.nsfw) props.push('🔞');
                        if (channel.bitrate) props.push(`🔊 ${channel.bitrate / 1000}kbps`);
                        if (channel.userLimit) props.push(`👥 ${channel.userLimit}`);
                        const propsText = props.length > 0 ? ` (${props.join(' ')})` : '';
                        channelList += `${type} **${channel.name}**${propsText}\n`;
                        shown++;
                    }
                }
                
                // Kategorisiz kanallar
                for (const channel of uncategorized.slice(0, maxShow - shown)) {
                    const type = formatChannelType(channel.type);
                    const props = [];
                    if (channel.topic) props.push(`💬 ${channel.topic.substring(0, 25)}...`);
                    if (channel.nsfw) props.push('🔞');
                    if (channel.bitrate) props.push(`🔊 ${channel.bitrate / 1000}kbps`);
                    const propsText = props.length > 0 ? ` (${props.join(' ')})` : '';
                    channelList += `${type} **${channel.name}**${propsText}\n`;
                }
                
                if (missingChannels.length > maxShow) {
                    channelList += `\n... ve ${missingChannels.length - maxShow} kanal daha`;
                }

                previewEmbed.addFields({
                    name: '📋 Kanallar',
                    value: channelList || 'Kanal bulunamadı',
                    inline: false
                });
                
                await btn.editReply({ embeds: [previewEmbed] });
                return;
            }

            if (btn.customId.includes('restore_channels_confirm')) {
                await btn.deferUpdate();
                
                try {
                    // Progress mesajı (geliştirilmiş)
                    const progressEmbed = new EmbedBuilder()
                        .setColor('#0099FF')
                        .setTitle('⏳ Kanallar Geri Yükleniyor...')
                        .setDescription(`**${missingChannels.length}** kanal geri yükleniyor, lütfen bekleyin.\n\n⏱️ Bu işlem ${Math.ceil(missingChannels.length / 2)}-${Math.ceil(missingChannels.length / 1.5)} saniye sürebilir.`)
                        .addFields({
                            name: '📊 İlerleme',
                            value: `\`\`\`\n${createProgressBar(0, missingChannels.length)}\n\`\`\``,
                            inline: false
                        })
                        .addFields({
                            name: 'ℹ️ Bilgi',
                            value: '• Discord rate limit nedeniyle işlem adım adım yapılıyor\n• Kategoriler önce oluşturuluyor\n• İzinler ve ayarlar korunuyor',
                            inline: false
                        })
                        .setTimestamp();
                    
                    await confirmMessage.edit({ embeds: [progressEmbed], components: [] });

                    // Kanalları geri yükle
                    logger.info(`[RESTORE] ${message.author.tag} (${message.author.id}) - restoreChannels çağrılıyor, guild: ${message.guild.id}`, client);
                    const startTime = Date.now();
                    const result = await restoreChannels(message.guild);
                    const duration = ((Date.now() - startTime) / 1000).toFixed(1);
                    
                    logger.info(`[RESTORE] Sonuç: created=${result.created}, failed=${result.failed}, süre=${duration}s`, client);

                    // Başarı oranı hesapla
                    const total = result.created + result.failed;
                    const successRate = total > 0 ? Math.round((result.created / total) * 100) : 0;
                    const avgTime = result.created > 0 ? (duration / result.created).toFixed(2) : 0;

                    if (result.success && result.created > 0) {
                        const successEmbed = new EmbedBuilder()
                            .setColor('#00FF00')
                            .setTitle('✅ Kanallar Başarıyla Geri Yüklendi')
                            .setThumbnail(message.guild.iconURL({ dynamic: true }))
                            .addFields(
                                { name: '✅ Oluşturulan', value: result.created.toString(), inline: true },
                                { name: '❌ Başarısız', value: result.failed.toString(), inline: true },
                                { name: '⏱️ Süre', value: `${duration} saniye`, inline: true },
                                { name: '📊 Başarı Oranı', value: `${successRate}%`, inline: true },
                                { name: '⚡ Ortalama', value: `${avgTime}s/kanal`, inline: true },
                                { name: '📈 İlerleme', value: `\`\`\`\n${createProgressBar(result.created, total)}\n\`\`\``, inline: false }
                            )
                            .setDescription(`**${result.created}** kanal başarıyla geri yüklendi!${result.failed > 0 ? `\n\n⚠️ ${result.failed} kanal geri yüklenemedi. Detaylar için log kanalını kontrol edin.` : ''}`)
                            .setFooter({ text: `İşlem: ${message.author.tag} • ${formatDate(Date.now())}` })
                            .setTimestamp();

                        await confirmMessage.edit({ embeds: [successEmbed], components: [] });

                        // Log kanalına gönder
                        try {
                            const logChannel = await message.guild.channels.fetch(LOG_CHANNELS.GUARD_LOG || LOG_CHANNELS.BOT_LOG).catch(() => null);
                            if (logChannel) {
                                const logEmbed = new EmbedBuilder()
                                    .setColor('#00FF00')
                                    .setTitle('📋 Kanallar Geri Yüklendi')
                                    .addFields(
                                        { name: '✅ Oluşturulan', value: result.created.toString(), inline: true },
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

                        logger.info(`[RESTORE] ${message.author.tag} - ${result.created} kanal geri yükledi (${result.failed} başarısız, ${duration}s)`, client);
                    } else if (result.failed > 0) {
                        const failedEmbed = new EmbedBuilder()
                            .setColor('#FFA500')
                            .setTitle('⚠️ Kanallar Kısmen Geri Yüklendi')
                            .setThumbnail(message.guild.iconURL({ dynamic: true }))
                            .addFields(
                                { name: '✅ Oluşturulan', value: (result.created || 0).toString(), inline: true },
                                { name: '❌ Başarısız', value: result.failed.toString(), inline: true },
                                { name: '⏱️ Süre', value: `${duration} saniye`, inline: true },
                                { name: '📊 Başarı Oranı', value: `${successRate}%`, inline: true }
                            )
                            .setDescription(`${result.failed} kanal geri yüklenemedi.\n\n**Olası Nedenler:**\n• Bot'un yeterli izni yok (Kanalları Yönet)\n• Kanal limiti aşıldı (max 500 kanal)\n• Discord rate limit (çok hızlı istek)\n• Kategori bulunamadı (önce kategori oluşturulmalı)\n• İsim çakışması veya geçersiz karakterler\n• Bot'un rolü yeterince yüksek değil`)
                            .addFields({
                                name: '🔧 Çözüm Önerileri',
                                value: '• Bot\'a "Kanalları Yönet" izni verin\n• Sunucu kanal limitini kontrol edin\n• Kategori kanallarının mevcut olduğundan emin olun\n• Birkaç dakika bekleyip tekrar deneyin',
                                inline: false
                            })
                            .setTimestamp();

                        await confirmMessage.edit({ embeds: [failedEmbed], components: [] });
                    } else {
                        const noChannelsEmbed = new EmbedBuilder()
                            .setColor('#FFA500')
                            .setTitle('⚠️ Geri Yüklenecek Kanal Bulunamadı')
                            .setDescription('Snapshot\'ta kayıtlı silinen kanal bulunamadı veya tüm kanallar zaten mevcut.\n\n**Not:**\n• Kanallar silindiğinde otomatik snapshot alınır\n• `.kanallarısil` komutu kullanıldığında tüm kanallar snapshot\'a kaydedilir')
                            .setTimestamp();

                        await confirmMessage.edit({ embeds: [noChannelsEmbed], components: [] });
                    }
                } catch (error) {
                    logger.error('[RESTORE] Kanalları geri yükleme hatası', error, client);
                    
                    const errorEmbed = new EmbedBuilder()
                        .setColor('#FF0000')
                        .setTitle('❌ Hata Oluştu')
                        .setDescription(`Kanal geri yükleme sırasında bir hata oluştu:\n\`\`\`${error.message}\`\`\``)
                        .addFields({
                            name: '🔧 Çözüm Önerileri',
                            value: '• Bot\'un "Kanalları Yönet" iznine sahip olduğundan emin olun\n• Sunucu kanal limitini kontrol edin (max 500 kanal)\n• Kategori kanallarının mevcut olduğunu kontrol edin',
                            inline: false
                        })
                        .setTimestamp();

                    await confirmMessage.edit({ embeds: [errorEmbed], components: [] }).catch(() => {});
                }
            } else if (btn.customId.includes('restore_channels_cancel')) {
                await btn.deferUpdate();
                
                const cancelEmbed = new EmbedBuilder()
                    .setColor('#FFFF00')
                    .setTitle('⛔ İptal Edildi')
                    .setDescription('Kanal geri yükleme işlemi iptal edildi.')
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
  name: 'restore-channels',
  description: 'Silinen kanalları geri yükle',
  category: 'moderasyon',
  aliases: ['kanallarıgeri-yükle', 'kanallarıgeri'],
  modOnly: true,
  async execute(client, message, args) {
      return executeMessage(client, message, args);
  },
  data: new SlashCommandBuilder()
    .setName('restore-channels')
    .setDescription('Silinen kanalları geri yükle')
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
    const existingChannelIds = new Set(guild.channels.cache.map(ch => ch.id));
    const missingChannels = snapshotInfo ? snapshotInfo.channels.filter(ch => !existingChannelIds.has(ch.id)) : [];
    
    if (!snapshotInfo || missingChannels.length === 0) {
        const noSnapshotEmbed = createConfirmEmbed(guild, snapshotInfo, interaction.user);
        return interaction.reply({ embeds: [noSnapshotEmbed], ephemeral: false });
    }

    const confirmEmbed = createConfirmEmbed(guild, snapshotInfo, interaction.user);

    const confirmButton = new ButtonBuilder()
      .setCustomId(`restore_channels_confirm_${interaction.user.id}_${Date.now()}`)
      .setLabel('✅ Evet, Geri Yükle')
      .setStyle(ButtonStyle.Danger)
      .setDisabled(missingChannels.length === 0);

    const cancelButton = new ButtonBuilder()
      .setCustomId(`restore_channels_cancel_${interaction.user.id}_${Date.now()}`)
      .setLabel('❌ İptal')
      .setStyle(ButtonStyle.Secondary);

    const previewButton = new ButtonBuilder()
      .setCustomId(`restore_channels_preview_${interaction.user.id}_${Date.now()}`)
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
      if (btn.customId.includes('restore_channels_preview')) {
        await btn.deferReply({ ephemeral: true });
        
        const previewChannels = missingChannels.slice(0, 20);
        const stats = calculateChannelStats(missingChannels);
        const { categories, uncategorized } = groupChannelsByCategory(missingChannels, guild);
        
        const previewEmbed = new EmbedBuilder()
          .setColor('#0099FF')
          .setTitle('👁️ Detaylı Kanal Önizlemesi')
          .setDescription(`**${missingChannels.length}** kanal geri yüklenecek`)
          .setThumbnail(guild.iconURL({ dynamic: true }))
          .addFields({
            name: '📊 İstatistikler',
            value: `• Toplam: ${stats.total} kanal\n• Metin: ${stats.text} | Ses: ${stats.voice}\n• Kategoriler: ${stats.byType['📁 Kategori'] || 0}\n• NSFW: ${stats.nsfw} | Konu: ${stats.withTopic}\n• Kategorili: ${stats.withParent}`,
            inline: true
          })
          .setFooter({ text: `Snapshot: ${formatDate(snapshotInfo.timestamp)}` })
          .setTimestamp();

        let channelList = '';
        let shown = 0;
        const maxShow = 15;
        
        // Kategorilere göre göster
        for (const [catId, group] of categories.entries()) {
          if (shown >= maxShow) break;
          
          if (group.category) {
            channelList += `\n📁 **${group.category.name}** (Kategori)\n`;
          }
          
          for (const channel of group.channels.slice(0, 3)) {
            if (shown >= maxShow) break;
            const type = formatChannelType(channel.type);
            const props = [];
            if (channel.topic) props.push(`💬 ${channel.topic.substring(0, 25)}...`);
            if (channel.nsfw) props.push('🔞');
            if (channel.bitrate) props.push(`🔊 ${channel.bitrate / 1000}kbps`);
            if (channel.userLimit) props.push(`👥 ${channel.userLimit}`);
            const propsText = props.length > 0 ? ` (${props.join(' ')})` : '';
            channelList += `${type} **${channel.name}**${propsText}\n`;
            shown++;
          }
        }
        
        // Kategorisiz kanallar
        for (const channel of uncategorized.slice(0, maxShow - shown)) {
          const type = formatChannelType(channel.type);
          const props = [];
          if (channel.topic) props.push(`💬 ${channel.topic.substring(0, 25)}...`);
          if (channel.nsfw) props.push('🔞');
          if (channel.bitrate) props.push(`🔊 ${channel.bitrate / 1000}kbps`);
          const propsText = props.length > 0 ? ` (${props.join(' ')})` : '';
          channelList += `${type} **${channel.name}**${propsText}\n`;
        }
        
        if (missingChannels.length > maxShow) {
          channelList += `\n... ve ${missingChannels.length - maxShow} kanal daha`;
        }

        previewEmbed.addFields({
          name: '📋 Kanallar',
          value: channelList || 'Kanal bulunamadı',
          inline: false
        });
        
        await btn.editReply({ embeds: [previewEmbed] });
        return;
      }

      if (btn.customId.includes('restore_channels_confirm')) {
        await btn.deferUpdate();

        try {
          const progressEmbed = new EmbedBuilder()
            .setColor('#0099FF')
            .setTitle('⏳ Kanallar Geri Yükleniyor...')
            .setDescription(`**${missingChannels.length}** kanal geri yükleniyor, lütfen bekleyin.\n\n⏱️ Bu işlem ${Math.ceil(missingChannels.length / 2)}-${Math.ceil(missingChannels.length / 1.5)} saniye sürebilir.`)
            .addFields({
              name: '📊 İlerleme',
              value: `\`\`\`\n${createProgressBar(0, missingChannels.length)}\n\`\`\``,
              inline: false
            })
            .addFields({
              name: 'ℹ️ Bilgi',
              value: '• Discord rate limit nedeniyle işlem adım adım yapılıyor\n• Kategoriler önce oluşturuluyor\n• İzinler ve ayarlar korunuyor',
              inline: false
            })
            .setTimestamp();

          await interaction.editReply({ embeds: [progressEmbed], components: [] });

          logger.info(`[RESTORE] ${interaction.user.tag} (${interaction.user.id}) - restoreChannels çağrılıyor, guild: ${guild.id}`, interaction.client);
          const startTime = Date.now();
          const result = await restoreChannels(guild);
          const duration = ((Date.now() - startTime) / 1000).toFixed(1);
          logger.info(`[RESTORE] Sonuç: created=${result.created}, failed=${result.failed}, süre=${duration}s`, interaction.client);

          const total = result.created + result.failed;
          const successRate = total > 0 ? Math.round((result.created / total) * 100) : 0;
          const avgTime = result.created > 0 ? (duration / result.created).toFixed(2) : 0;

          if (result.success && result.created > 0) {
            const successEmbed = new EmbedBuilder()
              .setColor('#00FF00')
              .setTitle('✅ Kanallar Başarıyla Geri Yüklendi')
              .setThumbnail(guild.iconURL({ dynamic: true }))
              .addFields(
                { name: '✅ Oluşturulan', value: result.created.toString(), inline: true },
                { name: '❌ Başarısız', value: result.failed.toString(), inline: true },
                { name: '⏱️ Süre', value: `${duration} saniye`, inline: true },
                { name: '📊 Başarı Oranı', value: `${successRate}%`, inline: true },
                { name: '⚡ Ortalama', value: `${avgTime}s/kanal`, inline: true },
                { name: '📈 İlerleme', value: `\`\`\`\n${createProgressBar(result.created, total)}\n\`\`\``, inline: false }
              )
              .setDescription(`**${result.created}** kanal başarıyla geri yüklendi!${result.failed > 0 ? `\n\n⚠️ ${result.failed} kanal geri yüklenemedi. Detaylar için log kanalını kontrol edin.` : ''}`)
              .setFooter({ text: `İşlem: ${interaction.user.tag} • ${formatDate(Date.now())}` })
              .setTimestamp();

            await interaction.editReply({ embeds: [successEmbed], components: [] });

            try {
              const logChannel = await guild.channels.fetch(LOG_CHANNELS.GUARD_LOG || LOG_CHANNELS.BOT_LOG).catch(() => null);
              if (logChannel) {
                const logEmbed = new EmbedBuilder()
                  .setColor('#00FF00')
                  .setTitle('📋 Kanallar Geri Yüklendi')
                  .addFields(
                    { name: '✅ Oluşturulan', value: result.created.toString(), inline: true },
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

            logger.info(`[RESTORE] ${interaction.user.tag} - ${result.created} kanal geri yükledi (${result.failed} başarısız, ${duration}s)`, interaction.client);
          } else if (result.failed > 0) {
            const failedEmbed = new EmbedBuilder()
              .setColor('#FFA500')
              .setTitle('⚠️ Kanallar Kısmen Geri Yüklendi')
              .setThumbnail(guild.iconURL({ dynamic: true }))
              .addFields(
                { name: '✅ Oluşturulan', value: (result.created || 0).toString(), inline: true },
                { name: '❌ Başarısız', value: result.failed.toString(), inline: true },
                { name: '⏱️ Süre', value: `${duration} saniye`, inline: true },
                { name: '📊 Başarı Oranı', value: `${successRate}%`, inline: true }
              )
              .setDescription(`${result.failed} kanal geri yüklenemedi.\n\n**Olası Nedenler:**\n• Bot'un yeterli izni yok (Kanalları Yönet)\n• Kanal limiti aşıldı (max 500 kanal)\n• Discord rate limit (çok hızlı istek)\n• Kategori bulunamadı (önce kategori oluşturulmalı)\n• İsim çakışması veya geçersiz karakterler\n• Bot'un rolü yeterince yüksek değil`)
              .addFields({
                name: '🔧 Çözüm Önerileri',
                value: '• Bot\'a "Kanalları Yönet" izni verin\n• Sunucu kanal limitini kontrol edin\n• Kategori kanallarının mevcut olduğundan emin olun\n• Birkaç dakika bekleyip tekrar deneyin',
                inline: false
              })
              .setTimestamp();

            await interaction.editReply({ embeds: [failedEmbed], components: [] });
          } else {
            const noChannelsEmbed = new EmbedBuilder()
              .setColor('#FFA500')
              .setTitle('⚠️ Geri Yüklenecek Kanal Bulunamadı')
              .setDescription('Snapshot\'ta kayıtlı silinen kanal bulunamadı veya tüm kanallar zaten mevcut.\n\n**Not:**\n• Kanallar silindiğinde otomatik snapshot alınır\n• `.kanallarısil` komutu kullanıldığında tüm kanallar snapshot\'a kaydedilir')
              .setTimestamp();

            await interaction.editReply({ embeds: [noChannelsEmbed], components: [] });
          }
        } catch (error) {
          logger.error('[RESTORE] Kanalları geri yükleme hatası', error, interaction.client);
          
          const errorEmbed = new EmbedBuilder()
            .setColor('#FF0000')
            .setTitle('❌ Hata Oluştu')
            .setDescription(`Kanal geri yükleme sırasında bir hata oluştu:\n\`\`\`${error.message}\`\`\``)
            .addFields({
              name: '🔧 Çözüm Önerileri',
              value: '• Bot\'un "Kanalları Yönet" iznine sahip olduğundan emin olun\n• Sunucu kanal limitini kontrol edin (max 500 kanal)\n• Kategori kanallarının mevcut olduğunu kontrol edin',
              inline: false
            })
            .setTimestamp();

          await interaction.editReply({ embeds: [errorEmbed], components: [] });
        }
      } else if (btn.customId.includes('restore_channels_cancel')) {
        await btn.deferUpdate();
        
        const cancelEmbed = new EmbedBuilder()
          .setColor('#FFFF00')
          .setTitle('⛔ İptal Edildi')
          .setDescription('Kanal geri yükleme işlemi iptal edildi.')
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
