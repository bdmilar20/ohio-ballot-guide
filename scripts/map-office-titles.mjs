import { readFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";

import { CONTEST_SURVEY_SCHEMA_VERSION } from "./survey-contests.mjs";

const OFFICE_TITLE_PATTERNS_SCHEMA_VERSION = 1;

export function readPatterns(artifact) {
  if (artifact?.meta?.schema_version !== OFFICE_TITLE_PATTERNS_SCHEMA_VERSION) {
    throw new Error(
      `office title patterns must be schema ${OFFICE_TITLE_PATTERNS_SCHEMA_VERSION}, not ${artifact?.meta?.schema_version}`,
    );
  }
  const patterns = artifact.patterns ?? [];
  const corrections = artifact.corrections ?? [];
  if (typeof artifact.meta.last_verified !== "string") {
    throw new Error("office title patterns need meta.last_verified: they are curated, so someone has to own the date");
  }
  const seen = new Set();
  for (const pattern of patterns) {
    if (!pattern.printed || !pattern.office_id || !pattern.office) {
      throw new Error(`office title pattern ${JSON.stringify(pattern)} needs printed, office_id and office`);
    }
    if (seen.has(pattern.printed)) {
      throw new Error(`office title pattern "${pattern.printed}" is listed twice; one printed phrase, one office`);
    }
    seen.add(pattern.printed);
  }
  const correctionSeen = new Set();
  for (const correction of corrections) {
    if (!correction.printed || !correction.read_as) {
      throw new Error(`office title correction ${JSON.stringify(correction)} needs printed and read_as`);
    }
    if (correction.printed === correction.read_as) {
      throw new Error(`office title correction "${correction.printed}" corrects nothing`);
    }
    if (correctionSeen.has(correction.printed)) {
      throw new Error(`office title correction "${correction.printed}" is listed twice`);
    }
    correctionSeen.add(correction.printed);
  }
  return { meta: artifact.meta, patterns, corrections };
}

export function officePhrase(title, { countyName = null } = {}) {
  const withoutFor = title.replace(/^For\s+(?:the\s+)?/i, "");
  if (withoutFor === title) return null;
  if (countyName && withoutFor.startsWith(`${countyName} County `)) {
    return withoutFor.slice(`${countyName} `.length);
  }
  return withoutFor;
}

const PARENTHESISED_QUALIFIER = /^(?:\([^()]*\)\s*)*$/;
export function officeFromTitle(title, { patterns = [], corrections = [], countyName = null } = {}) {
  const correction = corrections.find((entry) => entry.printed === title);
  const corrected = correction ? correction.read_as : title;
  const phrase = officePhrase(corrected, { countyName });
  if (!phrase) return null;

  let best = null;
  for (const pattern of patterns) {
    const printed = pattern.printed;
    if (phrase !== printed && !phrase.startsWith(`${printed} `)) continue;
    if (!best || printed.length > best.printed.length) best = pattern;
  }
  if (!best) return null;

  const qualifier = phrase.slice(best.printed.length).trim().replace(/\s+/g, " ");
  if (!PARENTHESISED_QUALIFIER.test(qualifier)) return null;
  return {
    office_id: best.office_id,
    office: qualifier ? `${best.office} ${qualifier}` : best.office,
    matched: best.printed,
    corrected: Boolean(correction),
  };
}

export function derivableOfficeLabels(survey, { patterns, corrections, countyId, countyName, electionId }) {
  const labels = new Set();
  for (const title of surveyedTitlesFor(survey, countyId, electionId)) {
    const labelled = officeFromTitle(title, { patterns, corrections, countyName });
    if (labelled) labels.add(`${labelled.office_id}\0${labelled.office}`);
  }
  return labels;
}

export function measureCoverage(survey, { patterns, corrections, countyNameFor }) {
  if (survey?.meta?.schema_version !== CONTEST_SURVEY_SCHEMA_VERSION) {
    throw new Error(
      `the contest survey must be schema ${CONTEST_SURVEY_SCHEMA_VERSION} to measure instance coverage, ` +
        `not ${survey?.meta?.schema_version}; re-run npm run survey:contests`,
    );
  }
  const labelled = [];
  const unlabelled = [];
  const used = new Set();
  for (const [title, record] of Object.entries(survey.local_office_titles)) {
    const results = record.counties.map((countyId) =>
      officeFromTitle(title, { patterns, corrections, countyName: countyNameFor(countyId) }),
    );
    if (results.every((result) => result !== null)) {
      labelled.push({
        title,
        counties: record.counties,
        instances: record.instances,
        office: results[0].office,
        office_id: results[0].office_id,
      });
      for (const result of results) used.add(result.matched);
    } else {
      unlabelled.push({ title, counties: record.counties.filter((countyId, index) => results[index] === null) });
    }
  }

  const instancesFor = (titles) => titles.reduce((total, entry) => total + entry.instances, 0);
  const localOfficeInstances = Object.values(survey.counties).reduce(
    (total, record) => total + (record.classes.local_office ?? 0),
    0,
  );
  return {
    titles_total: Object.keys(survey.local_office_titles).length,
    titles_labelled: labelled.length,
    local_office_instances: localOfficeInstances,
    instances_labelled: instancesFor(labelled),
    patterns_unused: patterns.map((pattern) => pattern.printed).filter((printed) => !used.has(printed)),
    labelled: labelled.sort((left, right) => left.title.localeCompare(right.title)),
    unlabelled: unlabelled.sort((left, right) => left.title.localeCompare(right.title)),
  };
}

export function countyNamesFrom(locations) {
  return Object.fromEntries(
    Object.entries(locations.counties).map(([countyId, county]) => [countyId, county.name.replace(/ County$/, "")]),
  );
}

export function officeLabeller({ patterns, corrections, countyName, allowedTitles }) {
  if (allowedTitles !== null && !(allowedTitles instanceof Set)) {
    throw new Error("officeLabeller needs allowedTitles: a Set of measured titles, or null to accept any title");
  }
  return (title) => {
    if (allowedTitles && !allowedTitles.has(title)) return null;
    const labelled = officeFromTitle(title, { patterns, corrections, countyName });
    return labelled ? { office_id: labelled.office_id, office: labelled.office } : null;
  };
}

export function surveyedTitlesFor(survey, countyId, electionId) {
  if (typeof electionId !== "string" || !electionId) {
    throw new Error("surveyedTitlesFor needs the election id the titles are being authorized for");
  }
  if (survey?.meta?.election?.id !== electionId) return new Set();
  return new Set(
    Object.entries(survey.local_office_titles ?? {})
      .filter(([, record]) => record.counties.includes(countyId))
      .map(([title]) => title),
  );
}

async function main() {
  const root = new URL("..", import.meta.url);
  const readJson = async (name) => JSON.parse(await readFile(new URL(name, root), "utf8"));
  const { patterns, corrections } = readPatterns(await readJson("data/office-title-patterns.json"));
  const survey = await readJson("data/vtrapp-contest-survey.json");
  const countyNames = countyNamesFrom(await readJson("data/locations.json"));

  const coverage = measureCoverage(survey, {
    patterns,
    corrections,
    countyNameFor: (countyId) => countyNames[countyId],
  });
  const share = (part, whole) => (whole === 0 ? "0.0%" : `${((part / whole) * 100).toFixed(1)}%`);
  console.log(
    `${coverage.titles_labelled} of ${coverage.titles_total} distinct local office title(s) labelled, ` +
      `${coverage.instances_labelled} of ${coverage.local_office_instances} instance(s) ` +
      `(${share(coverage.instances_labelled, coverage.local_office_instances)}).`,
  );
  const surveyed = survey.meta.summary;
  const automatable = surveyed.automatable_instances + coverage.instances_labelled;
  console.log(
    `Across the whole surveyed ballot that moves ${surveyed.automatable_share} -> ` +
      `${share(automatable, surveyed.contest_instances)} of ${surveyed.contest_instances} contest instance(s).`,
  );
  for (const entry of coverage.unlabelled) {
    console.log(`UNLABELLED  ${entry.title}  (${entry.counties.join(", ")})`);
  }
  for (const printed of coverage.patterns_unused) {
    console.log(`UNUSED      ${printed}`);
  }
  if (coverage.unlabelled.length > 0 || coverage.patterns_unused.length > 0) process.exitCode = 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await main();
}
