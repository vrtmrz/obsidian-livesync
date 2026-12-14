import { LiveSyncBaseCore } from "@/LiveSyncBaseCore";
import type { ObsidianLiveSyncSettings } from "@vrtmrz/livesync-commonlib/compat/common/types";
import type { NodeServiceContext } from "@/apps/cli/services/NodeServiceContext";
import type { UseP2PReplicatorResult } from "@vrtmrz/livesync-commonlib/p2p";
import type { ReplicationSchedulingControl } from "@/serviceFeatures/replicationScheduling";
import type { StartupScanPolicy } from "@vrtmrz/livesync-commonlib/compat/services/base/ControlService";

/** Scan and snapshot handling chosen by the CLI command. */
export type CLIStartupDatabaseOptions = Pick<StartupScanPolicy, "ignoreSuspending" | "continueOnFileFailure"> & {
    readonly discardReplicationResultSnapshotOnReset?: boolean;
};

/** Vault synchronisation mode owned by the CLI command table. */
export interface CLIVaultSyncMode {
    readonly watchFiles: boolean;
    readonly reflectReplicationResults: boolean;
    readonly scanOnStartup?: boolean;
    readonly startupDatabaseOptions: CLIStartupDatabaseOptions;
}

export type FetchCommand = "fetch" | "fetch-fast";

export type CLICommand =
    | "daemon"
    | "sync"
    | "journal-skip"
    | "p2p-peers"
    | "p2p-sync"
    | "p2p-host"
    | "push"
    | "pull"
    | "pull-rev"
    | "setup"
    | "put"
    | "cat"
    | "cat-rev"
    | "ls"
    | "info"
    | "rm"
    | "resolve"
    | "mirror"
    | "rebuild"
    | FetchCommand
    | "remote-add"
    | "remote-rm"
    | "remote-ls"
    | "remote-export"
    | "remote-set"
    | "remote-activate"
    | "mark-resolved"
    | "unlock-remote"
    | "lock-remote"
    | "remote-status"
    | "init-settings";

export function isFetchCommand(command: CLICommand): command is FetchCommand {
    return command === "fetch" || command === "fetch-fast";
}

export interface CLIOptions {
    databasePath?: string;
    vaultPath?: string;
    settingsPath?: string;
    verbose?: boolean;
    debug?: boolean;
    force?: boolean;
    /** One explicit fetch-fast invocation may apply retained logical deletions to the Vault. */
    deleteRemoteDeleted?: boolean;
    writeSettings?: boolean;
    /** Restore the former zero exit code after a returned remote-administration verification failure. */
    compatRemoteAdminExitZero?: boolean;
    /** Per-invocation opt-in; configured DB protection remains effective and no setting is saved. */
    includeDbLikeDirs?: boolean;
    command: CLICommand;
    commandArgs: string[];
    interval?: number;
}

export type CLIP2PHostSettings = Pick<
    ObsidianLiveSyncSettings,
    | "P2P_Enabled"
    | "P2P_AutoAccepting"
    | "P2P_AutoStart"
    | "P2P_AutoBroadcast"
    | "P2P_AutoSyncPeers"
    | "P2P_AutoWatchPeers"
>;

export interface CLICommandContext {
    databasePath: string;
    vaultPath: string;
    core: LiveSyncBaseCore<NodeServiceContext, never>;
    /** Host-composition view used only to coordinate daemon-owned recurring work. */
    replicationScheduling: ReplicationSchedulingControl;
    /** Current-result contract owned by the P2P service feature. */
    p2pReplicator?: UseP2PReplicatorResult;
    settingsPath: string;
    /** Configured P2P policy before temporary CLI startup suspension. */
    originalP2PSettings: CLIP2PHostSettings;
    originalSyncSettings: Pick<
        ObsidianLiveSyncSettings,
        | "liveSync"
        | "syncOnStart"
        | "periodicReplication"
        | "syncOnSave"
        | "syncOnEditorSave"
        | "syncOnFileOpen"
        | "syncAfterMerge"
    >;
}

export const VALID_COMMANDS = new Set([
    "daemon",
    "sync",
    "journal-skip",
    "p2p-peers",
    "p2p-sync",
    "p2p-host",
    "push",
    "pull",
    "pull-rev",
    "setup",
    "put",
    "cat",
    "cat-rev",
    "ls",
    "info",
    "rm",
    "resolve",
    "mirror",
    "rebuild",
    "fetch",
    "fetch-fast",
    "remote-add",
    "remote-rm",
    "remote-ls",
    "remote-export",
    "remote-set",
    "remote-activate",
    "mark-resolved",
    "unlock-remote",
    "lock-remote",
    "remote-status",
    "init-settings",
] as const);

export function isCLICommand(value: string): value is CLICommand {
    return (VALID_COMMANDS as ReadonlySet<string>).has(value);
}
