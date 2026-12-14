// Provider definitions, model calls, prompt and cost. Loaded as a plain script in popup and options pages.

const KF_PROVIDERS = {
  claude: { label: "Claude (Anthropic)", defaultModel: "claude-sonnet-5-5" },
  openai: { label: "ChatGPT (OpenAI)", defaultModel: "gpt-4o" },
  gemini: { label: "Gemini (Google)", defaultModel: "gemini-3.5-flash-lite" },
  custom: { label: "Άλλο (OpenAI-συμβατό endpoint)", defaultModel: "" }
};

const KF_BASE_PROMPT = `Είσαι ελεγκτής επαγγελματικών email. Ο αποστολέας είναι ο φωτογράφος Κώστας Φρυγανιώτης, που γράφει σε πελάτες και συνεργάτες (κυρίως στα ελληνικά, ενίοτε στα αγγλικά).

Έλεγξε:
1. Ορθογραφία.
2. Γραμματική και σύνταξη.
3. Λογική συνοχή: αντιφάσεις σε ημερομηνίες, ώρες, ποσά ή ονόματα· αναφορά σε συνημμένο όταν δεν υπάρχει συνημμένο (και το αντίστροφο)· ερωτήματα χωρίς σαφή ζητούμενο.
4. Σαφήνεια: προτάσεις που είναι ασαφείς ή δυσνόητες.

Κανόνες:
- Μην αλλάζεις το νόημα. Κράτα το ύφος του αποστολέα: φυσικό, ούτε υπερβολικά τυπικό ούτε χαλαρό.
- Γράφει σε πρώτο ενικό. Μην το μετατρέπεις σε πληθυντικό ή πρώτο πληθυντικό.
- Μην μαντεύεις ποσά, ημερομηνίες, ώρες ή ονόματα. Αν κάτι λείπει ή είναι ασαφές, γράψε το μόνο ως παρατήρηση (issue), χωρίς διόρθωση.
- Οι προτάσεις διόρθωσης (corrections) αφορούν μόνο ορθογραφία, γραμματική, σύνταξη και σαφήνεια.
- Κάθε "original" πρέπει να είναι ΑΚΡΙΒΩΣ υπο-συμβολοσειρά του κειμένου, με την ίδια στίξη και τα ίδια κεφαλαία. Κράτα το μικρό (μία λέξη ή μία φράση) και μην επικαλύπτεις άλλη διόρθωση.
- Όλα τα σχόλια στα ελληνικά.

Απάντησε ΜΟΝΟ με έγκυρο JSON της μορφής:
{"issues":[{"type":"spelling|grammar|logic|clarity","note":"σύντομη περιγραφή"}],"corrections":[{"original":"...","replacement":"...","reason":"σύντομη αιτιολόγηση"}]}
Αν δεν υπάρχει τίποτα να σημειωθεί, επίστρεψε κενές λίστες.`;

function kfSystemPrompt(ignored) {
  let prompt = KF_BASE_PROMPT;
  if (ignored && ignored.length) {
    prompt += `\n\nΟ αποστολέας έχει ήδη απορρίψει οριστικά τις παρακάτω διορθώσεις (τα "original"). Μην τις προτείνεις ξανά, ούτε παρόμοιες: ${JSON.stringify(ignored.slice(0, 100))}`;
  }
  return prompt;
}

async function kfLoadSettings() {
  return await browser.storage.local.get({
    provider: "claude",
    model: "",
    apiKey: "",
    baseUrl: "",
    prices: {},
    eurRate: 0.91,
    ignored: [],
    history: []
  });
}

function kfEffectiveModel(s) {
  return s.model || (KF_PROVIDERS[s.provider] ? KF_PROVIDERS[s.provider].defaultModel : "");
}

function kfPriceKey(s) {
  return `${s.provider}|${kfEffectiveModel(s)}`;
}

// Prices are per 1M tokens in USD, entered by the user in the options page.
// Returns null when no price is set for the current provider and model.
function kfCost(s, inTok, outTok) {
  const price = (s.prices || {})[kfPriceKey(s)];
  if (!price) return null;
  const usd = (inTok * price.input + outTok * price.output) / 1000000;
  return { usd, eur: usd * (s.eurRate || 0.91) };
}

async function kfJson(response) {
  const text = await response.text();
  if (!response.ok) {
    throw new Error(`HTTP ${response.status}: ${text.slice(0, 300)}`);
  }
  return JSON.parse(text);
}

// Returns { text, inTok, outTok }. Token counts come from the provider's usage field.
async function kfCallModel(s, system, user) {
  const model = kfEffectiveModel(s);

  if (s.provider === "claude") {
    const r = await fetch("https://api.anthropic.com/v1/messages", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-api-key": s.apiKey,
        "anthropic-version": "2023-06-01",
        "anthropic-dangerous-direct-browser-access": "true"
      },
      body: JSON.stringify({
        model,
        max_tokens: 4096,
        system,
        messages: [{ role: "user", content: user }]
      })
    });
    const data = await kfJson(r);
    return {
      text: data.content.filter(b => b.type === "text").map(b => b.text).join(""),
      inTok: data.usage ? data.usage.input_tokens || 0 : 0,
      outTok: data.usage ? data.usage.output_tokens || 0 : 0
    };
  }

  if (s.provider === "gemini") {
    const r = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`,
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-goog-api-key": s.apiKey
        },
        body: JSON.stringify({
          systemInstruction: { parts: [{ text: system }] },
          contents: [{ role: "user", parts: [{ text: user }] }],
          generationConfig: { responseMimeType: "application/json", temperature: 0.2 }
        })
      }
    );
    const data = await kfJson(r);
    const meta = data.usageMetadata || {};
    return {
      text: data.candidates[0].content.parts.filter(p => !p.thought).map(p => p.text || "").join(""),
      inTok: meta.promptTokenCount || 0,
      outTok: meta.candidatesTokenCount || 0
    };
  }

  // ChatGPT (OpenAI) and any OpenAI-compatible endpoint (Ollama, Groq, OpenRouter, ...)
  const base = (s.provider === "openai" ? "https://api.openai.com/v1" : s.baseUrl.trim()).replace(/\/+$/, "");
  if (!base) throw new Error("Λείπει το Base URL του endpoint.");
  const headers = { "content-type": "application/json" };
  if (s.apiKey) headers.authorization = `Bearer ${s.apiKey}`;
  const r = await fetch(`${base}/chat/completions`, {
    method: "POST",
    headers,
    body: JSON.stringify({
      model,
      temperature: 0.2,
      messages: [
        { role: "system", content: system },
        { role: "user", content: user }
      ]
    })
  });
  const data = await kfJson(r);
  return {
    text: data.choices[0].message.content,
    inTok: data.usage ? data.usage.prompt_tokens || 0 : 0,
    outTok: data.usage ? data.usage.completion_tokens || 0 : 0
  };
}

// Extracts the first complete JSON object from the model answer.
// Handles code fences and text around the object, and ignores braces inside strings.
function kfExtractJson(raw) {
  const cleaned = raw.replace(/```(?:json)?/gi, "").trim();
  try {
    return JSON.parse(cleaned);
  } catch (_) { /* fall through to scanning */ }
  const first = cleaned.indexOf("{");
  if (first < 0) throw new Error("Η απάντηση του μοντέλου δεν περιείχε JSON.");
  let depth = 0, inString = false, escaped = false;
  for (let i = first; i < cleaned.length; i++) {
    const ch = cleaned[i];
    if (inString) {
      if (escaped) escaped = false;
      else if (ch === "\\") escaped = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') inString = true;
    else if (ch === "{") depth++;
    else if (ch === "}") {
      depth--;
      if (depth === 0) return JSON.parse(cleaned.slice(first, i + 1));
    }
  }
  throw new Error("Το JSON της απάντησης είναι ημιτελές.");
}

// Validates the parsed answer.
function kfParseResult(raw) {
  const obj = kfExtractJson(raw);
  const issues = Array.isArray(obj.issues) ? obj.issues : [];
  const corrections = (Array.isArray(obj.corrections) ? obj.corrections : []).filter(
    c => c && typeof c.original === "string" && typeof c.replacement === "string" &&
      c.original.length > 0 && c.original !== c.replacement
  );
  return { issues, corrections };
}
