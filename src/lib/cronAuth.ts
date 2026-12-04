import { timingSafeEqual } from 'node:crypto'

/** Tâches planifiées : en-tête « Authorization: Bearer <CRON_SECRET> » obligatoire. */
export function isAuthorized(req: Request): boolean {
  const secret = process.env.CRON_SECRET
  if (!secret) return false
  const given = req.headers.get('authorization') || ''
  const expected = `Bearer ${secret}`
  const a = Buffer.from(given)
  const b = Buffer.from(expected)
  return a.length === b.length && timingSafeEqual(a, b)
}
