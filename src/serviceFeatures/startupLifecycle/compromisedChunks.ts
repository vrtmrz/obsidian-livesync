import { LOG_LEVEL_NOTICE, LOG_LEVEL_VERBOSE } from "@vrtmrz/livesync-commonlib/compat/common/logger";
import type { ObsidianLiveSyncSettings } from "@vrtmrz/livesync-commonlib/compat/common/types";
import { countCompromisedChunks } from "@vrtmrz/livesync-commonlib/compat/pouchdb/negotiation";
import type { Rebuilder } from "@vrtmrz/livesync-commonlib/compat/interfaces/DatabaseRebuilder";
import type { Confirm } from "@vrtmrz/livesync-commonlib/compat/interfaces/Confirm";
import type { LiveSyncLocalDB } from "@vrtmrz/livesync-commonlib/compat/pouchdb/LiveSyncLocalDB";
import type { LogFunction } from "@vrtmrz/livesync-commonlib/compat/services/lib/logUtils";
import { $msg } from "@/common/translation";

interface CompromisedChunkCounter {
    countCompromisedChunks(): Promise<number | boolean>;
}

/** Focused collaborators for checking and recovering insecure chunks. */
export interface CompromisedChunksDependencies {
    readonly settings: Pick<ObsidianLiveSyncSettings, "encrypt">;
    readonly localDatabase: Pick<LiveSyncLocalDB, "readFromDatabase">;
    readonly isOnline: boolean | (() => boolean);
    readonly getActiveReplicator: () => object | undefined;
    readonly confirm: Pick<Confirm, "askSelectStringDialogue">;
    readonly rebuilder: Pick<Rebuilder, "scheduleRebuild" | "scheduleFetch">;
    readonly performRestart: () => void;
    readonly log: LogFunction;
}

function hasCompromisedChunkCounter(value: object | undefined): value is CompromisedChunkCounter {
    return (
        value !== undefined && "countCompromisedChunks" in value && typeof value.countCompromisedChunks === "function"
    );
}

function readOnline(value: boolean | (() => boolean)): boolean {
    return typeof value === "function" ? value() : value;
}

/**
 * Check local and active-remote databases for insecure chunks and apply the
 * former rebuild, fetch, or dismiss dialogue semantics.
 */
export async function checkCompromisedChunks(dependencies: CompromisedChunksDependencies): Promise<boolean> {
    dependencies.log(`Checking chunk safety...`, LOG_LEVEL_VERBOSE);
    if (!dependencies.settings.encrypt) {
        // If not encrypted, we do not need to check for compromised chunks.
        return true;
    }
    // Check local database for compromised chunks
    const localCompromised = await dependencies.localDatabase
        .readFromDatabase(countCompromisedChunks)
        .catch(() => false as const);
    const remote = dependencies.getActiveReplicator();
    const remoteCheck =
        readOnline(dependencies.isOnline) && hasCompromisedChunkCounter(remote)
            ? await remote.countCompromisedChunks().catch(() => false as const)
            : undefined;
    if (localCompromised === false) {
        dependencies.log(`Failed to complete the local chunk safety check.`, LOG_LEVEL_NOTICE);
        return false;
    }
    if (remoteCheck === false) {
        dependencies.log(`Skipped the remote chunk safety check. Continuing as if offline.`, LOG_LEVEL_NOTICE);
    }
    const remoteCompromised = remoteCheck === false || remoteCheck === undefined ? 0 : remoteCheck;
    if (remoteCompromised === 0 && localCompromised === 0) {
        return true;
    }
    dependencies.log(
        typeof remoteCheck === "number"
            ? `Found insecure chunks: ${localCompromised} in local, ${remoteCheck} in remote.`
            : `Found ${localCompromised} insecure ${localCompromised === 1 ? "chunk" : "chunks"} locally. Remote count unknown.`,
        LOG_LEVEL_NOTICE
    );
    const title = $msg("moduleMigration.insecureChunkExist.title");
    const msg = $msg("moduleMigration.insecureChunkExist.message");
    const REBUILD = $msg("moduleMigration.insecureChunkExist.buttons.rebuild");
    const FETCH = $msg("moduleMigration.insecureChunkExist.buttons.fetch");
    const DISMISS = $msg("moduleMigration.insecureChunkExist.buttons.later");
    const buttons = [REBUILD, FETCH, DISMISS];
    if (remoteCompromised != 0) {
        buttons.splice(buttons.indexOf(FETCH), 1);
    }
    const result = await dependencies.confirm.askSelectStringDialogue(msg, buttons, {
        title,
        defaultAction: DISMISS,
        timeout: 0,
    });
    if (result === REBUILD) {
        // Rebuild the database
        await dependencies.rebuilder.scheduleRebuild();
        dependencies.performRestart();
        return false;
    } else if (result === FETCH) {
        // Fetch the latest data from remote
        await dependencies.rebuilder.scheduleFetch();
        dependencies.performRestart();
        return false;
    } else {
        // User chose to dismiss the issue
        dependencies.log($msg("moduleMigration.insecureChunkExist.laterMessage"), LOG_LEVEL_NOTICE);
    }
    return true;
}
