import type { NecessaryServices } from "@vrtmrz/livesync-commonlib/compat/interfaces/ServiceModule";
import {
    NODEINFO_DOCID,
    REMOTE_COUCHDB,
    REMOTE_MINIO,
    type EntryNodeInfo,
    type RemoteDBSettings,
} from "@vrtmrz/livesync-commonlib/compat/common/types";
import { REMOTE_RESOURCE_KINDS, type JoinedDevicesSnapshot } from "@vrtmrz/livesync-commonlib/replication";
import type { ObsidianNoticeGroups } from "@/modules/services/ObsidianNoticeGroups";
import JoinedDevicesDialog from "./joinedDevices/JoinedDevicesDialog.svelte";
import { withOwnedRemoteResource } from "@/common/core/replication/ownedRemoteResource";
import {
    getCouchDBReplicatorConfigurationIdentity,
    getObjectStorageReplicatorConfigurationIdentity,
} from "@/common/core/replication/configurationIdentity";
import { $msg } from "@/common/translation";
import { OPEN_JOINED_DEVICES } from "./joinedDevices/command";
import { differentDeviceVersions, joinedDevicesView } from "./joinedDevices/view";
import { createCoordinatedGCForHost } from "@/serviceFeatures/coordinatedGC/maintenanceHost.ts";
import type { JoinedDevicesDialogOptions, JoinedDevicesGCState } from "./joinedDevices/types";

type JoinedDevicesHost = NecessaryServices<
    | "API"
    | "UI"
    | "setting"
    | "database"
    | "databaseEvents"
    | "context"
    | "replicator"
    | "replication"
    | "remote"
    | "appLifecycle"
    | "config",
    never
>;
const noticeGroup = "joined-device-versions";
const hiddenVersionNoticeDeviceIdsKey = "joined-devices-hidden-version-notice-device-ids";

function remoteIdentity(settings: RemoteDBSettings): string | undefined {
    if (settings.remoteType === REMOTE_COUCHDB && settings.couchDB_URI && settings.couchDB_DBNAME) {
        return getCouchDBReplicatorConfigurationIdentity(settings);
    }
    if (settings.remoteType === REMOTE_MINIO && settings.endpoint && settings.bucket) {
        return getObjectStorageReplicatorConfigurationIdentity(settings);
    }
    return undefined;
}

/** Own the dialogue, advisory Notices, and their per-session state for one host. */
export function useJoinedDevicesFeature(host: JoinedDevicesHost, notices: ObsidianNoticeGroups): void {
    const { services } = host;
    let disposed = false;
    let active: AbortController | undefined;
    let checking = false;
    let lastCheck: { identity: string; at: number } | undefined;
    const notified = new Map<string, Set<string>>();
    const available = () =>
        !disposed &&
        services.database.isDatabaseReady() &&
        remoteIdentity(services.setting.currentSettings()) !== undefined;

    const getHiddenVersionNoticeDeviceIds = async (): Promise<string[]> => {
        const stored = await services.config.getObject(hiddenVersionNoticeDeviceIdsKey);
        return Array.isArray(stored) ? stored.filter((id): id is string => typeof id === "string") : [];
    };

    const notify = (
        snapshot: JoinedDevicesSnapshot,
        ownId: string,
        identity: string,
        hiddenDeviceIds: readonly string[]
    ) => {
        if (disposed || identity !== remoteIdentity(services.setting.currentSettings())) return;
        const version = services.API.getPluginVersion();
        const differences = differentDeviceVersions(snapshot, ownId, version, hiddenDeviceIds);
        const seen = notified.get(identity) ?? new Set<string>();
        notified.set(identity, seen);
        let updated = false;
        for (const direction of ["newer", "older"] as const) {
            const versions = differences[direction];
            if (versions.length === 0) continue;
            const key = JSON.stringify([version, direction, versions]);
            if (seen.has(key)) continue;
            seen.add(key);
            notices.setItem(noticeGroup, direction, {
                message:
                    direction === "newer"
                        ? $msg("Newer Self-hosted LiveSync versions detected: ${versions}.", {
                              versions: versions.join(", "),
                          })
                        : $msg("Older Self-hosted LiveSync versions detected: ${versions}.", {
                              versions: versions.join(", "),
                          }),
            });
            updated = true;
        }
        if (!updated) return;
        notices.removeItem(noticeGroup, "review");
        notices.setItem(noticeGroup, "review", {
            message: $msg("Reviewing and aligning Self-hosted LiveSync versions across devices is recommended."),
            action: {
                label: $msg("Review devices"),
                onSelect: () => {
                    if (!disposed && identity === remoteIdentity(services.setting.currentSettings())) {
                        void services.UI.commands.invoke(OPEN_JOINED_DEVICES, undefined);
                    }
                },
            },
        });
        notices.finish(noticeGroup, { durationMs: 15000 });
    };

    type JoinedDevicesOperations = JoinedDevicesDialogOptions & { close(): Promise<void> };
    const createOperations = (controller: AbortController, includeGC = true): JoinedDevicesOperations => {
        const settings = services.setting.currentSettings();
        const identity = remoteIdentity(settings);
        const database = services.database.localDatabase;
        const assertCurrent = () => {
            const currentSettings = services.setting.currentSettings();
            if (
                disposed ||
                controller.signal.aborted ||
                !identity ||
                identity !== remoteIdentity(currentSettings) ||
                !services.database.isDatabaseReady() ||
                services.database.localDatabase !== database
            ) {
                throw new Error("Joined devices are no longer available for this dialogue");
            }
            return currentSettings;
        };
        const gc =
            includeGC && settings.remoteType === REMOTE_COUCHDB
                ? createCoordinatedGCForHost(host, controller.signal)
                : undefined;
        const ownId = async () => {
            assertCurrent();
            const info = await database.getRaw<EntryNodeInfo>(NODEINFO_DOCID);
            assertCurrent();
            if (typeof info.nodeid !== "string" || !info.nodeid) throw new Error("Device identity is unavailable");
            return info.nodeid;
        };
        return {
            setVersionNoticesHidden: async (id, hidden) => {
                if (id === (await ownId())) {
                    throw new Error("Version Notices cannot be hidden for this device");
                }
                const hiddenIds = new Set(await getHiddenVersionNoticeDeviceIds());
                assertCurrent();
                if (hidden) {
                    hiddenIds.add(id);
                } else {
                    hiddenIds.delete(id);
                }
                await services.config.setObject(hiddenVersionNoticeDeviceIdsKey, [...hiddenIds]);
                assertCurrent();
                notified.delete(identity!);
                notices.hide(noticeGroup);
            },
            refresh: async () => {
                const id = await ownId();
                const currentSettings = assertCurrent();
                const resource = await services.replicator.createRemoteResource(
                    REMOTE_RESOURCE_KINDS.JOINED_DEVICES,
                    currentSettings
                );
                if (!resource) throw new Error("Joined devices are unavailable");
                const snapshot = await withOwnedRemoteResource(resource, async (ownedResource) => {
                    assertCurrent();
                    return await ownedResource.read();
                });
                assertCurrent();
                const hiddenIds = await getHiddenVersionNoticeDeviceIds().catch((): string[] => []);
                let membership: JoinedDevicesGCState | undefined;
                let gcMembershipWarning: string | undefined;
                if (gc) {
                    try {
                        const observed = await gc.readMembership();
                        if (observed) {
                            membership = observed;
                        }
                    } catch {
                        // The milestone list is still useful when the separate GC inspection fails.
                        gcMembershipWarning = "Coordinated GC membership could not be loaded. Refresh to try again.";
                    }
                }
                assertCurrent();
                notify(snapshot, id, identity!, hiddenIds);
                const view = joinedDevicesView(
                    snapshot,
                    {
                        id,
                        platform: services.API.getPlatform(),
                        pluginVersion: services.API.getPluginVersion(),
                        appVersion: services.API.getAppVersion(),
                    },
                    hiddenIds,
                    membership
                );
                return { ...view, gcMembershipWarning };
            },
            removeFromGC: async (target) => {
                if (target.member.deviceId === target.target.deviceId) {
                    throw new Error("This device cannot be removed from Coordinated GC here.");
                }
                if (!gc) {
                    throw new Error("Coordinated GC is unavailable for this dialogue.");
                }
                await gc.removeMember(target.target, target.member);
            },
            forget: async (id) => {
                if (id === (await ownId())) throw new Error("This device cannot be forgotten");
                const currentSettings = assertCurrent();
                const resource = await services.replicator.createRemoteResource(
                    REMOTE_RESOURCE_KINDS.JOINED_DEVICES,
                    currentSettings
                );
                if (!resource) throw new Error("Joined devices are unavailable");
                return withOwnedRemoteResource(resource, async (ownedResource) => {
                    assertCurrent();
                    const result = await ownedResource.forget(id);
                    assertCurrent();
                    return result;
                });
            },
            cancel: () => controller.abort(),
            close: async () => {
                await gc?.close();
            },
        };
    };

    const unregister = services.UI.commands.register(OPEN_JOINED_DEVICES, async () => {
        if (!available()) return "unavailable";
        if (active) return "already-open";
        const controller = new AbortController();
        active = controller;
        let operations: JoinedDevicesOperations | undefined;
        try {
            operations = createOperations(controller);
            await services.UI.dialogManager.open<"close", JoinedDevicesDialogOptions>(
                JoinedDevicesDialog,
                operations
            );
        } catch {
            // The host may close its dialogues during unload.
        } finally {
            controller.abort();
            await operations?.close();
            if (active === controller) active = undefined;
        }
        return "closed";
    });

    const checkVersions = () => {
        if (!available() || checking) return;
        const identity = remoteIdentity(services.setting.currentSettings())!;
        if (lastCheck?.identity === identity && Date.now() - lastCheck.at < 60000) return;
        lastCheck = { identity, at: Date.now() };
        checking = true;
        const controller = new AbortController();
        void Promise.resolve()
            .then(() => createOperations(controller, false).refresh())
            .catch(() => {
                // Advisory inspection never changes the outcome of synchronisation.
            })
            .finally(() => {
                controller.abort();
                checking = false;
            });
    };
    const stopBeforeReplicate = services.replication.onBeforeReplicate.addHandler(() => {
        checkVersions();
        return Promise.resolve(true);
    });
    services.appLifecycle.onInitialise.addHandler(() => {
        services.API.addCommand({
            id: "joined-devices",
            name: $msg("Review devices"),
            icon: "monitor-smartphone",
            checkCallback: (checking) => {
                if (!available()) return false;
                if (!checking) void services.UI.commands.invoke(OPEN_JOINED_DEVICES, undefined);
                return true;
            },
        });
        return Promise.resolve(true);
    });
    services.appLifecycle.onUnload.addHandler(() => {
        disposed = true;
        active?.abort();
        unregister();
        stopBeforeReplicate();
        notices.hide(noticeGroup);
        notified.clear();
        return Promise.resolve(true);
    });
}
