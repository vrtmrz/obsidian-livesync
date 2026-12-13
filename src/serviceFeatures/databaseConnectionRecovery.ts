import type { NecessaryServices } from "@vrtmrz/livesync-commonlib/compat/interfaces/ServiceModule";
import type { LiveSyncLocalDB } from "@vrtmrz/livesync-commonlib/compat/pouchdb/LiveSyncLocalDB";
import type { DatabaseUse } from "@vrtmrz/livesync-commonlib/compat/services/base/IService";
import { LOG_LEVEL_NOTICE, LOG_LEVEL_VERBOSE } from "octagonal-wheels/common/logger";
import { createInstanceLogFunction } from "@vrtmrz/livesync-commonlib/compat/services/lib/logUtils";
import { EVENT_DATABASE_RECOVERY_SUSPENSION_REQUESTED } from "@/common/events";
import { $msg } from "@/common/translation";
import { reportLocalDatabaseOpenFailure } from "./localDatabaseIdentity";

type RecoveryHost = NecessaryServices<
    "API" | "UI" | "database" | "databaseEvents" | "appLifecycle" | "fileProcessing" | "replicator" | "setting",
    never
>;

type RecoveryAttempt = {
    readonly selection: DatabaseUse;
    readonly resumeReplication: boolean;
    readonly databaseOnly: boolean;
    readonly isCurrent: () => boolean;
};

export interface DatabaseRecoveryDispatch {
    pauseDispatch(): Promise<void>;
    resumeDispatch(): void;
}

/** Whether this host holds database access while hidden. */
export function holdsDatabaseWhenHidden(host: { API: Pick<RecoveryHost["services"]["API"], "getPlatform"> }): boolean {
    return host.API.getPlatform() === "ios";
}

/** Mutable state and the host capabilities owned by one recovery composition. */
export interface DatabaseConnectionRecoveryContext {
    readonly services: RecoveryHost["services"];
    readonly dispatch: DatabaseRecoveryDispatch;
    /** Host activity phase for recovery work; readiness and explicit suspension have separate owners. */
    readonly isHostActive: () => boolean;
    readonly log: ReturnType<typeof createInstanceLogFunction>;
    running: Promise<boolean> | undefined;
    lostDatabase: LiveSyncLocalDB | undefined;
    attemptedSinceResume: boolean;
    stopping: boolean;
    paused: boolean;
    recoveryFailed: boolean;
}

/** Create the state and dependencies shared by one set of registered recovery handlers. */
export function createDatabaseConnectionRecoveryContext(
    host: RecoveryHost,
    dispatch: DatabaseRecoveryDispatch,
    isHostActive: () => boolean
): DatabaseConnectionRecoveryContext {
    const { services } = host;
    return {
        services,
        dispatch,
        isHostActive,
        log: createInstanceLogFunction("SF:DatabaseConnectionRecovery", services.API),
        running: undefined,
        lostDatabase: undefined,
        attemptedSinceResume: false,
        stopping: false,
        paused: false,
        recoveryFailed: false,
    };
}

function reportFailure(context: DatabaseConnectionRecoveryContext, error?: unknown): false {
    context.recoveryFailed = true;
    const log = context.log;
    log(
        $msg("Local database access could not be restored. Please restart Obsidian to check the database again."),
        LOG_LEVEL_NOTICE
    );
    if (error) {
        log(error, LOG_LEVEL_VERBOSE);
    }
    return false;
}

/** Resume dispatch and retained file work before allowing replication lifecycle handlers to resume. */
async function resumePendingWork(
    context: DatabaseConnectionRecoveryContext,
    attempt: RecoveryAttempt
): Promise<boolean> {
    if (!attempt.isCurrent()) {
        return false;
    }
    context.lostDatabase = undefined;
    if (attempt.databaseOnly) {
        return true;
    }
    context.paused = false;
    context.dispatch.resumeDispatch();
    const committed = await context.services.fileProcessing.commitPendingFileEvents();
    if (!attempt.isCurrent()) {
        return false;
    }
    if (!committed) {
        context.paused = true;
        await context.dispatch.pauseDispatch();
        return attempt.isCurrent() && reportFailure(context);
    }
    if (!(await context.services.databaseEvents.onAfterDatabaseRecovery())) {
        return attempt.isCurrent() && reportFailure(context);
    }
    if (!attempt.isCurrent()) {
        return false;
    }
    if (attempt.resumeReplication && context.isHostActive() && !context.services.appLifecycle.isSuspended()) {
        await context.services.appLifecycle.onResuming();
        if (attempt.isCurrent()) {
            await context.services.appLifecycle.onResumed();
        }
    }
    return attempt.isCurrent();
}

/** Read the current connection, then pause, drain, and replace only a failed current owner. */
async function ensureDatabaseConnection(
    context: DatabaseConnectionRecoveryContext,
    attempt: RecoveryAttempt
): Promise<boolean> {
    const { services } = context;
    const log = context.log;
    if (
        !attempt.isCurrent() ||
        context.recoveryFailed ||
        (!attempt.databaseOnly && !services.appLifecycle.isReady()) ||
        !services.setting.currentSettings().isConfigured
    ) {
        return false;
    }
    const selected = services.database.localDatabaseDirect;
    if (!selected || (!selected.isReady && selected !== context.lostDatabase)) {
        return false;
    }
    if (selected === context.lostDatabase) {
        return await replaceLostDatabase(context, selected, attempt);
    }
    let readable: boolean;
    try {
        readable = await services.database.canReadCurrentDatabaseInfo();
    } catch (error) {
        if (!attempt.isCurrent() || services.database.localDatabaseDirect !== selected) {
            return false;
        }
        log(error, LOG_LEVEL_VERBOSE);
        context.lostDatabase = selected;
        return await replaceLostDatabase(context, selected, attempt);
    }
    if (!readable || !attempt.isCurrent()) {
        return false;
    }
    if (attempt.databaseOnly) {
        return true;
    }
    if (context.paused) {
        return await resumePendingWork(context, attempt);
    }
    // A failed transaction can settle while its connection remains usable. Publish that
    // availability so retained work can use its existing allowance without replacing the Pouch.
    if (context.isHostActive() && !(await services.databaseEvents.onAfterDatabaseRecovery())) {
        return attempt.isCurrent() && reportFailure(context);
    }
    return attempt.isCurrent();
}

/** Pause and drain only a failed owned connection before its existing serialised replacement. */
async function replaceLostDatabase(
    context: DatabaseConnectionRecoveryContext,
    selected: LiveSyncLocalDB,
    attempt: RecoveryAttempt
): Promise<boolean> {
    const { services } = context;
    // Invalidate readiness without clearing application readiness: foreground events still need to run.
    selected.isReady = false;
    selected.stopReads();
    if (!attempt.databaseOnly && !(await pauseForReplacement(context, attempt))) {
        return false;
    }
    if (!attempt.isCurrent() || !context.isHostActive()) {
        return false;
    }
    if (context.attemptedSinceResume) {
        return reportFailure(context);
    }
    context.attemptedSinceResume = true;

    let reopened: boolean;
    try {
        reopened = await services.database.reopenDatabase(selected, {
            prepareForRecovery: !attempt.databaseOnly,
            isCurrent: attempt.isCurrent,
        });
    } catch (error) {
        const isCurrent = () => attempt.isCurrent() && attempt.selection.isCurrent();
        if (isCurrent()) {
            context.recoveryFailed = true;
            await reportLocalDatabaseOpenFailure({ services }, error, isCurrent);
        }
        return false;
    }
    if (!attempt.isCurrent()) {
        return false;
    }
    if (!reopened) {
        // An explicit lifecycle transition may have won the owner lock. Never close its replacement.
        if (
            services.database.localDatabaseDirect !== selected &&
            (await services.database.canReadCurrentDatabaseInfo())
        ) {
            return await resumePendingWork(context, attempt);
        }
        return attempt.isCurrent() && reportFailure(context);
    }
    return await resumePendingWork(context, attempt);
}

async function pauseForReplacement(context: DatabaseConnectionRecoveryContext, attempt: RecoveryAttempt) {
    const { appLifecycle, replicator } = context.services;
    context.paused = true;
    const dispatchedWork = context.dispatch.pauseDispatch();
    if (holdsDatabaseWhenHidden(context.services)) {
        context.services.context.events.emitEvent(EVENT_DATABASE_RECOVERY_SUSPENSION_REQUESTED, attempt.selection);
    }
    const suspended = await appLifecycle.onSuspending();
    const retired = attempt.isCurrent() && (await replicator.onCloseActiveReplication());
    await dispatchedWork;
    if (!attempt.isCurrent()) {
        return false;
    }
    return (suspended && retired) || reportFailure(context);
}

/** Share an in-flight inspection and recovery attempt between simultaneous error and resume signals. */
export function requestDatabaseConnectionRecovery(
    context: DatabaseConnectionRecoveryContext,
    resumeReplication: boolean,
    isCurrentUseCheck?: () => boolean
): Promise<boolean> {
    if (context.running) {
        return context.running;
    }
    const attempt: RecoveryAttempt = {
        selection: context.services.database.readiness.capture(),
        resumeReplication,
        // Start-up flushes file events after its first Vault scan. That scan needs only the physical connection here.
        databaseOnly: isCurrentUseCheck !== undefined && !context.services.appLifecycle.isReady(),
        isCurrent: () => !context.stopping && (isCurrentUseCheck?.() ?? true),
    };
    const operation = ensureDatabaseConnection(context, attempt).catch(
        (error) => attempt.isCurrent() && reportFailure(context, error)
    );
    context.running = operation;
    void operation.finally(() => {
        if (context.running === operation) {
            context.running = undefined;
        }
    });
    return operation;
}

function resetRecoveryAttempt(context: DatabaseConnectionRecoveryContext): void {
    context.attemptedSinceResume = false;
    // Retry a lost connection on the next foreground. A failure replaying retained work still requires a restart.
    if (context.lostDatabase) {
        context.recoveryFailed = false;
    }
}

function requestDatabaseUseCheck(context: DatabaseConnectionRecoveryContext, source: "foreground" | "operation") {
    return context.services.database.readiness.resume(async (isCurrent) => {
        // A later foreground may need its own probe while obsolete recovery is still draining.
        // Let that work settle before sharing connection replacement or dispatch state again.
        if (context.running) {
            await context.running;
        }
        const isCurrentForeground = () => isCurrent() && context.isHostActive();
        if (context.stopping || !isCurrentForeground()) {
            return false;
        }
        if (source === "foreground") {
            resetRecoveryAttempt(context);
        }
        return await requestDatabaseConnectionRecovery(context, source === "operation", isCurrentForeground);
    });
}

function handleBeforeDatabaseResume(context: DatabaseConnectionRecoveryContext): Promise<boolean> {
    if (holdsDatabaseWhenHidden(context.services)) {
        return requestDatabaseUseCheck(context, "foreground");
    }
    if (!context.running) {
        resetRecoveryAttempt(context);
    }
    return requestDatabaseConnectionRecovery(context, false);
}

async function handleLocalDatabaseError(
    context: DatabaseConnectionRecoveryContext,
    selected: LiveSyncLocalDB
): Promise<boolean> {
    if (context.stopping || selected !== context.services.database.localDatabaseDirect) {
        return true;
    }
    if (holdsDatabaseWhenHidden(context.services)) {
        if (!context.isHostActive()) {
            context.services.database.readiness.hold();
            return false;
        }
        return await requestDatabaseUseCheck(context, "operation");
    }
    return await requestDatabaseConnectionRecovery(context, true);
}

function handleBeforeUnload(context: DatabaseConnectionRecoveryContext): Promise<boolean> {
    context.stopping = true;
    if (holdsDatabaseWhenHidden(context.services)) {
        context.services.database.readiness.stop();
    }
    // Existing shutdown flush must be allowed to settle and retain failed operations.
    if (context.paused) {
        context.dispatch.resumeDispatch();
    }
    return Promise.resolve(true);
}

/** Compose connection recovery only for hosts which keep accepting file events while dispatch is held. */
export function useDatabaseConnectionRecovery(
    host: RecoveryHost,
    dispatch: DatabaseRecoveryDispatch,
    isHostActive: () => boolean
): void {
    const context = createDatabaseConnectionRecoveryContext(host, dispatch, isHostActive);
    const { services } = context;

    services.databaseEvents.onBeforeDatabaseResume.addHandler(() => handleBeforeDatabaseResume(context));
    services.database.onLocalDatabaseError.addHandler((selected) => handleLocalDatabaseError(context, selected));
    services.appLifecycle.onBeforeUnload.addHandler(() => handleBeforeUnload(context), -100);
}
