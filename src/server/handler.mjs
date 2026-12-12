import { AsyncLocalStorage } from 'node:async_hooks';
import { createHash } from 'node:crypto';
import { compile } from '../shared/compiler/index.js';
import { validate } from '../shared/compiler/validate.js';
import { sources, validateRuleSourceUrl } from '../shared/compiler/shared.js';
import { listRepository } from './repositories.mjs';
import { DEFAULT_LOCALE, parseAcceptLanguage } from '../shared/i18n.js';
import { CLIENTS, usesRemoteSubscriptions } from '../shared/model/clients.js';
import { activeClientConfig } from '../shared/model/entries.js';
import { translateServerPayload } from './i18n.mjs';
import { parseUpstream, parseUpstreamAll, userinfoHeader } from './subscriptions.mjs';
import { createPublications, secretsEqual, serviceError, validToken } from './publications.mjs';

const MAX = 12 * 1024 * 1024;
const requestLocale = new AsyncLocalStorage();

function parseJsonBody(raw) {
  let value;
  try {
    value = JSON.parse(raw || '{}');
  } catch {
    throw Error('请求正文不是有效的 JSON');
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw Error('请求正文须为 JSON 对象');
  return value;
}

async function body(req) {
  if (req.body !== undefined) {
    const value = typeof req.body === 'string' ? parseJsonBody(req.body) : req.body;
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw Error('请求正文须为 JSON 对象');
    if (Buffer.byteLength(JSON.stringify(value)) > MAX) throw serviceError(413, '请求超过 12 MB');
    return value;
  }
  const chunks = [];
  let length = 0;
  for await (const chunk of req) {
    const buf = typeof chunk === 'string' ? Buffer.from(chunk) : chunk;
    length += buf.length;
    if (length > MAX) throw serviceError(413, '请求超过 12 MB');
    chunks.push(buf);
  }
  return parseJsonBody(Buffer.concat(chunks).toString('utf8'));
}

function json(res, status, value, extraHeaders) {
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer',
    ...extraHeaders,
  });
  res.end(JSON.stringify(value));
}

function subscriptionSources(data) {
  return Array.isArray(data.sources) ? data.sources : [];
}

async function compileRequest(data, locale = requestLocale.getStore() || DEFAULT_LOCALE, policy = {}) {
  if (!Object.hasOwn(CLIENTS, data.client)) throw Error('未知客户端');
  if (!data.config || typeof data.config !== 'object' || Array.isArray(data.config)) throw Error('缺少客户端配置');
  const active = activeClientConfig(data.config);
  for (const file of sources(active)) validateRuleSourceUrl(file.url, locale, policy);
  if (data.structuralOnly) {
    return validate(active, data.client, 'template', { locale, policy });
  }
  const mode = data.mode === 'full' ? 'full' : 'template';
  const remoteSubscriptions = mode === 'full' && usesRemoteSubscriptions(data.client, data.config)
    ? subscriptionSources(data)
    : [];
  return compile(data.config, data.client, { mode, remoteSubscriptions, locale, policy });
}

export function createHandler(options) {
  const publications = createPublications(
    options,
    (data) => compileRequest(data, requestLocale.getStore() || DEFAULT_LOCALE, options.policy),
  );
  const handler = async (req, res) => {
    const locale = parseAcceptLanguage(req.headers?.['accept-language']);
    const sendJson = (status, value, extraHeaders) =>
      json(res, status, translateServerPayload(value, locale), extraHeaders);
    return requestLocale.run(locale, async () => {
    try {
      const rawUrl = req.url;
      if (typeof rawUrl !== 'string' || !rawUrl.startsWith('/') || rawUrl.startsWith('//') || rawUrl.startsWith('/\\')) {
        return sendJson(400, { error: '请求地址无效' });
      }
      const host = typeof req.headers.host === 'string' && req.headers.host ? req.headers.host : '127.0.0.1';
      if (/[\x00-\x20\x7f@]/.test(host)) {
        return sendJson(400, { error: '请求地址无效' });
      }
      const forwardedProto = options.trustProxy
        ? String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim().toLowerCase()
        : '';
      const scheme = req.socket?.encrypted || forwardedProto === 'https' ? 'https' : 'http';
      const requestOrigin = scheme + '://' + host;
      const base = new URL(requestOrigin);
      if (base.username || base.password || base.pathname !== '/' || base.search || base.hash) {
        return sendJson(400, { error: '请求地址无效' });
      }
      const url = new URL(rawUrl, base);
      if (url.origin !== base.origin) {
        return sendJson(400, { error: '请求地址无效' });
      }
      const publicUrl = options.publicUrl || base.origin;
      const ip = options.clientIp?.(req) || req.socket?.remoteAddress || 'local';
      const profile = url.pathname.match(/^\/s\/([A-Za-z0-9_-]{32})$/);
      if (url.pathname.startsWith('/s/') && (req.method === 'GET' || req.method === 'HEAD')) {
        if (!profile) return sendJson(404, { error: '订阅链接不存在或已撤销' });
        const artifact = await publications.pull(profile[1], ip);
        const artifactTypes = { json: 'application/json', yaml: 'application/yaml', conf: 'text/plain' };
        const type = Object.hasOwn(artifactTypes, artifact.extension) ? artifactTypes[artifact.extension] : 'text/plain';
        const info = userinfoHeader(artifact.info);
        const raw = Buffer.from(artifact.text, 'utf8');
        // const encoding = raw.length > 1024 ? selectEncoding(req.headers['accept-encoding']) : '';
        const encoding = '';
        const payload = encoding ? await compressBuffer(raw, encoding) : raw;
        const updateInterval = Number.isSafeInteger(artifact.updateInterval) && artifact.updateInterval >= 1 && artifact.updateInterval <= 8760
          ? String(artifact.updateInterval)
          : '';
        res.writeHead(200, {
          'Content-Type': type + '; charset=utf-8',
          'Cache-Control': 'no-store',
          'X-Content-Type-Options': 'nosniff',
          'Content-Disposition': 'inline',
          'Content-Security-Policy': "default-src 'none'; sandbox",
          'Referrer-Policy': 'no-referrer',
          ...(info && { 'Subscription-Userinfo': info }),
          ...(updateInterval && { 'profile-update-interval': updateInterval }),
        });
        return res.end(req.method === 'HEAD' ? undefined : artifact.text);
      }

      if (url.pathname.startsWith('/api/')) {
        if (req.method === 'GET' && url.pathname === '/api/cleanup' &&
            secretsEqual(req.headers.authorization, options.cronSecret && 'Bearer ' + options.cronSecret)) {
          return sendJson(200, await publications.cleanup());
        }
        const origin = req.headers.origin;
        const allowAnyOrigin = options.allowedOrigins.includes('*');
        const trustedOrigin = Boolean(origin && (allowAnyOrigin || options.allowedOrigins.includes(origin)));
        const sameHostOrigin = scheme === 'https'
          ? origin === 'https://' + base.host
          : origin === 'http://' + base.host || origin === 'https://' + base.host;
        if (!trustedOrigin && ((origin && !sameHostOrigin && origin !== publicUrl) || req.headers['sec-fetch-site'] === 'cross-site')) {
          return sendJson(403, { error: '拒绝跨站请求' });
        }
        const hasExplicitOrigins = options.allowedOrigins.length > 0 && !allowAnyOrigin;
        if (hasExplicitOrigins) {
          res.setHeader('Vary', 'Origin');
        }
        if (trustedOrigin) {
          res.setHeader('Access-Control-Allow-Origin', allowAnyOrigin ? '*' : origin);
          res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
          res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Accept-Language, X-SubGraft-Management, X-SubGraft-Browser');
          if (req.method === 'OPTIONS') {
            res.setHeader('Access-Control-Max-Age', '600');
            res.writeHead(204);
            return res.end();
          }
        }
        if (req.method === 'GET' && url.pathname === '/api/health') {
          const userStorage = options.allowUserStorage
            ? ['s3', ...(options.allowPostgresStorage === false ? [] : ['postgres'])]
            : [];
          return sendJson(200, {
            ok: true, name: 'SubGraft', mode: options.runtimeMode || (options.serveStatic ? 'full' : 'backend'), version: 2, publicUrl,
            database: options.driver, refreshSeconds: options.refreshMs / 1000,
            unusedDays: (options.unusedMs || 0) / 86400000, neverPulledDays: (options.unbuiltMs || 0) / 86400000,
            maxSources: options.maxSources, maxPublicationsPerBrowser: options.maxPerOwner,
            requestsPerLinkMinute: options.protection?.requestsPerLinkMinute ?? null,
            storage: ['default', ...userStorage],
            defaultStorage: options.defaultStorage.type === 'default' ? options.driver : options.defaultStorage.type,
            separateDefaultDatabase: options.defaultStorage.type === 'postgres',
            turnstileSiteKey: options.protection?.turnstileSiteKey || '',
          });
        }
        if (req.method === 'GET' && url.pathname === '/api/rules') {
          await publications.chargeApi(ip);
          return sendJson(
            200,
            await listRepository(
              url.searchParams.get('repo'),
              url.searchParams.has('folder') ? url.searchParams.get('folder') : undefined,
              { githubToken: options.githubToken },
            ),
            {
              'Cache-Control': 'public, max-age=300, stale-while-revalidate=600',
              ...(allowAnyOrigin && { 'Access-Control-Allow-Origin': '*' }),
            },
          );
        }
        if (req.method === 'POST') {
          if (String(req.headers['content-type']).split(';')[0].trim().toLowerCase() !== 'application/json') throw Error('仅接受 JSON 请求');
          const data = await body(req);

          if (url.pathname === '/api/verify' && options.protection?.verifyChallenge) {
            return sendJson(200, await publications.verifyBrowser(data, ip, req.headers['x-subgraft-browser']));
          }
          if (url.pathname === '/api/source') {
            return sendJson(200, await publications.fetchSources(data, ip, req.headers['x-subgraft-browser']));
          }
          if (url.pathname === '/api/parse-nodes') {
            await publications.chargeApi(ip);
            if (!Object.hasOwn(CLIENTS, data.client)) throw Error('未知客户端');
            if (typeof data.text !== 'string' || Buffer.byteLength(data.text) > options.maxConfigBytes) throw Error('节点正文超过大小限制');
            const inputFormat = data.inputFormat === undefined ? 'auto' : String(data.inputFormat);
            const parsed = data.allClients === true
              ? await parseUpstreamAll(data.text, data.client, options.loadUtilities, {
                  inputFormat,
                  compact: data.compact === true,
                })
              : await parseUpstream(data.text, data.client, options.loadUtilities);
            return sendJson(200, parsed);
          }
          const management = req.headers['x-subgraft-management'];
          if (url.pathname === '/api/storage/test') {
            return sendJson(200, await publications.testStorage(data, ip, req.headers['x-subgraft-browser']));
          }
          if (url.pathname === '/api/publish') {
            const browser = req.headers['x-subgraft-browser'];
            const owner = createHash('sha256').update(validToken(browser) ? browser : ip).digest('hex');
            const result = await publications.publish(data, { management, owner, ip, browser });
            return sendJson(result.readToken && !result.reused ? 201 : 200, {
              ...result, ...(result.readToken && { url: publicUrl + '/s/' + result.readToken }),
            });
          }
          if (['/api/publish/revoke', '/api/publish/rotate', '/api/publish/status', '/api/publish/draft', '/api/publish/rotate-management', '/api/publish/workspace'].includes(url.pathname)) {
            const action = url.pathname.split('/').at(-1);
            const result = await publications.manage(action, management, ip, data);
            const enriched = result.drafts && typeof result.drafts === 'object'
              ? {
                  ...result,
                  drafts: Object.fromEntries(
                    Object.entries(result.drafts).map(([key, item]) => [
                      key,
                      item && typeof item === 'object' && item.readToken
                        ? { ...item, url: publicUrl + '/s/' + item.readToken }
                        : item,
                    ]),
                  ),
                }
              : result;
            return sendJson(200, { ...enriched, ...(enriched.readToken && { url: publicUrl + '/s/' + enriched.readToken }) });
          }
        }
        return sendJson(404, { error: '接口不存在' });
      }

      if (!['GET', 'HEAD'].includes(req.method)) return sendJson(405, { error: '不支持该请求' });
      if (options.serveStatic) return await options.serveStatic(req, res, url);
      if (url.pathname === '/') {
        const payload = JSON.stringify({
          ok: true,
          name: 'SubGraft',
          mode: 'backend',
          version: 2,
          health: '/api/health',
        });
        res.writeHead(200, {
          'Content-Type': 'application/json; charset=utf-8',
          'Cache-Control': 'no-store',
          'X-Content-Type-Options': 'nosniff',
          'Referrer-Policy': 'no-referrer',
        });
        return res.end(req.method === 'HEAD' ? undefined : payload);
      }
      return sendJson(404, { error: '文件不存在' });
    } catch (error) {
      const status = error?.status || (error?.code === 'ENOENT' ? 404 : error?.code === 'ERR_INVALID_URL' ? 400 : error?.code ? 503 : 400);
      if (status === 429 || status === 503) res.setHeader('Retry-After', '60');
      sendJson(status, {
        ...(error?.publicCode && { code: error.publicCode }),
        error: status === 404 && !error?.status ? '文件不存在'
          : status >= 500 && !error?.status ? '服务暂不可用'
          : error?.code === 'ERR_INVALID_URL' ? '请求地址无效' : (error?.message || '服务暂不可用'),
      });
    }
    });
  };
  return Object.assign(handler, { cleanup: publications.cleanup, close: publications.close });
}
