import type { App } from "@/deps";
import { getPathFromTFile, isValidPath } from "@/common/utils";
import type { FileAccessObsidian } from "@/serviceModules/FileAccessObsidian";
import {
    createServiceFeature,
    type NecessaryServices,
} from "@vrtmrz/livesync-commonlib/compat/interfaces/ServiceModule";
import type { FileReflectionProvenance } from "@vrtmrz/livesync-commonlib/compat/interfaces/FileReflectionProvenance";
import type {
    DocumentID,
    FilePath,
    FilePathWithPrefix,
    LoadedEntry,
} from "@vrtmrz/livesync-commonlib/compat/common/types";
import { fireAndForget } from "octagonal-wheels/promises";
import { hasHistoryContent, restoreDocumentHistoryRevision } from "./documentHistoryRestoration";
import {
    applyHistoryLeaf,
    restoreHistoryDeletion,
    verifyHistoryReflection,
    type HistorySelection,
} from "./documentHistoryState";
import { watchDocumentHistory } from "./watchDocumentHistory";
import { DocumentHistoryModal } from "@/modules/features/DocumentHistory/DocumentHistoryModal";
import { readHistoryBranches } from "@/modules/features/DocumentHistory/documentHistoryBranches";
import { saveHistoryCopy } from "./documentHistoryCopy";
import { EVENT_REQUEST_SHOW_HISTORY } from "@/modules/features/DocumentHistory/events";

type HistoryHost = NecessaryServices<
    "database" | "path" | "setting" | "UI",
    "databaseFileAccess" | "fileHandler" | "storageAccess"
> & {
    serviceModules: { vaultAccess: Pick<FileAccessObsidian, "vaultCreate"> };
    provenance: Pick<FileReflectionProvenance, "get">;
};

function historyForFile(
    { services, serviceModules, provenance }: HistoryHost,
    file: FilePathWithPrefix,
    id: DocumentID
) {
    const { databaseFileAccess, fileHandler, storageAccess, vaultAccess } = serviceModules;
    const state = {
        services: { path: services.path, setting: services.setting },
        serviceModules: { databaseFileAccess, fileHandler, storageAccess },
        provenance,
    };
    return {
        branches: () => readHistoryBranches(services.database.localDatabase, id),
        read: async (rev: string) => {
            const entry = await services.database.localDatabase.getDBEntry(file, { rev }, false, false, true);
            return hasHistoryContent(entry) ? entry : (false as const);
        },
        readMeta: (rev: string) => services.database.localDatabase.getDBEntryMeta(file, { rev }, true),
        watch: (onChange: () => void) =>
            watchDocumentHistory(services.database.localDatabase.managers.changeManager, id, onChange),
        saveCopy: (doc: LoadedEntry) => saveHistoryCopy(doc, vaultAccess),
        confirm: (message: string) => services.UI.confirm.askYesNoDialog(message, { defaultOption: "No" }),
        applyLeaf: (selection: HistorySelection, confirm: (target: FilePath) => Promise<boolean>) =>
            applyHistoryLeaf(state, file, selection, confirm),
        restoreDeletion: (revision: string, confirm: (target: FilePath) => Promise<boolean>) =>
            restoreHistoryDeletion(state, services.database.localDatabase, file, revision, confirm),
        restoreContent: async (rev: string) => {
            const result = await restoreDocumentHistoryRevision({ databaseFileAccess, fileHandler }, file, rev, {
                isPathValid: isValidPath,
            });
            if (result.status !== "restored") return result;
            try {
                if (await verifyHistoryReflection(state, result.path, result.revision, false)) return result;
            } catch (cause) {
                return { status: "unconfirmed", revision: result.revision, cause } as const;
            }
            return { status: "unconfirmed", revision: result.revision } as const;
        },
    };
}

export type DocumentHistoryOperations = ReturnType<typeof historyForFile>;

type DocumentHistoryFeatureHost = HistoryHost &
    NecessaryServices<"API" | "appLifecycle" | "vault", never> & { app: App };

export const useDocumentHistory = createServiceFeature((host: DocumentHistoryFeatureHost) => {
    const { services } = host;
    const { database, path, setting, UI, context } = services;
    const historyHost: HistoryHost = {
        services: { database, path, setting, UI, context },
        serviceModules: host.serviceModules,
        provenance: host.provenance,
    };
    const open = async (file: FilePathWithPrefix, id?: DocumentID, revision?: string) => {
        const documentId = id ?? (await services.path.path2id(file));
        const documentPath = file || path.id2path(documentId);
        const ops = historyForFile(historyHost, documentPath, documentId);
        new DocumentHistoryModal(host.app, ops, documentPath, revision).open();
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
            callback: () => {
                fireAndForget(async () => {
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
                });
            },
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
