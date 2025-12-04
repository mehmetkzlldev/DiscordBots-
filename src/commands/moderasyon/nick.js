// src/commands/moderasyon/nick.js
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
    const id = LOG_CHANNELS?.BOT_LOG;
    if(!id) return;
    const ch = guild.channels.cache.get(id) || await guild.channels.fetch(id).catch(()=>null);
    if(ch) await ch.send(payload).catch(()=>{});
  }catch{}
}

function sanitizeNick(s){
  return String(s).slice(0, 32); // Discord limit
}

async function runPrefix(client, message, args){
  if(!message.guild) return;

  if (!message.member.permissions.has(PermissionFlagsBits.ManageNicknames))
    return message.channel.send({ embeds:[err('Yetki Yok','**Takma Adları Yönet** izni gerekiyor.')] });
  if (!message.guild.members.me.permissions.has(PermissionFlagsBits.ManageNicknames))
    return message.channel.send({ embeds:[err('Bot İzni Eksik','Botun **Takma Adları Yönet** izni yok.')] });

  // Input validation: ID format kontrolü
  const member = message.mentions.members.first() ||
                 (args[0] && /^\d{17,20}$/.test(String(args[0]).trim()) && message.guild.members.cache.get(String(args[0]).trim())) ||
                 null;
  if(!member) return message.channel.send({ embeds:[err('Hedef Bulunamadı','Bir kullanıcı etiketle veya ID ver.')] });

  // Reason sanitization
  const rawNick = args.slice(message.mentions.members.size ? 1 : 1).join(' ').trim();
  const newNick = sanitizeNick(rawNick);
  if(!newNick) return message.channel.send({ embeds:[err('Eksik Veri','Yeni takma adı yaz. Boş bırakırsan değişmez.')] });

  // hiyerarşi
  if (message.member.roles.highest.comparePositionTo(member.roles.highest) <= 0 &&
      message.author.id !== message.guild.ownerId)
    return message.channel.send({ embeds:[err('Yetkisiz','Hedefin rolü seninle eşit veya daha yüksek.')] });
  if (message.guild.members.me.roles.highest.comparePositionTo(member.roles.highest) <= 0)
    return message.channel.send({ embeds:[err('Bot Yetersiz','Hedefin rolü botunkinden yüksek/eşit.')] });

  try{
    await member.setNickname(newNick, `Nick | ${message.author.tag}`);
    const emb = ok('Takma Ad Değişti',
      `Kullanıcı: **${member.user.tag} \`${member.id}\`**\nYeni ad: **${newNick}**`
    ).addFields({ name:'Yetkili', value:`${message.author.tag} \`${message.author.id}\`` });
    await message.channel.send({ embeds:[emb] });
    await sendLog(message.guild, { embeds:[emb] });
  }catch(e){
    await message.channel.send({ embeds:[err('Hata','Takma ad değiştirilirken hata oluştu.')] });
  }
}

const data = new SlashCommandBuilder()
  .setName('nick')
  .setDescription('Kullanıcının takma adını değiştirir')
  .addUserOption(o=>o.setName('kullanici').setDescription('Hedef kullanıcı').setRequired(true))
  .addStringOption(o=>o.setName('yeni_ad').setDescription('Yeni takma ad (max 32 karakter)').setRequired(true))
  .setDefaultMemberPermissions(PermissionFlagsBits.ManageNicknames);

async function runSlash(interaction){
  if (!interaction.memberPermissions.has(PermissionFlagsBits.ManageNicknames))
    return interaction.reply({ embeds:[err('Yetki Yok','**Takma Adları Yönet** izni gerekiyor.')], ephemeral:true });
  if (!interaction.guild.members.me.permissions.has(PermissionFlagsBits.ManageNicknames))
    return interaction.reply({ embeds:[err('Bot İzni Eksik','Botun **Takma Adları Yönet** izni yok.')], ephemeral:true });

  const member = interaction.options.getMember('kullanici');
  const newNick = sanitizeNick(interaction.options.getString('yeni_ad') || '');
  if(!member || !newNick) return interaction.reply({ embeds:[err('Eksik','Kullanıcı veya yeni ad eksik.')], ephemeral:true });

  if (interaction.member.roles.highest.comparePositionTo(member.roles.highest) <= 0 &&
      interaction.user.id !== interaction.guild.ownerId)
    return interaction.reply({ embeds:[err('Yetkisiz','Hedefin rolü seninle eşit veya daha yüksek.')], ephemeral:true });
  if (interaction.guild.members.me.roles.highest.comparePositionTo(member.roles.highest) <= 0)
    return interaction.reply({ embeds:[err('Bot Yetersiz','Hedefin rolü botunkinden yüksek/eşit.')], ephemeral:true });

  await interaction.deferReply();
  try{
    await member.setNickname(newNick, `Nick | ${interaction.user.tag}`);
    const emb = ok('Takma Ad Değişti',
      `Kullanıcı: **${member.user.tag} \`${member.id}\`**\nYeni ad: **${newNick}**`
    ).addFields({ name:'Yetkili', value:`${interaction.user.tag} \`${interaction.user.id}\`` });
    await interaction.editReply({ embeds:[emb] });
    await sendLog(interaction.guild, { embeds:[emb] });
  }catch(e){
    await interaction.editReply({ embeds:[err('Hata','Takma ad değiştirilirken hata oluştu.')] });
  }
}

module.exports = {
  name: 'nick',
  description: 'Takma ad değiştir',
  aliases: ['takmaad','isim'],
  async execute(client, message, args){ return runPrefix(client, message, args); },
  data,
  async slashExecute(interaction){ return runSlash(interaction); }
};
