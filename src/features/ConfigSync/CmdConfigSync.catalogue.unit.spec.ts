import { afterEach, describe, expect, it, vi } from "vitest";
import { promiseWithResolvers } from "octagonal-wheels/promises";

vi.mock("@/deps.ts", () => ({
    addIcon: vi.fn(),
    diff_match_patch: class DiffMatchPatch {},
    normalizePath: (path: string) => path,
    parseYaml: vi.fn(),
    Platform: {},
}));
vi.mock("./PluginDialogModal.ts", () => ({ PluginDialogModal: class PluginDialogModal {} }));
vi.mock("@/features/HiddenFileCommon/JsonResolveModal.ts", () => ({ JsonResolveModal: class JsonResolveModal {} }));
vi.mock("@/modules/features/InteractiveConflictResolving/ConflictResolveModal.ts", () => ({
    ConflictResolveModal: class ConflictResolveModal {},
}));
vi.mock("@/modules/features/ModuleLog.ts", () => ({ MARK_DONE: "" }));
vi.mock("@/common/utils.ts", () => ({
    cancelTask: vi.fn(),
    EVEN: Symbol("even"),
    isCustomisationSyncMetadata: vi.fn(),
    isPluginMetadata: vi.fn(),
    scheduleTask: vi.fn(),
}));
vi.mock("@/common/PeriodicProcessor.ts", () => ({ PeriodicProcessor: class PeriodicProcessor {} }));
vi.mock("@/common/events.ts", () => ({
    EVENT_REQUEST_OPEN_PLUGIN_SYNC_DIALOG: "open-plugin-sync",
    eventHub: { onEvent: vi.fn() },
}));
vi.mock("@/common/translation", () => ({ $msg: (message: string) => message }));
vi.mock("@/features/HiddenFileCommon/obsidianCommunityPlugins.ts", () => ({ getObsidianCommunityPluginManager: vi.fn() }));

import {
    MODE_AUTOMATIC,
    MODE_PAUSED,
    type DocumentID,
    type FilePath,
    type FilePathWithPrefix,
} from "@vrtmrz/livesync-commonlib/compat/common/types";
import { createOptionalFileSyncDatabase, optionalFileEntry } from "../../../test/fixtures/optionalFileSyncDatabase";
import { ConfigSync, PluginDataExDisplayV2, pluginManifests } from "./CmdConfigSync";

const filenames = ["main.js", "manifest.json", "styles.css"];
const content: Record<string, string> = {
    "main.js": "module.exports = class ExamplePlugin {};",
    "manifest.json": JSON.stringify({ id: "example", name: "Example", version: "1.0.0" }),
    "styles.css": ".example { color: red; }",
};
const fixtureOwners: Awaited<ReturnType<typeof createOptionalFileSyncDatabase>>[] = [];

function deferred() {
    let resolve!: () => void;
    const promise = new Promise<void>((done) => {
        resolve = done;
    });
    return { promise, resolve };
}

async function catalogue() {
    const fixture = await createOptionalFileSyncDatabase();
    fixtureOwners.push(fixture);
    fixture.settings.syncOnlyRegEx = "\\.(?:md|png|pdf)$" as typeof fixture.settings.syncOnlyRegEx;
    const paths = filenames.map((name) => `ix:device/PLUGIN_MAIN/example%${name}` as FilePathWithPrefix);
    for (const [index, path] of paths.entries()) {
        const wireContent = `fixture-header\u200b\n\u200c${btoa(content[filenames[index]])}`;
        await expect(fixture.localDatabase.putDBEntry(optionalFileEntry(path, wireContent))).resolves.toMatchObject({
            ok: true,
        });
    }
    const gates = new Map(paths.map((path) => [path, deferred()]));
    const readEntry = fixture.localDatabase.getDBEntry.bind(fixture.localDatabase);
    vi.spyOn(fixture.localDatabase, "getDBEntry").mockImplementation(async (path, ...args) => {
        await gates.get(path)?.promise;
        return readEntry(path, ...args);
    });
    const written = new Map<string, Buffer>();
    const readFile = (path: string) => {
        const bytes = written.get(path);
        if (!bytes) throw new Error(`Missing file: ${path}`);
        return bytes;
    };
    const configSync = Object.create(ConfigSync.prototype) as ConfigSync;
    Object.assign(configSync, {
        core: {
            localDatabase: fixture.localDatabase,
            settings: fixture.settings,
            services: fixture.services,
            storageAccess: {
                ensureDir: vi.fn(async () => true),
                readHiddenFileText: vi.fn(async (path: string) => readFile(path).toString("utf8")),
                readHiddenFileBinary: vi.fn(async (path: string) => Uint8Array.from(readFile(path)).buffer),
                writeHiddenFileAuto: vi.fn(async (path: string, data: string | ArrayBuffer) => {
                    written.set(path, typeof data === "string" ? Buffer.from(data, "utf8") : Buffer.from(data));
                    return true;
                }),
            },
        },
        pluginList: [],
        pluginListGeneration: 0,
        loadedManifest_mTime: new Map(),
        updatingV2Count: 0,
        pluginScanProcessor: { clearPending: vi.fn(), enqueue: vi.fn() },
        _log: vi.fn(),
        storeCustomisationFileV2: vi.fn(async () => true),
    });
    const updates: Promise<void>[] = [];
    const update = configSync.updatePluginListV2.bind(configSync);
    vi.spyOn(configSync, "updatePluginListV2").mockImplementation((...args) => {
        const promise = update(...args);
        updates.push(promise);
        return promise;
    });
    const release = (order = filenames) => {
        for (const name of order) gates.get(`ix:device/PLUGIN_MAIN/example%${name}` as FilePathWithPrefix)!.resolve();
    };
    return { ...fixture, configSync, updates, paths, release, written };
}

afterEach(async () => {
    vi.restoreAllMocks();
    pluginManifests.clear();
    for (const fixture of fixtureOwners.splice(0)) await fixture.dispose();
});

describe("issue #1271: rebuilding a multi-file Customisation Sync item", () => {
    it.each([
        { order: filenames },
        { order: [...filenames].reverse() },
        { order: ["manifest.json", "main.js", "styles.css"] },
    ])("retains all per-file documents when reads are released as $order", async ({ order }) => {
        const fixture = await catalogue();
        await fixture.configSync.reloadPluginList(false);
        fixture.release(order);
        await Promise.all(fixture.updates);

        const documents = await fixture.database.allDocs({ keys: fixture.paths });
        expect(documents.rows).toHaveLength(3);
        expect(fixture.configSync.pluginList).toHaveLength(1);
        expect(fixture.configSync.pluginList[0].files.map((file) => file.filename).sort()).toEqual(
            filenames.map((name) => `plugins/example/${name}`).sort()
        );
    });

    it("applies all three files after the first reload", async () => {
        const fixture = await catalogue();
        await fixture.configSync.reloadPluginList(false);
        fixture.release();
        await Promise.all(fixture.updates);

        await expect(
            fixture.configSync.applyDataV2(fixture.configSync.pluginList[0] as PluginDataExDisplayV2)
        ).resolves.toBe(true);
        expect([...fixture.written.keys()].sort()).toEqual(
            filenames.map((name) => `.obsidian/plugins/example/${name}`).sort()
        );
        for (const name of filenames)
            expect(fixture.written.get(`.obsidian/plugins/example/${name}`)?.toString("utf8")).toBe(content[name]);
    });

    it("round-trips a V2 member under a multi-component config directory", async () => {
        const fixture = await catalogue();
        fixture.release();
        const configDir = ".settings/obsidian";
        fixture.services.API.getSystemConfigDir = () => configDir;
        const file = `${configDir}/plugins/example/main.js` as FilePath;

        const key = fixture.configSync.filenameWithUnifiedKey(file);
        expect(key).toBe(fixture.paths[0]);
        await fixture.configSync.updatePluginListV2(false, key);
        const [item] = fixture.configSync.pluginList;
        if (!(item instanceof PluginDataExDisplayV2)) throw new Error("No V2 item found");
        await expect(fixture.configSync.applyDataV2(item)).resolves.toBe(true);
        expect(fixture.written.get(file)?.toString("utf8")).toBe(content["main.js"]);
    });

    it("applies every theme member with its own original bytes, including a missing empty file", async () => {
        const fixture = await catalogue();
        const members = {
            "theme.css": Buffer.from("body { color: orange; }"),
            "swatch.png": Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
            "empty.css": Buffer.alloc(0),
        };
        for (const [name, bytes] of Object.entries(members)) {
            const path = `ix:device/THEME/sample%${name}` as FilePathWithPrefix;
            await fixture.localDatabase.putDBEntry(
                optionalFileEntry(path, `header\u200b\n\u200c${bytes.toString("base64")}`)
            );
            await fixture.configSync.updatePluginListV2(false, path);
        }
        const [theme] = fixture.configSync.pluginList;
        await expect(fixture.configSync.applyData(theme)).resolves.toBe(true);
        for (const [name, bytes] of Object.entries(members)) {
            expect(fixture.written.get(`.obsidian/themes/sample/${name}`)).toEqual(bytes);
        }
    });

    it("applies the selected device's saved set while the catalogue still shows only one member", async () => {
        const fixture = await catalogue();
        for (const key of ["ix:other/PLUGIN_MAIN/example%main.js", "ix:device/PLUGIN_MAIN/example-two%main.js"]) {
            await fixture.localDatabase.putDBEntry(
                optionalFileEntry(key as FilePathWithPrefix, "header\u200b\n\u200cYQ==")
            );
        }
        fixture.release();
        await fixture.configSync.updatePluginListV2(false, fixture.paths[0]);
        const [partial] = fixture.configSync.pluginList;
        expect(partial.files).toHaveLength(1);
        await expect(fixture.configSync.applyData(partial)).resolves.toBe(true);
        for (const name of filenames) {
            expect(fixture.written.get(`.obsidian/plugins/example/${name}`)?.toString("utf8")).toBe(content[name]);
        }
        expect(fixture.written.size).toBe(filenames.length);
    });

    it("keeps a percent-named theme out of a different theme's saved set", async () => {
        const { configSync, localDatabase, written } = await catalogue();
        const css = ".obsidian/themes/Slate/theme.css";
        const otherCss = ".obsidian/themes/Slate%Dark/theme.css";
        const readme = ".obsidian/themes/Slate/README.md";
        const source = configSync.filenameWithUnifiedKey(css);
        const other = configSync.filenameWithUnifiedKey(otherCss);
        await localDatabase.putDBEntry(optionalFileEntry(source, `header\u200b\n\u200c${btoa("selected theme")}`));
        await localDatabase.putDBEntry(optionalFileEntry(other, `header\u200b\n\u200c${btoa("other theme")}`));
        await localDatabase.putDBEntry(
            optionalFileEntry(configSync.filenameWithUnifiedKey(readme), `header\u200b\n\u200c${btoa("theme notes")}`)
        );
        const legacy = {
            category: "THEME",
            name: "Slate%Night",
            term: "device",
            mtime: 1,
            files: [{ filename: "themes/Slate%Night/theme.css", data: [btoa("night")], mtime: 1, size: 5 }],
        };
        await localDatabase.putDBEntry(optionalFileEntry("ix:device/THEME/Slate%Night.md", JSON.stringify(legacy)));
        await configSync.updatePluginListV2(false, source);

        await expect(configSync.applyData(configSync.pluginList[0])).resolves.toBe(true);
        expect(written).toEqual(
            new Map([
                [css, Buffer.from("selected theme")],
                [readme, Buffer.from("theme notes")],
            ])
        );
    });

    it("skips a second device's set during application and accepts it once the first has finished", async () => {
        const { configSync, localDatabase, paths, release, written } = await catalogue();
        release();
        await configSync.updatePluginListV2(false, paths[0]);
        const first = configSync.pluginList[0];
        const peerFiles = {
            "example/main.js": "// Second release",
            "example/manifest.json": '{"id":"example","version":"2.0.0"}',
        };
        const otherPlugin = "another/main.js";
        for (const [filename, body] of Object.entries({ ...peerFiles, [otherPlugin]: "// Another plug-in" })) {
            const key = configSync.filenameWithUnifiedKey(`.obsidian/plugins/${filename}`, "peer");
            await localDatabase.putDBEntry(optionalFileEntry(key, `header\u200b\n\u200c${btoa(body)}`));
            await configSync.updatePluginListV2(false, key);
        }
        const peer = configSync.pluginList.find((item) => item.term === "peer" && item.name === "example");
        const other = configSync.pluginList.find((item) => item.name === "another");
        if (!(peer instanceof PluginDataExDisplayV2) || !other) {
            throw new Error("Missing peer plug-in sets");
        }
        const firstWrite = deferred();
        const resume = deferred();
        vi.spyOn(configSync, "storeCustomisationFileV2").mockImplementationOnce(async () => {
            firstWrite.resolve();
            await resume.promise;
            return true;
        });

        const applying = configSync.applyData(first);
        try {
            await firstWrite.promise;
            await expect(configSync.applyDataV2(peer)).resolves.toBe(false);
            expect(configSync.core.storageAccess.writeHiddenFileAuto).toHaveBeenCalledTimes(1);
            await expect(configSync.applyData(other)).resolves.toBe(true);
            expect(written.get(`.obsidian/plugins/${otherPlugin}`)?.toString()).toBe("// Another plug-in");
        } finally {
            resume.resolve();
            await expect(applying).resolves.toBe(true);
        }
        for (const name of filenames) {
            expect(written.get(`.obsidian/plugins/example/${name}`)?.toString()).toBe(content[name]);
        }
        await expect(configSync.applyData(peer)).resolves.toBe(true);
        for (const [name, body] of Object.entries(peerFiles)) {
            expect(written.get(`.obsidian/plugins/${name}`)?.toString()).toBe(body);
        }
    });

    it("keeps the local stylesheet when the selected plug-in no longer supplies it", async () => {
        const fixture = await catalogue();
        fixture.release();
        await fixture.configSync.reloadPluginList(false);
        await Promise.all(fixture.updates);
        const [display] = fixture.configSync.pluginList;
        expect(display.files).toHaveLength(3);

        const remoteStyle = await fixture.localDatabase.getDBEntryMeta(
            "ix:device/PLUGIN_MAIN/example%styles.css" as FilePathWithPrefix
        );
        if (!remoteStyle) throw new Error("Missing source stylesheet");
        await expect(fixture.localDatabase.putRaw({ ...remoteStyle, deleted: true })).resolves.toMatchObject({
            ok: true,
        });
        const dir = ".obsidian/plugins/example";
        const localStyle = ".example { color: blue; }";
        fixture.written.set(`${dir}/styles.css`, Buffer.from(localStyle));
        fixture.written.set(`${dir}/main.js`, Buffer.from("// Older release"));
        fixture.written.set(`${dir}/manifest.json`, Buffer.from('{"version":"0.9.0"}'));

        await expect(fixture.configSync.applyData(display)).resolves.toBe(true);
        expect(fixture.written.get(`${dir}/main.js`)?.toString()).toBe(content["main.js"]);
        expect(fixture.written.get(`${dir}/manifest.json`)?.toString()).toBe(content["manifest.json"]);
        expect(fixture.written.get(`${dir}/styles.css`)?.toString()).toBe(localStyle);
    });

    it("can retry a set when the receiving Vault's local database becomes available again", async () => {
        const { configSync, paths, release, written } = await catalogue();
        release();
        await configSync.updatePluginListV2(false, paths[0]);
        const [item] = configSync.pluginList;
        vi.spyOn(configSync, "localDatabase", "get").mockImplementationOnce(() => {
            throw new Error("Local database is not ready yet.");
        });

        await expect(configSync.applyData(item)).resolves.toBe(false);
        expect(written.size).toBe(0);
        await expect(configSync.applyData(item)).resolves.toBe(true);
        expect(written.get(".obsidian/plugins/example/main.js")?.toString()).toBe(content["main.js"]);
    });

    it("applies a legacy theme binder as a set and stops on a refused write", async () => {
        const fixture = await catalogue();
        const path = "ix:peer/THEME/example.md" as FilePathWithPrefix;
        const contents = { "theme.css": "body { color: blue; }", "manifest.json": '{"name":"example"}' };
        const files = Object.entries(contents).map(([name, body]) => ({
            filename: `themes/example/${name}`,
            data: [btoa(body)],
            mtime: 1,
            size: body.length,
            hash: name,
        }));
        const binder = { category: "THEME", name: "example", term: "peer", mtime: 1, files };
        await fixture.localDatabase.putDBEntry(optionalFileEntry(path, JSON.stringify(binder)));
        const display = await fixture.configSync.loadPluginData(path);
        if (!display) throw new Error("Missing legacy theme");
        const store = vi.spyOn(fixture.configSync, "storeCustomizationFiles").mockResolvedValue(undefined);
        vi.spyOn(fixture.configSync, "updatePluginList").mockResolvedValue(undefined);
        vi.spyOn(fixture.configSync.core.storageAccess, "writeHiddenFileAuto").mockResolvedValueOnce(false);
        await expect(fixture.configSync.applyData(display)).resolves.toBe(false);
        expect(fixture.written.size).toBe(0);
        expect(store).not.toHaveBeenCalled();
        await expect(fixture.configSync.applyData(display)).resolves.toBe(true);
        for (const [name, body] of Object.entries(contents)) {
            expect(fixture.written.get(`.obsidian/themes/example/${name}`)?.toString("utf8")).toBe(body);
        }
    });

    it.each([
        { mode: MODE_PAUSED, changeDuringRead: false },
        { mode: MODE_AUTOMATIC, changeDuringRead: false },
        { mode: MODE_AUTOMATIC, changeDuringRead: true },
    ])("retains a V1 binder excluded from catalogue migration (mode $mode, changed during read: $changeDuringRead)", async ({
        mode,
        changeDuringRead,
    }) => {
        const fixture = await createOptionalFileSyncDatabase();
        fixtureOwners.push(fixture);
        vi.spyOn(ConfigSync.prototype, "onBindFunction").mockImplementation(() => {});
        fixture.settings.usePluginSyncV2 = false;
        const file = ".obsidian/snippets/review.css" as FilePath;
        const css = "body { color: red; }";
        const config = new ConfigSync({
            settings: fixture.settings,
            localDatabase: fixture.localDatabase,
            services: { ...fixture.services, API: { ...fixture.services.API, addRibbonIcon: vi.fn() } },
            storageAccess: {
                statHidden: async () => ({ type: "file", ctime: 1_000, mtime: 2_000, size: css.length }),
                readHiddenFileBinary: async () => new TextEncoder().encode(css).buffer,
            },
        } as unknown as ConstructorParameters<typeof ConfigSync>[0]);
        await expect(config.storeCustomizationFiles(file)).resolves.toMatchObject({ ok: true });
        await config.pluginScanProcessor.waitForIdle();
        const binder = config.filenameToUnifiedKey(file);
        const before = await fixture.database.get(binder);
        fixture.settings.usePluginSyncV2 = true;
        const exclude = () => {
            Object.assign(fixture.settings.pluginSyncExtendedSetting, {
                "SNIPPET/review.css": { key: "SNIPPET/review.css", mode, files: ["snippets/review.css"] },
            });
        };
        const reading = promiseWithResolvers<void>();
        const release = promiseWithResolvers<void>();
        const read = fixture.localDatabase.getDBEntry.bind(fixture.localDatabase);
        if (changeDuringRead) {
            vi.spyOn(fixture.localDatabase, "getDBEntry").mockImplementationOnce(async (...args) => {
                reading.resolve();
                await release.promise;
                return read(...args);
            });
        } else {
            exclude();
        }
        await config.updatePluginList(false);
        try {
            if (changeDuringRead) {
                await reading.promise;
                exclude();
            }
        } finally {
            release.resolve();
            await config.pluginScanProcessor.waitForIdle();
        }

        await expect(fixture.database.get(binder)).resolves.toEqual(before);
        await expect(fixture.localDatabase.getDBEntryMeta(config.filenameWithUnifiedKey(file))).resolves.toBe(false);
    });

    it("retains a default Selective V1 binder when Customisation Sync is disabled during migration", async () => {
        const fixture = await createOptionalFileSyncDatabase();
        fixtureOwners.push(fixture);
        vi.spyOn(ConfigSync.prototype, "onBindFunction").mockImplementation(() => {});
        fixture.settings.usePluginSyncV2 = false;
        const file = ".obsidian/snippets/review.css" as FilePath;
        const css = "body { color: blue; }";
        const config = new ConfigSync({
            settings: fixture.settings,
            localDatabase: fixture.localDatabase,
            services: { ...fixture.services, API: { ...fixture.services.API, addRibbonIcon: vi.fn() } },
            storageAccess: {
                statHidden: async () => ({ type: "file", ctime: 1_000, mtime: 2_000, size: css.length }),
                readHiddenFileBinary: async () => new TextEncoder().encode(css).buffer,
            },
        } as unknown as ConstructorParameters<typeof ConfigSync>[0]);
        await expect(config.storeCustomizationFiles(file)).resolves.toMatchObject({ ok: true });
        await config.pluginScanProcessor.waitForIdle();
        const binder = config.filenameToUnifiedKey(file);
        const before = await fixture.database.get(binder);

        fixture.settings.usePluginSyncV2 = true;
        const reading = promiseWithResolvers<void>();
        const release = promiseWithResolvers<void>();
        const read = fixture.localDatabase.getDBEntry.bind(fixture.localDatabase);
        vi.spyOn(fixture.localDatabase, "getDBEntry").mockImplementationOnce(async (...args) => {
            reading.resolve();
            await release.promise;
            return read(...args);
        });

        await config.updatePluginList(false);
        try {
            await reading.promise;
            fixture.settings.usePluginSync = false;
        } finally {
            release.resolve();
            await config.pluginScanProcessor.waitForIdle();
        }

        await expect(fixture.database.get(binder)).resolves.toEqual(before);
        await expect(fixture.localDatabase.getDBEntryMeta(config.filenameWithUnifiedKey(file))).resolves.toBe(false);
    });

    it("preserves a V1 binder with a case-folded ID when switched to Ignore inside the V2 scan deletion lock", async () => {
        const fixture = await createOptionalFileSyncDatabase();
        fixtureOwners.push(fixture);
        vi.spyOn(ConfigSync.prototype, "onBindFunction").mockImplementation(() => {});
        fixture.settings.handleFilenameCaseSensitive = false;
        fixture.settings.usePluginSyncV2 = true;
        const canonicalPath = "ix:device/CONFIG/appearance.json.md" as FilePathWithPrefix;
        const foldedId = canonicalPath.toLowerCase() as DocumentID;
        const payload = JSON.stringify({
            category: "CONFIG",
            name: "appearance.json",
            term: "device",
            mtime: 1_000,
            files: [{ filename: "appearance.json", data: ['{"theme":"obsidian"}'], mtime: 1_000, size: 20 }],
        });
        await fixture.localDatabase.putDBEntry({
            ...optionalFileEntry(canonicalPath, payload),
            _id: foldedId,
        });
        const before = await fixture.database.get(foldedId);
        const config = new ConfigSync({
            settings: fixture.settings,
            localDatabase: fixture.localDatabase,
            services: { ...fixture.services, API: { ...fixture.services.API, addRibbonIcon: vi.fn() } },
            storageAccess: {},
        } as unknown as ConstructorParameters<typeof ConfigSync>[0]);
        vi.spyOn(config, "scanInternalFiles").mockResolvedValue([]);
        vi.spyOn(config, "updatePluginList").mockResolvedValue();

        const readingMeta = promiseWithResolvers<void>();
        const releaseMeta = promiseWithResolvers<void>();
        const getMeta = fixture.localDatabase.getDBEntryMeta.bind(fixture.localDatabase);
        vi.spyOn(fixture.localDatabase, "getDBEntryMeta").mockImplementationOnce(async (...args) => {
            readingMeta.resolve();
            await releaseMeta.promise;
            return getMeta(...args);
        });

        const scan = config.scanAllConfigFiles(false);
        try {
            await readingMeta.promise;
            fixture.settings.pluginSyncExtendedSetting = {
                "CONFIG/appearance.json": {
                    key: "CONFIG/appearance.json",
                    mode: MODE_PAUSED,
                    files: ["appearance.json"],
                },
            };
        } finally {
            releaseMeta.resolve();
            await scan;
        }

        await expect(fixture.database.get(foldedId)).resolves.toEqual(before);
    });

    it("fills an existing row during a second enumeration", async () => {
        const fixture = await catalogue();
        await fixture.configSync.reloadPluginList(false);
        fixture.release();
        await Promise.all(fixture.updates);
        await fixture.configSync.updatePluginList(false);
        await Promise.all(fixture.updates);

        expect(fixture.configSync.pluginList[0].files.map((file) => file.filename).sort()).toEqual(
            filenames.map((name) => `plugins/example/${name}`).sort()
        );
    });

    it("retains all files when item updates run sequentially", async () => {
        const fixture = await catalogue();
        fixture.release();
        for (const path of fixture.paths) await fixture.configSync.updatePluginListV2(false, path);

        expect(fixture.configSync.pluginList[0].files.map((file) => file.filename).sort()).toEqual(
            filenames.map((name) => `plugins/example/${name}`).sort()
        );
    });

    it("updates a different item while another item's reads are pending", async () => {
        const fixture = await catalogue();
        const otherPath = "ix:device/PLUGIN_MAIN/other%main.js" as FilePathWithPrefix;
        await fixture.localDatabase.putDBEntry(
            optionalFileEntry(otherPath, `fixture-header\u200b\n\u200c${btoa(content["main.js"])}`)
        );
        const pending = fixture.paths.map((path) => fixture.configSync.updatePluginListV2(false, path));
        try {
            await fixture.configSync.updatePluginListV2(false, otherPath);
            expect(fixture.configSync.pluginList.map((entry) => entry.name)).toEqual(["other"]);
            expect(fixture.configSync.updatingV2Count).toBe(3);
        } finally {
            fixture.release();
            await Promise.all(pending);
        }
        expect(fixture.configSync.updatingV2Count).toBe(0);
    });

    it("continues updating an item after an earlier read fails", async () => {
        const fixture = await catalogue();
        fixture.release();
        vi.spyOn(fixture.configSync, "createPluginDataExFileV2").mockRejectedValueOnce(new Error("Read failed"));
        const failed = fixture.configSync.updatePluginListV2(false, fixture.paths[0]);
        const next = fixture.configSync.updatePluginListV2(false, fixture.paths[1]);

        await expect(failed).rejects.toThrow("Read failed");
        await next;
        expect(fixture.configSync.pluginList[0].files.map((file) => file.filename)).toEqual([
            "plugins/example/manifest.json",
        ]);
        expect(fixture.configSync.updatingV2Count).toBe(0);
    });

    it.each(["read", "file update"])("reload discards cached files while an earlier %s is pending", async (phase) => {
        const fixture = await catalogue();
        fixture.release();
        for (const path of fixture.paths) await fixture.configSync.updatePluginListV2(false, path);
        const earlierRead = deferred();
        const freshRead = deferred();
        const entered = deferred();
        const createFile = fixture.configSync.createPluginDataExFileV2.bind(fixture.configSync);
        let reads = 0;
        vi.spyOn(fixture.configSync, "createPluginDataExFileV2").mockImplementation(async (path) => {
            if (reads++ === 0) {
                if (phase === "read") {
                    entered.resolve();
                    await earlierRead.promise;
                }
            } else {
                await freshRead.promise;
            }
            return createFile(path);
        });
        if (phase === "file update") {
            const entry = fixture.configSync.pluginList[0] as PluginDataExDisplayV2;
            const setFile = entry.setFile.bind(entry);
            vi.spyOn(entry, "setFile").mockImplementationOnce(async (file) => {
                entered.resolve();
                await earlierRead.promise;
                await setFile(file);
            });
        }
        const pending = fixture.configSync.updatePluginListV2(false, fixture.paths[0]);
        try {
            await entered.promise;
            for (const path of fixture.paths.slice(1)) await fixture.database.remove(await fixture.database.get(path));
            await fixture.configSync.reloadPluginList(false);
            earlierRead.resolve();
            await pending;
        } finally {
            earlierRead.resolve();
            freshRead.resolve();
            await Promise.all(fixture.updates);
        }
        expect(fixture.configSync.pluginList[0].files.map((file) => file.filename)).toEqual([
            "plugins/example/main.js",
        ]);
    });

    it("clearing the disabled feature prevents pending updates from repopulating the list", async () => {
        const fixture = await catalogue();
        const pending = fixture.paths.map((path) => fixture.configSync.updatePluginListV2(false, path));
        fixture.settings.usePluginSync = false;
        await fixture.configSync.updatePluginList(false);
        fixture.release();
        await Promise.all(pending);

        expect(fixture.configSync.pluginList).toEqual([]);
        expect(fixture.configSync.updatingV2Count).toBe(0);
    });

    it("a superseded enumeration cannot reintroduce a deleted item", async () => {
        const fixture = await catalogue();
        const obsoletePath = "ix:device/PLUGIN_MAIN/obsolete%main.js" as FilePathWithPrefix;
        await fixture.localDatabase.putDBEntry(
            optionalFileEntry(obsoletePath, `fixture-header\u200b\n\u200c${btoa(content["main.js"])}`)
        );
        const enumerate = fixture.localDatabase.findEntries.bind(fixture.localDatabase);
        type EnumeratedEntry = ReturnType<typeof enumerate> extends AsyncGenerator<infer Entry> ? Entry : never;
        const obsoleteDocs: EnumeratedEntry[] = [];
        for await (const doc of enumerate(obsoletePath, `${obsoletePath}\u{10ffff}`, { include_docs: true })) {
            obsoleteDocs.push(doc);
        }
        const entered = deferred();
        const release = deferred();
        let scans = 0;
        vi.spyOn(fixture.localDatabase, "findEntries").mockImplementation((...args) => {
            if (scans++ !== 0) return enumerate(...args);
            return (async function* () {
                entered.resolve();
                await release.promise;
                yield* obsoleteDocs;
            })();
        });
        const pending = fixture.configSync.updatePluginList(false);
        try {
            await entered.promise;
            await fixture.database.remove(await fixture.database.get(obsoletePath));
            await fixture.configSync.reloadPluginList(false);
        } finally {
            release.resolve();
            fixture.release();
            await pending;
            await Promise.all(fixture.updates);
        }

        expect(fixture.configSync.pluginList.map((entry) => entry.name)).toEqual(["example"]);
        expect(fixture.configSync.pluginList[0].files).toHaveLength(3);
        expect(fixture.configSync.updatingV2Count).toBe(0);
    });

    it("computes missing V1 member hashes for display without persisting excluded binders", async () => {
        const fixture = await catalogue();
        fixture.release();
        const v1Path = "ix:device/PLUGIN_MAIN/excluded-v1.md" as FilePathWithPrefix;
        const payload = JSON.stringify({
            category: "PLUGIN_MAIN",
            name: "excluded-v1",
            term: "device",
            mtime: 1000,
            files: [{ filename: "plugins/excluded-v1/main.js", data: ["console.log(1);"], mtime: 1000, size: 15 }],
        });
        await fixture.localDatabase.putDBEntry(optionalFileEntry(v1Path, payload));
        fixture.settings.pluginSyncExtendedSetting = {
            "PLUGIN_MAIN/excluded-v1": {
                key: "PLUGIN_MAIN/excluded-v1",
                mode: MODE_AUTOMATIC,
                files: ["plugins/excluded-v1/main.js"],
            },
        };
        const putSpy = vi.spyOn(fixture.localDatabase, "putDBEntry");

        const loaded = await fixture.configSync.loadPluginData(v1Path);

        expect(loaded).not.toBe(false);
        expect(loaded && loaded.files[0].data[0]).toBeTruthy();
        expect(putSpy).not.toHaveBeenCalled();
    });
});
