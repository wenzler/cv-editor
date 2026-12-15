# Security & privacy

CV Editor is a static, local-first browser app: there is no backend, account system, telemetry, or build step. Resume data stays in the browser's `localStorage` unless you explicitly export it.

## Hardening in place

- **All resume content is treated as untrusted text.** Values are HTML-escaped before rendering; imported Markdown/HTML is displayed literally and never evaluated. `meta` is never rendered as a CV body section.
- **No inline event handlers in rendered resume HTML.** Preview click-to-edit uses event delegation over `data-preview-section` attributes, so imported custom-section IDs cannot break out into JavaScript.
- **Link hygiene:** rendered links only use `http:`, `https:`, `mailto:` or `tel:` URLs (anything else is treated as a scheme-less `https://` URL). External links open with `rel="noopener noreferrer"`.
- **Image URL validation:** `<img src>` accepts only `http(s)://`, relative paths, or raster `data:image/(png|jpeg|gif|webp|avif);base64,...` URIs. Other schemes fall back to the theme's photo stand-in.
- **Referrer privacy:** the page uses `<meta name="referrer" content="no-referrer">` so external links/images do not receive the local URL as a referrer.
- **Import limits and error handling:** JSON/DB imports are capped at 10 MB; invalid JSON is rejected with a message. Prototype-polluting keys in imported objects are not merged into app prototypes.
- **Storage resilience:** `localStorage` quota/write failures are caught and surfaced in the save status instead of breaking the editor.
- **Headless renderer:** temporary HTML payloads escape `<`/line separators before embedding JSON in a script tag; generated `.cv-render-*` artifacts are git-ignored.
- **No remote scripts or webfonts:** all CSS/JS is local; font stacks degrade to system fonts.

## Operational notes / limitations

- This is a client-side app with no authentication or encryption. Anyone with access to the browser profile / `localStorage` can read saved CV data.
- Remote `basics.image` URLs are fetched by the browser when rendering the preview; use a local/data image if that is a privacy concern.
- HTML input is intentionally not supported inside resume fields. Use plain text/newlines; Markdown is not executed.
- The DOM test suite includes regression checks for XSS escaping, unsafe image schemes, delegated preview clicks and storage quota failures (`npm test`).
