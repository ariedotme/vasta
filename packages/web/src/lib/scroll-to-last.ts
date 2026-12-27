/** Scrolls the list's last item into view, so a row just added at the end of a long list is seen. */
export function scrollLastIntoView(list: HTMLElement | null | undefined) {
  list?.lastElementChild?.scrollIntoView({ block: 'nearest', behavior: 'smooth' })
}
