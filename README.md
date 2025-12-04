# 🛡️ Kızıl Bot - Production-Ready Discord Bot

Profesyonel, stabil ve ölçeklenebilir Discord bot çözümü. Guard sistemleri, moderasyon araçları, istatistikler ve AI entegrasyonu ile donatılmıştır.

## ✨ Özellikler

### 🛡️ Güvenlik & Guard Sistemleri
- **Anti-Raid Protection**: Otomatik raid tespiti ve koruma
- **Rate Limiting**: Komut ve eylem spam koruması
- **Enhanced Guard**: Gelişmiş güvenlik katmanları
- **Voice Guard**: Ses kanalı koruma sistemi
- **Auto-Role & Captcha**: Otomatik rol verme ve doğrulama
- **Suspicious Account Detection**: Şüpheli hesap tespiti

### ⚙️ Moderasyon Araçları
- **Ban/Kick/Mute**: Gelişmiş moderasyon komutları
- **Warn System**: Uyarı sistemi
- **Clear/Purge**: Toplu mesaj silme
- **Role Management**: Rol yönetim araçları
- **Channel Management**: Kanal yönetimi

### 📊 İstatistikler & Analitik
- **Guild Statistics**: Sunucu istatistikleri
- **Command Tracking**: Komut kullanım takibi
- **Voice Activity**: Ses aktivite takibi
- **Member Analytics**: Üye analitikleri

### 🎵 Ses Sistemi
- **YouTube Playback**: YouTube video çalma
- **Voice Connections**: Kalıcı ses bağlantıları
- **Voice Warnings**: Ses kanalı uyarı sistemi

### 🤖 AI Entegrasyonu
- **Groq AI**: AI destekli mesaj analizi
- **Smart Responses**: Akıllı yanıtlar
- **Content Filtering**: İçerik filtreleme

### 💾 Backup & Restore
- **Automatic Backups**: Otomatik yedekleme
- **Guild Restoration**: Sunucu geri yükleme
- **Role/Channel Snapshots**: Rol ve kanal anlık görüntüleri

## 🚀 Kurulum

### Gereksinimler
- Node.js >= 18.17.0
- MongoDB (Opsiyonel - bazı özellikler için)
- PM2 (Production için önerilir)

### Adım 1: Bağımlılıkları Yükleyin

```bash
npm install
```

### Adım 2: Ortam Değişkenlerini Ayarlayın

`.env` dosyası oluşturun:

```env
# Discord Bot Token (ZORUNLU)
TOKEN=your_discord_bot_token

# Bot Owner ID (ZORUNLU)
BOT_OWNER_ID=your_user_id

# MongoDB URI (Opsiyonel)
MONGODB_URI=mongodb://localhost:27017/kizilotesi

# Prefix (Varsayılan: .)
PREFIX=.

# AI Configuration (Opsiyonel)
GROQ_API_KEY=your_groq_api_key
AI_CHANNEL_ID=channel_id_for_ai_commands

# Log Channels (Opsiyonel - Discord Channel IDs)
LOG_GUARD_LOG=channel_id
LOG_BOT_LOG=channel_id
LOG_ERROR_LOG=channel_id

# Production Settings
NODE_ENV=production
ENABLE_HEALTH=1
HEALTH_PORT=3001
ENABLE_METRICS=1
METRICS_PORT=9100
```

### Adım 3: Botu Başlatın

**Development:**
```bash
npm run dev
```

**Production (PM2):**
```bash
npm run pm2:start
```

**PM2 Komutları:**
```bash
# Durum kontrolü
pm2 status

# Logları izle
pm2 logs kizilotesi-bot

# Yeniden başlat
pm2 restart kizilotesi-bot

# Durdur
pm2 stop kizilotesi-bot
```

## 📁 Proje Yapısı

```
src/
├── commands/          # Bot komutları
│   ├── fun/          # Eğlence komutları
│   ├── moderasyon/   # Moderasyon komutları
│   └── owner/        # Bot sahibi komutları
├── events/           # Discord event handler'ları
├── guard/            # Güvenlik sistemleri
├── services/         # Servisler (stats, backup, ai)
├── db/               # Veritabanı modelleri
├── handlers/         # Komut ve event yükleyicileri
├── config/           # Yapılandırma dosyaları
└── utils/            # Yardımcı fonksiyonlar
```

## 🔧 Yapılandırma

### Discord Intents

Bot'un çalışması için gerekli intents:
- `Guilds`
- `GuildMembers`
- `GuildMessages`
- `MessageContent`
- `GuildVoiceStates`

Discord Developer Portal'dan botunuza bu intents'leri verdiğinizden emin olun.

### Guard Sistemleri

Guard sistemleri `src/config/constants.js` dosyasından yapılandırılabilir:

- Rate limit ayarları
- Ceza modları (role/ban/timeout)
- Güvenlik seviyeleri
- Korumalı kullanıcılar

## 📝 Komutlar

### Fun Komutları
- `.help` - Komut listesi
- `.ping` - Bot gecikme süresi
- `.avatar` - Kullanıcı avatarı
- `.meme` - Rastgele meme
- `.hug/kiss/slap` - Etkileşim komutları

### Moderasyon Komutları
- `.ban` - Kullanıcı yasaklama
- `.kick` - Kullanıcı atma
- `.mute` - Kullanıcı susturma
- `.warn` - Uyarı verme
- `.clear` - Mesaj temizleme
- `.stats` - Sunucu istatistikleri

### Owner Komutları
- `.guildsil` - Sunucu silme (onaylı)
- `.kanallarısil` - Tüm kanalları silme
- `.rollerisil` - Tüm rolleri silme

## 🛠️ Geliştirme

### Hot Reload

Development modunda hot reload aktif:

```bash
# Komutlar için
COMMANDS_WATCH=1 npm run dev

# Eventler için
EVENTS_WATCH=1 npm run dev
```

### Linting & Formatting

```bash
# Lint kontrolü
npm run lint

# Kod formatlama
npm run format
```

## 🔒 Güvenlik

- ✅ Input validation
- ✅ Rate limiting
- ✅ Permission checks
- ✅ Sanitization
- ✅ Error handling
- ✅ Memory leak prevention

## 📊 Monitoring

### Health Check
```
GET http://localhost:3001/health
```

### Metrics (Prometheus)
```
GET http://localhost:9100/metrics
```

## 🐛 Sorun Giderme

### Bot Başlamıyor
1. `.env` dosyasını kontrol edin
2. `TOKEN` ve `BOT_OWNER_ID` ayarlı mı?
3. Node.js versiyonu >= 18.17.0 mı?

### MongoDB Bağlantı Hatası
- MongoDB opsiyoneldir, bot DB olmadan da çalışır
- Bazı özellikler (web panel, veritabanı bağımlı guardlar) sınırlı olabilir

### Komutlar Çalışmıyor
1. Bot'un gerekli izinleri var mı?
2. Intents doğru ayarlanmış mı?
3. Log kanalları doğru mu?

## 📄 Lisans

Bu proje ticari kullanım için hazırlanmıştır.

## 🤝 Destek

Sorunlar için issue açabilir veya doğrudan iletişime geçebilirsiniz.

---

**Not**: Production ortamında kullanmadan önce tüm yapılandırmaları gözden geçirin ve test edin.
