import { beforeEach, expect, it, vi } from "vitest";
import { createLiveSyncEventHub } from "@vrtmrz/livesync-commonlib/context";
import { Logger } from "@vrtmrz/livesync-commonlib/compat/common/logger";
import type { LegacyInlineTarget } from "./legacyInlineEvents";
import { EVENT_CONVERT_LEGACY_INLINE, EVENT_LEGACY_INLINE_SKIPPED, legacyInlineTarget } from "./legacyInlineEvents";
import { convertLegacyInlineFile, listLegacyInlineFiles } from "./legacyInlineConversion";
import { useLegacyInlineConversion } from "./useLegacyInlineConversion";
import type { DocumentID, FilePathWithPrefix, SavingEntry } from "@vrtmrz/livesync-commonlib/compat/common/types";

vi.mock("@/common/utils", () => ({ isValidPath: () => true }));
vi.mock("@vrtmrz/livesync-commonlib/compat/common/logger", () => ({
    Logger: vi.fn(),
    LOG_LEVEL_NOTICE: "notice",
    LOG_LEVEL_VERBOSE: "verbose",
}));
vi.mock("@/common/translation", () => ({
    $msg: (key: string, params?: Record<string, string>) =>
        params?.FILE !== undefined ? `${key}:${params.FILE}` : key,
}));

beforeEach(() => {
    vi.clearAllMocks();
});

const id = "letter.md" as DocumentID;
const target = { id, path: "letter.md", revision: "2-old" } as LegacyInlineTarget;
function conversionHost(db: object, path = { path2id: async () => id }) {
    return { services: { database: { localDatabase: db }, path }, serviceModules: {} } as unknown as Parameters<
        typeof convertLegacyInlineFile
    >[0];
}
function fixture(extra: Record<string, unknown> = {}) {
    const inline = { _id: id, _rev: target.revision, ctime: 1, mtime: 2, ...extra };
    const winner = { _id: id, _rev: "3-main", type: "plain", _conflicts: [inline._rev] };
    const getRaw = vi.fn(async (_id: string, opt: { rev?: string }) => (opt.rev === inline._rev ? inline : winner));
    const putDBEntryWithLiveBaseRevision = vi.fn(async (entry: SavingEntry, parent: string) => {
        expect(parent).toBe(inline._rev);
        expect(entry._id).toBe(id);
        winner._conflicts.length = 0;
        return { ok: true, id, rev: "3-converted" };
    });
    const db = { getRaw, putDBEntryWithLiveBaseRevision };
    return { db, getRaw, putDBEntryWithLiveBaseRevision, winner };
}

it("converts one live conflict leaf once, retaining its bytes, timestamps and logical deletion", async () => {
    const f = fixture({ data: "U0dWc2JHOD0=", deleted: true });
    expect(await convertLegacyInlineFile(conversionHost(f.db), target)).toBe("converted");
    const [entry] = f.putDBEntryWithLiveBaseRevision.mock.calls[0];
    expect(entry).toMatchObject({ ctime: 1, mtime: 2, deleted: true, size: 8 });
    expect(await entry.data.text()).toBe("SGVsbG8=");
    expect(await convertLegacyInlineFile(conversionHost(f.db), target)).toBe("stale");
    expect(f.putDBEntryWithLiveBaseRevision).toHaveBeenCalledTimes(1);
});

it("preserves the distinction between a bodyless deletion and an empty file", async () => {
    const f = fixture({ deleted: true });
    expect(await convertLegacyInlineFile(conversionHost(f.db), target)).toBe("converted");
    const [saved] = f.putDBEntryWithLiveBaseRevision.mock.calls[0];
    expect(saved).toMatchObject({ type: "newnote", size: 0, deleted: true, hasRetainedContent: false });
    const empty = fixture({ data: "" });
    expect(await convertLegacyInlineFile(conversionHost(empty.db), target)).toBe("converted");
    const [emptyFile] = empty.putDBEntryWithLiveBaseRevision.mock.calls[0];
    expect(emptyFile.data.size).toBe(0);
    expect(emptyFile.hasRetainedContent).toBeUndefined();
});

it("keeps malformed content and mismatching identities untouched", async () => {
    const f = fixture({ data: "not!base64" });
    await expect(convertLegacyInlineFile(conversionHost(f.db), target)).rejects.toThrow();
    expect(
        await convertLegacyInlineFile(conversionHost(f.db, { path2id: async () => "other" as DocumentID }), target)
    ).toBe("identity-mismatch");
    expect(f.putDBEntryWithLiveBaseRevision).not.toHaveBeenCalled();
});

it("recognises ordinary colons in either form of an inline file path", () => {
    const file = { _id: "notes/12:30.md" as DocumentID, _rev: "1-old", ctime: 1, mtime: 2, data: "" };
    for (const doc of [file, { ...file, _id: "f:hash" as DocumentID, path: "notes/12:30.md" as FilePathWithPrefix }]) {
        expect(legacyInlineTarget(doc)).toEqual({ id: doc._id, revision: file._rev, path: file._id });
    }
});

it.each(["i:internal", "ix:internal", "ps:settings", "h:chunk", "f:hash", "FiLe:external.md", "C:/outside.md"])(
    "keeps reserved or non-Vault paths out of inline conversion: %s",
    (path) => {
        const file = { _id: path as DocumentID, _rev: "1-old", ctime: 1, mtime: 2, data: "" };
        expect(legacyInlineTarget(file)).toBeUndefined();
        expect(legacyInlineTarget({ ...file, path: path as FilePathWithPrefix })).toBeUndefined();
    }
);

it("discovers inline winners and losing leaves without listing current-format files", async () => {
    const f = fixture({ data: "SGVsbG8=" });
    const another = { _id: "other.md", _rev: "1-legacy", type: "notes", data: "", ctime: 1, mtime: 2 };
    const db = {
        getRaw: f.getRaw,
        async *findAllDocNames() {
            yield id;
            yield another._id;
        },
        allDocsRaw: async () => ({ rows: [{ doc: f.winner }, { doc: another }] }),
    };
    expect(await listLegacyInlineFiles(conversionHost(db))).toEqual([
        target,
        { id: another._id, path: another._id, revision: another._rev },
    ]);
});

function setupConversionEvent(extra: Record<string, unknown> = {}) {
    const f = fixture(extra);
    const events = createLiveSyncEventHub();
    const notices = {
        setItem: vi.fn(),
        finish: vi.fn(),
        removeItem: vi.fn(),
        hide: vi.fn(),
        dispose: vi.fn(),
    };
    const findAllDocNames = vi.fn(async function* () {
        yield id;
    });
    const allDocsRaw = vi.fn(async () => ({ rows: [{ doc: f.winner }] }));
    const services = {
        database: { localDatabase: { ...f.db, findAllDocNames, allDocsRaw } },
        path: { path2id: async () => id },
        API: { addCommand: vi.fn<(_command: { id: string; callback: () => Promise<void> }) => void>() },
        appLifecycle: {
            onInitialise: { addHandler: vi.fn<(_handler: () => Promise<boolean>) => void>() },
            onUnload: { addHandler: vi.fn<(_handler: () => Promise<boolean>) => void>() },
        },
        UI: { confirm: { askSelectString: vi.fn() } },
        context: { events },
    };
    useLegacyInlineConversion(
        { services } as unknown as Parameters<typeof useLegacyInlineConversion>[0],
        notices as unknown as Parameters<typeof useLegacyInlineConversion>[1]
    );
    return { ...f, events, notices, services, allDocsRaw };
}

it("converts through the conversion event with the exact base revision and clears the notice", async () => {
    const f = setupConversionEvent({ data: "SGVsbG8=" });
    f.events.emitEvent(EVENT_CONVERT_LEGACY_INLINE, target);
    await vi.waitFor(() =>
        expect(vi.mocked(Logger)).toHaveBeenCalledWith(
            expect.stringContaining("LegacyInline.Converted"),
            expect.anything()
        )
    );
    expect(f.putDBEntryWithLiveBaseRevision).toHaveBeenCalledWith(
        expect.objectContaining({ _id: id }),
        target.revision
    );
    expect(f.notices.removeItem).toHaveBeenCalledWith("legacy-inline-files", `${id}@${target.revision}`);
});

it("writes nothing and keeps the notice when the event target holds malformed content", async () => {
    const f = setupConversionEvent({ data: "not!base64" });
    f.events.emitEvent(EVENT_CONVERT_LEGACY_INLINE, target);
    await vi.waitFor(() =>
        expect(vi.mocked(Logger)).toHaveBeenCalledWith(
            expect.stringContaining("LegacyInline.Failed"),
            expect.anything()
        )
    );
    expect(f.putDBEntryWithLiveBaseRevision).not.toHaveBeenCalled();
    expect(f.notices.removeItem).not.toHaveBeenCalled();
});

it("requests the exact skipped leaf from its Notice and detaches both listeners on unload", async () => {
    const f = setupConversionEvent({ data: "" });
    f.events.emitEvent(EVENT_LEGACY_INLINE_SKIPPED, target);
    const [group, key, item] = f.notices.setItem.mock.calls[0];
    expect([group, key]).toEqual(["legacy-inline-files", id + "@" + target.revision]);
    expect(f.notices.finish).toHaveBeenCalledWith(group, { durationMs: 15000 });
    expect(f.putDBEntryWithLiveBaseRevision).not.toHaveBeenCalled();
    item.action.onSelect();
    await vi.waitFor(() => expect(f.notices.removeItem).toHaveBeenCalledWith(group, key));
    await f.services.appLifecycle.onUnload.addHandler.mock.calls[0][0]();
    expect(f.notices.hide).toHaveBeenCalledWith(group);
    f.getRaw.mockClear();
    f.events.emitEvent(EVENT_LEGACY_INLINE_SKIPPED, target);
    f.events.emitEvent(EVENT_CONVERT_LEGACY_INLINE, target);
    expect(f.notices.setItem).toHaveBeenCalledOnce();
    expect(f.getRaw).not.toHaveBeenCalled();
});

it("lists live revisions for the command and converts only after a selection", async () => {
    const f = setupConversionEvent({ data: "" });
    await f.services.appLifecycle.onInitialise.addHandler.mock.calls[0][0]();
    const command = f.services.API.addCommand.mock.calls[0][0];
    expect(command.id).toBe("convert-legacy-inline-file");
    const label = target.path + " (" + target.revision + ")";
    await command.callback();
    expect(f.services.UI.confirm.askSelectString).toHaveBeenCalledWith("LegacyInline.Pick", [label]);
    expect(f.putDBEntryWithLiveBaseRevision).not.toHaveBeenCalled();
    f.services.UI.confirm.askSelectString.mockResolvedValue(label);
    await command.callback();
    await vi.waitFor(() => expect(f.notices.removeItem).toHaveBeenCalledOnce());
    await command.callback();
    expect(Logger).toHaveBeenCalledWith("LegacyInline.None", expect.anything());
    f.allDocsRaw.mockRejectedValueOnce(new Error("database closed"));
    await command.callback();
    expect(Logger).toHaveBeenCalledWith("LegacyInline.ListFailed", expect.anything());
    expect(f.putDBEntryWithLiveBaseRevision).toHaveBeenCalledTimes(1);
});

it("clears a stale conversion request and keeps the Notice when the database refuses a write", async () => {
    const f = setupConversionEvent({ data: "" });
    f.putDBEntryWithLiveBaseRevision.mockResolvedValueOnce({ ok: false, id, rev: "" });
    f.events.emitEvent(EVENT_CONVERT_LEGACY_INLINE, target);
    await vi.waitFor(() =>
        expect(Logger).toHaveBeenCalledWith("LegacyInline.Failed:" + target.path, expect.anything())
    );
    expect(f.notices.removeItem).not.toHaveBeenCalled();
    f.winner._conflicts.length = 0;
    f.events.emitEvent(EVENT_CONVERT_LEGACY_INLINE, target);
    await vi.waitFor(() =>
        expect(f.notices.removeItem).toHaveBeenCalledWith("legacy-inline-files", id + "@" + target.revision)
    );
    expect(f.putDBEntryWithLiveBaseRevision).toHaveBeenCalledTimes(1);
});
