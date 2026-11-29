// web/ai-platforms.js 单元测试
// 三大平台保底：浏览器刷新恢复了被删减的规则框时，生成前须补回 OpenAI / Claude / Google AI。

const { test } = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const path = require("path");

const { ensurePlatformRules, platformSections } = require("../web/ai-platforms");

// 直接读页面预填内容，保证与线上默认列表同源
const html = fs.readFileSync(path.join(__dirname, "..", "web", "index.html"), "utf8");
const DEFAULT_TEXT = html.match(/<textarea id="aiDomains"[^>]*>([\s\S]*?)<\/textarea>/)[1];
const rulesOf = (text) =>
  text.split(/\r?\n/).map((s) => s.trim()).filter((s) => s && !s.startsWith("#"));
const DEFAULT_RULES = rulesOf(DEFAULT_TEXT);

test("platformSections: 预填内容切出三大平台且各段非空", () => {
  const secs = platformSections(DEFAULT_TEXT);
  assert.deepEqual(secs.map((s) => s.name), ["OpenAI", "Claude", "Google AI"]);
  secs.forEach((s) => assert.ok(s.rules.length > 5, s.name + " 规则过少"));
});

test("ensurePlatformRules: 完整默认列表不做改动", () => {
  const r = ensurePlatformRules(DEFAULT_RULES, DEFAULT_TEXT);
  assert.deepEqual(r.lines, DEFAULT_RULES);
  assert.deepEqual(r.restored, []);
});

test("ensurePlatformRules: 实测被截断到 21 条（自检 + OpenAI 前两段）时补回三大平台", () => {
  const cut = DEFAULT_RULES.slice(0, DEFAULT_RULES.indexOf("DOMAIN-SUFFIX,webpubsub.azure.com") + 1);
  assert.equal(cut.length, 21);
  const r = ensurePlatformRules(cut, DEFAULT_TEXT);
  assert.deepEqual(r.restored.map((x) => x.name), ["OpenAI", "Claude", "Google AI"]);
  assert.deepEqual(r.lines.slice(0, 21), cut, "用户原有顺序保持在前");
  ["DOMAIN-SUFFIX,arkoselabs.com", "DOMAIN-SUFFIX,anthropic.com", "GEOSITE,anthropic",
   "DOMAIN-SUFFIX,gemini.google.com", "GEOSITE,google-deepmind", "DOMAIN,www.google.com"]
    .forEach((rule) => assert.ok(r.lines.includes(rule), "缺少 " + rule));
  assert.equal(new Set(r.lines).size, r.lines.length, "无重复");
});

test("ensurePlatformRules: 用户自定义规则保留，大小写/空格不同视为已存在", () => {
  const user = DEFAULT_RULES.map((l) => l.replace(/^DOMAIN-SUFFIX,/, "domain-suffix , ")).concat(["DOMAIN-SUFFIX,perplexity.ai"]);
  const r = ensurePlatformRules(user, DEFAULT_TEXT);
  assert.deepEqual(r.restored, []);
  assert.ok(r.lines.includes("DOMAIN-SUFFIX,perplexity.ai"));
});

test("ensurePlatformRules: 预填内容缺失时原样返回", () => {
  const r = ensurePlatformRules(["DOMAIN-SUFFIX,a.com"], "");
  assert.deepEqual(r, { lines: ["DOMAIN-SUFFIX,a.com"], restored: [] });
});
