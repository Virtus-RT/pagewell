import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * deploy.sh rolls back to the previous image without rolling back the schema,
 * so every migration must leave a schema the previous image still runs on
 * (expand, then contract in a later release). A migration that removes or
 * renames something must say why with a `-- contract: <reason>` line, written
 * only once no deployed image reads what it removes.
 */
const MIGRATIONS = resolve(__dirname, "../../../drizzle");
/** Migrations up to this index shipped before the check existed. */
const LAST_UNCHECKED_IDX = 36;
const CONTRACT_MARKER = /^\s*--\s*contract:\s*\S/m;
const DESTRUCTIVE: Array<[RegExp, string]> = [
  [/^\s*drop\s+table\b/i, "drops a table"],
  [/^\s*drop\s+view\b/i, "drops a view"],
  [/^\s*alter\s+table\s+\S+\s+drop\b/i, "drops a column"],
  [/^\s*alter\s+table\s+\S+\s+rename\b/i, "renames a table or column"],
];

function destructiveStatements(sql: string): string[] {
  if (CONTRACT_MARKER.test(sql)) return [];
  return sql
    .split("--> statement-breakpoint")
    .map((statement) => statement.replace(/^\s*--.*$/gm, "").trim())
    .flatMap((statement) =>
      DESTRUCTIVE.filter(([pattern]) => pattern.test(statement)).map(
        ([, reason]) => `${reason}: ${statement.split("\n")[0]}`,
      ),
    );
}

describe("destructiveStatements", () => {
  it("passes additive statements", () => {
    expect(
      destructiveStatements(
        "CREATE TABLE `a` (`id` text);\n--> statement-breakpoint\nALTER TABLE `b` ADD `c` text;--> statement-breakpoint\nDROP INDEX `x`;",
      ),
    ).toEqual([]);
  });

  it("flags drops and renames, including a drizzle table rebuild", () => {
    const rebuild = [
      "CREATE TABLE `__new_a` (`id` text);",
      "INSERT INTO `__new_a`(`id`) SELECT `id` FROM `a`;",
      "DROP TABLE `a`;",
      "ALTER TABLE `__new_a` RENAME TO `a`;",
      "ALTER TABLE `b` DROP COLUMN `c`;",
    ].join("--> statement-breakpoint\n");
    expect(destructiveStatements(rebuild)).toHaveLength(3);
  });

  it("allows a destructive migration that names its contract step", () => {
    expect(
      destructiveStatements(
        "-- contract: no image since 2027-01 reads b.c\nALTER TABLE `b` DROP COLUMN `c`;",
      ),
    ).toEqual([]);
  });
});

describe("shipped migrations", () => {
  const journal = JSON.parse(readFileSync(join(MIGRATIONS, "meta", "_journal.json"), "utf8")) as {
    entries: Array<{ idx: number; tag: string }>;
  };
  const checked = journal.entries.filter((entry) => entry.idx > LAST_UNCHECKED_IDX);

  it.each(checked.map((entry) => entry.tag))("%s keeps the previous image working", (tag) => {
    const sql = readFileSync(join(MIGRATIONS, `${tag}.sql`), "utf8");
    expect(destructiveStatements(sql)).toEqual([]);
  });
});
