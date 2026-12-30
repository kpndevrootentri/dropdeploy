'use client';

import { useEffect, useState } from 'react';
import { Globe } from 'lucide-react';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input, CODE_FIELD_PROPS } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { Switch } from '@/components/ui/switch';
import { apiRequest, failureMessage } from '@/lib/api-request';
import { handleSchema } from '@/validators/hub.validator';

/** GET /api/auth/profile */
interface Profile {
  name: string | null;
  handle: string | null;
  bio: string | null;
  publicProfileAt: string | null;
  showCourseAt: string | null;
  mentorNameConsentAt: string | null;
  isMentor: boolean;
}

type ConsentKey = 'publicProfile' | 'showCourse' | 'mentorNameConsent';

/** Settings → Public profile: what the project hub shows about the user. The email is never shown. */
export function PublicProfileCard(): React.ReactElement {
  const [profile, setProfile] = useState<Profile | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [name, setName] = useState('');
  const [handle, setHandle] = useState('');
  const [bio, setBio] = useState('');
  /** The last address the server said is taken. */
  const [takenHandle, setTakenHandle] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);

  useEffect(() => {
    apiRequest<Profile>('/api/auth/profile')
      .then((p) => {
        setProfile(p);
        setName(p.name ?? '');
        setHandle(p.handle ?? '');
        setBio(p.bio ?? '');
      })
      .catch((e: Error) => setLoadError(e.message));
  }, []);

  const trimmed = handle.trim().toLowerCase();
  const format = trimmed ? handleSchema.safeParse(trimmed) : null;
  const formatError = format && !format.success ? format.error.issues[0]?.message : null;
  const taken = takenHandle !== null && takenHandle === trimmed;

  // Checks the address once typing pauses; the save still re-checks.
  useEffect(() => {
    if (!trimmed || formatError || trimmed === profile?.handle) return;
    const controller = new AbortController();
    const timer = setTimeout(() => {
      apiRequest<{ available: boolean }>(`/api/auth/profile/handle?handle=${encodeURIComponent(trimmed)}`, { signal: controller.signal })
        .then((r) => setTakenHandle(r.available ? null : trimmed))
        .catch(() => {});
    }, 400);
    return () => { clearTimeout(timer); controller.abort(); };
  }, [trimmed, formatError, profile?.handle]);

  const save = async (body: Record<string, unknown>): Promise<void> => {
    setError(null);
    setSaved(false);
    setSaving(true);
    try {
      setProfile(await apiRequest<Profile>('/api/auth/profile', { method: 'PUT', body, fallback: 'Could not save your profile' }));
      setSaved(true);
    } catch (err) {
      setError(failureMessage(err));
    } finally {
      setSaving(false);
    }
  };

  const toggle = (key: ConsentKey, on: boolean): void => { void save({ [key]: on }); };

  if (loadError) return <Card><CardContent className="py-6 text-sm text-destructive" role="alert">{loadError}</CardContent></Card>;
  if (!profile) return <Card><CardContent className="py-6"><div className="h-9 rounded-md bg-muted animate-pulse" /></CardContent></Card>;

  const isPublic = Boolean(profile.publicProfileAt);
  const shownName = profile.name || profile.handle;

  return (
    <Card>
      <CardHeader>
        <div className="flex items-center gap-2">
          <Globe className="h-4 w-4 text-muted-foreground" />
          <CardTitle className="text-base">Public profile</CardTitle>
        </div>
        <CardDescription>What people see on the project hub. Your email is never shown.</CardDescription>
      </CardHeader>
      <CardContent className="space-y-6">
        <form
          className="space-y-4"
          onSubmit={(e) => { e.preventDefault(); void save({ name, handle: trimmed, bio }); }}
        >
          <div className="space-y-1.5">
            <Label htmlFor="profile-name" className="text-xs text-muted-foreground">Display name</Label>
            <Input id="profile-name" value={name} onChange={(e) => setName(e.target.value)} maxLength={80} autoComplete="name" />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="profile-handle" className="text-xs text-muted-foreground">Portfolio address</Label>
            <div className="flex items-center gap-1">
              <span className="text-sm text-muted-foreground">/u/</span>
              <Input
                id="profile-handle"
                {...CODE_FIELD_PROPS}
                value={handle}
                onChange={(e) => setHandle(e.target.value)}
                maxLength={30}
                aria-invalid={Boolean(formatError || taken)}
                aria-describedby="profile-handle-hint"
              />
            </div>
            <p id="profile-handle-hint" className={`text-xs ${formatError || taken ? 'text-destructive' : 'text-muted-foreground'}`}>
              {formatError ?? (taken ? 'That address is taken. Pick another.' : 'Lowercase letters, numbers and hyphens.')}
            </p>
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="profile-bio" className="text-xs text-muted-foreground">About you</Label>
            <Textarea id="profile-bio" value={bio} onChange={(e) => setBio(e.target.value)} maxLength={280} rows={3} />
            <p className="text-xs text-muted-foreground">{bio.length}/280</p>
          </div>
          {error && <p className="text-sm text-destructive" role="alert">{error}</p>}
          <div className="flex items-center gap-3">
            <Button type="submit" size="sm" disabled={saving || Boolean(formatError) || taken}>
              {saving ? 'Saving…' : 'Save profile'}
            </Button>
            {saved && <span className="text-xs text-muted-foreground" role="status">Saved.</span>}
          </div>
        </form>

        <div className="space-y-4 border-t pt-4">
          <div>
            <p className="text-sm font-medium">Your consent</p>
            <p className="text-xs text-muted-foreground">You can change this at any time.</p>
          </div>
          <ConsentRow
            id="consent-public"
            title="Show my portfolio and verified projects publicly"
            hint={profile.handle ? 'Turn this off and both leave the hub.' : 'Save a portfolio address first.'}
            checked={isPublic}
            disabled={saving || (!isPublic && !profile.handle)}
            onChange={(on) => toggle('publicProfile', on)}
          />
          <ConsentRow
            id="consent-course"
            title="Show my course"
            hint="On your portfolio, your projects and the course page. Your batch name stays private either way."
            checked={Boolean(profile.showCourseAt)}
            disabled={saving}
            onChange={(on) => toggle('showCourse', on)}
          />
          {profile.isMentor && (
            <ConsentRow
              id="consent-mentor"
              title="Name me on projects I verify"
              hint="Otherwise verified pages say only “Verified by Entri”."
              checked={Boolean(profile.mentorNameConsentAt)}
              disabled={saving}
              onChange={(on) => toggle('mentorNameConsent', on)}
            />
          )}
        </div>

        <div className="space-y-2 border-t pt-4">
          <p className="text-sm font-medium">Preview</p>
          {isPublic && shownName ? (
            <div className="rounded-lg border p-4">
              <p className="font-semibold">{shownName}</p>
              {profile.bio && <p className="mt-1 text-sm text-muted-foreground">{profile.bio}</p>}
              <a href={`/u/${profile.handle}`} target="_blank" rel="noopener noreferrer" className="mt-2 inline-block text-sm text-primary underline-offset-4 hover:underline">
                Open portfolio
              </a>
            </div>
          ) : (
            <p className="text-sm text-muted-foreground">Nothing. Your portfolio and projects are off the hub.</p>
          )}
        </div>
      </CardContent>
    </Card>
  );
}

function ConsentRow({ id, title, hint, checked, disabled, onChange }: {
  id: string; title: string; hint: string; checked: boolean; disabled: boolean; onChange: (on: boolean) => void;
}): React.ReactElement {
  return (
    <div className="flex items-start justify-between gap-4">
      <div>
        <p id={`${id}-title`} className="text-sm">{title}</p>
        <p id={`${id}-hint`} className="text-xs text-muted-foreground">{hint}</p>
      </div>
      <Switch checked={checked} disabled={disabled} onCheckedChange={onChange} aria-labelledby={`${id}-title`} aria-describedby={`${id}-hint`} />
    </div>
  );
}
