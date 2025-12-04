// src/handlers/commandHandler.js
const fs = require('fs');
const path = require('path');
const logger = require('../utils/logger');
const { performance } = require('perf_hooks');

const commands = new Map();   // name -> command module
const aliases  = new Map();   // alias -> name

// Slash komutlarını toplamak için:
// { global: Map(name -> data), guild: Map(guildId -> Map(name -> data)) }
const slashRegistry = {
  global: new Map(),
  guild: new Map(),
};

// Komut istatistikleri
const commandStats = {
  totalExecutions: 0,
  totalErrors: 0,
  executionsByCommand: new Map(), // name -> { count, totalTime, errors, lastExecuted }
  executionsByCategory: new Map(), // category -> count
  loadTimes: new Map(), // file -> loadTimeMs
};

// Komut performans metrikleri
const performanceMetrics = {
  avgExecutionTime: new Map(), // name -> avgMs
  slowestCommands: [], // { name, time, timestamp }
  fastestCommands: [], // { name, time, timestamp }
};

const logInfo = (...m) => (logger?.info || console.log)(...m);
const logWarn = (...m) => (logger?.warn || console.warn)(...m);
const logErr  = (...m) => (logger?.error || console.error)(...m);

const VALID_EXTS = new Set(['.js', '.cjs', '.mjs']);

// Komut bağımlılıkları kontrolü
const dependencyCache = new Map(); // file -> { dependencies: [], missing: [] }

/** Fresh require (cache’i temizle) + ESM default normalizasyonu */
function requireFresh(file) {
  try { delete require.cache[require.resolve(file)]; } catch {}
  const mod = require(file);
  return mod && typeof mod === 'object' && 'default' in mod ? mod.default : mod;
}

/** Yürünebilir dosya mı? */
function isCommandFile(file) {
  return VALID_EXTS.has(path.extname(file).toLowerCase());
}

/** Komut dizinini derin gezen yardımcı */
function* walkDir(dir) {
  const entries = fs.readdirSync(dir, { withFileTypes: true });
  for (const e of entries) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) {
      yield* walkDir(p);
    } else if (e.isFile() && isCommandFile(e.name)) {
      yield p;
    }
  }
}

/** Bazı dosyaları/komutları atla */
function isSkippableCommand(fileName, mod) {
  const lower = fileName.toLowerCase();
  if (lower === 'botguard.js' || lower.includes('.spec.') || mod?.__skipCommand) return true;
  if (mod?.disabled === true) return true;
  if (process.env.NODE_ENV === 'production' && mod?.devOnly) return true;
  return false;
}

/** Komut modülünü normalize et (eksik/ESM varyasyonları için) */
function normalizeCommand(mod, file = null) {
  if (!mod || typeof mod !== 'object') return null;

  const name = typeof mod.name === 'string' ? mod.name.trim() : null;

  // PREFIX KOMUTLARI İÇİN:
  // execute yoksa eski tip run / messageRun isimlerini de destekle
  const rawExecute =
    (typeof mod.execute     === 'function' && mod.execute)     ||
    (typeof mod.run         === 'function' && mod.run)         ||
    (typeof mod.messageRun  === 'function' && mod.messageRun)  ||
    null;

  // SLASH KOMUTLARI İÇİN:
  // slashExecute yoksa interactionRun / chatInputRun gibi isimlere de bak
  const rawSlash =
    (typeof mod.slashExecute   === 'function' && mod.slashExecute)   ||
    (typeof mod.interactionRun === 'function' && mod.interactionRun) ||
    (typeof mod.chatInputRun   === 'function' && mod.chatInputRun)   ||
    null;

  const execute      = rawExecute || null;
  const slashExecute = rawSlash   || null;

  // minimum: name ve (execute veya slashExecute)'lardan en az biri olmalı
  if (!name || (!execute && !slashExecute)) return null;

  // aliases array normalize
  const al = Array.isArray(mod.aliases)
    ? mod.aliases.filter(a => typeof a === 'string' && a.trim().length)
    : [];

  // slash data (SlashCommandBuilder veya raw JSON)
  const data = mod.data || null;

  // opsiyonel bayraklar
  const ownerOnly = !!mod.ownerOnly;
  const devOnly   = !!mod.devOnly;
  const cooldown  = Number.isFinite(mod.cooldown) ? mod.cooldown : null;
  const modOnly   = !!mod.modOnly;
  const guildOnly = mod.guildOnly !== false; // default true
  const nsfw      = !!mod.nsfw;
  const typing    = !!mod.typing;
  const minArgs   = Number.isInteger(mod.minArgs) && mod.minArgs >= 0 ? mod.minArgs : null;
  const maxArgs   = Number.isInteger(mod.maxArgs) && mod.maxArgs >= 0 ? mod.maxArgs : null;
  const usage     = typeof mod.usage === 'string' ? mod.usage.trim() : null;
  const description = typeof mod.description === 'string' ? mod.description.trim() : null;
  const examples  = Array.isArray(mod.examples) ? mod.examples.filter(e => typeof e === 'string') : [];
  const permissions = Array.isArray(mod.permissions) ? mod.permissions : [];
  const botPermissions = Array.isArray(mod.botPermissions) ? mod.botPermissions : [];
  const dependencies = Array.isArray(mod.dependencies) ? mod.dependencies : [];
  const metadata = typeof mod.metadata === 'object' && mod.metadata !== null ? mod.metadata : {};

  // Komut validasyonu
  const validation = validateCommand({
    name,
    execute,
    slashExecute,
    data,
    dependencies,
    file,
  });

  if (!validation.valid) {
    logWarn(`[commands] Komut validasyon hatası (${name || 'isimsiz'}):`, validation.errors);
    if (validation.critical) return null;
  }

  return {
    ...mod,
    name,
    execute,
    slashExecute,
    aliases: al,
    data,
    ownerOnly,
    devOnly,
    cooldown,
    modOnly,
    guildOnly,
    nsfw,
    typing,
    minArgs,
    maxArgs,
    usage,
    description,
    examples,
    permissions,
    botPermissions,
    dependencies,
    metadata,
    __validation: validation,
  };
}

/** Komut validasyonu */
function validateCommand(cmd) {
  const errors = [];
  let critical = false;

  // İsim validasyonu
  if (!cmd.name || cmd.name.length < 1 || cmd.name.length > 32) {
    errors.push('Komut adı 1-32 karakter arasında olmalı');
    critical = true;
  }

  if (!/^[a-z0-9_-]+$/i.test(cmd.name)) {
    errors.push('Komut adı sadece harf, rakam, tire ve alt çizgi içerebilir');
    critical = true;
  }

  // Execute fonksiyon kontrolü
  if (!cmd.execute && !cmd.slashExecute) {
    errors.push('Komut en az bir execute fonksiyonu içermeli (execute veya slashExecute)');
    critical = true;
  }

  // Slash komut data kontrolü
  if (cmd.slashExecute && !cmd.data) {
    errors.push('Slash komut için data tanımı gerekli');
  }

  // Bağımlılık kontrolü
  if (cmd.dependencies && cmd.dependencies.length) {
    const missing = [];
    for (const dep of cmd.dependencies) {
      try {
        require.resolve(dep);
      } catch {
        missing.push(dep);
      }
    }
    if (missing.length) {
      errors.push(`Eksik bağımlılıklar: ${missing.join(', ')}`);
    }
  }

  return {
    valid: errors.length === 0,
    errors,
    critical,
  };
}

/** Slash registry’e ekle (global/guild) */
function registerSlashData(cmd) {
  if (!cmd?.data) return;
  const json = typeof cmd.data.toJSON === 'function' ? cmd.data.toJSON() : cmd.data;

  if (Array.isArray(cmd.guildIds) && cmd.guildIds.length) {
    for (const gid of cmd.guildIds) {
      const g = String(gid);
      if (!slashRegistry.guild.has(g)) slashRegistry.guild.set(g, new Map());
      slashRegistry.guild.get(g).set(cmd.name, json);
    }
  } else {
    slashRegistry.global.set(cmd.name, json);
  }
}

/** Çakışma kontrolü (isim/alias) */
function registerCommand(cmd, file) {
  if (commands.has(cmd.name)) {
    logWarn(`[commands] İsim çakışması: '${cmd.name}' (${file}). Mevcut olanın üzerine yazıldı.`);
  }
  commands.set(cmd.name, cmd);

  for (const al of cmd.aliases) {
    if (aliases.has(al) && aliases.get(al) !== cmd.name) {
      logWarn(`[commands] Alias çakışması: '${al}' -> '${aliases.get(al)}' ve '${cmd.name}' (${file})`);
    }
    aliases.set(al, cmd.name);
  }

  registerSlashData(cmd);
}

/** Komutu kaldır (hot-reload için) */
function unregisterByFile(file) {
  for (const [name, mod] of commands.entries()) {
    if (mod.__filePath === file) {
      commands.delete(name);
      for (const [al, n] of aliases.entries()) if (n === name) aliases.delete(al);
      slashRegistry.global.delete(name);
      for (const [, m] of slashRegistry.guild.entries()) m.delete(name);
    }
  }
}

/** Ana yükleyici */
async function loadCommands() {
  const t0 = performance.now();
  commands.clear();
  aliases.clear();
  slashRegistry.global.clear();
  slashRegistry.guild.clear();
  dependencyCache.clear();

  const baseDir = path.join(__dirname, '..', 'commands');
  if (!fs.existsSync(baseDir)) {
    logInfo('[commands] Komut klasörü bulunamadı, 0 komut.');
    return { loaded: 0, skipped: 0, failed: 0, ms: 0, stats: getStats() };
  }

  let loaded = 0, skipped = 0, failed = 0;
  const loadDetails = [];

  for (const file of walkDir(baseDir)) {
    const fileName = path.basename(file);
    const fileStart = performance.now();
    
    try {
      const raw = requireFresh(file);
      const mod = normalizeCommand(raw, file);

      if (isSkippableCommand(fileName, raw)) {
        skipped++;
        loadDetails.push({ file, status: 'skipped', reason: 'skippable' });
        continue;
      }
      
      if (!mod) {
        logWarn(`[commands] Geçersiz komut: ${path.relative(process.cwd(), file)}`);
        skipped++;
        loadDetails.push({ file, status: 'skipped', reason: 'invalid' });
        continue;
      }

      mod.__filePath = file;
      mod.__category = path.basename(path.dirname(file));
      mod.__loadedAt = Date.now();

      // Bağımlılık kontrolü ve cache
      if (mod.dependencies && mod.dependencies.length) {
        const missing = [];
        for (const dep of mod.dependencies) {
          try {
            require.resolve(dep);
          } catch {
            missing.push(dep);
          }
        }
        dependencyCache.set(file, { dependencies: mod.dependencies, missing });
        if (missing.length) {
          logWarn(`[commands] ${mod.name}: Eksik bağımlılıklar: ${missing.join(', ')}`);
        }
      }

      registerCommand(mod, file);
      
      const loadTime = performance.now() - fileStart;
      commandStats.loadTimes.set(file, loadTime);
      loadDetails.push({ file, status: 'loaded', loadTime: Math.round(loadTime * 100) / 100 });
      
      loaded++;
    } catch (err) {
      failed++;
      const loadTime = performance.now() - fileStart;
      logErr(`[commands] Yüklenemedi: ${file}`, err?.message || err);
      loadDetails.push({ file, status: 'failed', error: err?.message || String(err), loadTime: Math.round(loadTime * 100) / 100 });
    }
  }

  const ms = Math.round((performance.now() - t0) * 100) / 100;
  
  // Detaylı yükleme raporu
  const categories = new Map();
  for (const [name, cmd] of commands.entries()) {
    const cat = cmd.__category || 'unknown';
    categories.set(cat, (categories.get(cat) || 0) + 1);
  }

  logInfo(`[commands] Yüklendi: ${loaded}, Atlandı: ${skipped}, Hata: ${failed} (${ms} ms)`);
  logInfo(`[commands] Kategoriler: ${Array.from(categories.entries()).map(([k, v]) => `${k}(${v})`).join(', ')}`);
  
  // En yavaş yüklenen komutlar
  if (commandStats.loadTimes.size > 0) {
    const sorted = Array.from(commandStats.loadTimes.entries())
      .sort((a, b) => b[1] - a[1])
      .slice(0, 5);
    if (sorted.length > 0 && sorted[0][1] > 100) {
      logWarn(`[commands] En yavaş yüklenen: ${sorted.map(([f, t]) => `${path.basename(f)} (${Math.round(t)}ms)`).join(', ')}`);
    }
  }

  if (process.env.COMMANDS_WATCH === '1') {
    try {
      startWatch(baseDir);
      logInfo('[commands] Watcher aktif (COMMANDS_WATCH=1)');
    } catch (e) {
      logWarn('[commands] Watcher başlatılamadı:', e?.message || e);
    }
  }

  return { 
    loaded, 
    skipped, 
    failed, 
    ms,
    categories: Object.fromEntries(categories),
    details: loadDetails,
    stats: getStats(),
  };
}

/** Hot-reload watcher (basit fs.watch, recursive) */
function startWatch(root) {
  fs.watch(root, { recursive: true }, (eventType, filename) => {
    if (!filename || !isCommandFile(filename)) return;
    const file = path.join(root, filename);
    setTimeout(() => {
      try {
        unregisterByFile(file);
        const raw = requireFresh(file);
        const mod = normalizeCommand(raw);
        if (!mod || isSkippableCommand(path.basename(file), raw)) return;

        mod.__filePath = file;
        mod.__category = path.basename(path.dirname(file));
        registerCommand(mod, file);
        logInfo(`[commands] Hot-reload: ${filename}`);
      } catch (e) {
        logErr(`[commands] Hot-reload hata: ${filename}`, e?.message || e);
      }
    }, 60);
  });
}

/** Komut istatistiklerini al */
function getStats() {
  const categoryStats = {};
  for (const [cat, count] of commandStats.executionsByCategory.entries()) {
    categoryStats[cat] = count;
  }

  const commandExecStats = {};
  for (const [name, stats] of commandStats.executionsByCommand.entries()) {
    commandExecStats[name] = {
      count: stats.count,
      errors: stats.errors,
      avgTime: stats.totalTime > 0 ? Math.round((stats.totalTime / stats.count) * 100) / 100 : 0,
      lastExecuted: stats.lastExecuted,
    };
  }

  return {
    total: {
      executions: commandStats.totalExecutions,
      errors: commandStats.totalErrors,
      commands: commands.size,
      categories: commandStats.executionsByCategory.size,
    },
    byCategory: categoryStats,
    byCommand: commandExecStats,
    performance: {
      avgExecutionTime: Object.fromEntries(performanceMetrics.avgExecutionTime),
      slowest: performanceMetrics.slowestCommands.slice(0, 10),
      fastest: performanceMetrics.fastestCommands.slice(0, 10),
    },
  };
}

/** Komut çalıştırma istatistiğini kaydet */
function trackExecution(commandName, executionTime, error = null, category = null) {
  commandStats.totalExecutions++;
  
  if (error) {
    commandStats.totalErrors++;
  }

  // Komut bazlı istatistikler
  if (!commandStats.executionsByCommand.has(commandName)) {
    commandStats.executionsByCommand.set(commandName, {
      count: 0,
      totalTime: 0,
      errors: 0,
      lastExecuted: null,
    });
  }

  const cmdStats = commandStats.executionsByCommand.get(commandName);
  cmdStats.count++;
  cmdStats.totalTime += executionTime;
  cmdStats.lastExecuted = Date.now();
  if (error) cmdStats.errors++;

  // Kategori bazlı istatistikler
  if (category) {
    commandStats.executionsByCategory.set(
      category,
      (commandStats.executionsByCategory.get(category) || 0) + 1
    );
  }

  // Performans metrikleri
  const avgTime = cmdStats.totalTime / cmdStats.count;
  performanceMetrics.avgExecutionTime.set(commandName, avgTime);

  // En yavaş/hızlı komutlar
  if (executionTime > 1000) { // 1 saniyeden uzun
    performanceMetrics.slowestCommands.push({
      name: commandName,
      time: executionTime,
      timestamp: Date.now(),
    });
    // Son 100 kaydı tut
    if (performanceMetrics.slowestCommands.length > 100) {
      performanceMetrics.slowestCommands.shift();
    }
  }

  if (executionTime < 50 && executionTime > 0) { // 50ms'den hızlı
    performanceMetrics.fastestCommands.push({
      name: commandName,
      time: executionTime,
      timestamp: Date.now(),
    });
    // Son 100 kaydı tut
    if (performanceMetrics.fastestCommands.length > 100) {
      performanceMetrics.fastestCommands.shift();
    }
  }
}

/** Komut bilgilerini al */
function getCommandInfo(name) {
  const cmd = commands.get(name) || commands.get(aliases.get(name));
  if (!cmd) return null;

  const stats = commandStats.executionsByCommand.get(name) || {
    count: 0,
    totalTime: 0,
    errors: 0,
    lastExecuted: null,
  };

  return {
    name: cmd.name,
    category: cmd.__category,
    aliases: cmd.aliases,
    description: cmd.description,
    usage: cmd.usage,
    examples: cmd.examples,
    cooldown: cmd.cooldown,
    ownerOnly: cmd.ownerOnly,
    modOnly: cmd.modOnly,
    devOnly: cmd.devOnly,
    nsfw: cmd.nsfw,
    permissions: cmd.permissions,
    botPermissions: cmd.botPermissions,
    hasPrefix: !!cmd.execute,
    hasSlash: !!cmd.slashExecute,
    metadata: cmd.metadata,
    stats: {
      executions: stats.count,
      errors: stats.errors,
      avgTime: stats.count > 0 ? Math.round((stats.totalTime / stats.count) * 100) / 100 : 0,
      lastExecuted: stats.lastExecuted,
    },
    file: cmd.__filePath,
    loadedAt: cmd.__loadedAt,
    dependencies: dependencyCache.get(cmd.__filePath) || { dependencies: [], missing: [] },
  };
}

/** Komutları kategoriye göre listele */
function getCommandsByCategory() {
  const byCategory = new Map();
  for (const [name, cmd] of commands.entries()) {
    const cat = cmd.__category || 'unknown';
    if (!byCategory.has(cat)) {
      byCategory.set(cat, []);
    }
    byCategory.get(cat).push(name);
  }
  return Object.fromEntries(byCategory);
}

/** İstatistikleri sıfırla */
function resetStats() {
  commandStats.totalExecutions = 0;
  commandStats.totalErrors = 0;
  commandStats.executionsByCommand.clear();
  commandStats.executionsByCategory.clear();
  performanceMetrics.avgExecutionTime.clear();
  performanceMetrics.slowestCommands = [];
  performanceMetrics.fastestCommands = [];
}

/* ========== Dışa Açılanlar ========== */
module.exports = {
  loadCommands,
  commands,
  aliases,
  slashRegistry,
  getStats,
  trackExecution,
  getCommandInfo,
  getCommandsByCategory,
  resetStats,
};

