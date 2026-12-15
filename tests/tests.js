/**
 * DOM tests for the CV Editor.
 * Runs in-browser (loaded by harness.html). Posts JSON results to the runner server.
 *
 * Test philosophy: exercise real DOM/events against the real index.html/app.js.
 * Each test gets a fresh iframe (and thus fresh localStorage/app state).
 */

const logEl = document.getElementById('log');
const statusEl = document.getElementById('status');
const host = document.getElementById('iframe-host');

function log(msg, cls = '') {
  const line = document.createElement('div');
  if (cls) line.className = cls;
  line.textContent = msg;
  logEl.appendChild(line);
  logEl.scrollTop = logEl.scrollHeight;
  console.log(msg);
}

function sleep(ms) { return new Promise(r => setTimeout(r, ms)); }
async function waitFor(fn, { timeout = 4000, interval = 30, label = 'condition' } = {}) {
  const start = Date.now();
  let lastErr;
  while (Date.now() - start < timeout) {
    try {
      const v = await fn();
      if (v) return v;
    } catch (e) { lastErr = e; }
    await sleep(interval);
  }
  throw new Error(`Timed out waiting for ${label}${lastErr ? `: ${lastErr.message || lastErr}` : ''}`);
}

function assert(cond, msg) {
  if (!cond) throw new Error(msg || 'Assertion failed');
}
function assertEqual(actual, expected, msg) {
  if (actual !== expected) {
    throw new Error(`${msg || 'assertEqual'}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
  }
}
function assertIncludes(haystack, needle, msg) {
  if (!String(haystack).includes(String(needle))) {
    throw new Error(`${msg || 'assertIncludes'}: expected to include ${JSON.stringify(needle)} in ${JSON.stringify(String(haystack).slice(0, 400))}`);
  }
}
function assertNotIncludes(haystack, needle, msg) {
  if (String(haystack).includes(String(needle))) {
    throw new Error(`${msg || 'assertNotIncludes'}: expected NOT to include ${JSON.stringify(needle)}`);
  }
}

function qs(doc, sel) {
  const el = doc.querySelector(sel);
  assert(el, `missing element: ${sel}`);
  return el;
}
function qsa(doc, sel) { return [...doc.querySelectorAll(sel)]; }

function dispatchInput(el, value) {
  const win = el.ownerDocument.defaultView || window;
  const proto = el.tagName === 'TEXTAREA' ? win.HTMLTextAreaElement.prototype : win.HTMLInputElement.prototype;
  const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
  if (setter) setter.call(el, value); else el.value = value;
  el.dispatchEvent(new win.Event('input', { bubbles: true }));
  el.dispatchEvent(new win.Event('change', { bubbles: true }));
}

function dispatchChange(el, value) {
  const win = el.ownerDocument.defaultView || window;
  const proto = win.HTMLSelectElement.prototype;
  const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
  if (setter) setter.call(el, value); else el.value = value;
  el.dispatchEvent(new win.Event('change', { bubbles: true }));
}

function click(el) {
  const win = el.ownerDocument.defaultView || window;
  el.dispatchEvent(new win.MouseEvent('click', { bubbles: true, cancelable: true, view: win }));
}

function getStorage(win) {
  const raw = win.localStorage.getItem('cv-editor-db-v2');
  assert(raw, 'localStorage cv-editor-db-v2 missing');
  return JSON.parse(raw);
}
function activeVariant(db) {
  return db.variants.find(v => v.id === db.activeId) || db.variants[0];
}

async function createAppFrame() {
  // wipe storage for this origin before loading app
  window.localStorage.clear();
  // also clear session storage just in case
  window.sessionStorage.clear();
  // remove old iframe
  host.innerHTML = '';
  const iframe = document.createElement('iframe');
  iframe.src = '../index.html?test=' + Date.now() + Math.random().toString(16).slice(2);
  const loaded = new Promise((resolve, reject) => {
    iframe.addEventListener('load', () => resolve(), { once: true });
    iframe.addEventListener('error', () => reject(new Error('iframe failed to load')), { once: true });
  });
  host.appendChild(iframe);
  await loaded;
  // Wait for app to boot (it renders on DOMContentLoaded; load fires after)
  const win = iframe.contentWindow;
  const doc = iframe.contentDocument;
  await waitFor(() => doc.querySelector('#resumePreview .pv-name')?.textContent?.includes('Jordan Lee'), { label: 'app initial render' });
  // wait one extra tick for any deferred persist/render
  await sleep(50);
  return { iframe, win, doc };
}

async function cleanupFrame() {
  host.innerHTML = '';
  window.localStorage.clear();
  await sleep(10);
}

function getConsoleErrors(win) {
  return (win.__cvTestConsoleErrors || []).slice();
}

function installConsoleCapture(win) {
  win.__cvTestConsoleErrors = [];
  const origError = win.console.error.bind(win.console);
  win.console.error = (...args) => {
    try { win.__cvTestConsoleErrors.push(args.map(a => String(a?.stack || a)).join(' ')); } catch {}
    origError(...args);
  };
  win.addEventListener('error', (e) => {
    try { win.__cvTestConsoleErrors.push(String(e.message || e.error?.stack || e.error || e)); } catch {}
  });
  win.addEventListener('unhandledrejection', (e) => {
    try { win.__cvTestConsoleErrors.push('unhandledrejection: ' + String(e.reason?.stack || e.reason)); } catch {}
  });
}

async function waitForPersist(win, predicate, label = 'persisted state') {
  return waitFor(() => {
    const db = getStorage(win);
    return predicate(db) ? db : null;
  }, { label, timeout: 4000 });
}

async function importJsonViaInput(doc, payload, filename = 'resume.json') {
  const file = new File([JSON.stringify(payload)], filename, { type: 'application/json' });
  const input = qs(doc, '#importFile');
  let dt;
  try {
    dt = new DataTransfer();
    dt.items.add(file);
    input.files = dt.files;
  } catch (e) {
    Object.defineProperty(input, 'files', { value: [file], configurable: true });
  }
  input.dispatchEvent(new Event('change', { bubbles: true }));
  await sleep(220);
}

// ---- Tests ----

const tests = [];

function test(name, fn) { tests.push({ name, fn }); }

test('initial render: sample CV, sections, localStorage, meta not in preview', async () => {
  const { win, doc } = await createAppFrame();
  installConsoleCapture(win);
  // preview
  const preview = qs(doc, '#resumePreview');
  assertIncludes(preview.textContent, 'Jordan Lee', 'preview should show sample name');
  assertIncludes(preview.textContent, 'Northstar Labs', 'preview should show work entry');
  // section editor
  const cards = qsa(doc, '#sectionsEditor .section-card');
  assert(cards.length >= 5, `expected several section cards, got ${cards.length}`);
  const keys = cards.map(c => c.dataset.section);
  assert(keys.includes('basics'), 'basics card present');
  assert(keys.includes('work'), 'work card present');
  // localStorage
  const db = getStorage(win);
  assertEqual(db.format, 'cv-editor-db', 'db format');
  assert(Array.isArray(db.variants) && db.variants.length >= 1, 'has variants');
  const v = activeVariant(db);
  assertEqual(v.resume.basics.name, 'Jordan Lee', 'sample name persisted');
  // meta never rendered as body section
  assert(!doc.querySelector('[data-preview-section="meta"]'), 'meta preview section must not exist');
  assert(!preview.querySelector('.pv-meta-grid'), 'meta grid must not be rendered');
  // no captured console errors
  const errs = getConsoleErrors(win).filter(e => !/favicon/i.test(e));
  assertEqual(errs.length, 0, 'no console errors on initial render');
});

test('add-section modal: opens, adds awards after viewed section, persists and focuses', async () => {
  const { win, doc } = await createAppFrame();
  installConsoleCapture(win);
  const vBefore = activeVariant(getStorage(win));
  assert(!vBefore.visibleSections.awards, 'awards should start hidden in sample');

  // Make "work" the current viewing section by scrolling preview panel so work is at top.
  const previewPanel = qs(doc, '.preview-panel');
  const workPreview = qs(doc, '[data-preview-section="work"]');
  const panelRect = previewPanel.getBoundingClientRect();
  const workRect = workPreview.getBoundingClientRect();
  previewPanel.scrollTop += (workRect.top - panelRect.top - 24);
  previewPanel.dispatchEvent(new Event('scroll'));
  await sleep(80);

  // Open modal
  const fab = qs(doc, '#btnOpenAddSection');
  assertEqual(fab.textContent.trim(), '+', 'FAB shows +');
  assert(fab.classList.contains('fab-add-section'), 'FAB has class');
  click(fab);
  const modal = qs(doc, '#addSectionModal');
  assert(!modal.hidden, 'modal opens');
  const hint = qs(doc, '#addSectionAnchorHint');
  assertIncludes(hint.textContent, 'Work', 'anchor hint should reference Work section');

  // select awards
  const select = qs(doc, '#addSectionSelect');
  const awardOption = [...select.options].find(o => o.value === 'awards');
  assert(awardOption, 'awards option exists');
  dispatchChange(select, 'awards');
  await sleep(20);
  // add
  click(qs(doc, '#btnAddSection'));
  await sleep(150); // rAF focus/scroll

  assert(modal.hidden, 'modal closes after add');
  const db = getStorage(win);
  const v = activeVariant(db);
  assert(v.visibleSections.awards === true, 'awards visible in persisted state');
  const order = v.sectionOrder;
  const workIdx = order.indexOf('work');
  const awardsIdx = order.indexOf('awards');
  assert(workIdx >= 0 && awardsIdx >= 0, 'work and awards in sectionOrder');
  assertEqual(awardsIdx, workIdx + 1, 'awards inserted immediately after work');

  // editor card exists and is visible
  const awardsCard = doc.querySelector('.section-card[data-section="awards"]');
  assert(awardsCard, 'awards editor card rendered');
  const body = awardsCard.querySelector('.section-body');
  assert(body && !body.classList.contains('collapsed'), 'awards body expanded');
  // awards array is empty initially; preview section may not render if no items.
  assertIncludes(awardsCard.textContent, 'No awards entries yet', 'empty awards message shown');

  // FAB got focus after modal close in app code; after rAF it may move to first field.
  const focusOk = awardsCard.contains(doc.activeElement) || doc.activeElement === fab;
  assert(focusOk, `expected focus in awards card or FAB, got ${doc.activeElement?.id || doc.activeElement?.tagName}`);
});

test('add-section modal: custom section and page break creation', async () => {
  const { win, doc } = await createAppFrame();
  // Add a custom text section
  click(qs(doc, '#btnOpenAddSection'));
  const modal = qs(doc, '#addSectionModal');
  assert(!modal.hidden, 'modal open');
  const select = qs(doc, '#addSectionSelect');
  dispatchChange(select, '__custom__');
  await sleep(20);
  const customFields = qs(doc, '#customSectionFields');
  assert(!customFields.hidden, 'custom fields shown');
  dispatchInput(qs(doc, '#customSectionName'), 'Speaking');
  dispatchChange(qs(doc, '#customSectionType'), 'text');
  click(qs(doc, '#btnAddSection'));
  await sleep(100);
  assert(modal.hidden, 'modal closed');

  let db = getStorage(win);
  let v = activeVariant(db);
  const custom = (v.customSections || []).find(cs => cs.name === 'Speaking' && cs.contentType === 'text');
  assert(custom, 'custom section persisted');
  assert(v.visibleSections['cs:' + custom.id] === true, 'custom section visible');
  const customCard = doc.querySelector(`.section-card[data-section="cs:${custom.id}"]`);
  assert(customCard, 'custom section card rendered');
  assertIncludes(customCard.textContent, 'Speaking', 'custom card has name');

  // Add a page break
  click(qs(doc, '#btnOpenAddSection'));
  dispatchChange(qs(doc, '#addSectionSelect'), '__pagebreak__');
  await sleep(20);
  click(qs(doc, '#btnAddSection'));
  await sleep(100);

  db = getStorage(win);
  v = activeVariant(db);
  const pb = (v.customSections || []).find(cs => cs.contentType === 'pageBreak');
  assert(pb, 'page break custom section persisted');
  // preview should contain page break marker
  const marker = doc.querySelector('.pv-page-break');
  assert(marker, 'preview has page break marker');
  // marker should be followed by .pv-break-before on next content block (if there is one)
  let next = marker.nextElementSibling;
  while (next && next.classList.contains('pv-page-break')) next = next.nextElementSibling;
  if (next) {
    assert(next.classList.contains('pv-break-before'), 'next content block after page break has pv-break-before class');
  } else {
    assert(marker.classList.contains('pv-page-break-end'), 'terminal page break marked as end');
  }
});

test('reordering sections: move buttons update order, DOM, localStorage, and keep moved card visible', async () => {
  const { win, doc } = await createAppFrame();
  const before = activeVariant(getStorage(win));
  const initialOrder = before.sectionOrder.filter(k => before.visibleSections[k]);
  assert(initialOrder.indexOf('work') > -1, 'work visible');
  const workIdx = initialOrder.indexOf('work');
  assert(workIdx > 0, 'work not first so can move up');

  const workCard = qs(doc, '.section-card[data-section="work"]');
  const upBtn = [...workCard.querySelectorAll('button')].find(b => b.title === 'Move section up');
  assert(upBtn, 'move up button exists');
  // Put the card mid-viewport so the "view follows" assertion is meaningful.
  const editorPanel = qs(doc, '.editor-panel');
  editorPanel.scrollTop = Math.max(0, workCard.offsetTop - editorPanel.clientHeight / 2);
  await sleep(50);
  click(upBtn);
  await sleep(200); // rAF followSectionInEditor

  const db = getStorage(win);
  const v = activeVariant(db);
  const newOrder = v.sectionOrder.filter(k => v.visibleSections[k]);
  const newWorkIdx = newOrder.indexOf('work');
  assertEqual(newWorkIdx, workIdx - 1, 'work moved up by one');

  // DOM order matches
  const domKeys = qsa(doc, '#sectionsEditor .section-card').map(c => c.dataset.section);
  assertEqual(domKeys.indexOf('work'), newWorkIdx, 'DOM order reflects move');

  // Re-query the card: the editor is re-rendered on reorder.
  const movedCard = qs(doc, '.section-card[data-section="work"]');
  await waitFor(() => {
    const rect = movedCard.getBoundingClientRect();
    const panelRect = editorPanel.getBoundingClientRect();
    return rect.height > 0 && rect.bottom > panelRect.top - 80 && rect.top < panelRect.bottom + 80;
  }, { label: 'moved section card visible in editor viewport', timeout: 1500 });

  // Move down restores
  const downBtn = [...movedCard.querySelectorAll('button')].find(b => b.title === 'Move section down');
  assert(downBtn, 'move down button exists on moved card');
  click(downBtn);
  await sleep(150);
  const db2 = getStorage(win);
  const v2 = activeVariant(db2);
  const restoredOrder = v2.sectionOrder.filter(k => v2.visibleSections[k]);
  assertEqual(restoredOrder.indexOf('work'), workIdx, 'work moved back down');
});

test('reordering entries: work move up/down updates localStorage, preview order, and keeps card visible', async () => {
  const { win, doc } = await createAppFrame();
  // Ensure work is visible
  const workCard = qs(doc, '.section-card[data-section="work"]');
  workCard.scrollIntoView();
  await sleep(50);

  const db0 = getStorage(win);
  const v0 = activeVariant(db0);
  assert(v0.resume.work.length >= 2, 'sample has >=2 work entries');
  const firstBefore = v0.resume.work[0].name;
  const secondBefore = v0.resume.work[1].name;
  assert(firstBefore !== secondBefore, 'work entries distinct');

  // Find the second entry's move-up button
  const entryCards = () => qsa(workCard, '.entry-card');
  assert(entryCards().length >= 2, 'two work entry cards');
  const secondCard = entryCards()[1];
  const moveUp = [...secondCard.querySelectorAll('button')].find(b => b.title === 'Move up');
  assert(moveUp, 'entry move up button exists');
  click(moveUp);
  await sleep(200);

  const db1 = getStorage(win);
  const v1 = activeVariant(db1);
  // Verify the persisted state actually swapped (app bug guard)
  const swapped = v1.resume.work[0].name === secondBefore && v1.resume.work[1].name === firstBefore;
  if (!swapped) {
    // collect diagnostics
    const names = v1.resume.work.map(w => w.name);
    throw new Error(`Work entry reorder did not persist as expected. names=${JSON.stringify(names)}; expected first=${JSON.stringify(secondBefore)}. This indicates the Move up handler did not reorder entries in this environment.`);
  }

  // Preview order reflects change: the first work-like item in preview should contain secondBefore
  const workPreview = qs(doc, '[data-preview-section="work"]');
  const titles = qsa(workPreview, '.pv-item-subtitle, .pv-item-title').map(el => el.textContent.trim());
  const joined = titles.join(' | ');
  assert(joined.indexOf(secondBefore) < joined.indexOf(firstBefore), `preview order updated: ${joined}`);

  // moved card is in viewport (entry-card 0 is the moved one now)
  const movedCard = entryCards()[0];
  const rect = movedCard.getBoundingClientRect();
  const panelRect = qs(doc, '.editor-panel').getBoundingClientRect();
  assert(rect.bottom > panelRect.top - 80 && rect.top < panelRect.bottom + 80, 'moved entry card is visible');

  // Move down restores
  const moveDown = [...movedCard.querySelectorAll('button')].find(b => b.title === 'Move down');
  click(moveDown);
  await sleep(150);
  const db2 = getStorage(win);
  const v2 = activeVariant(db2);
  assertEqual(v2.resume.work[0].name, firstBefore, 'entry order restored after move down');
});

test('custom section entry reorder works (skills-like custom section)', async () => {
  const { win, doc } = await createAppFrame();
  // create custom skills section with 2 entries
  click(qs(doc, '#btnOpenAddSection'));
  dispatchChange(qs(doc, '#addSectionSelect'), '__custom__');
  await sleep(20);
  dispatchInput(qs(doc, '#customSectionName'), 'Extra Skills');
  dispatchChange(qs(doc, '#customSectionType'), 'skills');
  click(qs(doc, '#btnAddSection'));
  await sleep(150);

  const db = getStorage(win);
  const v = activeVariant(db);
  const cs = v.customSections.find(c => c.name === 'Extra Skills');
  assert(cs, 'custom skills section created');
  const card = qs(doc, `.section-card[data-section="cs:${cs.id}"]`);
  // add two entries
  const addBtn = [...card.querySelectorAll('button')].find(b => b.textContent.includes('Add Skill') || b.textContent.includes('+ Add'));
  assert(addBtn, 'add entry button exists');
  click(addBtn);
  await waitFor(() => qsa(card, '.entry-card').length === 1, { label: 'first custom entry added' });
  click(addBtn);
  await waitFor(() => qsa(card, '.entry-card').length === 2, { label: 'second custom entry added' });

  let db1 = getStorage(win);
  let cs1 = activeVariant(db1).customSections.find(c => c.id === cs.id);
  assert(Array.isArray(cs1.items) && cs1.items.length === 2, 'two custom entries added');

  // name them
  const inputs = qsa(card, '.entry-card input[type="text"]');
  // skill item fields: name, level, keywords...; first text input per entry is name
  // find name inputs by placeholder 'e.g. Web Development'
  const nameInputs = qsa(card, 'input[placeholder="e.g. Web Development"]');
  assert(nameInputs.length >= 2, 'name inputs for both entries');
  dispatchInput(nameInputs[0], 'Alpha');
  await sleep(50);
  dispatchInput(nameInputs[1], 'Beta');
  await sleep(300); // persist debounce not used for entry field? persistAndRenderPreview debounces persist but writes

  db1 = getStorage(win);
  cs1 = activeVariant(db1).customSections.find(c => c.id === cs.id);
  assertEqual(cs1.items[0].name, 'Alpha');
  assertEqual(cs1.items[1].name, 'Beta');

  // Move Beta up
  const entryCards = qsa(card, '.entry-card');
  const moveUp = [...entryCards[1].querySelectorAll('button')].find(b => b.title === 'Move up');
  click(moveUp);
  await sleep(200);

  const db2 = getStorage(win);
  const cs2 = activeVariant(db2).customSections.find(c => c.id === cs.id);
  const names = (cs2.items || []).map(i => i.name);
  if (!(names[0] === 'Beta' && names[1] === 'Alpha')) {
    throw new Error(`Custom entry reorder did not persist as expected. names=${JSON.stringify(names)}. This indicates the Move up handler did not reorder entries in this environment.`);
  }
});

test('Swiss Grid: layout, rail defaults, placement toggle, reorder coherence, meta cleanup', async () => {
  const { win, doc } = await createAppFrame();
  const themeSel = qs(doc, '#variantTheme');
  dispatchChange(themeSel, 'swiss-grid');
  await sleep(150);

  let preview = qs(doc, '#resumePreview');
  assert(preview.classList.contains('theme-swiss-grid'), 'preview has swiss-grid theme class');
  assert(qs(doc, '.pv-swiss-grid-layout'), 'swiss grid layout exists');
  assert(qs(doc, '.pv-swiss-rail'), 'swiss rail exists');
  assert(qs(doc, '.pv-swiss-main'), 'swiss main exists');

  // default rail has skills/languages/interests
  const rail = qs(doc, '.pv-swiss-rail');
  const railSections = qsa(rail, '[data-preview-section]').map(el => el.dataset.previewSection);
  assert(railSections.includes('skills'), 'skills in rail by default');
  assert(railSections.includes('languages'), 'languages in rail by default');
  assert(!railSections.includes('work'), 'work not in rail');

  // placement buttons rendered
  const skillsCard = qs(doc, '.section-card[data-section="skills"]');
  const placeBtn = skillsCard.querySelector('button[data-action="placement"]');
  assert(placeBtn, 'placement button exists for skills in swiss-grid');
  assertIncludes(placeBtn.textContent, 'Main', 'skills currently in sidebar => button says Main');

  // Toggle skills to main
  click(placeBtn);
  await sleep(150);

  let db = getStorage(win);
  let v = activeVariant(db);
  assertEqual(v.resume.meta?.sectionPlacements?.skills, 'main', 'skills placement persisted as main');
  // skills should now be in main, not rail
  const railAfter = qs(doc, '.pv-swiss-rail');
  const mainAfter = qs(doc, '.pv-swiss-main');
  const railKeysAfter = qsa(railAfter, '[data-preview-section]').map(el => el.dataset.previewSection);
  const mainKeysAfter = qsa(mainAfter, '[data-preview-section]').map(el => el.dataset.previewSection);
  assert(!railKeysAfter.includes('skills'), 'skills removed from rail');
  assert(mainKeysAfter.includes('skills'), 'skills present in main');

  // switch theme and back to ensure editor buttons follow theme (smoke: no stale state)
  dispatchChange(themeSel, 'classic');
  await sleep(100);
  const skillsCardClassic = qs(doc, '.section-card[data-section="skills"]');
  assert(!skillsCardClassic.querySelector('button[data-action="placement"]'), 'no placement button in non-rail theme');

  dispatchChange(themeSel, 'swiss-grid');
  await sleep(100);
  const skillsCardSwiss = qs(doc, '.section-card[data-section="skills"]');
  const placeBtn2 = skillsCardSwiss.querySelector('button[data-action="placement"]');
  assert(placeBtn2, 'placement button back in swiss-grid');
  assertIncludes(placeBtn2.textContent, 'Sidebar', 'skills now in main => button says Sidebar');

  // move skills back to sidebar
  click(placeBtn2);
  await sleep(150);
  db = getStorage(win);
  v = activeVariant(db);
  assertEqual(v.resume.meta?.sectionPlacements?.skills, 'sidebar', 'skills moved back to sidebar');
  const railKeysBack = qsa(qs(doc, '.pv-swiss-rail'), '[data-preview-section]').map(el => el.dataset.previewSection);
  assert(railKeysBack.includes('skills'), 'skills back in rail');

  // reorder sections: move languages up (should stay in rail and follow sectionOrder)
  const langCard = qs(doc, '.section-card[data-section="languages"]');
  const up = [...langCard.querySelectorAll('button')].find(b => b.title === 'Move section up');
  // click up a few times to move above skills if possible
  click(up);
  await sleep(120);
  click(up);
  await sleep(120);

  db = getStorage(win);
  v = activeVariant(db);
  const order = v.sectionOrder.filter(k => v.visibleSections[k]);
  assert(order.indexOf('languages') < order.indexOf('skills') || order.indexOf('skills') === -1, 'languages moved above skills in sectionOrder');

  // rail DOM order should reflect the same relative order for side sections
  const railKeysOrdered = qsa(qs(doc, '.pv-swiss-rail'), '[data-preview-section]').map(el => el.dataset.previewSection).filter(k => ['skills','languages','interests'].includes(k));
  const expected = ['languages','skills','interests'].filter(k => railKeysOrdered.includes(k));
  assertEqual(railKeysOrdered.join(','), expected.join(','), 'rail order follows sectionOrder');

  // no old swissGrid.railKeys in persisted variant
  const raw = getStorage(win);
  const rv = activeVariant(raw);
  assert(!rv.layout?.swissGrid?.railKeys, 'legacy layout.swissGrid.railKeys must not be present');
});

test('metadata/JSON restore: import resume JSON restores theme/color/shape/placements/print/sections/custom', async () => {
  const { win, doc } = await createAppFrame();

  // Build an import payload with non-default presentation + custom section + page break + order/visibility
  const payload = {
    $schema: 'https://raw.githubusercontent.com/jsonresume/resume-schema/v1.0.0/schema.json',
    basics: {
      name: 'Imported Person',
      label: 'Engineer',
      email: 'imported@example.com',
      summary: 'Imported summary.',
      location: { city: 'Paris', countryCode: 'FR' },
      profiles: []
    },
    work: [{ name: 'ACME', position: 'Dev', startDate: '2020-01', endDate: '2021-01', highlights: ['Did stuff'] }],
    education: [{ institution: 'Uni', studyType: 'BS', area: 'CS', startDate: '2010', endDate: '2014', summary: 'Thesis on imports.' }],
    certificates: [{ name: 'Cert', issuer: 'Issuer', date: '2024-01', credentialId: 'ID-123', expiryDate: '2026-01', url: 'https://example.com/cert', summary: 'Covers things.' }],
    skills: [{ name: 'SkillA', keywords: ['A'] }],
    languages: [{ language: 'French', fluency: 'Native' }],
    interests: [{ name: 'Climbing', keywords: ['Bouldering'] }],
    projects: [], volunteer: [], awards: [], publications: [], references: [],
    meta: {
      version: '2.3.4',
      lastModified: '2026-01-01T00:00:00',
      language: 'fr',
      theme: 'swiss-grid',
      color: 'slate',
      photoShape: 'square',
      sectionPlacements: { skills: 'main', languages: 'sidebar' },
      print: { paper: 'letter', marginMm: 10, pageBreakLines: 1, lineBreakMode: 'word' }
    },
    custom: {
      cvEditor: {
        version: 1,
        sectionOrder: ['basics', 'work', 'education', 'cs:custom1', 'cs:pb1', 'skills', 'languages', 'interests', 'certificates', 'projects', 'volunteer', 'awards', 'publications', 'references', 'meta'],
        visibleSections: { basics: true, work: true, education: true, skills: true, languages: true, interests: true, certificates: true, projects: false, volunteer: false, awards: false, publications: false, references: false, meta: false, 'cs:custom1': true, 'cs:pb1': true },
        customSections: [
          { id: 'custom1', name: 'Extra', contentType: 'text', visible: true, items: { text: 'Custom content here.' } },
          { id: 'pb1', name: 'Page break', contentType: 'pageBreak', visible: true, items: {} }
        ]
      }
    }
  };

  // Dispatch import via the real file input
  const file = new File([JSON.stringify(payload)], 'resume.json', { type: 'application/json' });
  const input = qs(doc, '#importFile');
  // DataTransfer may not be available in all headless contexts; patch files property.
  let dispatched = false;
  try {
    const dt = new DataTransfer();
    dt.items.add(file);
    input.files = dt.files;
    dispatched = true;
  } catch (e) {
    // fallback: define files getter
    Object.defineProperty(input, 'files', { value: [file], configurable: true });
    dispatched = true;
  }
  assert(dispatched, 'able to set file input');
  input.dispatchEvent(new Event('change', { bubbles: true }));
  await sleep(250);

  const db = getStorage(win);
  const v = activeVariant(db);
  // theme/color/shape restored
  assertEqual(v.theme, 'swiss-grid', 'theme restored');
  assertEqual(v.color, 'slate', 'color restored');
  assertEqual(v.photoShape, 'square', 'photoShape restored');
  // placements restored
  assertEqual(v.resume?.meta?.sectionPlacements?.skills, 'main', 'skills placement restored');
  assertEqual(v.resume?.meta?.sectionPlacements?.languages, 'sidebar', 'languages placement restored');
  // print settings restored
  assertEqual(db.settings.paperSize, 'letter', 'paper size restored');
  assertEqual(db.settings.printMarginMm, 10, 'margin restored');
  assertEqual(db.settings.pageBreakLines, 1, 'pageBreakLines restored');
  assertEqual(db.settings.lineBreakMode, 'word', 'lineBreakMode restored');
  assert(qs(doc, '#resumePreview').classList.contains('line-break-word'), 'imported line-break mode applied to preview');

  // UI reflects imported state
  assertEqual(qs(doc, '#variantTheme').value, 'swiss-grid', 'theme select updated');
  assertEqual(qs(doc, '#variantColor').value, 'slate', 'color select updated');
  assertEqual(qs(doc, '#photoShape').value, 'square', 'photoShape select updated');
  assertEqual(qs(doc, '#paperSize').value, 'letter', 'paper select updated');
  assertEqual(Number(qs(doc, '#printMarginTB').value), 10, 'margin input updated');
  assertEqual(Number(qs(doc, '#pageBreakLines').value), 1, 'page break lines input updated');
  assertEqual(qs(doc, '#lineBreakMode').value, 'word', 'line break select updated');

  // custom section and page break restored
  const custom = (v.customSections || []).find(cs => cs.id === 'custom1');
  assert(custom, 'custom section restored');
  assertEqual(custom.name, 'Extra', 'custom name');
  assertEqual(custom.contentType, 'text', 'custom type');
  assertEqual(custom.items.text, 'Custom content here.', 'custom text');
  const pb = (v.customSections || []).find(cs => cs.id === 'pb1');
  assert(pb && pb.contentType === 'pageBreak', 'page break restored');

  // section order / visibility
  assertEqual(v.visibleSections.skills, true, 'skills visible');
  assertEqual(v.visibleSections.projects, false, 'projects hidden');
  const workIdx = v.sectionOrder.indexOf('work');
  const customIdx = v.sectionOrder.indexOf('cs:custom1');
  const pbIdx = v.sectionOrder.indexOf('cs:pb1');
  assert(workIdx >= 0 && customIdx > workIdx, 'custom section after work');
  assert(pbIdx > customIdx, 'page break after custom section');

  // Preview reflects imported layout
  const preview = qs(doc, '#resumePreview');
  assert(preview.classList.contains('theme-swiss-grid'), 'swiss grid class');
  assert(preview.classList.contains('color-slate'), 'slate color class');
  assert(preview.classList.contains('photo-square'), 'photo-square class');
  // skills placed in main per placement
  const mainKeys = qsa(doc, '.pv-swiss-main [data-preview-section]').map(el => el.dataset.previewSection);
  const railKeys = qsa(doc, '.pv-swiss-rail [data-preview-section]').map(el => el.dataset.previewSection);
  assert(mainKeys.includes('skills'), 'skills in main per imported placement');
  assert(railKeys.includes('languages'), 'languages in rail per imported placement');

  // page break marker present
  assert(doc.querySelector('.pv-page-break'), 'page break marker rendered');
  // custom section text rendered
  assertIncludes(preview.textContent, 'Custom content here.', 'custom text in preview');

  // basics fields restored
  assertIncludes(qs(doc, '#resumePreview').textContent, 'Imported Person', 'name restored');
});

test('education & certificates extended fields render and persist', async () => {
  const { win, doc } = await createAppFrame();

  // Education: find first education entry summary textarea and type
  const eduCard = qs(doc, '.section-card[data-section="education"]');
  const eduSummary = eduCard.querySelector('textarea[placeholder*="Thesis topic"]');
  assert(eduSummary, 'education summary textarea exists');
  dispatchInput(eduSummary, 'Thesis on testing. Graduated with honours.');
  await sleep(300);

  let db = getStorage(win);
  let v = activeVariant(db);
  assertEqual(v.resume.education[0].summary, 'Thesis on testing. Graduated with honours.', 'education summary persisted');
  const eduPreview = qs(doc, '[data-preview-section="education"]');
  assertIncludes(eduPreview.textContent, 'Thesis on testing', 'education summary rendered in preview');

  // Certificates: enable section, add entry, fill fields
  // certificates is hidden by default in sample; use add-section modal
  click(qs(doc, '#btnOpenAddSection'));
  dispatchChange(qs(doc, '#addSectionSelect'), 'certificates');
  await sleep(20);
  click(qs(doc, '#btnAddSection'));
  await sleep(150);

  const certCard = qs(doc, '.section-card[data-section="certificates"]');
  assert(certCard, 'certificates card visible');
  const addCert = [...certCard.querySelectorAll('button')].find(b => b.textContent.includes('+ Add Certificate') || b.textContent.includes('+ Add'));
  assert(addCert, 'add certificate button');
  click(addCert);
  await sleep(150);

  // Fill fields
  const nameInput = certCard.querySelector('input[placeholder=""]') || qsa(certCard, '.entry-card input[type="text"]')[0];
  const allInputs = qsa(certCard, '.entry-card input[type="text"]');
  // fields order from SECTION_DEFS: name, date, expiryDate, issuer, credentialId, url, summary(textarea)
  // find by placeholder/label context
  const credId = certCard.querySelector('input[placeholder*="licence or certification ID"]');
  const expiry = certCard.querySelector('input[placeholder*="optional"]');
  const summary = certCard.querySelector('textarea[placeholder*="certificate covers"]');
  const certName = qsa(certCard, '.entry-card label span').find(s => s.textContent === 'Name')?.closest('label')?.querySelector('input');
  const issuer = qsa(certCard, '.entry-card label span').find(s => s.textContent === 'Issuer')?.closest('label')?.querySelector('input');

  assert(certName, 'certificate name input');
  assert(credId, 'credential ID input');
  assert(expiry, 'expiry date input');
  assert(summary, 'certificate summary textarea');

  dispatchInput(certName, 'AWS Architect');
  dispatchInput(issuer, 'Amazon');
  dispatchInput(credId, 'ABC-123');
  dispatchInput(expiry, '2028-12-31');
  dispatchInput(summary, 'Advanced cloud architecture.');
  await sleep(350);

  db = getStorage(win);
  v = activeVariant(db);
  const cert = v.resume.certificates[0];
  assertEqual(cert.name, 'AWS Architect', 'cert name persisted');
  assertEqual(cert.credentialId, 'ABC-123', 'credentialId persisted');
  assertEqual(cert.expiryDate, '2028-12-31', 'expiryDate persisted');
  assertEqual(cert.summary, 'Advanced cloud architecture.', 'cert summary persisted');

  const certPreview = qs(doc, '[data-preview-section="certificates"]');
  assertIncludes(certPreview.textContent, 'Credential ID: ABC-123', 'credential ID shown in preview');
  assertIncludes(certPreview.textContent, 'Valid until: 2028-12-31', 'expiry shown in preview');
  assertIncludes(certPreview.textContent, 'Advanced cloud architecture.', 'summary shown in preview');
});

test('manual page break: marker + following block gets pv-break-before and print CSS rule exists', async () => {
  const { win, doc } = await createAppFrame();
  // Add a page break and make sure it's placed before a visible section
  click(qs(doc, '#btnOpenAddSection'));
  dispatchChange(qs(doc, '#addSectionSelect'), '__pagebreak__');
  await sleep(20);
  click(qs(doc, '#btnAddSection'));
  await sleep(150);

  // The page break will be inserted after current viewing section. Regardless of where,
  // there should be a marker and (if not last) the next block should have pv-break-before.
  const markers = qsa(doc, '.pv-page-break');
  assert(markers.length >= 1, 'page break marker exists');

  // Also explicitly add page break at end? no - but check class behavior
  let sawBreakBefore = false;
  for (const marker of markers) {
    let next = marker.nextElementSibling;
    while (next && next.classList.contains('pv-page-break')) next = next.nextElementSibling;
    if (next) {
      assert(next.classList.contains('pv-break-before'), 'content block after page break has pv-break-before');
      sawBreakBefore = true;
    } else {
      assert(marker.classList.contains('pv-page-break-end'), 'trailing marker gets end class');
    }
  }
  // In a normal sample CV with sections after, we should see at least one break-before.
  // (depends on anchor; but sample has work/education etc. If it was inserted mid-way, yes.)
  assert(sawBreakBefore || markers.some(m => m.classList.contains('pv-page-break-end')), 'marker applied break-before or end');

  // Inspect stylesheets for the print rule
  let foundRule = false;
  for (const sheet of [...doc.styleSheets]) {
    let rules;
    try { rules = [...sheet.cssRules]; } catch (e) { continue; }
    for (const rule of rules) {
      const text = rule.cssText || '';
      if (text.includes('.pv-break-before') && text.includes('break-before')) {
        foundRule = true;
      }
      // nested media rules
      if (rule.cssRules) {
        for (const inner of [...rule.cssRules]) {
          const t = inner.cssText || '';
          if (t.includes('.pv-break-before') && (t.includes('break-before') || t.includes('page-break-before'))) {
            foundRule = true;
          }
        }
      }
    }
  }
  assert(foundRule, 'print/page-break CSS rule for .pv-break-before exists');
});

test('theme switching smoke: structure and classes update, no console errors', async () => {
  const { win, doc } = await createAppFrame();
  installConsoleCapture(win);
  const themeSel = qs(doc, '#variantTheme');

  const setTheme = async (val) => {
    dispatchChange(themeSel, val);
    await sleep(120);
  };

  // swiss grid
  await setTheme('swiss-grid');
  let preview = qs(doc, '#resumePreview');
  assert(preview.classList.contains('theme-swiss-grid'), 'swiss class');
  assert(doc.querySelector('.pv-swiss-grid-layout'), 'swiss layout');
  assert(doc.querySelector('.pv-swiss-rail'), 'swiss rail');
  assert(doc.querySelector('.pv-swiss-main'), 'swiss main');

  // sidebar
  await setTheme('sidebar');
  preview = qs(doc, '#resumePreview');
  assert(preview.classList.contains('theme-sidebar'), 'sidebar class');
  assert(doc.querySelector('.pv-sidebar-layout'), 'sidebar layout');
  assert(doc.querySelector('.pv-sidebar'), 'sidebar rail');
  assert(doc.querySelector('.pv-main'), 'sidebar main');

  // kendall
  await setTheme('kendall');
  preview = qs(doc, '#resumePreview');
  assert(preview.classList.contains('theme-kendall'), 'kendall class');
  assert(doc.querySelector('.pv-kendall-layout'), 'kendall layout');
  assert(doc.querySelector('.pv-kendall-rail'), 'kendall rail');

  // classic/art-school-modern smoke
  await setTheme('classic');
  preview = qs(doc, '#resumePreview');
  assert(preview.classList.contains('theme-classic'), 'classic class');
  assert(doc.querySelector('.pv-header'), 'classic has header');

  await setTheme('art-school-modern');
  preview = qs(doc, '#resumePreview');
  assert(preview.classList.contains('theme-art-school-modern'), 'art-school-modern class');

  const errs = getConsoleErrors(win).filter(e => !/favicon/i.test(e));
  assertEqual(errs.length, 0, `no console errors during theme switching: ${errs.join(' | ')}`);
});

test('meta never printed: meta section absent from preview even when visibleSections.meta true', async () => {
  const { win, doc } = await createAppFrame();
  // force meta visible in state and re-render via UI path (toggle section visibility)
  const db = getStorage(win);
  const v = activeVariant(db);
  v.visibleSections.meta = true;
  // Also put meta in order if missing
  if (!v.sectionOrder.includes('meta')) v.sectionOrder.push('meta');
  win.localStorage.setItem('cv-editor-db-v2', JSON.stringify(db));
  // reload by recreating frame to pick up persisted state cleanly
  await cleanupFrame();
  // load app with the mutated storage
  window.localStorage.setItem('cv-editor-db-v2', JSON.stringify(db));
  const iframe = document.createElement('iframe');
  iframe.src = '../index.html?test=meta' + Date.now();
  const loaded = new Promise((resolve) => iframe.addEventListener('load', resolve, { once: true }));
  host.appendChild(iframe);
  await loaded;
  const doc2 = iframe.contentDocument;
  await waitFor(() => doc2.querySelector('#resumePreview .pv-name'), { label: 'reloaded app' });
  await sleep(80);

  assert(!doc2.querySelector('[data-preview-section="meta"]'), 'meta preview section must not render');
  // meta editor card can exist (editor shows it when visible) - that's fine; preview must not show it.
  const preview = qs(doc2, '#resumePreview');
  assert(!preview.querySelector('.pv-meta-grid'), 'no meta grid in preview');
});

test('repeated section moves stay reliable (fresh DOM each move)', async () => {
  const { win, doc } = await createAppFrame();
  const getOrder = () => {
    const v = activeVariant(getStorage(win));
    return v.sectionOrder.filter(k => v.visibleSections[k]);
  };
  // Put maintenance card in the middle of the editor viewport so pinned follow
  // can adjust scroll position in both directions.
  const editorPanel = qs(doc, '.editor-panel');
  {
    const card0 = qs(doc, '.section-card[data-section="education"]');
    const er = editorPanel.getBoundingClientRect();
    const cr = card0.getBoundingClientRect();
    // Align the card header near the top of the viewport (the card is taller
    // than the panel, so centering would put its controls off-screen).
    editorPanel.scrollTop += (cr.top - er.top) - 70;
    await sleep(40);
  }
  let moved = 0;
  for (let i = 0; i < 4; i++) {
    const beforeOrder = getOrder();
    const before = beforeOrder.indexOf('education');
    if (before <= 0) break;
    const card = qs(doc, '.section-card[data-section="education"]');
    const up = [...card.querySelectorAll('button')].find(b => b.title === 'Move section up');
    assert(up, `move up button exists on iteration ${i + 1}`);
    const cardTop = card.getBoundingClientRect().top;
    const btnRect = up.getBoundingClientRect();
    const cx = btnRect.left + btnRect.width / 2;
    const cy = btnRect.top + btnRect.height / 2;
    click(up);
    await sleep(160);
    const afterOrder = getOrder();
    const after = afterOrder.indexOf('education');
    assertEqual(after, before - 1, `move ${i + 1} moves education up exactly one`);
    const domKeys = qsa(doc, '#sectionsEditor .section-card').map(c => c.dataset.section);
    assertEqual(domKeys.indexOf('education'), after, `DOM order matches after move ${i + 1}`);
    const cardAfter = qs(doc, '.section-card[data-section="education"]');
    const newTop = cardAfter.getBoundingClientRect().top;
    assert(Math.abs(newTop - cardTop) < 12, `moved card stays pinned under cursor (before top=${cardTop}, after top=${newTop})`);
    // A second physical click at the same coordinates must hit this same card's
    // move-up button, not the section that swapped into its old slot.
    const atPoint = doc.elementFromPoint(cx, cy);
    const dbg = atPoint ? `${atPoint.tagName}.${atPoint.className} title=${atPoint.title} card=${atPoint.closest('.section-card')?.dataset.section}` : 'null';
    assert(atPoint && atPoint.closest('.section-card[data-section="education"]'), `element under cursor remains the moved education card (at ${cx},${cy}: ${dbg}; cardTop ${cardTop}->${newTop})`);
    assert(atPoint.title === 'Move section up', `element under cursor is still the same move-up button (${dbg})`);
    moved++;
  }
  assert(moved >= 2, `expected at least two successful moves, got ${moved}`);

  // Also verify moving a section down twice via fresh cards.
  const orderBeforeDown = getOrder();
  const eduBefore = orderBeforeDown.indexOf('education');
  if (eduBefore >= 0 && eduBefore < orderBeforeDown.length - 1) {
    for (let i = 0; i < 2; i++) {
      const curOrder = getOrder();
      const idx = curOrder.indexOf('education');
      if (idx >= curOrder.length - 1) break;
      const card = qs(doc, '.section-card[data-section="education"]');
      const down = [...card.querySelectorAll('button')].find(b => b.title === 'Move section down');
      assert(down, `move down button exists on down iteration ${i + 1}`);
      click(down);
      await sleep(140);
      assertEqual(getOrder().indexOf('education'), idx + 1, `down move ${i + 1} moves education down exactly one`);
    }
  }
});

test('section drag-and-drop uses header handle, collapses bodies and reorders', async () => {
  const { win, doc } = await createAppFrame();
  const editor = qs(doc, '#sectionsEditor');
  const fromCard = qs(doc, '.section-card[data-section="work"]');
  const toCard = qs(doc, '.section-card[data-section="education"]');
  const fromHeader = fromCard.querySelector('.section-header');
  const workEntry = fromCard.querySelector('.entry-card');

  assertEqual(fromCard.draggable, false, 'section card body is not draggable');
  assertEqual(fromHeader.draggable, true, 'section header is draggable');
  assertEqual(workEntry.draggable, false, 'entries rely on up/down buttons, not drag');

  const dt = new win.DataTransfer();
  fromHeader.dispatchEvent(new win.DragEvent('dragstart', { bubbles: true, cancelable: true, dataTransfer: dt }));
  await sleep(80);
  assert(editor.classList.contains('section-dragging'), 'dragging a section collapses all section bodies');
  assert(fromCard.classList.contains('dragging'), 'drag source gets dragging class');

  toCard.dispatchEvent(new win.DragEvent('dragover', { bubbles: true, cancelable: true, dataTransfer: dt }));
  toCard.dispatchEvent(new win.DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: dt }));
  await sleep(180);

  const db = getStorage(win);
  const v = activeVariant(db);
  const order = v.sectionOrder.filter(k => v.visibleSections[k]);
  assert(order.indexOf('work') > order.indexOf('education'), 'work dropped onto education moves after it');
  assert(!editor.classList.contains('section-dragging'), 'drag mode collapses/cleans up after drop');
  assert(!doc.querySelector('.section-card.dragging'), 'drag source cleanup after drop');
});

test('photo-capable themes render stand-in photo blocks when image is missing', async () => {
  const { win, doc } = await createAppFrame();
  const v = activeVariant(getStorage(win));
  assert(!v.resume.basics.image, 'sample starts without a photo URL');
  const themeSel = qs(doc, '#variantTheme');

  const checkBlock = async (theme, selector, minSize) => {
    dispatchChange(themeSel, theme);
    await sleep(160);
    const el = qs(doc, selector);
    const r = el.getBoundingClientRect();
    assert(r.width >= minSize && r.height >= minSize,
      `${theme} photo placeholder should reserve space (${selector}: ${r.width}x${r.height})`);
    return r;
  };

  const swiss = await checkBlock('swiss-grid', '.pv-swiss-portrait-empty', 100);
  assert(Math.abs(swiss.width - swiss.height) < 3, `swiss photo placeholder stays square (${swiss.width}x${swiss.height})`);

  const art = await checkBlock('art-school-modern', '.pv-art-photo-placeholder', 60);
  assert(Math.abs(art.width - art.height) < 3, `art-school photo placeholder stays square (${art.width}x${art.height})`);

  for (const theme of ['sidebar', 'sidebar-photo-strip', 'sidebar-photo-full', 'executive-slate']) {
    await checkBlock(theme, '.pv-photo-placeholder', 40);
  }
});

test('line-break mode and print margin CSS are configurable and persisted', async () => {
  const { win, doc } = await createAppFrame();
  let preview = qs(doc, '#resumePreview');
  assert(preview.classList.contains('line-break-cut'), 'cut mode is the default');
  let db = getStorage(win);
  assertEqual(db.settings.lineBreakMode, 'cut', 'cut mode persisted by default');
  assertEqual(activeVariant(db).resume.meta.print.lineBreakMode, 'cut', 'meta.print carries lineBreakMode');

  const sel = qs(doc, '#lineBreakMode');
  dispatchChange(sel, 'word');
  await sleep(80);
  preview = qs(doc, '#resumePreview');
  assert(preview.classList.contains('line-break-word'), 'preview switches to whole-word class');
  db = getStorage(win);
  assertEqual(db.settings.lineBreakMode, 'word', 'word mode persisted');
  assertEqual(activeVariant(db).resume.meta.print.lineBreakMode, 'word', 'meta.print updated to word');
  const summary = qs(doc, '.pv-summary');
  assertEqual(win.getComputedStyle(summary).overflowWrap, 'normal', 'whole-word mode disables mid-word wrapping');
  assertEqual(win.getComputedStyle(summary).wordBreak, 'normal', 'whole-word mode disables word-break anywhere');

  dispatchChange(sel, 'cut');
  await sleep(80);
  preview = qs(doc, '#resumePreview');
  assert(preview.classList.contains('line-break-cut'), 'switches back to cut mode');
  db = getStorage(win);
  assertEqual(db.settings.lineBreakMode, 'cut', 'cut mode persisted again');

  const styleText = qs(doc, '#print-page-style').textContent;
  assert(/^\s*@page\s*\{[^}]*size:/.test(styleText), 'top-level @page size rule should be emitted');
  assert(/@page\s*\{[^}]*margin:\s*0/.test(styleText), 'printed page box keeps zero printer margin');
  assert(/box-decoration-break:\s*clone/.test(styleText), 'print padding is cloned on every page fragment');
  assert(/--print-pad-top:\s*14mm/.test(styleText), 'print top spacing uses the configured margin');
  assert(/padding:\s*var\(--print-pad-top\)/.test(styleText), 'preview gets internal print padding');
  let foundPageRule = false;
  for (const sheet of Array.from(doc.styleSheets)) {
    let rules;
    try { rules = sheet.cssRules; } catch { continue; }
    for (const rule of Array.from(rules || [])) {
      if (rule.type === 6) foundPageRule = true;
    }
  }
  assert(foundPageRule, 'at least one CSSPageRule exists');

  const fab = qs(doc, '#btnOpenAddSection');
  const bottom = parseFloat(win.getComputedStyle(fab).bottom);
  assert(Math.abs(bottom - 68) < 1, `FAB bottom should be 4.25rem (68px), got ${bottom}px`);
});

test('color scheme applies visible accents across every layout theme', async () => {
  const { win, doc } = await createAppFrame();
  const themeSel = qs(doc, '#variantTheme');
  const colorSel = qs(doc, '#variantColor');
  dispatchChange(colorSel, 'green');
  await sleep(60);
  const green = 'rgb(31, 106, 74)'; // #1f6a4a
  const checks = [
    ['classic', '.pv-section-title', 'color'],
    ['modern', '.pv-name', 'color'],
    ['compact', '.pv-section-title', 'color'],
    ['consultant', '.pv-section-title', 'color'],
    ['harvard', '.pv-section-title', 'color'],
    ['art-school-modern', '.pv-item-subtitle', 'color'],
    ['swiss-grid', '.pv-name', 'color'],
    ['sidebar', '.pv-side-title', 'color'],
    ['sidebar-photo-strip', '.pv-side-title', 'color'],
    ['sidebar-photo-full', '.pv-side-title', 'color'],
    ['executive-slate', '.pv-main .pv-section-title', 'color'],
    ['kendall', '.pv-header', 'backgroundColor'],
    ['stockholm', '.pv-stockholm-main .pv-section-title', 'color']
  ];
  for (const [theme, selector, prop] of checks) {
    dispatchChange(themeSel, theme);
    await sleep(90);
    const el = qs(doc, selector);
    const cs = win.getComputedStyle(el);
    assertEqual(cs[prop], green, `${theme}: ${selector} ${prop} should use the selected green accent`);
  }
});

test('work type field renders in parentheses after the job title', async () => {
  const { win, doc } = await createAppFrame();
  const workCard = qs(doc, '.section-card[data-section="work"]');
  const typeInput = workCard.querySelector('input[placeholder="e.g. full-time, contract, freelance, internship"]');
  assert(typeInput, 'work type input exists');

  dispatchInput(typeInput, 'Contract');
  await waitFor(() => {
    const db = getStorage(win);
    return activeVariant(db).resume.work[0].type === 'Contract';
  }, { label: 'work type persisted' });

  let typeEl = qs(doc, '[data-preview-section="work"] .pv-item .pv-work-type');
  assertEqual(typeEl.textContent.trim(), '(Contract)', 'work type rendered in brackets');
  let titleText = qs(doc, '[data-preview-section="work"] .pv-item .pv-item-title').textContent.replace(/\s+/g, ' ').trim();
  assertIncludes(titleText, 'Senior Product Designer (Contract)', 'job title includes type suffix');

  dispatchChange(qs(doc, '#variantTheme'), 'swiss-grid');
  await sleep(120);
  typeEl = qs(doc, '.pv-swiss-main .pv-work-type');
  assertEqual(typeEl.textContent.trim(), '(Contract)', 'work type renders in Swiss Grid too');
  assertIncludes(qs(doc, '.pv-swiss-main .pv-swiss-entry-title').textContent, 'Senior Product Designer (Contract)', 'Swiss title includes type suffix');
});

test('Stockholm theme: masthead, wide main column, quiet right rail and placement', async () => {
  const { win, doc } = await createAppFrame();
  dispatchChange(qs(doc, '#variantTheme'), 'stockholm');
  await sleep(160);
  const preview = qs(doc, '#resumePreview');
  assert(preview.classList.contains('theme-stockholm'), 'preview has theme-stockholm');
  qs(doc, '.pv-stockholm-header');
  qs(doc, '.pv-stockholm-layout');
  qs(doc, '.pv-stockholm-main');
  qs(doc, '.pv-stockholm-rail');
  assertIncludes(qs(doc, '.pv-stockholm-header').textContent, 'Jordan Lee', 'masthead shows name');
  assertIncludes(qs(doc, '.pv-stockholm-header').textContent, 'jordan.lee@example.com', 'masthead shows contact details');
  assertIncludes(qs(doc, '.pv-stockholm-main').textContent, 'Northstar Labs', 'wide column shows experience');
  assert(!qs(doc, '.pv-stockholm-main').querySelector('[data-preview-section="skills"]'), 'skills start in the rail');
  assert(qs(doc, '.pv-stockholm-rail [data-preview-section="skills"]'), 'skills rendered in right rail');
  assert(qs(doc, '.pv-stockholm-rail [data-preview-section="languages"]'), 'languages rendered in right rail');
  assert(qs(doc, '.pv-stockholm-rail .pv-stockholm-skill'), 'rail skills use Stockholm skill markup');
  assert(qs(doc, '.pv-stockholm-main .pv-stockholm-item'), 'main entries use Stockholm entry markup');

  const skillsCard = qs(doc, '.section-card[data-section="skills"]');
  const placeBtn = skillsCard.querySelector('button[data-action="placement"]');
  assert(placeBtn, 'placement button available for Stockholm');
  assertIncludes(placeBtn.textContent, 'Main', 'skills starts in rail');
  click(placeBtn);
  await sleep(140);
  assert(qs(doc, '.pv-stockholm-main [data-preview-section="skills"]'), 'skills can move to main column');
  assert(!qs(doc, '.pv-stockholm-rail').querySelector('[data-preview-section="skills"]'), 'skills removed from rail');
  // sample has no photo URL -> no broken/empty photo element
  assert(!doc.querySelector('.pv-stockholm-photo'), 'no photo element when basics.image is empty');
});

test('security: malicious imported resume content is escaped and inert', async () => {
  const { win, doc } = await createAppFrame();
  installConsoleCapture(win);
  const evilId = "x');window.__xssId=1;//";
  const payload = JSON.parse(JSON.stringify({
    __proto__: { polluted: true },
    basics: {
      name: '<img src=x onerror="window.__xssName=1">',
      label: '<script>window.__xssLabel=1</script>',
      email: 'x@example.com',
      url: 'javascript:window.__xssUrl=1',
      image: 'javascript:window.__xssImage=1',
      summary: '<img src=x onerror="window.__xssSummary=1">'
    },
    work: [{
      name: '<img src=x onerror="window.__xssWork=1">',
      position: '<b onmouseover="window.__xssPos=1">Dev</b>',
      url: 'javascript:window.__xssWorkUrl=1',
      summary: '<img src=x onerror="window.__xssWorkSummary=1">',
      highlights: ['<script>window.__xssHighlight=1</script>']
    }],
    skills: [{ name: '<img src=x onerror="window.__xssSkill=1">', keywords: ['<svg onload="window.__xssKw=1">'] }],
    custom: {
      cvEditor: {
        version: 1,
        customSections: [{
          id: evilId,
          name: '<img src=x onerror="window.__xssCustomName=1">',
          contentType: 'text',
          visible: true,
          items: { text: '<img src=x onerror="window.__xssText=1">' }
        }],
        sectionOrder: ['basics', 'work', 'skills', 'cs:' + evilId],
        visibleSections: { basics: true, work: true, skills: true, ['cs:' + evilId]: true }
      }
    }
  }));
  payload.__proto__ = { polluted: true };
  await importJsonViaInput(doc, payload);
  await sleep(120);

  for (const k of ['xssName','xssLabel','xssUrl','xssImage','xssSummary','xssWork','xssPos','xssWorkUrl','xssWorkSummary','xssHighlight','xssSkill','xssKw','xssCustomName','xssText','xssId']) {
    assert(win['__' + k] === undefined, `no script execution flag ${k}`);
  }
  assert(Object.prototype.polluted === undefined && win.Object.prototype.polluted === undefined, 'prototype not polluted');
  const preview = qs(doc, '#resumePreview');
  assertEqual(preview.querySelectorAll('[onclick], [onerror], [onload], [onmouseover]').length, 0, 'no inline handlers in rendered preview');
  assertEqual(preview.querySelectorAll('script, iframe, object, embed').length, 0, 'no executable elements in preview');
  assertEqual(preview.querySelectorAll('img[src="x"]').length, 0, 'no injected img[src=x]');
  assertEqual(preview.querySelectorAll('img').length, 0, 'invalid javascript: image is rejected');
  assertEqual(preview.querySelectorAll('a[href^="javascript:"]').length, 0, 'javascript: links are not emitted');
  assert(preview.textContent.includes('<img src=x onerror='), 'malicious field is rendered as plain text');
  assert(preview.textContent.includes('<script>window.__xssLabel=1</script>'), 'malicious label is rendered as plain text');

  // Clicking a preview section still jumps to the editor via delegated handling.
  const workSection = preview.querySelector('[data-preview-section="work"]');
  click(workSection);
  await sleep(50);
  assert(doc.querySelector('.section-card[data-section="work"]').style.boxShadow !== '', 'preview click still jumps to editor');
  const errs = getConsoleErrors(win).filter(e => !/favicon|Could not save/i.test(e));
  assertEqual(errs.length, 0, 'no console errors from malicious import');
});

test('security: valid raster image URL is allowed and unsafe schemes become placeholder', async () => {
  const { win, doc } = await createAppFrame();
  const themeSel = qs(doc, '#variantTheme');
  dispatchChange(themeSel, 'swiss-grid');
  await sleep(120);
  assert(qs(doc, '.pv-swiss-portrait-empty'), 'swiss starts with stand-in');

  // Import a resume with a safe data:image/png URL.
  const validPng = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAFgwJ/lK3q6wAAAABJRU5ErkJggg==';
  await importJsonViaInput(doc, { meta: { theme: 'swiss-grid' }, basics: { name: 'Photo Test', image: validPng }, work: [], education: [], skills: [], languages: [] });
  await sleep(120);
  const img = qs(doc, '.pv-swiss-portrait');
  assertEqual(img.tagName, 'IMG', 'safe data image renders as img');
  assert(img.getAttribute('src').startsWith('data:image/png;base64,'), 'data image src preserved');

  // Import a resume with an unsafe image scheme -> placeholder, no img element.
  await importJsonViaInput(doc, { meta: { theme: 'swiss-grid' }, basics: { name: 'Photo Test', image: 'javascript:alert(1),' }, work: [], education: [], skills: [], languages: [] });
  await sleep(120);
  assert(qs(doc, '.pv-swiss-portrait-empty'), 'unsafe image URL falls back to stand-in');
  assertEqual(qs(doc, '#resumePreview').querySelectorAll('.pv-swiss-portrait-empty').length, 1, 'placeholder rendered');
  assertEqual(qs(doc, '#resumePreview').querySelectorAll('img').length, 0, 'unsafe image not emitted');
});

test('security: storage quota failure is handled without breaking the editor', async () => {
  const { win, doc } = await createAppFrame();
  installConsoleCapture(win);
  const originalSetItem = win.Storage.prototype.setItem;
  win.Storage.prototype.setItem = function () { throw new win.DOMException('QuotaExceededError', 'QuotaExceededError'); };
  try {
    dispatchInput(qs(doc, '#variantTarget'), 'Quota Test');
    await sleep(350);
    const status = qs(doc, '#saveStatus');
    assertIncludes(status.textContent, 'Save failed', 'save status communicates failure');
    // app still responds to edits
    dispatchInput(qs(doc, '#variantTarget'), 'Quota Test 2');
    assertEqual(qs(doc, '#variantTarget').value, 'Quota Test 2', 'editor remains interactive after failed save');
  } finally {
    win.Storage.prototype.setItem = originalSetItem;
  }
});

async function runAll() {
  const results = { tests: [], passed: 0, failed: 0, consoleErrors: [], startedAt: new Date().toISOString() };
  const only = new URLSearchParams(location.search).get('only');
  const selected = only ? tests.filter(t => t.name.includes(only)) : tests;
  log(`Running ${selected.length} test(s)...`);
  for (const t of selected) {
    const start = performance.now();
    try {
      await t.fn();
      const durationMs = Math.round(performance.now() - start);
      results.tests.push({ name: t.name, pass: true, durationMs });
      results.passed++;
      log(`PASS  ${t.name} (${durationMs}ms)`, 'pass');
    } catch (e) {
      const durationMs = Math.round(performance.now() - start);
      const err = e && e.stack ? String(e.stack) : String(e);
      results.tests.push({ name: t.name, pass: false, durationMs, error: String(e && e.message || e), stack: err });
      results.failed++;
      log(`FAIL  ${t.name} (${durationMs}ms)\n  ${err}`, 'fail');
    } finally {
      // cleanup iframe between tests
      try { await cleanupFrame(); } catch {}
    }
  }
  results.finishedAt = new Date().toISOString();
  statusEl.textContent = `Done: ${results.passed} passed, ${results.failed} failed`;
  statusEl.className = results.failed ? 'fail' : 'pass';
  log(`\nTotal: ${results.tests.length}  Passed: ${results.passed}  Failed: ${results.failed}`);
  // expose for debugging
  window.__cvTestResults = results;

  // Post results to runner server
  try {
    await fetch('/__test_results__', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(results),
    });
  } catch (e) {
    log('Failed to POST results: ' + e, 'fail');
  }
  return results;
}

const autorun = new URLSearchParams(location.search).get('autorun');
if (autorun === '1') {
  runAll().catch(e => {
    statusEl.textContent = 'Harness error: ' + e.message;
    statusEl.className = 'fail';
    log('Harness error: ' + (e.stack || e), 'fail');
    fetch('/__test_results__', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ _parseError: String(e), tests: [], passed: 0, failed: 1 }) }).catch(() => {});
  });
} else {
  statusEl.textContent = 'Ready. Add ?autorun=1 to run automatically.';
  window.runAll = runAll;
}
