'use client';

import { useRouter } from 'next/navigation';
import { useEffect } from 'react';

/** Sales was renamed to Revenue: old links and bookmarks go to the new page. */
export default function SalesRedirect() {
  const router = useRouter();
  useEffect(() => router.replace('/overview/revenue'), [router]);
  return null;
}
