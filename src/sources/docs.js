// Documentation search: an index of every page of the documentation site, rebuilt in the background
const fs = require('fs');
const path = require('path');
const { DOCS_BASE_URL } = require('../config');
const { fetchText } = require('../lib/http');
const { MINUTE_MS, htmlToText, normalizeText } = require('../lib/util');

// Documentation spaces, read from the cards of the documentation home page ({ repo, name }), kept for an hour
const docsBase = () => DOCS_BASE_URL.replace(/\/$/, '');
let docsRepos = null;
async function getDocsRepos() {
  if (docsRepos && Date.now() - docsRepos.at < 60 * MINUTE_MS) return docsRepos.list;
  const { status, body } = await fetchText(`${docsBase()}/`);
  if (status !== 200) throw new Error(`Le site de documentation a répondu ${status}`);
  const list = [...body.matchAll(/class="repo-card[^"]*" href="\.\/([^"]+)"[\s\S]*?class="repo-name">([^<]*)</g)]
    .map(([, repo, name]) => ({ repo, name: htmlToText(name).trim() }));
  if (!list.length) throw new Error('Aucun espace trouvé sur le site de documentation');
  docsRepos = { at: Date.now(), list };
  return list;
}

// The site's own search API only covers one space per call and is rate limited (about 10 calls a minute), so the
// dashboard keeps its own index of every page of every space: each space is crawled from its home page by following
// its links to .md pages. Each page view costs the site a GitHub API call (and GitHub limits them per hour), so:
// - the index is saved to a file outside the project (a restart reuses it instead of crawling again; outside the
//   project because the dev server restarts on any file change in it),
// - it is rebuilt every DOCS_INDEX_MAX_AGE_MS only, in the background,
// - a space whose crawl fails (no page read) keeps its previous pages.
const DOCS_MAX_PAGES = 1000;
const DOCS_INDEX_MAX_AGE_MS = 6 * 60 * 60 * 1000;
// While the site cannot be read at all, a new attempt (one call per space) is made this often
const DOCS_INDEX_RETRY_MS = 15 * 60 * 1000;
const DOCS_INDEX_FILE = path.join(require('os').tmpdir(), 'mydashboard-docs-index.json');
let docsIndex = (() => {
  try {
    const saved = JSON.parse(fs.readFileSync(DOCS_INDEX_FILE, 'utf8'));
    return saved.pages?.length ? saved : null; // an empty index is never reused
  } catch {
    return null;
  }
})();
let docsIndexBuilding = null;

async function crawlDocsSpace({ repo, name }) {
  const base = docsBase();
  const linkPattern = new RegExp(`href="(/${repo.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}/[^"#?]+\\.md)"`, 'g');
  const seen = new Set([`/${repo}`]);
  const queue = [`/${repo}`];
  const pages = [];
  while (queue.length && seen.size <= DOCS_MAX_PAGES) {
    const path = queue.shift();
    let page;
    try {
      const { status, body } = await fetchText(base + encodeURI(decodeURI(path)), 20000);
      if (status !== 200) continue;
      page = body;
    } catch {
      continue;
    }
    for (const [, link] of page.matchAll(linkPattern)) {
      if (!seen.has(link)) {
        seen.add(link);
        queue.push(link);
      }
    }
    const start = page.indexOf('<div class="content">');
    const html = (start < 0 ? page : page.slice(start)).replace(/<(script|style)[\s\S]*?<\/\1>/g, '');
    const title = htmlToText((html.match(/<h1[^>]*>([\s\S]*?)<\/h1>/) || [])[1] || '').trim()
      || htmlToText((page.match(/<title>([^<]*)/) || [])[1] || '').replace(/^[^-]*-\s*/, '').trim() || path;
    const text = htmlToText(html).replace(/\s+/g, ' ');
    pages.push({ title, space: name, url: base + path, titleKey: normalizeText(title), textKey: normalizeText(text) });
  }
  return pages;
}

function buildDocsIndex() {
  docsIndexBuilding ??= (async () => {
    // Two spaces at a time, to stay gentle with the documentation site
    const spaces = await getDocsRepos();
    const pages = [];
    let failed = 0;
    for (let i = 0; i < spaces.length; i += 2) {
      const group = spaces.slice(i, i + 2);
      const lists = await Promise.all(group.map(crawlDocsSpace));
      lists.forEach((list, j) => {
        if (list.length) return pages.push(...list);
        failed++;
        pages.push(...(docsIndex?.pages || []).filter((p) => p.space === group[j].name));
      });
    }
    if (failed === spaces.length) {
      // Nothing could be read (site down or its GitHub quota spent): keep the index (not saved), try again later
      docsIndex = { pages: docsIndex?.pages || [], at: Date.now() - DOCS_INDEX_MAX_AGE_MS + DOCS_INDEX_RETRY_MS };
      return docsIndex;
    }
    docsIndex = { at: Date.now(), pages };
    try {
      fs.writeFileSync(DOCS_INDEX_FILE, JSON.stringify(docsIndex));
    } catch (err) {
      console.error('Index de la documentation non enregistré :', err.message);
    }
    return docsIndex;
  })().finally(() => { docsIndexBuilding = null; });
  return docsIndexBuilding;
}


// Pages containing every word of the query (accents and case ignored), title matches first, in the spaces' order
async function searchDocs(query) {
  if (!docsIndex) await buildDocsIndex();
  else if (Date.now() - docsIndex.at > DOCS_INDEX_MAX_AGE_MS) buildDocsIndex().catch(() => {});
  if (!docsIndex.pages.length) throw new Error('Le site de documentation ne répond pas pour le moment, nouvel essai dans 15 min');
  const words = normalizeText(query).split(/\s+/).filter(Boolean);
  const matches = docsIndex.pages.filter((p) => words.every((w) => p.titleKey.includes(w) || p.textKey.includes(w)));
  const inTitle = (p) => words.every((w) => p.titleKey.includes(w));
  return [...matches.filter(inTitle), ...matches.filter((p) => !inTitle(p))]
    .slice(0, 50)
    .map(({ title, space, url }) => ({ title, space, url }));
}

// Builds the index at startup unless the saved one is recent, so that the first search does not wait
function warmDocsIndex() {
  if (!docsIndex || Date.now() - docsIndex.at > DOCS_INDEX_MAX_AGE_MS) {
    buildDocsIndex().catch((err) => console.error('Index de la documentation :', err.message));
  }
}

module.exports = { warmDocsIndex, searchDocs };
