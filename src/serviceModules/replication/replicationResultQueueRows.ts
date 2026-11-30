import type {
    ReplicationResultQueueDelta,
    ReplicationResultQueueRow,
    ReplicationResultQueueStore,
} from "@vrtmrz/livesync-commonlib/replication";
import type { EntryDoc } from "@vrtmrz/livesync-commonlib/compat/common/types";
import type PouchDB from "pouchdb-core";
import type { PendingReflectionRecord, RecoveryAttempt, ReflectionSnapshot } from "./PendingReflectionRegistry";

export type QueuedResult = PouchDB.Core.ExistingDocument<EntryDoc>;
type StoredRecoveryAttempt = Pick<RecoveryAttempt, "documentId" | "revision" | "kind">;
type Row = ReplicationResultQueueRow<QueuedResult, PendingReflectionRecord, StoredRecoveryAttempt>;
type Delta = ReplicationResultQueueDelta<QueuedResult, PendingReflectionRecord, StoredRecoveryAttempt>;

/** A host-supplied store which saves each queue item, retained failure, and retry reservation as its own row. */
export type ReplicationResultQueue = ReplicationResultQueueStore<
    QueuedResult,
    PendingReflectionRecord,
    StoredRecoveryAttempt
>;

/** The processor state which the rows represent, in the shape of the former single snapshot. */
export type ReplicationResultQueueState = ReflectionSnapshot & {
    queued: readonly QueuedResult[];
    processing: readonly QueuedResult[];
};

type Occurrence = { readonly id: string; readonly order: number };

/** Marks a row whose last write had an unknown outcome, so the next save writes or deletes it again. */
const UNKNOWN = "?";

function isQueuedResult(value: unknown): value is QueuedResult {
    return (
        typeof value === "object" &&
        value !== null &&
        "_id" in value &&
        typeof value._id === "string" &&
        "_rev" in value &&
        typeof value._rev === "string"
    );
}

/**
 * Saves the replication result queue through a row store by writing only the rows which changed.
 *
 * Each save compares the processor's current state with the rows known to be stored and commits the difference in
 * one batch, so every existing save point keeps its meaning while a completed item costs one row deletion. A
 * document keeps its occurrence ID and order from the moment it is queued until it completes. The caller serialises
 * `restore`, `save`, and `discard`.
 */
export class ReplicationResultQueueRows {
    /** The store whose rows `stored` describes. A different store is read again before it is written. */
    private bound: ReplicationResultQueue | undefined;
    /** Stored row IDs with a fingerprint of the stored row. */
    private stored = new Map<string, string>();
    private readonly occurrences = new WeakMap<QueuedResult, Occurrence>();
    private lastOrder = -1;
    /** Orders of retained failures and retry reservations, which are identified by document rather than by object. */
    private readonly recoveryOrders = new Map<string, number>();
    private lastRecoveryOrder = -1;
    /** Occurrence IDs stay unique across database resets and restarts, so a late completion deletes only its own row. */
    private readonly idPrefix = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;
    private idSequence = 0;

    /**
     * Give a document entering the queue its occurrence ID and its place in the queue's order.
     * A restored document keeps its stored ID, and its stored order where that still follows the previous item.
     */
    admit(doc: QueuedResult): void {
        const restored = this.occurrences.get(doc);
        const order = Math.max(restored?.order ?? 0, this.lastOrder + 1);
        this.lastOrder = order;
        this.occurrences.set(doc, { id: restored?.id ?? `${this.idPrefix}:${this.idSequence++}`, order });
    }

    /** Whether this exact object already holds a place in the queue. */
    isAdmitted(doc: QueuedResult): boolean {
        return this.occurrences.has(doc);
    }

    /**
     * Read the stored rows, migrating a legacy snapshot first, and return them as processor state.
     * Returned documents carry their stored occurrence, which `admit` keeps when they are replayed.
     */
    async restore(store: ReplicationResultQueue): Promise<{
        queued: QueuedResult[];
        processing: QueuedResult[];
        pendingReflections: PendingReflectionRecord[];
        recoveryAttempts: StoredRecoveryAttempt[];
        invalid: number;
    }> {
        const rows = await this.bind(store);
        const state = {
            queued: [] as QueuedResult[],
            processing: [] as QueuedResult[],
            pendingReflections: [] as PendingReflectionRecord[],
            recoveryAttempts: [] as StoredRecoveryAttempt[],
            invalid: 0,
        };
        for (const row of rows) {
            if (row.kind === "queued" || row.kind === "processing") {
                // A row without a document identity cannot be applied; the next save deletes it.
                if (!isQueuedResult(row.payload)) {
                    state.invalid++;
                    continue;
                }
                this.occurrences.set(row.payload, { id: row.id, order: row.order });
                state[row.kind].push(row.payload);
            } else if (row.kind === "pendingReflection") {
                // The recovery state validates these records when it restores them.
                state.pendingReflections.push(row.payload as PendingReflectionRecord);
            } else {
                state.recoveryAttempts.push(row.payload as StoredRecoveryAttempt);
            }
        }
        return state;
    }

    /** Commit the difference between the stored rows and the state read when the write begins. */
    async save<State extends ReplicationResultQueueState>(
        store: ReplicationResultQueue,
        currentState: () => State
    ): Promise<State> {
        if (store !== this.bound) {
            // The host reopened its storage. Reading it again reconciles what is stored with the queue in memory.
            await this.bind(store);
        }
        const delta: Delta[] = [];
        const fingerprints = new Map<string, string>();
        const current = new Set<string>();
        const want = (row: Row, fingerprint: string) => {
            current.add(row.id);
            if (this.stored.get(row.id) !== fingerprint) {
                delta.push({ kind: "upsert", row });
                fingerprints.set(row.id, fingerprint);
            }
        };
        const state = currentState();
        for (const kind of ["processing", "queued"] as const) {
            for (const payload of state[kind]) {
                const occurrence = this.occurrences.get(payload);
                if (!occurrence) throw new Error("A replication result was queued without an occurrence ID.");
                // A document does not change while it is queued, so its kind and order identify the stored row.
                want({ kind, id: occurrence.id, order: occurrence.order, payload }, `${kind}:${occurrence.order}`);
            }
        }
        for (const payload of state.pendingReflections ?? []) {
            const id = `pending:${payload.documentId}`;
            const order = this.recoveryOrder(id);
            want({ kind: "pendingReflection", id, order, payload }, `${order}:${JSON.stringify(payload)}`);
        }
        for (const payload of state.recoveryAttempts ?? []) {
            const id = `attempt:${JSON.stringify([payload.documentId, payload.revision])}`;
            const order = this.recoveryOrder(id);
            want({ kind: "recoveryAttempt", id, order, payload }, `${order}:${JSON.stringify(payload)}`);
        }
        for (const id of this.stored.keys()) {
            if (!current.has(id)) delta.push({ kind: "delete", id });
        }
        for (const id of this.recoveryOrders.keys()) {
            if (!current.has(id)) this.recoveryOrders.delete(id);
        }
        if (delta.length === 0) return state;
        try {
            await store.commit(delta);
        } catch (error) {
            // The batch may or may not have been committed. Rows it would have written are written again if they
            // are still wanted and deleted if they are not; rows it would have deleted are still listed as stored.
            for (const change of delta) {
                if (change.kind === "upsert") this.stored.set(change.row.id, UNKNOWN);
            }
            throw error;
        }
        for (const change of delta) {
            if (change.kind === "upsert") this.stored.set(change.row.id, fingerprints.get(change.row.id)!);
            else this.stored.delete(change.id);
        }
        return state;
    }

    /** Delete every stored row and the legacy snapshot, without reading or replaying them. */
    async discard(store: ReplicationResultQueue): Promise<void> {
        this.bound = undefined;
        await store.discard();
        this.stored = new Map();
        this.bound = store;
    }

    private recoveryOrder(id: string): number {
        let order = this.recoveryOrders.get(id);
        if (order === undefined) {
            order = ++this.lastRecoveryOrder;
            this.recoveryOrders.set(id, order);
        }
        return order;
    }

    private async bind(store: ReplicationResultQueue) {
        this.bound = undefined;
        const rows = await store.load();
        this.stored = new Map();
        for (const row of rows) {
            const queued = row.kind === "queued" || row.kind === "processing";
            this.stored.set(
                row.id,
                queued ? `${row.kind}:${row.order}` : `${row.order}:${JSON.stringify(row.payload)}`
            );
            if (!queued) {
                this.recoveryOrders.set(row.id, row.order);
                this.lastRecoveryOrder = Math.max(this.lastRecoveryOrder, row.order);
            }
        }
        this.bound = store;
        return rows;
    }
}
