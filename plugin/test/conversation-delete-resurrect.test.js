// 双窗口删除复活回归测试（vm 沙箱模拟主面板 + 独立历史窗口）
//
// 根因：删除走 persistExact（整表覆盖），但其他窗口内存里的 conversations 仍含已删条目；
// 它们后续任何 persist() 走 mergeList（upsert-only）会把已删对话 upsert 回 store。
// 修复：删除记墓碑（lingxi_conversations_deleted_v1），persistNow merge 前过滤墓碑；
// 另加 storage 监听让本窗口内存跟随重读。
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
