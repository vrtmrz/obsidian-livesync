"use strict";

// Entrypoint wrapper for the Self-hosted LiveSync CLI Docker image.
// Mirrors docker-entrypoint.sh without requiring /bin/sh (for distroless images).
const NO_DB_PATH_COMMANDS = new Set(["", "init-settings", "--help", "-h"]);
const CLI_ENTRY = "/app/dist/index.cjs";

function buildCliArgv(argv, env = process.env) {
    const args = argv.slice(2);
    const first = args[0] ?? "";
    const dbPath = env.LIVESYNC_DB_PATH || "/data";
    return [
        argv[0],
        CLI_ENTRY,
        ...(NO_DB_PATH_COMMANDS.has(first) ? args : [dbPath, ...args]),
    ];
}

if (require.main === module) {
    process.argv = buildCliArgv(process.argv, process.env);
    require(CLI_ENTRY);
}

module.exports = { buildCliArgv, CLI_ENTRY };
