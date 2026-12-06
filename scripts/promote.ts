/**
 * Ship what is on staging to rapidcam.app.
 *
 * `main` deploys to staging (next.rapidcam.app); the `production` branch is what
 * Vercel deploys to rapidcam.app. This moves `production` to `main` — after
 * you have driven staging and are happy with it.
 *
 *   npm run promote                 say what would happen, push nothing
 *   npm run promote -- --yes        promote the tip of origin/main
 *   npm run promote -- <sha> --yes  promote an older main commit instead
 *
 * Without `--yes` nothing is pushed, and `--dry-run` overrides it. A flag that
 * npm swallows (PowerShell drops the `--`) still counts: see `promoteMode`.
 *
 * It only ever fast-forwards, and only to a commit whose CI push run passed.
 * Rolling back is a Vercel "Instant Rollback" (or promoting an older sha is
 * refused — production would move backwards; roll back in Vercel instead).
 */
import { execFileSync } from "node:child_process";
import { type CiRun, promoteMode, promoteVerdict } from "./promoteVerdict";

function git(...args: string[]): string {
  return execFileSync("git", args, { encoding: "utf8" }).trim();
}

const { push, target } = promoteMode(process.argv.slice(2), process.env);

git("fetch", "--quiet", "origin", "main", "production");
const sha = git("rev-parse", `${target}^{commit}`);
const productionSha = git("rev-parse", "origin/production");

try {
  git("merge-base", "--is-ancestor", sha, "origin/main");
} catch {
  console.error(`${target} is not on origin/main — only commits staging has served can be promoted.`);
  process.exit(1);
}

let productionIsAncestor = true;
try {
  git("merge-base", "--is-ancestor", productionSha, sha);
} catch {
  productionIsAncestor = false;
}

let shaIsBehindProduction = true;
try {
  git("merge-base", "--is-ancestor", sha, productionSha);
} catch {
  shaIsBehindProduction = false;
}

const ciRuns = JSON.parse(
  execFileSync(
    "gh",
    ["run", "list", "--workflow", "ci.yml", "--commit", sha, "--json", "headSha,event,status,conclusion"],
    { encoding: "utf8" },
  ),
) as CiRun[];

const verdict = promoteVerdict({ sha, productionSha, productionIsAncestor, shaIsBehindProduction, ciRuns });
if (!verdict.ok) {
  console.error(`Not promoting: ${verdict.reason}`);
  process.exit(1);
}

console.log(git("log", "--oneline", `${productionSha}..${sha}`));
console.log(`\n${verdict.reason}`);
if (!push) {
  console.log("Nothing pushed. To ship it: npm run promote -- --yes");
  process.exit(0);
}
// No --force: if production moved under us, git refuses the push, which is right.
execFileSync("git", ["push", "origin", `${sha}:refs/heads/production`], { stdio: "inherit" });
console.log("Pushed. Vercel is deploying rapidcam.app — watch it in the Vercel dashboard.");
