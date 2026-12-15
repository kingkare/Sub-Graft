function affix(value) {
  if (typeof value !== "string" && typeof value !== "number") return "";
  const text = String(value).replace(/[\r\n]/g, "");
  return text.trim() ? text : "";
}

export function clashNodeNameMode(options) {
  const mode = options?.nodeNameMode;
  if (mode === "all" || mode === "duplicates" || mode === "off") return mode;
  return affix(options?.overridePrefix) || affix(options?.overrideSuffix) ? "all" : "off";
}

export function clashNodeNameAffixes(options, subscriptionName, subscriptionId) {
  const source = affix(subscriptionName).trim() || affix(subscriptionId).trim();
  const manual = affix(options?.overridePrefix);
  const suffix = affix(options?.overrideSuffix);
  const suffixOnly = options?.nodeNamePrefixSource === "none" ||
    (options?.nodeNameMode === undefined && suffix && !manual);
  return {
    prefix: manual || (suffixOnly || !source ? "" : "[" + source + "]"),
    suffix,
  };
}
