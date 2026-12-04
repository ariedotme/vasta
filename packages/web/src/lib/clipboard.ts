// Copying text. navigator.clipboard exists only in secure contexts (https, localhost): a server
// opened at a LAN address over plain http has none, but the older copy command still works there.

/** Put text on the clipboard; rejects, like `navigator.clipboard.writeText`, when nothing could. */
export async function copyText(text: string): Promise<void> {
  if (navigator.clipboard) {
    try {
      return await navigator.clipboard.writeText(text)
    } catch {
      // Refused (no permission, the page not focused): try the copy command.
    }
  }
  if (!copyWithCommand(text)) throw new Error('Could not copy to the clipboard')
}

/** The copy command copies the selection: select the text in a hidden field, then put focus and selection back. */
function copyWithCommand(text: string): boolean {
  const focused = document.activeElement as HTMLElement | null
  const selection = document.getSelection()
  // Anchor and focus rather than a range, which would turn a selection made backwards around.
  const ends = selection?.anchorNode && selection.focusNode ? [selection.anchorNode, selection.anchorOffset, selection.focusNode, selection.focusOffset] as const : undefined
  const field = focused instanceof HTMLInputElement || focused instanceof HTMLTextAreaElement ? focused : undefined
  const fieldRange = field ? [field.selectionStart, field.selectionEnd, field.selectionDirection] as const : undefined
  const box = document.createElement('textarea')
  box.value = text
  // Read-only and 16px: no keyboard and no zoom on iOS.
  box.readOnly = true
  box.style.cssText = 'position:fixed;top:0;left:0;opacity:0;font-size:16px'
  document.body.append(box)
  try {
    box.select()
    box.setSelectionRange(0, text.length)
    return document.execCommand('copy')
  } catch {
    return false
  } finally {
    box.remove()
    focused?.focus({ preventScroll: true })
    if (field && fieldRange && fieldRange[0] !== null && fieldRange[1] !== null) field.setSelectionRange(fieldRange[0], fieldRange[1], fieldRange[2] ?? undefined)
    else if (selection && ends) selection.setBaseAndExtent(...ends)
  }
}
