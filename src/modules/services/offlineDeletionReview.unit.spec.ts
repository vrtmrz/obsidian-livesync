import { afterEach, describe, expect, it } from "vitest";
import type { OfflineDeletionLimitReport } from "@vrtmrz/livesync-commonlib/compat/serviceFeatures/offlineScanner";
import { setLang } from "@/common/translation";
import { asInlineCode, askToRecordOfflineDeletionsOnce, listOfflineDeletionPaths } from "./offlineDeletionReview.ts";

type Asked = { message: string; buttons: string[]; options: { defaultAction: string; title: string } };

/** Ask about the paths with a host which gives the answer, and return what the dialogue was given. */
async function ask(paths: string[], answer: string | false = false, limit = 10) {
    const asked: Asked[] = [];
    const confirm = {
        askSelectStringDialogue: async (message: string, buttons: readonly string[], options: Asked["options"]) => {
            asked.push({ message, buttons: [...buttons], options });
            return answer;
        },
    };
    const report = { paths, limit } as unknown as OfflineDeletionLimitReport;
    const result = await askToRecordOfflineDeletionsOnce(confirm as never, report);
    return { result, ...asked[0] };
}

const notes = (count: number) => Array.from({ length: count }, (_, i) => `Folder/note-${i + 1}.md`);
const twelve = notes(12);

describe("the dialogue about a stopped start-up scan", () => {
    afterEach(() => setLang("def"));

    it.each([
        {
            lang: "def",
            title: "Many files are missing from this Vault",
            keep: "Keep Self-hosted LiveSync stopped",
            record: "Record the deletions this once",
            count: "12 files are in the local database but missing from this Vault.",
            limit: "more than the 10 deletions which Self-hosted LiveSync records without confirmation",
            more: "…and 2 more",
            all: "All 12 paths",
            after: "If the Vault folder is incomplete",
        },
        {
            lang: "ko",
            title: "이 보관함에서 없어진 파일이 많습니다",
            keep: "Self-hosted LiveSync를 멈춘 채로 두기",
            record: "이번만 삭제로 기록",
            count: "이 보관함에 없는 파일이 12개입니다.",
            limit: "확인 없이 기록하는 삭제 한도(10개)보다",
            more: "…외 2개",
            all: "전체 경로 12개",
            after: "백업 복원이나 클라우드 폴더 동기화가 덜 끝나서",
        },
    ] as const)("gives the number, the limit, and every path ($lang)", async (expected) => {
        setLang(expected.lang);

        const { message, buttons, options } = await ask(twelve);

        expect(options.title).toBe(expected.title);
        expect(buttons).toEqual([expected.keep, expected.record]);
        expect(message).not.toMatch(/\$\{[^}]*\}/);
        expect(message).toContain(expected.count);
        expect(message).toContain(expected.limit);
        // The first ten paths, how many more there are, and a folded list of all twelve, in this order.
        const lines = message.split("\n");
        const first = lines.indexOf("- `Folder/note-1.md`");
        expect(lines.slice(first, first + 14)).toEqual([
            ...twelve.slice(0, 10).map((path) => `- \`${path}\``),
            "",
            expected.more,
            "",
            `> [!DETAILS]- ${expected.all}`,
        ]);
        expect(lines.slice(first + 14, first + 26)).toEqual(twelve.map((path) => `> - \`${path}\``));
        // An empty line ends the folded list, so the text which follows is not part of it.
        expect(lines[first + 26]).toBe("");
        expect(lines[first + 27].startsWith(expected.after)).toBe(true);
    });

    it("shows all 1000 paths when the folded list is exactly full", async () => {
        const paths = notes(1000);
        const { message } = await ask(paths);

        expect(message.split("\n").filter((line) => line.startsWith(">"))).toEqual([
            "> [!DETAILS]- All 1000 paths",
            ...paths.map((path) => `> - \`${path}\``),
        ]);
        expect(message).not.toContain("including those not shown");
    });

    it.each([1001, 1003])("explains outside the folded list that confirmation covers all %i files", async (count) => {
        const paths = notes(count);
        const { message } = await ask(paths);

        expect(message).toContain(`> [!DETAILS]- First 1000 of ${count} paths\n`);
        expect(message.split("\n").filter((line) => line.startsWith("> - "))).toEqual(
            paths.slice(0, 1000).map((path) => `> - \`${path}\``)
        );
        for (const path of paths.slice(1000)) {
            expect(message).not.toContain(path);
        }
        expect(message).toContain(
            `\n\nYour confirmation applies to all ${count} missing files, including those not shown.\n\n`
        );
    });

    it("offers to keep Self-hosted LiveSync stopped first and by default", async () => {
        const { buttons, options } = await ask(twelve);

        expect(buttons[0]).toBe("Keep Self-hosted LiveSync stopped");
        expect(options.defaultAction).toBe(buttons[0]);
    });

    it("says that it checks again, and how to see the choice again", async () => {
        const { message } = await ask(twelve);

        expect(message).toContain(
            "Self-hosted LiveSync then checks the Vault again. If more than 10 files are missing and any of them is not one of these files, it asks again and records nothing."
        );
        expect(message.endsWith("This choice is offered when Obsidian starts. Restart Obsidian to see it again.")).toBe(
            true
        );
    });

    it("names every path without a folded list when there are no more than ten", async () => {
        const ten = notes(10);

        const { message } = await ask(ten);

        for (const path of ten) expect(message).toContain(`- \`${path}\``);
        expect(message).not.toContain("[!DETAILS]");
        expect(message).not.toContain("…and");
    });

    it("leaves `$` sequences and placeholder look-alikes in a path as they are", async () => {
        const odd = [
            "Prices/$&.md",
            "Prices/$1 and $' and $$.md",
            "Templates/${count} of ${limit}.md",
            "x/${paths}.md",
        ];

        const { message } = await ask(odd);

        for (const path of odd) expect(message).toContain(`- \`${path}\``);
        expect(message.startsWith("4 files are in the local database")).toBe(true);
    });

    it("records only on the exact answer of the second button", async () => {
        const keep = "Keep Self-hosted LiveSync stopped";
        const record = "Record the deletions this once";

        expect((await ask(twelve, record)).result).toBe(true);
        for (const answer of [keep, false, "", "yes", record.toUpperCase()] as const) {
            expect((await ask(twelve, answer)).result).toBe(false);
        }
        expect((await ask(twelve, undefined as never)).result).toBe(false);
    });
});

describe("the list of paths in that dialogue", () => {
    const more = (count: number) => `and ${count} more`;
    const all = (count: number) => `All ${count} paths`;

    it("writes a path as inline code, whatever backticks it holds", () => {
        expect(asInlineCode("notes/a.md")).toBe("`notes/a.md`");
        expect(asInlineCode("notes/a`b.md")).toBe("``notes/a`b.md``");
        expect(asInlineCode("notes/a``b`c.md")).toBe("```notes/a``b`c.md```");
        expect(asInlineCode("`quoted`.md")).toBe("`` `quoted`.md ``");
        expect(asInlineCode("ends with `")).toBe("`` ends with ` ``");
    });

    it("names every path when there are no more than ten", () => {
        const few = notes(10);

        expect(listOfflineDeletionPaths(few, more, all)).toBe(few.map((path) => `- \`${path}\``).join("\n"));
    });

    it("folds the first thousand paths and counts the remaining paths", () => {
        const many = notes(1003);
        const title = (count: number) => `First 1000 of ${count} paths`;

        const lines = listOfflineDeletionPaths(many, more, title).split("\n");

        expect(lines.slice(0, 14)).toEqual([
            ...many.slice(0, 10).map((path) => `- \`${path}\``),
            "",
            "and 993 more",
            "",
            "> [!DETAILS]- First 1000 of 1003 paths",
        ]);
        expect(lines.slice(14, 1014)).toEqual(many.slice(0, 1000).map((path) => `> - \`${path}\``));
        expect(lines.slice(1014)).toEqual([">", "> and 3 more"]);
    });
});
