import flagsmith from "flagsmith";

// One shared client, initialised once at startup with the environment's client key.
export async function initFlags() {
  await flagsmith.init({
    environmentID: import.meta.env.VITE_FLAGSMITH_ENV_KEY,
    api: "https://flags.acme.internal/api/v1/",
  });
  return flagsmith;
}

export default flagsmith;
