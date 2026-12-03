import { EVENT_REQUEST_PERFORM_GC_V3, eventHub } from "@/common/events.ts";
import { $msg } from "@/common/translation";
import {
    createCoreSettingsAfterFullReset,
    createEditingSettingsAfterFullReset,
} from "@/serviceFeatures/setupObsidian/settingsReset.ts";
import { LOG_LEVEL_NOTICE, Logger } from "@vrtmrz/livesync-commonlib/compat/common/logger";
import { FlagFilesHumanReadable, FlagFilesOriginal } from "@vrtmrz/livesync-commonlib/compat/common/types";
import { fireAndForget } from "@vrtmrz/livesync-commonlib/compat/common/utils";
import { LiveSyncCouchDBReplicator } from "@vrtmrz/livesync-commonlib/compat/replication/couchdb/LiveSyncReplicator";
import { isLiveSyncJournalReplicator } from "@vrtmrz/livesync-commonlib/compat/replication/journal/LiveSyncJournalReplicator";
import type { StoppedJournal } from "@vrtmrz/livesync-commonlib/compat/replication/journal/JournalSyncTypes";
import { LiveSyncSetting as Setting } from "./LiveSyncSetting.ts";
import type { ObsidianLiveSyncSettingTab } from "./ObsidianLiveSyncSettingTab";
import { visibleOnly, type PageFunctions } from "./SettingPane";
import { setButtonDestructiveState } from "./settingComponentStyles.ts";
import CoordinatedGcDialog from "./CoordinatedGcDialog.svelte";
import type { CoordinatedGcDialogOptions } from "./coordinatedGcDialog.ts";
import { showCoordinatedGcBackgroundSetting } from "./coordinatedGcDeviceSettings.ts";

export function paneMaintenance(
    this: ObsidianLiveSyncSettingTab,
    paneEl: HTMLElement,
    { addPanel }: PageFunctions
): void {
    const isRemoteLockedAndDeviceNotAccepted = () => !!this.core?.replicator?.remoteLockedAndDeviceNotAccepted;
    const isRemoteLocked = () => !!this.core?.replicator?.remoteLocked;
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
                    .onClick(async () => {
                        await this.getMinioJournalSyncClient().updateCheckPointInfo((info) => ({
                            ...info,
                            receivedFiles: new Set(),
                            knownIDs: new Set(),
                        }));
                        Logger(`Journal received history has been cleared.`, LOG_LEVEL_NOTICE);
                    })
            )
            .addOnUpdate(this.onlyOnMinIO);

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
                    .onClick(async () => {
                        await this.getMinioJournalSyncClient().updateCheckPointInfo((info) => ({
                            ...info,
                            lastLocalSeq: 0,
                            sentIDs: new Set(),
                            sentFiles: new Set(),
                        }));
                        Logger(`Journal sent history has been cleared.`, LOG_LEVEL_NOTICE);
                    })
            )
            .addOnUpdate(this.onlyOnMinIO);
    });
    void addPanel(paneEl, $msg("Coordinated garbage collection"), (e) => e, this.onlyOnCouchDB).then((paneEl) => {
        const preparation = this.plugin.deviceSyncPreparation;
        const preferencesEl = this.createEl(paneEl, "div");
        showCoordinatedGcBackgroundSetting(preferencesEl, preparation);
        new Setting(preferencesEl).autoWireNumericDropDown("gcHistoryPinIntervalMinutes", {
            options: {
                10: $msg("Standard (10 minutes)"),
                60: $msg("Longer interval (1 hour)"),
            },
        });
        new Setting(preferencesEl).autoWireNumeric("gcHistoryPinMaxCount", {
            clampMin: 0,
            clampMax: Number.MAX_SAFE_INTEGER,
            safeInteger: true,
        });
        new Setting(paneEl)
            .setName($msg("Review remote Chunks"))
            .setDesc($msg("Check the collection status and review unused Chunks. The review may transfer Chunk data."))
            .addButton((button) =>
                button.setButtonText($msg("Open Coordinated GC")).onClick(async () => {
                    button.setDisabled(true);
                    try {
                        await this.services.UI.dialogManager.open<"close", CoordinatedGcDialogOptions>(
                            CoordinatedGcDialog,
                            {
                                management: preparation.management,
                                clearHistoryPins: () => preparation.clearHistoryPins(),
                                confirm: (message, title) =>
                                    this.core.confirm.askYesNoDialog(message, { title, defaultOption: "No" }),
                            }
                        );
                    } catch {
                        Logger($msg("Could not open Coordinated GC."), LOG_LEVEL_NOTICE);
                    } finally {
                        button.setDisabled(false);
                    }
                })
            );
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
                        .onClick(async () => {
                            await this.getMinioJournalSyncClient().resetCheckpointInfo();
                            Logger(`Journal exchange history has been cleared.`, LOG_LEVEL_NOTICE);
                        })
                )
                .addOnUpdate(this.onlyOnMinIO);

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
                        .onClick(async () => {
                            await this.getMinioJournalSyncClient().updateCheckPointInfo((info) => ({
                                ...info,
                                receivedFiles: new Set(),
                                knownIDs: new Set(),
                                lastLocalSeq: 0,
                                sentIDs: new Set(),
                                sentFiles: new Set(),
                            }));
                            const reset = await this.resetRemoteBucket();
                            Logger(
                                reset
                                    ? `Deleted all data on remote server`
                                    : `Fresh Start Wipe did not complete. Keep all synchronising devices stopped and run it again.`,
                                LOG_LEVEL_NOTICE
                            );
                        })
                )
                .addOnUpdate(this.onlyOnMinIO);
        }
    );

    void addPanel(paneEl, $msg("Reset")).then((paneEl) => {
        new Setting(paneEl)
            .setName($msg("obsidianLiveSyncSettingTab.nameDiscardSettings"))
            .addButton((button) => {
                setButtonDestructiveState(button)
                    .setButtonText($msg("obsidianLiveSyncSettingTab.btnDiscard"))
                    .onClick(async () => {
                        if (
                            (await this.core.confirm.askYesNoDialog(
                                $msg("obsidianLiveSyncSettingTab.msgDiscardConfirmation"),
                                { defaultOption: "No" }
                            )) !== "yes"
                        ) {
                            return;
                        }
                        this.editingSettings = createEditingSettingsAfterFullReset(this.editingSettings);
                        await this.saveAllDirtySettings();
                        this.core.settings = createCoreSettingsAfterFullReset();
                        await this.services.setting.saveSettingData();
                        await this.services.database.resetDatabase();
                        this.services.appLifecycle.askRestart();
                    });
            })
            .addOnUpdate(visibleOnly(() => this.isConfiguredAs("isConfigured", true)));

        new Setting(paneEl)
            .setName($msg("Delete local database to reset or uninstall Self-hosted LiveSync"))
            .addButton((button) =>
                setButtonDestructiveState(button)
                    .setButtonText($msg("Delete"))
                    .setDisabled(false)
                    .onClick(async () => {
                        await this.services.database.resetDatabase();
                        if (!(await this.services.databaseEvents.initialiseDatabase())) {
                            Logger($msg("Ui.Common.LocalDatabaseInitialisationFailed"), LOG_LEVEL_NOTICE);
                        }
                    })
            );
    });
}
