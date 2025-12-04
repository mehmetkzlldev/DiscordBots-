// src/guard/allowlist.js
// Production-grade allowlist with per-guild scope, metadata, TTL, and pluggable persistence.
// CommonJS, Node >= 16.14

/** @typedef {Object} AllowMeta
 *  @property {string=} addedBy       Discord userId (who added)
 *  @property {string=} reason        short note
 *  @property {Date|number=} expiresAt  expiry time (ms epoch or Date)
 *  @property {Date|number=} createdAt  created time (auto)
 */

/** @typedef {Object} Ctx
 *  @property {string} guildId
 *  @property {string} userId
 *  @property {string[]=} roleIds
 *  @property {boolean=} isBot
 */

const DEFAULT_TTL_MS = 0; // 0 = no expiry

// In-memory store (per guild)
class GuildAllowlist {
  constructor(guildId) {
    this.guildId = guildId;
    // id -> meta
    this.users = new Map();
    this.roles = new Map();
    this.bots  = new Map();
  }

  /** internal: normalize meta */
  static _normMeta(meta = {}) {
    const now = Date.now();
    const m = { ...meta };
    if (!m.createdAt) m.createdAt = now;
    if (m.expiresAt instanceof Date) m.expiresAt = m.expiresAt.getTime();
    if (m.createdAt instanceof Date) m.createdAt = m.createdAt.getTime();
    return m;
  }

  static _isExpired(meta) {
    const ts = meta?.expiresAt;
    return !!(ts && ts > 0 && Date.now() >= ts);
  }

  /** returns truthy meta or null */
  _getActive(map, id) {
    const meta = map.get(id);
    if (!meta) return null;
    if (GuildAllowlist._isExpired(meta)) return null;
    return meta;
  }

  /** check by context */
  isAllowed({ userId, roleIds = [], isBot = false }) {
    // bot allowlist is explicit (bot userId must be present in bots)
    if (isBot) {
      const m = this._getActive(this.bots, userId);
      if (m) return { ok: true, kind: 'bot', meta: m };
    }

    // user direct allow
    {
      const m = this._getActive(this.users, userId);
      if (m) return { ok: true, kind: 'user', meta: m };
    }

    // roles
    for (const r of roleIds) {
      const m = this._getActive(this.roles, r);
      if (m) return { ok: true, kind: 'role', meta: m, roleId: r };
    }

    return { ok: false };
  }

  /** add with optional ttl */
  _put(map, id, meta = {}, ttlMs = DEFAULT_TTL_MS) {
    const m = GuildAllowlist._normMeta(meta);
    if (ttlMs && ttlMs > 0) m.expiresAt = Date.now() + ttlMs;
    map.set(String(id), m);
    return m;
  }

  /** remove */
  _del(map, id) {
    return map.delete(String(id));
  }

  // Public API: add/remove
  addUser(id, meta, ttlMs)  { return this._put(this.users, id, meta, ttlMs); }
  addRole(id, meta, ttlMs)  { return this._put(this.roles, id, meta, ttlMs); }
  addBot(id,  meta, ttlMs)  { return this._put(this.bots,  id, meta, ttlMs); }

  removeUser(id) { return this._del(this.users, id); }
  removeRole(id) { return this._del(this.roles, id); }
  removeBot(id)  { return this._del(this.bots,  id); }

  bulkAdd({ users = [], roles = [], bots = [] }, meta, ttlMs) {
    const m = GuildAllowlist._normMeta(meta);
    const out = { users: [], roles: [], bots: [] };
    for (const id of users) out.users.push(this._put(this.users, id, m, ttlMs));
    for (const id of roles) out.roles.push(this._put(this.roles, id, m, ttlMs));
    for (const id of bots)  out.bots.push(this._put(this.bots,  id, m, ttlMs));
    return out;
  }

  bulkRemove({ users = [], roles = [], bots = [] }) {
    let n = 0;
    for (const id of users) if (this.removeUser(id)) n++;
    for (const id of roles) if (this.removeRole(id)) n++;
    for (const id of bots)  if (this.removeBot(id))  n++;
    return n;
  }

  /** prune expired entries; returns count removed */
  pruneExpired() {
    let removed = 0;
    const sweep = (map) => {
      for (const [id, meta] of map.entries()) {
        if (GuildAllowlist._isExpired(meta)) { map.delete(id); removed++; }
      }
    };
    sweep(this.users); sweep(this.roles); sweep(this.bots);
    return removed;
  }

  toJSON() {
    const obj = (map) => [...map.entries()].map(([id, meta]) => ({ id, meta }));
    return {
      guildId: this.guildId,
      users: obj(this.users),
      roles: obj(this.roles),
      bots:  obj(this.bots),
    };
  }

  static fromJSON(json) {
    const g = new GuildAllowlist(json.guildId);
    const load = (arr, map) => {
      for (const it of arr || []) map.set(String(it.id), GuildAllowlist._normMeta(it.meta));
    };
    load(json.users, g.users);
    load(json.roles, g.roles);
    load(json.bots,  g.bots);
    return g;
  }
}

// Multi-guild manager + pluggable persistence
class AllowlistManager {
  /**
   * @param {{load(guildId:string):Promise<any>, save(guildId:string, data:any):Promise<void>}=} adapter
   * adapter opsiyoneldir; vermezsen sadece RAM’de çalışır.
   */
  constructor(adapter = null) {
    this.adapter = adapter; // { load, save }
    this.guilds = new Map(); // guildId -> GuildAllowlist
  }

  _getOrCreate(guildId) {
    let g = this.guilds.get(guildId);
    if (!g) { g = new GuildAllowlist(guildId); this.guilds.set(guildId, g); }
    return g;
  }

  async ensureLoaded(guildId) {
    if (!this.adapter) return this._getOrCreate(guildId);
    // zaten RAM’de varsa bırak
    if (this.guilds.has(guildId)) return this.guilds.get(guildId);
    // DB’den yükle
    const raw = await this.adapter.load(guildId).catch(() => null);
    if (raw && raw.allowlist) {
      const g = GuildAllowlist.fromJSON({ guildId, ...raw.allowlist });
      this.guilds.set(guildId, g);
      return g;
    }
    // yoksa yeni
    return this._getOrCreate(guildId);
  }

  async save(guildId) {
    if (!this.adapter) return;
    const g = this.guilds.get(guildId);
    if (!g) return;
    const payload = { allowlist: g.toJSON() };
    await this.adapter.save(guildId, payload);
  }

  /** High-level check helper:
   *  - member: Discord GuildMember veya benzeri
   *  - ctx: { guildId, userId, roleIds, isBot }
   */
  async isAllowed(memberOrCtx) {
    let ctx;
    if (memberOrCtx && memberOrCtx.guild && memberOrCtx.user) {
      // GuildMember
      ctx = {
        guildId: memberOrCtx.guild.id,
        userId: memberOrCtx.id,
        roleIds: [...(memberOrCtx.roles?.cache?.keys() || [])],
        isBot: !!memberOrCtx.user.bot
      };
    } else {
      ctx = { ...memberOrCtx };
    }
    if (!ctx?.guildId || !ctx?.userId) return { ok: false };

    const g = await this.ensureLoaded(ctx.guildId);
    g.pruneExpired(); // lazy prune
    return g.isAllowed(ctx);
  }

  /* ===== Mutators (persist aware) ===== */
  async addUser(guildId, userId, meta, ttlMs) {
    const g = await this.ensureLoaded(guildId);
    const m = g.addUser(userId, meta, ttlMs);
    await this.save(guildId);
    return m;
  }
  async addRole(guildId, roleId, meta, ttlMs) {
    const g = await this.ensureLoaded(guildId);
    const m = g.addRole(roleId, meta, ttlMs);
    await this.save(guildId);
    return m;
  }
  async addBot(guildId, botId, meta, ttlMs) {
    const g = await this.ensureLoaded(guildId);
    const m = g.addBot(botId, meta, ttlMs);
    await this.save(guildId);
    return m;
  }

  async removeUser(guildId, userId) {
    const g = await this.ensureLoaded(guildId);
    const ok = g.removeUser(userId);
    await this.save(guildId);
    return ok;
  }
  async removeRole(guildId, roleId) {
    const g = await this.ensureLoaded(guildId);
    const ok = g.removeRole(roleId);
    await this.save(guildId);
    return ok;
  }
  async removeBot(guildId, botId) {
    const g = await this.ensureLoaded(guildId);
    const ok = g.removeBot(botId);
    await this.save(guildId);
    return ok;
  }

  async bulkAdd(guildId, lists, meta, ttlMs) {
    const g = await this.ensureLoaded(guildId);
    const out = g.bulkAdd(lists, meta, ttlMs);
    await this.save(guildId);
    return out;
  }

  async bulkRemove(guildId, lists) {
    const g = await this.ensureLoaded(guildId);
    const n = g.bulkRemove(lists);
    await this.save(guildId);
    return n;
  }

  /** Export/import */
  async export(guildId) {
    const g = await this.ensureLoaded(guildId);
    return g.toJSON();
  }
  async import(guildId, json, { overwrite = false } = {}) {
    let g = await this.ensureLoaded(guildId);
    if (overwrite) {
      g = GuildAllowlist.fromJSON({ guildId, ...json });
      this.guilds.set(guildId, g);
    } else {
      const incoming = GuildAllowlist.fromJSON({ guildId, ...json });
      // merge (incoming wins)
      for (const [id, meta] of incoming.users) g.users.set(id, meta);
      for (const [id, meta] of incoming.roles) g.roles.set(id, meta);
      for (const [id, meta] of incoming.bots)  g.bots.set(id, meta);
    }
    await this.save(guildId);
    return true;
  }

  /** Periodic prune for all guilds (call from a cron) */
  pruneAllExpired() {
    let total = 0;
    for (const g of this.guilds.values()) total += g.pruneExpired();
    return total;
  }
}

/* ================= Example Mongoose Adapter (opsiyonel) =================
   Şema: GuildConfig { guildId: String, allowlist: Mixed }
   Kendi modeline göre düzenle.
-------------------------------------------------------------------------- */
function makeMongooseAdapter(GuildConfigModel) {
  return {
    async load(guildId) {
      const doc = await GuildConfigModel.findOne({ guildId }).lean().exec();
      return doc || null;
    },
    async save(guildId, payload) {
      await GuildConfigModel.updateOne(
        { guildId },
        { $set: payload },
        { upsert: true }
      ).exec();
    }
  };
}

// Singleton instance (opsiyonel kullanım için)
let allowlistMgr = null;

// Mongoose adapter ile otomatik başlatma (eğer GuildConfig modeli varsa)
try {
  const GuildConfig = require('../db/models/GuildConfig');
  if (GuildConfig) {
    const adapter = makeMongooseAdapter(GuildConfig);
    allowlistMgr = new AllowlistManager(adapter);
  }
} catch {
  // Model yoksa sadece RAM'de çalış
  allowlistMgr = new AllowlistManager();
}

module.exports = {
  GuildAllowlist,
  AllowlistManager,
  makeMongooseAdapter,
  allowlistMgr, // Singleton instance
};
