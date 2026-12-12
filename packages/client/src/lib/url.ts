/** Build the WS connection URL (the token is sent as a query parameter). */
export function wsUrl(httpBase: string, path: string, token: string): string {
  const base = new URL(httpBase);
  const proto = base.protocol === "https:" ? "wss:" : "ws:";
  return `${proto}//${base.host}${path}?token=${encodeURIComponent(token)}`;
}

export function controlWsUrl(httpBase: string, token: string): string {
  return wsUrl(httpBase, "/ws/control", token);
}

export function termWsUrl(
  httpBase: string,
  termId: string,
  token: string,
): string {
  return wsUrl(httpBase, `/ws/term/${termId}`, token);
}

/** Raw-bytes URL for `<img>` / `<video>` / `<audio>`; token rides as a query since media requests carry no Authorization header. */
export function mediaUrl(
  httpBase: string,
  repoPath: string,
  file: string,
  token: string,
): string {
  const base = new URL(httpBase);
  const q = new URLSearchParams({ repoPath, file, token });
  return `${base.origin}/api/media?${q.toString()}`;
}

/** A cached session link favicon for `<img>`; the token rides as a query for the same reason as `mediaUrl`. */
export function sessionLinkFaviconUrl(
  httpBase: string,
  origin: string,
  token: string,
): string {
  const base = new URL(httpBase);
  const q = new URLSearchParams({ origin, token });
  return `${base.origin}/api/session-links/favicon?${q.toString()}`;
}

/** One of the phone photos waiting for a destination, for `<img>`; the token rides as a query for the same reason as `mediaUrl`. */
export function photoImageUrl(
  httpBase: string,
  deliveryId: string,
  index: number,
  token: string,
): string {
  const base = new URL(httpBase);
  const q = new URLSearchParams({
    delivery: deliveryId,
    index: String(index),
    token,
  });
  return `${base.origin}/api/photos/image?${q.toString()}`;
}
