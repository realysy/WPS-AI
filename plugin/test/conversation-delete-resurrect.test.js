// 双窗口删除复活回归测试（vm 沙箱模拟主面板 + 独立历史窗口）
//
// 根因：删除走 persistExact（整表覆盖），但其他窗口内存里的 conversations 仍含已删条目；
// 它们后续任何 persist() 走 mergeList（upsert-only）会把已删对话 upsert 回 store。
// 修复：删除记墓碑（lingxi_conversations_deleted_v1），persistNow merge 前过滤墓碑；
// 另加 storage 监听让本窗口内存跟随重读。
//
// 第二阶段：sqlite 后端的盲区。真实环境每个窗口一个 store 实例，getItem 只读本地 _map
// 缓存（init 灌入后不主动刷新），窗口 A 写的墓碑在窗口 B 的缓存里根本看不到，
// 前端 filterTombstoned 拦不住。所以服务端 /kv/merge-list 合并时读同库墓碑过滤，
// deleteById 里墓碑立即 flush。本文件同时覆盖 localStorage 语义与 sqlite 语义两种模拟。
const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const CONV_PATH = path.join(__dirname, "..", "js", "conversations.js");
const code = fs.readFileSync(CONV_PATH, "utf8");
const TOMBSTONE_KEY = "lingxi_conversations_deleted_v1";

// 模拟 WpsAiStore（localStorage 后端语义：读 Map + 客户端合并 + setItem）
function makeStore() {
  const map = new Map();
  return {
    map,
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => { map.set(k, String(v)); },
    removeItem: (k) => { map.delete(k); },
    mergeList: async (key, items, idKey, tsKey) => {
      const cur = (() => { try { return JSON.parse(map.get(key) || "[]"); } catch (e) { return []; } })();
      const byId = new Map();
      for (const it of cur) { if (it && it[idKey] != null) byId.set(it[idKey], it); }
      for (const it of (items || [])) {
        if (!it || it[idKey] == null) continue;
        const prev = byId.get(it[idKey]);
        if (!prev) { byId.set(it[idKey], it); continue; }
        if (!tsKey) { byId.set(it[idKey], it); continue; }
        if ((Number(it[tsKey]) || 0) >= (Number(prev[tsKey]) || 0)) byId.set(it[idKey], it);
      }
      const merged = Array.from(byId.values()).sort((a, b) => (Number(a[tsKey]) || 0) - (Number(b[tsKey]) || 0));
      map.set(key, JSON.stringify(merged));
      return merged;
    }
  };
}

function bootWindow(store) {
  const sandbox = {
    console, setTimeout, clearTimeout, setInterval, clearInterval,
    Date, JSON, Math, Promise, Array, Object, String, Number, Boolean, Map, Set, RegExp, Error,
    window: null
  };
  sandbox.window = sandbox;
  sandbox.WpsAiStore = store;
  vm.createContext(sandbox);
  vm.runInContext(code, sandbox);
  return sandbox;
}

function storedIds(store) {
  return JSON.parse(store.getItem("lingxi_conversations_v1") || "[]").map((c) => c.id);
}

test("单窗口：删除后发消息，已删对话不复活", async () => {
  const store = makeStore();
  const w = bootWindow(store);
  const C = w.WpsAiConversations;

  const a = C.createNew({ docKey: "doc1" });
  C.syncMessages([{ role: "user", content: "A" }]);
  const b = C.createNew({ docKey: "doc1" });
  C.syncMessages([{ role: "user", content: "B" }]);
  await new Promise((r) => setTimeout(r, 50));

  C.deleteById(a.id);
  assert.ok(!storedIds(store).includes(a.id), "删除后 store 里不应有 a");

  C.syncMessages([{ role: "user", content: "B2" }]);
  await new Promise((r) => setTimeout(r, 400)); // 等 idle persist
  assert.ok(!storedIds(store).includes(a.id), "发消息 persist 后 a 不应复活");
  assert.ok(storedIds(store).includes(b.id), "b 应仍在");
});

test("双窗口：历史窗口删 A，主面板旧内存 persist，A 不复活（墓碑拦截）", async () => {
  const store = makeStore();
  const main = bootWindow(store);
  const hist = bootWindow(store);
  const C1 = main.WpsAiConversations;
  const C2 = hist.WpsAiConversations;

  const a = C1.createNew({ docKey: "doc1" });
  C1.syncMessages([{ role: "user", content: "A" }]);
  const b = C1.createNew({ docKey: "doc1" });
  C1.syncMessages([{ role: "user", content: "B" }]);
  await new Promise((r) => setTimeout(r, 50));

  // 历史窗口读库并删 a
  C2.reloadFromStore();
  C2.deleteById(a.id);
  assert.ok(!storedIds(store).includes(a.id), "删除后 store 里不应有 a");
  // 主面板内存仍含 a（没有 storage 事件的沙箱环境里）
  assert.ok(C1.listConversations().some((c) => c.id === a.id), "主面板内存仍含 a（复现前提）");

  // 主面板发消息 → persist → mergeList
  C1.syncMessages([{ role: "user", content: "B2" }]);
  await new Promise((r) => setTimeout(r, 400));
  assert.ok(!storedIds(store).includes(a.id), "墓碑应拦住 a 不被 merge 回 store");
  assert.ok(storedIds(store).includes(b.id), "b 应仍在");
});

test("墓碑不误伤：删除后同一 id 重新有写入（updatedAt 更新）可正常保留", async () => {
  const store = makeStore();
  const w = bootWindow(store);
  const C = w.WpsAiConversations;

  const a = C.createNew({ docKey: "doc1" });
  C.syncMessages([{ role: "user", content: "A" }]);
  await new Promise((r) => setTimeout(r, 50));
  C.deleteById(a.id);
  assert.ok(!storedIds(store).includes(a.id), "删除后不应有 a");

  // 模拟"删除后该对话又有新写入"（理论场景：另一窗口在删除瞬间正好在写）：
  // 直接改 store 里的条目 updatedAt 到墓碑之后，再触发一次 persist
  const raw = JSON.parse(store.getItem("lingxi_conversations_v1") || "[]");
  const t = JSON.parse(store.getItem(TOMBSTONE_KEY) || "{}");
  raw.push({ id: a.id, title: "回来", updatedAt: (t[a.id] || 0) + 10000, messages: [], docKey: "doc1" });
  store.setItem("lingxi_conversations_v1", JSON.stringify(raw));
  C.syncMessages([{ role: "user", content: "B" }]);
  await new Promise((r) => setTimeout(r, 400));
  // syncMessages 作用于 current（b），a 的"新写入"条目 updatedAt 晚于墓碑 → filter 放行
  const ids = storedIds(store);
  assert.ok(ids.includes(a.id), "updatedAt 晚于墓碑的条目应放行（非误杀）");
});

test("墓碑持久化到 store 独立 key", async () => {
  const store = makeStore();
  const w = bootWindow(store);
  const C = w.WpsAiConversations;
  const a = C.createNew({ docKey: "doc1" });
  C.syncMessages([{ role: "user", content: "A" }]);
  C.deleteById(a.id);
  const t = JSON.parse(store.getItem(TOMBSTONE_KEY) || "{}");
  assert.ok(t[a.id], "墓碑应记录 a 的删除时间");
});

// ---- sqlite 后端语义 ----
// 每窗口一个 store 实例：各自 _map 缓存 + 500ms 防抖 flush 到共享 DB；
// mergeList 走服务端原子合并（含墓碑过滤，复刻 tools/kv-store.js），响应刷新本地缓存。
// 之前测试用单例 store，掩盖了「墓碑在对方窗口缓存里不可见」这个真凶。
function makeSqliteStore(db) {
  const _map = new Map();
  const _dirty = new Set();
  let _flushTimer = null;
  const later = (ms, fn) => setTimeout(fn, ms);
  async function flush() {
    if (!_dirty.size) return;
    const sets = Array.from(_dirty).map((k) => ({ key: k, value: _map.get(k) }));
    _dirty.clear();
    for (const s of sets) db.set(s.key, s.value);
  }
  function scheduleFlush() { if (_flushTimer) return; _flushTimer = later(500, () => { _flushTimer = null; flush(); }); }
  function serverMergeList(key, items, idKey, tsKey) {
    const cur = (() => { try { return JSON.parse(db.get(key) || "[]"); } catch (e) { return []; } })();
    const tomb = (() => {
      try { const p = JSON.parse(db.get(TOMBSTONE_KEY) || "null"); return (p && typeof p === "object" && !Array.isArray(p)) ? p : null; } catch (e) { return null; }
    })();
    const byId = new Map();
    for (const it of cur) { if (it && it[idKey] != null) byId.set(it[idKey], it); }
    for (const it of (items || [])) {
      if (!it || it[idKey] == null) continue;
      const prev = byId.get(it[idKey]);
      if (!prev) { byId.set(it[idKey], it); continue; }
      if ((Number(it[tsKey]) || 0) >= (Number(prev[tsKey]) || 0)) byId.set(it[idKey], it);
    }
    let merged = Array.from(byId.values());
    if (key === "lingxi_conversations_v1" && tomb) {
      merged = merged.filter((c) => {
        if (!c || c[idKey] == null) return true;
        const delAt = tomb[c[idKey]];
        if (delAt == null) return true;
        return tsKey ? ((Number(c[tsKey]) || 0) > Number(delAt)) : false;
      });
    }
    merged.sort((a, b) => (Number(a[tsKey]) || 0) - (Number(b[tsKey]) || 0));
    db.set(key, JSON.stringify(merged));
    return merged;
  }
  return {
    _map,
    getItem: (k) => (_map.has(k) ? _map.get(k) : null), // 只读本地缓存，sqlite 真实语义
    setItem: (k, v) => { _map.set(k, String(v)); _dirty.add(k); scheduleFlush(); },
    removeItem: (k) => { _map.delete(k); },
    flush,
    mergeList: async (key, items, idKey, tsKey) => {
      const merged = serverMergeList(key, items, idKey, tsKey);
      _map.set(key, JSON.stringify(merged));
      return merged;
    }
  };
}

function dbIds(db) { return JSON.parse(db.get("lingxi_conversations_v1") || "[]").map((c) => c.id); }

test("sqlite 双窗口：历史窗口删 A，主面板旧缓存 persist，A 不复活（服务端墓碑过滤）", async () => {
  const db = new Map();
  const mainStore = makeSqliteStore(db);
  const main = bootWindow(mainStore);
  const C1 = main.WpsAiConversations;

  const a = C1.createNew({ docKey: "doc1" });
  C1.syncMessages([{ role: "user", content: "A" }]);
  const b = C1.createNew({ docKey: "doc1" });
  C1.syncMessages([{ role: "user", content: "B" }]);
  await new Promise((r) => setTimeout(r, 600)); // 等 flush 到 DB
  assert.ok(dbIds(db).includes(a.id), "DB 里应有 a");

  // 历史窗口：独立 store 实例，从 DB 灌入（模拟 init），删 a
  const histStore = makeSqliteStore(db);
  histStore._map.set("lingxi_conversations_v1", db.get("lingxi_conversations_v1"));
  const hist = bootWindow(histStore);
  const C2 = hist.WpsAiConversations;
  C2.deleteById(a.id); // 内部：recordTombstone + 立即 flush + persistExact
  await new Promise((r) => setTimeout(r, 600));
  assert.ok(!dbIds(db).includes(a.id), "删除后 DB 不应有 a");
  assert.ok(JSON.parse(db.get(TOMBSTONE_KEY) || "{}")[a.id], "墓碑应已 flush 到 DB");

  // 主面板发消息：它的 _map 缓存仍含 a，且墓碑不在它的缓存里（复现盲区）
  assert.ok(C1.listConversations().some((c) => c.id === a.id), "主面板内存仍含 a（盲区前提）");
  C1.syncMessages([{ role: "user", content: "B2" }]);
  await new Promise((r) => setTimeout(r, 600));
  assert.ok(!dbIds(db).includes(a.id), "服务端墓碑过滤应拦住 a 不被 merge 回 DB");
  assert.ok(dbIds(db).includes(b.id), "b 应仍在");
});
