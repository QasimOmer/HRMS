import NextLink from 'next/link';
import type { ComponentProps } from 'react';

/**
 * next/link with prefetching off by default.
 * Next.js prefetches every <Link> that scrolls into view. Every page here is rendered per request
 * (nonce CSP), so the sidebar and dashboard fired 15-20 page renders at once on each load. On shared
 * hosting that burst was answered with 429 and used up the process limit. Pages now load on click.
 * Pass prefetch={true} on a link that should still be prefetched.
 */
export default function Link({ prefetch = false, ...props }: ComponentProps<typeof NextLink>) {
  return <NextLink prefetch={prefetch} {...props} />;
}
