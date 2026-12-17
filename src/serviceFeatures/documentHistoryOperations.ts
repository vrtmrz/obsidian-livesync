import type { FileAccessObsidian } from "@/serviceModules/FileAccessObsidian";
import type { NecessaryServices } from "@vrtmrz/livesync-commonlib/compat/interfaces/ServiceModule";
import type { LiveSyncLocalDB } from "@vrtmrz/livesync-commonlib/compat/pouchdb/LiveSyncLocalDB";
import type { FileReflectionProvenance } from "@vrtmrz/livesync-commonlib/compat/interfaces/FileReflectionProvenance";
import type {
    DocumentID,
    FilePath,
    FilePathWithPrefix,
    LoadedEntry,
} from "@vrtmrz/livesync-commonlib/compat/common/types";
import { readHistoryBranches } from "@/modules/features/DocumentHistory/documentHistoryBranches";
import { hasHistoryContent } from "./documentHistoryRestoration";
import {
    applyHistoryLeaf,
    restoreHistoryContent,
    restoreHistoryDeletion,
    type HistorySelection,
} from "./documentHistoryState";
import { saveHistoryCopy } from "./documentHistoryCopy";

type HistoryChanges = Pick<LiveSyncLocalDB["managers"]["changeManager"], "addCallback" | "removeCallback">;

/** Subscribe to database changes for this open file. The caller releases the subscription on close. */
function subscribeToDocumentChanges(changes: HistoryChanges, id: DocumentID, onChange: () => void) {
    const onDatabaseChange = (change: { id: string }) => {
        if (change.id === id) onChange();
    };
    changes.addCallback(onDatabaseChange);
    // ChangeManager holds weak references. The dialogue retains this callback until it closes.
    return () => changes.removeCallback(onDatabaseChange);
}

export type HistoryHost = NecessaryServices<
    "database" | "path" | "setting" | "UI",
    "databaseFileAccess" | "fileHandler" | "storageAccess"
> & {
    serviceModules: { vaultAccess: Pick<FileAccessObsidian, "vaultCreate"> };
    provenance: Pick<FileReflectionProvenance, "get">;
};

/** Bind the dialogue actions to the original file identity and its local database services. */
export function createDocumentHistoryOperations(host: HistoryHost, file: FilePathWithPrefix, id: DocumentID) {
    const { services, serviceModules } = host;
    const { vaultAccess } = serviceModules;
    return {
        branches: () => readHistoryBranches(services.database.localDatabase, id),
        read: async (rev: string) => {
            const entry = await services.database.localDatabase.getDBEntry(file, { rev }, false, false, true);
            return hasHistoryContent(entry) ? entry : (false as const);
        },
        readMeta: (rev: string) => services.database.localDatabase.getDBEntryMeta(file, { rev }, true),
        onFileChanged: (onChange: () => void) =>
            subscribeToDocumentChanges(services.database.localDatabase.managers.changeManager, id, onChange),
        saveCopy: (doc: LoadedEntry) => saveHistoryCopy(doc, vaultAccess),
        confirm: (message: string) => services.UI.confirm.askYesNoDialog(message, { defaultOption: "No" }),
        applyLeaf: (selection: HistorySelection, confirm: (target: FilePath) => Promise<boolean>) =>
            applyHistoryLeaf(host, file, selection, confirm),
        restoreDeletion: (revision: string, confirm: (target: FilePath) => Promise<boolean>) =>
            restoreHistoryDeletion(host, services.database.localDatabase, file, revision, confirm),
        restoreContent: (rev: string) => restoreHistoryContent(host, file, rev),
    };
}

export type DocumentHistoryOperations = ReturnType<typeof createDocumentHistoryOperations>;
