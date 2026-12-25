import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";

const standaloneServer = join(process.cwd(), ".next", "standalone", "server.js");
if (!existsSync(standaloneServer)) {
  console.error(`[start] standalone server not found at ${standaloneServer}`);
  process.exit(1);
}

const requestedMb = Number(
  process.env.ZORINO_MAX_OLD_SPACE_MB ?? process.env.MAX_OLD_SPACE_MB,
);
const maxOldSpaceMb =
  Number.isFinite(requestedMb) && requestedMb > 0
    ? Math.min(384, Math.floor(requestedMb))
    : 384;
const nodeOptions = `--max-old-space-size=${maxOldSpaceMb}`;
console.log(`[start] NODE_OPTIONS=${nodeOptions}`);

const child = spawn(process.execPath, [standaloneServer], {
  stdio: "inherit",
  env: {
    ...process.env,
    NODE_OPTIONS: nodeOptions,
    HOSTNAME: "0.0.0.0",
  },
});

child.on("exit", (code, signal) => {
  if (signal) {
    process.kill(process.pid, signal);
    return;
  }
  process.exit(code ?? 0);
});
