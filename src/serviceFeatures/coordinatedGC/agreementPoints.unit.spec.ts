import type { SimpleStore } from "@vrtmrz/livesync-commonlib/compat/common/utils";
import type { DeviceSyncSummaryParticipant, DeviceSyncSummarySession } from "@vrtmrz/livesync-commonlib/replication";
import { describe, expect, it, vi } from "vitest";
import { openAgreementPointHistory } from "./agreementPoints";

const DEVICES = ["laptop", "phone", "tablet", "desktop"] as const;
const LOCAL_DATABASE_ID = "physical-db-phone";

type Session = Pick<DeviceSyncSummarySession, "remoteId" | "deviceId" | "deviceIds">;
type StoreWrite = { kind: string; key: string; value: unknown };
type StoreRead = { kind: string; key: string };
type StoreKeys = { kind: string; from?: string; to?: string; count?: number };
type VerifiedParticipant = Extract<DeviceSyncSummaryParticipant, { status: "verified" }>;
type Anchor = VerifiedParticipant["evidence"]["anchors"][number];

function createStores() {
    const values = new Map<string, unknown>();
    const write = vi.fn<(entry: StoreWrite) => Promise<void>>().mockResolvedValue(undefined);
    const read = vi.fn<(entry: StoreRead) => Promise<unknown>>();
    const keys = vi.fn(async ({ kind, from, to, count }: StoreKeys) => {
        const prefix = `${kind}\u0000`;
        return [...values.keys()]
            .filter((key) => key.startsWith(prefix))
            .map((key) => key.slice(prefix.length))
            .filter((key) => (from === undefined || key >= from) && (to === undefined || key <= to))
            .sort()
            .slice(0, count);
    });
    const openedKinds: string[] = [];
    read.mockImplementation(async ({ kind, key }) => {
        const value = values.get(`${kind}\u0000${key}`);
        return value === undefined ? undefined : structuredClone(value);
    });

    return {
        values,
        read,
        write,
        keys,
        openedKinds,
        openSimpleStore<T>(kind: string): SimpleStore<T> {
            openedKinds.push(kind);
            const storageKey = (key: string) => `${kind}\u0000${key}`;
            return {
                db: undefined,
                get: async (key) => (await read({ kind, key })) as T | undefined,
                async set(key, value) {
                    await write({ kind, key, value });
                    values.set(storageKey(key), structuredClone(value));
                },
                async delete(key) {
                    values.delete(storageKey(key));
                },
                async keys(from, to, count) {
                    return await keys({ kind, from, to, count });
                },
            };
        },
    };
}

function makeSession(deviceIds: readonly string[] = DEVICES, deviceId = "phone", remoteId = "remote-one"): Session {
    return { remoteId, deviceId, deviceIds };
}

function report(
    deviceId: string,
    databaseId: string,
    anchors: readonly Anchor[] = [],
    publication = 1
): VerifiedParticipant {
    return {
        deviceId,
        databaseId,
        status: "verified",
        publication,
        fingerprint: `fingerprint-${deviceId}-${publication}`,
        evidence: { databaseId, through: publication, anchors, lastAppliedGC: null },
    };
}

function makeReports(
    deviceIds: readonly string[] = DEVICES,
    anchorsByDevice: Readonly<Record<string, readonly Anchor[]>> = {},
    databaseIds: Readonly<Record<string, string>> = {},
    publicationOffset = 0
): VerifiedParticipant[] {
    return deviceIds.map((deviceId, index) => {
        const anchors = [...(anchorsByDevice[deviceId] ?? [])].sort((left, right) => {
            if (left.id < right.id) {
                return -1;
            }
            return left.id === right.id ? 0 : 1;
        });
        return report(
            deviceId,
            databaseIds[deviceId] ?? `physical-db-${deviceId}`,
            anchors,
            index + 1 + publicationOffset
        );
    });
}

function sameAnchor(deviceIds: readonly string[], fileId: string, revision: string) {
    return Object.fromEntries(deviceIds.map((deviceId) => [deviceId, [{ id: fileId, rev: revision }]]));
}

function filePoints(fileId: string, revision: string) {
    return [{ id: fileId, rev: revision }];
}

function pairAnchors(a: string, b: string) {
    return [...filePoints("a", a), ...filePoints("b", b)];
}

async function openHistory(
    stores: ReturnType<typeof createStores>,
    options: {
        session?: Session;
        localDatabaseId?: string;
        participants: readonly DeviceSyncSummaryParticipant[];
    }
) {
    return await openAgreementPointHistory(
        stores,
        options.session ?? makeSession(),
        options.localDatabaseId ?? LOCAL_DATABASE_ID,
        options.participants
    );
}

const descendant = async (): Promise<boolean | undefined> => true;

function admittedReport(deviceId: string, publication: number, lastAppliedGC: number, anchors: readonly Anchor[] = []) {
    const summary = report(deviceId, `physical-db-${deviceId}`, anchors, publication);
    return { ...summary, evidence: { ...summary.evidence, lastAppliedGC } };
}

function membersFrom(reports: readonly VerifiedParticipant[], admissions: readonly VerifiedParticipant[] = []) {
    return reports.map(({ deviceId, databaseId }) => {
        const witness = admissions.find((admitted) => admitted.deviceId === deviceId);
        if (witness && witness.evidence.lastAppliedGC !== null) {
            const {
                publication,
                fingerprint,
                evidence: { lastAppliedGC },
            } = witness;
            return { deviceId, databaseId, floor: { publication, fingerprint, lastAppliedGC } };
        }
        return { deviceId, databaseId };
    });
}

describe("observer agreement point history", () => {
    it("exports every stored Metadata ID in bounded pages, including files absent from every current Head", async () => {
        const stores = createStores();
        const fileIds = [
            'a"',
            ...Array.from({ length: 35 }, (_, index) => `note-${index.toString().padStart(2, "0")}`),
        ];
        const allAnchors = fileIds.map((id) => ({ id, rev: "1-agreed" }));
        const deviceIds = ["phone"];
        const session = makeSession(deviceIds);
        const initial = makeReports(deviceIds, { phone: allAnchors });
        const history = await openAgreementPointHistory(stores, session, LOCAL_DATABASE_ID, initial);
        await history!.record(() => {}, descendant);

        const changed = makeReports(deviceIds, { phone: [] }, {}, 10);
        const reopened = await openAgreementPointHistory(
            stores,
            session,
            LOCAL_DATABASE_ID,
            changed,
            membersFrom(changed)
        );
        await reopened!.record(() => {}, descendant);
        const result = await reopened!.exportReport(
            () => {},
            async (id) => (id === 'a"' ? [] : undefined)
        );

        expect(result).toMatchObject({
            owner: { databaseId: LOCAL_DATABASE_ID, publication: changed[0].publication },
            members: membersFrom(changed),
            coverage: "complete",
        });
        expect(result.files).toEqual(
            fileIds.map((id) => ({
                id,
                agreements: { latest: "1-agreed" },
                ...(id === 'a"' ? { revisions: [{ revision: "1-agreed", chunkIds: [] }] } : {}),
            }))
        );
        expect(stores.keys).toHaveBeenCalledTimes(2);
        for (const [page] of stores.keys.mock.calls) {
            expect(page).toMatchObject({
                from: expect.stringMatching(/^file:/),
                to: "file;",
                count: expect.any(Number),
            });
            expect(page.count).toBeLessThan(fileIds.length);
        }

        const readPage = stores.keys.getMockImplementation()!;
        stores.keys.mockImplementation(async (range) => {
            const keys = await readPage(range);
            return range.from === "file:" ? keys : keys.slice(1);
        });
        const incomplete = await reopened!.exportReport(() => {});
        expect(incomplete.coverage).toBe("partial");
        expect(incomplete.files.map(({ id }) => id)).toEqual(fileIds.slice(0, 32));
    });

    it("retains two points across successive floors and restarts, including same-revision qualification", async () => {
        const stores = createStores();
        const deviceIds = ["phone", "laptop"];
        const session = makeSession(deviceIds);
        const openAt = async (revision: string, publication: number, floors: readonly VerifiedParticipant[] = []) => {
            const heads = deviceIds.map((id) => admittedReport(id, publication, 9, filePoints("note", revision)));
            return await openAgreementPointHistory(
                stores,
                session,
                LOCAL_DATABASE_ID,
                heads,
                membersFrom(heads, floors)
            );
        };
        const base = await openAt("1-base", 1);
        const baseComparison = await base!.record(() => {}, descendant);
        const second = await openAt("2-base", 2);
        const secondComparison = await second!.record(() => {}, descendant, baseComparison);
        await expect(second!.read("note")).resolves.toEqual({ latest: "2-base", previous: "1-base" });

        const phoneFloor = admittedReport("phone", 3, 9);
        const firstReadmitted = await openAt("2-base", 3, [phoneFloor]);
        await firstReadmitted!.record(() => {}, descendant, secondComparison);
        await expect(firstReadmitted!.read("note")).resolves.toEqual({ latest: "2-base" });
        await expect(
            firstReadmitted!.exportReport(
                () => {},
                async () => []
            )
        ).resolves.toMatchObject({
            files: [
                {
                    id: "note",
                    agreements: { latest: "2-base" },
                    revisions: [
                        { revision: "1-base", chunkIds: [] },
                        { revision: "2-base", chunkIds: [] },
                    ],
                },
            ],
        });

        const sameScope = await openAt("4-admitted", 4, [phoneFloor]);
        await sameScope!.record(() => {}, descendant);
        await expect(sameScope!.read("note")).resolves.toEqual({ latest: "4-admitted", previous: "2-base" });

        const laptopFloor = admittedReport("laptop", 5, 9);
        const changedScope = await openAt("5-shared", 5, [phoneFloor, laptopFloor]);
        await changedScope!.record(
            () => {},
            async () => undefined
        );
        const restarted = await openAt("5-shared", 6, [laptopFloor, phoneFloor]);
        await expect(restarted!.read("note")).resolves.toBeUndefined();
        await expect(
            restarted!.exportReport(
                () => {},
                async (_id, revision) => (revision === "2-base" ? ["h:older"] : undefined)
            )
        ).resolves.toMatchObject({
            coverage: "complete",
            files: [
                {
                    id: "note",
                    revisions: [{ revision: "2-base", chunkIds: ["h:older"] }, { revision: "4-admitted" }],
                },
            ],
        });
        await restarted!.record(() => {}, descendant);
        await expect(restarted!.read("note")).resolves.toEqual({ latest: "5-shared" });
        await expect(restarted!.exportReport(() => {})).resolves.toMatchObject({
            files: [{ id: "note", agreements: { latest: "5-shared" }, revisions: [{ revision: "4-admitted" }] }],
        });

        const advancedPhoneFloor = admittedReport("phone", 7, 9);
        const thirdScope = await openAt("4-admitted", 7, [laptopFloor, advancedPhoneFloor]);
        await thirdScope!.record(() => {}, descendant);
        await expect(thirdScope!.read("note")).resolves.toEqual({ latest: "4-admitted" });
        await expect(thirdScope!.exportReport(() => {})).resolves.toMatchObject({
            files: [{ id: "note", agreements: { latest: "4-admitted" }, revisions: [{ revision: "5-shared" }] }],
        });
        const missingFloors = await openAt("6-unbound", 8);
        stores.write.mockClear();
        await missingFloors!.record(() => {}, descendant);
        expect(stores.write).not.toHaveBeenCalled();
        await expect(missingFloors!.exportReport(() => {})).resolves.toMatchObject({
            coverage: "partial",
            files: [{ id: "note", revisions: [{ revision: "4-admitted" }, { revision: "5-shared" }] }],
        });
        expect(stores.values.size).toBe(1);
    });

    it("retains exact positives separate from qualification across a readmission floor and restart", async () => {
        const stores = createStores();
        const deviceIds = ["phone"];
        const session = makeSession(deviceIds);
        async function openAt(revision: string, publication: number, floor?: VerifiedParticipant) {
            const heads = [admittedReport("phone", publication, 9, filePoints("note", revision))];
            return (await openAgreementPointHistory(
                stores,
                session,
                LOCAL_DATABASE_ID,
                heads,
                membersFrom(heads, floor ? [floor] : [])
            ))!;
        }

        const before = await openAt("1-earlier", 1);
        await before.record(
            () => {},
            descendant,
            undefined,
            async () => ["h:retained"]
        );
        const floor = admittedReport("phone", 2, 9);
        const after = await openAt("2-admitted", 2, floor);
        await after.record(
            () => {},
            descendant,
            undefined,
            async () => undefined
        );
        const restarted = await openAt("2-admitted", 3, floor);
        await expect(restarted.readRevisionReferences("note", "1-earlier")).resolves.toEqual(["h:retained"]);
        await expect(restarted.readRevisionReferences("note", "2-admitted")).resolves.toBeUndefined();
        await expect(restarted.readRevisionReferences("other-note", "1-earlier")).resolves.toBeUndefined();
        await expect(
            restarted.exportReport(
                () => {},
                (id, rev, qualified) =>
                    qualified ? Promise.resolve(undefined) : restarted.readRevisionReferences(id, rev)
            )
        ).resolves.toMatchObject({
            coverage: "complete",
            files: [
                {
                    id: "note",
                    agreements: { latest: "2-admitted" },
                    revisions: [{ revision: "1-earlier", chunkIds: ["h:retained"] }],
                },
            ],
        });
    });

    it("keeps a requalified older point after recording its verified descendant in the same admission scope", async () => {
        const stores = createStores();
        const deviceIds = ["phone"];
        const session = makeSession(deviceIds);
        async function openAt(revision: string, publication: number, floor?: VerifiedParticipant) {
            const heads = [admittedReport("phone", publication, 9, filePoints("note", revision))];
            return await openAgreementPointHistory(
                stores,
                session,
                LOCAL_DATABASE_ID,
                heads,
                membersFrom(heads, floor ? [floor] : [])
            );
        }

        const original = await openAt("1-base", 1);
        await original!.record(() => {}, descendant);
        const newer = await openAt("2-base", 2);
        await newer!.record(() => {}, descendant);

        const floor = admittedReport("phone", 3, 9);
        const returning = await openAt("1-base", 3, floor);
        await returning!.record(() => {}, descendant);
        await expect(returning!.read("note")).resolves.toEqual({ latest: "1-base" });

        const advanced = await openAt("3-shared", 4, floor);
        const ancestry = vi.fn(descendant);
        await advanced!.record(() => {}, ancestry);
        expect(ancestry).toHaveBeenCalledWith("note", "2-base", "3-shared");

        const restarted = await openAt("3-shared", 5, floor);
        const pair = { latest: "3-shared", previous: "1-base" };
        await expect(restarted!.read("note")).resolves.toEqual(pair);
        expect((await restarted!.exportReport(() => {})).files).toEqual([{ id: "note", agreements: pair }]);
        expect(stores.values.size).toBe(1);
    });

    it("holds the scope when any admission floor or physical enrolment does not match the witness Heads", async () => {
        const stores = createStores();
        const deviceIds = ["phone", "laptop"];
        const session = makeSession(deviceIds);
        const heads = [admittedReport("phone", 4, 9), admittedReport("laptop", 4, 9)];
        const validMembers = membersFrom(heads, heads);
        const invalidRosters = [
            membersFrom(heads, [admittedReport("phone", 5, 9)]),
            membersFrom(heads, [admittedReport("laptop", 4, 10)]),
            membersFrom(heads, [{ ...heads[0], fingerprint: "other-head" }]),
            [{ ...validMembers[0], databaseId: "replacement-db" }, validMembers[1]],
            [validMembers[0], validMembers[0]],
        ];
        for (const members of invalidRosters) {
            await expect(
                openAgreementPointHistory(stores, session, LOCAL_DATABASE_ID, heads, members)
            ).resolves.toBeUndefined();
        }
        expect(stores.openedKinds).toEqual([]);
    });

    it("reports incomplete history reads as partial while preserving the records that could be read", async () => {
        const stores = createStores();
        const deviceIds = ["phone"];
        const heads = makeReports(deviceIds, { phone: pairAnchors("1-a", "1-b") });
        const history = await openAgreementPointHistory(
            stores,
            makeSession(deviceIds),
            LOCAL_DATABASE_ID,
            heads,
            membersFrom(heads)
        );
        await history!.record(() => {}, descendant);
        const kind = stores.openedKinds[0];
        stores.values.set(`${kind}\u0000file:"broken"`, { latest: "1-broken", previous: "1-broken" });
        stores.values.set(`${kind}\u0000file:missing`, { latest: "1-malformed-key" });
        stores.values.set(`${kind}\u0000file:"gone"`, undefined);

        await expect(history!.exportReport(() => {})).resolves.toMatchObject({
            coverage: "partial",
            files: [
                { id: "a", agreements: { latest: "1-a" } },
                { id: "b", agreements: { latest: "1-b" } },
            ],
        });
    });

    it("does not return an edition after its exchange is retired during an exact reference read", async () => {
        const stores = createStores();
        const deviceIds = ["phone"];
        const heads = makeReports(deviceIds, { phone: filePoints("note", "1-agreed") });
        const history = await openAgreementPointHistory(
            stores,
            makeSession(deviceIds),
            LOCAL_DATABASE_ID,
            heads,
            membersFrom(heads)
        );
        let active = true;
        const check = () => {
            if (!active) {
                throw new Error("Exchange retired");
            }
        };
        await history!.record(check, descendant);
        const result = history!.exportReport(check, async () => {
            active = false;
            return [];
        });
        await expect(result).rejects.toThrow("Exchange retired");
    });

    it("opens only for a complete verified roster bound to the observer database", async () => {
        const stores = createStores();
        const complete = makeReports();

        await expect(
            openHistory(stores, {
                participants: complete.map((participant) =>
                    participant.deviceId === "phone" ? report("phone", "replacement-db") : participant
                ),
            })
        ).resolves.toBeUndefined();
        await expect(
            openHistory(stores, {
                participants: complete.map((participant) =>
                    participant.deviceId === "tablet" ? { deviceId: "tablet", status: "unknown" as const } : participant
                ),
            })
        ).resolves.toBeUndefined();
        expect(stores.openedKinds).toEqual([]);

        const reducedIds = ["phone", "laptop"];
        const reduced = await openHistory(stores, {
            session: makeSession(reducedIds),
            participants: makeReports(reducedIds, sameAnchor(reducedIds, "note", "3-shared")),
        });
        expect(reduced).toBeDefined();
        expect(stores.openedKinds).toHaveLength(1);
        const comparison = await reduced!.record(() => {}, descendant);
        expect([...comparison.settled]).toEqual([["note", "3-shared"]]);
        await expect(reduced!.read("note")).resolves.toEqual({ latest: "3-shared" });
    });

    it("records only same-revision files present in every report, independently per file", async () => {
        const stores = createStores();
        const anchors = {
            laptop: [
                { id: "same", rev: "2-agreed" },
                { id: "other", rev: "1-other" },
                { id: "a", rev: "4-shared" },
                { id: 'a"', rev: "4-shared" },
                { id: "dissent", rev: "3-laptop" },
                { id: "missing", rev: "1-missing" },
            ],
            phone: [
                { id: "same", rev: "2-agreed" },
                { id: "other", rev: "1-other" },
                { id: "a", rev: "4-shared" },
                { id: 'a"', rev: "4-shared" },
                { id: "dissent", rev: "3-phone" },
                { id: "missing", rev: "1-missing" },
            ],
            tablet: [
                { id: "same", rev: "2-agreed" },
                { id: "other", rev: "1-other" },
                { id: "a", rev: "4-shared" },
                { id: 'a"', rev: "4-shared" },
                { id: "dissent", rev: "3-phone" },
            ],
            desktop: [
                { id: "same", rev: "2-agreed" },
                { id: "other", rev: "1-other" },
                { id: "a", rev: "4-shared" },
                { id: 'a"', rev: "4-shared" },
                { id: "dissent", rev: "3-phone" },
                { id: "missing", rev: "1-missing" },
            ],
        } satisfies Record<string, readonly Anchor[]>;
        const history = await openHistory(stores, { participants: makeReports(DEVICES, anchors) });

        expect(history).toBeDefined();
        const comparison = await history!.record(() => {}, descendant);
        expect([...comparison.settled]).toEqual([
            ["a", "4-shared"],
            ['a"', "4-shared"],
            ["other", "1-other"],
            ["same", "2-agreed"],
        ]);
        await expect(history!.read("same")).resolves.toEqual({ latest: "2-agreed" });
        await expect(history!.read("other")).resolves.toEqual({ latest: "1-other" });
        await expect(history!.read("a")).resolves.toEqual({ latest: "4-shared" });
        await expect(history!.read('a"')).resolves.toEqual({ latest: "4-shared" });
        await expect(history!.read("dissent")).resolves.toBeUndefined();
        await expect(history!.read("missing")).resolves.toBeUndefined();
        expect(stores.write).toHaveBeenCalledTimes(4);
    });

    it("drops a file from the current comparison when one complete report no longer agrees, preserving its points", async () => {
        const stores = createStores();
        const allReports = makeReports(DEVICES, sameAnchor(DEVICES, "note", "1-agreed"));
        const initial = await openHistory(stores, { participants: allReports });
        const previous = await initial!.record(() => {}, descendant);

        const anchors = { ...sameAnchor(DEVICES, "note", "1-agreed"), tablet: [] };
        const partial = await openHistory(stores, { participants: makeReports(DEVICES, anchors) });
        stores.read.mockClear();
        stores.write.mockClear();
        const comparison = await partial!.record(() => {}, descendant, previous);

        expect([...comparison.settled]).toEqual([]);
        expect(stores.read).not.toHaveBeenCalled();
        expect(stores.write).not.toHaveBeenCalled();
        await expect(partial!.read("note")).resolves.toEqual({ latest: "1-agreed" });
    });

    it("keeps two distinct descendant points, ignores repeats and branches, and retries unavailable ancestry", async () => {
        const stores = createStores();
        const openAt = (revision: string) =>
            openHistory(stores, {
                participants: makeReports(DEVICES, sameAnchor(DEVICES, "note", revision)),
            });

        const base = await openAt("1-base");
        const baseComparison = await base!.record(() => {}, descendant);
        expect([...baseComparison.settled]).toEqual([["note", "1-base"]]);
        await expect(base!.read("note")).resolves.toEqual({ latest: "1-base" });

        const repeated = await openAt("1-base");
        const repeatedAncestry = vi.fn(descendant);
        stores.read.mockClear();
        stores.write.mockClear();
        const repeatedComparison = await repeated!.record(() => {}, repeatedAncestry, baseComparison);
        expect(repeatedComparison.scopeDigest).toBe(baseComparison.scopeDigest);
        expect([...repeatedComparison.settled]).toEqual([["note", "1-base"]]);
        expect(repeatedAncestry).not.toHaveBeenCalled();
        expect(stores.read).not.toHaveBeenCalled();
        expect(stores.write).not.toHaveBeenCalled();

        const middle = await openAt("2-middle");
        const middleComparison = await middle!.record(() => {}, descendant, baseComparison);
        expect([...middleComparison.settled]).toEqual([["note", "2-middle"]]);
        await expect(middle!.read("note")).resolves.toEqual({ latest: "2-middle", previous: "1-base" });

        const newest = await openAt("3-newest");
        const newestComparison = await newest!.record(() => {}, descendant, middleComparison);
        expect([...newestComparison.settled]).toEqual([["note", "3-newest"]]);
        await expect(newest!.read("note")).resolves.toEqual({ latest: "3-newest", previous: "2-middle" });

        const branch = await openAt("2-branch");
        const branchCheck = vi.fn(async () => false);
        const branchComparison = await branch!.record(() => {}, branchCheck, newestComparison);
        expect([...branchComparison.settled]).toEqual([["note", "2-branch"]]);
        expect(branchCheck).toHaveBeenCalledWith("note", "3-newest", "2-branch");
        await expect(branch!.read("note")).resolves.toEqual({ latest: "3-newest", previous: "2-middle" });

        const unavailable = await openAt("4-later");
        const unavailableComparison = await unavailable!.record(
            () => {},
            async () => undefined,
            branchComparison
        );
        expect([...unavailableComparison.settled]).toEqual([]);
        await expect(unavailable!.read("note")).resolves.toEqual({ latest: "3-newest", previous: "2-middle" });

        const retry = await openAt("4-later");
        const retryComparison = await retry!.record(() => {}, descendant, unavailableComparison);
        expect([...retryComparison.settled]).toEqual([["note", "4-later"]]);
        await expect(retry!.read("note")).resolves.toEqual({ latest: "4-later", previous: "3-newest" });
    });

    it("persists across equivalent roster order and isolates remote, local database, observer, and enrolment scopes", async () => {
        const stores = createStores();
        const baseReports = makeReports(DEVICES, sameAnchor(DEVICES, "note", "1-base"));
        const first = await openHistory(stores, { participants: baseReports });
        const baseComparison = await first!.record(() => {}, descendant);

        const reversedIds = [...DEVICES].reverse();
        const reordered = await openHistory(stores, {
            session: makeSession(reversedIds),
            participants: makeReports(reversedIds, sameAnchor(reversedIds, "note", "1-base")),
        });
        await expect(reordered!.read("note")).resolves.toEqual({ latest: "1-base" });
        const reorderedComparison = await reordered!.record(() => {}, descendant, baseComparison);
        expect(reorderedComparison.scopeDigest).toBe(baseComparison.scopeDigest);

        const otherRemote = await openHistory(stores, {
            session: makeSession(DEVICES, "phone", "remote-two"),
            participants: makeReports(DEVICES, sameAnchor(DEVICES, "note", "1-base")),
        });
        await expect(otherRemote!.read("note")).resolves.toBeUndefined();
        stores.read.mockClear();
        stores.write.mockClear();
        const otherRemoteComparison = await otherRemote!.record(() => {}, descendant, baseComparison);
        expect(otherRemoteComparison.scopeDigest).not.toBe(baseComparison.scopeDigest);
        expect(stores.read).toHaveBeenCalledTimes(1);
        expect(stores.write).toHaveBeenCalledTimes(1);

        const otherLocalDatabase = await openHistory(stores, {
            localDatabaseId: "phone-db-copy",
            participants: makeReports(DEVICES, sameAnchor(DEVICES, "note", "1-base"), {
                phone: "phone-db-copy",
            }),
        });
        const otherObserver = await openHistory(stores, {
            session: makeSession(DEVICES, "tablet"),
            localDatabaseId: "physical-db-tablet",
            participants: baseReports,
        });
        const otherEnrollment = await openHistory(stores, {
            participants: makeReports(DEVICES, sameAnchor(DEVICES, "note", "1-base"), {
                desktop: "replacement-physical-db",
            }),
        });

        await expect(otherRemote!.read("note")).resolves.toEqual({ latest: "1-base" });
        await expect(otherLocalDatabase!.read("note")).resolves.toBeUndefined();
        await expect(otherObserver!.read("note")).resolves.toBeUndefined();
        await expect(otherEnrollment!.read("note")).resolves.toBeUndefined();
    });

    it("reuses settled files after publication progress changes and reads only changed candidates", async () => {
        const stores = createStores();
        const initialAnchors = Object.fromEntries(DEVICES.map((deviceId) => [deviceId, pairAnchors("1-a", "1-b")]));
        const initialParticipants = makeReports(DEVICES, initialAnchors);
        const initial = await openHistory(stores, { participants: initialParticipants });
        const previous = await initial!.record(() => {}, descendant);

        const nextAnchors = Object.fromEntries(DEVICES.map((deviceId) => [deviceId, pairAnchors("1-a", "2-b")]));
        const nextParticipants = makeReports(DEVICES, nextAnchors, {}, 20);
        expect(nextParticipants[0].evidence.through).not.toBe(initialParticipants[0].evidence.through);
        expect(nextParticipants[0].fingerprint).not.toBe(initialParticipants[0].fingerprint);
        stores.read.mockClear();
        stores.write.mockClear();
        const next = await openHistory(stores, { participants: nextParticipants });

        const comparison = await next!.record(() => {}, descendant, previous);

        expect([...comparison.settled]).toEqual([
            ["a", "1-a"],
            ["b", "2-b"],
        ]);
        expect(stores.read).toHaveBeenCalledTimes(1);
        expect(stores.read.mock.calls[0][0].key).toBe('file:"b"');
        expect(stores.write).toHaveBeenCalledTimes(1);
        expect(stores.write.mock.calls[0][0].key).toBe('file:"b"');
    });

    it("keeps completed file updates when another file has unavailable ancestry, then retries the held file", async () => {
        const stores = createStores();
        const openPair = (a: string, b: string) =>
            openHistory(stores, {
                participants: makeReports(
                    DEVICES,
                    Object.fromEntries(DEVICES.map((deviceId) => [deviceId, pairAnchors(a, b)]))
                ),
            });

        const initial = await openPair("1-a", "1-b");
        const initialComparison = await initial!.record(() => {}, descendant);

        const next = await openPair("2-a", "2-b");
        const ancestry = vi.fn(async (fileId: string) => (fileId === "a" ? undefined : true));
        const partialComparison = await next!.record(() => {}, ancestry, initialComparison);
        expect([...partialComparison.settled]).toEqual([["b", "2-b"]]);
        await expect(next!.read("a")).resolves.toEqual({ latest: "1-a" });
        await expect(next!.read("b")).resolves.toEqual({ latest: "2-b", previous: "1-b" });

        const retry = await openPair("2-a", "2-b");
        stores.read.mockClear();
        stores.write.mockClear();
        const retryComparison = await retry!.record(() => {}, descendant, partialComparison);
        expect([...retryComparison.settled]).toEqual([
            ["a", "2-a"],
            ["b", "2-b"],
        ]);
        expect(stores.read).toHaveBeenCalledTimes(1);
        expect(stores.read.mock.calls[0][0].key).toBe('file:"a"');
        await expect(retry!.read("a")).resolves.toEqual({ latest: "2-a", previous: "1-a" });
        await expect(retry!.read("b")).resolves.toEqual({ latest: "2-b", previous: "1-b" });
    });

    it("preserves earlier writes after a later local write failure and safely retries", async () => {
        const stores = createStores();
        const openPair = (a: string, b: string) => {
            const anchorsByDevice = Object.fromEntries(DEVICES.map((deviceId) => [deviceId, pairAnchors(a, b)]));
            return openHistory(stores, { participants: makeReports(DEVICES, anchorsByDevice) });
        };

        const initial = await openPair("1-a", "1-b");
        const initialComparison = await initial!.record(() => {}, descendant);
        const next = await openPair("2-a", "2-b");
        let failNextBWrite = true;
        stores.write.mockImplementation(async ({ key }) => {
            if (key === 'file:"b"' && failNextBWrite) {
                failNextBWrite = false;
                throw new Error("Local write interrupted");
            }
        });

        await expect(next!.record(() => {}, descendant, initialComparison)).rejects.toThrow("Local write interrupted");
        await expect(next!.read("a")).resolves.toEqual({ latest: "2-a", previous: "1-a" });
        await expect(next!.read("b")).resolves.toEqual({ latest: "1-b" });

        stores.write.mockImplementation(async () => {});
        const retry = await openPair("2-a", "2-b");
        const retryComparison = await retry!.record(() => {}, descendant, initialComparison);
        expect([...retryComparison.settled]).toEqual([
            ["a", "2-a"],
            ["b", "2-b"],
        ]);
        await expect(retry!.read("a")).resolves.toEqual({ latest: "2-a", previous: "1-a" });
        await expect(retry!.read("b")).resolves.toEqual({ latest: "2-b", previous: "1-b" });
    });

    it("checks the lifecycle guard after ancestry awaits and before writing", async () => {
        const stores = createStores();
        const openAt = (revision: string) =>
            openHistory(stores, {
                participants: makeReports(DEVICES, sameAnchor(DEVICES, "note", revision)),
            });

        const initial = await openAt("1-base");
        const initialComparison = await initial!.record(() => {}, descendant);
        const next = await openAt("2-next");
        let retired = false;
        const check = () => {
            if (retired) {
                throw new Error("Exchange retired");
            }
        };
        const isDescendant = async () => {
            retired = true;
            return true;
        };

        await expect(next!.record(check, isDescendant, initialComparison)).rejects.toThrow("Exchange retired");
        await expect(next!.read("note")).resolves.toEqual({ latest: "1-base" });
    });
});
