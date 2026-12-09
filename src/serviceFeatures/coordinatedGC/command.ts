import { declareUICommand } from "@vrtmrz/livesync-commonlib/ui-commands";

/** Open the host's Coordinated GC dialogue, optionally with a recovery notice. */
export const OPEN_COORDINATED_GC = declareUICommand<{ initialNotice: string } | undefined, void>(
    "livesync:coordinated-gc"
);
