// src/commands/moderasyon/members.js
const { SlashCommandBuilder, EmbedBuilder, Colors } = require('discord.js');
const logger = require('../../utils/logger');

// Prefix command desteği
async function executeMessage(client, message, args = []) {
    try {
        const period = (args[0]?.toLowerCase() || 'day');
        if (!['day', 'week', 'month'].includes(period)) {
            return message.reply('Geçersiz dönem. Kullanım: `.üyeler [day/week/month]`');
        }

        const stats = await client.stats.getStats(message.guild, period);

        if (!stats) {
            return message.reply('❌ Bu dönem için üye istatistiği bulunamadı.');
        }

        const embed = new EmbedBuilder()
            .setColor(Colors.Blue)
            .setTitle(`👥 ${message.guild.name} - Üye Hareketleri`)
            .setDescription(`${period === 'day' ? 'Günlük' : period === 'week' ? 'Haftalık' : 'Aylık'} üye istatistikleri`)
            .addFields([
                { name: '📥 Yeni Üyeler', value: `+${stats.memberJoins}`, inline: true },
                { name: '📤 Ayrılan Üyeler', value: `-${stats.memberLeaves}`, inline: true },
                { name: '📊 Net Değişim', value: `${stats.memberJoins - stats.memberLeaves}`, inline: true }
            ])
            .setFooter({ text: 'Son güncelleme' })
            .setTimestamp();

        await message.reply({ embeds: [embed] });
    } catch (error) {
        logger.error('Üye istatistikleri komutu hatası', error, client).catch(() => {});
        await message.reply('❌ Üye istatistikleri alınırken bir hata oluştu. Lütfen daha sonra tekrar deneyin.');
    }
}

// Slash command
async function executeInteraction(client, interaction) {
        try {
            const period = interaction.options.getString('dönem') || 'day';
            const stats = await client.stats.getStats(interaction.guild, period);

            if (!stats) {
                return await interaction.reply({
                    content: '❌ Bu dönem için üye istatistiği bulunamadı.',
                    ephemeral: true
                });
            }

            const embed = new EmbedBuilder()
                .setColor(Colors.Blue)
                .setTitle(`👥 ${interaction.guild.name} - Üye Hareketleri`)
                .setDescription(`${period === 'day' ? 'Günlük' : period === 'week' ? 'Haftalık' : 'Aylık'} üye istatistikleri`)
                .addFields([
                    { name: '📥 Yeni Üyeler', value: `+${stats.memberJoins}`, inline: true },
                    { name: '📤 Ayrılan Üyeler', value: `-${stats.memberLeaves}`, inline: true },
                    { name: '📊 Net Değişim', value: `${stats.memberJoins - stats.memberLeaves}`, inline: true }
                ])
                .setFooter({ text: 'Son güncelleme' })
                .setTimestamp();

            await interaction.reply({ embeds: [embed] });

        } catch (error) {
            logger.error('Üye istatistikleri komutu hatası', error, client).catch(() => {});
            await interaction.reply({
                content: '❌ Üye istatistikleri alınırken bir hata oluştu. Lütfen daha sonra tekrar deneyin.',
                ephemeral: true
            });
        }
}

module.exports = {
    name: 'üyeler',
    description: 'Üye hareketleri istatistiklerini gösterir',
    category: 'moderasyon',
    aliases: ['members', 'memberstats'],
    modOnly: true,
    cooldown: 5,
    async execute(client, message, args) {
        return executeMessage(client, message, args);
    },
    data: new SlashCommandBuilder()
        .setName('üyeler')
        .setDescription('Üye hareketleri istatistiklerini gösterir')
        .addStringOption(option =>
            option.setName('dönem')
                .setDescription('İstatistik dönemi')
                .setRequired(false)
                .addChoices(
                    { name: 'Günlük', value: 'day' },
                    { name: 'Haftalık', value: 'week' },
                    { name: 'Aylık', value: 'month' }
                )),
    async slashExecute(interaction) {
        return executeInteraction(interaction.client, interaction);
    }
};