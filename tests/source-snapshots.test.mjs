import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { createSourceSnapshots } from "../src/server/storage/source-snapshots.mjs";

for (const layout of ["chunked", "inline", "removed"]) {
  test("reading D1 snapshot during replacement: " + layout, async (context) => {
    const sqlite = new DatabaseSync(":memory:");
    context.after(() => sqlite.close());
    for (const path of ["../src/server/storage/schema.sql", "../deploy/d1-objects.sql"]) {
      sqlite.exec(readFileSync(new URL(path, import.meta.url), "utf8"));
    }
    sqlite.exec("INSERT INTO subgraft_source_snapshot VALUES ('feed', 'old', 1, '', 0, 1, 'blob:snapshot:feed')");
    sqlite.exec("INSERT INTO subgraft_blob VALUES ('snapshot:feed', 0, 'old')");
    let reads = 0;
    const db = { async all(sql, ...params) {
      const rows = sqlite.prepare(sql).all(...params);
      if (++reads === 1) {
        sqlite.exec("DELETE FROM subgraft_blob");
        if (layout === "removed") sqlite.exec("DELETE FROM subgraft_source_snapshot");
        else {
          const locator = layout === "chunked" ? "blob:snapshot:feed" : "new";
          sqlite.prepare("UPDATE subgraft_source_snapshot SET version = 'v2', payload = ?").run(locator);
          if (layout === "chunked") sqlite.exec("INSERT INTO subgraft_blob VALUES ('snapshot:feed', 1, 'ew'), ('snapshot:feed', 0, 'n')");
        }
      }
      return rows;
    } };
    const vault = { sourceKey: () => "feed", read: (payload) => ({ payload }) };
    const result = await createSourceSnapshots({ driver: "d1" }).get({ url: "https://feed.example/" }, { db, vault, cachedOnly: true });
    assert.deepEqual(result, layout === "removed" ? null : { key: "feed", version: "v2", payload: "new" });
    assert.equal(reads, 2);
  });
}
