# PPK Image Tool

<img width="1112" height="932" alt="image" src="https://github.com/user-attachments/assets/d94d0625-cb4a-4c13-95d9-3b127a48be25" />


Windows/macOS desktop app (Electron + TypeScript) that applies **PPK (post-processed kinematic) GNSS correction** to a folder of drone JPEGs:

1. Reads EXIF GPS + capture times of the images → flight location and UTC time window.
2. Finds the nearest usable **NOAA CORS (NCN)** base station that has data for that date.
3. Downloads that station's daily RINEX observations, its NGS coordinates, and a broadcast ephemeris (multi-GNSS BRDC).
4. Runs bundled **RTKLIB `rnx2rtkp`** (demo5 fork) with your drone's rover observations → PPK trajectory.
5. Interpolates the trajectory at each image timestamp (configurable time offset and antenna→camera lever arm) and writes GPS lat/lon/alt into the EXIF.

You supply: an **image folder** and the drone's **rover raw GNSS observations** (RINEX `.obs/.rnx/.2xo/.2xO…` or u-blox `.ubx`).

## Data sources
The authoritative public CORS source is NOAA NGS's **CORS Network (NCN)**, which includes many USGS/UNAVCO/state stations. Since 1 Nov 2026 the old `geodesy.noaa.gov/corsdata/` HTTP tree is retired; the app uses the **NOAA Open Data (AWS S3) bucket** `noaa-cors-pds`:

| Need | URL |
|---|---|
| Station list/locations/date coverage | `https://geodesy.noaa.gov/CORS/data/kmz/NOAA_CORS_Network.kmz` (cached 7 days) |
| Daily observations | `https://noaa-cors-pds.s3.amazonaws.com/rinex/YYYY/DDD/ssss/ssssDDD0.YYo.gz` (falls back to `.YYd.gz`; Hatanaka decoded in-app) |
| Precise base coordinates | `.../coord/coord_20/ssss_20.coord.txt` (ITRF2020, propagated to the flight epoch with the station velocity) |
| Broadcast ephemeris | `https://igs.bkg.bund.de/root_ftp/IGS/BRDC/YYYY/DDD/BRDC00IGS_R_YYYYDDD0000_01D_MN.rnx.gz` (open, no login) |

Stations are ranked by distance; any that lack a file for the day (or have no coordinates) are skipped automatically and the next nearest is tried. Hourly files are only retained for 2 days upstream, so daily files are used (30 s sampling after 30 days).

## Run from source
Prerequisites: Node 20+, `git`, `make` and a C compiler (Xcode CLT on macOS; MSYS2/MinGW on Windows).

```bash
npm install
npm run rtklib      # builds rnx2rtkp + convbin into resources/bin/<os>-<arch>/
npm start           # builds TypeScript and launches the app
npm test            # unit tests (vitest)
npm run e2e         # real-data end-to-end check (needs internet)
node dist/cli.js <imageDir> <roverFile> [--out dir] [--station id] [--offset sec] [--tz hours] [--quality fix|float|any]
```

## Build installers
```bash
npm run rtklib     # on the target OS first (RTKLIB binaries are per-OS/arch)
npm run dist:mac   # → release/*.dmg
npm run dist:win   # → release/*.exe (NSIS) — run on Windows
```
`.github/workflows/build.yml` builds RTKLIB and installers for Windows, macOS x64 and macOS arm64. The macOS build is unsigned (`identity: null`); add Apple signing/notarisation and a Windows certificate for distribution.

## Settings
- **Output**: new folder (default `<images>_ppk_corrected` sibling folder, originals never touched; small sidecar JSON/CSV and the .pos are copied alongside). Images are never modified in place.
- **Assumed UTC offset**: used only if EXIF has neither GPS date/time stamps nor `OffsetTimeOriginal`. Time priority: GPS stamps > EXIF local time + offset tag > assumed offset.
- **Camera time offset (s)**: added to image time to get GNSS time (shutter latency / clock bias).
- **Lever arm** (forward/right/down, m): antenna→camera offset in the body frame; heading is taken from the course over ground (so it needs ≥0.5 m/s motion).
- **Min. quality**: float or fixed / fixed only / any. Images without a qualifying bracketing solution (gap > 1 s) are skipped and listed in the report.
- Force base station, max baseline, L1 vs L1+L2.

Outputs: corrected JPEGs, `ppk_report.csv` (per-image old/new position, shift, quality, reason if skipped) and `ppk_solution.pos` (RTKLIB trajectory).

## Verification performed
- 18 unit tests: geodesy, GPS/UTC leap seconds, EXIF time resolution, station KML parsing/ranking, URL/coordinate handling, `.pos` parsing, interpolation (offset, gaps, quality, lever arm, antimeridian), EXIF write/read round-trip.
- Hatanaka decoder checked byte-for-byte (apart from header/flag metadata) against NOAA's own uncompressed file for the same station-day.
- End-to-end (`npm run e2e`) with real NOAA data: station AZAM acts as a static "drone", 20 synthetic JPEGs with deliberately wrong GPS; base auto-selected (AZCV had no file that day → fell back to P014, 27 km); all 20 corrected, ~0.36 m horizontal / 0.36 m vertical RMS vs the published coordinate (float solution, 30 s data, 27 km baseline).
- macOS arm64 `.dmg` builds and the packaged app launches with bundled RTKLIB. **Windows build is configured but not run locally** (no Windows host); use the CI workflow.

## Limitations
- You need raw rover GNSS observations; images alone cannot be PPK-corrected. DJI `.obs`/`.bin`-style logs other than RINEX/UBX must be converted first (e.g. with RTKCONV).
- NOAA CORS is US-centric (plus territories/some international sites). Accuracy degrades with baseline length; >30 km warns, fixed solutions are unlikely beyond ~20–30 km with short flights.
- Flights older than 30 days only have 30 s base data (works, but fixes are less likely on short flights); very recent flights depend on NOAA's ingest delay (daily file may not exist until the next day).
- No antenna phase-centre (ANTEX) corrections are applied to rover/base; expect small (cm) vertical biases when antennas differ. Heights are WGS84/ITRF **ellipsoidal**, written to `GPSAltitude` as-is.
- Camera-event (hot-shoe/"mark") times from the GNSS log are not used; matching is by EXIF timestamp, so camera clock accuracy limits results (use the time-offset setting). EXIF capture times without sub-seconds limit accuracy at speed (1 s ≈ 10 m at 10 m/s).
- Only JPEG writing is supported (TIFF/DNG are ignored). XMP position tags (e.g. DJI `AbsoluteAltitude`) are not modified.
- Broadcast-orbit PPK; precise orbits are not used (differential processing largely cancels the difference).

## Map (Esri ArcGIS Maps SDK for JavaScript)

After a run the app shows a map (`@arcgis/core`, bundled locally with esbuild by `npm run build`; no CDN). It plots the base station (blue diamond, labelled `ID · baseline km`) and every image (corrected position; original EXIF position for failures), with a legend with counts and popups (filename, solution, σ, shift).

- Green = good: fixed solution with horizontal σ ≤ threshold (default 0.10 m; "fixed only" checkbox and σ value are configurable and recolour live). Yellow = poor: corrected but float or high σ. Red = unable to correct (no solution / outside coverage / write error).
- Basemap: public Esri World Imagery tiles (no key). Optionally enter an ArcGIS API key to use the `arcgis/imagery` basemap. Offline: the basemap is skipped with a notice; points still display.
- Each run also writes `ppk_result.json` into the output folder; the app reopens the previous run's map on launch.

## Windows build from macOS/Linux

`npm run dist:win` cross-builds an x64 NSIS installer (`release/PPK Image Tool-<ver>-x64.exe`) and a portable exe (`...-portable.exe`). The prebuilt Windows `rnx2rtkp.exe`/`convbin.exe` (RTKLIB demo5 v2.5.1 release, https://github.com/rtklibexplorer/RTKLIB/releases) must be in `resources/bin/win-x64/`; Hatanaka decompression is built in, so no CRX2RNX is needed. Builds are unsigned (Windows SmartScreen will warn). The Windows CI job builds from source instead.

## RTKLIB version

Bundled `rnx2rtkp` and `convbin` are **RTKLIB demo5 "EX" 2.5.1** (rtklibexplorer fork, git `3887538` for the macOS arm64 build compiled from source; the official v2.5.1 prebuilt release for Windows x64). The demo5 fork is derived from upstream RTKLIB **2.4.3 b34** (source header: "rtklib ver.2.4.3 b34"), so it is newer than 2.4.2. Verified from the binaries' version strings and the `.pos` header (`% program : RTKLIB ver.EX 2.5.1`); the app logs this at each run. The Windows binaries were checked by version string only (not executed here).

## Releasing

Releases are built and published by GitHub Actions (`.github/workflows/build.yml`).

1. Bump `version` in `package.json` (e.g. `npm version 0.2.0 --no-git-tag-version`), commit and push to `main`.
2. Tag and push: `git tag v0.2.0 && git push origin v0.2.0`.
3. The workflow builds the Windows NSIS + portable exe and the macOS arm64 dmg, checks the tag matches `package.json`, and creates the GitHub Release (tags containing `-`, e.g. `v0.2.0-rc1`, become prereleases) with generated notes and the installers attached (`PPK-Image-Tool-<version>-<arch>.<ext>`).

Pushes to `main` only upload build artifacts.

---

This repository contains code generated or assisted by GitHub CoPilot with auto LLM selected.
