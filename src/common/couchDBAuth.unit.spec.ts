import { beforeEach, describe, expect, it, vi } from "vitest";
import { generateCredentialObject } from "@vrtmrz/livesync-commonlib/compat/replication/httplib";
import { DEFAULT_SETTINGS } from "@vrtmrz/livesync-commonlib/compat/common/types";
import { requestToCouchDBWithCredentials } from "./utils";

const requestUrl = vi.hoisted(() => vi.fn());
vi.mock("@/deps.ts", () => ({ requestUrl, Platform: {}, TAbstractFile: class {}, normalizePath: String }));

describe("CouchDB configuration requests", () => {
    beforeEach(() => {
        requestUrl.mockClear();
    });

    it.each([
        ["", "", undefined, null],
        ["", "", "Bearer fixture", "Bearer fixture"],
        ["user", "pass", undefined, "Basic dXNlcjpwYXNz"],
    ] as const)("sends the expected authorisation header (case %#)", async (user, password, custom, expected) => {
        const credentials = generateCredentialObject({
            ...DEFAULT_SETTINGS,
            useJWT: false,
            couchDB_USER: user,
            couchDB_PASSWORD: password,
        });
        await requestToCouchDBWithCredentials(
            "https://example.invalid",
            credentials,
            "app://obsidian.md",
            undefined,
            undefined,
            "GET",
            custom ? { Authorization: custom } : {}
        );
        const headers = new Headers(requestUrl.mock.calls[0][0].headers);
        expect(headers.get("origin")).toBe("app://obsidian.md");
        expect(headers.get("authorization")).toBe(expected);
    });
});
