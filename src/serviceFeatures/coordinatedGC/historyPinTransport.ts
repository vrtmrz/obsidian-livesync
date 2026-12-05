import type { DeviceSyncSummarySession, DeviceSyncSummaryStore } from "@vrtmrz/livesync-commonlib/replication";
import type { HistoryPin, HistoryPinDirectory } from "./historyPins";
import { isNonNegativeSafeInteger } from "./validation";
import {
    activeBytesWithinLimit,
    choosePinsWithinBudget,
    isActive,
    readHeaders,
} from "./historyPinTransport.planning";
import type {
    CatalogDocument,
    HistoryPinOwner,
    HistoryPinPruneResult,
    HistoryPinPublicationResult,
    PinSelection,
    Scope,
} from "./historyPinTransport.types";
import {
    mergeWork,
    readCatalog,
    readCompletePin,
    retiredFromPins,
    settleWork,
    stagePinParts,
    writeCatalog,
} from "./historyPinTransport.store";
import {
    makeCatalog,
    makeScope,
    samePayload,
} from "./historyPinTransport.wire";

export type { HistoryPinOwner, HistoryPinPruneResult, HistoryPinPublicationResult };

async function loadPublishBaseline(
    store: DeviceSyncSummaryStore,
    scope: Scope,
    now: number,
    check?: () => void
): Promise<{ previous?: CatalogDocument } | undefined> {
    const read = await readCatalog(store, scope, check);
    if (!read.found) {
        return {};
    }
    const catalog = read.document;
    if (
        !catalog ||
        !activeBytesWithinLimit(catalog.payload.pins, now) ||
        catalog.payload.pins.some(({ capturedAt }) => capturedAt > now)
    ) {
        return;
    }
    const previous = await settleWork(store, scope, catalog, check);
    if (previous) {
        return { previous };
    }
}

async function publishSelection(
    store: DeviceSyncSummaryStore,
    scope: Scope,
    selection: Extract<PinSelection, { status: "selected" }>,
    previous: CatalogDocument | undefined,
    check?: () => void
): Promise<HistoryPinPublicationResult> {
    const selectedSequences = new Set(selection.pins.map(({ manifest }) => manifest.sequence));
    const staging = await stagePinParts(store, scope, selection.pins, previous, check);
    if (staging.status !== "staged") {
        return staging.status;
    }
    previous = staging.previous;
    const selected = staging.pins;
    const retired = (previous?.payload.work ?? []).filter((part) => part.state === "retired");
    const oldRetired = retiredFromPins(
        (previous?.payload.pins ?? []).filter(({ sequence }) => !selectedSequences.has(sequence))
    );
    const work = mergeWork(retired, oldRetired);
    if (!work) {
        return "oversize";
    }
    const payload = makeCatalog(scope, selected, work);
    if (previous && samePayload(previous.payload, payload)) {
        return "unchanged";
    }
    if (!previous && selected.length === 0) {
        return "unchanged";
    }
    const published = await writeCatalog(store, scope, payload, previous, check);
    if (published.status === "oversize") {
        // The last confirmed catalogue still marks staged rows as pending, so the next call can clean them.
        return "oversize";
    }
    if (published.status !== "written") {
        return "unavailable";
    }
    await settleWork(store, scope, published.document, check);
    return "published";
}

/** Publishes only this device's Pins through the authenticated summary store. */
export async function publishHistoryPins(
    session: DeviceSyncSummarySession,
    databaseId: string,
    directory: HistoryPinDirectory,
    now: number,
    check?: () => void
): Promise<HistoryPinPublicationResult> {
    try {
        check?.();
        if (!isNonNegativeSafeInteger(now)) {
            return "unavailable";
        }
        const scope = await makeScope(session, { deviceId: session.deviceId, databaseId });
        check?.();
        if (!scope) {
            return "unavailable";
        }
        const headers = readHeaders(directory, now);
        if (!headers) {
            return "unavailable";
        }
        const baseline = await loadPublishBaseline(session.store, scope, now, check);
        if (!baseline) {
            return "unavailable";
        }
        const { previous } = baseline;
        const oldPins = new Map((previous?.payload.pins ?? []).map((pin) => [pin.sequence, pin]));
        const oldWorkSequences = new Set((previous?.payload.work ?? []).map(({ sequence }) => sequence));
        const selection = await choosePinsWithinBudget(
            session.store,
            scope,
            directory,
            headers,
            oldPins,
            oldWorkSequences,
            check
        );
        if (selection.status !== "selected") {
            return selection.status;
        }
        return await publishSelection(session.store, scope, selection, previous, check);
    } catch {
        check?.();
        return "unavailable";
    }
}

/** Removes only expired Pins for one known owner; call after the collector has confirmed its lock. */
export async function pruneExpiredHistoryPins(
    session: DeviceSyncSummarySession,
    owner: HistoryPinOwner,
    now: number,
    check?: () => void
): Promise<HistoryPinPruneResult> {
    try {
        check?.();
        if (!isNonNegativeSafeInteger(now)) {
            return "unavailable";
        }
        const scope = await makeScope(session, owner);
        check?.();
        if (!scope) {
            return "unavailable";
        }
        const read = await readCatalog(session.store, scope, check);
        if (!read.found) {
            return "unchanged";
        }
        let current = read.document;
        if (!current || current.payload.pins.some(({ capturedAt }) => capturedAt > now)) {
            return "unavailable";
        }
        current = await settleWork(session.store, scope, current, check);
        if (!current) {
            return "unavailable";
        }
        const active = current.payload.pins.filter(({ capturedAt }) => isActive(capturedAt, now));
        const expired = current.payload.pins.filter(({ capturedAt }) => !isActive(capturedAt, now));
        if (expired.length === 0) {
            return "unchanged";
        }
        if (!activeBytesWithinLimit(active, now)) {
            return "unavailable";
        }
        const work = mergeWork(current.payload.work, retiredFromPins(expired));
        if (!work) {
            return "unavailable";
        }
        const payload = makeCatalog(scope, active, work);
        const written = await writeCatalog(session.store, scope, payload, current, check);
        if (written.status !== "written") {
            return "unavailable";
        }
        await settleWork(session.store, scope, written.document, check);
        return "pruned";
    } catch {
        check?.();
        return "unavailable";
    }
}

/** Reads complete, unexpired Pins for one known participant and physical database incarnation. */
export async function readHistoryPins(
    session: DeviceSyncSummarySession,
    owner: HistoryPinOwner,
    now: number,
    check?: () => void
): Promise<readonly HistoryPin[] | undefined> {
    try {
        check?.();
        if (!isNonNegativeSafeInteger(now)) {
            return;
        }
        const scope = await makeScope(session, owner);
        check?.();
        if (!scope) {
            return;
        }
        const read = await readCatalog(session.store, scope, check);
        const catalog = read.found ? read.document : undefined;
        if (
            !catalog ||
            !activeBytesWithinLimit(catalog.payload.pins, now)
        ) {
            return;
        }
        const pins: HistoryPin[] = [];
        for (const pin of catalog.payload.pins) {
            if (!isActive(pin.capturedAt, now)) {
                continue;
            }
            check?.();
            try {
                const result = await readCompletePin(session.store, scope, pin, check);
                if (result) {
                    pins.push(result);
                }
            } catch {
                check?.();
            }
        }
        check?.();
        return pins.sort((left, right) => left.sequence - right.sequence);
    } catch {
        check?.();
        return;
    }
}
