// Google 全部服务走 AI 出口：让同一个 Google 账号的登录、搜索、Gmail、Drive 等
// 与 Gemini 用同一个住宅 IP，而不是一部分走住宅、一部分走机场。
//
// 大流量的不进住宅：
// - YouTube（youtube.com / googlevideo.com / ytimg.com / ggpht.com）、下载分发
//   （gvt1 / gvt2 / gvt3.com）本来就不在 SUFFIXES 里，照旧按订阅规则走；
// - HEAVY 是落在 SUFFIXES 之下的大流量子域名，按订阅里原本匹配它的规则走。
// 订阅里对这些域名的拦截规则（广告）原样保留；直连规则不保留，否则会向 Google 暴露本地 IP。

const GOOGLE_ALL = {
  suffixes: [
    "google.com", "google", "google.com.hk", "google.dev",
    "googleapis.com", "gstatic.com", "googleusercontent.com",
    "gmail.com", "googlemail.com", "withgoogle.com",
    "googleblog.com", "googlesource.com", "goo.gl", "g.co", "recaptcha.net",
  ],
  heavy: [
    "dl.google.com", "dl.l.google.com",
    "drive.usercontent.google.com",
    "youtube.googleapis.com", "youtubei.googleapis.com",
  ],
};

// 返回要排在 AI 规则之后、订阅规则之前的规则行。
// srcRules / groups 是订阅原有的 rules 与 proxy-groups（读取，不修改）。
// 必须自包含（不引用外部变量）：生成脚本时以 toString() 原样嵌入。
function buildGoogleAllRules(srcRules, groups, target, cfg) {
  const out = [];
  if (!cfg || !Array.isArray(cfg.suffixes) || cfg.suffixes.length === 0 || !target) return out;
  const rules = Array.isArray(srcRules) ? srcRules : [];
  const groupList = Array.isArray(groups) ? groups : [];
  const split = function (r) { return String(r || "").split(",").map(function (x) { return x.trim(); }); };
  const underGoogle = function (d) {
    return cfg.suffixes.some(function (x) { return d === x || d.slice(-(x.length + 1)) === "." + x; });
  };
  const BLOCK = /^(REJECT|REJECT-DROP)$/;
  const isBlock = function (t) {
    if (BLOCK.test(t)) return true;
    const g = groupList.find(function (x) { return x && x.name === t; });
    return !!(g && Array.isArray(g.proxies) && BLOCK.test(String(g.proxies[0] || "")));
  };
  // 订阅原有的 Google 广告拦截规则保留
  rules.forEach(function (r) {
    const p = split(r);
    if (p.length < 3 || !/^DOMAIN(-SUFFIX)?$/i.test(p[0])) return;
    if (underGoogle(p[1].toLowerCase()) && isBlock(p[2])) out.push(p.join(","));
  });
  // 大流量子域名 → 订阅里原本匹配它的分组（找不到就用 MATCH 兜底分组）
  const origTarget = function (h) {
    for (let i = 0; i < rules.length; i++) {
      const p = split(rules[i]);
      const t = (p[0] || "").toUpperCase();
      if (t === "MATCH") return p[1] || "";
      if (p.length < 3) continue;
      const m = p[1].toLowerCase();
      if (t === "DOMAIN" && h === m) return p[2];
      if (t === "DOMAIN-SUFFIX" && (h === m || h.slice(-(m.length + 1)) === "." + m)) return p[2];
      if (t === "DOMAIN-KEYWORD" && h.indexOf(m) >= 0) return p[2];
    }
    return "";
  };
  (cfg.heavy || []).forEach(function (d) {
    const t = origTarget(d);
    if (t) out.push("DOMAIN-SUFFIX," + d + "," + t);
  });
  cfg.suffixes.forEach(function (d) { out.push("DOMAIN-SUFFIX," + d + "," + target); });
  return out;
}

module.exports = { GOOGLE_ALL, buildGoogleAllRules };
