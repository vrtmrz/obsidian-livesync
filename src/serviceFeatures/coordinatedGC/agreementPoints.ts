import type { ChunkCandidateFileEvidence } from "@vrtmrz/livesync-commonlib/diagnostics";
import type { SimpleStore } from "@vrtmrz/livesync-commonlib/compat/common/utils";
import { computeFileContentHash } from "@vrtmrz/livesync-commonlib/hashing";
import type { DeviceSyncSummaryParticipant, DeviceSyncSummarySession } from "@vrtmrz/livesync-commonlib/replication";
import type { FileReflectionProvenanceStoreFactory } from "@/serviceModules/FileReflectionProvenance";

export type AgreementPoints = NonNullable<ChunkCandidateFileEvidence["agreements"]>;

type VerifiedParticipant = Extract<DeviceSyncSummaryParticipant, { status: "verified" }>;

export type AgreementPointAncestryCheck = (
    fileId: string,
    ancestorRevision: string,
    descendantRevision: string
) => Promise<boolean | undefined>;

export type AgreementComparison = {
    readonly scopeDigest: string;
    readonly settled: ReadonlyMap<string, string>;
};

export type AgreementPointReader = (fileId: string) => Promise<AgreementPoints | undefined>;

export type AgreementPointHistory = {
    /** Read only points already verified in this observer and membership scope. */
    readonly read: AgreementPointReader;
    record(
        check: () => void,
        isDescendant: AgreementPointAncestryCheck,
        previous?: AgreementComparison
    ): Promise<AgreementComparison>;
};

const STORE_KIND = "gc-observer-agreement-points-v1";
const FILE_KEY_PREFIX = "file:";

function isNonEmptyString(value: unknown): value is string {
    return typeof value === "string" && value.length > 0;
}

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parseAgreementPoints(value: unknown): AgreementPoints | undefined {
    if (value === undefined) {
        return undefined;
    }
    if (isRecord(value) && isNonEmptyString(value.latest)) {
        const { latest, previous } = value;
        if (previous === undefined) return { latest };
        if (isNonEmptyString(previous) && previous !== latest) return { latest, previous };
    }
    throw new Error("Invalid stored observer agreement points");
}

function compareCodeUnits(left: string, right: string): number {
    return left < right ? -1 : left > right ? 1 : 0;
}

function verifiedMembership(
    session: Pick<DeviceSyncSummarySession, "remoteId" | "deviceId" | "deviceIds">,
    localDatabaseId: string,
    participants: readonly DeviceSyncSummaryParticipant[]
): VerifiedParticipant[] | undefined {
    const remaining = new Set(session.deviceIds);
    if (!session.remoteId || !session.deviceId || !localDatabaseId || !remaining.has(session.deviceId)) return;
    if (remaining.size !== session.deviceIds.length || participants.length !== remaining.size) return;

    const reports: VerifiedParticipant[] = [];
    for (const peer of participants) {
        if (
            peer.status !== "verified" ||
            !peer.deviceId ||
            !peer.databaseId ||
            !remaining.delete(peer.deviceId) ||
            peer.databaseId !== peer.evidence.databaseId ||
            (peer.deviceId === session.deviceId && peer.databaseId !== localDatabaseId)
        ) {
            return;
        }
        reports.push(peer);
    }
    return reports.sort((left, right) => compareCodeUnits(left.deviceId, right.deviceId));
}

/**
 * Commonlib verifies and sorts each report's anchors before assigning status
 * `verified`. Intersect those sorted lists incrementally to retain only files
 * for which every participant reported the same exact revision.
 */
function unanimousAgreements(reports: readonly VerifiedParticipant[]): Map<string, string> {
    const first = reports[0]?.evidence.anchors;
    if (!first) {
        return new Map();
    }

    const agreements = new Map<string, string>();
    for (const { id, rev } of first) {
        agreements.set(id, rev);
    }
    for (let reportIndex = 1; reportIndex < reports.length; reportIndex++) {
        const anchors = reports[reportIndex].evidence.anchors;
        let anchorIndex = 0;
        for (const [id, revision] of agreements) {
            while (anchorIndex < anchors.length && compareCodeUnits(anchors[anchorIndex].id, id) < 0) {
                anchorIndex++;
            }
            const anchor = anchors[anchorIndex];
            if (!anchor || anchor.id !== id || anchor.rev !== revision) {
                agreements.delete(id);
            }
        }
    }
    return agreements;
}

function fileKey(fileId: string): string {
    // JSON string encoding is injective for JavaScript strings, including unusual Unicode IDs.
    return `${FILE_KEY_PREFIX}${JSON.stringify(fileId)}`;
}

async function recordAgreements(
    candidates: Map<string, string>,
    scopeDigest: string,
    store: SimpleStore<unknown>,
    check: () => void,
    isDescendant: AgreementPointAncestryCheck,
    previous?: AgreementComparison
): Promise<AgreementComparison> {
    for (const [fileId, revision] of candidates) {
        check();
        if (previous?.scopeDigest === scopeDigest && previous.settled.get(fileId) === revision) {
            continue;
        }
        const key = fileKey(fileId);
        const current = parseAgreementPoints(await store.get(key));
        check();

        let next: AgreementPoints;
        if (!current) {
            next = { latest: revision };
        } else if (revision === current.latest || revision === current.previous) {
            continue;
        } else {
            const descendant = await isDescendant(fileId, current.latest, revision);
            check();
            if (descendant === undefined) {
                candidates.delete(fileId);
                continue;
            }
            if (descendant === false) {
                continue;
            }
            next = { latest: revision, previous: current.latest };
        }

        await store.set(key, next);
        check();
    }
    return { scopeDigest, settled: candidates };
}

function createAgreementPointReader(store: SimpleStore<unknown>): AgreementPointReader {
    return async (fileId) => {
        if (!isNonEmptyString(fileId)) {
            return undefined;
        }
        return parseAgreementPoints(await store.get(fileKey(fileId)));
    };
}

/**
 * Open history only for one complete verified exchange. The scope digest binds
 * points to the remote, local physical database, observer, and all current
 * participant database enrolments; only the file ID is stored per key.
 */
export async function openAgreementPointHistory(
    stores: FileReflectionProvenanceStoreFactory,
    session: Pick<DeviceSyncSummarySession, "remoteId" | "deviceId" | "deviceIds">,
    localDatabaseId: string,
    participants: readonly DeviceSyncSummaryParticipant[]
): Promise<AgreementPointHistory | undefined> {
    const reports = verifiedMembership(session, localDatabaseId, participants);
    if (!reports) {
        return undefined;
    }

    const scopeTuple = [
        STORE_KIND,
        session.remoteId,
        localDatabaseId,
        session.deviceId,
        reports.map(({ deviceId, databaseId }) => [deviceId, databaseId]),
    ];
    const digest = await computeFileContentHash(new Blob([JSON.stringify(scopeTuple)]));
    const store = stores.openSimpleStore<unknown>(`${STORE_KIND}-${digest}`);
    const candidates = unanimousAgreements(reports);

    return {
        read: createAgreementPointReader(store),
        record: (check, isDescendant, previous) =>
            recordAgreements(candidates, digest, store, check, isDescendant, previous),
    };
}
