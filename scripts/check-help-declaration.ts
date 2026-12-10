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
  const hints = [
    "",
    "Update each Help topic in both locales (packages/client/src/help/content/{en,ja}/).",
  ];
  if (problems.some((p) => p.startsWith("Source files"))) {
    hints.push(
      "If the Help still describes the app correctly for the source changes, add this to the pull request body instead:",
      "",
      "## Help",
      "- Not needed: <why the Help still holds>",
    );
  }
  console.error(hints.join("\n"));
  process.exit(1);
}
console.log("Help check passed.");
