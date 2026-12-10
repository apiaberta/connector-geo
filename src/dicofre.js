/** INE/DICOFRE helpers: parish=6 digits, municipality=first 4, district=first 2. */

export function padCode(value, width) {
    if (value == null || value === '') return null
    const digits = String(value).replace(/\D/g, '')
    if (!digits) return null
    return digits.padStart(width, '0')
}

export function parishCode(value) {
    const code = padCode(value, 6)
    return code && code.length >= 6 ? code.slice(-6) : code
}

export function municipalityCode(value) {
    const code = padCode(value, 4)
    if (!code) return null
    if (code.length >= 6) return code.slice(0, 4)
    return code.padStart(4, '0')
}

export function districtCode(value) {
    const code = padCode(value, 2)
    if (!code) return null
    if (code.length >= 2) return code.slice(0, 2)
    return code.padStart(2, '0')
}

export function codesFromDicofre(value) {
    const code = parishCode(value)
    if (!code) {
        return { codigoine: null, municipality_code: null, district_code: null }
    }
    return {
        codigoine: code.length >= 6 ? code : null,
        municipality_code: municipalityCode(code),
        district_code: districtCode(code)
    }
}

export function foldName(value) {
    return String(value || '')
        .toLowerCase()
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .replace(/\s+/g, ' ')
        .replace(/\s+\)/g, ')')
        .replace(/\(\s+/g, '(')
        .trim()
}

export function escapeRegex(value) {
    return String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

/** Base-letter classes so an anchored regex is accent-insensitive (Fundão ~= fundao). */
const BASE_LETTER_CLASS = {
    a: 'aáàâãäåāăą',
    e: 'eéèêëēėęě',
    i: 'iíìîïīįı',
    o: 'oóòôõöøōő',
    u: 'uúùûüūůű',
    c: 'cçćč',
    n: 'nñńň',
    y: 'yýÿ'
}

/**
 * Exact name match: case-insensitive, accent-insensitive, user input escaped.
 * "Porto" does not match "Porto de Mós"; "fundao" matches "Fundão".
 */
export function exactNameRegex(value) {
    const folded = foldName(value)
    if (!folded) return /^$/
    let pattern = ''
    for (const ch of folded) {
        if (ch === ' ') {
            pattern += '\\s+'
            continue
        }
        const group = BASE_LETTER_CLASS[ch]
        pattern += group ? `[${group}]` : escapeRegex(ch)
    }
    return new RegExp(`^${pattern}$`, 'i')
}

/**
 * geoapi.pt GET /freguesias is "Parish (Municipality)". Municipality names can
 * themselves contain parentheses ("Cabouco (Lagoa (Açores))"). Prefer the
 * longest known municipality suffix; otherwise split on the last balanced pair.
 */
export function splitParishLabel(raw, knownMunicipalities = []) {
    const text = String(raw || '').trim()
    if (!text) return null

    const known = [...new Set((knownMunicipalities || []).filter(Boolean))]
        .sort((a, b) => b.length - a.length)
    const folded = foldName(text)
    for (const name of known) {
        const foldedSuffix = foldName(` (${name})`)
        if (!folded.endsWith(foldedSuffix)) continue
        const re = new RegExp(`\\s+\\(${escapeRegex(name)}\\)\\s*$`, 'i')
        const match = text.match(re)
        if (match) {
            return { name: text.slice(0, match.index).trim(), municipality: name }
        }
    }

    return splitBalancedParishLabel(text)
}

export function splitBalancedParishLabel(text) {
    const value = String(text || '').trim()
    if (!value.endsWith(')')) return { name: value, municipality: null }
    let depth = 0
    for (let i = value.length - 1; i >= 0; i--) {
        const ch = value[i]
        if (ch === ')') depth++
        else if (ch === '(') {
            depth--
            if (depth === 0) {
                const name = value.slice(0, i).trim()
                const municipality = value.slice(i + 1, value.length - 1).trim()
                if (!name || !municipality) return { name: value, municipality: null }
                return { name, municipality }
            }
        }
    }
    return { name: value, municipality: null }
}

export function parishLabelKey(name, municipality) {
    if (municipality == null || municipality === '') return foldName(name)
    return foldName(`${name} (${municipality})`)
}

export function parishNameMuniKey(name, municipality) {
    return `${foldName(name)}|${foldName(municipality)}`
}

/** Stable identity: folded parish name + municipality INE code, else folded municipality name. */
export function parishStableKey(name, municipality, municipalityCodeValue) {
    const n = foldName(name)
    const muni = municipalityCode(municipalityCodeValue) || foldName(municipality)
    if (!n || !muni) return null
    return `${n}|${muni}`
}

export function stampParishIdentity(doc) {
    if (!doc) return doc
    doc.name_norm = foldName(doc.name)
    doc.municipality_norm = foldName(doc.municipality)
    doc.parish_key = parishStableKey(doc.name, doc.municipality, doc.municipality_code)
    return doc
}

export function parishKeepKeys(docs = []) {
    const labels = new Set()
    const nameMuni = new Set()
    const codes = new Set()
    const exact = new Set()
    for (const doc of docs) {
        if (!doc) continue
        if (doc.codigoine) codes.add(doc.codigoine)
        if (doc.name && doc.municipality) {
            labels.add(parishLabelKey(doc.name, doc.municipality))
            nameMuni.add(parishNameMuniKey(doc.name, doc.municipality))
        }
        if (doc.name) labels.add(foldName(doc.name))
        exact.add(`${doc.name}\0${doc.municipality ?? ''}`)
    }
    return { labels, nameMuni, codes, exact }
}

/** Old "Parish (Municipality)" rows or case/spacing variants of the same parish. */
export function isLegacyParishDuplicate(row, keep) {
    if (!row || !keep) return false
    if (keep.exact.has(`${row.name}\0${row.municipality ?? ''}`)) return false
    if (row.codigoine && keep.codes.has(row.codigoine)) return false
    const foldedName = foldName(row.name)
    if (keep.labels.has(foldedName)) return true
    if (row.municipality != null && row.municipality !== '') {
        if (keep.nameMuni.has(parishNameMuniKey(row.name, row.municipality))) return true
        const rowMuni = foldName(row.municipality)
        const rowName = foldName(row.name)
        for (const key of keep.nameMuni) {
            const sep = key.lastIndexOf('|')
            if (sep < 0) continue
            const keepName = key.slice(0, sep)
            const keepMuni = key.slice(sep + 1)
            if (keepMuni === rowMuni && keepName.startsWith(`${rowName} (`)) return true
        }
        return false
    }
    return false
}

export function parishMunicipalityFilter(municipality) {
    if (municipality == null || municipality === '') return {}
    const raw = String(municipality).trim()
    const digits = raw.replace(/\D/g, '')
    if (digits && digits === raw.replace(/\s/g, '')) {
        if (digits.length <= 2) return { district_code: districtCode(digits) }
        if (digits.length <= 4) return { municipality_code: municipalityCode(digits) }
        return { codigoine: parishCode(digits) }
    }
    const folded = foldName(raw)
    return {
        $or: [
            { municipality_norm: folded },
            { municipality: exactNameRegex(raw) }
        ]
    }
}
