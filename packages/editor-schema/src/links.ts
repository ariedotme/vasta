// The link types (URL schemes) Vasta treats as clickable links: the editor, previews, URL
// properties and the server's page import use this list, and the desktop app reads the same JSON
// file at compile time (include_str!), so adding a type is one line in link-schemes.json.
// javascript:, data:, vbscript: and file: never go on it. No TipTap import: the server uses this.
import schemes from './link-schemes.json' with { type: 'json' }

export const LINK_SCHEMES: readonly string[] = schemes

// What browsers ignore inside a scheme (tabs, newlines, other control and space characters), the
// set TipTap removes before it checks one, so `java\tscript:` is read as `javascript:`.
const IGNORED = /[\0-\x20\x7F-\xA0\u1680\u180E\u2000-\u2029\u202F\u205F\u3000]/g

/** The lowercased scheme of an href (`message` for `Message://x`), or undefined when it has none (a relative link, `#top`). */
export function linkScheme(href: string): string | undefined {
  return href.replace(IGNORED, '').match(/^([a-z][a-z0-9+.-]*):/i)?.[1]?.toLowerCase()
}

/** Whether an href has a scheme and it is on the list. */
export function isAllowedLink(href: string): boolean {
  const scheme = linkScheme(href)
  return scheme !== undefined && LINK_SCHEMES.includes(scheme)
}
