// src/events/ready.js
const {
  ChannelType,
  PermissionsBitField,
  Collection,
} = require('discord.js');
const logger = require('../utils/logger');

let soruMod;
try { soruMod = require('../commands/fun/soru'); } catch { /* yoksa sorun değil */ }

module.exports = {
  name: 'clientReady', // Discord.js v15 uyumluluğu için
  once: true,
  async execute(client) {
    logger.info('ClientReady', `✨ Bot başarıyla giriş yaptı: ${client.user.tag} (${client.user.id})`, client);
    
    // Bot bilgilerini logla
    const guildCount = client.guilds.cache.size;
    const userCount = client.users.cache.size;
    const channelCount = client.channels.cache.size;
    logger.info('ClientReady:Stats', {
      sunucular: guildCount,
      kullanicilar: userCount,
      kanallar: channelCount,
      ping: `${client.ws.ping}ms`
    }, client);

    /* ===================== Nickname Sync (güvenli) ===================== */
    try {
      const { BOT_NICKNAME } = require('../config/constants');
      if (BOT_NICKNAME) {
        const delay = ms => new Promise(r => setTimeout(r, ms));
        const guilds = client.guilds.cache instanceof Collection
          ? [...client.guilds.cache.values()]
          : [];
        for (const guild of guilds) {
          try {
            const me = guild.members.me || await guild.members.fetch(client.user.id).catch(() => null);
            if (!me) continue;
            if (!me.permissions.has(PermissionsBitField.Flags.ManageNicknames)) continue;
            if ((me.nickname || me.user.username) === BOT_NICKNAME) continue;

            await me.setNickname(BOT_NICKNAME).catch(err => {
              logger.warn('ClientReady:Nick', `${guild.id} setNickname hata: ${err?.message || err}`, client);
            });
            await delay(750); // rate-limit dostu
          } catch (err) {
            logger.error('ClientReady:Nick', err, client);
          }
        }
      }
    } catch (e) {
      logger.error('ClientReady:Nick:Init', e, client);
    }

    /* ===================== Soru reply listener ===================== */
    try {
      if (soruMod && typeof soruMod.registerReplyListener === 'function') {
        soruMod.registerReplyListener(client);
      }
    } catch (e) {
      logger.error('ClientReady:Soru', e, client);
    }

    /* ===================== Persistent Voice (opsiyonel) ===================== */
    try {
      const {
        PROTECTED_VOICE_CHANNEL,
        PERSISTENT_VOICE = '1',
        VOICE_SELF_DEAF = '1',
        VOICE_SELF_MUTE = '0',
      } = require('../config/constants');

      const channelId = PROTECTED_VOICE_CHANNEL || '1432123766455930880';
      // Global probe: index.js’te __VOICE_OK false ise hiç denemeyelim
      if (PERSISTENT_VOICE !== '1' || globalThis.__VOICE_OK === false) return;

      let voice;
      try {
        voice = require('@discordjs/voice');
      } catch {
        logger.warn('ClientReady:Voice', '@discordjs/voice yok — otomatik katılma pas geçiliyor. npm i @discordjs/voice', client);
        return;
      }

      const target = await client.channels.fetch(channelId).catch(() => null);
      if (!target) {
        logger.warn('ClientReady:Voice', `Kanal bulunamadı: ${channelId}`, client);
        return;
      }
      if (![ChannelType.GuildVoice, ChannelType.GuildStageVoice].includes(target.type)) {
        logger.warn('ClientReady:Voice', `Kanal bir ses/stage kanalı değil: ${channelId}`, client);
        return;
      }

      // ---- Opus Silence stream (doğru pattern)
      const { Readable } = require('node:stream');
      const SILENCE_FRAME = Buffer.from([0xF8, 0xFF, 0xFE]);
      class Silence extends Readable {
        _read() { this.push(SILENCE_FRAME); }
      }

      const player = voice.createAudioPlayer({
        behaviors: { noSubscriber: voice.NoSubscriberBehavior.Pause }
      });

      function playSilence() {
        try {
          const res = voice.createAudioResource(new Silence(), { inputType: voice.StreamType.Opus });
          player.play(res);
        } catch (e) {
          logger.warn('ClientReady:Voice:Silence', e, client);
        }
      }

      // Basit durum yönetimi - TÜM HATALAR SESSİZCE YOKSAYILACAK
      let isJoining = false;
      let reconnectTimer = null;
      let reconnectDelay = 10000; // Başlangıç: 10 saniye
      const MAX_RECONNECT_DELAY = 60000; // Maksimum: 60 saniye

      const cleanupConnection = (connection) => {
        try {
          if (connection) {
            connection.removeAllListeners();
            connection.destroy().catch(() => {});
          }
        } catch {}
      };

      const attemptJoin = async () => {
        if (isJoining) return;
        
        // Mevcut bağlantıyı temizle
        try {
          const existing = voice.getVoiceConnection(target.guild.id);
          if (existing) {
            cleanupConnection(existing);
          }
        } catch {}

        isJoining = true;

        try {
          const connection = voice.joinVoiceChannel({
            channelId: target.id,
            guildId: target.guild.id,
            adapterCreator: target.guild.voiceAdapterCreator,
            selfDeaf: VOICE_SELF_DEAF === '1',
            selfMute: VOICE_SELF_MUTE === '1',
          });

          connection.subscribe(player);
          playSilence();

          // Ready - başarılı bağlantı (SADECE BU LOGLANACAK)
          connection.once(voice.VoiceConnectionStatus.Ready, () => {
            isJoining = false;
            reconnectDelay = 10000; // Başarılı bağlantıda delay'i sıfırla
            if (reconnectTimer) {
              clearTimeout(reconnectTimer);
              reconnectTimer = null;
            }
            logger.info('ClientReady:Voice', `Bağlı: ${target.id}`, client);
          });

          // Disconnected - sessizce yeniden bağlan (LOG YOK)
          connection.once(voice.VoiceConnectionStatus.Disconnected, () => {
            isJoining = false;
            cleanupConnection(connection);
            
            // Exponential backoff ile yeniden dene
            if (reconnectTimer) clearTimeout(reconnectTimer);
            reconnectTimer = setTimeout(() => {
              reconnectTimer = null;
              reconnectDelay = Math.min(reconnectDelay * 1.5, MAX_RECONNECT_DELAY);
              attemptJoin();
            }, reconnectDelay);
          });

          // Hata - HİÇBİR ŞEY LOGLANMAYACAK (Token koruması için)
          connection.on('error', () => {
            // Sessizce yoksay - hiçbir log yok
            isJoining = false;
            cleanupConnection(connection);
            
            // Exponential backoff ile yeniden dene
            if (reconnectTimer) clearTimeout(reconnectTimer);
            reconnectTimer = setTimeout(() => {
              reconnectTimer = null;
              reconnectDelay = Math.min(reconnectDelay * 1.5, MAX_RECONNECT_DELAY);
              attemptJoin();
            }, reconnectDelay);
          });

          // Bağlantıyı sakla
          client._persistentVoiceConnection = connection;

        } catch (err) {
          // Hata - HİÇBİR ŞEY LOGLANMAYACAK (Token koruması için)
          isJoining = false;
          
          // Exponential backoff ile yeniden dene
          if (reconnectTimer) clearTimeout(reconnectTimer);
          reconnectTimer = setTimeout(() => {
            reconnectTimer = null;
            reconnectDelay = Math.min(reconnectDelay * 1.5, MAX_RECONNECT_DELAY);
            attemptJoin();
          }, reconnectDelay);
        }
      };

      // İlk bağlantıyı dene
      attemptJoin();

      // Sağlık kontrolü - her 30 saniyede bir kontrol et
      const healthCheck = setInterval(() => {
        try {
          const connection = voice.getVoiceConnection(target.guild.id);
          if (!connection || connection.state.status === voice.VoiceConnectionStatus.Destroyed) {
            if (!isJoining) {
              attemptJoin();
            }
          }
        } catch {}
      }, 30000);

      // Temizlik
      const cleanup = () => {
        try {
          clearInterval(healthCheck);
          if (reconnectTimer) clearTimeout(reconnectTimer);
          const conn = client._persistentVoiceConnection;
          if (conn) cleanupConnection(conn);
        } catch {}
      };
      
      process.once('SIGINT', cleanup);
      process.once('SIGTERM', cleanup);
      process.once('SIGUSR2', cleanup);

    } catch (e) {
      logger.error('ClientReady:Voice:Init', e, client);
    }
  }
};
