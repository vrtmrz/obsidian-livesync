# AI Coding Assistant Instructions

Keep work within the agreed scope and preserve existing user changes. Use the
[documentation index](docs/README.md) to select relevant implementation
references, ADRs, proposals, and historical records. When a recorded status
changes, update its publication note and supporting references in the same
change. Preserve the original decision date, reviewed-version baseline, and
follow-ups. Mark frozen
or superseded documents at their entry point, link the maintained reference,
distinguish history from current instructions, and preserve existing links.

## Documentation and prose

- Before changing documentation, user-facing text, or settings, read
  [terminology](docs/terms.md), the [glossary](docs/glossary.md),
  [settings](docs/settings.md) (and [Japanese settings](docs/settings_ja.md)),
  [troubleshooting](docs/troubleshooting.md), and this
  [development guide](devs.md).
- Follow [terminology and spelling rules](docs/terms.md): British English,
  `-ise` and `-isation`, Oxford commas, logical punctuation, single quotation
  marks, and no contractions. Use 'dialogue', 'plug-in', 'Self-hosted LiveSync'
  or 'this plug-in', and 'LiveSync mode' for explanatory prose. Preserve exact
  interface labels, identifiers, commands, package names, and quotations.
  Reply in the user's language.
- Follow [release-note guidance](devs.md#release-notes). Structure substantive
  entries as the user-visible outcome first, followed by how it is achieved and
  relevant conditions, defaults, limitations, or required actions. For pull
  requests which explain only the implementation, consult the issue or design
  decision, verify the claimed outcome against the change and its evidence, and
  distinguish removing a cause from reducing its occurrence, detecting a
  problem, or improving recovery.

## Architecture and source ownership

- Follow [Service composition and legacy Modules](devs.md#service-composition-and-legacy-modules).
  Check existing hooks and discuss unclear ownership or extensions to a shared
  Service with a maintainer where practicable.
- Keep file properties, size, and paths in Metadata and file content in
  Chunks. Do not store raw content in Metadata; see
  [Data structures](docs/datastructure.md).
- Prefer [Fast Setup (Simple Fetch)](docs/glossary.md) for initial replication
  on a secondary device. It uses streaming replication for speed and delays
  local file reflection to suppress temporary synchronisation warnings.
- Flag files at the Vault root can stop start-up or trigger recovery. Consult
  the [glossary](docs/glossary.md), [troubleshooting](docs/troubleshooting.md),
  and [recovery guidance](docs/recovery.md) for flag-file and SCRAM behaviour
  before recommending recovery actions.
- Treat [`@vrtmrz/livesync-commonlib`](devs.md#commonlib-dependency) as the
  authoritative shared package. Make its changes in that repository, validate
  the packed artefact and downstream consumer, and update the exact dependency
  here. Do not recreate a `src/lib` mirror or generated `_types` fallback.
- Treat [`src/apps`](src/apps) as independent CLI, WebApp, and WebPeer
  applications. CLI unit tests belong beside their source in
  [`src/apps/cli`](src/apps/cli); CLI end-to-end tests are in
  [`test/e2e-cli`](test/e2e-cli) and use the scripts in
  [`src/apps/cli/package.json`](src/apps/cli/package.json).
- Follow [Source layout](devs.md#source-layout) for code ownership and
  imports, and keep `src/common/core/` host-independent.

## Failure assessment and recovery

- Establish intended behaviour from the [conflict policy](devs.md#conflict-merge-policy)
  and [revision-provenance contract](docs/specs_conflict_resolution.md). A
  visible conflict which preserves both versions can be correct; manual
  selection alone does not establish a serious defect.
- Assess preservation of user edits and required revision ancestry separately
  from extra work, delays, or duplicate internal records. A successful
  automatic merge or an empty queue does not prove correct recovery. Check
  contents and history, safe convergence, and behaviour after restart where
  applicable.
- Distinguish data still present on a device or in readable history from
  irretrievable loss. Verify that a recovery source contains the affected
  edits, and follow [recovery guidance](docs/recovery.md) before recommending
  a rebuild or reset which could discard unique work.
- Give demonstrated irreversible loss particular weight. Describe the burden
  of safe manual conflict resolution without treating automation as a
  correctness requirement. If preservation, recovery, impact, or the
  appropriate response is unclear, review evidence and alternatives with the
  collaborating user before changing the design or accepting the risk, and
  continue independent investigation.

## Validation

- For code changes, run `npm run check` for type checking, ESLint, and Svelte
  checks, plus `npm run test:unit`. Run `npm run test:unit:coverage` when
  coverage is required. Select focused integration, CLI end-to-end, or real
  Obsidian end-to-end checks for the changed boundary; start only their required
  Docker services.
- Run `npm run build` to compile the production `main.js` bundle. Use
  `npm run dev` for the development watch/build task.
