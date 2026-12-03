# 09. A native UI: the decision (N-1)

**Decided on 3 December 2026: keep the WebView for drawing.**

The other plans move all computing out of the page. This one is about the screens themselves: whether to keep drawing
them with the WebView or to rewrite them in a native Rust UI toolkit. **It is a decision, not a work plan.** The
recommendation is to keep the WebView.

## What the screens are today

- **The IDE** draws its UI (about 98,000 lines of TypeScript/React) in the system WebView: WebView2 on Windows,
  WebKitGTK on Linux. The code editor is Monaco (VS Code's editor) and the terminal is xterm.js.
- **The Studio** (about 340,000 lines, vendored from the web repository) draws its screens in a frame inside it.
- This is how VS Code, Cursor, Windsurf, Positron and JupyterLab desktop are built.

## Where the time goes

Measured on 3 December:

- **Opening a module** took 0.35 to 5 s. The cause was loading code (`tauri dev` serving 1,346 files one by one), not
  drawing. Preloading fixed it: 0.03 to 0.1 s in a build, 0.2 to 0.5 s under `tauri dev`.
- **Slow operations** were computing in JavaScript and moving data into the page.

A native UI would not have changed either; the other plans do.

## Options

| | A. Keep the WebView for drawing (recommended) | B. Rewrite in a native toolkit | C. Native panels for a few heavy views |
|---|---|---|---|
| What | The other plans make the page a thin client: it shows what Rust computed | Rewrite every screen of the IDE and the Studio in gpui (Zed's), Slint, egui or iced; replace Monaco and xterm.js | Draw the data grid, big charts and the canvas with `wgpu` in native child windows over the WebView |
| Work | Covered by plans 01 to 10 | Most of a year or more: about 440,000 lines of UI, an editor with language servers and a terminal (Zed, the closest example, has a full-time team) | Months; Tauri does not composite native surfaces into the WebView, so windows must be positioned over it, with focus, scrolling and DPI problems |
| Gains | Native speed where it matters (data, training, analytics) | Lower memory (a WebView costs 150 to 300 MB), native look | Smooth 10M-point charts and grids |
| Loses | WebView memory stays; UI is as fast as a good web app | Shared screens with the website: every change made twice; a long delay | Complexity; two drawing systems |

## Recommendation

**A.** Revisit C for one view at a time only if a measured screen stays slow after plans 03 and 05: the Data Hub grid
on 10M rows, or a scatter plot of 5M points. Even then, try WebGL in the page first (the Dashboard can draw with it).

## If B is chosen anyway

It needs a plan of its own. It should begin with a two-week spike: the Data Hub's dataset list and grid in gpui or
Slint, fed by the same Rust services, compared with the WebView version on memory, start-up time and scrolling. Do it
after the MVS; it is months of work.
