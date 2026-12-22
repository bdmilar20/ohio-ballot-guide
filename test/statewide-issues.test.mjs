import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cp, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

import {
  bodyDigest,
  issueBodyText,
  resolveStatewideIssues,
  summarizeIssues,
} from "../scripts/build-statewide-issues.mjs";

const projectRoot = fileURLToPath(new URL("..", import.meta.url));

const issue = (title, { subtitles = [], body = [] } = {}) => ({
  order: 1,
  kind: "issue",
  title,
  subtitles,
  instructions: [],
  vote_for: null,
  issue_text_lines: body,
  choices: [
    { name: "YES", party: null, write_in: false, raw_lines: ["YES"] },
    { name: "NO", party: null, write_in: false, raw_lines: ["NO"] },
  ],
  allows_write_in: false,
  source_url: "https://example.gov/ballot",
  raw: { heading_lines: [title, ...subtitles], choice_lines: [["YES"], ["NO"]] },
  uncertain: [],
});

const election = { id: "2026-11-03-general", statewide_races: [], issues: [{ id: "state-issue-3", label: "State Issue 3" }] };
const CERTIFIED = ["This proposed amendment would:", "Require photo identification."];

test("keys a statewide issue on its body, not on the heading the county chose", () => {
  const asSubtitle = issue("Issue 3", { subtitles: ["Proposed Constitutional Amendment"], body: CERTIFIED });
  const inTitle = issue("3 Proposed Constitutional Amendment", { body: CERTIFIED });
  assert.equal(issueBodyText(asSubtitle), issueBodyText(inTitle));
  assert.notDeepEqual(asSubtitle.raw.heading_lines, inTitle.raw.heading_lines);
});

test("learns the text from counties whose title it reads, then counts every county carrying it", () => {
  const resolved = resolveStatewideIssues({
    election,
    countyIssues: {
      adams: [issue("Issue 3", { subtitles: ["Proposed Constitutional Amendment"], body: CERTIFIED })],
      highland: [issue("State Issue 3", { body: CERTIFIED })],
      lorain: [
        issue("3 Proposed Constitutional Amendment", { body: CERTIFIED }),
        issue("1 PROPOSED TAX LEVY (ADDITIONAL)", { body: ["A levy for the county."] }),
      ],
    },
  });

  const record = resolved["state-issue-3"];
  assert.equal(record.identified_by_title_in, 2, "lorain's title names no published issue");
  assert.equal(record.body_present_in, 3, "lorain carries the certified text even so");
  assert.deepEqual(record.counties, ["adams", "highland", "lorain"]);
  assert.equal(record.body_text, CERTIFIED.join("\n"));
  assert.equal(record.body_sha256, bodyDigest(CERTIFIED.join("\n")));
});

test("refuses to emit an issue whose counties disagree about its text", () => {
  assert.throws(
    () => resolveStatewideIssues({
      election,
      countyIssues: {
        adams: [issue("Issue 3", { body: CERTIFIED })],
        allen: [issue("Issue 3", { body: ["This proposed amendment would:", "Require something else."] })],
      },
    }),
    /counties disagree about the ballot text of state-issue-3/,
  );
});

test("refuses a different body from a county whose title does not name the issue", () => {
  assert.throws(
    () => resolveStatewideIssues({
      election,
      countyIssues: {
        adams: [issue("Issue 3", { body: CERTIFIED })],
        lorain: [
          issue("3 Proposed Constitutional Amendment", {
            body: ["This proposed amendment would:", "Require something else."],
          }),
        ],
      },
    }),
    /do not unanimously print the ballot text of state-issue-3.*lorain/,
  );
});

test("refuses certification when a read county carries no copy of the issue", () => {
  assert.throws(
    () => resolveStatewideIssues({
      election,
      countyIssues: {
        adams: [issue("Issue 3", { body: CERTIFIED })],
        lorain: [issue("Proposed Tax Levy", { body: ["A local levy."] })],
      },
    }),
    /do not unanimously print the ballot text of state-issue-3.*lorain/,
  );
});

test("refuses to count one county twice when it prints the certified body twice", () => {
  assert.throws(
    () => resolveStatewideIssues({
      election,
      countyIssues: {
        adams: [
          issue("Issue 3", { body: CERTIFIED }),
          issue("3 Proposed Constitutional Amendment", { body: CERTIFIED }),
        ],
      },
    }),
    /appears more than once with the certified body in adams/,
  );
});

test("refuses to guess the text when no county's title names the issue", () => {
  assert.throws(
    () => resolveStatewideIssues({
      election,
      countyIssues: { lorain: [issue("3 Proposed Constitutional Amendment", { body: CERTIFIED })] },
    }),
    /no county's contest title named published issue state-issue-3/,
  );
});

test("refuses an issue that resolved to empty ballot text", () => {
  assert.throws(
    () => resolveStatewideIssues({
      election,
      countyIssues: { adams: [issue("Issue 3", { subtitles: ["Proposed Constitutional Amendment"], body: [] })] },
    }),
    /resolved to empty ballot text/,
  );
});

test("summarizes the weakest issue, not the average", () => {
  const resolved = {
    a: { identified_by_title_in: 70, body_present_in: 70 },
    b: { identified_by_title_in: 12, body_present_in: 40 },
  };
  assert.deepEqual(summarizeIssues(resolved, { countiesRead: 70, failures: 2 }), {
    counties_read: 70,
    counties_failed: 2,
    issues_published: 2,
    identified_by_title_in: 12,
    body_present_in: 40,
  });
});

test("the generator refuses a partial county limit before touching the network", () => {
  const result = spawnSync(process.execPath, [
    new URL("../scripts/build-statewide-issues.mjs", import.meta.url).pathname,
    "--election", "20261103G",
    "--limit", "3",
  ], { encoding: "utf8" });

  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /--limit cannot produce certified statewide issue text/);
  assert.equal(result.stdout, "");
});

const OPENING_STAMP = "10/19/26 09:49:23 AM";
const SELECTED_STAMP = "09/30/26 08:14:14 AM";

const listingPage = (stamp) => `<html>Election data last updated: ${stamp}<br/>
  <select name="cmbelectionlist"><option value="20261103S">11/3/2026 Special Election</option>
  <option value="20261103G">11/3/2026 General Election</option></select>
  <input type="hidden" name="__VIEWSTATE" value="listing" /></html>`;

const precinctPage = `<html>Election data last updated: ${SELECTED_STAMP}<br/><table id="tblvtrlist">
  <tr><th id="Precinct_Split">s</th><th id="Precinct_Name">n</th><th id="Style">y</th><th id="Link">l</th></tr>
  <tr><td headers="Precinct_Split">01____1</td><td headers="Precinct_Name">P</td>
  <td headers="Style">X - NONPARTISAN</td><td headers="Link">
  <a href='getballot.aspx?elect=20261103G&prsid=01____1&bpty=X'>View Ballot</a>
  <a href='xmlview.aspx?bpty=x&elec=20261103g&prsid=01____1&lang=en'>View Accessible Ballot</a>
  </td></tr></table></html>`;

const ballotPage = `<html><p>You are viewing contest 1 of 1</p><div id="span_data">
  <h2 class="balofficename">Issue 3<br/>Proposed Constitutional Amendment</h2>
  <div class="issuetext">${CERTIFIED.join("<br/>")}</div>
  <ul class="candidates"><li>YES</li><li>NO</li></ul></div></html>`;

const vendorPreload = `
  const pages = ${JSON.stringify({ opening: listingPage(OPENING_STAMP), selected: listingPage(SELECTED_STAMP), precincts: precinctPage, ballot: ballotPage })};
  globalThis.fetch = async (url, init = {}) => {
    const { pathname } = new URL(url);
    const body = new URLSearchParams(init.body ?? "");
    let page = null;
    if (pathname.endsWith("/miami/xmlview.aspx")) page = pages.ballot;
    if (pathname.endsWith("/miami/ballotlist.aspx")) {
      page = body.has("btnsubmit") ? pages.precincts : body.has("cmbelectionlist") ? pages.selected : pages.opening;
    }
    if (page === null) throw new Error("the fake vendor has no page for " + url);
    return { status: 200, headers: {}, text: async () => page };
  };
`;

test("the generator reads a county whose opening page shows another election's stamp", async (t) => {
  const root = await realpath(await mkdtemp(join(tmpdir(), "obg-statewide-")));
  t.after(() => rm(root, { recursive: true, force: true }));
  for (const folder of ["data", "scripts", "src"]) {
    await cp(join(projectRoot, folder), join(root, folder), { recursive: true });
  }
  await writeFile(
    join(root, "data", "vtrapp-coverage.json"),
    JSON.stringify({ meta: { summary: { enumerable: 1 } }, counties: { miami: { enumerable: true } } }),
  );
  const preload = join(root, "fake-vendor.mjs");
  await writeFile(preload, vendorPreload);

  const run = spawnSync(
    process.execPath,
    ["--import", pathToFileURL(preload).href, join(root, "scripts", "build-statewide-issues.mjs"), "--election", "20261103G"],
    { encoding: "utf8" },
  );
  assert.equal(run.status, 0, run.stderr);

  const artifact = JSON.parse(await readFile(join(root, "data", "statewide-issue-text.json"), "utf8"));
  assert.deepEqual(artifact.meta.failures, {});
  assert.deepEqual(artifact.issues["state-issue-3"].counties, ["miami"]);
  assert.equal(artifact.issues["state-issue-3"].body_text, CERTIFIED.join("\n"));
});
