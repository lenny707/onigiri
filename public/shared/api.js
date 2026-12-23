export async function api(path, options) {
  const res = await fetch(path, options);
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw Object.assign(new Error(body.error ?? `Error ${res.status}`), { status: res.status });
  return body;
}

export const sendJson = (method, path, body) =>
  api(path, { method, headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
