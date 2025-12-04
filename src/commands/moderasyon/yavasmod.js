// src/commands/moderasyon/yavasmod.js
const {
  PermissionFlagsBits,
  EmbedBuilder,
  SlashCommandBuilder,
} = require('discord.js');
const { LOG_CHANNELS } = require('../../config/constants');

const C_OK=0x22c55e, C_ERR=0xef4444;
const ok=(t,d)=>new EmbedBuilder().setColor(C_OK).setTitle(t).setDescription(d).setTimestamp();
const err=(t,d)=>new EmbedBuilder().setColor(C_ERR).setTitle(t).setDescription(d).setTimestamp();

async function sendLog(guild, payload){
  try{
    const id = LOG_CHANNELS?.CHAT_LOG || LOG_CHANNELS?.BOT_LOG;
    if(!id) return;
    const ch = guild.channels.cache.get(id) || await guild.channels.fetch(id).catch(()=>null);
    if(ch) await ch.send(payload).catch(()=>{});
  }catch{}
}

// "10s", "1m", "2h" ya da "5" (saniye) -> saniye
function parseRateLimit(s){
  if(!s) return null;
  s = String(s).trim().toLowerCase();
  if (/^\d+$/.test(s)) return Math.max(0, Math.min(21600, parseInt(s,10))); // 0..6 saat
  const m = s.match(/^(\d+)\s*(s|sn|m|dk|h|sa)$/);
  if(!m) return null;
  const val = parseInt(m[1],10);
  const unit = m[2];
  let seconds = 0;
  if (unit === 's' || unit === 'sn') seconds = val;
  else if (unit === 'm' || unit === 'dk') seconds = val*60;
  else if (unit === 'h' || unit === 'sa') seconds = val*3600;
  return Math.max(0, Math.min(21600, seconds));
}

async function setSlowmode(channel, seconds, moderator){
  const me = channel.guild.members.me;
  if(!moderator.permissions.has(PermissionFlagsBits.ManageChannels))
    throw new Error('Bu komut için **Kanalları Yönet** izni gerekiyor.');
  if(!me.permissions.has(PermissionFlagsBits.ManageChannels))
    throw new Error('Botun **Kanalları Yönet** izni yok.');

  await channel.setRateLimitPerUser(seconds, `Yavaş Mod | ${moderator.user.tag}`);
}

async function runPrefix(client, message, args){
  const target = message.mentions.channels.first() ||
                 (args[0] && message.guild.channels.cache.get(args[0]) && message.guild.channels.cache.get(args[0])) ||
                 message.channel;

  const raw = target === message.channel ? args[0] : args[1];
  const seconds = parseRateLimit(raw);
  if (seconds === null) return message.channel.send({ embeds:[err('Geçersiz Süre','Ör: `5`, `10s`, `30s`, `1m`, `5m`, `1h`.')] });

  try{
    await setSlowmode(target, seconds, message.member);
    const emb = ok('Yavaş Mod Ayarlandı', `Kanal: ${target}\nSüre/Sınır: **${seconds} sn**`);
    await message.channel.send({ embeds:[emb] });
    await sendLog(message.guild, { embeds:[emb] });
  }catch(e){
    await message.channel.send({ embeds:[err('Hata', e.message || 'Ayarlanamadı.')] });
  }
}

const data = new SlashCommandBuilder()
  .setName('yavaşmod')
  .setDescription('Kanal yavaş modu ayarlar (0–6 saat)')
  .addChannelOption(o=>o.setName('kanal').setDescription('Hedef kanal'))
  .addStringOption(o=>o.setName('süre').setDescription('Ör: 5, 10s, 30s, 1m, 5m, 1h').setRequired(true))
  .setDefaultMemberPermissions(PermissionFlagsBits.ManageChannels);

async function runSlash(interaction){
  const channel = interaction.options.getChannel('kanal') || interaction.channel;
  const raw = interaction.options.getString('süre');
  const seconds = parseRateLimit(raw);
  if (seconds === null) return interaction.reply({ embeds:[err('Geçersiz Süre','Ör: `5`, `10s`, `30s`, `1m`, `5m`, `1h`.')], ephemeral:true });

  await interaction.deferReply();
  try{
    await setSlowmode(channel, seconds, interaction.member);
    const emb = ok('Yavaş Mod Ayarlandı', `Kanal: ${channel}\nSüre/Sınır: **${seconds} sn**`);
    await interaction.editReply({ embeds:[emb] });
    await sendLog(interaction.guild, { embeds:[emb] });
  }catch(e){
    await interaction.editReply({ embeds:[err('Hata', e.message || 'Ayarlanamadı.')] });
  }
}

module.exports = {
  name: 'yavaşmod',
  description: 'Kanal yavaş modu ayarlar',
  aliases: ['yavasmod','slowmode'],
  async execute(client, message, args){ return runPrefix(client, message, args); },
  data,
  async slashExecute(interaction){ return runSlash(interaction); }
};
