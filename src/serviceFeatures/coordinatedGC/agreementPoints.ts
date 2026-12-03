import { isObservedChunkList } from "./localObservations";
import { matchesAgreementMember } from "./agreementMembership";
import type { ChunkCandidateFileEvidence } from "@vrtmrz/livesync-commonlib/diagnostics";
import type { SimpleStore } from "@vrtmrz/livesync-commonlib/compat/common/utils";
import { computeFileContentHash } from "@vrtmrz/livesync-commonlib/hashing";
import type {
    DeviceAgreementFile,
    DeviceAgreementMember,
    DeviceAgreementReport,
    DeviceSyncSummaryParticipant,
    DeviceSyncSummarySession,
} from "@vrtmrz/livesync-commonlib/replication";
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
    readonly changed: boolean;
};

export type AgreementPointReader = (fileId: string) => Promise<AgreementPoints | undefined>;

type AgreementPointMember = DeviceAgreementMember;
type AgreementPointRevision = NonNullable<DeviceAgreementFile["revisions"]>[number];
export type AgreementPointChunkResolver = (
    fileId: string,
    revision: string,
    qualified: boolean
) => Promise<readonly string[] | undefined>;

export type AgreementRevisionReferenceReader = (id: string, revision: string) => Promise<readonly string[] | undefined>;

export type AgreementPointHistory = {
    /** Read only points already verified in this observer and membership scope. */
    readonly read: AgreementPointReader;
    readonly readRevisionReferences: AgreementRevisionReferenceReader;
    record(
        check: () => void,
        isDescendant: AgreementPointAncestryCheck,
        previous?: AgreementComparison,
        readRevisionReferences?: AgreementRevisionReferenceReader
    ): Promise<AgreementComparison>;
    /** Capture the history after recording, under the same publisher serialisation. */
    exportReport(check: () => void, resolveChunkIds?: AgreementPointChunkResolver): Promise<DeviceAgreementReport>;
};

const STORE_KIND = "gc-observer-agreement-points-v1";
const FILE_KEY_PREFIX = "file:";
// The next prefix in code-unit order bounds the range for every encoded file key.
const FILE_KEY_END = "file;";
const PAGE_SIZE = 32;

type StoredAgreementPoints = AgreementPoints & {
    latestScope?: string;
    previousScope?: string;
    latestChunkIds?: readonly string[];
    previousChunkIds?: readonly string[];
};

function isNonEmptyString(value: unknown): value is string {
    return typeof value === "string" && value.length > 0;
}

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isOptionalScope(value: unknown): value is string | undefined {
    return value === undefined || (typeof value === "string" && /^sha256:[0-9a-f]{64}$/.test(value));
}

function parseAgreementPoints(value: unknown): StoredAgreementPoints | undefined {
    if (value === undefined) {
        return undefined;
    }
    if (isRecord(value) && isNonEmptyString(value.latest)) {
        const { latest, previous, latestScope, previousScope, latestChunkIds, previousChunkIds } = value;
        const latestReferences = isObservedChunkList(latestChunkIds) ? { latestChunkIds } : undefined;
        const previousReferences = isObservedChunkList(previousChunkIds) ? { previousChunkIds } : undefined;
        if (isOptionalScope(latestScope) && isOptionalScope(previousScope)) {
            if (previous === undefined && previousScope === undefined) {
                return { latest, ...(latestScope && { latestScope }), ...latestReferences };
            }
            if (isNonEmptyString(previous) && previous !== latest) {
                return {
                    latest,
                    previous,
                    ...(latestScope && { latestScope }),
                    ...(previousScope && { previousScope }),
                    ...latestReferences,
                    ...previousReferences,
                };
            }
        }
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
            !Number.isSafeInteger(peer.publication) ||
            peer.publication < 1 ||
            !isNonEmptyString(peer.fingerprint) ||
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

function verifiedMembers(
    reports: readonly VerifiedParticipant[],
    expected?: readonly AgreementPointMember[]
): AgreementPointMember[] | undefined {
    if (!expected) {
        return reports.map(({ deviceId, databaseId }) => ({ deviceId, databaseId }));
    }
    const remaining = new Map(expected.map((member) => [member.deviceId, member]));
    if (expected.length !== reports.length || remaining.size !== expected.length) {
        return;
    }
    const members: AgreementPointMember[] = [];
    for (const report of reports) {
        const member = remaining.get(report.deviceId);
        if (!member || !matchesAgreementMember(report, member)) {
            return;
        }
        const { deviceId, databaseId, floor } = member;
        if (floor) {
            const { publication, fingerprint, lastAppliedGC } = floor;
            members.push({ deviceId, databaseId, floor: { publication, fingerprint, lastAppliedGC } });
        } else {
            members.push({ deviceId, databaseId });
        }
    }
    return members;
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

function parseFileKey(key: string): string {
    const encoded = key.slice(FILE_KEY_PREFIX.length);
    const value: unknown = JSON.parse(encoded);
    if (isNonEmptyString(value) && JSON.stringify(value) === encoded) {
        return value;
    }
    throw new Error("Invalid stored observer agreement file key");
}

function hasAdmissionScope(points: StoredAgreementPoints): boolean {
    return points.latestScope !== undefined || points.previousScope !== undefined;
}

function qualifiedPoints(points: StoredAgreementPoints | undefined, floorScope?: string): AgreementPoints | undefined {
    if (!points || (floorScope === undefined && hasAdmissionScope(points))) {
        return;
    }
    const previous = points.previousScope === floorScope ? points.previous : undefined;
    if (points.latestScope === floorScope) {
        return previous === undefined ? { latest: points.latest } : { latest: points.latest, previous };
    }
    if (previous !== undefined) {
        return { latest: previous };
    }
}

function knownReferences(points: StoredAgreementPoints | undefined, revision: string) {
    if (points?.latest === revision) {
        return points.latestChunkIds;
    }
    if (points?.previous === revision) {
        return points.previousChunkIds;
    }
}

async function retainReferences(
    fileId: string,
    next: StoredAgreementPoints,
    current: StoredAgreementPoints | undefined,
    read: AgreementRevisionReferenceReader,
    check: () => void
): Promise<StoredAgreementPoints> {
    const resolve = async (revision: string) => {
        try {
            return knownReferences(current, revision) ?? (await read(fileId, revision));
        } catch {
            return undefined;
        } finally {
            check();
        }
    };
    const latestChunkIds = await resolve(next.latest);
    const previousChunkIds = next.previous === undefined ? undefined : await resolve(next.previous);
    return {
        ...next,
        ...(latestChunkIds !== undefined && { latestChunkIds }),
        ...(previousChunkIds !== undefined && { previousChunkIds }),
    };
}

async function recordAgreements(
    candidates: Map<string, string>,
    scopeDigest: string,
    store: SimpleStore<unknown>,
    floorScope: string | undefined,
    check: () => void,
    isDescendant: AgreementPointAncestryCheck,
    previous?: AgreementComparison,
    readRevisionReferences?: AgreementRevisionReferenceReader
): Promise<AgreementComparison> {
    let changed = false;
    for (const [fileId, revision] of candidates) {
        check();
        if (previous?.scopeDigest === scopeDigest && previous.settled.get(fileId) === revision) {
            continue;
        }
        const key = fileKey(fileId);
        const current = parseAgreementPoints(await store.get(key));
        check();

        let next: StoredAgreementPoints;
        if (!current) {
            next = { latest: revision, ...(floorScope && { latestScope: floorScope }) };
        } else if (floorScope === undefined && hasAdmissionScope(current)) {
            // Legacy exchange cannot advance a file whose retained comparison is admission-bound.
            candidates.delete(fileId);
            continue;
        } else if (revision === current.latest) {
            if (current.latestScope === floorScope) {
                continue;
            }
            next = { ...current, latestScope: floorScope };
        } else if (revision === current.previous) {
            if (current.previousScope === floorScope) {
                continue;
            }
            next = { ...current, previousScope: floorScope };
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
            // A descendant of the stored latest also descends from its previous point.
            // Keep the most recent point witnessed in this scope when there is one.
            const witnessed = qualifiedPoints(current, floorScope);
            const previousScope = witnessed ? floorScope : current.latestScope;
            next = {
                latest: revision,
                previous: witnessed?.latest ?? current.latest,
                ...(floorScope && { latestScope: floorScope }),
                ...(previousScope && { previousScope }),
            };
        }

        if (readRevisionReferences) {
            next = await retainReferences(fileId, next, current, readRevisionReferences, check);
        }
        await store.set(key, next);
        changed = true;
        check();
    }
    return { scopeDigest, settled: candidates, changed };
}

function createAgreementPointReader(store: SimpleStore<unknown>, floorScope?: string): AgreementPointReader {
    return async (fileId) => {
        if (!isNonEmptyString(fileId)) {
            return undefined;
        }
        return qualifiedPoints(parseAgreementPoints(await store.get(fileKey(fileId))), floorScope);
    };
}

async function readFilePage(store: SimpleStore<unknown>, after?: string): Promise<string[]> {
    const limit = PAGE_SIZE + (after === undefined ? 0 : 1);
    const keys = await store.keys(after ?? FILE_KEY_PREFIX, FILE_KEY_END, limit);
    if (
        !Array.isArray(keys) ||
        keys.length > limit ||
        (after !== undefined && keys[0] !== after) ||
        keys.some(
            (key, index) =>
                typeof key !== "string" || !key.startsWith(FILE_KEY_PREFIX) || (index > 0 && key <= keys[index - 1])
        )
    ) {
        throw new Error("Invalid stored observer agreement page");
    }
    return after === undefined ? keys : keys.slice(1);
}

async function collectStoredAgreements(
    store: SimpleStore<unknown>,
    check: () => void
): Promise<{ files: Map<string, StoredAgreementPoints>; complete: boolean }> {
    const files = new Map<string, StoredAgreementPoints>();
    let complete = true;
    let after: string | undefined;
    check();
    while (true) {
        let keys: string[];
        try {
            keys = await readFilePage(store, after);
        } catch {
            check();
            return { files, complete: false };
        }
        check();

        for (const key of keys) {
            try {
                const id = parseFileKey(key);
                const points = parseAgreementPoints(await store.get(key));
                if (!points) {
                    complete = false;
                } else {
                    files.set(id, points);
                }
            } catch {
                complete = false;
            }
            check();
        }
        if (keys.length < PAGE_SIZE) {
            return { files, complete };
        }
        after = keys[PAGE_SIZE - 1];
    }
}

async function exportHistory(
    store: SimpleStore<unknown>,
    floorScope: string | undefined,
    scopeKnown: boolean,
    owner: DeviceAgreementReport["owner"],
    members: readonly AgreementPointMember[],
    check: () => void,
    resolveChunkIds?: AgreementPointChunkResolver
): Promise<DeviceAgreementReport> {
    const stored = await collectStoredAgreements(store, check);
    check();
    const ordered = [...stored.files].sort(([left], [right]) => compareCodeUnits(left, right));
    const admissionMissing = floorScope === undefined && ordered.some(([, points]) => hasAdmissionScope(points));
    let complete = scopeKnown && stored.complete && !admissionMissing;
    const files: DeviceAgreementFile[] = [];
    for (const [id, points] of ordered) {
        const agreements = admissionMissing ? undefined : qualifiedPoints(points, floorScope);
        const qualified = [agreements?.latest, agreements?.previous].filter(isNonEmptyString);
        const retained = [points.latest, points.previous].filter(isNonEmptyString).sort(compareCodeUnits);
        const revisions: AgreementPointRevision[] = [];
        for (const revision of retained) {
            const qualifiedRevision = qualified.includes(revision);
            let chunkIds = qualifiedRevision ? undefined : knownReferences(points, revision);
            if (chunkIds === undefined && resolveChunkIds) {
                try {
                    chunkIds = await resolveChunkIds(id, revision, qualifiedRevision);
                } catch {
                    complete = false;
                }
                check();
            }
            if (chunkIds !== undefined) {
                revisions.push({ revision, chunkIds });
            } else if (!qualifiedRevision) {
                revisions.push({ revision });
            }
        }
        files.push({ id, ...(agreements && { agreements }), ...(revisions.length > 0 && { revisions }) });
    }
    return { owner, members, files, coverage: complete ? "complete" : "partial" };
}

/**
 * Open history only for one complete verified exchange. The scope digest binds
 * qualified points to the remote, observer, physical enrolments, and all
 * admission floors. Supply the authoritative enrolment for complete coverage.
 */
export async function openAgreementPointHistory(
    stores: FileReflectionProvenanceStoreFactory,
    session: Pick<DeviceSyncSummarySession, "remoteId" | "deviceId" | "deviceIds">,
    localDatabaseId: string,
    participants: readonly DeviceSyncSummaryParticipant[],
    expectedMembers?: readonly AgreementPointMember[]
): Promise<AgreementPointHistory | undefined> {
    const reports = verifiedMembership(session, localDatabaseId, participants);
    if (!reports) {
        return undefined;
    }
    const members = verifiedMembers(reports, expectedMembers);
    const own = reports.find((report) => report.deviceId === session.deviceId);
    if (!members || !own) {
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
    const floors = members.flatMap(({ deviceId, floor }) =>
        floor ? [[deviceId, floor.publication, floor.fingerprint, floor.lastAppliedGC]] : []
    );
    // Each retained point carries its floor scope. Floor-free records use the original untagged shape.
    const floorScope =
        floors.length > 0 ? await computeFileContentHash(new Blob([JSON.stringify([digest, floors])])) : undefined;
    const store = stores.openSimpleStore<unknown>(`${STORE_KIND}-${digest}`);
    const { databaseId, publication, fingerprint } = own;
    const owner = { databaseId, publication, fingerprint };

    return {
        read: createAgreementPointReader(store, floorScope),
        async readRevisionReferences(id, revision) {
            return knownReferences(parseAgreementPoints(await store.get(fileKey(id))), revision);
        },
        record: (check, isDescendant, previous, readRevisionReferences) =>
            recordAgreements(
                unanimousAgreements(reports),
                floorScope ?? digest,
                store,
                floorScope,
                check,
                isDescendant,
                previous,
                readRevisionReferences
            ),
        exportReport: (check, resolveChunkIds) =>
            exportHistory(store, floorScope, expectedMembers !== undefined, owner, members, check, resolveChunkIds),
    };
}
