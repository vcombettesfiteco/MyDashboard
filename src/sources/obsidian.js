// Obsidian notes: search, folders and new notes, read and written straight in the vault folder
const fs = require('fs');
const path = require('path');
const { OBSIDIAN_VAULT_PATH } = require('../config');
const { normalizeText } = require('../lib/util');

// Obsidian vault: OBSIDIAN_VAULT_PATH in .env, otherwise the first vault Obsidian knows (its own config file)
function obsidianVaultPath() {
  if (OBSIDIAN_VAULT_PATH) return OBSIDIAN_VAULT_PATH;
  try {
    const config = JSON.parse(fs.readFileSync(path.join(process.env.APPDATA || '', 'obsidian', 'obsidian.json'), 'utf8'));
    const vaults = Object.values(config.vaults || {});
    return (vaults.find((v) => v.open) || vaults[0])?.path || null;
  } catch {
    return null;
  }
}

function listNotes(dir, root = dir) {
  const notes = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name.startsWith('.')) continue; // .obsidian, .trash...
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) notes.push(...listNotes(full, root));
    else if (entry.name.toLowerCase().endsWith('.md')) notes.push(path.relative(root, full));
  }
  return notes;
}

// Notes containing every word of the query (accents and case ignored) in their name, folder or text; name matches
// first, then the most recently changed. Each result opens the note in Obsidian and shows a snippet around the match.
function searchNotes(query) {
  const vault = requireVault();
  const vaultName = path.basename(vault);
  const words = normalizeText(query).split(/\s+/).filter(Boolean);
  const results = [];
  for (const rel of listNotes(vault)) {
    const full = path.join(vault, rel);
    const text = fs.readFileSync(full, 'utf8');
    const name = path.basename(rel, path.extname(rel));
    const folder = path.dirname(rel) === '.' ? '' : path.dirname(rel).replace(/\\/g, '/');
    const nameKey = normalizeText(name + ' ' + folder);
    const textKey = normalizeText(text);
    if (!words.every((w) => nameKey.includes(w) || textKey.includes(w))) continue;
    // Snippet: the line holding the first word found in the text (normalizeText keeps the length of plain text,
    // so a position in the key is close enough to the same place in the text)
    // (or the start of the note when only its name or folder matches)
    const hit = words.map((w) => textKey.indexOf(w)).filter((i) => i >= 0).sort((a, b) => a - b)[0] ?? 0;
    const start = Math.max(0, hit - 50);
    const excerpt = text.slice(start, hit + 110).replace(/[#*>`\[\]]/g, '').replace(/\s+/g, ' ').trim();
    const snippet = excerpt ? (start ? '…' : '') + excerpt + (hit + 110 < text.length ? '…' : '') : '';
    results.push({
      title: name,
      space: folder,
      snippet,
      inName: words.every((w) => nameKey.includes(w)),
      modified: fs.statSync(full).mtimeMs,
      url: 'obsidian://open?vault=' + encodeURIComponent(vaultName) + '&file=' + encodeURIComponent(rel.replace(/\\/g, '/').replace(/\.md$/i, '')),
    });
  }
  return results
    .sort((a, b) => (b.inName - a.inName) || (b.modified - a.modified))
    .slice(0, 30)
    .map(({ title, space, snippet, url }) => ({ title, space, snippet, url }));
}

function requireVault() {
  const vault = obsidianVaultPath();
  if (!vault || !fs.existsSync(vault)) throw new Error('Coffre Obsidian introuvable : définir OBSIDIAN_VAULT_PATH dans le fichier .env');
  return vault;
}

// Folders of the vault (categories), as "Parent/Child" paths, sorted
function listNoteFolders(dir = requireVault(), prefix = '') {
  const folders = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (!entry.isDirectory() || entry.name.startsWith('.')) continue;
    const rel = prefix ? prefix + '/' + entry.name : entry.name;
    folders.push(rel, ...listNoteFolders(path.join(dir, entry.name), rel));
  }
  return folders.sort((a, b) => a.localeCompare(b, 'fr', { sensitivity: 'base' }));
}

// Every note of the vault as { folder, title }, for the new note form
function listNoteEntries() {
  return listNotes(requireVault()).map((rel) => {
    const dir = path.dirname(rel);
    return { folder: dir === '.' ? '' : dir.replace(/\\/g, '/'), title: path.basename(rel, path.extname(rel)) };
  });
}

// Creates "<vault>/<category>/<title>.md" (the category folder is created when new), or with append, adds the content
// at the end of that note (created if missing). Returns its path and Obsidian link. Names keep to one folder level per
// "/" segment, without characters Windows or Obsidian refuse; without append, an existing note is never overwritten.
function createNote({ category, title, content, append }) {
  const vault = requireVault();
  const clean = (s) => String(s || '').trim();
  const badName = (s) => !s || /[\\:*?"<>|#^\[\]]/.test(s) || s === '.' || s === '..' || s.startsWith('.') || /[. ]$/.test(s);
  const segments = clean(category).split('/').map(clean).filter(Boolean);
  let name = clean(title);
  if (!segments.length) throw new Error('La catégorie est obligatoire');
  if (segments.some(badName)) throw new Error('Catégorie invalide (caractères interdits : \\ : * ? " < > | # ^ [ ])');
  if (badName(name) || name.includes('/')) throw new Error('Titre invalide (caractères interdits : / \\ : * ? " < > | # ^ [ ])');
  // Existing folders and notes keep their own spelling ("mep" goes to "MEP"): Windows ignores case, Obsidian links do not
  let dir = vault;
  for (const [i, segment] of segments.entries()) {
    const match = fs.existsSync(dir) && fs.readdirSync(dir, { withFileTypes: true })
      .find((e) => e.isDirectory() && e.name.toLowerCase() === segment.toLowerCase());
    if (match) segments[i] = match.name;
    dir = path.join(dir, segments[i]);
  }
  const folder = path.join(vault, ...segments);
  if (!path.resolve(folder).startsWith(path.resolve(vault) + path.sep)) throw new Error('Catégorie invalide');
  if (fs.existsSync(folder)) {
    const note = fs.readdirSync(folder).find((f) => f.toLowerCase() === (name + '.md').toLowerCase());
    if (note) name = note.slice(0, -3);
  }
  const file = path.join(folder, name + '.md');
  const text = String(content || '').replace(/\r\n/g, '\n');
  const exists = fs.existsSync(file);
  if (exists && !append) throw new Error('Une note « ' + name + ' » existe déjà dans ' + segments.join('/'));
  if (exists) {
    if (!text.trim()) throw new Error('Le contenu à ajouter est vide');
    // Added after a blank line, whatever the note ends with
    const current = fs.readFileSync(file, 'utf8');
    const separator = !current.trim() ? '' : current.endsWith('\n\n') ? '' : current.endsWith('\n') ? '\n' : '\n\n';
    fs.appendFileSync(file, separator + text.replace(/\n*$/, '\n'));
  } else {
    fs.mkdirSync(folder, { recursive: true });
    fs.writeFileSync(file, text, { flag: 'wx' });
  }
  const rel = [...segments, name].join('/');
  return { path: rel, appended: exists, url: 'obsidian://open?vault=' + encodeURIComponent(path.basename(vault)) + '&file=' + encodeURIComponent(rel) };
}

module.exports = { searchNotes, listNoteFolders, listNoteEntries, createNote };
