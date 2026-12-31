'use client';

import { Suspense } from 'react';
import Image from 'next/image';
import LoginForm from '../LoginForm';

export default function LoginPage() {
  return (
    <div className="min-h-screen bg-slate-950 flex items-center justify-center p-4">
      <div className="w-full max-w-sm">
        <div className="text-center mb-8">
          <div className="mx-auto mb-4 w-32 h-32 relative">
            <Image src="/gmn.png" alt="GMN Logo" fill className="object-contain" priority />
          </div>
          <h1 className="text-xl font-bold text-white">GMN Ads Portal</h1>
          <p className="text-sm text-slate-400 mt-1">Sign in to your account</p>
        </div>

        <Suspense fallback={<div className="h-48 animate-pulse bg-slate-900 rounded-lg" />}>
          <LoginForm />
        </Suspense>
      </div>
    </div>
  );
}
