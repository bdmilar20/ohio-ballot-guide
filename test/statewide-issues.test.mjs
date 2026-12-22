import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import test from "node:test";

import {
  bodyDigest,
  issueBodyText,
  resolveStatewideIssues,
  summarizeIssues,
} from "../scripts/build-statewide-issues.mjs";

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
