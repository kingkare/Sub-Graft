import { randomBytes } from 'node:crypto';
import { fetchSource } from '../subscriptions.mjs';

const partSize = 256 * 1024;
const blobPrefix = 'blob:';
const publicForceCooldownMs = 15000;
const snapshotBlobKey = (id) => 'snapshot:' + id;

export function createSourceSnapshots(options, charge, checkCapacity) {
  const active = new Map();
  const freshFor = Math.max(0, Number(options.refreshMs) || 0);
  const retention = Math.max(86400000, freshFor * 2);

  async function readPayload(runner, row) {
    if (!row?.version || !row.payload) return null;
    if (!row.payload.startsWith(blobPrefix)) return row.payload;
    const parts = await runner.all(
      'SELECT payload FROM subgraft_blob WHERE object_key = ? ORDER BY part',
      row.payload.slice(blobPrefix.length),
    );
    if (!parts.length) return null;
    return parts.map(({ payload }) => payload).join('');
  }

  async function read(tx, row, vault) {
    const sealed = await readPayload(tx, row);
    if (!sealed) return null;
    return { ...vault.read(sealed, 'source:' + row.id), key: row.id, version: row.version };
  }

  async function readSnapshotByKey(db, key, vault) {
    const [row] = await db.all(
      'SELECT id, version, updated, lease, lease_until, bytes, payload FROM subgraft_source_snapshot WHERE id = ?',
      key,
    );
    if (!row || !row.version) return null;
    const sealed = await readPayload(db, row);
    if (!sealed) return null;
    return { ...vault.read(sealed, 'source:' + row.id), key: row.id, version: row.version };
  }

  async function get(source, { db, vault, force = false, cachedOnly = false, minAge = 0 }) {
    const key = vault.sourceKey(source.url);
    const now = Date.now();
    const lookup = async (tx) => (await tx.all('SELECT * FROM subgraft_source_snapshot WHERE id = ?', key))[0];
    const effectiveFreshFor = Math.max(freshFor, minAge);
    const forceCooldown = options.publicMode ? Math.min(freshFor || publicForceCooldownMs, publicForceCooldownMs) : 0;
    const isFresh = (row) => {
      if (!row?.version) return false;
      const age = now - Number(row.updated);
      if (!force && age < effectiveFreshFor) return true;
      if (force && forceCooldown > 0 && age < forceCooldown) return true;
      return false;
    };

    if (cachedOnly) {
      return readSnapshotByKey(db, key, vault);
    }

    // Check metadata and freshness/lease before reading blob chunks and AES-GCM decrypting.
    const [cachedRow] = await db.all(
      'SELECT id, version, updated, lease, lease_until, bytes, payload FROM subgraft_source_snapshot WHERE id = ?',
      key,
    );
    if (cachedRow && Number(cachedRow.lease_until) <= now && isFresh(cachedRow)) {
      const snapshot = await read(db, cachedRow, vault);
      if (snapshot) return snapshot;
    }

    const leasePrefetch = [
      ['SELECT id, version, updated, lease, lease_until, bytes, payload FROM subgraft_source_snapshot WHERE id = ?', [key]],
    ];
    const slot = await db.transaction(async (tx, prefetched) => {
      const [rowMeta] = prefetched
        ? prefetched[0]
        : await tx.all(
            'SELECT id, version, updated, lease, lease_until, bytes, payload FROM subgraft_source_snapshot WHERE id = ?',
            key,
          );
      if (Number(rowMeta?.lease_until) > now) return { pending: rowMeta.lease, version: rowMeta.version };
      if (isFresh(rowMeta)) {
        const snapshot = await read(tx, rowMeta, vault);
        if (snapshot) return { snapshot };
      }
      await charge?.(tx, now);
      const lease = randomBytes(24).toString('base64url');
      await tx.all(`INSERT INTO subgraft_source_snapshot (id, version, updated, lease, lease_until, bytes, payload)
        VALUES (?, '', ?, ?, ?, 0, '') ON CONFLICT (id) DO UPDATE SET lease = excluded.lease, lease_until = excluded.lease_until`,
        key, now, lease, now + Math.max(15000, options.upstreamTimeout + 10000));
      return { lease };
    }, { prefetch: leasePrefetch });
    if (Object.hasOwn(slot, 'snapshot')) return slot.snapshot;
    if (slot.pending) {
      const job = active.get(slot.pending);
      if (job) return job;
      const deadline = Date.now() + options.upstreamTimeout + 10000;
      while (Date.now() < deadline) {
        await new Promise((resolve) => setTimeout(resolve, options.leasePollInterval || 125));
        const [row] = await db.all('SELECT version, lease FROM subgraft_source_snapshot WHERE id = ?', key);
        if (row?.lease === slot.pending) continue;
        if (row && row.version !== slot.version) {
          const completed = await readSnapshotByKey(db, key, vault);
          if (completed) return completed;
        }
        break;
      }
      throw Error('上游订阅刷新失败，请稍后重试');
    }

    const { lease } = slot;
    const job = (async () => {
      const value = await fetchSource(source.url, options);
      const sealed = vault.seal(value, 'source:' + key);
      const savePrefetch = [
        ['SELECT * FROM subgraft_source_snapshot WHERE id = ?', [key]],
        ['SELECT COUNT(*) AS count, COALESCE(SUM(bytes), 0) AS bytes FROM subgraft_publication', []],
        ['SELECT COALESCE(SUM(bytes), 0) AS bytes FROM subgraft_source_snapshot', []],
      ];
      await db.transaction(async (tx, prefetched) => {
        const row = prefetched ? prefetched[0]?.[0] : await lookup(tx);
        if (row?.lease !== lease) throw Error('上游订阅刷新已变化，请重试');
        const prefetchedCapacity = prefetched
          ? { usage: prefetched[1]?.[0], snapshots: prefetched[2]?.[0] }
          : undefined;
        await checkCapacity(tx, { change: sealed.length - Number(row.bytes), prefetched: prefetchedCapacity });
        const oldBlobKey = typeof row.payload === 'string' && row.payload.startsWith(blobPrefix)
          ? row.payload.slice(blobPrefix.length)
          : '';
        const needsBlob = options.driver === 'd1' && sealed.length > partSize;
        const blobKey = snapshotBlobKey(key);
        if (oldBlobKey) {
          await tx.all('DELETE FROM subgraft_blob WHERE object_key = ?', oldBlobKey);
        }
        if (needsBlob && oldBlobKey !== blobKey) {
          await tx.all('DELETE FROM subgraft_blob WHERE object_key = ?', blobKey);
        }
        if (needsBlob) {
          for (let offset = 0; offset < sealed.length; offset += partSize) {
            await tx.all('INSERT INTO subgraft_blob (object_key, part, payload) VALUES (?, ?, ?)',
              blobKey, offset / partSize, sealed.slice(offset, offset + partSize));
          }
        }
        await tx.all(
          'UPDATE subgraft_source_snapshot SET version = ?, updated = ?, bytes = ?, payload = ?, lease = ?, lease_until = 0 WHERE id = ?',
          lease, Date.parse(value.updatedAt), sealed.length, needsBlob ? blobPrefix + blobKey : sealed, '', key,
        );
      }, { prefetch: savePrefetch });
      return { ...value, key, version: lease };
    })().catch(async (error) => {
      await db.transaction(async (tx) => {
        await tx.all(
          "DELETE FROM subgraft_source_snapshot WHERE id = ? AND lease = ? AND version = ''",
          key,
          lease,
        );
        await tx.all(
          'UPDATE subgraft_source_snapshot SET lease = ?, lease_until = 0 WHERE id = ? AND lease = ?',
          '',
          key,
          lease,
        );
      }).catch(() => {});
      throw error;
    }).finally(() => {
      active.delete(lease);
    });
    active.set(lease, job);
    return job;
  }

  async function cleanup(tx, now) {
    const expired = await tx.all(
      "SELECT id, payload FROM subgraft_source_snapshot WHERE (updated <= ? OR version = '') AND lease_until <= ? LIMIT 50",
      now - retention, now,
    );
    if (!expired.length) return;
    const blobKeys = expired
      .filter((row) => typeof row.payload === 'string' && row.payload.startsWith(blobPrefix))
      .map((row) => row.payload.slice(blobPrefix.length));
    if (blobKeys.length) {
      const blobPlaceholders = blobKeys.map(() => '?').join(', ');
      await tx.all(`DELETE FROM subgraft_blob WHERE object_key IN (${blobPlaceholders})`, ...blobKeys);
    }
    const ids = expired.map(({ id }) => id);
    const placeholders = ids.map(() => '?').join(', ');
    await tx.all(`DELETE FROM subgraft_source_snapshot WHERE id IN (${placeholders})`, ...ids);
  }

  return { get, cleanup };
}