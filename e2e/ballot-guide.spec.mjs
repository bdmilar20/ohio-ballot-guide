import { expect, test } from "@playwright/test";

const POPULATED_TIME = new Date("2026-10-21T16:00:00Z");
const SCHEDULE_ONLY_TIME = new Date("2026-12-21T16:00:00Z");

async function expectNoHorizontalOverflow(page) {
  const dimensions = await page.evaluate(() => ({
    scrollWidth: document.documentElement.scrollWidth,
    innerWidth: window.innerWidth,
  }));
  expect(dimensions.scrollWidth).toBeLessThanOrEqual(dimensions.innerWidth);
}

async function preparePage(page, baseURL, fixedTime = POPULATED_TIME) {
  const baseOrigin = new URL(baseURL).origin;
  const consoleErrors = [];
  const pageErrors = [];
  const failedRequests = [];

  page.on("console", (message) => {
    if (message.type() === "error") consoleErrors.push(message.text());
  });
  page.on("pageerror", (error) => {
    pageErrors.push(error.message);
  });
  page.on("response", (response) => {
    const origin = new URL(response.url()).origin;
    if (origin === baseOrigin && response.status() >= 400) {
      failedRequests.push(`${response.status()} ${response.url()}`);
    }
  });
  page.on("requestfailed", (request) => {
    const origin = new URL(request.url()).origin;
    if (origin === baseOrigin) {
      failedRequests.push(`FAILED ${request.url()}`);
    }
  });

  await page.route("**/*", (route) => {
    const requestUrl = new URL(route.request().url());
    if (requestUrl.origin === baseOrigin) return route.continue();
    return route.abort();
  });

  await page.clock.setFixedTime(fixedTime);

  return {
    assertClean() {
      expect(consoleErrors).toEqual([]);
      expect(pageErrors).toEqual([]);
      expect(failedRequests).toEqual([]);
    },
  };
}

async function openGuide(page, url = "/") {
  await page.goto(url);
  await expect(page.locator("#location-form button[type='submit']")).toBeEnabled();
}

test("loads cleanly without console errors, failed requests, or sideways scroll", async ({ page, baseURL }) => {
  const monitor = await preparePage(page, baseURL);
  await openGuide(page);

  await expect(page.locator("#hero-election-date")).toContainText("November 3, 2026");
  await expect(page.locator("#date-card")).toBeVisible();
  await expect(page.locator("#data-status")).toBeHidden();
  await expectNoHorizontalOverflow(page);
  monitor.assertClean();
});

test("ZIP lookup shows county contests, coverage count first, and collapsed office notes", async ({ page, baseURL }) => {
  const monitor = await preparePage(page, baseURL);
  await openGuide(page);

  await page.fill("#location", "45693");
  await page.click("#location-form button[type='submit']");

  await expect(page.locator("#results")).toBeVisible();
  await expect(page.locator("#result-kicker")).toHaveText("45693 match");
  await expect(page.locator("#ballot-coverage-counts")).toContainText("Adams County");
  await expect(page.locator("#local-title")).toHaveText("Adams County ballot content");
  await expect(page.locator("#county-board-link")).toHaveAttribute("href", /^https:\/\//);

  const officeNotes = page.locator("#statewide-races details.office-note");
  expect(await officeNotes.count()).toBeGreaterThan(0);
  const openCount = await officeNotes.evaluateAll(
    (elements) => elements.filter((element) => element.open).length,
  );
  expect(openCount).toBe(0);

  await expectNoHorizontalOverflow(page);
  monitor.assertClean();
});

test("city lookup shows county results directly for a single-county city", async ({ page, baseURL }) => {
  const monitor = await preparePage(page, baseURL);
  await openGuide(page);

  await page.fill("#location", "Cleveland");
  await page.click("#location-form button[type='submit']");

  await expect(page.locator("#results")).toBeVisible();
  await expect(page.locator("#result-kicker")).toHaveText("Cleveland match");
  await expect(page.locator("#county-choice")).toBeHidden();
  await expect(page.locator("#local-title")).toHaveText("Cuyahoga County ballot content");
  await expect(page.locator("#county-resource-label")).toHaveText("Cuyahoga County election office");
  await expectNoHorizontalOverflow(page);
  monitor.assertClean();
});

test("unknown place shows its message while keeping statewide contests available", async ({ page, baseURL }) => {
  const monitor = await preparePage(page, baseURL);
  await openGuide(page);

  await page.fill("#location", "Atlantis");
  await page.click("#location-form button[type='submit']");

  await expect(page.locator("#results")).toBeVisible();
  await expect(page.locator("#result-summary")).toContainText(
    "“Atlantis” is not an Ohio ZIP code or place name this guide recognizes.",
  );
  await expect(page.locator("#coverage-notice")).toContainText("No Ohio match for that search.");
  await expect(page.locator("#local-section")).toBeHidden();
  await expect(page.locator("#statewide-section")).toBeVisible();
  await expectNoHorizontalOverflow(page);
  monitor.assertClean();
});

test("place crossing counties asks for the county before showing county content", async ({ page, baseURL }) => {
  const monitor = await preparePage(page, baseURL);
  await openGuide(page);

  await page.fill("#location", "Chillicothe");
  await page.click("#location-form button[type='submit']");

  await expect(page.locator("#county-choice")).toBeVisible();
  await expect(page.locator("#county-choice-prompt")).toContainText(
    "Chillicothe addresses fall in more than one county. Choose your county:",
  );
  await expect(page.locator("#county-options button")).toHaveText([
    "Ross County",
    "Jackson County",
    "Pike County",
  ]);
  await expect(page.locator("#local-section")).toBeHidden();
  await expectNoHorizontalOverflow(page);

  await page.locator("#county-options button", { hasText: "Ross County" }).click();
  await expect(page.locator("#county-choice")).toBeHidden();
  await expect(page.locator("#county-resource-label")).toHaveText("Ross County election office");
  await expectNoHorizontalOverflow(page);
  monitor.assertClean();
});

test("supports keyboard submission and county selection", async ({ page, baseURL }) => {
  const monitor = await preparePage(page, baseURL);
  await openGuide(page);

  const input = page.locator("#location");
  await input.focus();
  await page.keyboard.type("43235");
  await page.keyboard.press("Enter");

  await expect(page.locator("#county-choice")).toBeVisible();
  await expect(page.locator("#county-choice-prompt")).toContainText(
    "ZIP 43235 crosses county lines. Choose your county:",
  );
  const franklinButton = page.locator("#county-options button", { hasText: "Franklin County" });
  await franklinButton.focus();
  await page.keyboard.press("Enter");

  await expect(page.locator("#local-title")).toHaveText("Franklin County ballot content");
  await expect(page.locator("#ballot-coverage-counts")).toContainText("Franklin County");
  await expectNoHorizontalOverflow(page);
  monitor.assertClean();
});

test("replaces history state across repeated searches", async ({ page, baseURL }) => {
  const monitor = await preparePage(page, baseURL);
  await openGuide(page);

  const initialLength = await page.evaluate(() => window.history.length);

  await page.fill("#location", "Cleveland");
  await page.click("#location-form button[type='submit']");
  await expect(page).toHaveURL(/\?q=Cleveland&county=cuyahoga$/);

  await page.fill("#location", "45693");
  await page.click("#location-form button[type='submit']");
  await expect(page).toHaveURL(/\?q=45693&county=adams$/);

  const finalLength = await page.evaluate(() => window.history.length);
  expect(finalLength).toBe(initialLength);
  monitor.assertClean();
});

test("ignores a county query parameter that does not match the searched location", async ({ page, baseURL }) => {
  const monitor = await preparePage(page, baseURL);
  await openGuide(page, "/?q=43215&county=adams");

  await expect(page.locator("#results")).toBeVisible();
  await expect(page.locator("#local-title")).toHaveText("Franklin County ballot content");
  await expect(page.locator("#county-resource-label")).toHaveText("Franklin County election office");
  monitor.assertClean();
});

test("shows address-bar fallback when clipboard copy fails", async ({ page, baseURL }) => {
  const monitor = await preparePage(page, baseURL);
  await page.addInitScript(() => {
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: {
        writeText: () => Promise.reject(new Error("Clipboard blocked")),
      },
    });
  });
  await openGuide(page);

  await page.fill("#location", "Cleveland");
  await page.click("#location-form button[type='submit']");
  await page.click("#copy-link");

  await expect(page.locator("#copy-link")).toHaveText("Copy the address bar link");
  monitor.assertClean();
});

test("shows schedule-only guidance after the populated election passes", async ({ page, baseURL }) => {
  const monitor = await preparePage(page, baseURL, SCHEDULE_ONLY_TIME);
  await openGuide(page);

  await expect(page.locator("#hero-election-date")).toContainText("May 4, 2027");
  await page.fill("#location", "Cleveland");
  await page.click("#location-form button[type='submit']");

  await expect(page.locator("#coverage-notice")).toContainText("Ballot details are not published yet.");
  await expect(page.locator("#county-resource-label")).toHaveText("Cuyahoga County election office");
  await expect(page.locator("#ballot-coverage")).toBeHidden();
  await expectNoHorizontalOverflow(page);
  monitor.assertClean();
});

test.describe("reduced motion", () => {
  test.use({ reducedMotion: "reduce" });

  test("honors prefers-reduced-motion in stylesheets", async ({ page, baseURL }) => {
    const monitor = await preparePage(page, baseURL);
    await openGuide(page);

    const motion = await page.evaluate(() => {
      const rootStyle = window.getComputedStyle(document.documentElement);
      const buttonStyle = window.getComputedStyle(
        document.querySelector("#location-form button[type='submit']"),
      );
      return {
        scrollBehavior: rootStyle.scrollBehavior,
        transitionDuration: buttonStyle.transitionDuration,
      };
    });

    expect(motion.scrollBehavior).toBe("auto");
    expect(Number.parseFloat(motion.transitionDuration)).toBeLessThanOrEqual(0.001);
    monitor.assertClean();
  });

  test("jumps to results and back without animated scrolling", async ({ page, baseURL }) => {
    const monitor = await preparePage(page, baseURL);
    await openGuide(page);
    const positionAfter = (selector) => page.evaluate((target) => {
      document.querySelector(target).click();
      return window.scrollY;
    }, selector);

    await page.fill("#location", "Cleveland");
    expect(await positionAfter("#location-form button[type='submit']")).toBeGreaterThan(100);
    const results = await page.evaluate(() => window.scrollY);
    expect(await positionAfter("#new-search")).toBeLessThan(results);
    monitor.assertClean();
  });
});

test("a blank search drops the earlier location from the address bar", async ({ page, baseURL }) => {
  await preparePage(page, baseURL);
  await openGuide(page, "/?q=Chillicothe&county=ross");

  await page.fill("#location", "   ");
  await page.press("#location", "Enter");

  await expect(page.locator("#result-kicker")).toHaveText("Statewide guide");
  expect(new URL(page.url()).search).toBe("");
});

for (const [label, time] of [["published", POPULATED_TIME], ["schedule-only", SCHEDULE_ONLY_TIME]]) {
  test(`picking a county by keyboard moves focus to its board link (${label})`, async ({ page, baseURL }) => {
    await preparePage(page, baseURL, time);
    await openGuide(page, "/?q=Chillicothe");

    await page.locator("#county-options button", { hasText: "Ross County" }).press("Enter");

    await expect(page.locator("#county-board-link")).toBeFocused();
  });
}

for (const file of ["elections", "locations", "offices", "county-boards"]) {
  test(`an incomplete ${file} reply is reported and no ballot is offered`, async ({ page, baseURL }) => {
    await preparePage(page, baseURL);
    await page.route(`**/data/${file}.json`, (route) => route.fulfill({ json: {} }));
    await page.goto("/?q=Cleveland");

    await expect(page.locator("#data-status")).toHaveText("Election data could not be loaded. Please try again later.");
    await expect(page.locator("#hero-election-date")).toHaveText("Election date unavailable");
    await expect(page.locator("#location-form button[type='submit']")).toBeDisabled();
    await expect(page.locator("#results")).toBeHidden();
  });
}

async function serveChanged(page, file, change) {
  await page.route(`**/data/${file}.json`, async (route) => {
    const body = await (await route.fetch()).json();
    change(body);
    await route.fulfill({ json: body });
  });
}

async function expectUnavailable(page) {
  await expect(page.locator("#data-status")).toHaveText("Election data could not be loaded. Please try again later.");
  await expect(page.locator("#hero-election-date")).toHaveText("Election date unavailable");
  await expect(page.locator("#coverage-summary")).toHaveText("Coverage is unavailable right now.");
  await expect(page.locator("#date-card")).toBeHidden();
  await expect(page.getByText("Data last reviewed")).toBeHidden();
  await expect(page.locator("#location-form button[type='submit']")).toBeDisabled();
  await expect(page.locator("[data-location]:enabled")).toHaveCount(0);
  await expect(page.locator("#results")).toBeHidden();
}

async function search(page, query) {
  await page.fill("#location", query);
  await page.press("#location", "Enter");
}

test("a missing county board blocks two searches in a row", async ({ page, baseURL }) => {
  await preparePage(page, baseURL);
  await serveChanged(page, "county-boards", ({ counties }) => delete counties.adams);
  await page.goto("/");

  await expectUnavailable(page);
  await search(page, "Cleveland");
  await search(page, "45693");
  await expectUnavailable(page);
});

const INCOMPLETE_DATA = [
  ["no ZIP map", "locations", (body) => delete body.zips],
  ["an empty ZIP map", "locations", (body) => (body.zips = {})],
  ["no place map", "locations", (body) => delete body.places],
  ["an empty place map", "locations", (body) => (body.places = {})],
  ["no office map", "offices", (body) => delete body.offices],
  ["an empty office map", "offices", (body) => (body.offices = {})],
  ["no review date", "elections", (body) => delete body.meta.last_reviewed],
  ["no election name", "elections", (body) => delete body.elections[0].name],
  ["no county coverage", "elections", (body) => delete body.elections[0].counties.adams.coverage],
  ["an unnamed county", "locations", (body) => delete body.counties.adams.name],
  ["an insecure board link", "county-boards", (body) => (body.counties.adams = "http://example.com/")],
  ["a county dropped from a split ZIP", "locations", (body) => {
    body.zips["43235"].county_ids = body.zips["43235"].county_ids.filter((id) => id !== "delaware");
  }],
  ["a ZIP code missing", "locations", (body) => delete body.zips["45693"]],
  ["a place missing", "locations", (body) => delete body.places.cleveland],
  ["no coverage status", "elections", (body) => delete body.elections[0].counties.cuyahoga.coverage.status],
  ["an unknown coverage method", "elections", (body) => (body.elections[0].counties.adams.coverage.method = "guess")],
  ["no precinct-specific count", "elections", (body) => delete body.elections[0].counties.adams.coverage.precinct_specific_races],
  ["an error in place of offices", "offices", (body) => (body.offices = { error: "unavailable" })],
  ["an insecure contest source", "elections", (body) => {
    body.elections[0].counties.adams.races[0].source_url = "http://example.com/";
  }],
  ["an undated contest", "elections", (body) => delete body.elections[0].counties.hamilton.races[0].last_verified],
  ["a recorded county count that disagrees", "locations", (body) => (body.zips["43016"].county_count = 4)],
  ["a recorded count missing", "locations", (body) => delete body.zips["43016"].county_count],
  ["Columbus missing Delaware", "locations", ({ places }) => {
    places.columbus.county_ids = places.columbus.county_ids.filter((id) => id !== "delaware");
  }],
  ["ZIP 43016 missing Delaware", "locations", ({ zips }) => {
    zips["43016"].county_ids = zips["43016"].county_ids.filter((id) => id !== "delaware");
  }],
  ["projection details without a method", "elections", (body) => delete body.elections[0].counties.adams.coverage.method],
  ["a blank office summary", "offices", (body) => (Object.values(body.offices)[0].summary = "  ")],
  ["a blank candidate name", "elections", (body) => (body.elections[0].counties.hamilton.races[0].candidates[0].name = " ")],
  ["a projected issue without choices", "elections", (body) => delete body.elections[0].counties.adams.issues[0].choices],
  ["an unknown election scope", "elections", (body) => delete body.elections[0].scope],
  ["a mistyped ZIP key", "locations", (body) => {
    body.zips["4569x"] = body.zips["45693"];
    delete body.zips["45693"];
  }],

  ["an unreadable election date", "elections", (body) => (body.elections[0].date = "")],
];

for (const [label, file, change] of INCOMPLETE_DATA) {
  test(`data with ${label} is reported and no ballot is offered`, async ({ page, baseURL }) => {
    await preparePage(page, baseURL);
    await serveChanged(page, file, change);
    await page.goto("/?q=Cleveland");

    await expectUnavailable(page);
  });
}

test("each search replaces everything the previous county showed", async ({ page, baseURL }) => {
  const monitor = await preparePage(page, baseURL);
  await openGuide(page);

  for (const [query, choices] of [["43235", true], ["Atlantis", false]]) {
    await search(page, "45693");
    await expect(page.locator("#local-title")).toHaveText("Adams County ballot content");
    await search(page, query);

    await expect(page.locator("#coverage-notice")).not.toContainText("Adams County");
    for (const id of ["local-title", "local-coverage-summary", "local-races", "local-issues", "county-resource-label"]) {
      await expect(page.locator(`#${id}`)).toBeEmpty();
    }
    for (const id of ["local-source", "county-board-link"]) {
      await expect(page.locator(`#${id}`)).not.toHaveAttribute("href");
    }
    await expect(page.locator("#county-options button")).toHaveCount(choices ? 2 : 0);
  }
  await search(page, "43235");
  await search(page, "Atlantis");
  await expect(page.locator("#county-choice-prompt")).toBeEmpty();
  monitor.assertClean();
});

test("a search that fails part way hides the earlier county and stops searching", async ({ page, baseURL }) => {
  await preparePage(page, baseURL);
  await openGuide(page);

  await search(page, "Cleveland");
  await expect(page.locator("#local-title")).toHaveText("Cuyahoga County ballot content");
  await page.evaluate(() => document.querySelector("#race-template").content.firstElementChild.remove());
  await search(page, "45693");

  await expectUnavailable(page);
});

for (const query of ["constructor", "__proto__"]) {
  test(`searching ${query} is an unknown place and later searches still work`, async ({ page, baseURL }) => {
    const monitor = await preparePage(page, baseURL);
    await openGuide(page);

    await search(page, query);
    await expect(page.locator("#result-kicker")).toHaveText("Statewide guide");
    await page.reload();
    await expect(page.locator("#result-kicker")).toHaveText("Statewide guide");
    await search(page, "45693");

    await expect(page.locator("#local-title")).toHaveText("Adams County ballot content");
    monitor.assertClean();
  });
}

test("a browser that refuses to rewrite the address keeps searching", async ({ page, baseURL }) => {
  await preparePage(page, baseURL);
  await openGuide(page);
  await page.evaluate(() => {
    window.history.replaceState = () => {
      throw new DOMException("Too many calls", "SecurityError");
    };
  });

  await search(page, "Cleveland");
  await search(page, "45693");

  await expect(page.locator("#local-title")).toHaveText("Adams County ballot content");
  await expect(page.locator("#location-form button[type='submit']")).toBeEnabled();
});

test("the review date shown is the one in the data", async ({ page, baseURL }) => {
  await preparePage(page, baseURL);
  await serveChanged(page, "elections", (body) => (body.meta.last_reviewed = "2026-10-20"));
  await openGuide(page);

  await expect(page.getByText("Data last reviewed")).toBeVisible();
  await expect(page.getByText("Data last reviewed")).toHaveText("Data last reviewed October 20, 2026.");
});

test("an empty election list ends the coverage loading text", async ({ page, baseURL }) => {
  await preparePage(page, baseURL);
  await serveChanged(page, "elections", (body) => (body.elections = []));
  await page.goto("/");

  await expect(page.locator("#hero-election-date")).toHaveText("No upcoming election published");
  await expect(page.locator("#coverage-summary")).toHaveText("No upcoming election data is published yet.");
});

async function copyWithRefusedAddress(page, writeText) {
  await page.addInitScript((mode) => {
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: {
        writeText: async (value) => {
          if (mode === "blocked") throw new Error("Clipboard blocked");
          window.copied = value;
        },
      },
    });
  }, writeText);
  await openGuide(page);
  await search(page, "Cleveland");
  await page.evaluate(() => {
    window.history.replaceState = () => {
      throw new DOMException("Too many calls", "SecurityError");
    };
  });
  await search(page, "45693");
  await page.click("#copy-link");
}

test("copy link gives the guide on screen even when the address bar is stale", async ({ page, baseURL }) => {
  await preparePage(page, baseURL);
  await copyWithRefusedAddress(page, "works");

  await expect(page.locator("#copy-link")).toHaveText("Link copied");
  expect(await page.evaluate(() => window.copied)).toBe(`${baseURL}/?q=45693&county=adams`);
});

test("a blocked clipboard never points at a stale address bar", async ({ page, baseURL }) => {
  await preparePage(page, baseURL);
  await copyWithRefusedAddress(page, "blocked");

  await expect(page.locator("#copy-link")).toHaveText("Copy link to this guide");
});

for (const mode of ["blocked", "delayed"]) {
  test(`changing guides discards ${mode} clipboard feedback when history is refused`, async ({ page, baseURL }) => {
    await preparePage(page, baseURL);
    await openGuide(page, "/?q=Cleveland");
    await page.clock.pauseAt(new Date(POPULATED_TIME.getTime() + 1000));
    await page.evaluate((mode) => {
      Object.defineProperty(navigator, "clipboard", {
        value: {
          writeText: () => new Promise((resolve, reject) => {
            if (mode === "blocked") reject(new Error("Clipboard blocked"));
            else window.finishCopy = resolve;
          }),
        },
      });
      window.history.replaceState = () => {
        throw new DOMException("Too many calls", "SecurityError");
      };
    }, mode);
    await page.click("#copy-link");
    if (mode === "blocked") await expect(page.locator("#copy-link")).toHaveText("Copy the address bar link");
    await search(page, "45693");
    if (mode === "delayed") await page.evaluate(() => window.finishCopy());

    await expect(page).toHaveURL(/\?q=Cleveland&county=cuyahoga$/);
    await expect(page.locator("#local-title")).toHaveText("Adams County ballot content");
    expect(await page.locator("#copy-link").textContent()).toBe("Copy link to this guide");
  });
}

test("an earlier copy timer cannot clear fresh feedback", async ({ page, baseURL }) => {
  await preparePage(page, baseURL);
  await openGuide(page, "/?q=Cleveland");
  await page.clock.pauseAt(new Date(POPULATED_TIME.getTime() + 1000));
  await page.evaluate(() => {
    Object.defineProperty(navigator, "clipboard", { value: { writeText: async () => {} } });
  });
  await page.click("#copy-link");
  await expect(page.locator("#copy-link")).toHaveText("Link copied");
  await page.clock.fastForward(2000);
  await search(page, "45693");
  await page.click("#copy-link");
  await page.clock.fastForward(2000);
  await expect(page.locator("#copy-link")).toHaveText("Link copied");
  await page.clock.fastForward(2000);
  await expect(page.locator("#copy-link")).toHaveText("Copy link to this guide");
});

test("a schedule-only link keeps the selected county when copied and reopened", async ({ page, baseURL }) => {
  await preparePage(page, baseURL, SCHEDULE_ONLY_TIME);
  await page.addInitScript(() => {
    Object.defineProperty(navigator, "clipboard", { value: { writeText: async (url) => (window.copied = url) } });
  });
  await openGuide(page, "/?q=Columbus");
  await page.locator("#county-options button", { hasText: "Delaware County" }).click();
  await page.click("#copy-link");
  const copied = await page.evaluate(() => window.copied);
  expect(copied).toBe(`${baseURL}/?q=Columbus&county=delaware`);
  await openGuide(page, copied);
  await expect(page.locator("#county-resource-label")).toHaveText("Delaware County election office");
  await page.click("#copy-link");
  expect(await page.evaluate(() => window.copied)).toBe(copied);
});

test("copy preserves a double-slash path and drops the old search and fragment", async ({ page, baseURL }) => {
  await preparePage(page, baseURL);
  await openGuide(page);
  await page.evaluate(() => {
    window.history.replaceState(null, "", `${window.location.origin}//index.html?old#fragment`);
    Object.defineProperty(navigator, "clipboard", { value: { writeText: async (url) => (window.copied = url) } });
  });
  await search(page, "45693");
  await page.click("#copy-link");
  expect(await page.evaluate(() => window.copied)).toBe(`${baseURL}//index.html?q=45693&county=adams`);
});
