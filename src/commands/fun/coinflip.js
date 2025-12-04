// src/commands/fun/coinflip.js
const {
  EmbedBuilder,
  SlashCommandBuilder,
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  ComponentType
} = require('discord.js');
const crypto = require('crypto');

const COOLDOWN_MS = 2000;
const ACCENT = 0x10b981;
const INTERACT_MS = 45_000;
const ID_H = 'cf_heads';
const ID_T = 'cf_tails';
const ID_A = 'cf_again';

const cooldown = new Map();

function fairFlip() { return crypto.randomInt(0, 2) === 0 ? 'heads' : 'tails'; }
function label(x){ return x === 'heads'
  ? { tr:'Yazı', en:'Heads', emoji:'🪙' }
  : { tr:'Tura', en:'Tails', emoji:'🪙' };
}

function startEmbed(author){
  return new EmbedBuilder()
    .setColor(ACCENT)
    .setDescription('**Yazı mı Tura mı?**\nAşağıdan seç — botla kapış! (45 sn)')
    .setFooter({ text:`İsteyen: ${author.tag}` })
    .setTimestamp();
}
// İstatistik takibi (basit - memory'de)
const stats = new Map(); // userId -> { wins: 0, losses: 0, total: 0, streak: 0, bestStreak: 0 }

function resultEmbed(author, userPick, outcome){
  const your = label(userPick).tr;
  const res  = label(outcome);
  const win  = userPick === outcome;
  
  // İstatistik güncelle
  const userStats = stats.get(author.id) || { wins: 0, losses: 0, total: 0, streak: 0, bestStreak: 0 };
  if (win) {
    userStats.wins++;
    userStats.streak++;
    if (userStats.streak > userStats.bestStreak) {
      userStats.bestStreak = userStats.streak;
    }
  } else {
    userStats.losses++;
    userStats.streak = 0; // Streak sıfırlanır
  }
  userStats.total++;
  stats.set(author.id, userStats);
  
  const winRate = userStats.total > 0 ? ((userStats.wins / userStats.total) * 100).toFixed(1) : '0.0';
  
  const descLines = [
    `Senin seçimin: **${your}**`,
    win ? '🎉 **Kazandın!**' : '🤖 **Bot kazandı!**',
    '',
    `📊 İstatistikler:`,
    `• Kazanma: ${userStats.wins} | Kaybetme: ${userStats.losses}`,
    `• Toplam: ${userStats.total} | Kazanma Oranı: %${winRate}`
  ];
  
  if (userStats.streak > 0) {
    descLines.push(`• 🔥 Seri: ${userStats.streak} kazanma${userStats.streak > 1 ? '' : ''}`);
  }
  if (userStats.bestStreak > 0) {
    descLines.push(`• ⭐ En İyi Seri: ${userStats.bestStreak} kazanma`);
  }
  
  return new EmbedBuilder()
    .setColor(ACCENT)
    .setTitle(`${res.emoji} Sonuç: ${res.tr} (${res.en})`)
    .setDescription(descLines.join('\n'))
    .setFooter({ text:`İsteyen: ${author.tag}` })
    .setTimestamp();
}

/** Seçim ekranı: Yazı/Tura aktif, Tekrar Oyna aktif */
function buttonsActive(){
  return new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId(ID_H).setLabel('Yazı').setStyle(ButtonStyle.Primary).setDisabled(false),
    new ButtonBuilder().setCustomId(ID_T).setLabel('Tura').setStyle(ButtonStyle.Secondary).setDisabled(false),
    new ButtonBuilder().setCustomId(ID_A).setLabel('Tekrar Oyna').setStyle(ButtonStyle.Success).setDisabled(false),
  );
}

/** Sonuç ekranı: Yazı/Tura kilitli, Tekrar Oyna aktif (kilitlenmiyor) */
function buttonsResult(){
  return new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId(ID_H).setLabel('Yazı').setStyle(ButtonStyle.Primary).setDisabled(true),
    new ButtonBuilder().setCustomId(ID_T).setLabel('Tura').setStyle(ButtonStyle.Secondary).setDisabled(true),
    new ButtonBuilder().setCustomId(ID_A).setLabel('Tekrar Oyna').setStyle(ButtonStyle.Success).setDisabled(false),
  );
}

/** Tüm butonları kilitle (süre bitince) */
function buttonsDisabledLike(rows){
  const cloned = rows.map(r => ActionRowBuilder.from(r));
  cloned.forEach(row => row.components.forEach(c => c.setDisabled(true)));
  return cloned;
}

async function runGame({ replyFn, author }) {
  // başlangıç: seçim ekranı
  const msg = await replyFn({ embeds:[startEmbed(author)], components:[buttonsActive()] });

  const col = msg.createMessageComponentCollector({
    componentType: ComponentType.Button,
    time: INTERACT_MS,
    idle: 20_000
  });

  col.on('collect', async (i) => {
    if (i.user.id !== author.id) {
      return i.reply({ content:'Bu oyun sana ait değil. Kendi `.coinflip` komutunu dene 🙂', ephemeral:true });
    }

    try {
      if (i.customId === ID_A) {
        // Tekrar Oyna: ekranı sıfırla (collector açık kalır)
        await i.update({ embeds:[startEmbed(author)], components:[buttonsActive()] });
        return;
      }

      if (i.customId === ID_H || i.customId === ID_T) {
        const userPick = i.customId === ID_H ? 'heads' : 'tails';
        const outcome  = fairFlip();
        await i.update({ embeds:[resultEmbed(author, userPick, outcome)], components:[buttonsResult()] });
        return;
      }

      await i.deferUpdate().catch(()=>{});
    } catch {/* sessiz */}
  });

  col.on('end', async () => {
    try {
      const rows = buttonsDisabledLike(msg.components);
      const ended = new EmbedBuilder()
        .setColor(ACCENT)
        .setDescription('⏳ Süre doldu. Yeniden oynamak için `.coinflip` yaz.')
        .setFooter({ text:`İsteyen: ${author.tag}` })
        .setTimestamp();
      await msg.edit({ embeds:[ended], components: rows });
    } catch {}
  });
}

/* -------- Prefix -------- */
async function execute(client, message) {
  const last = cooldown.get(message.author.id) || 0;
  const now = Date.now();
  if (now - last < COOLDOWN_MS) {
    const left = Math.ceil((COOLDOWN_MS - (now - last)) / 1000);
    return message.reply(`Yavaş 🙂 ${left} sn sonra tekrar dene.`);
  }
  cooldown.set(message.author.id, now);

  return runGame({
    author: message.author,
    replyFn: (payload) => message.reply(payload)
  });
}

/* -------- Slash (opsiyonel) -------- */
const data = new SlashCommandBuilder()
  .setName('coinflip')
  .setDescription('Yazı mı tura mı? — butona bas, botla kapış');

async function slashExecute(interaction) {
  return runGame({
    author: interaction.user,
    replyFn: (payload) => interaction.reply(payload)
  });
}

module.exports = {
  name: 'coinflip',
  description: 'Yazı mı tura mı? (butonlu, botla vs)',
  aliases: ['coin','flip','yazıtura','yazi-tura'],
  cooldown: 2,
  execute,
  data,
  slashExecute
};
