import type { Server, Socket } from 'socket.io'
import type {
  ClientToServerEvents,
  ServerToClientEvents,
  InterServerEvents,
  SocketData,
  Room,
  RoomUser,
} from '@tiertogether/shared'
import {
  createRoomSchema,
  joinRoomSchema,
  moveItemSchema,
  createItemSchema,
  DEFAULT_TIERS,
} from '@tiertogether/shared'
import { randomUUID, randomInt } from 'crypto'
import { TierListModel } from '../models/TierList'
import { UserModel } from '../models/User'
import { verifyAuthToken, readCookie } from '../lib/authToken'
import { containsBannedWord } from '../middleware/moderation'
import { connectTwitchChat, disconnectTwitchChat, getTwitchChannel } from '../twitch/chatBridge'

// ─── Per-room write queue ─────────────────────────────────────────
// Every handler that changes a room does read → modify → save on the
// whole document. Two players acting at the same moment made the second
// save fail (Mongoose VersionError): the move was lost and the screens
// drifted apart. All writes to one room now run one after the other.
// (Single Node process: an in-memory queue is enough.)
const roomQueues = new Map<string, Promise<unknown>>()

function inRoomQueue<T>(roomId: string, task: () => Promise<T>): Promise<T> {
  const previous = roomQueues.get(roomId) ?? Promise.resolve()
  const run = previous.catch(() => {}).then(task)
  const tail = run.catch(() => {})
  roomQueues.set(roomId, tail)
  void tail.then(() => {
    if (roomQueues.get(roomId) === tail) roomQueues.delete(roomId)
  })
  return run
}

/** Socket events that write to the room document. */
const ROOM_WRITE_EVENTS = new Set([
  'item:move', 'item:create', 'item:skip', 'room:lock', 'room:toggle-focus',
  'room:toggle-vote', 'vote:cast', 'room:reset', 'row:update', 'row:delete',
  'row:reorder', 'row:add', 'twitch:connect', 'twitch:disconnect',
])

// A03: Sanitize user inputs — prevent NoSQL injection and XSS
function sanitize(str: string, maxLen: number = 500): string {
  return str.replace(/[${}]/g, '').trim().slice(0, maxLen)
}

// Validate hex color format
function isValidHexColor(color: string): boolean {
  return /^#[0-9a-fA-F]{3,8}$/.test(color)
}

/** Logged-in user behind this socket (cookie JWT), or null for guests. */
async function getAuthUserId(socket: TypedSocket): Promise<string | null> {
  return verifyAuthToken(readCookie(socket.handshake.headers.cookie, 'token'))
}

const MAX_ROWS = 30
const MAX_ITEMS = 600

function isSafeItemUrl(url: string): boolean {
  if (url.length > 2000) return false
  try {
    return new URL(url).protocol === 'https:'
  } catch {
    return false
  }
}

function itemCount(tierList: { pool: unknown[]; rows: { items: unknown[] }[] }): number {
  return tierList.pool.length + tierList.rows.reduce((n, r) => n + r.items.length, 0)
}

type TypedServer = Server<ClientToServerEvents, ServerToClientEvents, InterServerEvents, SocketData>
type TypedSocket = Socket<ClientToServerEvents, ServerToClientEvents, InterServerEvents, SocketData>

// Free-tier room size limit (future premium: unlimited)
const MAX_USERS_PER_ROOM = 5

// ─── Vote Mode State ────────────────────────────────────────────────
const activeVotes = new Map<string, {
  itemId: string
  votes: Map<string, string>        // socketId -> rowId
  voters: Set<string>               // socketIds who can vote
  twitchVotes: Map<string, string>  // twitch username -> rowId
  labelToRow: Map<string, string>   // lowercase row label -> rowId (for chat votes)
}>()

/** Combined tally: room votes + Twitch chat votes */
function buildTally(vote: { votes: Map<string, string>; twitchVotes: Map<string, string> }): Record<string, number> {
  const tally: Record<string, number> = {}
  for (const rowId of vote.votes.values()) tally[rowId] = (tally[rowId] || 0) + 1
  for (const rowId of vote.twitchVotes.values()) tally[rowId] = (tally[rowId] || 0) + 1
  return tally
}

// Throttle Twitch-driven vote:update broadcasts (chat can spam)
const twitchUpdateTimers = new Map<string, NodeJS.Timeout>()

function broadcastVoteUpdate(io: TypedServer, roomId: string): void {
  const vote = activeVotes.get(roomId)
  if (!vote) return
  io.in(roomId).emit('vote:update', {
    itemId: vote.itemId,
    votes: buildTally(vote),
    votedCount: vote.votes.size,
    totalVoters: vote.voters.size,
    twitchVotedCount: vote.twitchVotes.size,
  })
}

function handleTwitchMessage(io: TypedServer, roomId: string, username: string, message: string): void {
  const vote = activeVotes.get(roomId)
  if (!vote) return
  const label = message.trim().toLowerCase()
  const rowId = vote.labelToRow.get(label)
  if (!rowId) return
  if (vote.twitchVotes.get(username) === rowId) return
  vote.twitchVotes.set(username, rowId)

  if (!twitchUpdateTimers.has(roomId)) {
    twitchUpdateTimers.set(roomId, setTimeout(() => {
      twitchUpdateTimers.delete(roomId)
      broadcastVoteUpdate(io, roomId)
    }, 400))
  }
}

// Store vote timers per room
const voteTimers = new Map<string, NodeJS.Timeout>()

async function startNextVote(roomId: string, io: TypedServer): Promise<void> {
  const tierList = await TierListModel.findOne({ roomId })
  if (!tierList || !tierList.isVoteMode) return

  if (tierList.pool.length === 0) {
    // No more items — disable vote mode
    tierList.isVoteMode = false
    await tierList.save()
    activeVotes.delete(roomId)
    io.in(roomId).emit('room:vote-toggled', false)
    return
  }

  const item = tierList.pool[0]
  const sockets = await io.in(roomId).fetchSockets()
  const voterIds = new Set(sockets.map((s) => s.id))

  activeVotes.set(roomId, {
    itemId: item.id,
    votes: new Map(),
    voters: voterIds,
    twitchVotes: new Map(),
    labelToRow: new Map(tierList.rows.map((r) => [r.label.trim().toLowerCase(), r.id])),
  })

  io.in(roomId).emit('vote:started', {
    itemId: item.id,
    totalVoters: voterIds.size,
    timeLimit: 30,
  })

  // Clear any existing timer
  if (voteTimers.has(roomId)) clearTimeout(voteTimers.get(roomId)!)

  // Set 30s auto-resolve timer
  const timer = setTimeout(() => {
    const activeVote = activeVotes.get(roomId)
    if (activeVote && (activeVote.votes.size > 0 || activeVote.twitchVotes.size > 0)) {
      void inRoomQueue(roomId, () => resolveVote(roomId, io)).catch((err) => console.error('[Vote] resolve failed:', err))
    } else {
      // No votes at all, skip item
      void inRoomQueue(roomId, () => startNextVote(roomId, io)).catch((err) => console.error('[Vote] next failed:', err))
    }
    voteTimers.delete(roomId)
  }, 30000)
  voteTimers.set(roomId, timer)
}

async function resolveVote(roomId: string, io: TypedServer): Promise<void> {
  // Clear the vote timer when resolving
  if (voteTimers.has(roomId)) {
    clearTimeout(voteTimers.get(roomId)!)
    voteTimers.delete(roomId)
  }

  const vote = activeVotes.get(roomId)
  if (!vote) return

  const tierList = await TierListModel.findOne({ roomId })
  if (!tierList) return

  // Count votes per row (room players + Twitch chat)
  const votesRecord = buildTally(vote)
  const tally = new Map<string, number>(Object.entries(votesRecord))

  // Find the winner (most votes)
  let maxCount = 0
  let winners: string[] = []
  for (const [rowId, count] of tally.entries()) {
    if (count > maxCount) {
      maxCount = count
      winners = [rowId]
    } else if (count === maxCount) {
      winners.push(rowId)
    }
  }

  let winnerRowId: string
  if (winners.length === 1) {
    winnerRowId = winners[0]
  } else {
    // Tie — host breaks it
    const hostVote = vote.votes.get(tierList.ownerId)
    if (hostVote && winners.includes(hostVote)) {
      winnerRowId = hostVote
    } else {
      // Host didn't vote for any of the tied rows — pick first
      winnerRowId = winners[0]
    }
  }

  // Move item from pool to the winning row
  const poolIdx = tierList.pool.findIndex((i) => i.id === vote.itemId)
  if (poolIdx !== -1) {
    const movedItem = tierList.pool.splice(poolIdx, 1)[0]
    const targetRow = tierList.rows.find((r) => r.id === winnerRowId)
    if (targetRow) {
      targetRow.items.push(movedItem)
    }
    tierList.markModified('rows')
    tierList.markModified('pool')
    await tierList.save()
  }

  // Broadcast the result
  io.in(roomId).emit('vote:result', {
    itemId: vote.itemId,
    winnerRowId,
    votes: votesRecord,
  })

  // Clear active vote
  activeVotes.delete(roomId)

  // Auto-start next vote after 2 seconds
  setTimeout(() => {
    void inRoomQueue(roomId, () => startNextVote(roomId, io)).catch((err) => console.error('[Vote] next failed:', err))
  }, 2000)
}

export function registerRoomHandlers(io: TypedServer, socket: TypedSocket): void {
  // Route every room-writing event through that room's queue (see
  // inRoomQueue). room:join writes too (clientId, host, author), keyed by
  // the room it targets.
  const rawOn = socket.on.bind(socket) as (event: string, handler: (...args: any[]) => unknown) => unknown
  ;(socket as any).on = (event: string, handler: (...args: any[]) => unknown) => {
    if (ROOM_WRITE_EVENTS.has(event)) {
      return rawOn(event, (...args: any[]) => {
        const roomId = socket.data.roomId
        return roomId ? inRoomQueue(roomId, async () => handler(...args)) : handler(...args)
      })
    }
    if (event === 'room:join') {
      return rawOn(event, (...args: any[]) => {
        const target = typeof args[0]?.roomId === 'string' ? args[0].roomId.trim().toUpperCase() : ''
        return target ? inRoomQueue(target, async () => handler(...args)) : handler(...args)
      })
    }
    return rawOn(event, handler)
  }

  // ─── room:create ────────────────────────────────────────────────
  socket.on('room:create', async (data, callback) => {
    const parsed = createRoomSchema.safeParse(data)
    if (!parsed.success) {
      callback({ success: false, error: parsed.error.issues[0]?.message ?? 'Données invalides' })
      return
    }

    try {
      const roomId = await generateRoomId()
      const color = generateUserColor()

      // A03: Sanitize user inputs
      const safeTierListName = sanitize(parsed.data.tierListName, 100)
      const safeUsername = sanitize(parsed.data.username, 50)
      if (!safeTierListName || !safeUsername) {
        callback({ success: false, error: 'Nom de liste et pseudo requis' })
        return
      }
      if (containsBannedWord(safeTierListName) || containsBannedWord(safeUsername)) {
        callback({ success: false, error: 'Le titre ou le pseudo contient un mot interdit' })
        return
      }

      // Persist in MongoDB
      const authUserId = await getAuthUserId(socket)
      await TierListModel.create({
        roomId,
        title: safeTierListName,
        rows: DEFAULT_TIERS.map((t) => ({ ...t, items: [] })),
        pool: [],
        ownerId: socket.id,
        ...(authUserId && { authorId: authUserId }),
      })

      // Join Socket.io room
      socket.join(roomId)
      socket.data.userId = socket.id
      socket.data.username = safeUsername
      socket.data.roomId = roomId
      socket.data.color = color
      socket.data.clientId = parsed.data.clientId

      console.log(`[Room] Created room ${roomId}`)

      // Send initial state
      const roomState = await buildRoomState(io, roomId)
      if (roomState) socket.emit('room:state', roomState)

      callback({ success: true, roomId })
    } catch (err) {
      console.error('[Room] Create failed:', err)
      callback({ success: false, error: 'Échec de la création de la room' })
    }
  })

  // ─── room:join ──────────────────────────────────────────────────
  socket.on('room:join', async (data, callback) => {
    const parsed = joinRoomSchema.safeParse(data)
    if (!parsed.success) {
      callback({ success: false, error: parsed.error.issues[0]?.message ?? 'Données invalides' })
      return
    }

    const roomId = parsed.data.roomId.toUpperCase()
    const username = sanitize(parsed.data.username, 50)
    const clientId = parsed.data.clientId
    if (!username) {
      callback({ success: false, error: 'Pseudo requis' })
      return
    }
    if (containsBannedWord(username)) {
      callback({ success: false, error: 'Ce pseudo contient un mot interdit' })
      return
    }

    try {
      // Find the tier list in MongoDB
      const tierList = await TierListModel.findOne({ roomId })
      if (!tierList) {
        callback({ success: false, code: 'not-found', error: 'Room introuvable — vérifie le code.' })
        return
      }

      const authUserId = await getAuthUserId(socket)

      // A published list's room is its author's workspace. Anyone else
      // joining it would edit the public template for everybody — send them
      // to the public page, where "Utiliser comme modèle" makes a copy.
      if (tierList.isPublic && !(authUserId && authUserId === tierList.authorId)) {
        callback({
          success: false,
          code: 'published',
          tierListId: tierList._id.toString(),
          error: 'Cette tier list est publiée : crée ta propre copie pour la classer.',
        })
        return
      }

      // Rejoin = same browser (clientId) or same account coming back under
      // the same name (tab reload, network blip). Someone else picking a
      // name already in use must not be able to kick that person out and
      // inherit their host rights.
      const existingSockets = await io.in(roomId).fetchSockets()
      const sameName = existingSockets.find((s) => s.data.username === username && s.id !== socket.id)
      const sameClient = !!sameName && !!clientId && sameName.data.clientId === clientId
      if (sameName && !sameClient) {
        callback({ success: false, code: 'name-taken', error: `Le pseudo « ${username} » est déjà utilisé dans cette room. Choisis-en un autre.` })
        return
      }
      const oldSocket = sameClient ? sameName : undefined
      const isRejoin = !!oldSocket
      const color = oldSocket?.data.color || generateUserColor()

      // Free tier: rooms are capped (rejoins are always allowed back in)
      if (!isRejoin && existingSockets.length >= MAX_USERS_PER_ROOM) {
        callback({ success: false, code: 'full', error: `Room pleine — ${MAX_USERS_PER_ROOM} joueurs maximum.` })
        return
      }

      // Host identity survives reconnects for authenticated authors:
      // whenever the list has an authorId and THIS socket is that author,
      // they get (or keep) host rights — even after a tab close / network blip.
      if (authUserId && tierList.authorId === authUserId) {
        tierList.ownerId = socket.id
      }
      // Legacy case: ownerId was stored as a user ID (clone flow). Promote.
      else if (authUserId && tierList.ownerId === authUserId) {
        tierList.ownerId = socket.id
      }

      // If room has no valid host (ownerId doesn't match any connected socket), first joiner becomes host
      const connectedIds = new Set((await io.in(roomId).fetchSockets()).map(s => s.id))
      if (!connectedIds.has(tierList.ownerId) && !connectedIds.has(socket.id)) {
        tierList.ownerId = socket.id
      }

      // If rejoining, clean up old socket
      if (oldSocket) {
        oldSocket.leave(roomId)
        oldSocket.data.roomId = null
        // Transfer host if the old socket was host
        if (tierList.ownerId === oldSocket.id) {
          tierList.ownerId = socket.id
        }
      }

      // An unclaimed room becomes the account of its host (e.g. a guest who
      // created it, then logged in). Other logged-in visitors don't claim it.
      if (authUserId && !tierList.authorId && tierList.ownerId === socket.id) {
        tierList.authorId = authUserId
      }

      // Save if modified
      if (tierList.isModified()) {
        await tierList.save()
      }

      // Join Socket.io room
      socket.join(roomId)
      socket.data.userId = socket.id
      socket.data.username = username
      socket.data.roomId = roomId
      socket.data.color = color
      socket.data.clientId = clientId

      // Send full room state to ALL users in the room (ensures sync)
      const roomState = await buildRoomState(io, roomId)
      if (roomState) io.in(roomId).emit('room:state', roomState)

      // If a vote is in progress, send the current vote state to the joining user
      const activeVote = activeVotes.get(roomId)
      if (activeVote) {
        // Add this user to eligible voters
        activeVote.voters.add(socket.id)

        // Send vote:started so the new user sees the current vote
        socket.emit('vote:started', {
          itemId: activeVote.itemId,
          totalVoters: activeVote.voters.size,
          timeLimit: 30, // approximate — timer already running on server
        })

        // Send current vote progress to everyone (totalVoters changed)
        broadcastVoteUpdate(io, roomId)
      }

      // Tell the new joiner whether a Twitch chat is plugged in
      const twitchChannel = getTwitchChannel(roomId)
      if (twitchChannel) {
        socket.emit('twitch:status', { connected: true, channel: twitchChannel })
      }

      console.log(`[Room] user ${isRejoin ? 'rejoined' : 'joined'} room ${roomId}`)
      callback({ success: true, roomId })
    } catch (err) {
      console.error('[Room] Join failed:', err)
      callback({ success: false, error: 'Échec de la connexion à la room' })
    }
  })

  // ─── room:leave ─────────────────────────────────────────────────
  socket.on('room:leave', () => {
    leaveCurrentRoom(io, socket)
  })

  // ─── item:move ──────────────────────────────────────────────────
  socket.on('item:move', async (data) => {
    const parsed = moveItemSchema.safeParse(data)
    if (!parsed.success) {
      socket.emit('error', 'Données de déplacement invalides')
      return
    }

    const roomId = socket.data.roomId
    if (!roomId) {
      socket.emit('error', 'Pas dans une room')
      return
    }

    try {
      const tierList = await TierListModel.findOne({ roomId })
      if (!tierList) {
        socket.emit('error', 'Room introuvable en base de données')
        return
      }

      // Reject moves from non-hosts when room is locked
      if (tierList.isLocked && tierList.ownerId !== socket.id) {
        socket.emit('error', 'Room verrouillée — seul l\'hôte peut déplacer les éléments')
        return
      }

      const { itemId, fromRowId, toRowId, toIndex } = parsed.data

      // 1. Remove item from source container
      let movedItem: { id: string; imageUrl: string; label: string } | undefined

      if (fromRowId === null) {
        const idx = tierList.pool.findIndex((i) => i.id === itemId)
        if (idx !== -1) {
          movedItem = tierList.pool.splice(idx, 1)[0]
        }
      } else {
        const sourceRow = tierList.rows.find((r) => r.id === fromRowId)
        if (sourceRow) {
          const idx = sourceRow.items.findIndex((i) => i.id === itemId)
          if (idx !== -1) {
            movedItem = sourceRow.items.splice(idx, 1)[0]
          }
        }
      }

      // Fallback: search all containers if item wasn't in the specified source
      if (!movedItem) {
        const poolIdx = tierList.pool.findIndex((i) => i.id === itemId)
        if (poolIdx !== -1) {
          movedItem = tierList.pool.splice(poolIdx, 1)[0]
        } else {
          for (const row of tierList.rows) {
            const idx = row.items.findIndex((i) => i.id === itemId)
            if (idx !== -1) {
              movedItem = row.items.splice(idx, 1)[0]
              break
            }
          }
        }
      }

      if (!movedItem) {
        socket.emit('error', 'Élément introuvable dans la source')
        return
      }

      // 2. Insert item into target container
      if (toRowId === null) {
        // To pool
        const maxIndex = tierList.pool.length
        const safeIndex = Math.max(0, Math.min(toIndex, maxIndex))
        tierList.pool.splice(safeIndex, 0, movedItem)
      } else {
        // To a tier row
        const targetRow = tierList.rows.find((r) => r.id === toRowId)
        if (!targetRow) {
          socket.emit('error', 'Ligne cible introuvable')
          return
        }
        const maxIndex = targetRow.items.length
        const safeIndex = Math.max(0, Math.min(toIndex, maxIndex))
        targetRow.items.splice(safeIndex, 0, movedItem)
      }

      // 3. Save to MongoDB
      tierList.markModified('rows')
      tierList.markModified('pool')
      await tierList.save()

      // 4. Broadcast to all OTHER users in the room
      socket.to(roomId).emit('item:moved', parsed.data)
    } catch (err) {
      console.error('[Room] Move failed:', err)
      socket.emit('error', 'Échec du déplacement de l\'élément')
      // The client already moved the item on its screen: send it the real
      // state so it does not stay out of sync with the others.
      const fresh = await buildRoomState(io, roomId).catch(() => null)
      if (fresh) socket.emit('room:state', fresh)
    }
  })

  // ─── item:create ────────────────────────────────────────────────
  socket.on('item:create', async (data) => {
    const parsed = createItemSchema.safeParse(data)
    if (!parsed.success) {
      socket.emit('error', 'Données d\'élément invalides')
      return
    }

    const roomId = socket.data.roomId
    if (!roomId) {
      socket.emit('error', 'Pas dans une room')
      return
    }

    try {
      const tierList = await TierListModel.findOne({ roomId })
      if (!tierList) {
        socket.emit('error', 'Room introuvable en base de données')
        return
      }

      if (tierList.isLocked && tierList.ownerId !== socket.id) {
        socket.emit('error', 'Room verrouillée — seul l\'hôte peut ajouter des éléments')
        return
      }
      if (!isSafeItemUrl(parsed.data.imageUrl)) {
        socket.emit('error', 'Image refusée : seules les adresses https sont acceptées')
        return
      }
      if (itemCount(tierList) >= MAX_ITEMS) {
        socket.emit('error', `Limite de ${MAX_ITEMS} éléments atteinte`)
        return
      }
      const label = sanitize(parsed.data.label, 100)
      if (containsBannedWord(label)) {
        socket.emit('error', 'Ce nom contient un mot interdit')
        return
      }

      const newItem = {
        id: randomUUID(),
        imageUrl: parsed.data.imageUrl,
        label,
      }

      tierList.pool.push(newItem)
      tierList.markModified('pool')
      await tierList.save()

      // Broadcast to ALL users in the room (including sender)
      io.in(roomId).emit('item:created', newItem)

          } catch (err) {
      console.error('[Room] Create item failed:', err)
      socket.emit('error', 'Échec de la création de l\'élément')
    }
  })

  // ─── room:lock ─────────────────────────────────────────────────
  socket.on('room:lock', async () => {
    const roomId = socket.data.roomId
    if (!roomId) {
      socket.emit('error', 'Pas dans une room')
      return
    }

    try {
      const tierList = await TierListModel.findOne({ roomId })
      if (!tierList) {
        socket.emit('error', 'Room introuvable')
        return
      }

      if (tierList.ownerId !== socket.id) {
        socket.emit('error', 'Seul l\'hôte peut verrouiller/déverrouiller la room')
        return
      }

      tierList.isLocked = !tierList.isLocked
      await tierList.save()

      io.in(roomId).emit('room:locked', tierList.isLocked)
      console.log(`[Room] Room ${roomId} ${tierList.isLocked ? 'locked' : 'unlocked'} by host`)
    } catch (err) {
      console.error('[Room] Lock toggle failed:', err)
      socket.emit('error', 'Échec du verrouillage/déverrouillage')
    }
  })

  // ─── room:toggle-focus ─────────────────────────────────────────
  socket.on('room:toggle-focus', async () => {
    const roomId = socket.data.roomId
    if (!roomId) {
      socket.emit('error', 'Pas dans une room')
      return
    }

    try {
      const tierList = await TierListModel.findOne({ roomId })
      if (!tierList) {
        socket.emit('error', 'Room introuvable')
        return
      }

      if (tierList.ownerId !== socket.id) {
        socket.emit('error', 'Seul l\'hôte peut activer/désactiver le mode focus')
        return
      }

      tierList.isFocusMode = !tierList.isFocusMode
      await tierList.save()

      io.in(roomId).emit('room:focus-toggled', tierList.isFocusMode)
      console.log(`[Room] Room ${roomId} focus mode ${tierList.isFocusMode ? 'enabled' : 'disabled'} by host`)
    } catch (err) {
      console.error('[Room] Focus toggle failed:', err)
      socket.emit('error', 'Échec de l\'activation/désactivation du mode focus')
    }
  })

  // ─── room:toggle-vote ───────────────────────────────────────────
  socket.on('room:toggle-vote', async () => {
    const roomId = socket.data.roomId
    if (!roomId) {
      socket.emit('error', 'Pas dans une room')
      return
    }

    try {
      const tierList = await TierListModel.findOne({ roomId })
      if (!tierList) {
        socket.emit('error', 'Room introuvable')
        return
      }

      if (tierList.ownerId !== socket.id) {
        socket.emit('error', 'Seul l\'hôte peut activer/désactiver le mode vote')
        return
      }

      tierList.isVoteMode = !tierList.isVoteMode
      await tierList.save()

      io.in(roomId).emit('room:vote-toggled', tierList.isVoteMode)
      console.log(`[Room] Room ${roomId} vote mode ${tierList.isVoteMode ? 'enabled' : 'disabled'} by host`)

      if (tierList.isVoteMode) {
        // Start first vote
        await startNextVote(roomId, io)
      } else {
        // Clear active vote
        activeVotes.delete(roomId)
      }
    } catch (err) {
      console.error('[Room] Vote toggle failed:', err)
      socket.emit('error', 'Échec de l\'activation/désactivation du mode vote')
    }
  })

  // ─── vote:cast ──────────────────────────────────────────────────
  socket.on('vote:cast', async (data) => {
    const roomId = socket.data.roomId
    if (!roomId) {
      socket.emit('error', 'Pas dans une room')
      return
    }

    const vote = activeVotes.get(roomId)
    if (!vote) {
      socket.emit('error', 'Aucun vote en cours')
      return
    }

    if (data.itemId !== vote.itemId) {
      socket.emit('error', 'Vote invalide — élément incorrect')
      return
    }

    // Record the vote (overwrite if already voted)
    vote.votes.set(socket.id, data.rowId)

    // Broadcast update (includes Twitch chat votes)
    broadcastVoteUpdate(io, roomId)

    // Check if all room voters have voted (Twitch votes don't end the round
    // early — chat keeps voting until the timer or the players are done)
    if (vote.votes.size >= vote.voters.size) {
      await resolveVote(roomId, io)
    }
  })

  // ─── item:skip ────────────────────────────────────────────────
  socket.on('item:skip', async () => {
    const roomId = socket.data.roomId
    if (!roomId) {
      socket.emit('error', 'Pas dans une room')
      return
    }

    try {
      const tierList = await TierListModel.findOne({ roomId })
      if (!tierList) {
        socket.emit('error', 'Room introuvable')
        return
      }

      if (tierList.pool.length === 0) {
        socket.emit('error', 'Aucun élément dans le pool à passer')
        return
      }

      // Move first item to end of pool
      const skipped = tierList.pool.shift()!
      tierList.pool.push(skipped)
      tierList.markModified('pool')
      await tierList.save()

      io.in(roomId).emit('item:skipped')
      console.log(`[Room] Item "${skipped.label}" skipped in room ${roomId}`)
    } catch (err) {
      console.error('[Room] Skip item failed:', err)
      socket.emit('error', 'Échec du passage de l\'élément')
    }
  })

  // ─── room:reset ────────────────────────────────────────────────
  socket.on('room:reset', async () => {
    const roomId = socket.data.roomId
    if (!roomId) {
      socket.emit('error', 'Pas dans une room')
      return
    }

    try {
      const tierList = await TierListModel.findOne({ roomId })
      if (!tierList) {
        socket.emit('error', 'Room introuvable')
        return
      }

      if (tierList.ownerId !== socket.id) {
        socket.emit('error', 'Seul l\'hôte peut réinitialiser la room')
        return
      }

      for (const row of tierList.rows) {
        tierList.pool.push(...row.items)
        row.items = []
      }
      tierList.markModified('rows')
      tierList.markModified('pool')
      await tierList.save()

      const roomState = await buildRoomState(io, roomId)
      if (roomState) {
        io.in(roomId).emit('room:reset', roomState)
      }

      console.log(`[Room] Room ${roomId} reset by host`)
    } catch (err) {
      console.error('[Room] Reset failed:', err)
      socket.emit('error', 'Échec de la réinitialisation de la room')
    }
  })

  // ─── row:update ──────────────────────────────────────────────────
  socket.on('row:update', async (data) => {
    const roomId = socket.data.roomId
    if (!roomId) { socket.emit('error', 'Pas dans une room'); return }
    if (typeof data?.rowId !== 'string') return

    try {
      const tierList = await TierListModel.findOne({ roomId })
      if (!tierList) { socket.emit('error', 'Room introuvable'); return }
      if (tierList.isLocked && tierList.ownerId !== socket.id) { socket.emit('error', 'Room verrouillée — seul l\'hôte peut modifier les lignes'); return }

      const row = tierList.rows.find((r) => r.id === data.rowId)
      if (!row) { socket.emit('error', 'Ligne introuvable'); return }

      if (typeof data.label === 'string') {
        const label = sanitize(data.label, 50)
        if (containsBannedWord(label)) { socket.emit('error', 'Ce nom contient un mot interdit'); return }
        if (label) row.label = label
      }
      if (data.color !== undefined) {
        const colorStr = String(data.color)
        row.color = isValidHexColor(colorStr) ? colorStr : row.color
      }

      tierList.markModified('rows')
      await tierList.save()

      io.in(roomId).emit('row:updated', { rowId: data.rowId, label: row.label, color: row.color })
    } catch (err) {
      console.error('[Room] Row update failed:', err)
      socket.emit('error', 'Échec de la mise à jour de la ligne')
    }
  })

  // ─── row:delete ──────────────────────────────────────────────────
  socket.on('row:delete', async (data) => {
    const roomId = socket.data.roomId
    if (!roomId) { socket.emit('error', 'Pas dans une room'); return }
    if (typeof data?.rowId !== 'string') return

    try {
      const tierList = await TierListModel.findOne({ roomId })
      if (!tierList) { socket.emit('error', 'Room introuvable'); return }
      if (tierList.isLocked && tierList.ownerId !== socket.id) { socket.emit('error', 'Room verrouillée — seul l\'hôte peut modifier les lignes'); return }

      const rowIndex = tierList.rows.findIndex((r) => r.id === data.rowId)
      if (rowIndex === -1) { socket.emit('error', 'Ligne introuvable'); return }

      // Move items back to pool
      const removedRow = tierList.rows[rowIndex]
      tierList.pool.push(...removedRow.items)
      tierList.rows.splice(rowIndex, 1)

      tierList.markModified('rows')
      tierList.markModified('pool')
      await tierList.save()

      io.in(roomId).emit('row:deleted', { rowId: data.rowId })
    } catch (err) {
      console.error('[Room] Row delete failed:', err)
      socket.emit('error', 'Échec de la suppression de la ligne')
    }
  })

  // ─── row:reorder ────────────────────────────────────────────────
  socket.on('row:reorder', async (data) => {
    const roomId = socket.data.roomId
    if (!roomId) { socket.emit('error', 'Pas dans une room'); return }
    if (typeof data?.rowId !== 'string') return

    try {
      const tierList = await TierListModel.findOne({ roomId })
      if (!tierList) { socket.emit('error', 'Room introuvable'); return }
      if (tierList.isLocked && tierList.ownerId !== socket.id) { socket.emit('error', 'Room verrouillée — seul l\'hôte peut modifier les lignes'); return }

      const idx = tierList.rows.findIndex((r) => r.id === data.rowId)
      if (idx === -1) { socket.emit('error', 'Ligne introuvable'); return }

      if (data.direction !== 'up' && data.direction !== 'down') return
      const newIdx = data.direction === 'up' ? idx - 1 : idx + 1
      if (newIdx < 0 || newIdx >= tierList.rows.length) return

      // Swap
      const temp = tierList.rows[idx]
      tierList.rows[idx] = tierList.rows[newIdx]
      tierList.rows[newIdx] = temp

      tierList.markModified('rows')
      await tierList.save()

      io.in(roomId).emit('row:reordered', data)
    } catch (err) {
      console.error('[Room] Row reorder failed:', err)
      socket.emit('error', 'Échec du réordonnancement de la ligne')
    }
  })

  // ─── row:add ────────────────────────────────────────────────────
  socket.on('row:add', async (data) => {
    const roomId = socket.data.roomId
    if (!roomId) { socket.emit('error', 'Pas dans une room'); return }

    try {
      const tierList = await TierListModel.findOne({ roomId })
      if (!tierList) { socket.emit('error', 'Room introuvable'); return }
      if (tierList.isLocked && tierList.ownerId !== socket.id) { socket.emit('error', 'Room verrouillée — seul l\'hôte peut modifier les lignes'); return }
      if (tierList.rows.length >= MAX_ROWS) { socket.emit('error', `Maximum ${MAX_ROWS} lignes`); return }

      const safeLabel = (typeof data?.label === 'string' && sanitize(data.label, 50)) || 'Nouveau'
      if (containsBannedWord(safeLabel)) { socket.emit('error', 'Ce nom contient un mot interdit'); return }
      const safeColor = (data?.color && isValidHexColor(String(data.color))) ? String(data.color) : '#9147ff'

      const newRow = {
        id: `tier-${randomUUID().substring(0, 8)}`,
        label: safeLabel,
        color: safeColor,
        items: [] as { id: string; imageUrl: string; label: string }[],
      }

      tierList.rows.push(newRow)
      tierList.markModified('rows')
      await tierList.save()

      io.in(roomId).emit('row:added', { ...newRow, items: [] })
    } catch (err) {
      console.error('[Room] Row add failed:', err)
      socket.emit('error', 'Échec de l\'ajout de la ligne')
    }
  })

  // ─── twitch:connect (host only) ────────────────────────────────
  socket.on('twitch:connect', async (data) => {
    const roomId = socket.data.roomId
    if (!roomId) { socket.emit('error', 'Pas dans une room'); return }

    try {
      const tierList = await TierListModel.findOne({ roomId }).select('ownerId').lean()
      if (!tierList || tierList.ownerId !== socket.id) {
        socket.emit('error', 'Seul l\'hôte peut connecter un chat Twitch')
        return
      }

      const channel = String(data?.channel ?? '').trim().replace(/^#/, '')
      const result = connectTwitchChat(roomId, channel, {
        onMessage: (username, message) => handleTwitchMessage(io, roomId, username, message),
        onStatus: (connected, error) => {
          io.in(roomId).emit('twitch:status', { connected, channel: channel.toLowerCase(), ...(error ? { error } : {}) })
        },
      })
      if (!result.ok) {
        socket.emit('twitch:status', { connected: false, channel, error: result.error })
        return
      }
      console.log(`[Twitch] Room ${roomId} connecting to #${channel.toLowerCase()}`)
    } catch (err) {
      console.error('[Twitch] Connect failed:', err)
      socket.emit('error', 'Échec de la connexion au chat Twitch')
    }
  })

  // ─── twitch:disconnect (host only) ─────────────────────────────
  socket.on('twitch:disconnect', async () => {
    const roomId = socket.data.roomId
    if (!roomId) return
    try {
      const tierList = await TierListModel.findOne({ roomId }).select('ownerId').lean()
      if (!tierList || tierList.ownerId !== socket.id) return
      disconnectTwitchChat(roomId)
      io.in(roomId).emit('twitch:status', { connected: false, channel: '' })
      console.log(`[Twitch] Room ${roomId} disconnected from Twitch chat`)
    } catch (err) {
      console.error('[Twitch] Disconnect failed:', err)
    }
  })

  // ─── chat:send ─────────────────────────────────────────────────
  socket.on('chat:send', async (data) => {
    const roomId = socket.data.roomId
    if (!roomId) return

    const text = sanitize(data?.text ?? '', 500)
    if (!text) return

    if (containsBannedWord(text)) {
      socket.emit('error', 'Message bloqué : langage inapproprié')
      return
    }

    try {
      const tierList = await TierListModel.findOne({ roomId }).select('ownerId').lean()

      // Resolve avatar once per connection, then reuse it for every message
      if (socket.data.avatar === undefined) {
        const authUserId = await getAuthUserId(socket)
        let avatar = ''
        if (authUserId) {
          const u = await UserModel.findById(authUserId).select('avatar').lean().catch(() => null)
          if (u && (u as any).avatar) avatar = (u as any).avatar
        }
        socket.data.avatar = avatar
      }

      const message = {
        id: randomUUID(),
        userId: socket.id,
        username: socket.data.username || 'Anonymous',
        color: socket.data.color || '#9147ff',
        ...(socket.data.avatar ? { avatar: socket.data.avatar } : {}),
        text,
        isHost: tierList?.ownerId === socket.id,
        timestamp: Date.now(),
      }

      io.in(roomId).emit('chat:message', message)
    } catch (err) {
      console.error('[Room] Chat send failed:', err)
    }
  })

  // ─── disconnect ─────────────────────────────────────────────────
  socket.on('disconnect', () => {
    leaveCurrentRoom(io, socket)
  })
}

// ─── Helpers ──────────────────────────────────────────────────────

function leaveCurrentRoom(io: TypedServer, socket: TypedSocket): void {
  const roomId = socket.data.roomId
  if (!roomId) return

  socket.leave(roomId)
  socket.to(roomId).emit('room:user-left', socket.id)
  socket.data.roomId = null
  console.log(`[Room] ${socket.data.username ?? socket.id} left room ${roomId}`)

  // Tear down the Twitch bridge once the room is empty
  setImmediate(async () => {
    try {
      const remaining = await io.in(roomId).fetchSockets()
      if (remaining.length === 0) disconnectTwitchChat(roomId)
    } catch { /* room already gone */ }
  })
}

async function buildRoomState(io: TypedServer, roomId: string): Promise<Room | null> {
  const tierList = await TierListModel.findOne({ roomId })
  if (!tierList) return null

  // Get connected users in this room (deduplicate by username)
  const connectedSockets = await io.in(roomId).fetchSockets()
  const seen = new Set<string>()
  const users: RoomUser[] = []
  for (const s of connectedSockets) {
    const username = s.data.username || 'Anonymous'
    if (!seen.has(username)) {
      seen.add(username)
      users.push({ id: s.id, username, color: s.data.color || '#9147ff' })
    }
  }

  return {
    id: roomId,
    tierList: {
      id: tierList._id!.toString(),
      title: tierList.title,
      rows: tierList.rows.map((r) => ({
        id: r.id,
        label: r.label,
        color: r.color,
        items: r.items.map((i) => ({ id: i.id, imageUrl: i.imageUrl, label: i.label })),
      })),
      pool: tierList.pool.map((i) => ({ id: i.id, imageUrl: i.imageUrl, label: i.label })),
      ownerId: tierList.ownerId,
      createdAt: tierList.createdAt.toISOString(),
      updatedAt: tierList.updatedAt.toISOString(),
    },
    users,
    hostId: tierList.ownerId,
    isLocked: tierList.isLocked ?? false,
    isFocusMode: tierList.isFocusMode ?? false,
    isVoteMode: tierList.isVoteMode ?? false,
  }
}

async function generateRoomId(): Promise<string> {
  // No look-alike characters (0/O, 1/I) — codes are read aloud and typed.
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'
  for (let attempt = 0; attempt < 10; attempt++) {
    const len = attempt < 5 ? 6 : 8
    let id = ''
    for (let i = 0; i < len; i++) id += alphabet[randomInt(alphabet.length)]
    if (!await TierListModel.exists({ roomId: id })) return id
  }
  throw new Error('Could not allocate a room id')
}

function generateUserColor(): string {
  const colors = ['#9147ff', '#00c853', '#ff9800', '#eb0400', '#2196f3', '#e91e63', '#00bcd4']
  return colors[Math.floor(Math.random() * colors.length)]!
}

