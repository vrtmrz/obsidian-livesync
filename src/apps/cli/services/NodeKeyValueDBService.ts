import { LOG_LEVEL_NOTICE, LOG_LEVEL_VERBOSE } from "@vrtmrz/livesync-commonlib/compat/common/logger";
import type { KeyValueDatabase } from "@vrtmrz/livesync-commonlib/compat/interfaces/KeyValueDatabase";
import type { IKeyValueDBService } from "@vrtmrz/livesync-commonlib/compat/services/base/IService";
import type { ServiceContext } from "@vrtmrz/livesync-commonlib/context";
import { ServiceBase } from "@vrtmrz/livesync-commonlib/compat/services/base/ServiceBase";
import type { InjectableAppLifecycleService } from "@vrtmrz/livesync-commonlib/compat/services/implements/injectable/InjectableAppLifecycleService";
import type { InjectableDatabaseEventService } from "@vrtmrz/livesync-commonlib/compat/services/implements/injectable/InjectableDatabaseEventService";
import type { IVaultService } from "@vrtmrz/livesync-commonlib/compat/services/base/IService";
import type { SimpleStore } from "octagonal-wheels/databases/SimpleStoreBase";
import { createInstanceLogFunction } from "@vrtmrz/livesync-commonlib/compat/services/lib/logUtils";
import { fs as nodeFs, path as nodePath } from "@vrtmrz/livesync-commonlib/node";
import {
    createReplicationResultQueueStore,
    isReplicationResultQueueKey,
    type ReplicationResultQueueBacking,
    type ReplicationResultQueueStore,
} from "@vrtmrz/livesync-commonlib/replication";
import { Sha256 } from "@aws-crypto/sha256-js";
import { readOptionalFile } from "@/apps/cli/runtimeState";
import type { ValueBatchOperation } from "@vrtmrz/value-store";
import { createSqliteFileValueStore, type SqliteValueStore } from "@vrtmrz/value-store/node-sqlite";

const NODE_KV_TYPED_KEY = "__nodeKvType";
const NODE_KV_VALUES_KEY = "values";

type SerializableContainer =
    | {
          [NODE_KV_TYPED_KEY]: "Set";
          [NODE_KV_VALUES_KEY]: unknown[];
      }
    | {
          [NODE_KV_TYPED_KEY]: "Uint8Array";
          [NODE_KV_VALUES_KEY]: number[];
      }
    | {
          [NODE_KV_TYPED_KEY]: "ArrayBuffer";
          [NODE_KV_VALUES_KEY]: number[];
      };

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === "object" && value !== null;
}

function serializeForNodeKV(value: unknown): unknown {
    if (value instanceof Set) {
        return {
            [NODE_KV_TYPED_KEY]: "Set",
            [NODE_KV_VALUES_KEY]: [...value].map((entry) => serializeForNodeKV(entry)),
        } satisfies SerializableContainer;
    }
    if (value instanceof Uint8Array) {
        return {
            [NODE_KV_TYPED_KEY]: "Uint8Array",
            [NODE_KV_VALUES_KEY]: Array.from(value),
        } satisfies SerializableContainer;
    }
    if (value instanceof ArrayBuffer) {
        return {
            [NODE_KV_TYPED_KEY]: "ArrayBuffer",
            [NODE_KV_VALUES_KEY]: Array.from(new Uint8Array(value)),
        } satisfies SerializableContainer;
    }
    if (Array.isArray(value)) {
        return value.map((entry) => serializeForNodeKV(entry));
    }
    if (isRecord(value)) {
        return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, serializeForNodeKV(v)]));
    }
    return value;
}

function deserializeFromNodeKV(value: unknown): unknown {
    if (Array.isArray(value)) {
        return value.map((entry) => deserializeFromNodeKV(entry));
    }
    if (!isRecord(value)) {
        return value;
    }

    const taggedType = value[NODE_KV_TYPED_KEY];
    const taggedValues = value[NODE_KV_VALUES_KEY];
    if (taggedType === "Set" && Array.isArray(taggedValues)) {
        return new Set(taggedValues.map((entry) => deserializeFromNodeKV(entry)));
    }
    if (taggedType === "Uint8Array" && Array.isArray(taggedValues)) {
        return Uint8Array.from(taggedValues);
    }
    if (taggedType === "ArrayBuffer" && Array.isArray(taggedValues)) {
        return Uint8Array.from(taggedValues).buffer;
    }

    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, deserializeFromNodeKV(v)]));
}

function asKeyString(key: unknown): string {
    if (typeof key === "string") {
        return key;
    }
    const serialised = JSON.stringify(key);
    if (typeof serialised !== "string") {
        throw new TypeError("The IndexedDB key could not be serialised");
    }
    return serialised;
}

// Entries live in a SQLite database beside the old JSON file, one row per key, so a change writes that entry rather
// than the whole store. The JSON file held every key and was rewritten on every change; in a Vault of 22,000 notes it
// reached 34 MB, and processing replicated files wrote it about twice a second. Values keep the JSON file's encoding
// (serializeForNodeKV), and an existing JSON file is imported once when the SQLite database does not exist yet.
const SQLITE_NAMESPACE = "keyvalue-db";
const IMPORTED_SUFFIX = ".imported";
// Written in the transaction that imports the JSON file, so an import interrupted before the file was renamed is
// finished by renaming it, without copying its values over newer ones.
const IMPORT_RECEIPT_KEY = "node-kv-json-import-receipt";
// Distinct from a SHA-256 receipt. An empty SQLite store may have been emptied deliberately.
const INITIALISED_WITHOUT_IMPORT = "no-import";
// The files which hold a scope's key-value state: the SQLite database, and a JSON file which has not been imported
// because that scope has not been opened since.
export const NODE_KV_STATE_FILE = /^keyvalue-db\.(sqlite(-wal|-shm)?|json)$/;

function sha256Hex(value: string): string {
    const hash = new Sha256();
    hash.update(new TextEncoder().encode(value));
    return Array.from(hash.digestSync(), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

function sqlitePathFor(jsonPath: string): string {
    return jsonPath.replace(/\.json$/, "") + ".sqlite";
}

function encodeValue(value: unknown): string | undefined {
    // JSON.stringify returns undefined for undefined (and functions): the JSON file dropped such entries when it was
    // written, so they are deleted here.
    const encoded: string | undefined = JSON.stringify(serializeForNodeKV(value));
    return encoded;
}

class NodeSqliteKeyValueDatabase implements KeyValueDatabase {
    private readonly jsonPath: string;
    private readonly sqlitePath: string;
    // Created on first use, so a handle released at unload reopens its store if it is used again.
    private storeInstance: SqliteValueStore | undefined;
    // The store gives no ordering between concurrent calls, while callers here may set a key without awaiting and read
    // it straight after (as the in-memory Map allowed). Operations therefore run one at a time, in call order.
    private queue: Promise<unknown> = Promise.resolve();
    private readonly ready: Promise<void>;
    private resultQueue: ReplicationResultQueueStore<unknown, unknown, unknown> | undefined;

    constructor(jsonPath: string) {
        this.jsonPath = jsonPath;
        this.sqlitePath = sqlitePathFor(jsonPath);
        nodeFs.mkdirSync(nodePath.dirname(this.sqlitePath), { recursive: true });
        this.ready = this.importLegacyJson();
        // Operations report a failed import; this only stops it being reported as unhandled when none follow.
        this.ready.catch(() => undefined);
    }

    private get store(): SqliteValueStore {
        this.storeInstance ??= createSqliteFileValueStore({
            filePath: this.sqlitePath,
            prefix: "",
            namespace: SQLITE_NAMESPACE,
        });
        return this.storeInstance;
    }

    // Imports keyvalue-db.json into a database which holds nothing yet, then renames it. The values and a receipt
    // naming the file's contents are committed in one transaction: when an earlier run committed them and stopped
    // before the rename, this run only renames the file. A failed import leaves the JSON file in place and fails the
    // store's operations; the next open checks the receipt again.
    private async importLegacyJson(): Promise<void> {
        const contents = readOptionalFile(this.jsonPath);
        const imported = await this.store.getValue(IMPORT_RECEIPT_KEY);
        if (imported !== null) {
            // Only finish a previously committed import of these exact contents.
            if (contents === undefined || imported !== sha256Hex(contents)) return;
        } else if (contents === undefined || (await this.store.listKeys({ limit: 1 })).length > 0) {
            // Remember the decision even after the last ordinary key is deleted.
            await this.store.writeBatch([
                { type: "setValue", key: IMPORT_RECEIPT_KEY, value: INITIALISED_WITHOUT_IMPORT, ifAbsent: true },
            ]);
            return;
        } else {
            await this.commitLegacyJson(contents);
        }
        nodeFs.renameSync(this.jsonPath, this.jsonPath + IMPORTED_SUFFIX);
    }

    private async commitLegacyJson(contents: string): Promise<void> {
        const loaded: unknown = JSON.parse(contents);
        if (!isRecord(loaded) || Array.isArray(loaded)) throw new Error("Invalid Node key-value database");
        // The file already holds encoded values, so they are stored as they are.
        const operations: ValueBatchOperation[] = [];
        for (const [key, value] of Object.entries(loaded)) {
            const encoded = JSON.stringify(value) as string | undefined;
            if (encoded !== undefined) operations.push({ type: "setValue", key, value: encoded });
        }
        operations.push({ type: "setValue", key: IMPORT_RECEIPT_KEY, value: sha256Hex(contents) });
        await this.store.writeBatch(operations);
    }

    // Resolves once an existing JSON file has been imported; rejects, leaving that file untouched, when it can't be.
    async whenReady(): Promise<void> {
        await this.ready;
    }

    private run<R>(operation: () => Promise<R>): Promise<R> {
        const result = this.queue.then(() => this.ready).then(operation);
        this.queue = result.catch(() => undefined);
        return result;
    }

    async get<T>(key: IDBValidKey): Promise<T> {
        return this.run(async () => {
            const stored = await this.store.getValue(asKeyString(key));
            return (stored === null ? undefined : deserializeFromNodeKV(JSON.parse(stored))) as T;
        });
    }

    async set<T>(key: IDBValidKey, value: T): Promise<IDBValidKey> {
        return this.run(async () => {
            const encoded = encodeValue(value);
            if (encoded === undefined) await this.store.delete(asKeyString(key));
            else await this.store.setValue(asKeyString(key), encoded);
            return key;
        });
    }

    async del(key: IDBValidKey): Promise<void> {
        return this.run(() => this.store.delete(asKeyString(key)));
    }

    async clear(): Promise<void> {
        return this.run(() => this.clearEntries(false));
    }

    private async clearEntries(keepQueue: boolean): Promise<void> {
        const keys = await this.store.listKeys();
        await this.store.writeBatch(
            keys
                .filter((key) => key !== IMPORT_RECEIPT_KEY && !(keepQueue && isReplicationResultQueueKey(key)))
                .map((key) => ({ type: "delete", key }))
        );
    }

    private isIDBKeyRangeLike(value: unknown): value is { lower?: IDBValidKey; upper?: IDBValidKey } {
        return typeof value === "object" && value !== null && ("lower" in value || "upper" in value);
    }

    private keyBounds(query?: IDBValidKey | IDBKeyRange) {
        if (query === undefined) return {};
        if (!this.isIDBKeyRangeLike(query)) {
            const exactValue: unknown = query;
            const exact = String(exactValue);
            return { lower: exact, upper: exact };
        }
        return {
            ...(query.lower !== undefined ? { lower: String(query.lower) } : {}),
            ...(query.upper !== undefined ? { upper: String(query.upper) } : {}),
        };
    }

    async keys(query?: IDBValidKey | IDBKeyRange, count?: number): Promise<IDBValidKey[]> {
        return this.run(async () => {
            // At most one internal key can occupy a place in this page.
            const limit = count !== undefined && count > 0 && count < Number.MAX_SAFE_INTEGER ? count + 1 : count;
            const keys = await this.store.listKeys({
                ...this.keyBounds(query),
                ...(limit === undefined ? {} : { limit }),
            });
            const visible = keys.filter((key) => key !== IMPORT_RECEIPT_KEY);
            return count === undefined ? visible : visible.slice(0, count);
        });
    }

    // Commonlib's row store for the replication result queue, over this database: each queue item is its own entry,
    // and a batch of changes is one transaction. Rows use the same value encoding as every other entry.
    get replicationResultQueue(): ReplicationResultQueueStore<unknown, unknown, unknown> {
        this.resultQueue ??= createReplicationResultQueueStore({
            read: (key) => this.get(key),
            listKeys: (prefix) => this.run(() => this.store.listKeys({ prefix })),
            writeBatch: (operations) =>
                this.run(() =>
                    this.store.writeBatch(
                        operations.map((operation): ValueBatchOperation => {
                            if (operation.kind === "delete") return { type: "delete", key: operation.key };
                            const value = encodeValue(operation.value);
                            if (value === undefined) throw new TypeError("A replication result row has no value");
                            return { type: "setValue", key: operation.key, value };
                        })
                    )
                ),
        } satisfies ReplicationResultQueueBacking);
        return this.resultQueue;
    }

    // Removes the database and any JSON file not imported yet. A database reset keeps the file and empties it instead
    // (clearExceptReplicationResults).
    async destroy(): Promise<void> {
        await this.release();
        for (const filePath of [this.sqlitePath, `${this.sqlitePath}-wal`, `${this.sqlitePath}-shm`, this.jsonPath]) {
            nodeFs.rmSync(filePath, { force: true });
        }
    }

    // Removes every entry except the replication result queue, which belongs to the database being replaced until
    // that replacement has succeeded. The processor discards the queue then; if the replacement fails, the queue is
    // still there for the database which remains. A JSON file which was not imported goes too.
    async clearExceptReplicationResults(): Promise<void> {
        return this.run(async () => {
            await this.clearEntries(true);
            nodeFs.rmSync(this.jsonPath, { force: true });
        });
    }

    // Every write is committed when it resolves, so closing only waits for the queued operations. The store closes its
    // connection itself when idle, and later operations reopen it.
    async close(): Promise<void> {
        await this.run(async () => undefined).catch(() => undefined);
    }

    // Disposes the store after the queued operations. The store shares one connection per file across the process
    // and keeps it while any store for that file is undisposed, so a handle that is never released keeps reading a
    // database file that has since been removed.
    async release(): Promise<void> {
        // Queued without waiting for the import, so a handle whose import failed is still disposed.
        const disposed = this.queue.then(async () => {
            const store = this.storeInstance;
            this.storeInstance = undefined;
            await store?.dispose();
        });
        this.queue = disposed.catch(() => undefined);
        await this.queue;
    }
}

export interface NodeKeyValueDBDependencies<T extends ServiceContext = ServiceContext> {
    databaseEvents: InjectableDatabaseEventService<T>;
    vault: IVaultService;
    appLifecycle: InjectableAppLifecycleService<T>;
}

export class NodeKeyValueDBService<T extends ServiceContext = ServiceContext>
    extends ServiceBase<T>
    implements IKeyValueDBService
{
    private _kvDB: NodeSqliteKeyValueDatabase | undefined;
    private _simpleStore: SimpleStore<unknown> | undefined;
    private filePath: string | (() => string);
    private openedFilePath: string | undefined;
    private _log = createInstanceLogFunction("NodeKeyValueDBService");

    get simpleStore() {
        if (!this._simpleStore) {
            throw new Error("SimpleStore is not initialized yet");
        }
        return this._simpleStore;
    }

    get kvDB() {
        if (!this._kvDB) {
            throw new Error("KeyValueDB is not initialized yet");
        }
        return this._kvDB;
    }

    /** The replication result queue of the selected database and Vault. Throws while the database is not open. */
    get replicationResultQueue() {
        return this.kvDB.replicationResultQueue;
    }

    constructor(context: T, dependencies: NodeKeyValueDBDependencies<T>, filePath: string | (() => string)) {
        super(context);
        this.filePath = filePath;

        dependencies.databaseEvents.onResetDatabase.addHandler(this._everyOnResetDatabase.bind(this));
        dependencies.appLifecycle.onSettingLoaded.addHandler(this._everyOnloadAfterLoadSettings.bind(this));
        dependencies.appLifecycle.onUnload.addHandler(this._onUnload.bind(this));
        dependencies.databaseEvents.onDatabaseInitialisation.addHandler(this._everyOnInitializeDatabase.bind(this));
        dependencies.databaseEvents.onUnloadDatabase.addHandler(this._onOtherDatabaseUnload.bind(this));
        dependencies.databaseEvents.onCloseDatabase.addHandler(this._onOtherDatabaseClose.bind(this));
    }

    private async openKeyValueDB(): Promise<boolean> {
        try {
            const filePath = typeof this.filePath === "string" ? this.filePath : this.filePath();
            if (this._kvDB && this.openedFilePath === filePath) return true;
            await this._kvDB?.release();
            this._kvDB = undefined;
            this.openedFilePath = undefined;
            const database = new NodeSqliteKeyValueDatabase(filePath);
            try {
                await database.whenReady();
            } catch (ex) {
                await database.release();
                throw ex;
            }
            this._kvDB = database;
            this.openedFilePath = filePath;
            return true;
        } catch (ex) {
            this._log("Failed to open Node key-value database", LOG_LEVEL_NOTICE);
            this._log(ex, LOG_LEVEL_VERBOSE);
            return false;
        }
    }

    private async _everyOnResetDatabase(): Promise<boolean> {
        try {
            if (!(await this.openKeyValueDB())) return false;
            await this._kvDB?.clearExceptReplicationResults();
            return true;
        } catch (ex) {
            this._log("Failed to reset Node key-value database", LOG_LEVEL_NOTICE);
            this._log(ex, LOG_LEVEL_VERBOSE);
            return false;
        }
    }

    private async _onUnload(): Promise<boolean> {
        await this._kvDB?.release();
        return true;
    }

    private async _onOtherDatabaseUnload(): Promise<boolean> {
        await this._kvDB?.close();
        return true;
    }

    private async _onOtherDatabaseClose(): Promise<boolean> {
        await this._kvDB?.close();
        return true;
    }

    private _everyOnInitializeDatabase(): Promise<boolean> {
        return this.openKeyValueDB();
    }

    private async _everyOnloadAfterLoadSettings(): Promise<boolean> {
        if (!(await this.openKeyValueDB())) {
            return false;
        }
        this._simpleStore = this.openSimpleStore<unknown>("os");
        return true;
    }

    openSimpleStore<T>(kind: string): SimpleStore<T> {
        // Service modules are composed before onSettingLoaded opens the file-
        // backed database, so handle creation must not touch it. Actual store
        // operations are deliberately fail-fast: the sequential lifecycle opens
        // the database before scans, watchers, or replication start. Waiting here
        // could hang forever after failed initialisation, or deadlock if a future
        // initialisation handler tried to use the store it was waiting to open.
        // Reset is likewise a transient unavailable boundary, not a wait state;
        // callers must avoid store work there because an operation may fail.
        const getDB = () => {
            if (!this._kvDB) {
                throw new Error("KeyValueDB is not initialized yet");
            }
            return this._kvDB;
        };
        const prefix = `${kind}-`;
        return {
            get: async (key: string): Promise<T> => {
                return await getDB().get(`${prefix}${key}`);
            },
            set: async (key: string, value: unknown): Promise<void> => {
                await getDB().set(`${prefix}${key}`, value);
            },
            delete: async (key: string): Promise<void> => {
                await getDB().del(`${prefix}${key}`);
            },
            keys: async (from: string | undefined, to: string | undefined, count?: number): Promise<string[]> => {
                const rawKeys: unknown = await getDB().keys(
                    { lower: `${prefix}${from ?? ""}`, upper: `${prefix}${to ?? "\uffff"}` } as IDBKeyRange,
                    count
                );
                if (!Array.isArray(rawKeys)) {
                    throw new TypeError("The key-value database returned an invalid key list");
                }
                const keyList: unknown[] = rawKeys;
                return keyList
                    .map((key) => String(key))
                    .filter((key) => key.startsWith(prefix))
                    .map((key) => key.substring(prefix.length));
            },
            get db() {
                return Promise.resolve(getDB());
            },
        } satisfies SimpleStore<T>;
    }
}
