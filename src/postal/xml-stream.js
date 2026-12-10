import { SaxesParser } from 'saxes'

export function localName(name) {
    if (!name) return ''
    const i = name.indexOf(':')
    return i >= 0 ? name.slice(i + 1) : name
}

export function attr(node, key) {
    const attrs = node?.attributes || {}
    if (attrs[key] != null) return attrs[key]
    const lower = key.toLowerCase()
    const suffixed = ':' + key
    for (const [k, v] of Object.entries(attrs)) {
        if (k === key || k.endsWith(suffixed) || k.toLowerCase() === lower) return v
    }
    return undefined
}

export async function feedParser(source, onSetup) {
    const parser = new SaxesParser({ xmlns: false, fragment: false })
    const done = new Promise((resolve, reject) => {
        parser.on('error', reject)
        parser.on('end', resolve)
        onSetup(parser, resolve, reject)
    })

    if (typeof source === 'string' || Buffer.isBuffer(source)) {
        parser.write(source.toString())
        parser.close()
    } else {
        for await (const chunk of source) {
            parser.write(typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString())
        }
        parser.close()
    }
    await done
}
