// src/commands/moderasyon/whitelist.js
const {
  EmbedBuilder,
  ActionRowBuilder,
  StringSelectMenuBuilder,
  ButtonBuilder,
  ButtonStyle,
  PermissionFlagsBits
} = require('discord.js');

const GuardWhitelist = require('../../db/models/GuardWhitelist');

// Kullanıcı dostu koruma adları
const GUARD_NAMES = {
  // Kanal korumaları
  channelCreate: '📝 Kanal Oluşturma',
  channelDelete: '🗑️ Kanal Silme',
  channelUpdate: '⚙️ Kanal Düzenleme',

  // Rol korumaları
  roleCreate: '📝 Rol Oluşturma',
  roleDelete: '🗑️ Rol Silme',
  roleUpdate: '⚙️ Rol Düzenleme',

  // Moderasyon korumaları
  ban: '🔨 Ban İşlemleri',
  kick: '👢 Kick İşlemleri',
  webhook: '🔗 Webhook İşlemleri',

  // Guild korumaları
  guildUpdate: '🏰 Sunucu Ayarları',
  vanityUpdate: '🔗 Özel URL',
  emojiUpdate: '😀 Emoji Yönetimi',
  botAdd: '🤖 Bot Ekleme',
  memberAdmin: '👑 Yönetici Verme',

  all: '⭐ Tüm Korumalar'
};

const PERM_KEYS = Object.keys(GUARD_NAMES).filter(k => k !== 'all'); // 14 adet

function buildSelectMenu(doc, targetId) {
  const menu = new StringSelectMenuBuilder()
    .setCustomId(`wl_perms_${targetId}`)
    .setPlaceholder('İzinleri seç (birden fazla seçilebilir)')
    .setMinValues(0)
    .setMaxValues(PERM_KEYS.length)
    .addOptions(
      PERM_KEYS.map(k => ({
        label: GUARD_NAMES[k],
        value: k,
        default: !!doc?.permissions?.[k]
      }))
    );
  return new ActionRowBuilder().addComponents(menu);
}

function buildButtons(targetId) {
  return new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId(`wl_all_${targetId}`)
      .setLabel('Tümünü Seç')
      .setStyle(ButtonStyle.Primary),
    new ButtonBuilder()
      .setCustomId(`wl_none_${targetId}`)
      .setLabel('Hiçbirini Seçme')
      .setStyle(ButtonStyle.Secondary),
    new ButtonBuilder()
      .setCustomId(`wl_remove_${targetId}`)
      .setLabel('Listeden Çıkar')
      .setStyle(ButtonStyle.Danger)
  );
}

module.exports = {
  name: 'wl',
  description: 'Guard whitelist yönetimi (.wl @kullanıcı/ID)',

  async execute(client, message, args) {
    // Yetki kontrolü (string değil, flag kullan)
    if (!message.member.permissions.has(PermissionFlagsBits.Administrator)) {
      return message.reply('❌ Bu komutu kullanmak için **Yönetici** yetkisine sahip olmalısın!');
    }

    // Hedef kontrol
    const target =
      message.mentions.users.first() ||
      (args[0] ? await client.users.fetch(args[0]).catch(() => null) : null);

    // Hedef yoksa listele
    if (!target) {
      const list = await GuardWhitelist.find({ guildId: message.guild.id }).lean().exec();
      if (!list.length) {
        return message.reply('📝 Guard whitelist boş. Eklemek için: `.wl @kullanıcı` veya `.wl ID`');
      }

      const desc = list
        .map(entry => {
          const perms = PERM_KEYS
            .filter(k => entry.permissions?.[k])
            .map(k => GUARD_NAMES[k])
            .join(', ');

          return `<@${entry.userId}> (\`${entry.userId}\`)\n└ ${
            entry.permissions.all ? '**Tüm Korumalar**' : perms || 'Hiçbir koruma'
          }`;
        })
        .join('\n\n');

      const embed = new EmbedBuilder()
        .setTitle('🛡️ Guard Whitelist')
        .setDescription(desc)
        .setColor(0x3498DB)
        .setFooter({ text: `Toplam ${list.length} kişi` });

      return message.reply({ embeds: [embed] });
    }

    // Mevcut whitelist durumu
    let doc = await GuardWhitelist.findOne({
      guildId: message.guild.id,
      userId: target.id
    });

    const embed = new EmbedBuilder()
      .setTitle('🛡️ Guard Whitelist Yönetimi')
      .setDescription(
        `**Kullanıcı:** ${target} (\`${target.id}\`)\n` +
          `**Durum:** ${doc ? 'Listede ✅' : 'Listede değil ❌'}\n\n` +
          `Aşağıdaki menüden muaf tutulacak korumaları seçin:`
      )
      .setColor(doc ? 0x2ECC71 : 0xE74C3C);

    const msg = await message.reply({
      embeds: [embed],
      components: [buildSelectMenu(doc, target.id), buildButtons(target.id)]
    });

    // Interaction handler
    const filter = i => i.user.id === message.author.id;
    const collector = msg.createMessageComponentCollector({
      filter,
      idle: 3 * 60 * 1000 // 3 dakika
    });

    collector.on('collect', async interaction => {
      const [action, type, userId] = interaction.customId.split('_');
      if (action !== 'wl' || userId !== target.id) return;

      try {
        if (interaction.isStringSelectMenu()) {
          const selected = new Set(interaction.values);

          // Tüm alanları güncelle
          const setObj = { 'permissions.all': false };
          for (const key of PERM_KEYS) {
            setObj[`permissions.${key}`] = selected.has(key);
          }

          doc = await GuardWhitelist.findOneAndUpdate(
            { guildId: message.guild.id, userId: target.id },
            { $setOnInsert: { addedBy: message.author.id }, $set: setObj },
            { upsert: true, new: true }
          );

          await interaction.update({
            components: [buildSelectMenu(doc, target.id), buildButtons(target.id)]
          });
        } else if (interaction.isButton()) {
          if (type === 'all' || type === 'none') {
            const val = type === 'all';

            const setObj = { 'permissions.all': val };
            for (const key of PERM_KEYS) {
              setObj[`permissions.${key}`] = val;
            }

            doc = await GuardWhitelist.findOneAndUpdate(
              { guildId: message.guild.id, userId: target.id },
              { $setOnInsert: { addedBy: message.author.id }, $set: setObj },
              { upsert: true, new: true }
            );
          } else if (type === 'remove') {
            await GuardWhitelist.deleteOne({
              guildId: message.guild.id,
              userId: target.id
            });

            const removedEmbed = new EmbedBuilder()
              .setTitle('🛡️ Guard Whitelist')
              .setDescription(`${target} (\`${target.id}\`) whitelist'ten çıkarıldı.`)
              .setColor(0xE74C3C);

            return interaction.update({
              embeds: [removedEmbed],
              components: []
            });
          }

          await interaction.update({
            components: [buildSelectMenu(doc, target.id), buildButtons(target.id)]
          });
        }
      } catch (e) {
        const logger = require('../../utils/logger');
        logger.error('[whitelist] interaction error', e, client).catch(() => {});
        interaction
          .reply({
            content: '❌ Bir hata oluştu!',
            ephemeral: true
          })
          .catch(() => {});
      }
    });

    collector.on('end', () => {
      // Komponentleri disable et
      const disabledMenu = buildSelectMenu(doc, target.id);
      disabledMenu.components[0].setDisabled(true);

      const disabledButtons = buildButtons(target.id);
      for (const b of disabledButtons.components) b.setDisabled(true);

      msg
        .edit({
          components: [disabledMenu, disabledButtons]
        })
        .catch(() => {});
    });
  }
};
