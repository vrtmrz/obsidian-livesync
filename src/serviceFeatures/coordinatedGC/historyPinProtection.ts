import type {
    ChunkCandidateOptions,
    ChunkCandidateResult,
    DiagnosticDatabaseSource,
} from "@vrtmrz/livesync-commonlib/diagnostics";
import type { HistoryPin } from "./historyPins";
import { checkCancellation, observedRevisionChunkIds } from "./localObservations";

type Revision = { id: string; rev: string };
type PinProtectionSelection = { suppliedChunkIds: Set<string>; pendingRevisions: Revision[] };
type CollectedPinReferences = { suppliedChunkIds: Set<string>; unresolvedRevisions: Map<string, Revision> };

function revisionKey(id: string, rev: string): string {
    return JSON.stringify([id, rev]);
}

function collectPinReferences(pins: readonly HistoryPin[]): CollectedPinReferences {
    const suppliedChunkIds = new Set<string>();
    const unresolvedRevisions = new Map<string, Revision>();
    const supplied = new Set<string>();
    for (const { anchors } of pins) {
        for (const { id, rev, chunkIds } of anchors) {
            const key = revisionKey(id, rev);
            if (chunkIds !== undefined) {
                for (const chunk of chunkIds) suppliedChunkIds.add(chunk);
                supplied.add(key);
                unresolvedRevisions.delete(key);
            } else if (!supplied.has(key)) {
                unresolvedRevisions.set(key, { id, rev });
            }
        }
    }
    return { suppliedChunkIds, unresolvedRevisions };
}

function excludeParticipantReferences(
    pending: Map<string, Revision>,
    participants: ChunkCandidateOptions["participants"]
): void {
    if (pending.size === 0) {
        return;
    }
    for (const participant of participants ?? []) {
        for (const file of participant.evidence?.files ?? []) {
            for (const revision of [file.anchor, file.agreements?.latest, file.agreements?.previous]) {
                if (revision !== undefined) pending.delete(revisionKey(file.id, revision));
            }
            for (const { revision } of file.revisions ?? []) pending.delete(revisionKey(file.id, revision));
        }
    }
}

/** Select supplied references and unresolved exact revisions without reading any database. */
export function selectPinProtectionReferences(
    pins: readonly HistoryPin[],
    participants?: ChunkCandidateOptions["participants"]
): PinProtectionSelection {
    const { suppliedChunkIds, unresolvedRevisions } = collectPinReferences(pins);
    excludeParticipantReferences(unresolvedRevisions, participants);
    return { suppliedChunkIds, pendingRevisions: [...unresolvedRevisions.values()] };
}

/** Move positive Pin references out of candidate/held lists without changing inspection coverage. */
export function applyPinProtection(
    result: ChunkCandidateResult,
    references: ReadonlySet<string>
): ChunkCandidateResult {
    const retained = [...result.candidates, ...result.held].filter((id) => references.has(id));
    if (!retained.length) return result;
    return {
        ...result,
        protected: [...result.protected, ...retained].sort(),
        candidates: result.candidates.filter((id) => !references.has(id)),
        held: result.held.filter((id) => !references.has(id)),
    };
}

async function ifReadable<T>(read: () => T | Promise<T>, signal?: AbortSignal): Promise<T | undefined> {
    try {
        return await read();
    } catch {
        checkCancellation(signal);
        return undefined;
    }
}

/** Pins add positive references to an existing inspection. Their availability cannot certify coverage. */
export async function protectHistoryPinChunks(
    result: ChunkCandidateResult,
    pins: readonly HistoryPin[],
    source: DiagnosticDatabaseSource,
    readLocal?: ChunkCandidateOptions["readMissingRevisionReferences"],
    signal?: AbortSignal,
    participants?: ChunkCandidateOptions["participants"]
): Promise<ChunkCandidateResult> {
    if (!pins.length || (!result.candidates.length && !result.held.length)) return result;
    checkCancellation(signal);
    const { suppliedChunkIds: needed, pendingRevisions: requests } = selectPinProtectionReferences(pins, participants);
    // Bound the number of decoded Metadata bodies held at once. The CouchDB source batches exact reads.
    const batchSize = 64;
    for (let offset = 0; offset < requests.length; offset += batchSize) {
        checkCancellation(signal);
        const batch = requests.slice(offset, offset + batchSize);
        const rows = source.getRevisions ? await ifReadable(() => source.getRevisions!(batch), signal) : undefined;
        for (const [index, { id, rev }] of batch.entries()) {
            checkCancellation(signal);
            const row = rows?.[index];
            const document = source.getRevisions
                ? row?.id === id && row.rev === rev
                    ? row.document
                    : undefined
                : await ifReadable(() => source.get(id, { rev }), signal);
            const remote = document && (await ifReadable(() => observedRevisionChunkIds(document, id, rev), signal));
            const references = remote ?? (readLocal && (await ifReadable(() => readLocal(id, rev), signal)));
            for (const chunk of references ?? []) needed.add(chunk);
        }
    }
    checkCancellation(signal);
    return applyPinProtection(result, needed);
}
