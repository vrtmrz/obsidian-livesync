import type { ObsidianLiveSyncSettings } from "@vrtmrz/livesync-commonlib/compat/common/types";
import type { AppLifecycleService } from "@vrtmrz/livesync-commonlib/compat/services/base/AppLifecycleService";
import type {
    DatabaseReadinessGate,
    IAPIService,
    IAppLifecycleService,
    IDatabaseEventService,
    IFileProcessingService,
} from "@vrtmrz/livesync-commonlib/compat/services/base/IService";
import type { LogFunction } from "@vrtmrz/livesync-commonlib/compat/services/lib/logUtils";
import type { LiveSyncEventHub } from "@vrtmrz/livesync-commonlib/context";
import { LOG_LEVEL_NOTICE } from "octagonal-wheels/common/logger";
import type { ReactiveChangeHandler, ReactiveValue } from "octagonal-wheels/dataobject/reactive";
import { fireAndForget } from "octagonal-wheels/promises";
import { EVENT_DATABASE_RECOVERY_SUSPENSION_REQUESTED } from "@/common/events";
import { holdsDatabaseWhenHidden } from "./databaseConnectionRecovery";
import { DatabaseVisibilityController, type ForegroundResume } from "./obsidianVisibilityLifecycle.databaseVisibility";

type VisibilitySettings = Pick<
    ObsidianLiveSyncSettings,
    "isConfigured" | "suspendFileWatching" | "keepReplicationActiveInBackground" | "liveSync" | "periodicReplication"
>;

/** The services used to coordinate database readiness, file events, and replication on visibility changes. */
export interface ObsidianVisibilityLifecycleServices {
    readonly API: Pick<IAPIService, "getPlatform" | "isMobile" | "registerCleanup">;
    readonly context: {
        readonly events: Pick<LiveSyncEventHub, "onEvent">;
        isHostActive(): boolean;
    };
    readonly setting: { currentSettings(): Readonly<VisibilitySettings> };
    readonly appLifecycle: Pick<IAppLifecycleService, "isReady" | "isSuspended" | "onSuspending" | "onResumed"> & {
        readonly onResuming: IAppLifecycleService["onResuming"] & Pick<AppLifecycleService["onResuming"], "addHandler">;
    };
    readonly database: { readonly readiness: Pick<DatabaseReadinessGate, "hold" | "capture"> };
    readonly databaseEvents: Pick<IDatabaseEventService, "onBeforeDatabaseResume">;
    readonly fileProcessing: Pick<IFileProcessingService, "commitPendingFileEvents">;
}

/** Collaborators provided by the Obsidian event adapter. */
export interface ObsidianVisibilityLifecycleDependencies {
    /** Bounded remote and local application activity that may defer a suspension or restart. */
    readonly boundedActivityCounts: readonly ReactiveValue<number>[];
    /** Schedule the latest check after a burst of visibility and focus changes. */
    readonly scheduleVisibilityCheck: (check: () => Promise<void>) => void;
    readonly log: LogFunction;
}

/** Callbacks for the Obsidian layout-ready event adapter. */
export interface ObsidianVisibilityLifecycle {
    /** Capture the initial visibility after registering the visibility listener. */
    readonly initialiseVisibility: () => void;
    /** Update database admission immediately, then schedule the application lifecycle check. */
    readonly onVisibilityChanged: () => void;
    /** Record focus for the next scheduled application lifecycle check. */
    readonly onFocusChanged: (hasFocus: boolean) => void;
}

type DeferredLifecycle = "suspend-if-hidden" | "restart-continuous-if-visible";

type VisibilityLifecycleContext = ObsidianVisibilityLifecycleDependencies & {
    readonly services: ObsidianVisibilityLifecycleServices;
    readonly databaseVisibility: DatabaseVisibilityController;
    hasFocus: boolean;
    lastHandledHidden: boolean;
    boundedActivityEndHandler?: ReactiveChangeHandler<number>;
    deferredBoundedLifecycle?: DeferredLifecycle;
};

function hasBoundedActivity(context: VisibilityLifecycleContext): boolean {
    return context.boundedActivityCounts.some((count) => count.value > 0);
}

function keepReplicationActiveInBackground({ services }: VisibilityLifecycleContext): boolean {
    const settings = services.setting.currentSettings();
    return (
        settings.keepReplicationActiveInBackground &&
        (settings.liveSync || settings.periodicReplication) &&
        !services.API.isMobile()
    );
}

async function applyDeferredBoundedLifecycle(context: VisibilityLifecycleContext): Promise<void> {
    const deferred = context.deferredBoundedLifecycle;
    context.deferredBoundedLifecycle = undefined;
    const { services } = context;
    const keepActiveInBackground = keepReplicationActiveInBackground(context);
    if (deferred === "suspend-if-hidden" && !services.context.isHostActive()) {
        if (!keepActiveInBackground) {
            await services.appLifecycle.onSuspending();
        }
        return;
    }
    if (
        deferred === "restart-continuous-if-visible" &&
        services.context.isHostActive() &&
        keepActiveInBackground &&
        services.setting.currentSettings().liveSync
    ) {
        await services.appLifecycle.onSuspending();
        await services.appLifecycle.onResuming();
        await services.appLifecycle.onResumed();
    }
}

function deferLifecycleUntilBoundedActivityEnds(context: VisibilityLifecycleContext): void {
    if (context.boundedActivityEndHandler) {
        return;
    }

    const handler = () => {
        if (hasBoundedActivity(context)) {
            return;
        }
        for (const count of context.boundedActivityCounts) {
            count.offChanged(handler);
        }
        context.boundedActivityEndHandler = undefined;
        fireAndForget(() => applyDeferredBoundedLifecycle(context));
    };
    context.boundedActivityEndHandler = handler;
    for (const count of context.boundedActivityCounts) {
        count.onChanged(handler);
    }
}

function updateDatabaseVisibility({ services, databaseVisibility }: VisibilityLifecycleContext): void {
    if (holdsDatabaseWhenHidden(services)) {
        databaseVisibility.update(services.database.readiness, services.databaseEvents);
    }
}

async function suspendWhileHidden(
    context: VisibilityLifecycleContext,
    boundedActivityInProgress: boolean
): Promise<void> {
    if (keepReplicationActiveInBackground(context)) {
        return;
    }

    if (boundedActivityInProgress) {
        context.deferredBoundedLifecycle = "suspend-if-hidden";
        deferLifecycleUntilBoundedActivityEnds(context);
        return;
    }
    await context.services.appLifecycle.onSuspending();
}

async function resumeWhileVisible(
    context: VisibilityLifecycleContext,
    boundedActivityInProgress: boolean,
    databaseResume: Readonly<ForegroundResume> | undefined
): Promise<void> {
    const keepActiveInBackground = keepReplicationActiveInBackground(context);
    if (databaseResume) {
        // The file-event commit has settled. A hide during onResuming can now suspend this transition.
        context.lastHandledHidden = false;
    }
    const { services, databaseVisibility } = context;
    if (services.appLifecycle.isSuspended()) {
        return;
    }

    // Refresh a potentially stalled continuous channel when returning from background replication.
    const restartContinuous = keepActiveInBackground && services.setting.currentSettings().liveSync;
    if (restartContinuous && boundedActivityInProgress) {
        context.deferredBoundedLifecycle = "restart-continuous-if-visible";
        deferLifecycleUntilBoundedActivityEnds(context);
        return;
    }
    if (restartContinuous) {
        await services.appLifecycle.onSuspending();
    }
    await services.appLifecycle.onResuming();
    if (!databaseResume || databaseVisibility.isCurrent(databaseResume)) {
        await services.appLifecycle.onResumed();
    }
}

async function applyVisibilityChange(context: VisibilityLifecycleContext): Promise<void> {
    const { services, databaseVisibility } = context;
    const settings = services.setting.currentSettings();
    if (!settings.isConfigured || !services.appLifecycle.isReady()) {
        return;
    }

    if (settings.suspendFileWatching) {
        if (hasBoundedActivity(context)) {
            const isHidden = !services.context.isHostActive();
            context.lastHandledHidden = isHidden;
            context.deferredBoundedLifecycle = isHidden ? "suspend-if-hidden" : undefined;
            deferLifecycleUntilBoundedActivityEnds(context);
        }
        return;
    }

    const isHidden = !services.context.isHostActive();
    const databaseResume = isHidden ? undefined : databaseVisibility.resume;
    if (databaseResume) {
        const databaseReady = await databaseResume.check;
        // A hide, a replacement, or another handler can invalidate this resume while the check runs.
        if (!databaseReady || !databaseVisibility.canClaim(databaseResume)) {
            return;
        }
    }

    // Recovery can suspend replication during a short hide that the delayed check has not seen.
    const recoverySuspensionRequested = databaseVisibility.hasRecoverySuspension(databaseResume);
    if (!recoverySuspensionRequested) {
        if (context.lastHandledHidden && !context.hasFocus) {
            return;
        }
        if (context.lastHandledHidden === isHidden) {
            return;
        }
    }

    const boundedActivityInProgress = hasBoundedActivity(context);
    if (!isHidden && context.deferredBoundedLifecycle === "suspend-if-hidden") {
        context.deferredBoundedLifecycle = undefined;
        if (boundedActivityInProgress && !recoverySuspensionRequested) {
            context.lastHandledHidden = false;
            return;
        }
    }

    if (databaseResume) {
        databaseVisibility.claim(databaseResume);
    } else {
        context.lastHandledHidden = isHidden;
    }

    if (!isHidden && !databaseResume && !(await services.databaseEvents.onBeforeDatabaseResume())) {
        return;
    }

    const pendingFileEventsCommitted = await services.fileProcessing.commitPendingFileEvents();
    if (databaseResume && !databaseVisibility.isCurrent(databaseResume)) {
        return;
    }
    if (!pendingFileEventsCommitted) {
        context.log(
            "Pending file events remain because their commit did not complete before the window visibility changed.",
            LOG_LEVEL_NOTICE
        );
    }

    if (isHidden) {
        await suspendWhileHidden(context, boundedActivityInProgress);
    } else {
        await resumeWhileVisible(context, boundedActivityInProgress, databaseResume);
    }
}

/**
 * Compose the Obsidian visibility lifecycle at layout ready.
 *
 * The host owns document and window event registration. This feature holds database use
 * on a hide before the delayed check, and awaits the foreground database check and pending
 * file events before requesting replication resumption.
 *
 * @param services Settings and service hooks used by the lifecycle.
 * @param dependencies Activity counts, scheduling, and logging supplied by the host.
 * @returns Callbacks for initial visibility, visibility changes, and focus changes.
 */
export function useObsidianVisibilityLifecycle(
    services: ObsidianVisibilityLifecycleServices,
    dependencies: ObsidianVisibilityLifecycleDependencies
): ObsidianVisibilityLifecycle {
    const databaseVisibility = new DatabaseVisibilityController(() => services.context.isHostActive());
    const context: VisibilityLifecycleContext = {
        ...dependencies,
        services,
        databaseVisibility,
        hasFocus: true,
        lastHandledHidden: false,
    };
    const stopObservingRecoverySuspensions = services.context.events.onEvent(
        EVENT_DATABASE_RECOVERY_SUSPENSION_REQUESTED,
        (selection) => databaseVisibility.recordRecoverySuspension(selection)
    );
    const stopObservingResuming = services.appLifecycle.onResuming.addHandler(() => {
        databaseVisibility.clearRecoverySuspension();
        return Promise.resolve(true);
    }, -100);
    services.API.registerCleanup(() => {
        databaseVisibility.clearRecoverySuspension();
        stopObservingRecoverySuspensions();
        stopObservingResuming();
    });

    const scheduleVisibilityCheck = () => context.scheduleVisibilityCheck(() => applyVisibilityChange(context));
    return {
        initialiseVisibility: () => updateDatabaseVisibility(context),
        onVisibilityChanged: () => {
            updateDatabaseVisibility(context);
            scheduleVisibilityCheck();
        },
        onFocusChanged: (hasFocus) => {
            context.hasFocus = hasFocus;
            scheduleVisibilityCheck();
        },
    };
}
