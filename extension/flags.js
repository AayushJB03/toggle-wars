// Pure logic, no vscode import, so test.mjs and check.mjs can run it with plain Node.

// Flagsmith SDK calls across JS, React and Python clients.
const CALL = /\b(?:hasFeature|isFeatureEnabled|getValue|getFeatureValue|has_feature|is_feature_enabled|get_feature_value)\(\s*["']([\w.-]+)["']/g;
const CALL_PREFIX = /\b(?:hasFeature|isFeatureEnabled|getValue|getFeatureValue|has_feature|is_feature_enabled|get_feature_value)\(\s*["']([^"']*)$/;

/** Find all Flagsmith SDK calls with string-literal flag names in source text. */
function findFlags(text) {
  return [...text.matchAll(CALL)].map((m) => ({ name: m[1], index: m.index }));
}

/** Check whether the text before the cursor is inside an open Flagsmith flag call string. */
function isFlagCallPrefix(linePrefix) {
  const match = linePrefix.match(CALL_PREFIX);
  return match ? { prefix: match[1] } : null;
}

// A bare value is a user token ("Token x"); organisation API keys are passed as "Api-Key x".
function authHeader(token) {
  return /^(Token|Api-Key) /.test(token) ? token : `Token ${token}`;
}

async function getJson(url, headers) {
  const res = await fetch(url, { headers });
  if (!res.ok) throw new Error(`${new URL(url).pathname} -> HTTP ${res.status}`);
  return res.json();
}

// -> [{ id, name }] the token can see; used by the Connect command.
async function listProjects({ url, token }) {
  const list = await getJson(`${url}/api/v1/projects/`, { Authorization: authHeader(token) });
  return (list.results ?? list).map((p) => ({ id: p.id, name: p.name }));
}

function normalizeMultivariate(list, optionMap = {}) {
  return (list ?? []).map((mv) => {
    const opt = typeof mv.multivariate_feature_option === "object" && mv.multivariate_feature_option !== null
      ? mv.multivariate_feature_option
      : optionMap[mv.multivariate_feature_option] ?? {};
    const value = opt.value ?? opt.string_value ?? opt.integer_value ?? opt.boolean_value ?? "";
    return {
      id: mv.id,
      optionId: opt.id ?? mv.multivariate_feature_option,
      value,
      weight: mv.percentage_allocation,
    };
  });
}

// -> { envs: ["Development", ...], envObjects: [...], byFlag: { flag_name: [...] } }
async function fetchFlags({ url, token, projectId }) {
  const get = (path, headers) => getJson(url + path, headers);
  const authHeaders = { Authorization: authHeader(token) };
  const [list, featResp] = await Promise.all([
    get(`/api/v1/environments/?project=${projectId}`, authHeaders),
    get(`/api/v1/projects/${projectId}/features/`, authHeaders).catch(() => null),
  ]);
  const optionMap = {};
  const descMap = {};
  for (const feat of featResp?.results ?? featResp ?? []) {
    if (feat.description) descMap[feat.id] = feat.description;
    for (const opt of feat.multivariate_options ?? []) optionMap[opt.id] = opt;
  }

  const rawEnvs = list.results ?? list;
  const byFlag = {};
  await Promise.all(rawEnvs.map(async (env, i) => {
    const flags = await get("/api/v1/flags/", { "X-Environment-Key": env.api_key });
    await Promise.all(flags.map(async (f) => {
      let mvList = f.multivariate_feature_state_values;
      if (f.feature.type === "MULTIVARIATE" && !mvList?.length) {
        const fsPage = await get(`/api/v1/environments/${env.api_key}/featurestates/?feature=${f.feature.id}`, authHeaders).catch(() => null);
        mvList = fsPage?.results?.[0]?.multivariate_feature_state_values ?? [];
      }
      (byFlag[f.feature.name] ??= [])[i] = {
        env: env.name,
        apiKey: env.api_key,
        featureId: f.feature.id,
        featureType: f.feature.type ?? "STANDARD",
        description: f.feature.description || descMap[f.feature.id] || "",
        enabled: f.enabled,
        value: f.feature_state_value,
        multivariate: normalizeMultivariate(mvList, optionMap),
      };
    }));
  }));
  return {
    envs: rawEnvs.map((e) => e.name),
    envObjects: rawEnvs.map((e) => ({ id: e.id, name: e.name, apiKey: e.api_key })),
    byFlag,
  };
}

/** Fetch recent project audit log entries; returns [] if unavailable on older instances. */
async function fetchAuditLogs({ url, token, projectId }) {
  try {
    const data = await getJson(`${url}/api/v1/audit/?project=${projectId}`, { Authorization: authHeader(token) });
    const rows = data.results ?? data;
    return Array.isArray(rows) ? rows.slice(0, 20).map((r) => ({
      id: r.id,
      log: r.log ?? "",
      createdDate: r.created_date ?? "",
      author: r.author ? ([r.author.first_name, r.author.last_name].filter(Boolean).join(" ") || r.author.email) : "System",
      env: r.environment?.name ?? "",
      relatedType: r.related_object_type ?? "",
      relatedId: r.related_object_id,
    })) : [];
  } catch {
    return [];
  }
}

/** Fetch project segments; returns [] if unavailable. */
async function fetchSegments({ url, token, projectId }) {
  try {
    const data = await getJson(`${url}/api/v1/projects/${projectId}/segments/`, { Authorization: authHeader(token) });
    const rows = data.results ?? data;
    return Array.isArray(rows) ? rows.map((s) => ({ id: s.id, name: s.name, description: s.description ?? "" })) : [];
  } catch {
    return [];
  }
}

/** Parse casual trait input like "plan=pro, beta=true" or JSON into Flagsmith traits. */
function parseTraitsInput(raw) {
  const trimmed = (raw ?? "").trim();
  if (!trimmed) return [];
  if (trimmed.startsWith("{")) {
    const obj = JSON.parse(trimmed);
    return Object.entries(obj).map(([k, v]) => ({ trait_key: k, trait_value: v }));
  }
  return trimmed.split(",").map((part) => part.trim()).filter(Boolean).map((pair) => {
    const eq = pair.indexOf("=");
    if (eq === -1) return { trait_key: pair, trait_value: true };
    const key = pair.slice(0, eq).trim();
    const valStr = pair.slice(eq + 1).trim();
    let val = valStr;
    if (valStr === "true") val = true;
    else if (valStr === "false") val = false;
    else if (valStr !== "" && !Number.isNaN(Number(valStr))) val = Number(valStr);
    return { trait_key: key, trait_value: val };
  });
}

/** Evaluate all flags for a specific user identity (and optional traits) across all environments. */
async function evaluateIdentity({ url }, envObjects, identifier, traits = []) {
  const byFlag = {};
  await Promise.all(envObjects.map(async (env, i) => {
    let payload;
    if (traits.length > 0) {
      const res = await fetch(`${url}/api/v1/identities/`, {
        method: "POST",
        headers: { "X-Environment-Key": env.apiKey, "Content-Type": "application/json" },
        body: JSON.stringify({ identifier, traits }),
      });
      if (!res.ok) throw new Error(`identities -> HTTP ${res.status}`);
      payload = await res.json();
    } else {
      payload = await getJson(`${url}/api/v1/identities/?identifier=${encodeURIComponent(identifier)}`, {
        "X-Environment-Key": env.apiKey,
      });
    }
    for (const f of payload.flags ?? []) {
      const name = f.feature?.name;
      if (!name) continue;
      (byFlag[name] ??= [])[i] = {
        env: env.name,
        apiKey: env.apiKey,
        featureId: f.feature.id,
        enabled: f.enabled,
        value: f.feature_state_value ?? f.value ?? null,
        multivariate: normalizeMultivariate(f.multivariate_feature_state_values),
      };
    }
  }));
  return { identifier, traits, byFlag };
}

// Flip one flag in one environment through the admin API. Returns the new enabled state.
async function toggleFlag({ url, token }, state) {
  const headers = { Authorization: authHeader(token), "Content-Type": "application/json" };
  const base = `${url}/api/v1/environments/${state.apiKey}/featurestates/`;
  const res = await fetch(`${base}?feature=${state.featureId}`, { headers });
  if (!res.ok) throw new Error(`featurestates -> HTTP ${res.status}`);
  const [fs] = (await res.json()).results;
  const patch = await fetch(`${base}${fs.id}/`, { method: "PATCH", headers, body: JSON.stringify({ enabled: !fs.enabled }) });
  if (!patch.ok) throw new Error(`toggle -> HTTP ${patch.status}`);
  return !fs.enabled;
}

/** Update a flag's remote config value in one environment. */
async function updateFlagValue({ url, token }, state, newValue) {
  const headers = { Authorization: authHeader(token), "Content-Type": "application/json" };
  const base = `${url}/api/v1/environments/${state.apiKey}/featurestates/`;
  const res = await fetch(`${base}?feature=${state.featureId}`, { headers });
  if (!res.ok) throw new Error(`featurestates -> HTTP ${res.status}`);
  const [fs] = (await res.json()).results;
  const patch = await fetch(`${base}${fs.id}/`, {
    method: "PATCH",
    headers,
    body: JSON.stringify({ feature_state_value: newValue }),
  });
  if (!patch.ok) throw new Error(`update value -> HTTP ${patch.status}`);
  const updated = await patch.json();
  if ("feature_state_value" in updated) return updated.feature_state_value;
  // Flagsmith's PATCH partial_update returns FeatureStateSerializerCreate without feature_state_value; re-read via retrieve.
  const verify = await fetch(`${base}${fs.id}/`, { headers });
  if (!verify.ok) throw new Error(`verify value -> HTTP ${verify.status}`);
  return (await verify.json()).feature_state_value;
}

/** Format multivariate percentage splits including the implicit control allocation. */
function formatMultivariate(state) {
  if (!state?.multivariate?.length) return "";
  const used = state.multivariate.reduce((sum, m) => sum + (Number(m.weight) || 0), 0);
  const controlWeight = Math.max(0, Math.round((100 - used) * 10) / 10);
  const parts = [];
  if (controlWeight > 0) parts.push(`${controlWeight}% ${state.value ?? "control"}`);
  for (const m of state.multivariate) {
    parts.push(`${m.weight}% ${m.value}`);
  }
  return parts.join(" / ");
}

function formatOneState(s) {
  if (!s) return "unknown";
  if (s.enabled && s.multivariate?.length) {
    return `${s.env}: 🧪 ${formatMultivariate(s)}`;
  }
  const val = s.value == null || s.value === "" ? "" : ` (${s.value})`;
  return `${s.env}: ${s.enabled ? "ON" : "off"}${val}`;
}

function summary(states) {
  return states.filter(Boolean).map(formatOneState).join("  ·  ");
}

// Staging should match Production before a release; anything else is drift worth a warning.
function drift(states) {
  const staging = states.find((s) => s && /stag/i.test(s.env));
  const prod = states.find((s) => s && /prod/i.test(s.env));
  if (!staging || !prod) return false;
  if (staging.enabled !== prod.enabled || staging.value !== prod.value) return true;
  // Compare the split itself, not per-environment ids (each environment's option state has its own id).
  const split = (s) => JSON.stringify((s.multivariate ?? []).map((o) => [o.value, o.weight]).sort());
  return split(staging) !== split(prod);
}

// Flags that exist in Flagsmith but nothing in the code reads: candidates for cleanup.
function staleFlags(byFlag, usedNames) {
  const used = new Set(usedNames);
  return Object.keys(byFlag).filter((n) => !used.has(n)).sort();
}

function dashboardUrl({ url, projectId }, state) {
  return `${url}/project/${projectId}/environment/${state.apiKey}/features?feature=${state.featureId}`;
}

// --- Code Refactoring / Deprecation Codemod Helpers ---

function findMatchingDelim(text, startIdx, openChar, closeChar) {
  let count = 0;
  let quote = null;
  for (let i = startIdx; i < text.length; i++) {
    const ch = text[i];
    if (quote) {
      if (ch === "\\" && i + 1 < text.length) { i++; continue; }
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === '"' || ch === "'" || ch === "`") { quote = ch; continue; }
    if (ch === openChar) count++;
    else if (ch === closeChar) {
      count--;
      if (count === 0) return i;
    }
  }
  return -1;
}

function findTernaryParts(text, callStart, callEnd, negated) {
  let exprStart = callStart;
  let i = callEnd + 1;
  while (i < text.length && /[\s)]/.test(text[i])) {
    if (text[i] === ")") {
      // Only skip balanced wrapper parens if exprStart had a matching '('
      const before = text.slice(0, exprStart).trimEnd();
      if (before.endsWith("(")) exprStart = before.length - 1;
      else break;
    }
    i++;
  }
  if (text[i] !== "?" || text[i + 1] === "?" || text[i + 1] === ".") return null;

  // Walk true branch until top-level ':'
  let depthParen = 0;
  let depthBrace = 0;
  let depthBracket = 0;
  let quote = null;
  let colonIdx = -1;
  for (let j = i + 1; j < text.length; j++) {
    const ch = text[j];
    if (quote) {
      if (ch === "\\" && j + 1 < text.length) { j++; continue; }
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === '"' || ch === "'" || ch === "`") { quote = ch; continue; }
    if (ch === "(") depthParen++;
    else if (ch === ")") depthParen--;
    else if (ch === "{") depthBrace++;
    else if (ch === "}") depthBrace--;
    else if (ch === "[") depthBracket++;
    else if (ch === "]") depthBracket--;
    else if (ch === ":" && depthParen === 0 && depthBrace === 0 && depthBracket === 0) {
      colonIdx = j;
      break;
    }
  }
  if (colonIdx === -1) return null;

  // Walk false branch until end of expression (';', newline, ',', unmatched ')', '}')
  let falseEnd = text.length;
  depthParen = 0; depthBrace = 0; depthBracket = 0; quote = null;
  for (let j = colonIdx + 1; j < text.length; j++) {
    const ch = text[j];
    if (quote) {
      if (ch === "\\" && j + 1 < text.length) { j++; continue; }
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === '"' || ch === "'" || ch === "`") { quote = ch; continue; }
    if (ch === "(") depthParen++;
    else if (ch === ")") { if (depthParen === 0) { falseEnd = j; break; } depthParen--; }
    else if (ch === "{") depthBrace++;
    else if (ch === "}") { if (depthBrace === 0) { falseEnd = j; break; } depthBrace--; }
    else if (ch === "[") depthBracket++;
    else if (ch === "]") { if (depthBracket === 0) { falseEnd = j; break; } depthBracket--; }
    else if ((ch === ";" || ch === "\n" || ch === ",") && depthParen === 0 && depthBrace === 0 && depthBracket === 0) {
      falseEnd = j;
      break;
    }
  }

  return {
    kind: "ternary",
    start: exprStart,
    end: falseEnd,
    thenText: text.slice(i + 1, colonIdx).trim(),
    elseText: text.slice(colonIdx + 1, falseEnd).trim(),
    negated,
  };
}

function unindentBlock(blockText, baseIndent) {
  const lines = blockText.split("\n");
  while (lines.length && !lines[0].trim()) lines.shift();
  while (lines.length && !lines[lines.length - 1].trim()) lines.pop();
  if (!lines.length) return "";
  const firstIndentMatch = lines[0].match(/^([ \t]*)/);
  const innerIndent = firstIndentMatch ? firstIndentMatch[1] : "";
  const extraIndent = innerIndent.startsWith(baseIndent) ? innerIndent.slice(baseIndent.length) : innerIndent;
  return lines.map((line, idx) => {
    const cleaned = extraIndent && line.startsWith(extraIndent) ? line.slice(extraIndent.length) : line;
    return idx === 0 ? cleaned.trimStart() : cleaned;
  }).join("\n");
}

function findIfBlockParts(text, flagIndex, callStart, callEnd, negated) {
  const before = text.slice(0, callStart);
  const ifMatch = [...before.matchAll(/\bif\s*\(/g)].at(-1);
  if (!ifMatch) return null;
  const ifStart = ifMatch.index;
  const condStart = text.indexOf("(", ifStart);
  const condEnd = findMatchingDelim(text, condStart, "(", ")");
  if (condEnd === -1 || condEnd < callEnd) return null;

  const condInner = text.slice(condStart + 1, condEnd).trim();
  const callText = text.slice(callStart, callEnd + 1);
  if (condInner !== callText) return null;

  let thenStart = condEnd + 1;
  while (thenStart < text.length && /\s/.test(text[thenStart])) thenStart++;
  if (text[thenStart] !== "{") return null;
  const thenEnd = findMatchingDelim(text, thenStart, "{", "}");
  if (thenEnd === -1) return null;

  let fullEnd = thenEnd + 1;
  let elseBlock = null;
  const afterThen = text.slice(thenEnd + 1);

  // `else if` chain: OFF drops `if (flag) {...} else ` so the next `if` leads; ON drops the whole chain.
  const elseIf = afterThen.match(/^\s*else\s+(?=if\b)/);
  if (elseIf) {
    const nextIf = thenEnd + 1 + elseIf[0].length;
    let p = nextIf;
    for (;;) {
      const cond = text.slice(p).match(/^if\s*\(/);
      if (cond) {
        const close = findMatchingDelim(text, p + cond[0].length - 1, "(", ")");
        if (close === -1) return null;
        p = close + 1;
      }
      while (p < text.length && /\s/.test(text[p])) p++;
      if (text[p] !== "{") return null; // brace-less branch: bail rather than guess
      const blockEnd = findMatchingDelim(text, p, "{", "}");
      if (blockEnd === -1) return null;
      p = blockEnd + 1;
      if (!cond) break; // that was the final plain `else {}`
      const more = text.slice(p).match(/^\s*else\s*/);
      if (!more) break;
      p += more[0].length;
    }
    const lineStart = text.lastIndexOf("\n", ifStart) + 1;
    const baseIndent = text.slice(lineStart, ifStart).match(/^[ \t]*/)?.[0] ?? "";
    return {
      kind: "if",
      start: ifStart,
      end: p,
      lineStart,
      thenText: unindentBlock(text.slice(thenStart + 1, thenEnd), baseIndent),
      elseIfStart: nextIf,
      negated,
    };
  }

  const elseMatch = afterThen.match(/^\s*else\s*(\{)?/);
  if (elseMatch?.[1]) {
    const openBracePos = thenEnd + 1 + elseMatch[0].length - 1;
    const elseEnd = findMatchingDelim(text, openBracePos, "{", "}");
    if (elseEnd !== -1) {
      fullEnd = elseEnd + 1;
      elseBlock = text.slice(openBracePos + 1, elseEnd);
    }
  }

  const lineStart = text.lastIndexOf("\n", ifStart) + 1;
  const baseIndent = text.slice(lineStart, ifStart).match(/^[ \t]*/)?.[0] ?? "";

  return {
    kind: "if",
    start: ifStart,
    end: fullEnd,
    lineStart,
    thenText: unindentBlock(text.slice(thenStart + 1, thenEnd), baseIndent),
    elseText: elseBlock !== null ? unindentBlock(elseBlock, baseIndent) : null,
    negated,
  };
}

/**
 * Locate an enclosing flag check (if-else block or ternary) and compute the
 * replacement code when the flag is permanently resolved to `keepEnabled`.
 */
function findFlagRefactor(text, flagIndex, keepEnabled) {
  const openParen = text.indexOf("(", flagIndex);
  if (openParen === -1) return null;
  const closeParen = findMatchingDelim(text, openParen, "(", ")");
  if (closeParen === -1) return null;

  // Walk backwards past receiver like `flags.` or `this.flagsmith.` and optional `await `
  let callStart = flagIndex;
  while (callStart > 0 && /[\w.]/.test(text[callStart - 1])) callStart--;
  const awaitPrefix = text.slice(0, callStart).match(/\bawait\s+$/);
  if (awaitPrefix) callStart -= awaitPrefix[0].length;

  // Check for negation (`!`) immediately preceding the call
  let negated = false;
  let j = callStart - 1;
  while (j >= 0 && /[ \t]/.test(text[j])) j--;
  if (j >= 0 && text[j] === "!") {
    negated = true;
    callStart = j;
  }

  const parts = findIfBlockParts(text, flagIndex, callStart, closeParen, negated)
    ?? findTernaryParts(text, callStart, closeParen, negated);
  if (!parts) return null;

  const effectiveEnabled = parts.negated ? !keepEnabled : keepEnabled;
  if (parts.kind === "ternary") {
    return {
      kind: "ternary",
      start: parts.start,
      end: parts.end,
      replacement: effectiveEnabled ? parts.thenText : parts.elseText,
    };
  }

  if (effectiveEnabled) {
    return { kind: "if", start: parts.start, end: parts.end, replacement: parts.thenText };
  }
  if (parts.elseIfStart !== undefined) {
    return { kind: "if", start: parts.start, end: parts.elseIfStart, replacement: "" };
  }
  if (parts.elseText !== null) {
    return { kind: "if", start: parts.start, end: parts.end, replacement: parts.elseText };
  }
  // Remove dead `if` block and its trailing newline/leading indent when no else branch exists
  let start = parts.lineStart;
  let end = parts.end;
  if (text[end] === "\r") end++;
  if (text[end] === "\n") end++;
  return { kind: "if", start, end, replacement: "" };
}

module.exports = {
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
};
