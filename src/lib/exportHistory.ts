/**
 * Esporta lo storico (0.9.7): tutti gli screening dell'account con le ecografie, piu' visite, integratori e note.
 * Tre formati: PDF leggibile, CSV delle ecografie (Excel italiano: ";" e virgola decimale), JSON completo.
 * Tutto si genera nel browser con i dati gia' caricati: nessuna chiamata al server.
 */

import { analyseUltrasound, type UltrasoundResult } from './analysis';
import { estimatedDueDate, formatGA, gaAtDate, isGaValid, parseISO, toDecimalWeeks } from './gestationalAge';
import { belongsToEmail, hasProgress, type SavedScreening } from './screeningStorage';
import { analyseState } from './stateAnalysis';
import type { Note, Supplement, Visit } from './mamma';
import type { NasciTaraState, NumField, ScanState } from '../state/NasciTaraStore';
import { localeOf, type Lang } from '../i18n';

export interface HistoryAccount {
  email?: string;
  firstName?: string;
  lastName?: string;
  createdAt?: string;
}

export interface HistoryInput {
  lang: Lang;
  now: Date;
  account: HistoryAccount;
  /** Screening dell'account, gia' raccolti con `collectScreenings`. */
  screenings: SavedScreening[];
  visits: Visit[];
  supplements: Supplement[];
  notes: Note[];
}

/**
 * Screening da esportare: cloud + dispositivo, solo dell'account, una volta sola (vince il piu' recente).
 * Lo screening aperto ora usa lo stato in memoria, che puo' essere piu' nuovo di quello salvato.
 */
export function collectScreenings(
  sources: SavedScreening[],
  current: { id: string; state: NasciTaraState } | null,
  email: string | undefined,
): SavedScreening[] {
  const byId = new Map<string, SavedScreening>();
  for (const r of sources) {
    if (!belongsToEmail(r.state, email)) continue;
    const prev = byId.get(r.id);
    if (!prev || r.updatedAt > prev.updatedAt) byId.set(r.id, r);
  }
  if (current && belongsToEmail(current.state, email)) {
    const prev = byId.get(current.id);
    const stamp = new Date().toISOString();
    byId.set(current.id, { ...(prev ?? { id: current.id, createdAt: stamp }), updatedAt: prev?.updatedAt ?? stamp, state: current.state });
  }
  return [...byId.values()]
    .filter((r) => hasProgress(r.state))
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}

export interface ScanRow {
  id: string;
  date: string;
  /** Epoca all'esame in settimane decimali, se calcolabile. */
  ga: number | null;
  bpdMm: number | null;
  hcMm: number | null;
  acMm: number | null;
  flMm: number | null;
  /** Peso stimato (Hadlock 4) all'esame, se le misure lo permettono. */
  efw: number | null;
  pct: number | null;
  /** L'ecografia entra nella stima del peso di NasciTara. */
  usedForWeight: boolean;
  source: 'report' | 'manual' | '';
  reportName: string;
}

const num = (v: NumField): number | null => (v === '' || !Number.isFinite(Number(v)) ? null : Number(v));
const isBlank = (s: ScanState) => !s.date && [s.bpdMm, s.hcMm, s.acMm, s.flMm].every((v) => v === '');

function referenceGa(state: NasciTaraState): number | null {
  const w = Number(state.gaWeeks);
  const d = Number(state.gaDays || 0);
  return state.gaWeeks !== '' && isGaValid(w, d) ? toDecimalWeeks(w, d) : null;
}

/** Ecografie di uno screening in ordine di data, con epoca, peso stimato e percentile. */
export function scanRows(state: NasciTaraState): ScanRow[] {
  const refGa = referenceGa(state);
  const analysis = analyseState(state);
  const used = new Set(analysis?.points.map((p) => p.id) ?? []);
  return state.scans
    .filter((s) => !isBlank(s))
    .map((s): ScanRow => {
      let result: UltrasoundResult | null = analysis?.points.find((p) => p.id === s.id) ?? analysis?.excludedFromWeight.find((p) => p.id === s.id) ?? null;
      if (!result && refGa !== null) {
        result = analyseUltrasound({ id: s.id, date: s.date || null, bpdMm: num(s.bpdMm), hcMm: num(s.hcMm), acMm: num(s.acMm), flMm: num(s.flMm) }, state.referenceDate, refGa);
      }
      const ga = refGa !== null && s.date ? gaAtDate(s.date, state.referenceDate, refGa) : null;
      return {
        id: s.id,
        date: s.date,
        ga: ga !== null && Number.isFinite(ga) ? ga : null,
        bpdMm: num(s.bpdMm),
        hcMm: num(s.hcMm),
        acMm: num(s.acMm),
        flMm: num(s.flMm),
        efw: result ? Math.round(result.efw) : null,
        pct: result ? Math.round(result.pct) : null,
        usedForWeight: used.has(s.id),
        source: s.source ?? '',
        reportName: s.reportName ?? '',
      };
    })
    .sort((a, b) => (a.date || '9999').localeCompare(b.date || '9999'));
}

const pad = (n: number) => String(n).padStart(2, '0');
/** Data locale YYYY-MM-DD per i nomi dei file. */
export function stamp(now: Date): string {
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}
export const historyFilename = (now: Date, ext: 'pdf' | 'csv' | 'json') => `NasciTara-storico-${stamp(now)}.${ext}`;

function fmtDate(iso: string, lang: Lang, long = false): string {
  const d = parseISO(iso.slice(0, 10));
  if (!d) return iso || '—';
  return d.toLocaleDateString(localeOf(lang), { day: 'numeric', month: long ? 'long' : '2-digit', year: 'numeric', timeZone: 'UTC' });
}

const T = {
  it: {
    screening: 'Screening', date: 'Data ecografia', ga: 'Epoca (sett+gg)', efw: 'Peso stimato (g)', pct: 'Percentile', used: 'Usata nella stima',
    source: 'Origine', report: 'Referto', yes: 'sì', no: 'no', fromReport: 'foto del referto', manual: 'a mano',
  },
  en: {
    screening: 'Screening', date: 'Scan date', ga: 'GA (wk+d)', efw: 'Estimated weight (g)', pct: 'Percentile', used: 'Used in estimate',
    source: 'Source', report: 'Report', yes: 'yes', no: 'no', fromReport: 'report photo', manual: 'manual',
  },
} as const;

/** CSV delle ecografie di tutti gli screening. In italiano usa ";" e la virgola decimale, come vuole Excel. */
export function historyCsv(screenings: SavedScreening[], lang: Lang): string {
  const t = T[lang];
  const sep = lang === 'it' ? ';' : ',';
  const dec = (v: number | null) => (v === null ? '' : lang === 'it' ? String(v).replace('.', ',') : String(v));
  const cell = (v: string) => (v.includes(sep) || /["\n\r]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v);
  const lines = [[t.screening, t.date, t.ga, 'BPD (mm)', 'HC (mm)', 'AC (mm)', 'FL (mm)', t.efw, t.pct, t.used, t.source, t.report]];
  for (const r of screenings) {
    const label = r.createdAt.slice(0, 10);
    for (const s of scanRows(r.state)) {
      lines.push([
        label, s.date, s.ga === null ? '' : formatGA(s.ga), dec(s.bpdMm), dec(s.hcMm), dec(s.acMm), dec(s.flMm),
        dec(s.efw), dec(s.pct), s.usedForWeight ? t.yes : t.no,
        s.source === 'report' ? t.fromReport : s.source === 'manual' ? t.manual : '', s.reportName,
      ]);
    }
  }
  // BOM: senza, Excel apre il file come ANSI e rovina le lettere accentate.
  return '﻿' + lines.map((l) => l.map(cell).join(sep)).join('\r\n') + '\r\n';
}

/** Backup completo e leggibile da una macchina: dati originali piu' il riepilogo calcolato delle ecografie. */
export function historyJson(input: HistoryInput): string {
  const data = {
    app: 'NasciTara',
    exported_at: input.now.toISOString(),
    account: { email: input.account.email, first_name: input.account.firstName, last_name: input.account.lastName, created_at: input.account.createdAt },
    screenings: input.screenings.map((r) => ({ ...r, scan_summary: scanRows(r.state) })),
    visits: input.visits,
    supplements: input.supplements,
    notes: input.notes,
  };
  return JSON.stringify(data, null, 2);
}

/* ------------------------------------------------------------------ PDF */

const BRAND: [number, number, number] = [255, 57, 92];
const FILL: [number, number, number] = [255, 236, 239];
const INK: [number, number, number] = [51, 51, 51];
const MUTED: [number, number, number] = [120, 120, 120];

interface Doc {
  setFont(name: string, style?: string): void;
  setFontSize(size: number): void;
  setTextColor(r: number, g: number, b: number): void;
  setFillColor(r: number, g: number, b: number): void;
  setDrawColor(r: number, g: number, b: number): void;
  setLineWidth(w: number): void;
  text(text: string | string[], x: number, y: number, opts?: Record<string, unknown>): void;
  line(x1: number, y1: number, x2: number, y2: number): void;
  rect(x: number, y: number, w: number, h: number, style?: string): void;
  circle(x: number, y: number, r: number, style?: string): void;
  splitTextToSize(text: string, width: number): string[];
  addPage(): void;
  getNumberOfPages(): number;
  setPage(n: number): void;
  save(filename: string, options?: { returnPromise: boolean }): Promise<void>;
  output(type: 'arraybuffer'): ArrayBuffer;
}
type Ctor = new (opts?: Record<string, unknown>) => Doc;

async function jsPdf(): Promise<Ctor> {
  const g = window as unknown as { jspdf?: { jsPDF: Ctor }; jsPDF?: Ctor };
  if (g.jspdf?.jsPDF) return g.jspdf.jsPDF;
  if (g.jsPDF) return g.jsPDF;
  const mod = (await import('jspdf')) as unknown as { jsPDF: Ctor };
  return mod.jsPDF;
}

/** I font standard del PDF coprono solo il latino: emoji e simboli rari spariscono invece di diventare spazzatura. */
export function pdfSafe(s: string): string {
  return s
    .replace(/[‘’]/g, "'")
    .replace(/[“”]/g, '"')
    .replace(/[–—]/g, '-')
    .replace(/…/g, '...')
    .replace(/[^\u0009\u000A\u000D -~ -ÿ€]/gu, '')
    .replace(/[ \t]+\n/g, '\n');
}

const TAGS: Record<Lang, Record<Note['tag'], string>> = {
  it: { movimenti: 'Movimenti', sintomi: 'Sintomi', umore: 'Umore', medico: 'Per il medico' },
  en: { movimenti: 'Movements', sintomi: 'Symptoms', umore: 'Mood', medico: 'For the doctor' },
};

export async function buildHistoryPdf(input: HistoryInput): Promise<Doc> {
  const { lang, now } = input;
  const it = lang === 'it';
  const loc = localeOf(lang);
  const doc = new (await jsPdf())({ unit: 'mm', format: 'a4' });
  const M = 16;
  const W = 210;
  const BOTTOM = 282;
  let y = M;

  const font = (size: number, style: 'normal' | 'bold' = 'normal', color = INK) => {
    doc.setFont('helvetica', style);
    doc.setFontSize(size);
    doc.setTextColor(...color);
  };
  const ensure = (h: number) => {
    if (y + h > BOTTOM) {
      doc.addPage();
      y = M;
    }
  };
  const write = (text: string, x: number, opts?: Record<string, unknown>) => doc.text(pdfSafe(text), x, y, opts);
  const para = (text: string, size = 9, color = INK, x = M, width = W - 2 * M) => {
    font(size, 'normal', color);
    const lines = doc.splitTextToSize(pdfSafe(text), width);
    const lh = size * 0.42;
    for (const l of lines) {
      ensure(lh);
      doc.text(l, x, y);
      y += lh;
    }
  };
  const heading = (text: string) => {
    ensure(16);
    y += 4;
    font(13, 'bold');
    write(text, M);
    y += 2;
    doc.setDrawColor(...BRAND);
    doc.setLineWidth(0.5);
    doc.line(M, y, M + 14, y);
    y += 6;
  };
  const kv = (pairs: Array<[string, string]>) => {
    const colW = (W - 2 * M) / 2;
    for (let i = 0; i < pairs.length; i += 2) {
      ensure(10);
      pairs.slice(i, i + 2).forEach(([k, v], j) => {
        font(7.5, 'normal', MUTED);
        doc.text(pdfSafe(k.toUpperCase()), M + j * colW, y);
        font(10, 'normal');
        doc.text(pdfSafe(v), M + j * colW, y + 4.5);
      });
      y += 10;
    }
  };

  // ---------- intestazione ----------
  doc.setFillColor(...BRAND);
  doc.circle(M + 3, y + 1, 3, 'F');
  font(20, 'bold');
  write('NasciTara', M + 9, { baseline: 'middle' } as Record<string, unknown>);
  font(9, 'normal', MUTED);
  write(now.toLocaleDateString(loc, { day: 'numeric', month: 'long', year: 'numeric' }), W - M, { align: 'right', baseline: 'middle' });
  y += 12;
  font(16, 'bold');
  write(it ? 'Il tuo storico' : 'Your history', M);
  y += 6;
  const name = [input.account.firstName, input.account.lastName].filter(Boolean).join(' ');
  para([name, input.account.email].filter(Boolean).join(' · '), 9, MUTED);
  y += 2;
  const totalScans = input.screenings.reduce((s, r) => s + scanRows(r.state).length, 0);
  const count = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
  para(
    (it
      ? [count(input.screenings.length, 'screening', 'screening'), count(totalScans, 'ecografia', 'ecografie'), count(input.visits.length, 'visita', 'visite'), count(input.supplements.length, 'integratore', 'integratori'), count(input.notes.length, 'nota', 'note')]
      : [count(input.screenings.length, 'screening', 'screenings'), count(totalScans, 'scan', 'scans'), count(input.visits.length, 'visit', 'visits'), count(input.supplements.length, 'supplement', 'supplements'), count(input.notes.length, 'note', 'notes')]
    ).join(', ') + '.',
    9,
    MUTED,
  );

  // ---------- screening ed ecografie ----------
  const sexLabel = (s: NasciTaraState['babySex']) => (s === 'female' ? (it ? 'Femmina' : 'Girl') : s === 'male' ? (it ? 'Maschio' : 'Boy') : it ? 'Non indicato' : 'Not set');
  const measure = (a: NumField, b: NumField, ua: string, ub: string) => [a !== '' ? `${a} ${ua}` : '', b !== '' ? `${b} ${ub}` : ''].filter(Boolean).join(' · ') || '—';
  const g = (v: number | null) => (v === null ? '—' : v.toLocaleString(loc));
  let excludedNote = false;

  input.screenings.forEach((r, i) => {
    const s = r.state;
    const rows = scanRows(s);
    const analysis = analyseState(s);
    const refGa = referenceGa(s);
    const due = refGa !== null ? estimatedDueDate(s.referenceDate, refGa) : null;
    heading(input.screenings.length > 1 ? `${it ? 'Screening' : 'Screening'} ${i + 1} · ${it ? 'iniziato il' : 'started'} ${fmtDate(r.createdAt, lang, true)}` : it ? 'Gravidanza ed ecografie' : 'Pregnancy and scans');
    kv([
      [it ? 'Sesso' : 'Sex', sexLabel(s.babySex)],
      [it ? 'Parto previsto' : 'Due date', due ? due.toLocaleDateString(loc, { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' }) : '—'],
      [it ? 'Epoca di riferimento' : 'Reference age', refGa !== null ? `${formatGA(refGa)} ${it ? 'sett.' : 'wk'} ${it ? 'al' : 'on'} ${fmtDate(s.referenceDate, lang)}` : '—'],
      [it ? 'Ultimo aggiornamento' : 'Last updated', fmtDate(r.updatedAt, lang, true)],
      [it ? 'Mamma: altezza e peso pre-gravidanza' : 'Mum: height, pre-pregnancy weight', measure(s.parents.motherHeightCm, s.parents.motherWeightKg, 'cm', 'kg')],
      [it ? 'Papà: altezza e peso' : 'Dad: height and weight', measure(s.parents.fatherHeightCm, s.parents.fatherWeightKg, 'cm', 'kg')],
    ]);
    if (analysis) {
      ensure(22);
      doc.setFillColor(...FILL);
      doc.rect(M, y - 1, W - 2 * M, 17, 'F');
      const cells: Array<[string, string]> = [
        [it ? `Stima a ${formatGA(analysis.ga)} sett.` : `Estimate at ${formatGA(analysis.ga)} wk`, `${Math.round(analysis.now.efw).toLocaleString(loc)} g`],
        [it ? 'Percentile' : 'Percentile', String(Math.round(analysis.now.pct))],
        [it ? 'Lunghezza stimata' : 'Estimated length', `${analysis.lengthNow.cm.toFixed(1)} cm`],
        [it ? 'Proiezione a 40 sett.' : 'Projection at 40 wk', `${(analysis.term.efw / 1000).toFixed(2)} kg · ${analysis.lengthTerm.cm.toFixed(0)} cm`],
      ];
      const cw = (W - 2 * M) / cells.length;
      cells.forEach(([k, v], j) => {
        font(7.5, 'normal', MUTED);
        doc.text(pdfSafe(k), M + 3 + j * cw, y + 4);
        font(12, 'bold');
        doc.text(pdfSafe(v), M + 3 + j * cw, y + 11.5);
      });
      y += 22;
    }

    // tabella ecografie
    ensure(14);
    font(10.5, 'bold');
    write(it ? `Ecografie (${rows.length})` : `Scans (${rows.length})`, M);
    y += 5;
    if (rows.length === 0) {
      para(it ? 'Nessuna ecografia inserita.' : 'No scans entered.', 9, MUTED);
      return;
    }
    const cols: Array<[string, number, 'left' | 'right']> = [
      [it ? 'Data' : 'Date', M, 'left'],
      [it ? 'Epoca' : 'GA', M + 26, 'left'],
      ['BPD', M + 54, 'right'],
      ['HC', M + 70, 'right'],
      ['AC', M + 86, 'right'],
      ['FL', M + 102, 'right'],
      [it ? 'Peso stimato' : 'Est. weight', M + 130, 'right'],
      ['Pct', M + 144, 'right'],
      [it ? 'Origine' : 'Source', M + 150, 'left'],
    ];
    const header = () => {
      doc.setFillColor(245, 245, 245);
      doc.rect(M, y - 3.6, W - 2 * M, 5.4, 'F');
      font(7.5, 'bold', MUTED);
      for (const [label, x, align] of cols) doc.text(pdfSafe(label), x, y, { align });
      y += 5.5;
    };
    header();
    for (const row of rows) {
      if (y + 5 > BOTTOM) {
        doc.addPage();
        y = M;
        header();
      }
      font(8.5, 'normal');
      const mm = (v: number | null) => (v === null ? '—' : String(v));
      const cells = [
        row.date ? fmtDate(row.date, lang) : '—',
        row.ga !== null ? `${formatGA(row.ga)} ${it ? 'sett.' : 'wk'}` : '—',
        mm(row.bpdMm), mm(row.hcMm), mm(row.acMm), mm(row.flMm),
        row.efw !== null ? `${g(row.efw)} g${row.usedForWeight ? '' : ' *'}` : '—',
        row.pct !== null ? String(row.pct) : '—',
        row.source === 'report' ? (it ? 'Referto' : 'Report') : row.source === 'manual' ? (it ? 'A mano' : 'Manual') : '',
      ];
      if (row.efw !== null && !row.usedForWeight) excludedNote = true;
      cells.forEach((c, j) => doc.text(pdfSafe(c), cols[j][1], y, { align: cols[j][2] }));
      doc.setDrawColor(235, 235, 235);
      doc.setLineWidth(0.2);
      doc.line(M, y + 1.8, W - M, y + 1.8);
      y += 5.5;
    }
    font(7.5, 'normal', MUTED);
    ensure(5);
    write(it ? 'Misure in mm. Peso stimato con Hadlock a 4 parametri; percentile sulla curva Hadlock 1991.' : 'Measurements in mm. Weight estimated with 4-parameter Hadlock; percentile on the Hadlock 1991 curve.', M);
    y += 4;
  });
  if (input.screenings.length === 0) {
    heading(it ? 'Gravidanza ed ecografie' : 'Pregnancy and scans');
    para(it ? 'Nessuno screening salvato.' : 'No saved screenings.', 9, MUTED);
  }
  if (excludedNote) {
    para(it ? '* Ecografia non usata nella stima di NasciTara: alcune misure sono impossibili o incoerenti con le altre.' : '* Scan not used in the NasciTara estimate: some measurements are impossible or inconsistent.', 7.5, MUTED);
  }

  // ---------- visite ----------
  heading(it ? `Visite (${input.visits.length})` : `Visits (${input.visits.length})`);
  if (input.visits.length === 0) para(it ? 'Nessuna visita.' : 'No visits.', 9, MUTED);
  for (const v of [...input.visits].sort((a, b) => (a.visit_date + a.visit_time).localeCompare(b.visit_date + b.visit_time))) {
    ensure(10);
    font(9.5, 'bold');
    write(`${fmtDate(v.visit_date, lang)} · ${v.visit_time.slice(0, 5)}  ${v.kind}`, M);
    y += 4.5;
    const extra = [v.place, v.notes].filter(Boolean).join(' · ');
    if (extra) para(extra, 8.5, MUTED);
    y += 1.5;
  }

  // ---------- integratori ----------
  heading(it ? `Integratori (${input.supplements.length})` : `Supplements (${input.supplements.length})`);
  if (input.supplements.length === 0) para(it ? 'Nessun integratore.' : 'No supplements.', 9, MUTED);
  for (const s of input.supplements) {
    ensure(10);
    font(9.5, 'bold');
    write(s.name, M);
    y += 4.5;
    const period = `${fmtDate(s.start_date, lang)} - ${s.end_date ? fmtDate(s.end_date, lang) : it ? 'in corso' : 'ongoing'}`;
    const who = s.source === 'doctor' ? (it ? 'indicato dal medico' : 'prescribed by the doctor') : it ? 'suggerito da NasciTara' : 'suggested by NasciTara';
    para([s.dose, s.times.join(', '), period, who].filter(Boolean).join(' · '), 8.5, MUTED);
    y += 1.5;
  }

  // ---------- note ----------
  heading(it ? `Note (${input.notes.length})` : `Notes (${input.notes.length})`);
  if (input.notes.length === 0) para(it ? 'Nessuna nota.' : 'No notes.', 9, MUTED);
  for (const n of [...input.notes].sort((a, b) => a.created_at.localeCompare(b.created_at))) {
    ensure(10);
    font(8, 'bold', MUTED);
    write([fmtDate(n.created_at, lang), TAGS[lang][n.tag] ?? n.tag, n.ga_label].filter(Boolean).join(' · ').toUpperCase(), M);
    y += 4;
    para(n.body, 9.5);
    y += 2;
  }

  // ---------- chiusura ----------
  y += 4;
  para(
    it
      ? 'Le stime di NasciTara sono indicative e non sostituiscono il parere del medico o dell’ostetrica.'
      : 'NasciTara estimates are indicative and do not replace the advice of your doctor or midwife.',
    7.5,
    MUTED,
  );
  const pages = doc.getNumberOfPages();
  for (let p = 1; p <= pages; p++) {
    doc.setPage(p);
    font(7.5, 'normal', MUTED);
    doc.text(`NasciTara · ${p}/${pages}`, W - M, 292, { align: 'right' });
  }
  return doc;
}

/* ------------------------------------------------------------------ download */

function download(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1500);
}

export type HistoryFormat = 'pdf' | 'csv' | 'json';

/** Genera e scarica lo storico nel formato scelto. Restituisce il nome del file. */
export async function downloadHistory(format: HistoryFormat, input: HistoryInput): Promise<string> {
  const filename = historyFilename(input.now, format);
  if (format === 'pdf') {
    const doc = await buildHistoryPdf(input);
    await doc.save(filename, { returnPromise: true });
  } else if (format === 'csv') {
    download(new Blob([historyCsv(input.screenings, input.lang)], { type: 'text/csv;charset=utf-8' }), filename);
  } else {
    download(new Blob([historyJson(input)], { type: 'application/json' }), filename);
  }
  return filename;
}
