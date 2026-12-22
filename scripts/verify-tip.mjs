import { spawnSync } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

import { parseArgs } from "./ingest/vtrapp.mjs";

const STEPS = [
  "resolve the named tip to one commit",
  "worktree HEAD is that exact commit",
  "worktree is clean",
  "commit signature is good",
  "tip descends from the base",
  "npm run check",
  "npm test",
];

const CLEAN_ENV = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith("NODE_TEST_")));

function run(command, args, options = {}) {
  const result = spawnSync(command, args, {
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
    env: CLEAN_ENV,
    ...options,
  });
  if (result.error) throw result.error;
  return {
    ok: result.status === 0,
    status: result.status,
    stdout: `${result.stdout ?? ""}`,
    stderr: `${result.stderr ?? ""}`,
  };
}

function git(args, cwd) {
  return run("git", args, { cwd });
}

function gitOrThrow(args, cwd) {
  const result = git(args, cwd);
  if (!result.ok) throw new Error(`git ${args.join(" ")} failed: ${result.stderr.trim() || result.stdout.trim()}`);
  return result.stdout.trim();
}

export function formatVerdict(results, { tip, base } = {}) {
  const lines = [];
  let unknown = 0;
  let failed = 0;
  for (const step of STEPS) {
    const result = results.get(step);
    if (!result) {
      unknown += 1;
      lines.push(`  ?    ${step}  (not run)`);
      continue;
    }
    if (!result.ok) failed += 1;
    const marker = result.ok ? "ok  " : "FAIL";
    lines.push(`  ${marker} ${step}${result.detail ? `  ${result.detail}` : ""}`);
  }
  const header = `Verified tip ${tip ?? "(unresolved)"}${base ? ` against ${base}` : ""}`;
  const verdict =
    failed === 0 && unknown === 0
      ? `PASS: all ${STEPS.length} checks hold at ${tip}.`
      : `FAIL: ${failed} check(s) failed, ${unknown} did not run.`;
  return [header, ...lines, "", verdict].join("\n");
}

export async function verifyTip({ tip, base = "origin/main", repoRoot = process.cwd(), onStep = () => {} } = {}) {
  const results = new Map();
  const record = (step, ok, detail) => {
    const result = { ok, detail };
    results.set(step, result);
    onStep(step, result);
    return ok;
  };

  const resolved = git(["rev-parse", "--verify", "--end-of-options", `${tip}^{commit}`], repoRoot);
  if (!resolved.ok) {
    record(STEPS[0], false, `${tip} is not a commit in this repository`);
    return { results, sha: null };
  }
  const sha = resolved.stdout.trim();
  record(STEPS[0], true, sha === tip ? sha : `${tip} -> ${sha}`);

  const parent = await mkdtemp(join(tmpdir(), "obg-verify-"));
  const worktree = join(parent, "tip");
  try {
    const added = git(["worktree", "add", "--detach", "--quiet", worktree, sha], repoRoot);
    if (!added.ok) throw new Error(`could not create a worktree at ${sha}: ${added.stderr.trim()}`);

    const head = gitOrThrow(["rev-parse", "HEAD"], worktree);
    if (!record(STEPS[1], head === sha, head === sha ? head : `worktree is at ${head}, not ${sha}`)) {
      return { results, sha };
    }

    const changes = gitOrThrow(["status", "--porcelain"], worktree);
    record(STEPS[2], changes === "", changes === "" ? "no uncommitted changes" : changes.split("\n").join("; "));

    const verified = git(["verify-commit", sha], worktree);
    const [status, signer] = gitOrThrow(["log", "-1", "--format=%G?%n%GS", sha], worktree).split("\n");
    record(STEPS[3], verified.ok, signatureDetail(verified.ok, status?.trim(), signer?.trim()));

    const baseSha = git(["rev-parse", "--verify", "--end-of-options", `${base}^{commit}`], repoRoot);
    if (!baseSha.ok) {
      record(STEPS[4], false, `${base} is not a commit in this repository`);
    } else {
      const baseCommit = baseSha.stdout.trim();
      const ancestor = git(["merge-base", "--is-ancestor", baseCommit, sha], repoRoot);
      if (!ancestor.ok && ancestor.status !== 1) {
        throw new Error(`could not compare ${sha} with ${base}: ${ancestor.stderr.trim()}`);
      }
      const mergeBase = gitOrThrow(["merge-base", baseCommit, sha], repoRoot);
      record(
        STEPS[4],
        ancestor.ok,
        ancestor.ok
          ? `${base} is ${baseCommit.slice(0, 7)}, already contained`
          : `${base} is ${baseCommit.slice(0, 7)}; merge-base is ${mergeBase.slice(0, 7)}, so the tip needs a rebase or a merge`,
      );
    }

    const check = run("npm", ["run", "check"], { cwd: worktree });
    record(STEPS[5], check.ok, check.ok ? lastLine(check.stdout) : firstProblem(check));

    const test = run("npm", ["test"], { cwd: worktree });
    record(STEPS[6], test.ok, testDetail(test));

    return { results, sha };
  } finally {
    git(["worktree", "remove", "--force", worktree], repoRoot);
    await rm(parent, { recursive: true, force: true });
  }
}

export function signatureDetail(verified, status, signer) {
  const who = signer || "an unnamed key";
  if (!verified) {
    if (status === "N" || !status) return "the commit is not signed";
    return `git verify-commit rejected the signature (%G? = ${status})`;
  }
  if (status === "G") return `signed by ${who}, a key this machine trusts`;
  if (status === "U") {
    return `signed by ${who}; valid, but that key is not in this machine's trust store, so compare it with the author's`;
  }
  return `signed by ${who} (%G? = ${status || "(empty)"})`;
}

function lastLine(text) {
  const lines = text.trim().split("\n").filter(Boolean);
  return lines[lines.length - 1] ?? "";
}

function firstProblem({ stdout, stderr }) {
  return lastLine(stderr) || lastLine(stdout) || "failed with no output";
}

function testDetail({ ok, stdout, stderr }) {
  const text = `${stdout}\n${stderr}`;
  const pass = /^#? ?(?:pass|ℹ pass) (\d+)$/m.exec(text)?.[1];
  const fail = /^#? ?(?:fail|ℹ fail) (\d+)$/m.exec(text)?.[1];
  if (ok) return pass ? `${pass} tests pass` : lastLine(stdout);
  const names = [];
  for (const line of text.split("\n")) {
    const match = /^\s*(?:✖|not ok \d+ -) (.*)$/.exec(line);
    if (match) names.push(match[1].replace(/ \([\d.]+ms\)$/, "").trim());
  }
  const unique = [...new Set(names)];
  const counts = `${fail ?? "?"} of ${Number(pass ?? 0) + Number(fail ?? 0) || "?"} failed`;
  return unique.length > 0 ? `${counts}: ${unique.slice(0, 5).join(" | ")}` : counts;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const args = parseArgs(process.argv.slice(2));
    const tip = args.tip;
    if (!tip) throw new Error("--tip is required (the commit a review is about, e.g. --tip 3115500)");
    const base = args.base ?? "origin/main";

    const repoRoot = gitOrThrow(["rev-parse", "--show-toplevel"], process.cwd());
    const { results, sha } = await verifyTip({
      tip,
      base,
      repoRoot,
      onStep: (step, result) => process.stderr.write(`${result.ok ? "ok  " : "FAIL"} ${step}\n`),
    });

    process.stderr.write("\n");
    console.log(formatVerdict(results, { tip: sha ?? tip, base }));
    const clean = [...results.values()].every((result) => result.ok) && results.size === STEPS.length;
    if (!clean) process.exitCode = 1;
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
