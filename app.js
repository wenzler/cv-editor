/**
 * Local-first JSON Resume editor.
 * - Multiple CV variants (role/language versions) stored in localStorage
 * - Schema-driven section/field definitions covering JSON Resume sections
 * - Drag-and-drop reorder for sections and entries
 * - Import/export single resume.json or full local DB backup
 * - Live preview with theme + print/PDF via browser
 */
(function () {
  'use strict';

  const STORAGE_KEY = 'cv-editor-db-v2';

  // Layout themes (one CSS file each in ./themes). Keep in sync with index.html.
  const THEME_IDS = [
    'classic', 'modern', 'compact', 'consultant', 'harvard', 'kendall',
    'sidebar', 'sidebar-photo-strip', 'sidebar-photo-full', 'executive-slate',
    'art-school-modern', 'swiss-grid', 'stockholm'
  ];
  const SIDEBAR_THEMES = ['sidebar', 'sidebar-photo-strip', 'sidebar-photo-full', 'executive-slate'];
  // Set while building the preview so section renderers can emit theme-specific
  // DOM (used by swiss-grid for its two-column timeline entries).
  let renderLayoutTheme = '';

  // ---------- Utilities ----------
  const uid = () => (globalThis.crypto && crypto.randomUUID ? crypto.randomUUID() : 'id-' + Math.random().toString(36).slice(2) + Date.now().toString(36));
  const $ = (id) => document.getElementById(id);
  const clone = (v) => structuredClone(v);
  const debounce = (fn, ms) => { let t; return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); }; };

  // Drag-and-drop auto-scroll: native browser edge scrolling is very slow, so
  // scroll the editor panel ourselves while the pointer is near its edges.
  let dragScrollActive = false;
  let dragPointerY = 0;
  let dragScrollRaf = 0;
  function dragAutoScrollTick() {
    if (!dragScrollActive) return;
    const panel = document.querySelector('.editor-panel');
    if (panel) {
      const rect = panel.getBoundingClientRect();
      const edge = 80;
      let delta = 0;
      if (dragPointerY < rect.top + edge) delta = -Math.ceil((rect.top + edge - dragPointerY) / 4);
      else if (dragPointerY > rect.bottom - edge) delta = Math.ceil((dragPointerY - (rect.bottom - edge)) / 4);
      if (delta) panel.scrollTop += Math.max(-28, Math.min(28, delta));
    }
    dragScrollRaf = requestAnimationFrame(dragAutoScrollTick);
  }
  function startDragAutoScroll() {
    if (dragScrollActive) return;
    dragScrollActive = true;
    dragScrollRaf = requestAnimationFrame(dragAutoScrollTick);
  }
  function stopDragAutoScroll() {
    dragScrollActive = false;
    if (dragScrollRaf) cancelAnimationFrame(dragScrollRaf);
    dragScrollRaf = 0;
    document.getElementById('sectionsEditor')?.classList.remove('section-dragging');
  }
  const isObj = (v) => v && typeof v === 'object' && !Array.isArray(v);
  const emptyToUndef = (s) => (s && String(s).trim() ? String(s) : '');
  const nonEmpty = (s) => String(s || '').trim();
  const hasValue = (v) => {
    if (v == null) return false;
    if (typeof v === 'string') return v.trim().length > 0;
    if (typeof v === 'number' || typeof v === 'boolean') return true;
    if (Array.isArray(v)) return v.some(hasValue);
    if (isObj(v)) return Object.values(v).some(hasValue);
    return false;
  };

  // Headless render mode: scripts/render-pdf.mjs injects window.__CV_RENDER__
  // before app.js. It reuses this exact renderer but never touches localStorage.
  const RENDER_INPUT = isObj(globalThis.__CV_RENDER__) ? globalThis.__CV_RENDER__ : null;
  const IS_RENDER_MODE = !!RENDER_INPUT;

  function downloadJson(filename, data) {
    const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  function formatDateRange(start, end) {
    const s = nonEmpty(start);
    const e = nonEmpty(end);
    if (!s && !e) return '';
    if (s && !e) return `${s} – Present`;
    if (!s && e) return e;
    return `${s} – ${e}`;
  }

  function escapeHtml(str) {
    return String(str ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function nl2br(str) {
    return escapeHtml(str).replace(/\n/g, '<br>');
  }

  function externalHref(url) {
    const u = nonEmpty(url).replace(/[\u0000-\u001F\u007F]+/g, '');
    if (!u) return '';
    if (/^(https?:|mailto:|tel:)/i.test(u)) return u;
    return 'https://' + u.replace(/^\/+/, '');
  }

  // Only allow ordinary image URLs (http/https, relative paths or raster data
  // URIs). This prevents javascript:/data:text/html etc. from reaching <img src>.
  function safeImageSrc(url) {
    const u = nonEmpty(url).replace(/[\u0000-\u001F\u007F]+/g, '');
    if (!u) return '';
    if (/^https?:\/\//i.test(u)) return u;
    if (/^data:image\/(png|jpe?g|gif|webp|avif);base64,[a-z0-9+/=\s]+$/i.test(u)) return u;
    if (/^[a-z0-9._~%!$&'()*+,;=:@\/-]+$/i.test(u) && !/^[a-z][a-z0-9+.-]*:/i.test(u)) return u;
    return '';
  }

  // ---------- Schema / section definitions ----------
  // Covers JSON Resume schema sections & common fields.
  // Unknown fields from imported JSON are preserved during round-trip.
  const SECTION_DEFS = [
    {
      key: 'basics',
      label: 'Basics',
      type: 'object',
      description: 'Name, contact details, summary, location and profiles.',
      fields: [
        { key: 'name', label: 'Name', type: 'text', placeholder: 'Full name' },
        { key: 'label', label: 'Professional title', type: 'text', placeholder: 'e.g. Software Engineer' },
        { key: 'image', label: 'Photo URL', type: 'text', placeholder: 'https://...' },
        { key: 'email', label: 'Email', type: 'text', placeholder: 'you@example.com' },
        { key: 'phone', label: 'Phone', type: 'text', placeholder: '+1 555 000 0000' },
        { key: 'url', label: 'Website', type: 'text', placeholder: 'https://example.com' },
        { key: 'summary', label: 'Summary', type: 'textarea', placeholder: 'A short professional summary...' },
        { key: 'location', label: 'Location', type: 'object', fields: [
          { key: 'address', label: 'Address', type: 'textarea', placeholder: 'Street address' },
          { key: 'postalCode', label: 'Postal code', type: 'text' },
          { key: 'city', label: 'City', type: 'text' },
          { key: 'countryCode', label: 'Country code', type: 'text', placeholder: 'e.g. US' },
          { key: 'region', label: 'Region / State', type: 'text' },
        ]},
        { key: 'profiles', label: 'Profiles', type: 'array', itemLabel: 'Profile', itemFields: [
          { key: 'network', label: 'Network', type: 'text', placeholder: 'e.g. LinkedIn' },
          { key: 'username', label: 'Username', type: 'text' },
          { key: 'url', label: 'URL', type: 'text', placeholder: 'https://...' },
        ]}
      ]
    },
    {
      key: 'work',
      label: 'Work',
      type: 'array',
      description: 'Work experience.',
      itemLabel: 'Position',
      itemFields: [
        { key: 'name', label: 'Company / organization', type: 'text' },
        { key: 'location', label: 'Location', type: 'text', placeholder: 'e.g. Berlin, DE' },
        { key: 'description', label: 'Description', type: 'text', placeholder: 'e.g. A fintech startup' },
        { key: 'position', label: 'Position', type: 'text' },
        { key: 'type', label: 'Work type', type: 'text', placeholder: 'e.g. full-time, contract, freelance, internship' },
        { key: 'url', label: 'Company URL', type: 'text', placeholder: 'https://...' },
        { key: 'startDate', label: 'Start date', type: 'text', placeholder: 'YYYY-MM' },
        { key: 'endDate', label: 'End date', type: 'text', placeholder: 'YYYY-MM or leave empty' },
        { key: 'summary', label: 'Summary', type: 'textarea' },
        { key: 'highlights', label: 'Highlights', type: 'stringList', placeholder: 'An accomplishment or responsibility...' },
      ]
    },
    {
      key: 'volunteer',
      label: 'Volunteer',
      type: 'array',
      description: 'Volunteer work.',
      itemLabel: 'Role',
      itemFields: [
        { key: 'organization', label: 'Organization', type: 'text' },
        { key: 'position', label: 'Position', type: 'text' },
        { key: 'url', label: 'URL', type: 'text', placeholder: 'https://...' },
        { key: 'startDate', label: 'Start date', type: 'text', placeholder: 'YYYY-MM' },
        { key: 'endDate', label: 'End date', type: 'text', placeholder: 'YYYY-MM' },
        { key: 'summary', label: 'Summary', type: 'textarea' },
        { key: 'highlights', label: 'Highlights', type: 'stringList', placeholder: 'A highlight...' },
      ]
    },
    {
      key: 'education',
      label: 'Education',
      type: 'array',
      description: 'Education history.',
      itemLabel: 'Education',
      itemFields: [
        { key: 'institution', label: 'Institution', type: 'text' },
        { key: 'url', label: 'Institution URL', type: 'text', placeholder: 'https://...' },
        { key: 'area', label: 'Area of study', type: 'text', placeholder: 'e.g. Computer Science' },
        { key: 'studyType', label: 'Degree / study type', type: 'text', placeholder: 'e.g. Bachelor' },
        { key: 'startDate', label: 'Start date', type: 'text', placeholder: 'YYYY-MM' },
        { key: 'endDate', label: 'End date', type: 'text', placeholder: 'YYYY-MM' },
        { key: 'score', label: 'Score / GPA', type: 'text' },
        { key: 'summary', label: 'Summary / notes', type: 'textarea', placeholder: 'Thesis topic, honours, comments or other context...' },
        { key: 'courses', label: 'Courses', type: 'stringList', placeholder: 'Course name...' },
      ]
    },
    {
      key: 'awards',
      label: 'Awards',
      type: 'array',
      description: 'Awards and recognitions.',
      itemLabel: 'Award',
      itemFields: [
        { key: 'title', label: 'Title', type: 'text' },
        { key: 'date', label: 'Date', type: 'text', placeholder: 'YYYY-MM-DD' },
        { key: 'awarder', label: 'Awarder', type: 'text' },
        { key: 'summary', label: 'Summary', type: 'textarea' },
      ]
    },
    {
      key: 'certificates',
      label: 'Certificates',
      type: 'array',
      description: 'Certificates.',
      itemLabel: 'Certificate',
      itemFields: [
        { key: 'name', label: 'Name', type: 'text' },
        { key: 'date', label: 'Date', type: 'text', placeholder: 'YYYY-MM-DD' },
        { key: 'expiryDate', label: 'Expiry date', type: 'text', placeholder: 'YYYY-MM-DD (optional)' },
        { key: 'issuer', label: 'Issuer', type: 'text' },
        { key: 'credentialId', label: 'Credential ID / number', type: 'text', placeholder: 'e.g. licence or certification ID' },
        { key: 'url', label: 'URL', type: 'text', placeholder: 'https://...' },
        { key: 'summary', label: 'Summary / notes', type: 'textarea', placeholder: 'What the certificate covers or other notes...' },
      ]
    },
    {
      key: 'publications',
      label: 'Publications',
      type: 'array',
      description: 'Publications.',
      itemLabel: 'Publication',
      itemFields: [
        { key: 'name', label: 'Name', type: 'text' },
        { key: 'publisher', label: 'Publisher', type: 'text' },
        { key: 'releaseDate', label: 'Release date', type: 'text', placeholder: 'YYYY-MM-DD' },
        { key: 'url', label: 'URL', type: 'text', placeholder: 'https://...' },
        { key: 'summary', label: 'Summary', type: 'textarea' },
      ]
    },
    {
      key: 'skills',
      label: 'Skills',
      type: 'array',
      description: 'Skills and keywords.',
      itemLabel: 'Skill',
      itemFields: [
        { key: 'name', label: 'Name', type: 'text', placeholder: 'e.g. Web Development' },
        { key: 'level', label: 'Level', type: 'text', placeholder: 'e.g. Master' },
        { key: 'keywords', label: 'Keywords', type: 'stringList', placeholder: 'e.g. HTML' },
      ]
    },
    {
      key: 'languages',
      label: 'Languages',
      type: 'array',
      description: 'Languages you speak.',
      itemLabel: 'Language',
      itemFields: [
        { key: 'language', label: 'Language', type: 'text', placeholder: 'e.g. English' },
        { key: 'fluency', label: 'Fluency', type: 'text', placeholder: 'e.g. Native speaker' },
      ]
    },
    {
      key: 'interests',
      label: 'Interests',
      type: 'array',
      description: 'Interests and hobbies.',
      itemLabel: 'Interest',
      itemFields: [
        { key: 'name', label: 'Name', type: 'text', placeholder: 'e.g. Photography' },
        { key: 'keywords', label: 'Keywords', type: 'stringList', placeholder: 'e.g. Landscapes' },
      ]
    },
    {
      key: 'references',
      label: 'References',
      type: 'array',
      description: 'References.',
      itemLabel: 'Reference',
      itemFields: [
        { key: 'name', label: 'Name', type: 'text' },
        { key: 'reference', label: 'Reference', type: 'textarea', placeholder: 'What this person said / contact note...' },
      ]
    },
    {
      key: 'projects',
      label: 'Projects',
      type: 'array',
      description: 'Projects.',
      itemLabel: 'Project',
      itemFields: [
        { key: 'name', label: 'Name', type: 'text' },
        { key: 'description', label: 'Description', type: 'textarea' },
        { key: 'url', label: 'URL', type: 'text', placeholder: 'https://...' },
        { key: 'startDate', label: 'Start date', type: 'text', placeholder: 'YYYY-MM' },
        { key: 'endDate', label: 'End date', type: 'text', placeholder: 'YYYY-MM' },
        { key: 'type', label: 'Type', type: 'text', placeholder: 'e.g. application, volunteering' },
        { key: 'entity', label: 'Entity / company', type: 'text' },
        { key: 'roles', label: 'Roles', type: 'stringList', placeholder: 'Role...' },
        { key: 'highlights', label: 'Highlights', type: 'stringList', placeholder: 'Highlight...' },
        { key: 'keywords', label: 'Keywords', type: 'stringList', placeholder: 'Keyword / tech...' },
      ]
    },
    {
      key: 'meta',
      label: 'Meta',
      type: 'object',
      description: 'Metadata (schema version, language, last modified, canonical URL).',
      fields: [
        { key: 'canonical', label: 'Canonical URL', type: 'text', placeholder: 'https://...' },
        { key: 'version', label: 'Version', type: 'text', placeholder: 'e.g. v1.0.0' },
        { key: 'lastModified', label: 'Last modified', type: 'text', placeholder: 'YYYY-MM-DDThh:mm:ss' },
        { key: 'language', label: 'Language tag (BCP47)', type: 'text', placeholder: 'e.g. en, fr' },
      ]
    }
  ];

  const SECTION_BY_KEY = Object.fromEntries(SECTION_DEFS.map(s => [s.key, s]));
  const SECTION_ORDER_DEFAULT = SECTION_DEFS.map(s => s.key);

  // ---------- Data model ----------
  function emptyResume() {
    return {
      $schema: 'https://raw.githubusercontent.com/jsonresume/resume-schema/v1.0.0/schema.json',
      basics: {
        name: '',
        label: '',
        image: '',
        email: '',
        phone: '',
        url: '',
        summary: '',
        location: { address: '', postalCode: '', city: '', countryCode: '', region: '' },
        profiles: []
      },
      work: [],
      volunteer: [],
      education: [],
      awards: [],
      certificates: [],
      publications: [],
      skills: [],
      languages: [],
      interests: [],
      references: [],
      projects: [],
      meta: { canonical: '', version: '', lastModified: '', language: 'en' }
    };
  }

  function sampleResume() {
    return {
      $schema: 'https://raw.githubusercontent.com/jsonresume/resume-schema/v1.0.0/schema.json',
      basics: {
        name: 'Jordan Lee',
        label: 'Product Designer',
        image: '',
        email: 'jordan.lee@example.com',
        phone: '+1 555 010 2345',
        url: 'https://jordanlee.example',
        summary: 'Product designer focused on clear, practical interfaces. I turn complex requirements into usable workflows and ship polished, accessible products.',
        location: { address: '', postalCode: '', city: 'Berlin', countryCode: 'DE', region: '' },
        profiles: [
          { network: 'LinkedIn', username: 'jordanlee', url: 'https://www.linkedin.com/in/jordanlee' },
          { network: 'GitHub', username: 'jordanlee', url: 'https://github.com/jordanlee' }
        ]
      },
      work: [
        {
          name: 'Northstar Labs',
          position: 'Senior Product Designer',
          url: 'https://northstar.example',
          startDate: '2022-06',
          endDate: '',
          summary: 'Lead design for a B2B analytics product used by operations teams.',
          highlights: [
            'Redesigned onboarding, reducing time-to-first-value by 35%.',
            'Built a reusable design system used across 4 product areas.'
          ]
        },
        {
          name: 'Studio Mint',
          position: 'Product Designer',
          url: '',
          startDate: '2019-03',
          endDate: '2022-05',
          summary: 'Designed web and mobile features for client products.',
          highlights: ['Ran discovery workshops and usability tests with customers.']
        }
      ],
      volunteer: [],
      education: [
        {
          institution: 'Example University',
          url: '',
          area: 'Human-Computer Interaction',
          studyType: 'B.Sc.',
          startDate: '2015-09',
          endDate: '2018-07',
          score: '',
          courses: ['Interaction Design', 'User Research']
        }
      ],
      awards: [],
      certificates: [],
      publications: [],
      skills: [
        { name: 'Design', level: 'Advanced', keywords: ['UI design', 'Prototyping', 'Design systems', 'Accessibility'] },
        { name: 'Research', level: 'Advanced', keywords: ['User interviews', 'Usability testing'] }
      ],
      languages: [
        { language: 'English', fluency: 'Native speaker' },
        { language: 'German', fluency: 'Professional working proficiency' }
      ],
      interests: [],
      references: [],
      projects: [
        {
          name: 'Open CV Editor',
          description: 'A local-first editor for structured, machine-readable CVs.',
          url: 'https://example.com/project',
          startDate: '2026-01',
          endDate: '',
          type: 'application',
          entity: 'Personal',
          roles: ['Designer', 'Developer'],
          highlights: ['Works fully offline and exports standard JSON Resume.'],
          keywords: ['JavaScript', 'JSON Resume']
        }
      ],
      meta: { canonical: '', version: 'v1.0.0', lastModified: '', language: 'en' }
    };
  }

  function defaultVariant() {
    const r = sampleResume();
    const now = new Date().toISOString().slice(0,19);
    r.meta = { ...(r.meta||{}), version: '1.0.0', lastModified: now, language: r.meta?.language || 'en' };
    return {
      id: uid(),
      target: 'General CV',
      language: 'en',
      theme: 'classic',
      color: 'blue',
      photoShape: 'round',
      sectionOrder: [...SECTION_ORDER_DEFAULT],
      visibleSections: { basics: true, work: true, education: true, skills: true, languages: true, projects: true },
      customSections: [], // {id,name,contentType,visible}
      resume: r
    };
  }

  function defaultDb() {
    const v = defaultVariant();
    return { format: 'cv-editor-db', version: 1, activeId: v.id, variants: [v], settings: { paperSize: 'a4', showPageBreaks: true, printMarginMm: 14, pageBreakLines: 0, lineBreakMode: 'cut' } };
  }

  function normalizeResume(resume) {
    // Merge onto an empty resume so all standard sections exist, but preserve unknown top-level fields.
    const base = emptyResume();
    const src = isObj(resume) ? resume : {};
    const out = { ...src, ...base, ...src };
    // Deep-merge known object sections
    out.basics = { ...base.basics, ...(isObj(src.basics) ? src.basics : {}) };
    out.basics.location = { ...base.basics.location, ...(isObj(src.basics?.location) ? src.basics.location : {}) };
    out.basics.profiles = Array.isArray(src.basics?.profiles) ? src.basics.profiles : [];
    out.meta = { ...base.meta, ...(isObj(src.meta) ? src.meta : {}) };
    // preserve extension containers
    out.custom = isObj(src.custom) ? { ...src.custom } : (isObj(out.custom) ? out.custom : undefined);
    for (const def of SECTION_DEFS) {
      if (def.type === 'array') out[def.key] = Array.isArray(src[def.key]) ? src[def.key] : [];
    }
    if (!out.$schema) out.$schema = base.$schema;
    return out;
  }

  const COLOR_IDS = ['blue', 'slate', 'mono', 'green', 'burgundy'];
  const RAIL_THEMES = new Set([...SIDEBAR_THEMES, 'kendall', 'swiss-grid', 'stockholm']);
  const SWISS_SIDEBAR_TYPES = ['languages', 'skills', 'interests'];
  const SIDEBAR_DEFAULT_KEYS = ['skills', 'languages', 'interests', 'certificates', 'awards', 'references'];

  function normalizeThemeId(theme) {
    if (typeof theme !== 'string') return '';
    const id = theme.trim().replace(/^jsonresume-theme-/, '');
    return THEME_IDS.includes(id) ? id : '';
  }

  function normalizeColor(color) {
    return COLOR_IDS.includes(color) ? color : '';
  }

  function normalizePhotoShape(shape) {
    return shape === 'square' || shape === 'round' ? shape : '';
  }

  // Layout placement is metadata on the resume: theme defaults apply unless
  // resume.meta.sectionPlacements explicitly tags a section as main/sidebar.
  function defaultSectionPlacement(v, key) {
    const theme = v?.theme || 'classic';
    if (theme === 'swiss-grid') {
      if (SWISS_SIDEBAR_TYPES.includes(key)) return 'sidebar';
      if (key.startsWith('cs:')) {
        const cs = getCustomSectionByKey(v, key);
        if (cs && SWISS_SIDEBAR_TYPES.includes(cs.contentType)) return 'sidebar';
      }
      return 'main';
    }
    if (SIDEBAR_THEMES.includes(theme)) {
      if (SIDEBAR_DEFAULT_KEYS.includes(key)) return 'sidebar';
      if (theme === 'executive-slate' && key === 'education') return 'sidebar';
      return 'main';
    }
    if (theme === 'kendall') {
      return SIDEBAR_DEFAULT_KEYS.includes(key) ? 'sidebar' : 'main';
    }
    if (theme === 'stockholm') {
      if (['skills', 'languages', 'interests'].includes(key)) return 'sidebar';
      if (key.startsWith('cs:')) {
        const cs = getCustomSectionByKey(v, key);
        if (cs && ['skills', 'languages', 'interests'].includes(cs.contentType)) return 'sidebar';
      }
      return 'main';
    }
    return 'main';
  }

  function getSectionPlacement(v, key) {
    const placements = v?.resume?.meta?.sectionPlacements;
    if (isObj(placements) && (placements[key] === 'sidebar' || placements[key] === 'main')) {
      return placements[key];
    }
    return defaultSectionPlacement(v, key);
  }

  function setSectionPlacement(v, key, placement) {
    v.resume = isObj(v.resume) ? v.resume : {};
    v.resume.meta = isObj(v.resume.meta) ? v.resume.meta : {};
    if (!isObj(v.resume.meta.sectionPlacements)) v.resume.meta.sectionPlacements = {};
    v.resume.meta.sectionPlacements[key] = placement === 'sidebar' ? 'sidebar' : 'main';
  }

  // Layout/theme/print choices travel inside resume.meta so a single resume.json
  // can restore the presentation as well as the resume data.
  function syncResumeMetaFields(v) {
    if (!v || !isObj(v.resume)) return;
    v.resume.meta = isObj(v.resume.meta) ? v.resume.meta : {};
    const meta = v.resume.meta;
    meta.theme = THEME_IDS.includes(v.theme) ? v.theme : 'classic';
    meta.color = COLOR_IDS.includes(v.color) ? v.color : 'blue';
    meta.photoShape = normalizePhotoShape(v.photoShape) || 'round';
    if (isObj(db?.settings)) {
      meta.print = {
        paper: db.settings.paperSize === 'letter' ? 'letter' : 'a4',
        marginMm: Number.isFinite(Number(db.settings.printMarginMm)) ? Math.max(0, Number(db.settings.printMarginMm)) : 14,
        pageBreakLines: Number.isFinite(Number(db.settings.pageBreakLines)) ? Number(db.settings.pageBreakLines) : 0,
        lineBreakMode: db.settings.lineBreakMode === 'word' ? 'word' : 'cut'
      };
    }
  }

  function normalizeVariant(v, fallbackName) {
    const base = defaultVariant();
    const src = isObj(v) ? v : {};
    const resume = normalizeResume(src.resume || (src.basics || src.work || src.education ? src : base.resume));
    resume.meta = isObj(resume.meta) ? resume.meta : {};
    const resumeCustom = isObj(resume.custom?.cvEditor) ? resume.custom.cvEditor : null;

    const theme = normalizeThemeId(src.theme) || normalizeThemeId(resume.meta.theme) || 'classic';
    const color = normalizeColor(src.color) || normalizeColor(resume.meta.color) || 'blue';
    const photoShape = normalizePhotoShape(src.photoShape) || normalizePhotoShape(resume.meta.photoShape) || 'round';

    // Placements: new home is resume.meta.sectionPlacements. Migrate the old
    // variant-only layout.swissGrid.railKeys metadata when present.
    if (!isObj(resume.meta.sectionPlacements)) resume.meta.sectionPlacements = {};
    const oldRailKeys = isObj(src.layout?.swissGrid) && Array.isArray(src.layout.swissGrid.railKeys)
      ? src.layout.swissGrid.railKeys : null;
    if (oldRailKeys && Object.keys(resume.meta.sectionPlacements).length === 0) {
      for (const key of SWISS_SIDEBAR_TYPES) {
        resume.meta.sectionPlacements[key] = oldRailKeys.includes(key) ? 'sidebar' : 'main';
      }
    }
    for (const [key, val] of Object.entries(resume.meta.sectionPlacements)) {
      if (val !== 'main' && val !== 'sidebar') delete resume.meta.sectionPlacements[key];
    }

    const orderRaw = (Array.isArray(src.sectionOrder) && src.sectionOrder.length)
      ? src.sectionOrder
      : ((Array.isArray(resumeCustom?.sectionOrder) && resumeCustom.sectionOrder.length)
        ? resumeCustom.sectionOrder
        : [...SECTION_ORDER_DEFAULT]);
    // keep known section keys and custom section ids (cs:...)
    const order = [];
    for (const k of orderRaw) {
      if (SECTION_BY_KEY[k] || (typeof k === 'string' && k.startsWith('cs:'))) order.push(k);
    }
    for (const k of SECTION_ORDER_DEFAULT) if (!order.includes(k)) order.push(k);

    const visibleSource = isObj(src.visibleSections) ? src.visibleSections
      : (isObj(resumeCustom?.visibleSections) ? resumeCustom.visibleSections : null);
    const visibleSections = visibleSource ? { ...visibleSource } : {};
    if (!visibleSource) {
      for (const key of SECTION_ORDER_DEFAULT) {
        if (key === 'meta') { visibleSections[key] = false; continue; }
        visibleSections[key] = hasValue(resume[key]) || ['basics','work','education','skills'].includes(key);
      }
    } else {
      for (const key of SECTION_ORDER_DEFAULT) {
        if (visibleSections[key] === undefined) visibleSections[key] = key === 'meta' ? false : hasValue(resume[key]);
      }
    }
    // load custom sections from variant or from resume.custom.cvEditor (portable in the resume JSON)
    const rawCustom = Array.isArray(src.customSections) ? src.customSections
      : (Array.isArray(resumeCustom?.customSections) ? resumeCustom.customSections : []);
    const customSections = rawCustom.filter(isObj).map(cs => ({
      id: typeof cs.id === 'string' ? cs.id : uid(),
      name: typeof cs.name === 'string' ? cs.name : 'Custom section',
      contentType: ['text','timeEntries','skills','certificates','education','projects','languages','references','interests','awards','publications','volunteer','pageBreak'].includes(cs.contentType) ? cs.contentType : 'text',
      visible: cs.visible !== false,
      items: cs.items !== undefined ? cs.items : (cs.contentType === 'text' ? { text: '' } : (cs.contentType === 'pageBreak' ? {} : []))
    }));
    // ensure custom sections appear in order/visibility
    for (const cs of customSections) {
      const k = 'cs:' + cs.id;
      if (!order.includes(k)) order.push(k);
      if (visibleSections[k] === undefined) visibleSections[k] = cs.visible !== false;
    }
    resume.meta.language = resume.meta.language || (typeof src.language === 'string' ? src.language : 'en');
    if (!resume.meta.lastModified) resume.meta.lastModified = new Date().toISOString().slice(0,19);
    resume.meta.theme = theme;
    resume.meta.color = color;
    resume.meta.photoShape = photoShape;
    return {
      id: typeof src.id === 'string' ? src.id : uid(),
      target: typeof src.target === 'string' ? src.target : (fallbackName || 'Imported CV'),
      language: typeof src.language === 'string' ? src.language : (resume.meta?.language || 'en'),
      theme,
      color,
      photoShape,
      sectionOrder: order,
      visibleSections,
      customSections,
      resume
    };
  }

  function buildRenderDb(input) {
    const resume = isObj(input.resume) ? input.resume : input;
    const variant = normalizeVariant({
      id: 'render-variant',
      target: input.target || resume?.basics?.label || 'Rendered CV',
      language: input.language || resume?.meta?.language || 'en',
      theme: input.theme,
      color: input.color,
      photoShape: input.photoShape,
      layout: input.layout,
      sectionOrder: input.sectionOrder,
      visibleSections: input.visibleSections,
      customSections: input.customSections,
      resume
    }, 'Rendered CV');

    const paper = input.paperSize === 'letter' || input.paper === 'letter' ? 'letter' : 'a4';
    const margin = Number(input.printMarginMm ?? input.margin);
    const linesRaw = input.pageBreakLines !== undefined ? input.pageBreakLines : input.lines;
    const lines = Number(linesRaw);
    const resumePrint = isObj(resume?.meta?.print) ? resume.meta.print : {};
    const lbRaw = input.lineBreakMode !== undefined ? input.lineBreakMode
      : (input.lineBreak !== undefined ? input.lineBreak : resumePrint.lineBreakMode);

    return {
      format: 'cv-editor-db',
      version: 1,
      activeId: variant.id,
      variants: [variant],
      settings: {
        paperSize: paper,
        showPageBreaks: false,
        printMarginMm: Number.isFinite(margin) ? Math.max(0, margin) : 14,
        pageBreakLines: Number.isFinite(lines) ? lines : 0,
        lineBreakMode: lbRaw === 'word' ? 'word' : 'cut'
      }
    };
  }

  function loadDb() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY) || localStorage.getItem('cv-editor-db-v1');
      if (!raw) return defaultDb();
      const parsed = JSON.parse(raw);
      if (parsed && parsed.format === 'cv-editor-db' && Array.isArray(parsed.variants)) {
        const variants = parsed.variants.map((v, i) => normalizeVariant(v, `CV ${i + 1}`));
        const activeId = variants.some(v => v.id === parsed.activeId) ? parsed.activeId : variants[0].id;
        const settings = isObj(parsed.settings) ? parsed.settings : {};
        return {
          format: 'cv-editor-db',
          version: 1,
          activeId,
          variants,
          settings: {
            paperSize: settings.paperSize === 'letter' ? 'letter' : 'a4',
            showPageBreaks: settings.showPageBreaks !== false,
            printMarginMm: Number.isFinite(Number(settings.printMarginMm)) ? Math.max(0, Number(settings.printMarginMm)) : 14,
            pageBreakLines: Number.isFinite(Number(settings.pageBreakLines)) ? Number(settings.pageBreakLines)
              : (Number.isFinite(Number(settings.pageBreakOffsetMm)) ? Math.round(Number(settings.pageBreakOffsetMm) / 5) : 0),
            lineBreakMode: settings.lineBreakMode === 'word' ? 'word' : 'cut'
          }
        };
      }
      // Maybe a raw resume.json was stored? Or unknown shape: treat as single resume.
      if (parsed && (parsed.basics || parsed.work || parsed.education || parsed.$schema)) {
        const v = normalizeVariant({ resume: parsed, target: parsed.basics?.label || 'Imported CV' });
        return { format: 'cv-editor-db', version: 1, activeId: v.id, variants: [v], settings: { paperSize: 'a4', showPageBreaks: true, printMarginMm: 14, pageBreakLines: 0, lineBreakMode: 'cut' } };
      }
    } catch (e) {
      console.warn('Could not load saved data, starting fresh.', e);
    }
    return defaultDb();
  }

  let db = IS_RENDER_MODE ? buildRenderDb(RENDER_INPUT) : loadDb();

  function activeVariant() {
    return db.variants.find(v => v.id === db.activeId) || db.variants[0];
  }

  function setActive(id) {
    db.activeId = id;
    persist();
    renderAll();
  }

  function persistNow() {
    // Headless PDF rendering must never read or write the user's localStorage.
    if (IS_RENDER_MODE) return;
    const v = activeVariant();
    if (v) syncResumeMetaFields(v);
    const s = $('saveStatus');
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(db));
      if (s) {
        s.textContent = 'Saved locally';
        s.classList.remove('saving');
      }
    } catch (e) {
      console.warn('Could not save locally (storage may be full).', e);
      if (s) {
        s.textContent = 'Save failed (storage full?)';
        s.classList.add('saving');
      }
    }
  }
  const persist = debounce(persistNow, 250);
  function persistAndRenderPreview({ bumpVersion = false } = {}) {
    const s = $('saveStatus');
    s.textContent = 'Saving...';
    s.classList.add('saving');
    const v = activeVariant();
    touchMeta(v, { bumpVersion });
    syncResumeMetaFields(v);
    syncCustomStore(v);
    // keep top meta inputs in sync if present
    if ($('metaLastModified')) $('metaLastModified').value = v.resume.meta?.lastModified || '';
    if ($('metaVersion') && document.activeElement !== $('metaVersion')) $('metaVersion').value = v.resume.meta?.version || '';
    persist();
    renderPreview();
  }

  // ---------- Import / export ----------
  function touchMeta(v, { bumpVersion = false } = {}) {
    v.resume.meta = isObj(v.resume.meta) ? v.resume.meta : {};
    if (v.language) v.resume.meta.language = v.language;
    v.resume.meta.lastModified = new Date().toISOString().slice(0, 19);
    if (bumpVersion) v.resume.meta.version = bumpSemver(v.resume.meta.version || '1.0.0');
    return v.resume.meta;
  }

  function bumpSemver(ver) {
    const m = String(ver || '').trim().match(/^(v)?(\d+)(\.(\d+))?(\.(\d+))?(-.+)?$/);
    if (!m) return '1.0.1';
    const prefix = m[1] || '';
    const major = parseInt(m[2] || '0', 10);
    const minor = parseInt(m[4] || '0', 10);
    const patch = parseInt(m[6] || '0', 10) + 1;
    return `${prefix}${major}.${minor}.${patch}`;
  }

  function exportFilenameForVariant(v) {
    const parts = [
      v.resume?.basics?.name || 'resume',
      v.target || '',
      v.language || v.resume?.meta?.language || '',
      v.resume?.meta?.version ? `v${String(v.resume.meta.version).replace(/^v/i,'')}` : ''
    ].map(slugifyFilename).filter(Boolean);
    return (parts.join('_') || 'resume') + '.json';
  }

  function exportActiveResume() {
    const v = activeVariant();
    touchMeta(v, { bumpVersion: false });
    syncResumeMetaFields(v);
    syncCustomStore(v);
    const resume = clone(v.resume);
    resume.meta = isObj(resume.meta) ? resume.meta : {};
    if (v.language) resume.meta.language = v.language;
    if (!resume.meta.lastModified) resume.meta.lastModified = new Date().toISOString().slice(0,19);
    downloadJson(exportFilenameForVariant({ ...v, resume }), resume);
  }

  function exportDb() {
    for (const variant of db.variants) syncResumeMetaFields(variant);
    downloadJson('cv-database.json', db);
  }

  function slugifyFilename(name) {
    return String(name || 'resume').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40) || 'resume';
  }

  const MAX_IMPORT_BYTES = 10 * 1024 * 1024;

  async function handleImportFile(file) {
    if (!file) return;
    if (file.size > MAX_IMPORT_BYTES) {
      alert('File is too large (maximum 10 MB).');
      return;
    }
    let parsed;
    try {
      parsed = JSON.parse(await file.text());
    } catch (e) {
      alert('Could not read file: invalid JSON.');
      return;
    }

    if (parsed && parsed.format === 'cv-editor-db' && Array.isArray(parsed.variants)) {
      // Full DB import
      const variants = parsed.variants.map((v, i) => normalizeVariant(v, `CV ${i + 1}`));
      if (!variants.length) { alert('Database file contains no variants.'); return; }
      const incoming = isObj(parsed.settings) ? parsed.settings : {};
      db = {
        format: 'cv-editor-db',
        version: 1,
        activeId: variants.some(v => v.id === parsed.activeId) ? parsed.activeId : variants[0].id,
        variants,
        settings: {
          paperSize: incoming.paperSize === 'letter' ? 'letter' : 'a4',
          showPageBreaks: incoming.showPageBreaks !== false,
          printMarginMm: Number.isFinite(Number(incoming.printMarginMm)) ? Math.max(0, Number(incoming.printMarginMm)) : 14,
          pageBreakLines: Number.isFinite(Number(incoming.pageBreakLines)) ? Number(incoming.pageBreakLines) : 0,
          lineBreakMode: incoming.lineBreakMode === 'word' ? 'word' : 'cut'
        }
      };
      persistNow();
      renderAll();
      return;
    }

    // Single resume JSON import (standard JSON Resume or similar)
    if (isObj(parsed)) {
      const v = normalizeVariant({
        resume: parsed,
        target: parsed.basics?.label ? `${parsed.basics.label} (imported)` : 'Imported CV',
        language: parsed.meta?.language || 'en'
      });
      // Restore print/paper settings carried in meta.print when present.
      const printMeta = isObj(parsed.meta?.print) ? parsed.meta.print : null;
      if (printMeta) {
        db.settings = isObj(db.settings) ? db.settings : {};
        if (printMeta.paper === 'letter' || printMeta.paper === 'a4') db.settings.paperSize = printMeta.paper;
        if (Number.isFinite(Number(printMeta.marginMm))) db.settings.printMarginMm = Math.max(0, Number(printMeta.marginMm));
        if (Number.isFinite(Number(printMeta.pageBreakLines))) db.settings.pageBreakLines = Number(printMeta.pageBreakLines);
        if (printMeta.lineBreakMode === 'word' || printMeta.lineBreakMode === 'cut') db.settings.lineBreakMode = printMeta.lineBreakMode;
      }
      // show sections with content unless the imported resume carries explicit visibility
      if (!isObj(parsed.custom?.cvEditor?.visibleSections)) {
        for (const key of SECTION_ORDER_DEFAULT) v.visibleSections[key] = hasValue(v.resume[key]) || ['basics','work','education','skills'].includes(key);
      }
      db.variants.push(v);
      db.activeId = v.id;
      persistNow();
      renderAll();
      return;
    }

    alert('Unrecognized JSON format.');
  }

  // ---------- Variant management ----------
  function createVariant(copyFrom) {
    let v;
    if (copyFrom) {
      v = clone(copyFrom);
      v.id = uid();
      v.target = (copyFrom.target || 'CV') + ' (copy)';
    } else {
      v = normalizeVariant({ resume: emptyResume(), target: 'New CV', language: 'en', theme: 'classic' });
      v.id = uid();
      for (const key of SECTION_ORDER_DEFAULT) v.visibleSections[key] = ['basics','work','education','skills'].includes(key);
      v.visibleSections.meta = false;
    }
    touchMeta(v, { bumpVersion: false });
    db.variants.push(v);
    db.activeId = v.id;
    persistNow();
    renderAll();
  }

  function deleteActiveVariant() {
    if (db.variants.length <= 1) {
      alert('You need at least one CV variant.');
      return;
    }
    const v = activeVariant();
    if (!confirm(`Delete "${v.target || 'this variant'}"? This cannot be undone.`)) return;
    db.variants = db.variants.filter(x => x.id !== v.id);
    db.activeId = db.variants[0].id;
    persistNow();
    renderAll();
  }

  // ---------- Rendering: top controls ----------
  function renderVariantControls() {
    const v = activeVariant();
    const sel = $('variantSelect');
    sel.innerHTML = '';
    for (const variant of db.variants) {
      const opt = document.createElement('option');
      opt.value = variant.id;
      const label = variant.target || variant.resume?.basics?.name || 'Untitled';
      const lang = variant.language ? ` (${variant.language})` : '';
      const ver = variant.resume?.meta?.version ? ` v${String(variant.resume.meta.version).replace(/^v/i,'')}` : '';
      opt.textContent = label + lang + ver;
      opt.selected = variant.id === v.id;
      sel.appendChild(opt);
    }
    $('variantTarget').value = v.target || '';
    $('variantLanguage').value = v.language || '';
    $('variantTheme').value = v.theme || 'classic';
    if ($('variantColor')) $('variantColor').value = v.color || 'blue';
    if ($('photoShape')) $('photoShape').value = v.photoShape || 'round';
    if ($('metaVersion')) $('metaVersion').value = v.resume?.meta?.version || '';
    if ($('metaLastModified')) $('metaLastModified').value = v.resume?.meta?.lastModified || '';
    if ($('metaCanonical')) $('metaCanonical').value = v.resume?.meta?.canonical || '';
    if ($('metaStatus')) $('metaStatus').value = (v.resume?.meta?.status ?? v.status ?? '') || '';
    const ps = $('paperSize');
    const spb = $('showPageBreaks');
    if (ps) ps.value = db.settings?.paperSize || 'a4';
    if (spb) spb.checked = db.settings?.showPageBreaks !== false;
    const pm = $('printMarginTB');
    if (pm) pm.value = db.settings?.printMarginMm ?? 14;
    const pbl = $('pageBreakLines');
    if (pbl) pbl.value = db.settings?.pageBreakLines ?? 0;
    const lbm = $('lineBreakMode');
    if (lbm) lbm.value = db.settings?.lineBreakMode === 'word' ? 'word' : 'cut';
  }

  function renderAddSectionSelect() {
    const v = activeVariant();
    const sel = $('addSectionSelect');
    if (!sel) return;
    const prev = sel.value;
    sel.innerHTML = '';

    const ogBuiltIn = document.createElement('optgroup');
    ogBuiltIn.label = 'Built-in sections';
    let builtInCount = 0;
    for (const key of v.sectionOrder) {
      if (key.startsWith('cs:')) continue;
      const def = SECTION_BY_KEY[key];
      if (!def || v.visibleSections[key]) continue;
      const opt = document.createElement('option');
      opt.value = key;
      opt.textContent = def.label;
      ogBuiltIn.appendChild(opt);
      builtInCount++;
    }
    if (builtInCount) sel.appendChild(ogBuiltIn);

    const ogCustom = document.createElement('optgroup');
    ogCustom.label = 'Custom / layout';
    const customOpt = document.createElement('option');
    customOpt.value = '__custom__';
    customOpt.textContent = 'Custom section… (name + content type)';
    ogCustom.appendChild(customOpt);
    const pbOpt = document.createElement('option');
    pbOpt.value = '__pagebreak__';
    pbOpt.textContent = 'Page break (print/PDF)';
    ogCustom.appendChild(pbOpt);
    sel.appendChild(ogCustom);

    if ([...sel.options].some(o => o.value === prev)) sel.value = prev;
    else if (builtInCount) sel.value = ogBuiltIn.querySelector('option').value;
    else sel.value = '__custom__';

    syncCustomSectionFields();
  }

  function syncCustomSectionFields() {
    const sel = $('addSectionSelect');
    const box = $('customSectionFields');
    if (!sel || !box) return;
    box.hidden = sel.value !== '__custom__';
  }

  // ---------- Editor rendering ----------
  function getCustomSectionByKey(v, key) {
    const id = key.startsWith('cs:') ? key.slice(3) : key;
    return (v.customSections || []).find(cs => cs.id === id) || null;
  }

  function ensureCustomStore(v) {
    v.resume.custom = isObj(v.resume.custom) ? v.resume.custom : {};
    v.resume.custom.cvEditor = isObj(v.resume.custom.cvEditor) ? v.resume.custom.cvEditor : {};
    const store = v.resume.custom.cvEditor;
    store.version = 1;
    store.customSections = Array.isArray(v.customSections) ? v.customSections : [];
    store.sectionOrder = Array.isArray(v.sectionOrder) ? v.sectionOrder : [];
    store.visibleSections = isObj(v.visibleSections) ? v.visibleSections : {};
    store.pageBreaks = Array.isArray(store.pageBreaks) ? store.pageBreaks : [];
    return store;
  }

  function syncCustomStore(v) {
    const store = ensureCustomStore(v);
    store.customSections = v.customSections;
    store.sectionOrder = v.sectionOrder;
    store.visibleSections = v.visibleSections;
    // page breaks are represented as customSections with contentType 'pageBreak'
  }

  function makeCustomSection(name, contentType) {
    return { id: uid(), name: name || 'Custom section', contentType, visible: true, items: contentType === 'text' ? { text: '' } : [] };
  }

  function renderEditor() {
    const v = activeVariant();
    const container = $('sectionsEditor');
    container.classList.remove('section-dragging');
    container.innerHTML = '';

    for (const key of v.sectionOrder) {
      if (!v.visibleSections[key]) continue;
      if (key.startsWith('cs:')) {
        const cs = getCustomSectionByKey(v, key);
        if (cs) container.appendChild(renderCustomSectionCard(cs, v));
        continue;
      }
      const def = SECTION_BY_KEY[key];
      if (!def) continue;
      container.appendChild(renderSectionCard(def, v));
    }

    if (!container.children.length) {
      const empty = document.createElement('div');
      empty.className = 'empty-section';
      empty.textContent = 'No sections visible. Add one from the "Sections" menu above.';
      container.appendChild(empty);
    }
  }


  function contentTypeDef(contentType) {
    // map custom content type to an existing section def for field/item rendering
    const map = {
      timeEntries: 'work',
      education: 'education',
      projects: 'projects',
      skills: 'skills',
      certificates: 'certificates',
      languages: 'languages',
      references: 'references',
      interests: 'interests',
      awards: 'awards',
      publications: 'publications',
      volunteer: 'volunteer'
    };
    const key = map[contentType];
    return key ? SECTION_BY_KEY[key] : null;
  }

  function renderCustomSectionCard(cs, v) {
    const key = 'cs:' + cs.id;
    const card = document.createElement('section');
    card.className = 'section-card';
    card.dataset.section = key;

    card.addEventListener('dragover', (e) => { e.preventDefault(); e.dataTransfer.dropEffect = 'move'; card.classList.add('drag-over'); });
    card.addEventListener('dragleave', () => card.classList.remove('drag-over'));
    card.addEventListener('drop', (e) => { e.preventDefault(); card.classList.remove('drag-over'); stopDragAutoScroll(); const fromKey=e.dataTransfer.getData('text/plain'); if(!fromKey||fromKey===key) return; reorderSection(fromKey, key, { pin: 'target' }); });

    const header = document.createElement('div');
    header.className = 'section-header';
    header.tabIndex = 0;
    header.draggable = true;
    header.title = 'Drag to reorder. Click to collapse/expand.';
    let dragBlocked = false;
    header.addEventListener('mousedown', (e) => { dragBlocked = !!e.target.closest('button, input, textarea, select, a'); });
    header.addEventListener('dragstart', (e) => {
      if (dragBlocked) { e.preventDefault(); return; }
      card.classList.add('dragging');
      startDragAutoScroll();
      e.dataTransfer.effectAllowed = 'move';
      e.dataTransfer.setData('text/plain', key);
      // Collapse only after the drag has actually started; changing layout in
      // dragstart can cancel native drags in some browsers.
      requestAnimationFrame(() => {
        if (dragScrollActive) document.getElementById('sectionsEditor')?.classList.add('section-dragging');
      });
    });
    header.addEventListener('dragend', () => { card.classList.remove('dragging'); stopDragAutoScroll(); });
    header.innerHTML = `
      <span class="drag-handle" aria-hidden="true">⠿</span>
      <div class="section-title-wrap">
        <h3 class="section-title"></h3>
        <p class="section-sub"></p>
      </div>
      <div class="section-actions"></div>`;
    header.querySelector('.section-title').textContent = cs.name || 'Custom section';
    header.querySelector('.section-sub').textContent = cs.contentType === 'pageBreak' ? 'Manual page break (print/PDF only).' : `Custom section (${labelForContentType(cs.contentType)})`;

    const actions = header.querySelector('.section-actions');
    actions.append(
      iconBtn('↑', 'Move section up', () => moveSection(key, -1)),
      iconBtn('↓', 'Move section down', () => moveSection(key, 1))
    );
    const placementBtn = makePlacementButton(v, key);
    if (placementBtn) actions.append(placementBtn);
    actions.append(
      iconBtn('Rename', 'Rename section', () => {
        const name = prompt('Section name', cs.name || 'Custom section');
        if (name == null) return;
        cs.name = name.trim() || 'Custom section';
        syncCustomStore(v); persistNow(); renderAll();
      }, 'btn btn-small'),
      iconBtn('Remove', 'Hide this section', () => toggleSectionVisible(key, false), 'btn btn-small btn-ghost')
    );

    const body = document.createElement('div');
    body.className = 'section-body';
    body.id = `section-body-${cs.id}`;
    header.addEventListener('click', (e) => { if (e.target.closest('button')) return; const collapsed = body.classList.toggle('collapsed'); header.setAttribute('aria-expanded', String(!collapsed)); });

    if (cs.contentType === 'pageBreak') {
      const p = document.createElement('div');
      p.className = 'hint';
      p.textContent = 'This inserts a page break in print/PDF. It does not show as resume content.';
      body.appendChild(p);
    } else if (cs.contentType === 'text') {
      const field = { key: 'text', label: cs.name || 'Text', type: 'textarea', placeholder: 'Write section content...' };
      if (!isObj(cs.items)) cs.items = { text: '' };
      body.appendChild(renderField(field, cs.items.text || '', (val) => { cs.items.text = val; syncCustomStore(v); persistAndRenderPreview(); }, key));
    } else {
      const def = contentTypeDef(cs.contentType);
      if (def) {
        if (!Array.isArray(cs.items)) cs.items = [];
        // render using existing array section renderer by adapting variant shape
        body.appendChild(renderCustomArraySection(def, cs, v));
      } else {
        body.appendChild(document.createTextNode('Unsupported custom section type.'));
      }
    }

    card.append(header, body);
    return card;
  }

  function labelForContentType(t) {
    const labels = {text:'Freetext', timeEntries:'Time entries', education:'Education', projects:'Projects', skills:'Skills', certificates:'Certificates', languages:'Languages', references:'References', interests:'Interests', awards:'Awards', publications:'Publications', volunteer:'Volunteer', pageBreak:'Page break'};
    return labels[t] || t;
  }

  function renderCustomArraySection(def, cs, v) {
    const wrap = document.createElement('div');
    const items = Array.isArray(cs.items) ? cs.items : (cs.items = []);

    const top = document.createElement('div');
    top.className = 'button-row';
    top.style.marginBottom = '.75rem';
    const addBtn = document.createElement('button');
    addBtn.type = 'button';
    addBtn.className = 'btn btn-small btn-primary';
    addBtn.textContent = `+ Add ${def.itemLabel || 'entry'}`;
    top.appendChild(addBtn);
    wrap.appendChild(top);

    const list = document.createElement('div');
    list.className = 'entry-list';
    wrap.appendChild(list);

    function emit(followIdx, { focus = false, pinTop = null } = {}) {
      cs.items = [...items];
      syncCustomStore(v);
      persistAndRenderPreview();
      persistNow();
      rerender();
      followEntryCard(list, followIdx, 'cs:' + cs.id, { focus, pinTop });
    }

    function rerender() {
      list.innerHTML = '';
      items.forEach((item, idx) => {
        const card = document.createElement('div');
        card.className = 'entry-card';
        const header = document.createElement('div');
        header.className = 'entry-header';
        const h4 = document.createElement('h4');
        h4.textContent = entryTitle(def, item, idx);
        const controls = document.createElement('div');
        controls.className = 'entry-controls';
        const up = iconBtn('↑', 'Move up', () => {
          if (idx===0) return;
          const pinTop = card.getBoundingClientRect().top;
          [items[idx-1],items[idx]]=[items[idx],items[idx-1]];
          emit(idx - 1, { pinTop });
        });
        const down = iconBtn('↓', 'Move down', () => {
          if (idx>=items.length-1) return;
          const pinTop = card.getBoundingClientRect().top;
          [items[idx+1],items[idx]]=[items[idx],items[idx+1]];
          emit(idx + 1, { pinTop });
        });
        const dup = iconBtn('Duplicate', 'Duplicate entry', () => { items.splice(idx+1,0,clone(item)); emit(idx + 1); }, 'btn btn-small');
        const remove = iconBtn('Remove', 'Remove entry', () => { items.splice(idx,1); emit(Math.min(idx, items.length - 1)); }, 'btn btn-small btn-alert');
        controls.append(up,down,dup,remove);
        header.append(h4, controls);
        card.appendChild(header);
        card.appendChild(renderObjectFields(def.itemFields || [], isObj(item)?item:{}, (next) => {
          items[idx] = { ...(isObj(item)?item:{}), ...next };
          cs.items = [...items];
          h4.textContent = entryTitle(def, items[idx], idx);
          syncCustomStore(v);
          persistAndRenderPreview();
        }, `custom.${cs.id}[${idx}]`));
        list.appendChild(card);
      });
      if (!items.length) {
        const empty = document.createElement('div');
        empty.className = 'empty-section';
        empty.textContent = `No entries yet.`;
        list.appendChild(empty);
      }
    }

    addBtn.addEventListener('click', () => {
      items.push({});
      emit(items.length - 1, { focus: true });
    });

    rerender();
    return wrap;
  }
  function renderSectionCard(def, v) {
    const card = document.createElement('section');
    card.className = 'section-card';
    card.dataset.section = def.key;

    // Drag/drop target for section headers. Only the header is draggable so
    // dragging inside inputs/entries never has to guess what should move.
    card.addEventListener('dragover', (e) => { e.preventDefault(); e.dataTransfer.dropEffect = 'move'; card.classList.add('drag-over'); });
    card.addEventListener('dragleave', () => card.classList.remove('drag-over'));
    card.addEventListener('drop', (e) => {
      e.preventDefault();
      card.classList.remove('drag-over');
      stopDragAutoScroll();
      const fromKey = e.dataTransfer.getData('text/plain');
      if (!fromKey || fromKey === def.key) return;
      reorderSection(fromKey, def.key, { pin: 'target' });
    });

    const header = document.createElement('div');
    header.className = 'section-header';
    header.tabIndex = 0;
    header.draggable = true;
    header.setAttribute('role', 'button');
    header.setAttribute('aria-expanded', 'true');
    header.title = 'Drag to reorder. Click to collapse/expand.';
    let dragBlocked = false;
    header.addEventListener('mousedown', (e) => { dragBlocked = !!e.target.closest('button, input, textarea, select, a'); });
    header.addEventListener('dragstart', (e) => {
      if (dragBlocked) { e.preventDefault(); return; }
      card.classList.add('dragging');
      startDragAutoScroll();
      e.dataTransfer.effectAllowed = 'move';
      e.dataTransfer.setData('text/plain', def.key);
      // Collapse only after the drag has actually started; changing layout in
      // dragstart can cancel native drags in some browsers.
      requestAnimationFrame(() => {
        if (dragScrollActive) document.getElementById('sectionsEditor')?.classList.add('section-dragging');
      });
    });
    header.addEventListener('dragend', () => { card.classList.remove('dragging'); stopDragAutoScroll(); });

    const handle = document.createElement('span');
    handle.className = 'drag-handle';
    handle.textContent = '⠿';
    handle.setAttribute('aria-hidden', 'true');

    const titleWrap = document.createElement('div');
    titleWrap.className = 'section-title-wrap';
    const title = document.createElement('h3');
    title.className = 'section-title';
    title.textContent = def.label;
    const sub = document.createElement('p');
    sub.className = 'section-sub';
    sub.textContent = def.description || '';
    titleWrap.append(title, sub);

    const actions = document.createElement('div');
    actions.className = 'section-actions';

    // move up/down (accessibility / non-dnd)
    const upBtn = iconBtn('↑', 'Move section up', () => moveSection(def.key, -1));
    const downBtn = iconBtn('↓', 'Move section down', () => moveSection(def.key, 1));
    const hideBtn = iconBtn('Remove', 'Hide this section from editor/preview', () => toggleSectionVisible(def.key, false), 'btn btn-small btn-ghost');
    hideBtn.textContent = 'Remove';

    actions.append(upBtn, downBtn);
    const placementBtn = makePlacementButton(v, def.key);
    if (placementBtn) actions.append(placementBtn);
    actions.append(hideBtn);

    header.append(handle, titleWrap, actions);

    const body = document.createElement('div');
    body.className = 'section-body';
    body.id = `section-body-${def.key}`;

    // collapse on header click (but not on buttons)
    header.addEventListener('click', (e) => {
      if (e.target.closest('button')) return;
      const collapsed = body.classList.toggle('collapsed');
      header.setAttribute('aria-expanded', String(!collapsed));
    });
    header.addEventListener('keydown', (e) => {
      if (e.target.closest('button')) return;
      if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); header.click(); }
    });

    // content
    if (def.type === 'object') {
      body.appendChild(renderObjectFields(def.fields, v.resume[def.key] || {}, (newObj) => {
        v.resume[def.key] = newObj;
        // sync meta.language convenience
        if (def.key === 'meta' && newObj.language) v.language = newObj.language;
        if (def.key === 'meta' && newObj.language !== undefined) $('variantLanguage').value = v.language || '';
        persistAndRenderPreview();
      }, def.key));
    } else if (def.type === 'array') {
      body.appendChild(renderArraySection(def, v));
    }

    card.append(header, body);
    return card;
  }

  function makePlacementButton(v, key) {
    if (!RAIL_THEMES.has(v.theme) || key === 'basics' || key === 'meta') return null;
    if (key.startsWith('cs:')) {
      const cs = getCustomSectionByKey(v, key);
      if (cs && cs.contentType === 'pageBreak') return null;
    }
    const inSidebar = getSectionPlacement(v, key) === 'sidebar';
    const btn = iconBtn(
      inSidebar ? 'Main' : 'Sidebar',
      inSidebar ? 'Move this section to the main column' : 'Move this section to the sidebar',
      () => toggleSectionPlacement(key),
      'btn btn-small btn-ghost'
    );
    btn.classList.add('section-placement-btn');
    btn.dataset.action = 'placement';
    return btn;
  }

  function iconBtn(label, title, onClick, className = 'btn btn-small btn-ghost') {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = className;
    b.textContent = label;
    b.title = title;
    b.addEventListener('click', (e) => { e.stopPropagation(); onClick(); });
    return b;
  }

  function moveSection(key, dir) {
    const v = activeVariant();
    const visibleKeys = v.sectionOrder.filter(k => v.visibleSections[k]);
    const idx = visibleKeys.indexOf(key);
    const targetIdx = idx + dir;
    if (idx < 0 || targetIdx < 0 || targetIdx >= visibleKeys.length) return;
    const targetKey = visibleKeys[targetIdx];
    reorderSection(key, targetKey, { pin: 'self' });
  }

  function reorderSection(fromKey, toKey, { pin = 'self' } = {}) {
    const v = activeVariant();
    // Capture the viewport position we want the moved card to keep after the
    // reorder. Pinning it under the cursor makes repeated up/down clicks keep
    // moving the same section instead of toggling with the swapped neighbour.
    let desiredTop = null;
    try {
      const cardSel = (k) => `.section-card[data-section="${CSS.escape(k)}"]`;
      const anchorCard = pin === 'target'
        ? document.querySelector(cardSel(toKey))
        : document.querySelector(cardSel(fromKey));
      if (anchorCard) desiredTop = anchorCard.getBoundingClientRect().top;
    } catch (e) {}
    const order = [...v.sectionOrder];
    const from = order.indexOf(fromKey);
    const to = order.indexOf(toKey);
    if (from < 0 || to < 0) return;
    order.splice(from, 1);
    order.splice(to, 0, fromKey);
    v.sectionOrder = order;
    syncCustomStore(v);
    persistNow();
    renderAll();
    // Follow the moved section so its new position stays in view.
    followSectionInEditor(fromKey, { highlight: true, top: desiredTop });
  }

  function toggleSectionVisible(key, visible) {
    const v = activeVariant();
    v.visibleSections[key] = visible;
    const def = SECTION_BY_KEY[key];
    if (def && v.resume[key] === undefined) {
      v.resume[key] = def.type === 'array' ? [] : {};
    }
    if (key.startsWith('cs:')) {
      const cs = getCustomSectionByKey(v, key);
      if (cs) cs.visible = visible;
    }
    syncCustomStore(v);
    persistNow();
    renderAll();
  }

  function toggleSectionPlacement(key) {
    const v = activeVariant();
    if (!v) return;
    const next = getSectionPlacement(v, key) === 'sidebar' ? 'main' : 'sidebar';
    setSectionPlacement(v, key, next);
    persistNow();
    renderAll();
    followSectionInEditor(key, { highlight: true });
  }

  function followSectionInEditor(key, { highlight = false, behavior = 'smooth', top = null } = {}) {
    requestAnimationFrame(() => {
      const el = document.querySelector(`.section-card[data-section="${CSS.escape(key)}"]`);
      if (!el) return;
      if (Number.isFinite(top)) {
        const panel = document.querySelector('.editor-panel');
        if (panel) {
          const pr = panel.getBoundingClientRect();
          const targetTop = Math.max(pr.top + 4, Math.min(top, pr.bottom - 56));
          panel.scrollTop += el.getBoundingClientRect().top - targetTop;
        }
      } else {
        el.scrollIntoView({ behavior, block: 'nearest' });
      }
      if (highlight) {
        el.style.boxShadow = '0 0 0 3px #bfdbfe';
        setTimeout(() => { el.style.boxShadow = ''; }, 900);
      }
      lastSyncedSection = '';
      previewUserScrolledAt = 0;
      syncPreviewToSection(key, behavior);
    });
  }

  function renderObjectFields(fields, obj, onChange, pathPrefix) {
    const frag = document.createDocumentFragment();
    const data = isObj(obj) ? { ...obj } : {};

    for (const field of fields) {
      frag.appendChild(renderField(field, data[field.key], (val) => {
        const next = { ...data, [field.key]: val };
        // write back reference for subsequent fields in this render cycle
        data[field.key] = val;
        onChange(next);
      }, `${pathPrefix}.${field.key}`));
    }
    return frag;
  }

  function renderField(field, value, onChange, path) {
    if (field.type === 'object') {
      const wrap = document.createElement('div');
      wrap.className = 'meta-block';
      const summary = document.createElement('div');
      summary.className = 'nested-header';
      const label = document.createElement('label');
      label.textContent = field.label;
      summary.appendChild(label);
      wrap.appendChild(summary);
      const inner = document.createElement('div');
      inner.className = 'meta-fields';
      inner.appendChild(renderObjectFields(field.fields || [], isObj(value) ? value : {}, onChange, path));
      wrap.appendChild(inner);
      return wrap;
    }

    if (field.type === 'array') {
      // nested array of objects (e.g. basics.profiles)
      return renderNestedObjectArray(field, Array.isArray(value) ? value : [], onChange);
    }

    if (field.type === 'stringList') {
      return renderStringList(field, Array.isArray(value) ? value : [], onChange);
    }

    const wrap = document.createElement('label');
    wrap.className = 'field';
    const span = document.createElement('span');
    span.textContent = field.label;
    wrap.appendChild(span);

    let input;
    if (field.type === 'textarea') {
      input = document.createElement('textarea');
      input.rows = 4;
    } else {
      input = document.createElement('input');
      input.type = field.inputType || 'text';
    }
    input.value = value ?? '';
    input.placeholder = field.placeholder || '';
    input.addEventListener('input', () => onChange(input.value));
    wrap.appendChild(input);
    return wrap;
  }

  function renderStringList(field, items, onChange) {
    const wrap = document.createElement('div');
    wrap.className = 'nested-block';
    const header = document.createElement('div');
    header.className = 'nested-header';
    const label = document.createElement('label');
    label.textContent = field.label;
    const add = document.createElement('button');
    add.type = 'button';
    add.className = 'btn btn-small btn-primary';
    add.textContent = '+ Add';
    header.append(label, add);

    const list = document.createElement('div');
    list.className = 'nested-list';

    function emit() { onChange([...items]); persistAndRenderPreview(); rerender(); }

    function rerender() {
      list.innerHTML = '';
      items.forEach((item, idx) => {
        const row = document.createElement('div');
        row.className = 'nested-row';
        const input = document.createElement('input');
        input.type = 'text';
        input.value = item ?? '';
        input.placeholder = field.placeholder || '';
        input.addEventListener('input', () => { items[idx] = input.value; onChange([...items]); persistAndRenderPreview(); });
        const remove = document.createElement('button');
        remove.type = 'button';
        remove.className = 'btn btn-small btn-alert';
        remove.textContent = '×';
        remove.title = 'Remove';
        remove.addEventListener('click', () => { items.splice(idx, 1); emit(); });
        row.append(input, remove);
        list.appendChild(row);
      });
      if (!items.length) {
        const empty = document.createElement('div');
        empty.className = 'hint';
        empty.textContent = 'No items yet.';
        list.appendChild(empty);
      }
    }

    add.addEventListener('click', () => {
      items.push('');
      emit();
      const rows = list.querySelectorAll('.nested-row');
      const last = rows[rows.length - 1];
      const input = last?.querySelector('input, textarea');
      if (last) last.scrollIntoView({ behavior: 'smooth', block: 'center' });
      if (input) input.focus({ preventScroll: true });
    });
    rerender();
    wrap.append(header, list);
    return wrap;
  }

  function renderNestedObjectArray(field, items, onChange) {
    const wrap = document.createElement('div');
    wrap.className = 'nested-block';
    const header = document.createElement('div');
    header.className = 'nested-header';
    const label = document.createElement('label');
    label.textContent = field.label;
    const add = document.createElement('button');
    add.type = 'button';
    add.className = 'btn btn-small';
    add.textContent = '+ Add ' + (field.itemLabel || 'item').toLowerCase();
    header.append(label, add);

    const list = document.createElement('div');
    list.className = 'nested-list';

    function emit() { onChange([...items]); persistAndRenderPreview(); rerender(); }

    function rerender() {
      list.innerHTML = '';
      items.forEach((item, idx) => {
        const card = document.createElement('div');
        card.className = 'entry-card';
        const eHeader = document.createElement('div');
        eHeader.className = 'entry-header';
        const h4 = document.createElement('h4');
        h4.textContent = `${field.itemLabel || 'Item'} ${idx + 1}`;
        const controls = document.createElement('div');
        controls.className = 'entry-controls';
        const rm = document.createElement('button');
        rm.type = 'button';
        rm.className = 'btn btn-small btn-alert';
        rm.textContent = 'Remove';
        rm.addEventListener('click', () => { items.splice(idx, 1); emit(); });
        controls.appendChild(rm);
        eHeader.append(h4, controls);
        card.appendChild(eHeader);
        card.appendChild(renderObjectFields(field.itemFields || [], isObj(item) ? item : {}, (next) => {
          items[idx] = next;
          onChange([...items]);
          persistAndRenderPreview();
        }, `${field.key}[${idx}]`));
        list.appendChild(card);
      });
      if (!items.length) {
        const empty = document.createElement('div');
        empty.className = 'hint';
        empty.textContent = 'No items yet.';
        list.appendChild(empty);
      }
    }

    add.addEventListener('click', () => {
      items.push({});
      emit();
      const cards = list.querySelectorAll('.entry-card');
      const last = cards[cards.length - 1];
      if (last) {
        last.scrollIntoView({ behavior: 'smooth', block: 'center' });
        const firstInput = last.querySelector('input, textarea, select');
        if (firstInput) firstInput.focus({ preventScroll: true });
      }
    });
    rerender();
    wrap.append(header, list);
    return wrap;
  }

  function renderArraySection(def, v) {
    const wrap = document.createElement('div');
    const items = Array.isArray(v.resume[def.key]) ? v.resume[def.key] : (v.resume[def.key] = []);

    const top = document.createElement('div');
    top.className = 'button-row';
    top.style.marginBottom = '.75rem';
    const addBtn = document.createElement('button');
    addBtn.type = 'button';
    addBtn.className = 'btn btn-small btn-primary';
    addBtn.textContent = `+ Add ${def.itemLabel || 'entry'}`;
    top.appendChild(addBtn);
    wrap.appendChild(top);

    const list = document.createElement('div');
    list.className = 'entry-list';
    wrap.appendChild(list);

    function emit(followIdx, { focus = false, pinTop = null } = {}) {
      v.resume[def.key] = [...items];
      persistAndRenderPreview();
      persistNow();
      rerender();
      followEntryCard(list, followIdx, def.key, { focus, pinTop });
    }

    function rerender() {
      list.innerHTML = '';
      items.forEach((item, idx) => {
        const card = document.createElement('div');
        card.className = 'entry-card';
        card.dataset.index = String(idx);

        const header = document.createElement('div');
        header.className = 'entry-header';
        const h4 = document.createElement('h4');
        h4.textContent = entryTitle(def, item, idx);
        const controls = document.createElement('div');
        controls.className = 'entry-controls';

        const up = iconBtn('↑', 'Move up', () => {
          if (idx === 0) return;
          const pinTop = card.getBoundingClientRect().top;
          [items[idx-1], items[idx]] = [items[idx], items[idx-1]];
          emit(idx - 1, { pinTop });
        });
        const down = iconBtn('↓', 'Move down', () => {
          if (idx >= items.length-1) return;
          const pinTop = card.getBoundingClientRect().top;
          [items[idx+1], items[idx]] = [items[idx], items[idx+1]];
          emit(idx + 1, { pinTop });
        });
        const dup = iconBtn('Duplicate', 'Duplicate entry', () => { items.splice(idx + 1, 0, clone(item)); emit(idx + 1); }, 'btn btn-small');
        const remove = iconBtn('Remove', 'Remove entry', () => { items.splice(idx, 1); emit(Math.min(idx, items.length - 1)); }, 'btn btn-small btn-alert');
        controls.append(up, down, dup, remove);
        header.append(h4, controls);
        card.appendChild(header);

        // fields
        card.appendChild(renderObjectFields(def.itemFields || [], isObj(item) ? item : {}, (next) => {
          items[idx] = next;
          // preserve any unknown fields on the item
          items[idx] = { ...(isObj(item) ? item : {}), ...next };
          v.resume[def.key] = [...items];
          // update title live
          h4.textContent = entryTitle(def, items[idx], idx);
          persistAndRenderPreview();
        }, `${def.key}[${idx}]`));

        list.appendChild(card);
      });

      if (!items.length) {
        const empty = document.createElement('div');
        empty.className = 'empty-section';
        empty.textContent = `No ${def.label.toLowerCase()} entries yet.`;
        list.appendChild(empty);
      }
    }

    addBtn.addEventListener('click', () => {
      items.push({});
      emit(items.length - 1, { focus: true });
    });

    rerender();
    return wrap;
  }

  function followEntryCard(list, index, sectionKey, { focus = false, pinTop = null } = {}) {
    if (!list || !Number.isInteger(index) || index < 0) return;
    const card = list.querySelectorAll('.entry-card')[index];
    if (!card) return;
    if (Number.isFinite(pinTop)) {
      const panel = document.querySelector('.editor-panel');
      if (panel) {
        const pr = panel.getBoundingClientRect();
        const targetTop = Math.max(pr.top + 4, Math.min(pinTop, pr.bottom - 44));
        panel.scrollTop += card.getBoundingClientRect().top - targetTop;
      }
    } else if (focus) {
      card.scrollIntoView({ behavior: 'smooth', block: 'center' });
    } else {
      card.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    }
    if (focus) {
      const firstInput = card.querySelector('input, textarea, select');
      if (firstInput) firstInput.focus({ preventScroll: true });
    }
    card.classList.add('just-added');
    setTimeout(() => card.classList.remove('just-added'), 900);
    lastSyncedSection = '';
    previewUserScrolledAt = 0;
    syncPreviewToSection(sectionKey, 'smooth');
  }

  function entryTitle(def, item, idx) {
    const it = isObj(item) ? item : {};
    const candidates = ['name', 'title', 'institution', 'organization', 'language', 'network', 'position', 'studyType'];
    for (const c of candidates) {
      if (nonEmpty(it[c])) return it[c];
    }
    // work: position at company
    if (nonEmpty(it.position) && nonEmpty(it.name)) return `${it.position} — ${it.name}`;
    return `${def.itemLabel || 'Entry'} ${idx + 1}`;
  }

  // ---------- Preview rendering ----------
  function renderPreview() {
    const v = activeVariant();
    const resume = v.resume || {};
    const preview = $('resumePreview');
    const lineBreakMode = db.settings?.lineBreakMode === 'word' ? 'word' : 'cut';
    preview.className = `resume-preview theme-${v.theme || 'classic'} color-${v.color || 'blue'} photo-${v.photoShape || 'round'} line-break-${lineBreakMode}`;
    preview.dataset.theme = v.theme || 'classic';
    preview.dataset.paper = db.settings?.paperSize || 'a4';
    preview.dataset.lineBreak = lineBreakMode;

    const meta = $('previewMeta');
    const lang = v.language || resume.meta?.language || '';
    const paper = (db.settings?.paperSize || 'a4').toUpperCase();
    meta.textContent = [v.target || 'Untitled', lang, paper].filter(Boolean).join(' · ');

    preview.innerHTML = buildPreviewHtml(v, resume);
    applyManualPageBreaks(preview);
    applyPrintSettings();
    renderPageGuides();
  }

  // Manual page breaks are markers on screen; in print the break is applied to
  // the following content block so Chrome always starts that block on a fresh
  // page regardless of how full the previous page is.
  function applyManualPageBreaks(preview) {
    if (!preview) return;
    for (const br of [...preview.querySelectorAll('.pv-page-break')]) {
      br.classList.remove('pv-page-break-end');
      let next = br.nextElementSibling;
      while (next && next.classList.contains('pv-page-break')) next = next.nextElementSibling;
      if (next) next.classList.add('pv-break-before');
      else br.classList.add('pv-page-break-end');
    }
  }

  function buildPreviewHtml(v, resume) {
    renderLayoutTheme = v.theme || 'classic';
    const basics = isObj(resume.basics) ? resume.basics : {};
    const location = isObj(basics.location) ? basics.location : {};
    const profiles = Array.isArray(basics.profiles) ? basics.profiles : [];
    const photoSrc = safeImageSrc(basics.image);

    const contactParts = [];
    if (nonEmpty(basics.email)) contactParts.push(`<a href="mailto:${escapeHtml(basics.email)}">${escapeHtml(basics.email)}</a>`);
    if (nonEmpty(basics.phone)) contactParts.push(`<span>${escapeHtml(basics.phone)}</span>`);
    if (nonEmpty(basics.url)) {
      const href = escapeHtml(externalHref(basics.url));
      contactParts.push(`<a href="${href}" target="_blank" rel="noopener noreferrer">${escapeHtml(basics.url)}</a>`);
    }
    const loc = [location.address, location.city, location.region, location.postalCode, location.countryCode].filter(nonEmpty).join(', ');
    if (loc) contactParts.push(`<span>${escapeHtml(loc)}</span>`);

    const profileParts = profiles.filter(p => hasValue(p)).map(p => {
      const label = nonEmpty(p.network) ? p.network : 'Profile';
      const display = nonEmpty(p.username) ? `${label}: ${p.username}` : (nonEmpty(p.url) ? `${label}` : label);
      const url = nonEmpty(p.url) ? externalHref(p.url) : '';
      return url
        ? `<a href="${escapeHtml(url)}" target="_blank" rel="noopener noreferrer">${escapeHtml(display)}</a>`
        : `<span>${escapeHtml(display)}</span>`;
    });

    const visibleSectionKeys = v.sectionOrder.filter(key => {
      if (!v.visibleSections[key]) return false;
      if (key.startsWith('cs:')) {
        const cs = getCustomSectionByKey(v, key);
        if (!cs) return false;
        if (cs.contentType === 'pageBreak') return true;
        if (cs.contentType === 'text') return nonEmpty(cs.items?.text);
        return Array.isArray(cs.items) ? cs.items.length > 0 : hasValue(cs.items);
      }
      const def = SECTION_BY_KEY[key];
      if (!def || key === 'basics' || key === 'meta') return false; // meta is editor-only (not printed)
      const value = resume[key];
      return Array.isArray(value) ? value.length > 0 : hasValue(value);
    });

    const renderMainSections = (keys) => keys.map(key => {
      if (key.startsWith('cs:')) return renderCustomPreviewSection(v, key);
      return renderPreviewSection(SECTION_BY_KEY[key], resume[key]);
    }).join('');

    const summaryHtml = nonEmpty(basics.summary)
      ? renderBlockSectionTable({ key: 'basics', title: 'Summary', inner: `<div class="pv-summary">${nl2br(basics.summary)}</div>` })
      : '';

    const portraitPlaceholderSvg = `<svg viewBox="0 0 64 64" fill="currentColor" aria-hidden="true"><circle cx="32" cy="22" r="11"/><path d="M11 58c1.8-13.5 10.2-21 21-21s19.2 7.5 21 21H11Z"/></svg>`;
    const artPlate = v.theme === 'art-school-modern'
      ? (photoSrc
        ? `<figure class="pv-art-plate"><img class="pv-art-photo" src="${escapeHtml(photoSrc)}" alt="Portrait of ${escapeHtml(basics.name || 'candidate')}"><figcaption>Portrait</figcaption></figure>`
        : `<figure class="pv-art-plate pv-art-plate-empty"><div class="pv-art-photo pv-art-photo-placeholder" role="img" aria-label="Portrait placeholder">${portraitPlaceholderSvg}</div><figcaption>Portrait</figcaption></figure>`)
      : '';

    const headerHtml = `
      <div class="pv-header" data-preview-section="basics">
        <div class="pv-name-block">
          <h1 class="pv-name">${escapeHtml(basics.name || 'Your Name')}</h1>
          ${nonEmpty(basics.label) ? `<p class="pv-label">${escapeHtml(basics.label)}</p>` : ''}
        </div>
        ${artPlate}
        ${(contactParts.length || profileParts.length) ? `
        <div class="pv-contact">
          ${contactParts.length ? `<div class="pv-contact-row">${contactParts.join('<span class="sep">·</span>')}</div>` : ''}
          ${profileParts.length ? `<div class="pv-contact-row">${profileParts.join('<span class="sep">·</span>')}</div>` : ''}
        </div>` : ''}
      </div>`;

    // Swiss Grid: narrow grey rail (portrait, address, personal data, compact
    // side sections) + main column with two-column timeline entries. Mirrors the
    // pdfmake layout: section-title rules and a dot/line between entry columns.
    if (v.theme === 'swiss-grid') {
      // Sidebar membership/order is derived from the single sectionOrder plus
      // meta.sectionPlacements tags, so reordering sections is never disconnected
      // from what the editor shows.
      const sideKeys = visibleSectionKeys.filter(key => getSectionPlacement(v, key) === 'sidebar');
      const sideSet = new Set(sideKeys);
      const mainKeys = visibleSectionKeys.filter(key => !sideSet.has(key));

      const addressLines = [
        nonEmpty(location.address) ? location.address : '',
        [location.postalCode, location.city].filter(nonEmpty).join(' '),
        nonEmpty(location.region) ? location.region : '',
        nonEmpty(location.countryCode) ? location.countryCode : ''
      ].filter(nonEmpty);

      const iconAddress = `<svg viewBox="0 0 16 16" fill="none" aria-hidden="true"><path d="M8 1.8 3 6.1v7.2h3.3V9.4h3.4v3.9H13V6.1L8 1.8Z" stroke="currentColor" stroke-width="1.1"/></svg>`;
      const iconMail = `<svg viewBox="0 0 16 16" fill="none" aria-hidden="true"><path d="M2 4h12v8H2V4Z" stroke="currentColor" stroke-width="1.1"/><path d="m2.5 4.5 5.1 4.3a.6.6 0 0 0 .8 0l5.1-4.3" stroke="currentColor" stroke-width="1.1"/></svg>`;
      const iconPhone = `<svg viewBox="0 0 16 16" fill="none" aria-hidden="true"><path d="M5 2.3h1.7l.9 2.5-1.2.8c.6 1.1 1.4 2 2.5 2.5l.8-1.2 2.5.9V9.5c0 1-.8 1.8-1.8 1.8A7.9 7.9 0 0 1 3.2 4.1c0-1 .8-1.8 1.8-1.8Z" stroke="currentColor" stroke-width="1.1"/></svg>`;
      const iconLink = `<svg viewBox="0 0 16 16" fill="none" aria-hidden="true"><path d="M6.7 9.3a2 2 0 0 0 2.8 0l2.8-2.8a2 2 0 0 0-2.8-2.8L8.2 5" stroke="currentColor" stroke-width="1.1"/><path d="M9.3 6.7a2 2 0 0 0-2.8 0L3.7 9.5a2 2 0 1 0 2.8 2.8L7.8 11" stroke="currentColor" stroke-width="1.1"/></svg>`;

      const railContactLines = [];
      if (nonEmpty(basics.email)) railContactLines.push(`<div class="pv-swiss-contact-line"><span class="pv-swiss-contact-icon">${iconMail}</span><a href="mailto:${escapeHtml(basics.email)}">${escapeHtml(basics.email)}</a></div>`);
      if (nonEmpty(basics.phone)) railContactLines.push(`<div class="pv-swiss-contact-line"><span class="pv-swiss-contact-icon">${iconPhone}</span><span>${escapeHtml(basics.phone)}</span></div>`);
      if (nonEmpty(basics.url)) railContactLines.push(`<div class="pv-swiss-contact-line"><span class="pv-swiss-contact-icon">${iconLink}</span><a href="${escapeHtml(externalHref(basics.url))}" target="_blank" rel="noopener noreferrer">${escapeHtml(basics.url)}</a></div>`);

      const knownBasics = new Set(['name', 'label', 'image', 'email', 'phone', 'url', 'summary', 'location', 'profiles']);
      const humanize = (key) => key.replace(/([A-Z])/g, ' $1').replace(/^./, c => c.toUpperCase());
      const identityRows = Object.entries(basics)
        .filter(([key, value]) => !knownBasics.has(key) && !Array.isArray(value) && !isObj(value) && hasValue(value))
        .map(([key, value]) => `
          <section class="pv-swiss-side-section">
            <h2 class="pv-swiss-side-title">${escapeHtml(humanize(key))}</h2>
            <div class="pv-swiss-side-value">${nl2br(String(value))}</div>
          </section>`).join('');

      const linkItems = profiles.filter(hasValue).map(p => {
        const label = nonEmpty(p.network) ? p.network : (nonEmpty(p.url) ? p.url : 'Profile');
        const text = nonEmpty(p.username) ? `${label}: ${p.username}` : label;
        const href = nonEmpty(p.url) ? externalHref(p.url) : '';
        return href
          ? `<a href="${escapeHtml(href)}" target="_blank" rel="noopener noreferrer">${escapeHtml(text)}</a>`
          : `<span>${escapeHtml(text)}</span>`;
      });
      const linksSection = linkItems.length
        ? `<section class="pv-swiss-side-section"><h2 class="pv-swiss-side-title">Links</h2><div class="pv-swiss-side-value">${linkItems.join('<br>')}</div></section>`
        : '';

      const portrait = photoSrc
        ? `<img class="pv-swiss-portrait" src="${escapeHtml(photoSrc)}" alt="Portrait of ${escapeHtml(basics.name || 'candidate')}">`
        : `<div class="pv-swiss-portrait pv-swiss-portrait-empty" role="img" aria-label="Portrait placeholder">${portraitPlaceholderSvg}</div>`;

      return `
        <div class="pv-swiss-print-rail" aria-hidden="true"></div>
        <div class="pv-swiss-grid-layout">
          <aside class="pv-swiss-rail" data-preview-section="basics">
            ${portrait}
            <div class="pv-swiss-rail-panel">
              ${addressLines.length ? `<div class="pv-swiss-contact-card"><span class="pv-swiss-contact-icon">${iconAddress}</span><div class="pv-swiss-address">${addressLines.map(nl2br).join('<br>')}</div></div>` : ''}
              ${railContactLines.length ? `<div class="pv-swiss-contact">${railContactLines.join('')}</div>` : ''}
              <div class="pv-swiss-rail-rest">
                ${identityRows}
                ${linksSection}
                ${renderMainSections(sideKeys)}
              </div>
            </div>
          </aside>
          <div class="pv-swiss-main">
            <header class="pv-swiss-header" data-preview-section="basics">
              <h1 class="pv-name">${escapeHtml(basics.name || 'Your Name')}</h1>
              ${nonEmpty(basics.label) ? `<p class="pv-label">${escapeHtml(basics.label)}</p>` : ''}
            </header>
            ${summaryHtml}
            ${renderMainSections(mainKeys)}
          </div>
        </div>`;
    }

    // Stockholm-like: full-width masthead, wide experience column and a quiet
    // right rail for skills/languages/interests (or whichever sections are tagged sidebar).
    if (v.theme === 'stockholm') {
      const sideKeys = visibleSectionKeys.filter(key => getSectionPlacement(v, key) === 'sidebar');
      const sideSet = new Set(sideKeys);
      const mainKeys = visibleSectionKeys.filter(key => !sideSet.has(key));
      const contactItems = [];
      if (loc) contactItems.push(`<li>${escapeHtml(loc)}</li>`);
      if (nonEmpty(basics.email)) contactItems.push(`<li><a href="mailto:${escapeHtml(basics.email)}">${escapeHtml(basics.email)}</a></li>`);
      if (nonEmpty(basics.phone)) contactItems.push(`<li><a href="tel:${escapeHtml(basics.phone)}">${escapeHtml(basics.phone)}</a></li>`);
      if (nonEmpty(basics.url)) {
        contactItems.push(`<li><a href="${escapeHtml(externalHref(basics.url))}" target="_blank" rel="noopener noreferrer">${escapeHtml(basics.url)}</a></li>`);
      }
      for (const p of profiles.filter(hasValue)) {
        const label = nonEmpty(p.network) ? p.network : (nonEmpty(p.url) ? p.url : 'Profile');
        const display = nonEmpty(p.username) ? `${label} · ${p.username}` : label;
        const href = nonEmpty(p.url) ? externalHref(p.url) : '';
        contactItems.push(href
          ? `<li><a href="${escapeHtml(href)}" target="_blank" rel="noopener noreferrer">${escapeHtml(display)}</a></li>`
          : `<li>${escapeHtml(display)}</li>`);
      }
      const stockholmPhoto = photoSrc
        ? `<img class="pv-stockholm-photo" src="${escapeHtml(photoSrc)}" alt="Portrait of ${escapeHtml(basics.name || 'candidate')}">`
        : '';
      const stockholmSummary = nonEmpty(basics.summary)
        ? `<p class="pv-stockholm-summary">${nl2br(basics.summary)}</p>`
        : '';
      const rail = sideKeys.length
        ? `<aside class="pv-stockholm-rail" data-preview-section="basics">${renderMainSections(sideKeys)}</aside>`
        : '';
      const layoutClass = sideKeys.length ? 'pv-stockholm-layout' : 'pv-stockholm-layout pv-stockholm-single';
      return `
        <header class="pv-stockholm-header" data-preview-section="basics">
          ${stockholmPhoto}
          <h1 class="pv-name">${escapeHtml(basics.name || 'Your Name')}</h1>
          ${nonEmpty(basics.label) ? `<p class="pv-label">${escapeHtml(basics.label)}</p>` : ''}
          ${contactItems.length ? `<ul class="pv-stockholm-contact">${contactItems.join('')}</ul>` : ''}
          ${stockholmSummary}
        </header>
        <div class="${layoutClass}">
          <div class="pv-stockholm-main">${renderMainSections(mainKeys)}</div>
          ${rail}
        </div>`;
    }

    // Sidebar layout: photo/contact/skills/languages/interests in left rail, rest in main column.
    if (SIDEBAR_THEMES.includes(v.theme)) {
      const side = visibleSectionKeys.filter(k => getSectionPlacement(v, k) === 'sidebar');
      const sideSet = new Set(side);
      const main = visibleSectionKeys.filter(k => !sideSet.has(k));
      const photoShapeClass = v.photoShape === 'square' ? 'photo-square' : 'photo-round';
      const photo = photoSrc ? `<img class="pv-photo ${photoShapeClass}" src="${escapeHtml(photoSrc)}" alt="Profile photo">` : `<div class="pv-photo pv-photo-placeholder ${photoShapeClass}" aria-hidden="true">${escapeHtml((basics.name || 'U').trim().charAt(0).toUpperCase())}</div>`;
      const contactList = [];
      if (nonEmpty(basics.email)) contactList.push(`<li><span class="pv-k">Email</span><a href="mailto:${escapeHtml(basics.email)}">${escapeHtml(basics.email)}</a></li>`);
      if (nonEmpty(basics.phone)) contactList.push(`<li><span class="pv-k">Phone</span><span>${escapeHtml(basics.phone)}</span></li>`);
      if (nonEmpty(basics.url)) contactList.push(`<li><span class="pv-k">Web</span><a href="${escapeHtml(externalHref(basics.url))}" target="_blank" rel="noopener noreferrer">${escapeHtml(basics.url)}</a></li>`);
      if (loc) contactList.push(`<li><span class="pv-k">Location</span><span>${escapeHtml(loc)}</span></li>`);
      for (const p of profiles.filter(hasValue)) {
        const label = nonEmpty(p.network) ? p.network : 'Profile';
        const val = nonEmpty(p.username) ? p.username : (p.url || '');
        const url = nonEmpty(p.url) ? externalHref(p.url) : '';
        contactList.push(`<li><span class="pv-k">${escapeHtml(label)}</span>${url ? `<a href="${escapeHtml(url)}" target="_blank" rel="noopener noreferrer">${escapeHtml(val || label)}</a>` : `<span>${escapeHtml(val)}</span>`}</li>`);
      }
      return `
        <div class="pv-sidebar-layout">
          <aside class="pv-sidebar" data-preview-section="basics">
            ${photo}
            <div class="pv-sidebar-name">
              <div class="pv-sidebar-name-text">${escapeHtml(basics.name || 'Your Name')}</div>
              ${nonEmpty(basics.label) ? `<div class="pv-sidebar-label">${escapeHtml(basics.label)}</div>` : ''}
            </div>
            ${contactList.length ? `<section class="pv-side-section"><h2 class="pv-side-title">Contact</h2><ul class="pv-contact-list">${contactList.join('')}</ul></section>` : ''}
            ${renderMainSections(side)}
          </aside>
          <div class="pv-main">
            <div class="pv-main-header" data-preview-section="basics">
              <h1 class="pv-name">${escapeHtml(basics.name || 'Your Name')}</h1>
              ${nonEmpty(basics.label) ? `<p class="pv-label">${escapeHtml(basics.label)}</p>` : ''}
            </div>
            ${summaryHtml}
            ${renderMainSections(main)}
          </div>
        </div>`;
    }

    // Kendall-like: right rail (contact/skills/languages) + main content
    if (v.theme === 'kendall') {
      const side = visibleSectionKeys.filter(k => getSectionPlacement(v, k) === 'sidebar');
      const sideSet = new Set(side);
      const main = visibleSectionKeys.filter(k => !sideSet.has(k));
      const contactList = [];
      if (nonEmpty(basics.email)) contactList.push(`<li><span class="pv-k">Email</span><a href="mailto:${escapeHtml(basics.email)}">${escapeHtml(basics.email)}</a></li>`);
      if (nonEmpty(basics.phone)) contactList.push(`<li><span class="pv-k">Phone</span><span>${escapeHtml(basics.phone)}</span></li>`);
      if (nonEmpty(basics.url)) contactList.push(`<li><span class="pv-k">Web</span><a href="${escapeHtml(externalHref(basics.url))}" target="_blank" rel="noopener noreferrer">${escapeHtml(basics.url)}</a></li>`);
      if (loc) contactList.push(`<li><span class="pv-k">Location</span><span>${escapeHtml(loc)}</span></li>`);
      for (const p of profiles.filter(hasValue)) {
        const label = nonEmpty(p.network) ? p.network : 'Profile';
        const val = nonEmpty(p.username) ? p.username : (p.url || '');
        const url = nonEmpty(p.url) ? externalHref(p.url) : '';
        contactList.push(`<li><span class="pv-k">${escapeHtml(label)}</span>${url ? `<a href="${escapeHtml(url)}" target="_blank" rel="noopener noreferrer">${escapeHtml(val || label)}</a>` : `<span>${escapeHtml(val)}</span>`}</li>`);
      }
      return `
        ${headerHtml}
        <div class="pv-kendall-layout">
          <div class="pv-main">${summaryHtml}${renderMainSections(main)}</div>
          <aside class="pv-kendall-rail" data-preview-section="basics">
            ${contactList.length ? `<section class="pv-side-section"><h2 class="pv-side-title">Contact</h2><ul class="pv-contact-list">${contactList.join('')}</ul></section>` : ''}
            ${renderMainSections(side)}
          </aside>
        </div>`;
    }

    // Default single-column layouts
    return headerHtml + summaryHtml + renderMainSections(visibleSectionKeys);
  }

  function renderBlockSectionTable({ key, title, inner }) {
    // Single-block section (summary / freetext) rendered as a table so its title repeats on page breaks.
    return `
      <section class="pv-section" data-preview-section="${escapeHtml(key)}" title="Click to edit in the editor">
        <table class="pv-section-table">
          <thead class="pv-section-head"><tr><th><h2 class="pv-section-title">${title}</h2></th></tr></thead>
          <tbody><tr class="pv-section-row"><td>${inner}</td></tr></tbody>
        </table>
      </section>`;
  }

  function renderSectionChunks({ key, title, items, renderItem, emptyLabel }) {
    // Render a section as a table so its <thead> title repeats on print page breaks.
    const rows = items.map((item, idx) => {
      const inner = hasValue(item)
        ? renderItem(item, idx)
        : `<div class="pv-item pv-item-empty"><span class="pv-empty-pill">New ${escapeHtml(emptyLabel)} ${idx + 1}</span><span class="pv-empty-hint"> — fill it in on the left</span></div>`;
      return `<tr class="pv-section-row"><td>${inner}</td></tr>`;
    }).join('');
    return `
      <section class="pv-section" data-preview-section="${escapeHtml(key)}" title="Click to edit in the editor">
        <table class="pv-section-table">
          <thead class="pv-section-head"><tr><th><h2 class="pv-section-title">${title}</h2></th></tr></thead>
          <tbody>${rows}</tbody>
        </table>
      </section>`;
  }

  function renderCustomPreviewSection(v, key) {
    const cs = getCustomSectionByKey(v, key);
    if (!cs) return '';
    if (cs.contentType === 'pageBreak') {
      return `<div class="pv-page-break" data-preview-section="${escapeHtml(key)}" title="Manual page break"></div>`;
    }
    const title = escapeHtml(cs.name || 'Section');
    if (cs.contentType === 'text') {
      const text = cs.items?.text || '';
      if (!nonEmpty(text)) return '';
      return renderBlockSectionTable({ key, title, inner: `<div class="pv-summary">${nl2br(text)}</div>` });
    }
    const def = contentTypeDef(cs.contentType);
    if (!def || !Array.isArray(cs.items) || !cs.items.length) return '';
    return renderSectionChunks({
      key,
      title,
      defKey: def.key,
      items: cs.items,
      renderItem: (item) => renderPreviewItem(def.key, item),
      emptyLabel: def.itemLabel || 'entry'
    });
  }

  function renderPreviewSection(def, value) {
    const title = escapeHtml(def.label);
    if (def.type === 'object') {
      // meta or other object sections (meta is normally hidden from preview, but keep safe)
      const entries = Object.entries(isObj(value) ? value : {}).filter(([, val]) => hasValue(val));
      if (!entries.length) return '';
      let inner = `<div class="pv-meta-grid">`;
      for (const [k, val] of entries) {
        if (isObj(val) || Array.isArray(val)) continue;
        inner += `<div class="pv-meta-item"><span class="pv-meta-k">${escapeHtml(k)}</span> <span class="pv-meta-v">${escapeHtml(String(val))}</span></div>`;
      }
      inner += `</div>`;
      return renderBlockSectionTable({ key: def.key, title, inner });
    }

    if (Array.isArray(value)) {
      if (!value.length) return '';
      return renderSectionChunks({
        key: def.key,
        title,
        defKey: def.key,
        items: value,
        renderItem: (item) => renderPreviewItem(def.key, item),
        emptyLabel: def.itemLabel || 'entry'
      });
    }
    return '';
  }

  function renderPreviewItem(key, item) {
    const it = isObj(item) ? item : {};
    switch (key) {
      case 'work': return renderWorkLikeItem({
        title: it.position,
        type: it.type,
        subtitle: it.name,
        url: it.url,
        date: formatDateRange(it.startDate, it.endDate),
        location: it.location,
        description: it.description,
        summary: it.summary,
        highlights: it.highlights
      });
      case 'volunteer': return renderWorkLikeItem({
        title: it.position,
        subtitle: it.organization,
        url: it.url,
        date: formatDateRange(it.startDate, it.endDate),
        summary: it.summary,
        highlights: it.highlights
      });
      case 'education': {
        const eduSummary = [];
        if (nonEmpty(it.score)) eduSummary.push(`Score: ${it.score}`);
        if (nonEmpty(it.summary)) eduSummary.push(String(it.summary));
        return renderWorkLikeItem({
          title: [it.studyType, it.area].filter(nonEmpty).join(' in '),
          subtitle: it.institution,
          url: it.url,
          date: formatDateRange(it.startDate, it.endDate),
          summary: eduSummary.join('\n'),
          highlights: (Array.isArray(it.courses) && it.courses.length) ? [`Courses: ${it.courses.filter(nonEmpty).join(', ')}`] : []
        });
      }
      case 'awards': return renderWorkLikeItem({
        title: it.title,
        subtitle: it.awarder,
        date: it.date,
        summary: it.summary
      });
      case 'certificates': {
        const certSummary = [];
        if (nonEmpty(it.credentialId)) certSummary.push(`Credential ID: ${it.credentialId}`);
        if (nonEmpty(it.expiryDate)) certSummary.push(`Valid until: ${it.expiryDate}`);
        if (nonEmpty(it.summary)) certSummary.push(String(it.summary));
        return renderWorkLikeItem({
          title: it.name,
          subtitle: it.issuer,
          url: it.url,
          date: it.date,
          summary: certSummary.join('\n')
        });
      }
      case 'publications': return renderWorkLikeItem({
        title: it.name,
        subtitle: it.publisher,
        url: it.url,
        date: it.releaseDate,
        summary: it.summary
      });
      case 'skills': return renderSkillItem(it);
      case 'languages': return renderLanguageItem(it);
      case 'interests': return renderSkillItem({ name: it.name, level: '', keywords: it.keywords });
      case 'references': return `
        <div class="pv-item">
          ${nonEmpty(it.name) ? `<div class="pv-item-title">${escapeHtml(it.name)}</div>` : ''}
          ${nonEmpty(it.reference) ? `<div class="pv-item-summary">${nl2br(it.reference)}</div>` : ''}
        </div>`;
      case 'projects': return renderWorkLikeItem({
        title: it.name,
        subtitle: it.entity || it.type,
        url: it.url,
        date: formatDateRange(it.startDate, it.endDate),
        summary: it.description,
        highlights: it.highlights,
        keywords: it.keywords,
        roles: it.roles
      });
      default: return renderGenericItem(it);
    }
  }

  function renderWorkLikeItem({ title, type, subtitle, url, date, location, description, summary, highlights, keywords, roles }) {
    const hasHighlights = Array.isArray(highlights) && highlights.filter(nonEmpty).length;
    const hasKeywords = Array.isArray(keywords) && keywords.filter(nonEmpty).length;
    const hasRoles = Array.isArray(roles) && roles.filter(nonEmpty).length;
    const link = nonEmpty(url) ? externalHref(url) : '';
    const workTypeHtml = nonEmpty(type) ? ` <span class="pv-work-type">(${escapeHtml(type)})</span>` : '';
    const titleHtml = nonEmpty(title) ? `${escapeHtml(title)}${workTypeHtml}` : (nonEmpty(type) ? escapeHtml(type) : '');
    const subHtml = nonEmpty(subtitle) ? escapeHtml(subtitle) : '';

    if (renderLayoutTheme === 'swiss-grid') {
      const orgHtml = subHtml
        ? (link
          ? `<a class="pv-swiss-org" href="${escapeHtml(link)}" target="_blank" rel="noopener noreferrer">${subHtml}</a>`
          : `<span class="pv-swiss-org">${subHtml}</span>`)
        : '';
      const metaParts = [];
      if (nonEmpty(location) || nonEmpty(description)) metaParts.push(escapeHtml([location, description].filter(nonEmpty).join(' · ')));
      if (hasRoles) metaParts.push(`Roles: ${escapeHtml(roles.filter(nonEmpty).join(', '))}`);
      return `
        <div class="pv-item pv-swiss-item">
          <div class="pv-swiss-entry-left">
            ${orgHtml}
            ${metaParts.map(m => `<div class="pv-swiss-entry-meta">${m}</div>`).join('')}
            ${nonEmpty(date) ? `<div class="pv-swiss-entry-date">${escapeHtml(date)}</div>` : ''}
          </div>
          <div class="pv-swiss-entry-right">
            ${titleHtml ? `<div class="pv-swiss-entry-title">${titleHtml}</div>` : ''}
            ${nonEmpty(summary) ? `<div class="pv-item-summary">${nl2br(summary)}</div>` : ''}
            ${hasHighlights ? `<ul class="pv-highlights">${highlights.filter(nonEmpty).map(h => `<li>${nl2br(h)}</li>`).join('')}</ul>` : ''}
            ${hasKeywords ? `<div class="pv-keywords">${keywords.filter(nonEmpty).map(k => `<span class="pv-tag">${escapeHtml(k)}</span>`).join('')}</div>` : ''}
          </div>
        </div>`;
    }

    if (renderLayoutTheme === 'stockholm') {
      const metaText = [
        location,
        description,
        hasRoles ? `Roles: ${roles.filter(nonEmpty).join(', ')}` : ''
      ].filter(nonEmpty).join(' · ');
      const subLine = subHtml
        ? (link
          ? `<a class="pv-stockholm-item-sub" href="${escapeHtml(link)}" target="_blank" rel="noopener noreferrer">${subHtml}</a>`
          : `<span class="pv-stockholm-item-sub">${subHtml}</span>`)
        : '';
      return `
        <div class="pv-item pv-stockholm-item">
          <div class="pv-stockholm-item-head">
            <div class="pv-stockholm-item-title">${titleHtml}</div>
            ${nonEmpty(date) ? `<div class="pv-stockholm-item-date">${escapeHtml(date)}</div>` : ''}
          </div>
          ${subLine}
          ${metaText ? `<div class="pv-stockholm-item-meta">${escapeHtml(metaText)}</div>` : ''}
          ${nonEmpty(summary) ? `<div class="pv-stockholm-item-summary">${nl2br(summary)}</div>` : ''}
          ${hasHighlights ? `<ul class="pv-stockholm-highlights">${highlights.filter(nonEmpty).map(h => `<li>${nl2br(h)}</li>`).join('')}</ul>` : ''}
          ${hasKeywords ? `<div class="pv-stockholm-keywords">${keywords.filter(nonEmpty).map(escapeHtml).join(' · ')}</div>` : ''}
        </div>`;
    }

    return `
      <div class="pv-item">
        <div class="pv-item-header">
          <div class="pv-item-main">
            <div class="pv-item-title-line">
              ${titleHtml ? `<span class="pv-item-title">${titleHtml}</span>` : ''}
              ${titleHtml && subHtml ? `<span class="pv-item-at"> · </span>` : ''}
              ${subHtml ? (link ? `<a class="pv-item-subtitle" href="${escapeHtml(link)}" target="_blank" rel="noopener noreferrer">${subHtml}</a>` : `<span class="pv-item-subtitle">${subHtml}</span>`) : ''}
            </div>
            ${nonEmpty(location) || nonEmpty(description) ? `<div class="pv-item-meta">${escapeHtml([location, description].filter(nonEmpty).join(' · '))}</div>` : ''}
            ${hasRoles ? `<div class="pv-item-meta">Roles: ${escapeHtml(roles.filter(nonEmpty).join(', '))}</div>` : ''}
          </div>
          ${nonEmpty(date) ? `<div class="pv-item-date">${escapeHtml(date)}</div>` : ''}
        </div>
        ${nonEmpty(summary) ? `<div class="pv-item-summary">${nl2br(summary)}</div>` : ''}
        ${hasHighlights ? `<ul class="pv-highlights">${highlights.filter(nonEmpty).map(h => `<li>${nl2br(h)}</li>`).join('')}</ul>` : ''}
        ${hasKeywords ? `<div class="pv-keywords">${keywords.filter(nonEmpty).map(k => `<span class="pv-tag">${escapeHtml(k)}</span>`).join('')}</div>` : ''}
      </div>`;
  }

  function renderSkillItem(it) {
    const keywords = Array.isArray(it.keywords) ? it.keywords.filter(nonEmpty) : [];
    if (!nonEmpty(it.name) && !keywords.length) return '';
    if (renderLayoutTheme === 'stockholm') {
      const meta = [it.level, ...keywords].filter(nonEmpty).map(escapeHtml).join(' · ');
      return `
        <div class="pv-stockholm-skill">
          <div class="pv-stockholm-skill-name">${escapeHtml(it.name || '')}</div>
          ${meta ? `<div class="pv-stockholm-skill-meta">${meta}</div>` : ''}
        </div>`;
    }
    return `
      <div class="pv-skill">
        <div class="pv-skill-name">${escapeHtml(it.name || '')}${nonEmpty(it.level) ? ` <span class="pv-skill-level">(${escapeHtml(it.level)})</span>` : ''}</div>
        ${keywords.length ? `<div class="pv-keywords">${keywords.map(k => `<span class="pv-tag">${escapeHtml(k)}</span>`).join('')}</div>` : ''}
      </div>`;
  }

  function renderLanguageItem(it) {
    if (!nonEmpty(it.language) && !nonEmpty(it.fluency)) return '';
    if (renderLayoutTheme === 'stockholm') {
      return `
        <div class="pv-stockholm-skill">
          <div class="pv-stockholm-skill-name">${escapeHtml(it.language || '')}</div>
          ${nonEmpty(it.fluency) ? `<div class="pv-stockholm-skill-meta">${escapeHtml(it.fluency)}</div>` : ''}
        </div>`;
    }
    return `
      <div class="pv-skill pv-language">
        <span class="pv-skill-name">${escapeHtml(it.language || '')}</span>
        ${nonEmpty(it.fluency) ? `<span class="pv-skill-level"> — ${escapeHtml(it.fluency)}</span>` : ''}
      </div>`;
  }

  function renderGenericItem(it) {
    const entries = Object.entries(it).filter(([, v]) => hasValue(v) && !Array.isArray(v) && !isObj(v));
    if (!entries.length) return '';
    return `<div class="pv-item"><div class="pv-item-summary">${entries.map(([k,v]) => `<strong>${escapeHtml(k)}:</strong> ${escapeHtml(String(v))}`).join('<br>')}</div></div>`;
  }

  // ---------- Paper / page guides ----------
  function getPaperMetrics() {
    const size = db.settings?.paperSize === 'letter' ? 'letter' : 'a4';
    const mmToPx = (mm) => (mm / 25.4) * 96; // CSS px at 96dpi baseline
    const pageMm = size === 'letter' ? { w: 215.9, h: 279.4 } : { w: 210, h: 297 };
    const marginMm = Number.isFinite(Number(db.settings?.printMarginMm)) ? Math.max(0, Number(db.settings.printMarginMm)) : 14;
    const lines = Number.isFinite(Number(db.settings?.pageBreakLines)) ? Number(db.settings.pageBreakLines) : 0;
    const lineMm = 4.76; // ~18px line at 96dpi; used as the print-break correction step
    // Positive nudge => larger bottom margin => content box is shorter => breaks happen earlier.
    const bottomMarginMm = Math.max(0, marginMm + lines * lineMm);
    const printableHeightPx = Math.max(120, mmToPx(pageMm.h - marginMm - bottomMarginMm));
    return { size, pageMm, marginMm, bottomMarginMm, lines, lineMm, printableHeightPx };
  }

  function applyPrintSettings() {
    const { size, marginMm, bottomMarginMm } = getPaperMetrics();
    document.documentElement.dataset.paper = size;
    const v = activeVariant();
    const theme = v?.theme || 'classic';
    let style = document.getElementById('print-page-style');
    if (!style) {
      style = document.createElement('style');
      style.id = 'print-page-style';
      document.head.appendChild(style);
    }
    const bottom = Number(bottomMarginMm.toFixed(2));
    // Top/bottom margins are real @page margins so they repeat on every printed
    // page (including after manual and automatic page breaks). Left/right are
    // internal padding per theme, preserving flush rails and full-bleed headers.
    const pageSize = size === 'letter' ? 'letter' : 'A4';
    // Keep the printer page box at 0 and paint the configured spacing as
    // cloned padding on the content. box-decoration-break: clone repeats that
    // padding on every printed page fragment, so it also works when the
    // browser print dialog sets page margins to "None".
    style.textContent = `@page { size: ${pageSize}; margin: 0; }
@media print {
  .resume-preview {
    --print-pad-x: ${marginMm}mm;
    --print-pad-top: ${marginMm}mm;
    --print-pad-bottom: ${bottom}mm;
    box-decoration-break: clone;
    -webkit-box-decoration-break: clone;
  }
  .resume-preview:not(.theme-swiss-grid) { padding: var(--print-pad-top) var(--print-pad-x) var(--print-pad-bottom) !important; }
  .resume-preview.theme-kendall { padding: var(--print-pad-top) var(--print-pad-x) var(--print-pad-bottom) !important; }
  .resume-preview.theme-swiss-grid { padding: 0 !important; }
  .resume-preview.theme-swiss-grid .pv-swiss-main {
    padding-top: ${marginMm}mm !important;
    padding-right: ${marginMm}mm !important;
    padding-bottom: ${bottom}mm !important;
    padding-left: 24pt !important;
    box-decoration-break: clone;
    -webkit-box-decoration-break: clone;
  }
  .resume-preview.theme-swiss-grid .pv-swiss-rail {
    padding-top: ${marginMm}mm !important;
    padding-bottom: ${bottom}mm !important;
    box-decoration-break: clone;
    -webkit-box-decoration-break: clone;
  }
  .resume-preview.theme-swiss-grid .pv-swiss-portrait { margin-top: -${marginMm}mm !important; }
  /* Let the rail content fragment naturally in Firefox too; padding moves to
     the direct children so the rail block itself isn't treated as monolithic. */
  .resume-preview.theme-swiss-grid .pv-swiss-rail-rest { display: contents !important; }
  .resume-preview.theme-swiss-grid .pv-swiss-rail-rest > * {
    padding-left: 18pt !important;
    padding-right: 10pt !important;
  }
}`;
    // Also update the CSSPageRule size directly so Firefox print preview sees
    // the selected paper size even when the injected style is dynamic.
    for (const sheet of Array.from(document.styleSheets)) {
      let rules;
      try { rules = sheet.cssRules; } catch (e) { continue; }
      for (const rule of Array.from(rules || [])) {
        if (!rule || rule.type !== 6) continue; // CSSRule.PAGE_RULE
        try { rule.style.setProperty('size', pageSize); } catch (e) {}
      }
    }
  }

  function renderPageGuides() {
    const wrap = $('previewPageWrap');
    const guides = $('pageGuides');
    const preview = $('resumePreview');
    if (!wrap || !guides || !preview) return;
    const show = db.settings?.showPageBreaks !== false;
    guides.style.display = show ? 'block' : 'none';
    guides.innerHTML = '';
    if (!show) return;
    const { printableHeightPx, size, pageMm, marginMm, lines } = getPaperMetrics();
    // Approximate printable content height. This is a guide; real pagination depends on browser/fonts.
    const height = preview.scrollHeight;
    const pages = Math.max(1, Math.ceil((height - 2) / printableHeightPx));
    for (let i = 1; i < pages; i++) {
      const y = i * printableHeightPx;
      const line = document.createElement('div');
      line.className = 'page-guide';
      line.style.top = `${y}px`;
      line.innerHTML = `<span class="page-guide-label">Approx. page break ${i} (${size.toUpperCase()})</span>`;
      guides.appendChild(line);
    }
    const badge = document.createElement('div');
    badge.className = 'page-count-badge';
    badge.title = `Guides based on ${size.toUpperCase()} ${pageMm.w}×${pageMm.h}mm, ${marginMm}mm margins, nudge ${lines} line(s). The nudge also shifts real print breaks via the @page bottom margin; use a manual page break for exact control.`;
    badge.textContent = `~${pages} page${pages === 1 ? '' : 's'} · ${size.toUpperCase()}`;
    guides.appendChild(badge);
  }

  // ---------- Preview scroll sync ----------
  let lastSyncedSection = '';
  let previewUserScrolledAt = 0;
  let addSectionAnchorKey = null;

  function syncPreviewToSection(key, behavior = 'smooth') {
    if (!key) return;
    const preview = $('resumePreview');
    const panel = preview.closest('.preview-panel');
    const target = preview.querySelector(`[data-preview-section="${CSS.escape(key)}"]`);
    if (!panel || !target) return;
    // Don't fight the user if they manually scrolled the preview recently.
    if (Date.now() - previewUserScrolledAt < 1200 && behavior === 'smooth') return;
    if (key === lastSyncedSection && behavior === 'smooth') return;
    lastSyncedSection = key;

    const panelRect = panel.getBoundingClientRect();
    const targetRect = target.getBoundingClientRect();
    const top = targetRect.top - panelRect.top + panel.scrollTop - 24;
    panel.scrollTo({ top: Math.max(0, top), behavior });
  }

  function sectionKeyLabel(v, key) {
    if (key === 'basics') return 'Basics';
    if (key === 'meta') return 'Meta';
    if (key.startsWith('cs:')) {
      const cs = getCustomSectionByKey(v, key);
      return cs?.name || 'Custom section';
    }
    return SECTION_BY_KEY[key]?.label || key;
  }

  // Find the section currently at the top of the preview viewport. Side/rail
  // containers are skipped; their child sections participate normally.
  function getCurrentViewingSectionKey() {
    const v = activeVariant();
    const preview = $('resumePreview');
    const panel = document.querySelector('.preview-panel');
    if (preview && panel) {
      const pr = panel.getBoundingClientRect();
      const top = pr.top + 24;
      const bottom = pr.bottom;
      const left = pr.left;
      const right = pr.right;
      if (bottom > top && right > left) {
        const keys = (v.sectionOrder || []).filter(k => k === 'basics' || k.startsWith('cs:') || SECTION_BY_KEY[k]);
        let crossing = null;
        let nearest = null;
        let nearestDist = Infinity;
        for (const key of keys) {
          let els = [];
          try { els = [...preview.querySelectorAll(`[data-preview-section="${CSS.escape(key)}"]`)]; } catch (e) { els = []; }
          for (const el of els) {
            if (el.matches('.pv-swiss-rail, .pv-sidebar, .pv-kendall-rail, .pv-stockholm-rail')) continue;
            const r = el.getBoundingClientRect();
            if ((r.width === 0 && r.height === 0) || r.right <= left || r.left >= right || r.bottom <= top || r.top >= bottom) continue;
            if (r.top <= top + 12 && r.bottom > top) {
              if (!crossing) crossing = key;
            }
            const dist = Math.abs(r.top - top);
            if (dist < nearestDist) { nearestDist = dist; nearest = key; }
          }
        }
        if (crossing) return crossing;
        if (nearest) return nearest;
      }
    }
    return getTopEditorSectionKey() || 'basics';
  }

  function insertSectionAfter(v, key, anchorKey) {
    const order = Array.isArray(v.sectionOrder) ? v.sectionOrder.slice() : [...SECTION_ORDER_DEFAULT];
    const existing = order.indexOf(key);
    if (existing >= 0) order.splice(existing, 1);
    let insertAt = order.length;
    if (anchorKey && anchorKey !== key) {
      const anchorIdx = order.indexOf(anchorKey);
      if (anchorIdx >= 0) insertAt = anchorIdx + 1;
    }
    order.splice(insertAt, 0, key);
    v.sectionOrder = order;
  }

  function updateAddSectionAnchorHint() {
    const hint = $('addSectionAnchorHint');
    if (!hint) return;
    const v = activeVariant();
    if (!addSectionAnchorKey) {
      hint.textContent = 'The new section will be added to the end of the CV.';
      return;
    }
    hint.textContent = `Will be added after “${sectionKeyLabel(v, addSectionAnchorKey)}” (current view) and scrolled into view.`;
  }

  function openAddSectionModal() {
    const modal = $('addSectionModal');
    if (!modal) return;
    addSectionAnchorKey = getCurrentViewingSectionKey();
    renderAddSectionSelect();
    updateAddSectionAnchorHint();
    modal.hidden = false;
    const sel = $('addSectionSelect');
    if (sel) sel.focus();
  }

  function closeAddSectionModal() {
    const modal = $('addSectionModal');
    if (modal) modal.hidden = true;
    addSectionAnchorKey = null;
    const fab = $('btnOpenAddSection');
    if (fab) fab.focus();
  }

  function addSectionFromModal() {
    const selVal = $('addSectionSelect')?.value;
    if (!selVal) return;
    const v = activeVariant();
    const anchor = addSectionAnchorKey;
    let key = null;

    if (selVal === '__pagebreak__') {
      const cs = { id: uid(), name: 'Page break', contentType: 'pageBreak', visible: true, items: {} };
      v.customSections = Array.isArray(v.customSections) ? v.customSections : [];
      v.customSections.push(cs);
      key = 'cs:' + cs.id;
      v.visibleSections[key] = true;
    } else if (selVal === '__custom__') {
      const name = ($('customSectionName')?.value || '').trim() || 'Custom section';
      const type = $('customSectionType')?.value || 'text';
      const cs = makeCustomSection(name, type);
      v.customSections = Array.isArray(v.customSections) ? v.customSections : [];
      v.customSections.push(cs);
      key = 'cs:' + cs.id;
      v.visibleSections[key] = true;
      if ($('customSectionName')) $('customSectionName').value = '';
    } else {
      const def = SECTION_BY_KEY[selVal];
      if (!def) return;
      key = selVal;
      v.visibleSections[key] = true;
      if (v.resume[key] === undefined) v.resume[key] = def.type === 'array' ? [] : {};
    }

    insertSectionAfter(v, key, anchor);
    syncCustomStore(v);
    syncResumeMetaFields(v);
    persistNow();
    renderAll();
    closeAddSectionModal();
    requestAnimationFrame(() => {
      const el = document.querySelector(`.section-card[data-section="${CSS.escape(key)}"]`);
      if (el) {
        el.scrollIntoView({ behavior: 'smooth', block: 'center' });
        el.style.boxShadow = '0 0 0 3px #bfdbfe';
        setTimeout(() => { el.style.boxShadow = ''; }, 900);
        const firstField = el.querySelector('.section-body input, .section-body textarea, .section-body select');
        if (firstField) firstField.focus({ preventScroll: true });
      }
      lastSyncedSection = '';
      previewUserScrolledAt = 0;
      syncPreviewToSection(key, 'smooth');
    });
  }

  function getTopEditorSectionKey() {
    const cards = [...document.querySelectorAll('.section-card[data-section]')];
    if (!cards.length) return null;
    const editor = document.querySelector('.editor-panel');
    const anchor = (editor ? editor.getBoundingClientRect().top : 0) + 120;
    let best = cards[0].dataset.section;
    for (const card of cards) {
      const r = card.getBoundingClientRect();
      if (r.top <= anchor) best = card.dataset.section;
      else break;
    }
    // if we're near the very top of the editor, show basics/header
    const atTop = editor ? editor.scrollTop < 40 : window.scrollY < 60;
    if (atTop) return 'basics';
    return best;
  }

  function schedulePreviewSync(behavior = 'smooth') {
    window.requestAnimationFrame(() => {
      const key = getTopEditorSectionKey();
      if (key) syncPreviewToSection(key, behavior);
    });
  }

  // ---------- Wiring / init ----------
  function bindEvents() {
    $('variantSelect').addEventListener('change', (e) => setActive(e.target.value));
    $('variantTarget').addEventListener('input', (e) => { activeVariant().target = e.target.value; persist(); renderVariantControls(); renderPreview(); $('saveStatus').textContent='Saving...'; $('saveStatus').classList.add('saving'); });
    $('variantLanguage').addEventListener('input', (e) => {
      const v = activeVariant();
      v.language = e.target.value;
      v.resume.meta = isObj(v.resume.meta) ? v.resume.meta : {};
      v.resume.meta.language = e.target.value;
      persist(); renderPreview(); renderVariantControls(); $('saveStatus').textContent='Saving...'; $('saveStatus').classList.add('saving');
    });
    $('variantTheme').addEventListener('change', (e) => { activeVariant().theme = e.target.value; persistNow(); renderEditor(); renderPreview(); });
    const colorSel = $('variantColor');
    if (colorSel) colorSel.addEventListener('change', (e) => { activeVariant().color = e.target.value; persistNow(); renderPreview(); });
    const photoShapeSel = $('photoShape');
    if (photoShapeSel) photoShapeSel.addEventListener('change', (e) => { activeVariant().photoShape = e.target.value; persistNow(); renderPreview(); });

    // Meta / top fields
    const bindMeta = (id, fn) => { const el=$(id); if(el) el.addEventListener('input', fn); };
    bindMeta('metaVersion', (e) => { const v=activeVariant(); v.resume.meta=isObj(v.resume.meta)?v.resume.meta:{}; v.resume.meta.version=e.target.value; persistAndRenderPreview({ bumpVersion: false }); renderVariantControls(); });
    bindMeta('metaCanonical', (e) => { const v=activeVariant(); v.resume.meta=isObj(v.resume.meta)?v.resume.meta:{}; v.resume.meta.canonical=e.target.value; persistAndRenderPreview({ bumpVersion: false }); });
    bindMeta('metaStatus', (e) => { const v=activeVariant(); v.resume.meta=isObj(v.resume.meta)?v.resume.meta:{}; v.resume.meta.status=e.target.value; persistAndRenderPreview({ bumpVersion: false }); });
    const bump = $('btnBumpVersion');
    if (bump) bump.addEventListener('click', () => { const v=activeVariant(); v.resume.meta=isObj(v.resume.meta)?v.resume.meta:{}; v.resume.meta.version=bumpSemver(v.resume.meta.version||'1.0.0'); persistAndRenderPreview({ bumpVersion:false }); renderVariantControls(); });

    $('btnNewVariant').addEventListener('click', () => createVariant(null));
    $('btnDuplicateVariant').addEventListener('click', () => createVariant(activeVariant()));
    $('btnDeleteVariant').addEventListener('click', deleteActiveVariant);

    $('btnExportResume').addEventListener('click', exportActiveResume);
    $('btnExportDb').addEventListener('click', exportDb);
    $('importFile').addEventListener('change', async (e) => {
      const file = e.target.files && e.target.files[0];
      await handleImportFile(file);
      e.target.value = ''; // allow re-importing same file
    });

    $('btnPrint').addEventListener('click', () => { applyPrintSettings(); window.print(); });

    const resetBtn = $('btnResetDemo');
    if (resetBtn) resetBtn.addEventListener('click', () => {
      if (!confirm('Clear locally saved CV data in this browser and reload the sample CV?')) return;
      localStorage.removeItem('cv-editor-db-v2');
      localStorage.removeItem('cv-editor-db-v1');
      location.reload();
    });

    const paperSel = $('paperSize');
    if (paperSel) paperSel.addEventListener('change', (e) => {
      db.settings = db.settings || {};
      db.settings.paperSize = e.target.value === 'letter' ? 'letter' : 'a4';
      persistNow();
      renderPreview();
    });
    const showBreaks = $('showPageBreaks');
    if (showBreaks) showBreaks.addEventListener('change', (e) => {
      db.settings = db.settings || {};
      db.settings.showPageBreaks = e.target.checked;
      persistNow();
      renderPageGuides();
    });
    const marginInput = $('printMarginTB');
    if (marginInput) marginInput.addEventListener('input', (e) => {
      db.settings = db.settings || {};
      const n = Number(e.target.value);
      db.settings.printMarginMm = Number.isFinite(n) ? Math.max(0, n) : 14;
      persistNow();
      renderPreview();
    });
    const linesInput = $('pageBreakLines');
    if (linesInput) linesInput.addEventListener('input', (e) => {
      db.settings = db.settings || {};
      const n = Number(e.target.value);
      db.settings.pageBreakLines = Number.isFinite(n) ? n : 0;
      persistNow();
      applyPrintSettings();
      renderPageGuides();
    });
    const lineBreakSel = $('lineBreakMode');
    if (lineBreakSel) lineBreakSel.addEventListener('change', (e) => {
      db.settings = db.settings || {};
      db.settings.lineBreakMode = e.target.value === 'word' ? 'word' : 'cut';
      persistNow();
      renderPreview();
    });

    $('addSectionSelect').addEventListener('change', syncCustomSectionFields);
    const openAddBtn = $('btnOpenAddSection');
    if (openAddBtn) openAddBtn.addEventListener('click', openAddSectionModal);
    const closeAddBtn = $('btnCloseAddSection');
    if (closeAddBtn) closeAddBtn.addEventListener('click', closeAddSectionModal);
    const cancelAddBtn = $('btnCancelAddSection');
    if (cancelAddBtn) cancelAddBtn.addEventListener('click', closeAddSectionModal);
    const addModal = $('addSectionModal');
    if (addModal) {
      addModal.addEventListener('click', (e) => {
        if (e.target === addModal) closeAddSectionModal();
      });
    }
    document.addEventListener('keydown', (e) => {
      const modal = $('addSectionModal');
      if (e.key === 'Escape' && modal && !modal.hidden) closeAddSectionModal();
    });
    $('btnAddSection').addEventListener('click', addSectionFromModal);

    document.addEventListener('dragover', (e) => { dragPointerY = e.clientY; });
    document.addEventListener('dragend', () => stopDragAutoScroll());
    document.addEventListener('drop', () => stopDragAutoScroll());

    // Sync preview to the section being edited/focused.
    const editor = $('sectionsEditor');
    editor.addEventListener('focusin', (e) => {
      const card = e.target.closest('.section-card[data-section]');
      if (card) { lastSyncedSection = ''; previewUserScrolledAt = 0; syncPreviewToSection(card.dataset.section, 'smooth'); }
    });
    editor.addEventListener('click', (e) => {
      const card = e.target.closest('.section-card[data-section]');
      if (card) { lastSyncedSection = ''; previewUserScrolledAt = 0; syncPreviewToSection(card.dataset.section, 'smooth'); }
    });

    // Follow editor scroll position so preview mirrors form position.
    // The editor panel is now its own scroll container (header stays fixed).
    let scrollTicking = false;
    const onEditorScroll = () => {
      if (scrollTicking) return;
      scrollTicking = true;
      window.requestAnimationFrame(() => {
        scrollTicking = false;
        // Only auto-follow when user is interacting with editor side.
        const panel = document.querySelector('.preview-panel');
        if (panel && panel.matches(':hover')) return;
        schedulePreviewSync('auto');
      });
    };
    editor.addEventListener('scroll', onEditorScroll, { passive: true });
    window.addEventListener('scroll', onEditorScroll, { passive: true });

    // Mark manual preview scrolling so auto-sync doesn't fight it.
    const previewPanel = document.querySelector('.preview-panel');
    previewPanel.addEventListener('wheel', () => { previewUserScrolledAt = Date.now(); }, { passive: true });
    previewPanel.addEventListener('touchstart', () => { previewUserScrolledAt = Date.now(); }, { passive: true });
    previewPanel.addEventListener('pointerdown', () => { previewUserScrolledAt = Date.now(); });

    // Delegate preview section clicks (no inline handlers in rendered HTML).
    const resumePreviewEl = $('resumePreview');
    if (resumePreviewEl) {
      resumePreviewEl.addEventListener('click', (e) => {
        if (e.target.closest('a, button, input, textarea, select')) return;
        const sec = e.target.closest('[data-preview-section]');
        if (sec && typeof window.__cvJumpTo === 'function') {
          window.__cvJumpTo(sec.dataset.previewSection);
        }
      });
    }

    // jump from preview to editor
    window.__cvJumpTo = (key) => {
      const v = activeVariant();
      if (!v.visibleSections[key]) {
        v.visibleSections[key] = true;
        persistNow();
        renderAll();
      }
      const el = document.querySelector(`.section-card[data-section="${CSS.escape(key)}"]`);
      if (el) {
        el.scrollIntoView({ behavior: 'smooth', block: 'start' });
        el.style.boxShadow = '0 0 0 3px #bfdbfe';
        setTimeout(() => { el.style.boxShadow = ''; }, 900);
        const body = el.querySelector('.section-body');
        if (body && body.classList.contains('collapsed')) {
          body.classList.remove('collapsed');
          el.querySelector('.section-header')?.setAttribute('aria-expanded', 'true');
        }
      }
    };
  }

  function signalRenderReady() {
    if (!IS_RENDER_MODE) return;
    const markReady = () => {
      document.documentElement.setAttribute('data-cv-render-ready', '1');
      globalThis.__CV_READY__ = true;
    };
    const waitForImages = () => {
      const images = [...document.querySelectorAll('#resumePreview img')];
      Promise.all(images.map(img => img.complete ? Promise.resolve() : new Promise(resolve => {
        img.addEventListener('load', resolve, { once: true });
        img.addEventListener('error', resolve, { once: true });
      }))).then(() => {
        if (document.fonts && document.fonts.ready) document.fonts.ready.then(markReady, markReady);
        else markReady();
      });
    };
    if (document.readyState === 'complete') waitForImages();
    else window.addEventListener('load', waitForImages, { once: true });
    // Safety net so a slow remote image never blocks the PDF indefinitely.
    setTimeout(markReady, 8000);
  }

  function renderAll() {
    if (!IS_RENDER_MODE) {
      renderVariantControls();
      renderAddSectionSelect();
      renderEditor();
    }
    renderPreview();
    if (IS_RENDER_MODE) signalRenderReady();
  }

  // ---------- Boot ----------
  document.addEventListener('DOMContentLoaded', () => {
    bindEvents();
    renderAll();
    // ensure initial save exists (no-op in headless render mode)
    persistNow();
    // Recompute page guides when content reflows (window resize, fonts, etc.)
    window.addEventListener('resize', debounce(() => renderPageGuides(), 150));
  });

})();
