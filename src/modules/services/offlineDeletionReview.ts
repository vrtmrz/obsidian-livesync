import type { Confirm } from "@vrtmrz/livesync-commonlib/compat/interfaces/Confirm";
import type { OfflineDeletionLimitReport } from "@vrtmrz/livesync-commonlib/compat/serviceFeatures/offlineScanner";
import { $msg } from "@/common/translation";

/** The number of paths which the dialogue about a stopped start-up scan shows at once. */
const PREVIEW_COUNT = 10;
/** The number of paths which the folded list of that dialogue holds. Paths beyond it are counted, not named. */
const FOLDED_COUNT = 1000;

/**
 * Write a path as inline code, whatever backticks it contains.
 * @remarks A code span ends at a run of backticks as long as the one which opened it, so the fence is longer than
 * any run in the path. The rest of the path is then shown as it is, without being read as Markdown.
 */
export function asInlineCode(path: string): string {
    const longestRun = Math.max(0, ...(path.match(/`+/g) ?? []).map((run) => run.length));
    const fence = "`".repeat(longestRun + 1);
    const pad = path.startsWith("`") || path.endsWith("`") ? " " : "";
    return `${fence}${pad}${path}${pad}${fence}`;
}

/**
 * List the paths of a stopped start-up scan for its dialogue.
 * @param paths - Every path which the scan would have recorded as deleted.
 * @param more - Text for the paths which a list leaves out, given their number.
 * @param foldedTitle - Title of the folded list, given the total number of paths.
 * @returns The first paths, and, when there are more, how many, followed by a folded list of up to a thousand of them.
 */
export function listOfflineDeletionPaths(
    paths: readonly string[],
    more: (count: number) => string,
    foldedTitle: (count: number) => string
): string {
    const shown = paths.slice(0, PREVIEW_COUNT).map((path) => `- ${asInlineCode(path)}`);
    if (paths.length <= shown.length) {
        return shown.join("\n");
    }
    const folded = paths.slice(0, FOLDED_COUNT).map((path) => `> - ${asInlineCode(path)}`);
    if (paths.length > folded.length) {
        folded.push(">", `> ${more(paths.length - folded.length)}`);
    }
    // An empty line ends a list, so that the line which follows is not read as part of its last item.
    return [
        ...shown,
        "",
        more(paths.length - shown.length),
        "",
        `> [!DETAILS]- ${foldedTitle(paths.length)}`,
        ...folded,
    ].join("\n");
}

/**
 * Ask whether to record the offline deletions which stopped the start-up scan.
 * @param confirm - The dialogues of the host.
 * @param report - The paths which the stopped scan would have recorded as deleted, and its limit.
 * @returns True only when a person chose to record them for this start-up.
 * @remarks The first button keeps Self-hosted LiveSync stopped. A dialogue gives the keyboard focus to its first
 * button, so neither a stray key press nor a dismissed dialogue records the deletions.
 */
export async function askToRecordOfflineDeletionsOnce(
    confirm: Pick<Confirm, "askSelectStringDialogue">,
    { paths, limit }: OfflineDeletionLimitReport
): Promise<boolean> {
    const KEEP_STOPPED = $msg("offlineDeletionReview.optionKeepStopped");
    const RECORD_ONCE = $msg("offlineDeletionReview.optionRecordOnce");
    const hasHiddenPaths = paths.length > FOLDED_COUNT;
    let listed = listOfflineDeletionPaths(
        paths,
        (count) => $msg("offlineDeletionReview.msgMore", { count: `${count}` }),
        (count) =>
            hasHiddenPaths
                ? $msg("offlineDeletionReview.titleFirstPaths", { shown: `${FOLDED_COUNT}`, count: `${count}` })
                : $msg("offlineDeletionReview.titleAllPaths", { count: `${count}` })
    );
    if (hasHiddenPaths) {
        listed += "\n\n" + $msg("offlineDeletionReview.msgConfirmationScope", { count: `${paths.length}` });
    }
    // The paths are inserted afterwards, so that a `$` in a file name is not read as a replacement pattern.
    const message = $msg("offlineDeletionReview.msgStopped", {
        count: `${paths.length}`,
        limit: `${limit}`,
    }).replace("${paths}", () => listed);
    const answer = await confirm.askSelectStringDialogue(message, [KEEP_STOPPED, RECORD_ONCE], {
        defaultAction: KEEP_STOPPED,
        title: $msg("offlineDeletionReview.titleStopped"),
    });
    return answer === RECORD_ONCE;
}
