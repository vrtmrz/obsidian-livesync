import { beforeEach, expect, it, vi } from "vitest";
import { createLiveSyncEventHub } from "@vrtmrz/livesync-commonlib/context";
import { Logger } from "@vrtmrz/livesync-commonlib/compat/common/logger";
import type { LegacyInlineTarget } from "./legacyInlineEvents";
import { EVENT_CONVERT_LEGACY_INLINE, legacyInlineTarget } from "./legacyInlineEvents";
import { convertLegacyInlineFile, listLegacyInlineFiles } from "./legacyInlineConversion";
import { useLegacyInlineConversion } from "./useLegacyInlineConversion";
import type { DocumentID, SavingEntry } from "@vrtmrz/livesync-commonlib/compat/common/types";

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
const paths = { path2id: async () => id };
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
    const db = { getRaw, putDBEntryWithLiveBaseRevision } as unknown as Parameters<typeof convertLegacyInlineFile>[0];
    return { db, getRaw, putDBEntryWithLiveBaseRevision, winner };
}

it("converts one live conflict leaf once, retaining its bytes, timestamps and logical deletion", async () => {
    const f = fixture({ data: "U0dWc2JHOD0=", deleted: true });
    expect(await convertLegacyInlineFile(f.db, paths, target)).toBe("converted");
    const [entry] = f.putDBEntryWithLiveBaseRevision.mock.calls[0];
    expect(entry).toMatchObject({ ctime: 1, mtime: 2, deleted: true, size: 8 });
    expect(await entry.data.text()).toBe("SGVsbG8=");
    expect(await convertLegacyInlineFile(f.db, paths, target)).toBe("stale");
    expect(f.putDBEntryWithLiveBaseRevision).toHaveBeenCalledTimes(1);
});

it("preserves the distinction between a bodyless deletion and an empty file", async () => {
    const f = fixture({ deleted: true });
    expect(await convertLegacyInlineFile(f.db, paths, target)).toBe("converted");
    const [saved] = f.putDBEntryWithLiveBaseRevision.mock.calls[0];
    expect(saved).toMatchObject({ type: "newnote", size: 0, deleted: true, hasRetainedContent: false });
    const empty = fixture({ data: "" });
    expect(await convertLegacyInlineFile(empty.db, paths, target)).toBe("converted");
    const [emptyFile] = empty.putDBEntryWithLiveBaseRevision.mock.calls[0];
    expect(emptyFile.data.size).toBe(0);
    expect(emptyFile.hasRetainedContent).toBeUndefined();
});

it("keeps malformed content and mismatching identities untouched", async () => {
    const f = fixture({ data: "not!base64" });
    await expect(convertLegacyInlineFile(f.db, paths, target)).rejects.toThrow();
    expect(await convertLegacyInlineFile(f.db, { path2id: async () => "other" as DocumentID }, target)).toBe(
        "identity-mismatch"
    );
    expect(f.putDBEntryWithLiveBaseRevision).not.toHaveBeenCalled();
});

it("recognises ordinary colons in either form of an inline file path", () => {
    const file = { _id: "notes/12:30.md", _rev: "1-old", ctime: 1, mtime: 2, data: "" };
    for (const doc of [file, { ...file, _id: "f:hash", path: file._id }]) {
        expect(legacyInlineTarget(doc)).toEqual({ id: doc._id, revision: file._rev, path: file._id });
    }
});

it.each(["i:internal", "ix:internal", "ps:settings", "h:chunk", "f:hash", "FiLe:external.md", "C:/outside.md"])(
    "keeps reserved or non-Vault paths out of inline conversion: %s",
    (path) => {
        const file = { _id: path, _rev: "1-old", ctime: 1, mtime: 2, data: "" };
        expect(legacyInlineTarget(file)).toBeUndefined();
        expect(legacyInlineTarget({ ...file, path })).toBeUndefined();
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
    } as unknown as Parameters<typeof listLegacyInlineFiles>[0];
    expect(await listLegacyInlineFiles(db)).toEqual([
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
    const services = {
        database: { localDatabase: f.db },
        path: paths,
        API: { addCommand: vi.fn() },
        appLifecycle: { onInitialise: { addHandler: vi.fn() }, onUnload: { addHandler: vi.fn() } },
        UI: { confirm: { askSelectString: vi.fn() } },
        context: { events },
    };
    useLegacyInlineConversion(
        { services } as unknown as Parameters<typeof useLegacyInlineConversion>[0],
        notices as unknown as Parameters<typeof useLegacyInlineConversion>[1]
    );
    return { ...f, events, notices };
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
