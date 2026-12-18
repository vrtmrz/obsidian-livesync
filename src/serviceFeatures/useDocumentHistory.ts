import type { App } from "@/deps";
import { getPathFromTFile } from "@/common/utils";
import {
    createServiceFeature,
    type NecessaryServices,
} from "@vrtmrz/livesync-commonlib/compat/interfaces/ServiceModule";
import type { DocumentID, FilePathWithPrefix } from "@vrtmrz/livesync-commonlib/compat/common/types";
import { fireAndForget } from "octagonal-wheels/promises";
import { DocumentHistoryModal } from "@/modules/features/DocumentHistory/DocumentHistoryModal";
import { EVENT_REQUEST_SHOW_HISTORY } from "@/modules/features/DocumentHistory/events";
import { createDocumentHistoryOperations, type HistoryHost } from "./documentHistoryOperations";

type HistoryDialogHost = HistoryHost & { app: App };
type HistoryCommandHost = NecessaryServices<"API" | "vault" | "database" | "path" | "UI", never>;
type OpenHistory = (file: FilePathWithPrefix, id?: DocumentID, revision?: string) => Promise<void>;

/** Resolve the ID once. Tree reads and notifications use the ID, while file operations use the path. */
async function openDocumentHistory(
    host: HistoryDialogHost,
    file: FilePathWithPrefix,
    id?: DocumentID,
    revision?: string
) {
    const documentId = id ?? (await host.services.path.path2id(file));
    const documentPath = file || host.services.path.id2path(documentId);
    const ops = createDocumentHistoryOperations(host, documentPath, documentId);
    new DocumentHistoryModal(host.app, ops, documentPath, revision).open();
}

async function pickHistoryFile({ services }: NecessaryServices<"database" | "path" | "UI", never>) {
    const notes = [];
    for await (const doc of services.database.localDatabase.findAllDocs()) {
        notes.push({ id: doc._id, path: services.path.getPath(doc), mtime: doc.mtime });
    }
    notes.sort((a, b) => b.mtime - a.mtime);
    const target = await services.UI.confirm.askSelectString(
        "File to view History",
        notes.map((note) => note.path)
    );
    return notes.find((note) => note.path === target);
}

/** Register the active-file and picker commands against the host's History opener. */
export function registerDocumentHistoryCommands(host: HistoryCommandHost, open: OpenHistory) {
    host.services.API.addCommand({
        id: "livesync-history",
        name: "Show history",
        callback: () => {
            const file = host.services.vault.getActiveFilePath();
            if (file) fireAndForget(() => open(file));
        },
    });
    host.services.API.addCommand({
        id: "livesync-filehistory",
        name: "Pick a file to show history",
        callback: () =>
            fireAndForget(async () => {
                const note = await pickHistoryFile(host);
                if (note) await open(note.path, note.id);
            }),
    });
}

/** Own the History commands and the lifetime of the show-history event subscription. */
export const useDocumentHistory = createServiceFeature(
    (host: HistoryDialogHost & HistoryCommandHost & NecessaryServices<"appLifecycle", never>) => {
        const open: OpenHistory = (file, id, revision) => openDocumentHistory(host, file, id, revision);
        host.services.appLifecycle.onInitialise.addHandler(() => {
            registerDocumentHistoryCommands(host, open);
            return Promise.resolve(true);
        });
        const stop = host.services.context.events.onEvent(
            EVENT_REQUEST_SHOW_HISTORY,
            ({ file, fileOnDB, initialRevision }) =>
                fireAndForget(() =>
                    open(typeof file === "string" ? file : getPathFromTFile(file), fileOnDB?._id, initialRevision)
                )
        );
        host.services.appLifecycle.onUnload.addHandler(() => {
            stop();
            return Promise.resolve(true);
        });
    }
);
