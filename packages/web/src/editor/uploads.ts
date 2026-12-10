// Images and files into documents: paste, drop, or "/image". Each file becomes an object of the
// space (POST /api/spaces/:id/files) embedded where it landed; images show as pictures (the
// `image` display of objectEmbed). While a file uploads, a placeholder lives in a decoration, not
// in the document, so a save meanwhile or a failed upload leaves nothing broken behind.
import { Extension, type Editor } from '@tiptap/core'
import { Plugin, PluginKey, type EditorState } from '@tiptap/pm/state'
import { Decoration, DecorationSet, type EditorView } from '@tiptap/pm/view'
import { api, MAX_UPLOAD_BYTES } from '../lib/api.ts'
import { t } from '../lib/i18n.ts'
import { registerFileDrop } from '../lib/file-drop.ts'
import { lastError, primeFromObject, refreshCounts, typesById, workspace } from '../lib/state.ts'

type Meta = { add: { id: string; pos: number; file: File; preview?: string } } | { remove: string }

const key = new PluginKey<DecorationSet>('vasta-uploads')

function placeholder(file: File, preview?: string): HTMLElement {
  const box = document.createElement('div')
  box.className = 'vasta-upload'
  box.contentEditable = 'false'
  if (preview) {
    const img = document.createElement('img')
    img.src = preview
    img.alt = ''
    box.appendChild(img)
  }
  const label = document.createElement('span')
  label.textContent = t('editor.upload.uploading', { name: file.name || t('editor.upload.fileFallback') })
  box.appendChild(label)
  return box
}

function findPlaceholder(state: EditorState, id: string): number | undefined {
  return key.getState(state)?.find(undefined, undefined, (spec) => spec.id === id)[0]?.from
}

const isImage = (file: File) => file.type.startsWith('image/')

/** Upload files and embed each where `pos` was (mapped through edits made meanwhile). */
export function uploadFiles(view: EditorView, files: File[], pos: number) {
  const spaceId = workspace.space?.id
  if (!spaceId) return
  for (const file of files) {
    if (file.size > MAX_UPLOAD_BYTES) {
      lastError.value = t('editor.upload.tooLarge', { name: file.name, mb: MAX_UPLOAD_BYTES / 1024 / 1024 })
      continue
    }
    const id = Math.random().toString(36).slice(2)
    const preview = isImage(file) ? URL.createObjectURL(file) : undefined
    view.dispatch(view.state.tr.setMeta(key, { add: { id, pos, file, preview } } satisfies Meta))
    api
      .uploadFile(spaceId, file)
      .then((object) => {
        primeFromObject(object)
        void refreshCounts()
        const at = findPlaceholder(view.state, id)
        if (at === undefined || view.isDestroyed) return
        const display = typesById.value.get(object.typeId)?.system === 'image' ? 'image' : 'inline'
        const node = view.state.schema.nodes.objectEmbed!.create({ objectId: object.id, display })
        const tr = view.state.tr.setMeta(key, { remove: id } satisfies Meta)
        const $at = tr.doc.resolve(at)
        // An empty line becomes the picture; otherwise the picture goes below the line.
        if ($at.parent.isTextblock && !$at.parent.content.size && $at.depth > 0) tr.replaceWith($at.before(), $at.after(), node)
        else tr.insert($at.depth > 0 ? $at.after() : at, node)
        view.dispatch(tr)
      })
      .catch((error: Error) => {
        lastError.value = t('editor.upload.failed', { name: file.name, error: error.message })
        if (!view.isDestroyed) view.dispatch(view.state.tr.setMeta(key, { remove: id } satisfies Meta))
      })
      .finally(() => preview && setTimeout(() => URL.revokeObjectURL(preview), 5000))
  }
}

/** Open the file picker (photo library and camera on phones) and upload what was chosen. */
export function pickImages(editor: Editor) {
  const input = document.createElement('input')
  input.type = 'file'
  input.accept = 'image/*'
  input.multiple = true
  input.addEventListener('change', () => {
    const files = [...(input.files ?? [])]
    if (files.length) uploadFiles(editor.view, files, editor.state.selection.from)
  })
  input.click()
}

const filesOf = (data: DataTransfer | null | undefined) => [...(data?.files ?? [])]

// The editor is only as tall as its text, so a file dropped on the rest of the note never reaches
// handleDrop. The window listeners live in lib/file-drop.ts from startup; these handlers take over
// once this module loads. On a note the file is embedded, and anywhere else the drop is ignored.
const editors = new Set<EditorView>()
let dropLine: HTMLElement | undefined

const fileDrag = (event: DragEvent) => !!event.dataTransfer && Array.from(event.dataTransfer.types).includes('Files')

/** Whiteboards and dashboards already accept their own drags; a file dropped there is ignored. */
const keepsOwnDrops = (target: EventTarget | null) => target instanceof Element && !!target.closest('.whiteboard, .dashboard')

function noteOf(target: EventTarget | null): HTMLElement | undefined {
  if (!(target instanceof Element) || keepsOwnDrops(target)) return
  const article = target.closest('article')
  if (!(article instanceof HTMLElement)) return
  for (const view of editors) if (view.editable && article.contains(view.dom)) return article
}

/** The editable editor in this note closest to the drop. Read-only embeds sit in the same article and must not take the file. */
function editorAt(article: HTMLElement, y: number): EditorView | undefined {
  let best: EditorView | undefined
  let bestDist = Infinity
  for (const view of editors) {
    if (!view.editable || !article.contains(view.dom)) continue
    const dist = Math.abs(view.dom.getBoundingClientRect().bottom - y)
    if (dist < bestDist) {
      best = view
      bestDist = dist
    }
  }
  return best
}

/**
 * The box the bar is placed in. The block drag's bar uses the same host: the gutter box around the
 * editor, not its parent, which is static and sits 40px to the left of the text.
 */
function dropLineHost(view: EditorView): HTMLElement | null {
  return (view.dom.closest('[data-block-gutter]') as HTMLElement | null) ?? view.dom.parentElement
}

/** The same bar a block drag uses, drawn at the end of the text, which is where this drop lands. */
function showDropLine(view: EditorView) {
  const host = dropLineHost(view)
  if (!host) return
  if (!dropLine) {
    dropLine = document.createElement('div')
    dropLine.className = 'vasta-drop-line'
  }
  if (dropLine.parentElement !== host) host.appendChild(dropLine)
  const hostRect = host.getBoundingClientRect()
  const docRect = view.dom.getBoundingClientRect()
  dropLine.style.top = `${docRect.bottom - hostRect.top - 2}px`
  dropLine.style.left = `${docRect.left - hostRect.left}px`
  dropLine.style.width = `${docRect.width}px`
  dropLine.hidden = false
}

function hideDropLine() {
  dropLine?.remove()
  dropLine = undefined
}

function onFileDragOver(event: DragEvent) {
  if (!fileDrag(event)) return
  // Already accepted: by the text itself, a whiteboard or a dashboard (a file drag can also carry text/uri-list).
  if (event.defaultPrevented) {
    hideDropLine()
    return
  }
  event.preventDefault()
  const target = event.target
  const overText = target instanceof Element && !!target.closest('.vasta-doc')
  const article = noteOf(target)
  const view = !overText && article ? editorAt(article, event.clientY) : undefined
  if (view) showDropLine(view)
  else hideDropLine()
  // A read-only embedded block is text too, but takes nothing.
  if (event.dataTransfer) event.dataTransfer.dropEffect = view ? 'copy' : 'none'
}

/** End of the note, or inside the blank line when that line is the whole note. */
function dropAt(view: EditorView): number {
  const doc = view.state.doc
  const only = doc.childCount === 1 ? doc.firstChild : null
  if (only?.type.name === 'paragraph' && !only.content.size) return 1
  return doc.content.size
}

function onFileDrop(event: DragEvent) {
  if (!fileDrag(event)) return
  event.preventDefault()
  hideDropLine()
  const target = event.target
  // The editor's own handleDrop already placed a drop on the text; a read-only embed takes none.
  if (target instanceof Element && target.closest('.vasta-doc')) return
  const files = filesOf(event.dataTransfer)
  const article = noteOf(target)
  if (!files.length || !article) return
  const view = editorAt(article, event.clientY)
  if (view) uploadFiles(view, files, dropAt(view))
}

function onFileDragLeave(event: DragEvent) {
  if (!dropLine) return
  const next = event.relatedTarget
  const article = dropLine.parentElement?.closest('article')
  if (article && next instanceof Node && article.contains(next)) return
  hideDropLine()
}

function watchEditor(view: EditorView) {
  editors.add(view)
}

function unwatchEditor(view: EditorView) {
  editors.delete(view)
  if (dropLine && dropLine.parentElement === dropLineHost(view)) hideDropLine()
}

registerFileDrop({ dragover: onFileDragOver, drop: onFileDrop, dragleave: onFileDragLeave })

export const Uploads = Extension.create({
  name: 'vastaUploads',
  addProseMirrorPlugins() {
    return [
      new Plugin<DecorationSet>({
        key,
        state: {
          init: () => DecorationSet.empty,
          apply(tr, set) {
            set = set.map(tr.mapping, tr.doc)
            const meta = tr.getMeta(key) as Meta | undefined
            if (meta && 'add' in meta) {
              const { id, pos, file, preview } = meta.add
              set = set.add(tr.doc, [Decoration.widget(pos, () => placeholder(file, preview), { id, side: 1 })])
            } else if (meta && 'remove' in meta) {
              set = set.remove(set.find(undefined, undefined, (spec) => spec.id === meta.remove))
            }
            return set
          },
        },
        props: {
          decorations: (state) => key.getState(state),
          handlePaste: (view, event) => {
            const files = filesOf(event.clipboardData)
            if (!files.length) return false
            uploadFiles(view, files, view.state.selection.from)
            return true
          },
          handleDrop: (view, event, _slice, moved) => {
            const files = filesOf(event.dataTransfer)
            if (moved || !files.length) return false
            const found = view.posAtCoords({ left: event.clientX, top: event.clientY })
            uploadFiles(view, files, found?.pos ?? view.state.selection.from)
            return true
          },
        },
        view(editorView) {
          watchEditor(editorView)
          return { destroy: () => unwatchEditor(editorView) }
        },
      }),
    ]
  },
})
