const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;
const COVERAGE_STATUSES = new Set(["partial", "complete"]);
const COVERAGE_METHODS = new Set(["common_to_all_precincts"]);
const ORDER_BASES = new Set(["population-2010", "land-area-2020", "single-county"]);

function ensure(condition, message) {
  if (!condition) throw new Error(message);
}

export function assertDate(value, label) {
  ensure(typeof value === "string" && DATE_PATTERN.test(value), `${label} must use YYYY-MM-DD`);
  const instant = new Date(`${value}T12:00:00Z`);
  ensure(
    !Number.isNaN(instant.getTime()) && instant.toISOString().slice(0, 10) === value,
    `${label} must be a real calendar date`,
  );
}

export function assertHttpsUrl(value, label) {
  ensure(URL.canParse(value) && new URL(value).protocol === "https:", `${label} must use HTTPS`);
}

function assertCountyList(countyIds, counties, label) {
  ensure(Array.isArray(countyIds) && countyIds.length > 0, `${label} needs at least one county`);
  ensure(new Set(countyIds).size === countyIds.length, `${label} repeats a county`);
  for (const countyId of countyIds) {
    ensure(Object.hasOwn(counties, countyId), `${label} references unknown county ${countyId}`);
  }
}

export function assertZip(zip, location, counties) {
  assertCountyList(location.county_ids, counties, `ZIP ${zip}`);
  ensure(ORDER_BASES.has(location.order_basis), `ZIP ${zip} has an invalid order basis`);
  ensure(
    (location.county_ids.length === 1) === (location.order_basis === "single-county"),
    `ZIP ${zip} order basis disagrees with its county count`,
  );
}

export function assertPlace(key, place, counties) {
  ensure(place.display_name, `place ${key} needs a display name`);
  assertCountyList(place.county_ids, counties, `place ${key}`);
}

export function assertMapCounts({ meta, counties, zips, places }) {
  for (const [name, map] of Object.entries({ counties, zips, places })) {
    ensure(
      meta?.counts?.[name] === Object.keys(map).length,
      "locations.meta.counts does not match the generated file",
    );
  }
}

export function assertOffice(officeId, office) {
  ensure(office?.title, `${officeId} needs a title`);
  ensure(office.summary, `${officeId} needs a summary`);
  ensure(office.sources?.length > 0, `${officeId} needs at least one official source`);
  for (const source of office.sources) {
    ensure(source.label, `${officeId} has an unlabeled source`);
    assertHttpsUrl(source.url, `${officeId}.${source.label}`);
  }
  assertDate(office.last_verified, `${officeId}.last_verified`);
}

export function assertRace(race, offices) {
  ensure(race.scope, `${race.id} needs a scope`);
  ensure(race.office, `${race.id} needs an office`);
  ensure(Object.hasOwn(offices, race.office_id), `${race.id} references unknown office ${race.office_id}`);
  assertOffice(race.office_id, offices[race.office_id]);
  ensure(race.candidates?.length > 0, `${race.id} needs candidates`);
  for (const candidate of race.candidates) {
    ensure(candidate.name && candidate.party, `${race.id} has an incomplete candidate`);
  }
  assertHttpsUrl(race.source_url, `${race.id}.source_url`);
  for (const source of race.supplemental_sources ?? []) {
    ensure(source.label, `${race.id} has an unlabeled supplemental source`);
    assertHttpsUrl(source.url, `${race.id}.${source.label}`);
  }
  assertDate(race.last_verified, `${race.id}.last_verified`);
  if (race.write_in_available !== undefined) {
    ensure(typeof race.write_in_available === "boolean", `${race.id}.write_in_available must be boolean`);
  }
}

export function assertIssue(issue) {
  ensure(issue.label && issue.title, `${issue.id} needs display copy`);
  ensure(issue.summary || issue.ballot_text, `${issue.id} needs a summary or exact ballot text`);
  if (issue.ballot_text !== undefined) {
    ensure(typeof issue.ballot_text === "string", `${issue.id}.ballot_text must be a string`);
    ensure(issue.ballot_text.trim(), `${issue.id}.ballot_text cannot be empty`);
  }
  if (issue.choices !== undefined) {
    ensure(Array.isArray(issue.choices) && issue.choices.length > 0, `${issue.id}.choices must be a nonempty array`);
    ensure(issue.choices.every((choice) => typeof choice === "string" && choice.trim()), `${issue.id} has an empty choice`);
  }
  assertHttpsUrl(issue.source_url, `${issue.id}.source_url`);
  assertDate(issue.last_verified, `${issue.id}.last_verified`);
}

export function assertElection(election) {
  ensure(election.name, `${election.id} needs a name`);
  assertDate(election.date, `${election.id}.date`);
  assertHttpsUrl(election.official_info_url, `${election.id}.official_info_url`);
  assertDate(election.registration_deadline, `${election.id}.registration_deadline`);
  assertDate(election.early_voting_end, `${election.id}.early_voting_end`);
  ensure(election.polls?.open && election.polls.close, `${election.id} needs poll hours`);
  ensure(Array.isArray(election.statewide_races), `${election.id}.statewide_races must be an array`);
  ensure(Array.isArray(election.issues), `${election.id}.issues must be an array`);
}

export function assertCounty(countyId, county, counties) {
  ensure(Object.hasOwn(counties, countyId), `election references unknown county ${countyId}`);
  ensure(Array.isArray(county.races), `${countyId}.races must be an array`);
  ensure(Array.isArray(county.issues), `${countyId}.issues must be an array`);
  if (county.races.length === 0 && county.issues.length === 0) return;

  const { coverage } = county;
  ensure(coverage, `${countyId} needs coverage metadata`);
  ensure(COVERAGE_STATUSES.has(coverage.status), `${countyId}.coverage has an invalid status`);
  ensure(coverage.scope, `${countyId}.coverage needs a scope`);
  ensure(coverage.summary, `${countyId}.coverage needs a summary`);
  assertHttpsUrl(coverage.source_url, `${countyId}.coverage.source_url`);
  assertDate(coverage.last_verified, `${countyId}.coverage.last_verified`);
  if (coverage.method === undefined) return;

  ensure(COVERAGE_METHODS.has(coverage.method), `${countyId}.coverage has an invalid projection method`);
  ensure(coverage.status === "complete", `${countyId}.coverage common projection must have complete status`);
  ensure(
    Number.isInteger(coverage.precincts_verified) && coverage.precincts_verified > 0,
    `${countyId}.coverage.precincts_verified must be a positive integer`,
  );
  for (const field of ["precinct_specific_races", "precinct_specific_issues"]) {
    ensure(
      Number.isInteger(coverage[field]) && coverage[field] >= 0,
      `${countyId}.coverage.${field} must be a nonnegative integer`,
    );
  }
}

export function assertGuideData({ data, locations, offices, countyBoards }) {
  assertDate(data.meta?.last_reviewed, "meta.last_reviewed");
  for (const election of data.elections) assertDate(election.date, `${election.id}.date`);

  const { counties, zips, places } = locations;
  for (const [name, map] of Object.entries({ counties, zips, places, offices })) {
    ensure(Object.keys(map ?? {}).length > 0, `${name} is missing or empty`);
  }
  assertMapCounts(locations);
  for (const [countyId, county] of Object.entries(counties)) {
    ensure(county.name, `${countyId} needs a name`);
    assertHttpsUrl(countyBoards?.[countyId], `${countyId} board URL`);
  }
  for (const [zip, location] of Object.entries(zips)) assertZip(zip, location, counties);
  for (const [key, place] of Object.entries(places)) assertPlace(key, place, counties);
}

export function assertElectionContent(election, { counties }, offices) {
  assertElection(election);
  for (const race of election.statewide_races) assertRace(race, offices);
  for (const issue of election.issues) assertIssue(issue);
  for (const [countyId, county] of Object.entries(election.counties)) {
    assertCounty(countyId, county, counties);
    for (const race of county.races) assertRace(race, offices);
    for (const issue of county.issues) assertIssue(issue);
  }
}
