import type { DeviceSyncSummaryStore } from "@vrtmrz/livesync-commonlib/replication";
import type { HistoryPin } from "./historyPins";
import { isNonEmptyString } from "./validation";
import type {
    Anchor,
    CatalogDocument,
    CatalogPayload,
    CatalogRead,
    CatalogWrite,
    PartRef,
    PinManifest,
    PreparedPart,
    Scope,
    SelectedPin,
    StagedPins,
    WorkPart,
} from "./historyPinTransport.types";
import {
    MAX_DOCUMENT_BYTES,
    MAX_WORK_PARTS,
    decodeCatalog,
    decodePinPartAnchors,
    isPendingPinPartForRetirement,
    isPositiveBytes,
    makeCatalog,
    normaliseAnchors,
    samePayload,
} from "./historyPinTransport.wire";

export async function readCatalog(store: DeviceSyncSummaryStore, scope: Scope, check?: () => void): Promise<CatalogRead> {
    check?.();
    const stored = await store.read(scope.catalogId);
    check?.();
    if (!stored) {
        return { found: false };
    }
    return { found: true, document: await decodeCatalog(stored.payload, stored.rev, scope) };
}

export async function writeCatalog(
    store: DeviceSyncSummaryStore,
    scope: Scope,
    payload: CatalogPayload,
    previous: CatalogDocument | undefined,
    check?: () => void
): Promise<CatalogWrite> {
    check?.();
    const prepared = await store.prepare(scope.catalogId, payload, previous?.rev);
    check?.();
    if (!isPositiveBytes(prepared.bytes)) {
        return { status: "uncertain" };
    }
    if (prepared.bytes > MAX_DOCUMENT_BYTES) {
        return { status: "oversize" };
    }
    try {
        await prepared.write();
    } catch {
        return { status: "uncertain" };
    }
    check?.();
    try {
        const stored = await store.read(scope.catalogId);
        check?.();
        if (stored && isNonEmptyString(stored.rev) && samePayload(stored.payload, payload)) {
            return { status: "written", document: { payload, rev: stored.rev } };
        }
    } catch {
        check?.();
    }
    return { status: "uncertain" };
}

async function storePinPart(
    store: DeviceSyncSummaryStore,
    part: PreparedPart,
    check?: () => void
): Promise<PartRef> {
    check?.();
    const existing = await store.read(part.id);
    check?.();
    if (existing) {
        if (!isNonEmptyString(existing.rev) || !samePayload(existing.payload, part.payload)) {
            throw new Error("A history Pin sequence already has different immutable content.");
        }
        return { part: part.part, id: part.id, rev: existing.rev, bytes: part.bytes };
    }
    try {
        await part.prepared.write();
    } catch {
        // A lost response may still mean the immutable part was stored; verify it below.
    }
    check?.();
    const stored = await store.read(part.id);
    check?.();
    if (!stored || !isNonEmptyString(stored.rev) || !samePayload(stored.payload, part.payload)) {
        throw new Error("A history Pin part could not be verified after writing.");
    }
    return { part: part.part, id: part.id, rev: stored.rev, bytes: part.bytes };
}

export async function stagePinParts(
    store: DeviceSyncSummaryStore,
    scope: Scope,
    selected: readonly SelectedPin[],
    previous: CatalogDocument | undefined,
    check?: () => void
): Promise<StagedPins> {
    const planned = selected.filter(({ plan }) => plan !== undefined);
    if (planned.length === 0) {
        return { status: "staged", pins: selected.map(({ manifest }) => manifest), previous };
    }
    const pending: WorkPart[] = planned.flatMap(({ plan }) =>
        (plan?.parts ?? []).map(({ part, id, bytes, payload }) => ({
            state: "pending",
            sequence: payload.sequence,
            part,
            id,
            bytes,
        }))
    );
    const pendingWork = mergeWork(previous?.payload.work ?? [], pending);
    if (!pendingWork) {
        return { status: "oversize" };
    }
    const pendingPayload = makeCatalog(scope, previous?.payload.pins ?? [], pendingWork);
    const staged = await writeCatalog(store, scope, pendingPayload, previous, check);
    if (staged.status === "oversize") {
        return { status: "oversize" };
    }
    if (staged.status !== "written") {
        return { status: "unavailable" };
    }

    const pins: PinManifest[] = [];
    for (const { manifest, plan } of selected) {
        if (!plan) {
            pins.push(manifest);
            continue;
        }
        const parts: PartRef[] = [];
        for (const part of plan.parts) {
            parts.push(await storePinPart(store, part, check));
        }
        pins.push({ ...manifest, parts });
    }
    return { status: "staged", pins, previous: staged.document };
}

export function mergeWork(...lists: readonly (readonly WorkPart[])[]): WorkPart[] | undefined {
    const byId = new Map<string, WorkPart>();
    for (const list of lists) {
        for (const part of list) {
            const previous = byId.get(part.id);
            if (previous && !samePayload(previous, part)) {
                return;
            }
            byId.set(part.id, part);
        }
    }
    if (byId.size > MAX_WORK_PARTS) {
        return;
    }
    return [...byId.values()].sort((left, right) => left.sequence - right.sequence || left.part - right.part);
}

export function retiredFromPins(pins: readonly PinManifest[]): WorkPart[] {
    return pins.flatMap(({ sequence, parts }) =>
        parts.map(({ part, id, rev, bytes }) => ({ state: "retired" as const, sequence, part, id, rev, bytes }))
    );
}

export async function settleWork(
    store: DeviceSyncSummaryStore,
    scope: Scope,
    current: CatalogDocument,
    check?: () => void
): Promise<CatalogDocument | undefined> {
    if (current.payload.work.length === 0) {
        return current;
    }
    const work = await resolvePendingWork(store, scope, current.payload.work, check);
    if (!work) {
        return;
    }
    let catalog = current;
    if (!samePayload(work, current.payload.work)) {
        const next = makeCatalog(scope, current.payload.pins, work);
        const written = await writeCatalog(store, scope, next, current, check);
        if (written.status !== "written") {
            return;
        }
        catalog = written.document;
    }
    return await removeRetiredWork(store, scope, catalog, check);
}

async function resolvePendingWork(
    store: DeviceSyncSummaryStore,
    scope: Scope,
    currentWork: readonly WorkPart[],
    check?: () => void
): Promise<WorkPart[] | undefined> {
    const work: WorkPart[] = [];
    for (const item of currentWork) {
        check?.();
        if (item.state === "retired") {
            work.push(item);
            continue;
        }
        const stored = await store.read(item.id);
        if (stored) {
            const part = stored.payload;
            if (!isNonEmptyString(stored.rev) || !isPendingPinPartForRetirement(part, scope, item)) {
                return;
            }
            work.push({ state: "retired", sequence: item.sequence, part: item.part, id: item.id, rev: stored.rev, bytes: item.bytes });
        }
    }
    return work;
}

async function removeRetiredWork(
    store: DeviceSyncSummaryStore,
    scope: Scope,
    catalog: CatalogDocument,
    check?: () => void
): Promise<CatalogDocument | undefined> {
    const remaining: WorkPart[] = [];
    let removed = false;
    for (const item of catalog.payload.work) {
        check?.();
        if (item.state !== "retired") {
            remaining.push(item);
            continue;
        }
        try {
            await store.remove(item.id, item.rev);
            removed = true;
        } catch {
            try {
                if (await store.read(item.id)) {
                    remaining.push(item);
                } else {
                    removed = true;
                }
            } catch {
                remaining.push(item);
            }
        }
    }
    if (!removed) {
        return catalog;
    }
    const next = makeCatalog(scope, catalog.payload.pins, remaining);
    const written = await writeCatalog(store, scope, next, catalog, check);
    return written.status === "written" ? written.document : catalog;
}

export async function readCompletePin(
    store: DeviceSyncSummaryStore,
    scope: Scope,
    pin: PinManifest,
    check?: () => void
): Promise<HistoryPin | undefined> {
    const anchors: Anchor[] = [];
    const seen = new Set<string>();
    for (const ref of pin.parts) {
        check?.();
        const stored = await store.read(ref.id);
        check?.();
        const payload = stored?.payload;
        if (!stored || stored.rev !== ref.rev) {
            return;
        }
        const rows = decodePinPartAnchors(payload, scope, {
            sequence: pin.sequence,
            capturedAt: pin.capturedAt,
            part: ref.part,
            partCount: pin.parts.length,
        });
        if (!rows) {
            return;
        }
        for (const row of rows) {
            if (seen.has(row.id)) {
                return;
            }
            seen.add(row.id);
            anchors.push(row);
        }
    }
    const result = normaliseAnchors(anchors);
    if (!result || result.length !== pin.anchorCount) {
        return;
    }
    return { sequence: pin.sequence, capturedAt: pin.capturedAt, anchors: result };
}
