import Fastify from 'fastify'
import { SERVICE_NAME, VERSION } from './config.js'
import { routes as defaultRoutes } from './routes.js'
import { postalRoutes as defaultPostalRoutes } from './postal/routes.js'

export async function buildApp({
    logger,
    routes = defaultRoutes,
    postalRoutes = defaultPostalRoutes
} = {}) {
    const fastify = Fastify({
        logger: logger === undefined
            ? { level: process.env.NODE_ENV === 'production' ? 'warn' : 'info' }
            : logger
    })

    fastify.get('/health', async () => ({
        status: 'ok',
        service: SERVICE_NAME,
        version: VERSION
    }))

    await fastify.register(routes, { prefix: '/geo' })
    await fastify.register(postalRoutes, { prefix: '/postal' })
    return fastify
}
