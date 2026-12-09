import { render } from "svelte/server";
import { expect, it, vi } from "vitest";
import CoordinatedGCDialog from "./CoordinatedGCDialog.svelte";

vi.mock("@/modules/services/LiveSyncUI/components/DialogHeader.svelte", () => ({ default: () => {} }));
vi.mock("@/modules/services/LiveSyncUI/components/InfoNote.svelte", () => ({ default: () => {} }));

it("renders the maintenance dialogue before its mounted status request", () => {
    const getInitialData = vi.fn();
    const { body } = render(CoordinatedGCDialog, { props: { setResult: vi.fn(), getInitialData } });
    expect(body).toContain("Reclaim unreferenced CouchDB Chunks");
    expect(body).toContain("Refresh</button>");
    expect(body).toContain("Close</button>");
    expect(body).not.toContain("Collect unused Chunks");
    expect(getInitialData).not.toHaveBeenCalled();
});
