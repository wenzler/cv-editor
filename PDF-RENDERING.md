# PDF rendering (headless / mass production)

This repo includes a small, dependency-free Node script that renders a PDF from a
`resume.json` input **using the same HTML/CSS/JS renderer as the editor**.

It does **not** duplicate the rendering logic:

1. `scripts/render-pdf.mjs` reads a resume JSON (or a CV Editor DB backup).
2. It writes a temporary `.cv-render-*.html` next to `index.html` that injects
   `window.__CV_RENDER__ = { ... }` before `app.js`.
3. `app.js` detects `__CV_RENDER__` (headless mode): it builds the in-memory
   variant, renders the preview only, skips `localStorage`, and marks the page
   ready with `data-cv-render-ready="1"`.
4. Headless Chrome/Chromium prints the page to PDF (`@page` sets the paper size;
   the configured print margin/lines are applied by the shared renderer as
   cloned internal page padding so spacing repeats on every printed page).

## Requirements

- Node.js 18+ (`node --version`)
- A local Chrome/Chromium executable  
  Auto-detected from Playwright cache, common binary names, or set
  `CHROME_BIN=/path/to/chrome`.

No npm packages are required.

## Quick start

```bash
# Single resume -> PDF (theme can be picked explicitly)
node scripts/render-pdf.mjs --input ./resume.json --output ./out/cv.pdf --theme sidebar --paper a4

# Same, but let the file name default to <input>-<theme>.pdf
node scripts/render-pdf.mjs -i ./resume.json -t executive-slate

# Use a CV Editor DB backup and pick a variant (1-based index, id, or target name)
node scripts/render-pdf.mjs -i ./cv-database.json --variant 2 -t kendall -o ./kendall.pdf

# Inspect machine-readable capabilities (themes/colors/papers/defaults)
node scripts/render-pdf.mjs --describe

# Validate/build render input without printing
node scripts/render-pdf.mjs -i ./resume.json -t art-school-modern --dry-run
```

## CLI options

| Option | Meaning | Default |
|---|---|---|
| `--input, -i <file>` | Resume JSON, CV Editor DB backup, or render-input JSON | required (or `--jobs`) |
| `--output, -o <file>` | Output PDF path | `<input>-<theme>.pdf` next to input |
| `--jobs, -j <file>` | Batch jobs manifest (see below) | — |
| `--variant <id\|name\|n>` | Select variant from a DB backup | active / first |
| `--theme, -t <id>` | Layout theme (`themes/<id>.css`) | `classic`, or variant/meta theme |
| `--color, -c <name>` | Color axis: `blue slate mono green burgundy` | `blue` |
| `--photo-shape <shape>` | `round` or `square` | `round` |
| `--paper, -p <size>` | `a4` or `letter` | `a4` |
| `--margin <mm>` | Print margin in mm (0–60), applied as internal page spacing on every page | `14` |
| `--lines <n>` | Page-break nudge, lines (-20..20). Positive = larger bottom spacing = earlier breaks | `0` |
| `--target <text>` | Label/role metadata (not printed) | from input |
| `--language <tag>` | BCP 47 language tag (carried, not printed) | from input |
| `--chrome <path>` | Chrome/Chromium binary | auto-detect / `CHROME_BIN` |
| `--timeout <ms>` | Virtual-time budget for load/fonts/images | `12000` |
| `--strict` | Treat format warnings as errors | off |
| `--dry-run` | Validate and resolve, do not print | off |
| `--keep-html` | Keep generated `.cv-render-*.html` for debugging | off |
| `--describe` | Print machine-readable capability JSON | — |

**Precedence (highest wins):** per-job value → `jobs.defaults` → CLI flag →
value from the input variant / `resume.meta.theme` → built-in default.

## Batch / mass production

Create a jobs manifest (paths are relative to the manifest file):

```json
{
  "defaults": {
    "paper": "a4",
    "margin": 14,
    "color": "blue",
    "photoShape": "round"
  },
  "jobs": [
    {
      "input": "resumes/alex.json",
      "output": "dist/alex-general.pdf",
      "theme": "sidebar",
      "target": "General"
    },
    {
      "input": "resumes/alex.json",
      "output": "dist/alex-design-lead.pdf",
      "theme": "executive-slate",
      "target": "Design Lead",
      "lines": 1
    },
    {
      "input": "cv-database.json",
      "variant": "Frontend CV",
      "output": "dist/frontend-kendall.pdf",
      "theme": "kendall",
      "paper": "letter"
    },
    {
      "resume": { "basics": { "name": "Inline Example", "label": "Engineer" }, "work": [] },
      "output": "dist/inline.pdf",
      "theme": "classic"
    }
  ]
}
```

Run:

```bash
node scripts/render-pdf.mjs --jobs jobs.json
```

For each job the script prints one JSON object to stdout:

```json
{"ok":true,"input":"resumes/alex.json","output":"/abs/dist/alex-general.pdf","theme":"sidebar","color":"blue","paper":"a4","photoShape":"round","margin":14,"lines":0,"pages":2,"bytes":103421,"warnings":[]}
```

A final summary line is printed, and the process exits with code `1` if any job
fails (useful for CI/automation).

## Resume JSON format / rules (machine-readable)

- `schema.json` — JSON Resume schema (draft-04) used as the canonical field reference.
- `scripts/resume-format.json` — **machine-readable CV Editor contract**: accepted
  input forms, field shape, `custom.cvEditor` extension, render options, enums,
  defaults, and the jobs manifest shape.
- `node scripts/render-pdf.mjs --describe` — live capability description
  (includes the actual theme ids discovered from `themes/`).

### Accepted inputs

| Input | How it's detected | Notes |
|---|---|---|
| JSON Resume object | normal resume object (`basics`, `work`, ...) | Portable; recommended for mass generation. |
| CV Editor DB backup | `format: "cv-editor-db"` + `variants[]` | Use `--variant` to pick one. |
| Render-input object | has a `resume` property | Lets you bundle resume + render options in one file. |

### Important rules

- `basics` is an object; `work/volunteer/education/awards/certificates/publications/skills/languages/interests/references/projects` are arrays.
- Dates are free-form strings in the UI; ISO-like `YYYY-MM-DD` / `YYYY-MM` / `YYYY` sorts/displays best.
- `meta` is **metadata only** (version/canonical/language/lastModified) and is never rendered as a CV body section. The editor also stores layout/theme metadata there: `meta.theme`, `meta.color`, `meta.photoShape`, `meta.sectionPlacements` (`section key -> main | sidebar`) and `meta.print` (`paper`, `marginMm`, `pageBreakLines`, `lineBreakMode`). These restore presentation when a single `resume.json` is imported.
- `custom.cvEditor` carries editor structure (custom sections, page breaks, `sectionOrder`, `visibleSections`). Unknown fields are preserved.
- Work entries accept `type` (displayed in parentheses after the position); education entries accept `summary` (plus courses); certificates accept `credentialId`, `expiryDate` and `summary` — these are in the bundled JSON Resume schema.
- Rail-theme placement (`main`/`sidebar`) is metadata via `meta.sectionPlacements`; section order is the single `sectionOrder` filtered by placement.
- Custom section `contentType` is one of: `text`, `timeEntries`, `skills`, `certificates`, `education`, `projects`, `languages`, `references`, `interests`, `awards`, `publications`, `volunteer`, `pageBreak`.
- A `pageBreak` custom section forces the following content onto a new printed page, regardless of how full the previous page is (implemented by applying `break-before: page` to the next content block).

### Render options (the template/paper selection surface)

```json
{
  "theme": "sidebar-photo-full",
  "color": "slate",
  "photoShape": "round",
  "paper": "a4",
  "margin": 14,
  "lines": 0
}
```

- **theme**: one of the layout ids from `themes/*.css` (see `--describe`).
- **color**: `blue | slate | mono | green | burgundy`.
- **photoShape**: `round | square` (some themes force square for the photo plate).
- **paper**: `a4 | letter` (sets the `@page` size).
- **margin**: print margin in mm, applied as internal page spacing repeated on every page.
- **lines**: page-break nudge in ~4.76mm "lines"; positive means earlier page breaks.

## How this stays in sync with the app

The renderer never reimplements layout. The themes are plain CSS files loaded by
`index.html`, and `app.js` is the single rendering engine. Adding/changing a
theme in `themes/` automatically makes it available to both the editor and the
headless renderer (the script discovers theme ids from `themes/`).
