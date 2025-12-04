// src/commands/moderasyon/stats.js
/**
 * @fileoverview Stats komutu - Sunucu istatistikleri
 * @module commands/moderasyon/stats
 */

const { SlashCommandBuilder, EmbedBuilder, ActionRowBuilder, ButtonBuilder, ButtonStyle } = require('discord.js');
const logger = require('../../utils/logger');

module.exports = {
    name: 'istatistik',
    description: 'Sunucu istatistiklerini görüntüler',
    category: 'moderasyon',
    aliases: ['stats', 'stat', 'istatistikler', 'statistics'],
    data: new SlashCommandBuilder()
        .setName('istatistik')
        .setDescription('Sunucu istatistiklerini görüntüler')
        .addStringOption(option =>
            option.setName('dönem')
                .setDescription('İstatistik dönemi')
                .setRequired(false)
                .addChoices(
                    { name: 'Günlük', value: 'day' },
                    { name: 'Haftalık', value: 'week' },
                    { name: 'Aylık', value: 'month' }
                )),

    // Prefix komut desteği
    async execute(client, message, args) {
        if (!message.guild) {
            return message.reply('❌ Bu komut sadece sunucularda kullanılabilir.');
        }

        // Stats servisi kontrolü
        if (!client.stats) {
            return message.reply('❌ İstatistik servisi başlatılamadı. Lütfen bot yöneticisiyle iletişime geçin.');
        }

        // Dönem argümanını parse et
        let period = 'day';
        if (args && args.length > 0) {
            const periodArg = args[0].toLowerCase();
            // Türkçe dönem isimlerini de destekle
            const periodMap = {
                'günlük': 'day',
                'gün': 'day',
                'haftalık': 'week',
                'hafta': 'week',
                'aylık': 'month',
                'ay': 'month',
                'day': 'day',
                'week': 'week',
                'month': 'month'
            };
            period = periodMap[periodArg] || 'day';
        }
        
        if (!['day', 'week', 'month'].includes(period)) {
            return message.reply('❌ Geçersiz dönem. Kullanılabilir: `günlük`, `haftalık`, `aylık` veya `day`, `week`, `month`');
        }

        try {
            // Eğer dönem belirtilmemişse butonlu seçim göster
            if (!args || args.length === 0) {
                const selectEmbed = new EmbedBuilder()
                    .setColor('#0099FF')
                    .setTitle('📊 İstatistik Dönemi Seçin')
                    .setDescription('Hangi dönem için istatistik görmek istersiniz?')
                    .addFields(
                        { name: '📅 Günlük', value: 'Son 24 saat', inline: true },
                        { name: '📆 Haftalık', value: 'Son 7 gün', inline: true },
                        { name: '📆 Aylık', value: 'Son 30 gün', inline: true }
                    )
                    .setFooter({ text: 'Bir butona tıklayarak seçim yapabilirsiniz' })
                    .setTimestamp();

                const dayButton = new ButtonBuilder()
                    .setCustomId(`stats_period_${message.author.id}_day`)
                    .setLabel('📅 Günlük')
                    .setStyle(ButtonStyle.Primary);

                const weekButton = new ButtonBuilder()
                    .setCustomId(`stats_period_${message.author.id}_week`)
                    .setLabel('📆 Haftalık')
                    .setStyle(ButtonStyle.Primary);

                const monthButton = new ButtonBuilder()
                    .setCustomId(`stats_period_${message.author.id}_month`)
                    .setLabel('📆 Aylık')
                    .setStyle(ButtonStyle.Primary);

                const row = new ActionRowBuilder().addComponents(dayButton, weekButton, monthButton);

                const selectMsg = await message.reply({ 
                    embeds: [selectEmbed], 
                    components: [row] 
                });

                // Collector oluştur
                const filter = (btn) => btn.user.id === message.author.id;
                const collector = selectMsg.createMessageComponentCollector({ 
                    filter, 
                    time: 60000, 
                    max: 1 
                });

                collector.on('collect', async (btn) => {
                    // Interaction zaten interactionCreate.js'de handle ediliyor, sadece message için çalış
                    if (btn.deferred || btn.replied) return;
                    try {
                        await btn.deferUpdate();
                    } catch (e) {
                        // Zaten acknowledge edilmişse devam et
                        if (!e.message?.includes('already been acknowledged')) {
                            logger.error('Stats:Collector', e, client);
                        }
                    }
                    const selectedPeriod = btn.customId.split('_').pop();
                    await showStats(message, selectedPeriod, client, selectMsg);
                });

                collector.on('end', async (collected) => {
                    if (collected.size === 0) {
                        await selectMsg.edit({ 
                            embeds: [selectEmbed.setDescription('⏱️ Zaman aşımı - İstatistik seçimi iptal edildi.')], 
                            components: [] 
                        }).catch(() => {});
                    }
                });

                return;
            }

            // Dönem belirtilmişse direkt göster
            await showStats(message, period, client, null);
        } catch (error) {
            logger.error('Stats:Execute', error, client);
            await message.reply('❌ İstatistikler alınırken bir hata oluştu. Lütfen daha sonra tekrar deneyin.');
        }
    },


    // Slash komut desteği
    async slashExecute(interaction) {
        try {
            // Stats servisi kontrolü
            if (!interaction.client.stats) {
                return await interaction.reply({
                    content: '❌ İstatistik servisi başlatılamadı. Lütfen bot yöneticisiyle iletişime geçin.',
                    ephemeral: true
                });
            }

            let period = interaction.options.getString('dönem');
            
            // Eğer dönem belirtilmemişse butonlu seçim göster
            if (!period) {
                const selectEmbed = new EmbedBuilder()
                    .setColor('#0099FF')
                    .setTitle('📊 İstatistik Dönemi Seçin')
                    .setDescription('Hangi dönem için istatistik görmek istersiniz?')
                    .addFields(
                        { name: '📅 Günlük', value: 'Son 24 saat', inline: true },
                        { name: '📆 Haftalık', value: 'Son 7 gün', inline: true },
                        { name: '📆 Aylık', value: 'Son 30 gün', inline: true }
                    )
                    .setFooter({ text: 'Bir butona tıklayarak seçim yapabilirsiniz' })
                    .setTimestamp();

                const dayButton = new ButtonBuilder()
                    .setCustomId(`stats_period_${interaction.user.id}_day`)
                    .setLabel('📅 Günlük')
                    .setStyle(ButtonStyle.Primary);

                const weekButton = new ButtonBuilder()
                    .setCustomId(`stats_period_${interaction.user.id}_week`)
                    .setLabel('📆 Haftalık')
                    .setStyle(ButtonStyle.Primary);

                const monthButton = new ButtonBuilder()
                    .setCustomId(`stats_period_${interaction.user.id}_month`)
                    .setLabel('📆 Aylık')
                    .setStyle(ButtonStyle.Primary);

                const row = new ActionRowBuilder().addComponents(dayButton, weekButton, monthButton);

                await interaction.reply({ 
                    embeds: [selectEmbed], 
                    components: [row],
                    ephemeral: false
                });

                // Collector oluştur
                const filter = (btn) => btn.user.id === interaction.user.id;
                const reply = await interaction.fetchReply().catch(() => null);
                if (!reply) return;

                const collector = reply.createMessageComponentCollector({ 
                    filter, 
                    time: 60000, 
                    max: 1 
                });

                collector.on('collect', async (btn) => {
                    // Interaction zaten interactionCreate.js'de handle ediliyor, sadece message için çalış
                    if (btn.deferred || btn.replied) return;
                    try {
                        await btn.deferUpdate();
                    } catch (e) {
                        // Zaten acknowledge edilmişse devam et
                        if (!e.message?.includes('already been acknowledged')) {
                            logger.error('Stats:SlashCollector', e, interaction.client);
                        }
                    }
                    const selectedPeriod = btn.customId.split('_').pop();
                    await showStatsSlash(interaction, selectedPeriod, interaction.client, reply);
                });

                collector.on('end', async (collected) => {
                    if (collected.size === 0) {
                        await reply.edit({ 
                            embeds: [selectEmbed.setDescription('⏱️ Zaman aşımı - İstatistik seçimi iptal edildi.')], 
                            components: [] 
                        }).catch(() => {});
                    }
                });

                return;
            }

            // Dönem belirtilmişse direkt göster
            await interaction.deferReply();
            await showStatsSlash(interaction, period, interaction.client, null);

        } catch (error) {
            logger.error('Stats:SlashExecute', error, interaction.client);
            try {
                await interaction.editReply({
                    content: '❌ İstatistikler alınırken bir hata oluştu. Lütfen daha sonra tekrar deneyin.'
                });
            } catch (e) {
                // Eğer editReply başarısız olursa (zaten reply edilmişse)
                await interaction.followUp({
                    content: '❌ İstatistikler alınırken bir hata oluştu. Lütfen daha sonra tekrar deneyin.',
                    ephemeral: true
                }).catch(() => {});
            }
        }
    },

    // Helper function for showing stats (slash)
    async showStatsSlash(interaction, period, client, editMessage) {
        try {
            const loadingEmbed = new EmbedBuilder()
                .setColor('#0099FF')
                .setTitle('⏳ İstatistikler Hesaplanıyor...')
                .setDescription('Lütfen bekleyin, veriler toplanıyor.')
                .setTimestamp();

            if (!editMessage) {
                await interaction.editReply({ embeds: [loadingEmbed] });
            } else {
                await editMessage.edit({ embeds: [loadingEmbed] });
            }

            const stats = await client.stats.getStats(interaction.guild, period);

            if (!stats) {
                const errorEmbed = new EmbedBuilder()
                    .setColor('#FFA500')
                    .setTitle('⚠️ İstatistik Bulunamadı')
                    .setDescription('Bu dönem için istatistik bulunamadı.\n\n**Not:** İstatistikler henüz toplanmamış olabilir. Birkaç saat sonra tekrar deneyin.')
                    .setTimestamp();

                if (editMessage) {
                    await editMessage.edit({ embeds: [errorEmbed], components: [] });
                } else {
                    await interaction.editReply({ embeds: [errorEmbed] });
                }
                return;
            }

            const embed = await client.stats.createStatsEmbed(interaction.guild, stats, period);
            if (embed) {
                if (editMessage) {
                    await editMessage.edit({ embeds: [embed], components: [] });
                } else {
                    await interaction.editReply({ embeds: [embed] });
                }
            } else {
                const errorEmbed = new EmbedBuilder()
                    .setColor('#FF0000')
                    .setTitle('❌ Hata')
                    .setDescription('İstatistik embed oluşturulamadı.')
                    .setTimestamp();

                if (editMessage) {
                    await editMessage.edit({ embeds: [errorEmbed], components: [] });
                } else {
                    await interaction.editReply({ embeds: [errorEmbed] });
                }
            }
        } catch (error) {
            logger.error('Stats:ShowStatsSlash', error, client);
            const errorEmbed = new EmbedBuilder()
                .setColor('#FF0000')
                .setTitle('❌ Hata')
                .setDescription('İstatistikler alınırken bir hata oluştu.')
                .setTimestamp();

            if (editMessage) {
                await editMessage.edit({ embeds: [errorEmbed], components: [] }).catch(() => {});
            } else {
                await interaction.editReply({ embeds: [errorEmbed] }).catch(() => {});
            }
        }
    },

    // Helper function for showing stats (export edildi - button handler için)
    showStats,

    // Sadece moderatörler kullanabilsin
    modOnly: true,
    // 10 saniye cooldown
    cooldown: 10
};

// Helper function for showing stats (prefix komutlar için)
async function showStats(message, period, client, editMessage) {
    try {
        const loadingEmbed = new EmbedBuilder()
            .setColor('#0099FF')
            .setTitle('⏳ İstatistikler Hesaplanıyor...')
            .setDescription('Lütfen bekleyin, veriler toplanıyor.')
            .setTimestamp();

        const loadingMsg = editMessage || await message.reply({ embeds: [loadingEmbed] }).catch(() => null);

        const stats = await client.stats.getStats(message.guild, period);
        
        if (!stats) {
            if (loadingMsg) {
                await loadingMsg.edit({ 
                    embeds: [new EmbedBuilder()
                        .setColor('#FFA500')
                        .setTitle('⚠️ İstatistik Bulunamadı')
                        .setDescription('Bu dönem için istatistik bulunamadı.\n\n**Not:** İstatistikler henüz toplanmamış olabilir. Birkaç saat sonra tekrar deneyin.')
                        .setTimestamp()
                    ], 
                    components: [] 
                }).catch(() => {});
            }
            return;
        }

            const embed = await client.stats.createStatsEmbed(message.guild, stats, period);
        if (embed) {
            if (loadingMsg) {
                await loadingMsg.edit({ embeds: [embed], content: null, components: [] }).catch(() => {
                    message.reply({ embeds: [embed] }).catch(() => {});
                });
            } else {
                await message.reply({ embeds: [embed] });
            }
        } else {
            if (loadingMsg) {
                await loadingMsg.edit({ 
                    embeds: [new EmbedBuilder()
                        .setColor('#FF0000')
                        .setTitle('❌ Hata')
                        .setDescription('İstatistik embed oluşturulamadı.')
                        .setTimestamp()
                    ], 
                    components: [] 
                }).catch(() => {});
            }
        }
    } catch (error) {
        logger.error('Stats:ShowStats', error, client);
        if (editMessage) {
            await editMessage.edit({ 
                embeds: [new EmbedBuilder()
                    .setColor('#FF0000')
                    .setTitle('❌ Hata')
                    .setDescription('İstatistikler alınırken bir hata oluştu.')
                    .setTimestamp()
                ], 
                components: [] 
            }).catch(() => {});
        }
    }
}