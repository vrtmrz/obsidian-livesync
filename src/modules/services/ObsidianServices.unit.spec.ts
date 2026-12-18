import { promiseWithResolvers } from "octagonal-wheels/promises";
import { describe, expect, it, vi } from "vitest";
import { REMOTE_COUCHDB, REMOTE_MINIO, REMOTE_P2P } from "@vrtmrz/livesync-commonlib/compat/common/types";
import type { ReflectionTarget } from "@vrtmrz/livesync-commonlib/replication";
import type { StartupScanPolicy } from "@vrtmrz/livesync-commonlib/compat/services/base/ControlService";
import {
    ObsidianControlService,
    ObsidianReplicationService,
    ObsidianReplicatorService,
    shouldAllowSleepDuringSynchronisation,
} from "./ObsidianServices";

function handler() {
    return { addHandler: vi.fn() };
}

describe("ObsidianReplicatorService", () => {
    it.each([
        { general: false, desktop: false, mobile: false, expected: false },
        { general: false, desktop: true, mobile: false, expected: true },
        { general: false, desktop: true, mobile: true, expected: false },
        { general: true, desktop: false, mobile: false, expected: true },
        { general: true, desktop: false, mobile: true, expected: true },
    ])("applies the sleep preference policy: $general/$desktop/$mobile", ({ general, desktop, mobile, expected }) => {
        expect(
            shouldAllowSleepDuringSynchronisation(
                {
                    allowSleepDuringSynchronisation: general,
                    allowSleepDuringSynchronisationOnDesktop: desktop,
                },
                mobile
            )
        ).toBe(expected);
    });

    it("tracks local application activity without extending remote activity", async () => {
        const activity = promiseWithResolvers<void>();
        const service = new ObsidianReplicatorService(
            { events: {}, translate: String } as never,
            {
                settingService: {
                    onRealiseSetting: handler(),
                    currentSettings: () => ({
                        allowSleepDuringSynchronisation: false,
                        allowSleepDuringSynchronisationOnDesktop: false,
                    }),
                },
                appLifecycleService: {
                    onSuspending: handler(),
                    onUnload: handler(),
                    getUnresolvedMessages: handler(),
                },
                databaseEventService: {
                    onResetDatabase: handler(),
                    onDatabaseInitialisation: handler(),
                    onDatabaseInitialised: handler(),
                    onDatabaseHasReady: handler(),
                },
                activityRunner: { run: vi.fn(async (task: () => Promise<void>) => await task()) },
                isMobile: () => false,
            } as never
        );

        const running = service.runBoundedLocalApplicationActivity(() => activity.promise);

        expect(service.boundedLocalApplicationActivityCount.value).toBe(1);
        expect(service.boundedRemoteActivityCount.value).toBe(0);

        activity.resolve();
        await running;

        expect(service.boundedLocalApplicationActivityCount.value).toBe(0);
        expect(service.boundedRemoteActivityCount.value).toBe(0);
    });

    it("allows desktop sleep throughout bounded synchronisation activity when configured", async () => {
        const runWithWakeLock = vi.fn(async (task: () => Promise<void>) => await task());
        const service = new ObsidianReplicatorService(
            { events: {}, translate: String } as never,
            {
                settingService: {
                    onRealiseSetting: handler(),
                    currentSettings: () => ({
                        allowSleepDuringSynchronisation: false,
                        allowSleepDuringSynchronisationOnDesktop: true,
                    }),
                },
                appLifecycleService: {
                    onSuspending: handler(),
                    onUnload: handler(),
                    getUnresolvedMessages: handler(),
                },
                databaseEventService: {
                    onResetDatabase: handler(),
                    onDatabaseInitialisation: handler(),
                    onDatabaseInitialised: handler(),
                    onDatabaseHasReady: handler(),
                },
                activityRunner: { run: runWithWakeLock },
                isMobile: () => false,
            } as never
        );

        await service.runBoundedRemoteActivity(async () => undefined);
        await service.runBoundedLocalApplicationActivity(async () => undefined);

        expect(runWithWakeLock).not.toHaveBeenCalled();
    });
});

describe("Obsidian start-up scan", () => {
    const target = { documentId: "pending.md", revision: "1-pending" } as ReflectionTarget;
    const failure = new Error("Content unavailable");

    function createControl(initialiseDatabase: ReturnType<typeof vi.fn>, onFileReflectionFailed = vi.fn()) {
        const settings = { strictContentCheckOnStartup: false };
        const control = new ObsidianControlService(
            {} as never,
            {
                appLifecycleService: { onLoaded: handler() },
                settingService: { currentSettings: () => settings },
                APIService: { addLog: vi.fn() },
                databaseEventService: { initialiseDatabase },
                replicationService: { onFileReflectionFailed },
            } as never
        );
        return { control, settings };
    }

    it("reads the current content-check setting each time the scan is prepared", async () => {
        const initialiseDatabase = vi.fn(async () => true);
        const { control, settings } = createControl(initialiseDatabase);
        for (const strict of [false, true]) {
            settings.strictContentCheckOnStartup = strict;
            await control.prepareDatabaseForStartup();
            expect(initialiseDatabase).toHaveBeenLastCalledWith(false, false, false, true, {
                strictContentCheck: strict,
                onReflectionFailed: expect.any(Function),
                onOfflineDeletionLimitExceeded: expect.any(Function),
            });
        }
    });

    it.each(["accepted", "declined", "rejected"] as const)("awaits failure registration when %s", async (outcome) => {
        const registered = promiseWithResolvers<boolean>();
        const onFileReflectionFailed = vi.fn(() => registered.promise);
        const initialiseDatabase = vi.fn(async (_show, _reopen, _ignore, _continue, options: StartupScanPolicy) => {
            await options.onReflectionFailed!(target, failure);
            return "completed-with-file-failures";
        });
        const { control } = createControl(initialiseDatabase, onFileReflectionFailed);
        const completed = vi.fn();
        const preparation = control.prepareDatabaseForStartup().then(completed);
        await vi.waitFor(() => expect(onFileReflectionFailed).toHaveBeenCalledExactlyOnceWith(target, failure));
        expect(completed).not.toHaveBeenCalled();
        if (outcome === "rejected") {
            const error = new Error("Registration failed");
            const rejection = expect(preparation).rejects.toBe(error);
            registered.reject(error);
            await rejection;
            expect(completed).not.toHaveBeenCalled();
            return;
        }
        registered.resolve(outcome === "accepted");
        await preparation;
        expect(completed).toHaveBeenCalledExactlyOnceWith("completed-with-file-failures");
    });
});

describe("Obsidian reflection recovery", () => {
    it.each([
        [1, REMOTE_COUCHDB, true, false, false],
        [0, REMOTE_COUCHDB, true, true, true],
        [0, REMOTE_COUCHDB, false, true, false],
        [0, REMOTE_MINIO, true, true, false],
        [0, REMOTE_P2P, true, true, false],
    ] as const)(
        "checks the age limit %s, remote %s, and online reads %s",
        (limit, remoteType, online, local, remote) => {
            const current = {
                maxMTimeForReflectEvents: limit,
                remoteType,
                readChunksOnline: online,
            };
            const replication = new ObsidianReplicationService(
                { events: {} } as never,
                {
                    APIService: { addLog: vi.fn() },
                    appLifecycleService: { getUnresolvedMessages: handler() },
                    settingService: {
                        currentSettings: () => current,
                    },
                } as never
            );
            const policy = replication.reflectionRecovery;
            expect(policy).not.toBe(replication);
            expect(replication.reflectionRecovery).toBe(policy);
            expect(policy.canRetainFailedReflection()).toBe(local);
            expect(policy.canRetryResource("local-database")).toBe(local);
            expect(policy.canRetryResource("remote")).toBe(remote);

            current.maxMTimeForReflectEvents = 0;
            current.readChunksOnline = true;
            expect(policy.canRetainFailedReflection()).toBe(true);
            expect(policy.canRetryResource("local-database")).toBe(true);
            expect(policy.canRetryResource("remote")).toBe(remoteType === REMOTE_COUCHDB);

            current.maxMTimeForReflectEvents = 1;
            expect(policy.canRetainFailedReflection()).toBe(false);
            expect(policy.canRetryResource("local-database")).toBe(false);
            expect(policy.canRetryResource("remote")).toBe(false);
            expect(replication.reflectionRecovery).toBe(policy);
        }
    );
});

describe("Obsidian review of offline deletions at start-up", () => {
    const KEEP = "Keep Self-hosted LiveSync stopped";
    const RECORD = "Record the deletions this once";
    const paths = Array.from({ length: 12 }, (_, i) => `Folder/note-${i + 1}.md`);
    type ScanOptions = {
        ignoreOfflineDeletionLimit?: boolean;
        confirmedOfflineDeletions?: ReadonlySet<string>;
        onOfflineDeletionLimitExceeded?: (report: { paths: string[]; limit: number }) => void;
    };

    /** A control service whose scan stops, as the offline scanner does, until every missing path is confirmed. */
    function createControl(answer: string | false) {
        const initialiseDatabase = vi.fn(async (_show, _reopen, _ignore, _continue, options: ScanOptions) => {
            if (paths.every((path) => options.confirmedOfflineDeletions?.has(path))) return true;
            options.onOfflineDeletionLimitExceeded?.({ paths: [...paths], limit: 10 });
            return false;
        });
        const askSelectStringDialogue = vi.fn(async (_message: string, _buttons: string[], _options: object) => answer);
        const control = new ObsidianControlService(
            {} as never,
            {
                appLifecycleService: { onLoaded: handler() },
                settingService: { currentSettings: () => ({ strictContentCheckOnStartup: false }) },
                APIService: { addLog: vi.fn(), confirm: { askSelectStringDialogue } },
                databaseEventService: { initialiseDatabase },
                replicationService: { onFileReflectionFailed: vi.fn() },
            } as never
        );
        const confirmed = () =>
            initialiseDatabase.mock.calls.map(([, , , , options]) => [...(options.confirmedOfflineDeletions ?? [])]);
        return { control, initialiseDatabase, askSelectStringDialogue, confirmed };
    }

    it.each([
        ["chooses to keep it stopped", KEEP],
        ["dismisses the dialogue", false],
    ] as const)("stays stopped when the person %s", async (_name, answer) => {
        const { control, askSelectStringDialogue, confirmed } = createControl(answer);

        await expect(control.prepareDatabaseForStartup()).resolves.toBe(false);

        expect(askSelectStringDialogue).toHaveBeenCalledOnce();
        expect(confirmed()).toEqual([[]]);
    });

    it("asks in a dialogue which names the paths, and keeps Self-hosted LiveSync stopped by default", async () => {
        const { control, askSelectStringDialogue } = createControl(KEEP);

        await control.prepareDatabaseForStartup();

        const [message, buttons, options] = askSelectStringDialogue.mock.calls[0];
        expect(message).toContain("12 files are in the local database but missing from this Vault.");
        expect(message).toContain("> - `Folder/note-12.md`");
        expect(buttons).toEqual([KEEP, RECORD]);
        expect(options).toEqual({ defaultAction: KEEP, title: "Many files are missing from this Vault" });
    });

    it("gives the scan which follows the answer the paths which the person confirmed", async () => {
        const { control, askSelectStringDialogue, confirmed } = createControl(RECORD);

        await expect(control.prepareDatabaseForStartup()).resolves.toBe(true);

        // The first scan stopped. The scan after the answer records the paths which the dialogue showed.
        expect(askSelectStringDialogue).toHaveBeenCalledOnce();
        expect(confirmed()).toEqual([[], paths]);
    });
});
