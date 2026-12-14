# FrozenRun Auto-Updates

## Publishing configuration

FrozenRun uses `electron-updater` with the GitHub publisher configured for `nick368747/Bot` and a Windows NSIS installer. electron-builder publishes the installer, its blockmap and the `latest.yml` update manifest. The installed application checks for releases on Windows only.

At the time this change is prepared, the public release history ends at `v3.1.0`. Source version `3.1.1` was built by Actions but not published as a GitHub Release. This change advances the source version to `3.1.2`. Existing installations will not discover `3.1.2` until that release and its update metadata have actually been published.

## Release checklist

1. Merge the reviewed pull request into `main`.
2. Run the **Build FrozenRun Windows Installer** workflow on `main` with `publish_release=true`.
3. Verify that the GitHub Release `v3.1.2` is public and contains `FrozenRun-Setup-3.1.2.exe`, its `.blockmap`, and `latest.yml`.
4. Open `latest.yml` and verify the version, installer filename, download URL and SHA-512 checksum.
5. Install the published 3.1.2 installer on a clean Windows test machine.
6. Test an upgrade from the previous installed build, verify the progress UI, confirm installation, restart, and check that the app reports version 3.1.2.

Do not publish from a feature branch. The workflow is intended to publish from `main` or a release tag, not from a review branch.

## Runtime behaviour

- The packaged Windows app checks once shortly after startup and then every six hours.
- Manual and scheduled checks share one in-flight request, preventing duplicate concurrent update downloads.
- Downloads start automatically when a release is found. Installation is manual by default and requires the user to click **Update installieren**.
- Users may opt into installation when the app is quit from the Desktop settings.
- The app only calls `quitAndInstall()` after the updater reports `update-downloaded`.
- Status, download progress, availability and errors are forwarded to all open FrozenRun windows.
- Development builds and non-Windows platforms do not attempt to self-update.

## What automation cannot prove

CI can lint the source, run tests and build an NSIS installer. It cannot prove the complete upgrade path on a real Windows machine. Before announcing an update, test the actual published release from an older installed build with a normal user account and a working network connection. Code signing and SmartScreen reputation are separate from `latest.yml` update metadata; signing is not configured in this repository.
