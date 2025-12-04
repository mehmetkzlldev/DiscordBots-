// src/commands/fun/8ball.js
const { EmbedBuilder, SlashCommandBuilder } = require('discord.js');

// --- Ayarlar ---
const COOLDOWN_MS = 3000;
const MAX_Q_LEN   = 220;
const DAY_MS      = 24 * 60 * 60 * 1000;
const ALLOW_SPICE = (process.env.FUN_SPICE || 'on').toLowerCase() !== 'off';
const USE_PLAIN   = (process.env.FUN_PLAIN || '0') === '1'; // 1 ise düz metin

// --- Güvenlik/temizlik ---
function sanitize(text = '') {
  return text
    .replace(/@everyone/gi, 'everyone')
    .replace(/@here/gi, 'here')
    .replace(/<@!?(\d+)>/g, 'kullanıcı');
}

// --- Basit içerik analizi ---
const BAD_WORDS_TR = [
  'amk','aq','siktir','sikerim','oç','orospu','piç','yarrak','bok',
  'salak','aptal','gerizekalı','ibne','mal','kahpe','şerefsiz','it','yavşak'
];

const KEY_AŞK  = ['aşk','sevgili','sevdalı','platonik','hoşlan','çıkar','flört','sevi','kalp','love'];
const KEY_PARA = ['para','zengin','maaş','burs','kazan','piyango','kâr','yatırım'];
const KEY_SINAV= ['sınav','yks','kpss','final','vize','quiz','not','ders','ödev'];
const KEY_OYUN = ['elo','rank','mmr','win','clash','valorant','lol','cs','pubg','fortnite'];

// --- Hash & RNG ---
function djb2(str) { let h=5381; for (let i=0;i<str.length;i++) h=((h<<5)+h)+str.charCodeAt(i); return h>>>0; }
function mulberry32(seed){ let t=seed>>>0; return function(){ t+=0x6D2B79F5; let r=Math.imul(t^t>>>15,1|t); r^=r+Math.imul(r^r>>>7,61|r); return ((r^r>>>14)>>>0)/4294967296; }; }

// --- Duygu kovaları (mild) ---
const POZ_MILD = [
  'Kesin olur kanka.','Bence şansın yüksek.','Güzel enerji aldım.',
  'Olur bu iş, hissediyorum.','Evet, hem de fena değil.',
  'Kafanı yorma; evet.','Yolun açık, devam.','Top sende—gol geliyor.'
];
const NTR_MILD = [
  'Olabilir de olmayabilir de…','Biraz belirsiz, tekrar dene.',
  'Kader hamle bekliyor.','Şu an net değil.','Bir tık sabret, sonra sor.',
  'Zaman gösterecek.','Kararsız kaldım şuan.','İpuçları yetersiz.'
];
const NEG_MILD = [
  'Pek mümkün görünmüyor.','Sanmıyorum kanka.','Şans düşük gibi.',
  'Bence olmaz, planı değiştir.','Bu yol çıkmaz gibi.',
  'Olmayacak sanki.','Zor bir ihtimal.','Üzmem ama cevap hayır.'
];

// --- Duygu kovaları (spicy/insansı) ---
const POZ_SPICY = [
  'Net olur koçum, aynaya bak özgüven depola. 😎',
  'Evet, hem de mis gibi—deparı bas! 🏃‍♂️',
  'Harbi cuk oturmuş plan; yürüsene? 🚀',
  'Olur, hatta **çok** iyi olur. Şımarmak serbest. 😏',
  'Şans senden yana; topa güzel vur, kaleci yok. 🥅⚽'
];
const NTR_SPICY = [
  'Kafayı yorma; biraz bekle, evren “typing…”de. ⏳',
  'Şu an gri bölgedeyiz; sonra sor, belki yeşil yanar. 🟡',
  'İpler gerildi ama kopmadı; sakin kal. 🧘',
  'Yarım ağız “eh”; netlik sonra. 🤷',
  'Kırk yılda bir hava: “belki parçalı bulutlu”. 🌥️'
];
const NEG_SPICY = [
  'Yok kanka, bu plan pert. 🧯',
  'Hayır. Hem de “annem izin vermedi” kadar net. 🙅',
  'Bu iş **olmaz**; gerçekler acı. 🧊',
  'Şansın var ama başka evrende. 🕳️',
  'Hiç bulaşma; pilini harcama. 🔋'
];

// --- Kontekstli replikler ---
const CTX_AŞK = [
  'Açık iletişim + ufak sürpriz = **yüksek olasılık**.',
  'Yavaş pişir; nazı boğmadan. 💘',
  'Dürüstlükten şaşma, iş yapar.'
];
const CTX_PARA = [
  'Harcama değil **biriktirme** modu. 💸',
  'Küçük yatırım, sıfır kumar.',
  'Kısa vade meh; uzun vade yeşil.'
];
const CTX_SINAV = [
  '25 dk odak + 5 dk mola—pomodoro dene.',
  'Çıkmış sorular **%30 boost**.',
  'Bugün 2 saat temiz tekrar. 📚'
];
const CTX_OYUN = [
  'Ranked öncesi 1–2 normal ısınma. 🎮',
  'Tilt olunca ara ver; MMR dostu sabır.',
  'Rolünü sabitle, mekaniği parlat.'
];

// --- minimalist renk (tek ton) ---
const ACCENT = 0x3b82f6; // mavi tek renk

// --- Duygu/Spice seçimi ---
function pickDeterministic({ question, userId, guildId, spicyBias = 0 }) {
  const dayKey = Math.floor(Date.now() / DAY_MS);
  const seed = djb2(`${question}|${userId}|${guildId}|${dayKey}`);
  const rnd = mulberry32(seed);

  const roll = rnd();
  let bucket = 'neutral';
  if (roll < 0.42) bucket = 'positive';
  else if (roll > 0.72) bucket = 'negative';

  let spicy = false;
  if (ALLOW_SPICE) {
    const r2 = rnd() + spicyBias;
    spicy = r2 > 0.6;
  }

  const pools = {
    positive: spicy ? POZ_SPICY : POZ_MILD,
    neutral:  spicy ? NTR_SPICY : NTR_MILD,
    negative: spicy ? NEG_SPICY : NEG_MILD
  };

  const pool = pools[bucket];
  const idx = Math.floor(rnd() * pool.length);
  const answer = pool[idx];

  return { bucket, spicy, answer };
}

// --- Kontekst ekleri ---
function contextAddons(qLower) {
  const add = [];
  if (KEY_AŞK.some(k => qLower.includes(k))) add.push(randomOne(CTX_AŞK));
  if (KEY_PARA.some(k => qLower.includes(k))) add.push(randomOne(CTX_PARA));
  if (KEY_SINAV.some(k => qLower.includes(k))) add.push(randomOne(CTX_SINAV));
  if (KEY_OYUN.some(k => qLower.includes(k))) add.push(randomOne(CTX_OYUN));
  return add;
}
function randomOne(arr){ return arr[(Math.random()*arr.length)|0]; }

// --- Sade çıktı üretimi ---
function buildMinimalEmbed({ question, answer, addons, author }) {
  const note = addons.length ? `\n\n*Not:* ${addons.join(' • ')}` : '';
  return new EmbedBuilder()
    .setColor(ACCENT)
    .setDescription(`> ${question}\n\n**🎱 ${answer}**${note}`)
    .setFooter({ text: author.tag })
    .setTimestamp();
}

function buildPlainText({ question, answer, addons }) {
  const note = addons.length ? `\nNot: ${addons.join(' • ')}` : '';
  return `> ${question}\n\n🎱 **${answer}**${note}`;
}

// --- Cooldown store ---
const cooldown = new Map();

// --- Ortak yürütücü ---
async function run8Ball({ author, guildId, submit, replyFn }) {
  // cooldown
  const last = cooldown.get(author.id) || 0;
  const now = Date.now();
  if (now - last < COOLDOWN_MS) {
    const left = Math.ceil((COOLDOWN_MS - (now - last)) / 1000);
    return replyFn(`Yavaş 🙂 ${left} sn sonra tekrar dene.`);
  }
  cooldown.set(author.id, now);

  // soru kontrol
  if (!submit) return replyFn('Bir soru yazmalısın. Örnek: `.8ball Bu sınavı geçer miyim?`');

  let question = sanitize(submit.trim());
  if (question.length > MAX_Q_LEN) question = question.slice(0, MAX_Q_LEN) + '…';
  if (!/[?؟]$/.test(question)) question += '?';

  const hasBad = BAD_WORDS_TR.some(w => submit.toLowerCase().includes(w));
  const spicyBias = hasBad ? 0.25 : 0;

  const { answer } = pickDeterministic({
    question, userId: author.id, guildId: guildId || 'dm', spicyBias
  });

  const addons = contextAddons(question.toLowerCase());

  if (USE_PLAIN) {
    return replyFn(buildPlainText({ question, answer, addons }));
  }

  // İstatistik takibi (basit - memory'de)
  const questionStats = global.questionStats || new Map();
  const todayKey = Math.floor(Date.now() / (24 * 60 * 60 * 1000));
  const stats = questionStats.get(todayKey) || { count: 0, topics: {} };
  stats.count++;
  
  // Kullanıcı bazlı istatistikler
  const userStats = global.user8ballStats || new Map();
  const userStat = userStats.get(author.id) || { total: 0, topics: {}, favorites: [] };
  userStat.total++;
  
  // Konu analizi
  const qLower = question.toLowerCase();
  let detectedTopic = null;
  if (KEY_AŞK.some(k => qLower.includes(k))) {
    stats.topics.aşk = (stats.topics.aşk || 0) + 1;
    userStat.topics.aşk = (userStat.topics.aşk || 0) + 1;
    detectedTopic = 'aşk';
  }
  if (KEY_PARA.some(k => qLower.includes(k))) {
    stats.topics.para = (stats.topics.para || 0) + 1;
    userStat.topics.para = (userStat.topics.para || 0) + 1;
    detectedTopic = 'para';
  }
  if (KEY_SINAV.some(k => qLower.includes(k))) {
    stats.topics.sınav = (stats.topics.sınav || 0) + 1;
    userStat.topics.sınav = (userStat.topics.sınav || 0) + 1;
    detectedTopic = 'sınav';
  }
  if (KEY_OYUN.some(k => qLower.includes(k))) {
    stats.topics.oyun = (stats.topics.oyun || 0) + 1;
    userStat.topics.oyun = (userStat.topics.oyun || 0) + 1;
    detectedTopic = 'oyun';
  }
  
  questionStats.set(todayKey, stats);
  global.questionStats = questionStats;
  userStats.set(author.id, userStat);
  global.user8ballStats = userStats;
  
  const embed = buildMinimalEmbed({ question, answer, addons, author });
  
  // Günlük istatistik ekle (eğer 10+ soru sorulduysa)
  if (stats.count >= 10) {
    const topTopic = Object.entries(stats.topics).sort((a, b) => b[1] - a[1])[0];
    if (topTopic) {
      embed.setFooter({ 
        text: `${author.tag} • Bugün ${stats.count} soru soruldu • En çok: ${topTopic[0]} (${topTopic[1]})` 
      });
    }
  }
  
  // Kullanıcı istatistikleri ekle (eğer 5+ soru sorduysa)
  if (userStat.total >= 5) {
    const userTopTopic = Object.entries(userStat.topics).sort((a, b) => b[1] - a[1])[0];
    if (userTopTopic) {
      const footerText = embed.data.footer?.text || author.tag;
      embed.setFooter({ 
        text: `${footerText} • Senin toplam: ${userStat.total} soru • En çok sorduğun: ${userTopTopic[0]} (${userTopTopic[1]})` 
      });
    }
  }
  
  return replyFn({ embeds: [embed] });
}

// --- Prefix komutu ---
async function executeMessage(client, message, args) {
  const submit = args.join(' ');
  return run8Ball({
    author: message.author,
    guildId: message.guild?.id,
    submit,
    replyFn: (payload) => message.reply(payload)
  });
}

// --- Slash komutu ---
const data = new SlashCommandBuilder()
  .setName('8ball')
  .setDescription('Sihirli 8-ball — sade embed')
  .addStringOption(o =>
    o.setName('soru').setDescription('Aklındaki soru').setRequired(true)
  );

async function executeInteraction(interaction) {
  const submit = interaction.options.getString('soru', true);
  return run8Ball({
    author: interaction.user,
    guildId: interaction.guildId,
    submit,
    replyFn: (payload) => interaction.reply(payload)
  });
}

module.exports = {
  name: '8ball',
  description: 'Sihirli 8-ball — sade embed',
  aliases: ['8b','ball','sihirli8'],
  cooldown: 3,
  async execute(client, message, args) { return executeMessage(client, message, args); },
  data,
  async slashExecute(interaction) { return executeInteraction(interaction); }
};
