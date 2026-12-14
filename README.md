# CV Editor (JSON Resume)

A local-first, browser-based CV editor built around the [JSON Resume](https://jsonresume.org/schema) schema.

**Live demo:** [https://wenzler.github.io/cv-editor/](https://wenzler.github.io/cv-editor/)

It is a WYSIWYG-ish CV editor that keeps structured data as the source of truth.

## Features

- **Plain JavaScript/HTML/CSS** — no backend, no build step required.
- **Local-first** — all edits autosave to `localStorage` in your browser.
- **Multiple variants** — keep separate CV versions for different roles and languages (e.g. "Backend Engineer — EN", "Backend Engineer — DE").
- **Full JSON Resume sections** — Basics, Work, Volunteer, Education, Awards, Certificates, Publications, Skills, Languages, Interests, References, Projects, and Meta.
- **Add/remove/reorder** — add entries to any list section, duplicate/remove entries, and drag-and-drop to reorder sections and entries (with up/down buttons too).
- **Theme/layout support** — Classic, Modern, Compact, Consultant, Harvard, Kendall (right rail), Sidebar (left rail), Sidebar Photo Strip, Sidebar Photo Full (no rail background, full-width portrait), Executive Slate (dark rail), Art School Modern (cream paper, display type, numbered sections), and Swiss Grid (grey rail, section rules, two-column timeline entries), plus colour schemes (blue, slate, mono, green, burgundy) and round/square photo shapes. Layout themes move content (e.g. left/right rail with portrait), not just colours.
  - Each theme is defined in its own file under `themes/` (`sidebar.css`, `art-school-modern.css`, …). Colour and photo-shape choices are separate axes loaded last, so they win over a layout theme.
- **Custom sections & page breaks** — add a section with your own name and content type (freetext, time entries, education, projects, skills, certificates, languages, references, awards, publications, interests, volunteer), or insert a manual page break.
- **Paper size & page-break guides** — A4 / US Letter, adjustable print margin (real `@page`), and a line-based nudge that shifts the real print bottom margin (and the on-screen guides) so breaks line up with your printer/PDF. Section titles repeat across automatic page breaks when printing (implemented with repeatable table headers).
- **Sticky app shell** — the header (with Print/Save) stays fixed; only the editor/preview content scrolls.
- **Import / export**
  - **Export this resume JSON**: downloads a standard `resume.json` named with name + target role + language + version.
  - **Export all variants (DB)**: downloads a full backup containing every variant, language/role label, theme, section order, and visibility.
  - **Import JSON / DB**: imports either a full DB backup or a standard `resume.json` (added as a new variant).
- **Print / Save PDF** — uses the browser print dialog with print-specific CSS (`@page` size/margins are set from the Appearance controls). Printed output tightens typography with widow/orphan control and hyphenation, and repeats section headings across page breaks.

## Run

Open `index.html` in a browser.

For best results (and to avoid any local-file restrictions), serve the folder with a tiny static server:

```sh
python3 -m http.server 8000
# then open http://localhost:8000
```

## Data model

- The working copy lives in browser `localStorage` (`cv-editor-db-v2`, with a read fallback to `cv-editor-db-v1`).
- Each variant stores:
  - `target` (role/offer label, editor-only)
  - `language` (editor convenience; also synced to `resume.meta.language`)
  - `theme` (preview/print only)
  - `sectionOrder` / `visibleSections` (editor layout)
  - `resume` (the JSON Resume document)
- Exported `resume.json` is the standard resume object for the active variant.
- Exported DB is a portable backup of all local variants.

## Headless / batch PDF rendering

For automation (including AI agents), `scripts/render-pdf.mjs` renders PDFs from
`resume.json` files **without duplicating the rendering code** — it injects a
render-only payload into a temporary copy of `index.html` and prints with
headless Chrome using the real editor CSS/JS.

```sh
node scripts/render-pdf.mjs --input ./resume.json --output ./cv.pdf --theme sidebar
node scripts/render-pdf.mjs --jobs ./jobs.json
node scripts/render-pdf.mjs --describe
```

See [PDF-RENDERING.md](PDF-RENDERING.md) for the full script/CLI/jobs contract,
`scripts/resume-format.json` for the machine-readable format/rules, and
`schema.json` for the JSON Resume field schema.

## Notes

- The editor renders the standard JSON Resume sections and common fields, and preserves unknown fields found in imported JSON when possible.
- In-app PDF export is handled by the browser print dialog ("Save as PDF"); for unattended/batch output use the headless renderer above.
