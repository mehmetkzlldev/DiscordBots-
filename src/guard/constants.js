// src/guard/constants.js
module.exports = {
    // Her zaman korunacak kullanıcılar
    PROTECTED_USER_IDS: ['1322599455421104201'],  // örnek: ['123456789']

    // Koruma ayarları
    GUARD_SETTINGS: {
        alwaysProtect: true,     // protected users her zaman korunur
        bypassRateLimit: true,   // protected users için rate limit yok
        notifyOnAccess: false,   // protected user işlem yaparsa log at
        voiceProtection: {
            enabled: true,
            maxWarnings: 3,      // 3 uyarı hakkı
            timeoutMinutes: 10,  // timeout süresi
            actions: {
                disconnect: true, // sesteyse at
                warn: true,      // uyarı ver
                timeout: true    // 3 uyarıda timeout
            }
        }
    },

    // Log kanalları
    LOG_CHANNELS: {
        GUARD_LOG: '',   // Ana log kanalı ID'si
        VOICE_LOG: ''    // Ses olayları log kanalı ID'si
    }
};