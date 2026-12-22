import {
  ballotCoverage,
  countiesWithContests,
  contestSequenceLabels,
  countyCoverageNotice,
  daysUntilElection,
  guideSearch,
  hasPublishedBallotDetails,
  issuesForCounty,
  issueSequenceLabels,
  issueSourceLabel,
  parseGuideSearch,
  partitionCandidates,
  racesForCounty,
  resolveLocation,
  scheduleOnlyNote,
  sourceLabel,
  upcomingElections,
} from "./src/lookup.mjs?v=20261021";
import { scheduleTimeout } from "./src/timer.mjs";

const OFFICIAL_VOTING_SCHEDULE_URL =
  "https://www.ohiosos.gov/elections/voting-schedule-text-only";

const form = document.querySelector("#location-form");
const input = document.querySelector("#location");
const submitButton = form.querySelector("button[type='submit']");
const quickPicks = [...document.querySelectorAll("[data-location]")];
const dataStatus = document.querySelector("#data-status");
const results = document.querySelector("#results");
const resultKicker = document.querySelector("#result-kicker");
const resultTitle = document.querySelector("#result-title");
const resultSummary = document.querySelector("#result-summary");
const coverageNotice = document.querySelector("#coverage-notice");
const ballotCoverageSection = document.querySelector("#ballot-coverage");
const ballotCoverageCounts = document.querySelector("#ballot-coverage-counts");
const ballotCoverageGaps = document.querySelector("#ballot-coverage-gaps");
const statewideSection = document.querySelector("#statewide-section");
const statewideContainer = document.querySelector("#statewide-races");
const localContainer = document.querySelector("#local-races");
const localSection = document.querySelector("#local-section");
const localTitle = document.querySelector("#local-title");
const localCoverageSummary = document.querySelector("#local-coverage-summary");
const localSource = document.querySelector("#local-source");
const localIssueSection = document.querySelector("#local-issue-section");
const localIssuesContainer = document.querySelector("#local-issues");
const countyChoice = document.querySelector("#county-choice");
const countyChoicePrompt = document.querySelector("#county-choice-prompt");
const countyOptions = document.querySelector("#county-options");
const countyResource = document.querySelector("#county-resource");
const countyResourceLabel = document.querySelector("#county-resource-label");
const countyBoardLink = document.querySelector("#county-board-link");
const issueSection = document.querySelector("#issue-section");
const issueKicker = document.querySelector("#issue-kicker");
const issuesContainer = document.querySelector("#issues");
const raceTemplate = document.querySelector("#race-template");
const newSearch = document.querySelector("#new-search");
const copyLink = document.querySelector("#copy-link");
const reviewDate = document.querySelector("#review-date");
const coverageSummary = document.querySelector("#coverage-summary");
const heroElectionDate = document.querySelector("#hero-election-date");
const dateCard = document.querySelector("#date-card");
const dateCardLabel = document.querySelector("#date-card-label");
const dateMonth = document.querySelector("#date-month");
const dateDay = document.querySelector("#date-day");
const dateWeekdayYear = document.querySelector("#date-weekday-year");
const datePolls = document.querySelector("#date-polls");
const voteDateLink = document.querySelector("#vote-date-link");
const pollHours = document.querySelector("#poll-hours");
const earlyDateLink = document.querySelector("#early-date-link");
const registrationDeadline = document.querySelector("#registration-deadline");
const laterElections = document.querySelector("#later-elections");
const laterElectionList = document.querySelector("#later-election-list");

let data;
let locations;
let offices;
let countyBoards;
let activeElection;
let scheduledElections = [];
let activeQuery = "";

function replaceGuideUrl(query, countyId = null) {
  const search = guideSearch({ query, countyId });
  window.history.replaceState(null, "", `${window.location.pathname}${search}`);
}

function displayDate(value, options = {}) {
  return new Intl.DateTimeFormat("en-US", {
    month: "long",
    day: "numeric",
    year: "numeric",
    timeZone: "UTC",
    ...options,
  }).format(new Date(`${value}T12:00:00Z`));
}

function setControlsDisabled(disabled) {
  submitButton.disabled = disabled;
  for (const quickPick of quickPicks) quickPick.disabled = disabled;
}

function setNotice(lead, copy) {
  const strong = document.createElement("strong");
  strong.textContent = lead;
  coverageNotice.replaceChildren(strong, document.createTextNode(` ${copy}`));
}

function setHttpsHref(link, value) {
  const url = new URL(value);
  if (url.protocol !== "https:") throw new Error(`Unsafe source URL: ${value}`);
  link.href = url.href;
}

function setExternalLinkText(link, label) {
  const arrow = document.createElement("span");
  arrow.setAttribute("aria-hidden", "true");
  arrow.textContent = "↗";
  link.replaceChildren(document.createTextNode(`${label} `), arrow);
}

function candidateItem(candidate, { showParty }) {
  const item = document.createElement("li");
  const name = document.createElement("span");
  name.className = "candidate-name";
  name.textContent = candidate.name;
  item.append(name);

  if (showParty) {
    const party = document.createElement("span");
    party.className = "party";
    party.textContent = candidate.party;
    item.append(party);
  }

  return item;
}

function renderCollapsedOfficeNote(node, race, sequenceLabel) {
  const note = node.querySelector(".office-note");
  const office = offices[race.office_id];

  if (!office) return;

  note.querySelector(".office-summary").textContent = office.summary;
  note.querySelector(".office-sources").replaceChildren(
    ...office.sources.map((source) => {
      const link = document.createElement("a");
      setHttpsHref(link, source.url);
      link.target = "_blank";
      link.rel = "noreferrer";
      setExternalLinkText(link, source.label);
      link.setAttribute("aria-label", sourceLabel(race, source.label, sequenceLabel));
      return link;
    }),
  );
  note.querySelector(".office-verified").textContent =
    `Office description verified ${displayDate(office.last_verified)}`;
  note.hidden = false;
}

function renderRace(race, sequenceLabel = null) {
  const node = raceTemplate.content.firstElementChild.cloneNode(true);
  node.querySelector(".race-scope").textContent = race.scope;
  node.querySelector("h3").textContent = race.office;
  if (sequenceLabel) {
    const sequence = node.querySelector(".race-sequence");
    sequence.textContent = sequenceLabel;
    sequence.hidden = false;
  }

  const sourceGroup = node.querySelector(".race-sources");
  const source = node.querySelector(".race-source");
  setHttpsHref(source, race.source_url);
  source.setAttribute("aria-label", sourceLabel(race, "Official ballot", sequenceLabel));
  for (const supplemental of race.supplemental_sources ?? []) {
    const link = document.createElement("a");
    link.className = "race-source";
    setHttpsHref(link, supplemental.url);
    link.target = "_blank";
    link.rel = "noreferrer";
    setExternalLinkText(link, supplemental.label);
    link.setAttribute("aria-label", sourceLabel(race, supplemental.label, sequenceLabel));
    sourceGroup.append(link);
  }

  const list = node.querySelector(".candidate-list");
  const { onBallot, writeIn } = partitionCandidates(race.candidates);
  for (const candidate of onBallot) {
    list.append(candidateItem(candidate, { showParty: true }));
  }

  if (writeIn.length > 0) {
    const lead = document.createElement("p");
    lead.className = "write-in-lead";
    lead.textContent =
      "Certified write-in candidates. These names are not printed on the ballot — you have to write one in.";

    const writeInList = document.createElement("ul");
    writeInList.className = "candidate-list candidate-list-write-in";
    writeInList.setAttribute("aria-label", `Certified write-in candidates for ${race.office}`);
    for (const candidate of writeIn) {
      writeInList.append(candidateItem(candidate, { showParty: false }));
    }

    list.after(lead, writeInList);
  } else if (race.write_in_available) {
    const lead = document.createElement("p");
    lead.className = "write-in-lead";
    lead.textContent = "The official ballot includes a write-in line. Check the county board for the qualified write-in list.";
    list.after(lead);
  }

  if (onBallot.length === 0) list.remove();

  renderCollapsedOfficeNote(node, race, sequenceLabel);

  node.querySelector(".verified").textContent = `Verified ${displayDate(race.last_verified)}`;
  return node;
}

function renderRaces(container, races) {
  const sequenceLabels = contestSequenceLabels(races);
  container.replaceChildren(
    ...races.map((race, index) => renderRace(race, sequenceLabels[index])),
  );
}

function renderIssues(container, issues) {
  const sequenceLabels = issueSequenceLabels(issues);
  const cards = issues.map((issue, index) => {
    const sequenceLabel = sequenceLabels[index];
    const article = document.createElement("article");
    article.className = "issue-card";

    const heading = document.createElement("div");
    const label = document.createElement("span");
    const title = document.createElement("h3");
    label.className = "issue-label";
    label.textContent = issue.label;
    title.textContent = issue.title;
    heading.append(label);
    if (sequenceLabel) {
      const sequence = document.createElement("p");
      sequence.className = "issue-sequence";
      sequence.textContent = sequenceLabel;
      heading.append(sequence);
    }
    heading.append(title);

    const copy = document.createElement("div");
    const source = document.createElement("a");
    const verified = document.createElement("p");
    if (issue.summary) {
      const description = document.createElement("p");
      description.textContent = issue.summary;
      copy.append(description);
    }
    if (issue.ballot_text) {
      const details = document.createElement("details");
      const summary = document.createElement("summary");
      const ballotText = document.createElement("p");
      details.className = "issue-ballot-text";
      summary.textContent = "Read the exact ballot text";
      ballotText.textContent = issue.ballot_text;
      details.append(summary, ballotText);
      copy.append(details);
    }
    if (issue.choices?.length) {
      const choices = document.createElement("ul");
      choices.className = "issue-choices";
      choices.setAttribute(
        "aria-label",
        ["Choices for", issue.label, sequenceLabel, issue.title].filter(Boolean).join(" — "),
      );
      choices.replaceChildren(...issue.choices.map((choice) => {
        const item = document.createElement("li");
        item.textContent = choice;
        return item;
      }));
      copy.append(choices);
    }
    setHttpsHref(source, issue.source_url);
    source.target = "_blank";
    source.rel = "noreferrer";
    source.textContent = "Read the official ballot language ↗";
    source.setAttribute("aria-label", issueSourceLabel(issue, "Official ballot language", sequenceLabel));
    verified.className = "verified";
    verified.textContent = `Verified ${displayDate(issue.last_verified)}`;
    copy.append(source, verified);
    article.append(heading, copy);
    return article;
  });

  container.replaceChildren(...cards);
}

function renderElectionOverview() {
  const date = new Date(`${activeElection.date}T12:00:00Z`);
  const month = new Intl.DateTimeFormat("en-US", { month: "short", timeZone: "UTC" }).format(date);
  const day = new Intl.DateTimeFormat("en-US", { day: "2-digit", timeZone: "UTC" }).format(date);
  const weekday = new Intl.DateTimeFormat("en-US", {
    weekday: "long",
    timeZone: "UTC",
  }).format(date);
  const year = new Intl.DateTimeFormat("en-US", {
    year: "numeric",
    timeZone: "UTC",
  }).format(date);
  const daysAway = daysUntilElection(activeElection.date);
  const timingLabel =
    activeElection.scope === "statewide" ? "Next election" : "Next scheduled date";

  heroElectionDate.textContent = `${displayDate(activeElection.date)} · Ohio`;
  dateCardLabel.textContent =
    daysAway === 0 ? "Scheduled election date" : `${timingLabel} · ${daysAway} days`;
  dateMonth.textContent = month;
  dateDay.textContent = day;
  dateWeekdayYear.textContent = `${weekday} · ${year}`;
  datePolls.textContent = `${activeElection.polls.open}–${activeElection.polls.close}`;
  dateCard.hidden = false;

  resultTitle.textContent = activeElection.name;
  voteDateLink.textContent = displayDate(activeElection.date, {
    weekday: "long",
    year: undefined,
  });
  setHttpsHref(voteDateLink, activeElection.official_info_url);
  pollHours.textContent = `Polls: ${activeElection.polls.open}–${activeElection.polls.close}`;
  earlyDateLink.textContent = `Through ${displayDate(activeElection.early_voting_end, { year: undefined })}`;
  setHttpsHref(earlyDateLink, activeElection.official_info_url);
  registrationDeadline.textContent = displayDate(activeElection.registration_deadline, { year: undefined });
  setHttpsHref(registrationDeadline, activeElection.official_info_url);

  statewideSection.hidden = activeElection.statewide_races.length === 0;
  renderRaces(statewideContainer, activeElection.statewide_races);
  issueSection.hidden = activeElection.issues.length === 0;
  issueKicker.textContent = activeElection.scope === "statewide" ? "On every Ohio ballot" : "Ballot questions";
  renderIssues(issuesContainer, activeElection.issues);

  const later = scheduledElections.slice(1);
  laterElections.hidden = later.length === 0;
  laterElectionList.replaceChildren(
    ...later.map((election) => {
      const item = document.createElement("li");
      const name = document.createElement("strong");
      const dateText = document.createElement("span");
      name.textContent = election.name;
      dateText.textContent = displayDate(election.date);
      item.append(name, dateText);

      const note = scheduleOnlyNote(election);
      if (note) {
        const status = document.createElement("span");
        status.className = "later-election-note";
        status.textContent = note;
        item.append(status);
      }

      return item;
    }),
  );
}

function countyNames(countyIds) {
  const names = countyIds.map((countyId) => locations.counties[countyId].name.replace(/ County$/, ""));
  if (names.length <= 1) return names.join("");
  return `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;
}

function renderCoverageSummary() {
  const curated = countiesWithContests(activeElection);
  const counts = locations.meta.counts;
  const countyCount = Object.keys(locations.counties).length;
  const number = (value) => value.toLocaleString("en-US");

  coverageSummary.textContent = [
    `Every Ohio location resolves to a county: ${number(counts.zips)} ZIP codes and`,
    `${number(counts.places)} place names across all ${countyCount} counties.`,
    curated.length > 0
      ? `County-level ballot content is verified for ${countyNames(curated)} so far, and statewide contests apply everywhere.`
      : "Statewide contests apply everywhere; county-level ballot content is not verified yet.",
    "It does not predict an exact ballot.",
  ].join(" ");
}

function renderBallotCoverage(countyId = null) {
  const coverage = ballotCoverage(activeElection, {
    countyId,
    countyName: countyId ? locations.counties[countyId].name : null,
  });
  ballotCoverageSection.hidden = coverage === null;
  if (!coverage) return;
  ballotCoverageCounts.textContent = coverage.counts;
  ballotCoverageGaps.textContent = coverage.gaps;
}

function showCountyResource(countyId) {
  const county = locations.counties[countyId];
  countyResourceLabel.textContent = `${county.name} election office`;
  setHttpsHref(countyBoardLink, countyBoards[countyId]);
  countyBoardLink.setAttribute(
    "aria-label",
    `Open the official county board website — ${county.name} Board of Elections`,
  );
  countyResource.hidden = false;
}

function clearCounty() {
  for (const node of [
    coverageNotice,
    countyOptions,
    countyResourceLabel,
    localTitle,
    localCoverageSummary,
    localContainer,
    localIssuesContainer,
  ]) {
    node.replaceChildren();
  }
  for (const link of [countyBoardLink, localSource]) {
    link.removeAttribute("href");
    link.removeAttribute("aria-label");
  }
  for (const section of [countyChoice, countyResource, localSection, localIssueSection]) {
    section.hidden = true;
  }
}

function showCounty(countyId) {
  const county = locations.counties[countyId];
  replaceGuideUrl(activeQuery, countyId);
  renderBallotCoverage(countyId);
  const countyElection = activeElection.counties[countyId];
  const races = racesForCounty(countyId, activeElection.counties);
  const issues = issuesForCounty(countyId, activeElection.counties);
  const detailCount = races.length + issues.length;
  countyChoice.hidden = true;
  showCountyResource(countyId);
  localSection.hidden = detailCount === 0;
  localIssueSection.hidden = issues.length === 0;
  renderIssues(localIssuesContainer, issues);

  if (detailCount === 0) {
    const curated = countiesWithContests(activeElection);
    setNotice(
      `${county.name} contests are not verified yet.`,
      curated.length > 0
        ? `County-level ballot content is verified so far for ${countyNames(curated)}. Statewide contests and the published schedule are below — use the official sample-ballot link for your exact local contests.`
        : "The published election schedule is ready below. Use the official sample-ballot link for your exact local contests.",
    );
    return;
  }

  localTitle.textContent = `${county.name} ballot content`;
  localCoverageSummary.textContent = `${countyElection.coverage.scope}. ${countyElection.coverage.summary}`;
  setHttpsHref(localSource, countyElection.coverage.source_url);
  localSource.setAttribute(
    "aria-label",
    `Review the full official county list — ${county.name}`,
  );
  renderRaces(localContainer, races);
  const notice = countyCoverageNotice(
    county.name,
    countyElection.coverage,
    races.length,
    issues.length,
  );
  setNotice(notice.lead, notice.copy);
}

function renderCountyChoice(location, selectCounty = showCounty) {
  const counties = location.county_ids.map((countyId) => ({
    id: countyId,
    ...locations.counties[countyId],
  }));
  countyChoicePrompt.textContent =
    location.kind === "zip"
      ? `ZIP ${location.display_name} crosses county lines. Choose your county:`
      : `${location.display_name} addresses fall in more than one county. Choose your county:`;
  countyOptions.replaceChildren(
    ...counties.map((county) => {
      const button = document.createElement("button");
      button.type = "button";
      button.textContent = county.name;
      button.addEventListener("click", () => {
        orFail(() => {
          selectCounty(county.id);
          countyBoardLink.focus();
        });
      });
      return button;
    }),
  );
  countyChoice.hidden = false;
}

function showGuide(query, { scroll = true, countyId = null } = {}) {
  if (!data || !locations || !offices || !countyBoards) {
    dataStatus.hidden = false;
    dataStatus.textContent = "Election data is still loading. Please try again in a moment.";
    return;
  }

  if (!activeElection) {
    dataStatus.hidden = false;
    dataStatus.textContent = "No upcoming election data is published yet.";
    return;
  }

  clearCounty();
  const location = resolveLocation(query, locations);
  activeQuery = query;
  replaceGuideUrl(query);
  const hasBallotDetails = hasPublishedBallotDetails(activeElection);
  renderBallotCoverage();
  const matchingLinkedCounty =
    countyId && location?.county_ids.includes(countyId) ? countyId : null;
  resultKicker.textContent = location ? `${location.display_name} match` : "Statewide guide";
  resultSummary.textContent = location
    ? hasBallotDetails
      ? `Showing the next scheduled election and the coverage available for ${location.display_name}.`
      : `Showing the next scheduled election for ${location.display_name}.`
    : `“${query.trim()}” is not an Ohio ZIP code or place name this guide recognizes. ${
        hasBallotDetails ? "The statewide guide" : "The published election schedule"
      } is available below.`;

  if (!hasBallotDetails) {
    setNotice(
      "Ballot details are not published yet.",
      "This date applies only where an election is scheduled. Use the official sample-ballot link below to confirm whether you have an election and see your local contests.",
    );
    if (matchingLinkedCounty) {
      showCountyResource(matchingLinkedCounty);
    } else if (location?.county_ids.length > 1) {
      renderCountyChoice(location, (chosen) => {
        countyChoice.hidden = true;
        showCountyResource(chosen);
      });
    } else if (location) {
      showCountyResource(location.county_ids[0]);
    }
  } else if (!location) {
    setNotice(
      "No Ohio match for that search.",
      `The guide covers ${locations.meta.counts.zips.toLocaleString("en-US")} Ohio ZIP codes and ${locations.meta.counts.places.toLocaleString("en-US")} Ohio place names, so check the spelling or try your ZIP code. Published statewide contests apply throughout Ohio.`,
    );
  } else if (matchingLinkedCounty) {
    showCounty(matchingLinkedCounty);
  } else if (location.county_ids.length > 1) {
    setNotice(
      "County confirmation needed.",
      `${location.display_name} crosses county lines, so the guide will not assume which county ballot applies to you.`,
    );
    renderCountyChoice(location);
  } else {
    showCounty(location.county_ids[0]);
  }

  results.hidden = false;
  if (scroll) results.scrollIntoView({ block: "start" });
}

function showFailure(error) {
  setControlsDisabled(true);
  results.hidden = true;
  dateCard.hidden = true;
  heroElectionDate.textContent = "Election date unavailable";
  coverageSummary.textContent = "Coverage is unavailable right now.";
  dataStatus.hidden = false;
  dataStatus.textContent = "Election data could not be loaded. Please try again later.";
  console.error(error);
}

function orFail(action) {
  try {
    action();
  } catch (error) {
    showFailure(error);
  }
}

function isHttpsUrl(value) {
  return URL.canParse(value) && new URL(value).protocol === "https:";
}

function assertCompleteData() {
  const require = (complete) => {
    if (!complete) throw new Error("Election data is incomplete");
  };
  const { zips, places, counties } = locations;
  require([zips, places, offices].every((map) => Object.keys(map ?? {}).length > 0));
  require(data.meta?.last_reviewed && locations.meta?.counts);
  for (const { county_ids: countyIds } of [...Object.values(zips), ...Object.values(places)]) {
    require(countyIds?.length > 0);
    require(countyIds.every((id) => counties?.[id]?.name && isHttpsUrl(countyBoards?.[id])));
  }
  if (!activeElection) return;
  const { name, polls, early_voting_end, registration_deadline, official_info_url } = activeElection;
  require(name && polls?.open && polls.close && early_voting_end && registration_deadline);
  require(isHttpsUrl(official_info_url));
  for (const id of countiesWithContests(activeElection)) {
    const { coverage } = activeElection.counties[id];
    require(counties[id]?.name && coverage?.scope && coverage.summary && isHttpsUrl(coverage.source_url));
  }
}

setControlsDisabled(true);

form.addEventListener("submit", (event) => {
  event.preventDefault();
  orFail(() => showGuide(input.value));
});

for (const quickPick of quickPicks) {
  quickPick.addEventListener("click", () => {
    input.value = quickPick.dataset.location;
    orFail(() => showGuide(input.value));
  });
}

const COPY_LINK_LABEL = copyLink.textContent;

copyLink.addEventListener("click", async () => {
  try {
    await navigator.clipboard.writeText(window.location.href);
    copyLink.textContent = "Link copied";
  } catch {
    copyLink.textContent = "Copy the address bar link";
  }
  scheduleTimeout(() => {
    copyLink.textContent = COPY_LINK_LABEL;
  }, 4000);
});

newSearch.addEventListener("click", () => {
  input.focus();
  window.scrollTo({
    top: Math.max(0, input.getBoundingClientRect().top + window.scrollY - 160),
  });
});

async function loadJson(path) {
  const response = await fetch(path, { cache: "no-cache" });
  if (!response.ok) throw new Error(`${path} request failed (${response.status})`);
  return response.json();
}

try {
  [data, locations, offices, countyBoards] = await Promise.all([
    loadJson("./data/elections.json"),
    loadJson("./data/locations.json"),
    loadJson("./data/offices.json").then(({ offices: entries }) => entries),
    loadJson("./data/county-boards.json").then(({ counties }) => counties),
  ]);
  scheduledElections = upcomingElections(data.elections);
  activeElection = scheduledElections[0];
  assertCompleteData();
  reviewDate.textContent = displayDate(data.meta.last_reviewed);

  if (!activeElection) {
    heroElectionDate.textContent = "No upcoming election published";
    const scheduleLink = document.createElement("a");
    setHttpsHref(scheduleLink, OFFICIAL_VOTING_SCHEDULE_URL);
    scheduleLink.target = "_blank";
    scheduleLink.rel = "noreferrer";
    scheduleLink.textContent = "Check Ohio’s official voting schedule";
    dataStatus.replaceChildren(
      document.createTextNode("No upcoming election data is published yet. "),
      scheduleLink,
      document.createTextNode(" for current dates."),
    );
  } else {
    renderElectionOverview();
    renderCoverageSummary();
    dataStatus.hidden = true;
    setControlsDisabled(false);

    const linked = parseGuideSearch(window.location.search);
    if (linked) {
      input.value = linked.query;
      showGuide(linked.query, { scroll: false, countyId: linked.countyId });
    }
  }
} catch (error) {
  showFailure(error);
}
