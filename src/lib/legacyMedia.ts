import type { Payload } from 'payload'

/**
 * Les toutes premières photos (avant la compression automatique) sont restées en JPEG ou PNG,
 * avec leurs tailles réduites dans le même format. On les renvoie une fois dans la médiathèque :
 * Payload les convertit en WebP (comme toute nouvelle photo), recrée les tailles et supprime
 * les anciens fichiers. Les articles gardent le même lien vers la photo (même identifiant).
 */
export async function convertLegacyMedia(payload: Payload) {
  const { docs } = await payload.find({
    collection: 'media',
    where: { mimeType: { not_equals: 'image/webp' } },
    limit: 50,
    depth: 0,
    overrideAccess: true,
  })
  for (const doc of docs) {
    if (!doc.url || !doc.mimeType?.startsWith('image/') || doc.mimeType === 'image/svg+xml')
      continue
    try {
      const url = doc.url.startsWith('http')
        ? doc.url
        : `${process.env.NEXT_PUBLIC_SERVER_URL || ''}${doc.url}`
      const res = await fetch(url)
      if (!res.ok) throw new Error(`téléchargement impossible (${res.status})`)
      const data = Buffer.from(await res.arrayBuffer())
      await payload.update({
        collection: 'media',
        id: doc.id,
        data: {},
        file: {
          data,
          mimetype: doc.mimeType,
          name: doc.filename || `photo-${doc.id}`,
          size: data.length,
        },
        overrideAccess: true,
      })
      payload.logger.info(`Photo ${doc.filename} convertie en WebP`)
    } catch (err) {
      payload.logger.warn(
        `Photo ${doc.filename} non convertie : ${err instanceof Error ? err.message : err}`,
      )
    }
  }
}
