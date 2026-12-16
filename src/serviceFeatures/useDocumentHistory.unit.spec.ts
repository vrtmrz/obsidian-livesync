import { expect, it, vi } from "vitest";
import type { FilePathWithPrefix } from "@vrtmrz/livesync-commonlib/compat/common/types";
import { EVENT_REQUEST_SHOW_HISTORY } from "@/modules/features/DocumentHistory/events";
import { DocumentHistoryModal } from "@/modules/features/DocumentHistory/DocumentHistoryModal";
import { useDocumentHistory } from "./useDocumentHistory";

vi.mock("@/modules/features/DocumentHistory/DocumentHistoryModal", () => ({
    DocumentHistoryModal: vi.fn(
        class {
            open() {}
        }
    ),
}));
vi.mock("@/common/utils", () => ({ getPathFromTFile: (file: { path: string }) => file.path, isValidPath: () => true }));

it("opens the requested revision and detaches the show-history listener on unload", async () => {
    type Request = LSEvents[typeof EVENT_REQUEST_SHOW_HISTORY];
    const stop = vi.fn();
    const onEvent = vi.fn((_event: string, _receive: (request: Request) => void) => stop);
    const onUnload = { addHandler: vi.fn((_unload: () => Promise<boolean>) => {}) };
    const path2id = vi.fn(async () => "file-id");
    const getDBEntry = vi.fn(async () => false);
    const app = {};
    const host = {
        app,
        services: {
            appLifecycle: { onUnload, onInitialise: { addHandler: vi.fn() } },
            context: { events: { onEvent } },
            database: { localDatabase: { getDBEntry } },
            path: { path2id },
        },
        serviceModules: {},
    };
    useDocumentHistory(host as unknown as Parameters<typeof useDocumentHistory>[0]);
    const [event, show] = onEvent.mock.calls[0];
    expect(event).toBe(EVENT_REQUEST_SHOW_HISTORY);
    const file = "Notes/note.md" as FilePathWithPrefix;
    show({ file, initialRevision: "2-past" });
    await vi.waitFor(() => expect(DocumentHistoryModal).toHaveBeenCalledOnce());
    const [modalApp, history, path, initialRevision] = vi.mocked(DocumentHistoryModal).mock.calls[0];
    expect([modalApp, path, initialRevision]).toEqual([app, file, "2-past"]);
    expect(path2id).toHaveBeenCalledWith(file);
    await history.read("4-other");
    expect(getDBEntry).toHaveBeenCalledWith(file, { rev: "4-other" }, false, false, true);
    await onUnload.addHandler.mock.calls[0][0]();
    expect(stop).toHaveBeenCalledOnce();
});
