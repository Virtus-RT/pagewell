#!/usr/bin/env node
import { readdirSync, readFileSync, statSync } from "node:fs";
import { basename, join, relative, sep } from "node:path";

const ROOT = new URL("..", import.meta.url).pathname.replace(/\/$/, "");
const EXCLUDED_DIRS = new Set([".git", "node_modules", "dist", ".expo", "plans"]);
const ALLOWED_FILES = new Set(["LICENSE", "rename-pagewell.mjs", "check-retired-names.mjs"]);
const ALLOWED_PATH_PARTS = new Set(["meta", "drizzle"]);
const RETIRED = [
  /hark/i,
  /sidetone/i,
  /(?<![A-Za-z0-9])ryan(?![A-Za-z0-9])/i,
  /R44VC0RP/,
  /pagewell\.virtusrt\.com/i,
  /virtusrt\.com/i,
  /hark\.fyi/i,
  /Pagewell by Virtus/i,
  /9G68SMNHEU/,
  /6794121509/,
  /0fce08a7-f312-4b58-a907-85a648113946/,
  /HZoVBuA2_400x400/,
  /PjCnKETB/,
];
const BINARY_EXTENSIONS = new Set([
  ".caf",
  ".ico",
  ".jpeg",
  ".jpg",
  ".mp4",
  ".png",
  ".webm",
  ".webp",
  ".woff",
  ".woff2",
]);

function isBinary(path) {
  const extension = path.slice(path.lastIndexOf(".")).toLowerCase();
  if (BINARY_EXTENSIONS.has(extension)) return true;
  const data = readFileSync(path);
  return data.subarray(0, 8000).includes(0);
}

function walk(dir) {
  const files = [];
  for (const name of readdirSync(dir).sort()) {
    if (EXCLUDED_DIRS.has(name)) continue;
    const path = join(dir, name);
    if (statSync(path).isDirectory()) files.push(...walk(path));
    else files.push(path);
  }
  return files;
}

const failures = [];
for (const path of walk(ROOT)) {
  const relativePath = relative(ROOT, path);
  const parts = relativePath.split(sep);
  if (parts.some((part) => ALLOWED_FILES.has(part))) continue;
  if (parts.some((part) => ALLOWED_PATH_PARTS.has(part))) continue;
  for (const pattern of RETIRED) {
    if (pattern.test(relativePath)) {
      failures.push(`${relativePath}: path matches ${pattern}`);
    }
  }
  if (isBinary(path)) continue;
  const text = readFileSync(path, "utf8");
  for (const pattern of RETIRED) {
    if (pattern.test(text)) {
      const lines = text.split("\n");
      for (let index = 0; index < lines.length; index += 1) {
        if (pattern.test(lines[index])) {
          failures.push(`${relativePath}:${index + 1}: ${lines[index].trim()}`);
        }
      }
    }
  }
}

if (failures.length > 0) {
  console.error(failures.join("\n"));
  console.error(`Found ${failures.length} retired-name occurrence(s).`);
  process.exit(1);
}
console.log("No retired names found.");
console.log(`Checked ${walk(ROOT).length} files.`);

const license = readFileSync(join(ROOT, "LICENSE"), "utf8");
if (!license.includes("Copyright (c) 2026 Ryan Vogel")) {
  console.error("LICENSE lost the required MIT copyright notice.");
  process.exit(1);
}
console.log("MIT copyright notice preserved.");

if (!basename(ROOT)) {
  console.error("Unexpected root.");
  process.exit(1);
}
