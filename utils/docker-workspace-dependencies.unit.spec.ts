import { readFileSync } from "node:fs";
import { expect, it } from "vitest";

const sourceBuilds = [
    "src/apps/cli/Dockerfile",
    "src/apps/webapp/Dockerfile",
    "src/apps/webpeer/Dockerfile",
    "test/bench-network/Dockerfile.runner",
];

it.each(sourceBuilds)("includes local package candidates before installing dependencies in %s", (recipe) => {
    const lines = readFileSync(new URL(`../${recipe}`, import.meta.url), "utf8").split(/\r?\n/);
    const install = lines.findIndex((line) => /^RUN npm (?:ci|install)\b/.test(line));
    expect(install).toBeGreaterThanOrEqual(0);
    const beforeInstall = lines.slice(0, install);
    expect(beforeInstall.includes("COPY vendor/ ./vendor/") || beforeInstall.includes("COPY . .")).toBe(true);
});
