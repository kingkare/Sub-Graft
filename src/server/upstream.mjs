import dns from 'node:dns/promises';
import { request as http } from 'node:http';
import { request as https } from 'node:https';
import { createBrotliDecompress, createGunzip, createInflate } from 'node:zlib';
import { ipFamily, isFakeIp, isIpLiteral } from '../shared/ip-policy.js';
import { isPublic, resolvePublicDns, resolvePublicDnsAddresses, upstreamUrl } from './upstream-policy.mjs';

export { isPublic, resolvePublicDns, resolvePublicDnsAddresses, upstreamUrl };

export async function publicAddresses(hostname, trusted = false, signal) {
  signal?.throwIfAborted();
  const literal = isIpLiteral(hostname);
  const addresses = literal
    ? [{ address: hostname, family: ipFamily(hostname) }]
    : await dns.lookup(hostname, { all: true, verbatim: true });
  signal?.throwIfAborted();
  if (!trusted && !literal && addresses.length && addresses.every(({ address }) => isFakeIp(address))) {
    return resolvePublicDnsAddresses(hostname, signal);
  }
  if (!addresses.length || (!trusted && addresses.some(({ address }) => !isPublic(address)))) {
    throw Error('上游地址指向受限网络');
  }
  return addresses.map(({ address, family }) => ({
    address,
    family: family || ipFamily(address),
  }));
}

export async function publicAddress(hostname, trusted = false, signal) {
  const normalized = await publicAddresses(hostname, trusted, signal);
  return { address: normalized[0].address, family: normalized[0].family };
}

function createDecompressor(encoding) {
  if (encoding === 'gzip' || encoding === 'x-gzip') return createGunzip();
  if (encoding === 'deflate') return createInflate();
  if (encoding === 'br') return createBrotliDecompress();
  return null;
}

async function readResponseBuffer(response, encoding, maxBytes) {
  const chunks = [];
  let size = 0;
  if (!encoding || encoding === 'identity') {
    for await (const chunk of response) {
      size += chunk.length;
      if (size > maxBytes) {
        response.destroy();
        throw Error('上游响应超过大小限制');
      }
      chunks.push(chunk);
    }
    return Buffer.concat(chunks);
  }
  const decompressor = createDecompressor(encoding);
  if (!decompressor) {
    response.destroy();
    throw Error('上游响应编码不受支持');
  }
  let compressedBytes = 0;
  const onSourceData = (chunk) => {
    compressedBytes += chunk.length;
    if (compressedBytes > maxBytes) {
      response.destroy(Error('上游响应超过大小限制'));
    }
  };
  const onSourceError = (err) => {
    if (!decompressor.destroyed) decompressor.destroy(err);
  };
  response.on('data', onSourceData);
  response.on('error', onSourceError);
  response.pipe(decompressor);
  try {
    for await (const chunk of decompressor) {
      size += chunk.length;
      if (size > maxBytes) {
        response.destroy();
        decompressor.destroy();
        throw Error('上游响应超过大小限制');
      }
      chunks.push(chunk);
    }
    return Buffer.concat(chunks);
  } catch (error) {
    response.destroy();
    decompressor.destroy();
    if (error?.message === '上游响应超过大小限制') throw error;
    throw Error('上游响应解压失败');
  } finally {
    response.off('data', onSourceData);
    response.off('error', onSourceError);
  }
}

export async function upstreamRequest(value, options = {}) {
  const { policy, method = 'GET', headers = {}, body, redirectLimit = 2, maxBytes = 1024 * 1024 } = options;
  const signal = options.signal || AbortSignal.timeout(15000);
  const { url, hostname, trusted } = upstreamUrl(value, policy);
  const addressList = await publicAddresses(hostname, trusted, signal);
  const primary = addressList[0];
  const protocolRequest = url.protocol === 'https:' ? https : http;
  const response = await new Promise((resolve, reject) => {
    const req = protocolRequest(url, {
      method, headers, signal, agent: false,
      lookup(_hostname, settings, done) {
        if (settings?.all) done(null, addressList.map((entry) => ({ ...entry })));
        else done(null, primary.address, primary.family);
      },
    }, resolve);
    req.on('error', reject);
    req.end(body);
  });
  const { statusCode: status, headers: responseHeaders } = response;
  if ([301, 302, 303, 307, 308].includes(status) && responseHeaders.location) {
    response.destroy();
    const hasAuth = Object.keys(headers).some((key) => key.toLowerCase() === 'authorization');
    if (!redirectLimit || body || hasAuth) throw Error('上游重定向不受支持');
    let nextUrl;
    try {
      nextUrl = new URL(responseHeaders.location, url);
    } catch {
      throw Error('上游重定向地址无效');
    }
    nextUrl.hash = '';
    return upstreamRequest(nextUrl, { ...options, signal, redirectLimit: redirectLimit - 1 });
  }
  if (method !== 'HEAD' && Number(responseHeaders['content-length']) > maxBytes) {
    response.destroy();
    throw Error('上游响应超过大小限制');
  }
  const encoding = method === 'HEAD' || status === 204 || status === 304
    ? ''
    : String(responseHeaders['content-encoding'] || '').trim().toLowerCase();
  const buffer = await readResponseBuffer(response, encoding, maxBytes);
  return { status, headers: responseHeaders, text: buffer.toString('utf8') };
}