const URL_RE = /^[a-z][a-z0-9+.-]*:\/\//i;

const REMOTE_SECTION_MAP = {
  loon: ["Plugin", "Remote Rewrite", "Remote Script"],
  quantumultx: ["rewrite_remote"],
  shadowrocket: ["Module", "Plugin"],
};

const REMOTE_SECTION_RE =
  /^(?:rewrite[_ -]remote|remote[_ -]rewrite|remote[_ -]script|script[_ -]remote|modules?|plugins?|remote[_ -](?:modules?|plugins?)|(?:module|plugin)[_ -]remote)$/i;

export function mitmRemoteSectionOptions(client) {
  return (REMOTE_SECTION_MAP[client] || []).map((value) => [value, value]);
}

export function defaultMitmRemoteSection(client) {
  if (client === "quantumultx") return "rewrite_remote";
  if (client === "shadowrocket") return "Module";
  return "Plugin";
}

export function defaultMitmLocalSection(client) {
  if (client === "quantumultx") return "rewrite_local";
  if (client === "shadowrocket") return "URL Rewrite";
  return "Rewrite";
}

export function extractIniFragmentMeta(values) {
  const lines = String(values ?? "").split(/\r?\n/);
  let section = "";
  let firstLine = "";
  let lineCount = 0;
  for (const raw of lines) {
    const trimmed = raw.trim();
    if (!trimmed) continue;
    const secMatch = /^\[([^\]\r\n]+)\]$/.exec(trimmed);
    if (secMatch) {
      if (!section) section = secMatch[1].trim();
      continue;
    }
    if (/^[#;]|^\/\//.test(trimmed)) continue;
    lineCount++;
    if (!firstLine) firstLine = trimmed;
  }
  return { section, firstLine, lineCount };
}

export function splitIniParams(line) {
  const parts = [];
  let cur = "";
  let inQuote = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"' && line[i - 1] !== "\\") {
      inQuote = !inQuote;
      cur += ch;
      continue;
    }
    if (ch === "," && !inQuote) {
      parts.push(cur.trim());
      cur = "";
      continue;
    }
    cur += ch;
  }
  if (cur.trim() || parts.length) parts.push(cur.trim());
  return parts.filter(Boolean);
}

export function parseMitmRemoteEntry(values, client) {
  const raw = String(values ?? "");
  const nonEmpty = raw
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line && !/^[#;]|^\/\//.test(line));

  const fallbackSection = defaultMitmRemoteSection(client);
  if (!nonEmpty.length) {
    return {
      section: fallbackSection,
      url: "",
      tag: "",
      policy: "",
      updateInterval: "",
      optParser: "",
      imgUrl: "",
      enabledParam: client === "shadowrocket" ? "" : "true",
      extraParams: [],
    };
  }

  let section = "";
  const contentLines = [];
  for (const line of nonEmpty) {
    const secMatch = /^\[([^\]\r\n]+)\]$/.exec(line);
    if (secMatch) {
      if (section) return null; // Multiple sections -> raw fragment fallback
      section = secMatch[1].trim();
      if (!REMOTE_SECTION_RE.test(section)) return null;
      continue;
    }
    contentLines.push(line);
  }

  if (contentLines.length > 1) return null; // Multi-line -> raw fragment fallback
  const resolvedSection = section || fallbackSection;

  if (!contentLines.length) {
    return {
      section: resolvedSection,
      url: "",
      tag: "",
      policy: "",
      updateInterval: "",
      optParser: "",
      imgUrl: "",
      enabledParam: client === "shadowrocket" ? "" : "true",
      extraParams: [],
    };
  }

  const tokens = splitIniParams(contentLines[0]);
  if (!tokens.length) return null;

  const first = tokens[0];
  // Require first token to be a URL (or empty) so non-URL lines fall back to raw CodeEditor
  if (!URL_RE.test(first) || /\s/.test(first)) return null;

  const entry = {
    section: resolvedSection,
    url: first,
    tag: "",
    policy: "",
    updateInterval: "",
    optParser: "",
    imgUrl: "",
    enabledParam: "",
    extraParams: [],
  };

  for (const token of tokens.slice(1)) {
    const eq = token.indexOf("=");
    if (eq < 0) {
      entry.extraParams.push(token);
      continue;
    }
    const key = token.slice(0, eq).trim().toLowerCase();
    const val = token.slice(eq + 1).trim();
    if (key === "tag") entry.tag = val;
    else if (key === "policy") entry.policy = val;
    else if (key === "update-interval") entry.updateInterval = val;
    else if (key === "opt-parser" && ["true", "false"].includes(val.toLowerCase())) {
      entry.optParser = val.toLowerCase();
    } else if (key === "img-url") entry.imgUrl = val;
    else if (key === "enabled" && ["true", "false"].includes(val.toLowerCase())) {
      entry.enabledParam = val.toLowerCase();
    } else {
      entry.extraParams.push(token);
    }
  }

  return entry;
}

export function formatMitmRemoteEntry(entry, client) {
  const section = String(entry?.section || defaultMitmRemoteSection(client)).trim();
  const url = String(entry?.url || "").trim().replaceAll(",", "%2C");
  if (!url) return `[${section}]\n`;

  const parts = [url];
  const tag = String(entry?.tag || "").trim().replaceAll(",", "，");
  const policy = String(entry?.policy || "").trim();
  const updateInterval = String(entry?.updateInterval ?? "").trim();
  const optParser = String(entry?.optParser || "").trim().toLowerCase();
  const imgUrl = String(entry?.imgUrl || "").trim().replaceAll(",", "%2C");
  const enabledParam = String(entry?.enabledParam || "").trim().toLowerCase();
  const extras = (Array.isArray(entry?.extraParams)
    ? entry.extraParams
    : String(entry?.extraParams || "").split(/\r?\n/))
    .map((item) => String(item || "").trim())
    .filter(Boolean);

  if (client === "quantumultx") {
    if (tag) parts.push("tag=" + tag);
    if (updateInterval) parts.push("update-interval=" + updateInterval);
    if (optParser === "true" || optParser === "false") {
      parts.push("opt-parser=" + optParser);
    }
    if (imgUrl) parts.push("img-url=" + imgUrl);
    for (const extra of extras) parts.push(extra);
    if (enabledParam === "true" || enabledParam === "false") {
      parts.push("enabled=" + enabledParam);
    }
  } else if (client === "loon") {
    if (policy) parts.push("policy=" + policy);
    if (tag) parts.push("tag=" + tag);
    if (updateInterval) parts.push("update-interval=" + updateInterval);
    if (imgUrl) parts.push("img-url=" + imgUrl);
    for (const extra of extras) parts.push(extra);
    if (enabledParam === "true" || enabledParam === "false") {
      parts.push("enabled=" + enabledParam);
    }
  } else {
    if (tag) parts.push("tag=" + tag);
    for (const extra of extras) parts.push(extra);
    if (enabledParam === "true" || enabledParam === "false") {
      parts.push("enabled=" + enabledParam);
    }
  }

  return `[${section}]\n${parts.join(", ")}`;
}
