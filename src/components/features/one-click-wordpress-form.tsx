'use client';

import { Button } from '@/components/ui/button';
import { Input, CODE_FIELD_PROPS } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { FRAMEWORK_CONFIG } from '@/components/ui/framework-logo';
import { useCreateAndDeploy, type CreateAndDeploy } from '@/hooks/use-create-and-deploy';
import { AlertCircle, ArrowLeft, Loader2 } from 'lucide-react';

export const WordPressLogo = FRAMEWORK_CONFIG.WORDPRESS.Logo;

export interface OneClickWordPressFormProps {
  /** Shared with the repository form, so a name typed in one view carries to the other. */
  name: string;
  onNameChange: (name: string) => void;
  onBack: () => void;
  onSuccess?: () => void;
}

/** A one-click WordPress site: it needs only a name, no repository. */
export function OneClickWordPressForm({ name, onNameChange, onBack, onSuccess }: OneClickWordPressFormProps): React.ReactElement {
  const { pending, error, setError, createAndDeploy } = useCreateAndDeploy(onSuccess);

  const handleSubmit = (e: React.FormEvent): void => {
    e.preventDefault();
    setError(null);
    if (name.trim().length < 3) { setError('Site name must be at least 3 characters'); return; }
    void createAndDeploy(() => ({ name: name.trim(), source: 'TEMPLATE', type: 'WORDPRESS' }));
  };

  return (
    <form onSubmit={handleSubmit} className="flex flex-col gap-5">
      <button
        type="button"
        onClick={onBack}
        // Leaving mid-request unmounts this form, which would skip opening the new project.
        disabled={pending !== null}
        className="flex items-center gap-1 self-start text-xs text-muted-foreground transition-colors hover:text-foreground disabled:opacity-50"
      >
        <ArrowLeft className="h-3.5 w-3.5" />
        Back
      </button>
      <div className="flex items-start gap-3">
        <WordPressLogo size={32} />
        <div className="space-y-1">
          <p className="text-sm font-semibold">New WordPress site</p>
          <p className="text-xs text-muted-foreground">
            No repository needed. Open the site to create your WordPress admin account. It stays private until you
            make it public in Settings.
          </p>
        </div>
      </div>
      <div className="space-y-1.5">
        <Label htmlFor="wordpress-name" className="text-xs text-muted-foreground">Name</Label>
        <Input
          id="wordpress-name"
          {...CODE_FIELD_PROPS}
          // The button that opened this view is gone; keep keyboard focus in the form.
          autoFocus
          value={name}
          onChange={(e) => onNameChange(e.target.value)}
          placeholder="my-blog"
          minLength={3}
          maxLength={50}
          required
        />
        <p className="text-[11px] text-muted-foreground">3–50 chars · becomes the URL slug</p>
      </div>
      <CreateAndDeployFooter pending={pending} error={error} label="Create WordPress site" />
    </form>
  );
}

/** The create forms' error box and submit button, which names the step it waits on. */
export function CreateAndDeployFooter({
  pending,
  error,
  label,
}: Pick<CreateAndDeploy, 'pending' | 'error'> & { label: string }): React.ReactElement {
  return (
    <>
      {error && (
        <div className="flex items-center gap-2 rounded-lg border border-destructive/30 bg-destructive/10 px-3 py-2 text-sm text-destructive">
          <AlertCircle className="h-4 w-4 shrink-0" />
          {error}
        </div>
      )}
      <Button type="submit" disabled={pending !== null} className="w-full" size="lg">
        {pending ? (
          <><Loader2 className="mr-2 h-4 w-4 animate-spin" />{pending === 'create' ? 'Creating…' : 'Starting deploy…'}</>
        ) : (
          label
        )}
      </Button>
    </>
  );
}
