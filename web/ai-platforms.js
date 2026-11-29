// AI 三大平台（OpenAI / Claude / Google AI）规则保底。
//
// 页面的 AI 规则框出厂预填完整列表，但浏览器刷新时会恢复上次编辑过的内容，
// 实测出现过只剩自检段 + OpenAI 前两段（21 条）就生成出去的脚本 ——
// Claude 与 Gemini 全部漏掉且没有任何提示。这里以预填内容（textarea.defaultValue）
// 为唯一来源，生成前把三大平台段落里缺失的规则补回，并返回补回清单用于提示。
//
// 浏览器里挂到 window.VergeAIPlatforms，Node 下走 CommonJS 供单测引用。
(function (root, factory) {
  if (typeof module === "object" && module.exports) module.exports = factory();
  else root.VergeAIPlatforms = factory();
})(typeof self !== "undefined" ? self : this, function () {
  var PLATFORMS = [
    { name: "OpenAI", match: /openai|chatgpt/i },
    { name: "Claude", match: /claude|anthropic/i },
    { name: "Google AI", match: /google\s*ai|gemini/i },
  ];
  var HEADER = /^#\s*=+\s*(.*?)\s*=+\s*$/;

  // 规则比较用：类型大写、逗号两侧去空白
  function normalize(line) {
    var parts = String(line || "").split(",").map(function (s) { return s.trim(); });
    if (parts.length > 1) parts[0] = parts[0].toUpperCase();
    return parts.join(",");
  }

  function isRule(line) {
    var s = String(line || "").trim();
    return s.length > 0 && s.charAt(0) !== "#";
  }

  // 按「# ===== 标题 =====」切段，返回三大平台各自的规则行
  function platformSections(defaultText) {
    var sections = [];
    var current = null;
    String(defaultText || "").split(/\r?\n/).forEach(function (raw) {
      var line = raw.trim();
      var h = line.match(HEADER);
      if (h) {
        current = null;
        for (var i = 0; i < PLATFORMS.length; i++) {
          if (PLATFORMS[i].match.test(h[1])) {
            current = { name: PLATFORMS[i].name, rules: [] };
            sections.push(current);
            break;
          }
        }
        return;
      }
      if (current && isRule(line)) current.rules.push(line);
    });
    return sections;
  }

  // userLines：用户框里已过滤注释的规则行；defaultText：预填原文
  // 返回 { lines, restored: [{ name, count }] }，lines 保持用户原顺序，缺失项追加在末尾
  function ensurePlatformRules(userLines, defaultText) {
    var lines = Array.isArray(userLines) ? userLines.slice() : [];
    var seen = {};
    lines.forEach(function (l) { seen[normalize(l)] = true; });
    var restored = [];
    platformSections(defaultText).forEach(function (sec) {
      var count = 0;
      sec.rules.forEach(function (rule) {
        var key = normalize(rule);
        if (seen[key]) return;
        seen[key] = true;
        lines.push(rule);
        count++;
      });
      if (count > 0) restored.push({ name: sec.name, count: count });
    });
    return { lines: lines, restored: restored };
  }

  return { ensurePlatformRules: ensurePlatformRules, platformSections: platformSections };
});
