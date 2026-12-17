import { beforeEach, expect, it, vi } from "vitest";
import type { DocumentID, FilePathWithPrefix } from "@vrtmrz/livesync-commonlib/compat/common/types";
import { EVENT_REQUEST_SHOW_HISTORY } from "@/modules/features/DocumentHistory/events";
import { DocumentHistoryModal } from "@/modules/features/DocumentHistory/DocumentHistoryModal";
import { registerDocumentHistoryCommands, useDocumentHistory } from "./useDocumentHistory";

vi.mock("@/modules/features/DocumentHistory/DocumentHistoryModal", () => ({
    DocumentHistoryModal: vi.fn(
        class {
            open() {}
        }
    ),
}));
vi.mock("@/common/utils", () => ({ getPathFromTFile: (file: { path: string }) => file.path, isValidPath: () => true }));

beforeEach(() => vi.clearAllMocks());

function fixture() {
    type Request = LSEvents[typeof EVENT_REQUEST_SHOW_HISTORY];
    const stop = vi.fn();
    const onEvent = vi.fn((_event: string, _receive: (request: Request) => void) => stop);
    const onUnload = { addHandler: vi.fn((_unload: () => Promise<boolean>) => {}) };
    const onInitialise = { addHandler: vi.fn<(_init: () => Promise<boolean>) => void>() };
    const addCommand = vi.fn<(_command: { id: string; callback: () => void }) => void>();
    const getActiveFilePath = vi.fn<() => string | undefined>();
    const askSelectString = vi.fn<() => Promise<string | undefined>>();
    const docs = [
        { _id: "old", path: "Old.md", mtime: 1 },
        { _id: "new", path: "New.md", mtime: 2 },
    ];
    async function* findAllDocs() {
        yield* docs;
    }
    const id2path = vi.fn(() => "From ID.md");
    const path2id = vi.fn(async () => "file-id");
    const getDBEntry = vi.fn(async () => false);
    const getRaw = vi.fn(async () => ({ _rev: "2-current" }));
    const app = {};
    const host = {
        app,
        services: {
            appLifecycle: { onUnload, onInitialise },
            API: { addCommand },
            UI: { confirm: { askSelectString } },
            vault: { getActiveFilePath },
            context: { events: { onEvent } },
            database: { localDatabase: { getDBEntry, getRaw, findAllDocs } },
            path: { path2id, id2path, getPath: (doc: (typeof docs)[number]) => doc.path },
        },
        serviceModules: {},
    };
    const historyHost = host as unknown as Parameters<typeof useDocumentHistory>[0];
    useDocumentHistory(historyHost);
    return {
        host: historyHost,
        getRaw,
        onEvent,
        app,
        onInitialise,
        onUnload,
        addCommand,
        getActiveFilePath,
        askSelectString,
        id2path,
        path2id,
        getDBEntry,
        stop,
    };
}

it("opens the requested revision and detaches the show-history listener on unload", async () => {
    const { onEvent, app, path2id, getDBEntry, onUnload, stop } = fixture();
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

it("opens an active file and offers all files in modification order", async () => {
    const f = fixture();
    await f.onInitialise.addHandler.mock.calls[0][0]();
    const [active, pick] = f.addCommand.mock.calls.map(([command]) => command);
    expect([active.id, pick.id]).toEqual(["livesync-history", "livesync-filehistory"]);
    active.callback();
    expect(DocumentHistoryModal).not.toHaveBeenCalled();
    f.getActiveFilePath.mockReturnValue("Active.md");
    active.callback();
    await vi.waitFor(() => expect(DocumentHistoryModal).toHaveBeenCalledTimes(1));

    pick.callback();
    await vi.waitFor(() =>
        expect(f.askSelectString).toHaveBeenCalledWith("File to view History", ["New.md", "Old.md"])
    );
    expect(DocumentHistoryModal).toHaveBeenCalledTimes(1);
    f.askSelectString.mockResolvedValue("Old.md");
    pick.callback();
    await vi.waitFor(() => expect(DocumentHistoryModal).toHaveBeenCalledTimes(2));
    expect(vi.mocked(DocumentHistoryModal).mock.calls.map((call) => call[2])).toEqual(["Active.md", "Old.md"]);
    expect(f.path2id).toHaveBeenCalledTimes(1);
});

it("opens the supplied database identity from a Vault file or a missing path", async () => {
    const f = fixture();
    const show = f.onEvent.mock.calls[0][1];
    const fileOnDB = { _id: "existing-id" as DocumentID };
    show({ file: { path: "Vault.md" } as LSEvents[typeof EVENT_REQUEST_SHOW_HISTORY]["file"], fileOnDB });
    show({ file: "" as FilePathWithPrefix, fileOnDB });
    await vi.waitFor(() => expect(DocumentHistoryModal).toHaveBeenCalledTimes(2));
    expect(vi.mocked(DocumentHistoryModal).mock.calls.map((call) => call[2])).toEqual(["Vault.md", "From ID.md"]);
    await vi.mocked(DocumentHistoryModal).mock.calls[0][1].branches();
    expect(f.getRaw).toHaveBeenCalledWith(fileOnDB._id, { conflicts: true, revs_info: true });
    expect(f.id2path).toHaveBeenCalledWith(fileOnDB._id);
    expect(f.path2id).not.toHaveBeenCalled();
});

it("passes the picked document ID and Vault spelling to the command opener", async () => {
    const f = fixture();
    const open = vi.fn(async () => {});
    registerDocumentHistoryCommands(f.host, open);
    f.askSelectString.mockResolvedValue("New.md");
    const picker = f.addCommand.mock.calls.find(([command]) => command.id === "livesync-filehistory")!;
    picker[0].callback();
    await vi.waitFor(() => expect(open).toHaveBeenCalledWith("New.md", "new"));
    expect(DocumentHistoryModal).not.toHaveBeenCalled();
});
