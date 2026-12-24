import os from 'os';
import path from 'path';

/**
 * Resolves the local fallback storage root for evidence files and generated packs.
 * On Vercel Serverless, `/var/task` is read-only, so ephemeral `/tmp` is used when
 * Cloudinary is not configured.
 */
export function getUploadsRoot(): string {
  if (process.env.VERCEL === '1' || process.env.VERCEL === 'true') {
    return path.join(os.tmpdir(), 'proofchain-uploads');
  }
  return path.resolve(process.cwd(), 'uploads');
}
