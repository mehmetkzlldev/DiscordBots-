const { SlashCommandBuilder, EmbedBuilder, ActionRowBuilder, ButtonBuilder, ButtonStyle } = require('discord.js');
const { LOG_CHANNELS } = require('../../config/constants');
const logger = require('../../utils/logger');

const PREFIX_COMMAND = 'kanallarısil';
const BOT_OWNER_ID = process.env.BOT_OWNER_ID;

module.exports = {
  name: PREFIX_COMMAND,
  description: 'Sunucudaki tüm kanalları sil (Sadece Bot Sahibi)',
  usage: `${PREFIX_COMMAND}`,
  category: 'owner',
  
  // Slash command tanımı
  data: new SlashCommandBuilder()
    .setName(PREFIX_COMMAND)
    .setDescription('Sunucudaki tüm kanalları sil (Sadece Bot Sahibi)')
    .setDefaultMemberPermissions(0),

  // Prefix komut işlemesi
  async execute(client, message, args) {
    if (!BOT_OWNER_ID || message.author.id !== BOT_OWNER_ID) {
      return message.reply({ content: '❌ Bu komutu sadece bot sahibi kullanabilir!' });
    }

    return handleChannelDelete(message, true);
  },

  // Slash komut işlemesi
  async slashExecute(interaction) {
    if (!BOT_OWNER_ID || interaction.user.id !== BOT_OWNER_ID) {
      return interaction.reply({ 
        content: '❌ Bu komutu sadece bot sahibi kullanabilir!',
        ephemeral: true 
      });
    }

    return handleChannelDelete(interaction, false);
  }
};

async function handleChannelDelete(context, isPrefix) {
  const guild = context.guild || context.guildId;
  const isInteraction = !isPrefix;
  
  // Onay embed'i oluştur
  const confirmEmbed = new EmbedBuilder()
    .setColor('#FF0000')
    .setTitle('⚠️ Tüm Kanalları Sil')
    .setDescription('Bu işlem **geri alınamaz**! Sunucudaki tüm kanalları silmek istediğinizden emin misiniz?')
    .addFields(
      { name: 'Etkilenecek Kanallar', value: 'Metin, Ses ve Kategori Kanalları', inline: false }
    )
    .setFooter({ text: '⏱️ 30 saniye içinde seçim yapınız' });

  const confirmButton = new ButtonBuilder()
    .setCustomId('channel_delete_confirm')
    .setLabel('EVET, SİL')
    .setStyle(ButtonStyle.Danger);

  const cancelButton = new ButtonBuilder()
    .setCustomId('channel_delete_cancel')
    .setLabel('İptal Et')
    .setStyle(ButtonStyle.Secondary);

  const row = new ActionRowBuilder().addComponents(confirmButton, cancelButton);

  let confirmMessage;
  if (isInteraction) {
    await context.deferReply({ ephemeral: true });
    confirmMessage = await context.editReply({ embeds: [confirmEmbed], components: [row] });
  } else {
    confirmMessage = await context.reply({ embeds: [confirmEmbed], components: [row] });
  }

  // Buton collector'ı
  const filter = (interaction) => interaction.user.id === context.author?.id || context.user?.id;
  const collector = confirmMessage.createMessageComponentCollector({ filter, time: 30000, max: 1 });

  collector.on('collect', async (interaction) => {
    if (interaction.customId === 'channel_delete_confirm') {
      await interaction.deferUpdate();
      
      try {
        const guild = context.guild || await context.client.guilds.fetch(context.guildId);
        const channels = await guild.channels.fetch();
        
        let deleted = 0;
        let failed = 0;

        for (const [, channel] of channels) {
          try {
            await channel.delete();
            deleted++;
            await new Promise(resolve => setTimeout(resolve, 100)); // Rate limit için
          } catch (error) {
            failed++;
            logger.warn(`Kanal silme başarısız: ${channel.name} - ${error.message}`);
          }
        }

        const resultEmbed = new EmbedBuilder()
          .setColor('#00FF00')
          .setTitle('✅ Kanalları Silme Tamamlandı')
          .addFields(
            { name: 'Silinen Kanallar', value: deleted.toString(), inline: true },
            { name: 'Başarısız', value: failed.toString(), inline: true }
          );

        if (isInteraction) {
          await context.editReply({ embeds: [resultEmbed], components: [] });
        } else {
          await confirmMessage.edit({ embeds: [resultEmbed], components: [] });
        }

        // Audit log'a yazdir
        const logChannel = await guild.channels.fetch(LOG_CHANNELS.BOT_LOG).catch(() => null);
        if (logChannel) {
          const auditEmbed = new EmbedBuilder()
            .setColor('#FF0000')
            .setTitle('🔴 Tüm Kanallar Silindi')
            .addFields(
              { name: 'İşlem Yapan', value: context.author?.tag || context.user?.tag, inline: false },
              { name: 'Silinen Kanallar', value: deleted.toString(), inline: true },
              { name: 'Başarısız', value: failed.toString(), inline: true }
            )
            .setTimestamp();
          await logChannel.send({ embeds: [auditEmbed] });
        }

        logger.info(`[OWNER] ${context.author?.id || context.user?.id} - Tüm kanalları sildi (${deleted} silinen, ${failed} başarısız)`);

      } catch (error) {
        logger.error('Kanal silme hatası:', error);
        const errorEmbed = new EmbedBuilder()
          .setColor('#FF0000')
          .setTitle('❌ Hata')
          .setDescription(`İşlem sırasında hata oluştu: ${error.message}`);
        
        if (isInteraction) {
          await context.editReply({ embeds: [errorEmbed], components: [] });
        } else {
          await confirmMessage.edit({ embeds: [errorEmbed], components: [] });
        }
      }
    } else if (interaction.customId === 'channel_delete_cancel') {
      await interaction.deferUpdate();
      const cancelEmbed = new EmbedBuilder()
        .setColor('#FFFF00')
        .setTitle('⛔ İptal Edildi')
        .setDescription('Kanal silme işlemi iptal edildi.');

      if (isInteraction) {
        await context.editReply({ embeds: [cancelEmbed], components: [] });
      } else {
        await confirmMessage.edit({ embeds: [cancelEmbed], components: [] });
      }
    }
  });

  collector.on('end', (collected) => {
    if (collected.size === 0) {
      const timeoutEmbed = new EmbedBuilder()
        .setColor('#FF0000')
        .setTitle('⏱️ Zaman Aşımı')
        .setDescription('Seçim yapılmadı, işlem iptal edildi.');

      if (isInteraction) {
        context.editReply({ embeds: [timeoutEmbed], components: [] }).catch(() => {});
      } else {
        confirmMessage.edit({ embeds: [timeoutEmbed], components: [] }).catch(() => {});
      }
    }
  });
}
