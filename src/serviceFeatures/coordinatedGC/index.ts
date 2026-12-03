import { LOG_LEVEL_VERBOSE, REMOTE_COUCHDB } from "@vrtmrz/livesync-commonlib/compat/common/types";
import type { ObsidianLiveSyncSettings } from "@vrtmrz/livesync-commonlib/compat/common/types";
import { Semaphore, withSemaphore } from "octagonal-wheels/concurrency/semaphore";
import { cancelableDelay } from "octagonal-wheels/promises";
import {
    createServiceFeature,
    type NecessaryServices,
} from "@vrtmrz/livesync-commonlib/compat/interfaces/ServiceModule";
import type { LiveSyncLocalDB } from "@vrtmrz/livesync-commonlib/compat/pouchdb/LiveSyncLocalDB";
import type { ChunkCandidateResult, DiagnosticDatabaseSource } from "@vrtmrz/livesync-commonlib/diagnostics";
import { createInstanceLogFunction } from "@vrtmrz/livesync-commonlib/compat/services/lib/logUtils";
import { GC_MAX_COLLECTION_CANDIDATES, type CouchDBGcManagement } from "@vrtmrz/livesync-commonlib/replication";
import type { LiveSyncCouchDBReplicator } from "@vrtmrz/livesync-commonlib/compat/replication/couchdb/LiveSyncReplicator";
import { createFileReflectionProvenance } from "@/serviceModules/FileReflectionProvenance";
import type { AgreementPointAncestryCheck } from "./agreementPoints";
import { isLocalRevisionDescendant, readLocalRevisionReferences } from "./localObservations";
import type { AgreementReportInspectionOptions } from "./inspectAgreementReports";
import type { HistoryPinSettings } from "./historyPins";
import { createHistoryPinService } from "./historyPinService";
import {
    openDeviceObservationIndex,
    type DeviceObservationIndex,
    type LocalObservationPageSource,
    type LocalObservationSequence,
} from "./deviceObservationIndex";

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

/** The cursor covers a processed prefix of this local database. Rows and branch anchors are positive observations. */
export interface PreparedDeviceObservations extends Pick<DeviceObservationIndex, "readDocument" | "listDocumentIds"> {
    readonly databaseId: string;
    readonly through: LocalObservationSequence;
    branchAnchors(): AsyncIterable<{ id: string; rev: string }>;
    readonly isDescendant: AgreementPointAncestryCheck;
}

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

type BackgroundPreparation = {
    controller: AbortController;
    unobserveStatus: () => void;
    unobserveChanges?: () => void;
};

type ObservationData = { databaseId: string; index: DeviceObservationIndex; through?: LocalObservationSequence };

type Session = {
    owner: LiveSyncLocalDB;
    background?: BackgroundPreparation;
    data?: ObservationData;
    opening?: Promise<ObservationData>;
};

type ApplicationCouchDBGcManagement = CouchDBGcManagement & Pick<LiveSyncCouchDBReplicator, "withDeviceSyncSummaryStore">;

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

function localSource(owner: LiveSyncLocalDB): LocalObservationPageSource {
    return {
        get: (id, options) => owner.readFromDatabase((db) => db.get(id, options)),
        readChanges: (since, limit) =>
            owner.readFromDatabase((db) =>
                Promise.resolve(db.changes({ since, limit, style: "all_docs", include_docs: false, return_docs: true }))
            ),
    };
}

// PouchDB 9 provides id() on the local adapters. The public DefinitelyTyped interface omits it.
function hasAdapterId(database: object): database is { id(): Promise<unknown> } {
    return "id" in database && typeof database.id === "function";
}

async function localDatabaseId(owner: LiveSyncLocalDB): Promise<string> {
    return await owner.readFromDatabase(async (db) => {
        if (hasAdapterId(db)) {
            const id = await db.id();
            if (typeof id === "string" && id.length > 0) {
                return id;
            }
        }
        throw new Error("Local database identity is unavailable");
    });
}

const COALESCE_MS = 250;
const LIVE_SUMMARY_INTERVAL_MS = 60_000;
const BACKGROUND_PREPARATION_KEY = "prepare-garbage-collection-in-background";

export const useCoordinatedGC = createServiceFeature(({ services }: PreparationHost): DeviceSyncPreparationView => {
    const log = createInstanceLogFunction("SF:CoordinatedGC", services.API);
    const provenance = createFileReflectionProvenance(services.keyValueDB, true);
    const preferenceAccess = Semaphore(1);
    let preference: { suffix: string; enabled: boolean } | undefined;
    let readingPreferenceFor: string | undefined;
    let savedPinSettings: HistoryPinSettings | undefined;
    let session: Session | undefined;
    let timer: ReturnType<typeof cancelableDelay> | undefined;
    let running = false;
    let pending = false;
    let suspended = false;
    let unloaded = false;

    function getPrepared(active = session, allowEmptyPrefix = false): PreparedDeviceObservations | undefined {
        if (!active?.data || session !== active || eligibleOwner() !== active.owner) {
            return;
        }
        const { databaseId, index } = active.data;
        const through = active.data.through ?? (allowEmptyPrefix ? 0 : undefined);
        if (through === undefined) {
            return;
        }
        const checked = async <T>(read: () => Promise<T>): Promise<T> => {
            assertActive(active);
            const value = await read();
            assertActive(active);
            return value;
        };
        return {
            databaseId,
            through,
            readDocument: (id) => checked(() => index.readDocument(id)),
            listDocumentIds: (after) => checked(() => index.listDocumentIds(after)),
            isDescendant: (id, ancestor, descendant) =>
                checked(() => isLocalRevisionDescendant(localSource(active.owner), id, ancestor, descendant)),
            async *branchAnchors() {
                const paths = await checked(() => provenance.listPaths!());
                for (const path of paths) {
                    const record = await checked(() => provenance.get(path));
                    if (!record) {
                        continue;
                    }
                    if (!record.revision) {
                        throw new Error("File reflection provenance has no revision");
                    }
                    const id = await checked(() => services.path.path2id(path));
                    yield { id, rev: record.revision };
                }
            },
        };
    }

    const historyPins = createHistoryPinService(services.keyValueDB, () => services.setting.currentSettings());
    const summaries = createDeviceSummaryExchange(
        getPrepared,
        () => services.setting.currentSettings(),
        services.replicator,
        services.keyValueDB,
        (message) => log(message, LOG_LEVEL_VERBOSE),
        historyPins
    );
    const statistics = services.replicator.replicationStatics;

    async function withDiagnosticSource<T>(
        active: Session,
        signal: AbortSignal | undefined,
        use: (
            source: DiagnosticDatabaseSource,
            databaseId: string,
            settings: ObsidianLiveSyncSettings
        ) => Promise<T>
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

    function readMissingRevisionReferences(active: Session, signal?: AbortSignal) {
        return async (id: string, revision: string): Promise<readonly string[] | undefined> => {
            assertActive(active);
            const indexed = await getPrepared(active, true)?.readDocument(id);
            const known = indexed?.kind === "metadata" && indexed.revisions.find((item) => item.rev === revision);
            const references = known
                ? known.chunkIds
                : await readLocalRevisionReferences(localSource(active.owner), id, revision, signal);
            assertActive(active);
            return references;
        };
    }

    async function inspectManagement(
        active: Session,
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
                throw new Error("The configured remote or local database changed during Garbage Collection inspection.");
            }
            const sourcePosition = await source.info();
            const inspection = await summaries.inspectRemote(
                {
                    source,
                    plannedCollection: true,
                    readMissingRevisionReferences: readMissingRevisionReferences(active),
                    async readPendingReferences(scope) {
                        assertActive(active);
                        const observed = await readLocalLiveLeafReferences(active.owner, scope, () => assertActive(active));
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
                      .filter((id) => !confirmedCandidates || confirmedCandidates.some((candidate) => candidate.id === id))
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

    const continuous = () => {
        const { couchDB, syncStatus } = statistics.value;
        return couchDB?.phase === "continuous" && (syncStatus === "CONNECTED" || syncStatus === "PAUSED");
    };

    const preferenceScope = () => services.setting.currentSettings().additionalSuffixOfDatabaseName ?? "";
    const readBackgroundPreparationEnabled = async () =>
        (await services.config.getValue(BACKGROUND_PREPARATION_KEY, "true")) !== "false";
    const getBackgroundPreparationEnabled = () => withSemaphore(preferenceAccess, readBackgroundPreparationEnabled);
    const currentPreference = () => (preference?.suffix === preferenceScope() ? preference.enabled : undefined);

    function readPreference(suffix: string) {
        if (readingPreferenceFor === suffix) {
            return;
        }
        readingPreferenceFor = suffix;
        void withSemaphore(preferenceAccess, async () => {
            if (unloaded || suffix !== preferenceScope() || preference?.suffix === suffix) {
                return;
            }
            const enabled = await readBackgroundPreparationEnabled();
            if (!unloaded && suffix === preferenceScope()) {
                preference = { suffix, enabled };
                request();
            }
        })
            .catch(() => {
                log("The background Garbage Collection preference could not be read.", LOG_LEVEL_VERBOSE);
            })
            .finally(() => {
                if (readingPreferenceFor === suffix) {
                    readingPreferenceFor = undefined;
                }
            });
    }

    function eligibleOwner() {
        if (unloaded || suspended || !services.database.isDatabaseReady()) {
            return;
        }
        const settings = services.setting.currentSettings();
        if (settings.isConfigured && settings.remoteType === REMOTE_COUCHDB) {
            return services.database.localDatabaseDirect;
        }
    }

    function stopPreparing() {
        const background = session?.background;
        if (session && background) {
            session.background = undefined;
            background.controller.abort();
            background.unobserveStatus();
            background.unobserveChanges?.();
        }
        timer?.cancel();
        timer = undefined;
        pending = false;
    }

    function retire() {
        summaries.retire();
        historyPins.retire();
        stopPreparing();
        session = undefined;
    }

    function assertActive(active: Session) {
        if (session !== active || eligibleOwner() !== active.owner) {
            throw new Error("Local observation session has ended");
        }
    }

    function startPreparing(active: Session) {
        let wasContinuous = false;
        const onStatus = () => {
            if (!canPrepare(active, background)) {
                return;
            }
            const connected = continuous();
            if (connected && !wasContinuous && getPrepared(active)) {
                summaries.request();
            }
            if (!connected && wasContinuous) {
                summaries.retireBackground();
            }
            wasContinuous = connected;
        };
        const background: BackgroundPreparation = {
            controller: new AbortController(),
            unobserveStatus: () => statistics.offChanged(onStatus),
        };
        active.background = background;
        statistics.onChanged(onStatus);
        onStatus();
    }

    function sessionData(active: Session): Promise<ObservationData> {
        if (active.data) {
            return Promise.resolve(active.data);
        }
        return (active.opening ??= (async () => {
            assertActive(active);
            const databaseId = await localDatabaseId(active.owner);
            assertActive(active);
            const index = openDeviceObservationIndex(databaseId, services.keyValueDB);
            const through = await index.readCheckpoint();
            assertActive(active);
            return (active.data = { databaseId, index, through });
        })().finally(() => {
            active.opening = undefined;
        }));
    }

    function canPrepare(active: Session, background: BackgroundPreparation) {
        return (
            session === active &&
            active.background === background &&
            currentPreference() === true &&
            eligibleOwner() === active.owner
        );
    }

    async function prepare(active: Session, background: BackgroundPreparation) {
        if (!canPrepare(active, background)) {
            return;
        }
        background.unobserveChanges ??= active.owner.managers.changeManager.addCallback(() => {
            if (!canPrepare(active, background)) {
                return;
            }
            request();
            if (continuous()) summaries.request(LIVE_SUMMARY_INTERVAL_MS);
        });
        const data = await sessionData(active);
        if (!canPrepare(active, background)) {
            return;
        }
        const { index, through } = data;
        const result = await index.preparePage(localSource(active.owner), through ?? 0, background.controller.signal);
        assertActive(active);
        data.through = result.through;
        if (!canPrepare(active, background)) {
            return;
        }
        if (continuous() && through !== result.through) summaries.request(LIVE_SUMMARY_INTERVAL_MS);
        if (result.more) {
            pending = true;
        } else {
            const view = getPrepared(active);
            if (view) {
                try {
                    await historyPins.capture(view, () => {
                        if (!canPrepare(active, background)) throw new Error("History Pin capture has ended.");
                    });
                } catch {
                    if (canPrepare(active, background))
                        log("History Pin preparation will resume on the next change.", LOG_LEVEL_VERBOSE);
                }
            }
        }
    }

    function schedule() {
        const active = session;
        const background = active?.background;
        if (running || timer !== undefined || !pending || !active || !background) {
            return;
        }
        const delay = cancelableDelay(COALESCE_MS);
        timer = delay;
        void delay.promise.then(async () => {
            if (timer !== delay) {
                return;
            }
            timer = undefined;
            pending = false;
            running = true;
            try {
                await prepare(active, background);
            } catch {
                if (canPrepare(active, background)) {
                    log("Device observations will resume from the last verified position.", LOG_LEVEL_VERBOSE);
                }
            } finally {
                running = false;
                schedule();
            }
        });
    }

    function request() {
        const owner = eligibleOwner();
        if (owner !== session?.owner) {
            retire();
            if (owner) {
                session = { owner };
            }
        }
        const active = session;
        if (!active) {
            return;
        }
        const suffix = preferenceScope();
        if (preference?.suffix !== suffix) {
            if (active.background) {
                stopPreparing();
                summaries.retireBackground();
            }
            readPreference(suffix);
            return;
        }
        if (!preference.enabled) {
            if (!active.data && !active.opening) {
                void sessionData(active).catch(() => {
                    if (session === active) {
                        log("The verified position for Garbage Collection could not be read.", LOG_LEVEL_VERBOSE);
                    }
                });
            }
            return;
        }
        if (!active.background) {
            startPreparing(active);
        }
        pending = true;
        schedule();
    }

    const requestAndContinue = () => {
        request();
        return Promise.resolve(true);
    };
    services.databaseEvents.onDatabaseHasReady.addHandler(() => {
        // A physical connection can be reopened on the same LiveSyncLocalDB owner.
        retire();
        return requestAndContinue();
    });
    services.replication.onCheckReplicationReady.addHandler(() => {
        request();
        if (session?.background) {
            summaries.request();
        }
        return Promise.resolve(true);
    });
    services.replication.onFiniteReplicationCompleted.addHandler(requestAndContinue);
    services.replication.onCouchDBGcApplied?.addHandler(async (scope) => {
        const active = session;
        if (!active) return true;
        try {
            if ((await localDatabaseId(active.owner)) !== scope.databaseId) return true;
            await summaries.acknowledgeAppliedGeneration(
                scope,
                () => assertActive(active),
                async () => {
                    await sessionData(active);
                    return getPrepared(active, true);
                }
            );
        } catch {
            log("The applied GC generation could not be published to the remote.", LOG_LEVEL_VERBOSE);
        }
        return true;
    });
    services.setting.onSettingChanged.addHandler(() => {
        savedPinSettings = historyPins.readSettings();
        summaries.retire();
        historyPins.retire();
        return requestAndContinue();
    });
    services.setting.onSettingSaved.addHandler(() => {
        const previous = savedPinSettings;
        const current = historyPins.readSettings();
        savedPinSettings = current;
        if (previous?.intervalMinutes !== current.intervalMinutes || previous?.maxPins !== current.maxPins) {
            request();
            if (session?.background && continuous()) {
                summaries.request();
            }
        }
        return Promise.resolve(true);
    });
    const close = (owner: LiveSyncLocalDB) => {
        if (owner === session?.owner) {
            retire();
        }
        return Promise.resolve(true);
    };
    services.databaseEvents.onCloseDatabase.addHandler(close);
    services.databaseEvents.onUnloadDatabase.addHandler(close);
    services.databaseEvents.onResetDatabase.addHandler(close);
    services.appLifecycle.onSuspending.addHandler(() => {
        suspended = true;
        retire();
        return Promise.resolve(true);
    });
    services.appLifecycle.onResumed.addHandler(() => {
        suspended = false;
        return requestAndContinue();
    });
    services.appLifecycle.onBeforeUnload.addHandler(() => {
        unloaded = true;
        retire();
        return Promise.resolve(true);
    });

    const management = createCoordinatedGcManagementView({
        async readStatus(): Promise<CoordinatedGcStatus> {
            const settings = services.setting.currentSettings();
            const active = session;
            if (
                !settings.isConfigured ||
                settings.remoteType !== REMOTE_COUCHDB ||
                !active ||
                eligibleOwner() !== active.owner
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
            const active = session;
            if (!settings.isConfigured || settings.remoteType !== REMOTE_COUCHDB) {
                const localId = active ? await localDatabaseId(active.owner).catch((): undefined => undefined) : undefined;
                return {
                    review: blockedGcReview("unconfigured", localId),
                    context: {
                        localDatabaseId: localId ?? "",
                        session: active ?? {},
                        settingsFingerprint: getCouchDBReplicatorConfigurationIdentity(settings),
                    },
                };
            }
            if (!active || eligibleOwner() !== active.owner) {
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
            const active = session;
            const settings = services.setting.currentSettings();
            if (
                !active ||
                !settings.isConfigured ||
                settings.remoteType !== REMOTE_COUCHDB ||
                eligibleOwner() !== active.owner ||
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
            const active = session;
            if (!settings.isConfigured || settings.remoteType !== REMOTE_COUCHDB || !active) {
                throw new Error("A configured active CouchDB Replicator is required to enrol this device.");
            }
            assertActive(active);
            return await withCouchDBGcManagement(settings, (replicator) => replicator.enrolCouchDBGc(settings));
        },
        async collect(request, context, selection) {
            const settings = { ...services.setting.currentSettings() };
            const active = context.session as Session;
            const reviewedRemoteId = selection.scope?.remoteId;
            if (
                !settings.isConfigured ||
                settings.remoteType !== REMOTE_COUCHDB ||
                session !== active ||
                eligibleOwner() !== active.owner ||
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
            const active = session;
            const settings = services.setting.currentSettings();
            if (
                !active ||
                !settings.isConfigured ||
                settings.remoteType !== REMOTE_COUCHDB ||
                eligibleOwner() !== active.owner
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
                    (latest.kind === "ready" && latest.pendingCoverage.some(({ coverage }) => coverage !== "complete")) ||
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
            const active = session;
            if (!active) throw new Error("The local database is unavailable for clearing history Pins.");
            await historyPins.clear(await localDatabaseId(active.owner), () => assertActive(active));
            if (active.background) summaries.request();
        },
        getBackgroundPreparationEnabled,
        async setBackgroundPreparationEnabled(enabled) {
            await withSemaphore(preferenceAccess, async () => {
                const suffix = preferenceScope();
                await services.config.setValue(BACKGROUND_PREPARATION_KEY, enabled ? "true" : "false");
                if (unloaded || suffix !== preferenceScope()) {
                    return;
                }
                preference = { suffix, enabled };
                if (!enabled) {
                    stopPreparing();
                    summaries.retireBackground();
                }
                request();
            });
        },
        getPrepared,
        getObservedSummaries: summaries.getObserved,
        async inspectRemoteCandidates(options = {}) {
            const active = session;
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
                        async readMissingRevisionReferences(id, revision) {
                            assertActive(active);
                            const indexed = await getPrepared(active, true)?.readDocument(id);
                            const known =
                                indexed?.kind === "metadata" && indexed.revisions.find((item) => item.rev === revision);
                            const references = known
                                ? known.chunkIds
                                : await readLocalRevisionReferences(
                                      localSource(active.owner),
                                      id,
                                      revision,
                                      options.signal
                                  );
                            assertActive(active);
                            return references;
                        },
                    },
                    databaseId,
                    () => assertActive(active)
                );
            } finally {
                await source.close();
            }
        },
        async publishForReadmission(scope) {
            const active = session;
            if (!active) {
                return;
            }
            return await summaries.publishForReadmission(
                scope,
                () => assertActive(active),
                async () => {
                    const prepared = getPrepared(active);
                    if (prepared) {
                        return prepared;
                    }
                    const enabled = currentPreference() ?? (await getBackgroundPreparationEnabled());
                    if (enabled) {
                        return;
                    }
                    await sessionData(active);
                    // An empty prefix makes no observation claims. Recorded branch anchors still apply.
                    return getPrepared(active, true);
                }
            );
        },
    };
});
