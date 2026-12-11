function trimText(value) {
    if (value == null) return ''
    return String(value).trim()
}

function firstField(entry, keys) {
    for (const key of keys) {
        if (Object.prototype.hasOwnProperty.call(entry, key) && entry[key] != null) {
            return trimText(entry[key])
        }
    }
    return ''
}

function arruamentosFromPartes(partes) {
    const seen = new Map()
    const out = []
    for (const entry of partes) {
        if (!entry || typeof entry !== 'object') continue
        const arteria = firstField(entry, ['Artéria', 'Arteria', 'arteria'])
        if (!arteria) continue
        const localidade = firstField(entry, ['Localidade', 'localidade'])
        const local = firstField(entry, ['Local', 'local'])
        const key = `${arteria.toLowerCase()}\0${localidade.toLowerCase()}`
        const existing = seen.get(key)
        if (existing) {
            if (!existing.local && local) existing.local = local
            continue
        }
        const item = { arteria }
        if (localidade) item.localidade = localidade
        if (local) item.local = local
        seen.set(key, item)
        out.push(item)
    }
    return out
}

function arruamentosFromRuas(ruas) {
    if (!Array.isArray(ruas)) return []
    const out = []
    for (const value of ruas) {
        const arteria = trimText(value)
        if (arteria) out.push({ arteria })
    }
    return out
}

function uniqueArterias(arruamentos) {
    const seen = new Set()
    const out = []
    for (const item of arruamentos) {
        const key = item.arteria.toLowerCase()
        if (seen.has(key)) continue
        seen.add(key)
        out.push(item.arteria)
    }
    return out
}

/** Shape CTT / geoapi.pt CP7 payloads: keep upstream fields, add arruamentos, fix ruas. */
export function enrichPostalCodeResponse(payload) {
    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return payload

    const fromPartes = Array.isArray(payload.partes) ? arruamentosFromPartes(payload.partes) : []
    const arruamentos = fromPartes.length ? fromPartes : arruamentosFromRuas(payload.ruas)

    const result = { ...payload }
    if (fromPartes.length) result.ruas = uniqueArterias(fromPartes)
    result.arruamentos = arruamentos
    return result
}
