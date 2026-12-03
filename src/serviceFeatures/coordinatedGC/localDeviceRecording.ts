import { REMOTE_COUCHDB } from "@vrtmrz/livesync-commonlib/compat/common/types";
import type { NecessaryServices } from "@vrtmrz/livesync-commonlib/compat/interfaces/ServiceModule";
import type { LiveSyncLocalDB } from "@vrtmrz/livesync-commonlib/compat/pouchdb/LiveSyncLocalDB";
import { Semaphore, withSemaphore } from "octagonal-wheels/concurrency/semaphore";
import { cancelableDelay } from "octagonal-wheels/promises";
import { createFileReflectionProvenance } from "@/serviceModules/FileReflectionProvenance";
import type { AgreementPointAncestryCheck } from "./agreementPoints";
import {
    openDeviceObservationIndex,
    type LocalBranchAnchor,
    type LocalObservationPageSource,
    type LocalObservationSequence,
} from "./deviceObservationIndex";
import type { HistoryPinService } from "./historyPinService";
import type { HistoryPinSettings } from "./historyPins";
import { checkCancellation, isLocalRevisionDescendant } from "./localObservations";

const COALESCE_MS = 250;
export const LIVE_SUMMARY_INTERVAL_MS = 60_000;
const BACKGROUND_PREPARATION_KEY = "prepare-garbage-collection-in-background";

export type LocalRecordingServices = NecessaryServices<
    | "database"
    | "databaseEvents"
    | "replicator"
    | "replication"
    | "setting"
    | "config"
    | "appLifecycle"
    | "keyValueDB"
    | "path",
    never
>["services"];

/** A verified local changes prefix with separately recorded exact branch anchors. */
export interface PreparedDeviceObservations {
    readonly databaseId: string;
    readonly through: LocalObservationSequence;
    branchAnchors(): AsyncIterable<LocalBranchAnchor>;
    readonly readRevisionReferences: (id: string, revision: string) => Promise<readonly string[] | undefined>;
    readonly isDescendant: AgreementPointAncestryCheck;
}

type BackgroundPreparation = {
    controller: AbortController;
    unobserve: () => void;
    snapshotAt?: number;
    continueAt?: number;
    pin?: { at: number; due: boolean };
};

type ObservationData = {
    databaseId: string;
    index: ReturnType<typeof openDeviceObservationIndex>;
    through?: LocalObservationSequence;
};

export type LocalRecordingSession = {
    owner: LiveSyncLocalDB;
    database: LiveSyncLocalDB["localDatabase"];
    background?: BackgroundPreparation;
    data?: ObservationData;
    opening?: Promise<ObservationData>;
};

type RecordingCallbacks = {
    retired(): void;
    backgroundRetired(): void;
    beforeReplication(): void;
    liveConnected(): void;
    liveChanged(): void;
    log(message: string): void;
};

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
    const preferenceAccess = Semaphore(1);
    const statistics = services.replicator.replicationStatics;
    let preference: { suffix: string; enabled: boolean } | undefined;
    let readingPreferenceFor: string | undefined;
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

    const preferenceScope = () => services.setting.currentSettings().additionalSuffixOfDatabaseName ?? "";
    const readBackgroundPreparationEnabled = async () =>
        (await services.config.getValue(BACKGROUND_PREPARATION_KEY, "true")) !== "false";
    const getBackgroundPreparationEnabled = () => withSemaphore(preferenceAccess, readBackgroundPreparationEnabled);
    const currentPreference = () => (preference?.suffix === preferenceScope() ? preference.enabled : undefined);

    function isContinuous() {
        const { couchDB, syncStatus } = statistics.value;
        return couchDB?.phase === "continuous" && (syncStatus === "CONNECTED" || syncStatus === "PAUSED");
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

    function getPrepared(
        active = session,
        allowEmptyPrefix = false,
        cachedReferencesOnly = false
    ): PreparedDeviceObservations | undefined {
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
            readRevisionReferences: (id, rev) =>
                checked(() =>
                    cachedReferencesOnly
                        ? index.readCachedRevisionReferences(id, rev)
                        : index.readRevisionReferences(source, id, rev)
                ),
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
            callbacks.backgroundRetired();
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
        return active.background === background && currentPreference() === true && isActive(active);
    }

    function startPreparing(active: LocalRecordingSession) {
        let wasContinuous = false;
        const onStatus = () => {
            if (!canPrepare(active, background)) {
                return;
            }
            const connected = isContinuous();
            if (connected && !wasContinuous) {
                requestSnapshot(background);
                if (getPrepared(active)) {
                    callbacks.liveConnected();
                }
            } else if (!connected && wasContinuous) {
                callbacks.backgroundRetired();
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
            if (isContinuous()) {
                requestSnapshot(background, LIVE_SUMMARY_INTERVAL_MS);
                callbacks.liveChanged();
            } else if (historyPins.readSettings().maxPins > 0 && background.pin === undefined) {
                background.pin = { at: Date.now() + COALESCE_MS, due: false };
                schedule();
            }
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
        const now = Date.now();
        const snapshot = (background.snapshotAt ?? Infinity) <= now;
        const continued = (background.continueAt ?? Infinity) <= now;
        const pin = background.pin;
        const pinRequested = pin !== undefined && pin.at <= now;
        const recordAnchors = snapshot || (pinRequested && pin.due);
        if (snapshot) {
            background.snapshotAt = undefined;
        }
        if (continued) {
            background.continueAt = undefined;
        }
        if (pinRequested) {
            background.pin = undefined;
        }

        const { signal } = background.controller;
        const data = await sessionData(active);
        checkCancellation(signal);
        const source = localSource(active);
        const anchors: LocalBranchAnchor[] = [];
        let complete = false;
        async function* sampleAnchors() {
            assertActive(active);
            checkCancellation(signal);
            if (complete) {
                yield* anchors;
                return;
            }
            anchors.length = 0;
            for await (const anchor of branchAnchors(active)) {
                anchors.push(anchor);
                yield anchor;
            }
            complete = true;
        }
        if (recordAnchors || continued) {
            const { through, index } = data;
            const record = recordAnchors
                ? () => index.recordCurrentAnchors(source, sampleAnchors(), signal)
                : undefined;
            try {
                const result = await index.preparePage(source, through ?? 0, record, signal);
                assertActive(active);
                data.through = result.through;
                checkCancellation(signal);
                if (isContinuous() && through !== result.through) {
                    callbacks.liveChanged();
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

        if ((snapshot || pinRequested) && canPrepare(active, background)) {
            const view = getPrepared(active, true);
            if (view) {
                try {
                    const next = await historyPins.capture(
                        {
                            ...view,
                            branchAnchors: sampleAnchors,
                        },
                        () => {
                            assertActive(active);
                            checkCancellation(signal);
                        }
                    );
                    if (next !== undefined && next > Date.now()) {
                        background.pin = { at: next, due: true };
                    }
                } catch {
                    if (canPrepare(active, background)) {
                        callbacks.log("History Pin preparation will resume on the next change.");
                    }
                }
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
                callbacks.log("The background Garbage Collection preference could not be read.");
            })
            .finally(() => {
                if (readingPreferenceFor === suffix) {
                    readingPreferenceFor = undefined;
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
        const enabled = currentPreference();
        if (enabled === undefined) {
            stopPreparing();
            readPreference(preferenceScope());
        } else if (!enabled) {
            if (!active.data && !active.opening) {
                void sessionData(active).catch(() => {
                    if (isActive(active)) {
                        callbacks.log("The verified position for Garbage Collection could not be read.");
                    }
                });
            }
        } else {
            requestSnapshot(active.background ?? startPreparing(active));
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
        services.replication.onCheckReplicationReady.addHandler(() => {
            request();
            if (session?.background) {
                callbacks.beforeReplication();
            }
            return Promise.resolve(true);
        });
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
                if (session?.background && isContinuous()) {
                    callbacks.liveConnected();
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
        async readmissionView(active: LocalRecordingSession) {
            const enabled = currentPreference() ?? (await getBackgroundPreparationEnabled());
            if (enabled) {
                return getPrepared(active);
            }
            await sessionData(active);
            return getPrepared(active, true, true);
        },
        getBackgroundPreparationEnabled,
        async setBackgroundPreparationEnabled(enabled: boolean) {
            await withSemaphore(preferenceAccess, async () => {
                const suffix = preferenceScope();
                await services.config.setValue(BACKGROUND_PREPARATION_KEY, enabled ? "true" : "false");
                if (unloaded || suffix !== preferenceScope()) {
                    return;
                }
                preference = { suffix, enabled };
                if (!enabled) {
                    stopPreparing();
                }
                request();
            });
        },
    };
}
