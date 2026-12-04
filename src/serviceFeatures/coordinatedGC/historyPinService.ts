import { deviceScopeKey } from "./deviceScope";
import { Semaphore, withSemaphore } from "octagonal-wheels/concurrency/semaphore";
import type { ObsidianLiveSyncSettings, RemoteDBSettings } from "@vrtmrz/livesync-commonlib/compat/common/types";
import type {
    DeviceAgreementAuthority,
    DeviceAgreementMember,
    DeviceSyncSummarySession,
} from "@vrtmrz/livesync-commonlib/replication";
import type { FileReflectionProvenanceStoreFactory } from "@/serviceModules/FileReflectionProvenance";
import type { DeviceObservationPrefix } from "./deviceObservations.types";
import { DEFAULT_HISTORY_PIN_SETTINGS, openHistoryPins, type HistoryPin, type HistoryPinSettings } from "./historyPins";
import { pruneExpiredHistoryPins, publishHistoryPins, readHistoryPins } from "./historyPinTransport";
import type { AgreementReportInspectionScope } from "./inspectAgreementReports";

type Binding = { remoteId: string; deviceId: string };

function isBinding(value: unknown): value is Binding {
    return (
        !!value &&
        typeof value === "object" &&
        "remoteId" in value &&
        typeof value.remoteId === "string" &&
        value.remoteId.length > 0 &&
        "deviceId" in value &&
        typeof value.deviceId === "string" &&
        value.deviceId.length > 0
    );
}

/** An offline lookup hint. Only a current CouchDB session can select the owner used for publication. */
function bindingKey(
    databaseId: string,
    settings: Pick<RemoteDBSettings, "couchDB_URI" | "couchDB_DBNAME">
): string | undefined {
    try {
        const endpoint = new URL(settings.couchDB_URI);
        return JSON.stringify([databaseId, endpoint.origin, endpoint.pathname, settings.couchDB_DBNAME]);
    } catch {
        return undefined;
    }
}

export function createHistoryPinService(
    storage: FileReflectionProvenanceStoreFactory,
    settings: () => Pick<
        ObsidianLiveSyncSettings,
        "couchDB_URI" | "couchDB_DBNAME" | "gcHistoryPinIntervalMinutes" | "gcHistoryPinMaxCount"
    >
) {
    const access = Semaphore(1);
    const bindings = storage.openSimpleStore<Binding>("gc-history-pin-bindings-v1");
    let current: { key: string | undefined; scope: string; store: ReturnType<typeof openHistoryPins> } | undefined;
    let checkedDirectory: string | undefined;
    let savedSettings: HistoryPinSettings | undefined;

    function readSettings(): HistoryPinSettings {
        const { gcHistoryPinIntervalMinutes: intervalMinutes, gcHistoryPinMaxCount: maxPins } = settings();
        return {
            intervalMinutes:
                intervalMinutes === 10 || intervalMinutes === 60
                    ? intervalMinutes
                    : DEFAULT_HISTORY_PIN_SETTINGS.intervalMinutes,
            maxPins: Number.isSafeInteger(maxPins) && maxPins >= 0 ? maxPins : DEFAULT_HISTORY_PIN_SETTINGS.maxPins,
        };
    }

    async function ownerStore(databaseId: string, check: () => void, remote?: Binding) {
        const key = bindingKey(databaseId, settings());
        if (!remote && current && current.key === key && key !== undefined) return current;
        const binding = remote ?? (key === undefined ? undefined : await bindings.get(key));
        check();
        if (!isBinding(binding)) return;
        const scope = deviceScopeKey(databaseId, binding);
        if (current?.scope !== scope || current.key !== key) {
            if (remote && key !== undefined)
                await bindings.set(key, { remoteId: remote.remoteId, deviceId: remote.deviceId });
            check();
            current = { key, scope, store: openHistoryPins(storage, scope) };
            checkedDirectory = undefined;
        }
        return current;
    }

    return {
        isCaptureEnabled: () => readSettings().maxPins > 0,
        refreshSettings() {
            const previous = savedSettings;
            const current = readSettings();
            savedSettings = current;
            return previous?.intervalMinutes !== current.intervalMinutes || previous?.maxPins !== current.maxPins;
        },
        capture(view: DeviceObservationPrefix, check: () => void): Promise<number | undefined> {
            return withSemaphore(access, async () => {
                check();
                const owner = await ownerStore(view.databaseId, check);
                return await owner?.store.capture(view, readSettings(), Date.now(), check);
            });
        },
        async publishForExchange(
            session: DeviceSyncSummarySession,
            authority: DeviceAgreementAuthority | undefined,
            view: DeviceObservationPrefix,
            check: () => void
        ) {
            if (
                !authority ||
                (authority.gc && authority.gc.state !== "open") ||
                !session.deviceIds.includes(session.deviceId)
            ) {
                return;
            }
            const now = Date.now();
            const snapshot = await withSemaphore(access, async () => {
                check();
                const owner = await ownerStore(view.databaseId, check, session);
                if (!owner) return;
                await owner.store.capture(view, readSettings(), now, check);
                const directory = await owner.store.directory(now);
                check();
                const signature = JSON.stringify([owner.scope, directory.pins]);
                if (checkedDirectory === signature) return;
                return { signature, directory };
            });
            if (!snapshot) return;
            // The caller serialises exchanges. Local capture can continue during upload.
            const result = await publishHistoryPins(session, view.databaseId, snapshot.directory, now, check);
            check();
            if (result === "published" || result === "unchanged" || result === "pin-too-large") {
                checkedDirectory = snapshot.signature;
            }
        },
        async forInspection(
            this: void,
            session: DeviceSyncSummarySession,
            members: readonly DeviceAgreementMember[],
            check: () => void
        ) {
            const pins: HistoryPin[] = [];
            const now = Date.now();
            for (const member of members) {
                check();
                if (member.deviceId === session.deviceId) {
                    const scope = deviceScopeKey(member.databaseId, { remoteId: session.remoteId, deviceId: member.deviceId });
                    const local = await withSemaphore(access, () => openHistoryPins(storage, scope).list(now)).catch(
                        (): HistoryPin[] => []
                    );
                    pins.push(...local);
                }
                const remote = await readHistoryPins(session, member, now, check).catch((): undefined => undefined);
                if (remote) pins.push(...remote);
            }
            check();
            return pins;
        },
        async pruneExpiredPins(
            this: void,
            remote: DeviceSyncSummarySession,
            scope: Pick<AgreementReportInspectionScope, "remoteId" | "observerDeviceId" | "controlRevision" | "members">,
            runId: string,
            check: () => void
        ) {
            check();
            if (remote.remoteId !== scope.remoteId || remote.deviceId !== scope.observerDeviceId) return;
            const authority = await remote.readAgreementAuthority?.();
            const lock = authority?.gc;
            if (
                !lock ||
                (lock.state !== "preparing" && lock.state !== "reconciling") ||
                lock.owner !== remote.deviceId ||
                lock.runId !== runId ||
                authority.revision !== scope.controlRevision
            ) {
                return;
            }
            const now = Date.now();
            for (const member of scope.members) {
                check();
                await pruneExpiredHistoryPins(remote, member, now, check);
            }
        },
        clear(databaseId: string, check: () => void) {
            return withSemaphore(access, async () => {
                check();
                const owner = await ownerStore(databaseId, check);
                if (!owner) throw new Error("Connect to this remote before clearing its history Pins.");
                await owner.store.clear();
                checkedDirectory = undefined;
            });
        },
        retire() {
            current = undefined;
            checkedDirectory = undefined;
        },
    };
}

export type HistoryPinService = ReturnType<typeof createHistoryPinService>;
