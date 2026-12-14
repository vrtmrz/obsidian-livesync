import { EVENT_REQUEST_PERFORM_GC_V3, eventHub } from "@/common/events.ts";
import { $msg } from "@/common/translation";
import { discardSettingsAndLocalDatabase } from "@/serviceFeatures/setupObsidian/settingsReset.ts";
import { LOG_LEVEL_NOTICE, Logger } from "@vrtmrz/livesync-commonlib/compat/common/logger";
import { FlagFilesHumanReadable, FlagFilesOriginal } from "@vrtmrz/livesync-commonlib/compat/common/types";
import { fireAndForget } from "@vrtmrz/livesync-commonlib/compat/common/utils";
import { LiveSyncCouchDBReplicator } from "@vrtmrz/livesync-commonlib/compat/replication/couchdb/LiveSyncReplicator";
import { isLiveSyncJournalReplicator } from "@vrtmrz/livesync-commonlib/compat/replication/journal/LiveSyncJournalReplicator";
import type {
    JournalHistoryScope,
    StoppedJournal,
} from "@vrtmrz/livesync-commonlib/compat/replication/journal/JournalSyncTypes";
import { LiveSyncSetting as Setting } from "./LiveSyncSetting.ts";
import type { ObsidianLiveSyncSettingTab } from "./ObsidianLiveSyncSettingTab";
import { enableOnly, visibleOnly, type PageFunctions } from "./SettingPane";
import { setButtonDestructiveState } from "./settingComponentStyles.ts";
export function paneMaintenance(
    this: ObsidianLiveSyncSettingTab,
    paneEl: HTMLElement,
    { addPanel }: PageFunctions
): void {
    const isRemoteLockedAndDeviceNotAccepted = () => !!this.core?.replicator?.remoteLockedAndDeviceNotAccepted;
    const isRemoteLocked = () => !!this.core?.replicator?.remoteLocked;
    const isJournalTransferActive = () => {
        const replicator = this.core?.replicator;
        return isLiveSyncJournalReplicator(replicator) && replicator.isJournalTransferActive();
    };
    const reportJournalOperationBusy = () =>
        Logger($msg("Another Journal operation is already in progress. Try again when it finishes."), LOG_LEVEL_NOTICE);
    const reportJournalReplicatorUnavailable = () =>
        Logger(
            $msg(
                "Object Storage Journal replication is not available. Retry this action when the connection is ready."
            ),
            LOG_LEVEL_NOTICE
        );
    const journalTransferUpdate = enableOnly(() => !isJournalTransferActive());
    const resetJournalHistory = async (scope: JournalHistoryScope) => {
        const core = this.core;
        const replicator = core?.replicator;
        if (!core || !isLiveSyncJournalReplicator(replicator)) {
            reportJournalReplicatorUnavailable();
            return;
        }
        const result = await replicator.resetJournalHistory(core.settings, scope);
        if (result === "busy") {
            reportJournalOperationBusy();
            return;
        }
        if (result !== "completed") {
            Logger($msg("Could not clear the local Journal history. Check the log and try again."), LOG_LEVEL_NOTICE);
            return;
        }
        const messages = {
            send: "Journal sent history has been cleared.",
            receive: "Journal received history has been cleared.",
            both: "Journal exchange history has been cleared.",
        };
        Logger(messages[scope], LOG_LEVEL_NOTICE);
    };
    const wipeRemoteBucket = async () => {
        const replicator = this.core?.replicator;
        if (!isLiveSyncJournalReplicator(replicator)) {
            reportJournalReplicatorUnavailable();
            return;
        }
        const admitted = await replicator.runJournalMaintenance(async () => {
            const reset = await this.resetRemoteBucket();
            Logger(
                reset
                    ? "Deleted all data on remote server"
                    : "Fresh Start Wipe did not complete. Keep all synchronising devices stopped and run it again.",
                LOG_LEVEL_NOTICE
            );
        });
        if (!admitted) reportJournalOperationBusy();
    };
    const runJournalRescan = async (direction: "send" | "receive") => {
        const core = this.core;
        const replicator = core?.replicator;
        if (!core || !isLiveSyncJournalReplicator(replicator)) {
            reportJournalReplicatorUnavailable();
            return;
        }
        if (replicator.isJournalTransferActive()) {
            reportJournalOperationBusy();
            return;
        }

        const result = await replicator.rescanJournal(core.settings, direction, true);
        if (result === "busy") {
            reportJournalOperationBusy();
            return;
        }

        const messages = {
            send: {
                completed: $msg("The local Journal rescan and send completed."),
                stopped: $msg("The local Journal rescan and send stopped before completion. Run it again when ready."),
                failed: $msg("The local Journal rescan and send failed. Check the log for details before retrying."),
            },
            receive: {
                completed: $msg("The remote Journal listing and receive completed."),
                stopped: $msg(
                    "The remote Journal listing and receive stopped before completion. Run it again when ready."
                ),
                failed: $msg(
                    "The remote Journal listing and receive failed. Check the log for details before retrying."
                ),
            },
        };
        const message = messages[direction][result];
        Logger(message, LOG_LEVEL_NOTICE);
    };
    // if (this.plugin?.replicator?.remoteLockedAndDeviceNotAccepted) {
    this.createEl(
        paneEl,
        "div",
        {
            text: $msg(
                "The remote database is locked for synchronisation to prevent vault corruption because this device is not marked as 'resolved'. Please back up your vault, reset the local database, and select 'Mark this device as resolved'. This warning will persist until replication confirms the device is resolved."
            ),
            cls: "op-warn",
        },
        (c) => {
            this.createEl(
                c,
                "button",
                {
                    text: $msg("I have made a backup, mark this device as resolved"),
                    cls: "mod-warning",
                },
                (e) => {
                    e.addEventListener("click", () => {
                        fireAndForget(async () => {
                            await this.services.replication.markResolved();
                            this.requestPageRefresh();
                        });
                    });
                }
            );
        },
        visibleOnly(isRemoteLockedAndDeviceNotAccepted)
    );
    this.createEl(
        paneEl,
        "div",
        {
            text: $msg(
                "To prevent unwanted vault corruption, the remote database has been locked for synchronisation. (This device is marked as 'resolved'.) When all your devices are marked as 'resolved', unlock the database. This warning will continue to appear until replication confirms the device is resolved."
            ),
            cls: "op-warn",
        },
        (c) =>
            this.createEl(
                c,
                "button",
                {
                    text: $msg("I am ready, unlock the database"),
                    cls: "mod-warning",
                },
                (e) => {
                    e.addEventListener("click", () => {
                        fireAndForget(async () => {
                            await this.services.replication.markUnlocked();
                            this.requestPageRefresh();
                        });
                    });
                }
            ),
        visibleOnly(isRemoteLocked)
    );

    void addPanel(paneEl, $msg("Scram!")).then((paneEl) => {
        new Setting(paneEl)
            .setName($msg("Lock Server"))
            .setDesc($msg("Lock the remote server to prevent synchronization with other devices."))
            .addButton((button) =>
                setButtonDestructiveState(button)
                    .setButtonText($msg("Lock"))
                    .setDisabled(false)
                    .onClick(async () => {
                        await this.services.replication.markLocked();
                    })
            )
            .addOnUpdate(this.onlyOnCouchDBOrMinIO);

        new Setting(paneEl)
            .setName($msg("Emergency restart"))
            .setDesc($msg("Disables all synchronization and restart."))
            .addButton((button) =>
                setButtonDestructiveState(button)
                    .setButtonText($msg("Flag and restart"))
                    .setDisabled(false)
                    .onClick(async () => {
                        await this.core.storageAccess.writeFileAuto(FlagFilesOriginal.SUSPEND_ALL, "");
                        this.services.appLifecycle.performRestart();
                    })
            );
    });

    void addPanel(paneEl, $msg("Reset Synchronisation information")).then((paneEl) => {
        new Setting(paneEl)
            .setName($msg("Reset Synchronisation on This Device"))
            .setDesc($msg("Restore or reconstruct local database from remote."))
            .addButton((button) =>
                button
                    .setButtonText($msg("Schedule and Restart"))
                    .setCta()
                    .setDisabled(false)
                    .onClick(async () => {
                        await this.core.storageAccess.writeFileAuto(FlagFilesHumanReadable.FETCH_ALL, "");
                        this.services.appLifecycle.performRestart();
                    })
            );
        new Setting(paneEl)
            .setName($msg("Overwrite Server Data with This Device's Files"))
            .setDesc($msg("Rebuild local and remote database with local files."))
            .addButton((button) =>
                button
                    .setButtonText($msg("Schedule and Restart"))
                    .setCta()
                    .setDisabled(false)
                    .onClick(async () => {
                        await this.core.storageAccess.writeFileAuto(FlagFilesHumanReadable.REBUILD_ALL, "");
                        this.services.appLifecycle.performRestart();
                    })
            );
    });

    void addPanel(paneEl, $msg("Syncing"), () => {}, this.onlyOnCouchDBOrMinIO).then((paneEl) => {
        new Setting(paneEl)
            .setName($msg("Rescan local changes and send"))
            .setDesc(
                $msg(
                    "Object Storage only. Runs a normal receive first. If the receive does not complete, the local scan does not start. It then scans local changes from the beginning and sends only unknown changes. The full local scan may take time; Journal history is retained."
                )
            )
            .addButton((button) =>
                button
                    .setButtonText($msg("Rescan and send"))
                    .setDisabled(false)
                    .onClick(() => runJournalRescan("send"))
            )
            .addOnUpdate(this.onlyOnMinIO)
            .addOnUpdate(journalTransferUpdate);

        new Setting(paneEl)
            .setName($msg("Rescan remote Journals and receive"))
            .setDesc(
                $msg(
                    "Object Storage only. Lists Journals from the beginning and receives only those this device has not processed. The full remote listing may take time. This action does not send local changes, and processed history is retained."
                )
            )
            .addButton((button) =>
                button
                    .setButtonText($msg("Receive Journals"))
                    .setDisabled(false)
                    .onClick(() => runJournalRescan("receive"))
            )
            .addOnUpdate(this.onlyOnMinIO)
            .addOnUpdate(journalTransferUpdate);

        new Setting(paneEl)
            .setName($msg("Resend"))
            .setDesc($msg("Resend all chunks to the remote."))
            .addButton((button) =>
                setButtonDestructiveState(button)
                    .setButtonText($msg("Send chunks"))
                    .setDisabled(false)
                    .onClick(async () => {
                        if (this.core.replicator instanceof LiveSyncCouchDBReplicator) {
                            await this.core.replicator.sendChunks(this.core.settings, undefined, true, 0);
                        }
                    })
            )
            .addOnUpdate(this.onlyOnCouchDB);

        // Offer manual recovery after Journal receipt stops on a failure. Normal retries
        // revisit the same Journal; this action confirms and skips only that Journal,
        // resumes receipt, and still stops at the next Journal failure.
        new Setting(paneEl)
            .setName($msg("Skip stopped Journal and resume"))
            .setDesc(
                $msg(
                    "Object Storage only. Confirm to skip the currently stopped Journal and resume replication. The confirmation names the exact Journal key and failure stage. Skipping may leave content or history missing; the next Journal failure still stops replication."
                )
            )
            .addButton((button) =>
                setButtonDestructiveState(button)
                    .setButtonText($msg("Skip and resume"))
                    .setDisabled(false)
                    .onClick(async () => {
                        const replicator = this.core.replicator;
                        if (!isLiveSyncJournalReplicator(replicator)) {
                            Logger(
                                $msg(
                                    "No stopped Journal is available. Retry replication to identify the stopped Journal."
                                ),
                                LOG_LEVEL_NOTICE
                            );
                            return;
                        }
                        const stoppedJournal: Readonly<StoppedJournal> | undefined = replicator.getStoppedJournal();
                        if (!stoppedJournal) {
                            Logger(
                                $msg(
                                    "No stopped Journal is available. Retry replication to identify the stopped Journal."
                                ),
                                LOG_LEVEL_NOTICE
                            );
                            return;
                        }
                        const confirmed =
                            (await this.core.confirm.askYesNoDialog(
                                $msg(
                                    "Skip stopped Journal '${KEY}' at failure stage '${STAGE}' and resume replication? This may leave content or history missing.",
                                    { KEY: stoppedJournal.key, STAGE: stoppedJournal.stage }
                                ),
                                {
                                    title: $msg("Skip stopped Journal and resume"),
                                    defaultOption: "No",
                                }
                            )) === "yes";
                        if (!confirmed) {
                            return;
                        }
                        if (this.core.replicator !== replicator) {
                            Logger(
                                $msg(
                                    "The active replicator changed. Retry replication to identify the stopped Journal."
                                ),
                                LOG_LEVEL_NOTICE
                            );
                            return;
                        }
                        const resumed = await replicator.skipStoppedJournalAndResume(
                            this.core.settings,
                            stoppedJournal
                        );
                        if (!resumed) {
                            Logger(
                                $msg(
                                    "Journal receipt did not complete after this action. Check the current failure before retrying."
                                ),
                                LOG_LEVEL_NOTICE
                            );
                        }
                    })
            )
            .addOnUpdate(this.onlyOnMinIO);

        new Setting(paneEl)
            .setName($msg("Reset journal received history"))
            .setDesc(
                $msg(
                    "Initialise journal received history. On the next sync, every item except this device sent will be downloaded again."
                )
            )
            .addButton((button) =>
                setButtonDestructiveState(button)
                    .setButtonText($msg("Reset received"))
                    .setDisabled(false)
                    .onClick(() => resetJournalHistory("receive"))
            )
            .addOnUpdate(this.onlyOnMinIO)
            .addOnUpdate(journalTransferUpdate);

        new Setting(paneEl)
            .setName($msg("Reset journal sent history"))
            .setDesc(
                $msg(
                    "Initialise journal sent history. On the next sync, every item except this device received will be sent again."
                )
            )
            .addButton((button) =>
                setButtonDestructiveState(button)
                    .setButtonText($msg("Reset sent history"))
                    .setDisabled(false)
                    .onClick(() => resetJournalHistory("send"))
            )
            .addOnUpdate(this.onlyOnMinIO)
            .addOnUpdate(journalTransferUpdate);
    });
    void addPanel(paneEl, $msg("Garbage Collection V3 (Beta)"), (e) => e, this.onlyOnCouchDB).then((paneEl) => {
        new Setting(paneEl)
            .setName($msg("Perform Garbage Collection"))
            .setDesc($msg("Perform Garbage Collection to remove unused chunks and reduce database size."))
            .addButton((button) =>
                button
                    .setButtonText($msg("Perform Garbage Collection"))
                    .setDisabled(false)
                    .onClick(() => {
                        this.closeSetting();
                        eventHub.emitEvent(EVENT_REQUEST_PERFORM_GC_V3);
                    })
            );
    });
    // void addPanel(paneEl, "Garbage Collection (Beta2)", (e) => e, this.onlyOnP2POrCouchDB).then((paneEl) => {
    //     new Setting(paneEl)
    //         .setName("Scan garbage")
    //         .setDesc("Scan for garbage chunks in the database.")
    //         .addButton((button) =>
    //             button
    //                 .setButtonText("Scan")
    //                 // .setWarning()
    //                 .setDisabled(false)
    //                 .onClick(async () => {
    //                     await this.plugin
    //                         .getAddOn<LocalDatabaseMaintenance>(LocalDatabaseMaintenance.name)
    //                         ?.trackChanges(false, true);
    //                 })
    //         )
    //         .addButton((button) =>
    //             button.setButtonText("Rescan").onClick(async () => {
    //                 await this.plugin
    //                     .getAddOn<LocalDatabaseMaintenance>(LocalDatabaseMaintenance.name)
    //                     ?.trackChanges(true, true);
    //             })
    //         );
    //     new Setting(paneEl)
    //         .setName("Collect garbage")
    //         .setDesc("Remove all unused chunks from the local database.")
    //         .addButton((button) =>
    //             button
    //                 .setButtonText("Collect")
    //                 .setWarning()
    //                 .setDisabled(false)
    //                 .onClick(async () => {
    //                     await this.plugin
    //                         .getAddOn<LocalDatabaseMaintenance>(LocalDatabaseMaintenance.name)
    //                         ?.performGC(true);
    //                 })
    //         );
    //     new Setting(paneEl)
    //         .setName("Commit File Deletion")
    //         .setDesc("Completely delete all deleted documents from the local database.")
    //         .addButton((button) =>
    //             button
    //                 .setButtonText("Delete")
    //                 .setWarning()
    //                 .setDisabled(false)
    //                 .onClick(async () => {
    //                     await this.plugin
    //                         .getAddOn<LocalDatabaseMaintenance>(LocalDatabaseMaintenance.name)
    //                         ?.commitFileDeletion();
    //                 })
    //         );
    // });
    // void addPanel(paneEl, "Garbage Collection (Old and Experimental)", (e) => e, this.onlyOnP2POrCouchDB).then(
    //     (paneEl) => {
    //         new Setting(paneEl)
    //             .setName("Remove all orphaned chunks")
    //             .setDesc("Remove all orphaned chunks from the local database.")
    //             .addButton((button) =>
    //                 button
    //                     .setButtonText("Remove")
    //                     .setWarning()
    //                     .setDisabled(false)
    //                     .onClick(async () => {
    //                         await this.plugin
    //                             .getAddOn<LocalDatabaseMaintenance>(LocalDatabaseMaintenance.name)
    //                             ?.removeUnusedChunks();
    //                     })
    //             );

    //         new Setting(paneEl)
    //             .setName("Resurrect deleted chunks")
    //             .setDesc(
    //                 "If you have deleted chunks before fully synchronised and missed some chunks, you possibly can resurrect them."
    //             )
    //             .addButton((button) =>
    //                 button
    //                     .setButtonText("Try resurrect")
    //                     .setWarning()
    //                     .setDisabled(false)
    //                     .onClick(async () => {
    //                         await this.plugin
    //                             .getAddOn<LocalDatabaseMaintenance>(LocalDatabaseMaintenance.name)
    //                             ?.resurrectChunks();
    //                     })
    //             );
    //     }
    // );

    void addPanel(paneEl, $msg("Rebuilding Operations (Remote Only)"), () => {}, this.onlyOnCouchDBOrMinIO).then(
        (paneEl) => {
            new Setting(paneEl)
                .setName($msg("Perform cleanup"))
                .setDesc(
                    $msg(
                        "Reduces storage space by discarding all non-latest revisions. This requires the same amount of free space on the remote server and the local client."
                    )
                )
                .addButton((button) =>
                    button
                        .setButtonText($msg("Perform"))
                        .setDisabled(false)
                        .onClick(async () => {
                            const replicator = this.core.replicator as LiveSyncCouchDBReplicator;
                            Logger(`Cleanup has been began`, LOG_LEVEL_NOTICE, "compaction");
                            if (await replicator.compactRemote(this.editingSettings)) {
                                Logger(`Cleanup has been completed!`, LOG_LEVEL_NOTICE, "compaction");
                            } else {
                                Logger(`Cleanup has been failed!`, LOG_LEVEL_NOTICE, "compaction");
                            }
                        })
                )
                .addOnUpdate(this.onlyOnCouchDB);

            new Setting(paneEl)
                .setName($msg("Overwrite remote"))
                .setDesc($msg("Overwrite remote with local DB and passphrase."))
                .addButton((button) =>
                    setButtonDestructiveState(button)
                        .setButtonText($msg("Send"))
                        .setDisabled(false)
                        .onClick(async () => {
                            await this.rebuildDB("remoteOnly");
                        })
                );

            new Setting(paneEl)
                .setName($msg("Reset all journal counter"))
                .setDesc(
                    $msg("Initialise all journal history, On the next sync, every item will be received and sent.")
                )
                .addButton((button) =>
                    setButtonDestructiveState(button)
                        .setButtonText($msg("Reset all"))
                        .setDisabled(false)
                        .onClick(() => resetJournalHistory("both"))
                )
                .addOnUpdate(this.onlyOnMinIO)
                .addOnUpdate(journalTransferUpdate);

            new Setting(paneEl)
                .setName($msg("Purge all journal counter"))
                .setDesc($msg("Purge all download/upload cache."))
                .addButton((button) =>
                    setButtonDestructiveState(button)
                        .setButtonText($msg("Reset all"))
                        .setDisabled(false)
                        .onClick(() => {
                            this.getMinioJournalSyncClient().resetAllCaches();
                            Logger(`Journal download/upload cache has been cleared.`, LOG_LEVEL_NOTICE);
                        })
                )
                .addOnUpdate(this.onlyOnMinIO);

            new Setting(paneEl)
                .setName($msg("Fresh Start Wipe"))
                .setDesc($msg("Delete all data on the remote server."))
                .addButton((button) =>
                    setButtonDestructiveState(button)
                        .setButtonText($msg("Delete"))
                        .setDisabled(false)
                        .onClick(wipeRemoteBucket)
                )
                .addOnUpdate(this.onlyOnMinIO)
                .addOnUpdate(journalTransferUpdate);
        }
    );

    void addPanel(paneEl, $msg("Reset")).then((paneEl) => {
        const { appLifecycle, database, setting, UI } = this.services;
        const canReset = () => database.isDatabaseReady();
        const resetIncomplete = $msg("The local database reset did not complete.");
        this.createEl(
            paneEl,
            "p",
            { text: $msg("Both reset actions require an open local database.") },
            undefined,
            visibleOnly(() => !canReset())
        );
        new Setting(paneEl)
            .setName($msg("obsidianLiveSyncSettingTab.nameDiscardSettings"))
            .addButton((button) => {
                setButtonDestructiveState(button)
                    .setButtonText($msg("obsidianLiveSyncSettingTab.btnDiscard"))
                    .onClick(async () => {
                        if (!canReset()) return;
                        const answer = await UI.confirm.askYesNoDialog(
                            [
                                $msg("obsidianLiveSyncSettingTab.msgDiscardConfirmation"),
                                $msg("Unsaved changes to settings will be discarded."),
                                $msg(
                                    "Your Vault files and the remote database will be kept. Obsidian will restart after the reset."
                                ),
                            ].join("\n\n"),
                            { defaultOption: "No" }
                        );
                        if (answer !== "yes") return;

                        // Do not save pending edits or run the individual settings' save handlers.
                        this.resetEditingSettings();
                        await discardSettingsAndLocalDatabase({
                            services: { appLifecycle, database, setting, UI },
                            serviceModules: {},
                        });
                    });
            })
            .addOnUpdate(visibleOnly(() => this.isConfiguredAs("isConfigured", true)))
            .addOnUpdate(enableOnly(canReset));

        new Setting(paneEl)
            .setName($msg("Delete local database to reset or uninstall Self-hosted LiveSync"))
            .setDesc(
                $msg(
                    "This leaves your Vault files and settings in place. If you see a database mismatch warning after restarting Obsidian, synchronisation stays paused."
                )
            )
            .addButton((button) =>
                setButtonDestructiveState(button)
                    .setButtonText($msg("Delete"))
                    .onClick(async () => {
                        if (!canReset()) return;
                        appLifecycle.resetIsReady();
                        let completed = false;
                        try {
                            completed = await database.resetDatabase({ cancelPendingUse: true });
                        } finally {
                            if (!completed) {
                                Logger(resetIncomplete, LOG_LEVEL_NOTICE);
                            }
                        }
                    })
            )
            .addOnUpdate(enableOnly(canReset));
    });
}
