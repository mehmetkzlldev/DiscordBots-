// src/commands/moderasyon/banlist.js
const {
  PermissionFlagsBits,
  EmbedBuilder,
  SlashCommandBuilder,
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  ComponentType,
} = require('discord.js');

const ACCENT = 0xf59e0b;
const ITEMS_PER_PAGE = 10;

const ok = (t, d) => new EmbedBuilder().setColor(ACCENT).setTitle(t).setDescription(d).setTimestamp();
const err = (t, d) => new EmbedBuilder().setColor(0xef4444).setTitle(t).setDescription(d).setTimestamp();

function buildBanListEmbed(bans, page, totalPages, guildName) {
  const start = (page - 1) * ITEMS_PER_PAGE;
  const end = Math.min(start + ITEMS_PER_PAGE, bans.length);
  const pageBans = bans.slice(start, end);

  const embed = new EmbedBuilder()
    .setColor(ACCENT)
    .setTitle(`🔨 ${guildName} - Ban Listesi`)
    .setDescription(`Toplam **${bans.length}** banlı kullanıcı`)
    .setFooter({ text: `Sayfa ${page}/${totalPages}` })
    .setTimestamp();

  if (pageBans.length === 0) {
    embed.setDescription('Banlı kullanıcı bulunmuyor.');
    return embed;
  }

  const fields = pageBans.map((ban, idx) => {
    const user = ban.user;
    const reason = ban.reason ? (ban.reason.length > 100 ? ban.reason.slice(0, 100) + '...' : ban.reason) : 'Sebep belirtilmemiş';
    return {
      name: `${start + idx + 1}. ${user.tag}`,
      value: `ID: \`${user.id}\`\nSebep: ${reason}`,
      inline: false
    };
  });

  embed.addFields(fields);
  return embed;
}

function buildButtons(page, totalPages, authorId) {
  const row = new ActionRowBuilder();
  
  if (page > 1) {
    row.addComponents(
      new ButtonBuilder()
        .setCustomId(`banlist_prev:${authorId}`)
        .setLabel('◀️ Önceki')
        .setStyle(ButtonStyle.Secondary)
    );
  }
  
  if (page < totalPages) {
    row.addComponents(
      new ButtonBuilder()
        .setCustomId(`banlist_next:${authorId}`)
        .setLabel('Sonraki ▶️')
        .setStyle(ButtonStyle.Secondary)
    );
  }

  return row.components.length > 0 ? row : null;
}

/* ---------------- Prefix ---------------- */
async function execute(client, message, args = []) {
  if (!message.guild) return message.reply({ embeds: [err('Geçersiz Yer', 'Bu komut sadece sunucularda kullanılabilir.')] });
  
  if (!message.member.permissions.has(PermissionFlagsBits.BanMembers))
    return message.reply({ embeds: [err('Yetki Yok', 'Bu komut için **Üye Yasaklama** izni gerekiyor.')] });

  try {
    const bans = await message.guild.bans.fetch();
    const banArray = Array.from(bans.values());
    
    if (banArray.length === 0) {
      return message.reply({ embeds: [ok('Ban Listesi', 'Banlı kullanıcı bulunmuyor.')] });
    }

    const totalPages = Math.ceil(banArray.length / ITEMS_PER_PAGE);
    let currentPage = 1;
    
    // Sayfa argümanı kontrolü
    if (args[0] && /^\d+$/.test(args[0])) {
      const page = parseInt(args[0], 10);
      if (page >= 1 && page <= totalPages) {
        currentPage = page;
      }
    }

    const embed = buildBanListEmbed(banArray, currentPage, totalPages, message.guild.name);
    const buttonsRow = buildButtons(currentPage, totalPages, message.author.id);

    const msg = await message.reply({ 
      embeds: [embed],
      components: buttonsRow ? [buttonsRow] : []
    });

    if (!buttonsRow) return;

    const collector = msg.createMessageComponentCollector({
      componentType: ComponentType.Button,
      time: 60_000,
      filter: i => i.user.id === message.author.id
    });

    collector.on('collect', async (i) => {
      if (i.customId.startsWith('banlist_prev:')) {
        currentPage = Math.max(1, currentPage - 1);
      } else if (i.customId.startsWith('banlist_next:')) {
        currentPage = Math.min(totalPages, currentPage + 1);
      }

      const newEmbed = buildBanListEmbed(banArray, currentPage, totalPages, message.guild.name);
      const newButtons = buildButtons(currentPage, totalPages, message.author.id);

      await i.update({ 
        embeds: [newEmbed],
        components: newButtons ? [newButtons] : []
      });
    });

    collector.on('end', async () => {
      try {
        const rows = msg.components.map(r => ActionRowBuilder.from(r));
        rows.forEach(row => row.components.forEach(c => c.setDisabled(true)));
        await msg.edit({ components: rows });
      } catch {}
    });
  } catch (e) {
    const logger = require('../../utils/logger');
    logger.error('banlist error', e, client).catch(() => {});
    await message.reply({ embeds: [err('Hata', 'Ban listesi alınırken hata oluştu.')] });
  }
}

/* ---------------- Slash ---------------- */
const data = new SlashCommandBuilder()
  .setName('banlist')
  .setDescription('Banlı kullanıcıların listesini gösterir')
  .addIntegerOption(o =>
    o.setName('sayfa')
     .setDescription('Gösterilecek sayfa numarası')
     .setMinValue(1)
  )
  .setDefaultMemberPermissions(PermissionFlagsBits.BanMembers);

async function slashExecute(interaction) {
  if (!interaction.memberPermissions.has(PermissionFlagsBits.BanMembers))
    return interaction.reply({ embeds: [err('Yetki Yok', 'Bu komut için **Üye Yasaklama** izni gerekiyor.')], ephemeral: true });

  await interaction.deferReply();

  try {
    const bans = await interaction.guild.bans.fetch();
    const banArray = Array.from(bans.values());
    
    if (banArray.length === 0) {
      return interaction.editReply({ embeds: [ok('Ban Listesi', 'Banlı kullanıcı bulunmuyor.')] });
    }

    const totalPages = Math.ceil(banArray.length / ITEMS_PER_PAGE);
    let currentPage = interaction.options.getInteger('sayfa') || 1;
    
    if (currentPage < 1 || currentPage > totalPages) {
      currentPage = 1;
    }

    const embed = buildBanListEmbed(banArray, currentPage, totalPages, interaction.guild.name);
    const buttonsRow = buildButtons(currentPage, totalPages, interaction.user.id);

    await interaction.editReply({ 
      embeds: [embed],
      components: buttonsRow ? [buttonsRow] : []
    });

    if (!buttonsRow) return;

    const msg = await interaction.fetchReply();
    const collector = msg.createMessageComponentCollector({
      componentType: ComponentType.Button,
      time: 60_000,
      filter: i => i.user.id === interaction.user.id
    });

    collector.on('collect', async (i) => {
      if (i.customId.startsWith('banlist_prev:')) {
        currentPage = Math.max(1, currentPage - 1);
      } else if (i.customId.startsWith('banlist_next:')) {
        currentPage = Math.min(totalPages, currentPage + 1);
      }

      const newEmbed = buildBanListEmbed(banArray, currentPage, totalPages, interaction.guild.name);
      const newButtons = buildButtons(currentPage, totalPages, interaction.user.id);

      await i.update({ 
        embeds: [newEmbed],
        components: newButtons ? [newButtons] : []
      });
    });

    collector.on('end', async () => {
      try {
        const rows = msg.components.map(r => ActionRowBuilder.from(r));
        rows.forEach(row => row.components.forEach(c => c.setDisabled(true)));
        await msg.edit({ components: rows });
      } catch {}
    });
  } catch (e) {
    const logger = require('../../utils/logger');
    logger.error('banlist slash error', e, interaction.client).catch(() => {});
    await interaction.editReply({ embeds: [err('Hata', 'Ban listesi alınırken hata oluştu.')] });
  }
}

module.exports = {
  name: 'banlist',
  description: 'Banlı kullanıcıların listesini gösterir (sayfalama destekli)',
  aliases: ['ban-liste', 'banlar'],
  async execute(client, message, args) { return execute(client, message, args); },
  data,
  async slashExecute(interaction) { return slashExecute(interaction); }
};

