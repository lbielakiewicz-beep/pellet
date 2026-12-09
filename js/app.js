import * as S from './store.js';
import * as F from './forecast.js';
import { getWeather, geocode, tempLookup, weatherInfo } from './weather.js';
import * as C from './cloud.js';
import * as P from './piec.js';
import * as B from './bills.js';

const DAY = F.DAY;
let data = S.load();
let weather = null;
let weatherLoading = false;

// ---------- pomocnicze ----------
const $ = (s, r = document) => r.querySelector(s);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const nf = (n, d = 0) => new Intl.NumberFormat('pl-PL', { maximumFractionDigits: d, minimumFractionDigits: 0 }).format(n);
const money = (n, d = 0) => new Intl.NumberFormat('pl-PL', { style: 'currency', currency: 'PLN', maximumFractionDigits: d, minimumFractionDigits: d }).format(n);
const sameYear = t => new Date(t).getFullYear() === new Date().getFullYear();
const fmtDate = t => new Date(t).toLocaleDateString('pl-PL', { day: 'numeric', month: 'long', ...(sameYear(t) ? {} : { year: 'numeric' }) });
const fmtShort = t => new Date(t).toLocaleDateString('pl-PL', { day: 'numeric', month: 'short' });
const fmtTime = t => new Date(t).toLocaleTimeString('pl-PL', { hour: '2-digit', minute: '2-digit' });
const fmtDay = t => {
  const d = F.startOfDay(t), today = F.startOfDay(Date.now());
  if (d === today) return 'Dziś';
  if (d === F.addDays(today, -1)) return 'Wczoraj';
  const s = new Date(t).toLocaleDateString('pl-PL', { weekday: 'long', day: 'numeric', month: 'long', ...(sameYear(t) ? {} : { year: 'numeric' }) });
  return s.charAt(0).toUpperCase() + s.slice(1);
};
const toLocalInput = t => { const d = new Date(t); return `${F.ymd(d)}T${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`; };
const num = v => { const n = parseFloat(String(v ?? '').replace(',', '.')); return Number.isFinite(n) ? n : NaN; };

function wordBags(n) {
  if (!Number.isInteger(n)) return 'worka';
  if (n === 1) return 'worek';
  const d = n % 10, h = n % 100;
  return d >= 2 && d <= 4 && !(h >= 12 && h <= 14) ? 'worki' : 'worków';
}
const bags = kg => {
  const b = Math.round((kg / data.settings.bagKg) * 10) / 10;
  return `${nf(b, 1)} ${wordBags(b)}`;
};
const wordDays = n => (n === 1 ? 'dzień' : 'dni');
function wordPallets(n) {
  if (!Number.isInteger(n)) return 'palety';
  if (n === 1) return 'paleta';
  const d = n % 10, h = n % 100;
  return d >= 2 && d <= 4 && !(h >= 12 && h <= 14) ? 'palety' : 'palet';
}

function persist() { S.save(data); C.push(data); render(); }

function syncObj(t, src) {
  for (const k of Object.keys(t)) if (!(k in src)) delete t[k];
  return Object.assign(t, src);
}

// zmiany z chmury (inny telefon albo potwierdzenie własnego zapisu)
function applyRemote(patch) {
  const before = C.stable(data);
  const oldLoc = `${data.settings.lat},${data.settings.lon}`;
  if (patch.settings) syncObj(data.settings, { ...S.DEFAULT_SETTINGS, ...patch.settings });
  for (const k of C.COLS) {
    if (!patch[k]) continue;
    // zachowujemy te same obiekty (otwarty formularz edycji trzyma do nich odwołanie)
    const byId = new Map(data[k].map(r => [r.id, r]));
    data[k] = patch[k].map(r => (byId.has(r.id) ? syncObj(byId.get(r.id), r) : r));
  }
  if (C.stable(data) === before) return;
  S.save(data);
  safeRender();
  if (`${data.settings.lat},${data.settings.lon}` !== oldLoc) refreshWeather();
}

// nie przerysowuj widoku, gdy ktoś właśnie coś wpisuje
let renderLater = false;
function safeRender() {
  const a = document.activeElement;
  if ($('#dlg').open || (a && a.closest('#view') && /^(INPUT|TEXTAREA|SELECT)$/.test(a.tagName))) { renderLater = true; return; }
  render();
}
document.addEventListener('focusout', () => setTimeout(() => { if (renderLater) { renderLater = false; safeRender(); } }, 300));
$('#dlg').addEventListener('close', () => { if (renderLater) { renderLater = false; safeRender(); } });

function toast(msg, undo, ms) {
  const el = $('#toast');
  el.innerHTML = `<span>${esc(msg)}</span>${undo ? '<button type="button">Cofnij</button>' : ''}`;
  el.hidden = false;
  clearTimeout(toast.t);
  if (undo) el.querySelector('button').onclick = () => { undo(); el.hidden = true; };
  toast.t = setTimeout(() => (el.hidden = true), ms || (undo ? 6000 : 3000));
}

const ICON = {
  warn: '<svg viewBox="0 0 24 24" class="ic"><path d="M12 3 2 21h20L12 3zm0 6v5m0 3v.5" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>',
  ok: '<svg viewBox="0 0 24 24" class="ic"><circle cx="12" cy="12" r="9" fill="none" stroke="currentColor" stroke-width="2"/><path d="m8 12 3 3 5-6" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>',
  crit: '<svg viewBox="0 0 24 24" class="ic"><circle cx="12" cy="12" r="9" fill="none" stroke="currentColor" stroke-width="2"/><path d="M12 7v6m0 3.5v.5" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>',
  phone: '<svg viewBox="0 0 24 24" class="ic"><path d="M5 4h4l2 5-2.5 1.5a11 11 0 0 0 5 5L15 13l5 2v4a2 2 0 0 1-2 2A16 16 0 0 1 3 6a2 2 0 0 1 2-2" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round"/></svg>',
};

// ---------- obliczenia ----------
function compute() {
  const now = Date.now();
  const base = data.settings.baseTemp;
  const stock = F.computeStock(data);
  const tempMap = weather ? { ...weather.history, ...weather.forecast } : null;
  const model = F.fitModel(data, tempMap, now);
  const tf = tempLookup(weather);
  const mid = F.simulate(stock, model, tf, base, now);
  const pess = F.simulate(stock, model, tf, base, now, 1 + model.spread);
  const opt = F.simulate(stock, model, tf, base, now, Math.max(0.1, 1 - model.spread));
  const todayTemp = tf(F.ymd(now));
  const todayRate = model.type === 'none' ? null : F.rateAt(model, todayTemp, base);
  const price = F.currentPricePerKg(data);
  let orderBy = null;
  if (pess.runOut) orderBy = pess.runOut - (Number(data.settings.leadDays) + Number(data.settings.safetyDays)) * DAY;
  return { now, stock, model, mid, pess, opt, todayTemp, todayRate, price, orderBy };
}

function avgLastDays(n) {
  if (!data.fills.length) return null;
  const now = Date.now();
  const first = Math.min(...data.fills.map(f => f.ts));
  const span = Math.min(n, (now - first) / DAY);
  if (span < 1) return null;
  const kg = data.fills.filter(f => f.ts >= now - n * DAY).reduce((s, f) => s + f.kg, 0);
  return kg / span;
}

// ---------- formularze (okno dialogowe) ----------
function fieldHtml(f) {
  const id = `f_${f.name}`;
  const req = f.required ? 'required' : '';
  let input;
  if (f.type === 'select') {
    input = `<select id="${id}" name="${f.name}" ${req}>${f.options.map(o => `<option value="${esc(o.value)}" ${String(o.value) === String(f.value ?? '') ? 'selected' : ''}>${esc(o.label)}</option>`).join('')}</select>`;
  } else if (f.type === 'textarea') {
    input = `<textarea id="${id}" name="${f.name}" rows="2" placeholder="${esc(f.placeholder || '')}">${esc(f.value)}</textarea>`;
  } else {
    const isNum = f.type === 'number';
    input = `<input id="${id}" name="${f.name}" type="${isNum ? 'text' : f.type || 'text'}" ${isNum ? `inputmode="decimal"` : ''} value="${esc(f.value)}" placeholder="${esc(f.placeholder || '')}" ${req} ${f.autofocus ? 'autofocus' : ''}>`;
  }
  return `<label class="field ${f.half ? 'half' : ''}" for="${id}"><span>${esc(f.label)}</span>${input}${f.hint ? `<small>${esc(f.hint)}</small>` : ''}</label>`;
}

function openForm({ title, fields, submitLabel = 'Zapisz', onSubmit, onDelete, intro = '' }) {
  const dlg = $('#dlg'), form = $('#dlgForm');
  form.innerHTML = `<h2>${esc(title)}</h2>${intro}<div class="fields">${fields.map(fieldHtml).join('')}</div>
    <p class="form-err" hidden></p>
    <div class="dlg-actions">
      ${onDelete ? '<button type="button" class="btn danger" data-act="del">Usuń</button>' : ''}
      <span class="sp"></span>
      <button type="button" class="btn ghost" data-act="cancel">Anuluj</button>
      <button type="submit" class="btn primary">${esc(submitLabel)}</button>
    </div>`;
  form.onsubmit = e => {
    e.preventDefault();
    const err = onSubmit(Object.fromEntries(new FormData(form)));
    if (err) { const p = form.querySelector('.form-err'); p.textContent = err; p.hidden = false; return; }
    dlg.close();
  };
  form.querySelector('[data-act=cancel]').onclick = () => dlg.close();
  if (onDelete) form.querySelector('[data-act=del]').onclick = () => {
    if (confirm('Na pewno usunąć ten wpis?')) { onDelete(); dlg.close(); }
  };
  dlg.showModal();
}

// --- zużycie ---
function addFill(bagCount, ts = Date.now(), note = '') {
  const f = { id: S.uid(), ts, bags: bagCount, kg: bagCount * data.settings.bagKg, note };
  data.fills.push(f);
  persist();
  toast(`Dodano ${nf(bagCount, 1)} ${wordBags(bagCount)} (${nf(f.kg, 1)} kg)`, () => {
    data.fills = data.fills.filter(x => x.id !== f.id);
    persist();
  });
}

// Szybkie dosypanie: okno z przyciskami +1 / +5 albo dowolną liczbą (chroni przed przypadkowym kliknięciem)
function quickFillDialog() {
  const dlg = $('#dlg'), form = $('#dlgForm');
  const bagKg = data.settings.bagKg;
  form.innerHTML = `<h2>Dosypanie do zasobnika</h2>
    <div class="qf-presets">
      <button type="button" class="btn add1" data-qf="1"><span class="plus">+1</span> worek<small>${nf(bagKg, 1)} kg</small></button>
      <button type="button" class="btn add1" data-qf="5"><span class="plus">+5</span> worków<small>${nf(5 * bagKg, 1)} kg</small></button>
    </div>
    <div class="fields qf-custom">
      <label class="field" for="f_qfBags"><span>Albo wpisz liczbę worków</span>
        <input id="f_qfBags" name="bags" type="text" inputmode="decimal" placeholder="np. 3"></label>
      <button type="submit" class="btn primary">Dodaj</button>
    </div>
    <p class="form-err" hidden></p>
    <div class="dlg-actions">
      <button type="button" class="btn ghost" data-act="qfMore">Inna data / notatka</button>
      <span class="sp"></span>
      <button type="button" class="btn ghost" data-act="cancel">Anuluj</button>
    </div>`;
  const done = n => { dlg.close(); addFill(n); };
  form.querySelectorAll('[data-qf]').forEach(b => (b.onclick = () => done(Number(b.dataset.qf))));
  form.onsubmit = e => {
    e.preventDefault();
    const n = num(form.elements.bags.value);
    if (!(n > 0)) { const p = form.querySelector('.form-err'); p.textContent = 'Podaj liczbę worków większą od zera.'; p.hidden = false; return; }
    done(n);
  };
  form.querySelector('[data-act=cancel]').onclick = () => dlg.close();
  form.querySelector('[data-act=qfMore]').onclick = () => { dlg.close(); fillForm(); };
  dlg.showModal();
}

function fillForm(existing, pre = {}) {
  openForm({
    title: existing ? 'Edytuj dosypanie' : 'Dosypanie do zasobnika',
    fields: [
      { name: 'bags', label: 'Liczba worków', type: 'number', value: existing ? existing.bags : pre.bags ?? 1, required: true, hint: `1 worek = ${nf(data.settings.bagKg, 1)} kg (zmienisz w Ustawieniach)`, autofocus: true },
      { name: 'ts', label: 'Kiedy', type: 'datetime-local', value: toLocalInput(existing ? existing.ts : pre.ts ?? Date.now()), required: true },
      { name: 'note', label: 'Notatka', type: 'textarea', value: existing?.note || pre.note || '' },
    ],
    onSubmit: v => {
      const b = num(v.bags);
      if (!(b > 0)) return 'Podaj liczbę worków większą od zera.';
      const ts = new Date(v.ts).getTime();
      if (!ts) return 'Podaj datę.';
      if (existing) {
        Object.assign(existing, { bags: b, kg: b * data.settings.bagKg, ts, note: v.note.trim() });
        persist();
      } else addFill(b, ts, v.note.trim());
    },
    onDelete: existing ? () => { data.fills = data.fills.filter(x => x !== existing); persist(); } : null,
  });
}

function inventoryForm(existing) {
  const cur = F.computeStock(data);
  openForm({
    title: existing ? 'Edytuj spis z natury' : 'Spis z natury (korekta stanu)',
    intro: existing ? '' : `<p class="muted">Policz worki w magazynie. Aplikacja wyliczyła: <b>${bags(Math.max(0, cur))}</b>. Wpisany stan zastąpi wyliczenie od tej chwili.</p>`,
    fields: [
      { name: 'bags', label: 'Worków w magazynie', type: 'number', value: existing ? existing.kg / data.settings.bagKg : '', required: true, autofocus: true },
      { name: 'ts', label: 'Kiedy', type: 'datetime-local', value: toLocalInput(existing ? existing.ts : Date.now()), required: true },
      { name: 'note', label: 'Notatka', type: 'textarea', value: existing?.note || '' },
    ],
    onSubmit: v => {
      const b = num(v.bags);
      if (!(b >= 0)) return 'Podaj liczbę worków.';
      const rec = { kg: b * data.settings.bagKg, ts: new Date(v.ts).getTime(), note: v.note.trim() };
      if (existing) Object.assign(existing, rec); else data.inventories.push({ id: S.uid(), ...rec });
      persist();
    },
    onDelete: existing ? () => { data.inventories = data.inventories.filter(x => x !== existing); persist(); } : null,
  });
}

// --- zakupy ---
function purchaseForm(existing) {
  const sOpts = [{ value: '', label: '— wybierz —' }, ...data.suppliers.map(s => ({ value: s.id, label: s.name }))];
  const e = existing || {};
  openForm({
    title: existing ? 'Edytuj zakup' : 'Nowy zakup pelletu',
    intro: data.suppliers.length ? '' : '<p class="muted">Dostawców dodasz w Ustawieniach → Dostawcy.</p>',
    fields: [
      { name: 'date', label: 'Data dostawy', type: 'date', value: e.date || F.ymd(Date.now()), required: true },
      { name: 'qty', label: 'Ilość', type: 'number', value: e.qty ?? (existing ? '' : 1), required: true, half: true, autofocus: !existing },
      { name: 'unit', label: 'Jednostka', type: 'select', value: e.unit || 'pallets', half: true, options: [{ value: 'pallets', label: 'palety' }, { value: 't', label: 'tony' }, { value: 'bags', label: 'worki' }, { value: 'kg', label: 'kg' }] },
      { name: 'price', label: 'Cena (zł)', type: 'number', value: e.priceInput ?? '', half: true },
      { name: 'priceMode', label: 'Cena za', type: 'select', value: e.priceMode || 'perPallet', half: true, options: [{ value: 'perPallet', label: 'paletę' }, { value: 'perT', label: 'tonę' }, { value: 'total', label: 'całość' }, { value: 'perBag', label: 'worek' }] },
      { name: 'palletBags', label: 'Worków na palecie', type: 'number', value: e.palletBags ?? data.settings.palletBags, hint: 'dotyczy jednostki i ceny „paleta”' },
      { name: 'transport', label: 'Transport (zł)', type: 'number', value: e.transport ?? '', placeholder: '0' },
      { name: 'supplierId', label: 'Dostawca', type: 'select', value: e.supplierId || '', options: sOpts },
      { name: 'grade', label: 'Rodzaj / certyfikat', value: e.grade || '', placeholder: 'np. ENplus A1, 6 mm' },
      { name: 'note', label: 'Notatka', type: 'textarea', value: e.note || '' },
    ],
    onSubmit: v => {
      const qty = num(v.qty);
      if (!(qty > 0)) return 'Podaj ilość.';
      const bagKg = data.settings.bagKg;
      const usesPallet = v.unit === 'pallets' || v.priceMode === 'perPallet';
      const palletBags = num(v.palletBags);
      if (usesPallet && !(palletBags > 0)) return 'Podaj liczbę worków na palecie.';
      const palletKg = palletBags * bagKg;
      const kg = { pallets: qty * palletKg, t: qty * 1000, bags: qty * bagKg, kg: qty }[v.unit];
      const price = v.price === '' ? 0 : num(v.price);
      if (!(price >= 0)) return 'Cena ma zły format.';
      const goodsPrice = { perPallet: price * kg / palletKg, perT: price * kg / 1000, perBag: price * kg / bagKg, total: price }[v.priceMode];
      const transport = v.transport === '' ? 0 : num(v.transport);
      if (!(transport >= 0)) return 'Koszt transportu ma zły format.';
      if (usesPallet) data.settings.palletBags = palletBags; // zapamiętaj na następny raz
      const rec = {
        date: v.date, qty, unit: v.unit, kg, priceInput: price, priceMode: v.priceMode,
        palletBags: usesPallet ? palletBags : null,
        goodsPrice: Math.round(goodsPrice * 100) / 100, transport, supplierId: v.supplierId || null,
        grade: v.grade.trim(), note: v.note.trim(),
      };
      if (existing) Object.assign(existing, rec); else data.purchases.push({ id: S.uid(), ...rec });
      persist();
      if (!existing) toast(`Dodano zakup: ${nf(kg)} kg`);
    },
    onDelete: existing ? () => { data.purchases = data.purchases.filter(x => x !== existing); persist(); } : null,
  });
}

// --- dostawcy ---
function supplierForm(existing) {
  const e = existing || {};
  openForm({
    title: existing ? 'Edytuj dostawcę' : 'Nowy dostawca',
    fields: [
      { name: 'name', label: 'Nazwa', value: e.name || '', required: true, autofocus: !existing },
      { name: 'phone', label: 'Telefon', type: 'tel', value: e.phone || '' },
      { name: 'address', label: 'Adres', value: e.address || '' },
      { name: 'leadDays', label: 'Czas dostawy (dni)', type: 'number', value: e.leadDays ?? '', half: true },
      { name: 'rating', label: 'Ocena pelletu', type: 'select', value: e.rating || '', half: true, options: [{ value: '', label: '—' }, ...[5, 4, 3, 2, 1].map(n => ({ value: n, label: '★'.repeat(n) }))] },
      { name: 'note', label: 'Notatka', type: 'textarea', value: e.note || '', placeholder: 'np. dużo popiołu, dobra kaloryczność' },
    ],
    onSubmit: v => {
      if (!v.name.trim()) return 'Podaj nazwę.';
      const rec = { name: v.name.trim(), phone: v.phone.trim(), address: v.address.trim(), leadDays: v.leadDays === '' ? null : num(v.leadDays), rating: v.rating ? Number(v.rating) : null, note: v.note.trim() };
      if (existing) Object.assign(existing, rec); else data.suppliers.push({ id: S.uid(), ...rec });
      persist();
    },
    onDelete: existing ? () => {
      data.suppliers = data.suppliers.filter(x => x !== existing);
      for (const p of data.purchases) if (p.supplierId === existing.id) p.supplierId = null;
      persist();
    } : null,
  });
}

// --- opłaty ---
const round2 = n => Math.round(n * 100) / 100;
const findKind = id => B.kinds(data.settings).find(k => k.id === id);
const monthName = m => { const s = F.parseYmd(`${m}-01`).toLocaleDateString('pl-PL', { month: 'long', year: 'numeric' }); return s.charAt(0).toUpperCase() + s.slice(1); };

function billForm(existing, pre = {}) {
  const e = existing || {};
  const ks = B.kinds(data.settings);
  const kindVal = existing ? e.kind || '' : pre.kind ?? (ks[0]?.id || '');
  const k = findKind(kindVal);
  const opts = [...ks.map(x => ({ value: x.id, label: x.name })), { value: '', label: 'Inny wydatek' }];
  if (e.kind && !findKind(e.kind)) opts.unshift({ value: e.kind, label: e.name });
  const today = F.ymd(Date.now());
  const isOther = !kindVal;
  openForm({
    title: existing ? 'Edytuj wydatek' : isOther ? 'Inny wydatek' : k?.invoice ? `Faktura: ${k.name}` : `Opłata: ${k?.name || ''}${pre.period ? ` za ${monthName(pre.period).toLowerCase()}` : ''}`,
    fields: [
      { name: 'kind', label: 'Rodzaj', type: 'select', value: kindVal, options: opts },
      { name: 'name', label: isOther ? 'Na co' : 'Opis (opcjonalnie)', value: existing && e.name !== findKind(e.kind)?.name ? e.name : '', placeholder: isOther ? 'np. ubezpieczenie domu, kominiarz' : k?.name || '', autofocus: isOther && !existing },
      { name: 'amount', label: 'Kwota (zł)', type: 'number', value: e.amount ?? pre.amount ?? '', required: true, half: true, autofocus: !isOther && !existing },
      { name: 'date', label: isOther || !k?.invoice ? 'Data' : 'Data faktury', type: 'date', value: e.date || today, required: true, half: true },
      { name: 'due', label: 'Termin płatności', type: 'date', value: e.due || pre.due || '', half: true, hint: 'puste = bez terminu' },
      { name: 'paid', label: 'Zapłacono dnia', type: 'date', value: existing ? e.paid || '' : pre.paid ?? (isOther || !k?.invoice ? today : ''), half: true, hint: 'puste = do zapłaty' },
      { name: 'note', label: 'Notatka', type: 'textarea', value: e.note || '', placeholder: 'np. nr faktury, okres rozliczeniowy' },
    ],
    onSubmit: v => {
      const amount = num(v.amount);
      if (!(amount > 0)) return 'Podaj kwotę większą od zera.';
      if (!v.date) return 'Podaj datę.';
      const kk = findKind(v.kind);
      const name = v.name.trim() || kk?.name || (v.kind && e.kind === v.kind ? e.name : '');
      if (!name) return 'Napisz, na co był wydatek.';
      const period = existing ? e.period || null : pre.period && v.kind === pre.kind ? pre.period : null;
      const autoDue = kk && !kk.invoice && kk.dueDay ? B.periodDue(kk, B.periodOf(kk, { period, date: v.date })) : null;
      const rec = { kind: v.kind || null, name, amount: round2(amount), date: v.date, due: v.due || autoDue, paid: v.paid || null, note: v.note.trim() };
      if (existing) Object.assign(existing, rec);
      else data.bills.push({ id: S.uid(), period, ...rec });
      persist();
      if (!existing) toast(`Dodano: ${name} ${money(amount, 2)}`);
    },
    onDelete: existing ? () => { data.bills = data.bills.filter(x => x !== existing); persist(); } : null,
  });
}

function billKindForm(existing) {
  const e = existing || { every: 1, invoice: true };
  const mode = e.invoice ? 'invoice' : e.variable ? 'variable' : 'fixed';
  openForm({
    title: existing ? `Stała opłata: ${e.name}` : 'Nowa stała opłata',
    intro: '<p class="muted small" id="kindHint"></p>',
    fields: [
      { name: 'name', label: 'Nazwa', value: e.name || '', required: true, autofocus: !existing, placeholder: 'np. gaz, ubezpieczenie domu' },
      { name: 'every', label: 'Jak często', type: 'select', value: e.every || 1, half: true, options: [1, 2, 3, 6, 12].map(n => ({ value: n, label: B.everyLabel(n) })) },
      { name: 'mode', label: 'Kwota', type: 'select', value: mode, half: true, options: [{ value: 'invoice', label: 'z faktury' }, { value: 'fixed', label: 'stała, bez faktury' }, { value: 'variable', label: 'zmienna, bez faktury' }] },
      { name: 'amount', label: 'Stała kwota (zł)', type: 'number', value: e.amount ?? '', half: true },
      { name: 'dueDay', label: 'Płatne do (dzień miesiąca)', type: 'number', value: e.dueDay ?? '', half: true },
      { name: 'schoolYear', label: 'Kiedy', type: 'select', value: e.schoolYear ? '1' : '0', half: true, options: [{ value: '0', label: 'cały rok' }, { value: '1', label: 'rok szkolny (wrz–cze)' }] },
      { name: 'arrears', label: 'Płatne za', type: 'select', value: e.arrears ? '1' : '0', half: true, options: [{ value: '0', label: 'bieżący miesiąc' }, { value: '1', label: 'poprzedni miesiąc' }] },
    ],
    onSubmit: v => {
      const name = v.name.trim();
      if (!name) return 'Podaj nazwę.';
      const invoice = v.mode === 'invoice', variable = v.mode === 'variable';
      const amount = v.amount === '' || variable ? null : num(v.amount);
      if (amount != null && !(amount > 0)) return 'Kwota ma zły format.';
      const dueDay = v.dueDay === '' ? null : Math.round(num(v.dueDay));
      if (dueDay != null && !(dueDay >= 1 && dueDay <= 31)) return 'Dzień miesiąca: od 1 do 31.';
      if (v.mode === 'fixed' && !amount) return 'Opłata ze stałą kwotą potrzebuje kwoty.';
      // kwota i termin z faktury – przy opłacie z fakturą nie zapamiętujemy stałych
      const rec = invoice
        ? { name, every: Number(v.every), invoice, variable: false, amount: null, dueDay: null, schoolYear: false, arrears: false }
        : { name, every: Number(v.every), invoice, variable, amount: variable ? null : round2(amount), dueDay, schoolYear: v.schoolYear === '1', arrears: v.arrears === '1' };
      // od kiedy naliczać opłatę bez faktury: od bieżącego miesiąca (wcześniejsze płaciło się poza aplikacją)
      // (płatne z dołu: od poprzedniego miesiąca – za niego płaci się w bieżącym)
      rec.since = !invoice ? e.since || B.ym(B.addMonths(F.ymd(Date.now()), rec.arrears ? -1 : 0)) : null;
      const ks = B.kinds(data.settings);
      data.settings.billKinds = existing ? ks.map(x => (x.id === existing.id ? { ...x, ...rec } : { ...x })) : [...ks.map(x => ({ ...x })), { id: S.uid(), ...rec }];
      persist();
    },
    onDelete: existing ? () => {
      data.settings.billKinds = B.kinds(data.settings).filter(x => x.id !== existing.id).map(x => ({ ...x }));
      persist();
      toast('Usunięto rodzaj opłaty – wpisane rachunki zostały');
    } : null,
  });
  // kwota, dzień płatności i rok szkolny tylko dla opłat bez faktury
  const sel = $('#f_mode');
  const sync = () => {
    const m = sel.value;
    $('#f_amount').closest('.field').hidden = m !== 'fixed';
    ['dueDay', 'schoolYear', 'arrears'].forEach(n => { $(`#f_${n}`).closest('.field').hidden = m === 'invoice'; });
    $('#kindHint').innerHTML = {
      invoice: 'Kwota co okres jest inna, więc <b>wpisujesz ją przy każdej fakturze</b>: w Opłatach stuknij nazwę opłaty albo „+ Faktura / rachunek”. Aplikacja przypomni, gdy w danym miesiącu faktura nie zostanie wpisana.',
      fixed: 'Stała kwota co okres – aplikacja sama pokaże opłatę do zapłaty w każdym okresie, wystarczy nacisnąć „Zapłacone”.',
      variable: 'Bez faktury, ale kwota co miesiąc inna (np. szkoła, przedszkole). Aplikacja pokaże opłatę do zapłaty z terminem – przy płaceniu naciśnij „Wpisz kwotę”. Przy „rok szkolny” nie ma opłat za lipiec i sierpień; przy „płatne za poprzedni miesiąc” za czerwiec płaci się do 15 lipca.',
    }[m];
  };
  sel.addEventListener('change', sync);
  sync();
}

function payBill(b) {
  const today = F.ymd(Date.now());
  if (b.virtual) {
    const rec = { id: S.uid(), kind: b.kind, name: b.name, amount: b.amount, date: today, due: b.due, paid: today, period: b.period, note: '' };
    data.bills.push(rec);
    persist();
    toast(`Zapłacono: ${b.name} ${money(b.amount, 2)}`, () => { data.bills = data.bills.filter(x => x.id !== rec.id); persist(); });
  } else {
    b.paid = today;
    persist();
    toast(`Zapłacono: ${b.name} ${money(b.amount, 2)}`, () => { b.paid = null; persist(); });
  }
}

// ---------- wykresy (SVG) ----------
function niceMax(v) {
  if (v <= 0) return 1;
  const p = Math.pow(10, Math.floor(Math.log10(v)));
  for (const m of [1, 1.5, 2, 2.5, 3, 4, 5, 6, 8, 10]) if (m * p >= v) return m * p;
  return 10 * p;
}

function drawStockChart(el, series, orderBy) {
  const W = el.clientWidth || 320, H = 180, P = { l: 44, r: 12, t: 12, b: 26 };
  const t0 = series[0].t, t1 = series[series.length - 1].t;
  const ymax = niceMax(Math.max(...series.map(p => p.kg)));
  const x = t => P.l + (t - t0) / Math.max(1, t1 - t0) * (W - P.l - P.r);
  const y = v => P.t + (1 - v / ymax) * (H - P.t - P.b);
  const pts = series.map(p => `${x(p.t).toFixed(1)},${y(p.kg).toFixed(1)}`);
  const grid = [0, 0.5, 1].map(f => `<line x1="${P.l}" x2="${W - P.r}" y1="${y(ymax * f)}" y2="${y(ymax * f)}" class="grid"/><text x="${P.l - 6}" y="${y(ymax * f) + 4}" class="axis" text-anchor="end">${nf(ymax * f)}</text>`).join('');
  const xt = [t0, t0 + (t1 - t0) / 2, t1].map((t, i) => `<text x="${x(t)}" y="${H - 6}" class="axis" text-anchor="${['start', 'middle', 'end'][i]}">${fmtShort(t)}</text>`).join('');
  let order = '';
  if (orderBy && orderBy > t0 && orderBy < t1) {
    order = `<line x1="${x(orderBy)}" x2="${x(orderBy)}" y1="${P.t}" y2="${H - P.b}" class="marker"/><text x="${x(orderBy) + 4}" y="${P.t + 10}" class="axis">zamów</text>`;
  }
  el.innerHTML = `<svg width="${W}" height="${H}" role="img" aria-label="Prognoza stanu magazynu">
    ${grid}${xt}
    <path d="M${pts[0]} L${pts.join(' L')} L${x(t1)},${y(0)} L${x(t0)},${y(0)} Z" class="area"/>
    <polyline points="${pts.join(' ')}" class="line"/>
    ${order}
    <g class="hover" visibility="hidden"><line class="cross" y1="${P.t}" y2="${H - P.b}"/><circle r="5" class="dot"/></g>
    <rect x="${P.l}" y="0" width="${W - P.l - P.r}" height="${H}" fill="transparent" class="hit"/>
  </svg><div class="tip" hidden></div>`;
  const svg = el.querySelector('svg'), g = el.querySelector('.hover'), tip = el.querySelector('.tip');
  const move = ev => {
    const r = svg.getBoundingClientRect();
    const t = t0 + (ev.clientX - r.left - P.l) / (W - P.l - P.r) * (t1 - t0);
    let best = series[0];
    for (const p of series) if (Math.abs(p.t - t) < Math.abs(best.t - t)) best = p;
    const cx = x(best.t), cy = y(best.kg);
    g.setAttribute('visibility', 'visible');
    g.querySelector('line').setAttribute('x1', cx); g.querySelector('line').setAttribute('x2', cx);
    g.querySelector('circle').setAttribute('cx', cx); g.querySelector('circle').setAttribute('cy', cy);
    tip.hidden = false;
    tip.innerHTML = `<b>${fmtDate(best.t)}</b><br>${nf(best.kg)} kg · ${bags(best.kg)}`;
    tip.style.left = `${Math.min(W - tip.offsetWidth - 4, Math.max(4, cx - tip.offsetWidth / 2))}px`;
    tip.style.top = `${Math.max(0, cy - tip.offsetHeight - 12)}px`;
  };
  const hide = () => { g.setAttribute('visibility', 'hidden'); tip.hidden = true; };
  svg.addEventListener('pointermove', move);
  svg.addEventListener('pointerdown', move);
  svg.addEventListener('pointerleave', hide);
}

function drawBarChart(el, items, fmtVal) {
  const W = el.clientWidth || 320, H = 190, P = { l: 44, r: 8, t: 12, b: 26 };
  const ymax = niceMax(Math.max(1, ...items.map(i => i.v)));
  const n = items.length, slot = (W - P.l - P.r) / n, bw = Math.max(4, slot - 4);
  const y = v => P.t + (1 - v / ymax) * (H - P.t - P.b);
  const grid = [0, 0.5, 1].map(f => `<line x1="${P.l}" x2="${W - P.r}" y1="${y(ymax * f)}" y2="${y(ymax * f)}" class="grid"/><text x="${P.l - 6}" y="${y(ymax * f) + 4}" class="axis" text-anchor="end">${nf(ymax * f, ymax < 1 ? 2 : ymax < 10 ? 1 : 0)}</text>`).join('');
  const bars = items.map((it, i) => {
    const x0 = P.l + i * slot + (slot - bw) / 2, top = y(it.v), bot = y(0), h = bot - top;
    const r = Math.min(4, bw / 2, h);
    const path = h <= 0 ? '' : `M${x0},${bot} V${top + r} Q${x0},${top} ${x0 + r},${top} H${x0 + bw - r} Q${x0 + bw},${top} ${x0 + bw},${top + r} V${bot} Z`;
    return `<path d="${path}" class="bar"/><rect x="${P.l + i * slot}" y="${P.t}" width="${slot}" height="${H - P.t}" fill="transparent" data-i="${i}"/>
      ${i % Math.ceil(n / 6) === 0 || i === n - 1 ? `<text x="${x0 + bw / 2}" y="${H - 6}" class="axis" text-anchor="middle">${esc(it.label)}</text>` : ''}`;
  }).join('');
  el.innerHTML = `<svg width="${W}" height="${H}" role="img">${grid}${bars}</svg><div class="tip" hidden></div>`;
  const tip = el.querySelector('.tip');
  el.querySelectorAll('rect[data-i]').forEach(r => {
    const show = () => {
      const i = +r.dataset.i, it = items[i];
      tip.hidden = false;
      tip.innerHTML = `<b>${esc(it.full)}</b><br>${fmtVal(it.v, it)}`;
      const cx = P.l + i * slot + slot / 2;
      tip.style.left = `${Math.min(W - tip.offsetWidth - 4, Math.max(4, cx - tip.offsetWidth / 2))}px`;
      tip.style.top = `${Math.max(0, y(it.v) - tip.offsetHeight - 8)}px`;
    };
    r.addEventListener('pointerenter', show);
    r.addEventListener('pointerdown', show);
    r.addEventListener('pointerleave', () => (tip.hidden = true));
  });
}

/** Wykres liniowy kilku serii w tej samej jednostce (°C). series: [{ label, cls, pts: [{ t, v }] }]. */
function drawLineChart(el, series, unit = '°C', marks = []) {
  series = series.filter(s => s.pts.length > 1);
  if (!series.length) { el.innerHTML = ''; return; }
  const W = el.clientWidth || 320, H = marks.length ? 220 : 200, P = { l: 36, r: 38, t: marks.length ? 24 : 10, b: marks.length ? 42 : 26 };
  const all = series.flatMap(s => s.pts);
  const t0 = Math.min(...all.map(p => p.t)), t1 = Math.max(...all.map(p => p.t));
  const vmin = Math.min(...all.map(p => p.v)), vmax = Math.max(...all.map(p => p.v));
  const step = [5, 10, 20, 25, 50].find(s => (Math.ceil(vmax / s) - Math.floor(vmin / s)) <= 6) || 100;
  const lo = Math.floor(vmin / step) * step, hi = Math.max(lo + step, Math.ceil(vmax / step) * step);
  const x = t => P.l + (t - t0) / Math.max(1, t1 - t0) * (W - P.l - P.r);
  const y = v => P.t + (1 - (v - lo) / (hi - lo)) * (H - P.t - P.b);
  // uśrednienie do ~1 punktu na piksel; przerwa w danych (> 3% zakresu, min. 30 min) = przerwa w linii
  const gap = Math.max(30 * 60e3, (t1 - t0) * 0.03);
  const thin = pts => {
    const out = [];
    let b = null;
    for (const p of pts) {
      const px = Math.round(x(p.t));
      if (b && b.px === px) { b.n++; b.t += p.t; b.v += p.v; continue; }
      if (b) out.push({ t: b.t / b.n, v: b.v / b.n });
      b = { px, n: 1, t: p.t, v: p.v };
    }
    if (b) out.push({ t: b.t / b.n, v: b.v / b.n });
    return out;
  };
  const sers = series.map(s => ({ ...s, pts: thin(s.pts) }));
  const path = pts => pts.map((p, i) => `${i && p.t - pts[i - 1].t <= gap ? 'L' : 'M'}${x(p.t).toFixed(1)},${y(p.v).toFixed(1)}`).join('');
  const ticks = [];
  for (let v = lo; v <= hi + 1e-9; v += step) ticks.push(v);
  const grid = ticks.map(v => `<line x1="${P.l}" x2="${W - P.r}" y1="${y(v)}" y2="${y(v)}" class="grid${v === 0 && lo < 0 ? ' zero' : ''}"/><text x="${P.l - 6}" y="${y(v) + 4}" class="axis" text-anchor="end">${nf(v)}°</text>`).join('');
  const short = t1 - t0 <= 36 * 3600e3;
  const fmtX = t => (short ? fmtTime(t) : fmtShort(t));
  const xt = [0, 1 / 3, 2 / 3, 1].map((f, i) => { const t = t0 + f * (t1 - t0); return `<text x="${x(t)}" y="${H - 6}" class="axis" text-anchor="${i === 0 ? 'start' : i === 3 ? 'end' : 'middle'}">${fmtX(t)}</text>`; }).join('');
  // podpisy przy końcach linii, rozsunięte, gdy wypadają za blisko
  const ends = sers.map(s => ({ s, ly: y(s.pts[s.pts.length - 1].v) })).sort((a, b) => a.ly - b.ly);
  for (let i = 1; i < ends.length; i++) if (ends[i].ly - ends[i - 1].ly < 13) ends[i].ly = ends[i - 1].ly + 13;
  const labels = ends.map(e => `<text x="${W - P.r + 6}" y="${e.ly + 4}" class="axis end-label">${esc(e.s.short || e.s.label)}</text>`).join('');
  el.innerHTML = `<svg width="${W}" height="${H}" role="img" aria-label="${esc(series.map(s => s.label).join(' i '))}">
    ${grid}${xt}
    ${sers.map(s => `<path d="${path(s.pts)}" class="tline ${s.cls}"/>`).join('')}
    ${labels}
    ${marks.map(m => {
      const mx = x(m.t), my = y(m.v), anchor = mx < P.l + 45 ? 'start' : mx > W - P.r - 45 ? 'end' : 'middle';
      return `<circle cx="${mx}" cy="${my}" r="4" class="tdot ${m.cls || ''}"/><text x="${mx}" y="${m.type === 'max' ? my - 9 : my + 17}" class="axis mark-label" text-anchor="${anchor}">${esc(m.label)}</text>`;
    }).join('')}
    <g class="hover" visibility="hidden"><line class="cross" y1="${P.t}" y2="${H - P.b}"/>${sers.map(s => `<circle r="4.5" class="tdot ${s.cls}"/>`).join('')}</g>
    <rect x="${P.l}" y="0" width="${W - P.l - P.r}" height="${H}" fill="transparent"/>
  </svg><div class="tip" hidden></div>`;
  const svg = el.querySelector('svg'), g = el.querySelector('.hover'), tip = el.querySelector('.tip');
  const dots = [...g.querySelectorAll('circle')];
  const near = (pts, t) => { let b = pts[0]; for (const p of pts) if (Math.abs(p.t - t) < Math.abs(b.t - t)) b = p; return Math.abs(b.t - t) <= gap ? b : null; };
  const move = ev => {
    const r = svg.getBoundingClientRect();
    const t = t0 + Math.min(1, Math.max(0, (ev.clientX - r.left - P.l) / (W - P.l - P.r))) * (t1 - t0);
    const hits = sers.map(s => near(s.pts, t));
    const ref = hits.find(Boolean);
    if (!ref) return hide();
    const cx = x(ref.t);
    g.setAttribute('visibility', 'visible');
    g.querySelector('line').setAttribute('x1', cx); g.querySelector('line').setAttribute('x2', cx);
    hits.forEach((h, i) => { dots[i].setAttribute('visibility', h ? 'visible' : 'hidden'); if (h) { dots[i].setAttribute('cx', x(h.t)); dots[i].setAttribute('cy', y(h.v)); } });
    tip.hidden = false;
    tip.innerHTML = `<b>${short ? fmtTime(ref.t) : `${fmtShort(ref.t)}, ${fmtTime(ref.t)}`}</b>${sers.map((s, i) => hits[i] ? `<br><span class="sw ${s.cls}"></span>${esc(s.label)}: ${nf(hits[i].v, 1)} ${unit}` : '').join('')}`;
    // obok celownika, a gdy się nie mieści – w pionie tam, gdzie nie zasłoni wskazanych punktów
    const tw = tip.offsetWidth, th = tip.offsetHeight, ys = hits.filter(Boolean).map(h => y(h.v)).sort((a, b) => a - b);
    if (cx + 12 + tw <= W || cx - 12 - tw >= 0) {
      tip.style.left = `${cx + 12 + tw <= W ? cx + 12 : cx - 12 - tw}px`;
      tip.style.top = `${P.t}px`;
    } else {
      const cand = [P.t, ...ys.slice(0, -1).map((v, i) => (v + ys[i + 1] - th) / 2), H - P.b - th];
      const free = cand.find(top => top >= 0 && !ys.some(v => v > top - 8 && v < top + th + 8));
      tip.style.left = `${Math.min(W - tw - 4, Math.max(4, cx - tw / 2))}px`;
      tip.style.top = `${free ?? P.t}px`;
    }
  };
  const hide = () => { g.setAttribute('visibility', 'hidden'); tip.hidden = true; };
  svg.addEventListener('pointermove', move);
  svg.addEventListener('pointerdown', move);
  svg.addEventListener('pointerleave', hide);
}

// ---------- widoki ----------
const DOW =['niedz.', 'pon.', 'wt.', 'śr.', 'czw.', 'pt.', 'sob.'];
const tC = v => (v == null || !Number.isFinite(+v) ? '—' : `${nf(Math.round(v))}°`);

// piec liczy poziom od ostatniego „napełniono do pełna” – częściowe dosypania doliczamy sami
function hopperLevel(p) {
  const cap = P.hopperBags(data.settings, data.fills);
  const part = p.fuelPct == null ? { bags: 0 } : P.partialFills(data.fills);
  const pct = p.fuelPct == null ? null : cap && part.bags ? Math.min(100, p.fuelPct + (part.bags / cap.bags) * 100) : p.fuelPct;
  return { cap, part, pct };
}

const svgIc = d => `<svg viewBox="0 0 24 24" class="ic" aria-hidden="true"><g fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${d}</g></svg>`;
const FLAME = '<path d="M12 3c1 4 5 5.5 5 10a5 5 0 0 1-10 0c0-2.5 1.5-3.5 2.5-5 .5 1.5 1.5 2 2 2C11 7.5 11.5 5 12 3z"/>';
const PIEC_ICON = {
  flame: svgIc(FLAME),
  pause: svgIc('<circle cx="12" cy="12" r="9"/><path d="M10 9v6m4-6v6"/>'),
  power: svgIc('<path d="M12 3v8M7 6.5a7 7 0 1 0 10 0"/>'),
  clean: svgIc('<path d="M12 3v4m0 10v4M3 12h4m10 0h4M6 6l2.5 2.5m7 7L18 18M6 18l2.5-2.5m7-7L18 6"/>'),
  alarm: svgIc('<circle cx="12" cy="12" r="9"/><path d="M12 7v6m0 3.5v.5"/>'),
  unknown: svgIc('<circle cx="12" cy="12" r="9"/><path d="M9.5 9.5a2.5 2.5 0 1 1 3.5 2.3c-.6.3-1 .8-1 1.5v.2m0 3v.5"/>'),
  co: svgIc('<path d="M6 5v14m4-14v14m4-14v14m4-14v14M4 8h16M4 16h16"/>'),
  cwu: svgIc('<path d="M12 3s6 6.5 6 11a6 6 0 0 1-12 0c0-4.5 6-11 6-11z"/>'),
  out: svgIc('<path d="M10 5a2 2 0 0 1 4 0v9.3a4 4 0 1 1-4 0z"/><path d="M12 11v6"/>'),
};

/** Ikona stanu sterownika: płomień = pali się, pauza = czeka, itd. */
function stateIcon(state) {
  const [ic, cls] = {
    ignite: ['flame', 'ignite'], on: ['flame', 'on'], low: ['flame', 'low'], fade: ['flame', 'fade'],
    off: ['pause', 'off'], power: ['power', 'off'], alarm: ['alarm', 'alarm'], clean: ['clean', 'clean'],
  }[P.stateKind(state).kind] || ['unknown', 'off'];
  return { svg: PIEC_ICON[ic], cls };
}

const fmtDur = ms => {
  const m = Math.max(1, Math.round(ms / 60e3));
  return m < 60 ? `${m} min` : `${Math.floor(m / 60)} h${m % 60 ? ` ${m % 60} min` : ''}`;
};
const fmtWhen = t => `${fmtDay(t).toLowerCase()}, ${fmtTime(t)}`;

/** Opis po dotknięciu ikony stanu: od kiedy pracuje albo kiedy było ostatnie uruchomienie. */
function stateDetails() {
  const { status: p, rows } = P.piec();
  if (!p) return '';
  // bieżący odczyt może być nowszy niż historia
  const last = rows.reduce((a, r) => Math.max(a, r[0]), 0);
  const all = p.ts > last ? [...rows, [p.ts, p.fuelPct, p.tempOut, p.tempCO, p.feeder ? 1 : 0, p.state]] : rows;
  const cycles = P.burnerCycles(all);
  const cur = cycles[cycles.length - 1];
  const on = P.stateKind(p.state).on;
  let info = '';
  if (on === true) {
    info = cur && cur.end == null ? `pracuje od ${fmtWhen(cur.start)} (${fmtDur(p.ts - cur.start)})` : 'pracuje – początku nie ma jeszcze w historii';
  } else if (cur) {
    const done = cycles.filter(c => c.end != null).pop();
    if (done) info = `ostatnio pracował ${fmtWhen(done.start)} – ${fmtTime(done.end)} (${fmtDur(done.end - done.start)}), nie pracuje od ${fmtDur(p.ts - done.end)}`;
  }
  if (!info && on !== null) info = 'brak uruchomień w historii (ostatnie 30 dni)';
  return `Stan pieca: ${p.state}${info ? ` · ${info}` : ''}`;
}

function piecPanel() {
  if (!P.piecConfigured() || !C.signedIn()) return '';
  const { status: p, error } = P.piec();
  if (!p) return error ? `<p class="form-err small">Piec: ${esc(error)}</p>` : '';
  const { cap, part, pct } = hopperLevel(p);
  const partNote = part.bags ? `<p class="muted small hopper-note">piec: ${nf(p.fuelPct)}% + ${nf(part.bags, 1)} ${wordBags(part.bags)} dosypane od ostatniego napełnienia do pełna</p>` : '';
  const level = pct == null ? '' : `<div class="hopper"><div class="hopper-bar"><div style="width:${Math.max(0, Math.min(100, pct))}%" class="${pct <= 15 ? 'low' : pct <= 30 ? 'mid' : ''}"></div></div>
      <div class="hopper-txt"><b>${part.bags && cap ? '≈ ' : ''}${nf(pct)}%</b>${cap ? ` <span class="muted">≈ ${nf((pct / 100) * cap.bags, 1)} ${wordBags((pct / 100) * cap.bags)}${cap.estimated ? ' (szac.)' : ''}</span>` : ''}</div></div>${partNote}`;
  const t = (ic, l, v) => (v == null ? '' : `<span class="piec-t" title="${l}" aria-label="${l}: ${nf(v, 1)}°">${PIEC_ICON[ic]}<b>${nf(v, 1)}°</b></span>`);
  const age = Date.now() - p.ts;
  const st = p.state ? stateIcon(p.state) : null;
  return `<section class="card piec">
    <div class="piec-head"><span class="label">Zasobnik pieca</span><span class="muted small">${p.online ? '' : 'piec offline · '}odczyt ${age > DAY ? fmtShort(p.ts) + ' ' : ''}${fmtTime(p.ts)}</span></div>
    ${level}
    <div class="piec-row">
      ${st ? `<button type="button" class="piec-state ${st.cls}" data-act="stateInfo" data-state="${esc(p.state)}" title="${esc(p.state)}" aria-label="Stan pieca: ${esc(p.state)}">${st.svg}</button>` : ''}
      ${t('co', 'Kocioł (CO)', p.tempCO)}${t('cwu', 'Woda (CWU)', p.tempCWU)}${t('out', 'Na zewnątrz', p.tempOut)}
    </div>
    ${burnerLine()}
    ${error ? `<p class="form-err small">${esc(error)}</p>` : ''}
  </section>`;
}

function burnerLine() {
  const b = P.burnerStats();
  if (!b) return '';
  const dur = m => (m >= 90 ? `${nf(m / 60, 1)} h` : `${Math.round(m)} min`);
  const parts = [`<b>${b.today}</b> dziś`];
  if (b.perDay != null) parts.push(`śr. <b>${nf(b.perDay, 1)}</b>/dobę (${b.days} ${b.days === 1 ? 'dzień' : 'dni'})`);
  if (b.avgCycleMin != null) parts.push(`cykl ok. <b>${dur(b.avgCycleMin)}</b>`);
  return `<p class="small piec-starts"><span class="muted">Uruchomienia:</span> ${parts.join(' · ')}</p>`;
}

// ---------- powiadomienia (dzwonek na górnym pasku) ----------
const SEEN_KEY = 'pellet-notif-seen';
const RANK = { crit: 3, warn: 2, info: 1 };

/** Aktualne powiadomienia: { id, level, html, ts? }. id zmienia się, gdy sprawa jest nowa. */
function notifications() {
  const out = [];
  const pc = P.piecConfigured() && C.signedIn();
  if (pc) {
    for (const r of P.pendingRefills(data.settings, data.fills)) {
      out.push({ id: `refill:${r.ts}`, level: 'info', ts: r.ts, html: `Piec wykrył napełnienie zasobnika: <b>${fmtDay(r.ts).toLowerCase()}, ${fmtTime(r.ts)}</b> (${nf(r.from)}% → ${nf(r.to)}%)${r.bags ? `, ok. <b>${nf(r.bags)} ${wordBags(r.bags)}</b>` : ''}. Nie ma tego we wpisach.
        <span class="row-btns"><button class="btn primary" data-act="refillAdd" data-ts="${r.ts}" data-bags="${r.bags ?? ''}">Dodaj wpis</button><button class="btn ghost" data-act="refillNo" data-ts="${r.ts}">To nie dosypanie</button></span>` });
    }
    const unc = P.unconfirmedFill(data.fills);
    if (unc) out.push({ id: `unc:${unc.id}`, level: 'info', ts: unc.ts, html: `Dosypano ${nf(unc.bags, 1)} ${wordBags(unc.bags)} (${fmtTime(unc.ts)}), a piec tego nie widzi. Jeśli zasobnik jest <b>pełny</b>, zaznacz napełnienie na panelu pieca. Jeśli nie – nic nie zaznaczaj, aplikacja doliczy te worki do poziomu z pieca.` });
    const p = P.piec().status;
    if (p) {
      const { pct } = hopperLevel(p);
      if (pct != null && pct <= 15) out.push({ id: `hopper:${F.ymd(Date.now())}`, level: pct <= 5 ? 'crit' : 'warn', ts: p.ts, html: `W zasobniku pieca zostało ok. <b>${nf(pct)}%</b> – czas dosypać.` });
      if (P.stateKind(p.state).kind === 'alarm') out.push({ id: `alarm:${F.ymd(p.ts)}`, level: 'crit', ts: p.ts, html: '<b>Piec zgłasza alarm.</b> Sprawdź panel sterownika.' });
      if (!p.online) out.push({ id: `offline:${F.ymd(Date.now())}`, level: 'warn', ts: p.ts, html: `Sterownik pieca jest offline (ostatni odczyt ${fmtShort(p.ts)} ${fmtTime(p.ts)}).` });
    }
  }
  for (const b of B.toPay(data.settings, data.bills)) {
    const left = B.daysLeft(b.due);
    if (left == null || left > 3) continue;
    out.push({ id: `bill:${b.id || `${b.kind}:${b.period}`}:${b.due}:${left < 0 ? 'late' : 'soon'}`, level: left < 0 ? 'crit' : 'warn', html: `<b>${esc(b.name)}</b> – ${b.amount != null ? money(b.amount, 2) : 'wpisz kwotę'}, ${left < 0 ? `po terminie (${fmtShort(F.parseYmd(b.due))})` : left === 0 ? 'termin dziś' : `termin ${fmtDate(F.parseYmd(b.due))}`}. <a href="#oplaty">Opłaty</a>` });
  }
  for (const x of B.missingInvoices(data.settings, data.bills)) {
    out.push({ id: `miss:${x.kind.id}:${x.next}:${x.late ? 'late' : 'due'}`, level: x.late ? 'warn' : 'info', html: `${missText(x)} <a href="#oplaty">Opłaty</a>` });
  }
  const empty = !data.fills.length && !data.purchases.length && !data.inventories.length;
  if (!empty) {
    const c = compute();
    if (c.stock <= 0) out.push({ id: 'empty', level: 'crit', html: 'Magazyn pusty – dodaj zakup albo zrób spis z natury.' });
    else if (c.orderBy) {
      const left = (c.orderBy - c.now) / DAY;
      if (left <= 0) out.push({ id: 'order:now', level: 'crit', html: '<b>Zamów pellet teraz.</b> Przy obecnym zużyciu zapas skończy się przed dostawą.' });
      else if (left <= 14) out.push({ id: `order:${F.ymd(c.orderBy)}`, level: 'warn', html: `Zamów pellet najpóźniej <b>${fmtDate(c.orderBy)}</b> (za ${nf(Math.floor(left))} ${wordDays(Math.floor(left))}).` });
    }
    const s = data.settings;
    if (!C.signedIn() && (!s.lastBackup || Date.now() - s.lastBackup > 30 * DAY)) out.push({ id: `backup:${s.lastBackup || 0}`, level: 'info', html: 'Dane są tylko na tym telefonie. <a href="#wiecej">Zrób kopię zapasową</a> w zakładce Więcej.' });
  }
  return out.sort((a, b) => RANK[b.level] - RANK[a.level] || (b.ts || 0) - (a.ts || 0));
}

function seenIds() { try { return new Set(JSON.parse(localStorage.getItem(SEEN_KEY)) || []); } catch { return new Set(); } }

function updateBell(list = notifications()) {
  const badge = $('#bell .badge');
  const seen = seenIds();
  const unseen = list.filter(n => !seen.has(n.id));
  badge.hidden = !list.length;
  badge.textContent = list.length > 9 ? '9+' : String(list.length);
  const top = list[0]?.level;
  badge.className = `badge ${unseen.length ? 'new' : ''} ${top === 'crit' ? 'crit' : ''}`;
  $('#bell').setAttribute('aria-label', list.length ? `Powiadomienia: ${list.length}${unseen.length ? `, nowe: ${unseen.length}` : ''}` : 'Powiadomienia');
}

function notifDialog() {
  const dlg = $('#dlg'), form = $('#dlgForm');
  const list = notifications();
  form.innerHTML = `<h2>Powiadomienia</h2>
    <div class="notif-list">${list.length
      ? list.map(n => `<div class="status ${n.level}">${ICON[n.level === 'info' ? 'warn' : n.level]}<span>${n.html}</span></div>`).join('')
      : `<p class="muted">${ICON.ok} Nic nowego – wszystko w porządku.</p>`}</div>
    <div class="dlg-actions"><span class="sp"></span><button type="button" class="btn primary" data-act="cancel" autofocus>Zamknij</button></div>`;
  form.dataset.view = 'notif';
  form.onsubmit = e => e.preventDefault();
  form.querySelector('[data-act=cancel]').onclick = () => dlg.close();
  form.querySelectorAll('a[href^="#"]').forEach(a => (a.onclick = () => dlg.close()));
  try { localStorage.setItem(SEEN_KEY, JSON.stringify(list.map(n => n.id))); } catch { /* brak pamięci */ }
  updateBell(list);
  if (!dlg.open) dlg.showModal();
}
$('#dlg').addEventListener('close', () => { delete $('#dlgForm').dataset.view; });

async function refreshPiec() {
  if (!P.piecConfigured() || !C.signedIn()) return;
  if (await P.refreshPiec(C.idToken)) safeRender();
}

function weatherPanel() {
  if (data.settings.lat == null) return '';
  if (!weather?.current && !Object.keys(weather?.days || {}).length) {
    return weatherLoading ? '<p class="muted small pad">Pobieram pogodę…</p>' : '';
  }
  const cu = weather.current;
  const today = F.ymd(Date.now());
  const td = weather.days?.[today];
  let now = '';
  if (cu && cu.temp != null) {
    const [ic, txt] = weatherInfo(cu.code, cu.isDay);
    now = `<section class="card wx-now">
      <span class="label">Teraz</span>
      <div class="wx-main"><span class="wx-ic">${ic}</span><span class="wx-t">${tC(cu.temp)}</span></div>
      <div class="small">${esc(txt)}</div>
      <div class="muted small">odczuwalna ${tC(cu.feels)}${td ? ` · dziś ${tC(td.min)} / ${tC(td.max)}` : ''}</div>
      <div class="muted small">wiatr ${nf(Math.round(cu.wind ?? 0))} km/h${cu.hum != null ? ` · wilg. ${nf(cu.hum)}%` : ''}</div>
    </section>`;
  }
  const next = Object.keys(weather.days || {}).filter(d => d > today).sort().slice(0, 7);
  const week = next.length ? `<section class="card wx-week">
      <span class="label">Najbliższe 7 dni</span>
      <ul>${next.map(d => {
        const x = weather.days[d];
        const [ic, txt] = weatherInfo(x.code);
        const dow = DOW[new Date(d + 'T12:00').getDay()];
        return `<li title="${esc(txt)}"><span class="wx-d">${dow}</span><span class="wx-i">${ic}</span><span class="wx-r"><b>${tC(x.max)}</b> <span class="muted">${tC(x.min)}</span></span></li>`;
      }).join('')}</ul>
    </section>` : '';
  return `<div class="wx">${now}${week}</div>`;
}

function viewDashboard() {
  const empty = !data.fills.length && !data.purchases.length && !data.inventories.length;
  if (empty) return billsBanner() + viewOnboarding();
  const c = compute();
  const s = data.settings;
  const todayBags = data.fills.filter(f => F.startOfDay(f.ts) === F.startOfDay(c.now)).reduce((a, f) => a + f.bags, 0);

  // główna karta
  let hero;
  if (c.stock <= 0) {
    hero = `<div class="status crit">${ICON.crit}<span>Magazyn pusty – dodaj zakup albo zrób spis z natury.</span></div>`;
  } else if (c.model.type === 'none') {
    hero = `<p class="muted">Wpisuj dosypane worki przez kilka dni, żeby zobaczyć prognozę. Możesz też podać szacowane zużycie w Ustawieniach.</p>`;
  } else if (c.mid.days == null) {
    hero = `<div class="big">ponad 2 lata</div>`;
  } else {
    const d = Math.floor(c.mid.days);
    const range = c.pess.days != null
      ? `${fmtShort(c.pess.runOut)} – ${c.opt.days != null ? fmtShort(c.opt.runOut) : 'później'}`
      : '';
    hero = `<div class="label">Wystarczy na</div>
      <div class="big">${nf(d)} <small>${wordDays(d)}</small></div>
      <div class="sub">do <b>${fmtDate(c.mid.runOut)}</b>${range ? ` <span class="muted">(${range})</span>` : ''}</div>`;
  }

  // kiedy zamówić
  let order = '';
  if (c.orderBy && c.stock > 0) {
    const left = (c.orderBy - c.now) / DAY;
    const cls = left <= 0 ? 'crit' : left <= 14 ? 'warn' : 'ok';
    const txt = left <= 0 ? '<b>Zamów pellet teraz.</b>' : `Zamów najpóźniej <b>${fmtDate(c.orderBy)}</b> (za ${nf(Math.floor(left))} ${wordDays(Math.floor(left))})`;
    order = `<div class="status ${cls}">${ICON[cls === 'ok' ? 'ok' : cls === 'warn' ? 'warn' : 'crit']}<span>${txt}<br><small>dostawa ${s.leadDays} dni + zapas ${s.safetyDays} dni, wersja ostrożna</small></span></div>`;
  }

  const a7 = avgLastDays(7), a30 = avgLastDays(30);
  const ss = F.seasonStart(c.now);
  const seasonKg = data.fills.filter(f => f.ts >= ss).reduce((a, f) => a + f.kg, 0);
  const tiles = [
    ['Teraz (prognoza)', c.todayRate != null ? `${nf(c.todayRate, 1)} kg/dobę` : '—', c.todayTemp != null ? `śr. temp. dziś ${nf(c.todayTemp, 1)} °C` : ''],
    ['Średnio 7 dni', a7 != null ? `${nf(a7, 1)} kg/dobę` : '—', a7 != null ? bags(a7) + ' dziennie' : ''],
    ['Średnio 30 dni', a30 != null ? `${nf(a30, 1)} kg/dobę` : '—', ''],
    ['Koszt dobowy', c.price && c.todayRate != null ? money(c.todayRate * c.price, 2) : '—', c.price ? `${money(c.price * 1000)}/t` : 'dodaj zakup z ceną'],
    ['Koszt / 30 dni', c.price && c.todayRate != null ? money(c.todayRate * c.price * 30) : '—', 'przy obecnej pogodzie'],
    [`Sezon ${F.seasonLabel(c.now)}`, `${nf(seasonKg)} kg`, c.price ? `ok. ${money(seasonKg * c.price)}` : ''],
  ];

  const modelTxt = {
    weather: `Prognoza uwzględnia pogodę (${esc(s.placeName || 'lokalizacja')}).`,
    average: s.lat == null ? 'Prognoza ze średniego zużycia. Ustaw lokalizację, żeby uwzględniała pogodę.' : 'Prognoza ze średniego zużycia; model pogodowy włączy się po ok. 2 tygodniach wpisów.',
    manual: 'Prognoza z zużycia wpisanego w Ustawieniach.',
    none: '',
  }[c.model.type];

  const backupDue = !s.lastBackup || c.now - s.lastBackup > 30 * DAY;

  return `
    ${billsBanner()}
    <section class="card hero">
      <div class="stock">
        <div class="stock-info"><span class="label">W magazynie</span><span class="val">${bags(Math.max(0, c.stock))}</span><span class="muted">${nf(Math.max(0, c.stock))} kg</span>${todayBags ? `<span class="muted small">· dziś dosypano ${nf(todayBags, 1)} ${wordBags(todayBags)}</span>` : ''}</div>
      </div>
      ${hero}
    </section>
    ${order}
    ${piecPanel()}
    ${weatherPanel()}
    ${c.mid.series.length > 2 ? `<section class="card"><h3>Prognoza stanu magazynu</h3><div class="chart" id="stockChart"></div><p class="muted small">${modelTxt}${weatherLoading ? ' Pobieram pogodę…' : ''}</p></section>` : modelTxt ? `<p class="muted small pad">${modelTxt}</p>` : ''}
    <section class="tiles">${tiles.map(([l, v, sub]) => `<div class="tile"><span class="label">${l}</span><span class="v">${v}</span>${sub ? `<span class="muted small">${sub}</span>` : ''}</div>`).join('')}</section>
    ${backupDue && !C.signedIn() ? `<a class="status info" href="#wiecej">${ICON.warn}<span>Dane są tylko na tym telefonie. <b>Zrób kopię zapasową</b> w zakładce Więcej.</span></a>` : ''}
  `;
}

function viewOnboarding() {
  return `<section class="card">
    <h2>Witaj! 👋</h2>
    <p>Na start podaj, ile pelletu masz teraz w magazynie. Potem dopisuj każdy worek wsypany do zasobnika, a aplikacja policzy, na ile wystarczy.</p>
    <form id="onb" class="fields">
      ${fieldHtml({ name: 'bags', label: 'Ile worków masz w magazynie?', type: 'number', required: true, placeholder: 'np. 65' })}
      ${fieldHtml({ name: 'bagKg', label: 'Waga worka (kg)', type: 'number', value: data.settings.bagKg })}
      <button class="btn primary" type="submit">Zaczynamy</button>
    </form>
    <p class="muted small">Zamiast tego możesz od razu <a href="#zakupy">dodać zakup</a> albo <a href="#wiecej">wczytać kopię zapasową</a>.</p>
  </section>`;
}

function viewFills() {
  const items = [
    ...data.fills.map(f => ({ ...f, kind: 'fill', ref: f })),
    ...data.inventories.map(i => ({ ...i, kind: 'inv', ref: i })),
  ].sort((a, b) => b.ts - a.ts);
  const groups = new Map();
  for (const it of items.slice(0, 300)) {
    const k = F.startOfDay(it.ts);
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k).push(it);
  }
  const list = [...groups.entries()].map(([day, arr]) => {
    const tot = arr.filter(x => x.kind === 'fill').reduce((s, x) => s + x.bags, 0);
    return `<div class="group"><div class="ghead"><span>${fmtDay(day)}</span><span class="muted">${tot ? `${nf(tot, 1)} ${wordBags(tot)}` : ''}</span></div>
      ${arr.map(x => x.kind === 'fill'
        ? `<button class="row" data-edit-fill="${x.id}"><span class="time">${fmtTime(x.ts)}</span><span class="main">+${nf(x.bags, 1)} ${wordBags(x.bags)} <span class="muted">(${nf(x.kg, 1)} kg)</span>${x.note ? `<small>${esc(x.note)}</small>` : ''}</span></button>`
        : `<button class="row inv" data-edit-inv="${x.id}"><span class="time">${fmtTime(x.ts)}</span><span class="main">Spis z natury: ${bags(x.kg)} <span class="muted">(${nf(x.kg)} kg)</span>${x.note ? `<small>${esc(x.note)}</small>` : ''}</span></button>`).join('')}
    </div>`;
  }).join('');
  return `
    <section class="quick">
      <button class="btn add1" data-act="fill1"><span class="plus">+</span> worki</button>
      <button class="btn secondary" data-act="fillN">Z datą / notatką</button>
    </section>
    <button class="btn ghost wide" data-act="inventory">Spis z natury (korekta stanu)</button>
    ${list || '<p class="muted pad">Brak wpisów. Dodaj pierwszy dosypany worek.</p>'}`;
}

function supplierName(id) { return data.suppliers.find(s => s.id === id)?.name || ''; }

function viewPurchases() {
  const ps = data.purchases.slice().sort((a, b) => b.date.localeCompare(a.date));
  const ss = F.ymd(F.seasonStart(Date.now()));
  const season = ps.filter(p => p.date >= ss);
  const sKg = season.reduce((a, p) => a + p.kg, 0);
  const sCost = season.reduce((a, p) => a + (p.goodsPrice || 0) + (p.transport || 0), 0);
  return `
    <button class="btn primary wide" data-act="purchase">+ Dodaj zakup</button>
    ${season.length ? `<section class="tiles two">
      <div class="tile"><span class="label">Kupiono w sezonie ${F.seasonLabel(Date.now())}</span><span class="v">${nf(sKg / 1000, 2)} t</span><span class="muted small">${bags(sKg)}</span></div>
      <div class="tile"><span class="label">Wydano</span><span class="v">${money(sCost)}</span><span class="muted small">${sKg ? `śr. ${money(sCost / sKg * 1000)}/t` : ''}</span></div>
    </section>` : ''}
    ${ps.map(p => {
      const ppk = F.pricePerKg(p);
      const total = (p.goodsPrice || 0) + (p.transport || 0);
      return `<button class="card item" data-edit-purchase="${p.id}">
        <div class="irow"><b>${fmtDate(F.parseYmd(p.date))}</b><b>${total ? money(total) : ''}</b></div>
        <div class="irow"><span>${p.unit === 'pallets' ? `${nf(p.qty, 2)} ${wordPallets(p.qty)} · ` : ''}${bags(p.kg)} · ${nf(p.kg / 1000, 2)} t</span><span class="muted">${p.priceMode === 'perPallet' && p.priceInput ? `${money(p.priceInput)}/paleta` : ppk ? `${money(ppk * 1000)}/t` : 'bez ceny'}</span></div>
        <div class="irow muted small"><span>${esc(supplierName(p.supplierId) || 'dostawca nieznany')}${p.grade ? ` · ${esc(p.grade)}` : ''}</span><span>${p.transport ? `w tym transport ${money(p.transport)}` : ''}</span></div>
        ${p.note ? `<div class="muted small">${esc(p.note)}</div>` : ''}
      </button>`;
    }).join('') || '<p class="muted pad">Brak zakupów.</p>'}`;
}

function viewSuppliers() {
  return `
    <a class="btn ghost back" href="#wiecej">← Ustawienia</a>
    <button class="btn primary wide" data-act="supplier">+ Dodaj dostawcę</button>
    ${data.suppliers.map(s => {
      const ps = data.purchases.filter(p => p.supplierId === s.id).sort((a, b) => b.date.localeCompare(a.date));
      const last = ps[0];
      const kg = ps.reduce((a, p) => a + p.kg, 0);
      return `<div class="card item">
        <button class="item-main" data-edit-supplier="${s.id}">
          <div class="irow"><b>${esc(s.name)}</b><span class="stars">${s.rating ? '★'.repeat(s.rating) + '☆'.repeat(5 - s.rating) : ''}</span></div>
          ${s.address ? `<div class="muted small">${esc(s.address)}</div>` : ''}
          <div class="irow small"><span>${ps.length ? `${ps.length} zakup(y), ${nf(kg / 1000, 2)} t` : 'brak zakupów'}</span><span>${last && F.pricePerKg(last) ? `ostatnio ${money(F.pricePerKg(last) * 1000)}/t` : ''}</span></div>
          ${s.leadDays != null ? `<div class="muted small">dostawa ok. ${nf(s.leadDays)} ${wordDays(s.leadDays)}</div>` : ''}
          ${s.note ? `<div class="muted small">${esc(s.note)}</div>` : ''}
        </button>
        ${s.phone ? `<a class="btn secondary call" href="tel:${esc(s.phone.replace(/\s/g, ''))}">${ICON.phone} ${esc(s.phone)}</a>` : ''}
      </div>`;
    }).join('') || '<p class="muted pad">Brak dostawców.</p>'}`;
}

/** Termin rachunku jako tekst + klasa koloru. */
function dueText(b, today = F.ymd(Date.now())) {
  const d = B.daysLeft(b.due, today);
  if (d == null) return ['bez terminu', 'muted'];
  if (d < 0) return [`po terminie (${fmtShort(F.parseYmd(b.due))})`, 'txt-crit'];
  if (d === 0) return ['termin dziś', 'txt-warn'];
  if (d <= 3) return [`termin za ${d} ${wordDays(d)}`, 'txt-warn'];
  return [`termin ${fmtDate(F.parseYmd(b.due))}`, 'muted'];
}

function billDueRow(b) {
  const [txt, cls] = dueText(b);
  const what = b.virtual ? `za ${monthName(b.period).toLowerCase()}` : b.note ? esc(b.note) : '';
  const main = `<b>${esc(b.name)}</b><small class="${cls}">${txt}</small>${what ? `<small class="muted">${what}</small>` : ''}`;
  return `<div class="due-row">
    ${b.virtual ? `<span class="main">${main}</span>` : `<button class="main" data-edit-bill="${b.id}">${main}</button>`}
    <span class="amt">${b.amount != null ? money(b.amount, 2) : '<span class="muted">—</span>'}</span>
    <button class="btn secondary" data-act="billPay" ${b.virtual ? `data-kind="${esc(b.kind)}" data-period="${b.period}"` : `data-id="${b.id}"`}>${b.amount != null ? 'Zapłacone' : 'Wpisz kwotę'}</button>
  </div>`;
}

/** Przypomnienie o fakturze, której jeszcze nie wpisano. */
function missText(x) {
  const when = fmtDate(F.parseYmd(x.next));
  return x.late
    ? `Nie wpisano faktury: <b>${esc(x.kind.name)}</b> – powinna była przyjść ok. ${when}. Sprawdź pocztę i wpisz kwotę.`
    : `W tym miesiącu przychodzi faktura: <b>${esc(x.kind.name)}</b> (ok. ${when}). Wpisz kwotę, gdy przyjdzie.`;
}

/** Baner na pulpicie: rachunki z terminem w ciągu 7 dni albo po terminie. */
function billsBanner() {
  const soon = B.toPay(data.settings, data.bills).filter(b => b.due && B.daysLeft(b.due) <= 7);
  if (!soon.length) return '';
  const late = soon.some(b => B.daysLeft(b.due) < 0);
  const sum = soon.reduce((s, b) => s + (b.amount || 0), 0);
  return `<a class="status ${late ? 'crit' : 'warn'}" href="#oplaty">${ICON[late ? 'crit' : 'warn']}<span>Do zapłaty: <b>${soon.map(b => esc(b.name)).join(', ')}</b> – ${money(sum, 2)}<br><small>${late ? 'jest rachunek po terminie' : `najbliższy termin ${fmtDate(F.parseYmd(soon[0].due))}`}</small></span></a>`;
}

function viewBills() {
  const today = F.ymd(Date.now());
  const ks = B.kinds(data.settings);
  const pay = B.toPay(data.settings, data.bills, today);
  const missing = B.missingInvoices(data.settings, data.bills, today);
  const sum = pay.reduce((s, b) => s + (b.amount || 0), 0);

  const toPayHtml = pay.length
    ? `<section class="card"><h3>Do zapłaty</h3><div class="due-list">${pay.map(billDueRow).join('')}</div>
        ${pay.length > 1 ? `<div class="irow due-sum"><span>Razem</span><b>${money(sum, 2)}</b></div>` : ''}</section>`
    : data.bills.length ? `<div class="status ok">${ICON.ok}<span>Wszystko zapłacone.</span></div>` : '';

  const missHtml = missing.map(x => `<div class="status ${x.late ? 'warn' : 'info'}">${ICON.warn}<span>${missText(x)}
    <span class="row-btns"><button class="btn primary" data-act="billAdd" data-kind="${esc(x.kind.id)}">Dodaj fakturę</button></span></span></div>`).join('');

  const kindsHtml = ks.map(k => {
    const info = B.kindInfo(k, data.bills, today);
    const needAmount = !k.invoice && !k.variable && !(k.amount > 0);
    const until = k.dueDay ? `, do ${k.dueDay}. dnia` : '';
    const sub = [k.schoolYear ? 'w roku szkolnym' : B.everyLabel(k.every || 1), k.invoice ? 'faktura' : k.variable ? `kwota zmienna${until}${k.arrears ? ' (za poprz. miesiąc)' : ''}` : k.amount > 0 ? `${money(k.amount, 2)}${until}` : '<span class="txt-warn">ustaw kwotę</span>'];
    const right = info.last ? `<b>${money(info.last.amount, 2)}</b><small class="muted">${fmtShort(F.parseYmd(info.last.date))}</small>` : '<small class="muted">brak wpisów</small>';
    const more = [info.monthly != null && k.every > 1 ? `śr. ${money(info.monthly)}/mies.` : '', info.next && !info.missing ? `następna ok. ${fmtShort(F.parseYmd(info.next))}` : ''].filter(Boolean).join(' · ');
    return `<div class="kind-row">
      <button class="main" data-act="${needAmount ? 'billKind' : 'billAdd'}" data-kind="${esc(k.id)}"><b>${esc(k.name)}</b><small class="muted">${sub.join(' · ')}</small>${more ? `<small class="muted">${more}</small>` : ''}</button>
      <span class="last">${right}</span>
      <button class="btn ghost icon" data-act="billKind" data-kind="${esc(k.id)}" aria-label="Ustawienia: ${esc(k.name)}">⋯</button>
    </div>`;
  }).join('');

  const hist = data.bills.slice().sort((a, b) => b.date.localeCompare(a.date) || (b.id < a.id ? -1 : 1)).slice(0, 300);
  const groups = new Map();
  for (const b of hist) { const m = B.ym(b.date); if (!groups.has(m)) groups.set(m, []); groups.get(m).push(b); }
  const histHtml = [...groups.entries()].map(([m, arr]) => `<div class="group"><div class="ghead"><span>${monthName(m)}</span><span class="muted">${money(arr.reduce((s, b) => s + b.amount, 0), 2)}</span></div>
    ${arr.map(b => `<button class="row" data-edit-bill="${b.id}"><span class="time">${fmtShort(F.parseYmd(b.date))}</span><span class="main">${esc(b.name)}<small>${b.paid ? `zapłacono ${fmtShort(F.parseYmd(b.paid))}` : '<span class="txt-warn">do zapłaty</span>'}${b.note ? ` · ${esc(b.note)}` : ''}</small></span><span class="amt">${money(b.amount, 2)}</span></button>`).join('')}
  </div>`).join('');

  return `
    <section class="quick">
      <button class="btn primary" data-act="billAdd">+ Faktura / rachunek</button>
      <button class="btn secondary" data-act="billOther">Inny wydatek</button>
    </section>
    ${toPayHtml}
    ${missHtml}
    <section class="card">
      <h3>Stałe opłaty</h3>
      <div class="kind-list">${kindsHtml || '<p class="muted small">Brak stałych opłat.</p>'}</div>
      <button class="btn ghost wide" data-act="billKindNew">+ Dodaj stałą opłatę</button>
    </section>
    ${histHtml ? `<h3 class="pad">Historia</h3>${histHtml}` : '<p class="muted pad">Brak wpisów. Dodaj pierwszą fakturę – stuknij w rodzaj opłaty albo „+ Faktura / rachunek”.</p>'}`;
}

/** Ostatnie 12 miesięcy; value(fill) = ile dany wpis wnosi (domyślnie kg). */
function monthlyConsumption(value = f => f.kg) {
  const now = new Date();
  const items = [];
  for (let i = 11; i >= 0; i--) {
    const d = new Date(now.getFullYear(), now.getMonth() - i, 1);
    const e = new Date(d.getFullYear(), d.getMonth() + 1, 1);
    const v = data.fills.filter(f => f.ts >= d.getTime() && f.ts < e.getTime()).reduce((a, f) => a + value(f), 0);
    items.push({ v, label: d.toLocaleDateString('pl-PL', { month: 'short' }), full: d.toLocaleDateString('pl-PL', { month: 'long', year: 'numeric' }) });
  }
  return items;
}

// ---------- statystyki ----------
/** Cena za kg obowiązująca w danej chwili: z ostatniego zakupu przed nią (albo pierwszego w ogóle). */
function priceLookup() {
  const ps = data.purchases.filter(p => p.kg > 0 && p.goodsPrice > 0)
    .map(p => ({ t: F.parseYmd(p.date).getTime(), price: F.pricePerKg(p) })).sort((a, b) => a.t - b.t);
  if (!ps.length) return null;
  return ts => { let best = ps[0]; for (const p of ps) if (p.t <= ts) best = p; return best.price; };
}

function weeklyConsumption() {
  const monday = new Date(); monday.setHours(0, 0, 0, 0);
  monday.setDate(monday.getDate() - ((monday.getDay() + 6) % 7));
  const items = [];
  for (let i = 11; i >= 0; i--) {
    const d = F.addDays(monday.getTime(), -7 * i), e = F.addDays(d, 7);
    const v = data.fills.filter(f => f.ts >= d && f.ts < e).reduce((a, f) => a + f.kg, 0);
    items.push({ v, label: fmtShort(d), full: `tydzień od ${fmtShort(d)}` });
  }
  return items;
}

/** kg pelletu na stopniodzień, miesiąc po miesiącu – zużycie „oczyszczone” z pogody. */
function efficiencyByMonth() {
  const tempMap = weather ? { ...weather.history, ...weather.forecast } : null;
  if (!tempMap) return [];
  const base = data.settings.baseTemp;
  const m = new Map();
  for (const iv of F.fillIntervals(data.fills)) {
    const h = F.hddIntegral(iv.start, iv.end, tempMap, base);
    if (!(h > 0)) continue;
    const d = new Date(iv.start), k = `${d.getFullYear()}-${d.getMonth()}`;
    if (!m.has(k)) m.set(k, { d: new Date(d.getFullYear(), d.getMonth(), 1), kg: 0, h: 0 });
    const r = m.get(k); r.kg += iv.kg; r.h += h;
  }
  return [...m.values()].filter(r => r.h >= 100).sort((a, b) => a.d - b.d).slice(-12)
    .map(r => ({ v: r.kg / r.h, label: r.d.toLocaleDateString('pl-PL', { month: 'short' }), full: r.d.toLocaleDateString('pl-PL', { month: 'long', year: 'numeric' }) }));
}

/** Uruchomienia palnika i godziny pracy dzień po dniu (z historii pieca). */
function burnerByDay() {
  const rows = P.piec().rows;
  if (!rows.length) return [];
  const cycles = P.burnerCycles(rows);
  const now = Date.now();
  const first = F.startOfDay(Math.min(...rows.map(r => r[0])));
  const items = [];
  for (let d = first; d <= now; d = F.addDays(d, 1)) {
    const e = F.addDays(d, 1);
    const starts = cycles.filter(c => c.start >= d && c.start < e).length;
    const hours = cycles.reduce((s, c) => s + Math.max(0, Math.min(e, c.end ?? now) - Math.max(d, c.start)), 0) / 3600e3;
    items.push({ v: starts, hours, label: fmtShort(d), full: fmtDay(d) });
  }
  return items.slice(-30);
}

// ---------- statystyki: zakładki Piec / Opłaty ----------
const STATS_TABS = [['piec', 'Piec'], ['oplaty', 'Opłaty']];
let statsTab = 'piec';
try { if (STATS_TABS.some(([t]) => t === localStorage.getItem('pellet-stats-tab'))) statsTab = localStorage.getItem('pellet-stats-tab'); } catch { /* brak */ }

function viewStats() {
  const seg = `<div class="seg stats-tabs" role="tablist" aria-label="Statystyki">${STATS_TABS.map(([t, l]) => `<button type="button" role="tab" data-act="statsTab" data-t="${t}" aria-selected="${t === statsTab}" aria-pressed="${t === statsTab}">${l}</button>`).join('')}</div>`;
  return seg + (statsTab === 'oplaty' ? viewStatsBills() : viewStatsPiec());
}

function viewStatsBills() {
  if (!data.bills.length) return '<p class="muted pad">Statystyki opłat pojawią się, gdy dodasz pierwszą fakturę w zakładce Opłaty.</p>';
  const today = F.ymd(Date.now());
  const thisMonth = B.ym(today), year = today.slice(0, 4);
  const sum = arr => arr.reduce((s, b) => s + b.amount, 0);
  const monthSum = sum(data.bills.filter(b => B.ym(b.date) === thisMonth));
  const yearSum = sum(data.bills.filter(b => b.date.startsWith(year)));
  // poprzedni rok do tej samej daty
  const prevYearSum = sum(data.bills.filter(b => b.date.startsWith(String(year - 1)) && b.date.slice(5) <= today.slice(5)));
  const last12 = B.monthlyTotals(data.bills, 12, today);
  const used = last12.findIndex(m => m.v > 0);
  const avg = used < 0 ? null : last12.slice(used).reduce((s, m) => s + m.v, 0) / (12 - used);
  const diff = prevYearSum > 0 ? (yearSum / prevYearSum - 1) * 100 : null;

  // podział na rodzaje: ostatnie 12 miesięcy vs 12 miesięcy wcześniej
  const from = B.addMonths(today, -12), fromPrev = B.addMonths(today, -24);
  const groups = new Map();
  for (const b of data.bills) {
    if (b.date <= fromPrev) continue;
    const k = b.kind ? findKind(b.kind) : null;
    const key = k ? k.id : '_inne';
    if (!groups.has(key)) groups.set(key, { name: k ? k.name : 'Inne wydatki', cur: 0, prev: 0 });
    groups.get(key)[b.date > from ? 'cur' : 'prev'] += b.amount;
  }
  const kindsRows = [...groups.values()].filter(g => g.cur > 0).sort((a, b) => b.cur - a.cur);
  const total = kindsRows.reduce((s, g) => s + g.cur, 0);

  const tiles = [
    [monthName(thisMonth).split(' ')[0], money(monthSum), ''],
    ['Średnio / mies.', avg != null ? money(avg) : '—', 'ostatnie 12 miesięcy'],
    [`Rok ${year}`, money(yearSum), ''],
    [`Vs ${year - 1}`, diff == null ? '—' : `${diff > 0 ? '+' : ''}${nf(diff)}%`, diff == null ? 'brak danych sprzed roku' : `do tej samej daty: ${money(prevYearSum)}`],
  ];
  return `
    <section class="tiles">${tiles.map(([l, v, sub]) => `<div class="tile"><span class="label">${l}</span><span class="v">${v}</span>${sub ? `<span class="muted small">${sub}</span>` : ''}</div>`).join('')}</section>
    <section class="card"><h3>Wydatki miesięcznie</h3><div class="chart" id="billsChart"></div></section>
    ${kindsRows.length ? `<section class="card"><h3>Na co idą pieniądze (12 mies.)</h3>
      <table class="tbl"><thead><tr><th>Opłata</th><th>Razem</th><th>Udział</th><th>Vs rok wcześniej</th></tr></thead><tbody>
      ${kindsRows.map(g => `<tr><td>${esc(g.name)}</td><td>${money(g.cur)}</td><td>${nf((g.cur / total) * 100)}%</td><td>${g.prev > 0 ? `${g.cur >= g.prev ? '+' : ''}${nf((g.cur / g.prev - 1) * 100)}%` : '—'}</td></tr>`).join('')}
      </tbody></table></section>` : ''}`;
}

function viewStatsPiec() {
  if (!data.fills.length && !data.purchases.length) return `${P.piecConfigured() && C.signedIn() ? coCard() : ''}<p class="muted pad">Statystyki zużycia pojawią się, gdy dodasz pierwsze dosypania.</p>${P.piecConfigured() && C.signedIn() ? tempCard() : ''}`;
  const s = data.settings;
  const c = compute();
  const now = Date.now();
  const price = priceLookup();
  const cost = fs => (price ? fs.reduce((a, f) => a + f.kg * price(f.ts), 0) : null);

  // bieżący sezon vs ubiegły do tej samej daty
  const ss = F.seasonStart(now), ps = F.seasonStart(now - 365 * DAY), pe = now - 365 * DAY;
  const cur = data.fills.filter(f => f.ts >= ss);
  const prev = data.fills.filter(f => f.ts >= ps && f.ts < pe);
  const curKg = cur.reduce((a, f) => a + f.kg, 0), prevKg = prev.reduce((a, f) => a + f.kg, 0);
  const firstCur = cur.length ? Math.min(...cur.map(f => f.ts)) : now;
  const days = Math.max(1, (now - Math.max(ss, Math.min(firstCur, now - DAY))) / DAY);
  const diff = prevKg > 0 ? (curKg / prevKg - 1) * 100 : null;
  let coldest = null;
  if (weather?.history) for (const [d, t] of Object.entries(weather.history)) if (F.parseYmd(d).getTime() >= ss && (coldest == null || t < coldest.t)) coldest = { d, t };
  const curCost = cost(cur);
  const tiles = [
    [`Sezon ${F.seasonLabel(now)}`, bags(curKg), 'spalono od początku sezonu'],
    ['Koszt sezonu', curCost != null ? money(curCost) : '—', curCost != null && curKg ? `${money((curCost / curKg) * 1000)}/t średnio` : 'dodaj zakup z ceną'],
    ['Średnio na dobę', bags(curKg / days), curCost != null ? `${money(curCost / days, 2)} dziennie` : ''],
    ['Vs ubiegły sezon', diff == null ? '—' : `${diff > 0 ? '+' : ''}${nf(diff)}%`, diff == null ? 'brak danych sprzed roku' : `do tej samej daty: ${bags(prevKg)}`],
  ];
  if (coldest) tiles.push(['Najzimniejszy dzień', `${nf(coldest.t, 1)} °C`, `${fmtDate(F.parseYmd(coldest.d).getTime())}, średnia doby`]);
  if (c.model.type === 'weather') tiles.push(['Przy −10 °C', bags(F.rateAt(c.model, -10, s.baseTemp)), 'na dobę']);

  // pogoda
  let modelInfo;
  if (c.model.type === 'weather') {
    const rows = [10, 5, 0, -5, -10, -15].map(t => `<tr><td>${t} °C</td><td>${bags(F.rateAt(c.model, t, s.baseTemp))}</td></tr>`).join('');
    modelInfo = `<p class="small">Dobowe zużycie przy średniej temperaturze dnia (wyliczone z ${c.model.n} okresów między dosypaniami):</p>
      <table class="tbl"><thead><tr><th>Temp.</th><th>Worki na dobę</th></tr></thead><tbody>${rows}</tbody></table>`;
  } else if (c.model.type === 'average') {
    modelInfo = `<p class="small">Średnie zużycie: <b>${bags(c.model.avg)} na dobę</b>. ${s.lat == null ? 'Ustaw lokalizację w zakładce Więcej, żeby uwzględniać pogodę.' : 'Model pogodowy potrzebuje min. ~2 tygodni wpisów przy różnej pogodzie.'}</p>`;
  } else modelInfo = '<p class="small muted">Za mało danych.</p>';

  const eff = efficiencyByMonth();
  const burner = P.piecConfigured() && C.signedIn() ? burnerByDay() : [];
  const bs = burner.length ? P.burnerStats() : null;
  const seasons = seasonsTable();
  const buys = data.purchases.filter(p => p.kg > 0 && p.goodsPrice > 0).sort((a, b) => b.date.localeCompare(a.date)).slice(0, 8);

  return `${P.piecConfigured() && C.signedIn() ? coCard() : ''}
    <section class="tiles">${tiles.map(([l, v, sub]) => `<div class="tile"><span class="label">${l}</span><span class="v">${v}</span>${sub ? `<span class="muted small">${sub}</span>` : ''}</div>`).join('')}</section>
    <section class="card">
      <h3>Zużycie tygodniowe (worki)</h3>
      <div class="chart" id="weekChart"></div>
    </section>
    <section class="card">
      <h3>Zużycie miesięczne (worki)</h3>
      <div class="chart" id="monthChart"></div>
    </section>
    ${price ? `<section class="card"><h3>Wydatki na opał (zł / miesiąc)</h3><div class="chart" id="costChart"></div>
      <p class="muted small">Spalony pellet × cena z zakupu, z którego pochodził (ostatni zakup przed dosypaniem).</p></section>` : ''}
    ${burner.length ? `<section class="card"><h3>Piec: uruchomienia na dobę</h3><div class="chart" id="burnerChart"></div>
      <p class="muted small">${bs?.perDay != null ? `Średnio <b>${nf(bs.perDay, 1)}</b> uruchomień na dobę` : 'Zbieram dane'}${bs?.avgCycleMin != null ? `, cykl pracy ok. <b>${bs.avgCycleMin >= 90 ? `${nf(bs.avgCycleMin / 60, 1)} h` : `${Math.round(bs.avgCycleMin)} min`}</b>` : ''}. Częste krótkie cykle (dużo uruchomień) zużywają zapalarkę i pogarszają spalanie – warto wtedy obniżyć moc albo poszerzyć histerezę.</p></section>` : ''}
    ${P.piecConfigured() && C.signedIn() ? tempCard() : ''}
    ${eff.length >= 2 ? `<section class="card"><h3>Efektywność (worki na 10 stopniodni)</h3><div class="chart" id="effChart"></div>
      <p class="muted small">Zużycie podzielone przez „ilość zimna” (stopniodni poniżej ${nf(s.baseTemp)} °C), więc niezależne od pogody. Niższy słupek = mniej pelletu przy tej samej pogodzie, np. po regulacji pieca czy uszczelnieniu domu.</p></section>` : ''}
    <section class="card">
      <h3>Jak zużycie zależy od pogody</h3>
      ${modelInfo}
    </section>
    ${seasons.length ? `<section class="card"><h3>Sezony grzewcze</h3>
      <table class="tbl"><thead><tr><th>Sezon</th><th>Spalono (worki)</th><th>Kupiono (worki)</th><th>Wydano</th></tr></thead><tbody>
      ${seasons.map(([k, r]) => `<tr><td>${k}</td><td>${nf(r.burned / data.settings.bagKg)}</td><td>${nf(r.bought / data.settings.bagKg)}</td><td>${money(r.cost)}</td></tr>`).join('')}
      </tbody></table></section>` : ''}
    ${buys.length ? `<section class="card"><h3>Ceny zakupów</h3>
      <table class="tbl"><thead><tr><th>Data</th><th>zł/t</th><th>Dostawca</th></tr></thead><tbody>
      ${buys.map(p => `<tr><td>${fmtShort(F.parseYmd(p.date).getTime())} ${p.date.slice(0, 4)}</td><td>${money(F.pricePerKg(p) * 1000)}</td><td>${esc(supplierName(p.supplierId) || '—')}</td></tr>`).join('')}
      </tbody></table></section>` : ''}`;
}

// ---------- temperatury z pieca (statystyki eModul) ----------
const TEMP_RANGES = [['day', 'Doba'], ['week', 'Tydzień'], ['month', 'Miesiąc']];
let tempRange = 'day';
try { if (TEMP_RANGES.some(([r]) => r === localStorage.getItem('pellet-temp-range'))) tempRange = localStorage.getItem('pellet-temp-range'); } catch { /* brak */ }

const TEMP_SERIES = [['co', 'Temperatura CO', 'CO', 's-co'], ['out', 'Temperatura zewnętrzna', 'zewn.', 's-out']];

function tempCard() {
  const st = P.tempsState(tempRange);
  const has = st && TEMP_SERIES.some(([k]) => st[k]?.pts.length > 1);
  let note = '';
  if (!st || (st.loading && !has)) note = 'Pobieram dane z pieca…';
  else if (st.error && !has) note = `Nie udało się pobrać statystyk: ${esc(st.error)}`;
  else if (!has) note = st.names?.length ? `Sterownik nie zapisuje temperatury CO ani zewnętrznej. Dostępne serie: ${esc(st.names.join(', '))}.` : 'Brak danych za ten okres.';
  else if (!st.co || !st.out) note = `Brak serii: ${!st.co ? 'temperatura CO' : 'temperatura zewnętrzna'}.`;
  return `<section class="card"><h3>Piec: temperatura CO i zewnętrzna</h3>
    <div class="seg" role="group" aria-label="Zakres">${TEMP_RANGES.map(([r, l]) => `<button type="button" data-act="tempRange" data-r="${r}" aria-pressed="${r === tempRange}">${l}</button>`).join('')}</div>
    ${has ? `<div class="legend">${TEMP_SERIES.filter(([k]) => st[k]).map(([, l, , cls]) => `<span><i class="sw ${cls}"></i>${l}</span>`).join('')}</div>` : ''}
    <div class="chart" id="tempChart"></div>
    ${note ? `<p class="muted small">${note}</p>` : ''}</section>`;
}

const CO_HOURS = 5;

/** Temperatura CO z ostatnich godzin: ze statystyk eModul (doba), a gdy ich brak – z odczytów Workera co 5 min. */
function coRecent() {
  const from = Date.now() - CO_HOURS * 3600e3;
  const st = P.tempsState('day');
  let pts = (st?.co?.pts || []).filter(p => p.t >= from);
  let src = 'emodul';
  if (pts.length < 2) {
    pts = P.piec().rows.filter(r => r[0] >= from && r[3] != null).map(r => ({ t: r[0], v: r[3] })).sort((a, b) => a.t - b.t);
    src = 'kv';
  }
  return { pts, src, loading: !st || st.loading };
}

const CO_TURN = 3; // zmiana kierunku o min. tyle °C = punkt zwrotny (mniejsze wahania pomijamy)

/** Punkty zwrotne (szczyty i dołki) metodą zygzaka; dir = bieżący kierunek: 1 rośnie, -1 spada, 0 bez zmian. */
function turningPoints(pts, thr = CO_TURN) {
  const out = [];
  if (pts.length < 3) return { points: out, dir: 0 };
  let hi = pts[0], lo = pts[0], dir = 0, ext = null;
  for (const p of pts.slice(1)) {
    if (dir === 0) {
      if (p.v > hi.v) hi = p;
      if (p.v < lo.v) lo = p;
      if (hi.v - lo.v < thr) continue;
      dir = hi.t > lo.t ? 1 : -1;
      const start = dir === 1 ? lo : hi;
      if (start !== pts[0]) out.push({ ...start, type: dir === 1 ? 'min' : 'max' }); // początek okna to nie zwrot
      ext = dir === 1 ? hi : lo;
    } else if (dir === 1) {
      if (p.v >= ext.v) ext = p;
      else if (ext.v - p.v >= thr) { out.push({ ...ext, type: 'max' }); dir = -1; ext = p; }
    } else if (p.v <= ext.v) ext = p;
    else if (p.v - ext.v >= thr) { out.push({ ...ext, type: 'min' }); dir = 1; ext = p; }
  }
  return { points: out, dir };
}

function coCard() {
  const { pts, loading } = coRecent();
  const now = P.piec().status?.tempCO;
  const vals = pts.map(p => p.v);
  let trend = '';
  if (pts.length > 2) {
    const { points, dir } = turningPoints(pts);
    const last = points[points.length - 1];
    if (dir && last) trend = `${dir > 0 ? 'Rośnie' : 'Spada'} od <b>${fmtDur(Date.now() - last.t)}</b> (od ${fmtTime(last.t)}, z ${nf(last.v, 1)} °C).<br>`;
    else if (dir) trend = `${dir > 0 ? 'Rośnie' : 'Spada'} od ponad ${CO_HOURS} godzin.<br>`;
    else trend = `Bez wyraźnych zmian (wahania poniżej ${CO_TURN} °C).<br>`;
  }
  const note = pts.length < 2 ? (loading ? 'Pobieram dane z pieca…' : `Brak odczytów temperatury CO z ostatnich ${CO_HOURS} godzin.`)
    : `${trend}${now != null ? `Teraz <b>${nf(now, 1)} °C</b> · ` : ''}min. ${nf(Math.min(...vals), 1)} °C · maks. ${nf(Math.max(...vals), 1)} °C`;
  return `<section class="card"><h3>Temperatura CO – ostatnie ${CO_HOURS} godzin</h3>
    <div class="chart" id="coChart"></div>
    <p class="muted small">${note}</p></section>`;
}

function drawCoChart(el) {
  const { pts } = coRecent();
  if (pts.length > 1) {
    const marks = turningPoints(pts).points.map(p => ({ ...p, cls: 's-co', label: `${p.type === 'max' ? '▲' : '▼'} ${fmtDur(Date.now() - p.t)} temu` }));
    drawLineChart(el, [{ label: 'Temperatura CO', short: 'CO', cls: 's-co', pts }], '°C', marks);
  }
  if (tempRange !== 'day') P.refreshTemps('day', C.idToken).then(changed => { if (changed && current() === 'statystyki') safeRender(); });
}

function drawTempChart(el) {
  const st = P.tempsState(tempRange);
  if (st) drawLineChart(el, TEMP_SERIES.filter(([k]) => st[k]).map(([k, label, short, cls]) => ({ label, short, cls, pts: st[k].pts })));
  P.refreshTemps(tempRange, C.idToken).then(changed => { if (changed && current() === 'statystyki') safeRender(); });
}

function seasonsTable() {
  const map = new Map();
  const get = t => { const k = F.seasonLabel(t); if (!map.has(k)) map.set(k, { burned: 0, bought: 0, cost: 0 }); return map.get(k); };
  for (const f of data.fills) get(f.ts).burned += f.kg;
  for (const p of data.purchases) { const r = get(F.parseYmd(p.date).getTime()); r.bought += p.kg; r.cost += (p.goodsPrice || 0) + (p.transport || 0); }
  return [...map.entries()].sort((a, b) => b[0].localeCompare(a[0]));
}

function viewMore() {
  const s = data.settings;
  return `
    <section class="card">
      <h3>Ustawienia</h3>
      <form id="settings" class="fields">
        ${fieldHtml({ name: 'bagKg', label: 'Waga worka (kg)', type: 'number', value: s.bagKg, half: true })}
        ${fieldHtml({ name: 'palletBags', label: 'Worków na palecie', type: 'number', value: s.palletBags, half: true })}
        ${fieldHtml({ name: 'leadDays', label: 'Czas dostawy (dni)', type: 'number', value: s.leadDays, half: true })}
        ${fieldHtml({ name: 'safetyDays', label: 'Zapas bezpieczeństwa (dni)', type: 'number', value: s.safetyDays, half: true })}
        ${fieldHtml({ name: 'baseTemp', label: 'Temp. bazowa (°C)', type: 'number', value: s.baseTemp, half: true, hint: 'powyżej niej dom nie potrzebuje grzania' })}
        ${P.piecConfigured() ? fieldHtml({ name: 'hopperBags', label: 'Pojemność zasobnika pieca (worki)', type: 'number', value: s.hopperBags || '', half: true, hint: (() => { const c = P.hopperBags({ ...s, hopperBags: null }, data.fills); return `maks. ${P.HOPPER_MAX_BAGS}; ${c.estimated ? `z dosypań wychodzi ok. ${nf(c.bags, 1)}` : `puste = ${P.HOPPER_MAX_BAGS}`}`; })() }) : ''}
        ${fieldHtml({ name: 'fallbackKgPerDay', label: 'Szacowane zużycie na start (kg/dobę)', type: 'number', value: s.fallbackKgPerDay || '', hint: 'używane, dopóki nie ma własnych danych' })}
        <button class="btn primary" type="submit">Zapisz ustawienia</button>
      </form>
      <div class="loc">
        <span class="label">Lokalizacja (do prognozy pogody)</span>
        <p>${s.lat != null ? `<b>${esc(s.placeName || `${s.lat}, ${s.lon}`)}</b>` : '<span class="muted">nie ustawiono</span>'}</p>
        <form id="locSearch" class="inline"><input name="q" placeholder="Wpisz miejscowość" aria-label="Miejscowość"><button class="btn secondary" type="submit">Szukaj</button></form>
        <div id="locResults"></div>
        <button class="btn ghost" data-act="gps">Użyj GPS telefonu</button>
        ${s.lat != null ? '<button class="btn ghost" data-act="locClear">Usuń lokalizację</button>' : ''}
      </div>
    </section>

    <section class="card">
      <h3>Dostawcy</h3>
      <p class="small">${data.suppliers.length ? `Zapisanych dostawców: <b>${nf(data.suppliers.length)}</b>.` : '<span class="muted">Brak dostawców.</span>'}</p>
      <a class="btn secondary wide" href="#dostawcy">Dostawcy pelletu</a>
    </section>

    ${accountCard()}

    <section class="card">
      <h3>Kopia zapasowa</h3>
      <p class="small">${C.signedIn() ? 'Dane są w chmurze, kopia to dodatkowe zabezpieczenie.' : 'Dane są zapisane tylko na tym telefonie.'} Kopię możesz wysłać sobie mailem albo zapisać na Dysku Google. Ostatnia kopia: <b>${s.lastBackup ? fmtDate(s.lastBackup) : 'nigdy'}</b>.</p>
      <div class="btns">
        <button class="btn primary" data-act="backup">Zapisz / wyślij kopię</button>
        <label class="btn secondary">Wczytaj kopię<input type="file" accept=".json,application/json" id="importFile" hidden></label>
        <button class="btn ghost" data-act="csv">Eksport do Excela (CSV)</button>
      </div>
    </section>
    <p class="muted small pad">Mój dom · dane pogodowe: Open-Meteo.com</p>`;
}

function accountCard() {
  const cs = C.cloudState();
  if (!cs.configured) return '';
  let body;
  if (!cs.user) {
    const iosApp = navigator.standalone === true; // aplikacja z ekranu głównego na iPhonie
    const dis = cs.ready ? '' : 'disabled';
    body = `<p class="small">Zaloguj się, żeby dane były w chmurze: nie znikną z telefonem, a domownicy mogą wpisywać worki na swoich telefonach.</p>
      <form id="authForm" class="fields">
        <label class="field"><span>E-mail</span><input name="email" type="email" autocomplete="username" required></label>
        <label class="field"><span>Hasło (min. 6 znaków)</span><input name="pass" type="password" autocomplete="current-password" required></label>
        <button class="btn primary" type="submit" ${dis}>Zaloguj</button>
        <button class="btn secondary" type="button" data-act="signup" ${dis}>Załóż konto</button>
        <button class="btn ghost" type="button" data-act="resetPass" ${dis}>Nie pamiętam hasła</button>
      </form>
      ${!iosApp ? `<button class="btn ghost wide gbtn" data-act="login" ${dis}>Zaloguj przez Google</button>` : ''}
      ${cs.ready ? '' : '<p class="muted small">Logowanie wymaga internetu – otwórz aplikację ponownie z dostępem do sieci.</p>'}`;
  } else if (cs.needsVerify) {
    body = `<p class="small">Wysłaliśmy link na <b>${esc(cs.user.email)}</b>. Otwórz maila (sprawdź też spam), kliknij link, a potem wróć tutaj.</p>
      <div class="btns">
        <button class="btn primary" data-act="verified">Kliknąłem link – sprawdź</button>
        <button class="btn secondary" data-act="resendVerify">Wyślij link ponownie</button>
        <button class="btn ghost" data-act="logout">Anuluj</button>
      </div>`;
  } else {
    const sync = !navigator.onLine ? 'brak internetu – zmiany wyślą się później' : cs.pending ? 'wysyłam zmiany…' : 'zsynchronizowane';
    const owner = C.isOwner();
    const last = cs.lastSync ? `${fmtDay(cs.lastSync).toLowerCase()}, ${fmtTime(cs.lastSync)}` : 'jeszcze nie';
    body = `<p class="small">Zalogowano: <b>${esc(cs.user.email)}</b><br><span class="muted">Stan: ${sync}<br>Ostatnia synchronizacja: ${last}</span></p>
      <span class="label">Dostęp do danych</span>
      <div class="members">${cs.members.map(m => `<div class="member"><span>${esc(m)}${m === cs.user.email ? ' <span class="muted">(Ty)</span>' : ''}</span>${owner && m !== cs.user.email ? `<button class="btn ghost" data-act="memberDel" data-email="${esc(m)}">Usuń</button>` : ''}</div>`).join('')}</div>
      ${owner ? `<form id="memberAdd" class="inline"><input name="email" type="email" placeholder="e-mail domownika" aria-label="E-mail domownika"><button class="btn secondary" type="submit">Dodaj</button></form>
      <p class="muted small">Domownik instaluje aplikację i loguje się tym e-mailem (hasło albo konto Google) – zobaczy te same dane.</p>` : ''}
      <button class="btn ghost wide" data-act="logout">Wyloguj</button>`;
  }
  return `<section class="card"><h3>Konto i chmura</h3>${cs.error ? `<p class="form-err">${esc(cs.error)}</p>` : ''}${body}</section>`;
}

// ---------- routing i obsługa zdarzeń ----------
const VIEWS = {
  pulpit: ['Mój dom', viewDashboard],
  zuzycie: ['Zużycie', viewFills],
  zakupy: ['Zakupy', viewPurchases],
  oplaty: ['Opłaty', viewBills],
  dostawcy: ['Dostawcy', viewSuppliers],
  statystyki: ['Statystyki', viewStats],
  wiecej: ['Ustawienia', viewMore],
};

function current() { const h = location.hash.slice(1); return VIEWS[h] ? h : 'pulpit'; }

function render() {
  const tab = current();
  const [title, fn] = VIEWS[tab];
  $('#title').textContent = title;
  document.querySelectorAll('.tabs a').forEach(a => a.classList.toggle('active', a.getAttribute('href') === `#${tab === 'dostawcy' ? 'wiecej' : tab}`));
  $('#view').innerHTML = fn();
  drawCharts();
  updateBell();
}

function drawCharts() {
  const sc = $('#stockChart');
  if (sc) {
    const c = compute();
    let ser = c.mid.series;
    const limit = c.now + 120 * DAY;
    ser = ser.filter(p => p.t <= limit);
    if (ser.length > 2) drawStockChart(sc, ser, c.orderBy);
  }
  const mc = $('#monthChart');
  if (mc) drawBarChart(mc, monthlyConsumption(f => f.kg / data.settings.bagKg), v => `${nf(v, 1)} ${wordBags(Math.round(v * 10) / 10)}`);
  const wc = $('#weekChart');
  if (wc) drawBarChart(wc, weeklyConsumption().map(i => ({ ...i, v: i.v / data.settings.bagKg })), v => `${nf(v, 1)} ${wordBags(Math.round(v * 10) / 10)}`);
  const cc = $('#costChart');
  if (cc) { const pr = priceLookup(); drawBarChart(cc, monthlyConsumption(f => f.kg * pr(f.ts)), v => money(v)); }
  const blc = $('#billsChart');
  if (blc) drawBarChart(blc, B.monthlyTotals(data.bills), v => money(v, 2));
  const ec = $('#effChart');
  if (ec) drawBarChart(ec, efficiencyByMonth().map(i => ({ ...i, v: i.v * 10 / data.settings.bagKg })), v => `${nf(v, 2)} worka na 10 stopniodni`);
  const tc = $('#tempChart');
  if (tc) drawTempChart(tc);
  const coc = $('#coChart');
  if (coc) drawCoChart(coc);
  const bc = $('#burnerChart');
  if (bc) drawBarChart(bc, burnerByDay(), (v, it) => `${v} ${v === 1 ? 'uruchomienie' : v % 10 >= 2 && v % 10 <= 4 && (v % 100 < 10 || v % 100 >= 20) ? 'uruchomienia' : 'uruchomień'} · ${nf(it.hours, 1)} h pracy`);
}

async function refreshWeather(force = false) {
  const s = data.settings;
  if (s.lat == null) { weather = null; return; }
  weatherLoading = true;
  try { weather = await getWeather(s.lat, s.lon, { force }); }
  finally { weatherLoading = false; }
  render();
}

function toCsv() {
  const sep = ';';
  const q = v => `"${String(v ?? '').replace(/"/g, '""')}"`;
  const dec = n => String(Math.round(n * 100) / 100).replace('.', ',');
  const lines = [['typ', 'data', 'kg', 'worki', 'cena towaru zł', 'transport zł', 'zł/t', 'dostawca', 'rodzaj', 'notatka'].join(sep)];
  for (const f of data.fills) lines.push(['dosypanie', toLocalInput(f.ts).replace('T', ' '), dec(f.kg), dec(f.bags), '', '', '', '', '', q(f.note)].join(sep));
  for (const i of data.inventories) lines.push(['spis z natury', toLocalInput(i.ts).replace('T', ' '), dec(i.kg), dec(i.kg / data.settings.bagKg), '', '', '', '', '', q(i.note)].join(sep));
  for (const p of data.purchases) lines.push(['zakup', p.date, dec(p.kg), dec(p.kg / data.settings.bagKg), dec(p.goodsPrice || 0), dec(p.transport || 0), dec(F.pricePerKg(p) * 1000), q(supplierName(p.supplierId)), q(p.grade), q(p.note)].join(sep));
  for (const b of data.bills) lines.push([b.paid ? 'opłata' : 'opłata (do zapłaty)', b.date, '', '', dec(b.amount), '', '', '', q(b.name), q(b.note)].join(sep));
  return '﻿' + lines.join('\r\n');
}

document.addEventListener('click', async e => {
  const t = e.target.closest('[data-act],[data-edit-fill],[data-edit-inv],[data-edit-purchase],[data-edit-supplier],[data-edit-bill],[data-loc]');
  if (!t) return;
  const d = t.dataset;
  if (d.editBill) return billForm(data.bills.find(x => x.id === d.editBill));
  if (d.editFill) return fillForm(data.fills.find(x => x.id === d.editFill));
  if (d.editInv) return inventoryForm(data.inventories.find(x => x.id === d.editInv));
  if (d.editPurchase) return purchaseForm(data.purchases.find(x => x.id === d.editPurchase));
  if (d.editSupplier) return supplierForm(data.suppliers.find(x => x.id === d.editSupplier));
  if (d.loc) {
    const r = JSON.parse(d.loc);
    Object.assign(data.settings, { lat: r.lat, lon: r.lon, placeName: r.name });
    persist();
    toast(`Lokalizacja: ${r.name}`);
    return refreshWeather(true);
  }
  switch (d.act) {
    case 'fill1': return quickFillDialog();
    case 'fillN': return fillForm();
    case 'inventory': return inventoryForm();
    case 'purchase': return purchaseForm();
    case 'supplier': return supplierForm();
    case 'billAdd': {
      const k = d.kind ? findKind(d.kind) : null;
      // opłata bez faktury: najstarszy niezapłacony miesiąc (z terminem), żeby wpis go „zamknął”
      const v = k && !k.invoice ? B.fixedDue(data.settings, data.bills).find(x => x.kind === k.id) : null;
      if (v) return billForm(null, { kind: k.id, period: v.period, due: v.due, amount: v.amount ?? undefined, paid: F.ymd(Date.now()) });
      return billForm(null, k ? { kind: k.id, amount: !k.invoice && k.amount > 0 ? k.amount : undefined } : {});
    }
    case 'billOther': return billForm(null, { kind: '' });
    case 'billKind': return billKindForm(findKind(d.kind));
    case 'billKindNew': return billKindForm();
    case 'billPay': {
      const b = d.id ? data.bills.find(x => x.id === d.id) : B.fixedDue(data.settings, data.bills).find(x => x.kind === d.kind && x.period === d.period);
      if (b?.virtual && b.amount == null) return billForm(null, { kind: b.kind, period: b.period, due: b.due, paid: F.ymd(Date.now()) });
      if (b) payBill(b);
      return;
    }
    case 'gps':
      if (!navigator.geolocation) return toast('GPS niedostępny');
      navigator.geolocation.getCurrentPosition(pos => {
        Object.assign(data.settings, { lat: Math.round(pos.coords.latitude * 1000) / 1000, lon: Math.round(pos.coords.longitude * 1000) / 1000, placeName: 'moja lokalizacja (GPS)' });
        persist();
        refreshWeather(true);
      }, () => toast('Nie udało się pobrać lokalizacji'), { timeout: 15000 });
      return;
    case 'locClear':
      Object.assign(data.settings, { lat: null, lon: null, placeName: '' });
      weather = null;
      return persist();
    case 'backup': {
      const name = `pellet-kopia-${F.ymd(Date.now())}.json`;
      const res = await S.shareOrDownload(JSON.stringify({ ...data, settings: { ...data.settings, lastBackup: Date.now() } }, null, 1), name, 'application/json');
      if (res !== 'aborted') { data.settings.lastBackup = Date.now(); persist(); toast('Kopia zapisana'); }
      return;
    }
    case 'login':
      try { await C.signIn(); } catch (err) { if (err.code !== 'auth/popup-closed-by-user' && err.code !== 'auth/cancelled-popup-request') toast(`Logowanie nieudane: ${C.authError(err)}`); }
      return;
    case 'notif': return notifDialog();
    case 'stateInfo': return toast(stateDetails(), null, 7000);
    case 'statsTab':
      statsTab = d.t;
      try { localStorage.setItem('pellet-stats-tab', d.t); } catch { /* brak */ }
      return safeRender();
    case 'tempRange':
      tempRange = d.r;
      try { localStorage.setItem('pellet-temp-range', d.r); } catch { /* brak */ }
      return safeRender();
    case 'refillAdd':
      if ($('#dlg').open) $('#dlg').close();
      return fillForm(null, { ts: Number(d.ts), bags: d.bags ? Number(d.bags) : 1, note: 'wykryte przez piec' });
    case 'refillNo':
      data.settings.dismissedRefills = [...(data.settings.dismissedRefills || []).slice(-50), Number(d.ts)];
      persist();
      if ($('#dlgForm').dataset.view === 'notif') notifDialog();
      return;
    case 'signup': case 'resetPass': {
      const f = $('#authForm');
      const email = f.elements.email.value.trim(), pass = f.elements.pass.value;
      if (!email) return toast('Wpisz e-mail');
      try {
        if (d.act === 'resetPass') { await C.resetPassword(email); toast('Wysłano maila do zmiany hasła'); }
        else { if (pass.length < 6) return toast('Hasło musi mieć co najmniej 6 znaków'); await C.signUpEmail(email, pass); }
      } catch (err) { toast(C.authError(err)); }
      return;
    }
    case 'verified':
      try { toast((await C.checkVerified()) ? 'Konto potwierdzone' : 'Jeszcze niepotwierdzone – kliknij link w mailu'); }
      catch (err) { toast(C.authError(err)); }
      return;
    case 'resendVerify':
      try { await C.resendVerification(); toast('Wysłano ponownie'); } catch (err) { toast(C.authError(err)); }
      return;
    case 'logout':
      if (C.cloudState().needsVerify) { await C.signOut(); return; }
      if (confirm('Wylogować? Dane zostaną na tym telefonie, ale przestaną się synchronizować.')) await C.signOut();
      return;
    case 'memberDel':
      if (confirm(`Odebrać dostęp: ${d.email}?`)) await C.removeMember(d.email).catch(err => toast(err.message));
      return;
    case 'csv':
      return S.shareOrDownload(toCsv(), `pellet-${F.ymd(Date.now())}.csv`, 'text/csv');
  }
});

document.addEventListener('submit', async e => {
  const f = e.target;
  if (f.id === 'onb') {
    e.preventDefault();
    const v = Object.fromEntries(new FormData(f));
    const b = num(v.bags), kgb = num(v.bagKg);
    if (!(b >= 0)) return toast('Podaj liczbę worków');
    if (kgb > 0) data.settings.bagKg = kgb;
    data.inventories.push({ id: S.uid(), ts: Date.now(), kg: b * data.settings.bagKg, note: 'stan początkowy' });
    persist();
  } else if (f.id === 'settings') {
    e.preventDefault();
    const v = Object.fromEntries(new FormData(f));
    const s = data.settings;
    const pos = (x, def) => (num(x) > 0 ? num(x) : def);
    const nn = (x, def) => (num(x) >= 0 ? num(x) : def);
    s.bagKg = pos(v.bagKg, s.bagKg);
    s.palletBags = pos(v.palletBags, s.palletBags);
    s.leadDays = nn(v.leadDays, s.leadDays);
    s.safetyDays = nn(v.safetyDays, s.safetyDays);
    s.baseTemp = Number.isFinite(num(v.baseTemp)) ? num(v.baseTemp) : s.baseTemp;
    s.fallbackKgPerDay = nn(v.fallbackKgPerDay, 0);
    if ('hopperBags' in v) s.hopperBags = num(v.hopperBags) > 0 ? Math.min(P.HOPPER_MAX_BAGS, num(v.hopperBags)) : null;
    persist();
    toast('Zapisano ustawienia');
  } else if (f.id === 'authForm') {
    e.preventDefault();
    try { await C.signInEmail(f.elements.email.value, f.elements.pass.value); } catch (err) { toast(C.authError(err)); }
  } else if (f.id === 'memberAdd') {
    e.preventDefault();
    try { await C.addMember(new FormData(f).get('email')); toast('Dodano dostęp'); } catch (err) { toast(err.message); }
  } else if (f.id === 'locSearch') {
    e.preventDefault();
    const q = new FormData(f).get('q').trim();
    if (!q) return;
    const box = $('#locResults');
    box.innerHTML = '<p class="muted small">Szukam…</p>';
    try {
      const res = await geocode(q);
      box.innerHTML = res.length
        ? res.map(r => `<button class="row" data-loc='${esc(JSON.stringify(r))}'>${esc(r.name)}</button>`).join('')
        : '<p class="muted small">Nie znaleziono.</p>';
    } catch {
      box.innerHTML = '<p class="muted small">Brak połączenia z internetem.</p>';
    }
  }
});

document.addEventListener('change', async e => {
  if (e.target.id !== 'importFile') return;
  const file = e.target.files[0];
  if (!file) return;
  try {
    const imported = S.normalize(JSON.parse(await file.text()));
    const n = imported.fills.length + imported.purchases.length + imported.bills.length;
    if (!confirm(`Wczytać kopię (${n} wpisów)? Obecne dane ${C.signedIn() ? 'w chmurze (na wszystkich telefonach)' : 'na tym telefonie'} zostaną zastąpione.`)) return;
    data = imported;
    persist();
    toast('Wczytano kopię');
    refreshWeather();
  } catch (err) {
    alert(`Nie udało się wczytać pliku: ${err.message}`);
  } finally {
    e.target.value = '';
  }
});

window.addEventListener('hashchange', () => { render(); window.scrollTo(0, 0); });
let rt;
window.addEventListener('resize', () => { clearTimeout(rt); rt = setTimeout(drawCharts, 150); });
// po powrocie do aplikacji (np. następnego dnia) odśwież widok i pogodę
document.addEventListener('visibilitychange', () => {
  if (document.hidden) return;
  render(); refreshWeather(); refreshPiec();
  // po powrocie z poczty sprawdź, czy konto zostało potwierdzone
  if (C.cloudState().needsVerify) C.checkVerified().catch(() => {});
});
window.addEventListener('storage', e => { if (e.key === 'pellet-data-v1') { data = S.load(); render(); } });

if ('serviceWorker' in navigator && location.protocol !== 'file:') {
  const hadController = !!navigator.serviceWorker.controller;
  navigator.serviceWorker.register('sw.js', { updateViaCache: 'none' }).then(reg => {
    // aplikacja z ekranu głównego często tylko wraca z tła – wtedy też sprawdzamy aktualizację
    document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') reg.update().catch(() => {}); });
  }).catch(err => console.warn('SW', err));
  // nowa wersja przejęła stronę → przeładuj, żeby od razu ją pokazać
  let reloaded = false;
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (hadController && !reloaded) { reloaded = true; location.reload(); }
  });
}
S.requestPersistence();
render();
refreshWeather();
window.addEventListener('online', () => current() === 'wiecej' && safeRender());
window.addEventListener('offline', () => current() === 'wiecej' && safeRender());
C.initCloud({
  getData: () => data,
  onRemote: applyRemote,
  onState: () => { if (current() === 'wiecej') safeRender(); if (C.signedIn()) refreshPiec(); },
});
