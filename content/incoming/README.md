# Drop new maps here

Upload an equirectangular PNG, JPEG or WebP (2:1 such as 4096×2048 looks best; anything from 1:1 to 4:1 is accepted) into this folder.
The **Process maps** workflow converts it, removes it from here, and creates `content/maps/<name>.json`.
The file name becomes the map id: `Inara v2.png` → `inara-v2`.

## Re-uploading a map

Uploading a file whose name gives an **existing** map id replaces that map's image (the old textures are deleted). Pins, regions,
routes and the slots' camera positions are stored in the old image's own frame, so if the new image is a different size or shape
(for example the map widened from 1.73:1 to 2:1 with new land at the side) they have to move with it. When the map has any of them,
Process maps works out where the old image sits inside the new one, moves everything of that map in the same commit, and writes what
it did to `alignments` in `content/maps/<id>.json`: the placement, a match score, how many items moved, the items to check by hand
(`flagged`: drawn across the old ±180° edge, or the picture under them no longer matches) and a copy of the previous image
(`public/maps/<id>/<hash>-ref.webp`, kept until the next re-upload). The run's summary lists the same.

- **No sidecar:** Process maps finds the placement itself. It only goes ahead when it is **sure** (the old image matches the new
  one clearly, and clearly better than any other placement) or when nothing needs to move (the frame is unchanged). When it isn't
  sure it **rejects the upload**: the file is removed from here, the map, its textures and all content stay exactly as they were, and the
  run's summary says why. Then upload again through the admin page's map upload dialog (it shows the found placement and lets you
  confirm or nudge it), or add a sidecar.
- **`<image file name>.align.json`** next to the image (the admin page's upload dialog sends one; by hand it is
  e.g. `globe-map.png.align.json`, committed together with the image; for a split upload it is named after the joined file):
  `{"placement": {"u0": 0, "su": 0.866, "v0": 0, "sv": 1}}` applies exactly that placement
  (new u = u0 + su × old u, new v = v0 + sv × old v, all 0..1 over the whole image; widening 1.732:1 to 2:1 at the east edge is
  `su` 0.866), or `{"keep": true}` leaves everything where it is (a redrawn map, or items you have already moved). The sidecar is
  removed together with its image, whatever happens to the upload; one with no image next to it is removed too.
- Maps without any regions, pins, routes or slots are simply replaced.

To look at a match before uploading, or to fix or undo a placement later, use `npm run align -- --help`
(`detect <old> <new> --preview out.png`, `check <map-id>`, `apply`, `undo`).
