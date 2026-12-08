// Runs only when the button is pressed. Nothing is sent automatically, and this add-on never sends the email.

const $ = (id) => document.getElementById(id);

const STATUS_LABEL = {
  applied: "Εφαρμόστηκε",
  skipped: "Παραλείφθηκε για τώρα",
  ignored: "Αγνοείται από εδώ και πέρα",
  missing: "Δεν βρέθηκε ακριβώς στο email: διορθώστε το χειροκίνητα"
};

let tabId = null;
let ctx = null; // {entryId, text, corrections: [{original, replacement, reason, status}], issues}

function setStatus(message, isError = false) {
  const el = $("status");
  el.textContent = message;
  el.className = isError ? "error" : "muted";
}

function setBusy(busy) {
  $("check").disabled = busy;
  $("applyAll").disabled = busy;
}

function fmtNum(n) {
  return Number(n).toLocaleString("el-GR");
}

function costLine(cost, inTok, outTok) {
  const tokens = `${fmtNum(inTok)} εισ. / ${fmtNum(outTok)} εξ. tokens`;
  if (!cost) return `${tokens} · ορίστε τιμές στις ρυθμίσεις για να βλέπετε κόστος`;
  const eur = cost.eur.toLocaleString("el-GR", { minimumFractionDigits: 4, maximumFractionDigits: 4 });
  return `${tokens} · κόστος ≈ ${eur} €`;
}

// History and ignore list live in storage, so they survive closing the popup.
async function pushHistory(entry) {
  const { history } = await browser.storage.local.get({ history: [] });
  history.unshift(entry);
  await browser.storage.local.set({ history: history.slice(0, 200) });
}

async function setHistoryStatuses(entryId, changes) {
  const { history } = await browser.storage.local.get({ history: [] });
  const entry = history.find(h => h.id === entryId);
  if (entry) {
    for (const [i, status] of changes) entry.corrections[i].status = status;
  }
  await browser.storage.local.set({ history });
}

async function addIgnored(originals) {
  const { ignored } = await browser.storage.local.get({ ignored: [] });
  const merged = [...new Set([...ignored, ...originals])].slice(-300);
  await browser.storage.local.set({ ignored: merged });
}

function snippetEl(text, original) {
  const div = document.createElement("div");
  div.className = "snippet";
  const s = kfSnippet(text, original);
  if (!s) {
    div.className = "muted";
    div.textContent = "Δεν βρέθηκε ακριβώς στο κείμενο (μπορεί να περιέχει αλλαγή γραμμής ή μορφοποίηση).";
    return div;
  }
  const mark = document.createElement("mark");
  mark.textContent = s.hit;
  div.append(document.createTextNode(s.before), mark, document.createTextNode(s.after));
  return div;
}

function button(label, className, onClick) {
  const b = document.createElement("button");
  b.textContent = label;
  if (className) b.className = className;
  b.addEventListener("click", onClick);
  return b;
}

function renderIssues() {
  const list = $("issues");
  list.replaceChildren();
  if (ctx.issues.length === 0) {
    const li = document.createElement("li");
    li.textContent = "Δεν βρέθηκαν παρατηρήσεις.";
    list.append(li);
  }
  for (const issue of ctx.issues) {
    const li = document.createElement("li");
    li.textContent = `[${issue.type || "γενικό"}] ${issue.note || ""}`;
    list.append(li);
  }
}

function renderCards() {
  const list = $("corrections");
  list.replaceChildren();
  ctx.corrections.forEach((c, i) => {
    const li = document.createElement("li");
    li.className = `card ${c.status}`;

    const head = document.createElement("div");
    head.className = "muted";
    head.textContent = `${i + 1} / ${ctx.corrections.length}`;

    const change = document.createElement("div");
    const del = document.createElement("del");
    del.textContent = c.original;
    const ins = document.createElement("ins");
    ins.textContent = c.replacement;
    change.append(del, " → ", ins);

    li.append(head, snippetEl(ctx.text, c.original), change);

    if (c.reason) {
      const reason = document.createElement("div");
      reason.className = "muted";
      reason.textContent = c.reason;
      li.append(reason);
    }

    const row = document.createElement("div");
    row.className = "row";
    if (c.status === "pending") {
      row.append(
        button("Εφαρμογή", "small primary", () => decide(i, "apply")),
        button("Παράβλεψη τώρα", "small", () => decide(i, "skip")),
        button("Να μην ξαναπροτείνει", "small", () => decide(i, "ignore"))
      );
    } else {
      const label = document.createElement("span");
      label.className = "muted";
      label.textContent = STATUS_LABEL[c.status];
      row.append(label);
    }
    li.append(row);
    list.append(li);
  });
  $("applyAll").disabled = !ctx.corrections.some(c => c.status === "pending");
  $("results").hidden = false;
}

async function decide(i, mode) {
  const c = ctx.corrections[i];
  setBusy(true);
  try {
    if (mode === "apply") {
      const d = await browser.compose.getComposeDetails(tabId);
      const res = kfApplyCorrections(d.body, [c], d.isPlainText);
      if (res.applied.length) {
        await browser.compose.setComposeDetails(tabId, { body: res.body });
        c.status = "applied";
      } else {
        c.status = "missing";
      }
    } else if (mode === "ignore") {
      await addIgnored([c.original]);
      c.status = "ignored";
    } else {
      c.status = "skipped";
    }
    await setHistoryStatuses(ctx.entryId, [[i, c.status]]);
    renderCards();
    setStatus(c.status === "missing"
      ? STATUS_LABEL.missing
      : `Διόρθωση ${i + 1}: ${STATUS_LABEL[c.status]}.`,
      c.status === "missing");
  } catch (err) {
    setStatus(`Σφάλμα: ${err.message}`, true);
  } finally {
    setBusy(false);
  }
}

async function applyAll() {
  setBusy(true);
  try {
    const pendingIdx = ctx.corrections.map((_, i) => i).filter(i => ctx.corrections[i].status === "pending");
    const pending = pendingIdx.map(i => ctx.corrections[i]);
    const d = await browser.compose.getComposeDetails(tabId);
    const res = kfApplyCorrections(d.body, pending, d.isPlainText);
    if (res.applied.length) {
      await browser.compose.setComposeDetails(tabId, { body: res.body });
    }
    const changes = pendingIdx.map(i => {
      const c = ctx.corrections[i];
      c.status = res.applied.includes(c.original) ? "applied" : "missing";
      return [i, c.status];
    });
    await setHistoryStatuses(ctx.entryId, changes);
    renderCards();
    const missing = res.missing.length;
    setStatus(`Εφαρμόστηκαν ${res.applied.length} από ${pending.length} εκκρεμείς διορθώσεις.` +
      (missing ? ` Δεν βρέθηκαν ακριβώς: ${missing}.` : ""), missing > 0);
  } catch (err) {
    setStatus(`Σφάλμα: ${err.message}`, true);
  } finally {
    setBusy(false);
  }
}

async function runCheck() {
  setBusy(true);
  $("results").hidden = true;
  $("usage").textContent = "";
  setStatus("Ελέγχω το κείμενο…");
  try {
    const s = await kfLoadSettings();
    if (!s.apiKey && s.provider !== "custom") {
      throw new Error("Βάλτε πρώτα το κλειδί API στις ρυθμίσεις.");
    }
    const details = await browser.compose.getComposeDetails(tabId);
    const text = details.isPlainText ? details.body : kfHtmlToText(details.body);
    if (!text.trim()) throw new Error("Το email είναι κενό.");

    const subject = details.subject || "(χωρίς θέμα)";
    const attachmentCount = details.attachments ? details.attachments.length : 0;
    const userMessage =
      `Θέμα: ${subject}\n` +
      `Συνημμένα: ${attachmentCount}\n\n` +
      `Κείμενο:\n"""\n${text}\n"""`;

    const ignored = s.ignored || [];
    const res = await kfCallModel(s, kfSystemPrompt(ignored), userMessage);
    const parsed = kfParseResult(res.text);
    const corrections = parsed.corrections
      .filter(c => !ignored.includes(c.original))
      .map(c => ({ original: c.original, replacement: c.replacement, reason: c.reason || "", status: "pending" }));

    const cost = kfCost(s, res.inTok, res.outTok);
    const entry = {
      id: Date.now(),
      at: new Date().toISOString(),
      subject,
      provider: s.provider,
      model: kfEffectiveModel(s),
      inTok: res.inTok,
      outTok: res.outTok,
      eur: cost ? cost.eur : null,
      corrections: corrections.map(c => ({ original: c.original, replacement: c.replacement, status: "pending" }))
    };
    await pushHistory(entry);

    ctx = { entryId: entry.id, text, corrections, issues: parsed.issues };
    $("usage").textContent = costLine(cost, res.inTok, res.outTok);
    renderIssues();
    renderCards();
    setStatus(corrections.length
      ? `Βρέθηκαν ${corrections.length} προτάσεις διόρθωσης.`
      : "Δεν χρειάζεται διόρθωση.");
  } catch (err) {
    setStatus(`Σφάλμα: ${err.message}`, true);
  } finally {
    setBusy(false);
  }
}

async function init() {
  $("check").addEventListener("click", runCheck);
  $("applyAll").addEventListener("click", applyAll);
  $("settings").addEventListener("click", (e) => {
    e.preventDefault();
    browser.runtime.openOptionsPage();
  });

  const s = await kfLoadSettings();
  const label = KF_PROVIDERS[s.provider] ? KF_PROVIDERS[s.provider].label : s.provider;
  $("model").textContent = `${label} · ${kfEffectiveModel(s) || "χωρίς μοντέλο"}`;

  const [tab] = await browser.tabs.query({ active: true, currentWindow: true });
  tabId = tab.id;
}

init().catch(err => setStatus(`Σφάλμα: ${err.message}`, true));
