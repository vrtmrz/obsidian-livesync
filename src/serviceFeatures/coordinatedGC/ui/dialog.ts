import { $msg } from "@/common/translation";
import type { CoordinatedGcManagementView, CoordinatedGcReview } from "@/serviceFeatures/coordinatedGC/managementView";
import { LOG_LEVEL_NOTICE, Logger } from "@vrtmrz/livesync-commonlib/compat/common/logger";
import { CouchDBGCTransferBlockedError, type GcGenerationControl } from "@vrtmrz/livesync-commonlib/replication";
import {
    coordinatedGcConfirmationMessage,
    coordinatedGcEnablementConfirmationMessage,
    coordinatedGcOutcomeMessage,
} from "./messages";
import {
    coordinatedGcRecoveryActions,
    runConfirmedGcCollection,
    summariseCoordinatedGcReview,
    type CoordinatedGcMaintenanceSummary,
} from "./review";

export interface CoordinatedGcDialogOptions {
    management: CoordinatedGcManagementView;
    clearHistoryPins: () => Promise<void>;
    confirm: (message: string, title: string) => Promise<"yes" | "no">;
}

type LockedControl = Exclude<GcGenerationControl, { state: "open" }>;

type DialogView =
    | { kind: "unavailable" }
    | {
          kind: "locked";
          control: LockedControl;
          canResume: boolean;
          canCancel: boolean;
      }
    | {
          kind: "review";
          review: CoordinatedGcReview;
          summary: CoordinatedGcMaintenanceSummary;
          canRelease: boolean;
      };

export interface CoordinatedGcDialogState {
    readonly view?: DialogView;
    readonly busy: boolean;
    readonly message?: string;
    readonly error?: string;
}

export function createCoordinatedGcDialog(
    { management, confirm, clearHistoryPins }: CoordinatedGcDialogOptions,
    render: (state: CoordinatedGcDialogState) => void
) {
    let state: CoordinatedGcDialogState = { busy: false };
    let closed = false;
    let releasedGeneration: { remoteId?: string; localDatabaseId?: string; generation?: number } | undefined;

    function renderState(update: Partial<CoordinatedGcDialogState>) {
        if (closed) return;
        state = { ...state, ...update };
        render(state);
    }

    async function perform(failureMessage: string, action: () => Promise<void>) {
        if (closed || state.busy) return;
        renderState({ busy: true, message: undefined });
        try {
            await action();
        } catch (error) {
            const message = error instanceof CouchDBGCTransferBlockedError ? error.message : failureMessage;
            Logger(message, LOG_LEVEL_NOTICE);
            renderState({ view: undefined, error: message });
        } finally {
            renderState({ busy: false });
        }
    }

    function showLock(control: LockedControl, observerDeviceId: string | undefined) {
        renderState({ view: { kind: "locked", control, ...coordinatedGcRecoveryActions(control, observerDeviceId) } });
    }

    async function refreshView() {
        if (closed) return;
        renderState({ view: undefined, error: undefined });
        let reviewing = false;
        try {
            const status = await management.readStatus();
            if (closed) return;
            if (status.kind === "unavailable") {
                showRefreshFailure();
                return;
            }
            if (status.control && status.control.state !== "open") {
                showLock(status.control, status.observerDeviceId);
                return;
            }

            reviewing = true;
            const review = await management.review();
            if (closed) return;
            if (review.control && review.control.state !== "open") {
                showLock(review.control, review.scope?.observerDeviceId);
                return;
            }
            const summary = summariseCoordinatedGcReview(review);
            const alreadyReleased =
                releasedGeneration !== undefined &&
                review.remoteId === releasedGeneration.remoteId &&
                review.localDatabaseId === releasedGeneration.localDatabaseId &&
                review.control?.completedGeneration === releasedGeneration.generation;
            renderState({
                view: {
                    kind: "review",
                    review,
                    summary,
                    canRelease: summary.canRelease && !alreadyReleased,
                },
            });
        } catch {
            showRefreshFailure(reviewing);
        }
    }

    function showRefreshFailure(reviewing = false) {
        renderState({
            view: { kind: "unavailable" },
            error: state.message
                ? $msg("The result is shown above, but the remote could not be refreshed.")
                : reviewing
                  ? $msg("The remote Chunk review or collection action failed.")
                  : $msg("The current collection status could not be read. Check the connection, then refresh."),
        });
    }

    async function refreshAfterAction(message: string) {
        renderState({ message });
        await refreshView();
    }

    return {
        close() {
            closed = true;
        },
        async refresh() {
            await perform(
                $msg("The current collection status could not be read. Check the connection, then refresh."),
                refreshView
            );
        },
        async collect() {
            const view = state.view;
            if (view?.kind !== "review" || !view.summary.runnable) return;
            const review = view.review;
            await perform($msg("The remote Chunk review or collection action failed."), async () => {
                const result = await runConfirmedGcCollection(
                    management,
                    review,
                    () => confirm(coordinatedGcConfirmationMessage(review), $msg("Collect unused Chunks")),
                    () => !closed
                );
                if (result.kind === "cancelled") {
                    renderState({ message: $msg("Collection was not started. No remote Chunks were changed.") });
                } else if (result.kind === "outcome") {
                    await refreshAfterAction(coordinatedGcOutcomeMessage(result.outcome));
                }
            });
        },
        async enrol() {
            const view = state.view;
            if (view?.kind !== "review" || !view.summary.canEnableRemoteGc) return;
            const title = $msg("Enable Coordinated GC for this remote");
            await perform($msg("Could not enable Coordinated GC for this remote."), async () => {
                const confirmed = await confirm(coordinatedGcEnablementConfirmationMessage(), title);
                if (closed) return;
                if (confirmed !== "yes") {
                    renderState({ message: $msg("Enabling Coordinated GC was cancelled. No Chunks were changed.") });
                    return;
                }
                await management.enrol();
                await refreshAfterAction($msg("Coordinated GC was enabled for this remote. Refreshing the review."));
            });
        },
        async resume() {
            const view = state.view;
            if (view?.kind !== "locked" || !view.canResume) return;
            await perform($msg("Could not resume the previous collection. Review the remote again."), async () => {
                const outcome = await management.resume(view.control.runId);
                await refreshAfterAction(coordinatedGcOutcomeMessage(outcome));
            });
        },
        async cancel() {
            const view = state.view;
            if (view?.kind !== "locked" || !view.canCancel) return;
            await perform($msg("Could not cancel the previous collection. Review the remote again."), async () => {
                const outcome = await management.cancel(view.control.runId);
                await refreshAfterAction(coordinatedGcOutcomeMessage(outcome));
            });
        },
        async release() {
            const view = state.view;
            if (view?.kind !== "review" || !view.canRelease) return;
            await perform(
                $msg("Could not finish collection recovery. Synchronise the enrolled devices and try again."),
                async () => {
                    const released = await management.release();
                    if (released) {
                        releasedGeneration = {
                            remoteId: view.review.remoteId,
                            localDatabaseId: view.review.localDatabaseId,
                            generation: view.review.control?.completedGeneration,
                        };
                    }
                    await refreshAfterAction(
                        released
                            ? $msg(
                                  "Recovery copies were released after the remote confirmed the required acknowledgements."
                              )
                            : $msg(
                                  "Recovery copies are still required. Synchronise the enrolled devices and try again."
                              )
                    );
                }
            );
        },
        async clearPins() {
            const view = state.view;
            if (view?.kind !== "review" && view?.kind !== "unavailable") return;
            await perform($msg("Could not update this device's history Pins."), async () => {
                const confirmed = await confirm(
                    $msg("Clear the history Pins captured by this device?"),
                    $msg("Clear history Pins")
                );
                if (closed || confirmed !== "yes") return;
                await clearHistoryPins();
                renderState({ view: undefined, message: $msg("This device's history Pins have been cleared.") });
            });
        },
    };
}
