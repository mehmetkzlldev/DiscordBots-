// src/commands/moderasyon/rolver.js
const {
  PermissionFlagsBits,
  EmbedBuilder,
  SlashCommandBuilder,
} = require('discord.js');
const { LOG_CHANNELS } = require('../../config/constants');

const C_OK = 0x22c55e, C_ERR = 0xef4444;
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

function canManageRole(moderator, me, role){
  if (role.managed) return 'Bu rol yönetilen bir rol (entegrasyon/bot).';
  if (me.roles.highest.comparePositionTo(role) <= 0) return 'Rol, botun en yüksek rolünden yüksek/eşit.';
  if (!moderator.permissions.has(PermissionFlagsBits.ManageRoles)) return 'Bu komut için **Rolleri Yönet** izni gerekiyor.';
  if (!me.permissions.has(PermissionFlagsBits.ManageRoles)) return 'Botun **Rolleri Yönet** izni yok.';
  return null;
}

async function runPrefix(client, message, args){
  if(!message.guild) return;

  const member =
    message.mentions.members.first() ||
    (args[0] && message.guild.members.cache.get(args[0])) ||
    null;
  if(!member) return message.channel.send({ embeds:[err('Hedef Bulunamadı','Bir kullanıcı etiketle veya ID ver.')] });

  const rolesMentioned = message.mentions.roles;
  // Input validation: ID format kontrolü (17-20 karakter)
  const roleIds = [...rolesMentioned.values()].map(r=>r.id)
                  .concat(args.filter(a=>/^\d{17,20}$/.test(String(a).trim()) && message.guild.roles.cache.get(String(a).trim())));

  const uniqueRoleIds = [...new Set(roleIds)].filter(Boolean);
  if (uniqueRoleIds.length === 0) return message.channel.send({ embeds:[err('Rol Eksik','En az bir rol etiketle veya rol ID ver.')] });

  // Hiyerarşi: mod > hedef
  if (message.member.roles.highest.comparePositionTo(member.roles.highest) <= 0 &&
      message.author.id !== message.guild.ownerId) {
    return message.channel.send({ embeds:[err('Yetkisiz','Hedefin rolü seninle eşit veya daha yüksek.')] });
  }
  if (message.guild.members.me.roles.highest.comparePositionTo(member.roles.highest) <= 0) {
    return message.channel.send({ embeds:[err('Bot Yetersiz','Hedefin rolü botunkinden yüksek/eşit.')] });
  }

  // Her rol için kontrol + ekle
  const added = [];
  for (const id of uniqueRoleIds){
    const role = message.guild.roles.cache.get(id);
    if(!role) continue;
    const notOk = canManageRole(message.member, message.guild.members.me, role);
    if (notOk) { await message.channel.send({ embeds:[err('Rol Atanamadı', `${role} → ${notOk}`)] }); continue; }
    if (member.roles.cache.has(role.id)) continue;
    await member.roles.add(role, `Rol Ver | ${message.author.tag}`);
    added.push(role);
  }

  if (added.length === 0) return message.channel.send({ embeds:[err('İşlem Yok','Verilecek uygun rol bulunamadı.')] });

  const emb = ok('Rol Verildi',
    `Kullanıcı: **${member.user.tag} \`${member.id}\`**\nVerilen: ${added.map(r=>`**@${r.name}**`).join(', ')}`
  ).addFields({ name:'Yetkili', value:`${message.author.tag} \`${message.author.id}\`` });

  await message.channel.send({ embeds:[emb] });
  await sendLog(message.guild, { embeds:[emb] });
}

const data = new SlashCommandBuilder()
  .setName('rolver')
  .setDescription('Kullanıcıya rol verir')
  .addUserOption(o=>o.setName('kullanici').setDescription('Hedef kullanıcı').setRequired(true))
  .addRoleOption(o=>o.setName('rol').setDescription('Verilecek rol').setRequired(true))
  .setDefaultMemberPermissions(PermissionFlagsBits.ManageRoles);

async function runSlash(interaction){
  const member = interaction.options.getMember('kullanici');
  const role = interaction.options.getRole('rol');
  if(!member || !role) return interaction.reply({ embeds:[err('Eksik','Kullanıcı veya rol bulunamadı.')], ephemeral:true });

  // Hiyerarşiler
  if (interaction.member.roles.highest.comparePositionTo(member.roles.highest) <= 0 &&
      interaction.user.id !== interaction.guild.ownerId)
    return interaction.reply({ embeds:[err('Yetkisiz','Hedefin rolü seninle eşit veya daha yüksek.')], ephemeral:true });
  if (interaction.guild.members.me.roles.highest.comparePositionTo(member.roles.highest) <= 0)
    return interaction.reply({ embeds:[err('Bot Yetersiz','Hedefin rolü botunkinden yüksek/eşit.')], ephemeral:true });

  const notOk = canManageRole(interaction.member, interaction.guild.members.me, role);
  if (notOk) return interaction.reply({ embeds:[err('Rol Atanamadı', notOk)], ephemeral:true });

  await interaction.deferReply();
  try{
    if (!member.roles.cache.has(role.id)) {
      await member.roles.add(role, `Rol Ver | ${interaction.user.tag}`);
    }
    const emb = ok('Rol Verildi',
      `Kullanıcı: **${member.user.tag} \`${member.id}\`**\nVerilen: **@${role.name}**`
    ).addFields({ name:'Yetkili', value:`${interaction.user.tag} \`${interaction.user.id}\`` });

    await interaction.editReply({ embeds:[emb] });
  }catch(e){
    await interaction.editReply({ embeds:[err('Hata','Rol verilirken hata oluştu.')] });
  }
}

module.exports = {
  name: 'rolver',
  description: 'Kullanıcıya rol verir',
  aliases: ['rol-ver'],
  async execute(client, message, args){ return runPrefix(client, message, args); },
  data,
  async slashExecute(interaction){ return runSlash(interaction); }
};
