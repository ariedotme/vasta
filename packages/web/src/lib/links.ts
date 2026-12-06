import { isAllowedLink, linkScheme } from '@vasta/editor-schema/links'

/** Whether a URL property's value shows as a link: it has no scheme (as before) or one on the list (`javascript:` and unknown ones show as text). */
export const showsAsLink = (value: string) => linkScheme(value) === undefined || isAllowedLink(value)
