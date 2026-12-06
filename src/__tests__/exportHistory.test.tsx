import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';

vi.mock('../lib/supabaseClient', () => ({ supabase: null, isSupabaseConfigured: () => false }));

import { NasciTaraProvider, demoState, emptyScan, rollToToday, type NasciTaraState } from '../state/NasciTaraStore';
import { estimatedDueDate, toDecimalWeeks } from '../lib/gestationalAge';
import { AccountProvider } from '../state/AccountContext';
import { MammaProvider } from '../state/MammaStore';
import { FeedbackProvider } from '../ui/feedback';
import { PrivateArea } from '../screens/PrivateArea';
import { buildHistoryPdf, collectScreenings, historyCsv, historyFilename, historyJson, pdfSafe, scanRows, type HistoryInput } from '../lib/exportHistory';
import type { SavedScreening } from '../lib/screeningStorage';
import type { Note, Supplement, Visit } from '../lib/mamma';

const EMAIL = 'mamma@example.com';
const mine = (over: Partial<NasciTaraState> = {}): NasciTaraState => ({ ...demoState(), lang: 'it', email: EMAIL, completed: true, ...over });
const rec = (id: string, state: NasciTaraState, updatedAt: string, createdAt = '2026-03-01T10:00:00.000Z'): SavedScreening => ({ id, createdAt, updatedAt, state });

const visit: Visit = { id: 'v1', kind: 'Ecografia morfologica', visit_date: '2026-06-10', visit_time: '09:30', place: 'Ospedale', notes: 'Portare referti', remind: true };
const supplement: Supplement = { id: 's1', name: 'Acido folico', source: 'doctor', dose: '400 mcg', times: ['08:00'], start_date: '2026-03-01', end_date: null, leaflet_quote: '', remind: false };
const note: Note = { id: 'n1', tag: 'movimenti', body: 'Primi calci 🥰 stanotte', ga_label: '20+3', created_at: '2026-07-01T21:00:00.000Z' };

afterEach(cleanup);
const read = (b: Blob) => new Promise<string>((ok) => { const r = new FileReader(); r.onload = () => ok(String(r.result)); r.readAsText(b); });

describe('datazione dopo le 42+6 (bimba gia nata)', () => {
  it('l’epoca si ferma al limite senza spostare la data del parto né le epoche delle ecografie', () => {
    const start = { ...mine(), gaWeeks: 40 as const, gaDays: 0 as const, referenceDate: '2026-10-01' };
    const due = (s: NasciTaraState) => estimatedDueDate(s.referenceDate, toDecimalWeeks(Number(s.gaWeeks), Number(s.gaDays)))?.toISOString();
    const once = rollToToday(start, '2026-12-06');
    expect(once).toMatchObject({ gaWeeks: 42, gaDays: 6, referenceDate: '2026-10-21' });
    expect(due(once)).toBe(due(start));
    expect(rollToToday(once, '2027-01-15')).toBe(once);
    const days = (s: NasciTaraState) => scanRows(s).map((r) => Math.round((r.ga ?? 0) * 7));
    expect(days(once)).toEqual(days(start));
    expect(rollToToday(start, '2026-10-08')).toMatchObject({ gaWeeks: 41, gaDays: 0, referenceDate: '2026-10-08' });
  });
});

describe('collectScreenings', () => {
  it('tiene solo gli screening dell’account, una volta sola, il più recente; quello aperto usa lo stato in memoria', () => {
    const oldCopy = rec('a', mine({ babySex: '' }), '2026-05-01T00:00:00.000Z');
    const newCopy = rec('a', mine({ babySex: 'female' }), '2026-06-01T00:00:00.000Z');
    const other = rec('b', { ...mine(), email: 'altra@example.com' }, '2026-07-01T00:00:00.000Z');
    const empty = rec('c', mine({ completed: false, scans: [emptyScan()] }), '2026-07-02T00:00:00.000Z');
    const current = rec('d', mine(), '2026-04-01T00:00:00.000Z');
    const live = mine({ babySex: 'male' });
    const list = collectScreenings([oldCopy, other, newCopy, empty, current], { id: 'd', state: live }, EMAIL.toUpperCase());
    expect(list.map((r) => r.id)).toEqual(['a', 'd']);
    expect(list[0].state.babySex).toBe('female');
    expect(list[1].state).toBe(live);
    expect(collectScreenings([newCopy], null, undefined)).toEqual([]);
  });
});

describe('scanRows', () => {
  it('ecografie in ordine di data con epoca, peso stimato e percentile; righe vuote escluse, incomplete senza peso', () => {
    const s = mine();
    const partial = { ...emptyScan('2026-01-05'), acMm: 100 as const, source: 'manual' as const };
    const rows = scanRows({ ...s, scans: [s.scans[2], emptyScan(''), partial, s.scans[0], s.scans[1]] });
    expect(rows).toHaveLength(4);
    expect(rows.map((r) => r.date)).toEqual([...rows.map((r) => r.date)].sort());
    const complete = rows.filter((r) => r.efw !== null);
    expect(complete).toHaveLength(3);
    for (const r of complete) {
      expect(r.usedForWeight).toBe(true);
      expect(r.pct).toBeGreaterThanOrEqual(0);
      expect(r.pct).toBeLessThanOrEqual(100);
      expect(r.ga).toBeGreaterThan(12);
    }
    // Il peso cresce con l'epoca.
    expect(complete[0].efw!).toBeLessThan(complete[1].efw!);
    expect(complete[1].efw!).toBeLessThan(complete[2].efw!);
    const p = rows.find((r) => r.id === partial.id)!;
    expect(p).toMatchObject({ efw: null, pct: null, usedForWeight: false, acMm: 100, hcMm: null, source: 'manual' });
  });

  it('senza epoca valida elenca comunque le misure', () => {
    const rows = scanRows(mine({ gaWeeks: '', gaDays: '' }));
    expect(rows).toHaveLength(3);
    expect(rows.every((r) => r.ga === null && r.efw === null && r.acMm !== null)).toBe(true);
  });
});

const input = (over: Partial<HistoryInput> = {}): HistoryInput => ({
  lang: 'it',
  now: new Date(2026, 11, 6, 10),
  account: { email: EMAIL, firstName: 'Giulia', lastName: 'Rossi' },
  screenings: [rec('a', mine({ scans: mine().scans.map((s, i) => (i === 0 ? { ...s, source: 'report' as const, reportName: 'referto; "morfo".jpg' } : s)) }), '2026-06-01T00:00:00.000Z')],
  visits: [visit],
  supplements: [supplement],
  notes: [note],
  ...over,
});

describe('CSV per Excel', () => {
  it('BOM, punto e virgola, virgola decimale, una riga per ecografia, celle con separatori tra virgolette', () => {
    const csv = historyCsv(input().screenings, 'it');
    expect(csv.startsWith('﻿')).toBe(true);
    const lines = csv.slice(1).trim().split('\r\n');
    expect(lines).toHaveLength(4);
    expect(lines[0]).toBe('Screening;Data ecografia;Epoca (sett+gg);BPD (mm);HC (mm);AC (mm);FL (mm);Peso stimato (g);Percentile;Usata nella stima;Origine;Referto');
    expect(lines[1]).toContain(';47;176;152;31;');
    expect(lines[1]).toContain(';sì;foto del referto;"referto; ""morfo"".jpg"');
    expect(lines[1].startsWith('2026-03-01;')).toBe(true);
    const decimals = historyCsv([rec('x', mine({ scans: [{ ...mine().scans[0], flMm: 31.5 }] }), '2026-06-01T00:00:00.000Z')], 'it');
    expect(decimals).toContain(';31,5;');
    expect(historyCsv(input().screenings, 'en').split('\r\n')[0]).toContain('Scan date,GA (wk+d),BPD (mm)');
  });
});

describe('JSON completo', () => {
  it('contiene account, screening con riepilogo delle ecografie, visite, integratori e note', () => {
    const data = JSON.parse(historyJson(input()));
    expect(data).toMatchObject({ app: 'NasciTara', account: { email: EMAIL, first_name: 'Giulia' }, visits: [visit], supplements: [supplement], notes: [note] });
    expect(data.screenings).toHaveLength(1);
    expect(data.screenings[0].state.scans).toHaveLength(3);
    expect(data.screenings[0].scan_summary).toHaveLength(3);
    expect(data.screenings[0].scan_summary[0]).toHaveProperty('efw');
  });
});

describe('PDF', () => {
  it('nome file con la data; i caratteri che i font PDF non hanno vengono tolti', () => {
    expect(historyFilename(new Date(2026, 11, 6), 'pdf')).toBe('NasciTara-storico-2026-12-06.pdf');
    expect(pdfSafe('Primi calci 🥰 – “ok” però…')).toBe("Primi calci  - \"ok\" però...");
  });

  it('genera il documento con ecografie, visite, integratori e note', async () => {
    const doc = await buildHistoryPdf(input());
    const text = new TextDecoder('latin1').decode(doc.output('arraybuffer'));
    expect(text.startsWith('%PDF')).toBe(true);
    for (const s of ['Il tuo storico', 'Ecografie \\(3\\)', 'Ecografia morfologica', 'Acido folico', 'Primi calci', 'Giulia Rossi']) expect(text).toContain(s);
    expect(text).not.toContain('🥰');
  });

  it('regge molti dati su più pagine e lo storico vuoto', async () => {
    const many = mine({ scans: Array.from({ length: 70 }, (_, i) => ({ ...mine().scans[i % 3], id: `s${i}` })) });
    const doc = await buildHistoryPdf(input({ screenings: [rec('m', many, '2026-06-01T00:00:00.000Z')], notes: Array.from({ length: 40 }, (_, i) => ({ ...note, id: `n${i}` })) }));
    expect(doc.getNumberOfPages()).toBeGreaterThan(2);
    const empty = await buildHistoryPdf(input({ screenings: [], visits: [], supplements: [], notes: [] }));
    expect(new TextDecoder('latin1').decode(empty.output('arraybuffer'))).toContain('Nessuno screening salvato.');
  });
});

describe('Area riservata › Esporta lo storico', () => {
  let blobs: Blob[];
  beforeEach(() => {
    blobs = [];
    sessionStorage.setItem('nascitara.preview-user', JSON.stringify({ id: '00000000-0000-4000-8000-000000000000', email: EMAIL, email_confirmed_at: '2026-01-01', user_metadata: { first_name: 'Giulia' }, app_metadata: {}, aud: 'preview', created_at: '2026-01-01' }));
    URL.createObjectURL = vi.fn((b: Blob) => { blobs.push(b); return 'blob:x'; });
    URL.revokeObjectURL = vi.fn();
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
  });
  afterEach(() => {
    sessionStorage.clear();
    vi.restoreAllMocks();
  });

  it('apre il pannello dai dati del bebe e dalla privacy e scarica il CSV delle ecografie', async () => {
    render(
      <FeedbackProvider>
        <NasciTaraProvider initial={mine()}>
          <AccountProvider>
            <MammaProvider><PrivateArea onBack={() => {}} onPrivacy={() => {}} onScans={() => {}} onJourney={() => {}} /></MammaProvider>
          </AccountProvider>
        </NasciTaraProvider>
      </FeedbackProvider>,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Esporta' }));
    const dialog = (await screen.findByRole('heading', { name: 'Esporta il tuo storico' })).closest('dialog') as HTMLElement;
    expect(within(dialog).getByText(/1 screening · 3 ecografie/)).toBeInTheDocument();
    for (const name of [/PDF da leggere o stampare/, /Ecografie per Excel/, /Copia completa \(JSON\)/]) expect(within(dialog).getByRole('button', { name })).toBeEnabled();
    fireEvent.click(within(dialog).getByRole('button', { name: /Ecografie per Excel/ }));
    await waitFor(() => expect(blobs).toHaveLength(1));
    const csv = await read(blobs[0]);
    expect(csv.trim().split('\r\n')).toHaveLength(4);
    expect(await screen.findByText(/Scaricato: NasciTara-storico-\d{4}-\d{2}-\d{2}\.csv/)).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /Scarica i tuoi dati/ }));
    const again = (await screen.findByRole('heading', { name: 'Esporta il tuo storico' })).closest('dialog') as HTMLElement;
    fireEvent.click(within(again).getByRole('button', { name: /Copia completa/ }));
    await waitFor(() => expect(blobs).toHaveLength(2));
    expect(JSON.parse(await read(blobs[1])).screenings[0].scan_summary).toHaveLength(3);
  });
});
