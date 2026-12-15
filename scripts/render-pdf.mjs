#!/usr/bin/env node
/**
 * Headless PDF renderer for the CV Editor.
 *
 * It does NOT re-implement the resume renderer: it copies the real index.html,
 * injects a `window.__CV_RENDER__` payload before app.js, and lets headless
 * Chrome print the exact preview HTML/CSS used by the app.
 *
 * Zero npm dependencies. Requires Node 18+ and a local Chrome/Chromium.
 *
 *   node scripts/render-pdf.mjs --input resume.json --output cv.pdf --theme sidebar
 *   node scripts/render-pdf.mjs --jobs jobs.json
 *   node scripts/render-pdf.mjs --describe
 *
 * See PDF-RENDERING.md and scripts/resume-format.json for the full contract.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(SCRIPT_DIR, '..');
const THEMES_DIR = path.join(ROOT, 'themes');
const THEME_AXIS_FILES = new Set(['colors', 'photo-shapes']);

const COLOR_VALUES = ['blue', 'slate', 'mono', 'green', 'burgundy'];
const PAPER_VALUES = ['a4', 'letter'];
const PHOTO_SHAPE_VALUES = ['round', 'square'];
const ARRAY_SECTIONS = ['work', 'volunteer', 'education', 'awards', 'certificates', 'publications', 'skills', 'languages', 'interests', 'references', 'projects'];
const OBJECT_SECTIONS = ['basics', 'meta'];
const CUSTOM_CONTENT_TYPES = ['text', 'timeEntries', 'skills', 'certificates', 'education', 'projects', 'languages', 'references', 'interests', 'awards', 'publications', 'volunteer', 'pageBreak'];
const DEFAULT_MARGIN_MM = 14;
const DEFAULT_TIMEOUT_MS = 12000;

function listThemes() {
  return fs.readdirSync(THEMES_DIR)
    .filter((file) => file.endsWith('.css'))
    .map((file) => file.slice(0, -4))
    .filter((id) => !THEME_AXIS_FILES.has(id))
    .sort();
}

function isObj(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function readJsonFile(file) {
  let raw;
  try {
    raw = fs.readFileSync(file, 'utf8');
  } catch (error) {
    throw new Error(`Cannot read ${file}: ${error.message}`);
  }
  try {
    return JSON.parse(raw);
  } catch (error) {
    throw new Error(`Invalid JSON in ${file}: ${error.message}`);
  }
}

function parseArgs(argv) {
  const out = { _: [] };
  const short = { i: 'input', o: 'output', j: 'jobs', t: 'theme', c: 'color', p: 'paper' };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (!arg.startsWith('-')) {
      out._.push(arg);
      continue;
    }
    if (arg === '--help' || arg === '-h') { out.help = true; continue; }
    if (arg === '--describe') { out.describe = true; continue; }
    let key;
    let value;
    if (arg.startsWith('--')) {
      const eq = arg.indexOf('=');
      if (eq !== -1) {
        key = arg.slice(2, eq);
        value = arg.slice(eq + 1);
      } else {
        key = arg.slice(2);
      }
    } else {
      key = short[arg.slice(1)] || arg.slice(1);
    }
    const camel = key.replace(/-([a-z])/g, (_, c) => c.toUpperCase());
    if (value === undefined) {
      const next = argv[i + 1];
      if (next !== undefined && (!next.startsWith('-') || /^-?\d/.test(next))) {
        value = next;
        i++;
      } else {
        value = true;
      }
    }
    out[camel] = value;
  }
  return out;
}

function toNumber(value, name) {
  if (value === undefined || value === null || value === '') return undefined;
  const number = Number(value);
  if (!Number.isFinite(number)) throw new Error(`--${name} must be a number (got ${JSON.stringify(value)})`);
  return number;
}

function validateOptions(raw, themes) {
  const options = {};
  const assign = (key, value) => {
    if (value !== undefined && value !== null && value !== '') options[key] = value;
  };

  assign('theme', raw.theme);
  assign('color', raw.color);
  assign('paper', raw.paper || raw.paperSize);
  assign('photoShape', raw.photoShape || raw.photo_shape);
  assign('margin', raw.margin !== undefined ? toNumber(raw.margin, 'margin') : (raw.printMarginMm !== undefined ? toNumber(raw.printMarginMm, 'margin') : undefined));
  assign('lines', raw.lines !== undefined ? toNumber(raw.lines, 'lines') : (raw.pageBreakLines !== undefined ? toNumber(raw.pageBreakLines, 'lines') : undefined));
  assign('target', raw.target);
  assign('language', raw.language);

  if (options.theme !== undefined && !themes.includes(options.theme)) {
    throw new Error(`Unknown theme ${JSON.stringify(options.theme)}. Available: ${themes.join(', ')}`);
  }
  if (options.color !== undefined && !COLOR_VALUES.includes(options.color)) {
    throw new Error(`Unknown color ${JSON.stringify(options.color)}. Available: ${COLOR_VALUES.join(', ')}`);
  }
  if (options.paper !== undefined && !PAPER_VALUES.includes(options.paper)) {
    throw new Error(`Unknown paper ${JSON.stringify(options.paper)}. Available: ${PAPER_VALUES.join(', ')}`);
  }
  if (options.photoShape !== undefined && !PHOTO_SHAPE_VALUES.includes(options.photoShape)) {
    throw new Error(`Unknown photo shape ${JSON.stringify(options.photoShape)}. Available: ${PHOTO_SHAPE_VALUES.join(', ')}`);
  }
  if (options.margin !== undefined && (options.margin < 0 || options.margin > 60)) {
    throw new Error('--margin must be between 0 and 60 mm');
  }
  if (options.lines !== undefined && (options.lines < -20 || options.lines > 20)) {
    throw new Error('--lines must be between -20 and 20');
  }
  return options;
}

function validateResumeShape(resume, strict) {
  const errors = [];
  const warnings = [];
  const addError = (message) => errors.push(message);
  const addWarning = (message) => (strict ? errors : warnings).push(message);

  if (!isObj(resume)) {
    addError('resume must be a JSON object');
    return { errors, warnings };
  }

  if (resume.basics !== undefined && !isObj(resume.basics)) addError('basics must be an object');
  if (isObj(resume.basics)) {
    if (resume.basics.profiles !== undefined && !Array.isArray(resume.basics.profiles)) addError('basics.profiles must be an array');
    if (resume.basics.location !== undefined && !isObj(resume.basics.location)) addError('basics.location must be an object');
    if (!String(resume.basics.name || '').trim()) addWarning('basics.name is empty; the preview will show "Your Name"');
  } else {
    addWarning('basics is missing; the preview will use placeholder contact data');
  }

  for (const key of ARRAY_SECTIONS) {
    if (resume[key] !== undefined && !Array.isArray(resume[key])) addError(`${key} must be an array`);
  }
  for (const key of OBJECT_SECTIONS) {
    if (resume[key] !== undefined && !isObj(resume[key])) addError(`${key} must be an object`);
  }

  const custom = resume.custom?.cvEditor;
  if (custom !== undefined && !isObj(custom)) addError('custom.cvEditor must be an object');
  if (isObj(custom)) {
    if (custom.customSections !== undefined && !Array.isArray(custom.customSections)) {
      addError('custom.cvEditor.customSections must be an array');
    } else if (Array.isArray(custom.customSections)) {
      custom.customSections.forEach((section, index) => {
        if (!isObj(section)) {
          addError(`custom.cvEditor.customSections[${index}] must be an object`);
          return;
        }
        if (!String(section.name || '').trim()) addWarning(`custom.cvEditor.customSections[${index}].name is empty`);
        if (!CUSTOM_CONTENT_TYPES.includes(section.contentType)) {
          addError(`custom.cvEditor.customSections[${index}].contentType must be one of: ${CUSTOM_CONTENT_TYPES.join(', ')}`);
        }
      });
    }
    if (custom.sectionOrder !== undefined && !Array.isArray(custom.sectionOrder)) addError('custom.cvEditor.sectionOrder must be an array');
    if (custom.visibleSections !== undefined && !isObj(custom.visibleSections)) addError('custom.cvEditor.visibleSections must be an object');
  }

  if (resume.meta !== undefined && isObj(resume.meta) && resume.meta.theme) {
    warnings.push(`resume.meta.theme is ${JSON.stringify(resume.meta.theme)}; pass --theme to override it`);
  }

  return { errors, warnings };
}

function metaTheme(resume) {
  const value = resume?.meta?.theme;
  if (typeof value !== 'string') return undefined;
  return value.replace(/^jsonresume-theme-/, '');
}

function pickVariant(db, selector) {
  if (!Array.isArray(db.variants) || db.variants.length === 0) throw new Error('DB backup contains no variants');
  if (selector === undefined || selector === null || selector === '') {
    return db.variants.find((variant) => variant.id === db.activeId) || db.variants[0];
  }
  const text = String(selector);
  if (/^\d+$/.test(text)) {
    const index = Number(text) - 1;
    if (index < 0 || index >= db.variants.length) throw new Error(`--variant ${text} is out of range (1-${db.variants.length})`);
    return db.variants[index];
  }
  return db.variants.find((variant) => variant.id === text)
    || db.variants.find((variant) => variant.target === text)
    || (() => { throw new Error(`No variant matches ${JSON.stringify(selector)}`); })();
}

function sourceFromParsed(parsed, selector) {
  if (isObj(parsed) && parsed.format === 'cv-editor-db' && Array.isArray(parsed.variants)) {
    const variant = pickVariant(parsed, selector);
    return {
      kind: 'variant',
      resume: variant.resume,
      theme: variant.theme,
      color: variant.color,
      photoShape: variant.photoShape,
      sectionOrder: variant.sectionOrder,
      visibleSections: variant.visibleSections,
      customSections: variant.customSections,
      target: variant.target,
      language: variant.language
    };
  }
  if (isObj(parsed) && isObj(parsed.resume)) {
    // A render-input-shaped file: { resume, theme, color, paper, ... }
    return {
      kind: 'render-input',
      resume: parsed.resume,
      theme: parsed.theme,
      color: parsed.color,
      photoShape: parsed.photoShape,
      sectionOrder: parsed.sectionOrder,
      visibleSections: parsed.visibleSections,
      customSections: parsed.customSections,
      target: parsed.target,
      language: parsed.language
    };
  }
  return { kind: 'resume', resume: parsed };
}

function slug(value) {
  return String(value || 'resume').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 60) || 'resume';
}

function defaultOutput(inputFile, theme, index) {
  if (inputFile) {
    const dir = path.dirname(inputFile);
    const base = path.basename(inputFile, path.extname(inputFile));
    return path.join(dir, `${base}-${slug(theme)}.pdf`);
  }
  return path.resolve(process.cwd(), `resume-${slug(theme)}-${index + 1}.pdf`);
}

function makeJob(raw, baseDir, defaults, index, themes, strict) {
  if (!isObj(raw)) throw new Error(`Job ${index + 1} must be an object`);

  const options = { ...defaults, ...validateOptions(raw, themes) };
  let source;
  let inputFile = null;

  if (raw.resume !== undefined) {
    if (!isObj(raw.resume)) throw new Error(`Job ${index + 1}: "resume" must be an object`);
    source = { resume: raw.resume };
  } else {
    if (typeof raw.input !== 'string' || !raw.input.trim()) {
      throw new Error(`Job ${index + 1}: provide "input" (a resume.json / DB path) or an inline "resume" object`);
    }
    inputFile = path.resolve(baseDir, raw.input);
    source = sourceFromParsed(readJsonFile(inputFile), raw.variant);
  }

  if (!isObj(source.resume)) throw new Error(`Job ${index + 1}: resume data must be a JSON object`);

  const validation = validateResumeShape(source.resume, strict);

  const theme = options.theme || source.theme || metaTheme(source.resume) || 'classic';
  if (!themes.includes(theme)) {
    throw new Error(`Job ${index + 1}: theme ${JSON.stringify(theme)} has no themes/${theme}.css. Available: ${themes.join(', ')}`);
  }
  const meta = isObj(source.resume.meta) ? source.resume.meta : {};
  const metaPrint = isObj(meta.print) ? meta.print : {};
  const color = options.color || source.color || meta.color || 'blue';
  const photoShape = options.photoShape || source.photoShape || meta.photoShape || 'round';
  if (!COLOR_VALUES.includes(color)) throw new Error(`Job ${index + 1}: unknown color ${JSON.stringify(color)}`);
  if (!PHOTO_SHAPE_VALUES.includes(photoShape)) throw new Error(`Job ${index + 1}: unknown photo shape ${JSON.stringify(photoShape)}`);

  const paper = options.paper || metaPrint.paper || 'a4';
  const metaMargin = Number(metaPrint.marginMm);
  const metaLines = Number(metaPrint.pageBreakLines);
  const margin = options.margin !== undefined ? options.margin
    : (Number.isFinite(metaMargin) ? Math.max(0, Math.min(60, metaMargin)) : DEFAULT_MARGIN_MM);
  const lines = options.lines !== undefined ? options.lines
    : (Number.isFinite(metaLines) ? Math.max(-20, Math.min(20, metaLines)) : 0);
  if (!PAPER_VALUES.includes(paper)) throw new Error(`Job ${index + 1}: unknown paper ${JSON.stringify(paper)}`);

  const output = raw.output
    ? path.resolve(baseDir, raw.output)
    : defaultOutput(inputFile, theme, index);

  const renderInput = {
    resume: source.resume,
    theme,
    color,
    photoShape,
    paperSize: paper,
    printMarginMm: margin,
    pageBreakLines: lines,
    target: options.target || source.target,
    language: options.language || source.language,
    sectionOrder: source.sectionOrder,
    visibleSections: source.visibleSections,
    customSections: source.customSections
  };
  // Drop undefined values so app.js fallbacks apply cleanly.
  for (const key of Object.keys(renderInput)) if (renderInput[key] === undefined) delete renderInput[key];

  return {
    index,
    inputFile,
    output,
    theme,
    color,
    paper,
    margin,
    lines,
    photoShape,
    renderInput,
    errors: validation.errors,
    warnings: validation.warnings
  };
}

function injectRenderInput(renderInput, id) {
  const indexPath = path.join(ROOT, 'index.html');
  const html = fs.readFileSync(indexPath, 'utf8');
  const marker = '<script src="./app.js"></script>';
  if (!html.includes(marker)) throw new Error(`Could not find ${marker} in index.html`);
  const payload = JSON.stringify(renderInput)
    .replace(/</g, '\\u003c')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029');
  const injected = `<script>window.__CV_RENDER__ = ${payload};</script>`;
  const tempFile = path.join(ROOT, `.cv-render-${id}.html`);
  fs.writeFileSync(tempFile, html.replace(marker, `  ${injected}\n  ${marker}`));
  return tempFile;
}

function cleanupStaleRenderFiles(maxAgeMs = 60 * 60 * 1000) {
  try {
    const now = Date.now();
    for (const file of fs.readdirSync(ROOT)) {
      if (!/^\.cv-render-.+\.html$/.test(file)) continue;
      const full = path.join(ROOT, file);
      try {
        if (now - fs.statSync(full).mtimeMs > maxAgeMs) fs.rmSync(full, { force: true });
      } catch { /* ignore */ }
    }
  } catch { /* ignore */ }
}

function findChrome(explicit) {
  const candidates = [];
  if (explicit) candidates.push(explicit);
  if (process.env.CHROME_BIN) candidates.push(process.env.CHROME_BIN);
  if (process.env.CHROME_PATH) candidates.push(process.env.CHROME_PATH);

  const pwRoot = path.join(os.homedir(), '.cache', 'ms-playwright');
  if (fs.existsSync(pwRoot)) {
    const dirs = fs.readdirSync(pwRoot).sort().reverse();
    for (const dir of dirs.filter((name) => name.startsWith('chromium_headless_shell-'))) {
      candidates.push(path.join(pwRoot, dir, 'chrome-headless-shell-linux64', 'chrome-headless-shell'));
      candidates.push(path.join(pwRoot, dir, 'chrome-headless-shell-mac-arm64', 'chrome-headless-shell'));
      candidates.push(path.join(pwRoot, dir, 'chrome-headless-shell-mac-x64', 'chrome-headless-shell'));
    }
    for (const dir of dirs.filter((name) => name.startsWith('chromium-'))) {
      candidates.push(path.join(pwRoot, dir, 'chrome-linux64', 'chrome'));
      candidates.push(path.join(pwRoot, dir, 'chrome-linux', 'chrome'));
      candidates.push(path.join(pwRoot, dir, 'chrome-mac', 'Chromium.app', 'Contents', 'MacOS', 'Chromium'));
    }
  }

  const which = (command) => {
    const result = spawnSync('which', [command], { encoding: 'utf8' });
    return result.status === 0 ? result.stdout.trim() : '';
  };
  for (const command of ['google-chrome', 'google-chrome-stable', 'chromium', 'chromium-browser', 'microsoft-edge', 'google-chrome-beta']) {
    const found = which(command);
    if (found) candidates.push(found);
  }

  candidates.push(
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/Applications/Chromium.app/Contents/MacOS/Chromium',
    '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe'
  );

  return candidates.find((candidate) => {
    try {
      return candidate && fs.existsSync(candidate) && fs.statSync(candidate).isFile();
    } catch {
      return false;
    }
  });
}

function printPdf(chrome, htmlFile, pdfFile, timeoutMs) {
  fs.mkdirSync(path.dirname(pdfFile), { recursive: true });
  const profileDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cv-render-profile-'));
  const isHeadlessShell = /headless[_-]?shell/i.test(path.basename(chrome));
  const args = [
    ...(isHeadlessShell ? [] : ['--headless=new']),
    '--no-sandbox',
    '--disable-gpu',
    '--disable-dev-shm-usage',
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-extensions',
    '--allow-file-access-from-files',
    '--no-pdf-header-footer',
    '--run-all-compositor-stages-before-draw',
    `--virtual-time-budget=${timeoutMs}`,
    `--user-data-dir=${profileDir}`,
    `--print-to-pdf=${path.resolve(pdfFile)}`,
    pathToFileURL(htmlFile).href
  ];

  return new Promise((resolve, reject) => {
    const child = spawn(chrome, args, { stdio: ['ignore', 'pipe', 'pipe'] });
    let stderr = '';
    child.stderr.on('data', (chunk) => { stderr += chunk.toString(); });
    const killTimer = setTimeout(() => {
      try { child.kill('SIGKILL'); } catch { /* ignore */ }
      reject(new Error(`Chrome did not finish within ${timeoutMs + 20000} ms`));
    }, timeoutMs + 20000);

    child.on('error', (error) => {
      clearTimeout(killTimer);
      reject(new Error(`Could not start Chrome (${chrome}): ${error.message}`));
    });
    child.on('close', (code) => {
      clearTimeout(killTimer);
      if (code !== 0) {
        reject(new Error(`Chrome exited with code ${code}${stderr ? `\n${stderr.slice(-3000)}` : ''}`));
        return;
      }
      try {
        const size = fs.statSync(pdfFile).size;
        if (!size) throw new Error('PDF is empty');
        resolve({ bytes: size });
      } catch (error) {
        reject(new Error(`Chrome finished but no usable PDF was written: ${error.message}`));
      }
    });
  }).finally(() => {
    try { fs.rmSync(profileDir, { recursive: true, force: true }); } catch { /* ignore */ }
  });
}

function pdfPages(pdfFile) {
  const result = spawnSync('pdfinfo', [pdfFile], { encoding: 'utf8' });
  if (result.status !== 0) return undefined;
  const match = /^Pages:\s+(\d+)/m.exec(result.stdout);
  return match ? Number(match[1]) : undefined;
}

async function renderJob(job, { chrome, timeoutMs, keepHtml, dryRun }) {
  const errors = [...job.errors];
  if (errors.length) throw new Error(`Invalid resume JSON:\n- ${errors.join('\n- ')}`);

  const id = `${process.pid}-${Date.now()}-${job.index + 1}`;
  const htmlFile = injectRenderInput(job.renderInput, id);
  let htmlKept = false;
  try {
    if (dryRun) {
      return {
        ok: true,
        dryRun: true,
        input: job.inputFile || '(inline resume)',
        output: job.output,
        theme: job.theme,
        color: job.color,
        paper: job.paper,
        photoShape: job.photoShape,
        margin: job.margin,
        lines: job.lines,
        html: keepHtml ? htmlFile : undefined,
        warnings: job.warnings
      };
    }
    const { bytes } = await printPdf(chrome, htmlFile, job.output, timeoutMs);
    const pages = pdfPages(job.output);
    return {
      ok: true,
      input: job.inputFile || '(inline resume)',
      output: job.output,
      theme: job.theme,
      color: job.color,
      paper: job.paper,
      photoShape: job.photoShape,
      margin: job.margin,
      lines: job.lines,
      pages,
      bytes,
      html: keepHtml ? htmlFile : undefined,
      warnings: job.warnings
    };
  } finally {
    if (keepHtml && dryRun) htmlKept = true;
    if (keepHtml && !dryRun) htmlKept = true;
    if (!htmlKept) {
      try { fs.rmSync(htmlFile, { force: true }); } catch { /* ignore */ }
    }
  }
}

function describe() {
  return {
    name: 'cv-editor-render-pdf',
    version: 1,
    runtime: 'Node 18+ and a local Chrome/Chromium',
    input: {
      accepted: ['JSON Resume resume.json', 'CV Editor DB backup (format: cv-editor-db)', 'render-input object { resume, theme, ... }'],
      resumeSchema: 'schema.json',
      formatRules: 'scripts/resume-format.json'
    },
    themes: listThemes(),
    colors: COLOR_VALUES,
    papers: PAPER_VALUES,
    photoShapes: PHOTO_SHAPE_VALUES,
    defaults: {
      theme: 'classic (or variant/meta.theme when present)',
      color: 'blue',
      paper: 'a4',
      marginMm: DEFAULT_MARGIN_MM,
      lines: 0,
      photoShape: 'round'
    },
    optionPrecedence: ['job', 'jobs.defaults', 'CLI flags', 'input variant / resume.meta.theme', 'built-in defaults'],
    paths: {
      output: 'relative to the input file (single) or the jobs file (jobs)',
      input: 'relative to the current directory (single) or the jobs file (jobs)'
    }
  };
}

function help() {
  return `CV Editor — headless PDF renderer

Usage:
  node scripts/render-pdf.mjs --input resume.json --output cv.pdf [options]
  node scripts/render-pdf.mjs --jobs jobs.json [--dry-run]
  node scripts/render-pdf.mjs --describe

Input:
  --input, -i <file>       JSON Resume resume.json, CV Editor DB backup, or render-input object
  --output, -o <file>      PDF path (default: <input>-<theme>.pdf next to the input)
  --jobs, -j <file>        JSON jobs manifest for batch/mass rendering
  --variant <id|name|n>    When the input is a DB backup: pick a variant (1-based number, id or target)

Layout options (also allowed per job and in jobs.defaults):
  --theme, -t <id>         ${listThemes().join(' | ')}
  --color, -c <name>       ${COLOR_VALUES.join(' | ')}
  --paper, -p <size>       ${PAPER_VALUES.join(' | ')}   (default a4)
  --margin <mm>            Real @page margin, 0-60 (default ${DEFAULT_MARGIN_MM})
  --lines <n>              Page-break nudge in lines, -20..20 (default 0)
  --photo-shape <shape>    ${PHOTO_SHAPE_VALUES.join(' | ')}   (default round)
  --target <text>          Editor label / PDF job label (not printed)
  --language <tag>         BCP 47 language (not printed unless in the resume)

Execution:
  --chrome <path>          Chrome/Chromium binary (auto-detected otherwise)
  --timeout <ms>           Virtual time budget for page load/images (default ${DEFAULT_TIMEOUT_MS})
  --dry-run                Validate and build the render input without printing
  --keep-html              Keep the generated .cv-render-*.html for debugging
  --strict                 Treat format warnings as errors
  --quiet                  Suppress per-job JSON output
  --describe               Print the machine-readable capability description
  --help, -h               Show this help

Output:
  One JSON object per rendered job on stdout, then a summary. Exit code 1 if any job fails.
  See PDF-RENDERING.md for the full input/output contract.
`;
}

function mergeDefaults(cliOptions, jobDefaults) {
  const merged = { ...cliOptions };
  if (!isObj(jobDefaults)) return merged;
  const normalized = validateOptions(jobDefaults, listThemes());
  for (const [key, value] of Object.entries(normalized)) {
    if (merged[key] === undefined) merged[key] = value;
  }
  return merged;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.help) {
    process.stdout.write(help());
    return;
  }
  if (args.describe) {
    process.stdout.write(`${JSON.stringify(describe(), null, 2)}\n`);
    return;
  }

  const themes = listThemes();
  const cliOptions = validateOptions(args, themes);
  const timeoutMs = args.timeout !== undefined ? Math.max(1000, Number(args.timeout) || DEFAULT_TIMEOUT_MS) : DEFAULT_TIMEOUT_MS;
  const strict = args.strict === true;
  const dryRun = args.dryRun === true;
  const keepHtml = args.keepHtml === true;
  const quiet = args.quiet === true;

  cleanupStaleRenderFiles();

  let jobs;
  if (args.jobs) {
    const jobsFile = path.resolve(String(args.jobs));
    const doc = readJsonFile(jobsFile);
    if (!isObj(doc) || !Array.isArray(doc.jobs) || doc.jobs.length === 0) {
      throw new Error(`${jobsFile} must contain a non-empty "jobs" array`);
    }
    const baseDir = path.dirname(jobsFile);
    const defaults = mergeDefaults(cliOptions, doc.defaults);
    jobs = doc.jobs.map((raw, index) => makeJob(raw, baseDir, defaults, index, themes, strict));
  } else {
    if (!args.input) throw new Error('Provide --input <resume.json> or --jobs <jobs.json> (or --describe / --help)');
    jobs = [makeJob({
      input: args.input,
      output: args.output,
      variant: args.variant,
      ...cliOptions
    }, process.cwd(), cliOptions, 0, themes, strict)];
  }

  const chrome = findChrome(args.chrome);
  if (!chrome && !dryRun) {
    throw new Error('No Chrome/Chromium found. Install one, pass --chrome <path>, or set CHROME_BIN.');
  }

  const rendered = [];
  const failed = [];
  for (const job of jobs) {
    try {
      const result = await renderJob(job, { chrome, timeoutMs, keepHtml, dryRun });
      rendered.push(result);
      if (!quiet) process.stdout.write(`${JSON.stringify(result)}\n`);
    } catch (error) {
      const failure = {
        ok: false,
        input: job.inputFile || '(inline resume)',
        output: job.output,
        theme: job.theme,
        error: error.message,
        warnings: job.warnings
      };
      failed.push(failure);
      if (!quiet) process.stderr.write(`${JSON.stringify(failure)}\n`);
    }
  }

  const summary = {
    ok: failed.length === 0,
    dryRun,
    chrome: dryRun ? undefined : chrome,
    rendered: rendered.length,
    failed: failed.length,
    outputs: rendered.map((result) => result.output)
  };
  if (!quiet) process.stdout.write(`${JSON.stringify(summary, null, 2)}\n`);
  if (failed.length) process.exitCode = 1;
}

main().catch((error) => {
  process.stderr.write(`render-pdf: ${error.message}\n`);
  process.exitCode = 1;
});
