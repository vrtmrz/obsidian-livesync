import { LOG_LEVEL_VERBOSE, REMOTE_COUCHDB } from "@vrtmrz/livesync-commonlib/compat/common/types";
import type { ObsidianLiveSyncSettings } from "@vrtmrz/livesync-commonlib/compat/common/types";
import {
    createServiceFeature,
    type NecessaryServices,
} from "@vrtmrz/livesync-commonlib/compat/interfaces/ServiceModule";
import type { ChunkCandidateResult, DiagnosticDatabaseSource } from "@vrtmrz/livesync-commonlib/diagnostics";
import { createInstanceLogFunction } from "@vrtmrz/livesync-commonlib/compat/services/lib/logUtils";
import { GC_MAX_COLLECTION_CANDIDATES, type CouchDBGcManagement } from "@vrtmrz/livesync-commonlib/replication";
import type { LiveSyncCouchDBReplicator } from "@vrtmrz/livesync-commonlib/compat/replication/couchdb/LiveSyncReplicator";
import type { AgreementReportInspectionOptions } from "./inspectAgreementReports";
import { createHistoryPinService } from "./historyPinService";
import {
    createLocalDeviceRecording,
    LIVE_SUMMARY_INTERVAL_MS,
    localDatabaseId,
    type LocalRecordingSession,
    type PreparedDeviceObservations,
} from "./localDeviceRecording";

import {
    createDeviceSummaryExchange,
    type DeviceSyncReadmissionScope,
    type ObservedDeviceSummaries,
    type VerifiedReadmissionPublication,
} from "./deviceSyncSummaries";
import { getCouchDBReplicatorConfigurationIdentity } from "@/common/core/replication/configurationIdentity";
import {
    blockedGcReview,
    createManagementReview,
    hasTrustedCollectionProjection,
    markManagementSourceChanged,
    readCandidateRevisions,
    readLocalLiveLeafReferences,
    type GcDeletion,
    sameDiagnosticSourcePosition,
    sameGcDeletions,
    confirmedCandidateIntersection,
    sameIds,
    sameMemberBindings,
    sameSummaryOwners,
} from "./managementReview";

export type { DeviceSyncReadmissionScope, VerifiedReadmissionPublication } from "./deviceSyncSummaries";
export {
    type CoordinatedGcBlocker,
    type CoordinatedGcBlockerCode,
    type CoordinatedGcManagementView,
    type CoordinatedGcReview,
    type CoordinatedGcStatus,
} from "./managementView";
import {
    createCoordinatedGcManagementView,
    type CoordinatedGcReview,
    type CoordinatedGcStatus,
} from "./managementView";

type PreparationHost = NecessaryServices<
    | "database"
    | "databaseEvents"
    | "replicator"
    | "replication"
    | "setting"
    | "config"
    | "appLifecycle"
    | "keyValueDB"
    | "path"
    | "API",
    never
>;

export type { PreparedDeviceObservations } from "./localDeviceRecording";

export interface DeviceSyncPreparationView {
    readonly management: import("./managementView").CoordinatedGcManagementView;
    getBackgroundPreparationEnabled(): Promise<boolean>;
    setBackgroundPreparationEnabled(enabled: boolean): Promise<void>;
    clearHistoryPins(): Promise<void>;
    getPrepared(): PreparedDeviceObservations | undefined;
    /** Apply the admitted publication floor to that device's latest observation. */
    getObservedSummaries(admitted?: VerifiedReadmissionPublication): ObservedDeviceSummaries | undefined;
    /** The management caller supplies the durable applied GC generation of the identified local database. */
    publishForReadmission(scope: DeviceSyncReadmissionScope): Promise<VerifiedReadmissionPublication | undefined>;
    /** Inspect this configured CouchDB remote. Pending local work requires independent evidence from its owners. */
    inspectRemoteCandidates(
        options?: Pick<AgreementReportInspectionOptions, "range" | "signal" | "readPendingReferences">
    ): Promise<ChunkCandidateResult>;
}

type ApplicationCouchDBGcManagement = CouchDBGcManagement &
    Pick<LiveSyncCouchDBReplicator, "withDeviceSyncSummaryStore">;

function hasCouchDBGcManagement(value: unknown): value is ApplicationCouchDBGcManagement {
    if (typeof value !== "object" || value === null) {
        return false;
    }
    const methods = value as Record<string, unknown>;
    return [
        "enrolCouchDBGc",
        "withDeviceSyncSummaryStore",
        "collectCouchDBGcBatch",
        "resumeCouchDBGcBatch",
        "cancelCouchDBGcBatch",
        "releaseCouchDBGcRecovery",
    ].every((name) => typeof methods[name] === "function");
}

export const useCoordinatedGC = createServiceFeature(({ services }: PreparationHost): DeviceSyncPreparationView => {
    const log = createInstanceLogFunction("SF:CoordinatedGC", services.API);
    const logVerbose = (message: string) => log(message, LOG_LEVEL_VERBOSE);
    const historyPins = createHistoryPinService(services.keyValueDB, () => services.setting.currentSettings());
    const recording = createLocalDeviceRecording(services, historyPins, {
        retired() {
            summaries.retire();
            historyPins.retire();
        },
        backgroundRetired: () => summaries.retireBackground(),
        beforeReplication: () => summaries.request(),
        liveConnected: () => summaries.request(),
        liveChanged: () => summaries.request(LIVE_SUMMARY_INTERVAL_MS),
        log: logVerbose,
    });
    const summaries = createDeviceSummaryExchange(
        recording.getPrepared,
        () => services.setting.currentSettings(),
        services.replicator,
        services.keyValueDB,
        logVerbose,
        historyPins
    );
    recording.installHooks();
    const { assertActive } = recording;

    async function withDiagnosticSource<T>(
        active: LocalRecordingSession,
        signal: AbortSignal | undefined,
        use: (source: DiagnosticDatabaseSource, databaseId: string, settings: ObsidianLiveSyncSettings) => Promise<T>
    ): Promise<T> {
        assertActive(active);
        const [{ createCouchDBDiagnosticSource }, databaseId] = await Promise.all([
            import("@vrtmrz/livesync-commonlib/diagnostics"),
            localDatabaseId(active.owner),
        ]);
        assertActive(active);
        const settings = { ...services.setting.currentSettings() };
        const source = createCouchDBDiagnosticSource({
            settings,
            signal,
            fetch: (request, init) =>
                settings.useRequestAPI
                    ? services.API.nativeFetch(request, init)
                    : services.API.webCompatFetch(request, init),
        });
        try {
            assertActive(active);
            return await use(source, databaseId, settings);
        } finally {
            await source.close();
        }
    }

    async function inspectManagement(
        active: LocalRecordingSession,
        expectedSettingsIdentity: string,
        expectedLockedRunId?: string,
        confirmedCandidates?: readonly GcDeletion[]
    ): Promise<CoordinatedGcReview> {
        const databaseId = await localDatabaseId(active.owner);
        return await withDiagnosticSource(active, undefined, async (source, currentDatabaseId, settings) => {
            if (
                databaseId !== currentDatabaseId ||
                getCouchDBReplicatorConfigurationIdentity(settings) !== expectedSettingsIdentity
            ) {
                throw new Error(
                    "The configured remote or local database changed during Garbage Collection inspection."
                );
            }
            const sourcePosition = await source.info();
            const inspection = await summaries.inspectRemote(
                {
                    source,
                    plannedCollection: true,
                    readMissingRevisionReferences: (id, rev) => recording.readRevisionReferences(active, id, rev),
                    async readPendingReferences(scope) {
                        assertActive(active);
                        const observed = await readLocalLiveLeafReferences(active.owner, scope, () =>
                            assertActive(active)
                        );
                        if ((await localDatabaseId(active.owner)) !== currentDatabaseId) {
                            throw new Error("The local database changed during Garbage Collection inspection.");
                        }
                        assertActive(active);
                        return [observed];
                    },
                },
                currentDatabaseId,
                () => assertActive(active)
            );
            assertActive(active);
            const planned = inspection.planned;
            const ids = hasTrustedCollectionProjection(planned)
                ? planned.projectableCandidateIds
                      .filter(
                          (id) => !confirmedCandidates || confirmedCandidates.some((candidate) => candidate.id === id)
                      )
                      .slice(0, GC_MAX_COLLECTION_CANDIDATES)
                : [];
            const { candidates, failedIds } = await readCandidateRevisions(source, ids);
            const currentSourcePosition = await source.info();
            assertActive(active);
            const stableInspection = sameDiagnosticSourcePosition(sourcePosition, currentSourcePosition)
                ? inspection
                : markManagementSourceChanged(inspection);
            return createManagementReview(
                stableInspection,
                currentDatabaseId,
                stableInspection.planned ? candidates : [],
                stableInspection.planned ? failedIds : [],
                expectedLockedRunId,
                confirmedCandidates !== undefined
            );
        });
    }

    async function withCouchDBGcManagement<T>(
        settings: ObsidianLiveSyncSettings,
        use: (management: ApplicationCouchDBGcManagement) => Promise<T>
    ): Promise<T> {
        const admitted = await services.replicator.runWithActiveReplicatorContext(async (context) => {
            if (
                context.provider.kind !== REMOTE_COUCHDB ||
                context.provider.configurationIdentity(settings) !== context.configurationIdentity
            ) {
                throw new Error("The active Replicator does not match this CouchDB configuration.");
            }
            const replicator = context.replicator;
            if (!hasCouchDBGcManagement(replicator)) {
                throw new Error("This CouchDB Replicator does not support coordinated Garbage Collection.");
            }
            const value = await services.replicator.runBoundedRemoteActivity(() => use(replicator));
            return { value };
        });
        if (admitted === undefined) {
            throw new Error("The active CouchDB Replicator is unavailable for Garbage Collection management.");
        }
        return admitted.value;
    }

    services.replication.onCouchDBGcApplied?.addHandler(async (scope) => {
        const active = recording.currentSession();
        if (!active) {
            return true;
        }
        try {
            if ((await localDatabaseId(active.owner)) !== scope.databaseId) {
                return true;
            }
            await summaries.acknowledgeAppliedGeneration(
                scope,
                () => assertActive(active),
                () => recording.openVerifiedPrefix(active)
            );
        } catch {
            logVerbose("The applied GC generation could not be published to the remote.");
        }
        return true;
    });

    const management = createCoordinatedGcManagementView({
        async readStatus(): Promise<CoordinatedGcStatus> {
            const settings = services.setting.currentSettings();
            const active = recording.currentSession();
            if (
                !settings.isConfigured ||
                settings.remoteType !== REMOTE_COUCHDB ||
                !active ||
                !recording.isActive(active)
            ) {
                return { kind: "unavailable" };
            }
            const status = await summaries.readAgreementStatus(() => assertActive(active));
            if (!status) {
                return { kind: "unavailable" };
            }
            return { kind: "available", ...status };
        },
        async inspect() {
            const settings = services.setting.currentSettings();
            const active = recording.currentSession();
            if (!settings.isConfigured || settings.remoteType !== REMOTE_COUCHDB) {
                const localId = active
                    ? await localDatabaseId(active.owner).catch((): undefined => undefined)
                    : undefined;
                return {
                    review: blockedGcReview("unconfigured", localId),
                    context: {
                        localDatabaseId: localId ?? "",
                        session: active ?? {},
                        settingsFingerprint: getCouchDBReplicatorConfigurationIdentity(settings),
                    },
                };
            }
            if (!active || !recording.isActive(active)) {
                return {
                    review: blockedGcReview("source-unavailable"),
                    context: {
                        localDatabaseId: "",
                        session: {},
                        settingsFingerprint: getCouchDBReplicatorConfigurationIdentity(settings),
                    },
                };
            }

            const settingsFingerprint = getCouchDBReplicatorConfigurationIdentity(settings);
            try {
                assertActive(active);
                const databaseId = await localDatabaseId(active.owner);
                await withCouchDBGcManagement(settings, () => Promise.resolve(true));
                const review = await inspectManagement(active, settingsFingerprint);
                return {
                    review,
                    context: {
                        localDatabaseId: databaseId,
                        session: active,
                        settingsFingerprint,
                    },
                };
            } catch {
                const localId = await localDatabaseId(active.owner).catch((): undefined => undefined);
                return {
                    review: blockedGcReview("source-unavailable", localId),
                    context: {
                        localDatabaseId: localId ?? "",
                        session: active,
                        settingsFingerprint,
                    },
                };
            }
        },
        async currentContext(expected) {
            const active = recording.currentSession();
            const settings = services.setting.currentSettings();
            if (
                !active ||
                !settings.isConfigured ||
                settings.remoteType !== REMOTE_COUCHDB ||
                !recording.isActive(active) ||
                getCouchDBReplicatorConfigurationIdentity(settings) !== expected.settingsFingerprint
            ) {
                return;
            }
            const settingsFingerprint = getCouchDBReplicatorConfigurationIdentity(settings);
            try {
                assertActive(active);
                const databaseId = await localDatabaseId(active.owner);
                const admitted = await services.replicator.runWithActiveReplicatorContext((context) => {
                    const replicator = context.replicator;
                    if (
                        context.provider.kind !== REMOTE_COUCHDB ||
                        context.provider.configurationIdentity(settings) !== context.configurationIdentity ||
                        !hasCouchDBGcManagement(replicator)
                    ) {
                        return;
                    }
                    return { localDatabaseId: databaseId, session: active, settingsFingerprint };
                });
                return admitted;
            } catch {
                return;
            }
        },
        async enrol() {
            const settings = { ...services.setting.currentSettings() };
            const active = recording.currentSession();
            if (!settings.isConfigured || settings.remoteType !== REMOTE_COUCHDB || !active) {
                throw new Error("A configured active CouchDB Replicator is required to enrol this device.");
            }
            assertActive(active);
            return await withCouchDBGcManagement(settings, (replicator) => replicator.enrolCouchDBGc(settings));
        },
        async collect(request, context, selection) {
            const settings = { ...services.setting.currentSettings() };
            const active = context.session as LocalRecordingSession;
            const reviewedRemoteId = selection.scope?.remoteId;
            if (
                !settings.isConfigured ||
                settings.remoteType !== REMOTE_COUCHDB ||
                !recording.isActive(active) ||
                !reviewedRemoteId ||
                getCouchDBReplicatorConfigurationIdentity(settings) !== context.settingsFingerprint ||
                (await localDatabaseId(active.owner)) !== context.localDatabaseId
            ) {
                throw new Error("The configured CouchDB remote changed before collection.");
            }
            assertActive(active);
            return await withCouchDBGcManagement(settings, async (replicator) => {
                const remoteId = await replicator.withDeviceSyncSummaryStore(settings, (summary) =>
                    Promise.resolve(summary.remoteId)
                );
                if (!remoteId || remoteId !== reviewedRemoteId) {
                    throw new Error("The physical CouchDB database changed after the Garbage Collection review.");
                }
                return await replicator.collectCouchDBGcBatch(settings, request);
            });
        },
        async resume(request) {
            const settings = { ...services.setting.currentSettings() };
            if (!settings.isConfigured || settings.remoteType !== REMOTE_COUCHDB) {
                throw new Error("The configured CouchDB remote changed before recovery.");
            }
            return await withCouchDBGcManagement(settings, (replicator) =>
                replicator.resumeCouchDBGcBatch(settings, request)
            );
        },
        async cancel(request) {
            const settings = { ...services.setting.currentSettings() };
            if (!settings.isConfigured || settings.remoteType !== REMOTE_COUCHDB) {
                throw new Error("The configured CouchDB remote changed before cancellation.");
            }
            return await withCouchDBGcManagement(settings, (replicator) =>
                replicator.cancelCouchDBGcBatch(settings, request)
            );
        },
        async release() {
            const settings = { ...services.setting.currentSettings() };
            if (!settings.isConfigured || settings.remoteType !== REMOTE_COUCHDB) {
                throw new Error("The configured CouchDB remote changed before recovery release.");
            }
            return await withCouchDBGcManagement(settings, (replicator) =>
                replicator.releaseCouchDBGcRecovery(settings)
            );
        },
        async recheckCandidates(plan, confirmed) {
            const active = recording.currentSession();
            const settings = services.setting.currentSettings();
            if (
                !active ||
                !settings.isConfigured ||
                settings.remoteType !== REMOTE_COUCHDB ||
                !recording.isActive(active)
            ) {
                return new Set<string>();
            }
            try {
                assertActive(active);
                const latest = await inspectManagement(
                    active,
                    getCouchDBReplicatorConfigurationIdentity(settings),
                    plan.runId,
                    plan.candidates
                );
                const locked = latest.scope?.control;
                if (
                    !latest.scope ||
                    !locked ||
                    (locked.state !== "preparing" && locked.state !== "reconciling") ||
                    locked.runId !== plan.runId ||
                    locked.owner !== plan.owner.deviceId ||
                    plan.remoteId !== latest.scope.remoteId ||
                    plan.owner.deviceId !== latest.scope.observerDeviceId ||
                    plan.owner.databaseId !== latest.localDatabaseId ||
                    locked.completedGeneration !== plan.precedingGeneration ||
                    !sameMemberBindings(plan.members, latest.scope.members) ||
                    !latest.scope.membershipVerified ||
                    !sameMemberBindings(latest.members, plan.members)
                ) {
                    return new Set<string>();
                }
                if (
                    confirmed &&
                    (confirmed.scope?.remoteId !== plan.remoteId ||
                        confirmed.scope.controlRevision !== plan.controlRevision ||
                        confirmed.localDatabaseId !== plan.owner.databaseId ||
                        (confirmed.scope.control?.completedGeneration ?? 0) !== plan.precedingGeneration ||
                        !sameMemberBindings(confirmed.scope.members, plan.members) ||
                        !sameIds(confirmed.scope.deviceIds, latest.scope.deviceIds) ||
                        !sameSummaryOwners(confirmed.scope.owners, latest.scope.owners) ||
                        !sameGcDeletions(confirmed.candidates, plan.candidates))
                ) {
                    return new Set<string>();
                }
                const unexpectedBlockers = latest.blockers.filter(
                    ({ code }) => code !== "retention-unknown" || latest.kind !== "provisional"
                );
                const recheckedCandidates = confirmedCandidateIntersection(plan.candidates, latest.candidates);
                if (
                    unexpectedBlockers.length > 0 ||
                    (latest.kind !== "ready" && latest.kind !== "provisional") ||
                    (latest.kind === "ready" &&
                        latest.pendingCoverage.some(({ coverage }) => coverage !== "complete")) ||
                    latest.pendingCoverage.find(({ deviceId }) => deviceId === latest.scope?.observerDeviceId)
                        ?.localObservation !== "complete" ||
                    (latest.kind === "ready" && latest.diagnostics.status !== "complete") ||
                    (latest.kind === "provisional" &&
                        (latest.diagnostics.status !== "partial" ||
                            latest.diagnostics.issues.length === 0 ||
                            latest.diagnostics.issues.some(({ reason }) => reason !== "participant-coverage"))) ||
                    !latest.diagnostics.coverage.enumerationComplete ||
                    latest.diagnostics.coverage.changedDuringRun
                ) {
                    return new Set<string>();
                }
                // Only the verified collector retires other devices' expired Pin documents.
                await summaries.pruneExpiredPins(latest.scope, plan.runId, () => assertActive(active)).catch(() => {});
                assertActive(active);
                return new Set(recheckedCandidates.map(({ id }) => id));
            } catch {
                return new Set<string>();
            }
        },
    });

    return {
        management,
        async clearHistoryPins() {
            const active = recording.currentSession();
            if (!active) throw new Error("The local database is unavailable for clearing history Pins.");
            await historyPins.clear(await localDatabaseId(active.owner), () => assertActive(active));
            if (active.background) summaries.request();
        },
        getBackgroundPreparationEnabled: recording.getBackgroundPreparationEnabled,
        setBackgroundPreparationEnabled: (enabled) => recording.setBackgroundPreparationEnabled(enabled),
        getPrepared: recording.getPrepared,
        getObservedSummaries: summaries.getObserved,
        async inspectRemoteCandidates(options = {}) {
            const active = recording.currentSession();
            if (!active) throw new Error("The local database is unavailable for Garbage Collection inspection.");
            assertActive(active);
            const [{ createCouchDBDiagnosticSource }, databaseId] = await Promise.all([
                import("@vrtmrz/livesync-commonlib/diagnostics"),
                localDatabaseId(active.owner),
            ]);
            assertActive(active);
            const settings = { ...services.setting.currentSettings() };
            const source = createCouchDBDiagnosticSource({
                settings,
                signal: options.signal,
                fetch: (request, init) =>
                    settings.useRequestAPI
                        ? services.API.nativeFetch(request, init)
                        : services.API.webCompatFetch(request, init),
            });
            try {
                return await summaries.inspectRemote(
                    {
                        ...options,
                        source,
                        readMissingRevisionReferences: (id, rev) =>
                            recording.readRevisionReferences(active, id, rev, options.signal),
                    },
                    databaseId,
                    () => assertActive(active)
                );
            } finally {
                await source.close();
            }
        },
        async publishForReadmission(scope) {
            const active = recording.currentSession();
            if (!active) {
                return;
            }
            return await summaries.publishForReadmission(
                scope,
                () => assertActive(active),
                () => recording.readmissionView(active)
            );
        },
    };
});
