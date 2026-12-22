export const STAMP_LOG_SCHEMA_VERSION = 1;

export const DEFAULT_QUIET_HOURS = 48;

function invariant(condition, message) {
  if (!condition) throw new Error(message);
}

function isRecord(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function instant(value, label) {
  const parsed = Date.parse(value);
  invariant(Number.isFinite(parsed), `${label} must be a parseable timestamp, not ${JSON.stringify(value)}`);
  return parsed;
}

export function emptyLog({ election }) {
  invariant(isRecord(election) && typeof election.vendor_key === "string", "a stamp log needs the election it observes");
  return {
    meta: {
      schema_version: STAMP_LOG_SCHEMA_VERSION,
      generated_by: "scripts/survey-vtrapp.mjs",
      note:
        "Append-only observation log. Each survey run appends one observation; " +
        "earlier observations are evidence of what the vendor said at the time and are never rewritten. " +
        "Do not hand-edit.",
      election: { id: election.id, vendor_key: election.vendor_key },
      observations: 0,
    },
    observations: [],
  };
}

export function observationFromCoverage(coverage, { observedAt }) {
  invariant(isRecord(coverage?.counties), "a coverage survey needs county records");
  const observed = observedAt instanceof Date ? observedAt : new Date(observedAt);
  invariant(Number.isFinite(observed.getTime()), "observedAt must be a valid timestamp");
  const stamps = {};
  for (const [countyId, record] of Object.entries(coverage.counties)) {
    if (record.source_updated_at) stamps[countyId] = record.source_updated_at;
  }
  invariant(
    typeof coverage.meta?.election?.vendor_key === "string",
    "a coverage survey needs the vendor election key it surveyed",
  );
  return {
    observed_at: observed.toISOString(),
    election: coverage.meta.election.vendor_key,
    source: coverage.meta?.generated_by ?? "scripts/survey-vtrapp.mjs",
    surveyed: Object.keys(coverage.counties),
    stamps,
  };
}

export function appendObservation(log, observation) {
  invariant(isRecord(log) && Array.isArray(log.observations), "a stamp log needs an observations array");
  invariant(
    log.meta?.schema_version === STAMP_LOG_SCHEMA_VERSION,
    `stamp log must be schema ${STAMP_LOG_SCHEMA_VERSION}, not ${JSON.stringify(log.meta?.schema_version)}`,
  );
  invariant(isRecord(observation) && isRecord(observation.stamps), "an observation needs a stamps object");
  invariant(
    observation.election === log.meta.election?.vendor_key,
    `this log observes election ${JSON.stringify(log.meta.election?.vendor_key)}, not ${JSON.stringify(observation.election)}`,
  );
  const observedAt = instant(observation.observed_at, "observation observed_at");
  const previous = log.observations.at(-1);
  if (previous) {
    invariant(
      observedAt > instant(previous.observed_at, "the previous observation's observed_at"),
      `an observation at ${observation.observed_at} does not follow the last one at ${previous.observed_at}`,
    );
  }
  for (const [countyId, stamp] of Object.entries(observation.stamps)) {
    instant(stamp, `${countyId}'s observed stamp`);
  }
  return {
    ...log,
    meta: { ...log.meta, observations: log.observations.length + 1 },
    observations: [...log.observations, observation],
  };
}

export function assertStampLog(log, { countyIds }) {
  invariant(isRecord(log), "a stamp log must be an object");
  invariant(
    log.meta?.schema_version === STAMP_LOG_SCHEMA_VERSION,
    `vtrapp stamp log must be schema ${STAMP_LOG_SCHEMA_VERSION}, not ${JSON.stringify(log.meta?.schema_version)}`,
  );
  invariant(Array.isArray(log.observations), "vtrapp stamp log needs an observations array");
  invariant(
    log.meta.observations === log.observations.length,
    "vtrapp stamp log meta.observations must match the number of observations recorded",
  );
  invariant(
    typeof log.meta.election?.vendor_key === "string" && log.meta.election.vendor_key,
    "vtrapp stamp log must name the election it observes",
  );

  const known = countyIds instanceof Set ? countyIds : new Set(countyIds);
  invariant(known.size > 0, "validating a stamp log needs the set of counties that may appear in it");

  let previousObservedAt = null;
  for (const [index, observation] of log.observations.entries()) {
    const label = `vtrapp stamp log observation ${index + 1}`;
    invariant(isRecord(observation), `${label} must be an object`);
    const observedAt = instant(observation.observed_at, `${label} observed_at`);
    invariant(
      previousObservedAt === null || observedAt > previousObservedAt,
      `${label} is not after the one before it; the log is read as a timeline`,
    );
    previousObservedAt = observedAt;
    invariant(
      observation.election === log.meta.election.vendor_key,
      `${label} observes a different election than the log claims`,
    );
    invariant(
      Array.isArray(observation.surveyed) && observation.surveyed.length > 0,
      `${label} must say which counties it looked at`,
    );
    for (const countyId of observation.surveyed) {
      invariant(known.has(countyId), `${label} surveyed ${countyId}, which is not an Ohio county`);
    }
    invariant(isRecord(observation.stamps), `${label} needs a stamps object`);
    for (const [countyId, stamp] of Object.entries(observation.stamps)) {
      invariant(
        observation.surveyed.includes(countyId),
        `${label} records a stamp for ${countyId} without listing it as surveyed`,
      );
      invariant(Number.isFinite(Date.parse(stamp)), `${label} has an unparseable stamp for ${countyId}`);
    }
  }
  return log;
}

function sightings(log, countyId, extra = []) {
  const recorded = log.observations
    .filter((observation) => observation.stamps[countyId])
    .map((observation) => ({
      observed_at: observation.observed_at,
      stamp: observation.stamps[countyId],
      from: observation.source ?? "survey",
    }));
  return [...recorded, ...extra].sort((a, b) => instant(a.observed_at, "observed_at") - instant(b.observed_at, "observed_at"));
}

export function settleCounty(log, countyId, { quietHours = DEFAULT_QUIET_HOURS, alongside = [] } = {}) {
  invariant(Number.isFinite(quietHours) && quietHours >= 0, `quietHours must be a nonnegative number, not ${JSON.stringify(quietHours)}`);
  const observed = sightings(log, countyId, alongside);
  if (observed.length === 0) {
    return { county_id: countyId, status: "unobserved", detail: "no observation recorded a stamp for this county" };
  }

  const latest = observed.at(-1);
  const latestStamp = instant(latest.stamp, `${countyId}'s newest stamp`);

  let first = observed.length - 1;
  while (first > 0 && observed[first - 1].stamp === latest.stamp) first -= 1;

  const earlier = observed.slice(0, first);
  const regressed = earlier.find((sighting) => instant(sighting.stamp, `${countyId}'s stamp`) > latestStamp);
  if (regressed) {
    return {
      county_id: countyId,
      status: "inconsistent",
      stamp: latest.stamp,
      detail:
        `the stamp was ${regressed.stamp} on ${regressed.observed_at} and is now the earlier ${latest.stamp}; ` +
        "a last-updated stamp is not supposed to move backwards",
      sightings: observed,
    };
  }

  const agreeing = observed.slice(first);
  const spanHours = Number(
    ((instant(latest.observed_at, "observed_at") - instant(agreeing[0].observed_at, "observed_at")) / 3_600_000).toFixed(1),
  );
  const base = {
    county_id: countyId,
    stamp: latest.stamp,
    agreeing_sightings: agreeing.length,
    agreed_since: agreeing[0].observed_at,
    quiet_hours: spanHours,
    required_quiet_hours: quietHours,
    sightings: observed,
  };

  if (agreeing.length < 2) {
    return observed.length === 1
      ? {
          ...base,
          status: "seen-once",
          detail: `the stamp has been seen once, at ${latest.observed_at}; one more sighting decides it`,
        }
      : {
          ...base,
          status: "moving",
          detail: `the stamp changed to ${latest.stamp} at the newest sighting, so the board is still editing`,
        };
  }
  if (spanHours < quietHours) {
    return {
      ...base,
      status: "unsettled",
      detail: `the stamp has held for ${spanHours}h, short of the ${quietHours}h this gate requires`,
    };
  }
  return {
    ...base,
    status: "settled",
    detail: `the stamp has been ${latest.stamp} across ${agreeing.length} observations spanning ${spanHours}h`,
  };
}

export function settlement(log, { quietHours = DEFAULT_QUIET_HOURS } = {}) {
  const countyIds = new Set();
  for (const observation of log.observations) {
    for (const countyId of observation.surveyed ?? Object.keys(observation.stamps)) countyIds.add(countyId);
  }
  const counties = {};
  for (const countyId of [...countyIds].sort()) {
    counties[countyId] = settleCounty(log, countyId, { quietHours });
  }
  return counties;
}

export function assertSettled(log, { countyId, stamp, observedAt, quietHours = DEFAULT_QUIET_HOURS }) {
  invariant(typeof stamp === "string" && stamp, `${countyId} needs the stamp its data was walked at`);
  const alongside = [{ observed_at: new Date(instant(observedAt, `${countyId}'s walk time`)).toISOString(), stamp, from: "ingest" }];
  const result = settleCounty(log, countyId, { quietHours, alongside });
  invariant(result.status === "settled", `${countyId} is not settled: ${result.detail}`);
  invariant(
    result.stamp === stamp,
    `${countyId} settled at ${result.stamp}, but the data in hand was walked at the superseded ${stamp}`,
  );
  return result;
}
