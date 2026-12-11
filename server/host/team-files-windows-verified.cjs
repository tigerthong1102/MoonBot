const { createHash } = require("node:crypto");
const { lstatSync, readFileSync } = require("node:fs");
const { join } = require("node:path");

const target = join(__dirname, "team-directory-pin.exe");
module.exports = function verifiedWindowsTeamHelper() {
  if (!lstatSync(target).isFile() || createHash("sha256").update(readFileSync(target)).digest("hex") !== "__TEAM_PIN_SHA256__") {
    throw new Error("The packaged Windows directory helper failed its integrity check.");
  }
  return target;
};
