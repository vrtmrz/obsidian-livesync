import { DEFAULT_SETTINGS } from "@vrtmrz/livesync-commonlib/compat/common/types";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { $msg } from "@/common/translation";
import { checkConfig } from "./couchDBChecks";

const requestUrl = vi.hoisted(() => vi.fn());
vi.mock("@/deps.ts", () => ({ requestUrl, Platform: {}, TAbstractFile: class {}, normalizePath: String }));

describe("Check server requirements", () => {
    const settings = {
        ...DEFAULT_SETTINGS,
        couchDB_URI: "https://example.invalid",
        couchDB_USER: "",
        couchDB_PASSWORD: "",
        useJWT: false,
    };

    beforeEach(() => {
        vi.stubGlobal("location", { origin: "app://obsidian.md" });
        vi.stubGlobal("origin", "app://obsidian.md");
        requestUrl.mockClear().mockImplementation(({ headers }) => ({
            json: {},
            headers: { server: "CouchDB/3.5.0", "access-control-allow-origin": headers.origin },
        }));
    });
    afterEach(() => {
        vi.unstubAllGlobals();
    });

    it("sends a JWT for the configuration request and each origin check", async () => {
        await checkConfig({
            ...settings,
            useJWT: true,
            jwtAlgorithm: "HS256",
            jwtKey: btoa("synthetic-secret-key-0123456789"),
            jwtKid: "test",
            jwtSub: "test-user",
            jwtExpDuration: 5,
        });

        expect(requestUrl).toHaveBeenCalledTimes(4);
        for (const [request] of requestUrl.mock.calls) {
            expect(request.url).toBe("https://example.invalid/_node/_local/_config");
            expect(new Headers(request.headers).get("authorization")).toMatch(/^Bearer [\w-]+\.[\w-]+\.[\w-]+$/);
        }
    });

    it("preserves proxy authentication without inferring admin privileges from a blank username", async () => {
        const results = await checkConfig({ ...settings, couchDB_CustomHeaders: "Authorization: Bearer proxy" });

        expect(requestUrl).toHaveBeenCalledTimes(4);
        for (const [request] of requestUrl.mock.calls) {
            expect(new Headers(request.headers).get("authorization")).toBe("Bearer proxy");
        }
        const messages = results.map(({ message }) => message);
        expect(messages).not.toContain($msg("obsidianLiveSyncSettingTab.warnNoAdmin"));
        expect(messages).not.toContain($msg("obsidianLiveSyncSettingTab.okAdminPrivileges"));
    });

    it.each([
        "app://obsidian.md, capacitor://localhost, http://localhost",
        "app://obsidian.md \t\v\f, \t\v\fcapacitor://localhost,http://localhost",
        "https://example.com, *",
    ])("accepts %j as the CORS origins", async (origins) => {
        requestUrl.mockReturnValue({ json: { cors: { origins } }, headers: {} });

        const messages = (await checkConfig(settings)).map(({ message }) => message);

        expect(messages).toContain($msg("obsidianLiveSyncSettingTab.okCorsOrigins"));
    });

    it.each([
        [
            "https://example.com, app://obsidian.md",
            "https://example.com,app://obsidian.md,capacitor://localhost,http://localhost",
        ],
        [
            "app://obsidian.md,\u00a0capacitor://localhost,\u00a0http://localhost",
            "app://obsidian.md,capacitor://localhost,http://localhost",
        ],
    ])("reports %j as the CORS origins and proposes %j", async (origins, expectedValue) => {
        requestUrl.mockReturnValue({ json: { cors: { origins } }, headers: {} });

        expect(await checkConfig(settings)).toContainEqual(
            expect.objectContaining({ result: "error", settingKey: "cors/origins", expectedValue })
        );
    });
});
