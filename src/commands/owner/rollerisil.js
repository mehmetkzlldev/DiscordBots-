// src/commands/owner/rollerisil.js
const { PermissionFlagsBits, SlashCommandBuilder, EmbedBuilder } = require('discord.js');
const serverGuard = require('../../guard/serverGuard');
const { UNDERWORLD_ROLE_ID, ROLES = {} } = require('../../config/constants');

const PREFIX = process.env.PREFIX || '.';
const BOT_OWNER_ID = process.env.BOT_OWNER_ID;

module.exports = {
  name: 'rollerisil',
  description: 'Sunucudaki rolleri toplu olarak siler (kritik, managed ve @everyone hariç).',
  usage: `${PREFIX}rollerisil`,
  category: 'owner',
  cooldown: 30,

  data: new SlashCommandBuilder()
    .setName('rollerisil')
    .setDescription('Sunucudaki rolleri toplu olarak siler (Sadece Bot Sahibi)')
    .setDefaultMemberPermissions(0),

  async execute(client, message) {
    if (!BOT_OWNER_ID || message.author.id !== BOT_OWNER_ID) {
      return message.reply('❌ Bu komutu sadece bot sahibi kullanabilir!');
    }

    const guild = message.guild;
    const member = message.member;
    const me = guild.members.me;

    if (!me.permissions.has(PermissionFlagsBits.ManageRoles)) {
      return message.reply('Bu komutu çalıştırmak için `Rolleri Yönet` yetkisine ihtiyacım var.');
    }

    // Önce yedek al - hem serverGuard hem de roleSnapshots
    const snapCount = await serverGuard.backupAllRoles(guild);
    const roleSnapshots = require('../../guard/roleSnapshots');
    await roleSnapshots.snapshotServerRoles(guild).catch(() => null);

    // Korunacak roller
    const protectedIds = new Set(
      [
        guild.id,                    // @everyone
        UNDERWORLD_ROLE_ID,
        ROLES.UNDERWORLD,
        ROLES.BOOSTER,
        ROLES.BOT,
      ]
        .filter(Boolean)
        .map(String)
    );

    const meHighest = me.roles.highest.position;

    const deletable = guild.roles.cache.filter(role => {
      if (protectedIds.has(role.id)) return false;
      if (role.managed) return false;
      if (!role.editable) return false;
      if (role.position >= meHighest) return false;
      return true;
    });

    if (!deletable.size) {
      return message.reply('Silinebilir uygun rol bulunamadı.');
    }

    await message.reply(
      [
        `Toplam **${deletable.size}** rol silinecek.`,
        `Yedeklenen rol sayısı: **${snapCount}**.`,
        `Son **1 saat** içinde silinen roller \`${PREFIX}restore-roles\` komutuyla geri alınabilir.`
      ].join('\n')
    );

    let ok = 0;
    let fail = 0;

    for (const role of deletable.values()) {
      try {
        await role.delete('rollerisil komutu ile toplu rol silme');
        ok++;
      } catch {
        fail++;
      }
    }

    const resultEmbed = new EmbedBuilder()
      .setColor(0x22c55e)
      .setTitle('✅ Rol Silme Tamamlandı')
      .setDescription(`Başarılı: **${ok}**\nBaşarısız: **${fail}**`)
      .setTimestamp();
    
    return message.channel.send({ embeds: [resultEmbed] });
  },

  async slashExecute(interaction) {
    if (!BOT_OWNER_ID || interaction.user.id !== BOT_OWNER_ID) {
      return interaction.reply({ 
        content: '❌ Bu komutu sadece bot sahibi kullanabilir!',
        ephemeral: true 
      });
    }

    const guild = interaction.guild;
    const me = guild.members.me;

    if (!me.permissions.has(PermissionFlagsBits.ManageRoles)) {
      return interaction.reply({ 
        content: 'Bu komutu çalıştırmak için `Rolleri Yönet` yetkisine ihtiyacım var.',
        ephemeral: true 
      });
    }

    await interaction.deferReply({ ephemeral: true });

    // Önce yedek al - hem serverGuard hem de roleSnapshots
    const snapCount = await serverGuard.backupAllRoles(guild);
    const roleSnapshots = require('../../guard/roleSnapshots');
    await roleSnapshots.snapshotServerRoles(guild).catch(() => null);

    // Korunacak roller
    const protectedIds = new Set(
      [
        guild.id,                    // @everyone
        UNDERWORLD_ROLE_ID,
        ROLES.UNDERWORLD,
        ROLES.BOOSTER,
        ROLES.BOT,
      ]
        .filter(Boolean)
        .map(String)
    );

    const meHighest = me.roles.highest.position;

    const deletable = guild.roles.cache.filter(role => {
      if (protectedIds.has(role.id)) return false;
      if (role.managed) return false;
      if (!role.editable) return false;
      if (role.position >= meHighest) return false;
      return true;
    });

    if (!deletable.size) {
      return interaction.editReply('Silinebilir uygun rol bulunamadı.');
    }

    await interaction.editReply(
      `Toplam **${deletable.size}** rol silinecek.\nYedeklenen rol sayısı: **${snapCount}**.\nSon **1 saat** içinde silinen roller \`${PREFIX}restore-roles\` komutuyla geri alınabilir.`
    );

    let ok = 0;
    let fail = 0;

    for (const role of deletable.values()) {
      try {
        await role.delete('rollerisil komutu ile toplu rol silme');
        ok++;
        await new Promise(resolve => setTimeout(resolve, 100)); // Rate limit için
      } catch {
        fail++;
      }
    }

    const resultEmbed = new EmbedBuilder()
      .setColor(0x22c55e)
      .setTitle('✅ Rol Silme Tamamlandı')
      .setDescription(`Başarılı: **${ok}**\nBaşarısız: **${fail}**`)
      .setTimestamp();
    
    return interaction.editReply({ embeds: [resultEmbed] });
  },
};
