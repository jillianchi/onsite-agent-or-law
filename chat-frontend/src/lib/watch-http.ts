import { NextResponse } from 'next/server';
import { randomUUID } from 'node:crypto';
import { WatchError } from './watch-store';
export const COOKIE = 'commerce_demo_session';
export function ownerFor(request: Request) {
  const value = request.headers.get('cookie')?.split(';').map(part => part.trim()).find(part => part.startsWith(`${COOKIE}=`))?.slice(COOKIE.length + 1);
  return value && /^[0-9a-f-]{36}$/.test(value) ? value : randomUUID();
}
export { requireLocalMutation } from './local-origin';
export async function readBody(request: Request) {
  const raw = await request.text(); if (raw.length > 10000) throw new WatchError('Request too large.', 413);
  try { return JSON.parse(raw); } catch { throw new WatchError('Invalid JSON.'); }
}
export function jsonFor(owner: string, data: unknown, status = 200) {
  const response = NextResponse.json(data, { status, headers: { 'Cache-Control': 'no-store' } });
  response.cookies.set(COOKIE, owner, { httpOnly: true, sameSite: 'strict', path: '/', maxAge: 60 * 60 * 24 * 30 });
  return response;
}
export function errorResponse(owner: string, error: unknown) {
  return jsonFor(owner, { error: error instanceof WatchError ? error.message : 'Unable to update the purchase request.',
    ...(error instanceof WatchError && error.code ? { code: error.code } : {}) }, error instanceof WatchError ? error.status : 500);
}
