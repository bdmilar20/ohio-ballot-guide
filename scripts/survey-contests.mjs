import { appendFile, readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

import {
  createVendorClient,
  electionIdFromKey,
  parseArgs,
  readFirstBallot,
  VendorTransportError,
} from "./ingest/vtrapp.mjs";
import {
  certifiedIssueText,
  possiblePublishedIssueMatch,
  possiblePublishedRaceMatches,
  publishedRaceMatch,
  statewideIssueTwinByText,
  statewideTwinByCandidates,
} from "./project-vtrapp.mjs";

export const CONTEST_SURVEY_SCHEMA_VERSION = 2;

export const CONTEST_CLASSES = {
  statewide_race_resolved: { needs_hand_entry: false },
  statewide_issue_resolved_by_text: { needs_hand_entry: false },
  local_issue: { needs_hand_entry: false },
  local_office: { needs_hand_entry: true },
  statewide_race_needs_mapping: { needs_hand_entry: true },
  statewide_race_needs_decision: { needs_hand_entry: true },
  statewide_issue_needs_mapping: { needs_hand_entry: true },
};

export function classifyContest(contest, { election, issueText = {} }) {
  if (contest.kind === "office") {
    const resolved = publishedRaceMatch(contest, election);
    if (resolved) return { class: "statewide_race_resolved", id: resolved };
    const possible = possiblePublishedRaceMatches(contest, election).map(({ id }) => id);
    if (possible.length > 0) return { class: "statewide_race_needs_mapping", id: possible.join(" or ") };
    const twin = statewideTwinByCandidates(contest, election);
    if (twin) return { class: "statewide_race_needs_decision", id: twin };
    return { class: "local_office", title: contest.title };
  }

  const byText = statewideIssueTwinByText(contest, issueText);
  if (byText) return { class: "statewide_issue_resolved_by_text", id: byText };
  const byTitle = possiblePublishedIssueMatch(contest, election);
  if (byTitle) return { class: "statewide_issue_needs_mapping", id: byTitle };
  return { class: "local_issue", title: contest.title };
}

export function surveyCounty(contests, { election, issueText }) {
  const classes = {};
  const localOfficeTitles = {};
  for (const contest of contests) {
    const verdict = classifyContest(contest, { election, issueText });
    classes[verdict.class] = (classes[verdict.class] ?? 0) + 1;
    if (verdict.class === "local_office") {
      localOfficeTitles[contest.title] = (localOfficeTitles[contest.title] ?? 0) + 1;
    }
  }
  return {
    classes,
    local_office_titles: Object.fromEntries(
      Object.entries(localOfficeTitles).sort(([left], [right]) => left.localeCompare(right)),
    ),
  };
}

export function summarizeSurvey(counties, { failures = {}, enumerableCounties = null } = {}) {
  const classes = {};
  for (const record of Object.values(counties)) {
    for (const [name, count] of Object.entries(record.classes)) {
      classes[name] = (classes[name] ?? 0) + count;
    }
  }
  for (const name of Object.keys(CONTEST_CLASSES)) classes[name] ??= 0;

  const instances = Object.values(classes).reduce((total, count) => total + count, 0);
  const handEntries = Object.entries(classes)
    .filter(([name]) => CONTEST_CLASSES[name].needs_hand_entry)
    .reduce((total, [, count]) => total + count, 0);

  return {
    counties_read: Object.keys(counties).length,
    counties_failed: Object.keys(failures).length,
    counties_enumerable: enumerableCounties,
    contest_instances: instances,
    hand_entries: handEntries,
    automatable_instances: instances - handEntries,
    automatable_share: instances === 0 ? "0.0%" : `${(((instances - handEntries) / instances) * 100).toFixed(1)}%`,
    classes,
  };
}

export function localOfficeTitleIndex(counties) {
  const index = {};
  for (const [countyId, record] of Object.entries(counties)) {
    for (const [title, count] of Object.entries(record.local_office_titles)) {
      index[title] ??= { counties: [], instances: 0 };
      index[title].counties.push(countyId);
      index[title].instances += count;
    }
  }
  return Object.fromEntries(
    Object.entries(index)
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([title, record]) => [
        title,
        { county_count: record.counties.length, instances: record.instances, counties: record.counties.sort() },
      ]),
  );
}

export async function readPartial(path, electionKey) {
  let text;
  try {
    text = await readFile(path, "utf8");
  } catch (error) {
    if (error.code === "ENOENT") return {};
    throw error;
  }
  const resumed = {};
  for (const line of text.split("\n")) {
    if (!line.trim()) continue;
    let entry;
    try {
      entry = JSON.parse(line);
    } catch {
      throw new Error(`${path}: a partial survey line is not valid JSON; delete the file to start the walk over`);
    }
    if (entry.election !== electionKey) {
      throw new Error(`${path}: holds election ${entry.election}, not ${electionKey}`);
    }
    resumed[entry.county] = entry.record;
  }
  return resumed;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const electionKey = args.election;
  if (!electionKey) throw new Error("--election <vendor key> is required, for example --election 20261103G");
  const limit = args.limit ? Number(args.limit) : null;
  const partialPath = args.partial ? resolve(args.partial) : null;
  if (limit !== null && !args.out) {
    throw new Error("--limit only writes somewhere else: pass --out <path> as well");
  }

  const root = new URL("..", import.meta.url);
  const readJson = async (name) => JSON.parse(await readFile(new URL(name, root), "utf8"));
  const coverage = await readJson("data/vtrapp-coverage.json");
  const elections = await readJson("data/elections.json");
  const issueArtifact = await readJson("data/statewide-issue-text.json");

  const electionId = electionIdFromKey(electionKey);
  const election = elections.elections.find((candidate) => candidate.id === electionId);
  if (!election) throw new Error(`data/elections.json has no election ${electionId}`);
  const issueText = certifiedIssueText(issueArtifact);
  if (issueArtifact.meta.election.id !== electionId) {
    throw new Error(
      `the certified issue text is for ${issueArtifact.meta.election.id}, not ${electionId}; ` +
        "surveying with another election's text would misclassify every statewide issue",
    );
  }

  const enumerable = Object.entries(coverage.counties)
    .filter(([, record]) => record.enumerable === true)
    .map(([countyId]) => countyId);
  const counties = limit === null ? enumerable : enumerable.slice(0, limit);

  const client = createVendorClient();
  const surveyed = {};
  const failures = {};
  const resumed = partialPath ? await readPartial(partialPath, electionKey) : {};
  for (const [index, countyId] of counties.entries()) {
    if (resumed[countyId]) {
      surveyed[countyId] = resumed[countyId];
      process.stderr.write(`[${index + 1}/${counties.length}] ${countyId} (resumed)\n`);
      continue;
    }
    process.stderr.write(`[${index + 1}/${counties.length}] ${countyId}\n`);
    let record = null;
    try {
      const read = await readFirstBallot({ client, countyId, electionKey });
      record = {
        precinct: read.precinct.id,
        precincts_listed: read.precincts_listed,
        contests_read: read.contests.length,
        source_updated_at: read.source_updated_at,
        ...surveyCounty(read.contests, { election, issueText }),
      };
      surveyed[countyId] = record;
    } catch (error) {
      failures[countyId] = error instanceof VendorTransportError ? `transport: ${error.message}` : error.message;
    }
    if (partialPath && record) {
      await appendFile(partialPath, `${JSON.stringify({ election: electionKey, county: countyId, record })}\n`);
    }
    await client.pause();
  }

  const summary = summarizeSurvey(surveyed, { failures, enumerableCounties: enumerable.length });
  const artifact = {
    meta: {
      schema_version: CONTEST_SURVEY_SCHEMA_VERSION,
      generated_by: "scripts/survey-contests.mjs",
      generated_on: new Date().toISOString().slice(0, 10),
      note: "Generated file. Do not hand-edit; re-run npm run survey:contests.",
      vendor_base: client.base,
      election: { id: election.id, vendor_key: electionKey },
      method:
        "One ballot per county, every contest classified by the projector's exported rules with no hand-written " +
        "mappings. Undercounts within a county: precincts differ by district and by local issue, so these are not " +
        "county coverage figures.",
      certified_issue_text: Object.fromEntries(
        Object.entries(issueArtifact.issues).map(([id, record]) => [id, record.body_sha256]),
      ),
      summary,
      failures,
    },
    local_office_titles: localOfficeTitleIndex(surveyed),
    counties: surveyed,
  };

  const out = args.out ? resolve(args.out) : new URL("data/vtrapp-contest-survey.json", root);
  await writeFile(out, `${JSON.stringify(artifact, null, 2)}\n`);
  console.log(
    `${summary.contest_instances} contest instance(s) over ${summary.counties_read} county(ies): ` +
      `${summary.automatable_instances} need no hand entry (${summary.automatable_share}), ` +
      `${summary.hand_entries} do, ${Object.keys(artifact.local_office_titles).length} distinct local office title(s).`,
  );
  if (Object.keys(failures).length > 0) {
    console.log(`${Object.keys(failures).length} county(ies) failed: ${Object.keys(failures).join(", ")}`);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await main();
}
