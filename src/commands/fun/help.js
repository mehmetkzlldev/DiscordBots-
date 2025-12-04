const {
  SlashCommandBuilder,
  EmbedBuilder,
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  StringSelectMenuBuilder,
} = require('discord.js');
const { commands: commandsMap } = require('../../handlers/commandHandler');

const PREFIX = process.env.PREFIX || '.';
const HELP_THUMBNAIL = 'https://cdn-icons-png.flaticon.com/512/1995/1995467.png';

// Profesyonel & mat renkler
const CATEGORY_CONFIG = {
  fun:        { color: 0x5865F2, label: 'Fun' },        // Discord blurple
  moderasyon: { color: 0xFEE75C, label: 'Moderasyon' }, // Discord yellow
  guard:      { color: 0xEB459E, label: 'Guard' },      // Discord fuchsia
  owner:      { color: 0xED4245, label: 'Owner' },      // Discord red
};

module.exports = {
  name: 'help',
  description: 'Tüm komutları veya belirli bir komutu gösterir',
  usage: `${PREFIX}help [kategori | komut]`,
  category: 'fun',
  customIds: ['help_category_select', 'help_back_to_main'], // Component interaction'lar için

  data: new SlashCommandBuilder()
    .setName('help')
    .setDescription('Tüm komutları veya belirli bir komutu göster')
    .addStringOption(option =>
      option
        .setName('komut')
        .setDescription('Detayını görmek istediğin komut adı')
        .setRequired(false),
    )
    .addStringOption(option =>
      option
        .setName('kategori')
        .setDescription('Kategoriyi seç')
        .setRequired(false)
        .addChoices(
          { name: 'Fun', value: 'fun' },
          { name: 'Moderasyon', value: 'moderasyon' },
          { name: 'Guard', value: 'guard' },
          { name: 'Owner', value: 'owner' },
        ),
    ),

  /* =============== PREFIX HELP =============== */
  async execute(client, message, args) {
    const query = args[0]?.toLowerCase() || null;

    // 1) Önce komut ismi / alias olarak dene
    if (query) {
      const cmd = resolveCommand(query);
      if (cmd) {
        const embed = buildCommandDetailEmbed(cmd);
        return message.reply({ embeds: [embed] });
      }
    }

    // 2) Kategori ise kategori embed
    const categoryKey = query && CATEGORY_CONFIG[query] ? query : null;
    const embed = buildHelpEmbed(categoryKey);

    const components = categoryKey ? [] : [createSelectMenu()];

    return message.reply({
      embeds: [embed],
      components,
    });
  },

  /* =============== SLASH HELP =============== */
  async slashExecute(interaction) {
    const commandName = interaction.options.getString('komut');
    const category = interaction.options.getString('kategori');

    // 1) Slash üzerinden komut detayı
    if (commandName) {
      const cmd = resolveCommand(commandName.toLowerCase());
      if (cmd) {
        const embed = buildCommandDetailEmbed(cmd);
        return interaction.reply({
          embeds: [embed],
          ephemeral: false,
        });
      }

      return interaction.reply({
        embeds: [
          new EmbedBuilder()
            .setColor(0xED4245) // Discord red (yumuşak kırmızı)
            .setTitle('Komut bulunamadı')
            .setDescription(`\`${commandName}\` adında bir komut bulamadım.`),
        ],
        ephemeral: true,
      });
    }

    // 2) Kategori / ana menü
    const embed = buildHelpEmbed(category || null);
    const components = category ? [] : [createSelectMenu()];

    return interaction.reply({
      embeds: [embed],
      components,
      ephemeral: false,
    });
  },

  /* =============== COMPONENT HANDLER =============== */
  // interactionCreate'den bu fonksiyona yönlendiriyorsun (select + button)
  async onSelect(interaction) {
    const { customId } = interaction;

    // Select Menü: Kategori seçimi
    if (customId === 'help_category_select') {
      const categoryKey = interaction.values[0];
      const cmds = getCategoryCommands(categoryKey);

      const categoryConfig = CATEGORY_CONFIG[categoryKey] || {
        color: 0x5865F2, // Discord blurple (yumuşak mavi)
        label: categoryKey,
      };

      const embed = buildCategoryEmbed(categoryKey, {
        ...categoryConfig,
        commands: cmds,
      });

      const backButton = new ActionRowBuilder().addComponents(
        new ButtonBuilder()
          .setCustomId('help_back_to_main')
          .setLabel('Ana Menüye Dön')
          .setStyle(ButtonStyle.Secondary),
      );

      return interaction.update({
        embeds: [embed],
        components: [backButton],
      });
    }
  },

  // Buton handler (Ana menüye dön)
  async onButton(interaction) {
    const { customId } = interaction;

    // Ana menüye dön butonu
    if (customId === 'help_back_to_main') {
      const embed = buildHelpEmbed(null);
      const selectMenu = createSelectMenu();

      return interaction.update({
        embeds: [embed],
        components: [selectMenu],
      });
    }
  },
};

/* =============== YARDIMCI FONKSİYONLAR =============== */

/**
 * Komut collection içinden isim / alias ile komutu bul
 */
function resolveCommand(query) {
  const commands = commandsMap;
  if (!commands || commands.size === 0) return null;

  // 1) Direkt isim
  let cmd = commands.get(query);
  if (cmd) return cmd;

  // 2) alias kontrol
  for (const [, c] of commands) {
    if (Array.isArray(c.aliases) && c.aliases.map(a => a.toLowerCase()).includes(query)) {
      cmd = c;
      break;
    }
  }

  return cmd || null;
}

/**
 * Ana help embed veya kategori embed (tek embed)
 */
function buildHelpEmbed(selectedCategory) {
  const commands = commandsMap;

  if (!commands || commands.size === 0) {
    return new EmbedBuilder()
      .setColor(0xED4245) // Discord red (yumuşak kırmızı)
      .setTitle('Hata')
      .setDescription('Komutlar yüklenmemiş.');
  }

  const categories = collectCommandsByCategory(commands);

  // Spesifik kategori seçilmişse
  if (selectedCategory && categories[selectedCategory]) {
    return buildCategoryEmbed(selectedCategory, categories[selectedCategory]);
  }

  // Ana menü
  const totalCommands = [...commands.values()].filter(c => !c.hidden).length;

  const mainEmbed = new EmbedBuilder()
    .setColor(0x5865F2) // Discord blurple (yumuşak mavi)
    .setTitle('Kızıl Bot Komutları')
    .setThumbnail(HELP_THUMBNAIL)
    .setDescription(
      [
        `Toplam **${totalCommands}** komut yüklü.`,
        '',
        `• Tüm kategoriler: \`${PREFIX}help\``,
        `• Belirli kategori: \`${PREFIX}help <kategori>\``,
        `• Komut detayı: \`${PREFIX}help <komut>\``,
        '',
        `Slash: \`/help komut:<ad>\` veya \`/help kategori:<kategori>\``,
        '',
        '**Kategoriler:**',
      ].join('\n'),
    );

  for (const [, category] of Object.entries(categories)) {
    if (category.commands.length === 0) continue;

    const cmdList = category.commands.map(c => `\`${c.name}\``).join(', ');

    mainEmbed.addFields({
      name: `${category.label} (${category.commands.length})`,
      value: cmdList,
      inline: false,
    });
  }

  mainEmbed
    .setFooter({ text: `İpucu: Komut hakkında detay için ${PREFIX}help <komut> yazabilirsin.` })
    .setTimestamp();

  return mainEmbed;
}

/**
 * Komutları kategoriye göre toplar (ve kategori içi alfabetik sıralar)
 */
function collectCommandsByCategory(commands) {
  const categories = {};

  // Tüm kategori configlerini hazırla
  for (const [key, cfg] of Object.entries(CATEGORY_CONFIG)) {
    categories[key] = {
      color: cfg.color,
      label: cfg.label,
      commands: [],
    };
  }

  for (const [, cmd] of commands) {
    if (cmd.hidden) continue; // gizli komutları gösterme

    const catKey = cmd.category || 'other';

    if (!categories[catKey] && catKey !== 'other') {
      // Yeni bir kategori tipi varsa otomatik ekle
      categories[catKey] = {
        color: 0x5865F2, // Discord blurple (yumuşak mavi)
        label: catKey.charAt(0).toUpperCase() + catKey.slice(1),
        commands: [],
      };
    }

    if (!categories[catKey]) continue;

    categories[catKey].commands.push({
      name: cmd.name,
      description: cmd.description || 'Açıklama yok',
      usage: cmd.usage || `${PREFIX}${cmd.name}`,
    });
  }

  // Her kategorideki komutları alfabetik sırala
  for (const category of Object.values(categories)) {
    category.commands.sort((a, b) => a.name.localeCompare(b.name, 'tr'));
  }

  return categories;
}

/**
 * Seçili kategori için detay embed
 */
function buildCategoryEmbed(categoryKey, categoryData) {
  const embed = new EmbedBuilder()
    .setColor(categoryData.color)
    .setTitle(`${categoryData.label} Komutları`)
    .setThumbnail(HELP_THUMBNAIL);

  if (categoryData.commands.length === 0) {
    embed.setDescription('Bu kategoride komut bulunmuyor.');
    return embed;
  }

  embed.setDescription(`Bu kategoride toplam **${categoryData.commands.length}** komut var:`);

  for (const cmd of categoryData.commands) {
    embed.addFields({
      name: `\`${cmd.name}\``,
      value: `${cmd.description}\nKullanım: \`${cmd.usage}\``,
      inline: false,
    });
  }

  embed
    .setFooter({ text: `Komut detayı için ${PREFIX}help <komut> yazabilirsin.` })
    .setTimestamp();

  return embed;
}

/**
 * Belirli bir komut için detaylı yardım embed'i
 */
function buildCommandDetailEmbed(cmd) {
  const embed = new EmbedBuilder()
    .setColor(0x57F287) // Discord green (yumuşak yeşil)
    .setTitle(`Komut: ${cmd.name}`)
    .setThumbnail(HELP_THUMBNAIL);

  embed.addFields(
    {
      name: 'Açıklama',
      value: cmd.description || 'Açıklama yok',
    },
    {
      name: 'Kullanım',
      value: `\`${cmd.usage || `${PREFIX}${cmd.name}`}\``,
    },
  );

  if (Array.isArray(cmd.aliases) && cmd.aliases.length > 0) {
    embed.addFields({
      name: 'Takma adlar',
      value: cmd.aliases.map(a => `\`${a}\``).join(', '),
    });
  }

  if (cmd.category) {
    embed.addFields({
      name: 'Kategori',
      value: `\`${cmd.category}\``,
      inline: true,
    });
  }

  if (cmd.cooldown) {
    embed.addFields({
      name: 'Cooldown',
      value: `\`${cmd.cooldown} saniye\``,
      inline: true,
    });
  }

  // Örnekler ekle (eğer yoksa otomatik oluştur)
  let examples = cmd.examples;
  if (!examples || examples.length === 0) {
    examples = [
      `${PREFIX}${cmd.name}`,
      ...(cmd.aliases && cmd.aliases.length > 0 ? [`${PREFIX}${cmd.aliases[0]}`] : [])
    ];
  }
  
  if (Array.isArray(examples) && examples.length > 0) {
    embed.addFields({
      name: 'Örnekler',
      value: examples.map(e => `\`${e}\``).join('\n'),
    });
  }

  embed
    .setFooter({ text: 'Not: Bazı komutlar sadece belirli yetkilere sahip kullanıcılar tarafından kullanılabilir.' })
    .setTimestamp();

  return embed;
}

/**
 * Belirli kategorideki komutları listeler (alfabetik sıralı)
 */
function getCategoryCommands(categoryKey) {
  const commands = commandsMap;
  if (!commands || commands.size === 0) return [];

  const list = [];

  for (const [, cmd] of commands) {
    if ((cmd.category || 'other') === categoryKey && !cmd.hidden) {
      list.push({
        name: cmd.name,
        description: cmd.description || 'Açıklama yok',
        usage: cmd.usage || `${PREFIX}${cmd.name}`,
      });
    }
  }

  // Bu kategorideki komutları alfabetik sırala
  list.sort((a, b) => a.name.localeCompare(b.name, 'tr'));

  return list;
}

/**
 * Ana menüde görünen kategori select menüsü
 */
function createSelectMenu() {
  return new ActionRowBuilder().addComponents(
    new StringSelectMenuBuilder()
      .setCustomId('help_category_select')
      .setPlaceholder('Kategori seç...')
      .addOptions(
        {
          label: 'Fun',
          value: 'fun',
          description: 'Eğlenceli komutlar',
        },
        {
          label: 'Moderasyon',
          value: 'moderasyon',
          description: 'Sunucu yönetim komutları',
        },
        {
          label: 'Guard',
          value: 'guard',
          description: 'Güvenlik ve koruma komutları',
        },
        {
          label: 'Owner',
          value: 'owner',
          description: 'Bot sahibi komutları',
        },
      ),
  );
}
