export const MAX_CLIENT_EVIDENCE_BYTES = 25 * 1024 * 1024; // 25 MB

export interface SocketConnectionSpec {
  url: string;
  options: {
    path: string;
    auth: { token: string };
    withCredentials: boolean;
    transports: Array<'websocket' | 'polling'>;
  };
}

/**
 * Connects directly to `VITE_SOCKET_URL` (Render origin) when set, enabling
 * WebSockets with polling fallback. When unset (proxied via Vercel rewrites),
 * restricts transport to HTTP long-polling so proxy rewrites never stall on WS upgrades.
 */
export function buildSocketConnectionConfig(
  token: string,
  rawSocketUrl?: string,
): SocketConnectionSpec {
  const configured = rawSocketUrl?.trim();
  if (configured) {
    return {
      url: configured.replace(/\/$/, ''),
      options: {
        path: '/socket.io',
        auth: { token },
        withCredentials: true,
        transports: ['websocket', 'polling'],
      },
    };
  }

  return {
    url: '/',
    options: {
      path: '/socket.io',
      auth: { token },
      withCredentials: true,
      transports: ['polling'],
    },
  };
}
