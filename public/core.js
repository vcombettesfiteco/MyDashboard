// Page basics shared by the other scripts: tiles appearing, loading shimmer, DOM and clipboard helpers.
// The scripts of public/ are plain scripts sharing the page's global scope, loaded in this order:
// core.js, tiles.js, search.js, layout.js (see src/page.js).

// Tiles slide in one after the other
document.querySelectorAll('main .card').forEach((card, i) => card.style.setProperty('--i', i + 1));

// Values still waiting for their data ("…") shimmer, then fade in once filled
document.querySelectorAll('.card-value, .usage-percent, .release-tests, .usage-stat b').forEach((node) => {
  if (node.textContent.trim() !== '…') return;
  node.classList.add('is-loading');
  const observer = new MutationObserver(() => {
    if (node.textContent.trim() === '…') return;
    observer.disconnect();
    node.classList.remove('is-loading');
    node.classList.add('value-in');
  });
  observer.observe(node, { childList: true, characterData: true, subtree: true });
});

function el(tag, className, text) {
  const node = document.createElement(tag);
  node.className = className;
  if (text) node.textContent = text;
  return node;
}

const COPY_ICON = '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="9" y="9" width="12" height="12" rx="2"/><path d="M5 15H4a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1h10a1 1 0 0 1 1 1v1"/></svg>';
const COPIED_ICON = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 12l5 5L20 7"/></svg>';

// html (optional): rich version of the same content, used by apps that paste formatting (Word, PowerPoint...)
async function copyText(text, html) {
  try {
    if (html) {
      await navigator.clipboard.write([new ClipboardItem({
        'text/plain': new Blob([text], { type: 'text/plain' }),
        'text/html': new Blob([html], { type: 'text/html' }),
      })]);
    } else {
      await navigator.clipboard.writeText(text);
    }
  } catch {
    // Fallback when the Clipboard API is not allowed (e.g. inside a frame without permission)
    const area = document.createElement('textarea');
    area.value = text;
    document.body.append(area);
    area.select();
    document.execCommand('copy');
    area.remove();
  }
}

// Small button copying the given text; it sits inside a link, so it must not follow it
function copyButton(text, title, html) {
  const button = el('button', 'copy-button');
  button.type = 'button';
  button.title = title || 'Copier « ' + text + ' »';
  button.innerHTML = COPY_ICON;
  button.addEventListener('click', async (e) => {
    e.preventDefault();
    e.stopPropagation();
    // The text can be a function, to copy content computed at click time
    await copyText(typeof text === 'function' ? text() : text, html);
    button.innerHTML = COPIED_ICON;
    button.classList.add('copied');
    setTimeout(() => {
      button.innerHTML = COPY_ICON;
      button.classList.remove('copied');
    }, 1500);
  });
  return button;
}
