# Third-party notices (backend)

The web console's notices are in [web/THIRD_PARTY_NOTICES.md](web/THIRD_PARTY_NOTICES.md).

The Morning Report PDFs are rendered by these npm dependencies, installed by `npm run setup` (`npm ci`). Nothing else is downloaded, and no browser, LaTeX or Python is used.

| Package | Version | License | Used for |
| --- | --- | --- | --- |
| [PDFKit](https://github.com/foliojs/pdfkit) | 0.21.0 | MIT, © 2014 Devon Govett | PDF layout and writing |
| [Geist](https://github.com/vercel/geist-font) | 1.10.0 | SIL Open Font License 1.1, © 2023 Vercel, in collaboration with basement.studio | Typeface (Geist Sans and Geist Mono), subset-embedded in each PDF |

PDFKit's own dependencies (fontkit, linebreak, png-js, restructure, brotli, dfa, fflate, unicode-properties, unicode-trie, @noble/ciphers, @noble/hashes) are MIT-licensed.

The Geist fonts are used unmodified from the npm package. The OFL permits embedding them in documents; the full license is in `node_modules/geist/LICENSE.txt` after installation.
