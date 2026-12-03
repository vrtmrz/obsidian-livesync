import { REMOTE_COUCHDB } from "@vrtmrz/livesync-commonlib/compat/common/types";
import type { LiveSyncLocalDB } from "@vrtmrz/livesync-commonlib/compat/pouchdb/LiveSyncLocalDB";
import type { ReplicationStatics } from "@vrtmrz/livesync-commonlib/replication";
import { cancelableDelay } from "octagonal-wheels/promises";
import { createFileReflectionProvenance } from "@/serviceModules/FileReflectionProvenance";
import { openDeviceObservationIndex, type LocalObservationPageSource } from "./deviceObservationIndex";
import type { HistoryPinService } from "./historyPinService";
import type { HistoryPinSettings } from "./historyPins";
import { checkCancellation, isLocalRevisionDescendant } from "./localObservations";

import type {
    BackgroundPreparation,
    LocalRecordingServices,
    LocalRecordingSession,
    ObservationData,
    PreparedDeviceObservations,
    RecordingCallbacks,
} from "./localDeviceRecording.types";
import { advanceObservationPage, sampleBranchAnchors, takeDuePreparation } from "./localDeviceRecording.preparation";
export type {
    LocalRecordingServices,
    LocalRecordingSession,
    PreparedDeviceObservations,
} from "./localDeviceRecording.types";

const COALESCE_MS = 250;
export const LIVE_SUMMARY_INTERVAL_MS = 60_000;

export function isContinuousCouchDB({ couchDB, syncStatus }: Pick<ReplicationStatics, "couchDB" | "syncStatus">) {
    return couchDB?.phase === "continuous" && (syncStatus === "CONNECTED" || syncStatus === "PAUSED");
}

function localSource({ owner, database }: LocalRecordingSession): LocalObservationPageSource {
    return {
        get: (id, options) =>
            owner.readFromDatabase((db) => {
                if (db !== database) {
                    throw new Error("Local observation database changed");
                }
                return db.get(id, options);
            }),
        readChanges: (since, limit) =>
            owner.readFromDatabase((db) => {
                if (db !== database) {
                    throw new Error("Local observation database changed");
                }
                return Promise.resolve(
                    db.changes({ since, limit, style: "all_docs", include_docs: false, return_docs: true })
                );
            }),
    };
}

// PouchDB provides id() on the local adapters, but the DefinitelyTyped interface omits it.
function hasAdapterId(database: object): database is { id(): Promise<unknown> } {
    return "id" in database && typeof database.id === "function";
}

export async function localDatabaseId(owner: LiveSyncLocalDB): Promise<string> {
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

export function createLocalDeviceRecording(
    services: LocalRecordingServices,
    historyPins: Pick<HistoryPinService, "capture" | "readSettings">,
    callbacks: RecordingCallbacks
) {
    const provenance = createFileReflectionProvenance(services.keyValueDB, true);
    const statistics = services.replicator.replicationStatics;
    let session: LocalRecordingSession | undefined;
    let scheduled: { at: number; delay: ReturnType<typeof cancelableDelay> } | undefined;
    let running = false;
    let suspended = false;
    let unloaded = false;
    let savedPinSettings: HistoryPinSettings | undefined;

    function eligibleOwner() {
        if (!unloaded && !suspended && services.database.isDatabaseReady()) {
            const settings = services.setting.currentSettings();
            if (settings.isConfigured && settings.remoteType === REMOTE_COUCHDB) {
                return services.database.localDatabaseDirect;
            }
        }
    }

    function isActive(active: LocalRecordingSession) {
        return session === active && eligibleOwner() === active.owner && active.database === active.owner.localDatabase;
    }

    function assertActive(active: LocalRecordingSession) {
        if (!isActive(active)) {
            throw new Error("Local observation session has ended");
        }
    }

    async function* branchAnchors(active: LocalRecordingSession) {
        assertActive(active);
        if (!provenance.listPaths) {
            throw new Error("File reflection provenance cannot be enumerated");
        }
        const paths = await provenance.listPaths();
        assertActive(active);
        for (const path of paths) {
            const record = await provenance.get(path);
            assertActive(active);
            if (!record) {
                continue;
            }
            if (!record.revision) {
                throw new Error("File reflection provenance has no revision");
            }
            const id = await services.path.path2id(path);
            assertActive(active);
            yield { id, rev: record.revision };
        }
    }

    function getPrepared(active = session, allowEmptyPrefix = false): PreparedDeviceObservations | undefined {
        if (!active?.data || !isActive(active)) {
            return;
        }
        const { databaseId, index } = active.data;
        const through = active.data.through ?? (allowEmptyPrefix ? 0 : undefined);
        if (through === undefined) {
            return;
        }
        const source = localSource(active);
        const checked = async <T>(read: () => Promise<T>): Promise<T> => {
            assertActive(active);
            const value = await read();
            assertActive(active);
            return value;
        };
        return {
            databaseId,
            through,
            branchAnchors: () => branchAnchors(active),
            readRevisionReferences: (id, rev) => checked(() => index.readRevisionReferences(source, id, rev)),
            isDescendant: (id, ancestor, descendant) =>
                checked(() => isLocalRevisionDescendant(source, id, ancestor, descendant)),
        };
    }

    function sessionData(active: LocalRecordingSession): Promise<ObservationData> {
        if (active.data) {
            assertActive(active);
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

    function stopPreparing() {
        const background = session?.background;
        if (session && background) {
            session.background = undefined;
            background.controller.abort();
            background.unobserve();
        }
        scheduled?.delay.cancel();
        scheduled = undefined;
    }

    function retire() {
        stopPreparing();
        session = undefined;
        callbacks.retired();
    }

    function canPrepare(active: LocalRecordingSession, background: BackgroundPreparation) {
        return active.background === background && isActive(active);
    }

    function startPreparing(active: LocalRecordingSession) {
        let wasContinuous = false;
        const onStatus = () => {
            if (!canPrepare(active, background)) {
                return;
            }
            const connected = isContinuousCouchDB(statistics.value);
            if (connected && !wasContinuous) {
                requestSnapshot(background);
            }
            wasContinuous = connected;
        };
        const background: BackgroundPreparation = {
            controller: new AbortController(),
            unobserve: () => {
                statistics.offChanged(onStatus);
                unobserveChanges();
            },
        };
        const unobserveChanges = active.owner.managers.changeManager.addCallback(() => {
            if (!canPrepare(active, background)) {
                return;
            }
            if (isContinuousCouchDB(statistics.value)) {
                requestSnapshot(background, LIVE_SUMMARY_INTERVAL_MS);
            } else if (historyPins.readSettings().maxPins > 0 && background.pin === undefined) {
                background.pin = { at: Date.now() + COALESCE_MS, due: false };
                schedule();
            }
            callbacks.changed();
        });
        active.background = background;
        statistics.onChanged(onStatus);
        onStatus();
        return background;
    }

    function requestSnapshot(background: BackgroundPreparation, delay = COALESCE_MS) {
        background.snapshotAt = Math.min(background.snapshotAt ?? Infinity, Date.now() + delay);
        schedule();
    }

    async function run(active: LocalRecordingSession, background: BackgroundPreparation) {
        if (!canPrepare(active, background)) {
            return;
        }
        const work = takeDuePreparation(background, Date.now());
        const { signal } = background.controller;
        const data = await sessionData(active);
        checkCancellation(signal);
        const check = () => {
            assertActive(active);
            checkCancellation(signal);
        };
        const sample = sampleBranchAnchors(() => branchAnchors(active), check);
        if (work.preparePage) {
            try {
                const result = await advanceObservationPage(
                    data,
                    localSource(active),
                    work.recordAnchors ? sample : undefined,
                    signal,
                    () => assertActive(active)
                );
                if (result.advanced) {
                    callbacks.changed();
                }
                if (result.more) {
                    background.continueAt = Date.now() + COALESCE_MS;
                }
            } catch {
                if (canPrepare(active, background)) {
                    callbacks.log("Device observations will resume from the last verified position.");
                }
            }
        }

        if (!work.capturePin || !canPrepare(active, background)) {
            return;
        }
        const view = getPrepared(active, true);
        if (!view) {
            return;
        }
        try {
            const next = await historyPins.capture({ ...view, branchAnchors: sample }, check);
            if (next !== undefined && next > Date.now()) {
                background.pin = { at: next, due: true };
            }
        } catch {
            if (canPrepare(active, background)) {
                callbacks.log("History Pin preparation will resume on the next change.");
            }
        }
    }

    function schedule() {
        const active = session;
        const background = active?.background;
        if (running || !active || !background) {
            return;
        }
        const at = Math.min(
            background.snapshotAt ?? Infinity,
            background.continueAt ?? Infinity,
            background.pin?.at ?? Infinity
        );
        if (at === Infinity || scheduled?.at === at) {
            return;
        }
        scheduled?.delay.cancel();
        const task = { at, delay: cancelableDelay(Math.max(0, at - Date.now())) };
        scheduled = task;
        void task.delay.promise.then(async () => {
            if (scheduled !== task) {
                return;
            }
            scheduled = undefined;
            running = true;
            try {
                await run(active, background);
            } catch {
                if (canPrepare(active, background)) {
                    callbacks.log("The verified position for Garbage Collection could not be read.");
                }
            } finally {
                running = false;
                schedule();
            }
        });
    }

    function request() {
        const owner = eligibleOwner();
        if (owner !== session?.owner || (session && !isActive(session))) {
            retire();
            if (owner) {
                session = { owner, database: owner.localDatabase };
            }
        }
        const active = session;
        if (!active) {
            return;
        }
        if (!active.background) {
            startPreparing(active);
            callbacks.started(active);
        }
        if (active.background) {
            requestSnapshot(active.background);
        }
    }

    function installHooks() {
        const requestAndContinue = () => {
            request();
            return Promise.resolve(true);
        };
        services.databaseEvents.onDatabaseHasReady.addHandler(() => {
            // A physical connection can be reopened on the same LiveSyncLocalDB owner.
            retire();
            return requestAndContinue();
        });
        services.replication.onCheckReplicationReady.addHandler(requestAndContinue);
        services.replication.onFiniteReplicationCompleted.addHandler(requestAndContinue);
        services.setting.onSettingChanged.addHandler(() => {
            savedPinSettings = historyPins.readSettings();
            retire();
            return requestAndContinue();
        });
        services.setting.onSettingSaved.addHandler(() => {
            const previous = savedPinSettings;
            const current = historyPins.readSettings();
            savedPinSettings = current;
            if (previous?.intervalMinutes !== current.intervalMinutes || previous?.maxPins !== current.maxPins) {
                if (session?.background) {
                    session.background.pin = undefined;
                }
                request();
                callbacks.pinSettingsChanged();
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
    }

    return {
        installHooks,
        getPrepared,
        currentSession: () => session,
        isActive,
        assertActive,
        async readRevisionReferences(active: LocalRecordingSession, id: string, rev: string, signal?: AbortSignal) {
            const { index } = await sessionData(active);
            assertActive(active);
            const references = await index.readRevisionReferences(localSource(active), id, rev, signal);
            assertActive(active);
            return references;
        },
        async openVerifiedPrefix(active: LocalRecordingSession) {
            await sessionData(active);
            return getPrepared(active, true);
        },
    };
}

export type LocalDeviceRecording = ReturnType<typeof createLocalDeviceRecording>;
