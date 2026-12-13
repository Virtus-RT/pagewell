import assert from "node:assert/strict";
import { readdir, readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

test("the Pagewell skill reviews the current pagewell release", async () => {
  const packageRoot = join(dirname(fileURLToPath(import.meta.url)), "..");
  const repositoryRoot = join(packageRoot, "..", "..");
  const packageJson = JSON.parse(await readFile(join(packageRoot, "package.json"), "utf8"));
  const skill = await readFile(join(repositoryRoot, "skills", "pagewell", "SKILL.md"), "utf8");
  assert.equal(skill.includes(`\`${packageJson.version}\` is reviewed`), true);
});

test("the Pagewell skill and README name only the binary this package installs", async () => {
  const packageRoot = join(dirname(fileURLToPath(import.meta.url)), "..");
  const repositoryRoot = join(packageRoot, "..", "..");
  const packageJson = JSON.parse(await readFile(join(packageRoot, "package.json"), "utf8"));
  const installed = new Set(Object.keys(packageJson.bin));
  const skillDir = join(repositoryRoot, "skills", "pagewell");
  const files = [
    ...(await readdir(skillDir))
      .filter((name) => name.endsWith(".md"))
      .map((name) => join(skillDir, name)),
    join(repositoryRoot, "README.md"),
  ];
  for (const file of files) {
    const text = await readFile(file, "utf8");
    const named = new Set(text.match(/(?<![\w./-])pagewell[a-z]*(?![\w.-])/g) ?? []);
    for (const name of named) {
      assert.ok(
        installed.has(name),
        `${file} names \`${name}\`, but the package installs ${[...installed]}`,
      );
    }
  }
});

test("the Pagewell skill documents every alarm tool", async () => {
  const repositoryRoot = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
  const skill = await readFile(join(repositoryRoot, "skills", "pagewell", "SKILL.md"), "utf8");
  for (const tool of [
    "alarms_create",
    "alarms_list",
    "alarms_get",
    "alarms_update",
    "alarms_cancel",
  ]) {
    assert.ok(skill.includes(`\`${tool}\``), `SKILL.md does not mention ${tool}`);
  }
});
