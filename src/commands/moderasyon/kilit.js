// src/commands/moderasyon/kilit.js
const {
  PermissionFlagsBits,
  EmbedBuilder,
  SlashCommandBuilder,
} = require('discord.js');
const { LOG_CHANNELS } = require('../../config/constants');

const C_OK = 0x22c55e, C_ERR = 0xef4444, C_INFO = 0x60a5fa;
const ok=(t,d)=>new EmbedBuilder().setColor(C_OK).setTitle(t).setDescription(d).setTimestamp();
const err=(t,d)=>new EmbedBuilder().setColor(C_ERR).setTitle(t).setDescription(d).setTimestamp();
const info=(t,d)=>new EmbedBuilder().setColor(C_INFO).setTitle(t).setDescription(d).setTimestamp();

async function sendLog(guild, payload){
  try{
    const id = LOG_CHANNELS?.CHAT_LOG || LOG_CHANNELS?.BOT_LOG;
    if(!id) return;
    const ch = guild.channels.cache.get(id) || await guild.channels.fetch(id).catch(()=>null);
    if(ch) await ch.send(payload).catch(()=>{});
  }catch{}
}

async function lockChannel(channel, moderator, reason='Belirtilmedi'){
  const everyone = channel.guild.roles.everyone;
  const me = channel.guild.members.me;

  if(!moderator.permissions.has(PermissionFlagsBits.ManageChannels))
    throw new Error('Bu komut için **Kanalları Yönet** izni gerekiyor.');
  if(!me.permissions.has(PermissionFlagsBits.ManageChannels))
    throw new Error('Botun **Kanalları Yönet** izni yok.');

  // Yazma iznini deny’a çek
  await channel.permissionOverwrites.edit(everyone, { SendMessages: false }, { reason: `Kilit | ${moderator.user.tag} | ${reason}` });
}

async function runPrefix(client, message, args){
  const target = message.mentions.channels.first() ||
                 (args[0] && message.guild.channels.cache.get(args[0])) ||
                 message.channel;

  // Reason sanitization
  const rawReason = args.slice(target === message.channel ? 0 : 1).join(' ').trim();
  const reason = rawReason ? String(rawReason).slice(0, 512) : 'Belirtilmedi';

  try {
    await lockChannel(target, message.member, reason);
    const emb = ok('Kanal Kilitlendi', `Kanal: ${target}\nSebep: **${reason}**`)
      .addFields({ name:'Yetkili', value: `${message.author.tag} \`${message.author.id}\`` });
    await message.channel.send({ embeds:[emb] });
    await sendLog(message.guild, { embeds:[emb] });
  } catch(e){
    await message.channel.send({ embeds:[err('Hata', e.message || 'Kilitlenemedi.')] });
  }
}

const data = new SlashCommandBuilder()
  .setName('kilit')
  .setDescription('Kanalı kilitler (Herkese Yazma izni kapatılır)')
  .addChannelOption(o=>o.setName('kanal').setDescription('Kilitlemek istediğin kanal'))
  .addStringOption(o=>o.setName('sebep').setDescription('Sebep'))
  .setDefaultMemberPermissions(PermissionFlagsBits.ManageChannels);

async function runSlash(interaction){
  const channel = interaction.options.getChannel('kanal') || interaction.channel;
  // Reason sanitization
  const rawReason = interaction.options.getString('sebep');
  const reason = rawReason ? String(rawReason).slice(0, 512) : 'Belirtilmedi';
  await interaction.deferReply({ ephemeral:false });
  try{
    await lockChannel(channel, interaction.member, reason);
    const emb = ok('Kanal Kilitlendi', `Kanal: ${channel}\nSebep: **${reason}**`)
      .addFields({ name:'Yetkili', value: `${interaction.user.tag} \`${interaction.user.id}\`` });
    await interaction.editReply({ embeds:[emb] });
    await sendLog(interaction.guild, { embeds:[emb] });
  }catch(e){
    await interaction.editReply({ embeds:[err('Hata', e.message || 'Kilitlenemedi.')] });
  }
}

module.exports = {
  name: 'kilit',
  description: 'Kanalı kilitler',
  aliases: ['kilitle'],
  async execute(client, message, args){ return runPrefix(client, message, args); },
  data,
  async slashExecute(interaction){ return runSlash(interaction); }
};
