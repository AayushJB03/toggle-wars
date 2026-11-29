const vscode = require("vscode");
const { drift, formatMultivariate } = require("./flags");

class FlagItem extends vscode.TreeItem {
  constructor(label, collapsibleState, opts = {}) {
    super(label, collapsibleState);
    Object.assign(this, opts);
  }
}

/** TreeDataProvider for the Flag Lens Activity Bar view. */
class FlagLensTreeProvider {
  constructor(getState) {
    this.getState = getState;
    this._onDidChangeTreeData = new vscode.EventEmitter();
    this.onDidChangeTreeData = this._onDidChangeTreeData.event;
  }

  refresh() {
    this._onDidChangeTreeData.fire();
  }

  getTreeItem(element) {
    return element;
  }

  async getChildren(element) {
    const { data, stale, audits, simulation, cfg, error, notConnected } = await this.getState();

    if (!element) {
      const roots = [];
      if (notConnected) {
        roots.push(new FlagItem("Connect to Flagsmith", vscode.TreeItemCollapsibleState.None, {
          description: "Click to configure",
          iconPath: new vscode.ThemeIcon("plug"),
          command: { command: "flagLens.connect", title: "Connect to Flagsmith" },
        }));
        return roots;
      }
      if (error) {
        roots.push(new FlagItem("Flagsmith Unreachable", vscode.TreeItemCollapsibleState.None, {
          description: error.message,
          iconPath: new vscode.ThemeIcon("warning"),
          tooltip: "Click to retry connecting",
          command: { command: "flagLens.refresh", title: "Retry" },
        }));
        if (/localhost|127\.0\.0\.1/.test(cfg.url)) {
          roots.push(new FlagItem("Start Local Flagsmith (Docker)", vscode.TreeItemCollapsibleState.None, {
            description: "docker compose up -d",
            iconPath: new vscode.ThemeIcon("play"),
            command: { command: "flagLens.startLocal", title: "Start Local Flagsmith" },
          }));
        }
        return roots;
      }

      const isLocal = /localhost|127\.0\.0\.1/.test(cfg.url);
      roots.push(new FlagItem(isLocal ? "Self-Hosted Flagsmith" : "Flagsmith Connected", vscode.TreeItemCollapsibleState.None, {
        description: `${cfg.url} (project #${cfg.projectId})`,
        iconPath: new vscode.ThemeIcon("pass-filled", new vscode.ThemeColor("testing.iconPassed")),
        tooltip: "Connected and healthy",
      }));

      roots.push(new FlagItem(
        simulation ? `Simulating: ${simulation.identifier}` : "Simulate User / Segment",
        vscode.TreeItemCollapsibleState.None,
        {
          description: simulation ? (simulation.traitsLabel || "no traits") : "Click to test overrides",
          iconPath: new vscode.ThemeIcon("person"),
          contextValue: simulation ? "simulationActive" : "simulationIdle",
          command: { command: "flagLens.simulateIdentity", title: "Simulate Identity" },
        },
      ));

      const flagNames = Object.keys(data.byFlag).sort();
      const drifting = flagNames.filter((n) => drift(data.byFlag[n]));
      const experiments = flagNames.filter((n) =>
        data.byFlag[n].some((s) => s && (s.multivariate?.length || (s.value != null && s.value !== ""))),
      );

      if (drifting.length) {
        roots.push(new FlagItem(`Drift Alerts (${drifting.length})`, vscode.TreeItemCollapsibleState.Expanded, {
          kind: "group",
          names: drifting,
          iconPath: new vscode.ThemeIcon("warning", new vscode.ThemeColor("list.warningForeground")),
        }));
      }

      if (experiments.length) {
        roots.push(new FlagItem(`Experiments & Config (${experiments.length})`, vscode.TreeItemCollapsibleState.Collapsed, {
          kind: "group",
          names: experiments,
          iconPath: new vscode.ThemeIcon("beaker"),
        }));
      }

      roots.push(new FlagItem(`All Flags (${flagNames.length})`, vscode.TreeItemCollapsibleState.Expanded, {
        kind: "group",
        names: flagNames,
        iconPath: new vscode.ThemeIcon("list-unordered"),
      }));

      if (stale.length) {
        roots.push(new FlagItem(`Stale Flags (${stale.length})`, vscode.TreeItemCollapsibleState.Collapsed, {
          kind: "staleGroup",
          names: stale,
          iconPath: new vscode.ThemeIcon("trash"),
        }));
      }

      if (audits.length) {
        roots.push(new FlagItem(`Recent Audit Log (${audits.length})`, vscode.TreeItemCollapsibleState.Collapsed, {
          kind: "auditGroup",
          audits,
          iconPath: new vscode.ThemeIcon("history"),
        }));
      }

      return roots;
    }

    if (element.kind === "group") {
      return element.names.map((name) => {
        const states = data.byFlag[name];
        const hasMv = states.some((s) => s?.multivariate?.length);
        const isDrift = drift(states);
        const onCount = states.filter((s) => s?.enabled).length;
        return new FlagItem(name, vscode.TreeItemCollapsibleState.Collapsed, {
          kind: "flag",
          flagName: name,
          states,
          description: `${onCount}/${states.length} ON${isDrift ? " · ⚠ drift" : ""}${hasMv ? " · 🧪" : ""}`,
          tooltip: states[0]?.description || name,
          iconPath: new vscode.ThemeIcon(hasMv ? "beaker" : isDrift ? "warning" : "flag"),
        });
      });
    }

    if (element.kind === "flag") {
      return element.states.filter(Boolean).map((s, idx) => {
        const simState = simulation?.byFlag?.[element.flagName]?.[idx];
        const mvText = s.enabled && s.multivariate?.length ? formatMultivariate(s) : "";
        const valText = s.value != null && s.value !== "" ? ` (${s.value})` : "";
        const simText = simState ? `  [👤 ${simState.enabled ? "ON" : "off"}${simState.value ? ` (${simState.value})` : ""}]` : "";
        const desc = `${mvText ? `🧪 ${mvText}` : (s.enabled ? "ON" : "off") + valText}${simText}`;
        return new FlagItem(s.env, vscode.TreeItemCollapsibleState.None, {
          kind: "envState",
          flagName: element.flagName,
          state: s,
          description: desc,
          contextValue: "flagEnvState",
          tooltip: `${element.flagName} in ${s.env}: ${desc}`,
          iconPath: new vscode.ThemeIcon(
            s.enabled ? "pass-filled" : "circle-large-outline",
            s.enabled ? new vscode.ThemeColor("testing.iconPassed") : undefined,
          ),
        });
      });
    }

    if (element.kind === "staleGroup") {
      return element.names.map((name) => {
        const states = data.byFlag[name];
        const target = states.find((s) => s && /prod/i.test(s.env)) ?? states.at(-1);
        return new FlagItem(name, vscode.TreeItemCollapsibleState.None, {
          description: "Not referenced in workspace",
          iconPath: new vscode.ThemeIcon("trash"),
          tooltip: "Click to open in Flagsmith dashboard",
          command: { command: "flagLens.openDashboard", title: "Open in Flagsmith", arguments: [target] },
        });
      });
    }

    if (element.kind === "auditGroup") {
      return element.audits.map((a) => {
        const date = a.createdDate ? a.createdDate.slice(0, 16).replace("T", " ") : "";
        return new FlagItem(a.log || a.relatedType || "Change", vscode.TreeItemCollapsibleState.None, {
          description: [a.author, a.env, date].filter(Boolean).join(" · "),
          tooltip: `${a.log}\nBy: ${a.author}\nEnv: ${a.env || "Project"}\nTime: ${a.createdDate}`,
          iconPath: new vscode.ThemeIcon("git-commit"),
        });
      });
    }

    return [];
  }
}

module.exports = { FlagLensTreeProvider };
