import { REMOTE_COUCHDB, type ObsidianLiveSyncSettings } from "@vrtmrz/livesync-commonlib/compat/common/types";
import {
    isActiveReplicatorContextBoundToSetting,
    type ActiveReplicatorContext,
} from "@vrtmrz/livesync-commonlib/replication";

/** Whether this Vault has completed setup and selected CouchDB. */
export function hasConfiguredCouchDB(settings: Pick<ObsidianLiveSyncSettings, "isConfigured" | "remoteType">): boolean {
    return !!settings.isConfigured && settings.remoteType === REMOTE_COUCHDB;
}

/** Verify the provider and remote settings that own a bounded GC operation. */
export function isCurrentGCProvider(context: ActiveReplicatorContext, settings: ObsidianLiveSyncSettings): boolean {
    return context.provider.kind === REMOTE_COUCHDB && isActiveReplicatorContextBoundToSetting(context, settings);
}
