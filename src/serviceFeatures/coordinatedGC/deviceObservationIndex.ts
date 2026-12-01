import { isObjectDifferent } from "@vrtmrz/livesync-commonlib/compat/common/utils";
import type { FileReflectionProvenanceStoreFactory } from "@/serviceModules/FileReflectionProvenance";
import {
    readLocalDocumentObservation,
    type LocalDocumentObservation,
    type LocalObservationChange,
    type LocalObservationSource,
} from "./localObservations";

export type LocalObservationSequence = string | number;

type LocalObservationPage = {
    results: readonly LocalObservationChange[];
    last_seq: LocalObservationSequence;
};

export type LocalObservationPageSource = LocalObservationSource & {
    readChanges(since: LocalObservationSequence, limit: number): Promise<LocalObservationPage>;
};

export type DeviceObservationIndex = {
    readCheckpoint(): Promise<LocalObservationSequence | undefined>;
    readDocument(id: string): Promise<LocalDocumentObservation | undefined>;
    listDocumentIds(after?: string): Promise<string[]>;
    preparePage(
        source: LocalObservationPageSource,
        since: LocalObservationSequence,
        signal?: AbortSignal
    ): Promise<{ through: LocalObservationSequence; more: boolean }>;
};

const PAGE_SIZE = 32;
const STORE_KIND = "gc-device-observations-v1";
const CHECKPOINT_KEY = "checkpoint";
const DOCUMENT_KEY_PREFIX = "document:";

function isSequence(value: unknown): value is LocalObservationSequence {
    return typeof value === "string"
        ? value.length > 0
        : typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

function requireActivePreparation(signal?: AbortSignal): void {
    if (signal?.aborted) {
        throw new DOMException("Local observation preparation cancelled", "AbortError");
    }
}

function validatePage(page: LocalObservationPage, since: LocalObservationSequence): void {
    if (!Array.isArray(page?.results) || page.results.length > PAGE_SIZE || !isSequence(page.last_seq)) {
        throw new Error("Invalid local changes page for observation preparation");
    }
    if (page.results.length > 0 && page.last_seq === since) {
        throw new Error("Local changes page contains results without advancing the cursor");
    }
}

/**
 * Bind preparation to the immutable ID of its local Pouch database. Use a single
 * sequential writer and resume from the stored checkpoint, or from zero initially.
 *
 * The checkpoint certifies that every row returned through that cursor was processed.
 * Records from an interrupted page may be ahead of it. Each record is positive
 * evidence of exact reads at an observation time. The index provides neither a
 * database snapshot nor proof of absence for unlisted IDs.
 */
export function openDeviceObservationIndex(
    databaseId: string,
    stores: FileReflectionProvenanceStoreFactory
): DeviceObservationIndex {
    if (!databaseId) {
        throw new Error("Local observation preparation requires a database instance ID");
    }
    // Escape the namespace separator so one database ID cannot enclose another's range.
    const namespace = `${STORE_KIND}-${encodeURIComponent(databaseId).replace(/-/g, "%2D")}`;
    const store = stores.openSimpleStore<LocalObservationSequence | LocalDocumentObservation>(namespace);

    async function readDocument(id: string): Promise<LocalDocumentObservation | undefined> {
        const observation = await store.get(DOCUMENT_KEY_PREFIX + id);
        if (observation === undefined) {
            return undefined;
        }
        if (
            typeof observation !== "object" ||
            observation === null ||
            (observation.kind !== "metadata" && observation.kind !== "chunk")
        ) {
            throw new Error("Invalid stored document observation");
        }
        return observation;
    }

    async function preparePage(
        source: LocalObservationPageSource,
        since: LocalObservationSequence,
        signal?: AbortSignal
    ) {
        requireActivePreparation(signal);
        const page = await source.readChanges(since, PAGE_SIZE);
        validatePage(page, since);

        for (const change of page.results) {
            requireActivePreparation(signal);
            if (typeof change?.id !== "string" || change.id.length === 0) {
                throw new Error("Invalid document ID in local changes page");
            }
            const key = DOCUMENT_KEY_PREFIX + change.id;
            const previous = await readDocument(change.id);
            requireActivePreparation(signal);
            const observation = await readLocalDocumentObservation(source, change, previous, signal);
            requireActivePreparation(signal);

            if (observation === undefined || (observation.kind === "chunk" && observation.revisions.length === 0)) {
                if (previous !== undefined) {
                    await store.delete(key);
                }
            } else if (isObjectDifferent(previous, observation)) {
                await store.set(key, observation);
            }
        }

        requireActivePreparation(signal);
        if (page.last_seq !== since) {
            await store.set(CHECKPOINT_KEY, page.last_seq);
        }
        return { through: page.last_seq, more: page.results.length === PAGE_SIZE };
    }

    return {
        async readCheckpoint() {
            const cursor = await store.get(CHECKPOINT_KEY);
            if (cursor === undefined) {
                return undefined;
            }
            if (!isSequence(cursor)) {
                throw new Error("Invalid local observation checkpoint");
            }
            return cursor;
        },
        readDocument,
        async listDocumentIds(after) {
            const from = DOCUMENT_KEY_PREFIX + (after ?? "");
            const keys = await store.keys(from, undefined, PAGE_SIZE + 1);
            return keys
                .filter((key) => key.startsWith(DOCUMENT_KEY_PREFIX) && (after === undefined || key !== from))
                .slice(0, PAGE_SIZE)
                .map((key) => key.slice(DOCUMENT_KEY_PREFIX.length));
        },
        preparePage,
    };
}
