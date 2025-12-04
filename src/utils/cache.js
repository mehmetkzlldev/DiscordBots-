// src/utils/cache.js
/**
 * In-memory cache sistemi
 * TTL (Time To Live) desteği ile otomatik temizleme
 * @module utils/cache
 */

/**
 * @typedef {Object} CacheEntry
 * @property {*} value - Cache'lenmiş değer
 * @property {number} expiresAt - Son kullanma zamanı (timestamp)
 * @property {number} createdAt - Oluşturulma zamanı (timestamp)
 */

class CacheManager {
  constructor() {
    /** @type {Map<string, CacheEntry>} */
    this.cache = new Map();
    this.cleanupInterval = null;
    this.stats = {
      hits: 0,
      misses: 0,
      sets: 0,
      deletes: 0,
      clears: 0,
    };
    
    // Her 5 dakikada bir eski kayıtları temizle
    this.startCleanup();
  }

  /**
   * Cache'e değer ekle
   * @param {string} key - Cache anahtarı
   * @param {*} value - Cache'lenecek değer
   * @param {number} [ttlMs=0] - TTL (milisaniye), 0 = süresiz
   * @returns {boolean} Başarılı mı?
   */
  set(key, value, ttlMs = 0) {
    if (!key || typeof key !== 'string') return false;
    
    const now = Date.now();
    const expiresAt = ttlMs > 0 ? now + ttlMs : Infinity;
    
    this.cache.set(key, {
      value,
      expiresAt,
      createdAt: now,
      ttlMs,
    });
    
    this.stats.sets++;
    return true;
  }

  /**
   * Cache'den değer al
   * @param {string} key - Cache anahtarı
   * @returns {*|null} Cache'lenmiş değer veya null
   */
  get(key) {
    if (!key || typeof key !== 'string') return null;
    
    const entry = this.cache.get(key);
    if (!entry) {
      this.stats.misses++;
      return null;
    }
    
    // TTL kontrolü
    if (Date.now() > entry.expiresAt) {
      this.cache.delete(key);
      this.stats.misses++;
      return null;
    }
    
    this.stats.hits++;
    return entry.value;
  }

  /**
   * Cache'den değer al veya fonksiyon çalıştır
   * @param {string} key - Cache anahtarı
   * @param {Function} fn - Cache miss durumunda çalışacak fonksiyon
   * @param {number} [ttlMs=0] - TTL (milisaniye)
   * @returns {Promise<*>} Cache'lenmiş veya yeni değer
   */
  async getOrSet(key, fn, ttlMs = 0) {
    if (!key || typeof key !== 'string') {
      // Key geçersizse direkt fonksiyonu çalıştır
      return await fn();
    }
    
    const cached = this.get(key);
    if (cached !== null) return cached;
    
    try {
      const value = await fn();
      this.set(key, value, ttlMs);
      return value;
    } catch (error) {
      // Fonksiyon hatası durumunda cache'e yazma
      throw error;
    }
  }
  
  /**
   * Cache'den değer al veya fonksiyon çalıştır (sync versiyon)
   * @param {string} key - Cache anahtarı
   * @param {Function} fn - Cache miss durumunda çalışacak fonksiyon
   * @param {number} [ttlMs=0] - TTL (milisaniye)
   * @returns {*} Cache'lenmiş veya yeni değer
   */
  getOrSetSync(key, fn, ttlMs = 0) {
    if (!key || typeof key !== 'string') {
      return fn();
    }
    
    const cached = this.get(key);
    if (cached !== null) return cached;
    
    try {
      const value = fn();
      this.set(key, value, ttlMs);
      return value;
    } catch (error) {
      throw error;
    }
  }

  /**
   * Cache'den değer sil
   * @param {string} key - Cache anahtarı
   * @returns {boolean} Başarılı mı?
   */
  delete(key) {
    const deleted = this.cache.delete(key);
    if (deleted) this.stats.deletes++;
    return deleted;
  }

  /**
   * Pattern'e göre cache'den değer sil
   * @param {string|RegExp} pattern - Silinecek anahtarların pattern'i
   * @returns {number} Silinen kayıt sayısı
   */
  deletePattern(pattern) {
    let count = 0;
    const regex = pattern instanceof RegExp ? pattern : new RegExp(pattern);
    
    for (const key of this.cache.keys()) {
      if (regex.test(key)) {
        this.cache.delete(key);
        count++;
      }
    }
    
    this.stats.deletes += count;
    return count;
  }

  /**
   * Tüm cache'i temizle
   * @returns {number} Temizlenen kayıt sayısı
   */
  clear() {
    const size = this.cache.size;
    this.cache.clear();
    this.stats.clears++;
    return size;
  }

  /**
   * Cache'de anahtar var mı?
   * @param {string} key - Cache anahtarı
   * @returns {boolean}
   */
  has(key) {
    const entry = this.cache.get(key);
    if (!entry) return false;
    
    // TTL kontrolü
    if (Date.now() > entry.expiresAt) {
      this.cache.delete(key);
      return false;
    }
    
    return true;
  }

  /**
   * Cache istatistikleri
   * @returns {Object} İstatistikler
   */
  getStats() {
    const total = this.stats.hits + this.stats.misses;
    const hitRate = total > 0 ? (this.stats.hits / total * 100).toFixed(2) : 0;
    
    // Süresi dolmuş kayıtları say
    const now = Date.now();
    let expiredCount = 0;
    for (const entry of this.cache.values()) {
      if (now > entry.expiresAt) expiredCount++;
    }
    
    return {
      ...this.stats,
      size: this.cache.size,
      expired: expiredCount,
      active: this.cache.size - expiredCount,
      hitRate: `${hitRate}%`,
      totalRequests: total,
    };
  }
  
  /**
   * Cache'i sıfırla (istatistikler dahil)
   */
  reset() {
    this.cache.clear();
    this.stats = {
      hits: 0,
      misses: 0,
      sets: 0,
      deletes: 0,
      clears: 0,
    };
  }

  /**
   * Süresi dolmuş kayıtları temizle
   * @returns {number} Temizlenen kayıt sayısı
   */
  cleanup() {
    const now = Date.now();
    let count = 0;
    
    for (const [key, entry] of this.cache.entries()) {
      if (now > entry.expiresAt) {
        this.cache.delete(key);
        count++;
      }
    }
    
    return count;
  }

  /**
   * Otomatik temizleme başlat
   * @private
   */
  startCleanup() {
    if (this.cleanupInterval) return;
    
    this.cleanupInterval = setInterval(() => {
      this.cleanup();
    }, 5 * 60 * 1000); // 5 dakika
  }

  /**
   * Otomatik temizlemeyi durdur
   */
  stopCleanup() {
    if (this.cleanupInterval) {
      clearInterval(this.cleanupInterval);
      this.cleanupInterval = null;
    }
  }

  /**
   * Cache boyutunu al
   * @returns {number} Cache boyutu
   */
  size() {
    return this.cache.size;
  }
}

// Singleton instance
const cacheManager = new CacheManager();

module.exports = cacheManager;

