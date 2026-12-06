import { analysePregnancy, type AnalysisResult } from './analysis';
import { isGaValid } from './gestationalAge';
import type { NasciTaraState, NumField } from '../state/NasciTaraStore';

function n(v: NumField): number | null {
  return v === '' || !Number.isFinite(Number(v)) ? null : Number(v);
}

/** Analisi di uno screening salvato: la stessa che l'app mostra quando lo screening e' aperto. */
export function analyseState(state: NasciTaraState): AnalysisResult | null {
  if (!isGaValid(Number(state.gaWeeks), Number(state.gaDays || 0))) return null;
  const p = state.parents;
  return analysePregnancy({
    gaWeeks: Number(state.gaWeeks),
    gaDays: Number(state.gaDays) || 0,
    referenceDate: state.referenceDate,
    parents: {
      motherHeightCm: n(p.motherHeightCm),
      motherWeightKg: n(p.motherWeightKg),
      motherAgeYears: n(p.motherAgeYears),
      fatherHeightCm: n(p.fatherHeightCm),
      fatherWeightKg: n(p.fatherWeightKg),
      fatherAgeYears: n(p.fatherAgeYears),
    },
    nasciTaraParents: {
      pesoPreGravidanzaMamma: n(p.motherWeightKg),
      pesoMammaOsservazione: n(p.motherObservationWeightKg),
      altezzaMamma: n(p.motherHeightCm),
      pesoPapa: n(p.fatherWeightKg),
      altezzaPapa: n(p.fatherHeightCm),
      etaMamma: n(p.motherAgeYears),
      etaPapa: n(p.fatherAgeYears),
    },
    ultrasounds: state.scans.map((s) => ({
      id: s.id,
      pesoMammaOsservazione: n(s.pesoMammaOsservazione),
      date: s.date || null,
      hcMm: n(s.hcMm),
      acMm: n(s.acMm),
      flMm: n(s.flMm),
      bpdMm: n(s.bpdMm),
    })),
  });
}
