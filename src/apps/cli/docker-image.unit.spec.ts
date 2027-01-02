import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const dockerfile = readFileSync(new URL("./Dockerfile", import.meta.url), "utf8");

describe("CLI Docker image", () => {
    it("sets a deterministic readable entrypoint mode", () => {
        expect(dockerfile).toContain("COPY --chmod=644 src/apps/cli/docker-entrypoint.cjs /app/docker-entrypoint.cjs");
        expect(dockerfile).not.toContain("RUN chmod");
    });
});
