import type { CLICommand, CLIVaultSyncMode } from "./types";

const fetchMode: CLIVaultSyncMode = {
    watchFiles: false,
    reflectReplicationResults: true,
    scanOnStartup: false,
    startupDatabaseOptions: {
        ignoreSuspending: false,
        continueOnFileFailure: false,
        discardReplicationResultSnapshotOnReset: true,
    },
};

// Commands which synchronise a physical Vault with the local database.
const VAULT_SYNC_MODES: Readonly<Partial<Record<CLICommand, CLIVaultSyncMode>>> = {
    daemon: {
        watchFiles: true,
        reflectReplicationResults: true,
        startupDatabaseOptions: { ignoreSuspending: false, continueOnFileFailure: true },
    },
    mirror: {
        watchFiles: false,
        reflectReplicationResults: false,
        startupDatabaseOptions: { ignoreSuspending: true, continueOnFileFailure: false },
    },
    rebuild: {
        watchFiles: false,
        reflectReplicationResults: false,
        scanOnStartup: false,
        startupDatabaseOptions: {
            ignoreSuspending: false,
            continueOnFileFailure: false,
            discardReplicationResultSnapshotOnReset: true,
        },
    },
    fetch: fetchMode,
    "fetch-fast": fetchMode,
};

/** Return the command's Vault policy, if it performs Vault synchronisation. */
export function getVaultSyncMode(command?: CLICommand): CLIVaultSyncMode | undefined {
    return command === undefined ? undefined : VAULT_SYNC_MODES[command];
}

/** Test whether the command scans the Vault against the local database while it starts. */
export function scansVaultOnStartup(command?: CLICommand): boolean {
    const mode = getVaultSyncMode(command);
    return mode !== undefined && mode.scanOnStartup !== false;
}
