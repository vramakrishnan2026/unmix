// "About you": an optional card asking for an age group and a first name, so
// the stats page can show who uses Unmix. Shown once on the first screen; it
// can be reopened from the footer. Under-18s are asked to check with a parent
// before giving a name, and the name is only sent with that box ticked.

import { track } from './telemetry.js';

const KEY = 'unmix-about';
const AGES = [
  ['5-8', '5–8'], ['9-12', '9–12'], ['13-17', '13–17'], ['18-24', '18–24'],
  ['25-40', '25–40'], ['41-60', '41–60'], ['60+', 'Over 60'],
];
const KID = new Set(['5-8', '9-12', '13-17']);
const $ = (id) => document.getElementById(id);

function load() { try { return JSON.parse(localStorage.getItem(KEY) || 'null'); } catch { return null; } }
function store(v) { try { localStorage.setItem(KEY, JSON.stringify(v)); } catch { /* storage off */ } }

export function setupAbout() {
  const form = $('about'), ages = $('aboutAges'), nameRow = $('aboutNameRow'), name = $('aboutName');
  const okRow = $('aboutOkRow'), ok = $('aboutOk'), kidNote = $('aboutKidNote'), save = $('aboutSave');
  let age = '';

  for (const [v, label] of AGES) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'chip';
    b.textContent = label;
    b.dataset.age = v;
    b.setAttribute('aria-pressed', 'false');
    b.onclick = () => pick(v);
    ages.append(b);
  }

  function pick(v) {
    age = v;
    for (const b of ages.children) b.setAttribute('aria-pressed', String(b.dataset.age === v));
    const kid = KID.has(v);
    nameRow.hidden = false;
    okRow.hidden = !kid;
    kidNote.hidden = !kid;
    save.disabled = false;
  }

  function open() {
    const v = load();
    name.value = v?.name || '';
    ok.checked = !!v?.parentOk;
    if (v?.age) pick(v.age);
    form.hidden = false;
  }

  form.addEventListener('submit', (e) => {
    e.preventDefault();
    if (!age) return;
    const kid = KID.has(age);
    const typed = name.value.trim().replace(/\s+/g, ' ').slice(0, 30);
    const shareName = typed && (!kid || ok.checked);
    store({ age, name: typed, parentOk: kid ? ok.checked : null, saved: Date.now() });
    track('about', { age, name: shareName ? typed : '', parentOk: kid ? ok.checked : true });
    form.hidden = true;
  });
  $('aboutSkip').addEventListener('click', () => {
    const v = load();
    if (!v) store({ skipped: Date.now() });
    form.hidden = true;
  });
  $('aboutOpen').addEventListener('click', () => { open(); form.scrollIntoView({ behavior: 'smooth', block: 'center' }); });

  const v = load();
  if (!v) open();
  else if (v.age) track('about', { age: v.age, name: v.name && (!KID.has(v.age) || v.parentOk) ? v.name : '', parentOk: KID.has(v.age) ? !!v.parentOk : true });
}
