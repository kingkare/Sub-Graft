export const APP_NAME = "SubGraft";
export const APP_REPO_URL = "https://github.com/Fallensakura715/Sub-Graft";
export const APP_README_URL = `${APP_REPO_URL}#readme`;

export function formatVersionTag(version) {
  const clean = String(version || "").trim().replace(/^v+/i, "");
  return clean ? `v${clean}` : "v0.3.0";
}

export const APP_VERSION =
  typeof __SUBGRAFT_VERSION__ === "string" && __SUBGRAFT_VERSION__.trim()
    ? __SUBGRAFT_VERSION__.trim()
    : "0.3.0";

export const APP_VERSION_TAG = formatVersionTag(APP_VERSION);
