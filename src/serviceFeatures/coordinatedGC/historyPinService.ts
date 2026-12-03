import { Semaphore, withSemaphore } from "octagonal-wheels/concurrency/semaphore";
import type { RemoteDBSettings } from "@vrtmrz/livesync-commonlib/compat/common/types";
import type { IConfigService } from "@vrtmrz/livesync-commonlib/compat/services/base/IService";
import type { DeviceAgreementMember, DeviceSyncSummarySession } from "@vrtmrz/livesync-commonlib/replication";
import type { FileReflectionProvenanceStoreFactory } from "@/serviceModules/FileReflectionProvenance";
import type { PreparedDeviceObservations } from "./index";
import { DEFAULT_HISTORY_PIN_SETTINGS, openHistoryPins, type HistoryPin, type HistoryPinSettings } from "./historyPins";
import { publishHistoryPins, readHistoryPins } from "./historyPinTransport";

const PREFERENCE = "gc-history-pin-settings";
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

function validSettings(value: unknown): value is HistoryPinSettings {
    return (
        !!value &&
        typeof value === "object" &&
        "intervalMinutes" in value &&
        (value.intervalMinutes === 10 || value.intervalMinutes === 60) &&
        "maxPins" in value &&
        typeof value.maxPins === "number" &&
        Number.isSafeInteger(value.maxPins) &&
        value.maxPins >= 0
    );
}

/** An offline lookup hint. Only a current CouchDB session can select the owner used for publication. */
function bindingKey(databaseId: string, settings: RemoteDBSettings): string | undefined {
    try {
        const endpoint = new URL(settings.couchDB_URI);
        return JSON.stringify([databaseId, endpoint.origin, endpoint.pathname, settings.couchDB_DBNAME]);
    } catch {
        return undefined;
    }
}

export function createHistoryPinService(
    storage: FileReflectionProvenanceStoreFactory,
    config: IConfigService,
    settings: () => RemoteDBSettings
) {
    const access = Semaphore(1);
    const bindings = storage.openSimpleStore<Binding>("gc-history-pin-bindings-v1");
    let preference: HistoryPinSettings | undefined;
    let current: { key: string | undefined; scope: string; store: ReturnType<typeof openHistoryPins> } | undefined;
    let checkedDirectory: string | undefined;

    async function readSettings(): Promise<HistoryPinSettings> {
        if (!preference) {
            const value = await config.getObject(PREFERENCE, {});
            preference = validSettings(value) ? value : DEFAULT_HISTORY_PIN_SETTINGS;
        }
        return { ...preference };
    }

    async function ownerStore(databaseId: string, check: () => void, remote?: Binding) {
        const key = bindingKey(databaseId, settings());
        if (!remote && current && current.key === key && key !== undefined) return current;
        const binding = remote ?? (key === undefined ? undefined : await bindings.get(key));
        check();
        if (!isBinding(binding)) return;
        const scope = JSON.stringify([databaseId, binding.remoteId, binding.deviceId]);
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
        readSettings: () => withSemaphore(access, readSettings),
        setSettings(update: Partial<HistoryPinSettings>) {
            return withSemaphore(access, async () => {
                const value = { ...(await readSettings()), ...update };
                if (!validSettings(value)) throw new Error("Invalid history Pin settings.");
                await config.setObject(PREFERENCE, { intervalMinutes: value.intervalMinutes, maxPins: value.maxPins });
                preference = { ...value };
            });
        },
        capture(view: PreparedDeviceObservations, check: () => void) {
            return withSemaphore(access, async () => {
                check();
                const owner = await ownerStore(view.databaseId, check);
                if (owner) await owner.store.capture(view, await readSettings(), Date.now(), check);
            });
        },
        async exchange(session: DeviceSyncSummarySession, view: PreparedDeviceObservations, check: () => void) {
            const now = Date.now();
            const snapshot = await withSemaphore(access, async () => {
                check();
                const owner = await ownerStore(view.databaseId, check, session);
                if (!owner) return;
                await owner.store.capture(view, await readSettings(), now, check);
                const directory = await owner.store.directory(now);
                check();
                const signature = JSON.stringify([owner.scope, directory.pins]);
                if (checkedDirectory === signature) return;
                return { signature, directory };
            });
            if (!snapshot) return;
            // Summary exchange serialises remote writers. Local preparation can continue during upload.
            const result = await publishHistoryPins(session, view.databaseId, snapshot.directory, now, check);
            check();
            if (result === "published" || result === "unchanged" || result === "pin-too-large") {
                checkedDirectory = snapshot.signature;
            }
        },
        async forInspection(
            session: DeviceSyncSummarySession,
            members: readonly DeviceAgreementMember[],
            check: () => void
        ) {
            const pins: HistoryPin[] = [];
            const now = Date.now();
            for (const member of members) {
                check();
                if (member.deviceId === session.deviceId) {
                    const scope = JSON.stringify([member.databaseId, session.remoteId, member.deviceId]);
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
            preference = undefined;
        },
    };
}

export type HistoryPinService = ReturnType<typeof createHistoryPinService>;
