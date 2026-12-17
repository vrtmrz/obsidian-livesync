import { DEFAULT_SETTINGS } from "@vrtmrz/livesync-commonlib/compat/common/types";
import { describe, expect, it, vi } from "vitest";
import {
    canProceedWithCouchDB,
    confirmCouchDBConnection,
    isValidCouchDBServerURL,
    probeCouchDBConnection,
} from "./couchDBConnectionProbe";

describe("CouchDB setup connection policy", () => {
    it.each([
        [false, "connect to an existing database"],
        [true, "create or connect to a database"],
    ] as const)("%s can %s through an owned connection probe", async (createIfMissing, _description) => {
        const check = vi.fn(async () => ({ ok: true as const }));
        const dispose = vi.fn(async () => undefined);
        const probe = { check, getStatus: vi.fn(), dispose };

        await expect(probeCouchDBConnection(probe, createIfMissing)).resolves.toEqual({ ok: true });

        expect(check).toHaveBeenCalledWith({ createIfMissing, showResult: false });
        expect(dispose).toHaveBeenCalledOnce();
    });

    it("returns a connection error and still disposes the probe", async () => {
        const dispose = vi.fn(async () => undefined);
        const probe = {
            check: vi.fn(async () => ({ ok: false as const, reason: "database does not exist" })),
            getStatus: vi.fn(),
            dispose,
        };

        await expect(probeCouchDBConnection(probe, false)).resolves.toEqual({
            ok: false,
            reason: "database does not exist",
        });
        expect(dispose).toHaveBeenCalledOnce();
    });

    it.each([
        ["https://couch.example", true],
        ["http://127.0.0.1:5984", true],
        ["ftp://couch.example", false],
        ["couch.example", false],
        ["https://", false],
    ])("validates the saved server URL %s", (value, expected) => {
        expect(isValidCouchDBServerURL(value)).toBe(expected);
    });
});

describe("CouchDB setup credentials", () => {
    const settings = {
        ...DEFAULT_SETTINGS,
        couchDB_URI: "https://example.invalid",
        couchDB_DBNAME: "vault",
        couchDB_USER: "",
        couchDB_PASSWORD: "",
        useJWT: false,
    };

    it.each(["yes", "no"] as const)("requires an explicit yes when credentials are omitted (%s)", async (answer) => {
        const askYesNoDialog = vi.fn(async () => answer);
        expect(await confirmCouchDBConnection(settings, { askYesNoDialog })).toBe(answer === "yes");
        expect(askYesNoDialog).toHaveBeenCalledOnce();
        expect(askYesNoDialog).toHaveBeenCalledWith(
            expect.stringContaining("without a CouchDB username and password"),
            expect.objectContaining({ defaultOption: "No" })
        );
    });

    it.each([{ couchDB_USER: "user", couchDB_PASSWORD: "pass" }, { useJWT: true }])(
        "skips the confirmation for configured authentication %o",
        async (overrides) => {
            const askYesNoDialog = vi.fn();
            expect(await confirmCouchDBConnection({ ...settings, ...overrides }, { askYesNoDialog })).toBe(true);
            expect(askYesNoDialog).not.toHaveBeenCalled();
        }
    );

    it("accepts omitted credentials and complete Basic credentials", () => {
        expect(canProceedWithCouchDB(settings)).toBe(true);
        expect(canProceedWithCouchDB({ ...settings, couchDB_USER: "user", couchDB_PASSWORD: "pass" })).toBe(true);
    });

    it("requires a non-blank JWT key even when both credential fields are filled", () => {
        const jwt = { ...settings, couchDB_USER: "user", couchDB_PASSWORD: "pass", useJWT: true };
        expect(canProceedWithCouchDB({ ...jwt, jwtKey: " " })).toBe(false);
        expect(canProceedWithCouchDB({ ...jwt, jwtKey: "test-key" })).toBe(true);
    });

    it.each([
        { couchDB_USER: "user" },
        { couchDB_PASSWORD: "pass" },
        { couchDB_USER: " " },
        { couchDB_URI: "" },
        { couchDB_DBNAME: "" },
        { useJWT: true, jwtKey: "" },
    ])("rejects incomplete settings %o", (overrides) => {
        expect(canProceedWithCouchDB({ ...settings, ...overrides })).toBe(false);
    });
});
