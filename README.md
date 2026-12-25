<div align="center">

# 🖼️ fonter

**Photograph a typeface and find the closest open fonts — entirely in your browser.**

![JavaScript](https://img.shields.io/badge/JavaScript-F7DF1E?style=for-the-badge&logo=javascript&logoColor=black)
![Client-side](https://img.shields.io/badge/100%25%20client--side-2EA043?style=for-the-badge&logo=javascript&logoColor=white)
[![Live Demo](https://img.shields.io/badge/Live%20Demo-fonter--14lm.netlify.app-FF6B35?style=for-the-badge&logo=netlify&logoColor=white)](https://fonter-14lm.netlify.app/)
![No build step](https://img.shields.io/badge/No%20build%20step-4C566A?style=for-the-badge)

</div>

> **Limited functionality.** This is a shape-matching prototype, not a font
> database. It compares a curated library of 377 Google Fonts plus installed
> system fonts, works best on one clear line of Latin text, and reports relative
> similarity scores rather than a confirmed identification. Decorative faces,
> very small or blurry text, and non-Latin scripts often fail.

Photograph a typeface and fonter finds the closest open fonts. It is a static,
client-side web app: no build step, no account, and no server processing.

## How it works

1. Take a photo with the camera or choose one. Crop a line of type, or switch to
   perspective mode and drag the four corners onto the text block.
2. The app straightens small tilts automatically and rectifies a four-corner
   selection. Tesseract.js reads the line in the browser, trying the full crop,
   a centre crop, and a thresholded copy when the first pass is unsure.
3. The crop becomes three ink masks (global, local adaptive, and colour distance
   from the border). Each candidate face is scored on shape, detail, edges,
   rhythm, baseline, and proportion. A fast scan runs first, then a weight check,
   then a finer grid on the finalists.
4. The closest five faces are shown side by side, each set in its own typeface.
   Names can be copied; Google Fonts entries link to their specimen page.

The library covers 377 Google Fonts plus any matching system fonts installed on
the device.

## Privacy

Photos never leave the device. The app uses blob URLs and canvas, with no upload
endpoint. It fetches public assets: Google Fonts CSS and font files, Tesseract.js,
and the English OCR language data.

The recognized line is included in Google Fonts requests as the `text=` subset so
that only the needed glyphs are downloaded. That text is visible to Google; the
photo and any other part of the image are not. The app has no analytics or
tracking of its own.

## Run locally

```sh
python3 -m http.server 4173
```

Open <http://localhost:4173>. A static server is needed because the app uses ES
modules. For camera capture, use `localhost` or HTTPS; phones will not expose the
camera on a plain LAN address.

## Deploy

The repository root is the site. There is nothing to compile.

- **Netlify:** drag the folder into Netlify Drop, or run `netlify deploy --prod`.
  `netlify.toml` sets `publish = "."`.
- **Vercel:** run `vercel --prod`. Choose the "Other" preset, leave the build
  command empty, and set the output directory to `.`.
- Any static host works the same way.

## Files

| File | Purpose |
| --- | --- |
| `index.html` | All views, the landscape illustration, and copy |
| `styles.css` | Paper/ink visual system, responsive layout, crop and quad states |
| `app.js` | Flow, camera/file intake, crop and perspective, OCR, search, results |
| `matcher.js` | Masks, deskew, warp, font loading, ensemble scoring, `findMatches` |
| `fonts.js` | Google Fonts library and installed system font detection |
| `sample.jpg` | Demo photo used by "try a sample" |
| `netlify.toml` | Static publish setting and `references/` 404 |

## Limits

This is shape matching, not a font database lookup. Similarity percentages are
relative shape scores, not probabilities. Very decorative or heavily condensed
lettering can confuse OCR; type the letters manually in that case. Heavy blur,
very small text, and unusual scripts remain the hardest cases. The first search
downloads font subsets and can take several seconds on a cold connection.
