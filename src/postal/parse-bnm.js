import { codesFromDicofre, districtCode, municipalityCode, parishCode } from '../dicofre.js'
import { normalizeCp4, normalizeCp7, normalizeStreet, parseGmlPos, streetNorm } from './normalize.js'
import { attr, feedParser, localName } from './xml-stream.js'

function emptyAddress() {
    return {
        id: null,
        street: null,
        house_number: null,
        locality: null,
        postal_code: null,
        parish_code: null,
        parish_name: null,
        municipality_code: null,
        municipality_name: null,
        district_code: null,
        district_name: null,
        lat: null,
        lon: null,
        componentIds: []
    }
}

function hrefId(href) {
    if (!href) return null
    const s = String(href)
    const hash = s.lastIndexOf('#')
    return (hash >= 0 ? s.slice(hash + 1) : s).replace(/^urn:.*:/, '') || null
}

function applyComponent(addr, component) {
    if (!component) return
    if (component.kind === 'street' && component.name) {
        addr.street = addr.street || component.name
    } else if (component.kind === 'postal') {
        addr.postal_code = addr.postal_code || component.postCode
        addr.locality = addr.locality || component.postName
    } else if (component.kind === 'admin') {
        const code = component.nationalCode
        const level = String(component.nationalLevel || '').toLowerCase()
        const digits = String(code || '').replace(/\D/g, '')
        if (digits.length >= 6 || /5th|6th|parish|freguesia/.test(level)) {
            addr.parish_code = addr.parish_code || parishCode(code)
            addr.parish_name = addr.parish_name || component.name
        } else if (digits.length === 4 || /3rd|4th|municip|concelho/.test(level)) {
            addr.municipality_code = addr.municipality_code || municipalityCode(code)
            addr.municipality_name = addr.municipality_name || component.name
        } else if (digits.length === 2 || /2nd|district|distrito/.test(level)) {
            addr.district_code = addr.district_code || districtCode(code)
            addr.district_name = addr.district_name || component.name
        } else if (component.name && !addr.locality) {
            addr.locality = component.name
        }
        if (digits.length >= 6 && !addr.municipality_code) {
            const split = codesFromDicofre(code)
            addr.parish_code = addr.parish_code || split.codigoine
            addr.municipality_code = addr.municipality_code || split.municipality_code
            addr.district_code = addr.district_code || split.district_code
        }
    } else if (component.kind === 'area' && component.name) {
        addr.locality = addr.locality || component.name
    }
}

export function finalizeBnmAddress(raw) {
    if (!raw) return null
    const street = normalizeStreet(raw.street)
    const postal_code = normalizeCp7(raw.postal_code)
    const cp4 = normalizeCp4(raw.postal_code || postal_code)
    const point = raw.lon != null && raw.lat != null
        ? { type: 'Point', coordinates: [raw.lon, raw.lat] }
        : null
    if (!raw.id && !street && !point) return null
    const codes = codesFromDicofre(raw.parish_code)
    return {
        id: raw.id || null,
        street,
        street_norm: streetNorm(street || raw.street),
        house_number: raw.house_number ? String(raw.house_number).trim() : null,
        locality: raw.locality || null,
        locality_norm: raw.locality ? streetNorm(raw.locality) : null,
        postal_code,
        cp4,
        cp3: postal_code ? postal_code.slice(5) : null,
        parish_code: codes.codigoine || parishCode(raw.parish_code),
        parish_name: raw.parish_name || null,
        municipality_code: codes.municipality_code || municipalityCode(raw.municipality_code),
        municipality_name: raw.municipality_name || null,
        district_code: codes.district_code || districtCode(raw.district_code),
        district_name: raw.district_name || null,
        location: point,
        source: 'ine-bnm'
    }
}

/**
 * Stream-parse INSPIRE Addresses GML (BNM).
 * Components (street / postcode / admin) are kept in a map; addresses are
 * emitted as soon as their xlink targets are known, or at end of document.
 * Never builds a DOM.
 */
export async function parseBnmGml(source, { onAddress } = {}) {
    const stack = []
    let text = ''
    let address = null
    let component = null
    let currentId = null
    const components = new Map()
    const pending = []
    let addressCount = 0
    let withPostcode = 0

    const current = () => stack[stack.length - 1]
    const parent = () => stack[stack.length - 2]
    const inPath = (name) => stack.includes(name)

    function flushAddress(raw) {
        for (const id of raw.componentIds) applyComponent(raw, components.get(id))
        const unresolved = raw.componentIds.some(id => !components.has(id))
        if (unresolved) {
            pending.push({ ...raw, componentIds: [...raw.componentIds] })
            return
        }
        const doc = finalizeBnmAddress(raw)
        if (!doc) return
        addressCount++
        if (doc.postal_code) withPostcode++
        onAddress?.(doc)
    }

    await feedParser(source, (parser) => {
        parser.on('opentag', (node) => {
            const name = localName(node.name)
            stack.push(name)
            text = ''
            const id = attr(node, 'id')
            if (id) currentId = id
            if (name === 'Address') {
                address = emptyAddress()
                address.id = id || null
            } else if (name === 'ThoroughfareName') {
                component = { kind: 'street', id, name: null }
            } else if (name === 'PostalDescriptor') {
                component = { kind: 'postal', id, postCode: null, postName: null }
            } else if (name === 'AdminUnitName') {
                component = { kind: 'admin', id, name: null, nationalLevel: null, nationalCode: null }
            } else if (name === 'AddressAreaName') {
                component = { kind: 'area', id, name: null }
            } else if (name === 'component' && address) {
                const href = attr(node, 'href')
                const ref = hrefId(href)
                if (ref) address.componentIds.push(ref)
            }
        })

        parser.on('text', (chunk) => { text += chunk })

        parser.on('closetag', () => {
            const name = current()
            const value = text.replace(/\s+/g, ' ').trim()

            if (address) {
                if (name === 'localId' && inPath('inspireId') && value) address.id = value
                else if (name === 'pos' && value) {
                    const pt = parseGmlPos(value)
                    if (pt) {
                        address.lon = pt.coordinates[0]
                        address.lat = pt.coordinates[1]
                    }
                } else if (name === 'designator' && parent() === 'LocatorDesignator' && value && !address.house_number) {
                    address.house_number = value
                }
            }

            if (component) {
                if (name === 'text' && value) {
                    if (component.kind === 'postal' && inPath('postName')) component.postName = value
                    else component.name = component.name || value
                } else if (name === 'postCode' && value) {
                    component.postCode = value
                } else if (name === 'nationalLevel' && value) {
                    component.nationalLevel = value
                } else if (name === 'nationalCode' && value) {
                    component.nationalCode = value
                }
            }

            // Flat OGR-style GML (shapefile conversion used by OSM imports).
            if (address) {
                if (name === 'postcode' && value) address.postal_code = value
                else if (name === 'numero' && value) address.house_number = address.house_number || value
                else if (name === 'toponimo' && value) address.street = address.street || value
                else if (name === 'tipo' && value && address.street && !address.street.includes(' ')) {
                    address.street = `${value} ${address.street}`
                } else if ((name === 'city' || name === 'localidade') && value) {
                    address.locality = address.locality || value
                } else if (name === 'dtmnfr' && value) {
                    const split = codesFromDicofre(value)
                    address.parish_code = split.codigoine
                    address.municipality_code = split.municipality_code
                    address.district_code = split.district_code
                }
            }

            if (name === 'ThoroughfareName' || name === 'PostalDescriptor'
                || name === 'AdminUnitName' || name === 'AddressAreaName') {
                if (component?.id) components.set(component.id, component)
                component = null
            } else if (name === 'Address' && address) {
                flushAddress(address)
                address = null
            }

            stack.pop()
            text = ''
            if (!stack.length) currentId = null
        })
    })

    for (const raw of pending) {
        for (const id of raw.componentIds) applyComponent(raw, components.get(id))
        const doc = finalizeBnmAddress(raw)
        if (!doc) continue
        addressCount++
        if (doc.postal_code) withPostcode++
        onAddress?.(doc)
    }

    return { addressCount, withPostcode, componentCount: components.size }
}
