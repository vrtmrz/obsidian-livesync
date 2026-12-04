import { isCurrentGCProvider } from "./providerSession.predicates";
import type { ObsidianLiveSyncSettings } from "@vrtmrz/livesync-commonlib/compat/common/types";
import type { NecessaryServices } from "@vrtmrz/livesync-commonlib/compat/interfaces/ServiceModule";
import type {
    CouchDBGCCollectionManagement,
    CouchDBGCDeviceManagement,
    CouchDBGCDeviceSyncSummaryManagement,
    CouchDBGCProviderCapabilities,
} from "@vrtmrz/livesync-commonlib/replication";

/** Acquire an active CouchDB session for the duration of each requested operation. */
export function createGCProviderSession(services: NecessaryServices<"replicator", never>["services"]) {
    async function withCapabilities<T>(
        settings: ObsidianLiveSyncSettings,
        use: (capabilities: CouchDBGCProviderCapabilities) => Promise<T>
    ): Promise<T> {
        const admitted = await services.replicator.runWithActiveReplicatorContext(async (context) => {
            if (!isCurrentGCProvider(context, settings)) {
                throw new Error("The active Replicator does not match this CouchDB configuration.");
            }
            const capabilities = context.replicator.couchDBGC;
            if (!capabilities) {
                throw new Error("This CouchDB Replicator does not support coordinated Garbage Collection.");
            }
            const value = await services.replicator.runBoundedRemoteActivity(() => use(capabilities));
            return { value };
        });
        if (admitted === undefined) {
            throw new Error("The active CouchDB Replicator is unavailable for Garbage Collection management.");
        }
        return admitted.value;
    }

    async function withManagement<T>(
        settings: ObsidianLiveSyncSettings,
        use: (management: CouchDBGCCollectionManagement) => Promise<T>
    ): Promise<T> {
        return await withCapabilities(settings, (capabilities) => {
            if (!capabilities.management) {
                throw new Error("This CouchDB Replicator does not support coordinated Garbage Collection management.");
            }
            return use(capabilities.management);
        });
    }

    async function withMembership<T>(
        settings: ObsidianLiveSyncSettings,
        use: (management: CouchDBGCDeviceManagement) => Promise<T>
    ): Promise<T> {
        return await withCapabilities(settings, (capabilities) => {
            if (!capabilities.deviceManagement) {
                throw new Error("This CouchDB Replicator does not support Device Review membership management.");
            }
            return use(capabilities.deviceManagement);
        });
    }

    async function withCollectionSession<T>(
        settings: ObsidianLiveSyncSettings,
        use: (management: CouchDBGCCollectionManagement, summaries: CouchDBGCDeviceSyncSummaryManagement) => Promise<T>
    ): Promise<T> {
        return await withCapabilities(settings, (capabilities) => {
            if (!capabilities.management || !capabilities.deviceSyncSummary) {
                throw new Error("This CouchDB Replicator does not support the reviewed collection session.");
            }
            return use(capabilities.management, capabilities.deviceSyncSummary);
        });
    }
    return { withManagement, withMembership, withCollectionSession };
}

export type GCProviderSession = ReturnType<typeof createGCProviderSession>;
