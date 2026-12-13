import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const packageRoot = join(dirname(fileURLToPath(import.meta.url)), "..");

test("the CLI reads each environment variable once", async () => {
  const source = await readFile(join(packageRoot, "src", "cli.mjs"), "utf8");
  assert.deepEqual(source.match(/env\.(\w+)\s*(?:\|\||\?\?)\s*env\.\1\b/g), null);
  const lines = source.split("\n").map((line) => line.trim());
  const repeated = lines.filter(
    (line, index) =>
      line.startsWith("if (env.") && lines.slice(index + 1, index + 4).includes(line),
  );
  assert.deepEqual(repeated, []);
  assert.equal(
    source.includes("legacyConfigPath"),
    false,
    "the legacy config path is the current one",
  );
});

test("the README names each environment variable once", async () => {
  const readme = await readFile(join(packageRoot, "README.md"), "utf8");
  assert.deepEqual(readme.match(/`(PAGEWELL_\w+)` (?:\/|\(or legacy) `\1`/g), null);
});
