import { useEffect, useMemo, useRef, useState } from 'react'
import { FileText, FolderClosed, FolderPlus, Plus, Search } from 'lucide-react'
import { notebookFolders as defaultNotebookFolders } from '../data/mockData'
import { useJournal } from '../hooks/useJournal'
import { useDraft } from '../hooks/useDraft'
import { EmptyState } from '../components/UiElements'

export default function Notebook() {
  const [folder, setFolder] = useState('All notes')
  const { notes, setNotes, settings, setSettings, saveStatus, saveErrorMessage } = useJournal()
  const [selected, setSelected] = useState(() => notes[0]?.title || '')
  const [query, setQuery] = useState('')
  const [creatingFolder, setCreatingFolder] = useState(false)
  const [newFolderName, setNewFolderName] = useState('')
  const [folderError, setFolderError] = useState('')

  const folders = useMemo(() => {
    const storedFolders = Array.isArray(settings.notebookFolders) ? settings.notebookFolders : []
    return [...new Set([
      ...defaultNotebookFolders,
      ...storedFolders,
      ...notes.map((note) => note.folder),
    ].filter((item) => typeof item === 'string' && item.trim()))]
  }, [notes, settings.notebookFolders])
  const visible = useMemo(() => notes.filter((note) => (folder === 'All notes' || note.folder === folder) && note.title.toLowerCase().includes(query.toLowerCase())), [notes, folder, query])
  const active = visible.find((note) => note.title === selected) || visible[0]
  const draft = useDraft(`notebook-${active?.id || active?.date || selected}`, { title: active?.title || '', body: active?.body || '' })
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
    }))
    setFolder(name)
    setQuery('')
    setNewFolderName('')
    setFolderError('')
    setCreatingFolder(false)
  }

  return <div className="page-content notebook-layout">
    <aside className="panel notebook-sidebar"><div className="notebook-heading"><div><span className="eyebrow">YOUR WORKSPACE</span><h2>Notebook</h2></div><button className="small-primary" onClick={createNote}><Plus size={15} />New note</button></div>
      <label className="table-search notebook-search"><Search size={15} /><input value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Search notes..." /></label>
      <div className="folder-list">{folders.map((item) => <button key={item} className={folder === item ? 'folder-selected' : ''} onClick={() => setFolder(item)}><FolderClosed size={16} />{item}<span>{item === 'All notes' ? notes.length : notes.filter((note) => note.folder === item).length}</span></button>)}</div>
      {creatingFolder ? (
        <form className="notebook-folder-create" onSubmit={createFolder}>
          <label htmlFor="notebook-new-folder">New folder name</label>
          <input
            id="notebook-new-folder"
            autoFocus
            maxLength={40}
            value={newFolderName}
            onChange={(event) => {
              setNewFolderName(event.target.value)
              setFolderError('')
            }}
            placeholder="e.g. Risk management"
          />
          {folderError && <p role="alert">{folderError}</p>}
          <div>
            <button type="button" className="button-secondary" onClick={() => {
              setCreatingFolder(false)
              setFolderError('')
            }}>Cancel</button>
            <button type="submit" className="small-primary" disabled={!newFolderName.trim()}>Create</button>
          </div>
        </form>
      ) : (
        <button type="button" className="notebook-add-folder" onClick={() => setCreatingFolder(true)}>
          <FolderPlus size={16} /> New folder
        </button>
      )}
      <div className="note-list">{visible.map((note) => <button key={`${note.title}-${note.date}`} onClick={() => setSelected(note.title)} className={`note-list-item ${active?.title === note.title ? 'note-selected' : ''}`}><FileText size={15} /><span><strong>{note.title}</strong><small>{note.date} · {note.folder}</small></span></button>)}</div>
    </aside>
    <section className="panel note-editor">{active ? <><div className="note-editor-top"><span className="tag-chip">{active.folder}</span><span>Edited {active.date}</span><span>{saveErrorMessage ? 'Not saved' : saveStatus === 'saving' ? 'Saving…' : 'Saved'}</span>{draft.savedAt && <span>✓ Draft saved {draft.formatDraftTime(draft.savedAt)}</span>}</div>{draft.wasRestored && <div role="status"><span>Draft restored from {draft.formatDraftTime(draft.savedAt)}</span> <button type="button" onClick={() => draft.clearDraft()}>Discard draft</button></div>}<input className="note-title-input" value={editorTitle || ''} onChange={(event) => updateTitle(event.target.value)} aria-label="Note title" /><textarea className="note-body-input" value={editorBody || ''} onChange={(event) => updateBody(event.target.value)} placeholder="Start writing your thoughts..." /><div className="note-editor-footer">Notes are private to your workspace<span>{(editorBody || '').length} characters</span></div></> : <EmptyState icon={FileText} title={query ? 'No notes match your search' : 'Your notebook is ready'} description={query ? 'Try another search, or create a new note.' : 'Save trade ideas, reflections, and lessons in one private place.'} action={<button type="button" className="button-primary" onClick={createNote}>{query ? 'Create a note' : 'Create your first note'}</button>} />}</section>
  </div>
}
