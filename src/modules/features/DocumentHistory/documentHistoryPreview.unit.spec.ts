import type { LoadedEntry } from "@vrtmrz/livesync-commonlib/compat/common/types";
import { expect, it, vi } from "vitest";
import { readDocument } from "./documentHistoryPreview";

vi.mock("@/deps.ts", () => ({}));

it.each(["note.mdx", "note.MD", "note.md"])("decodes the stored UTF-8 chunks for %s", (path) => {
    const revision = { path, type: "newnote", datatype: "newnote", data: ["5bGl", "5q20Cg=="] } as LoadedEntry;
    expect(readDocument(revision)).toBe("履歴\n");
});

it("keeps literal Base64 in a plain Markdown revision", () => {
    const revision = { path: "note.md", type: "plain", datatype: "plain", data: ["SGVs", "bG8="] } as LoadedEntry;
    expect(readDocument(revision)).toBe("SGVsbG8=");
});
