// src/commands/fun/roll.js
const {
  EmbedBuilder,
  SlashCommandBuilder,
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  ComponentType
} = require('discord.js');
const crypto = require('crypto');

const ACCENT = 0x22c55e; // yeşil
const COOLDOWN_MS = 2000;
const INTERACT_MS = 45_000;
const ID_REROLL = 'roll_reroll';

const cooldown = new Map();

function clamp(n, a, b) { return Math.max(a, Math.min(b, n)); }

// Biçim:  [adv|dis]  NdS  [+|-M]
function parseSpec(raw = '') {
  const txt = raw.replace(/\s+/g, '').toLowerCase();
  const m = txt.match(/^(?:(adv|dis))?(\d*)d(\d+)([+-]\d+)?$/i);
  if (!m) return null;

  const adv = m[1] === 'adv' ? 'adv' : (m[1] === 'dis' ? 'dis' : null);
  let count = m[2] ? parseInt(m[2], 10) : 1;
  const sides = parseInt(m[3], 10);
  const mod = m[4] ? parseInt(m[4], 10) : 0;

  // sınırlar
  count = clamp(count, 1, 20);
  const S = clamp(sides, 2, 1000);
  const M = clamp(mod, -1000, 1000);

  // adv/dis durumda gerçek atış 2dS (+mod)
  const effectiveCount = adv ? 2 : count;

  return { adv, count, sides: S, mod: M, effectiveCount };
}

function rInt(minIncl, maxExcl) {
  return crypto.randomInt(minIncl, maxExcl);
}
function rollOnce(sides) {
  return rInt(1, sides + 1);
}

function doRoll({ adv, effectiveCount, sides, mod, count }) {
  const rolls = Array.from({ length: effectiveCount }, () => rollOnce(sides));

  if (!adv) {
    const total = rolls.slice(0, count).reduce((a, b) => a + b, 0) + mod;
    return { rolls, picked: rolls.slice(0, count), total, adv: null, mod };
  }

  // avantaj/dezavantaj: 2 dS at, en büyüğü/ küçüğü seç
  const picked = adv === 'adv' ? Math.max(rolls[0], rolls[1]) : Math.min(rolls[0], rolls[1]);
  const total = picked + mod;
  return { rolls, picked: [picked], total, adv, mod };
}

function fmtSpec({ adv, count, sides, mod }) {
  const base = `${adv ? adv + ' ' : ''}${count}d${sides}${mod ? (mod > 0 ? `+${mod}` : `${mod}`) : ''}`;
  return base;
}

// Roll istatistikleri (basit - memory'de)
const rollStats = new Map(); // userId -> { max: 0, min: Infinity, total: 0, count: 0 }

function buildEmbed({ authorTag, spec, result, authorId }) {
  const title = `🎲 ${fmtSpec(spec)}`;
  const lines = [];

  if (spec.adv) {
    lines.push(`Atışlar: **${result.rolls.join('**, **')}**`);
    lines.push(`Seçilen (${spec.adv === 'adv' ? 'avantaj' : 'dezavantaj'}): **${result.picked[0]}**`);
  } else {
    lines.push(`Atışlar: **${result.picked.join('**, **')}**`);
  }

  if (spec.mod) {
    lines.push(`Modifikator: **${spec.mod > 0 ? '+' : ''}${spec.mod}**`);
  }
  lines.push(`Toplam: **${result.total}**`);
  
  // İstatistik güncelle
  if (authorId) {
    const stats = rollStats.get(authorId) || { max: 0, min: Infinity, total: 0, count: 0 };
    stats.max = Math.max(stats.max, result.total);
    stats.min = Math.min(stats.min, result.total);
    stats.total += result.total;
    stats.count++;
    rollStats.set(authorId, stats);
    
    if (stats.count > 1) {
      const avg = (stats.total / stats.count).toFixed(1);
      lines.push('');
      lines.push(`📊 İstatistikler:`);
      lines.push(`• En Yüksek: **${stats.max}** | En Düşük: **${stats.min}**`);
      lines.push(`• Ortalama: **${avg}** | Toplam Atış: **${stats.count}**`);
    }
  }

  return new EmbedBuilder()
    .setColor(ACCENT)
    .setTitle(title)
    .setDescription(lines.join('\n'))
    .setFooter({ text: authorTag })
    .setTimestamp();
}

function buttons(specRaw) {
  return new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId(`${ID_REROLL}:${specRaw}`).setLabel('Tekrar Aynı 🔁').setStyle(ButtonStyle.Primary)
  );
}

async function runRollFlow({ replyFn, author, specRaw }) {
  const spec = parseSpec(specRaw) || parseSpec('1d6');
  const result = doRoll(spec);

  const msg = await replyFn({
    embeds: [buildEmbed({ authorTag: author.tag, spec, result, authorId: author.id })],
    components: [buttons(specRaw)]
  });

  const collector = msg.createMessageComponentCollector({
    componentType: ComponentType.Button,
    time: INTERACT_MS
  });

  collector.on('collect', async (i) => {
    if (i.user.id !== author.id) {
      return i.reply({ content: 'Bu buton sana ait değil. Kendi `.roll` komutunu dene 🙂', ephemeral: true });
    }
    const [id, raw] = i.customId.split(':');
    if (id !== ID_REROLL) return;

    await i.deferUpdate().catch(() => {});
    const ns = parseSpec(raw) || parseSpec('1d6');
    const nr = doRoll(ns);

    await msg.edit({
      embeds: [buildEmbed({ authorTag: author.tag, spec: ns, result: nr, authorId: author.id })],
      components: [buttons(raw)]
    });
  });

  collector.on('end', async () => {
    try {
      const rows = msg.components.map(r => ActionRowBuilder.from(r));
      rows.forEach(row => row.components.forEach(c => c.setDisabled(true)));
      await msg.edit({ components: rows });
    } catch {}
  });
}

/* -------- Prefix -------- */
async function executeMessage(client, message, args) {
  // cooldown
  const last = cooldown.get(message.author.id) || 0;
  const now = Date.now();
  if (now - last < COOLDOWN_MS) {
    const left = Math.ceil((COOLDOWN_MS - (now - last)) / 1000);
    return message.reply(`Yavaş 🙂 ${left} sn sonra tekrar dene.`);
  }
  cooldown.set(message.author.id, now);

  const specRaw = (args[0] || '1d6').trim();
  if (!parseSpec(specRaw)) {
    return message.reply('Geçersiz format. Örnekler: `.roll 2d6`, `.roll d20+5`, `.roll adv d20`');
  }

  return runRollFlow({
    author: message.author,
    specRaw,
    replyFn: (payload) => message.reply(payload)
  });
}

/* -------- Slash (opsiyonel) -------- */
const data = new SlashCommandBuilder()
  .setName('roll')
  .setDescription('Zar at (NdS [+/-M], opsiyonel avantaj/dezavantaj)')
  .addStringOption(o =>
    o.setName('ifade')
      .setDescription('Ör: 2d6, d20+5, adv d20, dis d20-1')
      .setRequired(false)
  );

async function executeInteraction(interaction) {
  const specRaw = (interaction.options.getString('ifade') || '1d6').trim();
  if (!parseSpec(specRaw)) {
    return interaction.reply({ content: 'Geçersiz format. Örnekler: `2d6`, `d20+5`, `adv d20`', ephemeral: true });
  }
  return runRollFlow({
    author: interaction.user,
    specRaw,
    replyFn: (payload) => interaction.reply(payload)
  });
}

module.exports = {
  name: 'roll',
  description: 'Zar at (NdS [+/-M], avantaj/dezavantaj, butonlu yeniden at)',
  aliases: ['zar','dice'],
  cooldown: 2,
  async execute(client, message, args) { return executeMessage(client, message, args); },
  data,
  async slashExecute(interaction) { return executeInteraction(interaction); }
};
