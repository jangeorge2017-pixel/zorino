import { MAX_HTTP_RESPONSE_BYTES } from "@/lib/memory-guard";

type BoundedFetchOptions = {
  maxBytes?: number;
};

function describeTarget(url: string | URL): string {
  try {
    return new URL(url.toString()).host;
  } catch {
    return String(url);
  }
}

async function cancelBody(body: ReadableStream<Uint8Array> | null): Promise<void> {
  try {
    await body?.cancel();
  } catch {
    return;
  }
}

export async function fetchBounded(
  url: string | URL,
  init: RequestInit = {},
  options: BoundedFetchOptions = {},
): Promise<Response> {
  const maxBytes = options.maxBytes ?? MAX_HTTP_RESPONSE_BYTES;
  const response = await fetch(url.toString(), init);

  const declaredLength = Number(response.headers.get("content-length") ?? "0");
  if (Number.isFinite(declaredLength) && declaredLength > maxBytes) {
    await cancelBody(response.body);
    throw new Error(
      `Response too large (${declaredLength} bytes) from ${describeTarget(url)}`,
    );
  }

  if (
    !response.body ||
    response.status === 204 ||
    response.status === 205 ||
    response.status === 304 ||
    response.status === 101
  ) {
    return response;
  }

  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;

  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel().catch(() => {});
        throw new Error(
          `Response too large (${total} bytes) from ${describeTarget(url)}`,
        );
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }

  const body = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    body.set(chunk, offset);
    offset += chunk.byteLength;
  }

  return new Response(body, {
    status: response.status,
    statusText: response.statusText,
    headers: response.headers,
  });
}

export async function fetchBoundedText(
  url: string | URL,
  init: RequestInit = {},
  options: BoundedFetchOptions = {},
): Promise<string> {
  const response = await fetchBounded(url, init, options);
  return response.text();
}

export async function fetchBoundedJson<T>(
  url: string | URL,
  init: RequestInit = {},
  options: BoundedFetchOptions = {},
): Promise<T> {
  const response = await fetchBounded(url, init, options);
  return (await response.json()) as T;
}
