import { createHash } from "node:crypto";
import { writeFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";

export const SCHEMA_VERSION = 2;
export const VENDOR_BASE = "https://lookup.boe.ohio.gov/vtrapp";

const NOT_A_CUSTOMER = /Not a Customer/i;

const VENDOR_TIME_ZONE = "America/New_York";

const ENTITIES = {
  "&nbsp;": " ",
  "&amp;": "&",
  "&quot;": '"',
  "&#39;": "'",
  "&apos;": "'",
  "&lt;": "<",
  "&gt;": ">",
};

function decodeEntities(value) {
  return value
    .replace(/&(nbsp|amp|quot|#39|apos|lt|gt);/g, (match) => ENTITIES[match])
    .replace(/&#(\d+);/g, (_, code) => String.fromCodePoint(Number(code)))
    .replace(/&#x([0-9a-f]+);/gi, (_, code) => String.fromCodePoint(Number.parseInt(code, 16)));
}

const collapse = (value) => decodeEntities(value).replace(/\s+/g, " ").trim();

function toLines(fragment) {
  return fragment
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/?(p|div|li|ul|ol|h\d|tr|table)\b[^>]*>/gi, "\n")
    .replace(/<[^>]+>/g, "")
    .split("\n")
    .map(collapse)
    .filter(Boolean);
}

export function vendorSlug(countyId) {
  if (typeof countyId !== "string" || !/^[a-z][a-z-]*$/.test(countyId)) {
    throw new Error(`Invalid county id: ${JSON.stringify(countyId)}`);
  }
  return countyId.replace(/-/g, "");
}

export function listingUrl(slug, base = VENDOR_BASE) {
  return `${base}/${slug}/ballotlist.aspx`;
}

export function accessibleBallotUrl(slug, { electionKey, precinctId, style }, base = VENDOR_BASE) {
  const query = new URLSearchParams({
    bpty: style.toLowerCase(),
    elec: electionKey.toLowerCase(),
    prsid: precinctId,
    lang: "en",
  });
  return `${base}/${slug}/xmlview.aspx?${query}`;
}

export function ballotPdfUrl(slug, { electionKey, precinctId, style }, base = VENDOR_BASE) {
  const query = new URLSearchParams({ elect: electionKey, prsid: precinctId, bpty: style });
  return `${base}/${slug}/getballot.aspx?${query}`;
}

export function classifyCountyResponse({ status, body }) {
  if (status === 500) return "unknown-slug";
  if (status !== 200) return "error";
  if (NOT_A_CUSTOMER.test(body)) return "not-a-customer";
  return "served";
}

export function parseVendorTimestamp(stamp) {
  const match = stamp.match(/^(\d{2})\/(\d{2})\/(\d{2})\s+(\d{2}):(\d{2}):(\d{2})\s*(AM|PM)$/i);
  if (!match) throw new Error(`Unrecognized vendor timestamp: ${stamp}`);
  const [, mm, dd, yy, rawHour, minute, second, meridiem] = match;
  let hour = Number(rawHour) % 12;
  if (meridiem.toUpperCase() === "PM") hour += 12;
  const parts = [2000 + Number(yy), Number(mm) - 1, Number(dd), hour, Number(minute), Number(second)];

  let instant = Date.UTC(...parts);
  for (let pass = 0; pass < 2; pass += 1) {
    instant = Date.UTC(...parts) - zoneOffsetMinutes(instant) * 60_000;
  }
  const offset = zoneOffsetMinutes(instant);
  const sign = offset >= 0 ? "+" : "-";
  const pad = (value) => String(Math.abs(value)).padStart(2, "0");
  const local = new Date(instant + offset * 60_000);
  return {
    iso: `${local.toISOString().slice(0, 19)}${sign}${pad(Math.trunc(offset / 60))}:${pad(offset % 60)}`,
    instant,
  };
}

function zoneOffsetMinutes(instant) {
  const formatter = new Intl.DateTimeFormat("en-US", {
    timeZone: VENDOR_TIME_ZONE,
    hour12: false,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });
  const parts = Object.fromEntries(formatter.formatToParts(new Date(instant)).map((p) => [p.type, p.value]));
  const asUtc = Date.UTC(
    Number(parts.year),
    Number(parts.month) - 1,
    Number(parts.day),
    Number(parts.hour) % 24,
    Number(parts.minute),
    Number(parts.second),
  );
  return (asUtc - instant) / 60_000;
}

function selectOptions(html, name) {
  const block = html.match(new RegExp(`<select[^>]*name="${name}"[\\s\\S]*?</select>`, "i"));
  if (!block) return [];
  return [...block[0].matchAll(/<option[^>]*value="([^"]*)"[^>]*>([\s\S]*?)<\/option>/gi)]
    .map(([, value, text]) => ({ value, text: collapse(text) }));
}

export function parseListing(html) {
  const stamp = html.match(/Election data last updated:\s*([^<]+)/i)?.[1]?.trim() ?? null;
  return {
    sourceUpdatedAt: stamp ? parseVendorTimestamp(stamp) : null,
    sourceUpdatedRaw: stamp,
    elections: selectOptions(html, "cmbelectionlist").filter((option) => option.value !== "NONE"),
  };
}

export const PRECINCT_TABLE_ID = "tblvtrlist";

export function parsePrecincts(html) {
  const table = extractElement(html, new RegExp(`<table[^>]*id="${PRECINCT_TABLE_ID}"[^>]*>`, "i"));
  if (table === null) return { tableFound: false, listed: 0, precincts: [], skipped: [], unexplained: [] };

  const rows = [...table.matchAll(/<tr[\s\S]*?<\/tr>/gi)].map((row) =>
    [...row[0].matchAll(/<t([dh])[^>]*>([\s\S]*?)<\/t\1>/gi)].map((cell) => ({
      tag: `t${cell[1].toLowerCase()}`,
      header: cell[0].match(/headers="([^"]+)"/)?.[1] ?? null,
      html: cell[2],
      text: collapse(cell[2]),
    })),
  );

  const dataRows = [];
  const unexplained = [];
  let headerSeen = false;
  for (const cells of rows) {
    if (cells.some((cell) => cell.header)) {
      dataRows.push(cells);
    } else if (!headerSeen && cells.length > 0 && cells.every((cell) => cell.tag === "th")) {
      headerSeen = true;
    } else {
      unexplained.push({ row: cells.map((cell) => cell.text), reason: "neither the header row nor a precinct row" });
    }
  }
  if (/<table\b/i.test(table)) {
    unexplained.push({ row: [], reason: "a nested table inside the results table" });
  }

  const precincts = [];
  const skipped = [];
  for (const cells of dataRows) {
    const byHeader = Object.fromEntries(cells.filter((cell) => cell.header).map((cell) => [cell.header, cell]));
    const link = byHeader.Link?.html ?? "";
    const pdf = link.match(/getballot\.aspx\?([^'"]+)/i)?.[1];
    const accessible = link.match(/xmlview\.aspx\?([^'"]+)/i)?.[1];
    if (!pdf || !accessible) {
      skipped.push({ row: cells.map((cell) => cell.text), reason: "no ballot links in the Link cell" });
      continue;
    }
    const pdfParams = new URLSearchParams(decodeEntities(pdf));
    const accessibleParams = new URLSearchParams(decodeEntities(accessible));

    const precinctId = pdfParams.get("prsid");
    const identity = [
      { name: "prsid", pdf: precinctId, accessible: accessibleParams.get("prsid") },
      { name: "election", pdf: pdfParams.get("elect"), accessible: accessibleParams.get("elec") },
      { name: "style", pdf: pdfParams.get("bpty"), accessible: accessibleParams.get("bpty") },
    ];
    const rowText = cells.map((cell) => cell.text);
    const absent = identity.filter((field) => !field.pdf || !field.accessible).map((field) => field.name);
    if (absent.length > 0) {
      skipped.push({ row: rowText, reason: `the ballot links are missing ${absent.join(", ")}` });
      continue;
    }
    const disagree = identity
      .filter((field) => field.pdf.toLowerCase() !== field.accessible.toLowerCase())
      .map((field) => field.name);
    if (disagree.length > 0) {
      skipped.push({ row: rowText, reason: `the two ballot links disagree on ${disagree.join(", ")}` });
      continue;
    }
    precincts.push({
      id: precinctId,
      name: byHeader.Precinct_Name?.text ?? null,
      split: byHeader.Precinct_Split?.text ?? null,
      vendor_style: pdfParams.get("bpty"),
      vendor_style_label: byHeader.Style?.text ?? null,
      election_key: pdfParams.get("elect"),
    });
  }
  return { tableFound: true, listed: dataRows.length, precincts, skipped, unexplained };
}

const VOTE_FOR = /\(\s*vote for (?:not more than|no more than|up to)?\s*(\d+)\s*\)/i;

export function extractElement(html, openPattern) {
  const open = html.match(openPattern);
  if (!open) return null;
  const start = open.index + open[0].length;
  const tag = open[0].match(/^<\s*([a-z0-9]+)/i)[1];
  const scanner = new RegExp(`<\\s*(/?)${tag}\\b[^>]*>`, "gi");
  scanner.lastIndex = start;
  let depth = 1;
  for (let match = scanner.exec(html); match; match = scanner.exec(html)) {
    depth += match[1] ? -1 : 1;
    if (depth === 0) return html.slice(start, match.index);
  }
  return null;
}

export function parseContestPage(html, { sourceUrl = null } = {}) {
  const position = html.match(/viewing contest\s*(\d+)\s*of\s*(\d+)/i);
  if (!position) throw new Error("No contest position found on the accessible ballot page");
  const panel = extractElement(html, /<div[^>]*id="span_data"[^>]*>/i);
  if (panel === null) throw new Error(`Contest ${position[1]} has no span_data panel`);

  return {
    index: Number(position[1]),
    total: Number(position[2]),
    contest: normalizeContest(panel, { order: Number(position[1]), sourceUrl }),
  };
}

export function normalizeContest(panelHtml, { order, sourceUrl = null } = {}) {
  const heading = panelHtml.match(/<h2[^>]*class="balofficename"[^>]*>([\s\S]*?)<\/h2>/i);
  if (!heading) throw new Error(`Contest ${order} has no heading`);
  const headingLines = toLines(heading[1]);
  if (headingLines.length === 0) throw new Error(`Contest ${order} has an empty heading`);

  const issueBlock = extractElement(panelHtml, /<div[^>]*class="issuetext"[^>]*>/i);
  const issueTextLines = issueBlock === null ? null : toLines(issueBlock);

  const choiceList = panelHtml.match(/<ul[^>]*class="candidates"[^>]*>([\s\S]*?)<\/ul>/i);
  const choiceItems = choiceList ? [...choiceList[1].matchAll(/<li[^>]*>([\s\S]*?)<\/li>/gi)].map((m) => m[1]) : [];

  const [title, ...rest] = headingLines;
  const instructions = rest.filter((line) => line.startsWith("("));
  const subtitles = rest.filter((line) => !line.startsWith("("));

  const voteForSource = [...instructions, ...subtitles].find((line) => VOTE_FOR.test(line));
  const voteFor = voteForSource ? Number(voteForSource.match(VOTE_FOR)[1]) : null;

  const uncertain = [];
  const choices = choiceItems.map((item, position) => {
    const lines = toLines(item);
    if (lines.length === 0) {
      uncertain.push({ choice: position, reason: "empty choice line" });
      return { name: null, party: null, write_in: false, raw_lines: lines };
    }
    if (lines.length > 2) {
      uncertain.push({ choice: position, reason: `${lines.length} lines in one choice; kept verbatim in raw_lines` });
    }
    const writeIn = /^write[\p{Pd}\u2212\u00ad\s]?in$/iu.test(lines[0]);
    return {
      name: lines[0],
      party: lines.length === 2 ? lines[1] : null,
      write_in: writeIn,
      raw_lines: lines,
    };
  });

  const contest = {
    order,
    kind: issueTextLines ? "issue" : "office",
    title,
    subtitles,
    instructions,
    vote_for: voteFor,
    issue_text_lines: issueTextLines,
    choices,
    allows_write_in: choices.some((choice) => choice.write_in),
    source_url: sourceUrl,
    raw: { heading_lines: headingLines, choice_lines: choiceItems.map((item) => toLines(item)) },
    uncertain,
  };

  verifyTextCoverage(panelHtml, contest);
  return contest;
}

export function verifyTextCoverage(panelHtml, contest) {
  const words = (value) => collapse(value).split(" ").filter(Boolean);
  const sourceWords = toLines(panelHtml).flatMap(words);
  const keptWords = [
    contest.title,
    ...contest.subtitles,
    ...contest.instructions,
    ...(contest.issue_text_lines ?? []),
    ...contest.choices.flatMap((choice) => choice.raw_lines),
  ].flatMap(words);

  const tally = new Map();
  for (const word of keptWords) tally.set(word, (tally.get(word) ?? 0) + 1);
  const missing = [];
  for (const word of sourceWords) {
    const count = tally.get(word) ?? 0;
    if (count === 0) missing.push(word);
    else tally.set(word, count - 1);
  }
  if (missing.length > 0) {
    throw new Error(
      `Contest ${contest.order} ("${contest.title}") would drop source text: ${missing.slice(0, 8).join(" ")}`,
    );
  }
}

const NON_CONTENT_CONTEST_FIELDS = new Set(["source_url"]);

export function ballotId(contests) {
  const canonical = contests.map((contest) =>
    canonicalize(
      Object.fromEntries(Object.entries(contest).filter(([key]) => !NON_CONTENT_CONTEST_FIELDS.has(key))),
    ),
  );
  return `sha256:${createHash("sha256").update(JSON.stringify(canonical)).digest("hex")}`;
}

function canonicalize(value) {
  if (Array.isArray(value)) return value.map(canonicalize);
  if (value === null || typeof value !== "object") return value;
  return Object.fromEntries(
    Object.keys(value)
      .sort()
      .map((key) => [key, canonicalize(value[key])]),
  );
}

const HIDDEN_INPUT = /<input[^>]*type="hidden"[^>]*>/gi;

export function hiddenFields(html) {
  return Object.fromEntries(
    [...html.matchAll(HIDDEN_INPUT)]
      .map((match) => [match[0].match(/name="([^"]+)"/)?.[1], decodeEntities(match[0].match(/value="([^"]*)"/)?.[1] ?? "")])
      .filter(([name]) => name),
  );
}

const USER_AGENT = "Mozilla/5.0 (compatible; ohio-ballot-guide/0.1; manual ingest)";

const LONGEST_TIMER_MS = 2 ** 31 - 1;

export class VendorTransportError extends Error {
  constructor(url, cause, { attempts = 1 } = {}) {
    const retried = attempts > 1 ? ` after ${attempts} attempts` : "";
    super(`the request to ${url} failed before answering${retried}: ${cause.message}`);
    this.name = "VendorTransportError";
    this.cause = cause;
    this.attempts = attempts;
  }
}

export function createVendorClient({
  fetchImpl = fetch,
  base = VENDOR_BASE,
  delayMs = 350,
  timeoutMs = 30_000,
  transportRetries = 2,
  sleep = (milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds)),
} = {}) {
  if (!Number.isInteger(transportRetries) || transportRetries < 0) {
    throw new Error(`transportRetries must be a nonnegative integer, not ${JSON.stringify(transportRetries)}`);
  }
  if (typeof sleep !== "function") throw new Error("sleep must be a function");
  let cookie = "";
  async function request(url, init) {
    let lastError;
    const attempts = transportRetries + 1;
    for (let attempt = 1; attempt <= attempts; attempt += 1) {
      try {
        const response = await fetchImpl(url, {
          ...init,
          headers: {
            "user-agent": USER_AGENT,
            ...(cookie ? { cookie } : {}),
            ...(init?.body ? { "content-type": "application/x-www-form-urlencoded" } : {}),
            ...(init?.headers ?? {}),
          },
          signal: AbortSignal.timeout(timeoutMs),
        });
        const jar = response.headers?.getSetCookie?.() ?? [];
        if (jar.length) cookie = jar.map((entry) => entry.split(";")[0]).join("; ");
        const body = await response.text();
        return { status: response.status, body };
      } catch (error) {
        lastError = error;
        if (attempt < attempts) await pause();
      }
    }
    throw new VendorTransportError(url, lastError, { attempts });
  }
  const post = (url, fields) => request(url, { method: "POST", body: new URLSearchParams(fields).toString() });
  const pause = () => (delayMs > 0 ? sleep(delayMs) : Promise.resolve());
  return { base, request, post, pause };
}

export function assertEnumeration({ countyId, electionKey, tableFound, listed, precincts, skipped, unexplained }) {
  if (!tableFound) {
    throw new Error(
      `${countyId}: the "Find Ballots" response has no table with id="${PRECINCT_TABLE_ID}", so the vendor's results markup changed`,
    );
  }
  if (unexplained.length > 0) {
    throw new Error(
      `${countyId}: the results table has ${unexplained.length} row(s) this adapter does not parse` +
        ` (${unexplained[0].reason}: ${JSON.stringify(unexplained[0].row)}), so ${listed} may not be the whole county`,
    );
  }
  if (precincts.length === 0) {
    throw new Error(`${countyId}: precinct enumeration yielded no ballots`);
  }
  if (precincts.length !== listed) {
    throw new Error(
      `${countyId}: listed ${listed} precinct rows but parsed ${precincts.length}` +
        (skipped.length ? ` (${skipped[0].reason})` : ""),
    );
  }
  const wrongElection = precincts.find((precinct) => precinct.election_key !== electionKey);
  if (wrongElection) {
    throw new Error(
      `${countyId}: precinct ${wrongElection.id} is listed under election ${wrongElection.election_key}, not ${electionKey}`,
    );
  }
}

async function selectElection({ client, listing, countyId, electionKey, body, action = "selecting" }) {
  const fields = {
    ...hiddenFields(body),
    cmbelectionlist: electionKey,
    __EVENTTARGET: "cmbelectionlist",
    __EVENTARGUMENT: "",
  };
  const selected = await client.post(listing, fields);
  if (selected.status !== 200) {
    throw new Error(`${countyId}: ${action} election ${electionKey} returned HTTP ${selected.status}`);
  }
  const parsed = parseListing(selected.body);
  if (!parsed.sourceUpdatedAt) {
    throw new Error(`${countyId}: the selected election has no "Election data last updated" stamp`);
  }
  return { response: selected, parsed };
}

async function recheckSelectedStamp({ client, listing, countyId, electionKey, expected, where }) {
  const fresh = await client.request(listing);
  if (fresh.status !== 200) {
    throw new Error(`${countyId}: re-reading the listing after the ballot walk returned HTTP ${fresh.status}`);
  }
  const selected = await selectElection({
    client,
    listing,
    countyId,
    electionKey,
    body: fresh.body,
    action: "re-selecting",
  });
  requireSameStamp(countyId, expected, selected.response.body, where);
}

async function openCountyListing({ client, countyId, electionKey }) {
  const slug = vendorSlug(countyId);
  const listing = listingUrl(slug, client.base);
  const first = await client.request(listing);

  const classification = classifyCountyResponse(first);
  if (classification !== "served") {
    throw new Error(`${countyId}: vendor response is "${classification}", not a served county`);
  }
  const initialListing = parseListing(first.body);
  if (!initialListing.elections.some((option) => option.value === electionKey)) {
    throw new Error(
      `${countyId}: election ${electionKey} is absent; offered ${initialListing.elections.map((o) => o.value).join(", ") || "nothing"}`,
    );
  }

  const selected = await selectElection({ client, listing, countyId, electionKey, body: first.body });
  const parsedListing = selected.parsed;
  await client.pause();
  const submitFields = {
    ...hiddenFields(selected.response.body),
    cmbelectionlist: electionKey,
    cmbDistrictCat: "",
    btnsubmit: "Find Ballots",
  };
  const listed = await client.post(listing, submitFields);
  if (listed.status !== 200) {
    throw new Error(`${countyId}: listing precincts returned HTTP ${listed.status}`);
  }

  requireSameStamp(countyId, parsedListing.sourceUpdatedRaw, listed.body, "the precinct list");

  const enumeration = parsePrecincts(listed.body);
  assertEnumeration({ countyId, electionKey, ...enumeration });
  return { slug, listing, parsedListing, enumeration, precincts: enumeration.precincts };
}

export async function readFirstBallot({ client, countyId, electionKey }) {
  const opened = await openCountyListing({ client, countyId, electionKey });
  const precinct = opened.precincts[0];
  if (!precinct) throw new Error(`${countyId}: the precinct list parsed no precincts`);
  const target = { electionKey, precinctId: precinct.id, style: precinct.vendor_style };
  const url = accessibleBallotUrl(opened.slug, target, client.base);
  const contests = await walkBallot({ client, url, countyId, precinct });

  await recheckSelectedStamp({
    client,
    listing: opened.listing,
    countyId,
    electionKey,
    expected: opened.parsedListing.sourceUpdatedRaw,
    where: "the selected listing re-read after the ballot walk",
  });

  return {
    precinct,
    contests,
    listing_url: opened.listing,
    ballot_url: url,
    precincts_listed: opened.precincts.length,
    source_updated_at: opened.parsedListing.sourceUpdatedAt.iso,
  };
}

export async function ingestCounty({
  countyId,
  electionKey,
  electionId = null,
  client = createVendorClient(),
  now = () => new Date(),
}) {
  const opened = await openCountyListing({ client, countyId, electionKey });
  const { slug, listing, parsedListing, enumeration, precincts } = opened;

  const ballots = {};
  const seen = new Map();
  const precinctRecords = [];
  for (const precinct of precincts) {
    const target = { electionKey, precinctId: precinct.id, style: precinct.vendor_style };
    const htmlUrl = accessibleBallotUrl(slug, target, client.base);
    const contests = await walkBallot({ client, url: htmlUrl, countyId, precinct });
    const id = ballotId(contests);

    const previous = seen.get(precinct.id);
    if (previous && previous !== id) {
      throw new Error(`${countyId}: precinct ${precinct.id} returned two different ballots in one run`);
    }
    seen.set(precinct.id, id);
    ballots[id] ??= { contests };

    precinctRecords.push({
      id: precinct.id,
      name: precinct.name,
      split: precinct.split,
      vendor_style: precinct.vendor_style,
      vendor_style_label: precinct.vendor_style_label,
      ballot_id: id,
      html_url: htmlUrl,
      pdf_url: ballotPdfUrl(slug, target, client.base),
    });
    await client.pause();
  }

  await recheckSelectedStamp({
    client,
    listing,
    countyId,
    electionKey,
    expected: parsedListing.sourceUpdatedRaw,
    where: "the selected listing re-read after the ballot walk",
  });

  const fetchedAt = now();
  return {
    schema_version: SCHEMA_VERSION,
    election: { id: electionId ?? electionIdFromKey(electionKey), vendor_key: electionKey },
    county: { id: countyId, vendor_slug: slug },
    source: {
      listing_url: listing,
      fetched_at: fetchedAt.toISOString(),
      source_updated_at: parsedListing.sourceUpdatedAt.iso,
      source_age_hours: Number(((fetchedAt.getTime() - parsedListing.sourceUpdatedAt.instant) / 3_600_000).toFixed(1)),
    },
    enumeration: {
      listed_precincts: enumeration.listed,
      parsed_precincts: precinctRecords.length,
      skipped: enumeration.skipped,
      unexplained_rows: enumeration.unexplained,
    },
    precincts: precinctRecords,
    ballots,
  };
}

export function requireSameStamp(countyId, expected, body, where) {
  const actual = parseListing(body).sourceUpdatedRaw;
  if (!actual) {
    throw new Error(`${countyId}: ${where} carries no "Election data last updated" stamp`);
  }
  if (actual !== expected) {
    throw new Error(`${countyId}: source changed during the run ("${expected}" -> "${actual}") at ${where}`);
  }
}

export async function walkBallot({ client, url, countyId, precinct }) {
  const first = await client.request(url);
  if (first.status !== 200) {
    throw new Error(`${countyId}: precinct ${precinct.id} accessible ballot returned HTTP ${first.status}`);
  }
  const start = parseContestPage(first.body, { sourceUrl: url });
  if (start.index !== 1) {
    throw new Error(
      `${countyId}: precinct ${precinct.id} ballot walk started at contest ${start.index} of ${start.total}, not contest 1`,
    );
  }
  if (start.total < 1) {
    throw new Error(`${countyId}: precinct ${precinct.id} ballot reported an invalid total of ${start.total} contests`);
  }
  const contests = [start.contest];
  let page = first.body;
  for (let expected = 2; expected <= start.total; expected += 1) {
    const next = await client.post(url, { ...hiddenFields(page), btn_next: "Next Contest" });
    if (next.status !== 200) {
      throw new Error(
        `${countyId}: precinct ${precinct.id} ballot walk stopped at contest ${expected} of ${start.total} with HTTP ${next.status}`,
      );
    }
    let parsed;
    try {
      parsed = parseContestPage(next.body, { sourceUrl: url });
    } catch (cause) {
      throw new Error(
        `${countyId}: precinct ${precinct.id} ballot walk ended at ${contests.length} of ${start.total} contests (${cause.message})`,
        { cause },
      );
    }
    if (parsed.index !== expected) {
      throw new Error(
        `${countyId}: precinct ${precinct.id} ballot walk reached contest ${parsed.index} when ${expected} was next`,
      );
    }
    if (parsed.total !== start.total) {
      throw new Error(
        `${countyId}: precinct ${precinct.id} ballot contest total changed from ${start.total} to ${parsed.total} at contest ${expected}`,
      );
    }
    contests.push(parsed.contest);
    page = next.body;
    await client.pause();
  }
  return contests;
}

export function electionIdFromKey(electionKey) {
  const match = electionKey.match(/^(\d{4})(\d{2})(\d{2})([A-Z])$/i);
  if (!match) throw new Error(`Unrecognized vendor election key: ${electionKey}`);
  const kinds = { G: "general", P: "primary", S: "special" };
  const kind = kinds[match[4].toUpperCase()];
  if (!kind) throw new Error(`Unknown election kind in vendor key: ${electionKey}`);
  return `${match[1]}-${match[2]}-${match[3]}-${kind}`;
}

export function parseArgs(argv) {
  const args = {};
  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index];
    if (!argument.startsWith("--")) throw new Error(`Unexpected argument: ${argument}`);
    const separator = argument.indexOf("=");
    const flag = separator === -1 ? argument : argument.slice(0, separator);
    const value = separator === -1 ? argv[++index] : argument.slice(separator + 1);
    if (value === undefined || (separator === -1 && value.startsWith("--"))) {
      throw new Error(`${flag} needs a value; write ${flag}=<value> when the value begins with --`);
    }
    args[flag.slice(2)] = value;
  }
  return args;
}

export function nonnegativeFlag(flag, value, kind = "number") {
  const number = String(value).trim() === "" ? NaN : Number(value);
  if (!Number.isFinite(number) || number < 0) {
    throw new Error(`--${flag} must be a nonnegative ${kind}, not ${JSON.stringify(value)}`);
  }
  return number;
}

export function delayFlag(flag, value, { longestMultiple = 1 } = {}) {
  const milliseconds = nonnegativeFlag(flag, value, "number of milliseconds");
  const limit = Math.floor(LONGEST_TIMER_MS / longestMultiple);
  if (milliseconds > limit) {
    throw new Error(`--${flag} must be at most ${limit} milliseconds, not ${JSON.stringify(value)}`);
  }
  return milliseconds;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const args = parseArgs(process.argv.slice(2));
    if (!args.county) throw new Error("--county is required (a data/county-boards.json id, e.g. adams)");
    if (!args.election) throw new Error("--election is required (a vendor key, e.g. 20261103G)");
    const snapshot = await ingestCounty({ countyId: args.county, electionKey: args.election });
    const output = `${JSON.stringify(snapshot, null, 2)}\n`;
    if (args.out) {
      await writeFile(args.out, output);
      console.log(
        `Wrote ${args.out}: ${snapshot.precincts.length} precincts, ${Object.keys(snapshot.ballots).length} distinct ballots, source ${snapshot.source.source_age_hours}h old`,
      );
    } else {
      process.stdout.write(output);
    }
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
