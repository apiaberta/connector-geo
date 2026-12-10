import { foldName } from '../dicofre.js'

/** Longer CTT / INE tokens first so ESTR wins over EST. */
const STREET_TOKENS = [
    ['TRANSV', 'Transversal'],
    ['ESCNH', 'Escadinhas'],
    ['CCNH', 'Calçadinha'],
    ['LOTEAM', 'Loteamento'],
    ['PROLNG', 'Prolongamento'],
    ['COMEND', 'Comendador'],
    ['PRESID', 'Presidente'],
    ['ARRM', 'Arruamento'],
    ['ESTR', 'Estrada'],
    ['MONS', 'Monsenhor'],
    ['CMDT', 'Comandante'],
    ['BRIG', 'Brigadeiro'],
    ['SARG', 'Sargento'],
    ['VISC', 'Visconde'],
    ['ACSS', 'Acesso'],
    ['ALDT', 'Aldeamento'],
    ['EST', 'Estrada'],
    ['ESC', 'Escadas'],
    ['CAM', 'Caminho'],
    ['URB', 'Urbanização'],
    ['PCT', 'Praceta'],
    ['QTA', 'Quinta'],
    ['ROT', 'Rotunda'],
    ['LOT', 'Loteamento'],
    ['PAT', 'Pátio'],
    ['PTO', 'Pátio'],
    ['JRD', 'Jardim'],
    ['CSL', 'Casal'],
    ['ALF', 'Alferes'],
    ['ALM', 'Almirante'],
    ['ARQ', 'Arquiteto'],
    ['CAP', 'Capitão'],
    ['COR', 'Coronel'],
    ['ENG', 'Engenheiro'],
    ['GEN', 'General'],
    ['INF', 'Infante'],
    ['PROF', 'Professor'],
    ['TEN', 'Tenente'],
    ['SIT', 'Sítio'],
    ['AV', 'Avenida'],
    ['AZ', 'Azinhaga'],
    ['BR', 'Bairro'],
    ['BC', 'Beco'],
    ['CC', 'Calçada'],
    ['CS', 'Casa'],
    ['CJ', 'Conjunto'],
    ['JD', 'Jardim'],
    ['LG', 'Largo'],
    ['PC', 'Praça'],
    ['PQ', 'Parque'],
    ['TV', 'Travessa'],
    ['VL', 'Vila'],
    ['ZN', 'Zona'],
    ['AL', 'Alameda'],
    ['EN', 'Estrada Nacional'],
    ['DR', 'Doutor'],
    ['SR', 'Senhor'],
    ['R', 'Rua'],
    ['D', 'Dom']
]

const TOKEN_MAP = new Map(STREET_TOKENS.map(([k, v]) => [k, v]))

export function foldText(value) {
    return foldName(value)
        .replace(/[^a-z0-9]+/g, ' ')
        .trim()
}

export function normalizeCp7(raw) {
    if (raw == null || raw === '') return null
    const digits = String(raw).replace(/\D/g, '')
    if (digits.length === 7) return `${digits.slice(0, 4)}-${digits.slice(4)}`
    return null
}

export function normalizeCp4(raw) {
    const cp7 = normalizeCp7(raw)
    if (cp7) return cp7.slice(0, 4)
    const digits = String(raw || '').replace(/\D/g, '')
    if (digits.length >= 4) return digits.slice(0, 4)
    return null
}

const PARTICLES = new Set(['de', 'da', 'do', 'das', 'dos', 'e'])

function titleWord(token) {
    const lower = token.toLowerCase()
    if (PARTICLES.has(lower)) return lower
    return token.charAt(0).toUpperCase() + token.slice(1).toLowerCase()
}

function expandToken(token) {
    const trimmed = token.replace(/\./g, '')
    if (!trimmed) return ''
    const key = trimmed.toUpperCase()
    if (TOKEN_MAP.has(key)) return TOKEN_MAP.get(key)
    if (trimmed === trimmed.toUpperCase() && /[A-ZÁÉÍÓÚÃÕ]/.test(trimmed)) {
        return titleWord(trimmed)
    }
    return token
}

export function normalizeStreet(raw) {
    if (raw == null) return null
    const text = String(raw).replace(/\s+/g, ' ').trim()
    if (!text) return null
    const parts = text.split(' ').map(expandToken).filter(Boolean)
    if (!parts.length) return null
    const out = parts.join(' ')
    return out.charAt(0).toUpperCase() + out.slice(1)
}

export function streetNorm(raw) {
    const pretty = normalizeStreet(raw)
    return pretty ? foldText(pretty) : null
}

export function haversineMeters(lon1, lat1, lon2, lat2) {
    const toRad = (d) => d * Math.PI / 180
    const R = 6_371_000
    const dLat = toRad(lat2 - lat1)
    const dLon = toRad(lon2 - lon1)
    const a = Math.sin(dLat / 2) ** 2
        + Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) ** 2
    return 2 * R * Math.asin(Math.min(1, Math.sqrt(a)))
}

export function parsePoint(lon, lat) {
    const x = Number(lon)
    const y = Number(lat)
    if (!Number.isFinite(x) || !Number.isFinite(y)) return null
    if (Math.abs(y) > 90 || Math.abs(x) > 180) return null
    return { type: 'Point', coordinates: [x, y] }
}

/** GML pos: prefer lat,lon for EPSG:4258; detect swapped GeoJSON order. */
export function parseGmlPos(text) {
    const parts = String(text || '').trim().split(/[\s,]+/).map(Number)
    if (parts.length < 2 || parts.some(n => !Number.isFinite(n))) return null
    const [a, b] = parts
    const aLooksLat = a >= 32 && a <= 43
    const bLooksLon = b >= -32 && b <= -5
    const aLooksLon = a >= -32 && a <= -5
    const bLooksLat = b >= 32 && b <= 43
    if (aLooksLon && bLooksLat) return parsePoint(a, b)
    if (aLooksLat && bLooksLon) return parsePoint(b, a)
    if (Math.abs(a) <= 90 && Math.abs(b) <= 180 && Math.abs(a) > Math.abs(b)) {
        return parsePoint(b, a)
    }
    return parsePoint(a, b)
}

export function pageParams(query = {}, { defaultLimit = 20, maxLimit = 100 } = {}) {
    const page = Math.max(1, parseInt(query.page, 10) || 1)
    const limit = Math.min(maxLimit, Math.max(1, parseInt(query.limit, 10) || defaultLimit))
    return { page, limit, skip: (page - 1) * limit }
}
