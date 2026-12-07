import { useEffect, useMemo, useRef, useState } from 'react'
import { FileText, FolderClosed, FolderPlus, Plus, Search, Trash2 } from 'lucide-react'
import { notebookFolders as defaultNotebookFolders } from '../data/mockData'
import { useJournal } from '../hooks/useJournal'
import { useDraft } from '../hooks/useDraft'
import { EmptyState } from '../components/UiElements'

export default function Notebook() {
  const [folder, setFolder] = useState('All notes')
  const { notes, setNotes, settings, setSettings, saveStatus, flushPendingSaves, notify } = useJournal()
  const notesRef = useRef(notes)
  notesRef.current = notes
  const [selected, setSelected] = useState(() => notes[0]?.title || '')
  const selectionRef = useRef({ folder, selected })
  selectionRef.current = { folder, selected }
  const [query, setQuery] = useState('')
  const [creatingFolder, setCreatingFolder] = useState(false)
  const [newFolderName, setNewFolderName] = useState('')
  const [folderError, setFolderError] = useState('')
  const [deletingFolder, setDeletingFolder] = useState('')
  const [deletingNote, setDeletingNote] = useState(false)

  const folders = useMemo(() => {
    const storedFolders = Array.isArray(settings.notebookFolders) ? settings.notebookFolders : []
    const deletedFolders = new Set(
      (Array.isArray(settings.notebookDeletedFolders) ? settings.notebookDeletedFolders : [])
        .filter((item) => typeof item === 'string')
        .map((item) => item.toLocaleLowerCase()),
    )
    const allFolders = [...new Set([
      ...defaultNotebookFolders,
      ...storedFolders,
      ...notes.map((note) => note.folder),
    ].filter((item) => typeof item === 'string' && item.trim()))]
    return allFolders.filter((item) => (
      !deletedFolders.has(item.toLocaleLowerCase())
      || notes.some((note) => note.folder === item)
    ))
  }, [notes, settings.notebookFolders, settings.notebookDeletedFolders])
  const visible = useMemo(() => notes.filter((note) => (folder === 'All notes' || note.folder === folder) && note.title.toLowerCase().includes(query.toLowerCase())), [notes, folder, query])
  const active = visible.find((note) => note.title === selected) || visible[0]
  const draft = useDraft(`notebook-${active?.id || active?.date || selected}`, { title: active?.title || '', body: active?.body || '' })
  const draftRef = useRef(draft)
  draftRef.current = draft
  const savePending = useRef(false)
  const wasSaving = useRef(false)
  const editorTitle = draft.hasDraft ? draft.value.title : active?.title
  const editorBody = draft.hasDraft ? draft.value.body : active?.body

  useEffect(() => {
    if (!savePending.current) return
    if (saveStatus === 'saving') wasSaving.current = true
    if (saveStatus === 'saved' && wasSaving.current) {
      draft.clearDraft()
      savePending.current = false
      wasSaving.current = false
    }
  }, [draft.clearDraft, saveStatus])

  const updateBody = (body) => {
    savePending.current = true
    draft.setValue((current) => ({ ...current, body }))
    setNotes((items) => items.map((item) => item.title === selected ? { ...item, body } : item))
  }
  const updateTitle = (title) => {
    savePending.current = true
    draft.setValue((current) => ({ ...current, title }))
    setNotes((items) => items.map((item) => item.title === selected ? { ...item, title } : item))
    setSelected(title)
  }

  const createNote = () => {
    const note = { title: `Untitled note ${notes.length + 1}`, folder: folder === 'All notes' ? defaultNotebookFolders[1] : folder, date: 'Just now', body: '' }
    setNotes((items) => [note, ...items])
    setFolder(note.folder)
    setSelected(note.title)
  }

  const createFolder = (event) => {
    event.preventDefault()
    const name = newFolderName.trim()
    if (!name) return
    if (name.length > 40) {
      setFolderError('Folder names must be 40 characters or fewer.')
      return
    }
    if (folders.some((item) => item.toLocaleLowerCase() === name.toLocaleLowerCase())) {
      setFolderError('A folder with that name already exists.')
      return
    }

    setSettings((current) => ({
      ...current,
      notebookFolders: [...(Array.isArray(current.notebookFolders) ? current.notebookFolders : []), name],
      notebookDeletedFolders: (Array.isArray(current.notebookDeletedFolders) ? current.notebookDeletedFolders : [])
        .filter((item) => typeof item !== 'string' || item.toLocaleLowerCase() !== name.toLocaleLowerCase()),
    }))
    setFolder(name)
    setQuery('')
    setNewFolderName('')
    setFolderError('')
    setCreatingFolder(false)
  }

  const deleteFolder = async (name) => {
    if (name === 'All notes' || deletingFolder || deletingNote) return

    const folderNotes = notesRef.current.filter((note) => note.folder === name)
    const confirmation = folderNotes.length
      ? `Delete "${name}" and permanently delete its ${folderNotes.length} ${folderNotes.length === 1 ? 'note' : 'notes'}? This cannot be undone.`
      : `Delete the empty "${name}" folder? This cannot be undone.`
    if (!window.confirm(confirmation)) return

    setDeletingFolder(name)
    try {
      const pendingSaves = await flushPendingSaves()
      if (pendingSaves?.error) {
        notify(`Could not delete folder because pending changes could not be saved: ${pendingSaves.error.message || 'Please retry.'}`)
        return
      }

      const currentNotes = notesRef.current
      const currentFolderNotes = currentNotes.filter((note) => note.folder === name)
      if (currentFolderNotes.length !== folderNotes.length) {
        const updatedConfirmation = currentFolderNotes.length
          ? `This folder now contains ${currentFolderNotes.length} ${currentFolderNotes.length === 1 ? 'note' : 'notes'}. Delete "${name}" and permanently delete them? This cannot be undone.`
          : `The notes in "${name}" are no longer present. Delete the empty folder? This cannot be undone.`
        if (!window.confirm(updatedConfirmation)) return
      }

      const remainingNotes = currentNotes.filter((note) => note.folder !== name)
      const currentSelection = selectionRef.current
      const selectedNoteIsInFolder = currentNotes.some((note) => note.title === currentSelection.selected && note.folder === name)
      if (selectedNoteIsInFolder) {
        draftRef.current.clearDraft()
        savePending.current = false
        wasSaving.current = false
      }

      setNotes(remainingNotes)
      setSettings((current) => ({
        ...current,
        notebookFolders: (Array.isArray(current.notebookFolders) ? current.notebookFolders : [])
          .filter((item) => typeof item !== 'string' || item.toLocaleLowerCase() !== name.toLocaleLowerCase()),
        notebookDeletedFolders: [
          ...new Set([
            ...(Array.isArray(current.notebookDeletedFolders) ? current.notebookDeletedFolders : [])
              .filter((item) => typeof item === 'string'),
            name,
          ]),
        ],
      }))

      if (currentSelection.folder === name) setFolder('All notes')
      if (currentSelection.folder === name || selectedNoteIsInFolder) setSelected(remainingNotes[0]?.title || '')
    } catch (error) {
      notify(`Could not delete folder "${name}": ${error?.message || 'Please try again.'}`)
    } finally {
      setDeletingFolder('')
    }
  }

  const deleteNotebookNote = async (note) => {
    if (deletingFolder || deletingNote) return
    if (!window.confirm(`Permanently delete "${note.title}"? This cannot be undone.`)) return

    setDeletingNote(true)
    try {
      const pendingSaves = await flushPendingSaves()
      if (pendingSaves?.error) {
        notify(`Could not delete note because pending changes could not be saved: ${pendingSaves.error.message || 'Please retry.'}`)
        return
      }

      const currentNotes = notesRef.current
      const currentNote = currentNotes.find((item) => note.id ? item.id === note.id : item === note)
      if (!currentNote) return

      const remainingNotes = currentNotes.filter((item) => note.id ? item.id !== note.id : item !== note)
      if (active === note || (active?.id && currentNote.id && active.id === currentNote.id)) {
        draftRef.current.clearDraft()
        savePending.current = false
        wasSaving.current = false
        const remainingVisible = remainingNotes.filter((item) => (
          (folder === 'All notes' || item.folder === folder)
          && item.title.toLowerCase().includes(query.toLowerCase())
        ))
        setSelected(remainingVisible[0]?.title || '')
      }
      setNotes(remainingNotes)
    } catch (error) {
      notify(`Could not delete note "${note.title}": ${error?.message || 'Please try again.'}`)
    } finally {
      setDeletingNote(false)
    }
  }

  return <div className="page-content notebook-layout">
    <aside className="panel notebook-sidebar"><div className="notebook-heading"><div><span className="eyebrow">YOUR WORKSPACE</span><h2>Notebook</h2></div><button className="small-primary" onClick={createNote} disabled={Boolean(deletingFolder || deletingNote)}><Plus size={15} />New note</button></div>
      <label className="table-search notebook-search"><Search size={15} /><input value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Search notes..." /></label>
      <div className="folder-list">{folders.map((item) => <div key={item} className="folder-list-item">
        <button type="button" className={`folder-select ${folder === item ? 'folder-selected' : ''}`} onClick={() => setFolder(item)} disabled={Boolean(deletingFolder || deletingNote)}>
          <FolderClosed size={16} aria-hidden="true" /><span className="folder-label">{item}</span><span className="folder-count">{item === 'All notes' ? notes.length : notes.filter((note) => note.folder === item).length}</span>
        </button>
        {item !== 'All notes' && <button type="button" className="folder-delete" aria-label={`Delete ${item} folder`} title="Delete folder" disabled={Boolean(deletingFolder || deletingNote)} onClick={() => void deleteFolder(item)}><Trash2 size={14} aria-hidden="true" /></button>}
      </div>)}</div>
      {creatingFolder ? (
        <form className="notebook-folder-create" onSubmit={createFolder}>
          <label htmlFor="notebook-new-folder">New folder name</label>
          <input
            id="notebook-new-folder"
            autoFocus
            maxLength={40}
            value={newFolderName}
            disabled={Boolean(deletingFolder || deletingNote)}
            onChange={(event) => {
              setNewFolderName(event.target.value)
              setFolderError('')
            }}
            placeholder="e.g. Risk management"
          />
          {folderError && <p role="alert">{folderError}</p>}
          <div>
            <button type="button" className="button-secondary" disabled={Boolean(deletingFolder || deletingNote)} onClick={() => {
              setCreatingFolder(false)
              setFolderError('')
            }}>Cancel</button>
            <button type="submit" className="small-primary" disabled={Boolean(deletingFolder || deletingNote) || !newFolderName.trim()}>Create</button>
          </div>
        </form>
      ) : (
        <button type="button" className="notebook-add-folder" onClick={() => setCreatingFolder(true)} disabled={Boolean(deletingFolder || deletingNote)}>
          <FolderPlus size={16} /> New folder
        </button>
      )}
      <div className="note-list">{visible.map((note) => <div key={note.id || `${note.title}-${note.date}`} className="note-list-row">
        <button type="button" onClick={() => setSelected(note.title)} className={`note-list-item ${active === note ? 'note-selected' : ''}`} disabled={Boolean(deletingFolder || deletingNote)}><FileText size={15} aria-hidden="true" /><span><strong>{note.title}</strong><small>{note.date} · {note.folder}</small></span></button>
        <button type="button" className="note-delete" aria-label={`Delete ${note.title} note`} title="Delete note" disabled={Boolean(deletingFolder || deletingNote)} onClick={() => void deleteNotebookNote(note)}><Trash2 size={14} aria-hidden="true" /></button>
      </div>)}</div>
    </aside>
    <section className="panel note-editor">{active ? <><div className="note-editor-top"><span className="tag-chip">{active.folder}</span></div>{draft.wasRestored && <div role="status"><span>Draft restored from {draft.formatDraftTime(draft.savedAt)}</span> <button type="button" disabled={Boolean(deletingFolder || deletingNote)} onClick={() => draft.clearDraft()}>Discard draft</button></div>}<input className="note-title-input" value={editorTitle || ''} onChange={(event) => updateTitle(event.target.value)} aria-label="Note title" disabled={Boolean(deletingFolder || deletingNote)} /><textarea className="note-body-input" value={editorBody || ''} onChange={(event) => updateBody(event.target.value)} placeholder="Start writing your thoughts..." disabled={Boolean(deletingFolder || deletingNote)} /><div className="note-editor-footer">Notes are private to your workspace<span>{(editorBody || '').length} characters</span></div></> : <EmptyState icon={FileText} title={query ? 'No notes match your search' : 'Your notebook is ready'} description={query ? 'Try another search, or create a new note.' : 'Save trade ideas, reflections, and lessons in one private place.'} action={<button type="button" className="button-primary" onClick={createNote} disabled={Boolean(deletingFolder || deletingNote)}>{query ? 'Create a note' : 'Create your first note'}</button>} />}</section>
  </div>
}
