// verge-core 同构核心单元测试
// 直接 require lib/ 下的模块，不依赖 HTTP server

const { test } = require("node:test");
const assert = require("node:assert");
const yaml = require("js-yaml");
const vm = require("node:vm");

function vmRunHook(script, params) {
  const sandbox = { params, module: { exports: {} }, exports: {}, console };
  vm.createContext(sandbox);
  vm.runInContext(
    `${script}\n;if (typeof main === 'function') { params = main(params) || params; }`,
    sandbox, { timeout: 3000 }
  );
  return sandbox.params;
}

const { tryDecodeSubscription, summarize } = require("../lib/subscription");
const { buildYaml, buildAIRuleLine, HttpError } = require("../lib/generate-yaml");
const { buildOverrideScript } = require("../lib/generate-script");
const { buildDnsSection } = require("../lib/dns");

// 测试用直连住宅节点（vless + reality，带嵌套字段）
const DIRECT_NODE = {
  name: "【B41-BISP4】美国ATT住宅 12.12.127.126",
  type: "vless",
  server: "bisp4.resip.cc",
  port: 36041,
  uuid: "0430e547-7b1b-4410-a0d7-df4ef066c44b",
  tls: true,
  flow: "xtls-rprx-vision",
  servername: "steamcdn-a.akamaihd.net",
  "client-fingerprint": "chrome",
  "reality-opts": { "public-key": "OTjSIZonl1n", "short-id": "b76c181224d839ee" },
};

function baseYaml() {
  return yaml.dump({
    proxies: [{ name: "vps1", type: "ss", server: "1.2.3.4", port: 443 }],
    "proxy-groups": [],
    rules: [],
  });
}

// ------- subscription.js -------

test("tryDecodeSubscription: 明文 YAML 原样返回", () => {
  const src = "proxies:\n  - name: test\n";
  assert.equal(tryDecodeSubscription(src), src.trim());
});

test("tryDecodeSubscription: 空输入返回空字符串", () => {
  assert.equal(tryDecodeSubscription(""), "");
  assert.equal(tryDecodeSubscription(null), "");
});

test("summarize: 返回正确摘要结构", () => {
  const parsed = {
    proxies: [{ name: "n1", type: "ss", server: "1.1.1.1" }],
    "proxy-groups": [{ name: "g1", type: "select", proxies: ["n1"] }],
  };
  const r = summarize(parsed);
  assert.equal(r.proxyCount, 1);
  assert.equal(r.groupCount, 1);
  assert.equal(r.proxies[0].name, "n1");
  assert.equal(r.groups[0].count, 1);
});

test("summarize: 非对象输入返回空结构", () => {
  const r = summarize(null);
  assert.deepEqual(r, { proxies: [], groups: [] });
});

// ------- generate-yaml.js: buildAIRuleLine -------

test("buildAIRuleLine: 裸域名 → DOMAIN-SUFFIX", () => {
  assert.equal(buildAIRuleLine("anthropic.com", "AI出口"), "DOMAIN-SUFFIX,anthropic.com,AI出口");
});

test("buildAIRuleLine: 完整规则原样组合", () => {
  assert.equal(buildAIRuleLine("DOMAIN-SUFFIX,example.com", "target"), "DOMAIN-SUFFIX,example.com,target");
});

test("buildAIRuleLine: 带 modifier 的规则", () => {
  assert.equal(buildAIRuleLine("IP-CIDR,1.2.3.0/24,no-resolve", "target"), "IP-CIDR,1.2.3.0/24,target,no-resolve");
});

// ------- generate-yaml.js: buildYaml -------

test("buildYaml: 缺少 srcYaml 抛 HttpError(400)", () => {
  assert.throws(() => buildYaml({}), (e) => e instanceof HttpError && e.status === 400);
});

test("buildYaml: directResidentials 注入 proxies 且不挂 dialer-proxy", () => {
  const out = yaml.load(buildYaml({
    srcYaml: baseYaml(),
    directResidentials: [DIRECT_NODE],
    directResidentialGroup: "直连住宅",
  }));
  const injected = out.proxies.find((p) => p.name === DIRECT_NODE.name);
  assert.ok(injected, "节点已注入");
  assert.equal(injected["dialer-proxy"], undefined, "不应有 dialer-proxy");
  assert.deepEqual(injected["reality-opts"], DIRECT_NODE["reality-opts"], "字段原样保留");
  const group = out["proxy-groups"].find((g) => g.name === "直连住宅");
  assert.ok(group, "建了直连住宅分组");
  assert.equal(group.type, "select");
});

test("buildYaml: AI 规则注入，RULE-SET 在 DOMAIN 之前", () => {
  const outYaml = buildYaml({
    srcYaml: baseYaml(),
    directResidentials: [DIRECT_NODE],
    directResidentialGroup: "直连住宅",
    aiRules: {
      target: "直连住宅",
      domains: ["DOMAIN-SUFFIX,anthropic.com"],
      providers: [{ name: "AI_No_Resolve", url: "https://example.com/ai.yaml", behavior: "classical", interval: 259200 }],
    },
  });
  const rsIdx = outYaml.indexOf("RULE-SET,AI_No_Resolve,直连住宅");
  const domIdx = outYaml.indexOf("DOMAIN-SUFFIX,anthropic.com,直连住宅");
  assert.ok(rsIdx >= 0, "应有 RULE-SET");
  assert.ok(domIdx >= 0, "应有 DOMAIN-SUFFIX");
  assert.ok(rsIdx < domIdx, "RULE-SET 应在 DOMAIN 之前");
});

test("buildYaml: aiExitGroup 包含直连住宅和住宅节点（直连在前）", () => {
  const out = yaml.load(buildYaml({
    srcYaml: baseYaml(),
    relay: { name: "高速中转", type: "select", proxies: ["vps1"] },
    residentials: [{ name: "住宅-1", type: "socks5", server: "h", port: 1, username: "u", password: "p" }],
    residentialGroup: "住宅节点",
    directResidentials: [DIRECT_NODE],
    directResidentialGroup: "直连住宅",
    aiExitGroup: "AI 总出口",
    aiRules: { target: "AI 总出口", domains: ["DOMAIN-SUFFIX,anthropic.com"], providers: [] },
  }));
  const g = out["proxy-groups"].find((x) => x.name === "AI 总出口");
  assert.ok(g, "总出口组存在");
  assert.equal(g.type, "select");
  assert.deepEqual(g.proxies, ["直连住宅", "住宅节点"], "直连组在前、中转组在后");
});

test("buildYaml: portMappings 生成 IN-PORT 规则", () => {
  const outYaml = buildYaml({
    srcYaml: baseYaml(),
    directResidentials: [DIRECT_NODE],
    directResidentialGroup: "直连住宅",
    portMappings: [{ port: 1080, type: "socks", target: DIRECT_NODE.name }],
  });
  assert.ok(outYaml.includes("IN-PORT,1080," + DIRECT_NODE.name));
});

// ------- generate-script.js -------

test("buildOverrideScript: 输出含 DIRECT_RESIDENTIALS 常量", () => {
  const script = buildOverrideScript({
    directResidentials: [DIRECT_NODE],
    directResidentialGroup: "直连住宅",
  });
  assert.match(script, /const DIRECT_RESIDENTIALS = /);
  assert.match(script, /const DIRECT_RESIDENTIAL_GROUP = /);
  assert.ok(script.includes("reality-opts"), "节点完整字段被内联");
  assert.ok(script.includes("直连住宅"), "分组名被内联");
});

test("buildOverrideScript: 生成的 main() 运行时注入直连住宅、不挂 dialer-proxy", () => {
  const script = buildOverrideScript({
    directResidentials: [DIRECT_NODE],
    directResidentialGroup: "直连住宅",
  });
  const main = new Function(script + "\n;return main;")();
  const out = main({ proxies: [], "proxy-groups": [], rules: [] });
  const injected = out.proxies.find((p) => p.name === DIRECT_NODE.name);
  assert.ok(injected, "节点已注入");
  assert.equal(injected["dialer-proxy"], undefined, "不应有 dialer-proxy");
  assert.deepEqual(injected["reality-opts"], DIRECT_NODE["reality-opts"]);
  const group = out["proxy-groups"].find((g) => g.name === "直连住宅");
  assert.ok(group, "建了直连住宅分组");
  assert.equal(group.type, "select");
  assert.deepEqual(group.proxies, [DIRECT_NODE.name]);
});

test("buildOverrideScript: aiExitGroup 运行时创建总出口组（直连+住宅）", () => {
  const script = buildOverrideScript({
    relay: { name: "高速中转", type: "select", proxies: ["x"] },
    residentials: [{ name: "住宅-1", type: "socks5", server: "h", port: 1, username: "u", password: "p" }],
    residentialGroup: "住宅节点",
    directResidentials: [DIRECT_NODE],
    directResidentialGroup: "直连住宅",
    aiExitGroup: "AI 总出口",
  });
  assert.match(script, /const AI_EXIT_GROUP = /);
  const main = new Function(script + "\n;return main;")();
  const out = main({ proxies: [], "proxy-groups": [], rules: [] });
  const g = out["proxy-groups"].find((x) => x.name === "AI 总出口");
  assert.ok(g, "总出口组运行时已建");
  assert.deepEqual(g.proxies, ["直连住宅", "住宅节点"]);
});

// 生成的脚本要能当"配置文件"用：用户直接在里面增删改代理数组，保存即生效，
// 不必回生成器重跑一遍。这要求代理常量以缩进多行形态内联，而不是压成一行。
function editableOpts(over) {
  return Object.assign(
    {
      relay: { name: "高速中转", type: "select", proxies: ["vps1"] },
      residentials: [
        { name: "住宅-1", type: "socks5", server: "1.2.3.4", port: 8080, username: "u1", password: "p1", udp: true },
        { name: "住宅-2", type: "socks5", server: "5.6.7.8", port: 8080, username: "u2", password: "p2", udp: true },
      ],
      residentialGroup: "住宅节点",
    },
    over
  );
}

test("buildOverrideScript: 代理常量以多行缩进内联，空值仍保持单行", () => {
  const script = buildOverrideScript(editableOpts());
  assert.match(script, /const RELAY = \{\n  "name": "高速中转",\n/);
  assert.match(script, /const RESIDENTIALS = \[\n  \{\n    "name": "住宅-1",\n/);
  // 未启用的常量不该被缩进撑成多行，否则脚本里全是空壳噪音
  assert.match(script, /const DIRECT_RESIDENTIALS = \[\];/);
  assert.match(script, /const PORT_MAPPINGS = \[\];/);
  assert.match(script, /const AI_RULES = null;/);
});

test("buildOverrideScript: 手工改写 RESIDENTIALS 后脚本直接生效，无需重新生成", () => {
  const script = buildOverrideScript(editableOpts());
  // 模拟用户在编辑器里改脚本：改掉一个节点的 server，并在数组开头追加一个新节点
  const added = [
    'const RESIDENTIALS = [',
    '  {',
    '    "name": "住宅-9",',
    '    "type": "socks5",',
    '    "server": "8.8.8.8",',
    '    "port": 9090,',
    '    "username": "u9",',
    '    "password": "p9",',
    '    "udp": true',
    '  },',
    '',
  ].join("\n");
  const edited = script
    .replace('"server": "1.2.3.4"', '"server": "9.9.9.9"')
    .replace("const RESIDENTIALS = [\n", added);
  assert.notEqual(edited, script, "脚本必须是可被逐行编辑的形态");

  const out = vmRunHook(edited, {
    proxies: [{ name: "vps1", type: "ss", server: "1.2.3.4", port: 443 }],
    "proxy-groups": [],
    rules: [],
  });
  const edited1 = out.proxies.find((p) => p.name === "住宅-1");
  assert.equal(edited1.server, "9.9.9.9", "改过的 server 生效");
  const added9 = out.proxies.find((p) => p.name === "住宅-9");
  assert.ok(added9, "手工追加的节点被注入");
  assert.equal(added9["dialer-proxy"], "高速中转", "追加的节点同样自动挂中转");
  const group = out["proxy-groups"].find((g) => g.name === "住宅节点");
  assert.deepEqual(group.proxies, ["住宅-9", "住宅-1", "住宅-2"], "住宅组自动跟随数组");
});

// ------- generate-yaml.js: buildYaml + runHook 注入 -------

test("buildYaml: 注入 runHook，extensionScript 修改 params", () => {
  const outYaml = buildYaml(
    { srcYaml: baseYaml(), extensionScript: "function main(p){ p.__hooked = true; return p; }" },
    { runHook: vmRunHook }
  );
  const out = yaml.load(outYaml);
  assert.strictEqual(out.__hooked, true, "runHook 被调用且修改了 params");
});

test("buildYaml: 缺少 runHook 且有 extensionScript 抛 HttpError(422)", () => {
  assert.throws(
    () => buildYaml(
      { srcYaml: baseYaml(), extensionScript: "function main(p){return p;}" },
      {}
    ),
    (e) => e instanceof HttpError && e.status === 422
  );
});

// ---- DNS 防泄漏：两条输出路径必须产出同一份 dns 配置 ----
// 该配置在 generate-yaml.js 与 generate-script.js 各有一份（孪生实现），
// 极易改一处漏一处，故用产出比对钉住，而非靠人眼比源码。

function dnsOpts(over) {
  return { relay: { name: "高速中转", type: "select", proxies: ["vps1"] }, dnsAntiLeak: true, ...over };
}

test("buildYaml: DNS 防泄漏含内联 fake-ip-filter 兜底（规则集拉取失败时不致内网全被 fake-ip）", () => {
  const out = yaml.load(buildYaml({ ...dnsOpts(), srcYaml: baseYaml() }, {}));
  const f = out.dns["fake-ip-filter"];
  assert.ok(f.includes("rule-set:fakeipfilter_domain"), "保留远程规则集");
  // 内核默认列表被覆盖后，这些必须由内联兜底补回
  ["localhost", "+.lan", "+.msftconnecttest.com", "+.in-addr.arpa"].forEach((d) => {
    assert.ok(f.includes(d), `兜底缺少 ${d}`);
  });
});

test("buildYaml: DNS 防泄漏同时关闭顶层 ipv6（dns.ipv6 只管 AAAA 应答，拦不住 IPv6 拨号）", () => {
  const out = yaml.load(buildYaml({ ...dnsOpts(), srcYaml: baseYaml() }, {}));
  assert.strictEqual(out.dns.ipv6, false, "dns.ipv6");
  assert.strictEqual(out.ipv6, false, "顶层 ipv6");
});

test("DNS 防泄漏：YAML 与 Script 两条路径产出的 dns 段逐字一致", () => {
  const y = yaml.load(buildYaml({ ...dnsOpts(), srcYaml: baseYaml() }, {}));
  const s = vmRunHook(buildOverrideScript(dnsOpts()), yaml.load(baseYaml()));
  // Script 路径的对象在 vm 沙箱内创建，属另一个 realm，原型不同一 —— deepStrictEqual
  // 会因此对结构相同的对象判不等。故先经 JSON 归一化，只比结构。
  const plain = (o) => (o === undefined ? null : JSON.parse(JSON.stringify(o)));
  assert.deepStrictEqual(plain(s.dns), plain(y.dns), "两版 dns 段已走样");
  assert.deepStrictEqual(plain(s.sniffer), plain(y.sniffer), "两版 sniffer 段已走样");
  assert.deepStrictEqual(plain(s.tun), plain(y.tun), "两版 tun 段已走样");
  assert.deepStrictEqual(
    plain(s["rule-providers"]["fakeipfilter_domain"]),
    plain(y["rule-providers"]["fakeipfilter_domain"]),
    "两版 fakeip 规则集已走样"
  );
  assert.strictEqual(s.ipv6, y.ipv6, "两版顶层 ipv6 已走样");
});

test("未启用 DNS 防泄漏时不注入 dns，也不动顶层 ipv6", () => {
  const out = yaml.load(buildYaml({ ...dnsOpts({ dnsAntiLeak: false }), srcYaml: baseYaml() }, {}));
  assert.strictEqual(out.dns, undefined);
  assert.strictEqual(out.ipv6, undefined);
});

test("buildYaml: dns 段直接取自 buildDnsSection，无第二份实现", () => {
  const opts = dnsOpts({ dnsLan: true, dnsTun: true, aiExitGroup: "AI 总出口", aiRules: { target: "AI 总出口", domains: ["DOMAIN-SUFFIX,claude.ai"], providers: [] } });
  const out = yaml.load(buildYaml({ ...opts, srcYaml: baseYaml() }, {}));
  assert.deepStrictEqual(out.dns, buildDnsSection(opts).dns);
});

test("buildYaml: AI 域名派生的 nameserver-policy 经 AI 总出口解析", () => {
  const out = yaml.load(buildYaml({
    ...dnsOpts({ aiExitGroup: "AI 总出口", aiRules: { target: "AI 总出口", domains: ["DOMAIN-SUFFIX,claude.ai"], providers: [] } }),
    srcYaml: baseYaml(),
  }, {}));
  assert.deepStrictEqual(out.dns["nameserver-policy"]["+.claude.ai"], ["https://1.1.1.1/dns-query#AI 总出口"]);
});

test("buildYaml: dnsPolicyCollapse 透传到 nameserver-policy", () => {
  const out = yaml.load(buildYaml({
    ...dnsOpts({ dnsPolicyCollapse: ["azureedge.net"], aiRules: { target: "住宅节点", domains: ["DOMAIN,openaiapi-site.azureedge.net"], providers: [] } }),
    srcYaml: baseYaml(),
  }, {}));
  const policy = out.dns["nameserver-policy"];
  assert.ok(policy["+.azureedge.net"], "自定义收敛后缀生效");
  assert.strictEqual(policy["+.sift.com"], undefined, "默认收敛表已被整表覆盖");
});

test("buildOverrideScript: dnsPolicyCollapse 内联进生成脚本", () => {
  const script = buildOverrideScript(dnsOpts({
    dnsPolicyCollapse: ["azureedge.net"],
    aiRules: { target: "住宅节点", domains: ["DOMAIN,openaiapi-site.azureedge.net"], providers: [] },
  }));
  assert.match(script, /\+\.azureedge\.net/);
  assert.doesNotMatch(script, /\+\.sift\.com/);
});

test("buildYaml: dnsTun 保留订阅里已有的 tun.stack", () => {
  const src = yaml.dump({ proxies: [{ name: "vps1", type: "ss", server: "1.2.3.4", port: 443 }], "proxy-groups": [], rules: [], tun: { stack: "gvisor" } });
  const out = yaml.load(buildYaml({ ...dnsOpts({ dnsTun: true }), srcYaml: src }, {}));
  assert.strictEqual(out.tun.stack, "gvisor", "已有 stack 优先");
  assert.strictEqual(out.tun.enable, true);
});

test("未启用 DNS 防泄漏时 script 路径也不注入 dns/sniffer/tun", () => {
  const out = vmRunHook(buildOverrideScript(dnsOpts({ dnsAntiLeak: false })), yaml.load(baseYaml()));
  assert.deepStrictEqual(Object.keys(out.dns), [], "dns 保持初始化后的空对象");
  assert.strictEqual(out.sniffer, undefined);
  assert.strictEqual(out.tun, undefined);
  assert.strictEqual(out.ipv6, undefined);
});

// ---- Web UI 默认 AI 规则列表：内容与可解析性 ----
// 默认列表写在 index.html 的 textarea 里，无法被打字机检查。此处从 HTML 提取后
// 过一遍真实的规则构造函数，避免手滑写坏一行却要到用户生成时才暴露。

function uiDefaultAIRules() {
  const html = require("node:fs").readFileSync(require("node:path").join(__dirname, "../web/index.html"), "utf8");
  const m = html.match(/<textarea id="aiDomains"[^>]*>([\s\S]*?)<\/textarea>/);
  assert.ok(m, "index.html 里应存在 aiDomains textarea");
  return m[1].split("\n").map((l) => l.trim()).filter((l) => l && !l.startsWith("#"));
}

test("UI 默认 AI 规则：每行都能构造出合法的 Clash 规则", () => {
  const known = new Set([
    "DOMAIN", "DOMAIN-SUFFIX", "DOMAIN-KEYWORD", "DOMAIN-REGEX",
    "GEOSITE", "GEOIP", "IP-CIDR", "IP-CIDR6", "IP-ASN", "PROCESS-NAME",
  ]);
  uiDefaultAIRules().forEach((line) => {
    const out = buildAIRuleLine(line, "AI 总出口");
    const parts = out.split(",");
    assert.ok(known.has(parts[0]), `未知规则类型: ${line}`);
    assert.ok(parts[1] && parts[1].length > 0, `匹配内容为空: ${line}`);
    assert.strictEqual(parts[2], "AI 总出口", `目标未正确插入: ${line}`);
  });
});

test("UI 默认 AI 规则：覆盖 OpenAI 与 Anthropic 两条线的核心域名", () => {
  const rules = uiDefaultAIRules();
  ["openai.com", "chatgpt.com", "sora.com", "claude.ai", "claude.com", "anthropic.com"].forEach((d) => {
    assert.ok(rules.includes(`DOMAIN-SUFFIX,${d}`), `默认列表缺少 DOMAIN-SUFFIX,${d}`);
  });
  ["GEOSITE,openai", "GEOSITE,anthropic"].forEach((g) => {
    assert.ok(rules.includes(g), `默认列表缺少 ${g}`);
  });
});

test("UI 默认 AI 规则：覆盖 Google AI 核心域名", () => {
  const rules = uiDefaultAIRules();
  [
    "gemini.google.com", "aistudio.google.com", "notebooklm.google.com", "labs.google",
    "generativelanguage.googleapis.com", "aiplatform.googleapis.com", "antigravity.google",
  ].forEach((d) => {
    assert.ok(rules.includes(`DOMAIN-SUFFIX,${d}`), `默认列表缺少 DOMAIN-SUFFIX,${d}`);
  });
  assert.ok(rules.includes("DOMAIN,cloudcode-pa.googleapis.com"), "默认列表缺少 Code Assist 后端");
  assert.ok(rules.includes("GEOSITE,google-deepmind"), "默认列表缺少 GEOSITE,google-deepmind");
});

test("UI 默认 AI 规则：Gemini 页面依赖的 Google 域名精确匹配走 AI 出口", () => {
  const rules = uiDefaultAIRules();
  [
    "accounts.google.com",
    "www.google.com",
    "play.google.com",
    "apis.google.com",
    "ogs.google.com",
    "waa-pa.clients6.google.com",
    "ogads-pa.clients6.google.com",
    "www.google-analytics.com",
    "www.googletagmanager.com",
  ].forEach((d) => {
    assert.ok(rules.includes(`DOMAIN,${d}`), `默认列表缺少 DOMAIN,${d}`);
    assert.ok(!rules.includes(`DOMAIN-SUFFIX,${d}`), `${d} 应精确匹配，不用 DOMAIN-SUFFIX`);
  });
});

test("UI 默认 AI 规则：不把 Google 通用域名整体带进 AI 出口", () => {
  const rules = uiDefaultAIRules();
  ["google.com", "googleapis.com", "gstatic.com", "googleusercontent.com"].forEach((d) => {
    assert.ok(!rules.includes(`DOMAIN-SUFFIX,${d}`), `不应包含 DOMAIN-SUFFIX,${d}`);
  });
  assert.ok(!rules.includes("GEOSITE,google"), "不应包含 GEOSITE,google");
});

test("UI 默认 AI 规则：无重复行", () => {
  const rules = uiDefaultAIRules();
  const dup = rules.filter((r, i) => rules.indexOf(r) !== i);
  assert.deepStrictEqual(dup, [], `存在重复规则: ${dup.join(" / ")}`);
});

// ---- dialer-proxy 自环防御：两条生成路径必须都拦 ----
// 住宅节点挂 dialer-proxy → 中转组；若中转组候选里又含该住宅节点，
// 就形成自环。YAML 路径原本已拦，Script 路径此前会静默产出坏配置。

function loopOpts(over) {
  return {
    relay: { name: "高速中转", type: "select", proxies: ["vps1", "住宅-1"] },
    residentials: [{ name: "住宅-1", type: "socks5", server: "h", port: 1, username: "u", password: "p" }],
    residentialGroup: "住宅节点",
    ...over,
  };
}

test("buildOverrideScript: 中转组候选含住宅节点名时抛 HttpError(400)", () => {
  assert.throws(
    () => buildOverrideScript(loopOpts()),
    (e) => e instanceof HttpError && e.status === 400
  );
});

test("buildOverrideScript: 自环错误信息指出冲突的节点名", () => {
  assert.throws(() => buildOverrideScript(loopOpts()), /住宅-1/);
});

test("buildOverrideScript: 中转组候选与住宅节点无交集时正常生成", () => {
  const script = buildOverrideScript(loopOpts({
    relay: { name: "高速中转", type: "select", proxies: ["vps1"] },
  }));
  assert.match(script, /const RELAY = /);
});

test("buildYaml 与 buildOverrideScript 对同一自环配置给出一致的拒绝", () => {
  const opts = loopOpts();
  const yErr = (() => { try { buildYaml({ ...opts, srcYaml: baseYaml() }, {}); } catch (e) { return e; } })();
  const sErr = (() => { try { buildOverrideScript(opts); } catch (e) { return e; } })();
  assert.ok(yErr instanceof HttpError && sErr instanceof HttpError, "两条路径都应抛 HttpError");
  assert.strictEqual(sErr.status, yErr.status, "状态码应一致");
  assert.strictEqual(sErr.message, yErr.message, "错误信息应一致");
});

test("UI 默认 AI 规则：含 Cloudflare 出口 IP 检测端点", () => {
  const rules = uiDefaultAIRules();
  ["cloudflare.com", "www.cloudflare.com", "speed.cloudflare.com"].forEach((d) => {
    assert.ok(rules.includes(`DOMAIN,${d}`), `默认列表缺少检测端点 DOMAIN,${d}`);
  });
});

test("UI 默认 AI 规则：检测端点用 DOMAIN 精确匹配，不波及其它 cloudflare 子域", () => {
  const rules = uiDefaultAIRules();
  assert.ok(
    !rules.includes("DOMAIN-SUFFIX,cloudflare.com"),
    "不应使用 DOMAIN-SUFFIX，否则 dash/api 等子域会一并走 AI 出口"
  );
});

test("UI 默认 AI 规则：含 DNS 泄漏自检站，且与 AI 同链路", () => {
  const rules = uiDefaultAIRules();
  ["dnsleaktest.com", "bash.ws", "ipleak.net"].forEach((d) => {
    assert.ok(rules.includes(`DOMAIN-SUFFIX,${d}`), `默认列表缺少自检站 DOMAIN-SUFFIX,${d}`);
  });
});

test("UI 默认 AI 规则：自检段排在最前，不必滚动即可看到", () => {
  const rules = uiDefaultAIRules();
  const selfCheck = rules.slice(0, 6);
  ["cloudflare.com", "www.cloudflare.com", "speed.cloudflare.com"].forEach((d) =>
    assert.ok(selfCheck.includes(`DOMAIN,${d}`), `${d} 应在开头的自检段内`));
  ["dnsleaktest.com", "bash.ws", "ipleak.net"].forEach((d) =>
    assert.ok(selfCheck.includes(`DOMAIN-SUFFIX,${d}`), `${d} 应在开头的自检段内`));
});

// ---- proxy-server-nameserver 继承订阅（分区解析机场，如 MESL） ----

function yamlWithDns() {
  const o = yaml.load(baseYaml());
  o.dns = { enable: true, nameserver: ["https://zone.rlose.com:39933/api-query", "https://1.1.1.1/dns-query"] };
  return o;
}

test("DNS 防泄漏：两条路径都继承订阅 nameserver 作为 proxy-server-nameserver", () => {
  const plain = (o) => JSON.parse(JSON.stringify(o));
  const y = yaml.load(buildYaml({ ...dnsOpts(), srcYaml: yaml.dump(yamlWithDns()) }, {}));
  const s = vmRunHook(buildOverrideScript(dnsOpts()), yamlWithDns());
  assert.deepStrictEqual(y.dns["proxy-server-nameserver"], ["https://zone.rlose.com:39933/api-query"]);
  assert.deepStrictEqual(plain(s.dns), plain(y.dns), "两版 dns 段已走样");
});

test("DNS 防泄漏：继承只动 proxy-server-nameserver，其余防泄漏字段不变", () => {
  const y = yaml.load(buildYaml({ ...dnsOpts(), srcYaml: yaml.dump(yamlWithDns()) }, {}));
  const ref = buildDnsSection(dnsOpts()).dns;
  assert.deepStrictEqual(y.dns.nameserver, ref.nameserver);
  assert.deepStrictEqual(y.dns["direct-nameserver"], ref["direct-nameserver"]);
  assert.deepStrictEqual(y.dns["nameserver-policy"], ref["nameserver-policy"]);
});


// ---- 端口入口监听地址 ----
// mihomo 的 listener 只认 listen 字段；写成 address 会被静默忽略并退回监听所有网卡，
// 等于在局域网上开了一个无密码代理。

function listenerFromYaml(pm) {
  const out = buildYaml({ srcYaml: "proxies: []\nproxy-groups: []\nrules: []\n", portMappings: [pm] });
  return yaml.load(out).listeners[0];
}

function listenerFromScript(pm) {
  const script = buildOverrideScript({ portMappings: [pm] });
  return vmRunHook(script, { proxies: [], "proxy-groups": [], rules: [] }).listeners[0];
}

[["buildYaml", listenerFromYaml], ["buildOverrideScript", listenerFromScript]].forEach(([name, run]) => {
  test(`${name}: 端口入口默认只监听本机，用 listen 字段`, () => {
    const l = run({ port: 1080, type: "socks", target: "DIRECT" });
    assert.strictEqual(l.listen, "127.0.0.1");
    assert.strictEqual(l.address, undefined, "address 不是 mihomo 的有效字段");
  });

  test(`${name}: 端口入口保留自定义监听地址`, () => {
    const l = run({ port: 1080, type: "socks", target: "DIRECT", address: "192.168.1.2" });
    assert.strictEqual(l.listen, "192.168.1.2");
  });
});

// ---- STUN（WebRTC）防泄漏 / 普通域名 DNS 走 AI 总出口 ----

const STUN_MATCH = "AND,((NETWORK,UDP),(DST-PORT,3478-3481/5349-5350/19302-19309))";

function privacyOpts(over) {
  return {
    relay: { name: "高速中转", type: "select", proxies: ["vps1"] },
    residentials: [{ name: "住宅-1", type: "socks5", server: "h", port: 1, udp: true }],
    residentialGroup: "住宅节点",
    directResidentialGroup: "直连住宅",
    aiExitGroup: "AI 总出口",
    aiRules: { target: "AI 总出口", domains: ["claude.ai"], providers: [] },
    portMappings: [{ port: 1081, type: "socks", target: "住宅-1" }],
    dnsAntiLeak: true,
    ...over,
  };
}

const PRIVACY_SRC = {
  proxies: [{ name: "vps1", type: "socks5", server: "v", port: 1 }],
  "proxy-groups": [],
  rules: ["MATCH,DIRECT"],
};

const PRIVACY_PATHS = [
  ["buildYaml", (o) => yaml.load(buildYaml({ srcYaml: yaml.dump(PRIVACY_SRC), ...o }))],
  ["buildOverrideScript", (o) => vmRunHook(buildOverrideScript(o), JSON.parse(JSON.stringify(PRIVACY_SRC)))],
];

PRIVACY_PATHS.forEach(([name, run]) => {
  test(`${name}: stunGuard 在 IN-PORT 之后、AI 规则之前写入，并以 REJECT 兜底`, () => {
    const { rules } = run(privacyOpts({ stunGuard: true }));
    // IN-PORT 优先：各端口映射的 UDP 须跟随自己的出口；
    // REJECT 兜底：目标不支持 UDP（如 http 住宅）时 mihomo 会跳过规则继续匹配，不拦就会回落直连
    assert.deepEqual(Array.from(rules), [
      "IN-PORT,1081,住宅-1",
      `${STUN_MATCH},AI 总出口`,
      `${STUN_MATCH},REJECT`,
      "DOMAIN-SUFFIX,claude.ai,AI 总出口",
      "MATCH,DIRECT",
    ]);
  });

  test(`${name}: 未开总出口时 stunGuard 用 AI 规则目标`, () => {
    const { rules } = run(privacyOpts({
      stunGuard: true, aiExitGroup: "", aiRules: { target: "住宅节点", domains: ["claude.ai"], providers: [] },
    }));
    assert.ok(Array.from(rules).includes(`${STUN_MATCH},住宅节点`));
  });

  test(`${name}: 无住宅出口或未开启时不写 STUN 规则`, () => {
    const none = run(privacyOpts({ stunGuard: true, residentials: [], aiRules: null, portMappings: [] }));
    const off = run(privacyOpts({}));
    [none, off].forEach((r) => assert.ok(!Array.from(r.rules).some((x) => x.includes("DST-PORT"))));
  });

  test(`${name}: dnsViaAiExit 让兜底 nameserver 经 AI 总出口发出`, () => {
    const { dns } = run(privacyOpts({ dnsViaAiExit: true }));
    assert.deepEqual(Array.from(dns.nameserver), [
      "https://1.1.1.1/dns-query#AI 总出口", "https://8.8.8.8/dns-query#AI 总出口",
    ]);
  });

  test(`${name}: dnsViaAiExit 关闭或总出口无成员时仍用 #RULES`, () => {
    const off = run(privacyOpts({}));
    const none = run(privacyOpts({ dnsViaAiExit: true, residentials: [], aiRules: null, portMappings: [] }));
    [off, none].forEach((r) => assert.ok(Array.from(r.dns.nameserver).every((x) => x.endsWith("#RULES"))));
  });
});

// ---- Google 全部服务走 AI 出口 ----

const GOOGLE_SRC = {
  proxies: [{ name: "vps1", type: "socks5", server: "v", port: 1 }],
  "proxy-groups": [
    { name: "广告拦截", type: "select", proxies: ["REJECT", "DIRECT"] },
    { name: "国外媒体", type: "select", proxies: ["vps1"] },
    { name: "兜底", type: "select", proxies: ["vps1"] },
  ],
  rules: [
    "DOMAIN-SUFFIX,ads.google.com,广告拦截",
    "DOMAIN-SUFFIX,mtalk.google.com,DIRECT",
    "DOMAIN-KEYWORD,youtube,国外媒体",
    "DOMAIN-SUFFIX,youtube.com,国外媒体",
    "MATCH,兜底",
  ],
};

// 简易规则匹配：只覆盖测试用到的类型，按顺序返回第一条命中的目标
function routeOf(rules, host) {
  for (const r of rules) {
    const [t, m, x] = r.split(",");
    if (t === "DOMAIN" && host === m) return x;
    if (t === "DOMAIN-SUFFIX" && (host === m || host.endsWith("." + m))) return x;
    if (t === "DOMAIN-KEYWORD" && host.includes(m)) return x;
    if (t === "MATCH") return m;
  }
  return "";
}

const GOOGLE_PATHS = [
  ["buildYaml", (o) => yaml.load(buildYaml({ srcYaml: yaml.dump(GOOGLE_SRC), ...o }))],
  ["buildOverrideScript", (o) => vmRunHook(buildOverrideScript(o), JSON.parse(JSON.stringify(GOOGLE_SRC)))],
];

GOOGLE_PATHS.forEach(([name, run]) => {
  test(`${name}: googleAll 让 Google 服务走 AI 出口，大流量与广告按订阅原规则`, () => {
    const rules = Array.from(run(privacyOpts({ googleAll: true, portMappings: [] })).rules);
    const expect = {
      "claude.ai": "AI 总出口",
      "mail.google.com": "AI 总出口",
      "www.googleapis.com": "AI 总出口",
      "fonts.gstatic.com": "AI 总出口",
      "gemini.google": "AI 总出口",
      "mtalk.google.com": "AI 总出口", // 订阅的直连不保留
      "ads.google.com": "广告拦截", // 订阅的拦截保留
      "dl.google.com": "兜底", // 大流量：订阅无专门规则 → MATCH
      "youtubei.googleapis.com": "国外媒体", // 大流量：按订阅 KEYWORD 规则
      "www.youtube.com": "国外媒体", // 不在 Google 后缀表内，照旧
      "rr1.googlevideo.com": "兜底",
    };
    Object.entries(expect).forEach(([h, t]) => assert.strictEqual(routeOf(rules, h), t, h));
    // AI 规则排在 Google 规则之前
    assert.ok(rules.indexOf("DOMAIN-SUFFIX,claude.ai,AI 总出口") < rules.indexOf("DOMAIN-SUFFIX,google.com,AI 总出口"));
  });

  test(`${name}: 未勾选或无 AI 规则时不写 Google 规则`, () => {
    const off = Array.from(run(privacyOpts({ portMappings: [] })).rules);
    const noAI = Array.from(run(privacyOpts({ googleAll: true, aiRules: null, portMappings: [] })).rules);
    [off, noAI].forEach((r) => assert.ok(!r.includes("DOMAIN-SUFFIX,google.com,AI 总出口")));
  });
});

test("buildOverrideScript: 未勾选 googleAll 时脚本不内嵌 Google 规则函数", () => {
  const off = buildOverrideScript(privacyOpts({}));
  const on = buildOverrideScript(privacyOpts({ googleAll: true }));
  assert.ok(!off.includes("function buildGoogleAllRules"));
  assert.ok(on.includes("function buildGoogleAllRules"));
});
