// src/utils/modHelpers.js
/**
 * @fileoverview Moderation helpers - Moderasyon yardımcı fonksiyonları
 * @module utils/modHelpers
 */

const {
  PermissionFlagsBits,
  GuildMember,
  Collection,
} = require('discord.js');

/* ====================== Mention güvenliği ====================== */
function sanitizeMentions(text = '') {
  return String(text)
    .replace(/@everyone/g, '@\u200beveryone')
    .replace(/@here/g, '@\u200bhere');
}

/* ====================== Yetki yardımcıları ====================== */
function isAdministrator(member) {
  return !!member?.permissions?.has(PermissionFlagsBits.Administrator);
}

function isModerator(member, { requireAny = true } = {}) {
  const checks = [
    member?.permissions?.has(PermissionFlagsBits.KickMembers),
    member?.permissions?.has(PermissionFlagsBits.BanMembers),
    member?.permissions?.has(PermissionFlagsBits.ModerateMembers),
    member?.permissions?.has(PermissionFlagsBits.ManageMessages),
  ];
  return requireAny ? checks.some(Boolean) : checks.every(Boolean);
}

/**
 * hasModPerm(member, opts)
 * - allowAdminBypass: true ise admin otomatik geçer (default true)
 * - includeManageGuild: true ise ManageGuild de kabul edilir
 */
function hasModPerm(member, { allowAdminBypass = true, includeManageGuild = false } = {}) {
  if (!member) return false;
  if (allowAdminBypass && isAdministrator(member)) return true;
  if (isModerator(member)) return true;
  if (includeManageGuild && member.permissions.has(PermissionFlagsBits.ManageGuild)) return true;
  return false;
}

/** Gerekli izinler yoksa false döner (Kick/Ban/Timeout vs. gibi özel durumlarda kullan) */
function ensureGuildPermissions(member, perms = []) {
  if (!member) return false;
  return perms.every(p => member.permissions.has(p));
}

/**
 * Hiyerarşi/owner kontrolü:
 * - Aynı guild?
 * - Hedef guild owner ise: false
 * - Executor owner ise: true
 * - Rol pozisyonu: executor > target olmalı
 * - respectAdmin=false ise admin bile olsa kurala takılır (guard senaryosunda)
 */
function canActOn(executor, target, { respectAdmin = true } = {}) {
  if (!executor || !target) return false;
  const g1 = executor.guild?.id;
  const g2 = target.guild?.id;
  if (!g1 || g1 !== g2) return false;

  // Owner kontrolleri
  const guild = executor.guild;
  if (target.id === guild.ownerId) return false; // kimse owner’a işlem yapamaz
  if (executor.id === guild.ownerId) return true; // owner herkese yapabilir

  // Admin bypass
  if (respectAdmin && isAdministrator(target)) return false;

  // Rol hiyerarşisi
  const exTop = executor.roles?.highest?.position ?? 0;
  const tgTop = target.roles?.highest?.position ?? 0;
  return exTop > tgTop;
}

/* ====================== Süre parse/humanize ====================== */
/**
 * parseDuration(input)
 * Desteklenen örnekler:
 *  - "30s", "45sn"
 *  - "10m", "10 dk"
 *  - "2h", "2 saat"
 *  - "3d", "3 gün"
 *  - "1w", "1 hafta"
 *  - Bileşik: "1h30m", "2 saat 15 dk", "3g 4s"
 *  - "perma", "kalıcı", "perm" -> Infinity
 * Dönüş: ms (number) | Infinity | null (geçersiz)
 */
const DUR_PARTS =
  /(\d+)\s*(sn|s|dk|m|saat|h|gün|d|hafta|w)/gi;

function parseDuration(input = '') {
  const str = String(input).trim().toLowerCase();

  if (!str) return null;
  if (['perma', 'kalıcı', 'kalici', 'perm', 'sonsuz', 'infinity', '∞'].includes(str)) {
    return Infinity;
  }

  // Tek sayı ise dakika varsayımı (örn. "15" => 15dk)
  if (/^\d+$/.test(str)) return Number(str) * 60_000;

  let total = 0;
  let matched = false;

  str.replace(DUR_PARTS, (_m, num, unit) => {
    matched = true;
    const n = parseInt(num, 10);
    switch (unit) {
      case 'sn':
      case 's': total += n * 1000; break;
      case 'dk':
      case 'm': total += n * 60_000; break;
      case 'saat':
      case 'h': total += n * 60 * 60_000; break;
      case 'gün':
      case 'd': total += n * 24 * 60 * 60_000; break;
      case 'hafta':
      case 'w': total += n * 7 * 24 * 60 * 60_000; break;
      default: break;
    }
    return '';
  });

  if (!matched) return null;
  // Mantıklı üst sınır (180 gün)
  const MAX = 180 * 24 * 60 * 60_000;
  if (Number.isFinite(total) && total > MAX) total = MAX;
  return total || null;
}

/** İnsan okunur */
function humanizeDuration(ms) {
  if (!Number.isFinite(ms)) return 'kalıcı';
  if (ms === Infinity) return 'kalıcı';
  ms = Math.max(0, ms | 0);
  const s = Math.floor(ms / 1000);
  const w = Math.floor(s / 604800);
  const d = Math.floor((s % 604800) / 86400);
  const h = Math.floor((s % 86400) / 3600);
  const m = Math.floor((s % 3600) / 60);
  const ss = s % 60;
  const parts = [];
  if (w) parts.push(`${w} hafta`);
  if (d) parts.push(`${d} gün`);
  if (h) parts.push(`${h} saat`);
  if (m) parts.push(`${m} dakika`);
  if (ss || parts.length === 0) parts.push(`${ss} saniye`);
  
  // En fazla 2 birim göster (daha okunabilir)
  return parts.slice(0, 2).join(' ') || '0 saniye';
}

/* ====================== Reason & util ====================== */
function sanitizeReason(reason, maxLen = 256) {
  if (!reason) return '—';
  const txt = sanitizeMentions(String(reason));
  return txt.length > maxLen ? (txt.slice(0, maxLen - 1) + '…') : txt;
}

function parseBoolean(v, { defaultValue = false } = {}) {
  if (typeof v === 'boolean') return v;
  const s = String(v ?? '').trim().toLowerCase();
  if (['1', 'true', 'evet', 'yes', 'on', 'aktif', 'open'].includes(s)) return true;
  if (['0', 'false', 'hayır', 'hayir', 'no', 'off', 'kapalı', 'closed'].includes(s)) return false;
  return defaultValue;
}

/* ====================== Hedef çözümleme ====================== */
/**
 * resolveMember(guild, input)
 * - <@123>, <@!123>, ID, Tag (KullanıcıAdı#0001) kısmi eşleşme (yavaş ama pratik)
 */
async function resolveMember(guild, input) {
  if (!guild || !input) return null;
  const raw = String(input).trim();

  // Mention
  const mention = raw.match(/^<@!?(\d{17,20})>$/);
  if (mention) {
    try {
      return await guild.members.fetch(mention[1]);
    } catch {
      return null;
    }
  }

  // ID
  if (/^\d{17,20}$/.test(raw)) {
    try {
      return await guild.members.fetch(raw);
    } catch {
      return null;
    }
  }

  // Tag veya kısmi isim (cache üzerinden; büyük sunucularda sınırlı)
  const lc = raw.toLowerCase();
  
  // Tam eşleşme (tag veya username)
  const cached = guild.members.cache.find(m => {
    const tag = m.user.tag.toLowerCase();
    const username = m.user.username.toLowerCase();
    const displayName = m.displayName?.toLowerCase();
    return tag === lc || username === lc || displayName === lc;
  });
  if (cached) return cached;

  // Kısmi arama (cache) - önce username, sonra tag
  const partial = guild.members.cache.find(m => {
    const tag = m.user.tag.toLowerCase();
    const username = m.user.username.toLowerCase();
    const displayName = m.displayName?.toLowerCase();
    return username.includes(lc) || tag.includes(lc) || displayName?.includes(lc);
  });
  if (partial) return partial;

  // Son çare: Discord API'den arama (sadece küçük sunucularda)
  if (guild.memberCount < 1000) {
    try {
      const members = await guild.members.search({ query: raw, limit: 1 });
      return members.first() || null;
    } catch {
      return null;
    }
  }

  return null;
}

/* ====================== DM & reply yardımcıları ====================== */
async function safeDm(userOrMember, contentOrPayload) {
  try {
    const user = userOrMember?.user || userOrMember;
    if (!user) return false;
    await user.send(contentOrPayload).catch(() => {});
    return true;
  } catch {
    return false;
  }
}

async function tryReply(msgOrInteraction, payload) {
  try {
    if (!msgOrInteraction) return;
    if ('deferReply' in msgOrInteraction || 'reply' in msgOrInteraction) {
      // Interaction
      if (msgOrInteraction.replied || msgOrInteraction.deferred) {
        return await msgOrInteraction.editReply(payload).catch(() => null);
      }
      return await msgOrInteraction.reply(payload).catch(() => null);
    }
    // Message
    return await msgOrInteraction.reply(payload).catch(() => null);
  } catch {
    return null;
  }
}

async function tryEdit(msgOrInteraction, payload) {
  try {
    if (!msgOrInteraction) return;
    if ('editReply' in msgOrInteraction) {
      return await msgOrInteraction.editReply(payload).catch(() => null);
    }
    if ('edit' in msgOrInteraction) {
      return await msgOrInteraction.edit(payload).catch(() => null);
    }
    return null;
  } catch {
    return null;
  }
}

/* ====================== Cooldown / Throttle ====================== */
function createCooldown(ms = 3000) {
  const map = new Map(); // key -> timestamp
  return {
    hit(key) {
      const now = Date.now();
      const last = map.get(key) || 0;
      if (now - last < ms) {
        return ms - (now - last); // kalan süre
      }
      map.set(key, now);
      return 0;
    },
    clear(key) { map.delete(key); },
    reset() { map.clear(); }
  };
}

/* ====================== Exports ====================== */
module.exports = {
  // mentions & text
  sanitizeMentions,
  sanitizeReason,

  // perms
  isAdministrator,
  isModerator,
  hasModPerm,
  ensureGuildPermissions,
  canActOn,

  // duration
  parseDuration,
  humanizeDuration,

  // resolving & dm
  resolveMember,
  safeDm,

  // reply helpers
  tryReply,
  tryEdit,

  // misc
  parseBoolean,
  createCooldown,
};
