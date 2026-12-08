const $ = (id) => document.getElementById(id);

let S = null;

function show(text, isError = false) {
  const el = $("msg");
  el.textContent = text;
  el.className = isError ? "err" : "";
}

function readForm() {
  return {
    provider: $("provider").value,
    model: $("model").value.trim(),
    baseUrl: $("baseUrl").value.trim(),
    apiKey: $("apiKey").value.trim()
  };
}

function fmtDate(iso) {
  const d = new Date(iso);
  const p = (n) => String(n).padStart(2, "0");
  return `${p(d.getDate())}/${p(d.getMonth() + 1)}/${d.getFullYear()} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

function syncProviderUi() {
  const provider = $("provider").value;
  $("baseRow").hidden = provider !== "custom";
  $("model").placeholder = KF_PROVIDERS[provider].defaultModel || "π.χ. llama3.1";
  fillPrices();
}

function fillPrices() {
  const key = kfPriceKey(readForm());
  const p = (S.prices || {})[key] || {};
  $("pIn").value = p.input ?? "";
  $("pOut").value = p.output ?? "";
  $("pKey").textContent = key.replace("|", " · ");
}

// Custom endpoints live on a host the add-on does not know in advance, so ask for access to that origin.
async function ensureEndpointAccess(provider, baseUrl) {
  if (provider !== "custom" || !baseUrl) return true;
  let origin;
  try {
    origin = new URL(baseUrl).origin;
  } catch {
    throw new Error("Μη έγκυρο Base URL.");
  }
  return await browser.permissions.request({ origins: [`${origin}/*`] });
}

async function save() {
  const form = readForm();
  try {
    const granted = await ensureEndpointAccess(form.provider, form.baseUrl);
    if (!granted) {
      show("Δεν δόθηκε πρόσβαση στο endpoint. Οι ρυθμίσεις δεν αποθηκεύτηκαν.", true);
      return;
    }
    const prices = { ...(S.prices || {}) };
    const key = kfPriceKey(form);
    const pIn = $("pIn").value;
    const pOut = $("pOut").value;
    if (pIn !== "" && pOut !== "") {
      prices[key] = { input: Number(pIn), output: Number(pOut) };
    } else {
      delete prices[key];
    }
    const eurRate = Number($("eurRate").value) || 0.91;
    await browser.storage.local.set({ ...form, prices, eurRate });
    S = await kfLoadSettings();
    fillPrices();
    show("Αποθηκεύτηκε.");
  } catch (err) {
    show(`Σφάλμα: ${err.message}`, true);
  }
}

async function test() {
  show("Δοκιμή σύνδεσης…");
  const form = readForm();
  try {
    const granted = await ensureEndpointAccess(form.provider, form.baseUrl);
    if (!granted) throw new Error("Δεν δόθηκε πρόσβαση στο endpoint.");
    const res = await kfCallModel(form, "Είσαι δοκιμή σύνδεσης.", 'Απάντησε μόνο με {"ok": true}');
    show(`Συνδέθηκε. Απάντηση: ${res.text.slice(0, 80)}`);
  } catch (err) {
    show(`Σφάλμα: ${err.message}`, true);
  }
}

function renderIgnored() {
  const list = $("ignored");
  list.replaceChildren();
  const ignored = S.ignored || [];
  $("noIgnored").hidden = ignored.length > 0;
  $("clearIgnored").hidden = ignored.length === 0;
  ignored.forEach((text, i) => {
    const li = document.createElement("li");
    const span = document.createElement("span");
    span.textContent = text;
    const btn = document.createElement("button");
    btn.className = "small";
    btn.textContent = "Αφαίρεση";
    btn.addEventListener("click", async () => {
      const next = (S.ignored || []).filter((_, j) => j !== i);
      await browser.storage.local.set({ ignored: next });
      S = await kfLoadSettings();
      renderIgnored();
    });
    li.append(span, " ", btn);
    list.append(li);
  });
}

function renderHistory() {
  const body = $("history");
  body.replaceChildren();
  const history = S.history || [];
  $("noHistory").hidden = history.length > 0;

  let totalEur = 0;
  let totalTok = 0;
  for (const h of history) {
    totalTok += (h.inTok || 0) + (h.outTok || 0);
    if (h.eur != null) totalEur += h.eur;

    const tr = document.createElement("tr");
    const applied = (h.corrections || []).filter(c => c.status === "applied").length;
    const cells = [
      fmtDate(h.at),
      h.subject || "",
      h.model || "",
      `${applied} / ${(h.corrections || []).length}`,
      (h.inTok || 0) + (h.outTok || 0),
      h.eur != null ? `${h.eur.toLocaleString("el-GR", { minimumFractionDigits: 4, maximumFractionDigits: 4 })} €` : "–"
    ];
    cells.forEach((value, idx) => {
      const td = document.createElement("td");
      td.textContent = String(value);
      if (idx >= 3) td.className = "num";
      tr.append(td);
    });
    body.append(tr);
  }

  $("totals").textContent =
    `Σύνολο: ${history.length} έλεγχοι · ${totalTok.toLocaleString("el-GR")} tokens · κόστος ≈ ` +
    `${totalEur.toLocaleString("el-GR", { minimumFractionDigits: 4, maximumFractionDigits: 4 })} € ` +
    `(μόνο για έλεγχους με ορισμένη τιμή)`;
  $("clearHistory").disabled = history.length === 0;
}

async function clearHistory() {
  if (!confirm("Να διαγραφεί όλο το ιστορικό ελέγχων;")) return;
  await browser.storage.local.set({ history: [] });
  S = await kfLoadSettings();
  renderHistory();
}

async function clearIgnored() {
  if (!confirm("Να αφαιρεθούν όλες οι αγνοημένες διορθώσεις;")) return;
  await browser.storage.local.set({ ignored: [] });
  S = await kfLoadSettings();
  renderIgnored();
}

async function init() {
  S = await kfLoadSettings();
  $("provider").value = S.provider;
  $("model").value = S.model;
  $("baseUrl").value = S.baseUrl;
  $("apiKey").value = S.apiKey;
  $("eurRate").value = S.eurRate;
  syncProviderUi();
  renderIgnored();
  renderHistory();

  $("provider").addEventListener("change", syncProviderUi);
  $("model").addEventListener("input", fillPrices);
  $("save").addEventListener("click", save);
  $("test").addEventListener("click", test);
  $("clearHistory").addEventListener("click", clearHistory);
  $("clearIgnored").addEventListener("click", clearIgnored);
}

init();
