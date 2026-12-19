# Third-party code and licenses

pi-core includes three source copies. They do not update automatically. Keep the copyright notices, licenses and regression tests when changing them.

[Source inventory and SHA-256 hashes](third-party.lock.json) · [Local development](docs/reference.md#local-checkout)

## Background jobs and side questions

Both projects are copyright 2026 GhabiX and use the [Apache 2.0 license](licenses/Apache-2.0-GhabiX.txt). The links below point to the exact upstream revisions.

### [pi-background-job](https://github.com/GhabiX/pi-background-job/tree/08389a029beb721429db80bf2f58b44396aebc11)

- **Files:** `extensions/background-jobs/core.ts`, `extensions/background-jobs/index.ts` and `test/background-job*.test.mjs`.
- **Local changes:** check the shell command before launch, restrict access to logs and records, and cap combined output at 8 MiB per job. The process keeps draining output after the log fills. Job messages label command output as untrusted.

### [pi-btw-cached](https://github.com/GhabiX/pi-btw-cached/tree/c7d9867b6d2f5efe69de69264f04b9cdfae0b55a)

- **Files:** `extensions/btw/index.ts` and `test/btw-host.test.mjs`.
- **Local changes:** add cancellation, a deadline and separate usage reporting. Keep the original request prefix for cache reuse.

Both test suites load the installed Pi SDK and include local regression tests.

## Bash grammar

The [tree-sitter-bash 0.25.1 npm archive](https://registry.npmjs.org/tree-sitter-bash/-/tree-sitter-bash-0.25.1.tgz) supplied the [WASM grammar](vendor/tree-sitter-bash/tree-sitter-bash.wasm) and [MIT license](vendor/tree-sitter-bash/LICENSE). No native build scripts ran during extraction. [package-lock.json](package-lock.json) pins the `web-tree-sitter` runtime.

- Git revision: `801326684a26ffc4e749bb016c50c6c30bdfa345`
- Archive SHA-512, verified against npm metadata: `7hMytuYIMoXOq24yRulgIxthE9YmggZIOHCyPTTuJcu6EU54tYD+4G39cUb28kxC6jMf/AbPfWGLQtgPTdh3xw==`
- WASM SHA-256: `8292919c88a0f7d3fb31d0cd0253ca5a9531bc1ede82b0537f2c63dd8abe6a7a`

## Verification

Run `npm run third-party:check` offline. It checks files and licenses against the inventory and rejects unlisted files under `vendor/` or `licenses/`.

For an intentional update:

1. Review the upstream revision and license. Update the inventory and this document if the source, revision or file list changes.
2. Copy the files. Preserve or adapt the local changes described above. Entries marked `modified: true` track the local version, not the upstream bytes.
3. Run `npm run test:agent-features` and inspect the diff.
4. Run `npm run third-party:lock`, review the hash changes and run `npm run third-party:check` again.

The lock command only refreshes hashes for declared files. It does not download upstream code or add new files.
