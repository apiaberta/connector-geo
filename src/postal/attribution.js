export const SOURCE_INE = 'INE-BNM'
export const SOURCE_OSM = 'OSM'
export const SOURCE_DGT = 'DGT-CAOP2025'

export const ATTRIBUTION_DGT = 'Fonte: Direção-Geral do Território (DGT), CAOP 2025, CC BY 4.0. Alterações: campos em inglês snake_case; geometria omitida por defeito.'
export const ATTRIBUTION_INE = 'Fonte: Instituto Nacional de Estatística, I.P. (Base Nacional de Moradas), CC BY.'
export const ATTRIBUTION_OSM = '© OpenStreetMap contributors (ODbL).'

export const ATTRIBUTION = [ATTRIBUTION_DGT, ATTRIBUTION_INE, ATTRIBUTION_OSM].join(' ')

export const CP7_COVERAGE = 'partial'

export const CP7_COVERAGE_NOTE = 'CP7 is included only where INE BNM or OpenStreetMap provide a postcode. CTT data is not used in this phase.'

export function postalEnvelope(extra = {}, sources = [SOURCE_INE, SOURCE_OSM, SOURCE_DGT]) {
    return {
        sources,
        cp7_coverage: CP7_COVERAGE,
        cp7_coverage_note: CP7_COVERAGE_NOTE,
        attribution: ATTRIBUTION,
        ...extra
    }
}
