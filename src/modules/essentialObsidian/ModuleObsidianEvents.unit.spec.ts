import { describe, it, expect, vi, afterEach } from "vitest";

import { ModuleObsidianEvents } from "./ModuleObsidianEvents";
import { DEFAULT_SETTINGS, REMOTE_COUCHDB } from "@vrtmrz/livesync-commonlib/compat/common/types";
import { reactiveSource } from "octagonal-wheels/dataobject/reactive";
import { promiseWithResolvers } from "octagonal-wheels/promises";
import { LOG_LEVEL_NOTICE } from "octagonal-wheels/common/logger";
import { createLiveSyncEventHub } from "@vrtmrz/livesync-commonlib/context";
import { bailFirstFailureFunction } from "@vrtmrz/livesync-commonlib/compat/services/lib/HandlerUtils";
import { EVENT_DATABASE_RECOVERY_SUSPENSION_REQUESTED } from "@/common/events";
import type { DatabaseUse } from "@vrtmrz/livesync-commonlib/compat/services/base/IService";

type SetupOptions = {
    settings?: Partial<typeof DEFAULT_SETTINGS>;
    hidden: boolean;
    isLastHidden?: boolean;
    hasFocus?: boolean;
    isSuspended?: boolean;
    isReady?: boolean;
    platform?: string;
    // Platform is read via services.API.isMobile(); default desktop (false) so the feature applies.
    isMobile?: boolean;
};

function setup(opts: SetupOptions) {
    const lifecycleMethod = () => {
        const handler = bailFirstFailureFunction<() => Promise<boolean>>();
        return Object.assign(vi.fn(handler), { addHandler: handler.addHandler });
    };
    const events = createLiveSyncEventHub();
    const appLifecycle = {
        isReady: vi.fn(() => opts.isReady ?? true),
        isSuspended: vi.fn(() => opts.isSuspended ?? false),
        onSuspending: lifecycleMethod(),
        onResuming: lifecycleMethod(),
        onResumed: vi.fn(async () => true),
    };
    const fileProcessing = { commitPendingFileEvents: vi.fn(async () => true) };
    const databaseEvents = { onBeforeDatabaseResume: vi.fn(async () => true) };
    let selection: DatabaseUse;
    const switchDatabase = () => {
        const databaseUse: DatabaseUse = {
            isCurrent: () => selection === databaseUse,
            runWhenReady: async (operation) => ({ ready: true, value: await operation() }),
        };
        selection = databaseUse;
    };
    switchDatabase();
    const database = { databaseUse: { hold: vi.fn(), capture: () => selection } };
    const replication = { replicateUnattendedByEvent: vi.fn(async () => undefined) };
    const conflict = { queueCheckForIfOpen: vi.fn(async () => undefined) };
    const boundedRemoteActivityCount = reactiveSource(0);
    const boundedLocalApplicationActivityCount = reactiveSource(0);
    const cleanups: Array<() => void> = [];

    const core = {
        _services: {
            context: { events, isHostActive: () => !activeWindow.document.hidden },
            API: {
                addLog: vi.fn(),
                addCommand: vi.fn(),
                registerWindow: vi.fn(),
                addRibbonIcon: vi.fn(),
                registerProtocolHandler: vi.fn(),
                registerCleanup: vi.fn((cleanup: () => void) => cleanups.push(cleanup)),
                isMobile: vi.fn(() => opts.isMobile ?? false),
                getPlatform: vi.fn(() => opts.platform ?? "obsidian"),
            },
            setting: { saveSettingData: vi.fn(async () => undefined) },
            appLifecycle,
            fileProcessing,
            databaseEvents,
            database,
            replication,
            conflict,
            replicator: { boundedRemoteActivityCount, boundedLocalApplicationActivityCount },
        },
        settings: {
            ...DEFAULT_SETTINGS,
            remoteType: REMOTE_COUCHDB,
            isConfigured: true,
            ...opts.settings,
        },
    } as any;
    Object.defineProperty(core, "services", { get: () => core._services });

    const domEvents = new Map<string, () => void>();
    const plugin = {
        app: { workspace: { on: vi.fn() } },
        registerEvent: vi.fn(),
        registerDomEvent: vi.fn((_target: unknown, type: string, callback: () => void) =>
            domEvents.set(type, callback)
        ),
    };
    const module = new ModuleObsidianEvents(plugin as any, core);
    module.isLastHidden = opts.isLastHidden ?? false;
    module.hasFocus = opts.hasFocus ?? true;

    // The host visibility capability reads the current active document.
    const document = { hidden: opts.hidden };
    vi.stubGlobal("activeDocument", document);
    vi.stubGlobal("activeWindow", { document });

    return {
        module,
        appLifecycle,
        fileProcessing,
        databaseEvents,
        database,
        switchDatabase,
        document,
        domEvents,
        events,
        cleanups,
        replication,
        conflict,
        api: core._services.API,
        boundedRemoteActivityCount,
        boundedLocalApplicationActivityCount,
    };
}

afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
});

describe("iOS database access on document visibility changes", () => {
    it("holds when registered while hidden and checks before the application is ready", async () => {
        vi.useFakeTimers();
        const { module, database, databaseEvents, document, domEvents, fileProcessing, appLifecycle } = setup({
            hidden: true,
            platform: "ios",
            isReady: false,
        });
        module.registerWatchEvents();
        expect(database.databaseUse.hold).toHaveBeenCalledOnce();
        expect(databaseEvents.onBeforeDatabaseResume).not.toHaveBeenCalled();

        document.hidden = false;
        domEvents.get("visibilitychange")!();
        expect(databaseEvents.onBeforeDatabaseResume).toHaveBeenCalledOnce();

        await vi.advanceTimersByTimeAsync(100);
        expect(fileProcessing.commitPendingFileEvents).not.toHaveBeenCalled();
        expect(appLifecycle.onResuming).not.toHaveBeenCalled();
    });

    it("holds on hide and resumes once when both visibility and focus wait for the same check", async () => {
        vi.useFakeTimers();
        const { module, database, databaseEvents, document, domEvents, appLifecycle } = setup({
            hidden: false,
            platform: "ios",
        });
        module.registerWatchEvents();
        domEvents.get("blur")!();
        expect(database.databaseUse.hold).not.toHaveBeenCalled();
        document.hidden = true;
        domEvents.get("visibilitychange")!();
        domEvents.get("visibilitychange")!();
        expect(database.databaseUse.hold).toHaveBeenCalledOnce();
        await vi.advanceTimersByTimeAsync(100);

        const check = promiseWithResolvers<boolean>();
        databaseEvents.onBeforeDatabaseResume.mockReturnValueOnce(check.promise);
        document.hidden = false;
        domEvents.get("visibilitychange")!();
        await vi.advanceTimersByTimeAsync(100);
        domEvents.get("focus")!();
        await vi.advanceTimersByTimeAsync(100);
        expect(databaseEvents.onBeforeDatabaseResume).toHaveBeenCalledOnce();
        expect(appLifecycle.onResuming).not.toHaveBeenCalled();

        check.resolve(true);
        await vi.advanceTimersByTimeAsync(0);
        expect(appLifecycle.onResumed).toHaveBeenCalledOnce();
    });

    it("leaves the Android visibility path on the existing application lifecycle", async () => {
        vi.useFakeTimers();
        const { module, database, databaseEvents, document, domEvents } = setup({
            hidden: true,
            platform: "android-app",
            isReady: false,
        });
        module.registerWatchEvents();
        document.hidden = false;
        domEvents.get("visibilitychange")!();
        await vi.advanceTimersByTimeAsync(100);
        expect(database.databaseUse.hold).not.toHaveBeenCalled();
        expect(databaseEvents.onBeforeDatabaseResume).not.toHaveBeenCalled();
    });

    it.each(["quick", "bounded", "manually suspended", "superseded request"] as const)(
        "handles replication paused by iOS recovery after a %s hide",
        async (mode) => {
            vi.useFakeTimers();
            const {
                module,
                events,
                database,
                switchDatabase,
                document,
                domEvents,
                appLifecycle,
                databaseEvents,
                boundedLocalApplicationActivityCount,
            } = setup({ hidden: false, platform: "ios", isMobile: true, isSuspended: mode === "manually suspended" });
            module.registerWatchEvents();
            if (mode === "bounded") {
                boundedLocalApplicationActivityCount.value = 1;
            }
            document.hidden = true;
            domEvents.get("visibilitychange")!();
            if (mode === "bounded") {
                await vi.advanceTimersByTimeAsync(100);
            }
            expect(appLifecycle.onSuspending).not.toHaveBeenCalled();
            const previousDatabaseUse = database.databaseUse.capture();
            if (mode === "superseded request") {
                switchDatabase();
            }
            databaseEvents.onBeforeDatabaseResume.mockImplementationOnce(async () => {
                events.emitEvent(EVENT_DATABASE_RECOVERY_SUSPENSION_REQUESTED, database.databaseUse.capture());
                if (mode === "superseded request") {
                    events.emitEvent(EVENT_DATABASE_RECOVERY_SUSPENSION_REQUESTED, previousDatabaseUse);
                }
                return await appLifecycle.onSuspending();
            });

            document.hidden = false;
            domEvents.get("visibilitychange")!();
            await vi.advanceTimersByTimeAsync(100);
            domEvents.get("focus")!();
            await vi.advanceTimersByTimeAsync(100);

            expect(appLifecycle.onSuspending).toHaveBeenCalledOnce();
            expect(appLifecycle.onResuming).toHaveBeenCalledTimes(mode === "manually suspended" ? 0 : 1);
            expect(appLifecycle.onResumed).toHaveBeenCalledTimes(mode === "manually suspended" ? 0 : 1);
            if (mode === "quick") {
                document.hidden = true;
                domEvents.get("visibilitychange")!();
                document.hidden = false;
                domEvents.get("visibilitychange")!();
                await module.watchWindowVisibilityAsync();
                expect(appLifecycle.onResuming).toHaveBeenCalledOnce();
            }
        }
    );

    it.each(["settings", "previous database"] as const)(
        "leaves replication suspended on a short hide and return after a suspension for %s",
        async (mode) => {
            const { module, events, database, switchDatabase, appLifecycle, document, domEvents } = setup({
                hidden: false,
                platform: "ios",
            });
            module.registerWatchEvents();

            if (mode === "previous database") {
                events.emitEvent(EVENT_DATABASE_RECOVERY_SUSPENSION_REQUESTED, database.databaseUse.capture());
            }
            await appLifecycle.onSuspending();
            if (mode === "previous database") {
                switchDatabase();
            }
            document.hidden = true;
            domEvents.get("visibilitychange")!();
            document.hidden = false;
            domEvents.get("visibilitychange")!();
            await module.watchWindowVisibilityAsync();

            expect(appLifecycle.onResuming).not.toHaveBeenCalled();
            expect(appLifecycle.onResumed).not.toHaveBeenCalled();
        }
    );

    it("stops receiving recovery suspension requests when the plug-in unloads", async () => {
        const { module, events, database, document, domEvents, cleanups, appLifecycle } = setup({
            hidden: true,
            platform: "ios",
        });
        module.registerWatchEvents();
        for (const cleanup of cleanups) cleanup();

        document.hidden = false;
        domEvents.get("visibilitychange")!();
        events.emitEvent(EVENT_DATABASE_RECOVERY_SUSPENSION_REQUESTED, database.databaseUse.capture());
        await module.watchWindowVisibilityAsync();

        expect(appLifecycle.onResuming).not.toHaveBeenCalled();
        expect(appLifecycle.onResumed).not.toHaveBeenCalled();
    });

    it("suspends again when iOS hides after resumption has already started", async () => {
        vi.useFakeTimers();
        const { module, document, domEvents, appLifecycle } = setup({ hidden: false, platform: "ios", isMobile: true });
        const resuming = promiseWithResolvers<boolean>();
        appLifecycle.onResuming.mockReturnValueOnce(resuming.promise);
        module.registerWatchEvents();

        document.hidden = true;
        domEvents.get("visibilitychange")!();
        await vi.advanceTimersByTimeAsync(100);
        document.hidden = false;
        domEvents.get("visibilitychange")!();
        await vi.advanceTimersByTimeAsync(100);
        expect(appLifecycle.onResuming).toHaveBeenCalledOnce();

        document.hidden = true;
        domEvents.get("visibilitychange")!();
        await vi.advanceTimersByTimeAsync(100);
        expect(appLifecycle.onSuspending).toHaveBeenCalledTimes(2);
        resuming.resolve(true);
        await resuming.promise;
        expect(appLifecycle.onResumed).not.toHaveBeenCalled();
    });
});

describe("watchWindowVisibilityAsync — keepReplicationActiveInBackground", () => {
    it("checks the existing database before committing pending events on foreground return", async () => {
        const { module, databaseEvents, fileProcessing, appLifecycle } = setup({ hidden: false, isLastHidden: true });
        databaseEvents.onBeforeDatabaseResume.mockResolvedValue(false);
        await module.watchWindowVisibilityAsync();
        expect(databaseEvents.onBeforeDatabaseResume).toHaveBeenCalledOnce();
        expect(fileProcessing.commitPendingFileEvents).not.toHaveBeenCalled();
        expect(appLifecycle.onResuming).not.toHaveBeenCalled();
    });

    it("does NOT suspend on hide when enabled in LiveSync mode on the desktop app", async () => {
        const { module, appLifecycle } = setup({
            settings: { keepReplicationActiveInBackground: true, liveSync: true },
            hidden: true,
        });
        await module.watchWindowVisibilityAsync();
        expect(appLifecycle.onSuspending).not.toHaveBeenCalled();
    });

    it("suspends on hide by default (setting off)", async () => {
        const { module, appLifecycle } = setup({
            settings: { keepReplicationActiveInBackground: false, liveSync: true },
            hidden: true,
        });
        await module.watchWindowVisibilityAsync();
        expect(appLifecycle.onSuspending).toHaveBeenCalledTimes(1);
    });

    it("defers desktop suspension while bounded remote activity is running", async () => {
        const { module, appLifecycle, boundedRemoteActivityCount } = setup({
            settings: { keepReplicationActiveInBackground: false, liveSync: false },
            hidden: true,
        });
        boundedRemoteActivityCount.value = 1;

        await module.watchWindowVisibilityAsync();

        expect(appLifecycle.onSuspending).not.toHaveBeenCalled();
    });

    it("suspends a hidden desktop window after the final bounded remote activity ends", async () => {
        const { module, appLifecycle, boundedRemoteActivityCount } = setup({
            settings: { keepReplicationActiveInBackground: false, liveSync: false },
            hidden: true,
        });
        boundedRemoteActivityCount.value = 1;
        await module.watchWindowVisibilityAsync();

        boundedRemoteActivityCount.value = 0;

        await vi.waitFor(() => expect(appLifecycle.onSuspending).toHaveBeenCalledTimes(1));
    });

    it("defers suspension while local document application is active", async () => {
        const { module, appLifecycle, boundedLocalApplicationActivityCount } = setup({
            settings: { keepReplicationActiveInBackground: false, liveSync: false },
            hidden: true,
        });
        boundedLocalApplicationActivityCount.value = 1;

        await module.watchWindowVisibilityAsync();

        expect(appLifecycle.onSuspending).not.toHaveBeenCalled();

        boundedLocalApplicationActivityCount.value = 0;
        await vi.waitFor(() => expect(appLifecycle.onSuspending).toHaveBeenCalledTimes(1));
    });

    it("defers mobile suspension while bounded remote activity is running", async () => {
        const { module, appLifecycle, boundedRemoteActivityCount } = setup({
            settings: { keepReplicationActiveInBackground: false, liveSync: false },
            hidden: true,
            isMobile: true,
        });
        boundedRemoteActivityCount.value = 1;

        await module.watchWindowVisibilityAsync();

        expect(appLifecycle.onSuspending).not.toHaveBeenCalled();

        boundedRemoteActivityCount.value = 0;

        await vi.waitFor(() => expect(appLifecycle.onSuspending).toHaveBeenCalledTimes(1));
    });

    it("records deferred suspension while rebuild file watching is suspended", async () => {
        const { module, appLifecycle, boundedRemoteActivityCount, fileProcessing } = setup({
            settings: { suspendFileWatching: true },
            hidden: true,
        });
        boundedRemoteActivityCount.value = 1;

        await module.watchWindowVisibilityAsync();

        expect(appLifecycle.onSuspending).not.toHaveBeenCalled();
        expect(fileProcessing.commitPendingFileEvents).not.toHaveBeenCalled();

        boundedRemoteActivityCount.value = 0;

        await vi.waitFor(() => expect(appLifecycle.onSuspending).toHaveBeenCalledTimes(1));
    });

    it("resumes after a hidden rebuild finishes and the window becomes visible", async () => {
        const { module, appLifecycle, boundedRemoteActivityCount } = setup({
            settings: { suspendFileWatching: true },
            hidden: true,
        });
        boundedRemoteActivityCount.value = 1;

        await module.watchWindowVisibilityAsync();
        boundedRemoteActivityCount.value = 0;
        await vi.waitFor(() => expect(appLifecycle.onSuspending).toHaveBeenCalledTimes(1));

        (module.settings as typeof DEFAULT_SETTINGS).suspendFileWatching = false;
        (globalThis as any).activeWindow.document.hidden = false;
        await module.watchWindowVisibilityAsync();

        expect(appLifecycle.onResuming).toHaveBeenCalledTimes(1);
        expect(appLifecycle.onResumed).toHaveBeenCalledTimes(1);
    });

    it("does not resume when the window becomes visible before deferred suspension runs", async () => {
        const { module, appLifecycle, boundedRemoteActivityCount } = setup({
            settings: { keepReplicationActiveInBackground: false, liveSync: false },
            hidden: true,
        });
        boundedRemoteActivityCount.value = 1;
        await module.watchWindowVisibilityAsync();

        (globalThis as any).activeWindow.document.hidden = false;
        await module.watchWindowVisibilityAsync();

        expect(appLifecycle.onSuspending).not.toHaveBeenCalled();
        expect(appLifecycle.onResuming).not.toHaveBeenCalled();
        expect(appLifecycle.onResumed).not.toHaveBeenCalled();

        boundedRemoteActivityCount.value = 0;
        await Promise.resolve();
        expect(appLifecycle.onSuspending).not.toHaveBeenCalled();
        expect(appLifecycle.onResuming).not.toHaveBeenCalled();
        expect(appLifecycle.onResumed).not.toHaveBeenCalled();
    });

    it("forces onSuspending before the resume on becoming visible when enabled (LiveSync teardown)", async () => {
        const { module, appLifecycle } = setup({
            settings: { keepReplicationActiveInBackground: true, liveSync: true },
            hidden: false,
            isLastHidden: true, // hidden -> visible transition
        });
        await module.watchWindowVisibilityAsync();
        // Decision-logic only: on visible + enabled + LiveSync the handler calls onSuspending (the
        // forced teardown) before onResuming. The actual stalled-channel replacement is exercised by
        // the manual integration test, not here.
        expect(appLifecycle.onSuspending).toHaveBeenCalledTimes(1);
        expect(appLifecycle.onResuming).toHaveBeenCalledTimes(1);
        expect(appLifecycle.onResumed).toHaveBeenCalledTimes(1);
        expect(appLifecycle.onSuspending.mock.invocationCallOrder[0]).toBeLessThan(
            appLifecycle.onResuming.mock.invocationCallOrder[0]
        );
    });

    it("defers the LiveSync teardown on becoming visible until bounded remote activity ends", async () => {
        const { module, appLifecycle, boundedRemoteActivityCount } = setup({
            settings: { keepReplicationActiveInBackground: true, liveSync: true },
            hidden: false,
            isLastHidden: true,
        });
        boundedRemoteActivityCount.value = 1;

        await module.watchWindowVisibilityAsync();

        expect(appLifecycle.onSuspending).not.toHaveBeenCalled();
        expect(appLifecycle.onResuming).not.toHaveBeenCalled();
        expect(appLifecycle.onResumed).not.toHaveBeenCalled();

        boundedRemoteActivityCount.value = 0;

        await vi.waitFor(() => expect(appLifecycle.onResumed).toHaveBeenCalledTimes(1));
        expect(appLifecycle.onSuspending).toHaveBeenCalledTimes(1);
        expect(appLifecycle.onResuming).toHaveBeenCalledTimes(1);
        expect(appLifecycle.onSuspending.mock.invocationCallOrder[0]).toBeLessThan(
            appLifecycle.onResuming.mock.invocationCallOrder[0]
        );
    });

    it("does not force a teardown on becoming visible by default (setting off)", async () => {
        const { module, appLifecycle } = setup({
            settings: { keepReplicationActiveInBackground: false, liveSync: true },
            hidden: false,
            isLastHidden: true,
        });
        await module.watchWindowVisibilityAsync();
        expect(appLifecycle.onSuspending).not.toHaveBeenCalled();
        expect(appLifecycle.onResumed).toHaveBeenCalledTimes(1);
    });

    it("does not apply in On-Events mode even if the flag is set (no scope leak)", async () => {
        const { module, appLifecycle } = setup({
            settings: {
                keepReplicationActiveInBackground: true,
                liveSync: false,
                periodicReplication: false,
            },
            hidden: true,
        });
        await module.watchWindowVisibilityAsync();
        expect(appLifecycle.onSuspending).toHaveBeenCalledTimes(1);
    });

    it("does NOT suspend on hide when enabled in Periodic mode (the periodic timer also stalls otherwise)", async () => {
        const { module, appLifecycle } = setup({
            settings: {
                keepReplicationActiveInBackground: true,
                liveSync: false,
                periodicReplication: true,
            },
            hidden: true,
        });
        await module.watchWindowVisibilityAsync();
        expect(appLifecycle.onSuspending).not.toHaveBeenCalled();
    });

    it("does NOT force a teardown on becoming visible in Periodic mode (only the continuous channel can stall)", async () => {
        const { module, appLifecycle } = setup({
            settings: {
                keepReplicationActiveInBackground: true,
                liveSync: false,
                periodicReplication: true,
            },
            hidden: false,
            isLastHidden: true,
        });
        await module.watchWindowVisibilityAsync();
        // The teardown is gated on liveSync: a periodic timer doesn't go half-open, so bouncing it
        // on every restore would be needless churn. Resume still runs normally.
        expect(appLifecycle.onSuspending).not.toHaveBeenCalled();
        expect(appLifecycle.onResuming).toHaveBeenCalledTimes(1);
        expect(appLifecycle.onResumed).toHaveBeenCalledTimes(1);
    });

    it("logs a failed pending-file commit and still suspends on hide", async () => {
        const { module, appLifecycle, fileProcessing, api } = setup({
            settings: { keepReplicationActiveInBackground: false, liveSync: true },
            hidden: true,
        });
        fileProcessing.commitPendingFileEvents.mockResolvedValue(false);

        await module.watchWindowVisibilityAsync();

        expect(appLifecycle.onSuspending).toHaveBeenCalledTimes(1);
        expect(api.addLog).toHaveBeenCalledWith(
            expect.stringContaining("Pending file events remain"),
            LOG_LEVEL_NOTICE,
            expect.any(String)
        );
    });

    it("does not apply on mobile even if the flag is set", async () => {
        const { module, appLifecycle } = setup({
            settings: { keepReplicationActiveInBackground: true, liveSync: true },
            hidden: true,
            isMobile: true,
        });
        await module.watchWindowVisibilityAsync();
        expect(appLifecycle.onSuspending).toHaveBeenCalledTimes(1);
    });
});

describe("watchWorkspaceOpenAsync — pending file event commit", () => {
    it("skips replication and conflict checks when pending file events fail to commit", async () => {
        const { module, fileProcessing, replication, conflict } = setup({
            settings: { syncOnFileOpen: true },
            hidden: false,
        });
        fileProcessing.commitPendingFileEvents.mockResolvedValue(false);

        await module.watchWorkspaceOpenAsync({ path: "note.md" } as Parameters<
            typeof module.watchWorkspaceOpenAsync
        >[0]);

        expect(replication.replicateUnattendedByEvent).not.toHaveBeenCalled();
        expect(conflict.queueCheckForIfOpen).not.toHaveBeenCalled();
    });
});
