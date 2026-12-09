import type { CorsOptions } from 'cors'
import { env } from './env'

/** CLIENT_URL plus its www./apex twin, so both hostnames keep working. */
function withTwin(url: string): string[] {
  try {
    const u = new URL(url)
    const twin = new URL(url)
    twin.hostname = u.hostname.startsWith('www.') ? u.hostname.slice(4) : `www.${u.hostname}`
    return [u.origin, twin.origin]
  } catch {
    return [url]
  }
}

export const allowedOrigins = withTwin(env.CLIENT_URL)

export const corsOptions: CorsOptions = {
  origin: allowedOrigins,
  methods: ['GET', 'POST', 'PATCH', 'DELETE'],
  credentials: true,
}
