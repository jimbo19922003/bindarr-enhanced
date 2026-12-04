# Pokemon local-first release acceptance

The local-first implementation, real bundle build, secure release delivery, fallback routing, scanner compatibility checks, rollback path, and Admin controls are complete in this branch. Production rollout still remains an operator action: install a desired language through Admin, enable strict local mode only after verification, and deploy the application commit containing these changes.

## Verified release evidence

- Upstream commit `f4c5c759a18d154fba6de71d96c49a56eac73602` compiled for `en` and `ja` with reviewed compiler scope and both Asian corrections pinned by Git blob hash.
- Disposable full imports verified English at 21,439 cards / 206 sets and Japanese at 13,361 cards / 204 sets.
- Scanner-facing IDs, collection references, retained prices, and repeat-import idempotence passed for both languages.
- Release `pokemon-catalog-f4c5c759a18d154fba6de71d96c49a56eac73602-20261203-1` was published with all eight manifest, license, validation, correction, set, and card assets uploaded.
- The production repository source discovered that release, downloaded each language, verified checksums, and normalized the expected counts.

## Backend and API

- [x] Produce and test-import real compiled upstream bundles.
- [x] Securely deliver and validate versioned release assets; failed imports preserve the prior active snapshot.
- [x] Connect startup/six-hour synchronization and manual preview/apply/set synchronization.
- [x] Serve Pokemon search, set listing, card details, import/rip lookup, and local scanner catalog IDs through the shared routing boundary.
- [x] Preserve ownership, canonical IDs, acquisition costs, collection links, and existing quotes.
- [x] Report metadata, provider-reference/local artwork coverage, persisted repair failures, scanner compatibility, and missing-language state separately.
- [x] Bind local scanner indexes to the exact Milo model fingerprint and reject invalid dimensions or model mismatches.
- [x] Cover failed sync, throttling, missing languages, unchanged commits, transactional rollback, and explicit snapshot activation.

Remote failures follow TCGdex, installed local snapshot, exact CardDex metadata, then exact PokéWallet metadata. Strict local mode remains authoritative and fail-closed. CardDex/PokéWallet metadata is accepted only for a complete, exact English name + set + collector number; ambiguous or truncated results return no card and never mint an unverified identity.

## Pricing

- [x] Validate provider response contracts before price writes.
- [x] Verify physical identity, language, set, collector number, finish/variant, and edition where applicable.
- [x] Preserve local IDs and provider ownership across all price paths.
- [x] Retain underlying market, source currency, source timestamp, and freshness provenance.
- [x] Require native `base_finish`; a variant label alone cannot establish a non-holo physical finish.
- [x] Keep metadata bundles price-free and refresh only owned/decked cards within configured limits.
- [x] Keep CardDex/PokéWallet credentials server-side and expose masked keys, request limits, persisted cooldowns, attribution, and exact fallback order in Admin.
- [x] Keep unpriced or ambiguous records unknown; fallback uses the same identity and freshness gates.

## Admin and operations

- [x] Separate metadata synchronization, artwork coverage/repair, scanner readiness, and market-price status.
- [x] Display per-language snapshot revision, import date, sync/scan progress, failures, model compatibility, and prior snapshot history.
- [x] Require explicit preview/confirmation for full-language installs and rollback.
- [x] Show CardDex as primary and PokéWallet as emergency fallback with masked key state and live persisted budget information.
- [x] Label legacy credentials and retain product-map/local build paths only while their supported scanner/import paths need them.
- [x] Remove the obsolete fresh-database `allow_member_set_builds` migration; existing columns remain untouched for compatibility.

## Housekeeping and release gate

- [x] Update README and release documentation for setup, sync, fallback, rollback, limits, scanner prerequisites, and recovery.
- [x] Audit routes, provider clients, startup jobs, scheduled jobs, migrations, UI controls, tests, dependencies, packaging, and CI touchpoints relevant to the migration.
- [x] Retain operational artwork-repair diagnostics because they are live features with persisted retry state and tests; remove no active compatibility path without a migration.
- [x] Preserve non-Pokémon behavior and retained provider-ID compatibility.
- [x] Preserve the four dashboard tabs, five approved summary cards, Investment Cost label, and rip-completion workflow.

## Remaining operator gate

- [ ] Deploy the application changes to a target instance, install one or both verified language snapshots through Admin, review Admin readiness, and enable strict local mode only after that instance-specific verification.

That final item is intentionally not represented as code completion. It changes a live deployment and cannot be evidenced by tests or a disposable database.
