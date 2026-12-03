# Enterprise features (`ee/`)

Code in this folder, and any file with `.ee.` in its name anywhere in the repository, is licensed under the [DLWAY Enterprise License](LICENSE.md), not the DLWAY Community License that covers the rest of the desktop app.

In short: you may read it, and copy and change it to develop and test, but using it in production needs a DLWAY Enterprise Agreement. See [../docs/licensing.md](../docs/licensing.md).

## What belongs here

Features sold to businesses under an Enterprise Agreement, for example single sign-on, organisation-wide administration and audit, and installation-level policy controls. Nothing has been moved here yet: everything DLWAY ships today is under the Community License.

## Rules for code in this folder

- Community code must not import from `ee/` unless the import is optional and DLWAY works fully without it (check with a feature flag or licence check, and keep the community path complete).
- Enterprise code may import community code.
- Keep the licence boundary visible: put enterprise code in `ee/` (or name the file `*.ee.ts`, `*.ee.tsx` or `*.ee.rs` when it has to sit beside community code), never mixed into a community file.
- Nothing builds this folder yet. The first code added here has to be wired into the TypeScript or Rust build.
