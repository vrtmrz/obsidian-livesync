import { ContentReadError } from "@vrtmrz/livesync-commonlib/replication";
import { describe, expect, it, vi } from "vitest";
import { createServiceContext } from "@vrtmrz/livesync-commonlib/context";
import { bindableFunction } from "@vrtmrz/livesync-commonlib/compat/services/lib/HandlerUtils";
import { createInstanceLogFunction } from "@vrtmrz/livesync-commonlib/compat/services/lib/logUtils";
import type { DatabaseFileAccess } from "@vrtmrz/livesync-commonlib/compat/interfaces/DatabaseFileAccess";
import {
    AUTO_MERGED,
    CANCELLED,
    DEFAULT_SETTINGS,
    LEAVE_TO_SUBSEQUENT,
    LOG_LEVEL_NOTICE,
    LOG_LEVEL_VERBOSE,
    MISSING_OR_ERROR,
    type DocumentID,
    type FilePathWithPrefix,
    type diff_result,
} from "@vrtmrz/livesync-commonlib/compat/common/types";
import { EVENT_CONFLICT_CANCELLED, EVENT_ON_UNRESOLVED_ERROR, EVENT_PLUGIN_UNLOADED } from "@/common/events";
import {
    createInteractiveConflictResolutionOperations,
    type InteractiveConflictResolutionOperationsDependencies,
} from "./operations";
import {
    canConcatFilenameConflict,
    POSTPONED,
    type ConflictResolveDialogueFactory,
    type MergeDialogResult,
} from "./types";
import { useInteractiveConflictResolutionFeature } from "./index";
import { InjectableConflictService } from "@vrtmrz/livesync-commonlib/compat/services/implements/injectable/InjectableConflictService";
import { storeConcatenatedText } from "./storeConcatenatedText";

const path = "note.md" as FilePathWithPrefix;
const documentIdFor = (value: string): DocumentID => value.normalize("NFC").toLowerCase() as DocumentID;
type TestDocument = { _id?: DocumentID; _rev: string; _conflicts?: string[] };
const conflict: diff_result = {
    left: { rev: "2-left", path, data: "left", ctime: 1, mtime: 2 },
    right: { rev: "2-right", path, data: "right", ctime: 1, mtime: 2 },
    diff: [],
};

function createFilenameConflict(
    options: {
        leftPath?: string;
        rightPath?: string;
        leftData?: string;
        rightData?: string;
        leftDatatype?: diff_result["left"]["datatype"] | null;
        rightDatatype?: diff_result["right"]["datatype"] | null;
        leftDeleted?: boolean;
        rightDeleted?: boolean;
    } = {}
): diff_result {
    const leftData = options.leftData ?? "shared\nleft\n";
    const rightData = options.rightData ?? "shared\nright\n";
    const left = {
        ...conflict.left,
        path: (options.leftPath ?? "Name.md") as FilePathWithPrefix,
        data: leftData,
        ...(options.leftDatatype === null ? {} : { datatype: options.leftDatatype ?? "plain" }),
        deleted: options.leftDeleted,
    };
    const right = {
        ...conflict.right,
        path: (options.rightPath ?? "name.md") as FilePathWithPrefix,
        data: rightData,
        ...(options.rightDatatype === null ? {} : { datatype: options.rightDatatype ?? "plain" }),
        deleted: options.rightDeleted,
    };
    return {
        left,
        right,
        diff: [
            [0, "shared\n"],
            [-1, "left\n"],
            [1, "right\n"],
        ],
    };
}

async function* documents(items: unknown[]) {
    for (const item of items) {
        yield item;
    }
}

function createOperations(
    conflictedRevisions: string[] = ["2-right"],
    overrides: Partial<InteractiveConflictResolutionOperationsDependencies> = {}
) {
    const context = createServiceContext();
    const lifetime = new AbortController();
    let dialogueResult: unknown = POSTPONED;
    const constructed = { value: 0 };
    const getDBEntry = vi.fn(async (): Promise<false | TestDocument> => false);
    const path2id = vi.fn(async (candidate: FilePathWithPrefix) => documentIdFor(candidate));
    const findAllDocs = vi.fn(() => documents([]));
    const askSelectString = vi.fn(async (): Promise<string> => "");
    const askInPopup = vi.fn();
    const queueCheckFor = vi.fn(async () => undefined);
    const ensureAllProcessed = vi.fn(async () => true);
    const resolveByDeletingRevision = vi.fn(async () => AUTO_MERGED);
    const getConflictedRevs = vi.fn(async () => conflictedRevisions);
    const storeWithBaseRevision = vi.fn<DatabaseFileAccess["storeWithBaseRevision"]>(async () => "3-combined");
    const storeWithLiveBaseRevision = vi.fn<DatabaseFileAccess["storeWithLiveBaseRevision"]>(async () => "3-combined");
    const isSuspended = vi.fn(() => false);
    const getActiveFilePath = vi.fn((): FilePathWithPrefix | undefined => path);
    const replicateUnattendedByEvent = vi.fn(async () => ({ status: "completed" as const }));
    const currentSettings = vi.fn<InteractiveConflictResolutionOperationsDependencies["currentSettings"]>(() => ({
        syncAfterMerge: false,
    }));
    const log = vi.fn();
    const conflictService = new InjectableConflictService(context);
    const reportConflictStatus = vi.spyOn(conflictService, "reportConflictStatus");
    const operations = createInteractiveConflictResolutionOperations({
        events: context.events,
        database: { isDatabaseReady: () => true },
        signal: overrides.signal ?? lifetime.signal,
        databaseFileAccess: {
            getConflictedRevs,
            storeWithBaseRevision,
            storeWithLiveBaseRevision,
        },
        localDatabase: () => ({ getDBEntry, findAllDocs }),
        confirm: {
            askSelectString,
            askInPopup,
        },
        path: { getPath: vi.fn((entry: { path: FilePathWithPrefix }) => entry.path), path2id },
        vault: { getActiveFilePath },
        appLifecycle: { isSuspended },
        conflict: Object.assign(conflictService, { queueCheckFor, ensureAllProcessed, resolveByDeletingRevision }),
        replication: {
            replicateUnattendedByEvent,
        },
        currentSettings,
        createDialogue: vi.fn(() => {
            constructed.value++;
            return {
                open: vi.fn(),
                waitForResult: vi.fn(async () => dialogueResult),
            };
        }),
        log,
        ...overrides,
    } as unknown as InteractiveConflictResolutionOperationsDependencies);
    return {
        reportConflictStatus,
        abort: () => lifetime.abort(),
        askSelectString,
        askInPopup,
        constructed,
        context,
        dialogueResult: {
            get value() {
                return dialogueResult;
            },
            set value(value: unknown) {
                dialogueResult = value;
            },
        },
        findAllDocs,
        getDBEntry,
        path2id,
        getActiveFilePath,
        getConflictedRevs,
        ensureAllProcessed,
        currentSettings,
        isSuspended,
        log,
        operations,
        queueCheckFor,
        replicateUnattendedByEvent,
        resolveByDeletingRevision,
        storeWithBaseRevision,
        storeWithLiveBaseRevision,
        conflictedRevisions,
    };
}

type ControlledDialogue = {
    readonly filename: FilePathWithPrefix;
    readonly open: ReturnType<typeof vi.fn>;
    readonly finish: (result: MergeDialogResult) => void;
    readonly waitForResult: () => Promise<MergeDialogResult>;
};

function createControlledDialogueFactory(
    context: ReturnType<typeof createServiceContext>,
    dialogues: ControlledDialogue[]
): ConflictResolveDialogueFactory {
    const createDialogue = vi.fn((filename: FilePathWithPrefix) => {
        let settle!: (result: MergeDialogResult) => void;
        let offConflictCancelled: (() => void) | undefined;
        const result = new Promise<MergeDialogResult>((resolve) => {
            settle = resolve;
        });
        const finish = (dialogueResult: MergeDialogResult) => {
            offConflictCancelled?.();
            offConflictCancelled = undefined;
            settle(dialogueResult);
        };
        const dialogue: ControlledDialogue = {
            filename,
            open: vi.fn(() => {
                offConflictCancelled = context.events.onEvent(EVENT_CONFLICT_CANCELLED, (cancelledFilename) => {
                    if (cancelledFilename === filename) {
                        finish(CANCELLED);
                    }
                });
            }),
            finish,
            waitForResult: () => result,
        };
        dialogues.push(dialogue);
        return dialogue;
    });
    return createDialogue as unknown as ConflictResolveDialogueFactory;
}

function createDialogueConcurrencyHarness() {
    const context = createServiceContext();
    const lifetime = new AbortController();
    const emitEvent = vi.spyOn(context.events, "emitEvent");
    const dialogues: ControlledDialogue[] = [];
    const createDialogue = createControlledDialogueFactory(context, dialogues);
    const operations = createInteractiveConflictResolutionOperations({
        events: context.events,
        database: { isDatabaseReady: () => true },
        signal: lifetime.signal,
        databaseFileAccess: {
            getConflictedRevs: vi.fn(async () => ["2-right"]),
            storeWithBaseRevision: vi.fn(async () => "3-combined"),
            storeWithLiveBaseRevision: vi.fn(async () => "3-combined"),
        },
        localDatabase: () => ({
            getDBEntry: vi.fn(async () => false),
            findAllDocs: vi.fn(() => documents([])),
        }),
        confirm: { askSelectString: vi.fn(), askInPopup: vi.fn() },
        path: { getPath: vi.fn() },
        vault: { getActiveFilePath: vi.fn(() => path) },
        appLifecycle: { isSuspended: vi.fn(() => false) },
        conflict: {
            reportConflictStatus: vi.fn(),
            scanConflictStatus: vi.fn(),
            queueCheckFor: vi.fn(async () => undefined),
            ensureAllProcessed: vi.fn(async () => true),
            resolveByDeletingRevision: vi.fn(async () => AUTO_MERGED),
        },
        replication: {
            replicateUnattendedByEvent: vi.fn(async () => ({ status: "completed" as const })),
        },
        currentSettings: () => ({ syncAfterMerge: false }),
        createDialogue: createDialogue as ConflictResolveDialogueFactory,
        log: vi.fn(),
    } as unknown as InteractiveConflictResolutionOperationsDependencies);
    return { abort: () => lifetime.abort(), context, createDialogue, dialogues, emitEvent, operations };
}

describe("storing concatenated text", () => {
    it.each([
        { expected: { status: "matching-paths-required" }, filenameRevision: undefined },
        {
            expected: { status: "unsupported-conflict" },
            filenameRevision: "2-right",
            options: { leftDeleted: true },
        },
        { expected: { status: "filename-revision-unavailable" }, filenameRevision: "unknown" },
        {
            expected: { status: "different-document", path: "name.md" },
            filenameRevision: "2-right",
            documentId: "other-document" as DocumentID,
        },
        {
            expected: { status: "database-write-refused", path: "name.md" },
            filenameRevision: "2-right",
            databaseWriteRefused: true,
        },
        { expected: { status: "saved", path: "name.md" }, filenameRevision: "2-right" },
    ])(
        "returns $expected.status to the manual operation without logging",
        async ({ expected, filenameRevision, options, documentId, databaseWriteRefused }) => {
            const fixture = createOperations();
            const diff = createFilenameConflict(options);
            const filename = diff.left.path!;
            if (databaseWriteRefused) {
                fixture.storeWithLiveBaseRevision.mockResolvedValue(false);
            }
            const dependencies = {
                databaseFileAccess: fixture,
                path: fixture,
                currentSettings: fixture.currentSettings,
                log: fixture.log,
            };

            await expect(
                storeConcatenatedText(
                    dependencies,
                    filename,
                    documentId ?? documentIdFor(filename),
                    diff,
                    filenameRevision
                )
            ).resolves.toEqual(expected);
            expect(fixture.log).not.toHaveBeenCalled();
        }
    );
});

function expectConcatenationNotice(log: ReturnType<typeof vi.fn>, message: string) {
    expect(log.mock.calls.filter(([, level]) => level === LOG_LEVEL_NOTICE)).toEqual([[message, LOG_LEVEL_NOTICE]]);
}

describe("interactive conflict resolution operations", () => {
    it("allows concatenation only for differing, non-deleted plain leaves with a filename-only case conflict", () => {
        expect(canConcatFilenameConflict(createFilenameConflict())).toBe(true);
        expect(
            canConcatFilenameConflict(
                createFilenameConflict({ leftPath: "Folder/Name.md", rightPath: "folder/name.md" })
            )
        ).toBe(false);
        expect(canConcatFilenameConflict(createFilenameConflict({ rightData: "shared\nleft\n" }))).toBe(false);
        expect(canConcatFilenameConflict(createFilenameConflict({ leftDatatype: "newnote" }))).toBe(false);
        expect(canConcatFilenameConflict(createFilenameConflict({ rightDatatype: "newnote" }))).toBe(false);
        expect(canConcatFilenameConflict(createFilenameConflict({ leftDatatype: null }))).toBe(false);
        expect(canConcatFilenameConflict(createFilenameConflict({ leftDeleted: true }))).toBe(false);
        expect(canConcatFilenameConflict(createFilenameConflict({ rightDeleted: true }))).toBe(false);
    });

    it.each([0, 1] as const)("compares parent directory spelling under path identity version %s", (version) => {
        const diff = createFilenameConflict({ leftPath: "Å/Name.md", rightPath: "\u212b/name.md" });
        expect(canConcatFilenameConflict(diff, version)).toBe(version === 1);
    });

    it("returns cancellation to the caller waiting for a requested conflict check", async () => {
        const harness = createOperations();
        harness.ensureAllProcessed.mockResolvedValue(false);

        await expect(harness.operations.requestConflictResolution(path)).resolves.toBe(false);
        expect(harness.queueCheckFor).toHaveBeenCalledWith(path);
    });

    it.each([
        { label: "cancelled", result: CANCELLED },
        { label: "postponed", result: POSTPONED },
        { label: "selected", result: "2-right" },
    ] as const)("ignores a $label dialogue result which settles after disposal", async ({ result }) => {
        let finish!: (result: MergeDialogResult) => void;
        const response = new Promise<MergeDialogResult>((resolve) => {
            finish = resolve;
        });
        const sink = vi.fn();
        const addLog = bindableFunction<(message: unknown) => void>("addLog");
        const unregisterLog = addLog.setHandler(sink);
        const createDialogue = vi.fn(() => ({ open: vi.fn(), waitForResult: () => response }));
        const fixture = createOperations(undefined, {
            createDialogue,
            log: createInstanceLogFunction("Conflict shutdown", { addLog } as never),
        });
        const active = fixture.operations.resolveByUserInteraction(path, conflict);
        await vi.waitFor(() => expect(createDialogue).toHaveBeenCalledOnce());
        const waiting = fixture.operations.resolveByUserInteraction("waiting.md" as FilePathWithPrefix, conflict);
        const settled = Promise.allSettled([active, waiting]);
        const logsBeforeDisposal = sink.mock.calls.length;

        fixture.abort();
        unregisterLog();
        finish(result);

        expect(await settled).toEqual([
            { status: "fulfilled", value: false },
            { status: "fulfilled", value: false },
        ]);
        expect(createDialogue).toHaveBeenCalledOnce();
        expect(sink).toHaveBeenCalledTimes(logsBeforeDisposal);
        expect(fixture.getDBEntry).not.toHaveBeenCalled();
        expect(fixture.storeWithBaseRevision).not.toHaveBeenCalled();
        expect(fixture.resolveByDeletingRevision).not.toHaveBeenCalled();
        expect(fixture.replicateUnattendedByEvent).not.toHaveBeenCalled();
        expect(fixture.queueCheckFor).not.toHaveBeenCalled();
    });

    it("logs a failed database read and returns normally after disposal", async () => {
        let finishRead!: (value: false | { _rev: string; _conflicts?: string[] }) => void;
        const pendingRead = new Promise<false | { _rev: string; _conflicts?: string[] }>((resolve) => {
            finishRead = resolve;
        });
        const sink = vi.fn();
        const addLog = bindableFunction<(message: unknown) => void>("addLog");
        addLog.setHandler(sink);
        const fixture = createOperations(undefined, {
            createDialogue: vi.fn(() => ({
                open: vi.fn(),
                waitForResult: vi.fn(async () => "2-right"),
            })),
            log: createInstanceLogFunction("Conflict shutdown", { addLog } as never),
        });
        fixture.getDBEntry.mockReturnValue(pendingRead);

        const resolving = fixture.operations.resolveByUserInteraction(path, conflict);
        await vi.waitFor(() => expect(fixture.getDBEntry).toHaveBeenCalledOnce());
        const logsBeforeDisposal = sink.mock.calls.length;

        fixture.abort();
        finishRead(false);

        await expect(resolving).resolves.toBe(false);
        expect(sink).toHaveBeenCalledTimes(logsBeforeDisposal + 1);
        expect(sink).toHaveBeenCalledWith(
            expect.stringContaining(`Merge: Could not read ${path} from the local database`),
            expect.anything(),
            expect.anything()
        );
        expect(fixture.storeWithBaseRevision).not.toHaveBeenCalled();
        expect(fixture.resolveByDeletingRevision).not.toHaveBeenCalled();
        expect(fixture.replicateUnattendedByEvent).not.toHaveBeenCalled();
        expect(fixture.queueCheckFor).not.toHaveBeenCalled();
    });

    it("continues a selected conflict after the database read succeeds following disposal", async () => {
        let finishRead!: (value: false | { _rev: string; _conflicts?: string[] }) => void;
        const pendingRead = new Promise<false | { _rev: string; _conflicts?: string[] }>((resolve) => {
            finishRead = resolve;
        });
        const fixture = createOperations(undefined, {
            createDialogue: vi.fn(() => ({
                open: vi.fn(),
                waitForResult: vi.fn(async () => "2-right"),
            })),
        });
        fixture.getDBEntry.mockReturnValue(pendingRead);

        const resolving = fixture.operations.resolveByUserInteraction(path, conflict);
        await vi.waitFor(() => expect(fixture.getDBEntry).toHaveBeenCalledOnce());

        fixture.abort();
        finishRead({ _rev: "2-left", _conflicts: ["2-right"] });

        await expect(resolving).resolves.toBe(false);
        expect(fixture.resolveByDeletingRevision).toHaveBeenCalledWith(path, "2-right", "UI Selected");
        expect(fixture.replicateUnattendedByEvent).not.toHaveBeenCalled();
        expect(fixture.queueCheckFor).toHaveBeenCalledWith(path);
    });

    it("logs a failed content store after disposal", async () => {
        let finishStore!: (revision: string | false) => void;
        const pendingStore = new Promise<string | false>((resolve) => {
            finishStore = resolve;
        });
        const sink = vi.fn();
        const addLog = bindableFunction<(message: unknown) => void>("addLog");
        addLog.setHandler(sink);
        const fixture = createOperations(undefined, {
            log: createInstanceLogFunction("Conflict shutdown", { addLog } as never),
        });
        fixture.dialogueResult.value = LEAVE_TO_SUBSEQUENT;
        fixture.getDBEntry.mockResolvedValue({ _rev: "2-left", _conflicts: ["2-right"] });
        fixture.storeWithBaseRevision.mockReturnValue(pendingStore);

        const resolving = fixture.operations.resolveByUserInteraction(path, conflict);
        await vi.waitFor(() => expect(fixture.storeWithBaseRevision).toHaveBeenCalledOnce());
        const logsBeforeDisposal = sink.mock.calls.length;

        fixture.abort();
        finishStore(false);

        await expect(resolving).resolves.toBe(false);
        expect(sink).toHaveBeenCalledTimes(logsBeforeDisposal + 1);
        expect(sink).toHaveBeenCalledWith(
            `Could not save the combined text for '${path}'.`,
            expect.anything(),
            expect.anything()
        );
        expect(fixture.resolveByDeletingRevision).not.toHaveBeenCalled();
        expect(fixture.replicateUnattendedByEvent).not.toHaveBeenCalled();
        expect(fixture.queueCheckFor).not.toHaveBeenCalled();
    });

    it("continues a selected conflict after content storage succeeds following disposal", async () => {
        let finishStore!: (revision: string | false) => void;
        const pendingStore = new Promise<string | false>((resolve) => {
            finishStore = resolve;
        });
        const sink = vi.fn();
        const addLog = bindableFunction<(message: unknown) => void>("addLog");
        addLog.setHandler(sink);
        const fixture = createOperations(undefined, {
            log: createInstanceLogFunction("Conflict shutdown", { addLog } as never),
        });
        fixture.dialogueResult.value = LEAVE_TO_SUBSEQUENT;
        fixture.getDBEntry.mockResolvedValue({ _rev: "2-left", _conflicts: ["2-right"] });
        fixture.storeWithBaseRevision.mockReturnValue(pendingStore);
        fixture.currentSettings.mockReturnValue({ syncAfterMerge: true });

        const resolving = fixture.operations.resolveByUserInteraction(path, conflict);
        await vi.waitFor(() => expect(fixture.storeWithBaseRevision).toHaveBeenCalledOnce());
        const logsBeforeDisposal = sink.mock.calls.length;

        fixture.abort();
        finishStore("3-combined");

        await expect(resolving).resolves.toBe(false);
        expect(sink).toHaveBeenCalledTimes(logsBeforeDisposal);
        expect(fixture.resolveByDeletingRevision).toHaveBeenCalledWith(path, "2-right", "UI Concatenated");
        expect(fixture.replicateUnattendedByEvent).toHaveBeenCalledWith({
            trigger: "merge",
            interaction: expect.anything(),
        });
        expect(fixture.queueCheckFor).toHaveBeenCalledWith(path);
    });

    it("logs a failed revision deletion after disposal", async () => {
        let finishDeletion!: (result: typeof AUTO_MERGED | typeof MISSING_OR_ERROR) => void;
        const pendingDeletion = new Promise<typeof AUTO_MERGED | typeof MISSING_OR_ERROR>((resolve) => {
            finishDeletion = resolve;
        });
        const sink = vi.fn();
        const addLog = bindableFunction<(message: unknown) => void>("addLog");
        addLog.setHandler(sink);
        const fixture = createOperations(undefined, {
            log: createInstanceLogFunction("Conflict shutdown", { addLog } as never),
        });
        fixture.dialogueResult.value = "2-right";
        fixture.getDBEntry.mockResolvedValue({ _rev: "2-left", _conflicts: ["2-right"] });
        fixture.resolveByDeletingRevision.mockReturnValue(pendingDeletion);

        const resolving = fixture.operations.resolveByUserInteraction(path, conflict);
        await vi.waitFor(() => expect(fixture.resolveByDeletingRevision).toHaveBeenCalledOnce());
        const logsBeforeDisposal = sink.mock.calls.length;

        fixture.abort();
        finishDeletion(MISSING_OR_ERROR);

        await expect(resolving).resolves.toBe(false);
        expect(sink).toHaveBeenCalledTimes(logsBeforeDisposal + 1);
        expect(sink).toHaveBeenCalledWith(
            expect.stringContaining(`Merge: Something went wrong: ${path}`),
            expect.anything(),
            expect.anything()
        );
        expect(fixture.replicateUnattendedByEvent).not.toHaveBeenCalled();
        expect(fixture.queueCheckFor).not.toHaveBeenCalled();
    });

    it("replicates and requeues after revision deletion succeeds following disposal", async () => {
        let finishDeletion!: (result: typeof AUTO_MERGED | typeof MISSING_OR_ERROR) => void;
        const pendingDeletion = new Promise<typeof AUTO_MERGED | typeof MISSING_OR_ERROR>((resolve) => {
            finishDeletion = resolve;
        });
        const sink = vi.fn();
        const addLog = bindableFunction<(message: unknown) => void>("addLog");
        addLog.setHandler(sink);
        const fixture = createOperations(undefined, {
            log: createInstanceLogFunction("Conflict shutdown", { addLog } as never),
        });
        fixture.dialogueResult.value = "2-right";
        fixture.getDBEntry.mockResolvedValue({ _rev: "2-left", _conflicts: ["2-right"] });
        fixture.resolveByDeletingRevision.mockReturnValue(pendingDeletion);
        fixture.currentSettings.mockReturnValue({ syncAfterMerge: true });

        const resolving = fixture.operations.resolveByUserInteraction(path, conflict);
        await vi.waitFor(() => expect(fixture.resolveByDeletingRevision).toHaveBeenCalledOnce());
        const logsBeforeDisposal = sink.mock.calls.length;

        fixture.abort();
        finishDeletion(AUTO_MERGED);

        await expect(resolving).resolves.toBe(false);
        expect(sink).toHaveBeenCalledTimes(logsBeforeDisposal);
        expect(fixture.replicateUnattendedByEvent).toHaveBeenCalledWith({
            trigger: "merge",
            interaction: expect.anything(),
        });
        expect(fixture.queueCheckFor).toHaveBeenCalledWith(path);
    });

    it("logs a failed conflict inspection but does not refresh UI after disposal", async () => {
        let rejectInspection!: (reason: unknown) => void;
        const pendingInspection = new Promise<string[]>((_resolve, reject) => {
            rejectInspection = reject;
        });
        const sink = vi.fn();
        const addLog = bindableFunction<(message: unknown) => void>("addLog");
        addLog.setHandler(sink);
        const fixture = createOperations(undefined, {
            log: createInstanceLogFunction("Conflict shutdown", { addLog } as never),
        });
        fixture.getConflictedRevs.mockReturnValue(pendingInspection);
        const emitEvent = vi.spyOn(fixture.context.events, "emitEvent");

        const refreshing = fixture.operations.refreshConflictState(path);
        await vi.waitFor(() => expect(fixture.getConflictedRevs).toHaveBeenCalledOnce());
        const logsBeforeDisposal = sink.mock.calls.length;

        fixture.abort();
        rejectInspection(new Error("database unavailable"));

        await expect(refreshing).resolves.toBeUndefined();
        expect(sink).toHaveBeenCalledTimes(logsBeforeDisposal + 2);
        expect(sink).toHaveBeenCalledWith(
            expect.stringContaining(`Could not inspect the conflict state of ${path}`),
            expect.anything(),
            expect.anything()
        );
        expect(sink).toHaveBeenCalledWith(
            expect.objectContaining({ message: "database unavailable" }),
            expect.anything(),
            expect.anything()
        );
        expect(emitEvent).not.toHaveBeenCalledWith(EVENT_ON_UNRESOLVED_ERROR);
    });

    it("does not emit a successful conflict refresh after disposal", async () => {
        let finishInspection!: (revisions: string[]) => void;
        const pendingInspection = new Promise<string[]>((resolve) => {
            finishInspection = resolve;
        });
        const sink = vi.fn();
        const addLog = bindableFunction<(message: unknown) => void>("addLog");
        addLog.setHandler(sink);
        const fixture = createOperations(undefined, {
            log: createInstanceLogFunction("Conflict shutdown", { addLog } as never),
        });
        fixture.getConflictedRevs.mockReturnValue(pendingInspection);
        const emitEvent = vi.spyOn(fixture.context.events, "emitEvent");

        const refreshing = fixture.operations.refreshConflictState(path);
        await vi.waitFor(() => expect(fixture.getConflictedRevs).toHaveBeenCalledOnce());
        const logsBeforeDisposal = sink.mock.calls.length;

        fixture.abort();
        finishInspection(["2-right"]);

        await expect(refreshing).resolves.toBeUndefined();
        expect(sink).toHaveBeenCalledTimes(logsBeforeDisposal);
        expect(emitEvent).not.toHaveBeenCalledWith(EVENT_ON_UNRESOLVED_ERROR);
    });

    it("returns no active conflict messages when inspection settles after disposal", async () => {
        let finishInspection!: (revisions: string[]) => void;
        const pendingInspection = new Promise<string[]>((resolve) => {
            finishInspection = resolve;
        });
        const fixture = createOperations(undefined, {
            log: vi.fn(),
        });
        fixture.getConflictedRevs.mockReturnValue(pendingInspection);

        const messages = fixture.operations.getActiveConflictMessages();
        await vi.waitFor(() => expect(fixture.getConflictedRevs).toHaveBeenCalledOnce());
        fixture.abort();
        finishInspection(["2-right"]);

        await expect(messages).resolves.toEqual([]);
    });

    it("does not inspect or publish conflict state when called after disposal", async () => {
        const fixture = createOperations();
        const emit = vi.spyOn(fixture.context.events, "emitEvent");
        fixture.abort();
        emit.mockClear();

        await expect(fixture.operations.getActiveConflictMessages()).resolves.toEqual([]);
        await fixture.operations.refreshConflictState(path);

        expect(fixture.getConflictedRevs).not.toHaveBeenCalled();
        expect(fixture.getActiveFilePath).not.toHaveBeenCalled();
        expect(fixture.log).not.toHaveBeenCalled();
        expect(emit).not.toHaveBeenCalled();
    });

    it("does not requeue a changed comparison when its conflict refresh finishes after disposal", async () => {
        let finishInspection!: (revisions: string[]) => void;
        const pendingInspection = new Promise<string[]>((resolve) => {
            finishInspection = resolve;
        });
        const sink = vi.fn();
        const addLog = bindableFunction<(message: unknown) => void>("addLog");
        addLog.setHandler(sink);
        const fixture = createOperations(undefined, {
            log: createInstanceLogFunction("Conflict shutdown", { addLog } as never),
        });
        fixture.dialogueResult.value = "2-right";
        fixture.getDBEntry.mockResolvedValue({ _rev: "3-new-left", _conflicts: ["2-right"] });
        fixture.getConflictedRevs.mockReturnValue(pendingInspection);
        const emit = vi.spyOn(fixture.context.events, "emitEvent");

        const resolving = fixture.operations.resolveByUserInteraction(path, conflict);
        await vi.waitFor(() => expect(fixture.getConflictedRevs).toHaveBeenCalledOnce());
        const logsBeforeDisposal = sink.mock.calls.length;
        fixture.abort();
        emit.mockClear();
        finishInspection(["2-right"]);

        await expect(resolving).resolves.toBe(false);
        expect(sink).toHaveBeenCalledTimes(logsBeforeDisposal);
        expect(emit).not.toHaveBeenCalled();
        expect(fixture.storeWithBaseRevision).not.toHaveBeenCalled();
        expect(fixture.resolveByDeletingRevision).not.toHaveBeenCalled();
        expect(fixture.queueCheckFor).not.toHaveBeenCalled();
    });

    it.each([AUTO_MERGED, MISSING_OR_ERROR] as const)(
        "continues concatenated resolution according to deletion result after disposal (%s)",
        async (result) => {
            let finishDeletion!: (value: typeof AUTO_MERGED | typeof MISSING_OR_ERROR) => void;
            const pendingDeletion = new Promise<typeof AUTO_MERGED | typeof MISSING_OR_ERROR>((resolve) => {
                finishDeletion = resolve;
            });
            const sink = vi.fn();
            const addLog = bindableFunction<(message: unknown) => void>("addLog");
            addLog.setHandler(sink);
            const fixture = createOperations(undefined, {
                log: createInstanceLogFunction("Conflict shutdown", { addLog } as never),
            });
            fixture.dialogueResult.value = LEAVE_TO_SUBSEQUENT;
            fixture.getDBEntry.mockResolvedValue({ _rev: "2-left", _conflicts: ["2-right"] });
            fixture.resolveByDeletingRevision.mockReturnValue(pendingDeletion);
            fixture.currentSettings.mockReturnValue({ syncAfterMerge: true });

            const resolving = fixture.operations.resolveByUserInteraction(path, conflict);
            await vi.waitFor(() => expect(fixture.resolveByDeletingRevision).toHaveBeenCalledOnce());
            expect(fixture.storeWithBaseRevision).toHaveBeenCalledOnce();
            const logsBeforeDisposal = sink.mock.calls.length;
            fixture.abort();
            finishDeletion(result);

            await expect(resolving).resolves.toBe(false);
            expect(fixture.resolveByDeletingRevision).toHaveBeenCalledTimes(1);
            if (result === MISSING_OR_ERROR) {
                expect(sink).toHaveBeenCalledTimes(logsBeforeDisposal + 1);
                expect(sink).toHaveBeenCalledWith(
                    expect.stringContaining(`'${path}' may still show an earlier version.`),
                    expect.anything(),
                    expect.anything()
                );
                expect(fixture.replicateUnattendedByEvent).not.toHaveBeenCalled();
                expect(fixture.queueCheckFor).not.toHaveBeenCalled();
            } else {
                expect(sink).toHaveBeenCalledTimes(logsBeforeDisposal);
                expect(fixture.replicateUnattendedByEvent).toHaveBeenCalledWith({
                    trigger: "merge",
                    interaction: expect.anything(),
                });
                expect(fixture.queueCheckFor).toHaveBeenCalledWith(path);
            }
        }
    );

    it("requeues after in-flight replication completes following disposal", async () => {
        let finishReplication!: (result: { status: "completed" }) => void;
        const pendingReplication = new Promise<{ status: "completed" }>((resolve) => {
            finishReplication = resolve;
        });
        const fixture = createOperations();
        fixture.dialogueResult.value = "2-right";
        fixture.getDBEntry.mockResolvedValue({ _rev: "2-left", _conflicts: ["2-right"] });
        fixture.currentSettings.mockReturnValue({ syncAfterMerge: true });
        fixture.replicateUnattendedByEvent.mockReturnValue(pendingReplication);

        const resolving = fixture.operations.resolveByUserInteraction(path, conflict);
        await vi.waitFor(() => expect(fixture.replicateUnattendedByEvent).toHaveBeenCalledOnce());
        fixture.abort();
        finishReplication({ status: "completed" });

        await expect(resolving).resolves.toBe(false);
        expect(fixture.resolveByDeletingRevision).toHaveBeenCalledOnce();
        expect(fixture.replicateUnattendedByEvent).toHaveBeenCalledTimes(1);
        expect(fixture.queueCheckFor).toHaveBeenCalledWith(path);
    });

    it("replaces an active same-file dialogue with only the newest waiting request", async () => {
        const fixture = createDialogueConcurrencyHarness();

        const first = fixture.operations.resolveByUserInteraction(path, conflict);
        await vi.waitFor(() => expect(fixture.dialogues).toHaveLength(1));
        const superseded = fixture.operations.resolveByUserInteraction(path, conflict);
        const replacement = fixture.operations.resolveByUserInteraction(path, conflict);

        await vi.waitFor(() => expect(fixture.dialogues).toHaveLength(2));
        expect(fixture.emitEvent).toHaveBeenCalledWith(EVENT_CONFLICT_CANCELLED, path);
        expect(fixture.dialogues[1].filename).toBe(path);
        expect(fixture.createDialogue).toHaveBeenCalledTimes(2);

        fixture.dialogues[1].finish(CANCELLED);
        await Promise.all([first, superseded, replacement]);
    });

    it("keeps a same-file replacement request when its cancellation refresh sees the active dialogue", async () => {
        const dialogues: ControlledDialogue[] = [];
        const fixture = createFeatureHarness((context) => createControlledDialogueFactory(context, dialogues));
        const resolveByUserInteraction = fixture.handlers.resolveByUserInteraction!;

        const first = resolveByUserInteraction(path, conflict);
        await vi.waitFor(() => expect(dialogues).toHaveLength(1));
        const replacement = resolveByUserInteraction(path, conflict);

        await vi.waitFor(() => expect(dialogues).toHaveLength(2));
        expect(dialogues[1]?.filename).toBe(path);

        dialogues[1]?.finish(CANCELLED);
        await Promise.all([first, replacement]);
    });

    it("keeps a different file waiting until the active dialogue finishes", async () => {
        const fixture = createDialogueConcurrencyHarness();
        const otherPath = "other.md" as FilePathWithPrefix;

        const first = fixture.operations.resolveByUserInteraction(path, conflict);
        await vi.waitFor(() => expect(fixture.dialogues).toHaveLength(1));
        const waiting = fixture.operations.resolveByUserInteraction(otherPath, conflict);
        await Promise.resolve();

        expect(fixture.dialogues).toHaveLength(1);
        expect(fixture.emitEvent).not.toHaveBeenCalledWith(EVENT_CONFLICT_CANCELLED, otherPath);

        fixture.dialogues[0].finish(CANCELLED);
        await vi.waitFor(() => expect(fixture.dialogues).toHaveLength(2));
        expect(fixture.dialogues[1].filename).toBe(otherPath);
        fixture.dialogues[1].finish(CANCELLED);
        await Promise.all([first, waiting]);
    });

    it("keeps another instance's active and waiting dialogues when disposal is repeated", async () => {
        const oldInstance = createDialogueConcurrencyHarness();
        const currentInstance = createDialogueConcurrencyHarness();

        const oldActive = oldInstance.operations.resolveByUserInteraction(path, conflict);
        await vi.waitFor(() => expect(oldInstance.dialogues).toHaveLength(1));
        const oldWaiting = oldInstance.operations.resolveByUserInteraction(
            "old-waiting.md" as FilePathWithPrefix,
            conflict
        );

        const currentActive = currentInstance.operations.resolveByUserInteraction(path, conflict);
        await vi.waitFor(() => expect(currentInstance.dialogues).toHaveLength(1));
        const currentWaiting = currentInstance.operations.resolveByUserInteraction(
            "current-waiting.md" as FilePathWithPrefix,
            conflict
        );
        await Promise.resolve();

        oldInstance.abort();
        oldInstance.abort();

        await expect(Promise.all([oldActive, oldWaiting])).resolves.toEqual([false, false]);
        expect(oldInstance.dialogues).toHaveLength(1);
        expect(currentInstance.dialogues).toHaveLength(1);
        expect(currentInstance.emitEvent).not.toHaveBeenCalledWith(EVENT_CONFLICT_CANCELLED, path);

        currentInstance.dialogues[0].finish(CANCELLED);
        await vi.waitFor(() => expect(currentInstance.dialogues).toHaveLength(2));
        expect(currentInstance.dialogues[1].filename).toBe("current-waiting.md");
        currentInstance.dialogues[1].finish(CANCELLED);
        await Promise.all([currentActive, currentWaiting]);
    });

    it("does not reopen an unchanged conflict after the user chooses Not now", async () => {
        const { constructed, operations } = createOperations();

        await operations.resolveByUserInteraction(path, conflict);
        await operations.resolveByUserInteraction(path, conflict);

        expect(constructed.value).toBe(1);
    });

    it("does not treat cancellation by another conflict dialogue as Not now", async () => {
        const { constructed, dialogueResult, operations } = createOperations();
        dialogueResult.value = CANCELLED;

        await operations.resolveByUserInteraction(path, conflict);
        await operations.resolveByUserInteraction(path, conflict);

        expect(constructed.value).toBe(2);
    });

    it("allows an explicit resolution request to reopen a postponed conflict", async () => {
        const { constructed, dialogueResult, ensureAllProcessed, operations, queueCheckFor } = createOperations();

        await operations.resolveByUserInteraction(path, conflict);
        await operations.requestConflictResolution(path);
        await operations.resolveByUserInteraction(path, conflict);

        expect(queueCheckFor).toHaveBeenCalledWith(path);
        expect(queueCheckFor).toHaveBeenCalledOnce();
        expect(ensureAllProcessed).toHaveBeenCalledOnce();
        expect(constructed.value).toBe(2);
        expect(dialogueResult.value).toBe(POSTPONED);
    });

    it("opens a later conflict after the postponed conflict episode has resolved", async () => {
        const conflictedRevisions = ["2-right"];
        const { constructed, operations } = createOperations(conflictedRevisions);

        await operations.resolveByUserInteraction(path, conflict);
        conflictedRevisions.splice(0);
        await operations.refreshConflictState(path);
        conflictedRevisions.push("4-later");
        await operations.resolveByUserInteraction(path, conflict);

        expect(constructed.value).toBe(2);
    });

    it.each([
        { label: "cannot be read", result: false as const, refreshes: false },
        { label: "has no conflicts", result: { _rev: "2-left", _conflicts: [] as string[] }, refreshes: true },
    ])("exits safely when the live database $label after a user selection", async ({ result, refreshes }) => {
        const fixture = createOperations();
        fixture.dialogueResult.value = "2-right";
        fixture.getDBEntry.mockResolvedValue(result);
        const emitEvent = vi.spyOn(fixture.context.events, "emitEvent");

        await expect(fixture.operations.resolveByUserInteraction(path, conflict)).resolves.toBe(false);

        expect(fixture.resolveByDeletingRevision).not.toHaveBeenCalled();
        expect(fixture.replicateUnattendedByEvent).not.toHaveBeenCalled();
        expect(fixture.queueCheckFor).not.toHaveBeenCalled();
        if (refreshes) {
            expect(fixture.getConflictedRevs).not.toHaveBeenCalled();
            expect(fixture.reportConflictStatus).toHaveBeenCalledWith(path, false);
            expect(emitEvent).toHaveBeenCalledWith(EVENT_ON_UNRESOLVED_ERROR);
        } else {
            expect(fixture.getConflictedRevs).not.toHaveBeenCalled();
            expect(emitEvent).not.toHaveBeenCalled();
        }
    });

    it("contributes the active conflict to the existing unresolved-message display", async () => {
        const { operations } = createOperations();

        await expect(operations.getActiveConflictMessages()).resolves.toEqual(["This file has unresolved conflicts."]);
    });

    it("returns no unresolved message when there is no active file", async () => {
        const { getActiveFilePath, getConflictedRevs, operations } = createOperations();
        getActiveFilePath.mockReturnValue(undefined);

        await expect(operations.getActiveConflictMessages()).resolves.toEqual([]);

        expect(getConflictedRevs).not.toHaveBeenCalled();
    });

    it("logs a failed conflict inspection and returns no unresolved messages", async () => {
        const fixture = createOperations();
        const error = new Error("database unavailable");
        fixture.getConflictedRevs.mockRejectedValue(error);

        await expect(fixture.operations.getActiveConflictMessages()).resolves.toEqual([]);

        expect(fixture.log).toHaveBeenCalledWith("Could not inspect the conflict state of note.md", expect.anything());
        expect(fixture.log).toHaveBeenCalledWith(error, expect.anything());
    });

    it("removes the active warning once the conflict has resolved", async () => {
        const conflictedRevisions = ["2-right"];
        const { operations } = createOperations(conflictedRevisions);

        await expect(operations.getActiveConflictMessages()).resolves.toEqual(["This file has unresolved conflicts."]);
        conflictedRevisions.splice(0);
        await expect(operations.getActiveConflictMessages()).resolves.toEqual([]);
    });

    it("reports the number of live versions and reduces it after each resolved pair", async () => {
        const conflictedRevisions = ["2-second", "2-third"];
        const { operations } = createOperations(conflictedRevisions);

        await expect(operations.getActiveConflictMessages()).resolves.toEqual([
            "This file has 3 unresolved versions. They will be reviewed one pair at a time.",
        ]);

        conflictedRevisions.shift();
        await operations.refreshConflictState(path);
        await expect(operations.getActiveConflictMessages()).resolves.toEqual(["This file has unresolved conflicts."]);

        conflictedRevisions.shift();
        await operations.refreshConflictState(path);
        await expect(operations.getActiveConflictMessages()).resolves.toEqual([]);
    });

    it("reconstructs the remaining pair after a postponed session is restarted", async () => {
        const conflictedRevisions = ["2-second", "2-third"];
        const firstSession = createOperations(conflictedRevisions);

        await firstSession.operations.resolveByUserInteraction(path, conflict);
        conflictedRevisions.shift();

        const restartedSession = createOperations(conflictedRevisions);
        await expect(restartedSession.operations.getActiveConflictMessages()).resolves.toEqual([
            "This file has unresolved conflicts.",
        ]);

        await restartedSession.operations.resolveByUserInteraction(path, {
            left: { rev: "3-merged", data: "merged", ctime: 1, mtime: 3 },
            right: { rev: "2-third", data: "third", ctime: 1, mtime: 2 },
            diff: [],
        });

        expect(restartedSession.constructed.value).toBe(1);
    });

    it("keeps both revisions if a dialogue requests concatenation while filename case is unresolved", async () => {
        const fixture = createOperations();
        const left = { ...conflict.left, path: "Name.md" as FilePathWithPrefix };
        const right = { ...conflict.right, path: "name.md" as FilePathWithPrefix };
        fixture.dialogueResult.value = LEAVE_TO_SUBSEQUENT;
        fixture.getDBEntry.mockResolvedValue({ _rev: left.rev, _conflicts: [right.rev] });

        await fixture.operations.resolveByUserInteraction(left.path, { left, right, diff: [[0, "Equal contents"]] });

        expect(fixture.storeWithBaseRevision).not.toHaveBeenCalled();
        expect(fixture.resolveByDeletingRevision).not.toHaveBeenCalled();
        expectConcatenationNotice(
            fixture.log,
            `Merge: Concat both requires matching recorded filenames for ${left.path}`
        );
    });

    it("writes an ordinary concat to the lookup path when the recorded spelling has a different current ID", async () => {
        const fixture = createOperations();
        const diff = createFilenameConflict({ leftPath: "Legacy.md", rightPath: "Legacy.md" });
        const lookupPath = "legacy.md" as FilePathWithPrefix;
        fixture.dialogueResult.value = LEAVE_TO_SUBSEQUENT;
        fixture.path2id.mockImplementation(async (candidate) => ("doc:" + candidate) as DocumentID);
        fixture.getDBEntry.mockResolvedValue({
            _id: ("doc:" + lookupPath) as DocumentID,
            _rev: diff.left.rev,
            _conflicts: [diff.right.rev],
        });

        await fixture.operations.resolveByUserInteraction(lookupPath, diff);

        expect(fixture.storeWithBaseRevision).toHaveBeenCalledExactlyOnceWith(
            expect.objectContaining({ path: lookupPath }),
            undefined
        );
        await expect(fixture.storeWithBaseRevision.mock.calls[0][0].body.text()).resolves.toBe("shared\nleft\nright\n");
        expect(fixture.path2id).toHaveBeenCalledExactlyOnceWith(diff.left.path);
        expect(fixture.resolveByDeletingRevision).toHaveBeenCalledExactlyOnceWith(
            lookupPath,
            diff.right.rev,
            "UI Concatenated"
        );
    });

    it("keeps both versions when an explicitly selected concat filename has a different current ID", async () => {
        const fixture = createOperations();
        const diff = createFilenameConflict();
        const lookupPath = diff.right.path!;
        fixture.dialogueResult.value = { concatWithFilenameFrom: diff.left.rev };
        fixture.currentSettings.mockReturnValue({ syncAfterMerge: true });
        fixture.path2id.mockImplementation(async (candidate) => ("doc:" + candidate) as DocumentID);
        fixture.getDBEntry.mockResolvedValue({
            _id: ("doc:" + lookupPath) as DocumentID,
            _rev: diff.left.rev,
            _conflicts: [diff.right.rev],
        });

        await fixture.operations.resolveByUserInteraction(lookupPath, diff);

        expect(fixture.storeWithBaseRevision).not.toHaveBeenCalled();
        expect(fixture.storeWithLiveBaseRevision).not.toHaveBeenCalled();
        expect(fixture.path2id).toHaveBeenCalledExactlyOnceWith(diff.left.path);
        expect(fixture.resolveByDeletingRevision).not.toHaveBeenCalled();
        expect(fixture.replicateUnattendedByEvent).not.toHaveBeenCalled();
        expect(fixture.queueCheckFor).not.toHaveBeenCalled();
        expectConcatenationNotice(
            fixture.log,
            "Saving as 'Name.md' would write to a different file under the current settings. Both versions are still available for review."
        );
    });

    it.each([
        { label: "left", concatWithFilenameFrom: "2-left", targetPath: "Name.md", expectedIdLookups: [] },
        { label: "right", concatWithFilenameFrom: "2-right", targetPath: "name.md", expectedIdLookups: [["name.md"]] },
    ])(
        "uses the selected $label revision name without changing concatenation order",
        async ({ concatWithFilenameFrom, targetPath, expectedIdLookups }) => {
            const fixture = createOperations(["2-third", "2-right"]);
            const diff = createFilenameConflict();
            const requestedPath = diff.left.path!;
            fixture.dialogueResult.value = { concatWithFilenameFrom };
            fixture.getDBEntry.mockResolvedValue({
                _id: documentIdFor(requestedPath),
                _rev: diff.left.rev,
                _conflicts: ["2-third", diff.right.rev],
            });

            await fixture.operations.resolveByUserInteraction(requestedPath, diff);

            expect(fixture.storeWithBaseRevision).not.toHaveBeenCalled();
            expect(fixture.storeWithLiveBaseRevision).toHaveBeenCalledExactlyOnceWith(
                expect.objectContaining({ path: targetPath }),
                diff.left.rev
            );
            expect(fixture.path2id.mock.calls).toEqual(expectedIdLookups);
            const [[file]] = fixture.storeWithLiveBaseRevision.mock.calls;
            expect(await file.body.text()).toBe("shared\nleft\nright\n");
            expect(file.stat.size).toBe(file.body.size);
            expect(fixture.resolveByDeletingRevision).toHaveBeenCalledOnce();
            expect(fixture.resolveByDeletingRevision).toHaveBeenCalledWith(
                requestedPath,
                diff.right.rev,
                "UI Concatenated"
            );
        }
    );

    it.each([
        {
            label: "an unrecognised revision name",
            concatWithFilenameFrom: "name.md",
            options: {},
            notice: "Merge: Choose a displayed revision to name the concatenated file for Name.md",
        },
        {
            label: "a binary leaf",
            concatWithFilenameFrom: "2-right",
            options: { leftDatatype: "newnote" },
            notice: "Merge: Cannot concatenate this filename conflict for Name.md",
        },
        {
            label: "identical contents",
            concatWithFilenameFrom: "2-right",
            options: { rightData: "shared\nleft\n" },
            notice: "Merge: Cannot concatenate this filename conflict for Name.md",
        },
        {
            label: "a leaf without stored datatype",
            concatWithFilenameFrom: "2-right",
            options: { leftDatatype: null },
            notice: "Merge: Cannot concatenate this filename conflict for Name.md",
        },
    ] as const)("does not concatenate $label", async ({ concatWithFilenameFrom, options, notice }) => {
        const fixture = createOperations();
        const diff = createFilenameConflict(options);
        fixture.dialogueResult.value = { concatWithFilenameFrom };
        fixture.getDBEntry.mockResolvedValue({ _rev: diff.left.rev, _conflicts: [diff.right.rev] });

        await fixture.operations.resolveByUserInteraction(diff.left.path!, diff);

        expect(fixture.storeWithBaseRevision).not.toHaveBeenCalled();
        expect(fixture.storeWithLiveBaseRevision).not.toHaveBeenCalled();
        expect(fixture.resolveByDeletingRevision).not.toHaveBeenCalled();
        expectConcatenationNotice(fixture.log, notice);
    });

    it("does not write or delete after a named filename concat's revision pair becomes stale", async () => {
        const fixture = createOperations();
        const diff = createFilenameConflict();
        fixture.dialogueResult.value = { concatWithFilenameFrom: diff.right.rev };
        fixture.getDBEntry.mockResolvedValue({ _rev: "3-new-winner", _conflicts: [diff.right.rev] });

        await fixture.operations.resolveByUserInteraction(diff.left.path!, diff);

        expect(fixture.storeWithBaseRevision).not.toHaveBeenCalled();
        expect(fixture.storeWithLiveBaseRevision).not.toHaveBeenCalled();
        expect(fixture.resolveByDeletingRevision).not.toHaveBeenCalled();
        expect(fixture.queueCheckFor).toHaveBeenCalledWith(diff.left.path);
    });

    it("does not delete the displayed conflict when a named filename concat write fails", async () => {
        const fixture = createOperations();
        const diff = createFilenameConflict();
        fixture.dialogueResult.value = { concatWithFilenameFrom: diff.right.rev };
        fixture.getDBEntry.mockResolvedValue({
            _id: documentIdFor(diff.left.path!),
            _rev: diff.left.rev,
            _conflicts: [diff.right.rev],
        });
        fixture.storeWithLiveBaseRevision.mockResolvedValue(false);

        await fixture.operations.resolveByUserInteraction(diff.left.path!, diff);

        expect(fixture.storeWithLiveBaseRevision).toHaveBeenCalledExactlyOnceWith(
            expect.objectContaining({ path: diff.right.path }),
            diff.left.rev
        );
        expect(fixture.resolveByDeletingRevision).not.toHaveBeenCalled();
        expectConcatenationNotice(fixture.log, `Could not save the combined text for '${diff.right.path}'.`);
        expect(fixture.replicateUnattendedByEvent).not.toHaveBeenCalled();
        expect(fixture.queueCheckFor).not.toHaveBeenCalled();
    });

    it("identifies the selected filename when applying the combined text does not finish", async () => {
        const fixture = createOperations();
        const diff = createFilenameConflict();
        fixture.dialogueResult.value = { concatWithFilenameFrom: diff.right.rev };
        fixture.getDBEntry.mockResolvedValue({
            _id: documentIdFor(diff.left.path!),
            _rev: diff.left.rev,
            _conflicts: [diff.right.rev],
        });
        fixture.resolveByDeletingRevision.mockResolvedValue(MISSING_OR_ERROR);

        await fixture.operations.resolveByUserInteraction(diff.left.path!, diff);

        expect(fixture.log).toHaveBeenCalledWith(
            "The text was combined. However, 'name.md' may still show an earlier version. Please check the file and any remaining conflicts.",
            LOG_LEVEL_NOTICE
        );
    });

    it("warns with the selected filename when local database cleanup is interrupted after concatenation", async () => {
        const fixture = createOperations();
        const diff = createFilenameConflict();
        const error = new ContentReadError({
            documentId: "name.md" as DocumentID,
            revision: diff.left.rev,
            resources: ["local-database"],
            cause: new Error("local database closed"),
        });
        fixture.dialogueResult.value = { concatWithFilenameFrom: diff.right.rev };
        fixture.getDBEntry.mockResolvedValue({
            _id: documentIdFor(diff.left.path!),
            _rev: diff.left.rev,
            _conflicts: [diff.right.rev],
        });
        fixture.resolveByDeletingRevision.mockRejectedValue(error);

        await expect(fixture.operations.resolveByUserInteraction(diff.left.path!, diff)).resolves.toBe(false);

        const warning =
            "The text was combined. However, 'name.md' may still show an earlier version. Please check the file and any remaining conflicts.";
        expect(fixture.storeWithLiveBaseRevision).toHaveBeenCalledOnce();
        const warningLogs = fixture.log.mock.calls.filter(
            ([message, level]) => message === warning && level === LOG_LEVEL_NOTICE
        );
        expect(warningLogs).toHaveLength(1);
        expect(fixture.log).toHaveBeenCalledWith(error, LOG_LEVEL_VERBOSE);
        expect(fixture.replicateUnattendedByEvent).not.toHaveBeenCalled();
        expect(fixture.queueCheckFor).not.toHaveBeenCalled();
    });

    it("rejects unexpected errors from revision cleanup after concatenation", async () => {
        const fixture = createOperations();
        const diff = createFilenameConflict();
        const error = new Error("unexpected cleanup failure");
        fixture.dialogueResult.value = { concatWithFilenameFrom: diff.right.rev };
        fixture.getDBEntry.mockResolvedValue({
            _id: documentIdFor(diff.left.path!),
            _rev: diff.left.rev,
            _conflicts: [diff.right.rev],
        });
        fixture.resolveByDeletingRevision.mockRejectedValue(error);

        await expect(fixture.operations.resolveByUserInteraction(diff.left.path!, diff)).rejects.toBe(error);
        expect(fixture.log).not.toHaveBeenCalledWith(
            expect.stringContaining("The text was combined. However,"),
            LOG_LEVEL_NOTICE
        );
    });

    it("leaves both revisions alone when unnamed concat is requested with an unknown filename", async () => {
        const fixture = createOperations();
        const diff = createFilenameConflict();
        delete diff.right.path;
        fixture.dialogueResult.value = LEAVE_TO_SUBSEQUENT;
        fixture.getDBEntry.mockResolvedValue({ _rev: diff.left.rev, _conflicts: [diff.right.rev] });

        await fixture.operations.resolveByUserInteraction(path, diff);

        expect(fixture.storeWithBaseRevision).not.toHaveBeenCalled();
        expect(fixture.storeWithLiveBaseRevision).not.toHaveBeenCalled();
        expect(fixture.resolveByDeletingRevision).not.toHaveBeenCalled();
    });

    it("writes unnamed concat to the winner's recorded spelling when the NFC paths match", async () => {
        const fixture = createOperations();
        const diff = createFilenameConflict({ leftPath: "Cafe\u0301.md", rightPath: "Café.md" });
        fixture.dialogueResult.value = LEAVE_TO_SUBSEQUENT;
        fixture.getDBEntry.mockResolvedValue({
            _id: documentIdFor(diff.right.path!),
            _rev: diff.left.rev,
            _conflicts: [diff.right.rev],
        });
        fixture.currentSettings.mockReturnValue({ syncAfterMerge: false, pathNormalizationVersion: 1 });

        await fixture.operations.resolveByUserInteraction(diff.right.path!, diff);

        expect(fixture.storeWithBaseRevision).toHaveBeenCalledExactlyOnceWith(
            expect.objectContaining({ path: diff.left.path }),
            undefined
        );
        await expect(fixture.storeWithBaseRevision.mock.calls[0][0].body.text()).resolves.toBe("shared\nleft\nright\n");
        expect(fixture.path2id).toHaveBeenCalledExactlyOnceWith(diff.left.path);
        expect(fixture.resolveByDeletingRevision).toHaveBeenCalledExactlyOnceWith(
            diff.right.path,
            diff.right.rev,
            "UI Concatenated"
        );
    });

    it("stores the exact concatenated diff before deleting a deterministically selected pair", async () => {
        const fixture = createOperations(["2-unrelated", "2-right"]);
        fixture.dialogueResult.value = LEAVE_TO_SUBSEQUENT;
        fixture.getDBEntry.mockResolvedValue({
            _rev: "2-left",
            _conflicts: ["2-unrelated", "2-right"],
        });
        await fixture.operations.resolveByUserInteraction(path, {
            ...conflict,
            diff: [
                [0, "left"],
                [1, "\n"],
                [1, "right"],
            ],
        });

        expect(fixture.storeWithBaseRevision).toHaveBeenCalledWith(expect.objectContaining({ path }), undefined);
        await expect(fixture.storeWithBaseRevision.mock.calls[0][0].body.text()).resolves.toBe("left\nright");
        expect(fixture.path2id).not.toHaveBeenCalled();
        expect(fixture.resolveByDeletingRevision).toHaveBeenCalledWith(path, "2-right", "UI Concatenated");
    });

    it("does not replicate or requeue when concatenated revision deletion fails", async () => {
        const fixture = createOperations();
        fixture.dialogueResult.value = LEAVE_TO_SUBSEQUENT;
        fixture.getDBEntry.mockResolvedValue({ _rev: "2-left", _conflicts: ["2-right"] });
        fixture.currentSettings.mockReturnValue({ syncAfterMerge: true });
        fixture.resolveByDeletingRevision.mockResolvedValue(MISSING_OR_ERROR);

        await fixture.operations.resolveByUserInteraction(path, {
            ...conflict,
            diff: [
                [0, "left"],
                [1, "\nright"],
            ],
        });

        expect(fixture.storeWithBaseRevision).toHaveBeenCalledWith(expect.objectContaining({ path }), undefined);
        expect(fixture.resolveByDeletingRevision).toHaveBeenCalledWith(path, "2-right", "UI Concatenated");
        expect(fixture.replicateUnattendedByEvent).not.toHaveBeenCalled();
        expect(fixture.queueCheckFor).not.toHaveBeenCalled();
    });

    it("rechecks the live leaves instead of applying a stale dialogue selection", async () => {
        const fixture = createOperations(["2-other"]);
        fixture.dialogueResult.value = "2-right";
        fixture.getDBEntry.mockResolvedValue({
            _rev: "3-new-winner",
            _conflicts: ["2-other"],
        });

        await fixture.operations.resolveByUserInteraction(path, conflict);

        expect(fixture.resolveByDeletingRevision).not.toHaveBeenCalled();
        expect(fixture.queueCheckFor).toHaveBeenCalledWith(path);
    });

    it("does not delete a revision when concatenated content cannot be stored", async () => {
        const fixture = createOperations();
        fixture.dialogueResult.value = LEAVE_TO_SUBSEQUENT;
        fixture.getDBEntry.mockResolvedValue({ _rev: "2-left", _conflicts: ["2-right"] });
        fixture.storeWithBaseRevision.mockResolvedValue(false);

        await fixture.operations.resolveByUserInteraction(path, conflict);

        expect(fixture.resolveByDeletingRevision).not.toHaveBeenCalled();
        expect(fixture.replicateUnattendedByEvent).not.toHaveBeenCalled();
        expect(fixture.queueCheckFor).not.toHaveBeenCalled();
    });

    it("does not replicate or requeue when selected revision deletion fails", async () => {
        const fixture = createOperations();
        fixture.dialogueResult.value = "2-right";
        fixture.getDBEntry.mockResolvedValue({ _rev: "2-left", _conflicts: ["2-right"] });
        fixture.resolveByDeletingRevision.mockResolvedValue(MISSING_OR_ERROR);

        await fixture.operations.resolveByUserInteraction(path, conflict);

        expect(fixture.replicateUnattendedByEvent).not.toHaveBeenCalled();
        expect(fixture.queueCheckFor).not.toHaveBeenCalled();
    });

    it("rejects an unexpected dialogue result without changing revisions", async () => {
        const fixture = createOperations();
        fixture.dialogueResult.value = "unexpected-result";
        fixture.getDBEntry.mockResolvedValue({ _rev: "2-left", _conflicts: ["2-right"] });

        await fixture.operations.resolveByUserInteraction(path, conflict);

        expect(fixture.log).toHaveBeenCalledWith(
            `Merge: Something went wrong: ${path}, (unexpected-result)`,
            expect.anything()
        );
        expect(fixture.resolveByDeletingRevision).not.toHaveBeenCalled();
        expect(fixture.replicateUnattendedByEvent).not.toHaveBeenCalled();
        expect(fixture.queueCheckFor).not.toHaveBeenCalled();
    });

    it("replicates and requeues after a selected revision is resolved", async () => {
        const fixture = createOperations();
        fixture.dialogueResult.value = "2-right";
        fixture.getDBEntry.mockResolvedValue({ _rev: "2-left", _conflicts: ["2-right"] });
        fixture.currentSettings.mockReturnValue({ syncAfterMerge: true });

        await fixture.operations.resolveByUserInteraction(path, conflict);

        expect(fixture.resolveByDeletingRevision).toHaveBeenCalledWith(path, "2-right", "UI Selected");
        expect(fixture.replicateUnattendedByEvent).toHaveBeenCalledWith({
            trigger: "merge",
            interaction: expect.anything(),
        });
        expect(fixture.queueCheckFor).toHaveBeenCalledWith(path);
    });

    it("requeues without replication while the app is suspended", async () => {
        const fixture = createOperations();
        fixture.dialogueResult.value = "2-right";
        fixture.getDBEntry.mockResolvedValue({ _rev: "2-left", _conflicts: ["2-right"] });
        fixture.currentSettings.mockReturnValue({ syncAfterMerge: true });
        fixture.isSuspended.mockReturnValue(true);

        await fixture.operations.resolveByUserInteraction(path, conflict);

        expect(fixture.replicateUnattendedByEvent).not.toHaveBeenCalled();
        expect(fixture.queueCheckFor).toHaveBeenCalledWith(path);
    });

    it("does not show a no-conflicts notice when an automatic repeat reaches its normal end", async () => {
        const fixture = createOperations();
        fixture.findAllDocs
            .mockImplementationOnce(() =>
                documents([
                    {
                        _id: "note-id",
                        _rev: "2-left",
                        _conflicts: ["2-right"],
                        path,
                        mtime: 2,
                    },
                ])
            )
            .mockImplementationOnce(() => documents([]));
        fixture.askSelectString.mockResolvedValue(path);

        await fixture.operations.allConflictCheck();

        expect(fixture.askSelectString).toHaveBeenCalledOnce();
        expect(fixture.log).not.toHaveBeenCalledWith("There are no conflicted documents", expect.anything());
    });

    it("shows one no-conflicts notice for an explicit selection request which starts empty", async () => {
        const fixture = createOperations();

        await fixture.operations.pickFileForResolve();

        expect(fixture.askSelectString).not.toHaveBeenCalled();
        expect(fixture.log).toHaveBeenCalledWith("There are no conflicted documents", expect.anything());
    });

    it("sorts multiple picker candidates newest first and returns safely on cancellation", async () => {
        const fixture = createOperations();
        fixture.findAllDocs.mockReturnValue(
            documents([
                { _id: "ordinary-id", path: "ordinary.md", mtime: 40 },
                { _id: "old-id", path: "old.md", _conflicts: ["2-old"], mtime: 10 },
                { _id: "new-id", path: "new.md", _conflicts: ["2-new"], mtime: 30 },
                { _id: "middle-id", path: "middle.md", _conflicts: ["2-middle"], mtime: 20 },
            ])
        );
        fixture.askSelectString.mockResolvedValue("");

        await expect(fixture.operations.pickFileForResolve()).resolves.toBe(false);

        expect(fixture.askSelectString).toHaveBeenCalledWith("File to resolve conflict", [
            "new.md",
            "middle.md",
            "old.md",
        ]);
        expect(fixture.queueCheckFor).not.toHaveBeenCalled();
        expect(fixture.ensureAllProcessed).not.toHaveBeenCalled();
    });

    it("reports conflicted documents and wires the startup popup action", async () => {
        const fixture = createOperations();
        fixture.findAllDocs.mockImplementation(() =>
            documents([
                { _id: "ordinary-id", path: "ordinary.md", mtime: 30 },
                { _id: "first-id", path: "first.md", _conflicts: ["2-first"], mtime: 10 },
                { _id: "second-id", path: "second.md", _conflicts: ["2-second"], mtime: 20 },
            ])
        );

        await expect(fixture.operations.scanStartupIssues()).resolves.toBe(true);

        expect(fixture.askInPopup).toHaveBeenCalledWith(
            "conflicting-detected-on-safety",
            expect.stringContaining("Some files have been left conflicted!"),
            expect.any(Function)
        );
        expect(fixture.log).toHaveBeenCalledWith("Conflicted: first.md");
        expect(fixture.log).toHaveBeenCalledWith("Conflicted: second.md");
        expect(fixture.log).not.toHaveBeenCalledWith("Conflicted: ordinary.md");

        const popupAction = fixture.askInPopup.mock.calls[0]?.[2] as (anchor: HTMLAnchorElement) => void;
        const addEventListener = vi.fn();
        const anchor = { text: "", addEventListener } as unknown as HTMLAnchorElement;
        popupAction(anchor);

        expect(anchor.text).toBe("HERE");
        expect(addEventListener).toHaveBeenCalledWith("click", expect.any(Function));

        const clickHandler = addEventListener.mock.calls[0]?.[1] as () => void;
        clickHandler();
        await vi.waitFor(() =>
            expect(fixture.askSelectString).toHaveBeenCalledWith("File to resolve conflict", ["second.md", "first.md"])
        );
    });
});

describe("unresolved conflict count", () => {
    function createCountFixture(findAllDocsImpl: () => AsyncGenerator<unknown>, databaseReady = true) {
        const owner = new InjectableConflictService(createServiceContext());
        const database = {
            getDBEntry: vi.fn(async () => false),
            findAllDocs: findAllDocsImpl,
        };
        const fixture = createOperations(["2-right"], {
            conflict: owner,
            localDatabase: (() => database) as never,
            database: { isDatabaseReady: () => databaseReady },
        });
        return { ...fixture, owner, database };
    }

    it("counts each scanned path once and ignores absent or empty conflict lists", async () => {
        const fixture = createCountFixture(() =>
            documents([
                { _id: "a-id", path: "a.md", _conflicts: ["2-a"], mtime: 1 },
                { _id: "b-id", path: "b.md", _conflicts: ["2-b"], mtime: 2 },
                { _id: "ordinary-id", path: "ordinary.md", mtime: 3 },
                { _id: "empty-id", path: "empty.md", _conflicts: [], mtime: 3 },
                { _id: "a-id", path: "a.md", _conflicts: ["2-a", "3-a"], mtime: 4 },
            ])
        );

        await expect(fixture.operations.scanStartupIssues()).resolves.toBe(true);
        expect(fixture.owner.unresolvedConflictCount.value).toBe(2);
    });

    it("keeps the count independent of active-file message inspections", async () => {
        const fixture = createCountFixture(() =>
            documents([
                { _id: "a-id", path: "a.md", _conflicts: ["2-a"], mtime: 1 },
                { _id: "b-id", path: "b.md", _conflicts: ["2-b"], mtime: 2 },
            ])
        );
        await fixture.operations.scanStartupIssues();
        expect(fixture.owner.unresolvedConflictCount.value).toBe(2);

        fixture.owner.reportConflictStatus("c.md" as FilePathWithPrefix, true);
        fixture.owner.reportConflictStatus("c.md" as FilePathWithPrefix, true);
        expect(fixture.owner.unresolvedConflictCount.value).toBe(3);

        fixture.getConflictedRevs.mockResolvedValue([]);
        await fixture.operations.refreshConflictState("b.md" as FilePathWithPrefix);
        expect(fixture.owner.unresolvedConflictCount.value).toBe(3);
        fixture.owner.reportConflictStatus("b.md" as FilePathWithPrefix, false);
        expect(fixture.owner.unresolvedConflictCount.value).toBe(2);

        fixture.owner.reportConflictStatus("b.md" as FilePathWithPrefix, true);
        await fixture.operations.refreshConflictState("b.md" as FilePathWithPrefix);
        expect(fixture.owner.unresolvedConflictCount.value).toBe(3);

        fixture.getConflictedRevs.mockRejectedValue(new Error("inspection failed"));
        await fixture.operations.refreshConflictState("a.md" as FilePathWithPrefix);
        expect(fixture.owner.unresolvedConflictCount.value).toBe(3);
    });

    it("applies detections received during the initial scan over the scan result", async () => {
        let releaseScan!: () => void;
        const gate = new Promise<void>((resolve) => {
            releaseScan = resolve;
        });
        let scanReachedGate = false;
        async function* gatedDocuments() {
            yield { _id: "a-id", path: "a.md", _conflicts: ["2-a"], mtime: 1 };
            scanReachedGate = true;
            await gate;
            yield { _id: "b-id", path: "b.md", _conflicts: ["2-b"], mtime: 2 };
        }
        const fixture = createCountFixture(() => gatedDocuments());

        const scanning = fixture.operations.scanStartupIssues();
        await vi.waitFor(() => expect(scanReachedGate).toBe(true));
        expect(fixture.owner.unresolvedConflictCount.value).toBeUndefined();

        fixture.owner.reportConflictStatus("c.md" as FilePathWithPrefix, true);
        expect(fixture.owner.unresolvedConflictCount.value).toBe(1);
        releaseScan();
        await expect(scanning).resolves.toBe(true);

        expect(fixture.owner.unresolvedConflictCount.value).toBe(3);
    });

    it("keeps live detections when a rescan fails", async () => {
        let releaseScan!: () => void;
        const gate = new Promise<void>((resolve) => {
            releaseScan = resolve;
        });
        let scanReachedGate = false;
        let failing = false;
        async function* rescanDocuments() {
            yield { _id: "a-id", path: "a.md", _conflicts: ["2-a"], mtime: 1 };
            if (failing) {
                scanReachedGate = true;
                await gate;
                throw new Error("scan failed");
            }
            yield { _id: "b-id", path: "b.md", _conflicts: ["2-b"], mtime: 2 };
        }
        const fixture = createCountFixture(() => rescanDocuments());

        await fixture.operations.scanStartupIssues();
        expect(fixture.owner.unresolvedConflictCount.value).toBe(2);

        failing = true;
        const rescanning = fixture.operations.scanStartupIssues();
        await vi.waitFor(() => expect(scanReachedGate).toBe(true));
        fixture.owner.reportConflictStatus("c.md" as FilePathWithPrefix, true);
        expect(fixture.owner.unresolvedConflictCount.value).toBe(3);
        releaseScan();
        await expect(rescanning).resolves.toBe(false);

        expect(fixture.owner.unresolvedConflictCount.value).toBe(3);
    });

    it("returns to unknown on reset and shows a newly detected conflict", async () => {
        const fixture = createCountFixture(() =>
            documents([{ _id: "a-id", path: "a.md", _conflicts: ["2-a"], mtime: 1 }])
        );
        await fixture.operations.scanStartupIssues();
        expect(fixture.owner.unresolvedConflictCount.value).toBe(1);

        fixture.owner.resetConflictStatus();
        expect(fixture.owner.unresolvedConflictCount.value).toBeUndefined();

        fixture.owner.reportConflictStatus("new.md" as FilePathWithPrefix, true);
        expect(fixture.owner.unresolvedConflictCount.value).toBe(1);
    });

    it("ignores a refresh that resolves after the database was replaced", async () => {
        const fixture = createCountFixture(() =>
            documents([{ _id: "a-id", path: "a.md", _conflicts: ["2-a"], mtime: 1 }])
        );
        await fixture.operations.scanStartupIssues();
        expect(fixture.owner.unresolvedConflictCount.value).toBe(1);

        let releaseInspection!: (revisions: string[]) => void;
        const inspection = new Promise<string[]>((resolve) => {
            releaseInspection = resolve;
        });
        fixture.getConflictedRevs.mockReturnValueOnce(inspection);
        const refreshing = fixture.operations.refreshConflictState("a.md" as FilePathWithPrefix);
        fixture.owner.resetConflictStatus();
        releaseInspection(["2-late"]);
        await refreshing;

        expect(fixture.owner.unresolvedConflictCount.value).toBeUndefined();
    });

    it("does not inspect the active file while the database is not ready", async () => {
        const fixture = createCountFixture(() => documents([]), false);

        await expect(fixture.operations.getActiveConflictMessages()).resolves.toEqual([]);
        expect(fixture.getConflictedRevs).not.toHaveBeenCalled();
    });
});

function createFeatureHarness(
    createDialogueForContext?: (context: ReturnType<typeof createServiceContext>) => ConflictResolveDialogueFactory
) {
    const context = createServiceContext();
    type FeatureLocalDatabase = {
        getDBEntry: (...args: unknown[]) => Promise<unknown>;
        findAllDocs: (...args: unknown[]) => AsyncGenerator<unknown>;
    };
    const initialLocalDatabase = {
        getDBEntry: vi.fn(async () => false),
        findAllDocs: vi.fn(() => documents([])),
    };
    let activeLocalDatabase: FeatureLocalDatabase = initialLocalDatabase;
    const getLocalDatabase = vi.fn(() => activeLocalDatabase);
    const replaceLocalDatabase = (replacement: FeatureLocalDatabase) => {
        activeLocalDatabase = replacement;
    };
    const database = { isDatabaseReady: () => true } as {
        isDatabaseReady(): boolean;
        readonly localDatabase: ReturnType<typeof getLocalDatabase>;
    };
    Object.defineProperty(database, "localDatabase", { get: getLocalDatabase });
    const handlers = {
        initialise: undefined as undefined | (() => Promise<boolean>),
        onUnload: undefined as undefined | (() => Promise<boolean>),
        scanning: undefined as undefined | (() => Promise<boolean>),
        unresolvedMessages: undefined as undefined | (() => Promise<string[]>),
        resolveByUserInteraction: undefined as
            | undefined
            | ((filename: FilePathWithPrefix, result: diff_result) => Promise<boolean>),
    };
    const getConflictedRevs = vi.fn(async () => ["2-right"]);
    const services = {
        API: {
            addCommand: vi.fn(),
            addLog: vi.fn(),
        },
        UI: {
            confirm: {
                askSelectString: vi.fn(async () => ""),
                askInPopup: vi.fn(),
            },
        },
        databaseEvents: {
            onDatabaseInitialisation: { addHandler: vi.fn() },
            onUnloadDatabase: { addHandler: vi.fn() },
        },
        appLifecycle: {
            getUnresolvedMessages: {
                addHandler: vi.fn((handler: () => Promise<string[]>) => {
                    handlers.unresolvedMessages = handler;
                }),
            },
            onInitialise: {
                addHandler: vi.fn((handler: () => Promise<boolean>) => {
                    handlers.initialise = handler;
                }),
            },
            onScanningStartupIssues: {
                addHandler: vi.fn((handler: () => Promise<boolean>) => {
                    handlers.scanning = handler;
                }),
            },
            onUnload: {
                addHandler: vi.fn((handler: () => Promise<boolean>) => {
                    handlers.onUnload = handler;
                }),
            },
            isSuspended: vi.fn(() => false),
        },
        conflict: Object.assign(new InjectableConflictService(context), {
            resolveByUserInteraction: {
                addHandler: vi.fn(
                    (handler: (filename: FilePathWithPrefix, result: diff_result) => Promise<boolean>) => {
                        handlers.resolveByUserInteraction = handler;
                    }
                ),
            },
            queueCheckFor: vi.fn(async () => undefined),
            ensureAllProcessed: vi.fn(async () => true),
            resolveByDeletingRevision: vi.fn(async () => AUTO_MERGED),
        }),
        replication: {
            replicateUnattendedByEvent: vi.fn(async () => ({ status: "completed" as const })),
        },
        vault: { getActiveFilePath: vi.fn(() => path) },
        path: { getPath: vi.fn((entry: { path: FilePathWithPrefix }) => entry.path) },
        database,
        setting: { currentSettings: vi.fn(() => ({ ...DEFAULT_SETTINGS, syncAfterMerge: false })) },
        context,
    };
    const serviceModules = {
        databaseFileAccess: {
            getConflictedRevs,
            storeWithBaseRevision: vi.fn(async () => "3-combined"),
            storeWithLiveBaseRevision: vi.fn(async () => "3-combined"),
        },
    };
    const createDialogue =
        createDialogueForContext?.(context) ??
        vi.fn(() => ({
            open: vi.fn(),
            waitForResult: vi.fn(async (): Promise<typeof POSTPONED> => POSTPONED),
        }));

    useInteractiveConflictResolutionFeature({ services, serviceModules } as never, createDialogue);
    return {
        context,
        createDialogue,
        getConflictedRevs,
        getLocalDatabase,
        handlers,
        initialLocalDatabase,
        replaceLocalDatabase,
        services,
    };
}

describe("interactive conflict resolution feature composition", () => {
    it("registers lifecycle, command, conflict, and cancellation handlers", async () => {
        const fixture = createFeatureHarness();

        expect(fixture.services.appLifecycle.onScanningStartupIssues.addHandler).toHaveBeenCalledOnce();
        expect(fixture.services.appLifecycle.onInitialise.addHandler).toHaveBeenCalledOnce();
        expect(fixture.services.appLifecycle.getUnresolvedMessages.addHandler).toHaveBeenCalledOnce();
        expect(fixture.services.conflict.resolveByUserInteraction.addHandler).toHaveBeenCalledOnce();
        expect(fixture.services.appLifecycle.onUnload.addHandler).toHaveBeenCalledOnce();
        expect(fixture.getLocalDatabase).not.toHaveBeenCalled();

        await fixture.handlers.initialise?.();
        expect(fixture.services.API.addCommand).toHaveBeenCalledTimes(3);
        expect(fixture.services.API.addCommand).toHaveBeenNthCalledWith(
            1,
            expect.objectContaining({ id: "livesync-checkdoc-conflicted", name: "Resolve if conflicted." })
        );
        expect(fixture.services.API.addCommand).toHaveBeenNthCalledWith(
            2,
            expect.objectContaining({ id: "livesync-conflictcheck", name: "Pick a file to resolve conflict" })
        );
        expect(fixture.services.API.addCommand).toHaveBeenNthCalledWith(
            3,
            expect.objectContaining({ id: "livesync-all-conflictcheck", name: "Resolve all conflicted files" })
        );
    });

    it("invalidates the dialogue without reading the database on cancellation", async () => {
        const fixture = createFeatureHarness();
        const refreshed = vi.fn();
        fixture.context.events.onEvent(EVENT_ON_UNRESOLVED_ERROR, refreshed);
        fixture.context.events.emitEvent(EVENT_CONFLICT_CANCELLED, path);
        expect(refreshed).toHaveBeenCalledOnce();
        expect(fixture.getConflictedRevs).not.toHaveBeenCalled();
        await fixture.handlers.onUnload?.();
        fixture.context.events.emitEvent(EVENT_CONFLICT_CANCELLED, path);
        expect(refreshed).toHaveBeenCalledOnce();
    });

    it("closes the active dialogue and drops waiting dialogues on unload", async () => {
        const dialogues: ControlledDialogue[] = [];
        const fixture = createFeatureHarness((context) => createControlledDialogueFactory(context, dialogues));
        const resolveByUserInteraction = fixture.handlers.resolveByUserInteraction!;

        const active = resolveByUserInteraction(path, conflict);
        await vi.waitFor(() => expect(dialogues).toHaveLength(1));
        const waiting = resolveByUserInteraction("waiting.md" as FilePathWithPrefix, conflict);
        await Promise.resolve();

        fixture.context.events.emitEvent(EVENT_PLUGIN_UNLOADED);
        let completed = false;
        const allResolutions = Promise.all([active, waiting]).then(() => {
            completed = true;
        });
        await new Promise<void>((resolve) => setTimeout(resolve, 25));
        const completedOnUnload = completed;

        if (!completedOnUnload) {
            dialogues[0]?.finish(CANCELLED);
            await new Promise<void>((resolve) => setTimeout(resolve, 0));
            dialogues[1]?.finish(CANCELLED);
            await allResolutions;
        }

        expect(completedOnUnload).toBe(true);
        expect(dialogues).toHaveLength(1);
        expect(fixture.getConflictedRevs).not.toHaveBeenCalled();
        await fixture.handlers.onUnload?.();
    });

    it("rejects a resolution request after unload without opening a dialogue", async () => {
        const dialogues: ControlledDialogue[] = [];
        const fixture = createFeatureHarness((context) => createControlledDialogueFactory(context, dialogues));
        const resolveByUserInteraction = fixture.handlers.resolveByUserInteraction!;

        await fixture.handlers.onUnload?.();
        await expect(resolveByUserInteraction(path, conflict)).resolves.toBe(false);

        expect(dialogues).toHaveLength(0);
        expect(fixture.createDialogue).not.toHaveBeenCalled();
    });

    it("drops a waiting dialogue when its conflict is resolved elsewhere", async () => {
        const dialogues: ControlledDialogue[] = [];
        const fixture = createFeatureHarness((context) => createControlledDialogueFactory(context, dialogues));
        const resolveByUserInteraction = fixture.handlers.resolveByUserInteraction!;
        const waitingPath = "resolved-while-waiting.md" as FilePathWithPrefix;

        const active = resolveByUserInteraction(path, conflict);
        await vi.waitFor(() => expect(dialogues).toHaveLength(1));
        const waiting = resolveByUserInteraction(waitingPath, conflict);
        await Promise.resolve();

        fixture.context.events.emitEvent(EVENT_CONFLICT_CANCELLED, waitingPath);
        dialogues[0].finish(CANCELLED);
        let completed = false;
        const allResolutions = Promise.all([active, waiting]).then(() => {
            completed = true;
        });
        await new Promise<void>((resolve) => setTimeout(resolve, 25));
        const completedWithoutOpening = completed;

        if (!completedWithoutOpening) {
            dialogues[1]?.finish(CANCELLED);
            await allResolutions;
        }

        expect(completedWithoutOpening).toBe(true);
        expect(dialogues).toHaveLength(1);
        await fixture.handlers.onUnload?.();
    });

    it("does not wait for database conflicts before the database is ready", async () => {
        const fixture = createFeatureHarness();
        const ready = vi.spyOn(fixture.services.database, "isDatabaseReady").mockReturnValue(false);
        await expect(fixture.handlers.unresolvedMessages?.()).resolves.toEqual([]);
        expect(fixture.getConflictedRevs).not.toHaveBeenCalled();
        ready.mockReturnValue(true);
        await fixture.handlers.unresolvedMessages?.();
        expect(fixture.getConflictedRevs).toHaveBeenCalledOnce();
    });

    it("uses the replacement local database for operations after a reset", async () => {
        const fixture = createFeatureHarness();
        const replacementLocalDatabase = {
            getDBEntry: vi.fn(async () => false),
            findAllDocs: vi.fn(() => documents([])),
        };

        await fixture.handlers.scanning?.();
        fixture.replaceLocalDatabase(replacementLocalDatabase);
        await fixture.handlers.scanning?.();

        expect(fixture.initialLocalDatabase.findAllDocs).toHaveBeenCalledOnce();
        expect(replacementLocalDatabase.findAllDocs).toHaveBeenCalledOnce();
        expect(fixture.getLocalDatabase).toHaveBeenCalledTimes(2);
    });

    it("routes registered command callbacks to conflict operations", async () => {
        const fixture = createFeatureHarness();
        await fixture.handlers.initialise?.();
        const commands = fixture.services.API.addCommand.mock.calls.map(
            ([command]) => command as Record<string, unknown>
        );

        (commands[0].editorCallback as (editor: unknown, view: unknown) => void)({}, { file: { path } });
        await vi.waitFor(() => expect(fixture.services.conflict.ensureAllProcessed).toHaveBeenCalledOnce());
        await (commands[1].callback as () => Promise<void>)();
        await (commands[2].callback as () => Promise<void>)();

        expect(fixture.services.conflict.queueCheckFor).toHaveBeenCalledWith(path);
        expect(fixture.getLocalDatabase).toHaveBeenCalledTimes(2);
    });

    it("reads the host's current sync setting after a composed resolution", async () => {
        const fixture = createFeatureHarness(() => () => ({
            open: vi.fn(),
            waitForResult: vi.fn(async (): Promise<MergeDialogResult> => "2-right"),
        }));
        fixture.replaceLocalDatabase({
            getDBEntry: vi.fn(async () => ({ _rev: "2-left", _conflicts: ["2-right"] })),
            findAllDocs: vi.fn(() => documents([])),
        });
        fixture.services.setting.currentSettings.mockReturnValue({
            ...DEFAULT_SETTINGS,
            syncAfterMerge: true,
        });

        await fixture.handlers.resolveByUserInteraction?.(path, conflict);

        expect(fixture.services.setting.currentSettings).toHaveBeenCalledOnce();
        expect(fixture.services.replication.replicateUnattendedByEvent).toHaveBeenCalledOnce();
    });

    it("does nothing when the editor command has no active file", async () => {
        const fixture = createFeatureHarness();
        await fixture.handlers.initialise?.();
        const command = fixture.services.API.addCommand.mock.calls[0]?.[0] as {
            editorCallback: (editor: unknown, view: { file: null }) => void;
        };

        command.editorCallback({}, { file: null });
        await Promise.resolve();

        expect(fixture.services.conflict.queueCheckFor).not.toHaveBeenCalled();
        expect(fixture.services.conflict.ensureAllProcessed).not.toHaveBeenCalled();
        expect(fixture.createDialogue).not.toHaveBeenCalled();
    });

    it("reports a failed startup scan without escaping the lifecycle handler", async () => {
        const fixture = createFeatureHarness();
        async function* failedDocuments() {
            throw new Error("database unavailable");
        }
        fixture.replaceLocalDatabase({
            getDBEntry: vi.fn(async () => false),
            findAllDocs: vi.fn(() => failedDocuments()),
        });

        await expect(fixture.handlers.scanning?.()).resolves.toBe(false);
        expect(fixture.services.API.addLog).toHaveBeenCalled();
    });
});
