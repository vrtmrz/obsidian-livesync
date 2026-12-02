import { LOG_LEVEL_VERBOSE, REMOTE_COUCHDB } from "@vrtmrz/livesync-commonlib/compat/common/types";
import { cancelableDelay } from "octagonal-wheels/promises";
import {
    createServiceFeature,
    type NecessaryServices,
} from "@vrtmrz/livesync-commonlib/compat/interfaces/ServiceModule";
import type { LiveSyncLocalDB } from "@vrtmrz/livesync-commonlib/compat/pouchdb/LiveSyncLocalDB";
import { createInstanceLogFunction } from "@vrtmrz/livesync-commonlib/compat/services/lib/logUtils";
import { createFileReflectionProvenance } from "@/serviceModules/FileReflectionProvenance";
import {
    openDeviceObservationIndex,
    type DeviceObservationIndex,
    type LocalObservationPageSource,
    type LocalObservationSequence,
} from "./deviceObservationIndex";

import { createDeviceSummaryExchange, type ObservedDeviceSummaries } from "./deviceSyncSummaries";

type PreparationHost = NecessaryServices<
    | "database"
    | "databaseEvents"
    | "replicator"
    | "replication"
    | "setting"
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
}

export interface DeviceSyncPreparationView {
    getPrepared(): PreparedDeviceObservations | undefined;
    getObservedSummaries(): ObservedDeviceSummaries | undefined;
}

type Session = {
    owner: LiveSyncLocalDB;
    controller: AbortController;
    unobserve?: () => void;
    data?: { databaseId: string; index: DeviceObservationIndex; through?: LocalObservationSequence };
};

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

export const useCoordinatedGC = createServiceFeature(({ services }: PreparationHost): DeviceSyncPreparationView => {
    const log = createInstanceLogFunction("SF:CoordinatedGC", services.API);
    const provenance = createFileReflectionProvenance(services.keyValueDB, true);
    let session: Session | undefined;
    let timer: ReturnType<typeof cancelableDelay> | undefined;
    let running = false;
    let pending = false;
    let suspended = false;
    let unloaded = false;

    function getPrepared(): PreparedDeviceObservations | undefined {
        const active = session;
        if (!active?.data || active.data.through === undefined || eligibleOwner() !== active.owner) {
            return;
        }
        const { databaseId, through, index } = active.data;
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

    const summaries = createDeviceSummaryExchange(
        getPrepared,
        () => services.setting.currentSettings(),
        services.replicator,
        services.keyValueDB,
        () => log("Device Sync Summaries could not be refreshed.", LOG_LEVEL_VERBOSE)
    );
    const statistics = services.replicator.replicationStatics;
    const continuous = () => {
        const { couchDB, syncStatus } = statistics.value;
        return couchDB?.phase === "continuous" && (syncStatus === "CONNECTED" || syncStatus === "PAUSED");
    };
    let wasContinuous = false;
    const onStatus = () => {
        const connected = continuous();
        if (connected && !wasContinuous && eligibleOwner()) summaries.request();
        if (!connected && wasContinuous) summaries.retire();
        wasContinuous = connected;
    };
    statistics.onChanged(onStatus);

    function eligibleOwner() {
        if (unloaded || suspended || !services.database.isDatabaseReady()) {
            return;
        }
        const settings = services.setting.currentSettings();
        if (settings.isConfigured && settings.remoteType === REMOTE_COUCHDB) {
            return services.database.localDatabaseDirect;
        }
    }

    function retire() {
        summaries.retire();
        session?.controller.abort();
        session?.unobserve?.();
        session = undefined;
        timer?.cancel();
        timer = undefined;
        pending = false;
    }

    function assertActive(active: Session) {
        if (session !== active || eligibleOwner() !== active.owner) {
            throw new Error("Local observation session has ended");
        }
    }

    async function prepare(active: Session) {
        assertActive(active);
        active.unobserve ??= active.owner.managers.changeManager.addCallback(() => {
            request();
            if (continuous()) summaries.request(LIVE_SUMMARY_INTERVAL_MS);
        });
        if (!active.data) {
            const databaseId = await localDatabaseId(active.owner);
            assertActive(active);
            const index = openDeviceObservationIndex(databaseId, services.keyValueDB);
            const through = await index.readCheckpoint();
            assertActive(active);
            active.data = { databaseId, index, through };
        }
        const { index, through } = active.data;
        const result = await index.preparePage(localSource(active.owner), through ?? 0, active.controller.signal);
        assertActive(active);
        active.data.through = result.through;
        if (continuous() && through !== result.through) summaries.request(LIVE_SUMMARY_INTERVAL_MS);
        if (result.more) {
            pending = true;
        }
    }

    function schedule() {
        if (running || timer !== undefined || !pending || !session) {
            return;
        }
        const active = session;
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
                await prepare(active);
            } catch {
                if (session === active) {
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
                session = { owner, controller: new AbortController() };
            }
        }
        if (session) {
            pending = true;
            schedule();
        }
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
        if (session) summaries.request();
        return Promise.resolve(true);
    });
    services.replication.onFiniteReplicationCompleted.addHandler(requestAndContinue);
    services.setting.onSettingChanged.addHandler(() => {
        summaries.retire();
        return requestAndContinue();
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
        statistics.offChanged(onStatus);
        retire();
        return Promise.resolve(true);
    });

    return { getPrepared, getObservedSummaries: summaries.getObserved };
});
