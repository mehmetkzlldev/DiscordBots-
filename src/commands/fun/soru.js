// src/commands/fun/soru.js
const { askAI } = require('../../services/ai');
const { Events, EmbedBuilder } = require('discord.js');

/** SADECE BU KANALDA ÇALIŞSIN */
const ALLOWED_CHANNEL_ID = process.env.AI_CHANNEL_ID || '1434580719476277359';

/** Küfür/argo listesi */
const BAD_WORDS_TR = [
  'amk','aq','siktir','sikerim','oç','orospu','piç','yarrak','bok',
  'salak','aptal','gerizekalı','ibne','mal','kahpe','şerefsiz','it','yavşak'
];

// ---- yardımcılar ----
const clamp = (s = '', max = 5000) => (s.length > max ? s.slice(0, max) + '\n... (kısaltıldı)' : s);
const hasSwear = (s = '') => BAD_WORDS_TR.some(w => String(s).toLowerCase().includes(w));
function detectTone(text = '') {
  const t = String(text).toLowerCase();
  const hasInsult = BAD_WORDS_TR.some(w => t.includes(w));
  const manyExclaim = (t.match(/!/g) || []).length >= 2;
  const manyQuestion = (t.match(/\?/g) || []).length >= 3;
  const allCaps = /[A-ZÇĞİÖŞÜ]{4,}/.test(text) && text === text.toUpperCase();
  if (hasInsult || manyExclaim || manyQuestion || allCaps) return 'sert';
  if (/\b(lütfen|rica|teşekkür|tesekkur|pls|please)\b/i.test(t)) return 'nazik';
  return 'notr';
}

// ---- basit session (kanal+user) ----
const sessions = new Map(); // key: channelId:userId
const TTL_MS = 15 * 60 * 1000;
const keyFor = (m) => `${m.channel.id}:${m.author.id}`;
function gcSessions() {
  const now = Date.now();
  for (const [k, s] of sessions) {
    if (now - (s.lastAt || 0) > TTL_MS) sessions.delete(k);
  }
}

/** Yanlış kanalda uyarı metni */
function wrongChannelReply(message) {
  const target = `<#${ALLOWED_CHANNEL_ID}>`;
  return message.reply(`Bu komut sadece ${target} kanalında kullanılabilir.`);
}

module.exports = {
  name: 'soru',
  description: 'AI ile sohbet et (örn: .soru Merhaba!)',

  async execute(client, message, args) {
    // --- KANAL KİLİDİ ---
    if (message.channel.id !== ALLOWED_CHANNEL_ID) {
      return wrongChannelReply(message);
    }

      const prompt = args.join(' ').trim();
      if (!prompt) {
        return message.reply({
          embeds: [new EmbedBuilder()
            .setColor(0xFEE75C) // Discord yellow (yumuşak sarı)
            .setTitle('Soru Komutu')
            .setDescription('Lütfen bir soru yaz.\n\n**Örnek:**\n`.soru Bugün nasılsın?`\n`.soru Discord botları hakkında bilgi ver`')
            .setFooter({ text: 'AI ile sohbet etmek için bu komutu kullanabilirsiniz' })
            .setTimestamp()
          ]
        });
      }
      
      // Prompt uzunluk kontrolü
      if (prompt.length > 1000) {
        return message.reply('❌ Soru çok uzun! Maksimum 1000 karakter kullanabilirsiniz.');
      }

    gcSessions();

    const tone = detectTone(prompt);
    const swearPref = hasSwear(prompt) ? 'on' : (process.env.AI_SWEAR || 'auto').toLowerCase();

    const k = keyFor(message);
    const sess = sessions.get(k) || { history: [], lastBotMsgId: null, lastAt: 0 };

    try {
      await message.channel.sendTyping();
      const res = await askAI(prompt, {
        style: tone,
        swear: swearPref,
        history: sess.history,
        lang: 'tr'
      });

      const text = res?.text || 'AI boş cevap döndürdü.';
      const out = clamp(
        text
          .replace(/@everyone/gi, '@every­one')
          .replace(/@here/gi, '@he­re')
          .replace(/<@&\d+>/g, '@rol')
      );

      const botMsg = await message.reply(out);

      const newHist = [
        ...sess.history,
        { role: 'user', content: prompt },
        { role: 'assistant', content: out }
      ].slice(-8);

      sessions.set(k, { history: newHist, lastBotMsgId: botMsg.id, lastAt: Date.now() });
    } catch (err) {
      const logger = require('../../utils/logger');
      logger.error('AI error', err, client);
      
      // Daha kullanıcı dostu hata mesajı
      const errorMsg = err.message || 'Bilinmeyen hata';
      const isTimeout = errorMsg.includes('timeout') || errorMsg.includes('ETIMEDOUT');
      const isRateLimit = errorMsg.includes('rate limit') || errorMsg.includes('429');
      
      let userMsg = 'AI isteği sırasında hata oluştu.';
      if (isTimeout) {
        userMsg = '⏱️ AI yanıt vermek için çok uzun sürdü. Lütfen daha sonra tekrar deneyin.';
      } else if (isRateLimit) {
        userMsg = '🚫 Çok fazla istek gönderildi. Lütfen birkaç saniye bekleyip tekrar deneyin.';
      } else {
        userMsg = `❌ AI hatası: ${errorMsg.substring(0, 200)}`;
      }
      
      await message.reply(userMsg).catch(() => {});
    }
  },

  /** Reply ile sohbeti sürdürme (SADECE İZİNLİ KANALDA) */
  registerReplyListener(client) {
    // Zaten listener kayıtlıysa tekrar kaydetme
    if (client._soruReplyListenerRegistered) return;
    client._soruReplyListenerRegistered = true;
    
    client.on(Events.MessageCreate, async (msg) => {
      try {
        if (msg.author.bot) return;

        // --- KANAL KİLİDİ ---
        if (msg.channel.id !== ALLOWED_CHANNEL_ID) return;

        // Botun son mesajına reply mı?
        const refId = msg.reference?.messageId;
        if (!refId) return;

        const k = `${msg.channel.id}:${msg.author.id}`;
        const sess = sessions.get(k);
        if (!sess) return;
        if (sess.lastBotMsgId !== refId) return;

        if (Date.now() - (sess.lastAt || 0) > TTL_MS) { sessions.delete(k); return; }

        const prompt = msg.content?.trim() || '';
        if (!prompt) return;

        const tone = detectTone(prompt);
        const swearPref = hasSwear(prompt) ? 'on' : (process.env.AI_SWEAR || 'auto').toLowerCase();

        await msg.channel.sendTyping();
        const res = await askAI(prompt, {
          style: tone,
          swear: swearPref,
          history: sess.history,
          lang: 'tr'
        });

        const out = clamp(
          (res?.text || '')
            .replace(/@everyone/gi, '@every­one')
            .replace(/@here/gi, '@he­re')
            .replace(/<@&\d+>/g, '@rol')
        );
        const botMsg = await msg.reply(out);

        const newHist = [
          ...sess.history,
          { role: 'user', content: prompt },
          { role: 'assistant', content: out }
        ].slice(-8);

        sessions.set(k, { history: newHist, lastBotMsgId: botMsg.id, lastAt: Date.now() });
      } catch (e) {
        const logger = require('../../utils/logger');
        logger.error('AI thread error', e, client);
      }
    });
  }
};
