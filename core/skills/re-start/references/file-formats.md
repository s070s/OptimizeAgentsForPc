# Data file formats: known and unknown

For any data file (save, asset, archive, document, network capture, firmware blob), whatever program owns it. Evidence labels and workspace: `SKILL.md`. Work on copies in `<temp>/re/<target>/`.

## Known or guessed format
1. Collect samples: several files of the same type, a small and a large one, and pairs that differ by one known change (one setting, one character, one level).
2. Read headers with a hex viewer (ImHex) and `triage.py`; write the layout as a table (offset, size, type, meaning, label, evidence) in `FINDINGS.md`.
3. Confirm each field by changing it in a copy and observing the effect, or by finding the code that reads it (`re-native`).
4. Write a small parser script in `<temp>` and check it round-trips every sample byte for byte before the layout becomes a requirement.

## Unknown format
Work in this order; stop when a step names the format.
1. Magic search: first and last bytes, then a signature search over the file (`wsl binwalk <file>`, or a short Python script that finds the magic bytes below; an ImHex pattern search is GUI only) (zlib `78 9c`/`78 da`, gzip, PNG, OGG, RIFF, SQLite). A hit at a non-zero offset means a container or wrapper header in front.
2. Entropy map: `triage.py` gives the whole-file value; a short script that prints the entropy of each 4 KB block (or `wsl binwalk -E`, or ImHex's entropy view) shows regions. About 8.0 is compressed or encrypted, about 4 to 6 is code or mixed data, low is tables or text, flat zero is padding. Try zlib, deflate, LZ4 and zstd on high-entropy regions before assuming encryption.
3. Strings and units: UTF-8 and UTF-16 strings, repeated small integers (counts, offsets, sizes), values equal to the file size or to other offsets (pointers), 4-byte or 16-byte alignment of fields.
4. Structure guessing with ImHex patterns: write a `.hexpat` pattern for the header, then for the record array (find the stride from the distance between repeated headers or equal-looking blocks); the pattern's parse errors point at the next wrong guess. Keep the pattern in `<temp>`, copy the settled layout into `FINDINGS.md`.
5. Compare variants: diff two files that differ by one known change (`cmp -l`, ImHex diff); the changed bytes name the field, a changed length field plus moved data names the framing. Change one byte in a copy, load it in the owning program, and record what changed (`observed`).
6. Find the reader: if the owning program is available, search its binary for the magic or a table of the strings found, and follow the references (`re-native`); the parse code beats guessing.
7. Three failed rounds with no new structure: write the dead ends in `STATE.md`, change the approach (another sample set, the reader code) or ask.

Never decrypt files you do not own, and never remove copy protection; an encrypted region of your own product is analysed through its code or its build settings.
