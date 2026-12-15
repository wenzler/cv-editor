# CV Editor (JSON Resume)

A local-first, browser-based CV editor built around the [JSON Resume](https://jsonresume.org/schema) schema.

**Live demo:** [https://wenzler.github.io/cv-editor/](https://wenzler.github.io/cv-editor/)  
**Release:** 0.1

It is a WYSIWYG-ish CV editor that keeps structured data as the source of truth.

## Features

- **Plain JavaScript/HTML/CSS** — no backend, no build step required.
- **Local-first** — all edits autosave to `localStorage` in your browser.
- **Multiple variants** — keep separate CV versions for different roles and languages (e.g. "Backend Engineer — EN", "Backend Engineer — DE").
- **Full JSON Resume sections** — Basics, Work, Volunteer, Education, Awards, Certificates, Publications, Skills, Languages, Interests, References, Projects, and Meta.
- **Add/remove/reorder** — add entries to any list section, duplicate/remove entries, and reorder sections by dragging the section header (or use ↑/↓ buttons); entries use ↑/↓ buttons. While dragging sections, bodies collapse and the editor auto-scrolls near the edges; moving a section or entry keeps the moved item and the preview in view.
- **Add section modal** — the fixed bottom-right `+` button opens a dialog to add built-in sections, custom sections or page breaks. The new section is inserted right after the section currently in view and scrolled into view.
- **Theme/layout support** — Classic, Modern, Compact, Consultant, Harvard, Kendall (right rail), Stockholm (wide experience column + quiet right rail), Sidebar (left rail), Sidebar Photo Strip, Sidebar Photo Full (no rail background, full-width portrait), Executive Slate (dark rail), Art School Modern (cream paper, display type, numbered sections), and Swiss Grid (grey rail, section rules, two-column timeline entries), plus colour schemes (blue, slate, mono, green, burgundy) and round/square photo shapes. Layout themes move content (e.g. left/right rail with portrait), not just colours.
  - Each theme is defined in its own file under `themes/` (`sidebar.css`, `art-school-modern.css`, …). Colour and photo-shape choices are separate axes loaded last, so they win over a layout theme.
  - Photo-capable themes (Swiss Grid, Art School Modern, all Sidebar variants) reserve the same photo slot with a neutral stand-in block when `basics.image` is empty, so the layout never collapses or shifts.
- **Custom sections & page breaks** — add a section with your own name and content type (freetext, time entries, education, projects, skills, certificates, languages, references, awards, publications, interests, volunteer), or insert a manual page break. A manual page break always starts the following content on a new printed page, even if the previous page is only partly full.
- **Extended entries** — Work entries support the standard `type` field (e.g. full-time, contract, freelance, internship), shown in parentheses after the job title. Education entries support `summary` comments in addition to courses; Certificates support standard `credentialId`, `expiryDate` and `summary` fields (shown in the preview).
- **Paper size & page-break guides** — A4 / US Letter, adjustable print margin applied as internal page spacing on every printed page (cloned padding via `box-decoration-break`, so the top/bottom spacing repeats after page breaks and works even when the browser print dialog sets margins to zero), and a line-based nudge that shifts the print bottom spacing (and the on-screen guides) so breaks line up with your printer/PDF. Section titles repeat across automatic page breaks when printing (implemented with repeatable table headers).
- **Configurable line breaks** — Appearance → Line breaks switches between allowing mid-word cuts/hyphenation (`cut`, current behaviour) and wrapping at whole-word boundaries only (`word`); the choice is saved in `resume.meta.print.lineBreakMode`.
- **Layout metadata in resume JSON** — rail themes (Swiss Grid, Sidebar variants, Kendall) treat sidebar placement as a tag in `resume.meta.sectionPlacements` (section key -> `main` | `sidebar`), while order comes from the single `sectionOrder`. No separate variant-only layout state is required.
- **Sticky app shell** — the header (with Print/Save) stays fixed; only the editor/preview content scrolls.
- **Import / export**
  - **Export this resume JSON**: downloads a `resume.json` named with name + target role + language + version. Layout/theme choices are carried in `resume.meta` (`theme`, `color`, `photoShape`, `sectionPlacements`, `print`) and editor structure in `resume.custom.cvEditor` (custom sections, page breaks, section order, visibility), so a single resume JSON restores its theme/layout too.
  - **Export all variants (DB)**: downloads a full backup containing every variant and app settings.
  - **Import JSON / DB**: imports either a full DB backup or a single `resume.json` (added as a new variant, restoring its theme/layout metadata when present).
- **Print / Save PDF** — uses the browser print dialog with print-specific CSS (`@page` sets paper size; the print margin is applied as cloned internal page padding on every page so it also works when browser print margins are zero). Printed output tightens typography with widow/orphan control and hyphenation, and repeats section headings across page breaks.

## Run

Open `index.html` in a browser.

For best results (and to avoid any local-file restrictions), serve the folder with a tiny static server:

```sh
python3 -m http.server 8000
# then open http://localhost:8000
```

## Data model

- The working copy lives in browser `localStorage` (`cv-editor-db-v2`, with a read fallback to `cv-editor-db-v1`).
- Each variant stores `target`/`language` labels, the `resume` JSON Resume document, and editor layout state. Layout/theme parameters are synced into `resume.meta`:
  - `meta.theme`, `meta.color`, `meta.photoShape`
  - `meta.sectionPlacements` (`sectionKey -> "main" | "sidebar"`)
  - `meta.print` (`paper`, `marginMm`, `pageBreakLines`, `lineBreakMode`)
  - `resume.custom.cvEditor` (`customSections`, page breaks, `sectionOrder`, `visibleSections`)
- `meta.canonical`, `meta.version`, `meta.lastModified`, `meta.language` remain standard metadata. `meta` is editor/export metadata only and is never rendered as a CV body section.
- Exported `resume.json` contains the resume plus the metadata above, so a single resume file restores the data and its theme/layout.
- Exported DB is a portable backup of all local variants and app settings.

## Security & privacy

The editor treats imported JSON as untrusted data, escapes all rendered resume content, validates link/image schemes, uses delegated preview clicks instead of inline handlers, caps imports at 10 MB, and handles storage quota failures gracefully. See [SECURITY.md](SECURITY.md) for the review summary and limitations.

## DOM tests

Run the zero-dependency browser DOM test suite (starts a local static server and drives headless Chromium):

```sh
node tests/run-dom-tests.mjs
```

See `tests/README.md` for details and how to add tests.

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
