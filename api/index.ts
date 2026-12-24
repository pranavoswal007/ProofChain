import type { IncomingMessage, ServerResponse } from 'http';
import vercelHandler from '../server/src/vercelHandler';

export default async function handler(
  req: IncomingMessage & { url?: string },
  res: ServerResponse,
): Promise<void> {
  return vercelHandler(req, res);
}
