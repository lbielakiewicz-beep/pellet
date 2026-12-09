// Opłaty domowe: faktury za media, stałe opłaty bez faktury i inne wydatki.
//
// Rodzaj opłaty (settings.billKinds):
//   { id, name, every (co ile miesięcy), invoice (przychodzi faktura?),
//     amount (stała kwota – dla opłat bez faktury), dueDay (dzień miesiąca, do którego płacimy),
//     variable (bez faktury, ale kwota co miesiąc inna – wpisywana przy płaceniu),
//     schoolYear (tylko w roku szkolnym: wrzesień–czerwiec, bez lipca i sierpnia),
//     arrears (płatne z dołu: za dany miesiąc płaci się w następnym, np. za czerwiec do 15 lipca),
//     since ('RRRR-MM' – od kiedy naliczać opłatę bez faktury) }
// Wpis (kolekcja bills):
//   { id, kind (id rodzaju albo null = inny wydatek), name, date ('RRRR-MM-DD' faktury / wydatku),
//     amount, due ('RRRR-MM-DD' termin albo null), paid ('RRRR-MM-DD' albo null),
//     period ('RRRR-MM' – miesiąc, za który zapłacono stałą opłatę), note }
import { ymd, parseYmd } from './forecast.js';

export const DEFAULT_KINDS = [
  { id: 'prad', name: 'Prąd', every: 1, invoice: true, amount: null, dueDay: null, since: null },
  { id: 'woda', name: 'Woda i ścieki', every: 2, invoice: true, amount: null, dueDay: null, since: null },
  { id: 'telekom', name: 'Telefony i internet', every: 1, invoice: true, amount: null, dueDay: null, since: null },
  { id: 'smieci', name: 'Śmieci', every: 1, invoice: false, amount: null, dueDay: 15, since: null },
];

/** Ile dni po spodziewanej dacie faktury przypomnienie zmienia się w ostrzeżenie. */
const INVOICE_GRACE = 5;

export const kinds = settings => (Array.isArray(settings.billKinds) ? settings.billKinds : DEFAULT_KINDS);
export const ym = s => s.slice(0, 7);

export function addMonths(ymdStr, n) {
  const [y, m, d] = ymdStr.split('-').map(Number);
  const last = new Date(y, m - 1 + n + 1, 0).getDate(); // 31 stycznia + 1 mies. = 28/29 lutego
  return ymd(new Date(y, m - 1 + n, Math.min(d, last)));
}

const monthDiff = (a, b) => { const [ya, ma] = a.split('-').map(Number), [yb, mb] = b.split('-').map(Number); return (yb - ya) * 12 + (mb - ma); };

/** Termin w danym miesiącu ('RRRR-MM') na dzień dueDay (przycięty do długości miesiąca). */
export function dueIn(month, day) {
  const [y, m] = month.split('-').map(Number);
  return ymd(new Date(y, m - 1, Math.min(day || 1, new Date(y, m, 0).getDate())));
}

/** Termin opłaty za okres p: w tym samym miesiącu albo – przy płatności z dołu – w następnym. */
export const periodDue = (k, p) => dueIn(k.arrears ? ym(addMonths(`${p}-01`, 1)) : p, k.dueDay);

/** Za jaki okres jest wpis: zapisany okres albo miesiąc daty (przy płatności z dołu – poprzedni). */
export const periodOf = (k, b) => b.period || ym(k?.arrears ? addMonths(b.date, -1) : b.date);

/** Miesiące wakacji (lipiec, sierpień) – poza rokiem szkolnym. */
const isSummer = p => ['07', '08'].includes(p.slice(5, 7));

/** Okresy opłaty bez faktury (od `since` co `every` miesięcy) do bieżącego miesiąca włącznie
 *  (przy płatności z dołu – do poprzedniego, bo za bieżący płaci się dopiero w następnym). */
function periods(k, today) {
  if (!k.since || !(k.amount > 0 || k.variable)) return [];
  const out = [], cur = ym(k.arrears ? addMonths(`${ym(today)}-01`, -1) : today), step = Math.max(1, k.every || 1);
  for (let i = 0, p = k.since; monthDiff(p, cur) >= 0 && i < 600; i++, p = ym(addMonths(`${p}-01`, step))) {
    if (!(k.schoolYear && isSummer(p))) out.push(p);
  }
  return out;
}

/** Opłaty bez faktury, których jeszcze nie zapłacono (ostatnie 2 okresy) – „wirtualne” rachunki.
 *  Przy opłacie o zmiennej kwocie amount = null (kwotę wpisuje się przy płaceniu). */
export function fixedDue(settings, bills, today = ymd(Date.now())) {
  const out = [];
  for (const k of kinds(settings)) {
    if (k.invoice) continue;
    for (const p of periods(k, today).slice(-2)) {
      if (bills.some(b => b.kind === k.id && periodOf(k, b) === p)) continue;
      out.push({ virtual: true, kind: k.id, name: k.name, amount: k.variable ? null : k.amount, period: p, due: periodDue(k, p), date: `${p}-01`, paid: null });
    }
  }
  return out;
}

/** Niezapłacone rachunki (wpisane + stałe opłaty), od najpilniejszego. */
export function toPay(settings, bills, today = ymd(Date.now())) {
  // wpis opłaty bez faktury bez terminu – termin z dnia płatności rodzaju (w miesiącu, za który jest)
  const withDue = b => {
    if (b.due) return b;
    const k = kinds(settings).find(x => x.id === b.kind);
    return k && !k.invoice && k.dueDay ? { ...b, due: periodDue(k, periodOf(k, b)) } : b;
  };
  return [...bills.filter(b => !b.paid).map(withDue), ...fixedDue(settings, bills, today)]
    .sort((a, b) => (a.due || '9999').localeCompare(b.due || '9999') || a.name.localeCompare(b.name));
}

/** Dni do terminu (ujemne = po terminie), null gdy brak terminu. */
export function daysLeft(due, today = ymd(Date.now())) {
  return due ? Math.round((parseYmd(due) - parseYmd(today)) / 864e5) : null;
}

/** Ostatnia faktura danego rodzaju i data, kiedy spodziewamy się następnej. */
export function kindInfo(k, bills, today = ymd(Date.now())) {
  const list = bills.filter(b => b.kind === k.id).sort((a, b) => b.date.localeCompare(a.date));
  const last = list[0] || null;
  const next = k.invoice && last ? addMonths(last.date, k.every || 1) : null;
  // średnio miesięcznie z ostatnich 12 miesięcy (woda co 2 miesiące też da się porównać)
  const from = addMonths(today, -12);
  const year = list.filter(b => b.date > from);
  // okres objęty fakturami: od najstarszej do najnowszej + okres rozliczeniowy ostatniej
  const span = year.length ? Math.min(12, monthDiff(ym(year[year.length - 1].date), ym(year[0].date)) + (k.every || 1)) : 0;
  const monthly = year.length ? year.reduce((s, b) => s + b.amount, 0) / span : null;
  // w miesiącu, w którym ma przyjść faktura, a jej nie wpisano – przypominamy; po spodziewanej dacie – ostrzegamy
  const missing = !!(next && monthDiff(ym(next), ym(today)) >= 0);
  const late = missing && daysLeft(next, today) < -INVOICE_GRACE;
  return { last, next, missing, late, monthly };
}

/** Faktury, których czas przyszedł (miesiąc spodziewanej faktury), a nie zostały wpisane. */
export function missingInvoices(settings, bills, today = ymd(Date.now())) {
  return kinds(settings).filter(k => k.invoice).map(k => ({ kind: k, ...kindInfo(k, bills, today) })).filter(x => x.missing);
}

/** Suma wydatków w ostatnich n miesiącach (po dacie faktury / wydatku): [{ label, full, v }]. */
export function monthlyTotals(bills, n = 12, today = ymd(Date.now())) {
  const out = [];
  for (let i = n - 1; i >= 0; i--) {
    const m = ym(addMonths(`${ym(today)}-01`, -i));
    const d = parseYmd(`${m}-01`);
    out.push({
      m,
      label: d.toLocaleDateString('pl-PL', { month: 'short' }).replace('.', ''),
      full: d.toLocaleDateString('pl-PL', { month: 'long', year: 'numeric' }),
      v: bills.filter(b => ym(b.date) === m).reduce((s, b) => s + b.amount, 0),
    });
  }
  return out;
}

export const everyLabel = n => (n === 1 ? 'co miesiąc' : n === 12 ? 'co rok' : `co ${n} ${n >= 2 && n <= 4 ? 'miesiące' : 'miesięcy'}`);
