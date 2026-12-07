// The editor is loaded only when a note, a day or a dashboard opens. These listeners are installed
// from main.ts so a file dropped before that — login, Settings, the calendar — is not opened.
// uploads.ts replaces the refusal with the real handlers once it has loaded. This file must not
// import the editor.

type FileDropHandlers = {
  dragover: (event: DragEvent) => void
  drop: (event: DragEvent) => void
  dragleave: (event: DragEvent) => void
}

let handlers: FileDropHandlers | undefined

export function registerFileDrop(next: FileDropHandlers) {
  handlers = next
}

function fileDrag(event: DragEvent) {
  return !!event.dataTransfer && Array.from(event.dataTransfer.types).includes('Files')
}

/** No editor yet: accept the drag so the browser does not open the file, and show no copy cursor. */
function refuse(event: DragEvent) {
  if (!fileDrag(event)) return
  event.preventDefault()
  event.dataTransfer!.dropEffect = 'none'
}

export function installFileDropListeners() {
  const onDrag = (event: DragEvent) => (handlers ? handlers.dragover(event) : refuse(event))
  // dragenter as well as dragover: WebKit picks the cursor on enter and will not update it later.
  window.addEventListener('dragenter', onDrag)
  window.addEventListener('dragover', onDrag)
  window.addEventListener('drop', (event) => (handlers ? handlers.drop(event) : refuse(event)))
  window.addEventListener('dragleave', (event) => handlers?.dragleave(event))
}
