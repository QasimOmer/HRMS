'use client';

import { loginSchema } from '@hrms/shared';
import Link from '@/components/ui/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { Suspense, useEffect, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Field, Input } from '@/components/ui/form';
import { api, ApiError } from '@/lib/api';
import { applyServerErrors, fieldError, useZodForm } from '@/lib/form';
import { SITE } from '@/lib/site';
import { SITE_URL, useHostWorkspace } from '@/lib/workspace';
import { CompanyLogo } from '@/components/brand';

/**
 * Where to go after signing in: only a page of this site. Checking the prefix alone isn't enough: browsers read
 * "/\evil.com" (and tabs or newlines inside "//") as another site, so the address is resolved and its origin compared.
 */
function safeNext(next: string | null): string {
  if (!next || !next.startsWith('/')) return '/dashboard';
  try {
    const url = new URL(next, window.location.origin);
    if (url.origin !== window.location.origin) return '/dashboard';
    return `${url.pathname}${url.search}${url.hash}`;
  } catch {
    return '/dashboard';
  }
}

function LoginForm() {
  const router = useRouter();
  const params = useSearchParams();
  // On a company subdomain (ecomalign.hrmsalign.com) sign in to that company only.
  const hostWorkspace = useHostWorkspace();
  // The company behind this subdomain: its name, or 'missing' when no company uses the address.
  const [company, setCompany] = useState<{ name: string } | 'missing' | null>(null);
  useEffect(() => {
    if (!hostWorkspace) return;
    api
      .get<{ name: string }>(`/public/workspaces/${encodeURIComponent(hostWorkspace)}`)
      .then((c) => setCompany({ name: c.name }))
      .catch((e) => {
        if (e instanceof ApiError && e.code === 'WORKSPACE_NOT_FOUND') setCompany('missing');
      });
  }, [hostWorkspace]);
  const [error, setError] = useState<string | null>(null);
  const [choices, setChoices] = useState<{ slug: string; name: string }[] | null>(null);
  const form = useZodForm(loginSchema, { email: '', password: '' });
  // Rate limit: seconds until signing in is allowed again (counts down live).
  const [wait, setWait] = useState(0);
  useEffect(() => {
    if (wait <= 0) return;
    const t = setTimeout(() => setWait((w) => w - 1), 1000);
    return () => clearTimeout(t);
  }, [wait]);

  const signIn = async (values: { email: string; password: string; workspace?: string }) => {
    setError(null);
    try {
      await api.post('/auth/login', { ...values, workspace: values.workspace ?? hostWorkspace ?? undefined });
      router.replace(safeNext(params.get('next')));
    } catch (e) {
      if (e instanceof ApiError && e.code === 'CHOOSE_WORKSPACE') {
        setChoices((e.details?.workspaces as { slug: string; name: string }[]) ?? []);
        return;
      }
      if (e instanceof ApiError && e.code === 'TOO_MANY_REQUESTS') {
        setWait(Number(e.details?.retryAfter) || 60);
        return;
      }
      if (!applyServerErrors(form, e)) setError(e instanceof ApiError ? e.message : 'Could not sign in');
    }
  };
  const onSubmit = form.handleSubmit((v) => signIn(v));

  if (company === 'missing') {
    return (
      <>
        <h1 className="text-2xl font-semibold tracking-tight">Company not found</h1>
        <p className="mt-2 text-sm text-muted-foreground">
          No company uses <span className="font-medium text-foreground">{hostWorkspace}</span> as its address. Check the link you were
          given, or ask your HR team for your company's sign-in address.
        </p>
        <div className="mt-6 flex flex-wrap gap-3">
          <a href={SITE_URL} className="inline-flex h-10 items-center rounded-md bg-primary px-4 text-sm font-medium text-primary-foreground hover:opacity-90">
            Go to the main site
          </a>
          <a href={`${SITE_URL}/signup`} className="inline-flex h-10 items-center rounded-md border px-4 text-sm font-medium hover:bg-muted">
            Create a workspace
          </a>
        </div>
      </>
    );
  }

  if (choices) {
    return (
      <>
        <h1 className="text-2xl font-semibold tracking-tight">Choose a company</h1>
        <p className="mt-1 text-sm text-muted-foreground">Your email is used in more than one company. Which one do you want to open?</p>
        <ul className="mt-6 space-y-2">
          {choices.map((c) => (
            <li key={c.slug}>
              <button type="button" disabled={form.formState.isSubmitting} onClick={() => signIn({ ...form.getValues(), workspace: c.slug })}
                className="flex w-full items-center gap-3 rounded-lg border bg-card p-3 text-left transition-colors hover:border-primary/60 hover:bg-primary-soft/40">
                <CompanyLogo name={c.name} />
                <span className="min-w-0"><span className="block truncate font-medium">{c.name}</span><span className="block text-xs text-muted-foreground">{c.slug}</span></span>
              </button>
            </li>
          ))}
        </ul>
        {error && <p role="alert" className="mt-4 text-sm text-danger">{error}</p>}
        <button type="button" className="mt-6 text-sm text-primary hover:underline" onClick={() => setChoices(null)}>Back</button>
      </>
    );
  }

  return (
    <>
      <h1 className="text-2xl font-semibold tracking-tight">Sign in</h1>
      <p className="mt-1 text-sm text-muted-foreground">
        {hostWorkspace ? (
          <>Signing in to <span className="font-medium text-foreground">{company ? company.name : hostWorkspace}</span>. Use your work email and password.</>
        ) : 'Welcome back. Use your work email and password.'}
      </p>
      {params.get('welcome') && (
        <div role="status" className="mt-4 rounded-md border border-primary/30 bg-primary-soft/40 px-3 py-2 text-sm">
          Your workspace is ready at this address. Bookmark it, then sign in to pay and activate it.
        </div>
      )}
      <form method="post" onSubmit={onSubmit} className="mt-6 space-y-4" noValidate>
        {wait > 0 ? (
          <div role="alert" className="flex items-center gap-3 rounded-md border border-warning/30 bg-warning-soft px-3 py-2 text-sm text-warning">
            <span className="font-mono text-lg font-semibold tabular-nums">{Math.floor(wait / 60)}:{String(wait % 60).padStart(2, '0')}</span>
            <span>Too many sign-in attempts from this network. You can try again when the timer ends.</span>
          </div>
        ) : error && (
          <div role="alert" className="rounded-md border border-danger/30 bg-danger-soft px-3 py-2 text-sm text-danger">
            {error}
          </div>
        )}
        <Field label="Work email" error={fieldError(form, 'email')}>
          {(a) => <Input {...a} type="email" autoComplete="username" autoFocus {...form.register('email')} />}
        </Field>
        <Field label="Password" error={fieldError(form, 'password')}>
          {(a) => <Input {...a} type="password" autoComplete="current-password" {...form.register('password')} />}
        </Field>
        <div className="flex justify-end">
          <Link href="/forgot-password" className="text-sm text-primary hover:underline">
            Forgot password?
          </Link>
        </div>
        <Button type="submit" className="w-full" size="lg" loading={form.formState.isSubmitting} disabled={wait > 0}>
          {wait > 0 ? `Try again in ${wait}s` : 'Sign in'}
        </Button>
      </form>
      <p className="mt-6 text-center text-sm text-muted-foreground">
        New company? <Link href="/signup" className="font-medium text-primary hover:underline">Create your workspace</Link> or <Link href="/demo" className="font-medium text-primary hover:underline">try the demo</Link>.
      </p>
    </>
  );
}

export default function LoginPage() {
  return (
    <Suspense>
      <LoginForm />
    </Suspense>
  );
}
