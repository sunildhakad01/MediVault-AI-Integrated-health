import apiClient from './api';

/**
 * Fetches a file through the API (session cookie; the server checks consent and records
 * the download) and hands it to the browser as a download. The blob lives only in
 * memory and its object URL is revoked straight after — nothing goes to web storage.
 */
/** A blob request's error body is a Blob too: turn it back into the JSON envelope. */
async function getBlob(path) {
  try {
    return await apiClient.get(path, { responseType: 'blob' });
  } catch (err) {
    const body = err?.response?.data;
    if (body instanceof Blob) {
      try {
        err.response.data = JSON.parse(await body.text());
      } catch (parseErr) {
        // Not JSON (e.g. a proxy page): keep the original error; the status still explains it.
        err.response.data = { error: { message: `Request failed (${err.response.status})`, cause: String(parseErr) } };
      }
    }
    throw err;
  }
}

export async function downloadFile(path, fallbackName = 'document') {
  const res = await getBlob(path);
  const disposition = res.headers?.['content-disposition'] || '';
  const name = /filename="([^"]+)"/.exec(disposition)?.[1] || fallbackName;
  const url = URL.createObjectURL(res.data);
  try {
    const a = document.createElement('a');
    a.href = url;
    a.download = name;
    document.body.appendChild(a);
    a.click();
    a.remove();
  } finally {
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
}

/** Object URL for showing an image inline (caller revokes it when done). */
export async function imageUrl(path) {
  const res = await getBlob(path);
  return URL.createObjectURL(res.data);
}

/** The image itself, for a component that makes and revokes its own object URL. */
export async function imageBlob(path) {
  const res = await getBlob(path);
  return res.data;
}
