import { expect, it, vi } from "vitest";
import type { DocumentID } from "@vrtmrz/livesync-commonlib/compat/common/types";
import { watchDocumentHistory } from "./watchDocumentHistory";

it("notifies for every change of the watched file and unregisters the exact callback on close", () => {
    type Listener = (change: { id: string }) => void;
    const listeners = new Set<Listener>();
    const changes = {
        addCallback: vi.fn((cb: Listener) => {
            listeners.add(cb);
            return () => listeners.delete(cb);
        }),
        removeCallback: vi.fn((cb: Listener) => {
            listeners.delete(cb);
        }),
    };
    const notify = (id: string) => listeners.forEach((cb) => cb({ id }));
    const changed = vi.fn();
    const stop = watchDocumentHistory(changes, "note-id" as DocumentID, changed);
    notify("other-id");
    expect(changed).not.toHaveBeenCalled();
    notify("note-id");
    notify("note-id");
    expect(changed).toHaveBeenCalledTimes(2);
    stop();
    expect(changes.removeCallback).toHaveBeenCalledWith(changes.addCallback.mock.calls[0][0]);
    notify("note-id");
    expect(changed).toHaveBeenCalledTimes(2);
});
