import type { DocumentID } from "@vrtmrz/livesync-commonlib/compat/common/types";
import type { LiveSyncLocalDB } from "@vrtmrz/livesync-commonlib/compat/pouchdb/LiveSyncLocalDB";

type HistoryChanges = Pick<LiveSyncLocalDB["managers"]["changeManager"], "addCallback" | "removeCallback">;

export function watchDocumentHistory(changes: HistoryChanges, id: DocumentID, onChange: () => void) {
    const onDatabaseChange = (change: { id: string }) => {
        if (change.id === id) onChange();
    };
    changes.addCallback(onDatabaseChange);
    // ChangeManager holds weak references. The dialogue retains this callback until it closes.
    return () => changes.removeCallback(onDatabaseChange);
}
