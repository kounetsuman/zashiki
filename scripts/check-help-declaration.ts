// Runs in CI on every pull request: `node --experimental-strip-types scripts/check-help-declaration.ts <base-ref>`.
// The pull request body comes from the PR_BODY environment variable.
import { execFileSync } from "node:child_process";

import { helpDeclarationProblems } from "../packages/client/src/help/help-coverage.ts";

const baseRef = process.argv[2];
if (baseRef === undefined) {
  console.error("usage: check-help-declaration.ts <base-ref>");
  process.exit(2);
}

const changedFiles = execFileSync(
  "git",
  ["diff", "--name-only", `${baseRef}...HEAD`],
  {
    encoding: "utf8",
  },
)
  .split("\n")
  .filter((line) => line !== "");

const problems = helpDeclarationProblems({
  changedFiles,
  prBody: process.env.PR_BODY ?? "",
});

if (problems.length > 0) {
  for (const problem of problems) console.error(`::error::${problem}`);
  console.error(
    [
      "",
      "Update the Help topic in both locales (packages/client/src/help/content/{en,ja}/),",
      "or, if the Help still describes the app correctly, add this to the pull request body:",
      "",
      "## Help",
      "- Not needed: <why the Help still holds>",
    ].join("\n"),
  );
  process.exit(1);
}
console.log("Help check passed.");
