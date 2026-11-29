// Seeds the local self-hosted Flagsmith with a demo project. Run: node seed.mjs
// Needs: docker compose up -d. Creates the local test user on first run.
import { mkdirSync, writeFileSync } from "node:fs";

const URL = process.env.FLAGSMITH_URL ?? "http://localhost:8000";
const EMAIL = process.env.ADMIN_EMAIL ?? "admin@example.com";
const PASSWORD = process.env.ADMIN_PASSWORD ?? "toggle-wars-dev";
const PROJECT = "toggle-wars-demo";
const ENVS = ["Development", "Staging", "Production"];
// name -> enabled per env [dev, staging, prod], optional value, description, multivariate option
const FLAGS = {
  new_checkout: {
    on: [true, true, false], // drifts: on in staging, off in prod
    description: "One-page checkout flow (intentionally drifting between Staging and Prod)",
  },
  dark_mode: {
    on: [true, true, true], // always ON -> ready for one-click codemod cleanup
    description: "Global dark theme across the storefront",
  },
  beta_search: {
    on: [true, false, false],
    description: "Semantic vector search enabled for beta testers",
  },
  pricing_variant: {
    on: [true, true, true],
    value: "annual",
    description: "Default billing cycle shown on pricing cards",
  },
  hero_experiment: {
    on: [true, true, true],
    value: "control",
    mv: [{ value: "variant_urgency", weight: 50 }],
    description: "A/B test comparing hero headline copy",
  },
  legacy_banner: {
    on: [false, false, false], // not referenced in code -> stale
    description: "Old holiday promo banner (stale candidate for cleanup)",
  },
};

let token;
async function api(method, path, body, extraHeaders = {}) {
  const res = await fetch(URL + path, {
    method,
    headers: {
      "Content-Type": "application/json",
      ...(token && !extraHeaders["X-Environment-Key"] && { Authorization: `Token ${token}` }),
      ...extraHeaders,
    },
    body: body && JSON.stringify(body),
  });
  if (!res.ok) throw new Error(`${method} ${path} -> ${res.status} ${await res.text()}`);
  return res.status === 204 ? null : res.json();
}

// First run: sign the local test user up. Later runs: log in.
token = await api("POST", "/api/v1/auth/login/", { email: EMAIL, password: PASSWORD })
  .catch(() => api("POST", "/api/v1/auth/users/", {
    email: EMAIL, password: PASSWORD, re_password: PASSWORD, first_name: "Admin", last_name: "Dev",
  }))
  .then((r) => r.key ?? r.auth_token);
if (!token) throw new Error("Could not log in or sign up");

const projects = await api("GET", "/api/v1/projects/");
let project = (projects.results ?? projects).find((p) => p.name === PROJECT);
// An existing project (e.g. seeded by an older version) only gets what's missing; flag states are left alone.
project = await seed(project);

// Point the Flag Lens extension at this instance when demo/ is opened (git-ignored: holds a token).
mkdirSync("demo/.vscode", { recursive: true });
writeFileSync("demo/.vscode/settings.json", JSON.stringify({
  "flagLens.url": URL, "flagLens.token": token, "flagLens.projectId": project.id,
}, null, 2));
console.log("Wrote demo/.vscode/settings.json");

async function seed(project) {
  if (!project) {
    const orgs = await api("GET", "/api/v1/organisations/");
    const org = orgs.results?.[0] ?? (await api("POST", "/api/v1/organisations/", { name: "Toggle Wars" }));
    project = await api("POST", "/api/v1/projects/", { name: PROJECT, organisation: org.id });
  }

  const existing = (await api("GET", `/api/v1/environments/?project=${project.id}`)).results ?? [];
  const envs = [];
  for (const name of ENVS) {
    envs.push(existing.find((e) => e.name === name) ?? (await api("POST", "/api/v1/environments/", { name, project: project.id })));
  }

  const featPage = await api("GET", `/api/v1/projects/${project.id}/features/`);
  const createdFeatures = Object.fromEntries((featPage.results ?? featPage).map((f) => [f.name, f]));
  const added = [];
  for (const [name, { on, value, description, mv }] of Object.entries(FLAGS)) {
    if (createdFeatures[name]) continue;
    added.push(name);
    const feature = await api("POST", `/api/v1/projects/${project.id}/features/`, {
      name,
      default_enabled: false,
      ...(description && { description }),
      ...(value && { initial_value: value }),
      ...(mv && { type: "MULTIVARIATE" }),
    });
    createdFeatures[name] = feature;

    if (mv?.length) {
      for (const opt of mv) {
        await api("POST", `/api/v1/projects/${project.id}/features/${feature.id}/mv-options/`, {
          feature: feature.id,
          type: "unicode",
          string_value: opt.value,
          default_percentage_allocation: opt.weight,
        }).catch((err) => console.warn(`Skipped mv-option for ${name}: ${err.message}`));
      }
    }

    for (const [i, env] of envs.entries()) {
      const [fs] = (await api("GET", `/api/v1/environments/${env.api_key}/featurestates/?feature=${feature.id}`)).results;
      await api("PATCH", `/api/v1/environments/${env.api_key}/featurestates/${fs.id}/`, { enabled: on[i] });
    }
  }

  // Seed a segment ("beta_testers") and an identity ("alice@example.com") with trait beta_tester=true
  const segPage = await api("GET", `/api/v1/projects/${project.id}/segments/`);
  if (!(segPage.results ?? segPage).some((sg) => sg.name === "beta_testers")) try {
    const seg = await api("POST", `/api/v1/projects/${project.id}/segments/`, {
      name: "beta_testers",
      description: "Internal and beta-opt-in users",
      rules: [{
        type: "ALL",
        conditions: [{ operator: "EQUAL", property: "beta_tester", value: "true" }],
        rules: [],
      }],
    });
    const prodEnv = envs.find((e) => e.name === "Production") ?? envs.at(-1);
    const betaFeature = createdFeatures.beta_search;
    const fSeg = await api("POST", "/api/v1/features/feature-segments/", {
      feature: betaFeature.id,
      environment: prodEnv.id,
      segment: seg.id,
      priority: 0,
    });
    await api("POST", `/api/v1/environments/${prodEnv.api_key}/featurestates/`, {
      feature: betaFeature.id,
      feature_segment: fSeg.id,
      enabled: true,
    });
    for (const env of envs) {
      await api("POST", "/api/v1/identities/", {
        identifier: "alice@example.com",
        traits: [{ trait_key: "beta_tester", trait_value: "true" }],
      }, { "X-Environment-Key": env.api_key });
    }
  } catch (err) {
    console.warn(`Skipped segment/identity demo seed: ${err.message}`);
  }

  console.log(added.length
    ? `Seeded "${PROJECT}" (id ${project.id}), added: ${added.join(", ")}`
    : `"${PROJECT}" (id ${project.id}) already up to date.`);
  for (const e of envs) console.log(`  ${e.name.padEnd(12)} client key ${e.api_key}`);
  return project;
}
