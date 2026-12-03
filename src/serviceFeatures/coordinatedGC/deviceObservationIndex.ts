import type { FileReflectionProvenanceStoreFactory } from "@/serviceModules/FileReflectionProvenance";
import {
    canHaveMetadataReferences,
    checkCancellation,
    isObservedChunkList,
    readLocalRevisionReferences,
    revisionGeneration,
    type LocalObservationChange,
    type LocalObservationSource,
} from "./localObservations";

export type LocalObservationSequence = string | number;

export type LocalBranchAnchor = { id: string; rev: string };
type SelectedReferences = { rev: string; chunkIds: readonly string[] };

type LocalObservationPage = {
    results: readonly LocalObservationChange[];
    last_seq: LocalObservationSequence;
};

export type LocalObservationPageSource = LocalObservationSource & {
    readChanges(since: LocalObservationSequence, limit: number): Promise<LocalObservationPage>;
};

const PAGE_SIZE = 32;
const CHECKPOINT_KEY = "checkpoint";
const CURRENT_ANCHOR_PREFIX = "current:";
const CURRENT_ANCHOR_END = "current;";
const LEGACY_DOCUMENT_KEY_PREFIX = "document:";

function isSequence(value: unknown): value is LocalObservationSequence {
    return typeof value === "string"
        ? value.length > 0
        : typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

function validatePage(page: LocalObservationPage, since: LocalObservationSequence): void {
    if (!Array.isArray(page?.results) || page.results.length > PAGE_SIZE || !isSequence(page.last_seq)) {
        throw new Error("Invalid local changes page for observation preparation");
    }
    if (page.results.length > 0 && page.last_seq === since) {
        throw new Error("Local changes page contains results without advancing the cursor");
    }
    for (const row of page.results) {
        if (
            typeof row?.id !== "string" ||
            row.id.length === 0 ||
            !Array.isArray(row.changes) ||
            row.changes.length === 0 ||
            row.changes.some((leaf: LocalObservationChange["changes"][number]) => revisionGeneration(leaf?.rev) === 0)
        ) {
            throw new Error("Invalid row in local changes page");
        }
    }
}

type LegacyDocumentObservation = {
    kind?: string;
    revisions?: readonly { rev: string; chunkIds?: readonly string[] }[];
};

/** Store one processed prefix and positive evidence for current provenance, scoped to the physical database. */
export function openDeviceObservationIndex(databaseId: string, stores: FileReflectionProvenanceStoreFactory) {
    if (!databaseId) {
        throw new Error("Local observation preparation requires a database instance ID");
    }
    // Escape the namespace separator so one database ID cannot enclose another's range.
    const databaseKey = encodeURIComponent(databaseId).replace(/-/g, "%2D");
    const store = stores.openSimpleStore<LocalObservationSequence | SelectedReferences>(
        `gc-device-observations-v2-${databaseKey}`
    );
    const legacy = stores.openSimpleStore<LocalObservationSequence | LegacyDocumentObservation>(
        `gc-device-observations-v1-${databaseKey}`
    );
    let currentKeys: Promise<Map<string, string | undefined>> | undefined;

    function selectionKey(id: string): string {
        return CURRENT_ANCHOR_PREFIX + JSON.stringify(id);
    }

    function readCurrentKeys(): Promise<Map<string, string | undefined>> {
        return (currentKeys ??= (async () => {
            const selected = new Map<string, string | undefined>();
            let after: string | undefined;
            while (true) {
                const limit = PAGE_SIZE + (after === undefined ? 0 : 1);
                const keys = await store.keys(after ?? CURRENT_ANCHOR_PREFIX, CURRENT_ANCHOR_END, limit);
                if (
                    keys.length > limit ||
                    (after !== undefined && keys[0] !== after) ||
                    keys.some(
                        (key, index) => !key.startsWith(CURRENT_ANCHOR_PREFIX) || (index > 0 && key <= keys[index - 1])
                    )
                ) {
                    throw new Error("Invalid current anchor record page");
                }
                for (const key of keys) {
                    selected.set(key, undefined);
                }
                if (keys.length < limit) {
                    return selected;
                }
                after = keys[keys.length - 1];
            }
        })().catch((error) => {
            currentKeys = undefined;
            throw error;
        }));
    }

    async function readSelection(key: string, signal?: AbortSignal): Promise<SelectedReferences | undefined> {
        checkCancellation(signal);
        const selected = await store.get(key);
        checkCancellation(signal);
        if (
            typeof selected === "object" &&
            selected !== null &&
            revisionGeneration(selected.rev) > 0 &&
            isObservedChunkList(selected.chunkIds)
        ) {
            return selected;
        }
    }

    async function readLegacyReferences(id: string, rev: string, signal?: AbortSignal) {
        const old = await legacy.get(LEGACY_DOCUMENT_KEY_PREFIX + id);
        checkCancellation(signal);
        if (typeof old === "object" && old?.kind === "metadata" && Array.isArray(old.revisions)) {
            const known = old.revisions.find((item) => item?.rev === rev)?.chunkIds;
            if (isObservedChunkList(known)) {
                return known;
            }
        }
    }

    async function readCachedRevisionReferences(
        id: string,
        rev: string,
        signal?: AbortSignal
    ): Promise<readonly string[] | undefined> {
        checkCancellation(signal);
        if (!canHaveMetadataReferences(id)) {
            return;
        }
        const selected = await readSelection(selectionKey(id), signal);
        return selected?.rev === rev ? selected.chunkIds : await readLegacyReferences(id, rev, signal);
    }

    async function readRevisionReferences(
        source: LocalObservationSource,
        id: string,
        rev: string,
        signal?: AbortSignal
    ): Promise<readonly string[] | undefined> {
        return (
            (await readCachedRevisionReferences(id, rev, signal)) ??
            (await readLocalRevisionReferences(source, id, rev, signal))
        );
    }

    async function recordCurrentAnchors(
        source: LocalObservationSource,
        anchors: AsyncIterable<LocalBranchAnchor>,
        signal?: AbortSignal
    ): Promise<void> {
        const current = await readCurrentKeys();
        const selected = new Set<string>();
        for await (const { id, rev } of anchors) {
            checkCancellation(signal);
            if (!canHaveMetadataReferences(id)) {
                continue;
            }
            const key = selectionKey(id);
            if (current.get(key) !== rev) {
                const stored = current.has(key) ? await readSelection(key, signal) : undefined;
                if (stored?.rev !== rev) {
                    const chunkIds =
                        (await readLegacyReferences(id, rev, signal)) ??
                        (await readLocalRevisionReferences(source, id, rev, signal));
                    checkCancellation(signal);
                    if (chunkIds === undefined) {
                        continue;
                    }
                    await store.set(key, { rev, chunkIds });
                }
                current.set(key, rev);
            }
            selected.add(key);
        }
        // Only a completed provenance read can retire anchors no longer in the selection.
        for (const key of current.keys()) {
            checkCancellation(signal);
            if (!selected.has(key)) {
                await store.delete(key);
                current.delete(key);
            }
        }
        checkCancellation(signal);
    }

    return {
        async readCheckpoint(): Promise<LocalObservationSequence | undefined> {
            // The v1 writer finished a stronger check before advancing its cursor.
            const cursor = (await store.get(CHECKPOINT_KEY)) ?? (await legacy.get(CHECKPOINT_KEY));
            if (cursor === undefined) {
                return;
            }
            if (!isSequence(cursor)) {
                throw new Error("Invalid local observation checkpoint");
            }
            return cursor;
        },
        async preparePage(
            source: LocalObservationPageSource,
            since: LocalObservationSequence,
            record?: () => Promise<void>,
            signal?: AbortSignal
        ): Promise<{ through: LocalObservationSequence; more: boolean }> {
            checkCancellation(signal);
            const page = await source.readChanges(since, PAGE_SIZE);
            checkCancellation(signal);
            validatePage(page, since);
            await record?.();
            checkCancellation(signal);
            if (page.last_seq !== since) {
                await store.set(CHECKPOINT_KEY, page.last_seq);
            }
            return { through: page.last_seq, more: page.results.length === PAGE_SIZE };
        },
        readCachedRevisionReferences,
        readRevisionReferences,
        recordCurrentAnchors,
    };
}
