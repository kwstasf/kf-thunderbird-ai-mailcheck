// Text helpers: turn the compose body into plain text for the model,
// and apply accepted corrections back to the body without losing formatting.

function kfHtmlToText(html) {
  const doc = new DOMParser().parseFromString(html, "text/html");
  doc.querySelectorAll("style, script, blockquote[type='cite'], .moz-cite-prefix").forEach(el => el.remove());
  doc.querySelectorAll("br").forEach(el => el.replaceWith("\n"));
  doc.querySelectorAll("p, div, li, tr, h1, h2, h3, h4, h5, h6").forEach(el => {
    el.prepend("\n");
    el.append("\n");
  });
  return (doc.body ? doc.body.textContent : "")
    .replace(/ /g, " ")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

// Returns the text around the first occurrence of `original`, for showing it in context.
// null when the phrase is not found exactly in the text.
function kfSnippet(text, original, width = 70) {
  const idx = text.indexOf(original);
  if (idx < 0) return null;
  const clean = (s) => s.replace(/\s+/g, " ");
  const beforeRaw = text.slice(Math.max(0, idx - width), idx);
  const afterRaw = text.slice(idx + original.length, idx + original.length + width);
  return {
    before: (idx - width > 0 ? "…" : "") + clean(beforeRaw),
    hit: original,
    after: clean(afterRaw) + (idx + original.length + width < text.length ? "…" : "")
  };
}

// corrections: [{original, replacement}] (already filtered by the user)
// Returns {body, applied: [original...], missing: [original...]}
function kfApplyCorrections(body, corrections, isPlain) {
  const applied = [];
  const missing = [];

  if (isPlain) {
    let text = body;
    for (const c of corrections) {
      if (text.includes(c.original)) {
        text = text.replace(c.original, () => c.replacement);
        applied.push(c.original);
      } else {
        missing.push(c.original);
      }
    }
    return { body: text, applied, missing };
  }

  const hasWrapper = /<html[\s>]/i.test(body);
  const doc = new DOMParser().parseFromString(body, "text/html");
  const walker = doc.createTreeWalker(doc.body, NodeFilter.SHOW_TEXT);
  const nodes = [];
  while (walker.nextNode()) nodes.push(walker.currentNode);

  for (const c of corrections) {
    let done = false;
    for (const node of nodes) {
      const norm = node.nodeValue.replace(/ /g, " ");
      const idx = norm.indexOf(c.original);
      if (idx >= 0) {
        node.nodeValue = norm.slice(0, idx) + c.replacement + norm.slice(idx + c.original.length);
        done = true;
        break;
      }
    }
    (done ? applied : missing).push(c.original);
  }

  const out = hasWrapper
    ? "<!DOCTYPE html>\n" + doc.documentElement.outerHTML
    : doc.body.innerHTML;
  return { body: out, applied, missing };
}
