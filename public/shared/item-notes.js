// A task's notes (its description: plain lines indented under the item, see itemNotes in tasks.js)
// are, to Markdown, more text of the same paragraph, so the preview ran them on after the title. This
// moves everything after the item's first line into its own block under it.
//
// Used after rendering by the app's preview and embeds and by public pages (share.js), once the
// checkboxes are in place.

/** Give every checklist item's notes their own block (`.item-notes`) under the item's first line. */
export function splitItemNotes(root) {
  for (const li of root.querySelectorAll('li')) {
    const host = li.firstChild?.nodeName === 'P' ? li.firstChild : li;
    if (!host.querySelector(':scope > input[type=checkbox]')) continue;
    // The first line ends at the first line break among the item's own text nodes.
    let node = host.firstChild, at = -1;
    for (; node; node = node.nextSibling) {
      if (node.nodeType === 1 && /^(UL|OL|DIV)$/.test(node.nodeName)) { node = null; break; }
      if (node.nodeType === 1 && node.nodeName === 'BR') { at = 0; break; }
      if (node.nodeType === 3 && (at = node.textContent.indexOf('\n')) >= 0) break;
    }
    if (!node) continue;
    const box = document.createElement('div');
    box.className = 'item-notes';
    let next = node.nextSibling;
    if (node.nodeType === 3) {
      const rest = node.textContent.slice(at + 1);
      node.textContent = node.textContent.slice(0, at).replace(/\s+$/, '');
      if (rest) box.append(rest);
    } else node.remove();
    // Up to the item's sub-list (that stays where it is).
    while (next && !(next.nodeType === 1 && /^(UL|OL)$/.test(next.nodeName))) { const n = next.nextSibling; box.append(next); next = n; }
    if (!box.textContent.trim() && !box.querySelector('img,video,audio,a')) { host.insertBefore(box, next); box.replaceWith(...box.childNodes); continue; }
    // Markdown keeps a continuation line's indent after the line break: drop it.
    const walk = document.createTreeWalker(box, NodeFilter.SHOW_TEXT);
    for (let n = walk.nextNode(); n; n = walk.nextNode()) n.textContent = n.textContent.replace(/\n[ \t]+/g, '\n');
    if (host === li) li.insertBefore(box, next); else host.after(box);
  }
}
