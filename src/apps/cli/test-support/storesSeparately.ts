import { mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

/**
 * Checks whether the temporary directory can hold both names as separate files.
 *
 * Case-insensitive and normalisation-insensitive file systems, such as APFS, treat some of the names
 * used by the collision tests as one file, so those tests cannot create their fixture there.
 */
export function storesSeparately(first: string, second: string): boolean {
    const directory = mkdtempSync(join(tmpdir(), "livesync-cli-names-"));
    try {
        writeFileSync(join(directory, first), "");
        writeFileSync(join(directory, second), "");
        return readdirSync(directory).length === 2;
    } finally {
        rmSync(directory, { recursive: true, force: true });
    }
}
