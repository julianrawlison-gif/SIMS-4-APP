# Sims 4 Mod Scanner

Finds duplicate, outdated, broken and clashing mods in your Sims 4 `Mods` folder, moves problem files to a safe quarantine folder, and installs the updates you download.

Two ways to use it, built from the same code:

- **Windows app**: scans, quarantines and restores with one click, and watches your Downloads folder to install mod updates for you.
- **Website** (`docs/index.html`, hosted on GitHub Pages): scans in your browser and gives you a PowerShell script for cleanup.

Not affiliated with or endorsed by Electronic Arts or Maxis.

## What it finds

| Check | How |
|---|---|
| Exact duplicates | Same file contents (SHA-256), even with different names |
| Same mod installed twice | Matching names once version numbers are stripped, identical resources, or the same Python modules in script mods. Keeps the newest |
| Already inside a merged package | Every resource in a file, with identical content, also exists in a bigger merged file |
| Likely outdated | Older copy next to a newer one, your known-broken list, or a file date before the latest game patch (script mods are high risk) |
| Conflicts | Two mods changing the same game data (tuning, interactions, assets) |
| Folder & file problems | Script mods more than 1 folder deep, packages more than 5 deep, unextracted zips, corrupt or truncated files, Sims 3 content |

| Error logs | Reads the game's `lastException` files, explains each error in plain English, ranks the likely causes, and points to the exact file: script mods by their code, and broken objects (beds, sofas and the like) by searching inside every package for the object named in the error |

Everything runs on your own computer. Nothing is uploaded.

## Using the Windows app

1. Download `Sims 4 Mod Scanner_x.y.z_x64-setup.exe` from **Releases** and run it. It installs for your user only, with no admin rights needed.
   - **"Windows protected your PC"?** The app isn't code-signed yet. Click **More info → Run anyway**.
2. Click **Scan my Mods folder**. The app finds your Mods folder automatically, including under OneDrive.
3. Review the tabs. Extra copies, older versions and broken files are pre-selected. Click **Quarantine selected files**. Files move to `Desktop\Sims4_Mod_Quarantine_<date>` with their subfolders. Nothing is deleted, and **Undo** puts them back.
4. **Updates:** open the **Update checklist** tab and click **Find update** on a mod to search CurseForge, Patreon, Tumblr, Mod The Sims and The Sims Resource. Download the new version in your browser as usual. The app notices it in your Downloads folder and offers to **Install** it: it unzips it, puts it in the same folder as the old version, and moves the old version to quarantine.
5. Close The Sims 4 before moving or installing mods.

6. **Errors, save loops, Sims resetting?** Play until it happens, quit, reopen the app and scan. The **Error logs** tab reads the game's latest error log automatically. Fix the top item first, then play again and check for a new log.

7. **Troubleshoot tab** (app only):
   - **Live error alerts.** While you play, the app watches the game's error log and alerts you with a Windows notification the moment a new broken object or failing mod appears.
   - **Script mods switch.** Turns every `.ts4script` off in one click by moving them to `Mods_Disabled_by_Scanner` next to your Mods folder, and puts them back with one click.
   - **Guided 50/50 test.** Finds the one mod behind a problem: each round the app switches off half the suspects and clears the game cache, you test the game and click *It's still broken* or *It works now*. It keeps a mod's `.package` and `.ts4script` together, survives closing the app, puts everything back when it's done or stopped, and selects the culprit for quarantine. Close the game before each answer.

8. **Lot CC finder** (Troubleshoot tab): pick a lot or room from your Library. The app reads its blueprint, lists exactly which of your CC files it uses, shows missing CC, flags lot files that are duplicates, outdated, conflicting or named in your error log, and can run the 50/50 test on just that lot's CC (much faster than testing all of it). The website version takes the lot's `.blueprint` file.

Your saved mod pages and the quarantine history stay on your computer.

## Building it yourself

Every push to `main` builds the Windows installer on GitHub Actions. Open the **Actions** tab, select the latest run, and download **Sims4ModScanner-Windows** under *Artifacts*.

To publish a release:

```bash
git tag v0.1.0
git push origin v0.1.0
```

This creates a **draft release** with the installer attached. Review it on GitHub and click **Publish**.

### Local development (Windows)

Prerequisites: [Rust](https://rustup.rs), Node.js 18+, and the WebView2 runtime (already included in Windows 10/11).

```bash
npm install
python build_ui.py          # rebuild ui/ and docs/ after editing ui-src/
npm run tauri dev           # run the app
npm run tauri build         # build the installer into src-tauri/target/release/bundle/
npm test                    # scanner engine tests
cargo test --manifest-path src-tauri/Cargo.toml   # file-safety tests
```

### Project layout

```
ui-src/template.html   page layout and the website features
ui-src/core.js         scan engine (package/script parsing, duplicate/conflict logic), shared by app and website
ui-src/desktop.js      app-only features: disk access, quarantine, Downloads watcher, installer
build_ui.py            combines the three into ui/index.html (app) and docs/index.html (website)
src-tauri/src/lib.rs   Rust backend: list/read/hash files, move files, unzip and install updates, watch Downloads
ui-src/logs-ui.js      Error logs tab
ui-src/troubleshoot.js Troubleshoot tab: live alerts, script mods switch, guided 50/50 test
ui-src/lot-ui.js       Lot CC finder
tests/                 engine and log-reader tests, plus a simulated backend for browser testing
```

### Safety

The backend only moves files between your Mods folder and the quarantine folder, and only installs into your Mods folder. Relative paths containing `..` are rejected, zip entries can't escape the target folder, and moves never overwrite: a name clash becomes `file (2).package`. These cases are covered by `cargo test`.

## Website version

Turn on GitHub Pages under **Settings → Pages → Deploy from a branch → `main` / `/docs`**.

## License

MIT
