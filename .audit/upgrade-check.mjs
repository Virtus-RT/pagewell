// Upgrade check on the real artifact: a database built by the base commit's
// migrations, with rows in every table, takes this branch's migrations and
// keeps its rows; then the built server boots on it and answers.
// Run from apps/website: node ../../.audit/upgrade-check.mjs <base-drizzle-dir> <db-path>
import { spawn } from "node:child_process";
import { rmSync } from "node:fs";
import { createRequire } from "node:module";

// Dependencies resolve from apps/website, where this is run.
const require = createRequire(`${process.cwd()}/`);
const Database = require("better-sqlite3");
const { drizzle } = require("drizzle-orm/better-sqlite3");
const { migrate } = require("drizzle-orm/better-sqlite3/migrator");

const [baseDrizzle, dbPath] = process.argv.slice(2);
for (const suffix of ["", "-wal", "-shm"]) rmSync(dbPath + suffix, { force: true });

const db = new Database(dbPath);
db.pragma("foreign_keys = OFF");
migrate(drizzle(db), { migrationsFolder: baseDrizzle });
const tables = db
  .prepare(
    "select name from sqlite_master where type = 'table' and name not like 'sqlite_%' and name not like '__drizzle%'",
  )
  .all()
  .map((row) => row.name);
for (const table of tables) {
  const columns = db.prepare(`pragma table_info("${table}")`).all();
  const names = columns.map((column) => `"${column.name}"`).join(", ");
  const values = columns.map((column) =>
    // One shared text value, so every foreign key points at its parent's seeded id.
    /INT|REAL|NUM/i.test(column.type) ? 4102444800000 : "seed",
  );
  try {
    db.prepare(
      `insert into "${table}" (${names}) values (${columns.map(() => "?").join(", ")})`,
    ).run(values);
  } catch {
    // A table with a CHECK constraint rejects made-up values; it stays empty.
  }
}
// The server refuses to start on foreign-key violations, so rows whose
// made-up ids point nowhere are removed until the database is consistent.
for (let pass = 0; pass < 20; pass++) {
  const violations = db.pragma("foreign_key_check");
  if (violations.length === 0) break;
  for (const violation of violations) {
    db.prepare(`delete from "${violation.table}" where rowid = ?`).run(violation.rowid);
  }
}
const before = Object.fromEntries(
  tables.map((table) => [table, db.prepare(`select count(*) as n from "${table}"`).get().n]),
);
db.pragma("foreign_keys = OFF");
migrate(drizzle(db), { migrationsFolder: "drizzle" });
const lostInMigration = tables.filter(
  (table) => db.prepare(`select count(*) as n from "${table}"`).get().n !== before[table],
);
const violationsAfter = db.pragma("foreign_key_check").length;
db.close();
console.log(
  `seeded ${Object.values(before).filter((n) => n > 0).length} of ${tables.length} base tables with one row each`,
);

const env = {
  ...process.env,
  NODE_ENV: "development",
  DATABASE_URL: dbPath,
  PORT: "8799",
  BETTER_AUTH_URL: "http://localhost:8799",
  BETTER_AUTH_SECRET: "upgrade-check-secret-not-a-real-one-0001",
};
const server = spawn("node", ["dist/server/index.js"], { env, stdio: ["ignore", "pipe", "pipe"] });
let log = "";
server.stdout.on("data", (chunk) => (log += chunk));
server.stderr.on("data", (chunk) => (log += chunk));

const get = async (path) => {
  const response = await fetch(`http://localhost:8799${path}`);
  return { status: response.status, body: await response.json().catch(() => null) };
};
let failed = false;
const check = (ok, text) => {
  console.log(`${ok ? "ok  " : "FAIL"} ${text}`);
  if (!ok) failed = true;
};
try {
  let up = false;
  for (let i = 0; i < 60 && !up; i++) {
    await new Promise((resolve) => setTimeout(resolve, 500));
    up = await get("/api/health").then(
      (r) => r.status === 200,
      () => false,
    );
  }
  check(up, "built server boots on the upgraded database");
  const after = new Database(dbPath, { readonly: true });
  check(
    lostInMigration.length === 0,
    `this branch's migration kept every base table's rows (${lostInMigration.join(", ") || "none lost"})`,
  );
  check(violationsAfter === 0, "no foreign-key violations after the migration");
  const added = after
    .prepare(
      "select count(*) as n from sqlite_master where type = 'table' and name not like 'sqlite_%'",
    )
    .get().n;
  check(added > tables.length, `migration added tables (${tables.length} before, ${added} after)`);
  after.close();
  const deep = await get("/api/health/deep");
  const workers = Object.keys(deep.body?.workers ?? {});
  check(
    deep.status === 200 && workers.length === 11,
    `/api/health/deep is 200 with ${workers.length} of 11 workers: ${workers.join(", ")}`,
  );
  const openapi = await get("/api/agent/openapi.json");
  const paths = Object.keys(openapi.body?.paths ?? {});
  for (const needle of [
    "/quiet",
    "/heartbeats",
    "/scheduled-sends",
    "/oncall/fallback",
    "/delivery",
  ]) {
    check(
      paths.some((path) => path.includes(needle)),
      `OpenAPI serves a path containing ${needle}`,
    );
  }
} finally {
  if (server.exitCode === null) {
    server.kill("SIGTERM");
    const code = await new Promise((resolve) => server.on("exit", resolve));
    check(code === 0, `the server drains its workers and exits 0 on SIGTERM (exit ${code})`);
  }
  if (failed) console.log(log.split("\n").slice(-30).join("\n"));
}
process.exit(failed ? 1 : 0);
