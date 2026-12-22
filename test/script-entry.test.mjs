import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cp, mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const projectRoot = fileURLToPath(new URL("..", import.meta.url));

test("every generator runs from a checkout whose path contains a space", async (t) => {
  const root = await realpath(await mkdtemp(join(tmpdir(), "obg entry ")));
  t.after(() => rm(root, { recursive: true, force: true }));
  for (const folder of ["data", "scripts", "src"]) {
    await cp(join(projectRoot, folder), join(root, folder), { recursive: true });
  }

  for (const [script, expected] of [
    ["map-office-titles.mjs", /distinct local office title\(s\) labelled/],
    ["build-locations.mjs", /Missing --zcta, --pop, --geonames/],
    ["build-statewide-issues.mjs", /--election <vendor key> is required/],
    ["survey-contests.mjs", /--election <vendor key> is required/],
  ]) {
    const run = spawnSync(process.execPath, [join(root, "scripts", script)], { encoding: "utf8" });
    assert.match(`${run.stdout}${run.stderr}`, expected, `${script} must not exit silently`);
  }
});
