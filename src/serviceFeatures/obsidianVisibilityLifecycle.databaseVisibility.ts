import type { DatabaseReadinessGate, DatabaseUse } from "@vrtmrz/livesync-commonlib/compat/services/base/IService";

/** The check and database selection associated with one foreground transition. */
export type ForegroundResume = {
    readonly check: Promise<boolean>;
    readonly selection: DatabaseUse;
    lifecycleClaimed: boolean;
};

type ResumeCheck = { onBeforeDatabaseResume(): Promise<boolean> };

/**
 * Track database readiness for document visibility changes.
 * @remarks The caller owns DOM events, file-event commits, and replication lifecycle hooks.
 */
export class DatabaseVisibilityController {
    private state?: "hidden" | ForegroundResume;
    private recoverySuspension?: DatabaseUse;

    constructor(private readonly isHostActive: () => boolean) {}

    /**
     * Hold database work on hide and share one check for the next foreground.
     * @remarks The caller invokes this immediately when visibility changes.
     */
    update(readiness: Pick<DatabaseReadinessGate, "hold" | "capture">, databaseEvents: ResumeCheck): void {
        if (!this.isHostActive()) {
            if (this.state !== "hidden") {
                this.state = "hidden";
                readiness.hold();
            }
        } else if (this.state === "hidden") {
            this.state = {
                selection: readiness.capture(),
                check: databaseEvents.onBeforeDatabaseResume(),
                lifecycleClaimed: false,
            };
        }
    }

    /** Return the shared check for the current foreground transition, when one exists. */
    get resume(): Readonly<ForegroundResume> | undefined {
        return this.state === "hidden" ? undefined : this.state;
    }

    /** Recheck the transition, current visibility, and database selection after a wait. */
    isCurrent(resume: Readonly<ForegroundResume>): boolean {
        return this.state === resume && this.isHostActive() && resume.selection.isCurrent();
    }

    /** Check whether this transition is still eligible to start the application lifecycle. */
    canClaim(resume: Readonly<ForegroundResume>): boolean {
        return this.isCurrent(resume) && !resume.lifecycleClaimed;
    }

    /** Give the current handler ownership before it waits for pending file events. */
    claim(resume: Readonly<ForegroundResume>): void {
        if (this.state === resume) {
            this.state.lifecycleClaimed = true;
        }
    }

    /** Record a recovery suspension request for a current database selection. */
    recordRecoverySuspension(selection: DatabaseUse): void {
        if (selection.isCurrent()) {
            this.recoverySuspension = selection;
        }
    }

    /** Check whether recovery requested suspension for this foreground transition's selection. */
    hasRecoverySuspension(resume: Readonly<ForegroundResume> | undefined): boolean {
        return resume !== undefined && this.recoverySuspension === resume.selection;
    }

    /** Clear the suspension request when the application starts resuming or unloads. */
    clearRecoverySuspension(): void {
        this.recoverySuspension = undefined;
    }
}
