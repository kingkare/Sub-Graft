import { createApiHandler, createProtection } from '../src/server/api-handler.mjs';
import { publicationOptions } from '../src/server/publications.mjs';

const handler = createApiHandler({
  ...publicationOptions(process.env, { createProtection }),
  runtimeMode: 'full',
});

export default function subgraft(req, res) {
  if (typeof req.url === 'string' && req.url.startsWith('/') && !req.url.startsWith('//') && !req.url.startsWith('/\\')) {
    let incoming;
    try {
      incoming = new URL(req.url, 'http://localhost');
    } catch {
      incoming = null;
    }
    if (incoming && incoming.origin === 'http://localhost') {
      const route = incoming.searchParams.get('__subgraft_path');
      const read = incoming.searchParams.get('__subgraft_read');
      if (incoming.pathname === '/api/subgraft' && route && /^[a-z][a-z0-9/-]*$/.test(route)) {
        incoming.searchParams.delete('__subgraft_path');
        req.url = '/api/' + route + incoming.search;
      } else if (incoming.pathname === '/api/subgraft' && read !== null) {
        req.url = '/s/' + (/^[A-Za-z0-9_-]{32}$/.test(read) ? read : 'invalid');
      } else if (incoming.pathname === '/api/subgraft' && incoming.searchParams.has('__subgraft_root')) {
        req.url = '/';
      }
    }
  }
  return handler(req, res);
}