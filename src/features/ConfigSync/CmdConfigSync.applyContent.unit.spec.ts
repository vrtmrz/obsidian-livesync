import { describe, expect, expectTypeOf, it, vi } from "vitest";

const { openPicker, jsonResult } = vi.hoisted(() => ({
    openPicker: vi.fn(),
    jsonResult: vi.fn<() => string | undefined>(),
}));

vi.mock("@/deps.ts", async () => ({
    addIcon: vi.fn(),
    diff_match_patch: (await import("diff-match-patch")).default,
    normalizePath: vi.fn((path: string) => path),
    parseYaml: vi.fn(),
    Platform: {},
}));
vi.mock("./PluginDialogModal.ts", () => ({
    PluginDialogModal: class PluginDialogModal {},
}));
vi.mock("@/features/HiddenFileCommon/JsonResolveModal.ts", () => ({
    JsonResolveModal: class {
        constructor(
            _app: unknown,
            _path: string,
            _docs: unknown,
            private finish: (keep: undefined, result?: string) => void
        ) {}
        open() {
            this.finish(undefined, jsonResult());
        }
    },
}));
vi.mock("@/modules/features/InteractiveConflictResolving/ConflictResolveModal.ts", () => ({
    ConflictResolveModal: class {
        open = openPicker;
        async waitForResult() {
            return CANCELLED;
        }
    },
}));
vi.mock("@/features/LiveSyncCommands.ts", () => ({
    LiveSyncCommands: class LiveSyncCommands {
        core!: { services: unknown };
        get services() {
            return this.core.services;
        }
    },
}));
vi.mock("@/common/types.ts", () => ({
    ICXHeader: "ix:",
    PERIODIC_PLUGIN_SWEEP: 60,
}));
vi.mock("@/common/utils.ts", () => ({
    cancelTask: vi.fn(),
    EVEN: Symbol("even"),
    isCustomisationSyncMetadata: vi.fn(),
    isPluginMetadata: vi.fn(),
    scheduleTask: vi.fn(),
}));
vi.mock("@/common/PeriodicProcessor.ts", () => ({
    PeriodicProcessor: class PeriodicProcessor {},
}));
vi.mock("@/common/events.ts", () => ({
    EVENT_REQUEST_OPEN_PLUGIN_SYNC_DIALOG: "open-plugin-sync",
    eventHub: {
        onEvent: vi.fn(),
    },
}));
vi.mock("@/common/translation", () => ({
    $msg: vi.fn((message: string) => message),
}));
vi.mock("@/features/HiddenFileCommon/obsidianCommunityPlugins.ts", () => ({
    getObsidianCommunityPluginManager: vi.fn(),
}));

import {
    CANCELLED,
    LOG_LEVEL_NOTICE,
    LOG_LEVEL_VERBOSE,
    type DocumentID,
    type FilePathWithPrefix,
    type LoadedEntry,
} from "@vrtmrz/livesync-commonlib/compat/common/types";
import { readHiddenFileContent, readHiddenFileContentAsString } from "@/features/HiddenFileCommon/hiddenFileContent";
import { ConfigSync, type PluginDataExDisplayV2 } from "./CmdConfigSync";

const BASE_DIR = ".obsidian";
const DEVICE_NAME = "test-device";
const STAT = { mtime: 123456, ctime: 123000 };

type ApplyFile = {
    filename: string;
    datatype: "newnote" | "plain";
    data: string[];
    mtime: number;
    ctime: number;
};

function makeApplyFile(datatype: ApplyFile["datatype"], data: string[]): ApplyFile {
    return {
        filename: "plugins/example/data.json",
        datatype,
        data,
        mtime: STAT.mtime,
        ctime: STAT.ctime,
    };
}

function setup(file: ApplyFile, currentText = "before", currentBinary = new ArrayBuffer(0)) {
    const path = `${BASE_DIR}/${file.filename}`;
    const events: string[] = [];
    const storageAccess = {
        ensureDir: vi.fn(async (_path: string) => {
            events.push("ensure");
        }),
        readHiddenFileText: vi.fn(async (_path: string) => {
            events.push("read-text");
            return currentText;
        }),
        readHiddenFileBinary: vi.fn(async (_path: string) => {
            events.push("read-binary");
            return currentBinary;
        }),
        writeHiddenFileAuto: vi.fn(
            async (_path: string, _content: string | ArrayBuffer, _stat?: { mtime: number; ctime: number }) => {
                events.push("write");
                return true;
            }
        ),
    };
    const storeCustomisationFileV2 = vi.fn(async (_path: string, _term: string) => {
        events.push("store");
        return true;
    });
    const log = vi.fn();
    const configSync = Object.create(ConfigSync.prototype) as ConfigSync;
    Object.assign(configSync, {
        core: {
            services: {
                API: { getSystemConfigDir: () => BASE_DIR },
                setting: { getDeviceAndVaultName: () => DEVICE_NAME },
                appLifecycle: { askRestart: vi.fn() },
            },
            storageAccess,
        },
        _log: log,
        storeCustomisationFileV2,
    });
    const data = {
        displayName: "Example plug-in",
        name: "example",
        files: [file],
    } as unknown as PluginDataExDisplayV2;
    return { configSync, data, events, log, path, storageAccess, storeCustomisationFileV2 };
}

async function displayItem(configSync: ConfigSync, path: FilePathWithPrefix, content: string) {
    const display = configSync.createPluginDataFromV2(path);
    const file = await configSync.createPluginDataExFileV2(path, {
        _id: `${path}` as DocumentID,
        _rev: "2-binder",
        path,
        type: "plain",
        datatype: "plain",
        children: [],
        eden: {},
        size: content.length,
        ctime: 0,
        data: [`header\u200b\n\u200c${btoa(content)}`],
        mtime: 1,
    });
    if (!display || !file) throw new Error("Missing member");
    await display.setFile(file);
    return display;
}

const changedInputs = [
    {
        kind: "text",
        file: makeApplyFile("plain", ["replacement text"]),
        currentText: "previous text",
        expectedText: "replacement text",
    },
    {
        kind: "binary",
        file: makeApplyFile("newnote", ["AQID"]),
        currentBinary: new Uint8Array([9]).buffer,
        expectedBytes: [1, 2, 3],
    },
] as const;

const unchangedInputs = [
    {
        kind: "text",
        file: makeApplyFile("plain", ["unchanged text"]),
        currentText: "unchanged text",
    },
    {
        kind: "binary",
        file: makeApplyFile("newnote", ["AQID"]),
        currentBinary: new Uint8Array([1, 2, 3]).buffer,
    },
] as const;

describe("legacy Customisation Sync binders", () => {
    it.each([undefined, "", '{"merged":true}'])(
        "applies the JSON dialogue result %j for the single member",
        async (result) => {
            const fixture = setup(makeApplyFile("plain", []));
            const item = (term: string) => ({
                documentPath: `ix:${term}/CONFIG/app.json.md` as FilePathWithPrefix,
                category: "CONFIG",
                name: "app.json",
                term,
                mtime: 1,
                files: [{ filename: "app.json", data: [btoa(JSON.stringify({ term }))], mtime: 1, size: 16 }],
            });
            const local = item("Local");
            const peer = item("Peer");
            Object.assign(fixture.configSync, {
                localDatabase: {
                    getDBEntry: vi.fn(async (path: string) => ({
                        path,
                        data: JSON.stringify(path === local.documentPath ? local : peer),
                    })),
                },
                storeCustomizationFiles: vi.fn(),
                updatePluginList: vi.fn(),
            });
            jsonResult.mockReset().mockReturnValue(result);
            await expect(fixture.configSync.compareUsingDisplayData(local, peer)).resolves.toBe(result !== undefined);
            expect(jsonResult).toHaveBeenCalledOnce();
            const writes = fixture.storageAccess.writeHiddenFileAuto.mock.calls;
            if (result === undefined) {
                expect(writes).toHaveLength(0);
            } else {
                expect(writes).toHaveLength(1);
                const [path, content] = writes[0];
                expect(path).toBe(".obsidian/app.json");
                expect(typeof content === "string" ? content : new TextDecoder().decode(content)).toBe(
                    result || '{"term":"Local"}'
                );
            }
        }
    );
});

describe("ConfigSync V2 content application", () => {
    it("reads the member bytes from a plain binder and keeps its revision for the comparison dialogue", async () => {
        const { configSync } = setup(makeApplyFile("plain", []));
        const path = "ix:Local/SNIPPET/theme.css%theme.css" as FilePathWithPrefix;
        const display = await displayItem(configSync, path, "SGVsbG8=");
        const member = display.files[0];
        expectTypeOf(member).not.toMatchTypeOf<LoadedEntry>();
        expect(member).toMatchObject({ _id: path, _rev: "2-binder", datatype: "newnote" });
        expect(member).not.toHaveProperty("type");
        expect(readHiddenFileContentAsString(member)).toBe("SGVsbG8=");
        expect(readHiddenFileContentAsString({ datatype: "plain", data: ["文字", "列"] })).toBe("文字列");
        expect(readHiddenFileContent(member)).toEqual(new TextEncoder().encode("SGVsbG8=").buffer);
    });

    it.each(["THEME", "PLUGIN_MAIN", "PLUGIN_ETC"])(
        "keeps a %s item with only one visible member out of the file picker",
        async (category) => {
            const { configSync, storageAccess } = setup(makeApplyFile("plain", []));
            const local = await displayItem(
                configSync,
                `ix:Local/${category}/example%styles.css` as FilePathWithPrefix,
                "blue"
            );
            const peer = await displayItem(
                configSync,
                `ix:Peer/${category}/example%styles.css` as FilePathWithPrefix,
                "orange"
            );
            openPicker.mockClear();
            await expect(configSync.compareUsingDisplayData(local, peer)).resolves.toBe(false);
            expect(openPicker).not.toHaveBeenCalled();
            expect(storageAccess.writeHiddenFileAuto).not.toHaveBeenCalled();
        }
    );

    it("finishes a cancelled snippet comparison without a storage write", async () => {
        const { configSync, storageAccess } = setup(makeApplyFile("plain", []));
        const local = await displayItem(
            configSync,
            "ix:Local/SNIPPET/theme.css%theme.css" as FilePathWithPrefix,
            "blue"
        );
        const peer = await displayItem(
            configSync,
            "ix:Peer/SNIPPET/theme.css%theme.css" as FilePathWithPrefix,
            "orange"
        );
        openPicker.mockClear();
        await expect(configSync.compareUsingDisplayData(local, peer)).resolves.toBe(false);
        expect(openPicker).toHaveBeenCalledOnce();
        expect(storageAccess.writeHiddenFileAuto).not.toHaveBeenCalled();
    });

    it("reports a refused write without storing a successful application", async () => {
        const fixture = setup(makeApplyFile("plain", ["peer"]));
        fixture.storageAccess.writeHiddenFileAuto.mockResolvedValueOnce(false);
        await expect(fixture.configSync.applyDataV2(fixture.data)).resolves.toBe(false);
        expect(fixture.storeCustomisationFileV2).not.toHaveBeenCalled();
    });
    it.each(changedInputs)("writes changed $kind content, then stores it", async (input) => {
        const fixture = setup(
            input.file,
            input.kind === "text" ? input.currentText : undefined,
            input.kind === "binary" ? input.currentBinary : undefined
        );

        await expect(fixture.configSync.applyDataV2(fixture.data)).resolves.toBe(true);

        expect(fixture.storageAccess.ensureDir).toHaveBeenCalledWith(fixture.path);
        expect(fixture.storageAccess.writeHiddenFileAuto).toHaveBeenCalledOnce();
        expect(fixture.storageAccess.writeHiddenFileAuto).toHaveBeenCalledWith(
            fixture.path,
            input.kind === "text" ? input.expectedText : expect.any(ArrayBuffer),
            STAT
        );
        if (input.kind === "binary") {
            const written = fixture.storageAccess.writeHiddenFileAuto.mock.calls[0]?.[1];
            expect(written).toBeInstanceOf(ArrayBuffer);
            expect(Array.from(new Uint8Array(written as ArrayBuffer))).toEqual(input.expectedBytes);
        }
        expect(fixture.events).toEqual([
            "ensure",
            input.kind === "text" ? "read-text" : "read-binary",
            "write",
            "store",
        ]);
        expect(fixture.storeCustomisationFileV2).toHaveBeenCalledWith(fixture.path, DEVICE_NAME);
    });

    it("writes the file timestamps captured before reading existing content", async () => {
        const file = makeApplyFile("plain", ["replacement text"]);
        const fixture = setup(file, "previous text");
        fixture.storageAccess.readHiddenFileText.mockImplementation(async () => {
            fixture.events.push("read-text");
            file.mtime = STAT.mtime + 1;
            file.ctime = STAT.ctime + 1;
            return "previous text";
        });

        await expect(fixture.configSync.applyDataV2(fixture.data)).resolves.toBe(true);

        expect(fixture.storageAccess.writeHiddenFileAuto).toHaveBeenCalledWith(fixture.path, "replacement text", STAT);
    });

    it.each(unchangedInputs)("skips writing and storing unchanged $kind content", async (input) => {
        const fixture = setup(
            input.file,
            input.kind === "text" ? input.currentText : undefined,
            input.kind === "binary" ? input.currentBinary : undefined
        );

        await expect(fixture.configSync.applyDataV2(fixture.data)).resolves.toBe(true);

        expect(fixture.storageAccess.writeHiddenFileAuto).not.toHaveBeenCalled();
        expect(fixture.storeCustomisationFileV2).not.toHaveBeenCalled();
        expect(fixture.events).toEqual(["ensure", input.kind === "text" ? "read-text" : "read-binary"]);
        expect(fixture.log).toHaveBeenCalledWith(
            `The file ${input.file.filename} is already up-to-date`,
            LOG_LEVEL_VERBOSE
        );
    });

    it.each([
        { kind: "text", file: makeApplyFile("plain", ["replacement text"]) },
        { kind: "binary", file: makeApplyFile("newnote", ["AQID"]) },
    ])("uses empty $kind content when reading the existing file fails", async ({ kind, file }) => {
        const fixture = setup(file);
        const readError = new Error("Could not read existing content");
        if (kind === "text") {
            fixture.storageAccess.readHiddenFileText.mockRejectedValueOnce(readError);
        } else {
            fixture.storageAccess.readHiddenFileBinary.mockRejectedValueOnce(readError);
        }

        await expect(fixture.configSync.applyDataV2(fixture.data)).resolves.toBe(true);

        expect(fixture.storageAccess.writeHiddenFileAuto).toHaveBeenCalledOnce();
        expect(fixture.storeCustomisationFileV2).toHaveBeenCalledWith(fixture.path, DEVICE_NAME);
        expect(fixture.log).toHaveBeenCalledWith(`Could not read the file ${file.filename}`, LOG_LEVEL_VERBOSE);
        expect(fixture.log).toHaveBeenCalledWith(readError, LOG_LEVEL_VERBOSE);
    });

    it("awaits the write before storing the applied content", async () => {
        const file = makeApplyFile("plain", ["replacement text"]);
        const fixture = setup(file, "previous text");
        let finishWrite!: () => void;
        let signalWriteStarted!: () => void;
        const writeGate = new Promise<void>((resolve) => {
            finishWrite = resolve;
        });
        const writeStarted = new Promise<void>((resolve) => {
            signalWriteStarted = resolve;
        });
        fixture.storageAccess.writeHiddenFileAuto.mockImplementation(async () => {
            fixture.events.push("write-start");
            signalWriteStarted();
            await writeGate;
            fixture.events.push("write-finished");
            return true;
        });

        const applying = fixture.configSync.applyDataV2(fixture.data);
        await writeStarted;
        expect(fixture.storeCustomisationFileV2).not.toHaveBeenCalled();

        finishWrite();
        await expect(applying).resolves.toBe(true);
        expect(fixture.events.slice(-3)).toEqual(["write-start", "write-finished", "store"]);
    });

    it("returns false after a write failure and does not store the file", async () => {
        const fixture = setup(makeApplyFile("plain", ["replacement text"]), "previous text");
        const writeError = new Error("Write failed");
        fixture.storageAccess.writeHiddenFileAuto.mockRejectedValueOnce(writeError);

        await expect(fixture.configSync.applyDataV2(fixture.data)).resolves.toBe(false);

        expect(fixture.storeCustomisationFileV2).not.toHaveBeenCalled();
        expect(fixture.log).toHaveBeenCalledWith("Applying Example plug-in.. Failed", LOG_LEVEL_NOTICE);
        expect(fixture.log).toHaveBeenCalledWith(writeError, LOG_LEVEL_VERBOSE);
    });
});
