// src/commands/fun/joke.js
const { SlashCommandBuilder, EmbedBuilder } = require('discord.js');

const jokes = {
  teknoloji: [
    "Neden bilgisayarlar asla aç kalmaz? Çünkü her zaman byte alırlar!",
    "Programcı neden kar yağdığında mutlu olur? Çünkü artık 'freeze' yapabilir.",
    "İki bitişik 0 neden ağladı? Çünkü 1 onları sıfırladı.",
    "Klavyede neden boşluk tuşu en çok konuşan tuştur? Çünkü herkesi ayırır.",
    "Github'da en sevilen etiket hangisidir? #blame (suçlama) :)",
    "Neden programcılar karanlıkta çalışır? Çünkü bug'lar ışıktan korkar!",
    "JavaScript: 'undefined' değil, 'feature'!",
    "Stack Overflow: Programcının en iyi arkadaşı ve en kötü düşmanı."
  ],
  genel: [
    "Neden matematikçiler doğum günü partilerini sevmez? Çünkü her zaman bir integral alırlar!",
    "Fizikçi: 'Bu imkansız!' Mühendis: 'Belki ama deneyelim.'",
    "Neden biyologlar asla yalnız kalmaz? Çünkü her zaman bir hücre bulurlar!"
  ]
};

// İstatistik takibi
const jokeStats = new Map(); // userId -> { total: 0, favorites: [], category: {} }

const ACCENT = 0xf59e0b; // amber

function getRandomJoke(category = null) {
  if (category && jokes[category]) {
    const catJokes = jokes[category];
    return { text: catJokes[Math.floor(Math.random() * catJokes.length)], category };
  }
  // Tüm kategorilerden rastgele
  const allJokes = Object.values(jokes).flat();
  const categories = Object.keys(jokes);
  const randomCat = categories[Math.floor(Math.random() * categories.length)];
  return { text: jokes[randomCat][Math.floor(Math.random() * jokes[randomCat].length)], category: randomCat };
}

module.exports = {
  name: 'joke',
  description: 'Rastgele bir espri atar (kategoriler: teknoloji, genel)',
  aliases: ['espri', 'şaka'],
  cooldown: 3,
  
  async execute(client, message, args) {
    const category = args[0]?.toLowerCase() || null;
    const { text: j, category: cat } = getRandomJoke(category);
    
    // İstatistik güncelle
    const stats = jokeStats.get(message.author.id) || { total: 0, favorites: [], category: {} };
    stats.total++;
    stats.category[cat] = (stats.category[cat] || 0) + 1;
    jokeStats.set(message.author.id, stats);
    
    const embed = new EmbedBuilder()
      .setColor(ACCENT)
      .setTitle(`😄 ${cat === 'teknoloji' ? 'Teknoloji' : cat === 'genel' ? 'Genel' : 'Rastgele'} Esprisi`)
      .setDescription(j)
      .setFooter({ 
        text: `${message.author.tag} • Toplam: ${stats.total} espri • Kategori: ${cat}` 
      })
      .setTimestamp();
    await message.reply({ embeds: [embed] });
  },

  data: new SlashCommandBuilder()
    .setName('joke')
    .setDescription('Rastgele bir espri atar')
    .addStringOption(o =>
      o.setName('kategori')
        .setDescription('Kategori seç')
        .setRequired(false)
        .addChoices(
          { name: 'Teknoloji', value: 'teknoloji' },
          { name: 'Genel', value: 'genel' }
        )
    ),

  async slashExecute(interaction) {
    const category = interaction.options.getString('kategori');
    const { text: j, category: cat } = getRandomJoke(category);
    
    // İstatistik güncelle
    const stats = jokeStats.get(interaction.user.id) || { total: 0, favorites: [], category: {} };
    stats.total++;
    stats.category[cat] = (stats.category[cat] || 0) + 1;
    jokeStats.set(interaction.user.id, stats);
    
    const embed = new EmbedBuilder()
      .setColor(ACCENT)
      .setTitle(`😄 ${cat === 'teknoloji' ? 'Teknoloji' : cat === 'genel' ? 'Genel' : 'Rastgele'} Esprisi`)
      .setDescription(j)
      .setFooter({ 
        text: `${interaction.user.tag} • Toplam: ${stats.total} espri • Kategori: ${cat}` 
      })
      .setTimestamp();
    await interaction.reply({ embeds: [embed] });
  }
};
