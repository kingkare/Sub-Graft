import { getLocale, isEnglish, tx } from "../shared/i18n.js";
import { CLIENTS } from "../shared/model.js";

export function buildImportUrl(url, client, name = "SubGraft") {
  if (!url || !Object.hasOwn(CLIENTS, client) || client === "xray" || client === "quantumultx") return "";
  const encoded = encodeURIComponent(url),
    title = encodeURIComponent(name);
  return {
    clash: `clash://install-config?url=${encoded}&name=${title}`,
    singbox: `sing-box://import-remote-profile?url=${encoded}#${title}`,
    "singbox-lx": `sing-box://import-remote-profile?url=${encoded}#${title}`,
    loon: `loon://import?sub=${encoded}`,
    shadowrocket: `shadowrocket://config/add/${encodeURI(url)}`,
  }[client];
}

const MAX_DATE_MS = 8.64e15;

function normalizeExpireMs(raw) {
  const value = Number(raw);
  if (!Number.isFinite(value) || value <= 0) return 0;
  const ms = value >= 1e12 ? value : value * 1000;
  return Number.isFinite(ms) && ms <= MAX_DATE_MS ? ms : 0;
}

export function sourceStats(source, now = Date.now(), locale = getLocale()) {
  const info = source?.info || {};
  const bytes = (value) => {
    if (value >= 1024 ** 5) return (value / 1024 ** 5).toFixed(1) + " PB";
    if (value >= 1024 ** 4) return (value / 1024 ** 4).toFixed(1) + " TB";
    if (value >= 1024 ** 3) return (value / 1024 ** 3).toFixed(1) + " GB";
    if (value >= 1024 ** 2) return (value / 1024 ** 2).toFixed(1) + " MB";
    if (value >= 1024) return (value / 1024).toFixed(1) + " KB";
    return value + " B";
  };
  const quotaBytes = (value) => value >= 1024 ** 3 || value < 1024 ** 2
    ? bytes(value)
    : (value / 1024 ** 2).toFixed(0) + " MB";
  const total = Number.isFinite(info.total) && info.total >= 0 ? info.total : null;
  const upload = Number.isFinite(info.upload) && info.upload >= 0 ? info.upload : null;
  const download = Number.isFinite(info.download) && info.download >= 0 ? info.download : null;
  const remaining = total !== null
    ? Math.max(0, total - (upload ?? 0) - (download ?? 0))
    : null;
  const expireMs = normalizeExpireMs(info.expire);
  const expiry = expireMs
    ? Math.ceil((expireMs - now) / 86400000)
    : null;
  const en = isEnglish(locale);
  return {
    traffic:
      remaining === null
        ? "—"
        : `${quotaBytes(remaining)} / ${quotaBytes(total)}`,
    upload: upload !== null ? bytes(upload) : null,
    download: download !== null ? bytes(download) : null,
    expiry:
      expiry === null
        ? "—"
        : expiry <= 0
          ? tx("已到期", "Expired", locale)
          : en
            ? expiry === 1
              ? "Expires in 1 day"
              : `Expires in ${expiry} days`
            : `${expiry} 天后到期`,
    expired: expiry !== null && expiry <= 0,
    percent:
      remaining === null || !total
        ? null
        : Math.min(100, (remaining / total) * 100),
  };
}

const ZH_DATE_FORMATTER = new Intl.DateTimeFormat("zh-CN", {
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
});

const EN_DATE_FORMATTER = new Intl.DateTimeFormat("en-US", {
  year: "numeric",
  month: "short",
  day: "numeric",
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
});

export function sourceDates(source, locale = getLocale()) {
  const formatter = isEnglish(locale) ? EN_DATE_FORMATTER : ZH_DATE_FORMATTER;
  const format = (value, fallback) => {
    if (!value) return fallback;
    const date = new Date(value);
    return Number.isNaN(date.getTime())
      ? fallback
      : formatter.format(date);
  };
  const expireMs = normalizeExpireMs(source?.info?.expire);
  return {
    updated: format(source.updatedAt, tx("尚未更新", "Not updated", locale)),
    expires: format(expireMs, tx("未提供", "Not provided", locale)),
  };
}
