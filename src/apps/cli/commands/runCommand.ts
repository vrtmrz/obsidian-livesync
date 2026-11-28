import { decodeSettingsFromSetupURI } from "@vrtmrz/livesync-commonlib/compat/API/processSetting";
import { configURIBase } from "@vrtmrz/livesync-commonlib/compat/common/models/shared.const";
import {
    DEFAULT_SETTINGS,
    MISSING_OR_ERROR,
    type FilePathWithPrefix,
    type ObsidianLiveSyncSettings,
    type MetaEntry,
} from "@vrtmrz/livesync-commonlib/compat/common/types";
import { isRemediationModeActive } from "@vrtmrz/livesync-commonlib/compat/common/utils";
import { ConnectionStringParser } from "@vrtmrz/livesync-commonlib/compat/common/ConnectionString";
import {
    activateRemoteConfiguration,
    createRemoteConfigurationId,
} from "@vrtmrz/livesync-commonlib/remote-configurations";
import { stripAllPrefixes } from "@vrtmrz/livesync-commonlib/compat/string_and_binary/path";
import type { CLICommandContext, CLIOptions } from "./types";
import { getForceRequirementError, toArrayBuffer, toDatabaseRelativePath } from "./utils";
import { collectPeers, openP2PHost, parseTimeoutSeconds, syncWithPeer } from "./p2p";
import { compatGlobal } from "@vrtmrz/livesync-commonlib/compat/common/coreEnvFunctions";
import { fsPromises as fs, getNodeFileCreationTime, path } from "@vrtmrz/livesync-commonlib/node";
import { writeStderrLine, writeStdoutLine } from "@/apps/cli/cliOutput";
import {
    CENTRAL_COMPATIBILITY_REJECTION_REASONS,
    isReplicationCompleted,
    NO_INTERACTION,
    REPLICATION_PROGRESS_PRESENTATIONS,
    REMOTE_RESOURCE_KINDS,
    UnsupportedEncryptedDocumentFormatError,
    USER_INITIATED_REPLICATION_AUTHORITY,
} from "@vrtmrz/livesync-commonlib/replication";
import { parseDocumentPath, splitDocumentPath } from "@vrtmrz/livesync-commonlib/storage";
import { withOwnedRemoteResource } from "@/common/core/replication/ownedRemoteResource";
import { runJournalSkipCommand } from "./journalSkip";
import {
    isCentralRemoteAdministrationCommand,
    runCentralRemoteAdministrationCommand,
} from "./centralRemoteAdministration";

function redactConnectionString(uri: string): string {
    return uri.replace(/\/\/([^@/]+)@/u, "//***@");
}

export async function runCommand(options: CLIOptions, context: CLICommandContext): Promise<boolean> {
    const { core } = context;
    const { standardIo } = core.services.context;
    const forceRequirementError = getForceRequirementError(options.command, options.force);
    if (forceRequirementError) {
        writeStderrLine(standardIo, `[Error] ${forceRequirementError}`);
        return false;
    }
    if (options.command === "fetch" && isRemediationModeActive(core.services.setting.currentSettings())) {
        writeStderrLine(
            standardIo,
            `[Error] The fetch command cannot run while remediation mode is active. Clear the modification-time limit before fetching.`
        );
        return false;
    }

    const { databasePath, replicationScheduling, settingsPath } = context;
    const vaultPath = context.vaultPath || databasePath;

    await core.services.control.activated;
    if (options.command === "daemon") {
        const log = (msg: unknown) => writeStderrLine(standardIo, `[Daemon] ${String(msg)}`);

        // The daemon owns its own recurring poller. Suppress the application
        // resume starter and generic periodic timer before restoring settings.
        replicationScheduling.setExternalPollingMode(!!options.interval);

        // Skip the config mismatch dialog — the daemon cannot resolve it interactively
        // and the default "Dismiss" action would block replication. The daemon should
        // accept whatever configuration the remote has.
        await core.services.setting.applyPartial({ disableCheckingConfigMismatch: true }, true);

        // Database preparation has already reconciled the local database and Vault.
        // Replicate before restoring automatic synchronisation.
        log("Replicating with remote...");
        const replResult = await core.services.replication.replicateUnattended({
            trigger: "daemon",
            interaction: NO_INTERACTION,
        });
        if (!isReplicationCompleted(replResult)) {
            writeStderrLine(standardIo, "[Daemon] Initial replication failed, cannot continue");
            return false;
        }
        replicationScheduling.markInitialOneShotSatisfied();
        log("Initial replication complete");

        // Re-enable sync.
        const restoreSyncSettings = async () => {
            await core.services.setting.applyPartial(
                {
                    ...context.originalSyncSettings,
                    suspendFileWatching: false,
                },
                true
            );
            // applySettings fires the full lifecycle: onSuspending → onResumed.
            // The provider-independent scheduling feature owns any eligible
            // Continuous start; the daemon marker suppresses a duplicate
            // sync-on-start OneShot.
            await core.services.control.applySettings();
            // Lifecycle events (onSuspending) may re-enable suspension flags.
            // Clear them explicitly after the lifecycle completes. applyPartial
            // with true is a direct store write — it does not re-trigger lifecycle.
            await core.services.setting.applyPartial(
                {
                    suspendFileWatching: false,
                    suspendParseReplicationResult: false,
                },
                true
            );
        };
        if (options.interval) {
            log(`Polling mode: syncing every ${options.interval}s`);
            await restoreSyncSettings();
            const baseIntervalMs = options.interval * 1000;
            let currentIntervalMs = baseIntervalMs;
            let consecutiveFailures = 0;
            const maxIntervalMs = 5 * 60 * 1000; // 5 minutes cap

            const poll = async () => {
                try {
                    const result = await core.services.replication.replicateUnattended({
                        trigger: "daemon",
                        interaction: NO_INTERACTION,
                    });
                    if (!isReplicationCompleted(result)) {
                        throw new Error(`Daemon polling replication did not complete (${result.status}).`);
                    }
                    if (consecutiveFailures > 0) {
                        consecutiveFailures--;
                        currentIntervalMs = Math.max(currentIntervalMs / 2, baseIntervalMs);
                        log(`Replication recovered`);
                    }
                } catch (err) {
                    consecutiveFailures++;
                    currentIntervalMs = Math.min(baseIntervalMs * Math.pow(2, consecutiveFailures), maxIntervalMs);
                    writeStderrLine(standardIo, `[Daemon] Poll error (${consecutiveFailures} consecutive):`, err);
                    if (consecutiveFailures >= 5) {
                        writeStderrLine(
                            standardIo,
                            `[Daemon] Warning: ${consecutiveFailures} consecutive failures, backing off to ${Math.round(currentIntervalMs / 1000)}s`
                        );
                    }
                }
                pollTimer = compatGlobal.setTimeout(() => {
                    void poll();
                }, currentIntervalMs);
            };
            let pollTimer = compatGlobal.setTimeout(() => {
                void poll();
            }, currentIntervalMs);
            core.services.appLifecycle.onUnload.addHandler(async () => {
                compatGlobal.clearTimeout(pollTimer);
                return true;
            });
        } else {
            log("LiveSync mode: restoring sync settings and starting continuous synchronisation where supported");
            await restoreSyncSettings();
            // The applySettings() lifecycle fires onResumed → the provider-
            // independent scheduling feature, which starts Continuous when
            // supported. Do not call a concrete Replicator directly.
            log("LiveSync active");
            const currentSettings = core.services.setting.currentSettings();
            if (!currentSettings.liveSync && !currentSettings.syncOnStart) {
                writeStderrLine(
                    standardIo,
                    "[Daemon] Warning: liveSync and syncOnStart are both disabled in settings. " +
                        "No sync will occur. Set liveSync=true in your settings file for continuous sync, " +
                        "or use --interval for polling mode."
                );
            }
        }

        return true;
    }

    if (options.command === "sync") {
        writeStdoutLine(standardIo, "[Command] sync");
        const result = await core.services.replication.replicateUserInitiated({
            trigger: "manual",
            progressPresentation: REPLICATION_PROGRESS_PRESENTATIONS.NOTICE,
            interaction: USER_INITIATED_REPLICATION_AUTHORITY,
        });
        if (!isReplicationCompleted(result)) {
            // TODO: Standardise the logic for identifying the cause of replication
            // failure so that every reason (locked DB, version mismatch, network
            // error, etc.) is surfaced with a CLI-specific actionable message.
            const recoveryHint = result.status === "failed" ? result.recoveryHint : undefined;
            if (
                recoveryHint?.reason === CENTRAL_COMPATIBILITY_REJECTION_REASONS.NODE_LOCKED ||
                recoveryHint?.reason === CENTRAL_COMPATIBILITY_REJECTION_REASONS.NODE_CLEANED
            ) {
                writeStderrLine(
                    standardIo,
                    `[Error] The remote database is locked and this device is not yet accepted.\n` +
                        `[Error] Please unlock the database from the Obsidian plugin and retry.`
                );
            }
        }
        return isReplicationCompleted(result);
    }

    if (options.command === "journal-skip") {
        return await runJournalSkipCommand(options, {
            standardIo,
            getActiveReplicator: () => core.services.replicator.getActiveReplicator(),
            replicateUserInitiated: (replicationOptions) =>
                core.services.replication.replicateUserInitiated(replicationOptions),
            currentSettings: () => core.services.setting.currentSettings(),
        });
    }

    if (options.command === "p2p-peers") {
        if (options.commandArgs.length < 1) {
            throw new Error("p2p-peers requires one argument: <timeout>");
        }
        const timeoutSec = parseTimeoutSeconds(options.commandArgs[0], "p2p-peers");
        writeStderrLine(standardIo, `[Command] p2p-peers timeout=${timeoutSec}s`);
        const peers = await collectPeers(core, context.p2pReplicator, timeoutSec);
        if (peers.length > 0) {
            standardIo.writeStdout(peers.map((peer) => `[peer]\t${peer.peerId}\t${peer.name}`).join("\n") + "\n");
        }
        return true;
    }

    if (options.command === "p2p-sync") {
        if (options.commandArgs.length < 2) {
            throw new Error("p2p-sync requires two arguments: <peer> <timeout>");
        }
        const peerToken = options.commandArgs[0].trim();
        if (!peerToken) {
            throw new Error("p2p-sync requires a non-empty <peer>");
        }
        const timeoutSec = parseTimeoutSeconds(options.commandArgs[1], "p2p-sync");
        writeStderrLine(standardIo, `[Command] p2p-sync peer=${peerToken} timeout=${timeoutSec}s`);
        const peer = await syncWithPeer(core, context.p2pReplicator, peerToken, timeoutSec);
        writeStderrLine(standardIo, `[Done] P2P sync completed with ${peer.name} (${peer.peerId})`);
        return true;
    }

    if (options.command === "p2p-host") {
        writeStderrLine(standardIo, "[Command] p2p-host");
        await openP2PHost(core, context.p2pReplicator, context.originalP2PSettings);
        writeStderrLine(standardIo, "[Ready] P2P host is running. Press Ctrl+C to stop.");
        await new Promise(() => {});
        return true;
    }

    if (options.command === "push") {
        if (options.commandArgs.length < 2) {
            throw new Error("push requires two arguments: <src> <dst>");
        }
        const sourcePath = path.resolve(options.commandArgs[0]);
        const destinationDatabasePath = toDatabaseRelativePath(options.commandArgs[1], vaultPath);
        const sourceData = await fs.readFile(sourcePath);
        const sourceStat = await fs.stat(sourcePath);
        writeStdoutLine(standardIo, `[Command] push ${sourcePath} -> ${destinationDatabasePath}`);

        await core.serviceModules.storageAccess.writeFileAuto(destinationDatabasePath, toArrayBuffer(sourceData), {
            mtime: Math.floor(sourceStat.mtimeMs),
            ctime: getNodeFileCreationTime(sourceStat),
        });
        const destinationPathWithPrefix = destinationDatabasePath as FilePathWithPrefix;
        const stored = await core.serviceModules.fileHandler.storeFileToDB(destinationPathWithPrefix, true);
        return stored;
    }

    if (options.command === "pull") {
        if (options.commandArgs.length < 2) {
            throw new Error("pull requires two arguments: <src> <dst>");
        }
        const sourceDatabasePath = toDatabaseRelativePath(options.commandArgs[0], vaultPath);
        const destinationPath = path.resolve(options.commandArgs[1]);
        writeStdoutLine(standardIo, `[Command] pull ${sourceDatabasePath} -> ${destinationPath}`);

        const sourcePathWithPrefix = sourceDatabasePath as FilePathWithPrefix;
        const restored = await core.serviceModules.fileHandler.dbToStorage(sourcePathWithPrefix, null, true);
        if (!restored) {
            return false;
        }
        const data = await core.serviceModules.storageAccess.readFileAuto(sourceDatabasePath);
        await fs.mkdir(path.dirname(destinationPath), { recursive: true });
        if (typeof data === "string") {
            await fs.writeFile(destinationPath, data, "utf-8");
        } else {
            await fs.writeFile(destinationPath, new Uint8Array(data));
        }
        return true;
    }

    if (options.command === "pull-rev") {
        if (options.commandArgs.length < 3) {
            throw new Error("pull-rev requires three arguments: <src> <dst> <rev>");
        }
        const sourceDatabasePath = toDatabaseRelativePath(options.commandArgs[0], vaultPath);
        const destinationPath = path.resolve(options.commandArgs[1]);
        const rev = options.commandArgs[2].trim();
        if (!rev) {
            throw new Error("pull-rev requires a non-empty revision");
        }
        writeStdoutLine(standardIo, `[Command] pull-rev ${sourceDatabasePath}@${rev} -> ${destinationPath}`);

        const source = await core.serviceModules.databaseFileAccess.fetch(
            sourceDatabasePath as FilePathWithPrefix,
            rev,
            true
        );
        if (!source || source.deleted) {
            return false;
        }

        await fs.mkdir(path.dirname(destinationPath), { recursive: true });
        const body = source.body;
        if (body.type === "text/plain") {
            await fs.writeFile(destinationPath, await body.text(), "utf-8");
        } else {
            await fs.writeFile(destinationPath, new Uint8Array(await body.arrayBuffer()));
        }
        return true;
    }

    if (options.command === "setup") {
        if (options.commandArgs.length < 1) {
            throw new Error("setup requires one argument: <setupURI>");
        }
        const setupURI = options.commandArgs[0].trim();
        if (!setupURI.startsWith(configURIBase)) {
            throw new Error(`setup URI must start with ${configURIBase}`);
        }
        const passphrase = await standardIo.prompt("Enter setup URI passphrase: ");
        if (!passphrase) {
            throw new Error("Passphrase is required");
        }
        const decoded = await decodeSettingsFromSetupURI(setupURI, passphrase);
        if (!decoded) {
            throw new Error("Failed to decode settings from setup URI");
        }
        const nextSettings = {
            ...DEFAULT_SETTINGS,
            ...decoded,
            useIndexedDBAdapter: false,
            isConfigured: true,
        } as ObsidianLiveSyncSettings;

        writeStdoutLine(standardIo, `[Command] setup -> ${settingsPath}`);
        await core.services.setting.applyExternalSettings(nextSettings, true);
        await core.services.control.applySettings();
        return true;
    }

    if (options.command === "put") {
        if (options.commandArgs.length < 1) {
            throw new Error("put requires one argument: <dst>");
        }
        const destinationDatabasePath = toDatabaseRelativePath(options.commandArgs[0], vaultPath);
        const content = await standardIo.readStdin();
        writeStdoutLine(standardIo, `[Command] put stdin -> ${destinationDatabasePath}`);
        return await core.serviceModules.databaseFileAccess.storeContent(
            destinationDatabasePath as FilePathWithPrefix,
            content
        );
    }

    if (options.command === "cat") {
        if (options.commandArgs.length < 1) {
            throw new Error("cat requires one argument: <src>");
        }
        const sourceDatabasePath = toDatabaseRelativePath(options.commandArgs[0], vaultPath);
        writeStderrLine(standardIo, `[Command] cat ${sourceDatabasePath}`);
        const source = await core.serviceModules.databaseFileAccess.fetch(
            sourceDatabasePath as FilePathWithPrefix,
            undefined,
            true
        );
        if (!source || source.deleted) {
            return false;
        }
        const body = source.body;
        if (body.type === "text/plain") {
            standardIo.writeStdout(await body.text());
        } else {
            const buffer = Buffer.from(await body.arrayBuffer());
            standardIo.writeStdout(new Uint8Array(buffer));
        }
        return true;
    }

    if (options.command === "cat-rev") {
        if (options.commandArgs.length < 2) {
            throw new Error("cat-rev requires two arguments: <src> <rev>");
        }
        const sourceDatabasePath = toDatabaseRelativePath(options.commandArgs[0], vaultPath);
        const rev = options.commandArgs[1].trim();
        if (!rev) {
            throw new Error("cat-rev requires a non-empty revision");
        }
        writeStderrLine(standardIo, `[Command] cat-rev ${sourceDatabasePath} @ ${rev}`);
        const source = await core.serviceModules.databaseFileAccess.fetch(
            sourceDatabasePath as FilePathWithPrefix,
            rev,
            true
        );
        if (!source || source.deleted) {
            return false;
        }
        const body = source.body;
        if (body.type === "text/plain") {
            standardIo.writeStdout(await body.text());
        } else {
            const buffer = Buffer.from(await body.arrayBuffer());
            standardIo.writeStdout(new Uint8Array(buffer));
        }
        return true;
    }

    if (options.command === "ls") {
        const prefix =
            options.commandArgs.length > 0 && options.commandArgs[0].trim() !== ""
                ? toDatabaseRelativePath(options.commandArgs[0], vaultPath)
                : "";
        const rows: { path: string; line: string }[] = [];

        for await (const doc of core.services.database.localDatabase.findAllNormalDocs({ conflicts: true })) {
            if (doc._deleted || doc.deleted) {
                continue;
            }
            const docPath = stripAllPrefixes(doc.path);
            if (prefix !== "" && !docPath.startsWith(prefix)) {
                continue;
            }
            const revision = `${doc._rev ?? ""}${(doc._conflicts?.length ?? 0) > 0 ? "*" : ""}`;
            rows.push({
                path: docPath,
                line: `${docPath}\t${doc.size}\t${doc.mtime}\t${revision}`,
            });
        }

        rows.sort((a, b) => a.path.localeCompare(b.path));
        if (rows.length > 0) {
            standardIo.writeStdout(rows.map((e) => e.line).join("\n") + "\n");
        } else {
            standardIo.writeStderr("[Info] No documents found in the local database.\n");
        }
        return true;
    }

    if (options.command === "info") {
        if (options.commandArgs.length < 1) {
            throw new Error("info requires one argument: <path>");
        }
        const targetPath = toDatabaseRelativePath(options.commandArgs[0], vaultPath) as FilePathWithPrefix;
        const { databaseFileAccess } = core.serviceModules;
        const currentMeta = await databaseFileAccess.fetchEntryMeta(targetPath, undefined, true);
        if (currentMeta === false || currentMeta._deleted || currentMeta.deleted) {
            standardIo.writeStderr(`[Info] File not found: ${targetPath}\n`);
            return false;
        }

        const rawDoc = await core.services.database.localDatabase.getRaw<MetaEntry>(currentMeta._id, {
            conflicts: true,
            revs_info: true,
        });
        const winnerPath = typeof rawDoc.path === "string" ? rawDoc.path : undefined;
        const docPath = stripAllPrefixes(winnerPath || currentMeta.path);
        const conflictRevisions = rawDoc._conflicts ?? [];
        const conflictsText = conflictRevisions.length > 0 ? conflictRevisions.join("\n           ") : "N/A";
        const conflictCandidates =
            conflictRevisions.length > 0
                ? [
                      { revision: rawDoc._rev, path: winnerPath ? docPath : null },
                      ...(await Promise.all(
                          conflictRevisions.map(async (revision) => {
                              const storedPath = await databaseFileAccess.readRevisionPath?.(rawDoc._id, revision);
                              return {
                                  revision,
                                  path: storedPath ? splitDocumentPath(parseDocumentPath(storedPath)).path : null,
                              };
                          })
                      )),
                  ]
                : [];
        const children = rawDoc.children ?? [];
        const pastRevisions = (rawDoc._revs_info ?? [])
            .filter(({ rev, status }) => rev && rev !== rawDoc._rev && status === "available")
            .map(({ rev }) => rev);
        const out = {
            id: rawDoc._id,
            revision: rawDoc._rev,
            conflicts: conflictsText,
            filename: path.basename(docPath),
            path: docPath,
            size: rawDoc.size,
            revisions: pastRevisions.length > 0 ? pastRevisions : ["N/A"],
            chunks: children.length,
            children,
            conflictCandidates,
        };
        standardIo.writeStdout(JSON.stringify(out, null, 2) + "\n");
        return true;
    }

    if (options.command === "rm") {
        if (options.commandArgs.length < 1) {
            throw new Error("rm requires one argument: <path>");
        }
        const targetPath = toDatabaseRelativePath(options.commandArgs[0], vaultPath);
        writeStderrLine(standardIo, `[Command] rm ${targetPath}`);
        return await core.serviceModules.databaseFileAccess.delete(targetPath as FilePathWithPrefix);
    }

    if (options.command === "resolve") {
        if (options.commandArgs.length < 2) {
            throw new Error("resolve requires two arguments: <path> <revision-to-keep>");
        }
        const targetPath = toDatabaseRelativePath(options.commandArgs[0], vaultPath) as FilePathWithPrefix;
        const revisionToKeep = options.commandArgs[1].trim();
        if (revisionToKeep === "") {
            throw new Error("resolve requires a non-empty revision-to-keep");
        }

        const entry = await core.serviceModules.databaseFileAccess.fetchEntryMeta(targetPath, undefined, true);
        if (!entry) {
            standardIo.writeStderr(`[Info] File not found: ${targetPath}\n`);
            return false;
        }

        const readCurrentRevisions = async () => {
            try {
                return await core.services.database.localDatabase.getRaw<MetaEntry>(entry._id, { conflicts: true });
            } catch (error) {
                writeStderrLine(standardIo, `[Error] Could not read the current revisions for ${targetPath}.`, error);
                return undefined;
            }
        };
        const current = await readCurrentRevisions();
        if (!current) return false;
        const conflicts = current._conflicts ?? [];
        if (conflicts.length === 0 && current._rev === revisionToKeep) {
            writeStderrLine(standardIo, `[Command] resolve ${targetPath} keep ${revisionToKeep} (already resolved)`);
            return true;
        }
        if (current.deleted) {
            standardIo.writeStderr(`[Info] File not found: ${targetPath}\n`);
            return false;
        }
        const candidateRevisions = [current._rev, ...conflicts];
        if (!candidateRevisions.includes(revisionToKeep)) {
            standardIo.writeStderr(`[Info] Revision not found for ${targetPath}: ${revisionToKeep}\n`);
            return false;
        }

        writeStderrLine(standardIo, `[Command] resolve ${targetPath} keep ${revisionToKeep}`);
        let resolutionInterrupted = false;
        try {
            for (const revision of candidateRevisions) {
                if (revision === revisionToKeep) continue;
                const result = await core.services.conflict.resolveByDeletingRevision(targetPath, revision, "CLI");
                if (result === MISSING_OR_ERROR) {
                    resolutionInterrupted = true;
                    break;
                }
            }
        } catch (error) {
            resolutionInterrupted = true;
            writeStderrLine(standardIo, `[Notice] Resolution was interrupted for ${targetPath}.`, error);
        }

        const remaining = await readCurrentRevisions();
        if (!remaining) return false;
        if (remaining._rev === revisionToKeep && !remaining._conflicts?.length) {
            if (resolutionInterrupted) {
                writeStderrLine(
                    standardIo,
                    `[Notice] The database kept revision ${revisionToKeep} for ${targetPath}. The Vault file may still show an earlier version.`
                );
            }
            return true;
        }
        writeStderrLine(
            standardIo,
            `[Info] Could not resolve ${targetPath} to ${revisionToKeep}. Check the revisions with 'info'.`
        );
        return false;
    }

    if (options.command === "mirror") {
        writeStderrLine(standardIo, "[Command] mirror");
        // Database preparation has already completed the mirror scan.
        return true;
    }

    if (options.command === "rebuild") {
        writeStderrLine(standardIo, "[Command] rebuild");
        try {
            await core.serviceModules.rebuilder.$rebuildEverything();
            return true;
        } catch (error) {
            writeStderrLine(standardIo, "[Error] Rebuild failed:", error);
            return false;
        }
    }

    if (options.command === "fetch") {
        writeStderrLine(standardIo, "[Command] fetch");
        try {
            // Fetch replaces the local database from remote; do not persist legacy local files first.
            await core.serviceModules.rebuilder.$fetchLocal(false, true);
            return true;
        } catch (error) {
            if (UnsupportedEncryptedDocumentFormatError.findIn(error)) {
                writeStderrLine(
                    standardIo,
                    "[Error] Fetch stopped because the remote database contains data in an unsupported E2EE format."
                );
                writeStderrLine(
                    standardIo,
                    "Please back up the Vaults and the remote database. " +
                        "On another device whose Vault contains all the files and changes you need, " +
                        "rebuild the remote database ('rebuild --force' in the CLI). " +
                        "Then run 'fetch --force' again on this device."
                );
            } else {
                writeStderrLine(standardIo, "[Error] Fetch failed:", error);
            }
            return false;
        }
    }

    if (options.command === "remote-add") {
        if (options.commandArgs.length < 2) {
            throw new Error("remote-add requires two arguments: <name> <connstr>");
        }
        const name = options.commandArgs[0].trim();
        const connectionString = options.commandArgs[1].trim();
        if (!name) {
            throw new Error("remote-add requires a non-empty name");
        }
        if (!connectionString) {
            throw new Error("remote-add requires a non-empty connection string");
        }

        const parsed = ConnectionStringParser.parse(connectionString);
        const canonicalUri = ConnectionStringParser.serialize(parsed);
        const id = createRemoteConfigurationId();
        let activated = false;

        await core.services.setting.updateSettings((currentSettings) => {
            currentSettings.remoteConfigurations ||= {};
            currentSettings.remoteConfigurations[id] = {
                id,
                name,
                uri: canonicalUri,
                isEncrypted: false,
            };
            if (!currentSettings.activeConfigurationId) {
                currentSettings.activeConfigurationId = id;
                const applied = activateRemoteConfiguration(currentSettings, id);
                activated = applied !== false;
            }
            return currentSettings;
        }, true);

        if (activated) {
            await core.services.control.applySettings();
        }

        standardIo.writeStdout(`${id}\t${name}\t${redactConnectionString(canonicalUri)}\n`);
        return true;
    }

    if (options.command === "remote-rm") {
        if (options.commandArgs.length < 1) {
            throw new Error("remote-rm requires one argument: <remote-id>");
        }
        const id = options.commandArgs[0].trim();
        if (!id) {
            throw new Error("remote-rm requires a non-empty remote-id");
        }

        const current = core.services.setting.currentSettings();
        if (!current.remoteConfigurations?.[id]) {
            standardIo.writeStderr(`[Info] Remote configuration not found: ${id}\n`);
            return false;
        }

        let switchedActive = false;
        await core.services.setting.updateSettings((currentSettings) => {
            const configs = currentSettings.remoteConfigurations || {};
            delete configs[id];
            currentSettings.remoteConfigurations = configs;

            if (currentSettings.activeConfigurationId === id) {
                const nextActiveId = Object.keys(configs)[0] || "";
                currentSettings.activeConfigurationId = nextActiveId;
                switchedActive = nextActiveId !== "";
                if (nextActiveId !== "") {
                    activateRemoteConfiguration(currentSettings, nextActiveId);
                }
            }

            if (currentSettings.P2P_ActiveRemoteConfigurationId === id) {
                currentSettings.P2P_ActiveRemoteConfigurationId = "";
            }

            return currentSettings;
        }, true);

        if (switchedActive) {
            await core.services.control.applySettings();
        }

        writeStderrLine(standardIo, `[Command] remote-rm ${id}`);
        return true;
    }

    if (options.command === "remote-ls") {
        const settings = core.services.setting.currentSettings();
        const configs = Object.values(settings.remoteConfigurations || {});
        configs.sort((a, b) => a.name.localeCompare(b.name));

        if (configs.length === 0) {
            standardIo.writeStderr("[Info] No remote configurations found.\n");
            return true;
        }

        const lines = configs.map((config) => {
            const status = config.id === settings.activeConfigurationId ? "active" : "inactive";
            return `${config.id}\t${config.name}\t${status}\t${redactConnectionString(config.uri)}`;
        });
        standardIo.writeStdout(lines.join("\n") + "\n");
        return true;
    }

    if (options.command === "remote-export") {
        if (options.commandArgs.length < 1) {
            throw new Error("remote-export requires one argument: <remote-id>");
        }
        const id = options.commandArgs[0].trim();
        if (!id) {
            throw new Error("remote-export requires a non-empty remote-id");
        }

        const config = core.services.setting.currentSettings().remoteConfigurations?.[id];
        if (!config) {
            standardIo.writeStderr(`[Info] Remote configuration not found: ${id}\n`);
            return false;
        }

        standardIo.writeStdout(`${config.uri}\n`);
        return true;
    }

    if (options.command === "remote-set") {
        if (options.commandArgs.length < 2) {
            throw new Error("remote-set requires two arguments: <remote-id> <connstr>");
        }
        const id = options.commandArgs[0].trim();
        const connectionString = options.commandArgs[1].trim();
        if (!id) {
            throw new Error("remote-set requires a non-empty remote-id");
        }
        if (!connectionString) {
            throw new Error("remote-set requires a non-empty connection string");
        }

        const parsed = ConnectionStringParser.parse(connectionString);
        const canonicalUri = ConnectionStringParser.serialize(parsed);
        let switchedActive = false;

        await core.services.setting.updateSettings((currentSettings) => {
            const config = currentSettings.remoteConfigurations?.[id];
            if (!config) {
                return currentSettings;
            }
            config.uri = canonicalUri;

            if (currentSettings.activeConfigurationId === id) {
                const activated = activateRemoteConfiguration(currentSettings, id);
                switchedActive = activated !== false;
                if (activated) {
                    return activated;
                }
            }
            return currentSettings;
        }, true);

        const updated = core.services.setting.currentSettings().remoteConfigurations?.[id];
        if (!updated) {
            standardIo.writeStderr(`[Info] Remote configuration not found: ${id}\n`);
            return false;
        }

        if (switchedActive) {
            await core.services.control.applySettings();
        }

        writeStderrLine(standardIo, `[Command] remote-set ${id}`);
        return true;
    }
    if (options.command === "remote-activate") {
        if (options.commandArgs.length < 1) {
            throw new Error("remote-activate requires one argument: <remote-id>");
        }
        const id = options.commandArgs[0].trim();
        if (!id) {
            throw new Error("remote-activate requires a non-empty remote-id");
        }

        let switched = false;
        await core.services.setting.updateSettings((currentSettings) => {
            const activated = activateRemoteConfiguration(currentSettings, id);
            if (activated) {
                switched = true;
                return activated;
            }
            return currentSettings;
        }, true);

        if (!switched) {
            standardIo.writeStderr(`[Info] Failed to activate remote configuration: ${id}\n`);
            return false;
        }

        await core.services.control.applySettings();
        writeStderrLine(standardIo, `[Command] remote-activate ${id}`);
        return true;
    }

    if (isCentralRemoteAdministrationCommand(options.command)) {
        return await runCentralRemoteAdministrationCommand(options, context, options.command);
    }

    if (options.command === "remote-status") {
        const id = options.commandArgs[0]?.trim();
        if (id) {
            let switched = false;
            await core.services.setting.updateSettings((currentSettings) => {
                const activated = activateRemoteConfiguration(currentSettings, id);
                if (activated) {
                    switched = true;
                    return activated;
                }
                return currentSettings;
            }, false);

            if (!switched) {
                standardIo.writeStderr(`[Info] Failed to temporarily activate remote configuration: ${id}\n`);
                return false;
            }

            await core.services.control.applySettings();
        }

        writeStderrLine(standardIo, `[Command] remote-status${id ? ` ${id}` : ""}`);
        const settings = core.services.setting.currentSettings();
        const resource = await core.services.replicator.createRemoteResource(
            REMOTE_RESOURCE_KINDS.CONNECTION,
            settings
        );
        if (!resource) {
            standardIo.writeStderr("[Error] Remote status is unavailable for the current provider\n");
            return false;
        }
        const status = await withOwnedRemoteResource(resource, (ownedResource) => ownedResource.getStatus());
        if (status === false) {
            standardIo.writeStderr("[Error] Failed to fetch remote status\n");
            return false;
        }
        standardIo.writeStdout(JSON.stringify(status, null, 2) + "\n");
        return true;
    }

    throw new Error(`Unsupported command: ${options.command}`);
}
