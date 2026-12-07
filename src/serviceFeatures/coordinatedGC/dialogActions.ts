import type { ObservedGCTarget } from "@/serviceFeatures/coordinatedGCMaintenance.ts";
import type { CoordinatedGCDialogOptions, PrimaryAction } from "./dialogView.ts";

/** An operation on the dialogue's maintenance port that returns a success message. */
export type DialogueAction = (operations: CoordinatedGCDialogOptions) => Promise<string>;

/**
 * Capture the action and the state displayed when the user chose it.
 * @param action - The operation offered by the dialogue.
 * @param target - The exact target displayed with that operation.
 * @returns A callback that runs the operation and produces its success message.
 */
export function primaryOperation(action: PrimaryAction, target: ObservedGCTarget): DialogueAction {
    return async (operations) => {
        if (action.kind === "enrol" || action.kind === "rejoin") {
            await operations[action.kind](target);
            return "This device is enrolled. Please synchronise to publish its retained references.";
        }
        if (action.kind === "catchUp") {
            const generation = await operations.catchUp(target);
            return `Generation ${generation} applied. You can now resume synchronisation.`;
        }
        const result = await operations[action.kind](target);
        if (result.status === "skipped") {
            return "Collection was skipped before deletion started. Refresh the status and retry when synchronisation is quiet.";
        }
        const completed = `Collection completed at generation ${result.generation}.`;
        if (result.appliedLocally) {
            return `${completed} This device has applied it.`;
        }
        return `${completed} Please apply generation ${result.generation} on this device before resuming synchronisation.`;
    };
}

type DialogueOperationView = {
    reportSuccess(message: string): void;
    reportFailure(cause: unknown): void;
    isDisposed(): boolean;
    refresh(): Promise<void>;
};

/**
 * Report and refresh while the dialogue is still open.
 * @param operation - The selected operation.
 * @param options - The maintenance callbacks for this dialogue.
 * @param view - The view callbacks and disposal check.
 * @returns A promise that settles after the operation and any refresh.
 */
export async function runDialogueOperation(
    operation: DialogueAction,
    options: CoordinatedGCDialogOptions,
    view: DialogueOperationView
): Promise<void> {
    try {
        const result = await operation(options);
        if (!view.isDisposed()) {
            view.reportSuccess(result);
            await view.refresh();
        }
    } catch (error) {
        if (!view.isDisposed()) {
            view.reportFailure(error);
        }
    }
}
