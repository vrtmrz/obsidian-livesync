import { REMOTE_COUCHDB, type ObsidianLiveSyncSettings } from "@vrtmrz/livesync-commonlib/compat/common/types";
import type { CouchDBGcMembershipSnapshot, CouchDBGcRemoveDeviceRequest } from "@vrtmrz/livesync-commonlib/replication";
import type { DeviceMembershipManagement } from "@/serviceFeatures/coordinatedGC/deviceMembership";
import type { JoinedDevicesCoordinatedGcProjection, JoinedDevicesGcMembership } from "./types";

/** Keep membership writes bound to the control revision that the user reviewed. */
export function createJoinedDevicesMembership(
    settings: ObsidianLiveSyncSettings,
    management: DeviceMembershipManagement,
    signal: AbortSignal,
    checkCurrent: () => void
) {
    const removals = new Map<string, CouchDBGcRemoveDeviceRequest>();
    let readmission: CouchDBGcRemoveDeviceRequest | undefined;

    async function refresh(ownId: string, milestonePresent: boolean): Promise<JoinedDevicesCoordinatedGcProjection> {
        removals.clear();
        readmission = undefined;
        if (!milestonePresent || settings.remoteType !== REMOTE_COUCHDB) return { kind: "unavailable" };
        let snapshot: CouchDBGcMembershipSnapshot;
        try {
            snapshot = await management.read(settings, signal);
        } catch {
            checkCurrent();
            return { kind: "unavailable" };
        }
        checkCurrent();
        const { authority, binding, lastAppliedGC } = snapshot;
        if (binding.deviceId !== ownId || !authority.gc || !authority.revision || !authority.members) {
            return { kind: "unavailable" };
        }
        const open = authority.gc.state === "open";
        const scope = {
            remoteId: binding.remoteId,
            completedGeneration: authority.gc.completedGeneration,
            expectedRevision: authority.revision,
            signal,
        };
        const active = authority.members.some((member) =>
            member.deviceId === ownId && member.databaseId === binding.databaseId
        );
        const participants = Object.create(null) as Record<string, JoinedDevicesGcMembership>;
        for (const { deviceId, databaseId } of authority.members) {
            if (deviceId === ownId) continue;
            participants[deviceId] = "active";
            if (open && active) removals.set(deviceId, { ...scope, deviceId, databaseId });
        }
        for (const { deviceId } of authority.excluded ?? []) {
            if (deviceId !== ownId) participants[deviceId] = "excluded";
        }
        const excluded = authority.excluded?.find((member) => member.deviceId === ownId);
        const projection = { kind: "available", locked: !open, participants } as const;
        if (excluded) {
            const eligible = lastAppliedGC === scope.completedGeneration && excluded.databaseId === binding.databaseId;
            if (eligible && open) readmission = { ...scope, deviceId: ownId, databaseId: binding.databaseId };
            return {
                ...projection,
                self: { membership: "excluded", rejoin: eligible ? "eligible" : "fresh-fetch-required" },
            };
        }
        return { ...projection, self: { membership: active ? "active" : "unknown" } };
    }

    return {
        refresh,
        async removeFromRemote(id: string) {
            checkCurrent();
            const request = removals.get(id);
            if (!request) throw new Error("The reviewed membership does not permit removing this device.");
            await management.remove(settings, request);
            checkCurrent();
        },
        async rejoinRemote() {
            checkCurrent();
            if (!readmission) throw new Error("The reviewed membership does not permit rejoining this remote.");
            await management.rejoin(settings, readmission);
            checkCurrent();
        },
    };
}
