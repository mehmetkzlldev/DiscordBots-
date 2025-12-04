/**
 * Groq (OpenAI-compatible) chat sarıcı.
 * Endpoint: POST https://api.groq.com/openai/v1/chat/completions
 *
 * .env (öneri):
 *  AI_PROVIDER=groq
 *  GROQ_API_KEY=xxxx
 *  GROQ_API_BASE=https://api.groq.com/openai   # opsiyonel
 *  AI_MODEL=llama-3.1-8b-instant
 *  AI_TIMEOUT_MS=20000
 *  AI_MAX_TOKENS=256
 *  AI_TEMP=0.7
 *  AI_CONCURRENCY=3
 *  AI_MIN_INTERVAL_MS=250
 *  AI_BUCKET_TOKENS=5000         # dakika başına tahmini token limiti (opsiyonel)
 *  AI_SWEAR=auto                  # off|auto|on
 */

const axios = require('axios');
const { Readable } = require('node:stream');

// =============== Defaults & config =================
const DEFAULTS = {
  provider: (process.env.AI_PROVIDER || 'groq').toLowerCase(),
  model: process.env.AI_MODEL || 'llama-3.1-8b-instant',
  apiKey: process.env.GROQ_API_KEY || process.env.OPENAI_API_KEY,
  timeout: clampInt(process.env.AI_TIMEOUT_MS, 5_000, 60_000, 20_000),
  maxTokens: clampInt(process.env.AI_MAX_TOKENS, 1, 8_192, 256),
  temp: clampFloat(process.env.AI_TEMP, 0, 2, 0.7),
  concurrency: clampInt(process.env.AI_CONCURRENCY, 1, 32, 3),
  minIntervalMs: clampInt(process.env.AI_MIN_INTERVAL_MS, 0, 5_000, 250),
  swear: (process.env.AI_SWEAR || 'auto').toLowerCase(), // off|auto|on
  bucketTokensPerMinute: clampInt(process.env.AI_BUCKET_TOKENS, 0, 1_000_000, 0),
};

function clampInt(v, min, max, d) {
  const n = Number(v);
  if (!Number.isFinite(n)) return d;
  return Math.max(min, Math.min(max, Math.floor(n)));
}
function clampFloat(v, min, max, d) {
  const n = Number(v);
  if (!Number.isFinite(n)) return d;
  return Math.max(min, Math.min(max, n));
}

// =============== Throttle & Queue (concurrency + min interval + token bucket) =================
let active = 0;
const queue = [];
let lastCallAt = 0;

// Token bucket (opsiyonel — yaklaşık)
let bucket = {
  cap: DEFAULTS.bucketTokensPerMinute,
  tokens: DEFAULTS.bucketTokensPerMinute,
  refillRate: DEFAULTS.bucketTokensPerMinute / 60, // tokens per second
  lastRefill: Date.now(),
};

function refillBucket() {
  if (!bucket.cap) return;
  const now = Date.now();
  const deltaSec = (now - bucket.lastRefill) / 1000;
  bucket.tokens = Math.min(bucket.cap, bucket.tokens + deltaSec * bucket.refillRate);
  bucket.lastRefill = now;
}
async function waitBucket(need) {
  if (!bucket.cap || need <= 0) return;
  for (;;) {
    refillBucket();
    if (bucket.tokens >= need) {
      bucket.tokens -= need;
      return;
    }
    const waitMs = Math.ceil(((need - bucket.tokens) / bucket.refillRate) * 1000);
    await sleep(Math.min(waitMs, 1500));
  }
}

function sleep(ms) { return new Promise(r => setTimeout(r, ms)); }
function jitter(ms, perc = 0.2) {
  const span = ms * perc;
  const delta = (Math.random() * 2 - 1) * span;
  return Math.max(0, Math.round(ms + delta));
}

function enqueue(fn, approxTokens = 0) {
  return new Promise((resolve, reject) => {
    const job = async () => {
      try {
        active++;
        // Min interval
        const delta = Date.now() - lastCallAt;
        if (delta < DEFAULTS.minIntervalMs) {
          await sleep(DEFAULTS.minIntervalMs - delta);
        }
        // Token bucket (yaklaşık)
        await waitBucket(approxTokens);

        const res = await fn();
        lastCallAt = Date.now();
        resolve(res);
      } catch (e) {
        reject(e);
      } finally {
        active--;
        if (queue.length) queue.shift()();
      }
    };
    if (active < DEFAULTS.concurrency) job();
    else queue.push(job);
  });
}

// =============== Prompt & message builders =================
function buildSystemPrompt({ style = 'notr', swear = DEFAULTS.swear } = {}) {
  const parts = [
    'Sen yardımcı bir asistansın.',
    'Cevaplarını Türkçe ver.',
    'Kısa ve net yanıtlar yaz; kod örneklerinde Türkçe açıklama kullan.',
  ];
  if (style === 'nazik') {
    parts.push('Nazik, sıcak ve saygılı bir üslup kullan.');
  } else if (style === 'sert') {
    if (swear === 'on') {
      parts.push('Tavrın net ve sert olabilir; kullanıcı küfür ettiyse ölçülü argo kullanabilirsin. Hakaret/nefret söylemi asla kullanma.');
    } else if (swear === 'off') {
      parts.push('Tavrın net ve sert olabilir ama küfür kullanma.');
    } else {
      parts.push('Tavrın net ve sert olabilir; gerekirse çok hafif argo kullan. Hakaret/nefret söylemi kullanma.');
    }
  } else {
    parts.push('Nötr ve anlaşılır bir üslup kullan.');
  }
  return parts.join(' ');
}

function approxTokenCount(s) {
  // çok kabaca: 1 token ~ 4 karakter (Latin/TR metin için)
  if (!s) return 0;
  return Math.ceil(String(s).length / 4);
}

function sliceHistory(history = [], hardCap = 3000) {
  // çok kabaca token kesici: sona yakın 6–12 mesaj kalsın
  const keep = [];
  let sum = 0;
  for (let i = history.length - 1; i >= 0; i--) {
    const m = history[i];
    const t = approxTokenCount(m?.content || '');
    if (sum + t > hardCap && keep.length >= 6) break;
    keep.push(m);
    sum += t;
    if (keep.length >= 12) break;
  }
  return keep.reverse();
}

function buildMessages(prompt, opts = {}) {
  const system = { role: 'system', content: buildSystemPrompt({ style: opts.style, swear: opts.swear }) };
  const hist = Array.isArray(opts.history) ? sliceHistory(opts.history, 3000) : [];
  const userMsg = { role: 'user', content: String(prompt ?? '') };
  return [system, ...hist, userMsg];
}

// =============== Core request ===============
function groqBaseUrl() {
  return (process.env.GROQ_API_BASE || 'https://api.groq.com/openai').replace(/\/$/, '');
}

function buildHeaders(apiKey) {
  return {
    Authorization: `Bearer ${apiKey}`,
    'Content-Type': 'application/json',
    Accept: 'application/json',
  };
}

function normalizeUsage(u) {
  if (!u) return null;
  // OpenAI compatible: {prompt_tokens, completion_tokens, total_tokens}
  return {
    prompt_tokens: u.prompt_tokens ?? null,
    completion_tokens: u.completion_tokens ?? null,
    total_tokens: u.total_tokens ?? null,
  };
}

async function doChatRequest(body, { timeout, apiKey, stream = false, onToken, onDone } = {}) {
  const url = `${groqBaseUrl()}/v1/chat/completions`;
  if (stream) {
    // SSE-like stream: responseType: 'stream'
    const res = await axios.post(url, body, {
      headers: buildHeaders(apiKey),
      timeout,
      responseType: 'stream',
      maxRedirects: 3,
      validateStatus: () => true,
    });

    if (res.status >= 400) {
      const chunks = [];
      for await (const c of res.data) chunks.push(c);
      const errText = Buffer.concat(chunks).toString('utf8');
      throw makeHttpError(res.status, errText);
    }

    const stream = res.data; // Readable
    await consumeStream(stream, onToken, onDone);
    return { streamed: true };
  }

  const res = await axios.post(url, body, {
    headers: buildHeaders(apiKey),
    timeout,
    responseType: 'json',
    maxRedirects: 3,
    validateStatus: () => true,
  });

  if (res.status >= 400) {
    throw makeHttpError(res.status, res.data?.error?.message || JSON.stringify(res.data));
  }

  return res.data;
}

function makeHttpError(status, message) {
  const err = new Error(`Groq API request failed [${status}]: ${message}`);
  err.code = `AI_HTTP_${status}`;
  return err;
}

// Parse OpenAI stream (SSE lines with "data: ...")
async function consumeStream(readable, onToken, onDone) {
  let buffer = '';
  for await (const chunk of readable) {
    buffer += chunk.toString('utf8');
    const parts = buffer.split('\n\n');
    buffer = parts.pop() || '';
    for (const part of parts) {
      const line = part.trim();
      if (!line.startsWith('data:')) continue;
      const data = line.slice(5).trim();
      if (data === '[DONE]') {
        try { onDone && onDone(); } catch {}
        return;
      }
      try {
        const json = JSON.parse(data);
        const deltas = json?.choices?.[0]?.delta;
        if (deltas?.content) {
          try { onToken && onToken(deltas.content); } catch {}
        }
      } catch {
        // yut
      }
    }
  }
  try { onDone && onDone(); } catch {}
}

// =============== Public APIs ===============
/**
 * askGroq(prompt, {
 *  style: 'nazik'|'notr'|'sert',
 *  swear: 'off'|'auto'|'on',
 *  history: [{role:'user'|'assistant'|'system', content:string}],
 *  maxTokens, temp, timeout, retries,
 *  model, apiKey,
 *  stream: boolean, onToken: (t)=>void, onDone: ()=>void,
 *  response_format: { type: 'json_object' } // OpenAI format
 * })
 */
async function askGroq(prompt, opts = {}) {
  const apiKey = opts.apiKey || DEFAULTS.apiKey;
  if (!apiKey) throw new Error('No GROQ API key configured (GROQ_API_KEY)');

  const messages = buildMessages(prompt, opts);
  const temp = clampFloat(opts.temp ?? DEFAULTS.temp, 0, 2, 0.7);
  const max_tokens = clampInt(opts.maxTokens ?? DEFAULTS.maxTokens, 1, 8192, 256);
  const model = opts.model || DEFAULTS.model;
  const timeout = clampInt(opts.timeout ?? DEFAULTS.timeout, 1000, 120000, DEFAULTS.timeout);
  const stream = !!opts.stream;
  const response_format = opts.response_format && typeof opts.response_format === 'object'
    ? opts.response_format
    : undefined;

  const body = {
    model,
    messages,
    temperature: temp,
    max_tokens,
    stream,
    response_format,
  };

  const approx = approxTokenCount(messages.map(m => m.content).join('\n')) + max_tokens;

  const retries = Number.isFinite(opts.retries) ? opts.retries : 3;
  let attempt = 0;

  return enqueue(async () => {
    for (;;) {
      attempt++;
      try {
        const data = await doChatRequest(body, {
          timeout,
          apiKey,
          stream,
          onToken: opts.onToken,
          onDone: opts.onDone,
        });

        if (stream) {
          // stream modunda metni toplamadık; kullanıcı akıştan aldı.
          return { text: '', usage: null, model, finish_reason: 'stream', raw: null };
        }

        const choice = data?.choices?.[0] || {};
        const text = choice?.message?.content || '';
        const usage = normalizeUsage(data?.usage);
        const finish_reason = choice?.finish_reason || 'stop';

        return { text, usage, model: data?.model || model, finish_reason, raw: data };
      } catch (err) {
        const status = Number(String(err.code).replace('AI_HTTP_', '')) || err?.response?.status || null;
        const isNetwork = ['ENOTFOUND','ECONNREFUSED','EAI_AGAIN','ECONNRESET','ETIMEDOUT'].includes(err?.code);
        const is5xx = status && status >= 500;
        const is429 = status === 429;

        // Retry-After başlığı
        let retryAfterMs = 0;
        const retryAfter = err?.response?.headers?.['retry-after'];
        if (is429 && retryAfter) {
          const secs = Number(retryAfter);
          if (Number.isFinite(secs)) retryAfterMs = secs * 1000;
        }

        if ((isNetwork || is5xx || is429) && attempt <= retries) {
          const base = is429 ? Math.max(1000, retryAfterMs) : 400 * Math.pow(2, attempt - 1);
          const wait = jitter(base, 0.35);
          await sleep(wait);
          continue;
        }

        // son hata: daha açıklayıcı ver
        if (isNetwork) {
          const e = new Error('Groq API ağına ulaşılamıyor (DNS/proxy/GROQ_API_BASE kontrol et). Detay: ' + (err.message || String(err)));
          e.code = 'AI_NETWORK';
          e.raw = err;
          throw e;
        }
        if (status) {
          const e = new Error(`Groq API hatası [${status}]: ${err.message || 'İstek başarısız'}`);
          e.code = `AI_HTTP_${status}`;
          e.raw = err;
          throw e;
        }
        throw err;
      }
    }
  }, approx);
}

/** Genel giriş noktası: şimdilik sadece 'groq' */
async function askAI(prompt, options = {}) {
  const provider = (options.provider || DEFAULTS.provider).toLowerCase();
  if (provider !== 'groq') {
    throw new Error(`Unsupported AI provider: ${provider}`);
  }
  return askGroq(prompt, options);
}

module.exports = { askAI, askGroq };
