import { EVENT_REQUEST_PERFORM_GC_V3, eventHub } from "@/common/events.ts";
import { $msg } from "@/common/translation";
import type { ButtonComponent } from "@/deps.ts";
import type { CoordinatedGcBlocker, CoordinatedGcReview } from "@/serviceFeatures/coordinatedGC/managementView";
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
import type { GcCancellationOutcome, GcCollectionOutcome } from "@vrtmrz/livesync-commonlib/replication";
import { LiveSyncSetting as Setting } from "./LiveSyncSetting.ts";
import type { ObsidianLiveSyncSettingTab } from "./ObsidianLiveSyncSettingTab";
import { visibleOnly, type PageFunctions } from "./SettingPane";
import { setButtonDestructiveState } from "./settingComponentStyles.ts";
import { runConfirmedGcCollection, summariseCoordinatedGcReview } from "./coordinatedGcMaintenance.ts";
import { showHistoryPinSettings } from "./historyPinSettings.ts";

function coordinatedGcBlockerDescription(blocker: CoordinatedGcBlocker): string {
    const participants = blocker.participantIds.join(", ");
    switch (blocker.code) {
        case "unconfigured":
            return $msg("Set up an active CouchDB connection before reviewing remote Chunks.");
        case "gc-not-enabled":
            return $msg("Coordinated Garbage Collection is not enabled for this remote.");
        case "participants-unverified":
            return participants
                ? $msg("Synchronise ${PARTICIPANTS} to update their history reports, then review again.", {
                      PARTICIPANTS: participants,
                  })
                : $msg("Synchronise the enrolled devices to update their history reports, then review again.");
        case "retention-unknown":
            return participants
                ? $msg("Pending changes could not be checked completely for these participants: ${PARTICIPANTS}.", {
                      PARTICIPANTS: participants,
                  })
                : $msg("Pending changes could not be checked completely. ${COUNT} Chunks are being held.", {
                      COUNT: String(blocker.count),
                  });
        case "pending-generation":
            return participants
                ? $msg("Waiting for ${PARTICIPANTS} to confirm the current GC generation. Synchronise these devices, then review again.", {
                      PARTICIPANTS: participants,
                  })
                : $msg("Waiting for the enrolled devices to confirm the current GC generation.");
        case "remote-locked":
            return $msg("A previous collection still owns the remote lock.");
        case "remote-scope-changed":
            return $msg("The remote membership changed during review. Review the remote again.");
        case "source-unavailable":
            return $msg("The remote or local history could not be inspected. Check the connection, then review again.");
        case "candidate-unavailable":
            return $msg("Some selected Chunks changed or could not be verified. Review the remote again.");
    }
}

function coordinatedGcOutcomeMessage(outcome: GcCollectionOutcome | GcCancellationOutcome): string {
    switch (outcome.kind) {
        case "completed":
            return $msg(
                "Collection generation ${GENERATION} completed. ${DELETED} Chunks were deleted and ${KEPT} candidates were kept after rechecking.",
                {
                    GENERATION: String(outcome.generation),
                    DELETED: String(outcome.deletions.length),
                    KEPT: String(outcome.skipped.length),
                }
            );
        case "cancelled":
            return $msg("The previous collection was cancelled.");
        case "interrupted":
            return $msg("The collection was interrupted. Review the recovery options on the owning device.");
        case "blocked":
            return $msg("The collection could not continue: ${REASON}${PARTICIPANTS}.", {
                REASON: outcome.reason,
                PARTICIPANTS: outcome.deviceIds?.length ? ` (${outcome.deviceIds.join(", ")})` : "",
            });
    }
}

function coordinatedGcConfirmationMessage(review: CoordinatedGcReview): string {
    const counts = summariseCoordinatedGcReview(review);
    const sections: string[] = [
        $msg(
            "Chunks selected for deletion in this bounded batch: ${COUNT} (maximum ${LIMIT}). Current live Chunks: ${LIVE}. Intended survivors after this batch: ${SURVIVORS}.",
            {
                COUNT: String(counts.candidateCount),
                LIMIT: String(counts.candidateLimit),
                LIVE: String(counts.liveChunkCount),
                SURVIVORS: String(counts.intendedSurvivorCount),
            }
        ),
        $msg("The collector rechecks the candidates before deletion and may keep them if evidence changes."),
    ];
    if (review.kind === "provisional") {
        sections.push(
            $msg("This provisional review could not check all pending changes. Review the listed blockers before proceeding.")
        );
    }
    sections.push(
        $msg(
            "Review reads the remote and may transfer Chunk data. A stable connection is recommended. Use a device with the most complete readable local history. Older revisions may become unreadable after collection."
        )
    );
    return sections.join("\n\n");
}

function coordinatedGcEnablementConfirmationMessage(): string {
    return $msg(
        "This enables coordinated Garbage Collection for this CouchDB remote and its verified existing device roster. Existing joined devices publish their generation-zero (G0) summaries the next time they sync. Older plug-in versions that do not support this capability may need updating before they can sync again. This action does not delete Chunks. Continue?"
    );
}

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
        const management = preparation.management;
        new Setting(paneEl)
            .setName($msg("Prepare for garbage collection in the background"))
            .setDesc(
                $msg("Prepare local observations and exchange Device Sync Summaries for this Vault on this device.")
            )
            .addToggle((toggle) => {
                toggle.setDisabled(true);
                void preparation
                    .getBackgroundPreparationEnabled()
                    .then((enabled) => {
                        toggle
                            .setValue(enabled)
                            .setDisabled(false)
                            .onChange(async (value) => {
                                toggle.setDisabled(true);
                                try {
                                    await preparation.setBackgroundPreparationEnabled(value);
                                    enabled = value;
                                } catch {
                                    toggle.setValue(enabled);
                                    Logger(
                                        $msg("Could not save the background garbage collection preference."),
                                        LOG_LEVEL_NOTICE
                                    );
                                } finally {
                                    toggle.setDisabled(false);
                                }
                            });
                    })
                    .catch(() => {
                        Logger($msg("Could not read the background garbage collection preference."), LOG_LEVEL_NOTICE);
                    });
            });

        const pinSettingsEl = this.createEl(paneEl, "div");
        void showHistoryPinSettings(
            pinSettingsEl,
            preparation,
            this.editingSettings.useAdvancedMode,
            async () =>
                (await this.core.confirm.askYesNoDialog($msg("Clear the history Pins captured by this device?"), {
                    title: $msg("Clear history Pins"),
                    defaultOption: "No",
                })) === "yes"
        ).catch(() => Logger($msg("Could not read this device's history Pin settings."), LOG_LEVEL_NOTICE));

        const statusEl = this.createEl(paneEl, "div", { cls: "sls-gc-management-status" });
        statusEl.hidden = true;
        statusEl.setAttribute("role", "status");
        statusEl.setAttribute("aria-live", "polite");
        let reviewButton!: ButtonComponent;
        let enrolButton!: ButtonComponent;
        let resumeButton!: ButtonComponent;
        let cancelButton!: ButtonComponent;
        let releaseButton!: ButtonComponent;
        let latestReview: CoordinatedGcReview | undefined;
        let busy = false;
        let releasedGeneration: number | undefined;

        const recoveryButtons = (): ButtonComponent[] => [enrolButton, resumeButton, cancelButton, releaseButton];
        const setBusy = (value: boolean) => {
            busy = value;
            reviewButton.setDisabled(value);
            for (const button of recoveryButtons()) button.setDisabled(value);
        };
        const setVisible = (button: ButtonComponent, visible: boolean) => {
            button.buttonEl.toggle(visible);
        };
        const hideRecoveryActions = () => {
            latestReview = undefined;
            for (const button of recoveryButtons()) setVisible(button, false);
        };
        const addStatusLine = (text: string, tag: "p" | "strong" = "p") => {
            statusEl.createEl(tag, { text });
        };
        const showRefreshFailure = () => {
            hideRecoveryActions();
            addStatusLine($msg("The result is shown above, but the remote could not be refreshed."));
        };
        const renderReview = (review: CoordinatedGcReview, actionMessage?: string) => {
            latestReview = review;
            const summary = summariseCoordinatedGcReview(review);
            statusEl.empty();
            statusEl.hidden = false;
            if (actionMessage) addStatusLine(actionMessage, "strong");

            if (review.kind === "blocked") {
                addStatusLine($msg("Collection is on hold for this review."));
            } else if (review.kind === "provisional") {
                addStatusLine($msg("This is a provisional review. Some pending changes could not be checked."));
            } else {
                addStatusLine(
                    review.candidateCount > 0
                        ? $msg("The review is ready.")
                        : $msg("No candidate Chunks were found. No remote data was changed.")
                );
            }

            if (review.diagnostics.coverage.enumerationComplete) {
                addStatusLine(
                    $msg(
                        "Chunks selected for deletion in this bounded batch: ${COUNT} of at most ${LIMIT}. Current live Chunks: ${LIVE}. Intended survivors after this batch: ${SURVIVORS}.",
                        {
                            COUNT: String(summary.candidateCount),
                            LIMIT: String(summary.candidateLimit),
                            LIVE: String(summary.liveChunkCount),
                            SURVIVORS: String(summary.intendedSurvivorCount),
                        }
                    )
                );
                if (review.deferredCandidateCount > 0) {
                    addStatusLine(
                        $msg("${COUNT} additional candidates are deferred to later bounded reviews.", {
                            COUNT: String(review.deferredCandidateCount),
                        })
                    );
                }
            } else if (review.counts.live > 0) {
                addStatusLine(
                    $msg("At least ${COUNT} live Chunks were inspected; the remote enumeration is incomplete.", {
                        COUNT: String(review.counts.live),
                    })
                );
            }

            for (const blocker of review.blockers) addStatusLine(coordinatedGcBlockerDescription(blocker));

            const control = review.control;
            if (control && control.state !== "open") {
                const started = Number.isFinite(control.started) ? new Date(control.started).toLocaleString() : $msg("Not recorded");
                addStatusLine(
                    $msg("Collection ${STATE} since ${STARTED} (owner ${OWNER}).", {
                        STATE: control.state,
                        OWNER: control.owner,
                        STARTED: started,
                    })
                );
                if (control.owner !== review.scope?.observerDeviceId) {
                    addStatusLine($msg("Open Maintenance on the owning device to continue this collection."));
                }
            } else if (summary.canRelease) {
                addStatusLine(
                    $msg(
                        "Recovery copies may remain until every enrolled device has acknowledged this collection. Synchronise the participating devices, then finish recovery when their acknowledgements are recorded."
                    )
                );
            }

            if (summary.canEnableRemoteGc) {
                addStatusLine(
                    $msg(
                        "This remote has not enabled coordinated Garbage Collection. Enabling it declares the existing verified device roster for future collection reviews. Joined devices publish generation-zero (G0) summaries the next time they sync."
                    )
                );
            }

            setVisible(enrolButton, summary.canEnableRemoteGc);
            setVisible(resumeButton, summary.canResume);
            setVisible(cancelButton, summary.canCancel);
            setVisible(
                releaseButton,
                summary.canRelease && releasedGeneration !== review.control?.completedGeneration
            );
        };
        const refreshReview = async (actionMessage?: string) => {
            const review = await management.review();
            renderReview(review, actionMessage);
            return review;
        };
        const renderFailure = (message: string) => {
            hideRecoveryActions();
            statusEl.empty();
            statusEl.hidden = false;
            addStatusLine(message, "strong");
        };

        new Setting(paneEl)
            .setName($msg("Review remote Chunks"))
            .setDesc($msg("Inspect the active CouchDB remote and review a bounded Chunk collection batch."))
            .addButton((button) => {
                reviewButton = button
                    .setButtonText($msg("Review remote Chunks"))
                    .setDisabled(false)
                    .onClick(async () => {
                        if (busy) return;
                        setBusy(true);
                        statusEl.hidden = false;
                        statusEl.empty();
                        addStatusLine($msg("Reviewing remote Chunks…"));
                        try {
                            const review = await refreshReview();
                            const result = await runConfirmedGcCollection(management, review, async () => {
                                return await this.core.confirm.askYesNoDialog(
                                    coordinatedGcConfirmationMessage(review),
                                    { title: $msg("Collect unused Chunks"), defaultOption: "No" }
                                );
                            });
                            if (result.kind === "cancelled") {
                                renderReview(review, $msg("Collection was not started. No remote Chunks were changed."));
                            } else if (result.kind === "outcome") {
                                const outcomeMessage = coordinatedGcOutcomeMessage(result.outcome);
                                renderReview(review, outcomeMessage);
                                try {
                                    await refreshReview(outcomeMessage);
                                } catch {
                                    showRefreshFailure();
                                }
                            }
                        } catch {
                            Logger($msg("The remote Chunk review or collection action failed."), LOG_LEVEL_NOTICE);
                            renderFailure($msg("The remote Chunk review or collection action failed."));
                        } finally {
                            setBusy(false);
                        }
                    });
            })
            .addButton((button) => {
                enrolButton = button
                    .setButtonText($msg("Enable Coordinated GC for this remote"))
                    .setDisabled(false)
                    .onClick(async () => {
                        const review = latestReview;
                        if (busy || !review || !summariseCoordinatedGcReview(review).canEnableRemoteGc) return;
                        setBusy(true);
                        try {
                            const confirmed = await this.core.confirm.askYesNoDialog(
                                coordinatedGcEnablementConfirmationMessage(),
                                { title: $msg("Enable Coordinated GC for this remote"), defaultOption: "No" }
                            );
                            if (confirmed !== "yes") {
                                renderReview(review, $msg("Enabling Coordinated GC was cancelled. No Chunks were changed."));
                                return;
                            }
                            await management.enrol();
                            const message = $msg("Coordinated GC was enabled for this remote. Refreshing the review.");
                            renderReview(review, message);
                            try {
                                await refreshReview(message);
                            } catch {
                                showRefreshFailure();
                            }
                        } catch {
                            Logger($msg("Could not enable Coordinated GC for this remote."), LOG_LEVEL_NOTICE);
                            renderFailure($msg("Could not enable Coordinated GC for this remote."));
                        } finally {
                            setBusy(false);
                        }
                    });
                setVisible(enrolButton, false);
            })
            .addButton((button) => {
                resumeButton = button
                    .setButtonText($msg("Resume previous collection"))
                    .setDisabled(false)
                    .onClick(async () => {
                        const review = latestReview;
                        const control = review?.control;
                        const summary = review && summariseCoordinatedGcReview(review);
                        if (busy || !review || !control || control.state === "open" || !summary?.canResume) return;
                        setBusy(true);
                        try {
                            const outcome = await management.resume(control.runId);
                            const message = coordinatedGcOutcomeMessage(outcome);
                            renderReview(review, message);
                            try {
                                await refreshReview(message);
                            } catch {
                                showRefreshFailure();
                            }
                        } catch {
                            Logger($msg("Could not resume the previous collection."), LOG_LEVEL_NOTICE);
                            renderFailure($msg("Could not resume the previous collection. Review the remote again."));
                        } finally {
                            setBusy(false);
                        }
                    });
                setVisible(resumeButton, false);
            })
            .addButton((button) => {
                cancelButton = setButtonDestructiveState(button)
                    .setButtonText($msg("Cancel previous collection"))
                    .setDisabled(false)
                    .onClick(async () => {
                        const review = latestReview;
                        const control = review?.control;
                        const summary = review && summariseCoordinatedGcReview(review);
                        if (busy || !review || !control || control.state === "open" || !summary?.canCancel) return;
                        setBusy(true);
                        try {
                            const outcome = await management.cancel(control.runId);
                            const message = coordinatedGcOutcomeMessage(outcome);
                            renderReview(review, message);
                            try {
                                await refreshReview(message);
                            } catch {
                                showRefreshFailure();
                            }
                        } catch {
                            Logger($msg("Could not cancel the previous collection."), LOG_LEVEL_NOTICE);
                            renderFailure($msg("Could not cancel the previous collection. Review the remote again."));
                        } finally {
                            setBusy(false);
                        }
                    });
                setVisible(cancelButton, false);
            })
            .addButton((button) => {
                releaseButton = button
                    .setButtonText($msg("Finish collection recovery"))
                    .setDisabled(false)
                    .onClick(async () => {
                        const review = latestReview;
                        const summary = review && summariseCoordinatedGcReview(review);
                        if (busy || !review || !summary?.canRelease) return;
                        setBusy(true);
                        try {
                            const released = await management.release();
                            const message = released
                                ? $msg("Recovery copies were released after the remote confirmed the required acknowledgements.")
                                : $msg("Recovery copies are still required. Synchronise the enrolled devices and try again.");
                            if (released) releasedGeneration = review.control?.completedGeneration;
                            renderReview(review, message);
                            try {
                                await refreshReview(message);
                            } catch {
                                showRefreshFailure();
                            }
                        } catch {
                            Logger($msg("Could not finish collection recovery."), LOG_LEVEL_NOTICE);
                            renderFailure($msg("Could not finish collection recovery. Synchronise the enrolled devices and try again."));
                        } finally {
                            setBusy(false);
                        }
                    });
                setVisible(releaseButton, false);
            });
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
