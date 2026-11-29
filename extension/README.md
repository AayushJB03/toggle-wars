# Flag Lens for Flagsmith

See and control your Flagsmith feature flags, experiments, and segment evaluations right where your code reads them.

- **Live lenses & drift**: every `isFeatureEnabled`, `hasFeature`, `getValue` or `getFeatureValue` call (JS, React and Python SDKs) shows live states across all environments, multivariate splits (`🧪`), and `⚠ Staging ≠ Production` drift warnings.
- **Flag IntelliSense**: autocomplete valid Flagsmith flag keys as you type SDK calls.
- **Click to flip & edit config**: toggle booleans or edit remote config values per environment (Production asks for confirmation first).
- **Identity & segment simulator**: run **Flag Lens: Simulate User Identity / Segment** with an identifier and traits (`plan=pro, beta=true`) to preview segment overrides inline.
- **One-click cleanup codemod**: VS Code Quick Fix / Refactor unwraps `if`/`else` and ternary flag checks once a flag is permanent.
- **Activity Bar sidebar & audit log**: explore environments, drift alerts, experiments, stale flags, and recent Flagsmith audit logs directly in VS Code.

## Connect

Run **Flag Lens: Connect to Flagsmith** from the command palette:

1. Your Flagsmith URL: a self-hosted instance, or `https://api.flagsmith.com` for Flagsmith Cloud.
2. An API token from Account settings > Keys, or an organisation API key entered as `Api-Key <key>`. It's stored in VS Code's encrypted secret storage.
3. Pick the project your code uses.

Lenses refresh when VS Code regains focus, so flips made in the dashboard show up when you come back.

Source and self-hosted demo: https://github.com/AayushJB03/toggle-wars
