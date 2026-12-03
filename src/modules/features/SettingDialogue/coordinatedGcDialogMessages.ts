import { $msg } from "@/common/translation";
import type { CoordinatedGcBlocker, CoordinatedGcReview } from "@/serviceFeatures/coordinatedGC/managementView";
import type { GcCancellationOutcome, GcCollectionOutcome } from "@vrtmrz/livesync-commonlib/replication";
import { summariseCoordinatedGcReview } from "./coordinatedGcMaintenance";

export function coordinatedGcBlockerDescription(blocker: CoordinatedGcBlocker): string {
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
                ? $msg(
                      "Waiting for ${PARTICIPANTS} to confirm the current GC generation. Synchronise these devices, then review again.",
                      {
                          PARTICIPANTS: participants,
                      }
                  )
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

export function coordinatedGcOutcomeMessage(outcome: GcCollectionOutcome | GcCancellationOutcome): string {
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

export function coordinatedGcConfirmationMessage(review: CoordinatedGcReview): string {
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
            $msg(
                "This provisional review could not check all pending changes. Review the listed blockers before proceeding."
            )
        );
    }
    sections.push(
        $msg(
            "Review reads the remote and may transfer Chunk data. A stable connection is recommended. Use a device with the most complete readable local history. Older revisions may become unreadable after collection."
        )
    );
    return sections.join("\n\n");
}

export function coordinatedGcEnablementConfirmationMessage(): string {
    return $msg(
        "This enables coordinated Garbage Collection for this CouchDB remote and its verified existing device roster. Existing joined devices publish their generation-zero (G0) summaries the next time they sync. Older plug-in versions that do not support this capability may need updating before they can sync again. This action does not delete Chunks. Continue?"
    );
}
