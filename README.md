# Photo Dupe Cleaner

Windows desktop app for finding **exact** and **visually similar** photos - even when filenames differ - then reviewing them by confidence and deleting safely to the Recycle Bin.

Inspired by the image mode workflow in Duplicate Cleaner Pro: perceptual matching, rotation/flip tolerance, selection assistants, side-by-side compare, and fingerprint caching for faster re-scans.

## Features

- Exact duplicates via SHA-256
- Visually similar images via perceptual hash (dHash)
- Optional rotated / flipped matching
- Same resolution / same aspect ratio filters
- Groups sorted by confidence
- Selection assistants (keep highest res, largest, newest, oldest, shortest path)
- Thumbnail compare view with metadata
- Deletes go to the Windows Recycle Bin
- Fingerprint cache for unchanged files on re-scan
- **Search** photos by what's in them ("apples", "flowers", "a red car") and copy the matches into a new folder. Runs on-device with CLIP. The first search in a folder fingerprints each photo once, so later searches are instant. Originals are never moved.
- **People**: finds faces and groups each person together (on-device, face-api). Name people, merge duplicates, take out wrong matches, and copy or move someone's photos from any time range ("last 3 months", between two dates, a year).

## Updates

Start the app with **Start Photo Dupe Cleaner.bat**. It checks GitHub for a newer version on launch, downloads it in the background and shows **Update ready · Restart**. Click it and the app restarts with the update. The repo must be public for this to work. Bump `build` in `version.json` with every change pushed to `main`.

## Run (dev)

```bash
npm install
npm run dev
```

## Build installer

```bash
npm run dist
```

Installer output lands in `release/`.

## Tips

- Start with **Similarity 90-95%**. Lower it only if you need looser matches.
- Turn on **Same resolution** if similar-mode false positives appear.
- Use **Keep highest resolution** before bulk-deleting.
- Always review high-similarity (not 100%) groups before deleting.
