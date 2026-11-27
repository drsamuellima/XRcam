function getConfiguredOrigin(): string {
  const raw = import.meta.env.VITE_SIGNALING_URL?.trim() ?? '';
  if (!raw) return '';
  return raw.replace(/\/+$/, '');
}

export function getApiUrl(path: string): string {
  const normalizedPath = path.startsWith('/') ? path : `/${path}`;
  const origin = getConfiguredOrigin();
  return origin ? `${origin}${normalizedPath}` : normalizedPath;
}

export function getWsUrl(path: string = '/ws'): string {
  const normalizedPath = path.startsWith('/') ? path : `/${path}`;
  const origin = getConfiguredOrigin();
  if (origin) {
    try {
      const parsed = new URL(origin);
      const wsProtocol = parsed.protocol === 'https:' ? 'wss:' : 'ws:';
      return `${wsProtocol}//${parsed.host}${normalizedPath}`;
    } catch {
      // Fall through to current window location
    }
  }
  const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
  return `${protocol}//${window.location.host}${normalizedPath}`;
}
