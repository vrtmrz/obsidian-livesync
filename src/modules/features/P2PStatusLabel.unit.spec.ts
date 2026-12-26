import { reactiveSource } from "octagonal-wheels/dataobject/reactive";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { P2PReplicationProgress } from "@vrtmrz/livesync-commonlib/compat/replication/trystero/TrysteroReplicator";
import type { P2PDiagnostics } from "@vrtmrz/livesync-commonlib/p2p";
import {
    observeP2PDiagnosticsProgress,
    createP2PProgressDisplay,
    selectReplicationStatus,
    type P2PStatusProjection,
} from "./P2PStatusLabel.ts";
import {
    RECEIVED_ARROW_ICON,
    REPLICATION_STATUS_CONNECTED_ICON,
    REPLICATION_STATUS_PAUSED_ICON,
    SENT_ARROW_ICON,
    STATUS_FAST_FORWARD_ICON,
} from "./statusIcons.ts";

function peer(peerId = "peer-a"): P2PReplicationProgress {
    return {
        peerId,
        peerName: peerId,
        sending: { current: 800, max: 900, isActive: true, statistics: { documents: 2, checkedChanges: 40 } },
        fetching: { current: 600, max: 700, isActive: true, statistics: { documents: 0, checkedChanges: 33 } },
    };
}

describe("P2P progress display", () => {
    const disposables: { dispose(): void }[] = [];
    beforeEach(() => vi.useFakeTimers());
    afterEach(() => {
        for (const display of disposables.splice(0)) display.dispose();
        vi.useRealTimers();
    });
    function displayFor(initial: P2PReplicationProgress[] = [peer()]) {
        const source = reactiveSource<readonly P2PReplicationProgress[]>(initial);
        const display = createP2PProgressDisplay(source);
        disposables.push(display);
        return { source, display };
    }

    it("shows transferred revisions independently from seq and zero-transfer comparisons", () => {
        const { display, source } = displayFor();
        expect(display.value.message).toBe(`${REPLICATION_STATUS_CONNECTED_ICON} peer-a ${SENT_ARROW_ICON} 2 (100) ${STATUS_FAST_FORWARD_ICON}${SENT_ARROW_ICON} 40 ${RECEIVED_ARROW_ICON} 0 (100) ${STATUS_FAST_FORWARD_ICON}${RECEIVED_ARROW_ICON} 33`);
        expect(display.value.parts.find((part) => part.key === "p2p-peer-a-fetching")).toMatchObject({ value: 0 });
        vi.advanceTimersByTime(3_000);
        expect(display.value.message).toBe(`${REPLICATION_STATUS_CONNECTED_ICON} peer-a ${SENT_ARROW_ICON} 2 (100) ${RECEIVED_ARROW_ICON} 0 (100)`);
        expect(source.value[0].fetching.statistics).toEqual({ documents: 0, checkedChanges: 33 });
    });

    it("shows a figure dash in the value slot for unreported document counts and retains reported sequence progress", () => {
        const legacy = peer();
        delete legacy.sending.statistics;
        const { display } = displayFor([legacy]);
        expect(display.value.message).toContain(`${SENT_ARROW_ICON} ‒ (100)`);
        expect(display.value.parts.find((part) => part.key === "p2p-peer-a-sending")).toMatchObject({
            text: ` ${SENT_ARROW_ICON} `,
            value: "‒",
            suffix: " (100)",
        });
        expect(display.value.message).toContain(`${RECEIVED_ARROW_ICON} 0 (100) ${STATUS_FAST_FORWARD_ICON}${RECEIVED_ARROW_ICON} 33`);
        expect(display.value.message).not.toContain(`${STATUS_FAST_FORWARD_ICON}${SENT_ARROW_ICON}`);

        const initial = peer();
        delete initial.sending.statistics;
        initial.sending.current = 0;
        initial.sending.max = 0;
        const { display: initialDisplay } = displayFor([initial]);
        expect(initialDisplay.value.message).toContain(`${SENT_ARROW_ICON} ‒`);
        expect(initialDisplay.value.message).not.toContain(`${SENT_ARROW_ICON} ‒ (`);
    });

    it("expires independently by direction and peer without extending on unrelated activity", () => {
        const { display, source } = displayFor([peer(), peer("peer-b")]);
        vi.advanceTimersByTime(2_000);
        const next = peer();
        next.fetching.statistics = { documents: 0, checkedChanges: 66 };
        source.value = [next, peer("peer-b")];
        vi.advanceTimersByTime(1_000);
        expect(display.value.peers.get("peer-a")?.message).toBe(`${SENT_ARROW_ICON} 2 (100) ${RECEIVED_ARROW_ICON} 0 (100) ${STATUS_FAST_FORWARD_ICON}${RECEIVED_ARROW_ICON} 66`);
        expect(display.value.peers.get("peer-b")?.message).toBe(`${SENT_ARROW_ICON} 2 (100) ${RECEIVED_ARROW_ICON} 0 (100)`);
        source.value = [{ ...next, peerName: "renamed" }, peer("peer-b")];
        vi.advanceTimersByTime(2_000);
        expect(display.value.message).not.toContain(STATUS_FAST_FORWARD_ICON);
        source.value = [next, peer("peer-b")];
        expect(display.value.message).not.toContain(STATUS_FAST_FORWARD_ICON);
    });

    it("starts a fresh label lifetime after a counter reset and retains terminal transfer totals", () => {
        const { display, source } = displayFor();
        const reset = peer();
        reset.fetching.statistics = { documents: 0, checkedChanges: 0 };
        source.value = [reset];
        expect(display.value.message).not.toContain(`${STATUS_FAST_FORWARD_ICON}${RECEIVED_ARROW_ICON}`);
        vi.advanceTimersByTime(3_000);
        const completed = peer();
        completed.sending.isActive = false;
        completed.fetching.isActive = false;
        source.value = [completed];
        expect(display.value.message).toBe(`${REPLICATION_STATUS_PAUSED_ICON} peer-a ${SENT_ARROW_ICON} 2 ${RECEIVED_ARROW_ICON} 0 ${STATUS_FAST_FORWARD_ICON}${RECEIVED_ARROW_ICON} 33`);
        vi.advanceTimersByTime(3_000);
        expect(display.value.message).toBe(`${REPLICATION_STATUS_PAUSED_ICON} peer-a ${SENT_ARROW_ICON} 2 ${RECEIVED_ARROW_ICON} 0`);
    });

    it("removes labels and pending timers on disconnect, and detaches on disposal", () => {
        const { display, source } = displayFor();
        source.value = [];
        expect(display.value.message).toBe("");
        expect(vi.getTimerCount()).toBe(0);
        source.value = [peer()];
        expect(display.value.message).toContain(`${STATUS_FAST_FORWARD_ICON}${RECEIVED_ARROW_ICON} 33`);
        display.dispose();
        const last = display.value;
        source.value = [];
        vi.advanceTimersByTime(5_000);
        expect(display.value).toBe(last);
        expect(vi.getTimerCount()).toBe(0);
    });

    it("takes a late diagnostics snapshot, follows updates, and unsubscribes for either pane", () => {
        let listener: ((snapshot: readonly P2PReplicationProgress[]) => void) | undefined;
        const unsubscribe = vi.fn();
        const diagnostics: P2PDiagnostics = {
            requestStatus: vi.fn(),
            getPeerConnectionMetrics: vi.fn(),
            getReplicationProgress: () => [peer()],
            onReplicationProgress: (handler) => {
                listener = handler;
                return unsubscribe;
            },
        };
        let snapshot: P2PStatusProjection | undefined;
        const dispose = observeP2PDiagnosticsProgress(diagnostics, (value) => {
            snapshot = value;
        });
        disposables.push({ dispose });
        expect(snapshot?.peers.get("peer-a")?.message).toContain(`${RECEIVED_ARROW_ICON} 0 (100) ${STATUS_FAST_FORWARD_ICON}${RECEIVED_ARROW_ICON} 33`);
        listener?.([]);
        expect(snapshot?.peers.size).toBe(0);
        dispose();
        expect(unsubscribe).toHaveBeenCalledOnce();
    });

    it("supports diagnostics from an older service without progress methods", () => {
        const listener = vi.fn();
        const dispose = observeP2PDiagnosticsProgress(
            { requestStatus: vi.fn(), getPeerConnectionMetrics: vi.fn() },
            listener
        );
        disposables.push({ dispose });
        expect(listener).toHaveBeenLastCalledWith({ message: "", parts: [], peers: new Map() });
    });

    it("uses P2P for the Only P2P primary display and preserves the CouchDB display when auxiliary", () => {
        const { display } = displayFor();
        const couchDB = { message: `${REPLICATION_STATUS_CONNECTED_ICON} ${SENT_ARROW_ICON} 12 ${RECEIVED_ARROW_ICON} 34`, parts: [{ key: "sent", text: ` ${SENT_ARROW_ICON} `, value: 12 }] };
        const auxiliary = selectReplicationStatus(couchDB, display.value, false);
        expect(auxiliary.primary).toBe(couchDB);
        expect(auxiliary.auxiliary.message).toContain(`${SENT_ARROW_ICON} 2`);
        const onlyP2P = selectReplicationStatus(couchDB, display.value, true);
        expect(onlyP2P.primary.message).toBe(`${REPLICATION_STATUS_CONNECTED_ICON} peer-a ${SENT_ARROW_ICON} 2 (100) ${STATUS_FAST_FORWARD_ICON}${SENT_ARROW_ICON} 40 ${RECEIVED_ARROW_ICON} 0 (100) ${STATUS_FAST_FORWARD_ICON}${RECEIVED_ARROW_ICON} 33`);
        expect(onlyP2P.auxiliary.message).toBe("");
        expect(couchDB.parts[0].value).toBe(12);
        expect(
            selectReplicationStatus(couchDB, { message: "", parts: [], peers: new Map() }, true).primary.message
        ).toBe(`${REPLICATION_STATUS_PAUSED_ICON}`);
    });
});
