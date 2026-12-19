// An in-process HTTP handler keeps the demo independent of sockets and ports.
export async function backend(request: Request): Promise<Response> {
  if (request.method !== 'GET' || new URL(request.url).pathname !== '/api/v1/users') {
    return new Response(null, { status: 404 });
  }
  return Response.json([{ id: 1, name: 'Ada' }]);
}
