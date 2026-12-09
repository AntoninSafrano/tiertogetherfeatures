import type { Socket } from 'socket.io'

interface RateLimitEntry {
  count: number
  resetAt: number
}

const MAX_EVENTS_PER_WINDOW = 50
const WINDOW_MS = 10_000
// Reconnecting used to reset the budget (it was keyed by socket.id). The
// event budget is now per client IP, plus a cap on simultaneous sockets.
const MAX_EVENTS_PER_IP_WINDOW = 150
const MAX_SOCKETS_PER_IP = 20

const perSocket = new Map<string, RateLimitEntry>()
const perIp = new Map<string, RateLimitEntry>()
const socketsPerIp = new Map<string, number>()

export function clientIp(socket: Socket): string {
  // nginx sets X-Real-IP to the visitor address; direct connections (dev)
  // fall back to the TCP peer.
  const real = socket.handshake.headers['x-real-ip']
  if (typeof real === 'string' && real) return real
  return socket.handshake.address || 'unknown'
}

function hit(map: Map<string, RateLimitEntry>, key: string, max: number): boolean {
  const now = Date.now()
  const entry = map.get(key)
  if (!entry || now > entry.resetAt) {
    map.set(key, { count: 1, resetAt: now + WINDOW_MS })
    return true
  }
  entry.count++
  return entry.count <= max
}

setInterval(() => {
  const now = Date.now()
  for (const [k, v] of perIp) if (now > v.resetAt) perIp.delete(k)
}, 60_000).unref()

/**
 * Socket.io middleware: refuses connection floods from one IP and
 * disconnects sockets that exceed the event budget.
 */
export function createRateLimiter() {
  return (socket: Socket, next: (err?: Error) => void) => {
    const ip = clientIp(socket)
    const open = socketsPerIp.get(ip) ?? 0
    if (open >= MAX_SOCKETS_PER_IP) {
      next(new Error('Trop de connexions simultanées'))
      return
    }
    socketsPerIp.set(ip, open + 1)

    socket.onAny(() => {
      const okSocket = hit(perSocket, socket.id, MAX_EVENTS_PER_WINDOW)
      const okIp = hit(perIp, ip, MAX_EVENTS_PER_IP_WINDOW)
      if (!okSocket || !okIp) {
        console.warn('[RateLimit] Socket exceeded event budget, disconnecting')
        socket.emit('error', 'Trop d\'actions en peu de temps — ralentis un peu.')
        socket.disconnect(true)
      }
    })

    socket.on('disconnect', () => {
      perSocket.delete(socket.id)
      const n = (socketsPerIp.get(ip) ?? 1) - 1
      if (n <= 0) socketsPerIp.delete(ip)
      else socketsPerIp.set(ip, n)
    })

    next()
  }
}
