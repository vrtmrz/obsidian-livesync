import { getPathNormalizationVersion, type PathIdentitySettings } from "@vrtmrz/livesync-commonlib/settings";
import { haveMatchingRevisionPaths } from "@vrtmrz/livesync-commonlib/conflicts";

/**
 * Check whether two recorded revision paths are equivalent under the configured path identity version.
 *
 * Missing or empty paths return `false`. An absent version compares the original spelling.
 * Version 1 applies NFC and preserves case. Commonlib rejects unsupported versions.
 */
export function areRecordedRevisionPathsEquivalent(
    leftPath: string | undefined,
    rightPath: string | undefined,
    settings: Partial<PathIdentitySettings>
): boolean {
    const version = getPathNormalizationVersion(settings);
    return haveMatchingRevisionPaths(leftPath, rightPath, version);
}
