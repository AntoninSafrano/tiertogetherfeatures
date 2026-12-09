import { Router } from 'express'
import passport from 'passport'
import { Strategy as GoogleStrategy } from 'passport-google-oauth20'
import bcrypt from 'bcrypt'
import crypto from 'crypto'
import { Resend } from 'resend'
import rateLimit from 'express-rate-limit'
import type { Request, Response } from 'express'
import { UserModel } from '../models/User'
import { TierListModel } from '../models/TierList'
import { ReportModel } from '../models/Report'
import { env } from '../config/env'
import { containsBannedWord } from '../middleware/moderation'
import { signAuthToken, verifyAuthToken, forgetCachedUser } from '../lib/authToken'

const router = Router()
const resend = env.RESEND_API_KEY ? new Resend(env.RESEND_API_KEY) : null
const isProd = env.NODE_ENV === 'production'

// ─── Input helpers ──────────────────────────────────────────────────
// Body fields are `unknown` until proven to be strings: an object like
// {"$gt": ""} must never reach a Mongo query, and `.length`/`.toLowerCase()`
// on a non-string used to crash the handler (500).
function str(v: unknown, maxLen = 500): string {
  return typeof v === 'string' ? v.trim().slice(0, maxLen) : ''
}

function sanitizeInput(s: string, maxLen = 500): string {
  return s.replace(/[${}<>]/g, '').trim().slice(0, maxLen)
}

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/
function readEmail(v: unknown): string | null {
  const e = str(v, 254).toLowerCase()
  return EMAIL_RE.test(e) ? e : null
}

function readCode(v: unknown): string | null {
  const c = str(String(v ?? ''), 6)
  return /^\d{6}$/.test(c) ? c : null
}

function safeEqual(a: string | undefined, b: string): boolean {
  if (!a || a.length !== b.length) return false
  return crypto.timingSafeEqual(Buffer.from(a), Buffer.from(b))
}

/** RGPD minimisation: never write full addresses to the logs. */
function maskEmail(email: string): string {
  const [name = '', domain = ''] = email.split('@')
  return `${name.slice(0, 2)}***@${domain}`
}

const PASSWORD_MIN = 8
const PASSWORD_MAX = 128
const MAX_CODE_ATTEMPTS = 5

// A07: Account lockout tracking
const loginAttempts = new Map<string, { count: number; lockedUntil: number }>()

const authLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 10,
  message: { error: 'Trop de tentatives, réessayez dans 15 minutes.' },
  standardHeaders: true,
  legacyHeaders: false,
})

async function sendCodeEmail(to: string, subject: string, intro: string, code: string, expiry: string): Promise<void> {
  if (!resend) {
    // Dev only: no mail provider configured, print the code for testing.
    if (!isProd) console.log(`[Auth] Code for ${maskEmail(to)}: ${code}`)
    else console.warn('[Auth] RESEND_API_KEY missing — verification email not sent')
    return
  }
  try {
    await resend.emails.send({
      from: env.RESEND_FROM_EMAIL,
      to,
      subject,
      html: `
        <div style="font-family:system-ui,sans-serif;max-width:480px;margin:auto;padding:24px">
          <h2 style="margin:0 0 12px">TierTogether</h2>
          <p>${intro}</p>
          <p style="font-size:32px;letter-spacing:8px;font-family:monospace;font-weight:bold;margin:24px 0">${code}</p>
          <p style="color:#666">Ce code expire dans ${expiry}. Si vous n'êtes pas à l'origine de cette demande, ignorez cet e-mail.</p>
        </div>
      `,
    })
  } catch (err) {
    console.error('[Auth] Email sending failed:', (err as Error).message)
  }
}

function publicUser(user: any) {
  return {
    id: user._id.toString(),
    displayName: user.displayName,
    avatar: user.avatar,
    email: user.email,
  }
}

const cookieOptions = {
  httpOnly: true,
  secure: isProd,
  sameSite: 'lax' as const,
  maxAge: 7 * 24 * 60 * 60 * 1000,
  path: '/',
}

function setSession(res: Response, user: any): void {
  res.cookie('token', signAuthToken(user._id.toString(), user.tokenVersion ?? 0), cookieOptions)
}

function clearSession(res: Response): void {
  const { maxAge: _maxAge, ...opts } = cookieOptions
  res.clearCookie('token', opts)
}

// ─── Google OAuth ───────────────────────────────────────────────────
passport.use(
  new GoogleStrategy(
    {
      clientID: env.GOOGLE_CLIENT_ID,
      clientSecret: env.GOOGLE_CLIENT_SECRET,
      callbackURL: isProd
        ? `${env.CLIENT_URL}/auth/google/callback`
        : '/auth/google/callback',
    },
    async (_accessToken, _refreshToken, profile, done) => {
      try {
        const googleEmail = profile.emails?.[0]?.value?.toLowerCase() || ''
        const googleVerified = (profile as any)._json?.email_verified !== false

        let user = await UserModel.findOne({ googleId: profile.id })

        if (!user && googleEmail && googleVerified) {
          user = await UserModel.findOne({ email: googleEmail })
          if (user) {
            // Pre-account-takeover guard: if someone registered this address
            // with a password but never proved they own it, that password
            // may belong to an attacker. Google proves ownership, so the
            // unverified password is dropped before linking.
            if (!user.emailVerified) {
              user.passwordHash = undefined
              user.authProvider = 'google'
              user.tokenVersion = (user.tokenVersion ?? 0) + 1
            }
            user.googleId = profile.id
            user.emailVerified = true
            user.avatar = user.avatar || profile.photos?.[0]?.value || ''
            user.verificationToken = undefined
            user.verificationTokenExpiresAt = undefined
            await user.save()
            forgetCachedUser(user._id.toString())
          }
        }

        if (!user) {
          if (!googleEmail) {
            done(new Error('Google account has no email'))
            return
          }
          user = await UserModel.create({
            googleId: profile.id,
            displayName: sanitizeInput(profile.displayName || 'Joueur', 30) || 'Joueur',
            avatar: profile.photos?.[0]?.value || '',
            email: googleEmail,
            emailVerified: true,
            authProvider: 'google',
          })
        }

        done(null, user)
      } catch (err) {
        done(err as Error)
      }
    },
  ),
)

router.get(
  '/auth/google',
  passport.authenticate('google', { scope: ['profile', 'email'], session: false }),
)

router.get(
  '/auth/google/callback',
  passport.authenticate('google', { session: false, failureRedirect: `${env.CLIENT_URL}/auth?error=google` }),
  (req: Request, res: Response) => {
    setSession(res, req.user as any)
    res.redirect(env.CLIENT_URL)
  },
)

// ─── Email / password ───────────────────────────────────────────────
router.post('/auth/register', authLimiter, async (req: Request, res: Response) => {
  try {
    const email = readEmail(req.body?.email)
    const password = typeof req.body?.password === 'string' ? req.body.password : ''
    const displayName = sanitizeInput(str(req.body?.displayName, 60), 30)

    if (!email) {
      res.status(400).json({ error: 'Adresse e-mail invalide' })
      return
    }
    if (!displayName || displayName.length < 2) {
      res.status(400).json({ error: 'Le pseudo doit faire au moins 2 caractères' })
      return
    }
    if (containsBannedWord(displayName)) {
      res.status(400).json({ error: 'Ce pseudo contient un mot interdit' })
      return
    }
    if (password.length < PASSWORD_MIN || password.length > PASSWORD_MAX) {
      res.status(400).json({ error: `Le mot de passe doit contenir entre ${PASSWORD_MIN} et ${PASSWORD_MAX} caractères` })
      return
    }

    const passwordHash = await bcrypt.hash(password, 12)
    const verificationToken = crypto.randomInt(100000, 1000000).toString()
    const verificationTokenExpiresAt = new Date(Date.now() + 24 * 60 * 60 * 1000)

    const existing = await UserModel.findOne({ email })
    if (existing) {
      // An address that was registered but never verified is not "taken":
      // whoever controls the mailbox can start over (typo'd password, lost
      // code, or someone squatting an address that isn't theirs).
      const reclaimable = !existing.emailVerified && !existing.googleId
      if (!reclaimable) {
        res.status(409).json({ error: 'Un compte existe déjà avec cet e-mail. Connectez-vous ou réinitialisez le mot de passe.' })
        return
      }
      existing.passwordHash = passwordHash
      existing.displayName = displayName
      existing.verificationToken = verificationToken
      existing.verificationTokenExpiresAt = verificationTokenExpiresAt
      existing.codeAttempts = 0
      await existing.save()
    } else {
      await UserModel.create({
        email,
        passwordHash,
        displayName,
        emailVerified: false,
        verificationToken,
        verificationTokenExpiresAt,
        authProvider: 'email',
      })
    }

    await sendCodeEmail(email, 'Votre code TierTogether', 'Bienvenue ! Voici votre code de vérification :', verificationToken, '24 heures')

    res.status(201).json({
      success: true,
      message: 'Compte créé. Vérifiez votre e-mail pour le code de vérification.',
    })
  } catch (err) {
    console.error('[Auth] Register failed:', err)
    res.status(500).json({ error: 'Échec de l\'inscription' })
  }
})

router.post('/auth/login', authLimiter, async (req: Request, res: Response) => {
  try {
    const email = readEmail(req.body?.email)
    const password = typeof req.body?.password === 'string' ? req.body.password : ''

    if (!email || !password) {
      res.status(400).json({ error: 'E-mail et mot de passe requis' })
      return
    }

    const attempts = loginAttempts.get(email) || { count: 0, lockedUntil: 0 }
    if (attempts.lockedUntil > Date.now()) {
      const minutesLeft = Math.ceil((attempts.lockedUntil - Date.now()) / 60000)
      res.status(429).json({ error: `Compte temporairement verrouillé. Réessayez dans ${minutesLeft} minute(s).` })
      return
    }

    const user = await UserModel.findOne({ email })
    const isValid = !!user?.passwordHash && password.length <= PASSWORD_MAX
      && await bcrypt.compare(password, user.passwordHash)

    if (!user || !isValid) {
      attempts.count++
      if (attempts.count >= 5) {
        attempts.lockedUntil = Date.now() + 15 * 60 * 1000
        attempts.count = 0
        console.warn(`[SECURITY] Login locked for ${maskEmail(email)}`)
      }
      loginAttempts.set(email, attempts)
      const googleOnly = user && !user.passwordHash && user.googleId
      res.status(401).json({
        error: googleOnly
          ? 'Ce compte utilise la connexion Google. Cliquez sur « Continuer avec Google ».'
          : 'E-mail ou mot de passe invalide',
      })
      return
    }

    if (!user.emailVerified) {
      res.status(403).json({ error: 'E-mail non vérifié', needsVerification: true })
      return
    }

    loginAttempts.delete(email)
    setSession(res, user)
    res.json({ user: publicUser(user) })
  } catch (err) {
    console.error('[Auth] Login failed:', err)
    res.status(500).json({ error: 'Échec de la connexion' })
  }
})

router.post('/auth/verify-email', authLimiter, async (req: Request, res: Response) => {
  try {
    const email = readEmail(req.body?.email)
    const code = readCode(req.body?.code)
    if (!email || !code) {
      res.status(400).json({ error: 'E-mail et code à 6 chiffres requis' })
      return
    }

    const user = await UserModel.findOne({ email })
    if (!user || user.emailVerified || !user.verificationToken) {
      res.status(400).json({ error: 'Code de vérification invalide' })
      return
    }

    if (user.verificationTokenExpiresAt && user.verificationTokenExpiresAt < new Date()) {
      res.status(400).json({ error: 'Code expiré. Demandez-en un nouveau.' })
      return
    }

    if (!safeEqual(user.verificationToken, code)) {
      user.codeAttempts = (user.codeAttempts ?? 0) + 1
      if (user.codeAttempts >= MAX_CODE_ATTEMPTS) {
        // Burn the code: a 6-digit code must not be brute-forceable.
        user.verificationToken = undefined
        user.verificationTokenExpiresAt = undefined
        user.codeAttempts = 0
        await user.save()
        res.status(400).json({ error: 'Trop d\'essais. Demandez un nouveau code.' })
        return
      }
      await user.save()
      res.status(400).json({ error: `Code invalide (${MAX_CODE_ATTEMPTS - user.codeAttempts} essai(s) restant(s))` })
      return
    }

    user.emailVerified = true
    user.verificationToken = undefined
    user.verificationTokenExpiresAt = undefined
    user.codeAttempts = 0
    await user.save()

    setSession(res, user)
    res.json({ success: true, user: publicUser(user) })
  } catch (err) {
    console.error('[Auth] Verify failed:', err)
    res.status(500).json({ error: 'Échec de la vérification' })
  }
})

router.post('/auth/resend-verification', authLimiter, async (req: Request, res: Response) => {
  const genericOk = { success: true, message: 'Si un compte existe, un nouveau code a été envoyé.' }
  try {
    const email = readEmail(req.body?.email)
    if (!email) {
      res.status(400).json({ error: 'E-mail requis' })
      return
    }

    const user = await UserModel.findOne({ email })
    if (!user || user.emailVerified) {
      res.json(genericOk)
      return
    }

    const verificationToken = crypto.randomInt(100000, 1000000).toString()
    user.verificationToken = verificationToken
    user.verificationTokenExpiresAt = new Date(Date.now() + 24 * 60 * 60 * 1000)
    user.codeAttempts = 0
    await user.save()

    await sendCodeEmail(email, 'Votre nouveau code TierTogether', 'Voici votre nouveau code de vérification :', verificationToken, '24 heures')
    res.json(genericOk)
  } catch (err) {
    console.error('[Auth] Resend verification failed:', err)
    res.status(500).json({ error: 'Échec du renvoi du code' })
  }
})

router.post('/auth/forgot-password', authLimiter, async (req: Request, res: Response) => {
  const genericOk = { success: true, message: 'Si un compte existe, un code de réinitialisation a été envoyé.' }
  try {
    const email = readEmail(req.body?.email)
    if (!email) {
      res.status(400).json({ error: 'E-mail requis' })
      return
    }

    const user = await UserModel.findOne({ email })
    if (!user) {
      res.json(genericOk)
      return
    }

    // Google-only accounts may also set a password this way (they prove
    // mailbox ownership with the code).
    const resetToken = crypto.randomInt(100000, 1000000).toString()
    user.resetToken = resetToken
    user.resetTokenExpiresAt = new Date(Date.now() + 60 * 60 * 1000)
    user.codeAttempts = 0
    await user.save()

    await sendCodeEmail(email, 'Réinitialisation de votre mot de passe TierTogether', 'Voici votre code de réinitialisation :', resetToken, '1 heure')
    res.json(genericOk)
  } catch (err) {
    console.error('[Auth] Forgot password failed:', err)
    res.status(500).json({ error: 'Échec de l\'envoi du code' })
  }
})

router.post('/auth/reset-password', authLimiter, async (req: Request, res: Response) => {
  try {
    const email = readEmail(req.body?.email)
    const code = readCode(req.body?.code)
    const newPassword = typeof req.body?.newPassword === 'string' ? req.body.newPassword : ''

    if (!email || !code) {
      res.status(400).json({ error: 'E-mail et code à 6 chiffres requis' })
      return
    }
    if (newPassword.length < PASSWORD_MIN || newPassword.length > PASSWORD_MAX) {
      res.status(400).json({ error: `Le mot de passe doit contenir entre ${PASSWORD_MIN} et ${PASSWORD_MAX} caractères` })
      return
    }

    const user = await UserModel.findOne({ email })
    if (!user || !user.resetToken) {
      res.status(400).json({ error: 'Code de réinitialisation invalide' })
      return
    }

    if (user.resetTokenExpiresAt && user.resetTokenExpiresAt < new Date()) {
      res.status(400).json({ error: 'Code expiré. Demandez-en un nouveau.' })
      return
    }

    if (!safeEqual(user.resetToken, code)) {
      user.codeAttempts = (user.codeAttempts ?? 0) + 1
      if (user.codeAttempts >= MAX_CODE_ATTEMPTS) {
        user.resetToken = undefined
        user.resetTokenExpiresAt = undefined
        user.codeAttempts = 0
        await user.save()
        res.status(400).json({ error: 'Trop d\'essais. Demandez un nouveau code.' })
        return
      }
      await user.save()
      res.status(400).json({ error: `Code invalide (${MAX_CODE_ATTEMPTS - user.codeAttempts} essai(s) restant(s))` })
      return
    }

    user.passwordHash = await bcrypt.hash(newPassword, 12)
    user.resetToken = undefined
    user.resetTokenExpiresAt = undefined
    user.codeAttempts = 0
    user.emailVerified = true // the code proved mailbox ownership
    // Log out every other session (stolen cookie, shared computer…).
    user.tokenVersion = (user.tokenVersion ?? 0) + 1
    await user.save()
    forgetCachedUser(user._id.toString())
    loginAttempts.delete(email)

    setSession(res, user)
    res.json({ success: true, user: publicUser(user) })
  } catch (err) {
    console.error('[Auth] Reset password failed:', err)
    res.status(500).json({ error: 'Échec de la réinitialisation du mot de passe' })
  }
})

// ─── Session / profile ──────────────────────────────────────────────
router.get('/auth/me', async (req: Request, res: Response) => {
  try {
    const userId = await verifyAuthToken(req.cookies?.token)
    if (!userId) {
      if (req.cookies?.token) clearSession(res)
      res.json({ user: null })
      return
    }
    const user = await UserModel.findById(userId).select('displayName avatar email')
    res.json({ user: user ? publicUser(user) : null })
  } catch {
    res.json({ user: null })
  }
})

router.patch('/auth/me', async (req: Request, res: Response) => {
  try {
    const userId = await verifyAuthToken(req.cookies?.token)
    if (!userId) {
      res.status(401).json({ error: 'Session expirée, reconnectez-vous.' })
      return
    }

    const { displayName, avatar } = req.body as { displayName?: unknown; avatar?: unknown }

    if (typeof displayName !== 'string') {
      res.status(400).json({ error: 'Le pseudo est requis.' })
      return
    }

    const cleaned = sanitizeInput(displayName, 30)
    if (cleaned.length < 2) {
      res.status(400).json({ error: 'Le pseudo doit faire au moins 2 caractères.' })
      return
    }
    if (containsBannedWord(cleaned)) {
      res.status(400).json({ error: 'Ce pseudo contient un mot interdit.' })
      return
    }

    const update: { displayName: string; avatar?: string } = { displayName: cleaned }

    if (avatar !== undefined) {
      if (typeof avatar !== 'string') {
        res.status(400).json({ error: 'Avatar invalide.' })
        return
      }
      const trimmed = avatar.trim().slice(0, 500)
      if (trimmed && !/^https:\/\/(res\.cloudinary\.com|lh\d+\.googleusercontent\.com)\//i.test(trimmed)) {
        res.status(400).json({ error: "URL d'avatar non autorisée." })
        return
      }
      update.avatar = trimmed
    }

    const user = await UserModel.findByIdAndUpdate(userId, update, { new: true })
    if (!user) {
      res.status(404).json({ error: 'Utilisateur introuvable' })
      return
    }

    res.json({ user: publicUser(user) })
  } catch (err) {
    console.error('[Auth] Profile update failed:', err)
    res.status(500).json({ error: 'Échec de la mise à jour du profil' })
  }
})

router.post('/auth/logout', (_req: Request, res: Response) => {
  clearSession(res)
  res.json({ success: true })
})

// ─── RGPD: right of access / portability (art. 15 & 20) ─────────────
router.get('/auth/account/export', async (req: Request, res: Response) => {
  try {
    const userId = await verifyAuthToken(req.cookies?.token)
    if (!userId) {
      res.status(401).json({ error: 'Authentification requise' })
      return
    }
    const user = await UserModel.findById(userId)
      .select('displayName avatar email emailVerified authProvider googleId createdAt updatedAt')
      .lean()
    if (!user) {
      res.status(404).json({ error: 'Utilisateur introuvable' })
      return
    }

    const [lists, voted, reports] = await Promise.all([
      TierListModel.find({ $or: [{ authorId: userId }, { ownerId: userId }] })
        .select('title category isPublic downloads upvotes downvotes coverImage rows pool createdAt updatedAt')
        .lean(),
      TierListModel.find({ 'voters.userId': userId }).select('title voters').lean(),
      ReportModel.find({ reporterId: userId }).select('tierListId reason details status createdAt').lean(),
    ])

    const payload = {
      exportedAt: new Date().toISOString(),
      service: 'TierTogether — https://tiertogether.fr',
      account: {
        id: userId,
        displayName: user.displayName,
        email: user.email,
        avatar: user.avatar,
        emailVerified: user.emailVerified,
        loginMethod: user.authProvider,
        googleLinked: !!(user as any).googleId,
        createdAt: (user as any).createdAt,
        updatedAt: (user as any).updatedAt,
      },
      tierLists: lists.map((l: any) => ({
        id: l._id.toString(),
        title: l.title,
        category: l.category,
        public: l.isPublic,
        downloads: l.downloads,
        upvotes: l.upvotes,
        downvotes: l.downvotes,
        coverImage: l.coverImage,
        rows: (l.rows || []).map((r: any) => ({ label: r.label, items: (r.items || []).map((i: any) => i.label) })),
        unranked: (l.pool || []).map((i: any) => i.label),
        createdAt: l.createdAt,
        updatedAt: l.updatedAt,
      })),
      votes: voted.map((l: any) => ({
        tierListId: l._id.toString(),
        title: l.title,
        vote: (l.voters || []).find((v: any) => v.userId === userId)?.vote,
      })),
      reports,
      note: 'Les messages de chat ne sont pas conservés par TierTogether : ils ne transitent qu\'en direct dans les rooms.',
    }

    res.setHeader('Content-Disposition', 'attachment; filename="tiertogether-mes-donnees.json"')
    res.json(payload)
  } catch (err) {
    console.error('[Auth] Export failed:', err)
    res.status(500).json({ error: 'Échec de l\'export des données' })
  }
})

// ─── RGPD: right to erasure (art. 17) ───────────────────────────────
router.delete('/auth/account', async (req: Request, res: Response) => {
  try {
    const userId = await verifyAuthToken(req.cookies?.token)
    if (!userId) {
      res.status(401).json({ error: 'Authentification requise' })
      return
    }

    // 1. Lists and rooms the user created
    await TierListModel.deleteMany({ $or: [{ authorId: userId }, { ownerId: userId }] })

    // 2. Votes on other people's lists: remove the entry and recompute counts
    await TierListModel.updateMany(
      { 'voters.userId': userId },
      [
        { $set: { voters: { $filter: { input: '$voters', cond: { $ne: ['$$this.userId', userId] } } } } },
        {
          $set: {
            upvotes: { $size: { $filter: { input: '$voters', cond: { $eq: ['$$this.vote', 1] } } } },
            downvotes: { $size: { $filter: { input: '$voters', cond: { $eq: ['$$this.vote', -1] } } } },
          },
        },
      ],
    )

    // 3. Reports filed by the user stay (moderation history) but anonymised
    await ReportModel.updateMany({ reporterId: userId }, { $set: { reporterId: null } })

    // 4. The account itself
    await UserModel.findByIdAndDelete(userId)
    forgetCachedUser(userId)

    clearSession(res)
    res.json({ success: true, message: 'Compte et données supprimés.' })
  } catch (err) {
    console.error('[Auth] Account deletion failed:', err)
    res.status(500).json({ error: 'Échec de la suppression du compte' })
  }
})

export default router
