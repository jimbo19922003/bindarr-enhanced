# Automated candidate catalog builds

`build-pokemon-catalog.yml` builds candidate metadata bundles from a resolved, pinned upstream checkout. It runs the catalog regression tests before compiling, builds upstream in a restricted Docker container, packages the selected language exports with their full upstream LICENSE, then imports the actual bundle into a disposable SQLite database. It verifies stable scanner-facing IDs, preservation of existing price fields and collection references, counts and repeat-import behavior before uploading a GitHub Actions artifact. The validator never imports the application's configured database module or opens a production database.

The compiler container receives only the public upstream checkout, one read-only compiler script and an output directory. The upstream checkout is mounted read-only and copied into temporary container storage. There is no application source, deployment environment, database volume, Docker socket or production secret mounted in it. Network access is required for locked dependencies and upstream's asset metadata manifest. Resources and job runtime are limited. The Bun major-version base image is not a digest-pinned reproducible toolchain; generated file hashes remain validated independently.

## Triggers and delivery boundary

The first release-branch push touching pipeline files starts a candidate build. A manual input can pin a commit and select languages; defaults are English and Japanese. GitHub schedules execute from the default branch, so the six-hour schedule will not take effect merely because this file exists on a release branch. Workflow-dispatch discovery likewise depends on the repository's default-branch workflow registration. After this release merges, the schedule produces new candidate bundles; this version may rebuild unchanged upstream data rather than reusing previous build artifacts.

The workflow uploads a versioned, validated artifact with 30-day retention. The release publisher promotes the verified manifest, license, correction report, validation report, and per-language JSON assets to a prerelease catalog download. Artifacts contain metadata JSON and image references, not image files or scanner embeddings. The running application discovers verified releases, downloads only requested installed languages, validates checksums and counts, and transactionally imports them; automatic installation never silently selects an unknown release.

A real candidate was built and validated for upstream commit `f4c5c759a18d154fba6de71d96c49a56eac73602`: English 21,439 cards / 206 sets and Japanese 13,361 cards / 204 sets. The published tag is `pokemon-catalog-f4c5c759a18d154fba6de71d96c49a56eac73602-20261203-1`.

## Deployment gate

The workflow and release source do not install data into a particular live server or enable strict local mode. That remains an operator action after instance-specific backup, readiness review, and rollback planning. Application deployment is also separate from metadata publication.
