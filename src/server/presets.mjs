import { readFileSync } from "node:fs";
import { CLIENTS, hydratePresetConfig, isBuiltinTemplateFor, uiClientId } from "../shared/model.js";

const presetsDir = new URL("../../public/presets/", import.meta.url);

export function createPreset(client, mode) {
  if (!Object.hasOwn(CLIENTS, client)) throw Error("不支持的客户端");
  if (!isBuiltinTemplateFor(client, mode)) throw Error("模板类型无效");
  const fileClient = uiClientId(client);
  const raw = JSON.parse(readFileSync(new URL(fileClient + "-" + mode + ".json", presetsDir), "utf8"));
  return hydratePresetConfig(raw, mode, client);
}
