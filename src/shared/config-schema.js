import singbox from "./schemas/sing-box.json" with { type: "json" };
import singboxLx from "./schemas/sing-box-lx.js";
import clash from "./schemas/clash.js";
import xray, { xrayRule } from "./schemas/xray.js";
import { iniSchemas, iniSectionName, iniLineKeywords, iniOptions, iniRuleTypes } from "./schemas/ini.js";
import {
  isObjectConfig,
  sharedSectionSubkeys,
  configSectionKeys,
  configSectionHasKey,
} from "./section-meta.js";

export {
  iniSectionName,
  iniLineKeywords,
  iniOptions,
  iniRuleTypes,
  isObjectConfig,
  sharedSectionSubkeys,
  configSectionKeys,
  configSectionHasKey,
};
export const configSchemas = { clash, singbox, "singbox-lx": singboxLx, xray, ...iniSchemas };
export const clashRuleTypes = "DOMAIN DOMAIN-SUFFIX DOMAIN-KEYWORD DOMAIN-REGEX GEOSITE IP-CIDR IP-CIDR6 IP-SUFFIX IP-ASN GEOIP SRC-GEOIP SRC-IP-ASN SRC-IP-CIDR SRC-IP-SUFFIX DST-PORT SRC-PORT IN-PORT IN-TYPE IN-USER IN-NAME PROCESS-PATH PROCESS-PATH-REGEX PROCESS-NAME PROCESS-NAME-REGEX UID NETWORK DSCP RULE-SET AND OR NOT SUB-RULE MATCH";

function isObject(value) {
  return value != null && typeof value === "object" && !Array.isArray(value);
}

function valueType(value) {
  return Array.isArray(value) ? "array" : value === null ? "null" : typeof value;
}

export function schemaType(schema) {
  return schema?.type ?? (Object.hasOwn(schema ?? {}, "const") ? valueType(schema.const)
    : schema?.enum?.length ? valueType(schema.enum[0]) : undefined);
}

function resolve(client, schema) {
  let current = schema;
  const seen = new Set();
  while (current?.$ref && !seen.has(current.$ref)) {
    seen.add(current.$ref);
    const key = current.$ref.replace(/^#\/\$defs\//, "");
    current = configSchemas[client].$defs?.[key] || {};
  }
  return current || {};
}

export function schemaChoices(schema = {}) {
  if (schema.enum) return schema.enum;
  if (Object.hasOwn(schema, "const")) return [schema.const];
  if (Array.isArray(schema.variants) && schema.type !== "array" && schema.type !== "object") {
    const out = [];
    for (const variant of schema.variants) {
      for (const choice of schemaChoices(variant)) {
        if (!out.includes(choice)) out.push(choice);
      }
    }
    return out;
  }
  return [];
}

function fitsType(value, type) {
  if (!type || value === undefined) return false;
  return type === "integer" ? Number.isInteger(value) : valueType(value) === type;
}

function mergeProperties(target, current) {
  for (const [key, schema] of Object.entries(current || {})) {
    const known = target[key];
    const choices = known && schemaChoices(known), more = schemaChoices(schema);
    target[key] = choices?.length && more.length ? { enum: [...new Set([...choices, ...more])] } : schema;
  }
}

function flattenOptions(client, list, seen = new Set()) {
  const out = [];
  for (const raw of list || []) {
    const item = resolve(client, raw);
    const nested = item.oneOf || item.anyOf;
    if (nested && !item.properties && !item.allOf && !item.variant) {
      if (seen.has(item)) continue;
      seen.add(item);
      out.push(...flattenOptions(client, nested, seen));
      seen.delete(item);
    } else {
      out.push(item);
    }
  }
  return out;
}

function isObjectOption(item) {
  return schemaType(item) === "object" || Boolean(item.properties || item.allOf || item.variant);
}

function resolveObjectUnion(client, objectOptions, schema, value, allUnknown) {
  const normalized = objectOptions.map(item =>
    item.allOf || item.variant ? schemaNode(client, item, value, allUnknown) : item);
  const properties = Object.create(null);
  const selectors = new Set(normalized.flatMap(item => Object.entries(item.properties || {})
    .filter(([, field]) => Object.hasOwn(resolve(client, field), "const")).map(([key]) => key)));
  const matches = normalized.filter(item => [...selectors].every(key => {
    if (value?.[key] === undefined) return true;
    const choices = schemaChoices(resolve(client, item.properties?.[key]));
    return !choices.length || choices.includes(value[key]);
  }));
  const ranked = matches.find(item => (item.required || []).every(key => value?.[key] !== undefined));
  const selected = ranked || matches[0] || normalized[0];
  mergeProperties(properties, selected?.properties);
  if (allUnknown && matches.length > 1) for (const item of matches) mergeProperties(properties, item.properties);
  for (const item of normalized) for (const [key, field] of Object.entries(item.properties || {})) {
    const resolvedField = resolve(client, field);
    if (Object.hasOwn(resolvedField, "const")) mergeProperties(properties, { [key]: resolvedField });
  }
  return {
    ...schema,
    type: "object",
    properties,
    required: selected?.required || [],
    additionalProperties: selected?.additionalProperties,
  };
}

// Resolve a node with its current discriminator and retain the choices that can change it.
export function schemaNode(client, input, value, allUnknown = false) {
  const schema = resolve(client, input);
  if (schema.variant) {
    const { key, keys, variants, fallback } = schema.variant;
    const lookupKeys = keys || [key];
    const selected = lookupKeys.map(k => value?.[k]).find(v => v !== undefined) ?? fallback;
    const properties = { ...schema.properties };
    if (selected !== undefined && Object.hasOwn(variants, selected)) mergeProperties(properties, variants[selected]);
    else if (allUnknown) for (const variant of Object.values(variants)) mergeProperties(properties, variant);
    return { ...schema, properties };
  }
  if (schema.allOf) {
    const properties = Object.create(null), required = new Set();
    for (const child of [schema, ...schema.allOf.map(item => schemaNode(client, item, value, allUnknown))]) {
      mergeProperties(properties, child.properties);
      for (const key of child.required || []) required.add(key);
    }
    return { ...schema, type: "object", properties, required: [...required],
      ...(schema.unevaluatedProperties === false ? { additionalProperties: false } : {}) };
  }
  const rawOptions = schema.oneOf || schema.anyOf;
  if (!rawOptions) return schema;

  const options = flattenOptions(client, rawOptions);
  if (!options.length) return schema;

  const objectOptions = options.filter(isObjectOption);
  if (objectOptions.length && objectOptions.length === options.length) {
    return resolveObjectUnion(client, objectOptions, schema, value, allUnknown);
  }

  // Collapse multiple object branches into a single discriminated object option for mixed unions
  // (e.g. CertificateProviderReference: string | oneOf[acme, cloudflare-origin-ca, tailscale]).
  const collapsed = [];
  let objectInserted = false;
  for (const item of options) {
    if (isObjectOption(item)) {
      if (objectInserted) continue;
      objectInserted = true;
      collapsed.push(
        objectOptions.length > 1
          ? resolveObjectUnion(client, objectOptions, {}, value, allUnknown)
          : (item.allOf || item.variant ? schemaNode(client, item, value, allUnknown) : item),
      );
    } else {
      collapsed.push(item);
    }
  }

  let selected = collapsed.find(item => fitsType(value, schemaType(item)));
  if (!selected) {
    selected =
      (value === undefined && collapsed.find(item => schemaChoices(item).length)) ||
      collapsed[0];
  }
  if (selected?.oneOf || selected?.anyOf || selected?.allOf || selected?.variant) {
    selected = schemaNode(client, selected, value, allUnknown);
  }

  const variants = [...new Map(collapsed.map(item => [schemaType(item), item])).values()];
  if (value === undefined || typeof value === "string") {
    const source = typeof value === "string"
      ? collapsed.filter(item => schemaType(item) === "string")
      : collapsed;
    const choices = [];
    for (const item of source) {
      for (const choice of schemaChoices(item)) {
        if (!choices.includes(choice)) choices.push(choice);
      }
    }
    if (choices.length) {
      return { ...selected, enum: choices, variants };
    }
  }
  return { ...selected, variants };
}

function schemaChild(client, schema, key, value, allUnknown) {
  const node = schemaNode(client, schema, value, allUnknown);
  if (typeof key === "number") return node.items || {};
  if (node.properties && Object.hasOwn(node.properties, key)) return node.properties[key];
  if (isObject(node.additionalProperties)) return node.additionalProperties;
  return {};
}

export function schemaAt(client, path, data, root = configSchemas[client], allUnknown = false) {
  let schema = root;
  let value = data;
  for (const key of path) {
    schema = schemaChild(client, schema, key, value, allUnknown);
    value = value != null && typeof value === "object" && Object.hasOwn(value, key) ? value[key] : undefined;
  }
  return schemaNode(client, schema, value, allUnknown);
}

export function editorRootSchema(client, scope, section) {
  const schema = configSchemas[client];
  if (scope === "rule" && client === "xray") return xrayRule;
  if (client === "singbox" || client === "singbox-lx") {
    if (scope === "rule") return { $ref: "#/$defs/Rule" };
    if (scope === "dns-rule") return { $ref: "#/$defs/DNSRule" };
  }
  if (scope === "outbound") {
    const items = schema?.properties?.outbounds?.items || schema?.properties?.proxies?.items;
    if (items) return items;
  }
  if (scope === "inbound") {
    const items = schema?.properties?.inbounds?.items;
    if (items) return items;
  }
  if (scope === "listener") {
    const items = schema?.properties?.listeners?.items;
    if (items) return items;
  }
  if (scope === "section-preview" || scope === "fragment") {
    const keys = configSectionKeys(client, section);
    if (keys.length && schema?.properties) {
      const properties = {};
      for (const key of keys) {
        if (!Object.hasOwn(schema.properties, key)) continue;
        let propSchema = schema.properties[key];
        const subkeys =
          scope === "section-preview"
            ? sharedSectionSubkeys[client]?.[key]?.[section]
            : null;
        if (subkeys) {
          const resolved = schemaNode(client, propSchema, undefined, true);
          if (resolved?.properties) {
            propSchema = {
              ...resolved,
              properties: Object.fromEntries(
                subkeys
                  .filter((sub) => Object.hasOwn(resolved.properties, sub))
                  .map((sub) => [sub, resolved.properties[sub]]),
              ),
            };
          }
        }
        properties[key] = propSchema;
      }
      return { ...schema, properties };
    }
  }
  return schema;
}
