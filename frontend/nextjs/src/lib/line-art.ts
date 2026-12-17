/** The line art a one-ink layout prints in place of a coloured picture
 *  (services/line_art.py), or null to keep the picture: it is already one ink,
 *  or the server could not convert it. */
export async function fetchLineArt(
  file: File, apiBase: string, getAuthHeaders?: () => Record<string, string>,
): Promise<File | null> {
  try {
    const body = new FormData();
    body.append('file', file, file.name);
    const headers = new Headers(getAuthHeaders?.());
    headers.delete('Content-Type'); // FormData sets its own, with the boundary
    const res = await fetch(`${apiBase}/vector/line-art`, { method: 'POST', body, headers });
    if (res.status !== 200) return null;
    const name = `${file.name.replace(/\.[^.]+$/, '')}-line-art.png`;
    return new File([await res.blob()], name, { type: 'image/png' });
  } catch {
    return null;
  }
}
