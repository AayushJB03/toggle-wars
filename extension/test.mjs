// Offline unit + mock fetch + VS Code provider/sidebar tests. Run: node extension/test.mjs
import assert from "node:assert/strict";
import Module from "node:module";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const {
  findFlags,
  isFlagCallPrefix,
  listProjects,
  fetchFlags,
  fetchAuditLogs,
  fetchSegments,
  evaluateIdentity,
  parseTraitsInput,
  toggleFlag,
  updateFlagValue,
  formatMultivariate,
  summary,
  drift,
  staleFlags,
  dashboardUrl,
  authHeader,
  findFlagRefactor,
} = require("./flags.js");

// 1. Auth headers
assert.equal(authHeader("abc"), "Token abc");
assert.equal(authHeader("Api-Key ser.abc"), "Api-Key ser.abc");

// 2. Flag call detection & IntelliSense prefix matching
const names = findFlags(`
  flagsmith.hasFeature("a"); flags.isFeatureEnabled('b'); flags.getFeatureValue("c-d");
  flags.is_feature_enabled("e_f"); notAFlag("x"); hasFeature(variable);
`).map((m) => m.name);
assert.deepEqual(names, ["a", "b", "c-d", "e_f"]);

assert.deepEqual(isFlagCallPrefix('if (flags.isFeatureEnabled("new_'), { prefix: "new_" });
assert.deepEqual(isFlagCallPrefix("flagsmith.hasFeature('"), { prefix: "" });
assert.deepEqual(isFlagCallPrefix('flags.get_feature_value("pri'), { prefix: "pri" });
assert.equal(isFlagCallPrefix('const x = "new_'), null);

// 3. Multivariate formatting & summary
const mvState = {
  env: "Development",
  enabled: true,
  value: "monthly",
  multivariate: [{ id: 1, optionId: 10, value: "annual", weight: 50 }],
};
assert.equal(formatMultivariate(mvState), "50% monthly / 50% annual");
assert.equal(summary([mvState]), "Development: 🧪 50% monthly / 50% annual");

// Drift compares enabled, value, and multivariate splits
assert.equal(drift([
  { env: "Staging", enabled: true, value: "monthly", multivariate: [{ value: "annual", weight: 50 }] },
  { env: "Production", enabled: true, value: "monthly", multivariate: [{ value: "annual", weight: 20 }] },
]), true);
// Same split in both environments is not drift, even though each environment's option state has its own id
assert.equal(drift([
  { env: "Staging", enabled: true, value: "control", multivariate: [{ id: 2, optionId: 1, value: "variant_urgency", weight: 50 }] },
  { env: "Production", enabled: true, value: "control", multivariate: [{ id: 3, optionId: 1, value: "variant_urgency", weight: 50 }] },
]), false);

// 4. Traits parser
assert.deepEqual(parseTraitsInput("plan=pro, beta=true, tier=2"), [
  { trait_key: "plan", trait_value: "pro" },
  { trait_key: "beta", trait_value: true },
  { trait_key: "tier", trait_value: 2 },
]);
assert.deepEqual(parseTraitsInput('{"org":"acme","active":false}'), [
  { trait_key: "org", trait_value: "acme" },
  { trait_key: "active", trait_value: false },
]);
assert.deepEqual(parseTraitsInput(""), []);

// 5. Codemod / Refactoring tests
const ifElseCode = `function render() {\n  if (flags.isFeatureEnabled("new_checkout")) {\n    return "one-page";\n  } else {\n    return "classic";\n  }\n}`;
const ifElseIdx = ifElseCode.indexOf("isFeatureEnabled");
const rThen = findFlagRefactor(ifElseCode, ifElseIdx, true);
assert.equal(
  ifElseCode.slice(0, rThen.start) + rThen.replacement + ifElseCode.slice(rThen.end),
  'function render() {\n  return "one-page";\n}',
);
const rElse = findFlagRefactor(ifElseCode, ifElseIdx, false);
assert.equal(
  ifElseCode.slice(0, rElse.start) + rElse.replacement + ifElseCode.slice(rElse.end),
  'function render() {\n  return "classic";\n}',
);

const ifOnlyCode = `function render() {\n  if (flags.isFeatureEnabled("new_checkout")) {\n    return "one-page";\n  }\n  return "classic";\n}`;
const ifOnlyIdx = ifOnlyCode.indexOf("isFeatureEnabled");
const rRemove = findFlagRefactor(ifOnlyCode, ifOnlyIdx, false);
assert.equal(
  ifOnlyCode.slice(0, rRemove.start) + rRemove.replacement + ifOnlyCode.slice(rRemove.end),
  'function render() {\n  return "classic";\n}',
);

const negatedAwaitCode = `async function run() {\n  if (!await flags.isFeatureEnabled("legacy_mode")) {\n    return "modern";\n  }\n}`;
const negIdx = negatedAwaitCode.indexOf("isFeatureEnabled");
const rNegFalse = findFlagRefactor(negatedAwaitCode, negIdx, false);
assert.equal(
  negatedAwaitCode.slice(0, rNegFalse.start) + rNegFalse.replacement + negatedAwaitCode.slice(rNegFalse.end),
  'async function run() {\n  return "modern";\n}',
);

const ternaryCode = `export function theme() {\n  return flags.isFeatureEnabled("dark_mode") ? "dark" : "light";\n}`;
const ternIdx = ternaryCode.indexOf("isFeatureEnabled");
const rTernTrue = findFlagRefactor(ternaryCode, ternIdx, true);
assert.equal(
  ternaryCode.slice(0, rTernTrue.start) + rTernTrue.replacement + ternaryCode.slice(rTernTrue.end),
  'export function theme() {\n  return "dark";\n}',
);
const rTernFalse = findFlagRefactor(ternaryCode, ternIdx, false);
assert.equal(
  ternaryCode.slice(0, rTernFalse.start) + rTernFalse.replacement + ternaryCode.slice(rTernFalse.end),
  'export function theme() {\n  return "light";\n}',
);

const elseIfCode = `function render() {\n  if (flags.isFeatureEnabled("new_checkout")) {\n    return "one-page";\n  } else if (isMobile) {\n    return "mobile";\n  } else {\n    return "classic";\n  }\n}`;
const apply = (code, r) => code.slice(0, r.start) + r.replacement + code.slice(r.end);
const elseIfIdx = elseIfCode.indexOf("isFeatureEnabled");
assert.equal(apply(elseIfCode, findFlagRefactor(elseIfCode, elseIfIdx, true)), 'function render() {\n  return "one-page";\n}');
assert.equal(
  apply(elseIfCode, findFlagRefactor(elseIfCode, elseIfIdx, false)),
  'function render() {\n  if (isMobile) {\n    return "mobile";\n  } else {\n    return "classic";\n  }\n}',
);
const negElseIf = `if (!flags.hasFeature("x")) {\n  a();\n} else if (y) {\n  b();\n}\n`;
assert.equal(apply(negElseIf, findFlagRefactor(negElseIf, negElseIf.indexOf("hasFeature"), true)), "if (y) {\n  b();\n}\n");
const braceless = `if (flags.hasFeature("x")) {\n  a();\n} else if (y) b();\n`;
assert.equal(findFlagRefactor(braceless, braceless.indexOf("hasFeature"), true), null);

const nullishCode = `export function plan() {\n  return flags.getFeatureValue("pricing_variant") ?? "monthly";\n}`;
assert.equal(findFlagRefactor(nullishCode, nullishCode.indexOf("getFeatureValue"), true), null);

// 6. Mock Flagsmith HTTP handler via globalThis.fetch
let featureEnabled = false;
let featureValue = "monthly";
const originalFetch = globalThis.fetch;

const jsonRes = (data, status = 200) => ({
  ok: status >= 200 && status < 300,
  status,
  json: async () => data,
});

globalThis.fetch = async (rawUrl, init = {}) => {
  const url = new URL(rawUrl);
  const method = (init.method ?? "GET").toUpperCase();
  const headers = Object.fromEntries(
    Object.entries(init.headers ?? {}).map(([k, v]) => [k.toLowerCase(), v]),
  );

  if (url.pathname === "/api/v1/projects/") {
    if (headers.authorization !== "Token valid-token") return jsonRes({ detail: "Unauthorized" }, 401);
    return jsonRes([{ id: 7, name: "toggle-wars-demo" }]);
  }
  if (url.pathname === "/api/v1/environments/") {
    return jsonRes({
      results: [
        { id: 1, name: "Development", api_key: "dev-key" },
        { id: 2, name: "Production", api_key: "prod-key" },
      ],
    });
  }
  if (url.pathname === "/api/v1/projects/7/features/") {
    return jsonRes({
      results: [
        {
          id: 10,
          name: "pricing_variant",
          description: "Plan test",
          multivariate_options: [{ id: 5, type: "unicode", string_value: "annual", default_percentage_allocation: 50 }],
        },
      ],
    });
  }
  if (url.pathname === "/api/v1/flags/") {
    const envKey = headers["x-environment-key"];
    return jsonRes([
      {
        feature: { id: 10, name: "pricing_variant", type: "MULTIVARIATE", description: "Plan test" },
        enabled: envKey === "dev-key" ? true : featureEnabled,
        feature_state_value: featureValue,
      },
      {
        feature: { id: 11, name: "dark_mode", type: "STANDARD", description: "Always ON theme" },
        enabled: true,
        feature_state_value: null,
      },
      {
        feature: { id: 12, name: "legacy_banner", type: "STANDARD", description: "" },
        enabled: false,
        feature_state_value: null,
      },
    ]);
  }
  if ((url.pathname === "/api/v1/environments/dev-key/featurestates/" || url.pathname === "/api/v1/environments/prod-key/featurestates/") && method === "GET") {
    return jsonRes({
      results: [{
        id: 501,
        enabled: featureEnabled,
        feature_state_value: featureValue,
        multivariate_feature_state_values: [{ id: 99, multivariate_feature_option: 5, percentage_allocation: 50 }],
      }],
    });
  }
  if (url.pathname === "/api/v1/environments/prod-key/featurestates/501/" && method === "GET") {
    return jsonRes({ id: 501, feature: 10, enabled: featureEnabled, feature_state_value: featureValue });
  }
  if (url.pathname === "/api/v1/environments/prod-key/featurestates/501/" && method === "PATCH") {
    const parsed = JSON.parse(init.body);
    if ("enabled" in parsed) featureEnabled = parsed.enabled;
    if ("feature_state_value" in parsed) featureValue = parsed.feature_state_value;
    // Matches real Flagsmith partial_update (FeatureStateSerializerCreate omits feature_state_value)
    return jsonRes({ feature: 10, enabled: featureEnabled });
  }
  if (url.pathname === "/api/v1/identities/") {
    const body = method === "POST"
      ? JSON.parse(init.body)
      : { identifier: url.searchParams.get("identifier"), traits: [] };
    const isPro = (body.traits ?? []).some((t) => t.trait_key === "plan" && t.trait_value === "pro");
    return jsonRes({
      identifier: body.identifier,
      flags: [
        {
          feature: { id: 10, name: "pricing_variant" },
          enabled: true,
          feature_state_value: isPro ? "enterprise" : featureValue,
          multivariate_feature_state_values: [],
        },
      ],
    });
  }
  if (url.pathname === "/api/v1/audit/") {
    return jsonRes({
      results: [{
        id: 1,
        log: "Flag pricing_variant updated",
        created_date: "2026-11-29T10:00:00Z",
        author: { email: "admin@example.com" },
        environment: { name: "Production" },
        related_object_id: 10,
      }],
    });
  }
  if (url.pathname === "/api/v1/projects/7/segments/") {
    return jsonRes({ results: [{ id: 3, name: "beta_testers", description: "Beta cohort" }] });
  }
  return jsonRes({}, 404);
};

try {
  const cfg = { url: "http://mock.flagsmith.local", token: "valid-token", projectId: 7 };

  const projects = await listProjects(cfg);
  assert.deepEqual(projects, [{ id: 7, name: "toggle-wars-demo" }]);
  await assert.rejects(listProjects({ url: cfg.url, token: "bad" }), /HTTP 401/);

  const data = await fetchFlags(cfg);
  assert.deepEqual(data.envs, ["Development", "Production"]);
  assert.equal(data.byFlag.pricing_variant[0].multivariate[0].value, "annual");
  assert.deepEqual(staleFlags(data.byFlag, ["pricing_variant", "dark_mode"]), ["legacy_banner"]);
  assert.equal(
    dashboardUrl(cfg, data.byFlag.pricing_variant[1]),
    `${cfg.url}/project/7/environment/prod-key/features?feature=10`,
  );

  const prodState = data.byFlag.pricing_variant[1];
  assert.equal(await toggleFlag(cfg, prodState), true);
  assert.equal(await updateFlagValue(cfg, prodState, "quarterly"), "quarterly");
  assert.equal(featureValue, "quarterly");

  const simNoTraits = await evaluateIdentity(cfg, data.envObjects, "alice@example.com");
  assert.equal(simNoTraits.byFlag.pricing_variant[0].value, "quarterly");
  const simPro = await evaluateIdentity(cfg, data.envObjects, "alice@example.com", [{ trait_key: "plan", trait_value: "pro" }]);
  assert.equal(simPro.byFlag.pricing_variant[0].value, "enterprise");

  const audits = await fetchAuditLogs(cfg);
  assert.equal(audits[0].author, "admin@example.com");
  const segments = await fetchSegments(cfg);
  assert.equal(segments[0].name, "beta_testers");

  // 7. VS Code provider + Sidebar TreeView integration test via mocked `vscode`
  const registered = { commands: {}, providers: {} };
  class Position {
    constructor(line, character) { this.line = line; this.character = character; }
    translate(dl, dc) { return new Position(this.line + dl, this.character + dc); }
  }
  class Range {
    constructor(start, end) { this.start = start; this.end = end; }
  }
  class MarkdownString {
    constructor(val = "") { this.value = val; }
    appendMarkdown(s) { this.value += s; }
  }
  class TreeItem {
    constructor(label, collapsibleState) { this.label = label; this.collapsibleState = collapsibleState; }
  }
  const mockVscode = {
    StatusBarAlignment: { Left: 1 },
    TreeItemCollapsibleState: { None: 0, Collapsed: 1, Expanded: 2 },
    CompletionItemKind: { Value: 12 },
    CodeActionKind: { RefactorRewrite: "refactor.rewrite" },
    Position,
    Range,
    MarkdownString,
    TreeItem,
    ThemeIcon: class { constructor(id, color) { this.id = id; this.color = color; } },
    ThemeColor: class { constructor(id) { this.id = id; } },
    EventEmitter: class {
      constructor() { this.event = () => {}; }
      fire() {}
    },
    CodeLens: class { constructor(range, command) { this.range = range; this.command = command; } },
    Hover: class { constructor(contents, range) { this.contents = contents; this.range = range; } },
    CompletionItem: class { constructor(label, kind) { this.label = label; this.kind = kind; } },
    CodeAction: class { constructor(title, kind) { this.title = title; this.kind = kind; } },
    WorkspaceEdit: class {
      constructor() { this.edits = []; }
      replace(uri, range, text) { this.edits.push({ uri, range, text }); }
    },
    Uri: { parse: (u) => ({ toString: () => u }) },
    workspace: {
      getConfiguration: () => ({
        get: (k) => ({ url: "http://mock.flagsmith.local", token: "valid-token", projectId: 7 }[k]),
      }),
      findFiles: async () => [{ path: "/demo/app.js" }],
      fs: { readFile: async () => Buffer.from('flags.getFeatureValue("pricing_variant"); flags.isFeatureEnabled("dark_mode");') },
      onDidSaveTextDocument: () => ({ dispose() {} }),
      onDidChangeConfiguration: () => ({ dispose() {} }),
    },
    window: {
      createStatusBarItem: () => ({ show() {}, hide() {}, text: "", tooltip: "" }),
      registerTreeDataProvider: (id, provider) => { registered.tree = provider; return { dispose() {} }; },
      onDidChangeWindowState: () => ({ dispose() {} }),
    },
    languages: {
      registerCodeLensProvider: (_sel, p) => { registered.providers.lens = p; return { dispose() {} }; },
      registerHoverProvider: (_sel, p) => { registered.providers.hover = p; return { dispose() {} }; },
      registerCompletionItemProvider: (_sel, p) => { registered.providers.completion = p; return { dispose() {} }; },
      registerCodeActionsProvider: (_sel, p) => { registered.providers.codeAction = p; return { dispose() {} }; },
    },
    commands: {
      registerCommand: (id, fn) => { registered.commands[id] = fn; return { dispose() {} }; },
    },
  };

  const origLoad = Module._load;
  Module._load = function (request, parent, isMain) {
    if (request === "vscode") return mockVscode;
    return origLoad.apply(this, arguments);
  };
  try {
    const ext = require("./extension.js");
    ext.activate({
      secrets: { get: async () => "valid-token", store: async () => {} },
      subscriptions: [],
    });

    const sampleText = 'const x = flags.isFeatureEnabled("dark_mode") ? "dark" : "light";\nflags.getFeatureValue("pricing_variant");';
    const lines = sampleText.split("\n");
    const mockDoc = {
      uri: "file:///demo/app.js",
      getText: (r) => {
        if (!r) return sampleText;
        return lines[r.start.line].slice(r.start.character, r.end.character);
      },
      lineAt: (line) => ({ text: lines[line], range: new Range(new Position(line, 0), new Position(line, lines[line].length)) }),
      positionAt: (offset) => {
        const l0 = lines[0].length + 1;
        return offset < l0 ? new Position(0, offset) : new Position(1, offset - l0);
      },
      offsetAt: (pos) => (pos.line === 0 ? pos.character : lines[0].length + 1 + pos.character),
      getWordRangeAtPosition: (pos) => {
        const idx = lines[pos.line].indexOf("pricing_variant");
        return idx >= 0 ? new Range(new Position(pos.line, idx), new Position(pos.line, idx + 15)) : null;
      },
    };

    const lenses = await registered.providers.lens.provideCodeLenses(mockDoc);
    assert.equal(lenses.length, 2);
    assert.ok(lenses[1].command.title.includes("🧪 50% quarterly / 50% annual"));

    const hover = await registered.providers.hover.provideHover(mockDoc, new Position(1, 26));
    assert.ok(hover.contents.value.includes("Recent Audit Log"));
    assert.ok(hover.contents.value.includes("Flip Flag"));

    const compDoc = { lineAt: () => ({ text: 'flags.isFeatureEnabled("pri' }) };
    const completions = await registered.providers.completion.provideCompletionItems(compDoc, new Position(0, 26));
    assert.ok(completions.some((c) => c.label === "pricing_variant"));

    const actions = await registered.providers.codeAction.provideCodeActions(mockDoc, new Range(new Position(0, 10), new Position(0, 10)));
    assert.equal(actions.length, 1);
    assert.equal(actions[0].isPreferred, true);
    assert.equal(actions[0].edit.edits[0].text, '"dark"');

    // Wait a tick for initial updateStale to populate staleCache before checking TreeView
    await new Promise((r) => setTimeout(r, 20));
    const rootItems = await registered.tree.getChildren();
    assert.ok(rootItems.some((i) => i.label.startsWith("All Flags")));
    assert.ok(rootItems.some((i) => i.label.startsWith("Stale Flags (1)")));
    assert.ok(rootItems.some((i) => i.label.startsWith("Recent Audit Log")));

    const allFlagsGroup = rootItems.find((i) => i.label.startsWith("All Flags"));
    const flagNodes = await registered.tree.getChildren(allFlagsGroup);
    assert.ok(flagNodes.some((f) => f.label === "pricing_variant"));
  } finally {
    Module._load = origLoad;
  }

  console.log("All unit, mock API, and VS Code provider/sidebar tests passed!");
} finally {
  globalThis.fetch = originalFetch;
}
