import { FileText, ImageOff } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { tryRefreshAccessToken } from '@/api/client';
import { getCsrfCookie, getInMemoryToken } from '@/context/AuthContext';
import { cn } from '@/lib/utils';

/**
 * Lazy-loads protected evidence thumbnails via IntersectionObserver and fetches
 * through the authenticated `/api/v1/evidence/:id/file` endpoint using the
 * in-memory Authorization token (with single-flight refresh on 401 or auth hydration),
 * revoking object URLs on unmount/src change.
 * Non-image MIME types always render a document FileText icon.
 */
export function AuthImage({
  src,
  alt,
  mimeType,
  className,
  eager = false,
}: {
  src: string;
  alt: string;
  mimeType?: string;
  className?: string;
  eager?: boolean;
}) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const [inView, setInView] = useState(
    () => Boolean(eager) || typeof IntersectionObserver === 'undefined',
  );
  const [blobUrl, setBlobUrl] = useState<string | null>(null);
  const [error, setError] = useState(false);
  const [authVersion, setAuthVersion] = useState(0);

  const isNonImage = Boolean(mimeType && !mimeType.startsWith('image/'));

  useEffect(() => {
    const onAuthUpdated = () => setAuthVersion((v) => v + 1);
    window.addEventListener('proofchain:auth-updated', onAuthUpdated);
    return () => window.removeEventListener('proofchain:auth-updated', onAuthUpdated);
  }, []);

  useEffect(() => {
    if (inView || !containerRef.current || typeof IntersectionObserver === 'undefined') return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) {
          setInView(true);
          observer.disconnect();
        }
      },
      { rootMargin: '120px' },
    );
    observer.observe(containerRef.current);
    return () => observer.disconnect();
  }, [inView]);

  useEffect(() => {
    if (!inView || !src || isNonImage) return;
    let active = true;
    let createdUrl: string | null = null;

    if (src.startsWith('blob:') || src.startsWith('data:')) {
      setBlobUrl(src);
      setError(false);
      return;
    }

    async function loadImage() {
      let token = getInMemoryToken();
      if (!token && getCsrfCookie()) {
        const refreshed = await tryRefreshAccessToken().catch(() => ({
          status: 'unauthorized' as const,
        }));
        if (!active) return;
        if (refreshed.status === 'refreshed') {
          token = refreshed.token;
        }
      }
      if (!active) return;

      let res = await fetch(src, {
        headers: token ? { Authorization: `Bearer ${token}` } : {},
        credentials: 'include',
      });
      if (!active) return;

      if (res.status === 401 && getCsrfCookie()) {
        const retried = await tryRefreshAccessToken().catch(() => ({
          status: 'unauthorized' as const,
        }));
        if (!active) return;
        if (retried.status === 'refreshed') {
          res = await fetch(src, {
            headers: { Authorization: `Bearer ${retried.token}` },
            credentials: 'include',
          });
        }
      }

      if (!res.ok) throw new Error('Failed to load protected file');
      const blob = await res.blob();
      if (!active) return;
      createdUrl = URL.createObjectURL(blob);
      setBlobUrl(createdUrl);
      setError(false);
    }

    void loadImage().catch(() => {
      if (active) setError(true);
    });

    return () => {
      active = false;
      if (createdUrl) {
        URL.revokeObjectURL(createdUrl);
      }
    };
  }, [inView, src, isNonImage, authVersion]);

  return (
    <div
      ref={containerRef}
      data-testid="auth-image"
      className={cn(
        'relative flex shrink-0 items-center justify-center overflow-hidden rounded-xl border border-slate-200 bg-slate-100 text-slate-600 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-300',
        className,
      )}
    >
      {isNonImage ? (
        <FileText className="h-6 w-6 shrink-0" aria-label={alt} />
      ) : error || !blobUrl ? (
        <ImageOff
          className="h-5 w-5 shrink-0 text-slate-500 dark:text-slate-400"
          aria-label={alt}
        />
      ) : (
        <img
          src={blobUrl}
          alt={alt}
          loading="lazy"
          decoding="async"
          onError={() => setError(true)}
          className="h-full w-full object-cover"
        />
      )}
    </div>
  );
}
