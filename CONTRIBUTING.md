# Contributing to DLWAY IDE

Thank you for helping. This page covers how to set up, what every change must keep true, and how a pull request is reviewed.

## Before you start

- **Licence.** DLWAY is source-available: free for non-commercial use under the [DLWAY Community License](LICENSE.md), with a commercial licence for businesses. Third-party code in this repository keeps its own licence.
- **Contributor License Agreement.** Contributions are accepted under the [CLA](CLA.md), so DLWAY can offer them under its licences. You keep your copyright. Agree to it in your first pull request's description (the CLA says how).
- **Bigger changes.** Open an issue first, so we can agree on the approach before you spend time on it.

## Setting up

You need Windows, Node 24, stable Rust and the Microsoft C++ build tools.

```sh
npm ci
npx tauri dev       # the desktop app, with reload on save
npm run typecheck
npm test            # architecture check and unit tests (vitest)
npm run test:rust
```

## What every change must keep true

1. **It type-checks and the tests pass.** Add tests for new behaviour.
2. **The interface reaches the backend through adapters.** Components and stores must not call Tauri directly; `npm test` fails on a new case.
3. **No secrets in the repository.** Keys, tokens and signing keys stay out of the code and the history.
4. **Third-party code keeps its licence.** Say where it came from, and run `node scripts/third-party-notices.mjs` after changing dependencies.

## Pull requests

- Keep each pull request to one change, with a description of what it does and why.
- A maintainer reviews every pull request. Changes to what the agent may run, how keys are stored or how the app updates get a second look.

## Reporting security problems

Please do not open a public issue. See [SECURITY.md](SECURITY.md).
