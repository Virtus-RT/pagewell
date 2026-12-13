import { getTableColumns, getTableName, isTable } from "drizzle-orm";
import { describe, expect, it } from "vitest";

process.env.NODE_ENV = "test";
process.env.DATABASE_URL = ":memory:";

describe("root secret rotation coverage", () => {
  it("re-encrypts every schema column that holds ciphertext", async () => {
    const schema = await import("../db/schema");
    const { STORED_CIPHERTEXTS } = await import("./root-key-rotation");
    const covered = new Set(
      STORED_CIPHERTEXTS.map((stored) => `${getTableName(stored.table)}.${stored.value.name}`),
    );
    const missing: string[] = [];
    for (const table of Object.values(schema)) {
      if (!isTable(table)) continue;
      for (const column of Object.values(getTableColumns(table))) {
        const name = `${getTableName(table)}.${column.name}`;
        if (/ciphertext/i.test(column.name) && !covered.has(name)) missing.push(name);
      }
    }
    expect(missing, "add these to STORED_CIPHERTEXTS in root-key-rotation.ts").toEqual([]);
  });
});
