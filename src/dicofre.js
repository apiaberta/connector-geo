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
        .trim()
}

export function escapeRegex(value) {
    return String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

/**
 * geoapi.pt GET /freguesias is an array of "Parish (Municipality)" strings.
 * Take the last parenthetical group as the municipality.
 */
export function splitParishLabel(raw) {
    const text = String(raw || '').trim()
    if (!text) return null
    const match = text.match(/^(.*)\s+\(([^()]+)\)\s*$/)
    if (!match) return { name: text, municipality: null }
    return { name: match[1].trim(), municipality: match[2].trim() }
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
    return { municipality: new RegExp(escapeRegex(raw), 'i') }
}
