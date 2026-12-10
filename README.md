# Lalitha Presentation

Weekly meeting presentation app for the BNI Nucleus chapter. It runs from a laptop over HDMI to the projector.

- **The app**: `index.html`. Install it from Chrome or Edge (the Install icon in the address bar) on Mac or Windows. It works offline.
- **Projector window**: opens from the app, or from `index.html?stage=1`.
- **Team upload page**: `upload.html`. Share it from the app (Team uploads → Share on WhatsApp).
- **Google Apps Script for uploads**: `Code.gs`, with step-by-step setup in `apps-script.html`.

Everything is free: GitHub Pages hosting, plus Google Drive storage through your own Apps Script.
No passwords or keys are stored in this repo. The uploads admin key lives only on the laptop running the app.

Shortcuts: → / Page Down = next, ← / Page Up = previous, Space = timer, B = standby, S = random speaker, P = pointer, + / − = zoom, . = black screen, F = full screen (on the projector).

## Desktop apps (Mac & Windows)

Download from the [Releases page](https://github.com/Bhargavramya/lalitha-Presentation/releases/latest):
- **Mac:** `Lalitha-Presentation-x.y.z-Mac.dmg`. The first time, right-click the app → Open (or System Settings → Privacy & Security → Open Anyway).
- **Windows:** `Lalitha-Presentation-Setup-x.y.z.exe`. If SmartScreen appears: More info → Run anyway.

The desktop app loads this site, so every change pushed here reaches Mac, Windows and the web automatically.
To release a new desktop build: bump `desktop/package.json` version and push a tag `vX.Y.Z` with the same number.
