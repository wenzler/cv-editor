# Themes

Each layout theme is a standalone CSS file scoped to
`.resume-preview.theme-<name>`. They are linked from `index.html` after
`styles.css`:

```
styles.css                  base preview/sidebar scaffold + print rules
themes/<theme>.css          one layout theme per file
themes/colors.css           colour axis, loaded after layouts
themes/photo-shapes.css     round/square photo axis, loaded last
```

## Adding a theme

1. Create `themes/my-theme.css` with a block like:

   ```css
   .resume-preview.theme-my-theme {
     --accent: #1f4b6e;
     --heading-font: "Trebuchet MS", Arial, sans-serif;
     --body-font: "Segoe UI", Arial, sans-serif;
   }
   ```

2. For a sidebar layout, set `--sidebar-bg`, `--sidebar-edge`,
   `--sidebar-rule`, `--sidebar-text`, `--sidebar-heading`, `--sidebar-muted`,
   `--sidebar-title` and `--sidebar-link`. The shared `.pv-sidebar-layout`
   scaffold and the print rail gradient read these variables. Accent-sensitive
   variables should be derived from `--accent` / `--accent-soft` (using
   `var(...)` or `color-mix(...)`) so the colour-scheme axis applies to every
   theme.

3. Add `<link rel="stylesheet" href="./themes/my-theme.css">` in `index.html`
   before `themes/colors.css`.

4. Add the id to `THEME_IDS` in `app.js` and an `<option>` in the
   `#variantTheme` select. Layouts with a different DOM structure (for example
   `swiss-grid.css`) also add a short branch in `buildPreviewHtml()`.

Sidebar membership is metadata-driven: rail themes render sections tagged
`sidebar` in `resume.meta.sectionPlacements` (falling back to per-theme
defaults in `defaultSectionPlacement()`), in the order given by the single
`sectionOrder`.

Photo-capable themes should reserve the photo slot with a placeholder block
when `basics.image` is empty so layouts don't collapse.

Keep print behaviour in mind: section titles are `<thead>` elements that
repeat on page breaks, sidebar/right-rail layouts become tables when printing,
and the rail background is painted by a gradient using `--sidebar-bg` /
`--sidebar-edge`. Print spacing is applied as cloned internal padding by
`app.js`; avoid adding theme-level `@page` margins that would duplicate it.
