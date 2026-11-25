# Request template and download recipes

## Batch request (one message, wait for "yes")

| # | File / pack | Source URL (download from here) | License + where stated (date checked) | Approx size | Use / replaces |
|---|---|---|---|---|---|
| 1 | Universal Base Characters [Standard].zip | https://quaternius.itch.io/universal-base-characters | CC0: pack page + itch page (2026-10-07) | 122 MB | player/NPC bodies |

Footer: "Staging folder `<path outside repo>`, no account, no executables run. Login-gated items are listed separately for you to download."

## Login-gated link list (the user downloads)

| # | Page | License on page (quoted) | Replaces | Duration / size | Format |
|---|---|---|---|---|---|

Plus `OWNER_DOWNLOADS.md` in the staging folder: what is still missing, file naming (keep the source id prefix, e.g. Freesound `144444__author__name.wav`, so files join back to the list), and where to save them.

## Recipes (all proven 2026-10-07 unless marked)

**Direct files** (OpenGameArt `opengameart.org/sites/default/files/<name>`, Kenney `kenney.nl/media/pages/assets/<slug>/<hash>/<file>.zip`):
`for u in <urls>; do curl -sSLf -O "$u" && echo "ok $u" || echo "FAIL $u"; done; ls -la`

**itch.io "name your own price" / free packs** (no account). Scripted keys from `/download_url` are rejected (`invalid key`); do it inside the in-app browser session:
1. navigate `https://<user>.itch.io/<game>/purchase`; click "No thanks, just take me to the downloads";
2. on the `/download/<key>` page run in the page:
   `fetch(location.pathname.replace(/\/download\/.*/, '') + '/file/' + uploadId + '?source=game_download&after_download_lightbox=1&as_props=1', {method:'POST', headers:{'X-Requested-With':'XMLHttpRequest','Content-Type':'application/x-www-form-urlencoded'}, body:'csrf_token=' + encodeURIComponent(document.querySelector('meta[name=csrf_token]').content)}).then(r => r.json())` (upload ids are on the download buttons' `data-upload_id`);
3. the JSON holds a signed URL valid ~60 s: `curl -g -sSLf -o "<file>" "<url>"` immediately (`-g` because the URL contains brackets).

**Public Google Drive folders** (no API key, no account):
- list: `curl -sSL "https://drive.google.com/embeddedfolderview?id=<FOLDER_ID>"`, parse `flip-entry` entries (id + title; a link containing `/drive/folders/<id>` is a subfolder: recurse). `scripts/gdrive_tree.py <FOLDER_ID>` prints `path<TAB>file_id` lines.
- filter to the formats you need (e.g. FBX/glTF, not Blend/OBJ duplicates), then per file:
  `curl -sSLf --create-dirs -o "$path" "https://drive.usercontent.google.com/download?id=$id&export=download&confirm=t"`
- verify: `rg -uu -il "<html" <dir>` must print nothing (an HTML file = quota or virus-scan interstitial). Long runs (>10 min): run in the background with a results file.

**Freesound** (originals need login): the user signs in themselves in the in-app browser. Per sound: open the page, check the license in-page (`/Creative Commons 0/.test(document.body.innerText)`), click "Download sound", wait ~6 s between clicks (human pace, avoids bot flags); the browser shows a native Save dialog that **the user** confirms. Partially saved files can appear as `<guid>.tmp` in Downloads: wait until the size is stable, then rename by the page id. Move files from Downloads into the staging folder. Prefer this over asking the user to fetch 24 files by hand.

**Quaternius**: pages use itch or Drive buttons (only the free tier); **Mixamo**: Adobe login, user-only: give the exact list (character, animation names, FBX Binary, 30 fps, In Place, with/without skin).

**Browser pane hidden**: every browser tool times out ("pane is currently hidden"). Check with `tabs_context` right before a browser step and ask the user to show the pane.

## Tooling checks before downloading

Importable formats (Godot: WAV/OGG/MP3 yes, FLAC/AIFF no; web: WOFF2 for fonts, AVIF/WebP for photos); converters present? (ffmpeg, 7-Zip). Never install tools or run downloaded executables without the user.
