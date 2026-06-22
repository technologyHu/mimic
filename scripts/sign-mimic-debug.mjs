import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import path from "node:path";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const appPath = path.join(
  repoRoot,
  "apps/desktop-host",
  "target",
  "debug",
  "bundle",
  "macos",
  "Mimic.app"
);

const identifier = "com.mimic.desktop";
const requirement = `=designated => identifier "${identifier}"`;

execFileSync(
  "codesign",
  [
    "--force",
    "--deep",
    "--sign",
    "-",
    "--identifier",
    identifier,
    "--requirements",
    requirement,
    appPath
  ],
  { stdio: "inherit" }
);

execFileSync("codesign", ["--verify", "--deep", "--strict", appPath], {
  stdio: "inherit"
});

execFileSync("codesign", ["-d", "-r-", appPath], { stdio: "inherit" });
