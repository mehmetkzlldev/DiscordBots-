// src/utils/rateLimiter.js
/**
 * @fileoverview Rate limiting utility - Komut ve kullanıcı bazlı rate limiting
 * @module utils/rateLimiter
 */

const cache = require('./cache');

/**
 * Rate limiter sınıfı
 */
class RateLimiter {
  constructor() {
    this.limits = new Map(); // key -> { count, resetAt }
  }

  /**
   * Rate limit kontrolü
   * @param {string} key - Rate limit anahtarı (örn: "userId:commandName")
   * @param {number} maxRequests - Maksimum istek sayısı
   * @param {number} windowMs - Zaman penceresi (milisaniye)
   * @returns {{ allowed: boolean, remaining: number, resetAt: number }}
   */
  check(key, maxRequests, windowMs) {
    const now = Date.now();
    const cached = cache.get(`ratelimit:${key}`);
    
    if (!cached) {
      // İlk istek
      const resetAt = now + windowMs;
      cache.set(`ratelimit:${key}`, { count: 1, resetAt }, windowMs);
      return {
        allowed: true,
        remaining: maxRequests - 1,
        resetAt,
      };
    }

    // Süre dolmuş mu?
    if (now > cached.resetAt) {
      const resetAt = now + windowMs;
      cache.set(`ratelimit:${key}`, { count: 1, resetAt }, windowMs);
      return {
        allowed: true,
        remaining: maxRequests - 1,
        resetAt,
      };
    }

    // Limit aşıldı mı?
    if (cached.count >= maxRequests) {
      return {
        allowed: false,
        remaining: 0,
        resetAt: cached.resetAt,
      };
    }

    // İsteği artır
    cached.count++;
    cache.set(`ratelimit:${key}`, cached, cached.resetAt - now);
    
    return {
      allowed: true,
      remaining: maxRequests - cached.count,
      resetAt: cached.resetAt,
    };
  }

  /**
   * Rate limit'i temizle
   * @param {string} key - Rate limit anahtarı
   */
  reset(key) {
    cache.delete(`ratelimit:${key}`);
  }
  
  /**
   * Pattern'e göre rate limit'leri temizle
   * @param {string|RegExp} pattern - Temizlenecek anahtarların pattern'i
   * @returns {number} Temizlenen kayıt sayısı
   */
  resetPattern(pattern) {
    return cache.deletePattern(`ratelimit:${pattern}`);
  }
  
  /**
   * Tüm rate limit'leri temizle
   * @returns {number} Temizlenen kayıt sayısı
   */
  resetAll() {
    return cache.deletePattern(/^ratelimit:/);
  }
  
  /**
   * Rate limit istatistikleri
   * @returns {Object} İstatistikler
   */
  getStats() {
    const cacheStats = cache.getStats();
    return {
      totalKeys: cacheStats.size,
      ...cacheStats
    };
  }

  /**
   * Kullanıcı bazlı rate limit kontrolü
   * @param {string} userId - Kullanıcı ID
   * @param {string} commandName - Komut adı
   * @param {number} maxRequests - Maksimum istek sayısı
   * @param {number} windowMs - Zaman penceresi
   * @returns {{ allowed: boolean, remaining: number, resetAt: number }}
   */
  checkUser(userId, commandName, maxRequests = 5, windowMs = 10000) {
    return this.check(`${userId}:${commandName}`, maxRequests, windowMs);
  }

  /**
   * Guild bazlı rate limit kontrolü
   * @param {string} guildId - Guild ID
   * @param {string} action - Eylem adı
   * @param {number} maxRequests - Maksimum istek sayısı
   * @param {number} windowMs - Zaman penceresi
   * @returns {{ allowed: boolean, remaining: number, resetAt: number }}
   */
  checkGuild(guildId, action, maxRequests = 10, windowMs = 60000) {
    return this.check(`guild:${guildId}:${action}`, maxRequests, windowMs);
  }
}

// Singleton instance
const rateLimiter = new RateLimiter();

module.exports = rateLimiter;

