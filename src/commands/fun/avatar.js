// src/commands/fun/avatar.js
const {
  EmbedBuilder,
  SlashCommandBuilder,
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  StringSelectMenuBuilder,
  ComponentType
} = require('discord.js');

const COOLDOWN_MS = 2000;
const INTERACT_MS = 60_000;
const ACCENT = 0x3b82f6;

const cooldown = new Map();

function clamp(s = '', max = 256) {
  s = String(s || '');
  return s.length > max ? s.slice(0, max) + '…' : s;
}

/* ---------------------- hedef çöz ---------------------- */
async function resolveTarget(message, args) {
  const mention = message.mentions.users.first();
  if (mention) {
    const member = await message.guild.members.fetch(mention.id).catch(() => null);
    return { user: mention, member };
  }

  const first = (args[0] || '').trim();
  if (!first) {
    const meMember = await message.guild.members.fetch(message.author.id).catch(() => null);
    return { user: message.author, member: meMember };
  }

  if (/^\d{15,20}$/.test(first)) {
    const member = await message.guild.members.fetch(first).catch(() => null);
    if (member) return { user: member.user, member };
    const user = await message.client.users.fetch(first).catch(() => null);
    if (user) return { user, member: null };
  }

  const q = first.toLowerCase();
  let member =
    message.guild.members.cache.find(m =>
      m.user.username?.toLowerCase() === q || m.displayName?.toLowerCase() === q
    ) ||
    message.guild.members.cache.find(m =>
      m.user.username?.toLowerCase().includes(q) || m.displayName?.toLowerCase().includes(q)
    );

  if (!member) {
    try {
      const fetched = await message.guild.members.search({ query: first, limit: 1 });
      member = fetched?.first() || null;
    } catch {}
  }

  if (member) return { user: member.user, member };
  return { user: null, member: null };
}

/* ---------------------- URL yardımcıları ---------------------- */
// Avatar için: animasyon varsa embed’te GIF göster, butonlarda PNG/JPG/WEBP (+GIF)
function avatarURLs(target, { size = 1024 } = {}) {
  const animated = !!target.avatar && String(target.avatar).startsWith('a_');
  const urlGif   = animated ? target.displayAvatarURL({ size, extension: 'gif',  forceStatic: false }) : null;
  const urlPng   = target.displayAvatarURL({ size, extension: 'png', forceStatic: true  });
  const urlWebp  = target.displayAvatarURL({ size, extension: 'webp', forceStatic: true });
  const urlJpg   = target.displayAvatarURL({ size, extension: 'jpg',  forceStatic: true });

  // embed’te öncelik: gif > webp > png
  const embedUrl = urlGif || urlWebp || urlPng;

  // format butonları için taban PNG linkini kullanıp ext değiştiririz
  const urlBase = urlPng;
  return { embedUrl, urlBase, canGif: !!urlGif, formats: { png: urlPng, webp: urlWebp, jpg: urlJpg, gif: urlGif } };
}

// Guild avatar için aynı mantık
function guildAvatarURLs(member, { size = 1024 } = {}) {
  if (!member || typeof member.displayAvatarURL !== 'function') return null;
  const animated = !!member.avatar && String(member.avatar).startsWith('a_');
  const urlGif   = animated ? member.displayAvatarURL({ size, extension: 'gif',  forceStatic: false }) : null;
  const urlPng   = member.displayAvatarURL({ size, extension: 'png', forceStatic: true  });
  const urlWebp  = member.displayAvatarURL({ size, extension: 'webp', forceStatic: true });
  const urlJpg   = member.displayAvatarURL({ size, extension: 'jpg',  forceStatic: true });
  const embedUrl = urlGif || urlWebp || urlPng;
  const urlBase  = urlPng;
  return { embedUrl, urlBase, canGif: !!urlGif, formats: { png: urlPng, webp: urlWebp, jpg: urlJpg, gif: urlGif } };
}

// Banner: bazı hesaplarda animasyonlu olabilir; önce GIF dene, yoksa PNG/WEBP
async function bannerURL(user, size = 1024) {
  try {
    const fresh = await user.fetch(true);
    // (Discord, anim banner hash'ini 'a_' ile işaretler; garanti değil → önce gif dene)
    const urlGif  = fresh.bannerURL?.({ size, extension: 'gif'  }) || null;
    const urlWebp = fresh.bannerURL?.({ size, extension: 'webp' }) || null;
    const urlPng  = fresh.bannerURL?.({ size, extension: 'png'  }) || null;
    return urlGif || urlWebp || urlPng || null;
  } catch { return null; }
}

// Avatar dekoru: format opsiyonları sınırlı; GIF varsa deneriz, yoksa PNG/WEBP
function decorationURLSafe(holder, size = 1024) {
  try {
    if (!holder || typeof holder.avatarDecorationURL !== 'function') return null;
    const gif  = holder.avatarDecorationURL({ size, extension: 'gif'  });
    const webp = holder.avatarDecorationURL({ size, extension: 'webp' });
    const png  = holder.avatarDecorationURL({ size, extension: 'png'  });
    return gif || webp || png || null;
  } catch { return null; }
}

/* ---------------------- UI ---------------------- */
function buildFormatRow(urlBase, canGif = false) {
  // urlBase .png; ext’i değiştirerek diğer format linkleri oluştur
  const make = (ext) => urlBase.replace(/\.(png|jpg|jpeg|webp|gif)(\?|$)/i, `.${ext}$2`);
  const row = new ActionRowBuilder().addComponents(
    new ButtonBuilder().setStyle(ButtonStyle.Link).setLabel('PNG').setURL(make('png')),
    new ButtonBuilder().setStyle(ButtonStyle.Link).setLabel('JPG').setURL(make('jpg')),
    new ButtonBuilder().setStyle(ButtonStyle.Link).setLabel('WEBP').setURL(make('webp'))
  );
  if (canGif) row.addComponents(new ButtonBuilder().setStyle(ButtonStyle.Link).setLabel('GIF').setURL(make('gif')));
  return row;
}

function buildMenu() {
  const menu = new StringSelectMenuBuilder()
    .setCustomId('avsel')
    .setPlaceholder('Ne görmek istiyorsun?')
    .addOptions(
      { label: 'Avatar (Global)', value: 'global_avatar', emoji: '' },
      { label: 'Avatar (Sunucu)', value: 'guild_avatar',  emoji: '' },
      { label: 'Banner',          value: 'banner',        emoji: '' },
      { label: 'Avatar Dekoru (Global)', value: 'global_deco', emoji: '' },
      { label: 'Avatar Dekoru (Sunucu)', value: 'guild_deco',  emoji: '' }
    );
  return new ActionRowBuilder().addComponents(menu);
}

function embedOf({ title, imageUrl, footer }) {
  return new EmbedBuilder()
    .setColor(ACCENT)
    .setDescription(`**${clamp(title, 100)}**`)
    .setImage(imageUrl)
    .setFooter({ text: footer })
    .setTimestamp();
}

function menuIntroEmbed(username, authorTag) {
  return new EmbedBuilder()
    .setColor(ACCENT)
    .setDescription(`**${clamp(username, 100)}** için ne görmek istiyorsun?\n\n• Global Avatar\n• Sunucu Avatari\n• Banner\n• Avatar Dekoru (Global / Sunucu)`)
    .setFooter({ text: authorTag })
    .setTimestamp();
}

/* ---------------------- Akış ---------------------- */
async function runAvatar({ author, targetUser, targetMember, replyFn, editFn }) {
  // İlk mesaj: sadece MENÜ
  const msg = await replyFn({ embeds: [menuIntroEmbed(targetUser.username, author.tag)], components: [buildMenu()] });

  const collector = msg.createMessageComponentCollector({
    componentType: ComponentType.StringSelect,
    time: INTERACT_MS,
    idle: 20_000
  });

  collector.on('collect', async (i) => {
    if (i.user.id !== author.id) {
      return i.reply({ content: 'Bu menü sana ait değil.', ephemeral: true });
    }

    const choice = i.values[0];

    // Her seçimde canlı tazele
    const globalA = avatarURLs(targetUser);
    const guildA  = targetMember ? guildAvatarURLs(targetMember) : null;
    const bann    = await bannerURL(targetUser);
    const decoU   = decorationURLSafe(targetUser);
    const decoM   = decorationURLSafe(targetMember);

    let outEmbeds = [];
    let outRows = [buildMenu()];

    if (choice === 'global_avatar') {
      const e = embedOf({ title: `${targetUser.username} — Global Avatar`, imageUrl: globalA.embedUrl, footer: author.tag });
      outEmbeds = [e];
      outRows.push(buildFormatRow(globalA.urlBase, globalA.canGif));
      return i.update({ embeds: outEmbeds, components: outRows });
    }

    if (choice === 'guild_avatar') {
      if (guildA && guildA.embedUrl && guildA.embedUrl !== globalA.embedUrl) {
        const e = embedOf({ title: `${targetUser.username} — Sunucu Avatari`, imageUrl: guildA.embedUrl, footer: author.tag });
        outEmbeds = [e];
        outRows.push(buildFormatRow(guildA.urlBase, guildA.canGif));
      } else {
        outEmbeds = [new EmbedBuilder().setColor(ACCENT).setDescription('**Sunucuya özel avatar bulunamadı.**').setFooter({ text: author.tag }).setTimestamp()];
      }
      return i.update({ embeds: outEmbeds, components: outRows });
    }

    if (choice === 'banner') {
      if (bann) {
        const e = embedOf({ title: `${targetUser.username} — Banner`, imageUrl: bann, footer: author.tag });
        outEmbeds = [e];
      } else {
        outEmbeds = [new EmbedBuilder().setColor(ACCENT).setDescription('**Bu kullanıcıda banner yok (animasyonlu olabilir ve Nitro gerektirebilir).**').setFooter({ text: author.tag }).setTimestamp()];
      }
      return i.update({ embeds: outEmbeds, components: outRows });
    }

    if (choice === 'global_deco') {
      if (decoU) outEmbeds = [embedOf({ title: `${targetUser.username} — Avatar Dekoru (Global)`, imageUrl: decoU, footer: author.tag })];
      else outEmbeds = [new EmbedBuilder().setColor(ACCENT).setDescription('**Global avatar dekoru yok.**').setFooter({ text: author.tag }).setTimestamp()];
      return i.update({ embeds: outEmbeds, components: outRows });
    }

    if (choice === 'guild_deco') {
      if (decoM) outEmbeds = [embedOf({ title: `${targetUser.username} — Avatar Dekoru (Sunucu)`, imageUrl: decoM, footer: author.tag })];
      else outEmbeds = [new EmbedBuilder().setColor(ACCENT).setDescription('**Sunucuya özel avatar dekoru yok.**').setFooter({ text: author.tag }).setTimestamp()];
      return i.update({ embeds: outEmbeds, components: outRows });
    }

    return i.update({ embeds: [menuIntroEmbed(targetUser.username, author.tag)], components: [buildMenu()] });
  });

  collector.on('end', async () => {
    try {
      const rows = msg.components.map(r => ActionRowBuilder.from(r));
      rows.forEach(row => row.components.forEach(c => c.setDisabled(true)));
      await editFn(msg, { components: rows });
    } catch {}
  });
}

/* ---------------------- Prefix ---------------------- */
async function executeMessage(client, message, args) {
  const last = cooldown.get(message.author.id) || 0;
  const now = Date.now();
  if (now - last < COOLDOWN_MS) {
    const left = Math.ceil((COOLDOWN_MS - (now - last)) / 1000);
    return message.reply(`Yavaş 🙂 ${left} sn sonra tekrar dene.`);
  }
  cooldown.set(message.author.id, now);

  const { user, member } = await resolveTarget(message, args);
  if (!user) return message.reply('Kullanıcı bulunamadı. Örnek: `.avatar @kullanıcı`, `.avatar 1234567890`, `.avatar mehmet`');

  return runAvatar({
    author: message.author,
    targetUser: user,
    targetMember: member,
    replyFn: (payload) => message.reply(payload),
    editFn: async (msg, payload) => msg.edit(payload)
  });
}

/* ---------------------- Slash ---------------------- */
const data = new SlashCommandBuilder()
  .setName('avatar')
  .setDescription('Kullanıcının avatarı/banner/dekoru — menüden seç')
  .addUserOption(opt => opt.setName('kullanici').setDescription('Hedef kullanıcı').setRequired(false));

async function executeInteraction(interaction) {
  const target = interaction.options.getUser('kullanici') || interaction.user;
  const member = interaction.guild
    ? await interaction.guild.members.fetch(target.id).catch(() => null)
    : null;

  return runAvatar({
    author: interaction.user,
    targetUser: target,
    targetMember: member,
    replyFn: (payload) => interaction.reply(payload),
    editFn: async (msg, payload) => msg.edit(payload)
  });
}

module.exports = {
  name: 'avatar',
  description: 'Kullanıcının avatarı/banner/dekorunu menüyle gösterir (anim ise gif).',
  aliases: ['pp','profil','av'],
  cooldown: 2,
  async execute(client, message, args) { return executeMessage(client, message, args); },
  data,
  async slashExecute(interaction) { return executeInteraction(interaction); }
};
