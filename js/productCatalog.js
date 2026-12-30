import { $, esc, fmtD } from "./utils.js";
import { SHARED, app } from "./state.js";
import { fbPush, fbUpdate, fbTransaction, productsReady } from "./firebase.js";
import { dlcStatus } from "./dlc.js";

const SUPPLIER_FIELD_MAP = {
  "dlc-prod": "dlc-sup",
  "rv-prod": null,
  "vrac-name": "vrac-sup",
};

// Champs code-barres à remplir automatiquement quand on choisit un produit.
const BARCODE_FIELD_MAP = {
  "si-name": "si-barcode",
};

// Champs renseignés dans `fields` mais vides sur la fiche (ne jamais écraser une saisie manuelle).
function missingFields(p, fields) {
  return Object.fromEntries(Object.entries(fields).filter(([k, v]) => v && !p[k]));
}

export async function saveProductToCatalog(name, supplier, barcode, extra = {}) {
  if (!name || !app.firebaseMode) return;
  await productsReady;
  const existing = findProduct(name, barcode);
  if (existing) {
    const patch = missingFields(existing, { supplier, barcode, ...extra });
    if (Object.keys(patch).length) fbUpdate(`products/${existing.id}`, patch);
    return;
  }
  fbPush("products", {
    name,
    supplier: supplier || "",
    barcode: barcode || "",
    emplacementStock: extra.emplacementStock || "",
    emplacementRayon: extra.emplacementRayon || "",
  });
}

// Retrouve le nom d'un produit déjà connu à partir de son code-barres.
export function findProductByBarcode(barcode) {
  if (!barcode) return "";
  const p = SHARED.products.find((x) => x.barcode && x.barcode === barcode);
  return p ? p.name : "";
}

// Normalise un nom pour comparer (accents/casse/ponctuation/espaces ignorés).
export function normName(s) {
  return (s || "")
    .toString()
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

// Retrouve un produit par code-barres (exact) puis par nom normalisé.
export function findProduct(name, barcode) {
  const bc = (barcode || "").trim();
  if (bc) {
    const byBc = SHARED.products.find((p) => (p.barcode || "").trim() === bc);
    if (byBc) return byBc;
  }
  const nk = normName(name);
  return (nk && SHARED.products.find((p) => normName(p.name) === nk)) || null;
}

// DLC d'un produit sous forme de tableau [{date, qty}] (compat champ unique).
export function productDlcs(p) {
  if (Array.isArray(p.dlcs)) return p.dlcs.filter((d) => d && d.date);
  if (p.dlc) return [{ date: p.dlc, qty: p.dlcQty || "" }];
  return [];
}

// Modifie la liste de DLC à partir de la version du serveur, et nettoie l'ancien champ unique.
function editProductDlcs(id, edit, patch = {}) {
  return fbTransaction(`products/${id}`, (p) => {
    if (!p) return p;
    const { dlc, dlcQty, ...rest } = p;
    const dlcs = edit(productDlcs(p)).sort((a, b) => a.date.localeCompare(b.date));
    return { ...rest, ...patch, dlcs };
  });
}

// Crée/met à jour un produit en AJOUTANT une DLC (plusieurs possibles).
export async function upsertProductDlc(name, supplier, barcode, date, qty) {
  if (!name || !app.firebaseMode) return;
  await productsReady;
  const p = findProduct(name, barcode);
  const added = { date, qty: qty || "" };
  if (p) {
    editProductDlcs(
      p.id,
      (list) => (list.some((d) => d.date === date) ? list : [...list, added]),
      missingFields(p, { supplier, barcode })
    );
  } else {
    fbPush("products", {
      name,
      supplier: supplier || "",
      barcode: barcode || "",
      emplacementStock: "",
      emplacementRayon: "",
      category: "",
      dlcs: [added],
    });
  }
}

// Enlève UNE DLC (date précise) d'un produit — produit "traité" pour ce lot.
export function removeProductDlc(id, date) {
  editProductDlcs(id, (list) => list.filter((d) => d.date !== date));
}

// Applique ce que la fiche a changé entre `before` et `after`, sans toucher aux DLC
// ajoutées ou traitées par un collègue entre-temps.
export function mergeProductDlcs(id, before, after) {
  const same = (a, b) => a.date === b.date && String(a.qty || "") === String(b.qty || "");
  const changed = after.filter((a) => !before.some((b) => same(a, b)));
  const gone = before.filter((b) => !after.some((a) => a.date === b.date));
  if (!changed.length && !gone.length) return;
  const touched = new Set([...changed, ...gone].map((d) => d.date));
  editProductDlcs(id, (list) => [...list.filter((d) => !touched.has(d.date)), ...changed]);
}

// Import d'un produit depuis Excel : crée ou met à jour (par code-barres/nom)
// SANS toucher à l'emplacement stock ni aux DLC (données propres à l'app).
export function importProduct(row) {
  if (!row.name || !app.firebaseMode) return "skip";
  const p = findProduct(row.name, row.barcode);
  if (p) {
    const patch = {};
    if (row.name && row.name !== p.name) patch.name = row.name;
    if (row.barcode && (row.barcode || "").trim() && !(p.barcode || "").trim()) patch.barcode = row.barcode.trim();
    if (row.supplier && row.supplier !== p.supplier) patch.supplier = row.supplier;
    if (row.category && row.category !== p.category) patch.category = row.category;
    if (Object.keys(patch).length) fbUpdate(`products/${p.id}`, patch);
    return "update";
  }
  fbPush("products", {
    name: row.name,
    barcode: (row.barcode || "").trim(),
    supplier: row.supplier || "",
    category: row.category || "",
    emplacementStock: "",
    emplacementRayon: "",
    dlcs: [],
  });
  return "create";
}

export function showProductSuggestions(inputId, dropId, context) {
  const q = $(inputId).value.trim().toLowerCase();
  const drop = $(dropId);
  if (!q || q.length < 2) {
    drop.style.display = "none";
    return;
  }

  const catalog = {};
  const ensure = (key, base) => {
    if (!catalog[key]) {
      catalog[key] = { name: base.name, supplier: base.supplier || "", barcode: base.barcode || "", dlcDates: [] };
    }
    return catalog[key];
  };

  SHARED.products.forEach((p) => {
    const key = p.name.toLowerCase();
    if (!key.includes(q)) return;
    const entry = ensure(key, p);
    if (p.supplier && !entry.supplier) entry.supplier = p.supplier;
    if (p.barcode && !entry.barcode) entry.barcode = p.barcode;
  });
  SHARED.dlc.forEach((d) => {
    const key = (d.name || "").toLowerCase();
    if (!key.includes(q)) return;
    const entry = ensure(key, d);
    if (d.supplier && !entry.supplier) entry.supplier = d.supplier;
    entry.dlcDates.push({ date: d.date, status: dlcStatus(d.date) });
  });
  SHARED.reserve.forEach((r) => {
    const key = (r.name || "").toLowerCase();
    if (!key.includes(q)) return;
    ensure(key, { name: r.name, supplier: "" });
  });

  const entries = Object.values(catalog);
  if (!entries.length) {
    drop.style.display = "none";
    return;
  }

  let html = `<div class="dlc-sug-warn">📋 Produits existants :</div>`;
  entries.forEach((p) => {
    let extra = "";
    if (context === "dlc" && p.dlcDates.length) {
      extra = " — " + p.dlcDates
        .map((d) => `<span class="dlc-sug-date">${fmtD(d.date)} (${d.status.label})</span>`)
        .join(", ");
    }
    html += `<div class="dlc-sug-item" data-name="${esc(p.name)}" data-supplier="${esc(p.supplier)}" data-barcode="${esc(p.barcode || "")}" style="cursor:pointer">
      <span class="dlc-sug-name">${esc(p.name)}</span>${p.supplier ? ` · <span style="color:var(--ink3)">🏭 ${esc(p.supplier)}</span>` : ""}${p.barcode ? ` · <span style="color:var(--ink3)">🔖 ${esc(p.barcode)}</span>` : ""}${extra}
    </div>`;
  });
  drop.innerHTML = html;
  drop.style.display = "block";

  drop.onclick = (e) => {
    const item = e.target.closest(".dlc-sug-item");
    if (!item) return;
    $(inputId).value = item.dataset.name;
    const supField = SUPPLIER_FIELD_MAP[inputId];
    if (supField && item.dataset.supplier) $(supField).value = item.dataset.supplier;
    const bcField = BARCODE_FIELD_MAP[inputId];
    if (bcField && item.dataset.barcode && $(bcField)) $(bcField).value = item.dataset.barcode;
    drop.style.display = "none";
  };
}

export function bindProductSuggestions(inputId, dropId, context) {
  const el = $(inputId);
  if (!el) return;
  el.addEventListener("input", () => showProductSuggestions(inputId, dropId, context));
  el.addEventListener("focus", () => showProductSuggestions(inputId, dropId, context));
  el.addEventListener("blur", () => {
    setTimeout(() => {
      const d = $(dropId);
      if (d) d.style.display = "none";
    }, 250);
  });
}
