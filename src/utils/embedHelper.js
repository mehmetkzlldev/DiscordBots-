// src/utils/embed.js
const { EmbedBuilder, userMention } = require('discord.js');

/* ======================= Renk Paleti - Profesyonel & Mat ======================= */
const COLORS = {
  default: 0x2C2F33,      // Koyu gri (Discord dark theme uyumlu)
  info:    0x5865F2,      // Yumuşak mavi (Discord blurple)
  success: 0x57F287,      // Yumuşak yeşil (Discord green)
  warn:    0xFEE75C,      // Yumuşak sarı (Discord yellow)
  error:   0xED4245,      // Yumuşak kırmızı (Discord red)
  accent:  0xEB459E,      // Yumuşak pembe (Discord fuchsia)
  neutral: 0x4F545C,       // Nötr gri
  muted:   0x747F8D,       // Soluk gri
};

/* ======================= Yardımcılar ======================= */

/** @everyone / @here / role mention sızdırmasını önler */
function sanitize(text = '') {
  return String(text)
    .replace(/@everyone/g, '@\u200beveryone')
    .replace(/@here/g, '@\u200bhere');
}

/** Discord limitlerini aşmamak için güvenli kırpma */
function truncate(str = '', max = 2048) {
  const s = String(str);
  if (s.length <= max) return s;
  return s.slice(0, max - 1) + '…';
}

/** 1024 karakter sınırına göre field value kırpma */
function fieldValue(value, max = 1024) {
  return truncate(String(value ?? ''), max);
}

/** Dizi/uzun metni parçalara böler */
function chunkArray(arr, size) {
  const out = [];
  for (let i = 0; i < arr.length; i += size) out.push(arr.slice(i, i + size));
  return out;
}

/** Kod bloğu formatlayıcı */
function codeBlock(content, lang = '') {
  // backtick kaçış
  const safe = String(content ?? '').replace(/```/g, '``\u200b`');
  return '```' + (lang || '') + '\n' + safe + '\n```';
}

/** Basit key-value listeyi satırlı stringe çevirir */
function kvList(obj = {}, { boldKeys = true } = {}) {
  const lines = [];
  for (const [k, v] of Object.entries(obj)) {
    const key = boldKeys ? `**${k}**` : String(k);
    lines.push(`${key}: ${v ?? '—'}`);
  }
  return lines.join('\n');
}

/** Field’leri 25 adeti geçmeyecek şekilde güvenli ekler */
function addFieldsSafe(embed, fields = []) {
  const MAX_FIELDS = 25;
  const left = Math.max(0, MAX_FIELDS - (embed.data.fields?.length || 0));
  fields.slice(0, left).forEach(f => {
    embed.addFields({
      name: truncate(f.name ?? '—', 256),
      value: fieldValue(f.value ?? '—', 1024),
      inline: !!f.inline,
    });
  });
  return embed;
}

/* ======================= Temel Şablon ======================= */

function baseEmbed({
  title,
  description,
  color = COLORS.default,
  author,           // { name, iconURL, url }
  footer,           // { text, iconURL }
  thumbnail,        // URL
  image,            // URL
  url,              // title link
  timestamp = true, // boolean | Date
} = {}) {
  const e = new EmbedBuilder()
    .setColor(color);

  if (title) e.setTitle(truncate(sanitize(title), 256));
  if (url) e.setURL(url);
  if (description) e.setDescription(truncate(sanitize(description), 4096)); // Discord yeni limit
  if (author && (author.name || author.iconURL || author.url)) {
    e.setAuthor({
      name: truncate(sanitize(author.name || ''), 256),
      iconURL: author.iconURL || null,
      url: author.url || null,
    });
  }
  if (footer && (footer.text || footer.iconURL)) {
    e.setFooter({
      text: truncate(sanitize(footer.text || ''), 2048),
      iconURL: footer.iconURL || null,
    });
  }
  if (thumbnail) e.setThumbnail(thumbnail);
  if (image) e.setImage(image);
  if (timestamp) e.setTimestamp(timestamp instanceof Date ? timestamp : new Date());
  return e;
}

/* ======================= Hazır Şablonlar ======================= */

function simpleEmbed({ title, description, color = COLORS.default } = {}) {
  return baseEmbed({ title, description, color });
}

function infoEmbed({ title = 'Bilgi', description, ...rest } = {}) {
  return baseEmbed({ 
    title, 
    description, 
    color: COLORS.info, 
    ...rest 
  });
}
function successEmbed({ title = 'Başarılı', description, ...rest } = {}) {
  return baseEmbed({ 
    title, 
    description, 
    color: COLORS.success, 
    ...rest 
  });
}
function warnEmbed({ title = 'Uyarı', description, ...rest } = {}) {
  return baseEmbed({ 
    title, 
    description, 
    color: COLORS.warn, 
    ...rest 
  });
}
function errorEmbed({ title = 'Hata', description, ...rest } = {}) {
  return baseEmbed({ 
    title, 
    description, 
    color: COLORS.error, 
    ...rest 
  });
}

function actionEmbed({
  actorTag, actorId,
  action = 'İşlem',
  targetText = '',
  details = '',
  footerTag,
  showEmoji = false,
  ...rest
} = {}) {
  const lines = [];
  if (actorTag || actorId) {
    lines.push(`**Yetkili:** ${actorTag ?? '—'}${actorId ? ` \`${actorId}\`` : ''}`);
  }
  if (targetText) {
    lines.push(`**Hedef:** ${targetText}`);
  }
  if (details) {
    lines.push(details);
  }

  const title = showEmoji ? `${action}` : action;

  return baseEmbed({
    title,
    description: lines.join('\n'),
    color: COLORS.accent,
    footer: footerTag ? { text: footerTag } : undefined,
    ...rest,
  });
}

/* ======================= Sayfalama / Bölme ======================= */

/**
 * Uzun bir metni birden çok embede böler.
 * @returns {EmbedBuilder[]} embeds
 */
function paginateEmbeds({
  title = 'Sayfa',
  content = '',
  color = COLORS.default,
  chunkSize = 3900, // description güvenli parça boyutu
  maxPages = 10,
  footerPrefix = 'Sayfa',
} = {}) {
  const text = sanitize(String(content || ''));
  const pages = [];
  for (let i = 0; i < text.length; i += chunkSize) {
    pages.push(text.slice(i, i + chunkSize));
  }
  const limited = pages.slice(0, maxPages);
  return limited.map((part, idx) => {
    const e = baseEmbed({
      title: limited.length > 1 ? `${title} (${idx + 1}/${limited.length})` : title,
      description: part,
      color,
      timestamp: false,
    });
    if (limited.length > 1) {
      e.setFooter({ text: `${footerPrefix} ${idx + 1}/${limited.length}` });
    }
    return e;
  });
}

/**
 * Çok sayıda alanı (fields) 25’erli embedlere böler.
 * @returns {EmbedBuilder[]} embeds
 */
function paginateFields({
  title = 'Detaylar',
  fields = [],
  color = COLORS.default,
  perPage = 25,
} = {}) {
  const chunks = chunkArray(fields, Math.max(1, Math.min(25, perPage)));
  return chunks.map((fs, i) => {
    const e = baseEmbed({ title: chunks.length > 1 ? `${title} (${i + 1}/${chunks.length})` : title, color });
    addFieldsSafe(e, fs);
    return e;
  });
}

/* ======================= Convenience ======================= */

/** Kullanıcı odaklı üst bilgi için küçük yardımcı */
function authorFromUser(user, { withId = true } = {}) {
  if (!user) return undefined;
  return {
    name: withId ? `${user.tag} (${user.id})` : user.tag,
    iconURL: user.displayAvatarURL?.({ size: 128 }),
    url: undefined,
  };
}

/** Basit durum kartı (key-value) */
function cardEmbed({
  title = 'Kart',
  data = {},
  color = COLORS.default,
  footer,
} = {}) {
  const description = kvList(data);
  return baseEmbed({ title, description, color, footer });
}

/** Kullanışlı field oluşturucu: inline triple kolon */
function field(name, value, inline = true) {
  return { name: String(name ?? '—'), value: fieldValue(value ?? '—'), inline };
}

/** @user mention + tag birleşik string */
function mentionWithTag(user) {
  if (!user) return '—';
  return `${userMention(user.id)} • ${user.tag}`;
}

/* ======================= Exports ======================= */

module.exports = {
  COLORS,
  sanitize,
  truncate,
  codeBlock,
  kvList,
  addFieldsSafe,
  baseEmbed,
  simpleEmbed,
  infoEmbed,
  successEmbed,
  warnEmbed,
  errorEmbed,
  actionEmbed,
  paginateEmbeds,
  paginateFields,
  authorFromUser,
  cardEmbed,
  field,
  mentionWithTag,
};
