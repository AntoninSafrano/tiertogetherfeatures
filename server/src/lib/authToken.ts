import jwt from 'jsonwebtoken'
import type { Request } from 'express'
import { env } from '../config/env'
import { UserModel } from '../models/User'

/**
 * Central place for the session JWT.
 *
 * The token carries `tv` (token version). Bumping `tokenVersion` on the user
 * (password reset, "log out everywhere") invalidates every token issued
 * before. A deleted user also loses access immediately instead of keeping a
 * valid 7-day cookie. Lookups are cached for a few seconds so hot paths
 * (socket events, list browsing) don't hit Mongo on every call.
 */

interface TokenPayload {
  userId: string
  tv?: number
}

const CACHE_TTL_MS = 15_000
const versionCache = new Map<string, { tv: number | null; until: number }>()

export function signAuthToken(userId: string, tokenVersion = 0): string {
  return jwt.sign({ userId, tv: tokenVersion }, env.JWT_SECRET, { expiresIn: '7d' })
}

export function forgetCachedUser(userId: string): void {
  versionCache.delete(userId)
}

async function currentTokenVersion(userId: string): Promise<number | null> {
  const hit = versionCache.get(userId)
  if (hit && hit.until > Date.now()) return hit.tv
  const user = await UserModel.findById(userId).select('tokenVersion').lean().catch(() => null)
  const tv = user ? ((user as any).tokenVersion ?? 0) : null
  versionCache.set(userId, { tv, until: Date.now() + CACHE_TTL_MS })
  if (versionCache.size > 5000) {
    const now = Date.now()
    for (const [k, v] of versionCache) if (v.until < now) versionCache.delete(k)
  }
  return tv
}

/** Returns the user id if the token is valid AND still current, else null. */
export async function verifyAuthToken(token: unknown): Promise<string | null> {
  if (typeof token !== 'string' || !token) return null
  let payload: TokenPayload
  try {
    payload = jwt.verify(token, env.JWT_SECRET) as TokenPayload
  } catch {
    return null
  }
  if (!payload?.userId || !/^[a-f0-9]{24}$/i.test(payload.userId)) return null
  const tv = await currentTokenVersion(payload.userId)
  if (tv === null) return null
  if ((payload.tv ?? 0) !== tv) return null
  return payload.userId
}

export function getRequestUserId(req: Request): Promise<string | null> {
  return verifyAuthToken(req.cookies?.token)
}

/** Reads one cookie from a raw Cookie header (used by Socket.io handshakes). */
export function readCookie(header: string | undefined, name: string): string | null {
  if (!header) return null
  for (const part of header.split(';')) {
    const idx = part.indexOf('=')
    if (idx === -1) continue
    if (part.slice(0, idx).trim() === name) {
      try {
        return decodeURIComponent(part.slice(idx + 1).trim())
      } catch {
        return null
      }
    }
  }
  return null
}
