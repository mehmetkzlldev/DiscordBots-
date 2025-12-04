// ecosystem.config.js
require('dotenv').config();

module.exports = {
  apps: [
    {
      name: "kizilotesi-bot",
      script: "src/index.js",

      // Çalışma modu
      instances: 1,              // istersen 2 yapıp cluster'a geçebilirsin (aşağıdaki not)
      exec_mode: "fork",
      watch: false,

      // Bellek politikaları
      node_args: "--max-old-space-size=1024", // V8 heap ~1GB hard limit
      max_memory_restart: "500M",             // RSS 500MB üstü → otomatik restart

      // Restart & kapatma davranışı
      autorestart: true,
      exp_backoff_restart_delay: 200,         // geri-çekilme ile yeniden dene
      kill_timeout: 10000,                    // 10sn içinde nazik kapan
      listen_timeout: 8000,
      wait_ready: false,                      // process.send('ready') kullanmıyorsan false

      // Loglar
      error_file: "./logs/error.log",
      out_file: "./logs/app.log",
      log_date_format: "HH:mm:ss",
      merge_logs: true,
      time: true,

      // Ortamlar
      env: { 
        NODE_ENV: "production",
      },
      env_development: { NODE_ENV: "development" }
    }
  ]
};
// Notlar:
// - Cluster modunda (instances > 1) bazı kütüphaneler (örneğin mongoose) 
//   paylaşılan bağlantı sorunları yaşayabilir. Eğer cluster kullanacaksan, 
//   bu tür kütüphanelerin her instance için ayrı bağlantı kurduğundan 
//   emin olmalısın.