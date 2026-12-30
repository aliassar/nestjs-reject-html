import { SetMetadata } from '@nestjs/common';
import type { Path } from './detect-html.js';

export const ACCEPT_HTML = 'nestjs-reject-html:accept';

export interface AcceptHtmlFields {
  /** Fields of the body, the GraphQL arguments or the message. */
  body?: string[];
  query?: string[];
  params?: string[];
}

export type AcceptHtmlMetadata = true | { readonly [source in keyof AcceptHtmlFields]?: readonly Path[] };

/**
 * Accepts HTML on a route, or on every route of a controller. A decorator on
 * the route replaces the one on its controller.
 *
 * - `@AcceptHtml()` accepts it anywhere in the request. So does an empty
 *   spread, `@AcceptHtml(...[])`.
 * - `@AcceptHtml('content', 'blocks.*.html')` accepts it in these fields of the
 *   body and in everything below them. `*` stands for any key or index.
 * - `@AcceptHtml({ query: ['q'] })` names fields outside the body.
 */
export function AcceptHtml(...fields: string[]): MethodDecorator & ClassDecorator;
export function AcceptHtml(fields: AcceptHtmlFields): MethodDecorator & ClassDecorator;
export function AcceptHtml(...fields: string[] | [AcceptHtmlFields]) {
  if (fields.length === 0) return SetMetadata(ACCEPT_HTML, true);
  const named = typeof fields[0] === 'object' ? fields[0] : { body: fields as string[] };
  const metadata = Object.fromEntries(
    Object.entries(named).map(([source, list]) => [source, ((list ?? []) as string[]).map(field => field.split('.'))]),
  );
  return SetMetadata<string, AcceptHtmlMetadata>(ACCEPT_HTML, metadata);
}
