// src/services/welcomeCard.js
const { createCanvas, loadImage } = require('canvas');
const logger = require('../utils/logger');

// Cache için basit bir Map (avatar ve kart cache)
const cardCache = new Map();
const CACHE_TTL = 5 * 60 * 1000; // 5 dakika

/**
 * Canvas ile profesyonel hoşgeldin kartı oluştur (geliştirilmiş ve zenginleştirilmiş)
 * @param {GuildMember} member - Üye
 * @param {Object} options - Ek seçenekler
 * @param {string} options.theme - Tema ('default', 'dark', 'purple', 'blue', 'gold')
 * @param {boolean} options.showStats - İstatistikleri göster
 * @param {string} options.customMessage - Özel hoşgeldin mesajı
 * @returns {Buffer} - PNG buffer
 */
async function generateWelcomeCard(member, options = {}) {
  const startTime = Date.now();
  try {
    if (!member || !member.user || !member.guild) {
      throw new Error('Geçersiz member objesi');
    }

    // Cache kontrolü
    const cacheKey = `${member.user.id}_${member.guild.id}_${options.theme || 'default'}`;
    const cached = cardCache.get(cacheKey);
    if (cached && Date.now() - cached.timestamp < CACHE_TTL) {
      return cached.buffer;
    }

    const theme = options.theme || 'default';
    const showStats = options.showStats !== false;
    const customMessage = options.customMessage || null;

    const width = 1400;
    const height = 700;
    const canvas = createCanvas(width, height);
    const ctx = canvas.getContext('2d');

    // Anti-aliasing için
    ctx.antialias = 'default';
    ctx.textDrawingMode = 'path';

    // ===== TEMA RENKLERİ =====
    const themes = {
      default: {
        bg: ['rgba(15, 15, 35, 1)', 'rgba(20, 20, 40, 1)'],
        primary: ['#6366f1', '#8b5cf6', '#a78bfa'],
        glow: ['rgba(99, 102, 241, 0.05)', 'rgba(139, 92, 246, 0.03)'],
        accent: '#6366f1'
      },
      dark: {
        bg: ['rgba(10, 10, 10, 1)', 'rgba(20, 20, 20, 1)'],
        primary: ['#3b82f6', '#60a5fa', '#93c5fd'],
        glow: ['rgba(59, 130, 246, 0.05)', 'rgba(96, 165, 250, 0.03)'],
        accent: '#3b82f6'
      },
      purple: {
        bg: ['rgba(30, 20, 50, 1)', 'rgba(40, 25, 60, 1)'],
        primary: ['#a855f7', '#c084fc', '#d8b4fe'],
        glow: ['rgba(168, 85, 247, 0.05)', 'rgba(192, 132, 252, 0.03)'],
        accent: '#a855f7'
      },
      blue: {
        bg: ['rgba(15, 25, 45, 1)', 'rgba(25, 35, 55, 1)'],
        primary: ['#0ea5e9', '#38bdf8', '#7dd3fc'],
        glow: ['rgba(14, 165, 233, 0.05)', 'rgba(56, 189, 248, 0.03)'],
        accent: '#0ea5e9'
      },
      gold: {
        bg: ['rgba(30, 25, 15, 1)', 'rgba(40, 30, 20, 1)'],
        primary: ['#fbbf24', '#fcd34d', '#fde68a'],
        glow: ['rgba(251, 191, 36, 0.05)', 'rgba(252, 211, 77, 0.03)'],
        accent: '#fbbf24'
      }
    };

    const currentTheme = themes[theme] || themes.default;

    // ===== ARKAPLAN =====
    ctx.fillStyle = '#0a0a0a';
    ctx.fillRect(0, 0, width, height);

    const bgGradient = ctx.createLinearGradient(0, 0, width, height);
    bgGradient.addColorStop(0, currentTheme.bg[0]);
    bgGradient.addColorStop(1, currentTheme.bg[1]);
    ctx.fillStyle = bgGradient;
    ctx.fillRect(0, 0, width, height);

    // Geliştirilmiş dekoratif glow efektleri
    ctx.fillStyle = currentTheme.glow[0];
    ctx.beginPath();
    ctx.arc(width - 100, -100, 400, 0, Math.PI * 2);
    ctx.fill();

    ctx.fillStyle = currentTheme.glow[1];
    ctx.beginPath();
    ctx.arc(-50, height + 50, 350, 0, Math.PI * 2);
    ctx.fill();

    // Ek glow efektleri
    ctx.fillStyle = 'rgba(99, 102, 241, 0.02)';
    ctx.beginPath();
    ctx.arc(width / 2, height / 2, 500, 0, Math.PI * 2);
    ctx.fill();

    // Pattern overlay (opsiyonel)
    ctx.globalAlpha = 0.03;
    for (let i = 0; i < width; i += 50) {
      for (let j = 0; j < height; j += 50) {
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(i, j, 1, 1);
      }
    }
    ctx.globalAlpha = 1.0;

    // ===== ÇERÇEVE =====
    const frameX = 80;
    const frameY = 60;
    const frameWidth = width - 160;
    const frameHeight = height - 120;
    const cornerRadius = 20;

    // Çerçeve arka (geliştirilmiş gradient)
    const frameGradient = ctx.createLinearGradient(frameX, frameY, frameX, frameY + frameHeight);
    frameGradient.addColorStop(0, 'rgba(30, 30, 60, 0.95)');
    frameGradient.addColorStop(0.5, 'rgba(25, 25, 50, 0.9)');
    frameGradient.addColorStop(1, 'rgba(20, 20, 40, 0.95)');
    ctx.fillStyle = frameGradient;
    roundRect(ctx, frameX, frameY, frameWidth, frameHeight, cornerRadius);
    ctx.fill();

    // Çerçeve border (geliştirilmiş gradient)
    const borderGradient = ctx.createLinearGradient(frameX, frameY, frameX + frameWidth, frameY + frameHeight);
    borderGradient.addColorStop(0, currentTheme.primary[0]);
    borderGradient.addColorStop(0.3, currentTheme.primary[1]);
    borderGradient.addColorStop(0.6, currentTheme.primary[2]);
    borderGradient.addColorStop(1, currentTheme.primary[0]);
    ctx.strokeStyle = borderGradient;
    ctx.lineWidth = 3;
    roundRect(ctx, frameX, frameY, frameWidth, frameHeight, cornerRadius);
    ctx.stroke();

    // İç glow efekti
    ctx.shadowColor = currentTheme.accent;
    ctx.shadowBlur = 20;
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.1)';
    ctx.lineWidth = 1;
    roundRect(ctx, frameX + 2, frameY + 2, frameWidth - 4, frameHeight - 4, cornerRadius - 2);
    ctx.stroke();
    ctx.shadowColor = 'transparent';

    // ===== ORTADA: BAŞLIK VE USERNAME =====
    const centerX = frameX + frameWidth / 2;
    const topTextY = frameY + 120;

    // "HOŞ GELDİNİZ" başlığı (merkezde, üst - geliştirilmiş)
    ctx.font = 'bold 56px "Segoe UI", Arial, sans-serif';
    ctx.textAlign = 'center';
    
    // Başlık shadow
    ctx.shadowColor = 'rgba(0, 0, 0, 0.5)';
    ctx.shadowBlur = 10;
    ctx.shadowOffsetX = 0;
    ctx.shadowOffsetY = 2;
    ctx.fillStyle = '#ffffff';
    ctx.fillText('HOŞ GELDİNİZ', centerX, topTextY);
    ctx.shadowColor = 'transparent';

    // USERNAME (merkezde, gradient - geliştirilmiş)
    const username = member.user.username.length > 20 
      ? member.user.username.substring(0, 20).toUpperCase() + '...'
      : member.user.username.toUpperCase();
    
    ctx.font = 'bold 52px "Segoe UI", Arial, sans-serif';
    const nameGradient = ctx.createLinearGradient(centerX - 250, topTextY + 40, centerX + 250, topTextY + 90);
    nameGradient.addColorStop(0, currentTheme.primary[0]);
    nameGradient.addColorStop(0.5, currentTheme.primary[1]);
    nameGradient.addColorStop(1, currentTheme.primary[2]);
    ctx.fillStyle = nameGradient;
    
    // Username shadow
    ctx.shadowColor = currentTheme.accent;
    ctx.shadowBlur = 15;
    ctx.fillText(username, centerX, topTextY + 75);
    ctx.shadowColor = 'transparent';

    // Özel mesaj varsa göster
    if (customMessage) {
      ctx.font = 'italic 20px "Segoe UI", Arial, sans-serif';
      ctx.fillStyle = 'rgba(255, 255, 255, 0.7)';
      ctx.fillText(`"${customMessage}"`, centerX, topTextY + 110);
    }

    // ===== SOL TARAF: METIN BİLGİLER (GELİŞTİRİLMİŞ) =====
    const leftTextX = frameX + 80;
    const textStartY = frameY + 220;
    let currentY = textStartY;

    // Info label style
    ctx.font = 'bold 14px "Segoe UI", Arial, sans-serif';
    ctx.fillStyle = currentTheme.accent;
    ctx.textAlign = 'left';

    // Üye Bilgisi (geliştirilmiş)
    ctx.fillText('◆ ÜYE BİLGİSİ', leftTextX, currentY);
    ctx.font = '18px "Segoe UI", Arial, sans-serif';
    ctx.fillStyle = 'rgba(255, 255, 255, 0.9)';
    const tag = member.user.tag.length > 25 ? member.user.tag.substring(0, 22) + '...' : member.user.tag;
    ctx.fillText(tag, leftTextX, currentY + 28);
    currentY += 60;

    // Kullanıcı ID (geliştirilmiş)
    ctx.font = 'bold 14px "Segoe UI", Arial, sans-serif';
    ctx.fillStyle = currentTheme.accent;
    ctx.fillText('◆ KULLANICI ID', leftTextX, currentY);
    ctx.font = '14px "Segoe UI", Arial, sans-serif';
    ctx.fillStyle = 'rgba(255, 255, 255, 0.7)';
    ctx.fillText(member.user.id, leftTextX, currentY + 25);
    currentY += 60;

    // Hesap Yaşı (yeni)
    const accountAge = Math.floor((Date.now() - member.user.createdTimestamp) / (1000 * 60 * 60 * 24));
    ctx.font = 'bold 14px "Segoe UI", Arial, sans-serif';
    ctx.fillStyle = currentTheme.accent;
    ctx.fillText('◆ HESAP YAŞI', leftTextX, currentY);
    ctx.font = '16px "Segoe UI", Arial, sans-serif';
    ctx.fillStyle = 'rgba(255, 255, 255, 0.85)';
    ctx.fillText(`${accountAge} gün`, leftTextX, currentY + 28);
    currentY += 60;

    // Sunucuya Katılma Sırası (yeni - eğer mümkünse)
    if (showStats) {
      const joinOrder = member.guild.memberCount;
      ctx.font = 'bold 14px "Segoe UI", Arial, sans-serif';
      ctx.fillStyle = currentTheme.accent;
      ctx.fillText('◆ KATILMA SIRASI', leftTextX, currentY);
      ctx.font = '16px "Segoe UI", Arial, sans-serif';
      ctx.fillStyle = 'rgba(255, 255, 255, 0.85)';
      ctx.fillText(`#${joinOrder.toLocaleString('tr-TR')}`, leftTextX, currentY + 28);
    }

    // ===== SAĞ TARAF: AVATAR (BÜYÜK - GELİŞTİRİLMİŞ) =====
    const avatarRadius = 130;
    const avatarX = frameX + frameWidth - 150;
    const avatarY = frameY + frameHeight / 2 + 20;

    try {
      const avatarURL = member.user.displayAvatarURL({ extension: 'png', size: 512 });
      const img = await loadImage(avatarURL);

      // Avatar arka halka (geliştirilmiş gradient)
      const ringGradient = ctx.createRadialGradient(avatarX, avatarY, avatarRadius, avatarX, avatarY, avatarRadius + 15);
      ringGradient.addColorStop(0, currentTheme.primary[0]);
      ringGradient.addColorStop(0.4, currentTheme.primary[1]);
      ringGradient.addColorStop(0.8, currentTheme.primary[2]);
      ringGradient.addColorStop(1, currentTheme.primary[0] + '80');
      ctx.fillStyle = ringGradient;
      ctx.beginPath();
      ctx.arc(avatarX, avatarY, avatarRadius + 15, 0, Math.PI * 2);
      ctx.fill();

      // İkinci halka (beyaz)
      ctx.fillStyle = '#ffffff';
      ctx.beginPath();
      ctx.arc(avatarX, avatarY, avatarRadius + 8, 0, Math.PI * 2);
      ctx.fill();

      // Üçüncü halka (iç)
      ctx.fillStyle = 'rgba(255, 255, 255, 0.3)';
      ctx.beginPath();
      ctx.arc(avatarX, avatarY, avatarRadius + 4, 0, Math.PI * 2);
      ctx.fill();

      // Avatar image (geliştirilmiş)
      ctx.save();
      ctx.beginPath();
      ctx.arc(avatarX, avatarY, avatarRadius, 0, Math.PI * 2);
      ctx.clip();
      
      // Avatar'a hafif glow efekti
      ctx.shadowColor = currentTheme.accent;
      ctx.shadowBlur = 20;
      ctx.drawImage(img, avatarX - avatarRadius, avatarY - avatarRadius, avatarRadius * 2, avatarRadius * 2);
      ctx.restore();
      ctx.shadowColor = 'transparent';

      // Dış glow (geliştirilmiş)
      ctx.shadowColor = currentTheme.accent;
      ctx.shadowBlur = 40;
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.2)';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.arc(avatarX, avatarY, avatarRadius + 20, 0, Math.PI * 2);
      ctx.stroke();
      ctx.shadowColor = 'transparent';

      // Badge gösterimi (bot, nitro, vb.) - eğer varsa
      if (member.user.bot) {
        ctx.fillStyle = currentTheme.primary[0];
        ctx.beginPath();
        ctx.arc(avatarX + avatarRadius - 25, avatarY - avatarRadius + 25, 18, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = '#ffffff';
        ctx.font = 'bold 14px "Segoe UI", Arial, sans-serif';
        ctx.textAlign = 'center';
        ctx.fillText('B', avatarX + avatarRadius - 25, avatarY - avatarRadius + 30);
        ctx.textAlign = 'left';
      }
    } catch (e) {
      logger.warn('WelcomeCard:Avatar', `Avatar yüklenemedi: ${e.message}`, null);
      // Fallback avatar
      ctx.fillStyle = currentTheme.primary[0] + '40';
      ctx.beginPath();
      ctx.arc(avatarX, avatarY, avatarRadius, 0, Math.PI * 2);
      ctx.fill();
      
      // Fallback text
      ctx.fillStyle = '#ffffff';
      ctx.font = 'bold 48px "Segoe UI", Arial, sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText(member.user.username.charAt(0).toUpperCase(), avatarX, avatarY + 15);
      ctx.textAlign = 'left';
    }

    // ===== ALT BÖLÜM: 4 FIELD YATAY (GELİŞTİRİLMİŞ) =====
    const fieldY = frameY + frameHeight - 100;
    const fieldLabelY = fieldY;
    const fieldValueY = fieldY + 28;
    const fieldSpacing = 280;

    // Separator line (geliştirilmiş)
    const separatorGradient = ctx.createLinearGradient(leftTextX, fieldY - 25, frameX + frameWidth - 80, fieldY - 25);
    separatorGradient.addColorStop(0, 'transparent');
    separatorGradient.addColorStop(0.5, currentTheme.accent + '80');
    separatorGradient.addColorStop(1, 'transparent');
    ctx.strokeStyle = separatorGradient;
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(leftTextX, fieldY - 25);
    ctx.lineTo(frameX + frameWidth - 80, fieldY - 25);
    ctx.stroke();

    // Field 1: Katılma Tarihi (geliştirilmiş)
    ctx.font = 'bold 13px "Segoe UI", Arial, sans-serif';
    ctx.fillStyle = currentTheme.accent;
    ctx.textAlign = 'left';
    ctx.fillText('◆ KATILMA TARİHİ', leftTextX, fieldLabelY);
    const now = new Date();
    const date = now.toLocaleDateString('tr-TR', { 
      day: '2-digit', 
      month: 'long', 
      year: 'numeric' 
    });
    const time = now.toLocaleTimeString('tr-TR', { hour: '2-digit', minute: '2-digit' });
    ctx.font = '16px "Segoe UI", Arial, sans-serif';
    ctx.fillStyle = 'rgba(255, 255, 255, 0.9)';
    ctx.fillText(date, leftTextX, fieldValueY);
    ctx.font = '13px "Segoe UI", Arial, sans-serif';
    ctx.fillStyle = 'rgba(255, 255, 255, 0.6)';
    ctx.fillText(time, leftTextX, fieldValueY + 22);

    // Field 2: Gün adı (geliştirilmiş)
    const dayName = now.toLocaleDateString('tr-TR', { weekday: 'long' });
    ctx.font = 'bold 13px "Segoe UI", Arial, sans-serif';
    ctx.fillStyle = currentTheme.accent;
    ctx.fillText('◆ GÜN', leftTextX + fieldSpacing, fieldLabelY);
    ctx.font = '16px "Segoe UI", Arial, sans-serif';
    ctx.fillStyle = 'rgba(255, 255, 255, 0.9)';
    ctx.fillText(dayName.charAt(0).toUpperCase() + dayName.slice(1), leftTextX + fieldSpacing, fieldValueY);

    // Field 3: Toplam Üyeler (geliştirilmiş)
    ctx.font = 'bold 13px "Segoe UI", Arial, sans-serif';
    ctx.fillStyle = currentTheme.accent;
    ctx.fillText('◆ TOPLAM ÜYELER', leftTextX + fieldSpacing * 2, fieldLabelY);
    ctx.font = '16px "Segoe UI", Arial, sans-serif';
    ctx.fillStyle = 'rgba(255, 255, 255, 0.9)';
    const memberCount = member.guild.memberCount.toLocaleString('tr-TR');
    ctx.fillText(`${memberCount} üye`, leftTextX + fieldSpacing * 2, fieldValueY);

    // Field 4: Sunucu Boost Seviyesi (yeni - eğer varsa)
    if (member.guild.premiumTier > 0) {
      ctx.font = 'bold 13px "Segoe UI", Arial, sans-serif';
      ctx.fillStyle = currentTheme.accent;
      ctx.fillText('◆ BOOST SEVİYESİ', leftTextX + fieldSpacing * 3, fieldLabelY);
      ctx.font = '16px "Segoe UI", Arial, sans-serif';
      ctx.fillStyle = '#f47fff';
      ctx.fillText(`Seviye ${member.guild.premiumTier}`, leftTextX + fieldSpacing * 3, fieldValueY);
    }

    // ===== ÇOK ALT: SUNUCU ADI VE İKON (GELİŞTİRİLMİŞ) =====
    const bottomY = fieldValueY + 50;
    
    // Sunucu ikonu (eğer varsa)
    try {
      const iconURL = member.guild.iconURL({ extension: 'png', size: 64 });
      if (iconURL) {
        const iconImg = await loadImage(iconURL);
        const iconSize = 32;
        ctx.save();
        ctx.beginPath();
        ctx.arc(leftTextX + iconSize / 2, bottomY + iconSize / 2, iconSize / 2, 0, Math.PI * 2);
        ctx.clip();
        ctx.drawImage(iconImg, leftTextX, bottomY, iconSize, iconSize);
        ctx.restore();
      }
    } catch (e) {
      // İkon yüklenemezse atla
    }

    // Sunucu adı (geliştirilmiş)
    ctx.font = 'bold 16px "Segoe UI", Arial, sans-serif';
    ctx.fillStyle = currentTheme.accent;
    ctx.textAlign = 'left';
    const guildName = member.guild.name.length > 30 ? member.guild.name.substring(0, 27) + '...' : member.guild.name;
    ctx.fillText(guildName, leftTextX + 40, bottomY + 20);

    // Footer text
    ctx.font = '12px "Segoe UI", Arial, sans-serif';
    ctx.fillStyle = 'rgba(255, 255, 255, 0.4)';
    ctx.textAlign = 'right';
    ctx.fillText('Hoş geldiniz!', frameX + frameWidth - 80, bottomY + 20);

    // Buffer oluştur
    const buffer = canvas.toBuffer('image/png');
    
    // Cache'e ekle
    cardCache.set(cacheKey, { buffer, timestamp: Date.now() });
    
    // Eski cache'leri temizle (5 dakikadan eski)
    const cacheCleanupTime = Date.now();
    for (const [key, value] of cardCache.entries()) {
      if (cacheCleanupTime - value.timestamp > CACHE_TTL) {
        cardCache.delete(key);
      }
    }

    const duration = ((Date.now() - startTime) / 1000).toFixed(2);
    logger.info('WelcomeCard:Generate', `Kart oluşturuldu: ${member.user.tag} (${duration}s)`, null);

    return buffer;
  } catch (error) {
    logger.error('WelcomeCard:Generate', `Welcome card oluşturulurken hata: ${error.message}`, null);
    throw error;
  }
}

// Yuvarlatılmış köşeli dikdörtgen
function roundRect(ctx, x, y, w, h, r) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.lineTo(x + w - r, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + r);
  ctx.lineTo(x + w, y + h - r);
  ctx.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
  ctx.lineTo(x + r, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - r);
  ctx.lineTo(x, y + r);
  ctx.quadraticCurveTo(x, y, x + r, y);
  ctx.closePath();
}

module.exports = { generateWelcomeCard };

