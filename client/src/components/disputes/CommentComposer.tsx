import { Eye, Lock, Send } from 'lucide-react';
import { useState } from 'react';
import { Button } from '@/components/ui/Button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/Card';
import { cn } from '@/lib/utils';

export function CommentComposer({
  isSubmitting,
  error,
  onSubmit,
}: {
  isSubmitting: boolean;
  error?: string | null;
  onSubmit: (payload: { body: string; visibility: 'internal' | 'shared' }) => Promise<void>;
}) {
  const [body, setBody] = useState('');
  const [visibility, setVisibility] = useState<'internal' | 'shared'>('internal');
  const [confirmSharedOpen, setConfirmSharedOpen] = useState(false);

  const handleVisibilityChange = (next: 'internal' | 'shared') => {
    setVisibility(next);
    setConfirmSharedOpen(false);
  };

  const handlePost = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = body.trim();
    if (!trimmed) return;

    if (visibility === 'shared' && !confirmSharedOpen) {
      setConfirmSharedOpen(true);
      return;
    }

    await onSubmit({ body: trimmed, visibility });
    setBody('');
    setConfirmSharedOpen(false);
  };

  return (
    <Card>
      <CardHeader className="pb-3">
        <CardTitle className="text-base">Add Ledger Comment</CardTitle>
      </CardHeader>
      <CardContent>
        <form onSubmit={(e) => void handlePost(e)} className="space-y-3">
          <div role="radiogroup" aria-label="Comment visibility" className="grid grid-cols-2 gap-2">
            <button
              type="button"
              role="radio"
              aria-checked={visibility === 'internal'}
              onClick={() => handleVisibilityChange('internal')}
              className={cn(
                'flex min-h-[44px] items-center justify-center gap-1.5 rounded-xl border px-3 py-2 text-xs font-medium transition-colors',
                visibility === 'internal'
                  ? 'border-indigo-600 bg-indigo-50 text-indigo-700 dark:bg-indigo-950/60 dark:text-indigo-300'
                  : 'border-slate-200 text-slate-600 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-300',
              )}
            >
              <Lock className="h-3.5 w-3.5" aria-hidden="true" />
              Internal only
            </button>
            <button
              type="button"
              role="radio"
              aria-checked={visibility === 'shared'}
              onClick={() => handleVisibilityChange('shared')}
              className={cn(
                'flex min-h-[44px] items-center justify-center gap-1.5 rounded-xl border px-3 py-2 text-xs font-medium transition-colors',
                visibility === 'shared'
                  ? 'border-amber-500 bg-amber-50 text-amber-900 dark:bg-amber-950/50 dark:text-amber-200'
                  : 'border-slate-200 text-slate-600 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-300',
              )}
            >
              <Eye className="h-3.5 w-3.5" aria-hidden="true" />
              Share with supplier
            </button>
          </div>

          {visibility === 'shared' && (
            <div
              role="status"
              className="rounded-xl border border-amber-300 bg-amber-50 px-3 py-2 text-xs font-medium text-amber-900 dark:border-amber-700 dark:bg-amber-950/40 dark:text-amber-200"
            >
              Supplier will see this comment in the dispute portal.
            </div>
          )}

          <div>
            <label htmlFor="dispute-comment-input" className="sr-only">
              Comment text
            </label>
            <textarea
              id="dispute-comment-input"
              rows={3}
              value={body}
              onChange={(e) => {
                setBody(e.target.value);
                if (confirmSharedOpen) setConfirmSharedOpen(false);
              }}
              placeholder={
                visibility === 'shared'
                  ? 'Write a note to the supplier (logged permanently)…'
                  : 'Write an internal note for your team (never shown to supplier)…'
              }
              className="w-full rounded-xl border border-slate-200 bg-white px-3.5 py-2.5 text-sm text-slate-900 placeholder:text-slate-400 focus:border-indigo-500 focus:outline-none dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
            />
          </div>

          <p className="text-[11px] text-slate-500">
            Comments are append-only ledger events and cannot be edited or deleted. Post a new
            comment to clarify.
          </p>

          {error && <p className="text-xs text-rose-600 dark:text-rose-400">{error}</p>}

          {confirmSharedOpen ? (
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-amber-300 bg-amber-50/70 p-2.5 dark:border-amber-700 dark:bg-amber-950/30">
              <span className="text-xs font-medium text-amber-900 dark:text-amber-200">
                Confirm sharing permanently with supplier?
              </span>
              <div className="flex gap-2">
                <Button type="submit" size="sm" disabled={isSubmitting}>
                  {isSubmitting ? 'Sending…' : 'Confirm & send to supplier'}
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  disabled={isSubmitting}
                  onClick={() => setConfirmSharedOpen(false)}
                >
                  Cancel
                </Button>
              </div>
            </div>
          ) : (
            <Button
              type="submit"
              className="w-full"
              disabled={isSubmitting || body.trim().length === 0}
            >
              <Send className="h-4 w-4" aria-hidden="true" />
              {isSubmitting
                ? 'Posting…'
                : visibility === 'shared'
                  ? 'Send to supplier'
                  : 'Post internal comment'}
            </Button>
          )}
        </form>
      </CardContent>
    </Card>
  );
}
