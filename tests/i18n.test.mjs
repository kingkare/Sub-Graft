import test from "node:test";
import assert from "node:assert/strict";
import {
  DEFAULT_LOCALE,
  SUPPORTED_LOCALES,
  detectBrowserLocale,
  getLocale,
  isEnglish,
  normalizeLocale,
  parseAcceptLanguage,
  resolveLocale,
  setLocale,
  subscribeLocale,
  tx,
} from "../src/shared/i18n.js";
import {
  backendDisplayName,
  clashListenerTypes,
  newBuiltinBackend,
  newProject,
  ruleTypeLabel,
  ruleTypesFor,
  selectedTemplate,
  singboxDnsActions,
  singboxInboundTypes,
  singboxOutboundTypes,
  singboxRouteActions,
  templateDisplayName,
  templatesFor,
  validateProject,
  xrayExtraInboundTypes,
} from "../src/shared/model.js";
import { editorThemes } from "../src/shared/editor-themes.js";
import { availableNavItems, sectionName } from "../src/utils/nav.js";
import {
  fragmentDisplayName,
  ruleDisplayName,
  splitFieldLabel,
} from "../src/utils/format-label.js";
import { apiRequest, parseBackendAddress } from "../src/utils/api.js";
import { createSubGraftStore } from "../src/stores/index.js";

test("i18n locale normalization, Accept-Language parsing, and browser detection work accurately", (t) => {
  assert.equal(DEFAULT_LOCALE, "zh-CN");
  assert.deepEqual(SUPPORTED_LOCALES, ["zh-CN", "en"]);
  assert.equal(normalizeLocale("en-US"), "en");
  assert.equal(normalizeLocale("EN_GB"), "en");
  assert.equal(normalizeLocale("zh-Hans"), "zh-CN");
  assert.equal(normalizeLocale("fr", { strict: true }), "");
  assert.equal(normalizeLocale("fr"), "zh-CN");

  // Missing Accept-Language defaults to zh-CN for backward compatibility
  assert.equal(parseAcceptLanguage(undefined), "zh-CN");
  assert.equal(parseAcceptLanguage(""), "zh-CN");
  assert.equal(parseAcceptLanguage("en-US,en;q=0.9,zh-CN;q=0.8"), "en");
  assert.equal(parseAcceptLanguage("zh-CN,zh;q=0.9,en;q=0.8"), "zh-CN");
  assert.equal(parseAcceptLanguage("en;q=0.5, zh-TW;q=0.9"), "zh-CN");
  assert.equal(parseAcceptLanguage("fr-FR, en;q=0.7"), "en");

  const origNav = Object.getOwnPropertyDescriptor(globalThis, "navigator");
  t.after(() => {
    if (origNav) Object.defineProperty(globalThis, "navigator", origNav);
    else delete globalThis.navigator;
    setLocale("zh-CN");
  });

  Object.defineProperty(globalThis, "navigator", {
    value: { languages: ["en-US", "en"] },
    configurable: true,
  });
  assert.equal(detectBrowserLocale(), "en");

  Object.defineProperty(globalThis, "navigator", {
    value: { languages: ["ja-JP"] },
    configurable: true,
  });
  assert.equal(detectBrowserLocale(), "en");

  Object.defineProperty(globalThis, "navigator", {
    value: { languages: ["zh-CN", "en"] },
    configurable: true,
  });
  assert.equal(detectBrowserLocale(), "zh-CN");

  assert.equal(resolveLocale("en"), "en");
  assert.equal(resolveLocale("zh-CN"), "zh-CN");

  const seen = [];
  const off = subscribeLocale((loc) => seen.push(loc));
  setLocale("en");
  assert.equal(getLocale(), "en");
  assert.equal(isEnglish(), true);
  assert.equal(tx("中文", "English"), "English");
  assert.equal(tx("中文", "English", "zh-CN"), "中文");
  off();
  setLocale("zh-CN");
  assert.deepEqual(seen, ["en"]);
});

test("English model helpers omit native config field names and localize templates/options", () => {
  assert.equal(ruleTypeLabel("domain_suffix", "clash", "zh-CN"), "DOMAIN-SUFFIX（域名后缀）");
  assert.equal(ruleTypeLabel("domain_suffix", "clash", "en"), "Domain Suffix");
  assert.equal(ruleTypeLabel("ruleset", "singbox", "en"), "Remote Ruleset");
  assert.equal(ruleTypeLabel("custom", "clash", "en"), "Custom YAML");
  assert.equal(ruleTypeLabel("all", "clash", "en"), "All Traffic (Unconditional)");

  for (const client of ["clash", "singbox", "xray", "loon", "quantumultx", "shadowrocket"]) {
    const enTypes = ruleTypesFor(client, "en");
    assert.ok(enTypes.length > 0);
    for (const [, label] of enTypes) {
      assert.doesNotMatch(label, /[\u4e00-\u9fff]/);
      assert.doesNotMatch(label, /（|）/);
    }
  }

  for (const fn of [
    singboxOutboundTypes,
    singboxRouteActions,
    singboxDnsActions,
    singboxInboundTypes,
    clashListenerTypes,
    xrayExtraInboundTypes,
  ]) {
    for (const [, label] of fn("en")) {
      assert.doesNotMatch(label, /[\u4e00-\u9fff]/);
      assert.doesNotMatch(label, /（|）/);
    }
  }

  const enTpls = templatesFor("clash", "en");
  assert.equal(enTpls[0].name, "Full Routing + AdBlock");
  assert.equal(enTpls[1].name, "Default Routing");
  assert.equal(templateDisplayName("routing", "完整分流+去广告", "en"), "Full Routing + AdBlock");
  assert.equal(templateDisplayName("simple", "默认分流", "en"), "Default Routing");
  assert.equal(templateDisplayName("custom", "自定义配置", "en"), "Custom Config");
  assert.equal(templateDisplayName("custom-1", "My Setup", "en"), "My Setup");

  assert.equal(backendDisplayName(newBuiltinBackend(), "en"), "Built-in Backend");
  assert.equal(backendDisplayName({ id: "c1", name: "My Server" }, "en"), "My Server");

  for (const [, , desc] of editorThemes("en")) {
    assert.doesNotMatch(desc, /[\u4e00-\u9fff]/);
  }
});

test("nav, format-label, and api utilities localize cleanly for English", async (t) => {
  const project = newProject();
  const enNav = availableNavItems(project, "en");
  assert.equal(enNav[0][2], "General");
  assert.equal(sectionName("groups", "clash", "en"), "Policy Groups");
  assert.equal(sectionName("groups", "xray", "en"), "Outbounds");

  assert.equal(ruleDisplayName({ type: "all" }, "clash", "rules", "en"), "All Traffic");
  assert.equal(ruleDisplayName({ type: "ruleset" }, "clash", "rules", "en"), "Ruleset");
  assert.equal(fragmentDisplayName({}, "en"), "Custom Config");
  assert.equal(splitFieldLabel("Log Level"), null);

  assert.throws(() => parseBackendAddress("not-a-url", "en"), /valid backend URL/i);

  let seenLang = "";
  t.mock.method(globalThis, "fetch", async (_url, init) => {
    seenLang = init.headers["Accept-Language"];
    return Response.json({ ok: true });
  });
  await apiRequest("/api/health", undefined, { base: "https://example.com", locale: "en" });
  assert.equal(seenLang, "en");
});

test("store locale switching is per-instance, persists in preferences, and survives undo", (t) => {
  const storeA = createSubGraftStore();
  const storeB = createSubGraftStore();
  t.after(() => {
    storeA.dispose();
    storeB.dispose();
    setLocale("zh-CN");
  });

  storeA.setLocale("en");
  storeB.setLocale("zh-CN");
  assert.equal(storeA.locale.value, "en");
  assert.equal(storeB.locale.value, "zh-CN");
  assert.equal(storeA.isEn.value, true);
  assert.equal(storeA.t("中文", "English"), "English");
  assert.equal(storeB.t("中文", "English"), "中文");
  assert.equal(storeA.navList.value[0][2], "General");
  assert.equal(storeB.navList.value[0][2], "常规设置");

  // Preferences validation preserves locale
  const validated = validateProject(storeA.state.project);
  assert.equal(validated.preferences.locale, "en");

  // Undo of a config edit does not revert UI language
  storeA.state.project.clients.clash.general.logLevel = "debug";
  storeA.save({ markCustom: true });
  assert.equal(storeA.undo(), true);
  assert.equal(storeA.locale.value, "en");

  // Toggle flips back to zh-CN
  storeA.toggleLocale();
  assert.equal(storeA.locale.value, "zh-CN");
});

test("compiler, validator, and section-sync emit English messages when locale is en while defaulting to zh-CN", async () => {
  const { compile, validate, validateEditor, validatePublishedArtifact } = await import("../src/shared/compiler.js");
  const { newProject } = await import("../src/shared/model.js");

  const project = newProject();
  const sb = project.clients.singbox;
  sb.groups = [{ id: "g1", name: "", type: "custom", values: "{ invalid json" }];

  const zhVal = validate(sb, "singbox", "template", { locale: "zh-CN" });
  assert.ok(zhVal.errors.some((e) => /[\u4e00-\u9fff]/.test(e)));

  const enVal = validate(sb, "singbox", "template", { locale: "en" });
  assert.ok(enVal.errors.length > 0);
  for (const err of enVal.errors) {
    assert.doesNotMatch(err, /[\u4e00-\u9fff]/, "Expected English validation error, got: " + err);
  }

  const enEditor = validateEditor({ client: "clash", scope: "full", text: "proxies: [unclosed", locale: "en" });
  assert.ok(enEditor.errors.length > 0);
  for (const err of enEditor.errors) assert.doesNotMatch(err, /[\u4e00-\u9fff]/);

  assert.throws(
    () => validatePublishedArtifact("singbox", JSON.stringify({ outbounds: [{ type: "block", tag: "b" }] }), { locale: "en" }),
    (err) => err instanceof Error && !/[\u4e00-\u9fff]/.test(err.message),
  );

  const clashRes = compile(project.clients.clash, "clash", { mode: "template", locale: "en" });
  assert.equal(clashRes.errors.length, 0);
  assert.match(clashRes.text, /^# Base template without subscription nodes/);

  // sing-box-lx English option catalogs & validation errors contain zero Chinese characters
  const { singboxOutboundTypes, singboxInboundTypes } = await import("../src/shared/model.js");
  for (const [, label] of [...singboxOutboundTypes("en", "singbox-lx"), ...singboxInboundTypes("en", "singbox-lx")]) {
    assert.doesNotMatch(label, /[\u4e00-\u9fff]/, "Expected English label, got: " + label);
  }
  const lx = project.clients["singbox-lx"];
  lx.lx.wgReadDatagramCount = 999;
  lx.groups.push({ id: "bad-chain", name: "C1", type: "chain", members: ["DIRECT"] });
  const enLxVal = validate(lx, "singbox-lx", "template", { locale: "en" });
  assert.ok(enLxVal.errors.length >= 2);
  for (const err of enLxVal.errors) {
    assert.doesNotMatch(err, /[\u4e00-\u9fff]/, "Expected English LX validation error, got: " + err);
  }
});

test("utils localize dates, stats, storage options, and editor diagnostics in English", async () => {
  const { sourceStats, sourceDates } = await import("../src/utils/subscriptions.js");
  const { storageOptions } = await import("../src/utils/storage.js");
  const { editorDiagnostic } = await import("../src/utils/editor-helpers.js");
  const { presetUrl } = await import("../src/utils/presets.js");

  const now = Date.UTC(2026, 5, 1, 12, 0, 0);
  const stats = sourceStats({ info: { total: 100 * 1024 ** 3, upload: 10 * 1024 ** 3, download: 10 * 1024 ** 3, expire: (now + 3 * 86400 * 1000) / 1000 } }, now, "en");
  assert.equal(stats.expiry, "Expires in 3 days");
  assert.equal(stats.expired, false);
  const expiredStats = sourceStats({ info: { expire: (now - 1000) / 1000 } }, now, "en");
  assert.equal(expiredStats.expiry, "Expired");
  assert.equal(expiredStats.expired, true);

  assert.deepEqual(
    sourceDates({ updatedAt: "invalid", info: { expire: 0 } }, "en"),
    { updated: "Not updated", expires: "Not provided" },
  );

  for (const [, label] of storageOptions("en")) {
    assert.doesNotMatch(label, /[\u4e00-\u9fff]/);
  }

  assert.throws(() => presetUrl("invalid", "simple", "en"), /Unsupported client/);

  const diag = editorDiagnostic("CONF section header on line 4 is invalid", "a\nb\nc\nd");
  assert.equal(diag.line, 4);
});

test("server i18n translates error payloads and preserves workspace client arrays", async () => {
  const { translateServerText, translateServerPayload } = await import("../src/server/i18n.mjs");

  assert.equal(translateServerText("接口不存在", "zh-CN"), "接口不存在");
  assert.doesNotMatch(translateServerText("接口不存在", "en"), /[\u4e00-\u9fff]/);
  assert.doesNotMatch(translateServerText("请求超过 12 MB", "en"), /[\u4e00-\u9fff]/);
  assert.doesNotMatch(translateServerText("发布不存在或管理凭据无效", "en"), /[\u4e00-\u9fff]/);
  assert.doesNotMatch(translateServerText("Xray 暂不支持参数或协议 hysteria2", "en"), /[\u4e00-\u9fff]/);

  const payload = translateServerPayload({
    ok: true,
    clients: ["clash", "singbox"],
    entries: [{ name: "SubA", error: "请求地址无效" }],
    conversions: { xray: { error: "Xray 暂不支持参数或协议 tuic", warnings: ["已跳过 2 个无法转换为 Xray 格式的节点。"] } },
  }, "en");
  assert.deepEqual(payload.clients, ["clash", "singbox"]);
  assert.doesNotMatch(payload.entries[0].error, /[\u4e00-\u9fff]/);
  assert.doesNotMatch(payload.conversions.xray.error, /[\u4e00-\u9fff]/);
  assert.doesNotMatch(payload.conversions.xray.warnings[0], /[\u4e00-\u9fff]/);
});
