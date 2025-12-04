// src/handlers/eventHandler.js
const fs = require('fs');
const path = require('path');
const logger = require('../utils/logger');
const { performance } = require('perf_hooks');

const logInfo = (...m)  => (logger?.info  || console.log)(...m);
const logWarn = (...m)  => (logger?.warn  || console.warn)(...m);
const logErr  = (...m)  => (logger?.error || console.error)(...m);

const VALID_EXTS = new Set(['.js', '.cjs', '.mjs']);

// Event istatistikleri
const eventStats = {
  totalExecutions: 0,
  totalErrors: 0,
  executionsByEvent: new Map(), // name -> { count, totalTime, errors, lastExecuted }
  executionsByFile: new Map(), // file -> { count, totalTime, errors }
  loadTimes: new Map(), // file -> loadTimeMs
};

// Event performans metrikleri
const performanceMetrics = {
  avgExecutionTime: new Map(), // name -> avgMs
  slowestEvents: [], // { name, time, timestamp, file }
  fastestEvents: [], // { name, time, timestamp, file }
  eventLoopImpact: new Map(), // name -> { maxTime, avgTime, count }
};

// Event middleware zinciri
const eventMiddlewares = new Map(); // eventName -> [middleware functions]

// Event bağımlılıkları
const dependencyCache = new Map(); // file -> { dependencies: [], missing: [] }

// --- Fresh require + ESM default normalize
function requireFresh(modulePath) {
  try { delete require.cache[require.resolve(modulePath)]; } catch {}
  const mod = require(modulePath);
  return (mod && typeof mod === 'object' && 'default' in mod) ? mod.default : mod;
}

// --- Derin klasör gezici
function* walkFiles(dir) {
  if (!fs.existsSync(dir)) return;
  const items = fs.readdirSync(dir, { withFileTypes: true });
  for (const it of items) {
    const p = path.join(dir, it.name);
    if (it.isDirectory()) { yield* walkFiles(p); continue; }
    if (it.isFile() && VALID_EXTS.has(path.extname(it.name).toLowerCase())) yield p;
  }
}

// --- Event modülünü normalleştir: tek nesne / array / object-map
function normalizeModule(mod, file) {
  if (!mod) return [];

  // 1) Array export: [ {name, once?, execute}, ... ]
  if (Array.isArray(mod)) {
    return mod
      .filter(x => x && typeof x === 'object')
      .map(x => {
        const normalized = normalizeEventObject(x, file);
        return normalized ? { ...normalized, __file: file } : null;
      })
      .filter(x => x !== null);
  }

  // 2) Object-map: { [Events.EventName]: { execute, once? } }
  const looksLikeMap =
    Object.values(mod).every(v => typeof v === 'object' || typeof v === 'function') &&
    Object.keys(mod).some(k => typeof mod[k] === 'object' && ('execute' in mod[k] || typeof mod[k] === 'function'));

  if (looksLikeMap && !('name' in mod || 'execute' in mod)) {
    const arr = [];
    for (const [evtName, v] of Object.entries(mod)) {
      if (!v) continue;
      let evtObj;
      if (typeof v === 'function') {
        evtObj = { name: evtName, once: false, execute: v };
      } else if (typeof v.execute === 'function') {
        evtObj = { name: evtName, once: !!v.once, execute: v.execute, ...v };
      } else {
        continue;
      }
      const normalized = normalizeEventObject(evtObj, file);
      if (normalized) {
        arr.push({ ...normalized, __file: file });
      }
    }
    return arr;
  }

  // 3) Tek nesne: { name, execute, once? }
  if (typeof mod === 'object' && typeof mod.execute === 'function' && typeof mod.name === 'string') {
    const normalized = normalizeEventObject(mod, file);
    return normalized ? [{ ...normalized, __file: file }] : [];
  }

  return [];
}

/** Event nesnesini normalize et ve zenginleştir */
function normalizeEventObject(evt, file) {
  if (!evt || typeof evt !== 'object') return null;

  const name = typeof evt.name === 'string' ? evt.name.trim() : null;
  const execute = typeof evt.execute === 'function' ? evt.execute : null;

  if (!name || !execute) return null;

  // Validasyon
  const validation = validateEvent({ name, execute, file });

  if (!validation.valid && validation.critical) {
    logWarn(`[events] Event validasyon hatası (${name}):`, validation.errors);
    return null;
  }

  // Metadata ve özellikler
  const once = !!evt.once;
  const disabled = !!evt.disabled;
  const devOnly = !!evt.devOnly;
  const priority = Number.isInteger(evt.priority) ? evt.priority : 0; // Yüksek öncelik önce çalışır
  const dependencies = Array.isArray(evt.dependencies) ? evt.dependencies : [];
  const metadata = typeof evt.metadata === 'object' && evt.metadata !== null ? evt.metadata : {};
  const middleware = Array.isArray(evt.middleware) ? evt.middleware.filter(m => typeof m === 'function') : [];

  return {
    name,
    execute,
    once,
    disabled,
    devOnly,
    priority,
    dependencies,
    metadata,
    middleware,
    __validation: validation,
  };
}

/** Event validasyonu */
function validateEvent(evt) {
  const errors = [];
  let critical = false;

  // İsim validasyonu
  if (!evt.name || evt.name.length < 1) {
    errors.push('Event adı gerekli');
    critical = true;
  }

  // Execute fonksiyon kontrolü
  if (!evt.execute || typeof evt.execute !== 'function') {
    errors.push('Event execute fonksiyonu gerekli');
    critical = true;
  }

  // Bağımlılık kontrolü
  if (evt.dependencies && evt.dependencies.length) {
    const missing = [];
    for (const dep of evt.dependencies) {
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

// --- Güvenli execute sarmalayıcı (performans takibi ile)
function safeExecuteWrapper(client, evtObj) {
  const { name, execute, __file, middleware = [] } = evtObj;
  
  return async (...args) => {
    const startTime = performance.now();
    let error = null;

    try {
      // Middleware öncesi
      for (const mw of middleware) {
        try {
          const result = await mw(client, ...args);
          if (result === false) {
            // Middleware iptal etti
            return;
          }
        } catch (mwErr) {
          logErr(`[events] middleware error @ ${name}`, mwErr?.message || mwErr);
        }
      }

      // Event middleware zinciri (global)
      const globalMiddlewares = eventMiddlewares.get(name) || [];
      for (const mw of globalMiddlewares) {
        try {
          const result = await mw(client, ...args);
          if (result === false) {
            return;
          }
        } catch (mwErr) {
          logErr(`[events] global middleware error @ ${name}`, mwErr?.message || mwErr);
        }
      }

      // Ana execute
      await execute(client, ...args);
    } catch (err) {
      error = err;
      logErr(`[events] execute error @ ${name} (${path.relative(process.cwd(), __file)})`, err?.stack || err);
    } finally {
      const executionTime = performance.now() - startTime;
      trackExecution(name, executionTime, error, __file);
    }
  };
}

// --- Bind cache: aynı event+file birden fazla bağlanmasın
const bindSet = new Set(); // key = eventName|file
const boundEvents = new Map(); // key -> { event, handler, boundAt }

function bindEvent(client, evt) {
  const key = `${evt.name}|${evt.__file}`;
  if (bindSet.has(key)) {
    logWarn(`[events] Duplicate bind önlendi: ${key}`);
    return false;
  }
  bindSet.add(key);

  const fn = safeExecuteWrapper(client, evt);
  if (evt.once) {
    client.once(evt.name, fn);
  } else {
    client.on(evt.name, fn);
  }

  boundEvents.set(key, {
    event: evt,
    handler: fn,
    boundAt: Date.now(),
  });

  return true;
}

/** Event'i kaldır */
function unbindEvent(client, eventName, file) {
  const key = `${eventName}|${file}`;
  if (!bindSet.has(key)) return false;

  const bound = boundEvents.get(key);
  if (bound) {
    client.removeListener(eventName, bound.handler);
    boundEvents.delete(key);
  }
  bindSet.delete(key);
  return true;
}

/** Event middleware ekle */
function addEventMiddleware(eventName, middleware) {
  if (typeof middleware !== 'function') {
    logWarn(`[events] Middleware fonksiyon olmalı: ${eventName}`);
    return false;
  }

  if (!eventMiddlewares.has(eventName)) {
    eventMiddlewares.set(eventName, []);
  }
  eventMiddlewares.get(eventName).push(middleware);
  return true;
}

/** Event middleware kaldır */
function removeEventMiddleware(eventName, middleware) {
  if (!eventMiddlewares.has(eventName)) return false;
  const middlewares = eventMiddlewares.get(eventName);
  const index = middlewares.indexOf(middleware);
  if (index > -1) {
    middlewares.splice(index, 1);
    if (middlewares.length === 0) {
      eventMiddlewares.delete(eventName);
    }
    return true;
  }
  return false;
}

// --- BotGuard yükleyici (esnek yollar ve fonksiyon adları)
function tryLoadBotGuard(client) {
  const candidatePaths = [
    path.join(__dirname, '..', 'commands', 'moderasyon', 'botguard.js'),
    path.join(__dirname, '..', 'commands', 'moderation', 'botguard.js'),
    path.join(__dirname, '..', 'guard', 'botguard.js'),
  ];
  for (const p of candidatePaths) {
    try {
      if (!fs.existsSync(p)) continue;
      const mod = requireFresh(p);
      const reg = mod?.register || mod?.setup || mod?.init;
      if (typeof reg === 'function') {
        reg(client);
        logInfo(`[events] BotGuard yüklendi: ${path.relative(process.cwd(), p)}`);
        return;
      } else {
        logWarn(`[events] BotGuard bulundu ama register/setup/init yok: ${path.relative(process.cwd(), p)}`);
      }
    } catch (e) {
      logErr('[events] BotGuard yüklenirken hata:', e?.stack || e);
    }
  }
  // Bulunamazsa sessiz geç
}

// --- Watcher (hot-reload)
function startWatcher(client, eventsRoot) {
  if (process.env.EVENTS_WATCH !== '1') return;
  try {
    fs.watch(eventsRoot, { recursive: true }, (_evt, filename) => {
      if (!filename || !VALID_EXTS.has(path.extname(filename).toLowerCase())) return;
      const full = path.join(eventsRoot, filename);
      // küçük gecikme ile rebind
      setTimeout(() => {
        try {
          // Önce bu dosyadan gelen eski bind'leri kaldır (yeni process.on olmadan kaldıramayız,
          // ama duplicate bind’i engelliyoruz; loglamak yeterli)
          // Cache temizle + yeniden yükle
          const mod = requireFresh(full);
          const arr = normalizeModule(mod, full);
          if (!arr.length) {
            logWarn(`[events] Hot-reload: format yok/bozuk ${filename}`);
            return;
          }
          let count = 0;
          for (const evt of arr) {
            if (evt.disabled) continue;
            if (process.env.NODE_ENV === 'production' && evt.devOnly) continue;
            if (!evt.name || typeof evt.execute !== 'function') continue;
            if (bindEvent(client, evt)) count++;
          }
          if (count) logInfo(`[events] Hot-reload: ${filename} (${count} event rebounded)`);
        } catch (e) {
          logErr(`[events] Hot-reload hata: ${filename}`, e?.stack || e);
        }
      }, 80);
    });
    logInfo('[events] Watcher aktif (EVENTS_WATCH=1)');
  } catch (e) {
    logWarn('[events] Watcher başlatılamadı:', e?.message || e);
  }
}

// --- Ana yükleyici
async function loadEvents(client) {
  const t0 = performance.now();

  // Önce BotGuard (varsa)
  tryLoadBotGuard(client);

  const eventsRoot = path.join(__dirname, '..', 'events');
  if (!fs.existsSync(eventsRoot)) {
    logWarn('[events] events klasörü yok.');
    logInfo('[events] Loaded (0)');
    return { loaded: 0, skipped: 0, failed: 0, ms: 0, stats: getStats() };
  }

  let loaded = 0, skipped = 0, failed = 0;
  const loadDetails = [];
  const eventsByType = new Map(); // eventName -> count

  for (const full of walkFiles(eventsRoot)) {
    const fileStart = performance.now();
    
    try {
      const mod = requireFresh(full);
      const arr = normalizeModule(mod, full);
      
      if (!arr.length) {
        logWarn(`[events] Atlandı (geçersiz format): ${path.relative(process.cwd(), full)}`);
        skipped++;
        loadDetails.push({ file: full, status: 'skipped', reason: 'invalid_format' });
        continue;
      }

      // Bağımlılık kontrolü
      const allDeps = new Set();
      for (const evt of arr) {
        if (evt.dependencies) {
          evt.dependencies.forEach(dep => allDeps.add(dep));
        }
      }

      if (allDeps.size > 0) {
        const missing = [];
        for (const dep of allDeps) {
          try {
            require.resolve(dep);
          } catch {
            missing.push(dep);
          }
        }
        dependencyCache.set(full, { dependencies: Array.from(allDeps), missing });
        if (missing.length) {
          logWarn(`[events] ${path.basename(full)}: Eksik bağımlılıklar: ${missing.join(', ')}`);
        }
      }

      // Önceliğe göre sırala (yüksek öncelik önce)
      arr.sort((a, b) => (b.priority || 0) - (a.priority || 0));

      let fileLoaded = 0;
      for (const evt of arr) {
        // bayraklar
        if (evt.disabled) {
          skipped++;
          continue;
        }
        if (process.env.NODE_ENV === 'production' && evt.devOnly) {
          skipped++;
          continue;
        }

        // zorunlu alanlar
        if (!evt.name || typeof evt.execute !== 'function') {
          logWarn(`[events] Atlandı (name/execute eksik): ${path.relative(process.cwd(), full)}`);
          skipped++;
          continue;
        }

        // bind
        const ok = bindEvent(client, evt);
        if (ok) {
          loaded++;
          fileLoaded++;
          eventsByType.set(evt.name, (eventsByType.get(evt.name) || 0) + 1);
        } else {
          skipped++;
        }
      }

      const loadTime = performance.now() - fileStart;
      eventStats.loadTimes.set(full, loadTime);
      loadDetails.push({
        file: full,
        status: 'loaded',
        eventsLoaded: fileLoaded,
        loadTime: Math.round(loadTime * 100) / 100,
      });
    } catch (e) {
      failed++;
      const loadTime = performance.now() - fileStart;
      logErr('[events] Event yüklenemedi: ' + path.relative(process.cwd(), full), e?.stack || e);
      loadDetails.push({
        file: full,
        status: 'failed',
        error: e?.message || String(e),
        loadTime: Math.round(loadTime * 100) / 100,
      });
    }
  }

  const ms = Math.round((performance.now() - t0) * 100) / 100;
  
  // Detaylı yükleme raporu
  logInfo(`[events] Loaded: ${loaded}, Skipped: ${skipped}, Failed: ${failed} (${ms} ms)`);
  if (eventsByType.size > 0) {
    const topEvents = Array.from(eventsByType.entries())
      .sort((a, b) => b[1] - a[1])
      .slice(0, 5)
      .map(([name, count]) => `${name}(${count})`)
      .join(', ');
    logInfo(`[events] En çok yüklenen event türleri: ${topEvents}`);
  }

  // En yavaş yüklenen dosyalar
  if (eventStats.loadTimes.size > 0) {
    const sorted = Array.from(eventStats.loadTimes.entries())
      .sort((a, b) => b[1] - a[1])
      .slice(0, 5);
    if (sorted.length > 0 && sorted[0][1] > 100) {
      logWarn(`[events] En yavaş yüklenen: ${sorted.map(([f, t]) => `${path.basename(f)} (${Math.round(t)}ms)`).join(', ')}`);
    }
  }

  // Hot-reload
  startWatcher(client, eventsRoot);

  return { 
    loaded, 
    skipped, 
    failed, 
    ms,
    eventsByType: Object.fromEntries(eventsByType),
    details: loadDetails,
    stats: getStats(),
  };
}

/** Event istatistiklerini al */
function getStats() {
  const eventExecStats = {};
  for (const [name, stats] of eventStats.executionsByEvent.entries()) {
    eventExecStats[name] = {
      count: stats.count,
      errors: stats.errors,
      avgTime: stats.totalTime > 0 ? Math.round((stats.totalTime / stats.count) * 100) / 100 : 0,
      lastExecuted: stats.lastExecuted,
    };
  }

  const fileExecStats = {};
  for (const [file, stats] of eventStats.executionsByFile.entries()) {
    fileExecStats[path.basename(file)] = {
      count: stats.count,
      errors: stats.errors,
      avgTime: stats.totalTime > 0 ? Math.round((stats.totalTime / stats.count) * 100) / 100 : 0,
    };
  }

  return {
    total: {
      executions: eventStats.totalExecutions,
      errors: eventStats.totalErrors,
      events: eventStats.executionsByEvent.size,
      files: eventStats.executionsByFile.size,
    },
    byEvent: eventExecStats,
    byFile: fileExecStats,
    performance: {
      avgExecutionTime: Object.fromEntries(performanceMetrics.avgExecutionTime),
      slowest: performanceMetrics.slowestEvents.slice(0, 10),
      fastest: performanceMetrics.fastestEvents.slice(0, 10),
      eventLoopImpact: Object.fromEntries(performanceMetrics.eventLoopImpact),
    },
  };
}

/** Event çalıştırma istatistiğini kaydet */
function trackExecution(eventName, executionTime, error = null, file = null) {
  eventStats.totalExecutions++;
  
  if (error) {
    eventStats.totalErrors++;
  }

  // Event bazlı istatistikler
  if (!eventStats.executionsByEvent.has(eventName)) {
    eventStats.executionsByEvent.set(eventName, {
      count: 0,
      totalTime: 0,
      errors: 0,
      lastExecuted: null,
    });
  }

  const evtStats = eventStats.executionsByEvent.get(eventName);
  evtStats.count++;
  evtStats.totalTime += executionTime;
  evtStats.lastExecuted = Date.now();
  if (error) evtStats.errors++;

  // Dosya bazlı istatistikler
  if (file) {
    if (!eventStats.executionsByFile.has(file)) {
      eventStats.executionsByFile.set(file, {
        count: 0,
        totalTime: 0,
        errors: 0,
      });
    }
    const fileStats = eventStats.executionsByFile.get(file);
    fileStats.count++;
    fileStats.totalTime += executionTime;
    if (error) fileStats.errors++;
  }

  // Performans metrikleri
  const avgTime = evtStats.totalTime / evtStats.count;
  performanceMetrics.avgExecutionTime.set(eventName, avgTime);

  // Event loop etkisi
  if (executionTime > 10) { // 10ms'den uzun süren eventler
    if (!performanceMetrics.eventLoopImpact.has(eventName)) {
      performanceMetrics.eventLoopImpact.set(eventName, {
        maxTime: 0,
        totalTime: 0,
        count: 0,
      });
    }
    const impact = performanceMetrics.eventLoopImpact.get(eventName);
    impact.maxTime = Math.max(impact.maxTime, executionTime);
    impact.totalTime += executionTime;
    impact.count++;
  }

  // En yavaş/hızlı eventler
  if (executionTime > 1000) { // 1 saniyeden uzun
    performanceMetrics.slowestEvents.push({
      name: eventName,
      time: executionTime,
      timestamp: Date.now(),
      file: file ? path.basename(file) : null,
    });
    // Son 100 kaydı tut
    if (performanceMetrics.slowestEvents.length > 100) {
      performanceMetrics.slowestEvents.shift();
    }
  }

  if (executionTime < 10 && executionTime > 0) { // 10ms'den hızlı
    performanceMetrics.fastestEvents.push({
      name: eventName,
      time: executionTime,
      timestamp: Date.now(),
      file: file ? path.basename(file) : null,
    });
    // Son 100 kaydı tut
    if (performanceMetrics.fastestEvents.length > 100) {
      performanceMetrics.fastestEvents.shift();
    }
  }
}

/** Event bilgilerini al */
function getEventInfo(eventName) {
  const bound = Array.from(boundEvents.values()).find(b => b.event.name === eventName);
  if (!bound) return null;

  const evt = bound.event;
  const stats = eventStats.executionsByEvent.get(eventName) || {
    count: 0,
    totalTime: 0,
    errors: 0,
    lastExecuted: null,
  };

  return {
    name: evt.name,
    once: evt.once,
    disabled: evt.disabled,
    devOnly: evt.devOnly,
    priority: evt.priority,
    metadata: evt.metadata,
    middleware: evt.middleware?.length || 0,
    globalMiddleware: (eventMiddlewares.get(eventName) || []).length,
    stats: {
      executions: stats.count,
      errors: stats.errors,
      avgTime: stats.count > 0 ? Math.round((stats.totalTime / stats.count) * 100) / 100 : 0,
      lastExecuted: stats.lastExecuted,
    },
    file: evt.__file,
    boundAt: bound.boundAt,
    dependencies: dependencyCache.get(evt.__file) || { dependencies: [], missing: [] },
  };
}

/** Bağlı eventleri listele */
function getBoundEvents() {
  const events = [];
  for (const [key, bound] of boundEvents.entries()) {
    events.push({
      name: bound.event.name,
      file: bound.event.__file,
      once: bound.event.once,
      priority: bound.event.priority,
      boundAt: bound.boundAt,
    });
  }
  return events;
}

/** İstatistikleri sıfırla */
function resetStats() {
  eventStats.totalExecutions = 0;
  eventStats.totalErrors = 0;
  eventStats.executionsByEvent.clear();
  eventStats.executionsByFile.clear();
  performanceMetrics.avgExecutionTime.clear();
  performanceMetrics.slowestEvents = [];
  performanceMetrics.fastestEvents = [];
  performanceMetrics.eventLoopImpact.clear();
}

module.exports = { 
  loadEvents,
  getStats,
  trackExecution,
  getEventInfo,
  getBoundEvents,
  resetStats,
  addEventMiddleware,
  removeEventMiddleware,
  unbindEvent,
};
