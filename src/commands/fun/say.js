// src/commands/fun/say.js
const {
  PermissionFlagsBits,
  EmbedBuilder,
  SlashCommandBuilder,
  ChannelType,
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  ComponentType
} = require('discord.js');

const logger = require('../../utils/logger');
const rateLimiter = require('../../utils/rateLimiter');

// Profesyonel & mat renk
const ACCENT = 0x5865F2; // Discord blurple (yumuşak mavi)

const allowedMentionsSafe = {
  parse: ['users'],     // sadece kullanıcı mention
  repliedUser: false,   // reply ping atma
  roles: [],
};

// Template sistemi - geliştirilmiş
const templates = new Map(); // guildId -> { name: { title, description, color, thumbnail, image, fields, footer, author } }

/**
 * Bot sahibi kontrolü
 * @param {string} authorId - Kullanıcı ID
 * @returns {boolean}
 */
function isOwner(authorId) {
  const { BOT_OWNER_ID } = require('../../config/constants');
  if (Array.isArray(BOT_OWNER_ID)) {
    return BOT_OWNER_ID.includes(authorId);
  }
  return BOT_OWNER_ID ? authorId === String(BOT_OWNER_ID) : false;
}

/**
 * Admin yetkisi kontrolü
 * @param {import('discord.js').GuildMember} member - Guild member
 * @returns {boolean}
 */
function hasAdmin(member) {
  return member?.permissions?.has?.(PermissionFlagsBits.Administrator);
}

/**
 * Mention'ları temizle (güvenlik)
 * @param {string} text - Temizlenecek metin
 * @returns {string}
 */
function sanitizeMentions(text = '') {
  if (!text || typeof text !== 'string') return '';
  // @everyone, @here ve <@&role> pinglerini bozar
  return text
    .replace(/@everyone/gi, '@every­one')  // zero-width soft hyphen
    .replace(/@here/gi, '@he­re')
    .replace(/<@&\d+>/g, '@rol');          // rol pinglerini düz metne çevir
}

/**
 * Renk parse etme (hex, rgb, isim)
 * @param {string} colorInput - Renk inputu
 * @returns {number|undefined}
 */
function parseColor(colorInput) {
  if (!colorInput) return undefined;
  
  // Hex (#FF0000 veya FF0000)
  if (/^#?[0-9A-Fa-f]{6}$/.test(colorInput)) {
    return parseInt(colorInput.replace('#', ''), 16);
  }
  
  // RGB (255,0,0)
  const rgbMatch = colorInput.match(/^(\d+),(\d+),(\d+)$/);
  if (rgbMatch) {
    const [, r, , g, b] = rgbMatch;
    return (parseInt(r) << 16) + (parseInt(g) << 8) + parseInt(b);
  }
  
  // Renk isimleri
  const colorMap = {
    'kırmızı': 0xFF0000, 'red': 0xFF0000,
    'mavi': 0x0000FF, 'blue': 0x0000FF,
    'yeşil': 0x00FF00, 'green': 0x00FF00,
    'sarı': 0xFFFF00, 'yellow': 0xFFFF00,
    'turuncu': 0xFFA500, 'orange': 0xFFA500,
    'mor': 0x800080, 'purple': 0x800080,
    'pembe': 0xFFC0CB, 'pink': 0xFFC0CB,
    'beyaz': 0xFFFFFF, 'white': 0xFFFFFF,
    'siyah': 0x000000, 'black': 0x000000,
  };
  
  return colorMap[colorInput.toLowerCase()] || undefined;
}

/**
 * Flag ve metin parse etme - geliştirilmiş
 * @param {string[]} args - Komut argümanları
 * @returns {Object}
 */
function parseFlagsAndText(args) {
  const out = {
    embed: false,
    noDelete: false,
    tts: false,
    template: null,
    text: '',
    color: null,
    thumbnail: null,
    image: null,
    footer: null,
    author: null,
    fields: [],
    buttons: [],
  };

  const parts = [...args];
  
  // Bayrakları çek
  for (let i = 0; i < parts.length; i++) {
    const a = parts[i].toLowerCase();
    
    if (a === '-e' || a === '--embed') { 
      out.embed = true; 
      parts.splice(i--, 1); 
      continue; 
    }
    
    if (a === '--no-delete') { 
      out.noDelete = true; 
      parts.splice(i--, 1); 
      continue; 
    }
    
    if (a === '--tts') { 
      out.tts = true; 
      parts.splice(i--, 1); 
      continue; 
    }
    
    if (a === '--template' && parts[i + 1]) {
      out.template = parts[i + 1].toLowerCase();
      parts.splice(i, 2);
      i--;
      continue;
    }
    
    if (a === '--color' && parts[i + 1]) {
      out.color = parseColor(parts[i + 1]);
      parts.splice(i, 2);
      i--;
      continue;
    }
    
    if (a === '--thumbnail' && parts[i + 1]) {
      out.thumbnail = parts[i + 1];
      parts.splice(i, 2);
      i--;
      continue;
    }
    
    if (a === '--image' && parts[i + 1]) {
      out.image = parts[i + 1];
      parts.splice(i, 2);
      i--;
      continue;
    }
    
    if (a === '--footer' && parts[i + 1]) {
      out.footer = parts.slice(i + 1, i + 2).join(' ').slice(0, 2048);
      parts.splice(i, 2);
      i--;
      continue;
    }
    
    if (a === '--author' && parts[i + 1]) {
      out.author = parts.slice(i + 1, i + 2).join(' ').slice(0, 256);
      parts.splice(i, 2);
      i--;
      continue;
    }
    
    if (a === '--field' && parts[i + 1] && parts[i + 2]) {
      out.fields.push({
        name: parts[i + 1].slice(0, 256),
        value: parts[i + 2].slice(0, 1024),
        inline: parts[i + 3]?.toLowerCase() === 'true'
      });
      parts.splice(i, parts[i + 3] ? 4 : 3);
      i--;
      continue;
    }
    
    if (a === '--button' && parts[i + 1] && parts[i + 2]) {
      out.buttons.push({
        label: parts[i + 1].slice(0, 80),
        url: parts[i + 2],
        style: parts[i + 3] || 'link'
      });
      parts.splice(i, parts[i + 3] ? 4 : 3);
      i--;
      continue;
    }
  }

  // Input sanitization: maksimum uzunluk kontrolü
  const rawText = parts.join(' ').trim();
  out.text = rawText ? String(rawText).slice(0, 2000) : '';
  return out;
}

/**
 * Embed oluştur - geliştirilmiş
 * @param {string} line - Metin
 * @param {string} authorTag - Yazar etiketi
 * @param {Object} flags - Flag'ler
 * @param {string} guildId - Guild ID
 * @returns {EmbedBuilder}
 */
function buildEmbedFromLine(line, authorTag, flags = {}, guildId = null) {
  const { template, color, thumbnail, image, footer, author, fields } = flags;
  
  // Template kullan
  if (template && guildId) {
    const guildTemplates = templates.get(guildId) || {};
    const tmpl = guildTemplates[template];
    if (tmpl) {
      const emb = new EmbedBuilder()
        .setColor(tmpl.color || color || ACCENT)
        .setTimestamp()
        .setFooter({ text: authorTag });
      
      if (tmpl.title) emb.setTitle(tmpl.title);
      if (tmpl.description) emb.setDescription(tmpl.description);
      if (tmpl.thumbnail) emb.setThumbnail(tmpl.thumbnail);
      if (tmpl.image) emb.setImage(tmpl.image);
      if (tmpl.footer) emb.setFooter({ text: tmpl.footer });
      if (tmpl.author) emb.setAuthor({ name: tmpl.author });
      if (tmpl.fields) tmpl.fields.forEach(f => emb.addFields(f));
      
      if (line) {
        if (tmpl.description) {
          emb.setDescription(tmpl.description + '\n\n' + sanitizeMentions(line));
        } else {
          emb.setDescription(sanitizeMentions(line));
        }
      }
      
      // Override template ile flag'ler
      if (color) emb.setColor(color);
      if (thumbnail) emb.setThumbnail(thumbnail);
      if (image) emb.setImage(image);
      if (footer) emb.setFooter({ text: footer });
      if (author) emb.setAuthor({ name: author });
      if (fields.length > 0) fields.forEach(f => emb.addFields(f));
      
      return emb;
    }
  }
  
  // "Başlık | Gövde" formatı; pipe yoksa tümünü description yapar
  const [title, ...rest] = String(line || '').split('|');
  const body = rest.join('|').trim();
  const emb = new EmbedBuilder()
    .setColor(color || ACCENT)
    .setTimestamp()
    .setFooter({ text: authorTag });

  if (title && body) {
    emb.setTitle(sanitizeMentions(title.trim())).setDescription(sanitizeMentions(body));
  } else if (title) {
    emb.setDescription(sanitizeMentions(title.trim()));
  }
  
  // Ek özellikler
  if (thumbnail) emb.setThumbnail(thumbnail);
  if (image) emb.setImage(image);
  if (footer) emb.setFooter({ text: footer });
  if (author) emb.setAuthor({ name: author });
  if (fields.length > 0) fields.forEach(f => emb.addFields(f));
  
  return emb;
}

/**
 * Button'ları oluştur
 * @param {Array} buttonData - Button verileri
 * @returns {ActionRowBuilder[]}
 */
function buildButtons(buttonData) {
  if (!buttonData || buttonData.length === 0) return [];
  
  const rows = [];
  let currentRow = new ActionRowBuilder();
  
  for (let i = 0; i < Math.min(buttonData.length, 5); i++) {
    const btn = buttonData[i];
    const button = new ButtonBuilder()
      .setLabel(btn.label)
      .setStyle(btn.style === 'primary' ? ButtonStyle.Primary : 
                btn.style === 'secondary' ? ButtonStyle.Secondary :
                btn.style === 'success' ? ButtonStyle.Success :
                btn.style === 'danger' ? ButtonStyle.Danger : ButtonStyle.Link);
    
    if (btn.url) {
      button.setURL(btn.url);
    } else if (btn.customId) {
      button.setCustomId(btn.customId);
    }
    
    currentRow.addComponents(button);
    
    if (currentRow.components.length >= 5 || i === buttonData.length - 1) {
      rows.push(currentRow);
      currentRow = new ActionRowBuilder();
    }
  }
  
  return rows;
}

/* ---------------- Prefix ---------------- */
async function executeMessage(client, message, args) {
  // Rate limiting
  const rateLimitKey = `say:${message.guild?.id || 'dm'}:${message.author.id}`;
  const rateCheck = rateLimiter.check(rateLimitKey, 5, 60000);
  if (!rateCheck.allowed) {
    const remaining = Math.ceil((rateCheck.resetAt - Date.now()) / 1000);
    return message.reply(`⏱️ Çok hızlı! Lütfen ${remaining} saniye bekleyin.`);
  }

  // Yetki kontrolü
  const ownerOnly = !!process.env.BOT_OWNER_ID;
  const allowed =
    (ownerOnly && isOwner(message.author.id)) ||
    (!ownerOnly && hasAdmin(message.member));
  if (!allowed) {
    return message.reply(ownerOnly
      ? '❌ Bu komutu sadece bot sahibi kullanabilir.'
      : '❌ Bu komut için **Yönetici** izni gerekiyor.');
  }

  // Hedef kanal (ilk mention kanal ise onu al)
  const targetCh = message.mentions.channels.first() || message.channel;

  // Etiketlenen kanalı argümanlardan temizle
  const cleanedArgs = message.mentions.channels.size
    ? args.slice(1)
    : args;

  const flags = parseFlagsAndText(cleanedArgs);
  if (!flags.text && !flags.template) {
    return message.reply('❌ Ne söylemesini istiyorsun?\n\n**Kullanım:**\n`.say [metin]`\n`.say -e Başlık | Gövde`\n`.say --template [isim]`\n`.say --color mavi --thumbnail [url]`');
  }

  const safeText = sanitizeMentions(flags.text || '');

  // Reply üzerinden çağırıldıysa oraya cevapla + ekleri taşı
  const refMsg = message.reference
    ? await message.fetchReference().catch(() => null)
    : null;

  try {
    const components = flags.buttons.length > 0 ? buildButtons(flags.buttons) : [];
    
    if (flags.embed || flags.template) {
      const emb = buildEmbedFromLine(safeText, message.author.tag, flags, message.guild?.id);
      const payload = { 
        embeds: [emb], 
        allowedMentions: allowedMentionsSafe,
        components: components
      };
      
      if (refMsg && refMsg.channelId === targetCh.id) {
        await refMsg.reply(payload);
      } else {
        await targetCh.send(payload);
      }
    } else {
      const payload = { 
        content: safeText, 
        tts: !!flags.tts, 
        allowedMentions: allowedMentionsSafe,
        components: components
      };
      
      if (refMsg && refMsg.channelId === targetCh.id) {
        // Ekleri kopyala (varsa)
        if (refMsg.attachments?.size) {
          payload.files = refMsg.attachments.map(a => a.url);
        }
        await refMsg.reply(payload);
      } else {
        await targetCh.send(payload);
      }
    }

    // Çağıran mesajı temizle (yetki varsa)
    if (!flags.noDelete) {
      try { 
        if (message.deletable) await message.delete(); 
      } catch (err) {
        logger.warn('Say:DeleteMessage', err, client);
      }
    }
    
    logger.info(`[SAY] ${message.author.tag} (${message.author.id}) - Mesaj gönderildi: ${targetCh.id}`, client);
  } catch (err) {
    logger.error('Say:Execute', err, client);
    return message.reply('❌ Mesaj gönderilemedi. Lütfen kanal izinlerini kontrol edin.');
  }
}

/* ---------------- Slash ---------------- */
const data = new SlashCommandBuilder()
  .setName('say')
  .setDescription('Botun yerine bir şey söylet (owner-only önerilir)')
  .addStringOption(o =>
    o.setName('metin')
      .setDescription('Mesaj içeriği (embed için "Başlık | Gövde")')
      .setRequired(true)
      .setMaxLength(2000)
  )
  .addChannelOption(o =>
    o.setName('kanal')
      .setDescription('Hedef kanal')
      .addChannelTypes(ChannelType.GuildText, ChannelType.GuildAnnouncement)
      .setRequired(false)
  )
  .addBooleanOption(o =>
    o.setName('embed')
      .setDescription('Embed olarak gönder?')
      .setRequired(false)
  )
  .addStringOption(o =>
    o.setName('template')
      .setDescription('Template adı (varsa)')
      .setRequired(false)
  )
  .addBooleanOption(o =>
    o.setName('tts')
      .setDescription('TTS aç?')
      .setRequired(false)
  )
  .addStringOption(o =>
    o.setName('color')
      .setDescription('Embed rengi (hex, rgb veya isim)')
      .setRequired(false)
  )
  .addStringOption(o =>
    o.setName('thumbnail')
      .setDescription('Thumbnail URL')
      .setRequired(false)
  )
  .addStringOption(o =>
    o.setName('image')
      .setDescription('Image URL')
      .setRequired(false)
  )
  .addStringOption(o =>
    o.setName('footer')
      .setDescription('Footer metni')
      .setRequired(false)
      .setMaxLength(2048)
  )
  .addStringOption(o =>
    o.setName('author')
      .setDescription('Author adı')
      .setRequired(false)
      .setMaxLength(256)
  )
  .setDefaultMemberPermissions(PermissionFlagsBits.Administrator);

async function executeInteraction(interaction) {
  // Rate limiting
  const rateLimitKey = `say:${interaction.guild?.id || 'dm'}:${interaction.user.id}`;
  const rateCheck = rateLimiter.check(rateLimitKey, 5, 60000);
  if (!rateCheck.allowed) {
    const remaining = Math.ceil((rateCheck.resetAt - Date.now()) / 1000);
    return interaction.reply({ 
      content: `⏱️ Çok hızlı! Lütfen ${remaining} saniye bekleyin.`, 
      ephemeral: true 
    });
  }

  // Yetki
  const ownerOnly = !!process.env.BOT_OWNER_ID;
  if (ownerOnly && !isOwner(interaction.user.id)) {
    return interaction.reply({ 
      content: '❌ Bu komutu sadece bot sahibi kullanabilir.', 
      ephemeral: true 
    });
  }
  if (!ownerOnly && !interaction.memberPermissions.has(PermissionFlagsBits.Administrator)) {
    return interaction.reply({ 
      content: '❌ Bu komut için **Yönetici** izni gerekiyor.', 
      ephemeral: true 
    });
  }

  const text = interaction.options.getString('metin', true);
  const embed = !!interaction.options.getBoolean('embed');
  const template = interaction.options.getString('template');
  const tts = !!interaction.options.getBoolean('tts');
  const color = interaction.options.getString('color');
  const thumbnail = interaction.options.getString('thumbnail');
  const image = interaction.options.getString('image');
  const footer = interaction.options.getString('footer');
  const author = interaction.options.getString('author');
  const channel = interaction.options.getChannel('kanal') || interaction.channel;

  const flags = {
    embed,
    template,
    color: color ? parseColor(color) : null,
    thumbnail,
    image,
    footer,
    author,
    fields: [],
    buttons: [],
  };

  const safeText = sanitizeMentions(text);

  await interaction.deferReply({ ephemeral: true }).catch(() => {});

  try {
    if (embed || template) {
      const emb = buildEmbedFromLine(safeText, interaction.user.tag, flags, interaction.guild?.id);
      await channel.send({ 
        embeds: [emb], 
        allowedMentions: allowedMentionsSafe 
      });
    } else {
      await channel.send({ 
        content: safeText, 
        tts: !!tts, 
        allowedMentions: allowedMentionsSafe 
      });
    }
    
    await interaction.editReply('✅ Mesaj gönderildi!');
    logger.info(`[SAY] ${interaction.user.tag} (${interaction.user.id}) - Slash mesaj gönderildi: ${channel.id}`, interaction.client);
  } catch (err) {
    logger.error('Say:SlashExecute', err, interaction.client);
    await interaction.editReply('❌ Mesaj gönderilemedi. Lütfen kanal izinlerini kontrol edin.');
  }
}

module.exports = {
  name: 'say',
  description: 'Botun yerine mesaj gönder (owner-only/ADMIN, güvenli mention)',
  category: 'fun',
  aliases: ['echo', 'announce', 'duyuru', 'söyle'],
  async execute(client, message, args) { 
    return executeMessage(client, message, args); 
  },
  data,
  async slashExecute(interaction) { 
    return executeInteraction(interaction); 
  }
};
