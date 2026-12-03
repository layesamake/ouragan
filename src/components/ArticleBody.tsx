import type { SerializedEditorState } from '@payloadcms/richtext-lexical/lexical'
import { type JSXConvertersFunction, RichText } from '@payloadcms/richtext-lexical/react'

import { type LexicalNode, paragraphVideoUrl } from '../lib/videoEmbed'
import { VideoEmbed } from './VideoEmbed'

const converters: JSXConvertersFunction = ({ defaultConverters }) => ({
  ...defaultConverters,
  paragraph: (args) => {
    const url = paragraphVideoUrl(args.node as LexicalNode)
    if (url) return <VideoEmbed url={url} />
    const fallback = defaultConverters.paragraph
    return typeof fallback === 'function' ? fallback(args) : null
  },
  blocks: {
    ...defaultConverters.blocks,
    video: ({ node }: { node: { fields: { url?: string; caption?: string | null } } }) =>
      node.fields.url ? <VideoEmbed url={node.fields.url} caption={node.fields.caption} /> : null,
  },
})

/** Texte de l'article, avec vidéos et images intégrées. */
export function ArticleBody({ data }: { data: SerializedEditorState }) {
  return <RichText data={data} converters={converters} className="prose" />
}
