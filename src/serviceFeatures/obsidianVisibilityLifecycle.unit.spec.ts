import { describe, expect, it, vi } from "vitest";
import { createLiveSyncEventHub } from "@vrtmrz/livesync-commonlib/context";
import type { DatabaseUse } from "@vrtmrz/livesync-commonlib/compat/services/base/IService";
import { bailFirstFailureFunction } from "@vrtmrz/livesync-commonlib/compat/services/lib/HandlerUtils";
import { LOG_LEVEL_NOTICE } from "octagonal-wheels/common/logger";
import { reactiveSource } from "octagonal-wheels/dataobject/reactive";
import { promiseWithResolvers } from "octagonal-wheels/promises";
import { EVENT_DATABASE_RECOVERY_SUSPENSION_REQUESTED } from "@/common/events";
import {
    useObsidianVisibilityLifecycle,
    type ObsidianVisibilityLifecycleServices,
} from "./obsidianVisibilityLifecycle";

type SetupOptions = {
    settings?: Partial<ReturnType<ObsidianVisibilityLifecycleServices["setting"]["currentSettings"]>>;
    hidden?: boolean;
    isSuspended?: boolean;
    isReady?: boolean;
    platform?: string;
    isMobile?: boolean;
};

function setup(options: SetupOptions = {}) {
    const resume = bailFirstFailureFunction<() => Promise<boolean>>();
    const appLifecycle = {
        isReady: vi.fn(() => options.isReady ?? true),
        isSuspended: vi.fn(() => options.isSuspended ?? false),
        onSuspending: vi.fn(async () => true),
        onResuming: Object.assign(vi.fn(resume), { addHandler: vi.fn(resume.addHandler) }),
        onResumed: vi.fn(async () => true),
    };
    const events = createLiveSyncEventHub();
    const fileProcessing = { commitPendingFileEvents: vi.fn(async () => true) };
    const databaseEvents = { onBeforeDatabaseResume: vi.fn(async () => true) };
    let selection: DatabaseUse;
    function switchDatabase() {
        const databaseUse: DatabaseUse = {
            isCurrent: () => selection === databaseUse,
            runWhenReady: async (operation) => ({ ready: true, value: await operation() }),
        };
        selection = databaseUse;
    }
    switchDatabase();
    const database = { readiness: { hold: vi.fn(), capture: vi.fn(() => selection) } };
    const boundedRemoteActivityCount = reactiveSource(0);
    const boundedLocalApplicationActivityCount = reactiveSource(0);
    const cleanups: Array<() => void> = [];
    let hidden = options.hidden ?? false;
    const settings = {
        isConfigured: true,
        suspendFileWatching: false,
        keepReplicationActiveInBackground: false,
        liveSync: false,
        periodicReplication: false,
        ...options.settings,
    };
    const services = {
        API: {
            registerCleanup: vi.fn((cleanup: () => void) => {
                cleanups.push(cleanup);
            }),
            isMobile: vi.fn(() => options.isMobile ?? false),
            getPlatform: vi.fn(() => options.platform ?? "obsidian"),
        },
        context: { events, isHostActive: () => !hidden },
        setting: { currentSettings: () => settings },
        appLifecycle,
        fileProcessing,
        databaseEvents,
        database,
    } satisfies ObsidianVisibilityLifecycleServices;

    const log = vi.fn();
    let scheduledCheck: (() => Promise<void>) | undefined;
    const scheduleVisibilityCheck = vi.fn((check: () => Promise<void>) => {
        scheduledCheck = check;
    });
    const lifecycle = useObsidianVisibilityLifecycle(services, {
        boundedActivityCounts: [boundedRemoteActivityCount, boundedLocalApplicationActivityCount],
        scheduleVisibilityCheck,
        log,
    });
    lifecycle.initialiseVisibility();

    function setHidden(value: boolean) {
        hidden = value;
        lifecycle.onVisibilityChanged();
    }

    function runVisibilityCheck(): Promise<void> {
        const check = scheduledCheck;
        if (!check) throw new Error("No visibility check was scheduled");
        scheduledCheck = undefined;
        return check();
    }

    function changeVisibility(value: boolean): Promise<void> {
        setHidden(value);
        return runVisibilityCheck();
    }

    return {
        setHidden,
        setFocus: lifecycle.onFocusChanged,
        runVisibilityCheck,
        changeVisibility,
        scheduleVisibilityCheck,
        settings,
        appLifecycle,
        fileProcessing,
        databaseEvents,
        database,
        switchDatabase,
        events,
        cleanups,
        log,
        boundedRemoteActivityCount,
        boundedLocalApplicationActivityCount,
    };
}

describe("iOS database access on document visibility changes", () => {
    it("holds when registered while hidden and checks before the application is ready", async () => {
        const { database, databaseEvents, setHidden, runVisibilityCheck, fileProcessing, appLifecycle } = setup({
            hidden: true,
            platform: "ios",
            isReady: false,
        });
        expect(database.readiness.hold).toHaveBeenCalledOnce();
        expect(databaseEvents.onBeforeDatabaseResume).not.toHaveBeenCalled();

        setHidden(false);
        expect(databaseEvents.onBeforeDatabaseResume).toHaveBeenCalledOnce();

        await runVisibilityCheck();
        expect(fileProcessing.commitPendingFileEvents).not.toHaveBeenCalled();
        expect(appLifecycle.onResuming).not.toHaveBeenCalled();
    });

    it("holds immediately and shares one foreground check between visibility and focus", async () => {
        const {
            database,
            databaseEvents,
            setHidden,
            setFocus,
            runVisibilityCheck,
            scheduleVisibilityCheck,
            fileProcessing,
            appLifecycle,
        } = setup({ platform: "ios" });
        setFocus(false);
        expect(database.readiness.hold).not.toHaveBeenCalled();

        setHidden(true);
        setHidden(true);
        expect(database.readiness.hold).toHaveBeenCalledOnce();
        expect(fileProcessing.commitPendingFileEvents).not.toHaveBeenCalled();
        expect(database.readiness.hold.mock.invocationCallOrder[0]).toBeLessThan(
            scheduleVisibilityCheck.mock.invocationCallOrder[1]
        );
        await runVisibilityCheck();

        const check = promiseWithResolvers<boolean>();
        databaseEvents.onBeforeDatabaseResume.mockReturnValueOnce(check.promise);
        fileProcessing.commitPendingFileEvents.mockClear();
        setHidden(false);
        const visibilityCheck = runVisibilityCheck();
        setFocus(true);
        const focusCheck = runVisibilityCheck();
        expect(databaseEvents.onBeforeDatabaseResume).toHaveBeenCalledOnce();
        expect(fileProcessing.commitPendingFileEvents).not.toHaveBeenCalled();
        expect(appLifecycle.onResuming).not.toHaveBeenCalled();

        check.resolve(true);
        await Promise.all([visibilityCheck, focusCheck]);
        expect(fileProcessing.commitPendingFileEvents).toHaveBeenCalledOnce();
        expect(appLifecycle.onResumed).toHaveBeenCalledOnce();
        expect(fileProcessing.commitPendingFileEvents.mock.invocationCallOrder[0]).toBeLessThan(
            appLifecycle.onResuming.mock.invocationCallOrder[0]
        );
        expect(appLifecycle.onResuming.mock.invocationCallOrder[0]).toBeLessThan(
            appLifecycle.onResumed.mock.invocationCallOrder[0]
        );
    });

    it("keeps Android on the readiness-gated application lifecycle", async () => {
        const { database, databaseEvents, changeVisibility } = setup({
            hidden: true,
            platform: "android-app",
            isReady: false,
        });
        await changeVisibility(false);

        expect(database.readiness.hold).not.toHaveBeenCalled();
        expect(databaseEvents.onBeforeDatabaseResume).not.toHaveBeenCalled();
    });

    it.each(["quick", "bounded", "manually suspended", "superseded request"] as const)(
        "handles replication paused by iOS recovery after a %s hide",
        async (mode) => {
            const {
                events,
                database,
                switchDatabase,
                setHidden,
                setFocus,
                runVisibilityCheck,
                appLifecycle,
                databaseEvents,
                boundedLocalApplicationActivityCount,
            } = setup({ platform: "ios", isMobile: true, isSuspended: mode === "manually suspended" });
            if (mode === "bounded") {
                boundedLocalApplicationActivityCount.value = 1;
            }
            setHidden(true);
            if (mode === "bounded") {
                await runVisibilityCheck();
            }
            expect(appLifecycle.onSuspending).not.toHaveBeenCalled();
            const previousDatabaseUse = database.readiness.capture();
            if (mode === "superseded request") {
                switchDatabase();
            }
            databaseEvents.onBeforeDatabaseResume.mockImplementationOnce(async () => {
                events.emitEvent(EVENT_DATABASE_RECOVERY_SUSPENSION_REQUESTED, database.readiness.capture());
                if (mode === "superseded request") {
                    events.emitEvent(EVENT_DATABASE_RECOVERY_SUSPENSION_REQUESTED, previousDatabaseUse);
                }
                return await appLifecycle.onSuspending();
            });

            setHidden(false);
            await runVisibilityCheck();
            setFocus(true);
            await runVisibilityCheck();

            expect(appLifecycle.onSuspending).toHaveBeenCalledOnce();
            expect(appLifecycle.onResuming).toHaveBeenCalledTimes(mode === "manually suspended" ? 0 : 1);
            expect(appLifecycle.onResumed).toHaveBeenCalledTimes(mode === "manually suspended" ? 0 : 1);

            if (mode === "quick") {
                setHidden(true);
                setHidden(false);
                await runVisibilityCheck();
                expect(appLifecycle.onResuming).toHaveBeenCalledOnce();
            }
        }
    );

    it.each(["settings", "previous database"] as const)(
        "leaves replication suspended on a short hide and return after a suspension for %s",
        async (mode) => {
            const { events, database, switchDatabase, appLifecycle, setHidden, runVisibilityCheck } = setup({
                platform: "ios",
            });

            if (mode === "previous database") {
                events.emitEvent(EVENT_DATABASE_RECOVERY_SUSPENSION_REQUESTED, database.readiness.capture());
            }
            await appLifecycle.onSuspending();
            if (mode === "previous database") {
                switchDatabase();
            }
            setHidden(true);
            setHidden(false);
            await runVisibilityCheck();

            expect(appLifecycle.onResuming).not.toHaveBeenCalled();
            expect(appLifecycle.onResumed).not.toHaveBeenCalled();
        }
    );

    it("stops receiving recovery suspension requests during host cleanup", async () => {
        const { events, database, changeVisibility, cleanups, appLifecycle } = setup({
            hidden: true,
            platform: "ios",
        });
        expect(appLifecycle.onResuming.addHandler).toHaveBeenCalledExactlyOnceWith(expect.any(Function), -100);
        expect(cleanups).toHaveLength(1);
        cleanups[0]();

        events.emitEvent(EVENT_DATABASE_RECOVERY_SUSPENSION_REQUESTED, database.readiness.capture());
        await changeVisibility(false);

        expect(appLifecycle.onResuming).not.toHaveBeenCalled();
        expect(appLifecycle.onResumed).not.toHaveBeenCalled();
    });

    it("ignores a foreground resume whose database changes while pending file events commit", async () => {
        const { setHidden, runVisibilityCheck, changeVisibility, fileProcessing, appLifecycle, switchDatabase } = setup(
            { platform: "ios", isMobile: true }
        );
        await changeVisibility(true);

        const started = promiseWithResolvers<void>();
        const committing = promiseWithResolvers<boolean>();
        fileProcessing.commitPendingFileEvents.mockClear();
        fileProcessing.commitPendingFileEvents.mockImplementationOnce(() => {
            started.resolve();
            return committing.promise;
        });
        setHidden(false);
        const resuming = runVisibilityCheck();
        await started.promise;

        switchDatabase();
        committing.resolve(true);
        await resuming;

        expect(fileProcessing.commitPendingFileEvents).toHaveBeenCalledOnce();
        expect(appLifecycle.onResuming).not.toHaveBeenCalled();
        expect(appLifecycle.onResumed).not.toHaveBeenCalled();
    });

    it("discards the active check when iOS hides again before the database check completes", async () => {
        const { setHidden, runVisibilityCheck, changeVisibility, databaseEvents, fileProcessing, appLifecycle } = setup(
            {
                platform: "ios",
                isMobile: true,
            }
        );
        await changeVisibility(true);
        fileProcessing.commitPendingFileEvents.mockClear();

        const check = promiseWithResolvers<boolean>();
        databaseEvents.onBeforeDatabaseResume.mockReturnValueOnce(check.promise);
        setHidden(false);
        const resuming = runVisibilityCheck();
        setHidden(true);
        check.resolve(true);
        await resuming;

        expect(fileProcessing.commitPendingFileEvents).not.toHaveBeenCalled();
        expect(appLifecycle.onResuming).not.toHaveBeenCalled();
    });

    it("suspends again when iOS hides after resumption has already started", async () => {
        const { setHidden, runVisibilityCheck, changeVisibility, appLifecycle } = setup({
            platform: "ios",
            isMobile: true,
        });
        const started = promiseWithResolvers<void>();
        const resume = promiseWithResolvers<boolean>();
        appLifecycle.onResuming.mockImplementationOnce(() => {
            started.resolve();
            return resume.promise;
        });

        await changeVisibility(true);
        setHidden(false);
        const resuming = runVisibilityCheck();
        await started.promise;

        await changeVisibility(true);
        expect(appLifecycle.onSuspending).toHaveBeenCalledTimes(2);
        resume.resolve(true);
        await resuming;
        expect(appLifecycle.onResumed).not.toHaveBeenCalled();
    });
});

describe("Obsidian visibility lifecycle", () => {
    it("requires a successful database check before committing pending events on a desktop foreground return", async () => {
        const { changeVisibility, databaseEvents, fileProcessing, appLifecycle } = setup();
        await changeVisibility(true);
        fileProcessing.commitPendingFileEvents.mockClear();

        databaseEvents.onBeforeDatabaseResume.mockResolvedValue(false);
        await changeVisibility(false);

        expect(databaseEvents.onBeforeDatabaseResume).toHaveBeenCalledOnce();
        expect(fileProcessing.commitPendingFileEvents).not.toHaveBeenCalled();
        expect(appLifecycle.onResuming).not.toHaveBeenCalled();
    });

    it("waits for focus when a visible desktop document has lost focus", async () => {
        const { changeVisibility, setFocus, runVisibilityCheck, databaseEvents, appLifecycle } = setup();
        await changeVisibility(true);
        setFocus(false);
        await changeVisibility(false);

        expect(databaseEvents.onBeforeDatabaseResume).not.toHaveBeenCalled();
        expect(appLifecycle.onResuming).not.toHaveBeenCalled();

        setFocus(true);
        await runVisibilityCheck();
        expect(appLifecycle.onResumed).toHaveBeenCalledOnce();
    });

    it.each([
        { mode: "LiveSync", liveSync: true, periodicReplication: false, restarts: true },
        { mode: "Periodic", liveSync: false, periodicReplication: true, restarts: false },
    ])("keeps desktop $mode active while hidden and restores it on visibility", async (mode) => {
        const { changeVisibility, appLifecycle } = setup({
            settings: {
                keepReplicationActiveInBackground: true,
                liveSync: mode.liveSync,
                periodicReplication: mode.periodicReplication,
            },
        });
        await changeVisibility(true);
        expect(appLifecycle.onSuspending).not.toHaveBeenCalled();

        await changeVisibility(false);
        expect(appLifecycle.onSuspending).toHaveBeenCalledTimes(mode.restarts ? 1 : 0);
        expect(appLifecycle.onResuming).toHaveBeenCalledOnce();
        expect(appLifecycle.onResumed).toHaveBeenCalledOnce();
        if (mode.restarts) {
            expect(appLifecycle.onSuspending.mock.invocationCallOrder[0]).toBeLessThan(
                appLifecycle.onResuming.mock.invocationCallOrder[0]
            );
        }
    });

    it.each([
        { mode: "default LiveSync", liveSync: true, keepReplicationActiveInBackground: false, isMobile: false },
        { mode: "desktop On-Events", liveSync: false, keepReplicationActiveInBackground: true, isMobile: false },
        { mode: "mobile LiveSync", liveSync: true, keepReplicationActiveInBackground: true, isMobile: true },
    ])("suspends $mode while hidden and resumes without a desktop LiveSync restart", async (mode) => {
        const { changeVisibility, appLifecycle } = setup({
            settings: {
                liveSync: mode.liveSync,
                keepReplicationActiveInBackground: mode.keepReplicationActiveInBackground,
            },
            isMobile: mode.isMobile,
        });
        await changeVisibility(true);
        expect(appLifecycle.onSuspending).toHaveBeenCalledOnce();

        await changeVisibility(false);
        expect(appLifecycle.onSuspending).toHaveBeenCalledOnce();
        expect(appLifecycle.onResumed).toHaveBeenCalledOnce();
    });

    it.each([
        { activity: "remote", isMobile: false },
        { activity: "local", isMobile: false },
        { activity: "remote", isMobile: true },
    ])("defers suspension for $activity activity on a host with isMobile=$isMobile", async (mode) => {
        const { changeVisibility, appLifecycle, boundedRemoteActivityCount, boundedLocalApplicationActivityCount } =
            setup({ isMobile: mode.isMobile });
        const count = mode.activity === "local" ? boundedLocalApplicationActivityCount : boundedRemoteActivityCount;
        const changed = vi.spyOn(count, "onChanged");
        const removed = vi.spyOn(count, "offChanged");
        count.value = 1;

        await changeVisibility(true);
        expect(appLifecycle.onSuspending).not.toHaveBeenCalled();
        expect(changed).toHaveBeenCalledOnce();

        count.value = 0;
        await vi.waitFor(() => expect(appLifecycle.onSuspending).toHaveBeenCalledOnce());
        expect(removed).toHaveBeenCalledExactlyOnceWith(changed.mock.calls[0][0]);
    });

    it("defers suspension with file watching suspended and resumes when the window becomes visible after a rebuild", async () => {
        const { changeVisibility, settings, appLifecycle, boundedRemoteActivityCount, fileProcessing } = setup({
            settings: { suspendFileWatching: true },
        });
        boundedRemoteActivityCount.value = 1;
        await changeVisibility(true);
        expect(appLifecycle.onSuspending).not.toHaveBeenCalled();
        expect(fileProcessing.commitPendingFileEvents).not.toHaveBeenCalled();

        boundedRemoteActivityCount.value = 0;
        await vi.waitFor(() => expect(appLifecycle.onSuspending).toHaveBeenCalledOnce());

        settings.suspendFileWatching = false;
        await changeVisibility(false);
        expect(appLifecycle.onResuming).toHaveBeenCalledOnce();
        expect(appLifecycle.onResumed).toHaveBeenCalledOnce();
    });

    it("cancels a deferred suspension when desktop background replication is enabled while work drains", async () => {
        const { changeVisibility, settings, appLifecycle, boundedRemoteActivityCount } = setup({
            settings: { liveSync: true },
        });
        const stopObserving = vi.spyOn(boundedRemoteActivityCount, "offChanged");
        boundedRemoteActivityCount.value = 1;

        await changeVisibility(true);
        settings.keepReplicationActiveInBackground = true;
        boundedRemoteActivityCount.value = 0;

        await vi.waitFor(() => expect(stopObserving).toHaveBeenCalledOnce());
        expect(appLifecycle.onSuspending).not.toHaveBeenCalled();
    });

    it("shares one activity subscription while a rebuild pauses file watching", async () => {
        const {
            changeVisibility,
            setFocus,
            runVisibilityCheck,
            appLifecycle,
            fileProcessing,
            boundedRemoteActivityCount,
            boundedLocalApplicationActivityCount,
        } = setup({ settings: { suspendFileWatching: true } });
        const observe = vi.spyOn(boundedRemoteActivityCount, "onChanged");
        const stopObserving = vi.spyOn(boundedRemoteActivityCount, "offChanged");
        boundedRemoteActivityCount.value = 1;
        boundedLocalApplicationActivityCount.value = 1;

        await changeVisibility(true);
        setFocus(false);
        await runVisibilityCheck();
        expect(observe).toHaveBeenCalledOnce();

        boundedRemoteActivityCount.value = 0;
        expect(stopObserving).not.toHaveBeenCalled();
        expect(appLifecycle.onSuspending).not.toHaveBeenCalled();

        await changeVisibility(false);
        boundedLocalApplicationActivityCount.value = 0;
        await vi.waitFor(() => expect(stopObserving).toHaveBeenCalledOnce());
        await changeVisibility(false);

        expect(appLifecycle.onSuspending).not.toHaveBeenCalled();
        expect(appLifecycle.onResuming).not.toHaveBeenCalled();
        expect(fileProcessing.commitPendingFileEvents).not.toHaveBeenCalled();
    });

    it("cancels a deferred suspension if the window becomes visible while bounded work is still active", async () => {
        const { changeVisibility, appLifecycle, boundedRemoteActivityCount } = setup();
        const activityEnded = promiseWithResolvers<void>();
        const remove = boundedRemoteActivityCount.offChanged;
        vi.spyOn(boundedRemoteActivityCount, "offChanged").mockImplementation((handler) => {
            remove(handler);
            activityEnded.resolve();
        });
        boundedRemoteActivityCount.value = 1;
        await changeVisibility(true);
        await changeVisibility(false);
        expect(appLifecycle.onResumed).not.toHaveBeenCalled();

        boundedRemoteActivityCount.value = 0;
        await activityEnded.promise;
        expect(appLifecycle.onSuspending).not.toHaveBeenCalled();
        expect(appLifecycle.onResuming).not.toHaveBeenCalled();
        expect(appLifecycle.onResumed).not.toHaveBeenCalled();
    });

    it("defers the desktop LiveSync restart on becoming visible until bounded activity ends", async () => {
        const { changeVisibility, appLifecycle, boundedRemoteActivityCount } = setup({
            settings: { keepReplicationActiveInBackground: true, liveSync: true },
        });

        await changeVisibility(true);
        boundedRemoteActivityCount.value = 1;
        await changeVisibility(false);
        expect(appLifecycle.onSuspending).not.toHaveBeenCalled();
        expect(appLifecycle.onResuming).not.toHaveBeenCalled();
        expect(appLifecycle.onResumed).not.toHaveBeenCalled();

        boundedRemoteActivityCount.value = 0;
        await vi.waitFor(() => expect(appLifecycle.onResumed).toHaveBeenCalledOnce());
        expect(appLifecycle.onSuspending).toHaveBeenCalledOnce();
        expect(appLifecycle.onResuming).toHaveBeenCalledOnce();
        expect(appLifecycle.onSuspending.mock.invocationCallOrder[0]).toBeLessThan(
            appLifecycle.onResuming.mock.invocationCallOrder[0]
        );
    });

    it("logs a failed pending-file commit and still suspends on hide", async () => {
        const { changeVisibility, appLifecycle, fileProcessing, log } = setup();
        fileProcessing.commitPendingFileEvents.mockResolvedValue(false);

        await changeVisibility(true);

        expect(appLifecycle.onSuspending).toHaveBeenCalledOnce();
        expect(log).toHaveBeenCalledExactlyOnceWith(
            expect.stringContaining("Pending file events remain"),
            LOG_LEVEL_NOTICE
        );
    });
});
