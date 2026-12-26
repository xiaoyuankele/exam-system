import type { CaptureAttachment } from '../api'

export const mediaLimit = 10 * 1024 * 1024
const memory = new Map<string, Blob>()
const leases = new Map<string, () => Promise<void>>()
const leaseName = (id: string) => 'exam.capture-media:' + id

// Hold a shared lock for each draft referenced by this tab, even if its editor
// is closed. The browser releases the locks on teardown, including crashes.
function protect(id: string) {
  if (!navigator.locks || leases.has(id)) return
  let release!: () => void
  const held = new Promise<void>(resolve => { release = resolve })
  const finished = navigator.locks.request(leaseName(id), { mode:'shared' }, () => held)
  leases.set(id, async () => { release(); await finished })
  void finished.catch(() => leases.delete(id))
}

export function protectTabMedia() {
  try {
    for (const key of Object.keys(sessionStorage)) {
      if (!key.startsWith('exam.capture:') && !key.startsWith('exam.note-image:')) continue
      const id = JSON.parse(sessionStorage.getItem(key) ?? 'null')?.mediaId
      if (typeof id === 'string') protect(id)
    }
  } catch { /* Storage may be disabled. */ }
}

// The tab draft holds only a random key. A 10 MiB recording does not fit in
// sessionStorage, especially after Base64 conversion.
async function store<T>(mode: IDBTransactionMode, action: (obj: IDBObjectStore) => IDBRequest<T>) {
  const db = await new Promise<IDBDatabase>((resolve,reject) => {
    const request = indexedDB.open('study-note-drafts', 1)
    request.onupgradeneeded = () => request.result.createObjectStore('media')
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error)
  })
  try {
    return await new Promise<T>((resolve,reject) => {
      const transaction = db.transaction('media', mode)
      const request = action(transaction.objectStore('media'))
      transaction.oncomplete = () => resolve(request.result)
      transaction.onabort = () => reject(transaction.error)
    })
  } finally { db.close() }
}

export async function keepMedia(id: string, blob: Blob) {
  if (navigator.locks) {
    try {
      protect(id)
      await store('readwrite', obj => obj.put(blob, id))
      return
    } catch { /* Retain the attachment for retries on this page. */ }
  }
  memory.set(id, blob)
}

export function temporaryMedia(id?: string) {
  return !!id && memory.has(id)
}

export async function loadMedia(id: string): Promise<Blob | undefined> {
  return memory.get(id) ?? store('readonly', obj => obj.get(id))
}

export async function forgetMedia(id?: string) {
  if (!id) return
  memory.delete(id)
  const release = leases.get(id)
  leases.delete(id)
  // Wait for our shared lock to be returned before trying the exclusive delete.
  if (release) await release().catch(() => {})
  removeIfUnused(id)
}

function removeIfUnused(id: string) {
  if (!navigator.locks || leases.has(id)) return
  void navigator.locks.request(leaseName(id), { ifAvailable:true }, async lock => {
    if (lock) await store('readwrite', obj => obj.delete(id))
  }).catch(() => { /* Retry during a later sweep. */ })
}

export async function cleanupMedia() {
  if (!navigator.locks) return
  try {
    const cutoff = Date.now() - 24 * 60 * 60 * 1000
    const keys = await store('readonly', obj => obj.getAllKeys())
    for (const id of keys) {
      if (typeof id === 'string' && /^\d+-/.test(id) && Number(id.split('-')[0]) < cutoff) removeIfUnused(id)
    }
  } catch { /* Text-only captures also work without IndexedDB. */ }
}

export function encodeMedia(blob: Blob): Promise<CaptureAttachment> {
  return new Promise((resolve,reject) => {
    const reader = new FileReader()
    reader.onload = () => {
      const mime = blob.type.split(';')[0].toLowerCase()
      resolve({ kind: mime.startsWith('audio/') ? 'audio' : 'image', mime,
        data_base64: String(reader.result).split(',')[1] })
    }
    reader.onerror = () => reject(reader.error)
    reader.readAsDataURL(blob)
  })
}
