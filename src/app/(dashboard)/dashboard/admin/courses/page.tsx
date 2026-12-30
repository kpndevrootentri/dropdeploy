'use client';

import { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { toast } from 'sonner';
import { ExternalLink } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input, CODE_FIELD_PROPS } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { apiRequest, failureMessage } from '@/lib/api-request';

/** GET /api/admin/courses */
interface Course {
  id: string;
  slug: string;
  name: string;
  description: string | null;
  entriUrl: string | null;
  _count: { cohorts: number };
}

const EMPTY = { name: '', slug: '', description: '', entriUrl: '' };

/** Public course pages. Link a batch to a course on the batch's admin page. */
export default function AdminCoursesPage(): React.ReactElement {
  const [courses, setCourses] = useState<Course[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  /** The course being edited; null while creating a new one. */
  const [editing, setEditing] = useState<Course | null>(null);
  const [form, setForm] = useState(EMPTY);
  const [saving, setSaving] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);

  const load = useCallback(() => {
    apiRequest<Course[]>('/api/admin/courses').then(setCourses).catch((e: Error) => setError(e.message));
  }, []);

  useEffect(load, [load]);

  const edit = (c: Course | null): void => {
    setEditing(c);
    setFormError(null);
    setForm(c ? { name: c.name, slug: c.slug, description: c.description ?? '', entriUrl: c.entriUrl ?? '' } : EMPTY);
  };

  const save = async (e: React.FormEvent): Promise<void> => {
    e.preventDefault();
    setFormError(null);
    setSaving(true);
    try {
      const body = { ...form, slug: form.slug.trim() || undefined };
      await apiRequest(editing ? `/api/admin/courses/${editing.id}` : '/api/admin/courses', {
        method: editing ? 'PATCH' : 'POST',
        body,
        fallback: 'Could not save the course',
      });
      toast.success(editing ? 'Course saved' : 'Course created');
      edit(null);
      load();
    } catch (err) {
      setFormError(failureMessage(err));
    } finally {
      setSaving(false);
    }
  };

  if (error) return <p className="text-sm text-destructive" role="alert">{error}</p>;
  if (!courses) return <p className="text-sm text-muted-foreground">Loading…</p>;

  return (
    <div className="space-y-6">
      <p className="text-xs text-muted-foreground">
        Each course gets a public page with the verified projects of the batches linked to it, from learners who show their course. Link a batch on its page under Batches.
      </p>
      <div className="overflow-x-auto">
        <table className="w-full text-sm border-collapse">
          <caption className="sr-only">Courses</caption>
          <thead>
            <tr className="border-b text-left text-muted-foreground">
              <th className="pb-2 pr-4">Course</th>
              <th className="pb-2 pr-4">Batches</th>
              <th className="pb-2">Actions</th>
            </tr>
          </thead>
          <tbody>
            {courses.map((c) => (
              <tr key={c.id} className="border-b align-top">
                <td className="py-3 pr-4">
                  <span className="inline-flex items-center gap-1 font-medium">
                    {c.name}
                    <Link href={`/explore/courses/${c.slug}`} target="_blank" className="text-muted-foreground hover:text-foreground" aria-label={`Open the ${c.name} page`}>
                      <ExternalLink className="w-3 h-3" />
                    </Link>
                  </span>
                  <div className="text-xs text-muted-foreground">/explore/courses/{c.slug}</div>
                </td>
                <td className="py-3 pr-4 tabular-nums">{c._count.cohorts}</td>
                <td className="py-3">
                  <Button size="xs" variant="outline" onClick={() => edit(c)}>Edit</Button>
                </td>
              </tr>
            ))}
            {courses.length === 0 && (
              <tr><td colSpan={3} className="py-8 text-center text-muted-foreground">No courses yet.</td></tr>
            )}
          </tbody>
        </table>
      </div>

      <form onSubmit={save} className="max-w-lg space-y-4 rounded-lg border p-4">
        <h2 className="text-base font-semibold">{editing ? `Edit ${editing.name}` : 'New course'}</h2>
        <div className="space-y-1.5">
          <Label htmlFor="course-name">Name</Label>
          <Input id="course-name" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} required minLength={2} maxLength={80} />
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="course-slug">URL name <span className="font-normal text-muted-foreground">(made from the name if empty)</span></Label>
          <Input id="course-slug" {...CODE_FIELD_PROPS} value={form.slug} onChange={(e) => setForm({ ...form, slug: e.target.value })} maxLength={60} />
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="course-description">Description</Label>
          <Textarea id="course-description" value={form.description} onChange={(e) => setForm({ ...form, description: e.target.value })} maxLength={1000} rows={3} />
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="course-url">Enquiry link <span className="font-normal text-muted-foreground">(optional)</span></Label>
          <Input id="course-url" {...CODE_FIELD_PROPS} type="url" value={form.entriUrl} onChange={(e) => setForm({ ...form, entriUrl: e.target.value })} placeholder="https://" />
        </div>
        {formError && <p className="text-sm text-destructive" role="alert">{formError}</p>}
        <div className="flex gap-2">
          <Button type="submit" size="sm" disabled={saving}>{saving ? 'Saving…' : editing ? 'Save course' : 'Create course'}</Button>
          {editing && <Button type="button" size="sm" variant="outline" onClick={() => edit(null)}>Cancel</Button>}
        </div>
      </form>
    </div>
  );
}
