import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cp, mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const projectRoot = fileURLToPath(new URL("..", import.meta.url));

test("scripts still run from a checkout whose path has characters a URL would escape", async (t) => {
  const root = await realpath(await mkdtemp(join(tmpdir(), "obg entry #1 ?a=b 50% %20 ")));
  t.after(() => rm(root, { recursive: true, force: true }));
  for (const folder of ["data", "scripts", "src"]) {
    await cp(join(projectRoot, folder), join(root, folder), { recursive: true });
  }

  for (const [script, expected, ...args] of [
    ["map-office-titles.mjs", /distinct local office title\(s\) labelled/],
    ["build-locations.mjs", /Missing --zcta, --pop, --geonames/],
    ["build-statewide-issues.mjs", /--election <vendor key> is required/],
    ["survey-contests.mjs", /--election <vendor key> is required/],
    ["build-election-schedule.mjs", /--year is required/],
    ["gate-vtrapp.mjs", /observation\(s\) in the log/],
    ["ingest/vtrapp.mjs", /--county is required/],
    ["survey-vtrapp.mjs", /--election is required/],
    ["build-refresh-config.mjs", /pass --election <vendor key>/],
    ["check-refresh-config.mjs", /ENOENT/, "no-such-config-directory"],
    ["project-vtrapp.mjs", /--snapshot is required/],
    ["refresh-vtrapp.mjs", /--manifest is required/],
    ["verify-tip.mjs", /--tip is required/],
    ["check-links.mjs", /--delay must be a nonnegative number/, "--only=no-cited-url-matches-this", "--delay=fast"],
  ]) {
    const run = spawnSync(process.execPath, [join(root, "scripts", script), ...args], { encoding: "utf8" });
    assert.match(`${run.stdout}${run.stderr}`, expected, `${script} must not exit silently`);
  }
});
