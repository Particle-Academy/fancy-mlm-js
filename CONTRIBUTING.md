# Contributing to @particle-academy/fancy-mlm (Node)

Notes for anyone, human or agent, working ON this package's code. How to USE the
package is in [AGENTS.md](./AGENTS.md); what it is, is in [README.md](./README.md).
`CLAUDE.md` is a symlink to this file, so Claude Code reads these notes when it
works in this repo.

## Develop

```bash
npm install
npm test       # builds, then vitest (mirrors the PHP test vectors)
npm run build  # tsup -> dist (ESM + CJS + types)
npm run lint   # tsc --noEmit
```

- Tests sit beside the code (`src/**/*.test.ts`). `tests/dist.test.ts` tests the
  built files, because a bundler can change what the source tests see.
- A new error class also goes in the list at the end of `attribution/errors.ts`.
- **Parity with PHP.** Both packages run the `mlm/*` suites of
  [`fancy-conformance`](https://github.com/Particle-Academy/fancy-conformance)
  from the installed dev dependency (`tests/conformance.test.ts`): plans and
  rewards, attribution, and sponsor correction. A behaviour change lands there
  first. Move `PINNED_SUITE_VERSION` and the range in `package.json` together.
- The package has zero runtime dependencies.

## Changelog

Update `CHANGELOG.md` (`## [Unreleased]`) in the same commit as the change.
