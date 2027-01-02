"use strict";

// Entrypoint wrapper for the Self-hosted LiveSync CLI Docker image.
// Mirrors docker-entrypoint.sh without requiring /bin/sh (for distroless images).
const args = process.argv.slice(2);
const first = args[0] || "";
const noDbPath =
    first === "init-settings" ||
    first === "--help" ||
    first === "-h" ||
    first === "";
const dbPath = process.env.LIVESYNC_DB_PATH || "/data";

process.argv = [
    process.argv[0],
    "/app/dist/index.cjs",
    ...(noDbPath ? args : [dbPath, ...args]),
];

require("/app/dist/index.cjs");
