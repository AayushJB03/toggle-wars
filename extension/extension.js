const vscode = require("vscode");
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
  findFlagRefactor,
} = require("./flags");
const { FlagLensTreeProvider } = require("./sidebar");

const CODE_FILES = "**/*.{js,jsx,mjs,cjs,ts,tsx,py}";
const SECRET = "flagLens.token";
let cache; // Promise of { envs, envObjects, byFlag }
let auditCache = [];
let staleCache = [];
let simulation = null; // { identifier, traits, traitsLabel, byFlag }
let secrets;

class NotConnected extends Error {}

async function config() {
  const c = vscode.workspace.getConfiguration("flagLens");
  const token = (await secrets.get(SECRET)) || c.get("token");
  return { url: c.get("url").replace(/\/+$/, ""), token, projectId: c.get("projectId") };
}

function load() {
  const p = config().then(async (cfg) => {
    if (!cfg.token || !cfg.projectId) throw new NotConnected("not connected");
    const data = await fetchFlags(cfg);
    auditCache = await fetchAuditLogs(cfg);
    if (simulation) {
      simulation = {
        ...simulation,
        ...(await evaluateIdentity(cfg, data.envObjects, simulation.identifier, simulation.traits)),
      };
    }
    return data;
  });
  p.catch(() => { if (cache === p) cache = undefined; });
  cache = p;
  return p;
}

async function confirmProdIfNeeded(state, actionText) {
  if (!/prod/i.test(state.env)) return true;
  const ok = await vscode.window.showWarningMessage(
    `${actionText} in ${state.env}? Real users see this immediately.`,
    { modal: true },
    "Confirm",
  );
  return ok === "Confirm";
}

async function resolveFlagStates(name, states) {
  if (states) return states;
  const data = await (cache ?? load());
  return data.byFlag[name];
}

// Lens or Hover click: pick an environment (unless passed from sidebar), confirm prod, flip the flag.
async function toggle(arg1, arg2, refresh) {
  const isTreeItem = arg1?.kind === "envState";
  const name = isTreeItem ? arg1.flagName : arg1;
  let state = isTreeItem ? arg1.state : null;

  if (!state) {
    const states = await resolveFlagStates(name, arg2);
    if (!states) return;
    const pick = await vscode.window.showQuickPick(
      states.filter(Boolean).map((s) => ({
        label: `${s.env}: ${s.enabled ? "ON" : "off"}  →  turn ${s.enabled ? "off" : "ON"}`,
        state: s,
      })),
      { title: `Flip ${name} in which environment?` },
    );
    if (!pick) return;
    state = pick.state;
  }

  if (!(await confirmProdIfNeeded(state, `Turn ${state.enabled ? "OFF" : "ON"} "${name}"`))) return;
  try {
    const now = await toggleFlag(await config(), state);
    vscode.window.showInformationMessage(`⚑ ${name} is now ${now ? "ON" : "off"} in ${state.env}`);
  } catch (err) {
    vscode.window.showErrorMessage(`Flag Lens: couldn't flip ${name} (${err.message})`);
  }
  refresh();
}

// Edit a flag's remote config value in a chosen or clicked environment.
async function setValue(arg1, arg2, refresh) {
  const isTreeItem = arg1?.kind === "envState";
  const name = isTreeItem ? arg1.flagName : arg1;
  let state = isTreeItem ? arg1.state : null;

  if (!state) {
    const states = await resolveFlagStates(name, arg2);
    if (!states) return;
    const pick = await vscode.window.showQuickPick(
      states.filter(Boolean).map((s) => ({
        label: s.env,
        description: `current: ${s.value ?? "(empty)"}`,
        state: s,
      })),
      { title: `Edit remote config value for ${name} in which environment?` },
    );
    if (!pick) return;
    state = pick.state;
  }

  const nextVal = await vscode.window.showInputBox({
    title: `Set value for "${name}" in ${state.env}`,
    value: state.value != null ? String(state.value) : "",
    prompt: "Enter string, number, or JSON remote config value",
    ignoreFocusOut: true,
  });
  if (nextVal === undefined) return;
  if (!(await confirmProdIfNeeded(state, `Change "${name}" value to "${nextVal}"`))) return;

  try {
    await updateFlagValue(await config(), state, nextVal);
    vscode.window.showInformationMessage(`⚑ ${name} value updated to "${nextVal}" in ${state.env}`);
  } catch (err) {
    vscode.window.showErrorMessage(`Flag Lens: couldn't update value for ${name} (${err.message})`);
  }
  refresh();
}

const lensProvider = (changed) => ({
  onDidChangeCodeLenses: changed.event,
  async provideCodeLenses(doc) {
    const matches = findFlags(doc.getText());
    if (!matches.length) return [];
    const lineOf = (m) => doc.lineAt(doc.positionAt(m.index).line).range;
    let data;
    let cfg;
    try {
      cfg = await config();
      data = await (cache ?? load());
    } catch (err) {
      if (err instanceof NotConnected) {
        return [new vscode.CodeLens(lineOf(matches[0]), {
          title: "⚑ Flag Lens: connect to your Flagsmith to see live flag values",
          command: "flagLens.connect",
        })];
      }
      const lenses = [new vscode.CodeLens(lineOf(matches[0]), {
        title: `⚑ Flag Lens: can't reach Flagsmith (${err.message}). Click to retry`,
        command: "flagLens.refresh",
      })];
      if (/localhost|127\.0\.0\.1/.test(cfg?.url ?? "")) {
        lenses.push(new vscode.CodeLens(lineOf(matches[0]), {
          title: "🐳 Start Local Flagsmith (docker compose up -d)",
          command: "flagLens.startLocal",
        }));
      }
      return lenses;
    }

    return matches.map((m) => {
      const states = data.byFlag[m.name];
      if (!states) return new vscode.CodeLens(lineOf(m), { title: `⚑ ${m.name}   not found in Flagsmith`, command: "" });
      const simStates = simulation?.byFlag?.[m.name];
      const simText = simStates ? `   |   👤 ${simulation.identifier}: ${summary(simStates)}` : "";
      const driftText = drift(states) ? "   ⚠ Staging ≠ Production" : "";
      return new vscode.CodeLens(lineOf(m), {
        title: `⚑ ${m.name}   ${summary(states)}${driftText}${simText}`,
        tooltip: "Click to flip this flag in an environment",
        command: "flagLens.toggle",
        arguments: [m.name, states],
      });
    });
  },
});

const hoverProvider = {
  async provideHover(doc, pos) {
    const range = doc.getWordRangeAtPosition(pos, /[\w.-]+/);
    if (!range) return;
    const name = doc.getText(range);
    if (!findFlags(doc.lineAt(pos.line).text).some((m) => m.name === name)) return;
    const data = await (cache ?? load()).catch(() => null);
    const states = data?.byFlag[name];
    if (!states) return;

    const cfg = await config();
    const md = new vscode.MarkdownString();
    md.isTrusted = true;
    md.supportThemeIcons = true; // render $(sync) etc. in the action links as icons, not text
    const desc = states.find((s) => s?.description)?.description;
    md.appendMarkdown(`**⚑ ${name}**${desc ? ` — *${desc}*` : ""}\n\n`);
    md.appendMarkdown(`| Environment | State | Value / Split | |\n|---|---|---|---|\n`);
    for (const s of states.filter(Boolean)) {
      const mv = s.enabled && s.multivariate?.length ? `🧪 ${formatMultivariate(s)}` : (s.value ?? "–");
      md.appendMarkdown(`| ${s.env} | ${s.enabled ? "✅ ON" : "⬜ off"} | ${mv} | [open](${dashboardUrl(cfg, s)}) |\n`);
    }

    const simStates = simulation?.byFlag?.[name];
    if (simStates) {
      md.appendMarkdown(`\n**👤 Simulated Identity: \`${simulation.identifier}\`**${simulation.traitsLabel ? ` (${simulation.traitsLabel})` : ""}\n\n`);
      md.appendMarkdown(`| Environment | Evaluated | Value |\n|---|---|---|\n`);
      for (const s of simStates.filter(Boolean)) {
        md.appendMarkdown(`| ${s.env} | ${s.enabled ? "✅ ON" : "⬜ off"} | ${s.value ?? "–"} |\n`);
      }
    }

    if (drift(states)) {
      md.appendMarkdown("\n⚠ **Staging and Production differ.** What you tested isn't what users get.\n");
    }

    const featureId = states.find(Boolean)?.featureId;
    const relatedAudits = auditCache.filter((a) => a.relatedId === featureId || a.log?.includes(name)).slice(0, 3);
    if (relatedAudits.length) {
      md.appendMarkdown("\n**📜 Recent Audit Log**\n");
      for (const a of relatedAudits) {
        const when = a.createdDate ? a.createdDate.slice(0, 16).replace("T", " ") : "";
        md.appendMarkdown(`- ${a.log} (*${a.author}*${a.env ? ` in ${a.env}` : ""}, ${when})\n`);
      }
    }

    const argEncoded = encodeURIComponent(JSON.stringify([name]));
    md.appendMarkdown(`\n[$(sync) Flip Flag](command:flagLens.toggle?${argEncoded}) · [$(edit) Edit Value](command:flagLens.setValue?${argEncoded}) · [$(person) Simulate User](command:flagLens.simulateIdentity)`);
    return new vscode.Hover(md, range);
  },
};

const completionProvider = {
  async provideCompletionItems(doc, pos) {
    const linePrefix = doc.lineAt(pos.line).text.slice(0, pos.character);
    const hit = isFlagCallPrefix(linePrefix);
    if (!hit) return;
    const data = await (cache ?? load()).catch(() => null);
    if (!data) return;

    const startPos = pos.translate(0, -hit.prefix.length);
    const replaceRange = new vscode.Range(startPos, pos);

    return Object.entries(data.byFlag).map(([name, states]) => {
      const item = new vscode.CompletionItem(name, vscode.CompletionItemKind.Value);
      item.range = replaceRange;
      item.detail = `${summary(states)}${drift(states) ? " ⚠ Drift" : ""}`;
      const md = new vscode.MarkdownString();
      const desc = states.find((s) => s?.description)?.description;
      if (desc) md.appendMarkdown(`${desc}\n\n`);
      md.appendMarkdown(`**Environments**\n\n`);
      for (const s of states.filter(Boolean)) {
        md.appendMarkdown(`- **${s.env}**: ${s.enabled ? "ON" : "off"}${s.value ? ` (\`${s.value}\`)` : ""}\n`);
      }
      item.documentation = md;
      return item;
    });
  },
};

const codeActionProvider = {
  async provideCodeActions(doc, range) {
    const lineText = doc.lineAt(range.start.line).text;
    const lineOffset = doc.offsetAt(new vscode.Position(range.start.line, 0));
    const matches = findFlags(lineText);
    if (!matches.length) return [];

    const text = doc.getText();
    const data = await (cache ?? load()).catch(() => null);
    const actions = [];

    for (const m of matches) {
      const absIndex = lineOffset + m.index;
      const states = data?.byFlag[m.name]?.filter(Boolean) ?? [];
      const allOn = states.length > 0 && states.every((s) => s.enabled);
      const allOff = states.length > 0 && states.every((s) => !s.enabled);

      const addRefactorAction = (keepEnabled, title, preferred) => {
        const res = findFlagRefactor(text, absIndex, keepEnabled);
        if (!res) return;
        const action = new vscode.CodeAction(title, vscode.CodeActionKind.RefactorRewrite);
        const edit = new vscode.WorkspaceEdit();
        edit.replace(doc.uri, new vscode.Range(doc.positionAt(res.start), doc.positionAt(res.end)), res.replacement);
        action.edit = edit;
        if (preferred) action.isPreferred = true;
        actions.push(action);
      };

      if (allOn) {
        addRefactorAction(true, `⚑ Clean up '${m.name}' (always ON → keep active branch)`, true);
      } else if (allOff) {
        addRefactorAction(false, `⚑ Clean up '${m.name}' (always OFF → keep fallback branch)`, true);
      } else {
        addRefactorAction(true, `⚑ Inline '${m.name}' as ON (keep active branch)`, false);
        addRefactorAction(false, `⚑ Inline '${m.name}' as OFF (keep fallback branch)`, false);
      }
    }
    return actions;
  },
};

// Status bar count of flags in Flagsmith that no code file reads.
async function updateStale(item, tree) {
  try {
    const data = await (cache ?? load());
    const used = [];
    for (const uri of await vscode.workspace.findFiles(CODE_FILES, "**/node_modules/**", 2000)) {
      const text = Buffer.from(await vscode.workspace.fs.readFile(uri)).toString("utf8");
      used.push(...findFlags(text).map((m) => m.name));
    }
    staleCache = staleFlags(data.byFlag, used);
    item.text = `$(trash) ${staleCache.length} stale flag${staleCache.length === 1 ? "" : "s"}`;
    item.tooltip = "Flags in Flagsmith that nothing in this workspace reads. Click to review.";
    item.stale = staleCache.map((n) => ({ name: n, states: data.byFlag[n] }));
    staleCache.length ? item.show() : item.hide();
  } catch {
    staleCache = [];
    item.hide();
  }
  tree?.refresh();
}

async function showStale(item) {
  const pick = await vscode.window.showQuickPick(
    (item.stale ?? []).map((f) => ({ label: `⚑ ${f.name}`, detail: summary(f.states), flag: f })),
    { title: "Stale flags: not referenced anywhere in this workspace. Pick one to open it in Flagsmith." },
  );
  if (pick) {
    const prod = pick.flag.states.find((s) => s && /prod/i.test(s.env)) ?? pick.flag.states.at(-1);
    vscode.env.openExternal(vscode.Uri.parse(dashboardUrl(await config(), prod)));
  }
}

async function simulateIdentity(simItem, refresh) {
  const cfg = await config();
  let data;
  try {
    data = await (cache ?? load());
  } catch (err) {
    vscode.window.showErrorMessage(`Flag Lens: connect to Flagsmith first (${err.message})`);
    return;
  }

  const segments = await fetchSegments(cfg);
  const segHint = segments.length ? `Available segments: ${segments.map((s) => s.name).join(", ")}` : "Enter a user ID or email";

  const identifier = await vscode.window.showInputBox({
    title: "Simulate User Identity (1/2)",
    value: simulation?.identifier ?? "",
    placeHolder: "alice@example.com (leave empty to clear simulation)",
    prompt: segHint,
    ignoreFocusOut: true,
  });
  if (identifier === undefined) return;
  if (!identifier.trim()) {
    simulation = null;
    simItem.hide();
    refresh();
    return;
  }

  const rawTraits = await vscode.window.showInputBox({
    title: `Optional Traits for "${identifier.trim()}" (2/2)`,
    value: simulation?.traitsLabel ?? "",
    placeHolder: "plan=pro, beta_tester=true (or press Enter to skip)",
    prompt: "Comma-separated key=value traits or JSON object",
    ignoreFocusOut: true,
  });
  if (rawTraits === undefined) return;

  let traits = [];
  try {
    traits = parseTraitsInput(rawTraits);
  } catch (err) {
    vscode.window.showErrorMessage(`Invalid traits format: ${err.message}`);
    return;
  }

  try {
    const result = await evaluateIdentity(cfg, data.envObjects, identifier.trim(), traits);
    simulation = { ...result, traitsLabel: rawTraits.trim() };
    simItem.text = `$(person) Simulating: ${simulation.identifier}`;
    simItem.tooltip = `Evaluating flags as ${simulation.identifier}${simulation.traitsLabel ? ` (${simulation.traitsLabel})` : ""}. Click to change or clear.`;
    simItem.show();
    refresh();
  } catch (err) {
    vscode.window.showErrorMessage(`Flag Lens: simulation failed (${err.message})`);
  }
}

function startLocalFlagsmith(refresh) {
  const terminal = vscode.window.createTerminal("Flag Lens: Self-Hosted Flagsmith");
  terminal.show();
  terminal.sendText("docker compose up -d");
  vscode.window.showInformationMessage("Starting self-hosted Flagsmith via Docker Compose. Click Refresh once containers are healthy.", "Refresh").then((choice) => {
    if (choice === "Refresh") refresh();
  });
}

// Point Flag Lens at any Flagsmith (Cloud or self-hosted): URL, token, then pick a project.
async function connect(refresh) {
  const c = vscode.workspace.getConfiguration("flagLens");
  const url = await vscode.window.showInputBox({
    title: "Flag Lens: Flagsmith URL (1/3)",
    value: c.get("url"),
    prompt: "Your self-hosted instance, or https://api.flagsmith.com for Flagsmith Cloud",
    ignoreFocusOut: true,
  });
  if (!url) return;
  const token = await vscode.window.showInputBox({
    title: "Flag Lens: API token (2/3)",
    prompt: "Account settings > Keys. For an organisation API key, enter it as: Api-Key <key>",
    password: true,
    ignoreFocusOut: true,
  });
  if (!token) return;
  const cfg = { url: url.trim().replace(/\/+$/, ""), token: token.trim() };
  let projects;
  try {
    projects = await listProjects(cfg);
  } catch (err) {
    vscode.window.showErrorMessage(`Flag Lens: couldn't sign in to ${cfg.url} (${err.message})`);
    return;
  }
  if (!projects.length) return vscode.window.showWarningMessage("Flag Lens: that token can't see any projects.");
  const pick = await vscode.window.showQuickPick(
    projects.map((p) => ({ label: p.name, description: `id ${p.id}`, id: p.id })),
    { title: "Flag Lens: which project does this code use? (3/3)", ignoreFocusOut: true },
  );
  if (!pick) return;
  const target = vscode.workspace.workspaceFolders ? vscode.ConfigurationTarget.Workspace : vscode.ConfigurationTarget.Global;
  await secrets.store(SECRET, cfg.token);
  await c.update("url", cfg.url, target);
  await c.update("projectId", pick.id, target);
  vscode.window.showInformationMessage(`⚑ Flag Lens connected to "${pick.label}"`);
  refresh();
}

function activate(context) {
  secrets = context.secrets;
  const changed = new vscode.EventEmitter();
  const staleItem = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 50);
  staleItem.command = "flagLens.showStale";
  const simItem = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 49);
  simItem.command = "flagLens.simulateIdentity";

  const tree = new FlagLensTreeProvider(async () => {
    const cfg = await config();
    try {
      const data = await (cache ?? load());
      return { data, stale: staleCache, audits: auditCache, simulation, cfg };
    } catch (err) {
      return { cfg, error: err, notConnected: err instanceof NotConnected, stale: [], audits: [], simulation };
    }
  });

  const refresh = () => {
    cache = undefined;
    changed.fire();
    tree.refresh();
    updateStale(staleItem, tree);
  };
  const files = { scheme: "file" };

  context.subscriptions.push(
    staleItem,
    simItem,
    vscode.window.registerTreeDataProvider("flagLens.overview", tree),
    vscode.languages.registerCodeLensProvider(files, lensProvider(changed)),
    vscode.languages.registerHoverProvider(files, hoverProvider),
    vscode.languages.registerCompletionItemProvider(files, completionProvider, '"', "'"),
    vscode.languages.registerCodeActionsProvider(files, codeActionProvider, {
      providedCodeActionKinds: [vscode.CodeActionKind.RefactorRewrite],
    }),
    vscode.commands.registerCommand("flagLens.refresh", refresh),
    vscode.commands.registerCommand("flagLens.toggle", (a, b) => toggle(a, b, refresh)),
    vscode.commands.registerCommand("flagLens.setValue", (a, b) => setValue(a, b, refresh)),
    vscode.commands.registerCommand("flagLens.showStale", () => showStale(staleItem)),
    vscode.commands.registerCommand("flagLens.connect", () => connect(refresh)),
    vscode.commands.registerCommand("flagLens.simulateIdentity", () => simulateIdentity(simItem, refresh)),
    vscode.commands.registerCommand("flagLens.clearSimulation", () => {
      simulation = null;
      simItem.hide();
      refresh();
    }),
    vscode.commands.registerCommand("flagLens.startLocal", () => startLocalFlagsmith(refresh)),
    vscode.commands.registerCommand("flagLens.openDashboard", async (itemOrState) => {
      const state = itemOrState?.state ?? itemOrState;
      if (state) vscode.env.openExternal(vscode.Uri.parse(dashboardUrl(await config(), state)));
    }),
    vscode.workspace.onDidSaveTextDocument(() => updateStale(staleItem, tree)),
    vscode.window.onDidChangeWindowState((s) => s.focused && refresh()),
    vscode.workspace.onDidChangeConfiguration((e) => e.affectsConfiguration("flagLens") && refresh()),
  );
  updateStale(staleItem, tree);
}

module.exports = { activate, deactivate() {} };
