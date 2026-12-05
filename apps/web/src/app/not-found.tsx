import Link from '@/components/ui/link';

export default function NotFound() {
  return (
    <main className="flex min-h-screen flex-col items-center justify-center gap-3 p-6 text-center">
      <p className="text-sm font-semibold text-primary">404</p>
      <h1 className="text-2xl font-semibold">Page not found</h1>
      <p className="text-sm text-muted-foreground">The page you're looking for doesn't exist or was moved.</p>
      <Link href="/dashboard" className="mt-2 text-sm font-medium text-primary hover:underline">Back to dashboard</Link>
    </main>
  );
}
