import {
    DOCID_JOURNAL_SYNC_PARAMETERS,
    EntryTypes,
    IDPrefixes,
    SYNCINFO_ID,
    VERSIONING_DOCID,
} from "@vrtmrz/livesync-commonlib/compat/common/types";
import { CHeader } from "@vrtmrz/livesync-commonlib/compat/common/models/fileaccess.const";
import { isChunk } from "@vrtmrz/livesync-commonlib/compat/common/typeUtils";
import { isNotFoundError } from "@vrtmrz/livesync-commonlib/compat/common/utils.doc";
import { isDeviceAgreementControlDocument } from "@vrtmrz/livesync-commonlib/replication";
import { isPathProbablyObfuscated } from "octagonal-wheels/encryption/obfuscatePath";

export type LocalObservationChange = {
    id: string;
    changes: readonly { rev: string }[];
    deleted?: boolean;
};

type ExactGetOptions = { rev: string; revs_info?: boolean };

export type LocalObservationSource = {
    get(id: string, options: ExactGetOptions): Promise<unknown>;
};

type ExactDocument = Record<string, unknown> & { _id: string; _rev: string };
type RevisionAvailability = "available" | "missing";

export type LocalRevisionReferenceObservation =
    | { kind: "metadata"; chunkIds: readonly string[] }
    | { kind: "non-content" };

const NON_CONTENT_IDS = new Set<string>([VERSIONING_DOCID, SYNCINFO_ID, DOCID_JOURNAL_SYNC_PARAMETERS]);
const NON_CONTENT_TYPES = new Set<unknown>([
    EntryTypes.CHUNK_PACK,
    EntryTypes.VERSION_INFO,
    EntryTypes.SYNC_INFO,
    EntryTypes.SYNC_PARAMETERS,
    EntryTypes.MILESTONE_INFO,
    EntryTypes.NODE_INFO,
]);
const METADATA_TYPES_WITH_CHILDREN = new Set<unknown>([
    undefined,
    EntryTypes.NOTE_LEGACY,
    EntryTypes.NOTE_BINARY,
    EntryTypes.NOTE_PLAIN,
    EntryTypes.INTERNAL_FILE,
]);
const TOMBSTONE_FIELDS = new Set(["_id", "_rev", "_deleted", "_revisions", "_revs_info"]);
// These Commonlib envelope markers are absent from its decoded local documents.
const ENCRYPTED_METADATA_PREFIX = "/\\:";
const ENCRYPTED_EDEN_FIELDS = ["h:++encrypted", "h:++encrypted-hkdf"];

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isChunkId(value: unknown): value is string {
    return typeof value === "string" && value.length > CHeader.length && isChunk(value);
}

export function isObservedChunkList(value: unknown): value is readonly string[] {
    return Array.isArray(value) && value.every(isChunkId);
}

export function revisionGeneration(rev: unknown): number {
    const match = typeof rev === "string" && /^([1-9]\d*)-\S+$/.exec(rev);
    const generation = match ? Number(match[1]) : 0;
    return Number.isSafeInteger(generation) ? generation : 0;
}

export function checkCancellation(signal?: AbortSignal): void {
    if (signal?.aborted) {
        throw signal.reason ?? new DOMException("Local observation cancelled", "AbortError");
    }
}

async function getExactDocument(
    source: LocalObservationSource,
    id: string,
    options: ExactGetOptions,
    signal?: AbortSignal
): Promise<ExactDocument> {
    checkCancellation(signal);
    let document: unknown;
    try {
        document = await source.get(id, options);
    } finally {
        checkCancellation(signal);
    }
    return requireExactDocument(document, id, options.rev);
}

function requireExactDocument(document: unknown, id: string, rev: string): ExactDocument {
    if (!isRecord(document) || document._id !== id || document._rev !== rev) {
        throw new Error("The read did not return the requested document revision");
    }
    if (document._deleted !== undefined && typeof document._deleted !== "boolean") {
        throw new Error("The local document has an invalid deletion marker");
    }
    return document as ExactDocument;
}

function recordAncestry(document: ExactDocument, ancestry: Map<string, RevisionAvailability>): void {
    const history: readonly unknown[] = Array.isArray(document._revs_info) ? document._revs_info : [];
    const head = history[0];
    const generation = revisionGeneration(document._rev);
    if (!isRecord(head) || head.rev !== document._rev || head.status !== "available") {
        throw new Error("The local Metadata leaf has no verified revision history");
    }
    for (const [offset, entry] of history.entries()) {
        if (
            !isRecord(entry) ||
            typeof entry.rev !== "string" ||
            offset >= generation ||
            revisionGeneration(entry.rev) !== generation - offset ||
            (entry.status !== "available" && entry.status !== "missing")
        ) {
            throw new Error("The local Metadata leaf has invalid revision history");
        }
        // A later leaf can report compaction of the same shared ancestor.
        ancestry.set(entry.rev, entry.status);
    }
}

/** Check the exact local branch, including ancestor IDs whose bodies have been compacted. */
export async function isLocalRevisionDescendant(
    source: LocalObservationSource,
    id: string,
    ancestor: string,
    descendant: string
): Promise<boolean | undefined> {
    const olderGeneration = revisionGeneration(ancestor);
    const newerGeneration = revisionGeneration(descendant);
    if (!olderGeneration || !newerGeneration) return;
    if (newerGeneration <= olderGeneration) return false;
    try {
        const document = await getExactDocument(source, id, { rev: descendant, revs_info: true });
        const ancestry = new Map<string, RevisionAvailability>();
        recordAncestry(document, ancestry);
        if (ancestry.has(ancestor)) return true;
        // A retained entry at the ancestor's generation identifies a different branch.
        if (newerGeneration - olderGeneration < ancestry.size) return false;
    } catch {
        // The local branch may become readable on a later exchange.
    }
    return undefined;
}

function isBareTombstone(document: ExactDocument): boolean {
    return document._deleted === true && Object.keys(document).every((key) => TOMBSTONE_FIELDS.has(key));
}

function hasUnreadableMetadataBody(document: ExactDocument): boolean {
    const { _id, path, eden } = document;
    if (document.isCorrupted === true || document.e_ === true) {
        return true;
    }
    if (typeof path === "string" && path.startsWith(ENCRYPTED_METADATA_PREFIX)) {
        return true;
    }
    if (_id.startsWith(IDPrefixes.Obfuscated) && typeof path === "string" && isPathProbablyObfuscated(path)) {
        return true;
    }
    return isRecord(eden) && ENCRYPTED_EDEN_FIELDS.some((key) => key in eden);
}

class UnreadableMetadataError extends Error {}

export function canHaveMetadataReferences(id: string): boolean {
    return !isChunk(id) && !id.startsWith("_local/") && !id.startsWith("_design/") && !NON_CONTENT_IDS.has(id);
}

function observeMetadataRevision(document: ExactDocument): readonly string[] | undefined {
    const { type, children, data } = document;
    if (NON_CONTENT_TYPES.has(type) || isDeviceAgreementControlDocument(document)) {
        return undefined;
    }
    if (hasUnreadableMetadataBody(document)) {
        throw new UnreadableMetadataError("The local Metadata revision has no readable body");
    }
    if (METADATA_TYPES_WITH_CHILDREN.has(type) && "children" in document) {
        if (!Array.isArray(children) || !children.every(isChunkId)) {
            throw new UnreadableMetadataError("The local Metadata has invalid Chunk references");
        }
        return [...new Set(children)];
    }
    const inlineBody =
        typeof data === "string" || (Array.isArray(data) && data.every((part) => typeof part === "string"));
    const isLegacy = (type === undefined || type === EntryTypes.NOTE_LEGACY) && children === undefined && inlineBody;
    if (isLegacy || isBareTombstone(document)) {
        return [];
    }
    throw new UnreadableMetadataError("The local document has an unsupported Metadata format");
}

export async function readLocalRevisionReferenceObservation(
    source: LocalObservationSource,
    id: string,
    revision: string,
    signal?: AbortSignal
): Promise<LocalRevisionReferenceObservation> {
    const document = await getExactDocument(source, id, { rev: revision }, signal);
    const chunkIds = observeMetadataRevision(document);
    return chunkIds ? { kind: "metadata", chunkIds } : { kind: "non-content" };
}

/** Extract verified references from an exact Metadata body already decoded by the database adapter. */
export function observedRevisionChunkIds(document: unknown, id: string, rev: string): readonly string[] | undefined {
    return observeMetadataRevision(requireExactDocument(document, id, rev));
}

export async function readLocalRevisionReferences(
    source: LocalObservationSource,
    id: string,
    revision: string,
    signal?: AbortSignal
): Promise<readonly string[] | undefined> {
    if (!canHaveMetadataReferences(id)) {
        return;
    }
    try {
        const observation = await readLocalRevisionReferenceObservation(source, id, revision, signal);
        return observation.kind === "metadata" ? observation.chunkIds : undefined;
    } catch (error) {
        checkCancellation(signal);
        if (error instanceof UnreadableMetadataError || (isRecord(error) && isNotFoundError(error))) {
            return;
        }
        throw error;
    }
}
