# Third-party source provenance

These are maintained source copies, not automatically updated dependencies.
Original copyrights and license terms remain applicable. Modified source files
carry notices. Keep this record, license files and regression tests when editing.

| Source | Exact upstream commit | Copied files | License |
|---|---|---|---|
| [GhabiX/pi-background-job](https://github.com/GhabiX/pi-background-job) | `08389a029beb721429db80bf2f58b44396aebc11` | `extensions/background-jobs/{core,index}.ts`, `test/background-job*.test.mjs` | Copyright 2026 GhabiX, [Apache-2.0](licenses/Apache-2.0-GhabiX.txt) |
| [GhabiX/pi-btw-cached](https://github.com/GhabiX/pi-btw-cached) | `c7d9867b6d2f5efe69de69264f04b9cdfae0b55a` | `extensions/btw/index.ts`, `test/btw-host.test.mjs` | Copyright 2026 GhabiX, [Apache-2.0](licenses/Apache-2.0-GhabiX.txt) |
| [deckhouse/virtualization/ai/pi](https://fox.flant.com/deckhouse/virtualization/ai/pi) | `7a66ceb37693d0d971a635b4484d65aca43d5b49` | `extensions/golangci-lint` | Internal source copy; no standalone license file |

Local changes:

- Background jobs check the effective shell command before spawning.
- Private log/record modes; a shared 8 MiB hard log cap and continued output draining.
- Quoted, explicitly untrusted model-facing event output.
- Side-request abort, deadline and separate usage status, preserving request-prefix design.
- Portable test loading with the installed Pi SDK and additional regression tests.

## Verification

`third-party.lock.json` is the machine-readable inventory: source commits and
SHA-256 hashes for every vendored file and license. Check it offline with:

```sh
npm run third-party:check
```

Rules:

- **exact files** (WASM, licenses) must hash to the recorded value;
- **modified files** (`modified: true`) are hashed in their local form; the
  upstream commit remains their base, so a future update must reintroduce or
  adapt the local changes deliberately;
- files under `vendor/` and `licenses/` must all be listed;
- `npm run third-party:lock` refreshes existing hashes after an intentional
  update. It never downloads upstream and never adds undeclared files.

There is no automatic upstream updater. Updates are a reviewed change: fetch the
pinned upstream commit/tarball, update the copy, run the tests, then refresh the
lock.

## Bash grammar

`vendor/tree-sitter-bash/tree-sitter-bash.wasm` and its LICENSE are copied from the
official `tree-sitter-bash@0.25.1` npm tarball (git head
`801326684a26ffc4e749bb016c50c6c30bdfa345`), MIT. No native build scripts were run.
The `web-tree-sitter` runtime version is recorded in package-lock.json.

- Source: https://registry.npmjs.org/tree-sitter-bash/-/tree-sitter-bash-0.25.1.tgz
- Tarball SHA-512 (verified against npm metadata before extraction):
  `7hMytuYIMoXOq24yRulgIxthE9YmggZIOHCyPTTuJcu6EU54tYD+4G39cUb28kxC6jMf/AbPfWGLQtgPTdh3xw==`
- WASM SHA-256:
  `8292919c88a0f7d3fb31d0cd0253ca5a9531bc1ede82b0537f2c63dd8abe6a7a`

The `todo` tool and panel are written locally; Maki `todo_write` (MIT) and
`@juicesharp/rpiv-todo` (MIT) informed the behaviour, but no code is copied.

The `question` tool is adapted from Pi's official `questionnaire.ts` example
(Pi is MIT); it was rewritten for Maki-style multi-select, free-text answers and
dismissal, with no rpiv/third-party code copied.

Partial-output labeling and read tracking are written locally.
