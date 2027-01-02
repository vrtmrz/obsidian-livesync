import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";

const require = createRequire(import.meta.url);
const { buildCliArgv, CLI_ENTRY } = require("./docker-entrypoint.cjs") as {
    buildCliArgv: (argv: string[], env?: Record<string, string | undefined>) => string[];
    CLI_ENTRY: string;
};

const dockerfile = readFileSync(new URL("./Dockerfile", import.meta.url), "utf8");

describe("CLI Docker image", () => {
    it("sets a deterministic readable entrypoint mode", () => {
        expect(dockerfile).toContain("COPY --chmod=644 src/apps/cli/docker-entrypoint.cjs /app/docker-entrypoint.cjs");
        expect(dockerfile).toContain('ENTRYPOINT ["/nodejs/bin/node", "/app/docker-entrypoint.cjs"]');
        expect(dockerfile).not.toContain("RUN chmod");
    });
});

describe("docker-entrypoint.cjs", () => {
    const nodeBin = "/nodejs/bin/node";
    const wrapper = "/app/docker-entrypoint.cjs";

    it("prepends /data by default for vault commands", () => {
        expect(buildCliArgv([nodeBin, wrapper, "sync", "--once"], {})).toEqual([
            nodeBin,
            CLI_ENTRY,
            "/data",
            "sync",
            "--once",
        ]);
    });

    it("uses LIVESYNC_DB_PATH when set and falls back to /data when empty", () => {
        expect(buildCliArgv([nodeBin, wrapper, "ls"], { LIVESYNC_DB_PATH: "/custom/db" })).toEqual([
            nodeBin,
            CLI_ENTRY,
            "/custom/db",
            "ls",
        ]);
        expect(buildCliArgv([nodeBin, wrapper, "ls"], { LIVESYNC_DB_PATH: "" })).toEqual([
            nodeBin,
            CLI_ENTRY,
            "/data",
            "ls",
        ]);
    });

    it.each([
        ["no arguments", []],
        ["--help", ["--help"]],
        ["-h", ["-h"]],
        ["init-settings", ["init-settings", "--out", "/tmp/settings.json"]],
    ])("does not prepend db path for %s", (_label, cliArgs) => {
        expect(buildCliArgv([nodeBin, wrapper, ...cliArgs], { LIVESYNC_DB_PATH: "/custom/db" })).toEqual([
            nodeBin,
            CLI_ENTRY,
            ...cliArgs,
        ]);
    });
});
