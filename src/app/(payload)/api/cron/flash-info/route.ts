import { isAuthorized } from '@/lib/cronAuth'
import { errorMessage } from '@/lib/format'
import { refreshFlashInfo } from '@/lib/flashInfo'
import { getClient } from '@/lib/queries'

/**
 * GET /api/cron/flash-info  (?dry=1 pour voir la sélection sans rien changer)
 * Met en Flash info (bandeau « En direct ») les articles les plus lus de Politique, Société
 * et Sports des 7 derniers jours, et retire la case aux articles de ces rubriques sortis du
 * classement. Lancée chaque jour par .github/workflows/flash-info-cron.yml.
 * Protégée par l'en-tête « Authorization: Bearer <CRON_SECRET> ».
 */
export const dynamic = 'force-dynamic'

export async function GET(req: Request) {
  if (!isAuthorized(req)) {
    return Response.json({ error: 'Non autorisé' }, { status: 401 })
  }
  const dryRun = new URL(req.url).searchParams.get('dry') === '1'
  try {
    const payload = await getClient()
    const result = await refreshFlashInfo(payload, { dryRun })
    return Response.json({ ok: true, ...result })
  } catch (err) {
    return Response.json({ ok: false, error: errorMessage(err) }, { status: 500 })
  }
}
