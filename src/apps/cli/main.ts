import { useP2PSettingsPreparation } from "@/serviceFeatures/useP2PSettingsPreparation";
import { NodeServiceContext, NodeServiceHub } from "./services/NodeServiceHub";
import { LiveSyncBaseCore } from "@/LiveSyncBaseCore";
import { initialiseServiceModulesCLI } from "./serviceModules/CLIServiceModules";
import {
    LOG_LEVEL_VERBOSE,
    type LOG_LEVEL,
    type ObsidianLiveSyncSettings,
} from "@vrtmrz/livesync-commonlib/compat/common/types";
import type { InjectableServiceHub } from "@vrtmrz/livesync-commonlib/compat/services/implements/injectable/InjectableServiceHub";
import type { InjectableSettingService } from "@vrtmrz/livesync-commonlib/compat/services/implements/injectable/InjectableSettingService";
import {
    LOG_LEVEL_DEBUG,
    setGlobalLogFunction,
    defaultLoggerEnv,
    LOG_LEVEL_INFO,
    LOG_LEVEL_URGENT,
    LOG_LEVEL_NOTICE,
} from "octagonal-wheels/common/logger";
import { runCommand } from "./commands/runCommand";
import {
    getJournalMaintenanceArgumentUsage,
    isCLICommand,
    isFetchCommand,
    parseJournalMaintenanceRequest,
} from "./commands/types";
import type { CLICommand, CLICommandContext, CLIOptions } from "./commands/types";
import { getVaultSyncMode, scansVaultOnStartup } from "./commands/vaultSyncModes";
import { getForceRequirementError } from "./commands/utils";
import { getPathFromUXFileInfo } from "@vrtmrz/livesync-commonlib/compat/common/typeUtils";
import { stripAllPrefixes } from "@vrtmrz/livesync-commonlib/compat/string_and_binary/path";
import { IgnoreRules } from "./serviceModules/IgnoreRules";
import { isIgnoredFilePath, toVaultRelativePath, type CLIPathFilterOptions } from "./cliPathFilter";
import { parseFilePath, type FilePath } from "@vrtmrz/livesync-commonlib/storage";
import { useP2PReplicatorFeature, type UseP2PReplicatorResult } from "@vrtmrz/livesync-commonlib/p2p";
import { useOfflineScanner } from "@vrtmrz/livesync-commonlib/compat/serviceFeatures/offlineScanner";
import type { ReplicationSchedulingControl } from "@/serviceFeatures/replicationScheduling";
import { registerDatabaseOpenAfterSettings } from "@/serviceFeatures/startupDatabase";
import { createNodeStandardIo, fsPromises as fs, path } from "@vrtmrz/livesync-commonlib/node";
import type { StandardIo } from "@vrtmrz/livesync-commonlib/context";
import { writeStderrLine, writeStdoutLine } from "./cliOutput";
import { FILE_REFLECTION_POLICY, REMOTE_RESOURCE_KINDS } from "@vrtmrz/livesync-commonlib/replication";
import { resolveInitialFetchPathIdentity } from "./initialFetchPathIdentity";
import { createDefaultCliSettings } from "./cliSettingsDefaults";
import {
    applyStoredSetting,
    changedSettingKeys,
    CLI_RUNTIME_ONLY_SETTING_KEYS,
    cloneSettings,
    isSettingsWriteCommand,
    preserveStoredSetting,
    reconcileDurableSettings,
    settingsEqual,
} from "./settingsPersistence";
import {
    inspectLegacyState,
    isMutatingCommand,
    isReconstructionCommand,
    readOptionalFile,
    ReconstructionState,
    writeFileAtomically,
} from "./runtimeState";

const SETTINGS_FILE = ".livesync/settings.json";

defaultLoggerEnv.minLogLevel = LOG_LEVEL_DEBUG;

/** Injectable command boundary used by CLI integration probes. */
export type CliCommandRunner = (options: CLIOptions, context: CLICommandContext) => Promise<boolean>;

function printHelp(standardIo: StandardIo): void {
    writeStdoutLine(
        standardIo,
        `
Self-hosted LiveSync CLI

Usage:
  livesync-cli <database-path> [options] <command> [command-args]
  livesync-cli init-settings [path]

Arguments:
  database-path           Path to the local database directory

Commands:
    daemon                  (default) Run mirror scan then continuously sync CouchDB <-> local filesystem
    sync                    Run one replication cycle and exit
    journal-skip <journal-key>
                            Retry replication, skip only the matching stopped Journal, and resume
    journal-rescan <send|receive>
                            Rescan Object Storage Journal history while preserving transfer history
    journal-reset <send|receive|both>
                            Clear local Object Storage Journal history (requires --force)
    p2p-peers <timeout>     Show discovered peers as [peer]\t<peer-id>\t<peer-name>
    p2p-sync <peer> <timeout>
                            Sync with the specified peer-id or peer-name
    p2p-host                Start P2P host mode and wait until interrupted
    rebuild                 Rebuild local and remote databases from the selected Vault (requires --force)
    fetch                   Replace the local database with remote state and reflect it to the Vault (requires --force)
    fetch-fast              Stream CouchDB changes into a fresh local database and reflect it to the Vault (requires --force)
    push <src> <dst>        Push local file <src> into local database path <dst>
    pull <src> <dst>        Pull file <src> from local database into local file <dst>
    pull-rev <src> <dst> <rev>   Pull file <src> at specific revision <rev> into local file <dst>
    setup <setupURI>        Apply setup URI to settings file
    put <dst>               Read UTF-8 content from stdin and write to local database path <dst>
    cat <src>               Read file <src> from local database and write to stdout
    cat-rev <src> <rev>     Read file <src> at specific revision <rev> and write to stdout
    ls [prefix]             List DB files as path\tsize\tmtime\trevision[*]
    info <path>             Show detailed metadata for a file (ID, revision, conflicts, chunks)
    rm <path>               Mark a file as deleted in local database
    resolve <path> <rev>    Resolve conflicts by keeping <rev> and deleting others
    mirror [vault-path]     Mirror database contents to the local file system (vault-path takes precedence over --vault; defaults to vault from --vault / database-path)
    remote-add <name> <connstr>
                            Add a remote configuration from a connection string
    remote-rm <remote-id>    Remove a remote configuration by ID
    remote-ls                List stored remote configurations
    remote-export <remote-id>
                            Export a remote connection string by ID
    remote-set <remote-id> <connstr>
                            Replace a stored remote connection string by ID
    remote-activate <remote-id>
                            Activate a stored remote configuration by ID
    mark-resolved [remote-id]
                            Resolve remote synchronisation status
    unlock-remote [remote-id]
                            Unlock remote database
    lock-remote [remote-id]
                            Lock remote database
    remote-status [remote-id]
                            Show remote database status
    device-name [name]      Show or set the name listed for this device under Joined devices ("" removes it)

Options:
  --vault <path>, -V <path>  (daemon/mirror/sync/Journal commands/rebuild/fetch/fetch-fast/resolve) Select the Vault path
                              (defaults to database-path; allows separate PouchDB and vault dirs)
  --force, -f             Required for rebuild, fetch, fetch-fast, and journal-reset
  --delete-remote-deleted (fetch-fast only) Apply logical deletions to the Vault, even over unsynchronised edits
  --ignore-offline-deletion-limit
                           (daemon/mirror only) Record as deleted every file which has gone missing from the Vault
                           Use for one run, after the notice which names this option; check the Vault folder and
                           the missing paths first (--verbose logs each one)
  --interval <N>, -i <N>  (daemon only) Poll CouchDB every N seconds instead of using the _changes feed
  --write-settings         Write setting changes after a successful command
  --include-db-like-dirs    Include user directories whose names resemble database directories
                           CLI database storage entries, hidden entries, and user ignore rules remain excluded
  --compat-remote-admin-exit-zero
                           Preserve the former zero exit code when remote-administration verification fails

Examples:
    livesync-cli ./my-database                        Run daemon (LiveSync mode)
    livesync-cli ./my-database --interval 30          Run daemon (polling every 30s)
    livesync-cli ./my-database sync
    livesync-cli ./my-database p2p-peers 5
    livesync-cli ./my-database p2p-sync my-peer-name 15
    livesync-cli ./my-database p2p-host
    livesync-cli ./my-database --settings ./custom-settings.json push ./note.md folder/note.md
    livesync-cli ./my-database pull folder/note.md ./exports/note.md
    livesync-cli ./my-database pull-rev folder/note.md ./exports/note.old.md 3-abcdef
    livesync-cli ./my-database setup "obsidian://setuplivesync?settings=..."
    echo "Hello" | livesync-cli ./my-database put notes/hello.md
    livesync-cli ./my-database cat notes/hello.md
    livesync-cli ./my-database cat-rev notes/hello.md 3-abcdef
    livesync-cli ./my-database ls notes/
    livesync-cli ./my-database info notes/hello.md
    livesync-cli ./my-database rm notes/hello.md
    livesync-cli ./my-database resolve notes/hello.md 3-abcdef
    livesync-cli ./my-database remote-add my-remote "sls+https://user:pass@example.com/db"
    livesync-cli ./my-database remote-ls
    livesync-cli ./my-database remote-export remote-abc123
    livesync-cli ./my-database remote-set remote-abc123 "sls+s3://ak:sk@example.com/?endpoint=https%3A%2F%2Fs3.example.com&bucket=mybucket"
    livesync-cli ./my-database remote-activate remote-abc123
    livesync-cli ./my-database remote-rm remote-abc123
    livesync-cli ./my-database mark-resolved remote-abc123
    livesync-cli ./my-database unlock-remote remote-abc123
    livesync-cli ./my-database lock-remote remote-abc123
    livesync-cli ./my-database remote-status remote-abc123
    livesync-cli ./my-database device-name "Home server"
    livesync-cli init-settings ./data.json
    livesync-cli ./my-database --verbose
        `
    );
}

function getJournalArgumentError(options: CLIOptions): string | undefined {
    const { command, commandArgs } = options;
    if (command !== "journal-rescan" && command !== "journal-reset") return undefined;
    if (!parseJournalMaintenanceRequest(command, commandArgs)) {
        return `${command} requires one argument: ${getJournalMaintenanceArgumentUsage(command)}`;
    }
    const unsupported = [
        ["--interval", options.interval !== undefined],
        ["--write-settings", options.writeSettings],
        ["--include-db-like-dirs", options.includeDbLikeDirs],
        ["--compat-remote-admin-exit-zero", options.compatRemoteAdminExitZero],
    ] as const;
    for (const [flag, supplied] of unsupported) {
        if (supplied) return `${flag} is not available with ${command}`;
    }
    return command === "journal-rescan" ? getForceRequirementError(command, options.force) : undefined;
}

export function parseArgs(standardIo: StandardIo = createNodeStandardIo()): CLIOptions {
    const args = process.argv.slice(2);

    if (args.length === 0 || args.includes("--help") || args.includes("-h")) {
        printHelp(standardIo);
        process.exit(0);
    }

    let databasePath: string | undefined;
    let vaultPath: string | undefined;
    let settingsPath: string | undefined;
    let verbose = false;
    let debug = false;
    let force = false;
    let deleteRemoteDeleted = false;
    let ignoreOfflineDeletionLimit = false;
    let writeSettings = false;
    let compatRemoteAdminExitZero = false;
    let includeDbLikeDirs = false;
    let interval: number | undefined;
    let command: CLICommand = "daemon";
    const commandArgs: string[] = [];

    for (let i = 0; i < args.length; i++) {
        const token = args[i];
        switch (token) {
            case "--vault":
            case "-V": {
                i++;
                if (!args[i]) {
                    writeStderrLine(standardIo, `Error: Missing value for ${token}`);
                    process.exit(1);
                }
                vaultPath = args[i];
                break;
            }
            case "--settings":
            case "-s": {
                i++;
                if (!args[i]) {
                    writeStderrLine(standardIo, `Error: Missing value for ${token}`);
                    process.exit(1);
                }
                settingsPath = args[i];
                break;
            }
            case "--interval":
            case "-i": {
                i++;
                if (!args[i]) {
                    writeStderrLine(standardIo, `Error: Missing value for ${token}`);
                    process.exit(1);
                }
                const n = parseInt(args[i], 10);
                if (!Number.isInteger(n) || n <= 0) {
                    writeStderrLine(standardIo, `Error: --interval requires a positive integer, got '${args[i]}'`);
                    process.exit(1);
                }
                interval = n;
                break;
            }
            case "--debug":
            case "-d":
                // debugging automatically enables verbose logging, as it is intended for debugging issues.
                debug = true;
                verbose = true;
                break;
            case "--verbose":
            case "-v":
                verbose = true;
                break;
            case "--force":
            case "-f":
                force = true;
                break;
            case "--delete-remote-deleted":
                deleteRemoteDeleted = true;
                break;
            case "--ignore-offline-deletion-limit":
                ignoreOfflineDeletionLimit = true;
                break;
            case "--write-settings":
                writeSettings = true;
                break;
            case "--compat-remote-admin-exit-zero":
                compatRemoteAdminExitZero = true;
                break;
            case "--include-db-like-dirs":
                includeDbLikeDirs = true;
                break;
            default: {
                if (!databasePath) {
                    if (command === "daemon" && isCLICommand(token)) {
                        command = token;
                        break;
                    }
                    if (command === "init-settings") {
                        commandArgs.push(token);
                        break;
                    }
                    databasePath = token;
                    break;
                }
                if (command === "daemon" && isCLICommand(token)) {
                    command = token;
                    break;
                }
                commandArgs.push(token);
                break;
            }
        }
    }

    if (deleteRemoteDeleted && command !== "fetch-fast") {
        writeStderrLine(standardIo, "Error: --delete-remote-deleted is only available with fetch-fast");
        process.exit(1);
    }
    // The option reaches the start-up scan alone, and no other command runs one.
    if (ignoreOfflineDeletionLimit && !scansVaultOnStartup(command)) {
        writeStderrLine(standardIo, "Error: --ignore-offline-deletion-limit is only available with daemon and mirror");
        process.exit(1);
    }
    if (command === "fetch-fast" && commandArgs.length > 0) {
        writeStderrLine(standardIo, `Error: Unexpected argument for fetch-fast: '${commandArgs[0]}'`);
        process.exit(1);
    }

    if (!databasePath && command !== "init-settings") {
        writeStderrLine(standardIo, "Error: database-path is required");
        process.exit(1);
    }

    if (command === "daemon" && commandArgs.length > 0) {
        writeStderrLine(standardIo, `Error: Unknown command '${commandArgs[0]}'`);
        process.exit(1);
    }

    const options: CLIOptions = {
        databasePath,
        vaultPath,
        settingsPath,
        verbose,
        debug,
        force,
        deleteRemoteDeleted,
        ignoreOfflineDeletionLimit,
        writeSettings,
        compatRemoteAdminExitZero,
        includeDbLikeDirs,
        command,
        commandArgs,
        interval,
    };
    const journalArgumentError = getJournalArgumentError(options);
    if (journalArgumentError) {
        writeStderrLine(standardIo, `Error: ${journalArgumentError}`);
        process.exit(1);
    }
    return options;
}

async function createDefaultSettingsFile(options: CLIOptions, standardIo: StandardIo) {
    const targetPath = options.settingsPath
        ? path.resolve(options.settingsPath)
        : options.commandArgs[0]
          ? path.resolve(options.commandArgs[0])
          : path.resolve(process.cwd(), "data.json");

    if (!options.force) {
        try {
            await fs.stat(targetPath);
            throw new Error(`Settings file already exists: ${targetPath} (use --force to overwrite)`);
        } catch (ex) {
            if (!(ex && (ex as { code?: string })?.code === "ENOENT")) {
                throw ex;
            }
        }
    }

    const settings = createDefaultCliSettings();

    await fs.mkdir(path.dirname(targetPath), { recursive: true });
    await fs.writeFile(targetPath, JSON.stringify(settings, null, 2), "utf-8");
    writeStdoutLine(standardIo, `[Done] Created settings file: ${targetPath}`);
}

export async function main(
    standardIo: StandardIo = createNodeStandardIo(),
    commandRunner: CliCommandRunner = runCommand
) {
    const options = parseArgs(standardIo);
    const forceRequirementError = getForceRequirementError(options.command, options.force);
    if (forceRequirementError) {
        writeStderrLine(standardIo, `[Error] ${forceRequirementError}`);
        process.exitCode = 1;
        return;
    }
    const vaultSyncMode = getVaultSyncMode(options.command);
    if (options.interval && options.command !== "daemon") {
        writeStderrLine(
            standardIo,
            `Warning: --interval is only used in daemon mode, ignored for '${options.command}'`
        );
    }
    const avoidStdoutNoise =
        options.command === "cat" ||
        options.command === "cat-rev" ||
        options.command === "ls" ||
        options.command === "remote-add" ||
        options.command === "remote-ls" ||
        options.command === "remote-export" ||
        options.command === "p2p-peers" ||
        options.command === "info" ||
        options.command === "rm" ||
        options.command === "resolve" ||
        options.command === "mark-resolved" ||
        options.command === "unlock-remote" ||
        options.command === "lock-remote" ||
        options.command === "remote-status" ||
        options.command === "device-name";
    const infoLog = (...values: readonly unknown[]) => {
        const writeLine = avoidStdoutNoise ? writeStderrLine : writeStdoutLine;
        writeLine(standardIo, ...values);
    };
    if (options.debug) {
        setGlobalLogFunction((msg, level) => {
            writeStderrLine(standardIo, `[${level}]`, msg);
        });
    } else {
        setGlobalLogFunction((msg, level) => {
            // NO OP, leave it to logFunction
        });
    }
    if (options.command === "init-settings") {
        await createDefaultSettingsFile(options, standardIo);
        return;
    }

    // Resolve database path
    let databasePath = path.resolve(options.databasePath!);
    // Check if database directory exists
    try {
        const stat = await fs.stat(databasePath);
        if (!stat.isDirectory()) {
            writeStderrLine(standardIo, `Error: ${databasePath} is not a directory`);
            process.exit(1);
        }
        databasePath = await fs.realpath(databasePath);
    } catch {
        writeStderrLine(standardIo, `Error: Database directory ${databasePath} does not exist`);
        process.exit(1);
    }

    // Resolve settings path
    let settingsPath = options.settingsPath
        ? path.resolve(options.settingsPath)
        : path.join(databasePath, SETTINGS_FILE);
    // Resolve vault path: mirror positional argument takes priority,
    // then --vault flag, otherwise fall back to databasePath.
    let vaultPath =
        options.command === "mirror" && options.commandArgs[0]
            ? path.resolve(options.commandArgs[0])
            : options.vaultPath
              ? path.resolve(options.vaultPath)
              : databasePath;

    // Check if vault directory exists
    try {
        const stat = await fs.stat(vaultPath);
        if (!stat.isDirectory()) {
            writeStderrLine(standardIo, `Error: Vault path ${vaultPath} is not a directory`);
            process.exit(1);
        }
        vaultPath = await fs.realpath(vaultPath);
    } catch {
        writeStderrLine(standardIo, `Error: Vault directory ${vaultPath} does not exist`);
        process.exit(1);
    }

    settingsPath = await fs.realpath(settingsPath).catch(() => settingsPath);
    const reconstruction = new ReconstructionState(databasePath, vaultPath, settingsPath);
    try {
        reconstruction.prepare(options.command, options.force ?? false, options.writeSettings ?? false);
    } catch (error) {
        writeStderrLine(standardIo, "[Error] Reconstruction recovery is required:", error);
        process.exit(1);
        return;
    }

    infoLog(`Self-hosted LiveSync CLI`);
    infoLog(`Database Path: ${databasePath}`);
    infoLog(`Vault Path:    ${vaultPath}`);
    infoLog(`Settings: ${settingsPath}`);
    infoLog("");
    let ignoreRules: IgnoreRules | undefined;
    if (vaultSyncMode) {
        ignoreRules = new IgnoreRules(vaultPath, (message, detail) => {
            if (detail === undefined) {
                writeStderrLine(standardIo, message);
            } else {
                writeStderrLine(standardIo, message, detail);
            }
        });
        await ignoreRules.load();
    }

    // Derive protection from the canonical startup paths and share it with both
    // target checks and watching. The runtime opt-in never changes the protected DB root.
    const pathFilterOptions: CLIPathFilterOptions = {
        includeDbLikeDirs: options.includeDbLikeDirs,
        databaseRoot: toVaultRelativePath(vaultPath, databasePath),
    };

    // Create service context and hub
    const context = new NodeServiceContext(
        databasePath,
        standardIo,
        vaultPath,
        options.command,
        options.ignoreOfflineDeletionLimit,
        reconstruction.isIncomplete
    );
    const serviceHubInstance = new NodeServiceHub<NodeServiceContext>(databasePath, context);
    serviceHubInstance.API.addLog.setHandler((message: unknown, level: LOG_LEVEL) => {
        let levelStr = "";
        switch (level) {
            case LOG_LEVEL_DEBUG:
                levelStr = "debug";
                break;
            case LOG_LEVEL_VERBOSE:
                levelStr = "Verbose";
                break;
            case LOG_LEVEL_INFO:
                levelStr = "Info";
                break;
            case LOG_LEVEL_NOTICE:
                levelStr = "Notice";
                break;
            case LOG_LEVEL_URGENT:
                levelStr = "Urgent";
                break;
            default:
                levelStr = String(level);
        }
        const prefix = `(${levelStr})`;
        if (level <= LOG_LEVEL_INFO) {
            if (!options.verbose) return;
        }
        writeStderrLine(standardIo, prefix, message);
    }, true);
    // Only modes which reflect replication results use the default filesystem handler.
    if (!vaultSyncMode?.reflectReplicationResults) {
        serviceHubInstance.replication.processSynchroniseResult.addHandler(async () => {
            writeStderrLine(
                standardIo,
                `[Info] Replication result received, but not processed automatically in CLI mode.`
            );
            return FILE_REFLECTION_POLICY;
        }, -100);
    }

    // Setup settings handlers
    const settingService = serviceHubInstance.setting;
    const originalSettingsText = readOptionalFile(settingsPath);
    let latestPreparedSettingsText: string | undefined;
    let preparedSettingsRevision = 0;
    let commandIsRunning = false;
    let commandPreparedSettingsTexts: string[] = [];

    (settingService as InjectableSettingService<NodeServiceContext>).saveData.setHandler(
        async (data: ObsidianLiveSyncSettings) => {
            try {
                latestPreparedSettingsText = JSON.stringify(data, null, 2);
                preparedSettingsRevision++;
                if (commandIsRunning) {
                    commandPreparedSettingsTexts.push(latestPreparedSettingsText);
                }
                if (options.verbose) {
                    writeStderrLine(standardIo, `[Settings] Prepared an update for ${settingsPath}`);
                }
            } catch (error) {
                writeStderrLine(standardIo, `[Settings] Failed to prepare an update:`, error);
                throw error;
            }
        }
    );

    (settingService as InjectableSettingService<NodeServiceContext>).loadData.setHandler(
        async (): Promise<ObsidianLiveSyncSettings | undefined> => {
            try {
                const content = await fs.readFile(settingsPath, "utf-8");
                const data = JSON.parse(content) as ObsidianLiveSyncSettings;
                if (options.verbose) {
                    writeStderrLine(standardIo, `[Settings] Loaded from ${settingsPath}`);
                }
                // Force disable IndexedDB adapter in CLI environment without mutating the loaded settings object.
                return { ...data, useIndexedDBAdapter: false };
            } catch {
                if (options.verbose) {
                    writeStderrLine(standardIo, `[Settings] File not found, using defaults`);
                }
                return undefined;
            }
        }
    );

    // Create LiveSync core
    let p2pReplicator: UseP2PReplicatorResult | undefined;
    let replicationScheduling: ReplicationSchedulingControl | undefined;
    const core = new LiveSyncBaseCore(
        serviceHubInstance,
        (core: LiveSyncBaseCore<NodeServiceContext, never>, serviceHub: InjectableServiceHub<NodeServiceContext>) => {
            return initialiseServiceModulesCLI(
                vaultPath,
                core,
                serviceHub,
                ignoreRules,
                vaultSyncMode?.watchFiles ?? false,
                pathFilterOptions
            );
        },
        (core) => [],
        () => [], // No add-ons
        (core, coreFeatureViews) => {
            replicationScheduling = coreFeatureViews.replicationScheduling;
            if (vaultSyncMode && vaultSyncMode.scanOnStartup !== false) {
                useOfflineScanner(core);
            }
            // Register P2P replicator feature.
            p2pReplicator = useP2PReplicatorFeature(core, undefined, undefined, {
                prepareP2PSettings: useP2PSettingsPreparation(core.services.API.webCompatFetch.bind(core.services.API)),
            });
            // Logical targets are already Vault-relative. Validate without filesystem
            // resolution, then use the same exclusions as startup scans and live events.
            core.services.vault.isTargetFile.addHandler(async (target) => {
                const targetPath = stripAllPrefixes(getPathFromUXFileInfo(target));
                let relativePath: FilePath;
                try {
                    relativePath = parseFilePath(targetPath);
                } catch {
                    return false;
                }
                return !isIgnoredFilePath(relativePath, undefined, pathFilterOptions);
            }, -1 /* highest priority */);

            // Keep user rules as a later veto; they cannot re-admit paths rejected by the shared policy.
            if (ignoreRules) {
                const rules = ignoreRules;
                core.services.vault.isTargetFile.addHandler(async (target) => {
                    const targetPath = stripAllPrefixes(getPathFromUXFileInfo(target));
                    if (rules.shouldIgnore(targetPath)) {
                        return false;
                    }
                    // This handler admits the path, but later handlers may still veto it.
                    return true;
                }, 0);
            }
            registerDatabaseOpenAfterSettings(core);
        }
    );
    if (!replicationScheduling) {
        throw new Error("Replication scheduling was not provided during core feature composition.");
    }

    let initialFetchPathIdentity: 0 | 1 | undefined;
    if (isFetchCommand(options.command)) {
        core.services.appLifecycle.onSettingLoaded.addHandler(async () => {
            const settings = core.services.setting.currentSettings();
            const version = await resolveInitialFetchPathIdentity(settings, () =>
                core.services.replicator.createRemoteResource(REMOTE_RESOURCE_KINDS.CONNECTION, settings)
            );
            if (version !== undefined) {
                initialFetchPathIdentity = version;
                await core.services.setting.applyPartial({ pathNormalizationVersion: version });
                await core.services.setting.saveSettingData();
            }
            return true;
        });
    }

    // Setup signal handlers for graceful shutdown
    const shutdown = async (signal: string) => {
        writeStdoutLine(standardIo);
        writeStdoutLine(standardIo, `[Shutdown] Received ${signal}, shutting down gracefully...`);
        try {
            await core.services.control.onUnload();
            writeStdoutLine(standardIo, `[Shutdown] Complete`);
            process.exit(0);
        } catch (error) {
            writeStderrLine(standardIo, `[Shutdown] Error:`, error);
            process.exit(1);
        }
    };

    process.on("SIGINT", () => void shutdown("SIGINT"));
    process.on("SIGTERM", () => void shutdown("SIGTERM"));

    const writeSettingsAtomically = async (content: string | undefined): Promise<void> => {
        if (content === undefined || content === originalSettingsText) return;
        writeFileAtomically(settingsPath, content);
        if (options.verbose) {
            writeStderrLine(standardIo, `[Settings] Saved to ${settingsPath}`);
        }
    };

    // Start the core
    let unloaded = false;
    const unload = async () => {
        if (unloaded) return;
        unloaded = true;
        await core.services.control.onUnload();
    };
    try {
        infoLog(`[Starting] Initializing LiveSync...`);

        const loadResult = await core.services.control.onLoad();
        if (!loadResult) {
            writeStderrLine(standardIo, `[Error] Failed to initialize LiveSync`);
            process.exit(1);
        }
        if ((await core.services.keyValueDB.kvDB.get("cli-legacy-state-reviewed")) !== true) {
            const legacyIssues = inspectLegacyState(databasePath, vaultPath);
            if (legacyIssues.length > 0) {
                const reasons = {
                    unowned: "database and Vault owner is unknown",
                    invalid: "state cannot be parsed in its expected format; owner and contents cannot be established",
                    unreadable: "state cannot be read; owner and contents cannot be established",
                };
                const details = legacyIssues.map((issue) => `${issue.path}: ${reasons[issue.reason]}`).join("; ");
                const advice =
                    "Preserve these files, back up unique edits, and verify the authoritative source before choosing fetch --force, fetch-fast --force, or rebuild --force.";
                const blocked =
                    !isReconstructionCommand(options.command) &&
                    (isMutatingCommand(options.command) || options.writeSettings);
                if (blocked) {
                    throw new Error(
                        `[Legacy state] ${details}. Command '${options.command}' stopped before scanning, event replay, or synchronisation. ${advice}`
                    );
                }
                const action = isReconstructionCommand(options.command)
                    ? "Explicit reconstruction will proceed; the legacy files will be retained."
                    : "Read-only inspection may continue; the legacy files will be retained.";
                writeStderrLine(standardIo, `[Legacy state] ${details}. ${action} ${advice}`);
            }
        }
        const settingsAfterLoadText = latestPreparedSettingsText
            ? preserveStoredSetting(latestPreparedSettingsText, originalSettingsText, "useIndexedDBAdapter")
            : originalSettingsText;

        // Capture configured policy before temporary CLI startup suspension.
        // Long-running commands restore only the settings they own.
        const settingsBeforeSuspend = cloneSettings(core.services.setting.currentSettings());
        const durableSettingsBeforeSuspend = cloneSettings(settingsBeforeSuspend);
        applyStoredSetting(durableSettingsBeforeSuspend, settingsAfterLoadText, "useIndexedDBAdapter");
        const originalSyncSettings = {
            liveSync: settingsBeforeSuspend.liveSync,
            syncOnStart: settingsBeforeSuspend.syncOnStart,
            periodicReplication: settingsBeforeSuspend.periodicReplication,
            syncOnSave: settingsBeforeSuspend.syncOnSave,
            syncOnEditorSave: settingsBeforeSuspend.syncOnEditorSave,
            syncOnFileOpen: settingsBeforeSuspend.syncOnFileOpen,
            syncAfterMerge: settingsBeforeSuspend.syncAfterMerge,
        };
        const originalP2PSettings = {
            P2P_Enabled: settingsBeforeSuspend.P2P_Enabled,
            P2P_AutoAccepting: settingsBeforeSuspend.P2P_AutoAccepting,
            P2P_AutoStart: settingsBeforeSuspend.P2P_AutoStart,
            P2P_AutoBroadcast: settingsBeforeSuspend.P2P_AutoBroadcast,
            P2P_AutoSyncPeers: settingsBeforeSuspend.P2P_AutoSyncPeers,
            P2P_AutoWatchPeers: settingsBeforeSuspend.P2P_AutoWatchPeers,
        };
        await core.services.setting.suspendAllSync();
        const settingsAfterSuspend = cloneSettings(core.services.setting.currentSettings());
        let readyResult = false;
        try {
            readyResult = await core.services.control.onReady();
        } finally {
            if (!readyResult) await unload();
        }
        if (!readyResult) {
            throw new Error("Failed to initialise LiveSync.");
        }
        if (vaultSyncMode?.scanOnStartup === false) {
            // Keep the startup reset clean, then enable scans for the explicit Rebuild or Fetch operation.
            useOfflineScanner(core);
        }
        const settingsBeforeCommand = cloneSettings(core.services.setting.currentSettings());
        const transientSettingKeys = changedSettingKeys(settingsBeforeSuspend, settingsAfterSuspend);
        for (const key of CLI_RUNTIME_ONLY_SETTING_KEYS) {
            transientSettingKeys.add(key);
        }
        const durableSettingsBeforeCommand = reconcileDurableSettings({
            durableBase: durableSettingsBeforeSuspend,
            runtimeBaseline: settingsAfterSuspend,
            runtimeCurrent: settingsBeforeCommand,
            preserveKeys: transientSettingKeys,
        });

        infoLog(`[Ready] LiveSync is running`);
        infoLog(`[Ready] Press Ctrl+C to stop`);
        infoLog("");

        // Check if configured
        const settings = core.services.setting.currentSettings();
        if (!settings.isConfigured) {
            writeStderrLine(standardIo, `[Warning] LiveSync is not configured yet`);
            writeStderrLine(standardIo, `[Warning] Please edit ${settingsPath} to configure CouchDB connection`);
            writeStderrLine(standardIo);
            writeStderrLine(standardIo, `Required settings:`);
            writeStderrLine(standardIo, `  - couchDB_URI: CouchDB server URL`);
            writeStderrLine(standardIo, `  - couchDB_USER: CouchDB username`);
            writeStderrLine(standardIo, `  - couchDB_PASSWORD: CouchDB password`);
            writeStderrLine(standardIo, `  - couchDB_DBNAME: Database name`);
            writeStderrLine(standardIo);
        } else {
            infoLog(`[Info] LiveSync is configured and ready`);
            infoLog(`[Info] Database: ${settings.couchDB_URI}/${settings.couchDB_DBNAME}`);
            infoLog("");
        }

        commandPreparedSettingsTexts = [];
        let result: boolean;
        try {
            commandIsRunning = true;
            result = await commandRunner(options, {
                databasePath,
                vaultPath,
                core,
                replicationScheduling,
                p2pReplicator,
                settingsPath,
                originalSyncSettings,
                originalP2PSettings,
            });
        } finally {
            commandIsRunning = false;
        }

        let settingsTextToCommit: string | undefined;
        if (result && options.command === "setup") {
            settingsTextToCommit = commandPreparedSettingsTexts[0];
            if (settingsTextToCommit === undefined) {
                throw new Error("The setup command completed without preparing its settings update.");
            }
        } else if (result && (isSettingsWriteCommand(options.command) || options.writeSettings)) {
            const runtimeSettingsAfterCommand = cloneSettings(core.services.setting.currentSettings());
            const durableSettingsAfterCommand = reconcileDurableSettings({
                durableBase: durableSettingsBeforeCommand,
                runtimeBaseline: settingsBeforeCommand,
                runtimeCurrent: runtimeSettingsAfterCommand,
                preserveKeys: transientSettingKeys,
                command: options.command,
            });

            if (
                isSettingsWriteCommand(options.command) ||
                !settingsEqual(durableSettingsAfterCommand, durableSettingsBeforeSuspend)
            ) {
                const runtimeSettings = cloneSettings(core.services.setting.currentSettings());
                const revisionBeforeSave = preparedSettingsRevision;
                try {
                    await core.services.setting.updateSettings(() => cloneSettings(durableSettingsAfterCommand), true);
                    if (preparedSettingsRevision === revisionBeforeSave || latestPreparedSettingsText === undefined) {
                        throw new Error("The setting service did not prepare the requested settings update.");
                    }
                    settingsTextToCommit = latestPreparedSettingsText;
                } finally {
                    await core.services.setting.updateSettings(() => runtimeSettings, false);
                }
            } else {
                settingsTextToCommit = settingsAfterLoadText;
            }
        }
        if (result && isReconstructionCommand(options.command)) {
            if (!options.writeSettings) {
                const durable =
                    originalSettingsText === undefined
                        ? cloneSettings(durableSettingsBeforeSuspend)
                        : (JSON.parse(originalSettingsText) as ObsidianLiveSyncSettings);
                durable.additionalSuffixOfDatabaseName =
                    core.services.setting.currentSettings().additionalSuffixOfDatabaseName;
                if (initialFetchPathIdentity !== undefined) durable.pathNormalizationVersion = initialFetchPathIdentity;
                settingsTextToCommit = JSON.stringify(durable, null, 2);
            }
            settingsTextToCommit ??= originalSettingsText;
            if (settingsTextToCommit === undefined)
                throw new Error("Reconstruction completed without database selection settings.");
            await core.services.keyValueDB.kvDB.set("cli-legacy-state-reviewed", true);
        }

        if (!result) {
            writeStderrLine(standardIo, `[Error] Command '${options.command}' failed`);
            process.exitCode = 1;
        } else if (options.command !== "daemon") {
            infoLog(`[Done] Command '${options.command}' completed`);
        }

        if (options.command === "daemon" && result) {
            await writeSettingsAtomically(settingsTextToCommit);
            // Keep the process running
            await new Promise(() => {});
        } else {
            await unload();
            if (result && isReconstructionCommand(options.command)) {
                reconstruction.complete(settingsTextToCommit!);
                reconstruction.commit();
            } else {
                await writeSettingsAtomically(settingsTextToCommit);
            }
        }
    } catch (error) {
        await unload().catch(() => {});
        writeStderrLine(standardIo, `[Error] Failed to start:`, error);
        process.exit(1);
    }
    // To prevent unexpected hanging in webRTC connections.
    process.exit(process.exitCode ?? 0);
}
