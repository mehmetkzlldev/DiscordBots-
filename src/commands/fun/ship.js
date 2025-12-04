// src/commands/fun/ship.js
const {
  AttachmentBuilder,
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  ComponentType,
  SlashCommandBuilder,
} = require('discord.js');
const { createCanvas, loadImage } = require('@napi-rs/canvas');

const COOLDOWN_MS = 3000;
const INTERACT_MS = 60_000;
const ID_REFRESH = 'ship_refresh';
const ID_DELETE  = 'ship_delete';

const cooldown = new Map();

/* ----------------- Skor / Günlük deterministik ----------------- */
function dayKeyUTC() {
  const d = new Date();
  return `${d.getUTCFullYear()}${String(d.getUTCMonth()+1).padStart(2,'0')}${String(d.getUTCDate()).padStart(2,'0')}`;
}
function hashStr(s) {
  let h = 2166136261 >>> 0;
  for (let i=0;i<s.length;i++){ h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); }
  return h >>> 0;
}
function prng(seed) {
  return () => ((seed = (seed + 0x6D2B79F5) | 0), (seed ^ (seed >>> 15)) / 0xFFFFFFFF + 0.5) % 1;
}
function stableScore(id1, id2) {
  const key = [id1, id2].sort().join('|') + '#' + dayKeyUTC();
  const rnd = prng(hashStr(key))();
  return Math.floor(rnd * 101); // 0..100
}
function verdict(score) {
  if (score >= 90) return 'Efsane Uyum 💖';
  if (score >= 75) return 'Çok İyi Uyum 💞';
  if (score >= 60) return 'Uyumlular 💘';
  if (score >= 40) return 'Orta Uyum ♡';
  if (score >= 20) return 'Düşük Uyum 🧊';
  return 'Uyumsuz… 🚫';
}
function niceName(u){ return u.globalName || u.displayName || u.username; }

/* ----------------- Görsel çizim ----------------- */
async function drawShipCard({ aUser, bUser, score }) {
  const W = 720, H = 380;
  const canvas = createCanvas(W, H);
  const ctx = canvas.getContext('2d');

  // bg gradient
  const g = ctx.createLinearGradient(0, 0, W, H);
  g.addColorStop(0, '#0ea5e9'); // sky-500
  g.addColorStop(1, '#7c3aed'); // violet-600
  ctx.fillStyle = g;
  roundRect(ctx, 16, 16, W-32, H-32, 20);
  ctx.fill();

  // inner panel
  ctx.globalAlpha = 0.25;
  ctx.fillStyle = '#111827';
  roundRect(ctx, 56, 54, W-112, H-140, 22);
  ctx.fill();
  ctx.globalAlpha = 1;

  // title (verdict)
  ctx.font = '700 26px "Segoe UI", system-ui, sans-serif';
  ctx.fillStyle = '#ffffff';
  ctx.textAlign = 'center';
  ctx.fillText(verdict(score), W/2, 86);

  // avatars
  const AVA_R = 58;
  const leftX = 140, rightX = W-140, centerY = 178;
  const strokeColor = '#f59e0b'; // amber
  const avatarA = await loadImage(aUser.displayAvatarURL({ size: 256, extension: 'png' }));
  const avatarB = await loadImage(bUser.displayAvatarURL({ size: 256, extension: 'png' }));

  drawAvatar(ctx, leftX, centerY, AVA_R, avatarA, strokeColor);
  drawAvatar(ctx, rightX, centerY, AVA_R, avatarB, strokeColor);

  // dashed line
  ctx.strokeStyle = '#fbbf24';
  ctx.lineWidth = 3;
  ctx.setLineDash([10, 9]);
  ctx.beginPath();
  ctx.moveTo(leftX + AVA_R + 10, centerY);
  ctx.lineTo(rightX - AVA_R - 10, centerY);
  ctx.stroke();
  ctx.setLineDash([]);

  // center emoji with glow
  ctx.save();
  ctx.shadowColor = '#f59e0b';
  ctx.shadowBlur = 28;
  ctx.font = '48px "Segoe UI Emoji","Apple Color Emoji","Noto Color Emoji",sans-serif';
  ctx.textAlign = 'center';
  ctx.fillText('💘', W/2, centerY + 18);
  ctx.restore();

  // percent pill
  const pct = `%${score}`;
  const pillW = 160, pillH = 56, pillX = (W - pillW)/2, pillY = 240;
  ctx.fillStyle = 'rgba(17,24,39,0.75)'; // slate-900/75
  roundRect(ctx, pillX, pillY, pillW, pillH, 18);
  ctx.fill();
  ctx.font = '800 30px "Segoe UI",system-ui,sans-serif';
  ctx.fillStyle = '#ffffff';
  ctx.fillText(pct, W/2, pillY + 38);

  // names (optional, small)
  ctx.font = '600 16px system-ui,sans-serif';
  ctx.fillStyle = '#e5e7eb';
  ctx.textAlign = 'center';
  ctx.fillText(niceName(aUser), leftX, centerY + AVA_R + 22);
  ctx.fillText(niceName(bUser), rightX, centerY + AVA_R + 22);

  return new AttachmentBuilder(await canvas.encode('png'), { name: 'ship.png' });
}

function roundRect(ctx, x, y, w, h, r) {
  const rr = Math.min(r, w/2, h/2);
  ctx.beginPath();
  ctx.moveTo(x + rr, y);
  ctx.arcTo(x + w, y, x + w, y + h, rr);
  ctx.arcTo(x + w, y + h, x, y + h, rr);
  ctx.arcTo(x, y + h, x, y, rr);
  ctx.arcTo(x, y, x + w, y, rr);
  ctx.closePath();
}
function drawAvatar(ctx, x, y, r, img, stroke = '#fff') {
  ctx.save();
  ctx.beginPath();
  ctx.arc(x, y, r, 0, Math.PI*2);
  ctx.closePath();
  ctx.clip();
  ctx.drawImage(img, x - r, y - r, r*2, r*2);
  ctx.restore();
  // ring
  ctx.strokeStyle = stroke;
  ctx.lineWidth = 6;
  ctx.beginPath();
  ctx.arc(x, y, r+2, 0, Math.PI*2);
  ctx.stroke();
}

/* ----------------- Flow ----------------- */
function buttons({ idA, idB, authorId }) {
  return new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId(`${ID_REFRESH}:${idA}:${idB}:${authorId}`).setLabel('Yenile 🔁').setStyle(ButtonStyle.Primary),
    new ButtonBuilder().setCustomId(`${ID_DELETE}:${authorId}`).setLabel('Mesajı Sil 🗑️').setStyle(ButtonStyle.Danger)
  );
}

// Ship istatistikleri (basit - memory'de)
const shipStats = new Map(); // "id1|id2" -> { max: 0, count: 0 }

async function sendShip({ replyFn, requester, a, b }) {
  const score = stableScore(a.id, b.id);
  const file = await drawShipCard({ aUser: a, bUser: b, score });
  
  // İstatistik güncelle
  const pairKey = [a.id, b.id].sort().join('|');
  const stats = shipStats.get(pairKey) || { max: 0, count: 0 };
  stats.max = Math.max(stats.max, score);
  stats.count++;
  shipStats.set(pairKey, stats);
  
  let content = `**${niceName(a)}** ❤️ **${niceName(b)}** — Günlük uyum: **%${score}**`;
  if (stats.count > 1) {
    content += `\n📊 En yüksek uyum: **%${stats.max}** (${stats.count} kez shiplendi)`;
  }

  const msg = await replyFn({
    content,
    files: [file],
    components: [buttons({ idA: a.id, idB: b.id, authorId: requester.id })]
  });

  const collector = msg.createMessageComponentCollector({
    componentType: ComponentType.Button,
    time: INTERACT_MS
  });

  collector.on('collect', async (i) => {
    if (i.customId.startsWith(ID_REFRESH)) {
      const [, A, B, auth] = i.customId.split(':');
      if (i.user.id !== auth) {
        return i.reply({ content: 'Bu buton sadece komutu kullanan kişiye ait 🙂', ephemeral: true });
      }
      await i.deferUpdate().catch(() => {});
      // aynı gün aynı skor — görseli tazele
      const file2 = await drawShipCard({
        aUser: i.client.users.cache.get(A) || a,
        bUser: i.client.users.cache.get(B) || b,
        score: stableScore(A, B)
      });
      await msg.edit({ files: [file2], components: [buttons({ idA: A, idB: B, authorId: auth })] });
      return;
    }

    if (i.customId.startsWith(ID_DELETE)) {
      const [, auth] = i.customId.split(':');
      if (i.user.id !== auth) {
        return i.reply({ content: 'Bu buton sadece komutu kullanan kişiye ait 🙂', ephemeral: true });
      }
      await i.deferUpdate().catch(()=>{});
      await msg.delete().catch(()=>{});
      collector.stop('deleted');
    }
  });

  collector.on('end', async () => {
    try {
      const rows = msg.components.map(r => ActionRowBuilder.from(r));
      rows.forEach(row => row.components.forEach(c => c.setDisabled(true)));
      await msg.edit({ components: rows });
    } catch {}
  });
}

/* ----------------- Prefix ----------------- */
async function executeMessage(client, message) {
  // cooldown
  const last = cooldown.get(message.author.id) || 0;
  const now = Date.now();
  if (now - last < COOLDOWN_MS) {
    const left = Math.ceil((COOLDOWN_MS - (now - last)) / 1000);
    return message.reply(`Yavaş 🙂 ${left} sn sonra tekrar dene.`);
  }
  cooldown.set(message.author.id, now);

  const mentions = [...message.mentions.users.values()];
  if (mentions.length === 0) {
    return message.reply('Kimi kiminle shipliyoruz? Örn: `.ship @kisi1 @kisi2` veya `.ship @kisi1` (sen + kişi1).');
  }
  const a = mentions[0];
  const b = mentions[1] || message.author;

  return sendShip({
    replyFn: (payload) => message.reply(payload),
    requester: message.author,
    a, b
  });
}

/* ----------------- Slash (opsiyonel) ----------------- */
const data = new SlashCommandBuilder()
  .setName('ship')
  .setDescription('Şık kart ile ship puanı')
  .addUserOption(o => o.setName('kisi1').setDescription('Kişi 1').setRequired(true))
  .addUserOption(o => o.setName('kisi2').setDescription('Kişi 2 (boşsa sen)').setRequired(false));

async function executeInteraction(interaction) {
  const a = interaction.options.getUser('kisi1');
  const b = interaction.options.getUser('kisi2') || interaction.user;

  await interaction.deferReply();
  await sendShip({
    replyFn: (payload) => interaction.editReply(payload),
    requester: interaction.user,
    a, b
  });
}

module.exports = {
  name: 'ship',
  description: 'Ship (kart görseli, günlük stabil puan, butonlu)',
  aliases: ['uyum','match','aşk'],
  cooldown: 3,
  async execute(client, message) { return executeMessage(client, message); },
  data,
  async slashExecute(interaction) { return executeInteraction(interaction); }
};
