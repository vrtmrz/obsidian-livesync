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

type DocumentHistoryFeatureHost = HistoryHost &
    NecessaryServices<"API" | "appLifecycle" | "vault", never> & { app: App };

/** Register the History commands and route file-specific requests to a dialogue. */
export const useDocumentHistory = createServiceFeature((host: DocumentHistoryFeatureHost) => {
    const { services } = host;
    const open = async (file: FilePathWithPrefix, id?: DocumentID, revision?: string) => {
        const documentId = id ?? (await services.path.path2id(file));
        const documentPath = file || services.path.id2path(documentId);
        const ops = createDocumentHistoryOperations(host, documentPath, documentId);
        new DocumentHistoryModal(host.app, ops, documentPath, revision).open();
    };
    const pickFile = async () => {
        const notes = [];
        for await (const doc of services.database.localDatabase.findAllDocs()) {
            notes.push({ id: doc._id, path: services.path.getPath(doc), mtime: doc.mtime });
        }
        notes.sort((a, b) => b.mtime - a.mtime);
        const target = await services.UI.confirm.askSelectString(
            "File to view History",
            notes.map((note) => note.path)
        );
        const note = notes.find((note) => note.path === target);
        if (note) await open(note.path, note.id);
    };
    services.appLifecycle.onInitialise.addHandler(() => {
        services.API.addCommand({
            id: "livesync-history",
            name: "Show history",
            callback: () => {
                const file = services.vault.getActiveFilePath();
                if (file) fireAndForget(() => open(file));
            },
        });
        services.API.addCommand({
            id: "livesync-filehistory",
            name: "Pick a file to show history",
            callback: () => fireAndForget(pickFile),
        });
        return Promise.resolve(true);
    });
    const stop = services.context.events.onEvent(EVENT_REQUEST_SHOW_HISTORY, ({ file, fileOnDB, initialRevision }) =>
        fireAndForget(() =>
            open(typeof file === "string" ? file : getPathFromTFile(file), fileOnDB?._id, initialRevision)
        )
    );
    services.appLifecycle.onUnload.addHandler(() => {
        stop();
        return Promise.resolve(true);
    });
});
