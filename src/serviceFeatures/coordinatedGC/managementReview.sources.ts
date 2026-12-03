import { EntryTypes } from "@vrtmrz/livesync-commonlib/compat/common/types";
import { isChunk } from "@vrtmrz/livesync-commonlib/compat/common/typeUtils";
import type { LiveSyncLocalDB } from "@vrtmrz/livesync-commonlib/compat/pouchdb/LiveSyncLocalDB";
import type { DiagnosticDatabaseSource, DiagnosticDocumentLeaves } from "@vrtmrz/livesync-commonlib/diagnostics";
import type { AgreementReportInspectionScope, DevicePendingReferences } from "./inspectAgreementReports";
import { readLocalRevisionReferenceObservation } from "./localObservations";
import type { GcDeletion } from "./managementView";
import { isNonEmptyString } from "./validation";

export function sameDiagnosticSourcePosition(
    left: Awaited<ReturnType<DiagnosticDatabaseSource["info"]>>,
    right: Awaited<ReturnType<DiagnosticDatabaseSource["info"]>>
): boolean {
    return (
        JSON.stringify(left.update_seq) === JSON.stringify(right.update_seq) &&
        JSON.stringify(left.purge_seq) === JSON.stringify(right.purge_seq) &&
        left.doc_count === right.doc_count
    );
}

function hasDiagnosticSequence(value: unknown): boolean {
    return isNonEmptyString(value) || (typeof value === "number" && Number.isFinite(value));
}

function checkScanError(error: unknown, checkActive: () => void): void {
    if (error instanceof Error && error.name === "AbortError") {
        throw error;
    }
    checkActive();
}

async function collectLeafReferences(
    source: DiagnosticDatabaseSource,
    { id, revisions }: DiagnosticDocumentLeaves,
    chunkIds: Set<string>,
    checkActive: () => void
): Promise<boolean> {
    checkActive();
    if (isChunk(id) || id.startsWith("_local/") || id.startsWith("_design/")) {
        return true;
    }
    if (!isNonEmptyString(id) || !Array.isArray(revisions) || revisions.length === 0) {
        return false;
    }
    let complete = true;
    for (const revision of new Set(revisions)) {
        if (!isNonEmptyString(revision)) {
            complete = false;
            continue;
        }
        try {
            const observation = await readLocalRevisionReferenceObservation(source, id, revision);
            checkActive();
            if (observation.kind === "metadata") {
                for (const chunkId of observation.chunkIds) {
                    chunkIds.add(chunkId);
                }
            }
        } catch (error) {
            checkScanError(error, checkActive);
            complete = false;
        }
    }
    return complete;
}

export async function readLocalLiveLeafReferences(
    owner: LiveSyncLocalDB,
    scope: AgreementReportInspectionScope,
    checkActive: () => void
): Promise<DevicePendingReferences> {
    const chunkIds = new Set<string>();
    let complete = true;
    const { createLocalDiagnosticSource } = await import("@vrtmrz/livesync-commonlib/diagnostics");
    const source = createLocalDiagnosticSource({
        info: () => owner.readFromDatabase((db) => db.info()),
        get: (id, options) => owner.readFromDatabase((db) => db.get(id, options)),
        allDocs: (options) => owner.readFromDatabase((db) => Promise.resolve(db.allDocs(options))),
        changes: (options) => owner.readFromDatabase((db) => Promise.resolve(db.changes(options))),
    });
    try {
        const sourcePosition = await source.info();
        if (!source.enumerateLeaves || !hasDiagnosticSequence(sourcePosition.update_seq)) {
            complete = false;
        } else {
            for await (const leaves of source.enumerateLeaves()) {
                if (!(await collectLeafReferences(source, leaves, chunkIds, checkActive))) {
                    complete = false;
                }
            }
        }
        const finalPosition = await source.info();
        if (
            !hasDiagnosticSequence(finalPosition.update_seq) ||
            !sameDiagnosticSourcePosition(sourcePosition, finalPosition)
        ) {
            complete = false;
        }
    } catch (error) {
        checkScanError(error, checkActive);
        complete = false;
    }
    return {
        deviceId: scope.observerDeviceId,
        chunkIds: [...chunkIds].sort(),
        // A complete scan preserves positives only; it does not establish no pending work.
        coverage: "partial",
        localObservation: complete ? "complete" : "partial",
    };
}

function candidateRevision(id: string, document: unknown): string | undefined {
    if (typeof document !== "object" || document === null) {
        return;
    }
    const fields = document as Record<string, unknown>;
    if (
        fields._id !== id ||
        !isNonEmptyString(fields._rev) ||
        fields.type !== EntryTypes.CHUNK ||
        typeof fields.data !== "string"
    ) {
        return;
    }
    if (fields._deleted === true || fields.isCorrupted === true) {
        return;
    }
    if ("_conflicts" in fields && (!Array.isArray(fields._conflicts) || fields._conflicts.length > 0)) {
        return;
    }
    return fields._rev;
}

export async function readCandidateRevisions(
    source: DiagnosticDatabaseSource,
    ids: readonly string[]
): Promise<{ candidates: GcDeletion[]; failedIds: string[] }> {
    const rows = new Map<string, { document?: unknown; error?: unknown }>();
    const duplicateIds = new Set<string>();
    try {
        if (source.getMany) {
            for (const row of await source.getMany([...ids])) {
                if (rows.has(row.id)) {
                    duplicateIds.add(row.id);
                }
                rows.set(row.id, "error" in row ? { error: row.error } : { document: row.document });
            }
        } else {
            for (const id of ids) {
                try {
                    rows.set(id, { document: await source.get(id) });
                } catch (error) {
                    rows.set(id, { error });
                }
            }
        }
    } catch {
        return { candidates: [], failedIds: [...ids] };
    }

    const candidates: GcDeletion[] = [];
    const failedIds: string[] = [];
    for (const id of ids) {
        const row = rows.get(id);
        const rev = duplicateIds.has(id) || row?.error !== undefined ? undefined : candidateRevision(id, row?.document);
        if (rev === undefined) {
            failedIds.push(id);
        } else {
            candidates.push({ id, rev });
        }
    }
    return { candidates, failedIds };
}
