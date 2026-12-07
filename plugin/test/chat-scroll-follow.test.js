// 回归测试：聊天流「跟随式滚动」门控（fix/chat-scroll-follow）
//
// 根因：handleStreamEvent 的 switch 后有一行无条件 `els.chatStream.scrollTop = scrollHeight`，
// 每个 chunk 都把往上翻历史的用户拽回底部，chatStickToBottom 门控等于没做。
// 修复后：流式路径上的滚动必须全部经 chatFollowBottom()（即 chatStickToBottom 门控）。
//
// 测试方式：静态扫描 app.js —— 流式事件处理函数（handleStreamEvent）内部与
// showThinking/appendChatMsg 中不允许出现绕过 chatStickToBottom 的强制滚动。
const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");

const APP = path.join(__dirname, "..", "js", "app.js");
const src = fs.readFileSync(APP, "utf8");
const lines = src.split("\n");

function findLine(re) {
  const hits = [];
  lines.forEach((l, i) => { if (re.test(l)) hits.push(i + 1); });
  return hits;
}

// 从某行向上找最近的 function 声明行，用于判断滚动点属于哪个函数
function enclosingFunction(lineNo) {
  for (let i = lineNo - 1; i >= 0; i -= 1) {
    const m = lines[i].match(/(?:function\s+(\w+)\s*\(|=>\s*\{?\s*$)/);
    if (m) return { line: i + 1, name: m[1] || "(arrow)" };
  }
  return { line: 0, name: "(top)" };
}

test("handleStreamEvent 内部不允许绕过 chatStickToBottom 强制拉底", () => {
  // handleStreamEvent 的范围：从函数声明到 handleStreamEvent 结束（下一处 `};` 后的 runWithTools 调用前）
  const startRe = /const handleStreamEvent = async \(ev\) =>/;
  const startHits = findLine(startRe);
  assert.equal(startHits.length, 1, "handleStreamEvent 声明应恰好出现一次");
  const start = startHits[0];

  // 粗略找函数结束：声明之后第一个单独的 `      };`（和 runChatTurn 里其他句柄同级）
  let end = -1;
  for (let i = start; i < lines.length; i += 1) {
    if (/^      \};$/.test(lines[i])) { end = i + 1; break; }
  }
  assert.ok(end > start, "handleStreamEvent 应有可识别的结束行");

  const bad = [];
  for (let i = start; i <= end; i += 1) {
    if (/scrollTop\s*=\s*els\.chatStream\.scrollHeight/.test(lines[i])) bad.push(i + 1);
  }
  assert.deepEqual(bad, [],
    "handleStreamEvent（含 switch 后兜底滚动）里出现强制拉底：" + bad.join(",") +
    " —— 应改为 chatFollowBottom() 走 chatStickToBottom 门控");

  // 且该范围内确实调用了 chatFollowBottom（修复存在性检查）
  const followCalls = [];
  for (let i = start; i <= end; i += 1) {
    if (/chatFollowBottom\(\)/.test(lines[i])) followCalls.push(i + 1);
  }
  assert.ok(followCalls.length >= 1,
    "handleStreamEvent 里应至少有一处 chatFollowBottom() 调用（switch 后兜底）");
});

test("showThinking / appendChatMsg 的滚动走 chatStickToBottom 门控", () => {
  for (const fnName of ["appendChatMsg", "showThinking"]) {
    const declRe = new RegExp("function\\s+" + fnName + "\\s*\\(");
    const hits = findLine(declRe);
    assert.equal(hits.length, 1, fnName + " 应恰好声明一次");
    const start = hits[0];
    // 函数结束：下一个顶层 `  }`
    let end = -1;
    for (let i = start; i < lines.length; i += 1) {
      if (/^  \}$/.test(lines[i])) { end = i + 1; break; }
    }
    assert.ok(end > start, fnName + " 应有可识别的结束行");

    const raw = [];
    for (let i = start - 1; i <= end - 1; i += 1) {
      const l = lines[i];
      if (/scrollTop\s*=\s*els\.chatStream\.scrollHeight/.test(l) && !/chatStickToBottom/.test(l)) {
        raw.push(i + 1);
      }
    }
    assert.deepEqual(raw, [],
      fnName + " 里出现未门控的强制拉底：" + raw.join(","));
  }
});

test("chatFollowBottom 定义存在且按 chatStickToBottom 门控", () => {
  const decl = findLine(/function chatFollowBottom\(\)/);
  assert.equal(decl.length, 1, "chatFollowBottom 应恰好声明一次");
  const body = lines.slice(decl[0] - 1, decl[0] + 3).join("\n");
  assert.ok(/chatStickToBottom/.test(body), "chatFollowBottom 必须检查 chatStickToBottom");
  assert.ok(/scrollHeight/.test(body), "chatFollowBottom 应把 scrollTop 设为 scrollHeight");
});

test("用户显式意图的滚动保留（新发送 / 点跳到底 / 停止 / 折叠切换）", () => {
  // 这些路径允许无条件滚到底：它们要么重置 chatStickToBottom = true，要么是显式用户动作
  const sendRe = /chatStickToBottom = true; \/\/ 新发送/;
  assert.equal(findLine(sendRe).length, 1, "发送新消息应重置跟随");

  const jumpRe = /chatStickToBottom = true; \/\/ 显式跳到底部/;
  assert.equal(findLine(jumpRe).length, 1, "点「最新」按钮应重置跟随");

  const stopFn = findLine(/function stopChat\(\)/);
  assert.equal(stopFn.length, 1, "stopChat 应存在");
  const stopBody = lines.slice(stopFn[0] - 1, stopFn[0] + 18).join("\n");
  assert.ok(/scrollTop = els\.chatStream\.scrollHeight/.test(stopBody),
    "stopChat 点停止后应滚到底看「已停止」提示（显式用户动作）");
});
