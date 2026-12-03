import type {
    ChunkCandidateOptions,
    ChunkCandidateResult,
    DiagnosticDatabaseSource,
} from "@vrtmrz/livesync-commonlib/diagnostics";
import type { HistoryPin } from "./historyPins";
import { checkCancellation, observedRevisionChunkIds } from "./localObservations";

type Revision = { id: string; rev: string };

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
    const needed = new Set<string>();
    const unresolved = new Map<string, Revision>();
    const supplied = new Set<string>();
    for (const { anchors } of pins) {
        for (const { id, rev, chunkIds } of anchors) {
            const key = JSON.stringify([id, rev]);
            if (chunkIds !== undefined) {
                for (const chunk of chunkIds) needed.add(chunk);
                supplied.add(key);
                unresolved.delete(key);
            } else if (!supplied.has(key)) {
                unresolved.set(key, { id, rev });
            }
        }
    }

    // Core inspection has already resolved these exact editions or recorded their missing coverage.
    if (unresolved.size > 0) {
        for (const participant of participants ?? []) {
            for (const file of participant.evidence?.files ?? []) {
                for (const revision of [file.anchor, file.agreements?.latest, file.agreements?.previous]) {
                    if (revision !== undefined) unresolved.delete(JSON.stringify([file.id, revision]));
                }
                for (const { revision } of file.revisions ?? []) unresolved.delete(JSON.stringify([file.id, revision]));
            }
        }
    }
    const requests = [...unresolved.values()];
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
    const retained = [...result.candidates, ...result.held].filter((id) => needed.has(id));
    if (!retained.length) return result;
    return {
        ...result,
        protected: [...result.protected, ...retained].sort(),
        candidates: result.candidates.filter((id) => !needed.has(id)),
        held: result.held.filter((id) => !needed.has(id)),
    };
}
