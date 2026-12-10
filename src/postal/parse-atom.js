import { attr, feedParser, localName } from './xml-stream.js'

const ZIP_TYPE = /zip|gmz|gml\+xml|octet-stream|\.zip|\.gml|\.gmz/i
const ATOM_TYPE = /atom\+xml|application\/atom/i
const PREFERRED_CRS = /4258|4326|wgs84|etrs89(?!.*tm06)/i
const HTML_HEAD = /^\s*(<!doctype\s+html\b|<html[\s>])/i
const XML_PROLOG = /^\s*<\?xml\b/i
const XML_ROOT = /^\s*<(feed|atom:feed|entry|atom:entry)\b/i

/**
 * True when the HTTP payload is XML/ATOM, not an HTML maintenance page or empty body.
 * Explicit HTML content-type or a `<!doctype html>` / `<html>` body is rejected.
 */
export function isXmlPayload(body, contentType = '') {
    const type = String(contentType || '').split(';')[0].trim().toLowerCase()
    if (type && /\bhtml\b/.test(type) && !/\bxml\b/.test(type)) return false
    const text = String(body || '').replace(/^\uFEFF/, '')
    const head = text.slice(0, 512).trim()
    if (!head) return false
    if (HTML_HEAD.test(head)) return false
    if (XML_PROLOG.test(head) || XML_ROOT.test(head)) return true
    if (type && (/\bxml\b/.test(type) || /\batom\b/.test(type))) return true
    return false
}

export function preferCrsLink(links) {
    const files = links.filter(l => !ATOM_TYPE.test(l.type || '') && ZIP_TYPE.test(l.type || l.href || ''))
    const preferred = files.find(l => PREFERRED_CRS.test(l.href || '') || PREFERRED_CRS.test(l.title || ''))
    return preferred || files[0] || null
}

/**
 * Collect nested ATOM feeds and downloadable GML/ZIP links from an INSPIRE ATOM document.
 */
export async function parseAtomFeed(source) {
    const stack = []
    let text = ''
    let entry = null
    const feeds = []
    const downloads = []

    await feedParser(source, (parser) => {
        parser.on('opentag', (node) => {
            const name = localName(node.name)
            stack.push(name)
            text = ''
            if (name === 'entry') {
                entry = { title: null, links: [] }
            } else if (name === 'link') {
                const link = {
                    href: attr(node, 'href'),
                    rel: attr(node, 'rel'),
                    type: attr(node, 'type'),
                    title: attr(node, 'title')
                }
                if (entry) entry.links.push(link)
                else if (ATOM_TYPE.test(link.type || '') && link.href) feeds.push(link.href)
            }
        })

        parser.on('text', (chunk) => { text += chunk })

        parser.on('closetag', () => {
            const name = localName(stack[stack.length - 1] || '')
            const value = text.replace(/\s+/g, ' ').trim()
            if (entry && name === 'title' && value && !entry.title) entry.title = value
            if (name === 'entry' && entry) {
                const atomLink = entry.links.find(l => ATOM_TYPE.test(l.type || '') && l.href)
                const fileLink = preferCrsLink(entry.links)
                if (atomLink?.href) feeds.push(atomLink.href)
                else if (fileLink?.href) {
                    downloads.push({
                        href: fileLink.href,
                        title: entry.title,
                        type: fileLink.type
                    })
                }
                entry = null
            }
            stack.pop()
            text = ''
        })
    })

    return { feeds: [...new Set(feeds)], downloads }
}
