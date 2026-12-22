import { useCallback, useEffect, useMemo, useState, type FormEvent } from 'react';
import { Link } from 'react-router-dom';
import {
  AlertCircle,
  BookOpen,
  BrainCircuit,
  ExternalLink,
  Eye,
  NotebookPen,
  Pencil,
  Plus,
  Save,
  Search,
  Sparkles,
  Trash2,
  X,
} from 'lucide-react';
import { ApiError, aiApi } from '../lib/api';
import { formatDateTime, modeLabel } from '../lib/format';
import type {
  LearnerProgress,
  PersonalNote,
  RevisionNote,
  RevisionNotesResponse,
} from '../types/api';
import { Card, CardBody, CardHeader } from '../components/ui/Card';
import { Badge } from '../components/ui/Badge';
import { Button } from '../components/ui/Button';
import { MarkdownView } from '../components/MarkdownView';
import { cn } from '../lib/cn';

type Tab = 'mine' | 'session';

export function NotesPage() {
  const [tab, setTab] = useState<Tab>('session');
  const [search, setSearch] = useState('');
  const [error, setError] = useState<string | null>(null);

  // Session (AI) notes
  const [sessionNotes, setSessionNotes] = useState<RevisionNote[]>([]);
  const [progress, setProgress] = useState<LearnerProgress | null>(null);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [selectedSessionId, setSelectedSessionId] = useState<string | null>(null);
  const [loadingSession, setLoadingSession] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);

  // Personal notes (user-written, saved in Postgres)
  const [myNotes, setMyNotes] = useState<PersonalNote[]>([]);
  const [selectedMyId, setSelectedMyId] = useState<string | null>(null);
  const [loadingMine, setLoadingMine] = useState(true);

  // Editor state
  const [editing, setEditing] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [draftTitle, setDraftTitle] = useState('');
  const [draftTags, setDraftTags] = useState('');
  const [draftContent, setDraftContent] = useState('');
  const [previewMode, setPreviewMode] = useState(false);
  const [saving, setSaving] = useState(false);
  const [deletingId, setDeletingId] = useState<string | null>(null);

  const fetchSessionNotes = useCallback(async (cursor?: string) => {
    const qs = new URLSearchParams({ limit: '15' });
    if (cursor) qs.set('cursor', cursor);
    try {
      const res = await aiApi.get<RevisionNotesResponse>(`/api/me/revision-notes?${qs}`);
      setSessionNotes((prev) => (cursor ? [...prev, ...res.notes] : res.notes));
      setNextCursor(res.nextCursor);
      setProgress(res.progress);
      if (!cursor && res.notes.length > 0) setSelectedSessionId(res.notes[0].id);
      setError(null);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Unable to load session notes.');
    } finally {
      setLoadingSession(false);
      setLoadingMore(false);
    }
  }, []);

  const fetchPersonalNotes = useCallback(async () => {
    try {
      const res = await aiApi.get<{ notes: PersonalNote[] }>('/api/me/personal-notes');
      setMyNotes(res.notes);
      setSelectedMyId((prev) => prev ?? (res.notes[0]?.id ?? null));
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Unable to load your notes.');
    } finally {
      setLoadingMine(false);
    }
  }, []);

  useEffect(() => {
    void fetchSessionNotes();
    void fetchPersonalNotes();
  }, [fetchSessionNotes, fetchPersonalNotes]);

  const filteredSession = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return sessionNotes;
    return sessionNotes.filter(
      (n) =>
        n.title.toLowerCase().includes(q) ||
        (n.room.topic || '').toLowerCase().includes(q) ||
        n.markdown.toLowerCase().includes(q)
    );
  }, [sessionNotes, search]);

  const filteredMine = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return myNotes;
    return myNotes.filter(
      (n) =>
        n.title.toLowerCase().includes(q) ||
        n.content.toLowerCase().includes(q) ||
        n.tags.some((t) => t.toLowerCase().includes(q))
    );
  }, [myNotes, search]);

  const selectedSession =
    filteredSession.find((n) => n.id === selectedSessionId) ?? filteredSession[0] ?? null;
  const selectedMy = filteredMine.find((n) => n.id === selectedMyId) ?? filteredMine[0] ?? null;

  const openNewNote = () => {
    setTab('mine');
    setEditingId(null);
    setDraftTitle('');
    setDraftTags('');
    setDraftContent('');
    setPreviewMode(false);
    setEditing(true);
    setError(null);
  };

  const openEditNote = (note: PersonalNote) => {
    setEditingId(note.id);
    setDraftTitle(note.title);
    setDraftTags(note.tags.join(', '));
    setDraftContent(note.content);
    setPreviewMode(false);
    setEditing(true);
    setError(null);
  };

  const cancelEdit = () => {
    setEditing(false);
    setEditingId(null);
    setPreviewMode(false);
  };

  const handleSave = async (e: FormEvent) => {
    e.preventDefault();
    const title = draftTitle.trim();
    const content = draftContent.trim();
    if (!title || !content) {
      setError('Please enter both a title and note content.');
      return;
    }
    const tags = draftTags
      .split(',')
      .map((t) => t.trim())
      .filter(Boolean);

    setSaving(true);
    setError(null);
    try {
      if (editingId) {
        const res = await aiApi.put<{ note: PersonalNote }>(
          `/api/me/personal-notes/${editingId}`,
          { title, content, tags }
        );
        setMyNotes((prev) => prev.map((n) => (n.id === editingId ? res.note : n)));
        setSelectedMyId(res.note.id);
      } else {
        const res = await aiApi.post<{ note: PersonalNote }>('/api/me/personal-notes', {
          title,
          content,
          tags,
        });
        setMyNotes((prev) => [res.note, ...prev]);
        setSelectedMyId(res.note.id);
      }
      setEditing(false);
      setEditingId(null);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not save note.');
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async (noteId: string) => {
    if (!window.confirm('Delete this note? This cannot be undone.')) return;
    setDeletingId(noteId);
    setError(null);
    try {
      await aiApi.del(`/api/me/personal-notes/${noteId}`);
      setMyNotes((prev) => {
        const next = prev.filter((n) => n.id !== noteId);
        if (selectedMyId === noteId) setSelectedMyId(next[0]?.id ?? null);
        return next;
      });
      if (editingId === noteId) cancelEdit();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not delete note.');
    } finally {
      setDeletingId(null);
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight text-zinc-50">Revision Notes</h1>
          <p className="mt-1 text-sm text-zinc-400">
            Review notes from past sessions and keep your own personal speaking journal.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          <div className="relative flex-1 sm:w-64">
            <Search className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-zinc-500" />
            <input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search notes..."
              className="w-full rounded-xl border border-white/10 bg-zinc-900 pl-9 pr-3.5 py-2 text-sm text-zinc-100 placeholder-zinc-500 focus:border-emerald-500/50 focus:outline-none"
            />
          </div>
          <Button onClick={openNewNote} icon={<Plus className="h-4 w-4" />}>
            New Note
          </Button>
        </div>
      </div>

      {/* Tabs */}
      <div className="flex items-center gap-1 border-b border-white/[0.08]">
        {[
          {
            id: 'session' as const,
            label: 'Session Notes',
            count: sessionNotes.length,
            icon: BookOpen,
          },
          {
            id: 'mine' as const,
            label: 'My Notes',
            count: myNotes.length,
            icon: NotebookPen,
          },
        ].map((item) => {
          const Icon = item.icon;
          const active = tab === item.id;
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => {
                setTab(item.id);
                if (item.id === 'session') setEditing(false);
              }}
              className={cn(
                'relative inline-flex items-center gap-2 px-4 py-2.5 text-sm font-medium transition-colors cursor-pointer',
                active ? 'text-zinc-50' : 'text-zinc-400 hover:text-zinc-200'
              )}
            >
              <Icon className="h-4 w-4" />
              <span>{item.label}</span>
              <span className="rounded-md bg-white/[0.06] px-1.5 py-0.5 font-mono text-[11px] text-zinc-400 tabular-nums">
                {item.count}
              </span>
              {active && (
                <span className="absolute inset-x-0 bottom-0 h-0.5 rounded-full bg-emerald-400" />
              )}
            </button>
          );
        })}
      </div>

      {error && (
        <div className="flex items-start gap-2.5 rounded-xl border border-rose-500/30 bg-rose-500/10 p-3.5 text-sm text-rose-200">
          <AlertCircle className="h-4 w-4 mt-0.5 shrink-0 text-rose-400" />
          <span>{error}</span>
        </div>
      )}

      {/* ---------------- TAB 1: MY PERSONAL NOTES ---------------- */}
      {tab === 'mine' && (
        <div className="grid lg:grid-cols-12 gap-5 items-start">
          {/* List */}
          <div className="lg:col-span-4 space-y-2.5">
            {loadingMine ? (
              [1, 2, 3].map((i) => (
                <div key={i} className="h-20 animate-pulse rounded-2xl bg-white/[0.04]" />
              ))
            ) : filteredMine.length === 0 ? (
              <Card className="p-6 text-center">
                <NotebookPen className="mx-auto h-6 w-6 text-zinc-500 mb-2" />
                <p className="text-sm font-medium text-zinc-200">No personal notes yet</p>
                <p className="mt-1 text-xs text-zinc-500">
                  Jot down phrases, vocabulary, or reflections after a call.
                </p>
                <Button size="sm" className="mt-4" onClick={openNewNote} icon={<Plus className="h-3.5 w-3.5" />}>
                  Write your first note
                </Button>
              </Card>
            ) : (
              filteredMine.map((note) => {
                const active = !editing && selectedMy?.id === note.id;
                return (
                  <button
                    key={note.id}
                    type="button"
                    onClick={() => {
                      setEditing(false);
                      setSelectedMyId(note.id);
                    }}
                    className={cn(
                      'w-full rounded-2xl border p-4 text-left transition-colors cursor-pointer',
                      active
                        ? 'border-emerald-500/40 bg-zinc-800/80'
                        : 'border-white/[0.07] bg-zinc-900 hover:border-white/15'
                    )}
                  >
                    <div className="text-sm font-semibold text-zinc-100 line-clamp-1">
                      {note.title}
                    </div>
                    <p className="mt-1 text-xs text-zinc-400 line-clamp-2 leading-relaxed">
                      {note.content}
                    </p>
                    <div className="mt-2.5 flex flex-wrap items-center gap-1.5">
                      {note.tags.slice(0, 3).map((tag) => (
                        <Badge key={tag} tone="neutral">
                          {tag}
                        </Badge>
                      ))}
                      <span className="ml-auto text-[10px] text-zinc-500">
                        {formatDateTime(note.updatedAt)}
                      </span>
                    </div>
                  </button>
                );
              })
            )}
          </div>

          {/* Right Pane: Editor OR Reader */}
          <div className="lg:col-span-8">
            {editing ? (
              <Card>
                <CardHeader className="flex items-center justify-between border-b border-white/[0.07] pb-3">
                  <h2 className="text-base font-semibold text-zinc-100">
                    {editingId ? 'Edit Note' : 'New Personal Note'}
                  </h2>
                  <div className="flex items-center gap-2">
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      onClick={() => setPreviewMode((v) => !v)}
                      icon={previewMode ? <Pencil className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
                    >
                      {previewMode ? 'Edit' : 'Preview'}
                    </Button>
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      onClick={cancelEdit}
                      icon={<X className="h-3.5 w-3.5" />}
                    >
                      Cancel
                    </Button>
                  </div>
                </CardHeader>
                <CardBody className="pt-4">
                  <form onSubmit={handleSave} className="space-y-4">
                    <div>
                      <label className="mb-1.5 block text-xs font-medium text-zinc-400">Title</label>
                      <input
                        value={draftTitle}
                        onChange={(e) => setDraftTitle(e.target.value)}
                        placeholder="e.g. Better ways to structure counterarguments"
                        maxLength={140}
                        autoFocus
                        className="w-full rounded-xl border border-white/10 bg-zinc-950 px-3.5 py-2.5 text-sm font-medium text-zinc-100 placeholder-zinc-600 focus:border-emerald-500/50 focus:outline-none"
                      />
                    </div>

                    <div>
                      <label className="mb-1.5 block text-xs font-medium text-zinc-400">
                        Tags <span className="text-zinc-600">(comma-separated, optional)</span>
                      </label>
                      <input
                        value={draftTags}
                        onChange={(e) => setDraftTags(e.target.value)}
                        placeholder="e.g. vocabulary, pacing, debate"
                        className="w-full rounded-xl border border-white/10 bg-zinc-950 px-3.5 py-2 text-xs text-zinc-200 placeholder-zinc-600 focus:border-emerald-500/50 focus:outline-none"
                      />
                    </div>

                    <div>
                      <label className="mb-1.5 block text-xs font-medium text-zinc-400">
                        Notes <span className="text-zinc-600">(Markdown supported)</span>
                      </label>
                      {previewMode ? (
                        <div className="min-h-[260px] rounded-xl border border-white/10 bg-zinc-950 p-4">
                          {draftContent.trim() ? (
                            <MarkdownView content={draftContent} />
                          ) : (
                            <p className="text-xs text-zinc-500">Nothing to preview yet.</p>
                          )}
                        </div>
                      ) : (
                        <textarea
                          value={draftContent}
                          onChange={(e) => setDraftContent(e.target.value)}
                          rows={11}
                          placeholder={
                            '## Key phrases to remember\n- "Building on that point..."\n- "The trade-off I want to highlight is..."\n\nWrite anything you want to revise before your next session.'
                          }
                          className="w-full rounded-xl border border-white/10 bg-zinc-950 px-3.5 py-3 text-sm leading-relaxed text-zinc-100 placeholder-zinc-600 focus:border-emerald-500/50 focus:outline-none resize-y"
                        />
                      )}
                    </div>

                    <div className="flex items-center justify-end gap-2 pt-2">
                      <Button type="button" variant="secondary" onClick={cancelEdit}>
                        Cancel
                      </Button>
                      <Button type="submit" loading={saving} icon={<Save className="h-4 w-4" />}>
                        {editingId ? 'Save Changes' : 'Save Note'}
                      </Button>
                    </div>
                  </form>
                </CardBody>
              </Card>
            ) : selectedMy ? (
              <Card>
                <CardHeader className="border-b border-white/[0.07] pb-4 flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
                  <div>
                    <h2 className="text-xl font-semibold text-zinc-50">{selectedMy.title}</h2>
                    <div className="mt-2 flex flex-wrap items-center gap-2">
                      <span className="text-xs text-zinc-500">
                        Updated {formatDateTime(selectedMy.updatedAt)}
                      </span>
                      {selectedMy.tags.map((tag) => (
                        <Badge key={tag} tone="emerald">
                          {tag}
                        </Badge>
                      ))}
                    </div>
                  </div>
                  <div className="flex items-center gap-2">
                    <Button
                      variant="secondary"
                      size="sm"
                      onClick={() => openEditNote(selectedMy)}
                      icon={<Pencil className="h-3.5 w-3.5" />}
                    >
                      Edit
                    </Button>
                    <Button
                      variant="danger"
                      size="sm"
                      loading={deletingId === selectedMy.id}
                      onClick={() => handleDelete(selectedMy.id)}
                      icon={<Trash2 className="h-3.5 w-3.5" />}
                    >
                      Delete
                    </Button>
                  </div>
                </CardHeader>
                <CardBody className="pt-5">
                  <MarkdownView content={selectedMy.content} />
                </CardBody>
              </Card>
            ) : (
              <Card className="p-12 text-center">
                <NotebookPen className="mx-auto h-7 w-7 text-zinc-600 mb-3" />
                <h2 className="text-base font-medium text-zinc-200">Select or create a note</h2>
                <p className="mt-1 text-sm text-zinc-500">
                  Keep your speaking points, examples, and personal takeaways saved alongside your
                  session history.
                </p>
                <Button className="mt-4" onClick={openNewNote} icon={<Plus className="h-4 w-4" />}>
                  Create New Note
                </Button>
              </Card>
            )}
          </div>
        </div>
      )}

      {/* ---------------- TAB 2: SESSION NOTES ---------------- */}
      {tab === 'session' && (
        <div className="space-y-5">
          {progress && (
            <Card className="p-5 grid md:grid-cols-3 gap-4">
              <div>
                <div className="mb-2 flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider text-amber-300">
                  <BrainCircuit className="h-3.5 w-3.5" /> Recurring Focus Areas
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {progress.recurringWeaknesses.length === 0 ? (
                    <span className="text-xs text-zinc-500">None recorded</span>
                  ) : (
                    progress.recurringWeaknesses.map((w, i) => (
                      <Badge key={i} tone="amber">
                        {w}
                      </Badge>
                    ))
                  )}
                </div>
              </div>

              <div>
                <div className="mb-2 flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider text-emerald-300">
                  <Sparkles className="h-3.5 w-3.5" /> Improved Areas
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {progress.improvedAreas.length === 0 ? (
                    <span className="text-xs text-zinc-500">None yet</span>
                  ) : (
                    progress.improvedAreas.map((w, i) => (
                      <Badge key={i} tone="emerald">
                        {w}
                      </Badge>
                    ))
                  )}
                </div>
              </div>

              <div>
                <div className="mb-2 flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider text-cyan-300">
                  <BookOpen className="h-3.5 w-3.5" /> Mastered Topics
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {progress.masteredTopics.length === 0 ? (
                    <span className="text-xs text-zinc-500">Keep practicing to unlock</span>
                  ) : (
                    progress.masteredTopics.map((w, i) => (
                      <Badge key={i} tone="cyan">
                        {w}
                      </Badge>
                    ))
                  )}
                </div>
              </div>
            </Card>
          )}

          {loadingSession ? (
            <div className="grid lg:grid-cols-12 gap-5">
              <div className="lg:col-span-4 space-y-2.5">
                {[1, 2, 3].map((i) => (
                  <div key={i} className="h-24 animate-pulse rounded-2xl bg-white/[0.04]" />
                ))}
              </div>
              <div className="lg:col-span-8 h-96 animate-pulse rounded-2xl bg-white/[0.04]" />
            </div>
          ) : filteredSession.length === 0 ? (
            <Card className="p-12 text-center">
              <BookOpen className="mx-auto h-7 w-7 text-zinc-600 mb-3" />
              <h2 className="text-base font-medium text-zinc-200">No session notes yet</h2>
              <p className="mt-1 text-sm text-zinc-500">
                Complete a spoken session to generate revision notes, or switch to My Notes to add
                your own.
              </p>
            </Card>
          ) : (
            <div className="grid lg:grid-cols-12 gap-5 items-start">
              <div className="lg:col-span-4 space-y-2.5">
                {filteredSession.map((note) => {
                  const active = selectedSession?.id === note.id;
                  return (
                    <button
                      key={note.id}
                      type="button"
                      onClick={() => setSelectedSessionId(note.id)}
                      className={cn(
                        'w-full rounded-2xl border p-4 text-left transition-colors cursor-pointer',
                        active
                          ? 'border-emerald-500/40 bg-zinc-800/80'
                          : 'border-white/[0.07] bg-zinc-900 hover:border-white/15'
                      )}
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div className="text-sm font-semibold text-zinc-100 leading-snug line-clamp-2">
                          {note.title}
                        </div>
                        {note.overallScore !== null && (
                          <span className="shrink-0 rounded-md bg-white/[0.07] px-1.5 py-0.5 font-mono text-[11px] font-semibold text-emerald-300 tabular-nums">
                            {note.overallScore}
                          </span>
                        )}
                      </div>
                      <div className="mt-2 flex flex-wrap items-center gap-2 text-[11px] text-zinc-500">
                        <span>{modeLabel(note.room.mode)}</span>
                        <span>·</span>
                        <span>{formatDateTime(note.createdAt)}</span>
                      </div>
                    </button>
                  );
                })}

                {nextCursor && (
                  <Button
                    variant="secondary"
                    className="w-full"
                    loading={loadingMore}
                    onClick={() => {
                      setLoadingMore(true);
                      void fetchSessionNotes(nextCursor);
                    }}
                  >
                    Load Older Notes
                  </Button>
                )}
              </div>

              {selectedSession && (
                <Card className="lg:col-span-8">
                  <CardHeader className="border-b border-white/[0.07] pb-4 flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
                    <div>
                      <div className="flex flex-wrap items-center gap-2 mb-2">
                        <Badge tone={selectedSession.room.isRated ? 'amber' : 'neutral'}>
                          {selectedSession.room.isRated ? 'Rated' : 'Casual'}
                        </Badge>
                        <Badge tone="indigo">{modeLabel(selectedSession.room.mode)}</Badge>
                        {selectedSession.overallScore !== null && (
                          <Badge tone="emerald">Score {selectedSession.overallScore}/100</Badge>
                        )}
                      </div>
                      <h2 className="text-xl font-semibold text-zinc-50">{selectedSession.title}</h2>
                      <p className="mt-1 text-xs text-zinc-500">
                        {selectedSession.room.topic || 'General Discussion'} ·{' '}
                        {formatDateTime(selectedSession.createdAt)}
                      </p>
                    </div>
                    <Link to={`/rooms/${selectedSession.roomId}/report`}>
                      <Button
                        variant="secondary"
                        size="sm"
                        icon={<ExternalLink className="h-3.5 w-3.5" />}
                      >
                        Full Report & MCQs
                      </Button>
                    </Link>
                  </CardHeader>
                  <CardBody className="pt-5 space-y-6">
                    {selectedSession.keyTakeaways.length > 0 && (
                      <div className="rounded-xl border border-emerald-500/20 bg-emerald-500/[0.05] p-4">
                        <div className="mb-2 text-[11px] font-semibold uppercase tracking-wider text-emerald-300">
                          Key Takeaways
                        </div>
                        <ul className="space-y-1.5">
                          {selectedSession.keyTakeaways.map((kt, i) => (
                            <li key={i} className="text-sm text-zinc-200 flex items-start gap-2">
                              <span className="mt-2 h-1.5 w-1.5 shrink-0 rounded-full bg-emerald-400" />
                              <span>{kt}</span>
                            </li>
                          ))}
                        </ul>
                      </div>
                    )}

                    <MarkdownView content={selectedSession.markdown} />
                  </CardBody>
                </Card>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
