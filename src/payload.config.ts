import { postgresAdapter } from '@payloadcms/db-postgres'
import { sqliteAdapter } from '@payloadcms/db-sqlite'
import { s3Storage } from '@payloadcms/storage-s3'
import { lexicalEditor } from '@payloadcms/richtext-lexical'
import { fr } from '@payloadcms/translations/languages/fr'
import path from 'path'
import { buildConfig } from 'payload'
import { fileURLToPath } from 'url'
import sharp from 'sharp'

import { ensureDefaultCategories } from './lib/defaultCategories'
import { convertLegacyMedia } from './lib/legacyMedia'
import { deleteEmptyDrafts } from './lib/emptyDrafts'
import { ensureDefaultRadios } from './lib/defaultRadios'
import { migrations } from './migrations'
import { Articles } from './collections/Articles'
import { Authors } from './collections/Authors'
import { Categories } from './collections/Categories'
import { Comments } from './collections/Comments'
import { LiveEntries } from './collections/LiveEntries'
import { Lives } from './collections/Lives'
import { Media } from './collections/Media'
import { Radios } from './collections/Radios'
import { Users } from './collections/Users'
import { SocialLinks } from './globals/SocialLinks'

const filename = fileURLToPath(import.meta.url)
const dirname = path.dirname(filename)

// URL publique du bucket (Supabase Storage) : les images sont servies directement
// par le CDN de Supabase au lieu de transiter par le serveur Node.
const s3PublicUrl =
  process.env.S3_PUBLIC_URL ||
  (process.env.S3_ENDPOINT && process.env.S3_BUCKET
    ? process.env.S3_ENDPOINT.replace('.storage.supabase.co/storage/v1/s3', '.supabase.co') +
      `/storage/v1/object/public/${process.env.S3_BUCKET}`
    : '')

const databaseUrl = process.env.DATABASE_URL || 'file:./ouragan.db'

// DATABASE_URL commençant par "file:" => SQLite (développement local),
// sinon PostgreSQL (production).
const db = databaseUrl.startsWith('file:')
  ? sqliteAdapter({ client: { url: databaseUrl } })
  : postgresAdapter({
      pool: { connectionString: databaseUrl },
      migrationDir: path.resolve(dirname, 'migrations'),
      // En production, les migrations s'appliquent automatiquement au démarrage.
      prodMigrations: migrations,
    })

export default buildConfig({
  serverURL: process.env.NEXT_PUBLIC_SERVER_URL || '',
  admin: {
    user: Users.slug,
    importMap: {
      baseDir: path.resolve(dirname),
    },
    meta: {
      titleSuffix: ' — Ouragan.sn',
      // Favicon du back-office : la tornade du logo Ouragan.
      icons: [
        { rel: 'icon', type: 'image/png', url: '/icon.png' },
        { rel: 'apple-touch-icon', type: 'image/png', url: '/icon.png' },
      ],
    },
    // Garde le rédacteur connecté tant que l'onglet est ouvert.
    autoRefresh: true,
    // Pas d'appel à Gravatar : avatar simple, sans service externe.
    avatar: 'default',
    components: {
      graphics: {
        Logo: '/components/admin/Graphics#Logo',
        Icon: '/components/admin/Graphics#Icon',
      },
      afterNavLinks: ['/components/admin/StatsNavLink#StatsNavLink'],
      actions: ['/components/admin/HeaderActions#HeaderActions'],
      views: {
        dashboard: { Component: '/components/admin/Dashboard#Dashboard' },
        statistiques: {
          Component: '/components/admin/Statistics#Statistics',
          path: '/statistiques',
          meta: { title: 'Statistiques' },
        },
      },
    },
  },
  i18n: {
    supportedLanguages: { fr },
    fallbackLanguage: 'fr',
  },
  collections: [Articles, Comments, Lives, LiveEntries, Media, Categories, Authors, Radios, Users],
  globals: [SocialLinks],
  editor: lexicalEditor(),
  secret: process.env.PAYLOAD_SECRET || '',
  typescript: {
    outputFile: path.resolve(dirname, 'payload-types.ts'),
  },
  db,
  sharp,
  // Au démarrage : si aucune rubrique n'existe encore, crée les 6 rubriques du site.
  onInit: async (payload) => {
    // Crée les rubriques manquantes (ex. Afrique et International ajoutées après la mise en ligne).
    await ensureDefaultCategories(payload).catch((err) => payload.logger.error(err))
    await ensureDefaultRadios(payload).catch((err) => payload.logger.error(err))
    // Brouillons vides laissés par « Nouvel article » : ils bloquent la publication groupée.
    await deleteEmptyDrafts(payload).catch((err) => payload.logger.error(err))
    // Anciennes photos JPEG/PNG : converties une fois en WebP (ne fait rien ensuite).
    await convertLegacyMedia(payload).catch((err) => payload.logger.error(err))
  },
  plugins: [
    // Images stockées dans Supabase Storage (compatible S3) quand S3_BUCKET est défini ;
    // sinon, sur le disque local (dossier /media), pratique en développement.
    s3Storage({
      enabled: Boolean(process.env.S3_BUCKET),
      collections: {
        media: s3PublicUrl
          ? {
              disablePayloadAccessControl: true,
              generateFileURL: ({ filename, prefix }) =>
                `${s3PublicUrl}/${prefix ? `${prefix}/` : ''}${encodeURIComponent(filename)}`,
            }
          : true,
      },
      bucket: process.env.S3_BUCKET || '',
      config: {
        endpoint: process.env.S3_ENDPOINT,
        region: process.env.S3_REGION || 'eu-west-3',
        forcePathStyle: true,
        credentials: {
          accessKeyId: process.env.S3_ACCESS_KEY_ID || '',
          secretAccessKey: process.env.S3_SECRET_ACCESS_KEY || '',
        },
      },
    }),
  ],
})
