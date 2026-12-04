import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const repository = "https://github.com/vrtmrz/livesync-commonlib.git";
const application = fileURLToPath(new URL("../", import.meta.url));
const usage = "Usage: npm run commonlib:preview -- <branch or full commit SHA>";
const childEnvironment = { ...process.env };
// npm run can export the .npmrc allowlist as an environment override, which
// a child npm install rejects. Let each install read its own npm configuration.
delete childEnvironment.npm_config_allow_scripts;

function run(command, args, cwd, capture = false) {
    return execFileSync(command, args, {
        cwd,
        env: childEnvironment,
        encoding: "utf8",
        stdio: capture ? ["ignore", "pipe", "inherit"] : "inherit",
    });
}

async function installPreview(args, npmPath) {
    const [ref] = args;
    if (args.length !== 1 || !ref || ref.startsWith("-") || !npmPath) {
        throw new Error(usage);
    }
    run("git", ["check-ref-format", "--allow-onelevel", ref], application);
    const work = await mkdtemp(join(tmpdir(), "commonlib-preview-"));
    const source = join(work, "source");
    try {
        run("git", ["init", "--quiet", source], work);
        run("git", ["fetch", "--no-tags", "--depth=1", "--", repository, ref], source);
        run("git", ["switch", "--quiet", "--detach", "FETCH_HEAD"], source);
        const commit = run("git", ["rev-parse", "HEAD"], source, true).trim();

        run(process.execPath, [npmPath, "ci", "--no-audit", "--no-fund"], source);
        run(process.execPath, [npmPath, "run", "build:package"], source);
        const [pack] = JSON.parse(
            run(process.execPath, [npmPath, "pack", "./.package", "--pack-destination", work, "--json"], source, true)
        );
        if (pack?.name !== "@vrtmrz/livesync-commonlib") {
            throw new Error("The build did not produce an @vrtmrz/livesync-commonlib package.");
        }
        const archive = join(work, pack.filename);
        const sha256 = createHash("sha256")
            .update(await readFile(archive))
            .digest("hex");

        run(process.execPath, [npmPath, "install", "--no-save", "--no-audit", "--no-fund", archive], application);
        console.log(
            `Installed Commonlib ${commit} (SHA-256 ${sha256}). Run npm ci to restore the locked dependencies.`
        );
    } finally {
        await rm(work, { recursive: true, force: true });
    }
}

try {
    await installPreview(process.argv.slice(2), process.env.npm_execpath);
} catch (error) {
    console.error(error.message);
    process.exitCode = 1;
}
