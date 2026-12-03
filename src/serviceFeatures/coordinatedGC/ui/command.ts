import { declareUICommand } from "@vrtmrz/livesync-commonlib/ui-commands";

export const OPEN_COORDINATED_GC = declareUICommand<void, "closed" | "already-open">("livesync:coordinated-gc");
