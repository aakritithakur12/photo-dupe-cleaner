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
