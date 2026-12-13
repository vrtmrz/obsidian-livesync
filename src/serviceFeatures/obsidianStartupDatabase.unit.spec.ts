import { describe, expect, it, vi } from "vitest";
import { registerObsidianDatabaseOpen } from "./obsidianStartupDatabase";

vi.mock("@/common/translation", () => ({
    $msg: (message: string) => message,
}));

describe("Obsidian start-up database", () => {
    it.each([
        { ready: false, unloaded: false, accepted: true, expected: true, opens: 1 },
        { ready: false, unloaded: false, accepted: false, expected: false, opens: 1 },
        { ready: true, unloaded: false, accepted: false, expected: true, opens: 0 },
        { ready: false, unloaded: true, accepted: true, expected: false, opens: 0 },
    ])(
        "checks the ordinary database at layout priority 25: %o",
        async ({ ready, unloaded, accepted, expected, opens }) => {
            const onLayoutReady = { addHandler: vi.fn<(handler: () => Promise<boolean>, priority: number) => void>() };
            const openDatabase = vi.fn(async () => accepted);
            const services = {
                database: {
                    openDatabase,
                    isDatabaseReady: () => ready,
                    readiness: { capture: () => ({ isCurrent: () => true }) },
                },
                databaseEvents: {},
                replicator: {},
                control: { hasUnloaded: () => unloaded },
                appLifecycle: { onLayoutReady },
            };
            registerObsidianDatabaseOpen({ services } as never);
            expect(onLayoutReady.addHandler).toHaveBeenCalledWith(expect.any(Function), 25);
            const [onOrdinaryOpen] = onLayoutReady.addHandler.mock.calls[0];
            await expect(onOrdinaryOpen()).resolves.toBe(expected);
            if (opens === 1) {
                expect(openDatabase).toHaveBeenCalledExactlyOnceWith();
            } else {
                expect(openDatabase).not.toHaveBeenCalled();
            }
        }
    );

    it.each(["current", "retired", "unloaded", "unconfigured", "retired during SCRAM"])(
        "reports a rejected open only while its configured selection is current (%s)",
        async (outcome) => {
            let current = true;
            let unloaded = false;
            const onLayoutReady = { addHandler: vi.fn<(handler: () => Promise<boolean>, priority: number) => void>() };
            const state = { isConfigured: outcome !== "unconfigured", localDatabaseIdentity: "vault-db|pouch-1" };
            const applyPartial = vi.fn(async (patch: object) => {
                Object.assign(state, patch);
                if (outcome === "retired during SCRAM") {
                    current = false;
                }
            });
            const askSelectStringDialogue = vi.fn(async () => "Close and stay paused");
            const services = {
                API: { addLog: vi.fn() },
                UI: { confirm: { askSelectStringDialogue } },
                setting: { currentSettings: () => state, applyPartial },
                database: {
                    isDatabaseReady: () => false,
                    openDatabase: vi.fn(async () => {
                        await Promise.resolve();
                        current = outcome !== "retired";
                        unloaded = outcome === "unloaded";
                        throw new Error("Pouch constructor failed");
                    }),
                    readiness: { capture: () => ({ isCurrent: () => current }) },
                },
                databaseEvents: {},
                replicator: {},
                control: { hasUnloaded: () => unloaded },
                appLifecycle: { onLayoutReady, performRestart: vi.fn() },
            };
            registerObsidianDatabaseOpen({ services } as never);
            const [onOrdinaryOpen] = onLayoutReady.addHandler.mock.calls[0];
            await expect(onOrdinaryOpen()).resolves.toBe(false);

            if (outcome !== "current") {
                expect(applyPartial).toHaveBeenCalledTimes(outcome === "retired during SCRAM" ? 1 : 0);
                expect(askSelectStringDialogue).not.toHaveBeenCalled();
                expect(services.appLifecycle.performRestart).not.toHaveBeenCalled();
                return;
            }
            expect(state).toMatchObject({
                localDatabaseIdentity: "vault-db|pouch-1",
                suspendFileWatching: true,
                suspendParseReplicationResult: true,
            });
            expect(applyPartial).toHaveBeenCalledBefore(askSelectStringDialogue);
            expect(askSelectStringDialogue).toHaveBeenCalledExactlyOnceWith(
                expect.stringContaining("Generate full report"),
                ["Close and stay paused", "Restart Obsidian"],
                { title: "Could not start the local database", defaultAction: "Close and stay paused" }
            );
        }
    );
});
