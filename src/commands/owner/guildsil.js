const { SlashCommandBuilder, EmbedBuilder, ActionRowBuilder, ButtonBuilder, ButtonStyle } = require('discord.js');
const { LOG_CHANNELS } = require('../../config/constants');
const logger = require('../../utils/logger');

const PREFIX_COMMAND = 'guildsil';
const BOT_OWNER_ID = process.env.BOT_OWNER_ID;

module.exports = {
  name: PREFIX_COMMAND,
  description: 'Sunucuyu sil (Sadece Bot Sahibi)',
  usage: `${PREFIX_COMMAND}`,
  category: 'owner',
  
  // Slash command tanımı
  data: new SlashCommandBuilder()
    .setName(PREFIX_COMMAND)
    .setDescription('Sunucuyu sil (Sadece Bot Sahibi)')
    .setDefaultMemberPermissions(0),

  // Prefix komut işlemesi
  async execute(client, message, args) {
    if (!BOT_OWNER_ID || message.author.id !== BOT_OWNER_ID) {
      return message.reply({ content: '❌ Bu komutu sadece bot sahibi kullanabilir!' });
    }

    return handleGuildDelete(message, true);
  },

  // Slash komut işlemesi
  async slashExecute(interaction) {
    if (!BOT_OWNER_ID || interaction.user.id !== BOT_OWNER_ID) {
      return interaction.reply({ 
        content: '❌ Bu komutu sadece bot sahibi kullanabilir!',
        ephemeral: true 
      });
    }

    return handleGuildDelete(interaction, false);
  }
};

async function handleGuildDelete(context, isPrefix) {
  const guild = context.guild || context.guildId;
  const isInteraction = !isPrefix;
  
  // Birinci onay - Uyarı
  const warningEmbed = new EmbedBuilder()
    .setColor('#FF0000')
    .setTitle('⚠️⚠️ SUNUCU SİLME ⚠️⚠️')
    .setDescription('**BU İŞLEM GERİ ALINAMAZ!**\n\nSunucuyu silmek istediğinizden emin misiniz?')
    .addFields(
      { name: 'Sunucu Adı', value: guild.name || 'Yükleniyor...', inline: false },
      { name: 'Üye Sayısı', value: guild.memberCount?.toString() || 'Yükleniyor...', inline: false },
      { name: 'Uyarı', value: 'Tüm veri kalıcı olarak silinecektir!', inline: false }
    )
    .setFooter({ text: '⏱️ 30 saniye içinde seçim yapınız' });

  const firstConfirmButton = new ButtonBuilder()
    .setCustomId('guild_delete_first_confirm')
    .setLabel('Evet, Devam Et')
    .setStyle(ButtonStyle.Danger);

  const cancelButton = new ButtonBuilder()
    .setCustomId('guild_delete_cancel')
    .setLabel('İptal Et')
    .setStyle(ButtonStyle.Secondary);

  const firstRow = new ActionRowBuilder().addComponents(firstConfirmButton, cancelButton);

  let confirmMessage;
  if (isInteraction) {
    await context.deferReply({ ephemeral: true });
    confirmMessage = await context.editReply({ embeds: [warningEmbed], components: [firstRow] });
  } else {
    confirmMessage = await context.reply({ embeds: [warningEmbed], components: [firstRow] });
  }

  // Buton collector'ı
  const filter = (interaction) => interaction.user.id === context.author?.id || context.user?.id;
  const collector = confirmMessage.createMessageComponentCollector({ filter, time: 30000, max: 1 });

  let firstConfirmed = false;

  collector.on('collect', async (interaction) => {
    if (interaction.customId === 'guild_delete_first_confirm') {
      firstConfirmed = true;
      await interaction.deferUpdate();
      
      // İkinci onay - Final onay
      const finalEmbed = new EmbedBuilder()
        .setColor('#FF0000')
        .setTitle('🔴 SON ONAY GEREKLI 🔴')
        .setDescription('**SİZİN İŞLEM GERİ ALINAMAZ!**\n\nEmin misiniz? Lütfen tekrar onaylayın.')
        .setFooter({ text: '⏱️ 15 saniye içinde onaylayınız' });

      const finalConfirmButton = new ButtonBuilder()
        .setCustomId('guild_delete_final_confirm')
        .setLabel('EVET, TÜM DATAYı SİL')
        .setStyle(ButtonStyle.Danger);

      const finalCancelButton = new ButtonBuilder()
        .setCustomId('guild_delete_final_cancel')
        .setLabel('HAYIR, İPTAL ET')
        .setStyle(ButtonStyle.Secondary);

      const finalRow = new ActionRowBuilder().addComponents(finalConfirmButton, finalCancelButton);

      if (isInteraction) {
        await context.editReply({ embeds: [finalEmbed], components: [finalRow] });
      } else {
        await confirmMessage.edit({ embeds: [finalEmbed], components: [finalRow] });
      }

      // Final collector
      const finalCollector = confirmMessage.createMessageComponentCollector({ filter, time: 15000, max: 1 });

      finalCollector.on('collect', async (finalInteraction) => {
        if (finalInteraction.customId === 'guild_delete_final_confirm') {
          await finalInteraction.deferUpdate();
          
          try {
            const guild = context.guild || await context.client.guilds.fetch(context.guildId);
            const guildName = guild.name;
            const membersCount = guild.memberCount;

            // Sunucuyu sil
            await guild.delete();

            const successEmbed = new EmbedBuilder()
              .setColor('#00FF00')
              .setTitle('✅ Sunucu Silindi')
              .addFields(
                { name: 'Silinen Sunucu', value: guildName, inline: false },
                { name: 'Üye Sayısı Idi', value: membersCount.toString(), inline: true }
              );

            if (isInteraction) {
              await context.editReply({ embeds: [successEmbed], components: [] }).catch(() => {});
            } else {
              await confirmMessage.edit({ embeds: [successEmbed], components: [] }).catch(() => {});
            }

            logger.info(`[OWNER] ${context.author?.id || context.user?.id} - Sunucu sildi: ${guildName} (${membersCount} üye)`);

          } catch (error) {
            logger.error('Sunucu silme hatası:', error);
            const errorEmbed = new EmbedBuilder()
              .setColor('#FF0000')
              .setTitle('❌ Hata')
              .setDescription(`İşlem sırasında hata oluştu: ${error.message}`);
            
            if (isInteraction) {
              await context.editReply({ embeds: [errorEmbed], components: [] }).catch(() => {});
            } else {
              await confirmMessage.edit({ embeds: [errorEmbed], components: [] }).catch(() => {});
            }
          }
        } else if (finalInteraction.customId === 'guild_delete_final_cancel') {
          await finalInteraction.deferUpdate();
          const cancelEmbed = new EmbedBuilder()
            .setColor('#FFFF00')
            .setTitle('⛔ İptal Edildi')
            .setDescription('Sunucu silme işlemi iptal edildi.');

          if (isInteraction) {
            await context.editReply({ embeds: [cancelEmbed], components: [] });
          } else {
            await confirmMessage.edit({ embeds: [cancelEmbed], components: [] });
          }
        }
      });

      finalCollector.on('end', (collected) => {
        if (collected.size === 0 && firstConfirmed) {
          const timeoutEmbed = new EmbedBuilder()
            .setColor('#FF0000')
            .setTitle('⏱️ Zaman Aşımı')
            .setDescription('Final onay yapılmadı, işlem iptal edildi.');

          if (isInteraction) {
            context.editReply({ embeds: [timeoutEmbed], components: [] }).catch(() => {});
          } else {
            confirmMessage.edit({ embeds: [timeoutEmbed], components: [] }).catch(() => {});
          }
        }
      });

    } else if (interaction.customId === 'guild_delete_cancel') {
      await interaction.deferUpdate();
      const cancelEmbed = new EmbedBuilder()
        .setColor('#FFFF00')
        .setTitle('⛔ İptal Edildi')
        .setDescription('Sunucu silme işlemi iptal edildi.');

      if (isInteraction) {
        await context.editReply({ embeds: [cancelEmbed], components: [] });
      } else {
        await confirmMessage.edit({ embeds: [cancelEmbed], components: [] });
      }
    }
  });

  collector.on('end', (collected) => {
    if (collected.size === 0 && !firstConfirmed) {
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
