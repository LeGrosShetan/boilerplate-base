/**
 * Static checks for the Zombicide Chronicles system.
 *
 * Run with `npm run check`. This is a development tool: it lives outside the
 * directories Foundry loads, so it is never shipped to the VTT.
 *
 * It verifies the things that break silently — manifest/data-model drift,
 * duplicated form fields, missing translations, deprecated core APIs — plus
 * the pure rules arithmetic (pools, die outcomes, danger brackets).
 */
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const root = path.resolve(import.meta.dirname, '..');
const FOUNDRY =
  'C:/Program Files/Foundry Virtual Tabletop/resources/app/public/scripts/foundry.mjs';

const read = (p) => fs.readFileSync(path.join(root, p), 'utf8');
const list = (dir, ext) =>
  fs
    .readdirSync(path.join(root, dir), { recursive: true })
    .map((f) => String(f).replaceAll('\\', '/'))
    .filter((f) => f.endsWith(ext));

let failures = 0;
const ok = (m) => console.log(`ok    ${m}`);
const bad = (m) => {
  failures++;
  console.log(`FAIL  ${m}`);
};

/** Blank out comments and string literals so prose is not scanned as code. */
const stripNonCode = (src) =>
  src
    .replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ' '))
    .replace(/\/\/[^\n]*/g, (m) => ' '.repeat(m.length))
    .replace(/(['"`])(?:\\.|(?!\1)[^\\\n])*\1/g, (m) => ' '.repeat(m.length));

/* -------------------------------------------------- */
/*  Manifest                                          */
/* -------------------------------------------------- */

const manifest = JSON.parse(read('system.json'));

['gridDistance', 'gridUnits'].filter((k) => k in manifest).length
  ? bad('legacy manifest grid keys present; use the `grid` object')
  : ok('no legacy manifest keys');

fs.existsSync(path.join(root, 'template.json'))
  ? bad('template.json present; declare types in system.json documentTypes')
  : ok('template.json removed');

// Every subtype declared in the manifest needs a data model, and vice versa
const entry = read('module/zombicide.mjs');
for (const doc of ['Actor', 'Item']) {
  const block = entry.match(
    new RegExp(`CONFIG\\.${doc}\\.dataModels\\s*=\\s*\\{([^}]*)\\}`, 's')
  );
  if (!block) {
    bad(`${doc}: no dataModels registration found`);
    continue;
  }
  const registered = [...block[1].matchAll(/^\s*(\w+)\s*:/gm)].map((m) => m[1]).sort();
  const declared = Object.keys(manifest.documentTypes?.[doc] ?? {}).sort();
  const diff = declared
    .filter((t) => !registered.includes(t))
    .concat(registered.filter((t) => !declared.includes(t)));
  diff.length
    ? bad(`${doc}: manifest/data-model mismatch: ${diff.join(', ')}`)
    : ok(`${doc}: manifest types match data models (${declared.join(', ')})`);
}

for (const key of ['primaryTokenAttribute', 'secondaryTokenAttribute']) {
  const attr = manifest[key];
  if (!attr) continue;
  list('module/data', '.mjs').some((f) =>
    new RegExp(`schema\\.${attr}\\s*=`).test(read(`module/data/${f}`))
  )
    ? ok(`${key} "${attr}" exists in a schema`)
    : bad(`${key} "${attr}" is not in any schema`);
}

/* -------------------------------------------------- */
/*  Document subclasses                               */
/* -------------------------------------------------- */

// Foundry puts real initialisation in these. An override that never calls
// super breaks Active Effects (V13+: Actor#prepareBaseData → _clearData()).
for (const file of list('module/documents', '.mjs')) {
  const src = read(`module/documents/${file}`);
  for (const method of [
    'prepareData',
    'prepareBaseData',
    'prepareEmbeddedDocuments',
    'prepareDerivedData',
  ]) {
    const start = src.search(new RegExp(`^\\s{2}${method}\\s*\\([^)]*\\)\\s*\\{`, 'm'));
    if (start === -1) continue;
    let depth = 0;
    let end = start;
    for (let i = src.indexOf('{', start); i < src.length; i++) {
      if (src[i] === '{') depth++;
      else if (src[i] === '}' && --depth === 0) {
        end = i;
        break;
      }
    }
    src.slice(start, end + 1).includes(`super.${method}(`)
      ? ok(`${file}: ${method}() calls super`)
      : bad(`${file}: ${method}() overrides without calling super.${method}()`);
  }
}

/* -------------------------------------------------- */
/*  Deprecated core globals                           */
/* -------------------------------------------------- */

// The list is read from Foundry's own compatibility mapping, so it tracks
// whichever core version is installed rather than being hardcoded here.
if (fs.existsSync(FOUNDRY)) {
  const core = fs.readFileSync(FOUNDRY, 'utf8');
  const deprecated = new Map();

  // Shim entries map to a dotted namespace path; requiring the dot keeps
  // unrelated two-space `key: "value"` config pairs out of the list.
  for (const [, name, p] of core.matchAll(
    /^ {2}([A-Za-z][\w$]*): "([a-z]\w*(?:\.\w+)+)",?$/gm
  )) {
    deprecated.set(name, p);
  }
  // The V1 application framework globals, declared as references
  for (const [, name, cls] of core.matchAll(/^ {2}(\w+): appv1\.api\.(\w+),?$/gm)) {
    deprecated.set(name, `appv1.api.${cls}`);
  }
  // Removed outright rather than shimmed
  for (const name of ['duplicate', 'mergeObject', 'getProperty', 'setProperty', 'isNewerVersion']) {
    if (!deprecated.has(name)) deprecated.set(name, `utils.${name}`);
  }
  // JS syntax the mappings happen to spell like identifiers
  for (const kw of ['default', 'class', 'new', 'const', 'let', 'var', 'function']) {
    deprecated.delete(kw);
  }

  const hits = [];
  for (const file of list('module', '.mjs')) {
    const raw = read(`module/${file}`);
    // Names pulled off the foundry namespace are local bindings, not globals
    const localised = new Set(
      [...raw.matchAll(/(?:const|let)\s*\{([^}]+)\}\s*=\s*foundry\./g)].flatMap((m) =>
        m[1].split(',').map((s) => s.trim().split(':')[0].trim())
      )
    );
    stripNonCode(raw)
      .split('\n')
      .forEach((line, i) => {
        if (line.includes('foundry.')) return;
        for (const [name, p] of deprecated) {
          if (localised.has(name)) continue;
          if (new RegExp(`(?<![.\\w$])${name}\\b`).test(line)) {
            hits.push(`${file}:${i + 1} ${name} → foundry.${p}`);
          }
        }
      });
  }

  console.log(`      (${deprecated.size} deprecated globals known to the installed core)`);
  hits.length
    ? bad(`deprecated or removed Foundry globals:\n  ${hits.join('\n  ')}`)
    : ok('no deprecated Foundry globals used');
} else {
  console.log('skip  Foundry not installed here; global deprecation scan skipped');
}

/* -------------------------------------------------- */
/*  Templates                                         */
/* -------------------------------------------------- */

// Two controls sharing a name means the last one in the DOM wins on submit,
// so editing the other one silently reverts.
let dupes = 0;
for (const file of list('templates', '.hbs')) {
  const names = [
    ...read(`templates/${file}`).matchAll(
      /<(?:input|select|textarea)\b[^>]*\bname="([^"]+)"/g
    ),
  ].map((m) => m[1]);
  const counts = names.reduce((a, n) => ({ ...a, [n]: (a[n] ?? 0) + 1 }), {});
  for (const [name, count] of Object.entries(counts).filter(([, c]) => c > 1)) {
    bad(`${file}: ${name} appears ${count}×`);
    dupes++;
  }
}
if (!dupes) ok('no duplicated field names');

/* -------------------------------------------------- */
/*  Localization                                      */
/* -------------------------------------------------- */

const en = JSON.parse(read('lang/en.json')).ZOMBICIDE;
const fr = JSON.parse(read('lang/fr.json')).ZOMBICIDE;
const get = (o, p) => p.split('.').reduce((x, k) => x?.[k], o);
const walk = (o, p = '') =>
  Object.entries(o).flatMap(([k, v]) =>
    typeof v === 'object' ? walk(v, `${p}${k}.`) : [`${p}${k}`]
  );

const enKeys = walk(en).sort();
const frKeys = walk(fr).sort();
const keyDiff = enKeys
  .filter((k) => !frKeys.includes(k))
  .concat(frKeys.filter((k) => !enKeys.includes(k)));
keyDiff.length
  ? bad(`en/fr key mismatch: ${keyDiff.join(', ')}`)
  : ok(`en/fr parity (${enKeys.length} keys)`);

const unresolved = [];
for (const file of list('templates', '.hbs')) {
  const used = new Set(
    [...read(`templates/${file}`).matchAll(/ZOMBICIDE\.([A-Za-z][\w.]*)/g)].map((m) => m[1])
  );
  for (const key of used) {
    if (get(en, key) === undefined || get(fr, key) === undefined) {
      unresolved.push(`${file} → ${key}`);
    }
  }
}
for (const file of list('module', '.mjs')) {
  const used = new Set(
    [...read(`module/${file}`).matchAll(/localize\(\s*[`']ZOMBICIDE\.([\w.]+)[`']/g)].map(
      (m) => m[1]
    )
  );
  for (const key of used) {
    if (get(en, key) === undefined || get(fr, key) === undefined) {
      unresolved.push(`${file} → ${key}`);
    }
  }
}
unresolved.length
  ? bad(`unresolved i18n keys:\n  ${unresolved.join('\n  ')}`)
  : ok('every referenced i18n key resolves in both packs');

/* -------------------------------------------------- */
/*  Rules arithmetic                                  */
/* -------------------------------------------------- */

// The data models extend foundry.abstract.TypeDataModel at class-definition
// time, so a stub is needed to import them outside Foundry. Only pure helpers
// are exercised below; no schema is ever built.
globalThis.foundry ??= { abstract: { TypeDataModel: class {} } };

const { ZOMBICIDE } = await import(
  pathToFileURL(path.join(root, 'module/helpers/config.mjs')).href
);

const attrKeys = Object.keys(ZOMBICIDE.attributes).sort();
let matrixOk = true;
for (const [aptitude, row] of Object.entries(ZOMBICIDE.actionMatrix)) {
  if (Object.keys(row).sort().join() !== attrKeys.join()) {
    bad(`action matrix row "${aptitude}" columns do not match the attributes`);
    matrixOk = false;
  }
}
if (matrixOk) ok(`action matrix columns match the ${attrKeys.length} attributes`);

Object.keys(ZOMBICIDE.actions).length === 18
  ? ok('18 actions built from the matrix')
  : bad(`${Object.keys(ZOMBICIDE.actions).length} actions built, expected 18`);

const { dangerLevelFor } = await import(
  pathToFileURL(path.join(root, 'module/data/actor-survivor.mjs')).href
);

// Both edges of every adrenaline bracket
for (const [adrenaline, want] of [
  [0, 'blue'], [6, 'blue'],
  [7, 'yellow'], [18, 'yellow'],
  [19, 'orange'], [42, 'orange'],
  [43, 'red'], [999, 'red'],
]) {
  const got = dangerLevelFor(adrenaline);
  got === want
    ? ok(`adrenaline ${adrenaline} → ${got}`)
    : bad(`adrenaline ${adrenaline} → ${got}, expected ${want}`);
}

const { effectivePool, classifyDie, formatSigned, MIN_POOL, masterySplit, buildPoolFormula } =
  await import(pathToFileURL(path.join(root, 'module/helpers/dice.mjs')).href);

// Dice past the sixth are mastery dice
for (const [size, base, mastery] of [
  [1, 1, 0], [6, 6, 0], [7, 6, 1], [9, 6, 3], [12, 6, 6],
]) {
  const got = masterySplit(size);
  got.base === base && got.mastery === mastery
    ? ok(`pool ${size} splits into ${got.base} + ${got.mastery} mastery`)
    : bad(`pool ${size} split into ${got.base}/${got.mastery}, expected ${base}/${mastery}`);
}

// `r1` rerolls a 1 once, and only on the mastery term
for (const [size, reroll, want] of [
  [6, true, '6d6'],            // no mastery dice, single term
  [1, true, '1d6'],
  [7, true, '6d6 + 1d6r1'],
  [9, true, '6d6 + 3d6r1'],
  [9, false, '6d6 + 3d6'],     // opted out: split kept, reroll dropped
]) {
  const got = buildPoolFormula(size, reroll);
  got === want
    ? ok(`formula for ${size} dice${reroll ? '' : ' without reroll'}: ${got}`)
    : bad(`formula for ${size} dice → "${got}", expected "${want}"`);
}

// The split must never lose or invent dice
for (let size = 1; size <= 20; size++) {
  const { base, mastery } = masterySplit(size);
  if (base + mastery !== size) bad(`split of ${size} sums to ${base + mastery}`);
}
ok('every split from 1 to 20 dice conserves the pool size');

// [attribute, aptitude, favoured, weapon dice, situational modifier, expected]
for (const [attr, apt, favoured, dice, mod, expected] of [
  [3, 2, false, 0, 0, 5],
  [3, 2, true, 0, 0, 6], // a favoured action adds its die to the base pool
  [3, 2, true, 2, 0, 8], // weapon dice stack on top of that
  [3, 2, true, 2, 1, 9], // then the situational modifier
  [3, 2, true, 0, -9, MIN_POOL], // never fewer than one die
  [3, 2, false, -5, 0, 1], // an unwieldy weapon cannot drive the pool negative
  [1, 0, false, 0, 0, 1],
]) {
  const base = attr + apt + (favoured ? 1 : 0);
  const got = effectivePool(Math.max(0, base + dice), mod);
  got === expected
    ? ok(`attr ${attr} + apt ${apt}${favoured ? ' + fav' : ''} + weapon ${dice} + mod ${mod} = ${got}d6`)
    : bad(`attr ${attr} apt ${apt} fav ${favoured} dice ${dice} mod ${mod} → ${got}, expected ${expected}`);
}

// Forcing successes: clamped by recoverable dice on one side, stress on the
// other, so stress can never be driven below zero.
const { applyForcedSuccesses } = await import(
  pathToFileURL(path.join(root, 'module/helpers/dice.mjs')).href
);
const tallyOf = (successes, recoverable, failures) => ({
  successes, recoverable, failures, threshold: 6, faces: [], rerolled: 0,
});

for (const [recoverable, stress, asked, forced] of [
  [3, 5, 2, 2],   // plenty of both
  [3, 5, 3, 3],   // every recoverable die forced
  [3, 5, 9, 3],   // asking for more than there are recoverable dice
  [3, 2, 3, 2],   // stress is the binding limit
  [3, 0, 3, 0],   // no stress, no forcing
  [0, 5, 2, 0],   // nothing recoverable to convert
  [3, 5, -1, 0],  // negative input cannot hand stress back
]) {
  const before = tallyOf(1, recoverable, 2);
  const after = applyForcedSuccesses(before, asked, stress);
  const okCounts =
    after.forced === forced &&
    after.successes === 1 + forced &&
    after.recoverable === recoverable - forced &&
    before.recoverable === recoverable; // the input must not be mutated
  okCounts
    ? ok(`force: ${recoverable} recoverable, ${stress} stress, asked ${asked} → ${forced}`)
    : bad(
        `force: ${recoverable} recoverable, ${stress} stress, asked ${asked} → ` +
          `forced ${after.forced} (expected ${forced}), ` +
          `successes ${after.successes}, recoverable ${after.recoverable}`
      );
}

// Conservation: forcing moves dice between buckets, it never creates them
for (const stress of [0, 1, 5]) {
  for (const asked of [0, 1, 2, 7]) {
    const before = tallyOf(2, 4, 1);
    const after = applyForcedSuccesses(before, asked, stress);
    const total = after.successes + after.recoverable + after.failures;
    if (total !== 7) bad(`force changed the die count: ${total} instead of 7`);
  }
}
ok('forcing successes conserves the total number of dice');

for (const [face, threshold, want] of [
  [6, 6, 'success'],
  [5, 6, 'recoverable'],
  [2, 6, 'recoverable'],
  [1, 6, 'failure'],
  [4, 4, 'success'],
  [1, 1, 'failure'], // a natural 1 loses even when the threshold would allow it
]) {
  const got = classifyDie(face, threshold);
  got === want
    ? ok(`die ${face} vs ≥${threshold} → ${got}`)
    : bad(`die ${face} vs ≥${threshold} → ${got}, expected ${want}`);
}

formatSigned(2) === '+2' && formatSigned(-3) === '−3'
  ? ok('signed formatting uses a typographic minus')
  : bad(`formatSigned: got ${formatSigned(2)} / ${formatSigned(-3)}`);

console.log(failures ? `\n${failures} failure(s)` : '\nall checks passed');
process.exit(failures ? 1 : 0);
