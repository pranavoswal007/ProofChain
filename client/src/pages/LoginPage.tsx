import { zodResolver } from '@hookform/resolvers/zod';
import { ShieldCheck } from 'lucide-react';
import { useState } from 'react';
import { useForm } from 'react-hook-form';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { z } from 'zod';
import { apiClient, ApiError } from '@/api/client';
import { Button } from '@/components/ui/Button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/Card';
import { Input } from '@/components/ui/Input';
import { useAuth, type UserRole } from '@/context/AuthContext';

const loginSchema = z.object({
  email: z.string().email('Enter a valid email address'),
  password: z.string().min(1, 'Password is required'),
});

type LoginForm = z.infer<typeof loginSchema>;

export function LoginPage() {
  const { setSession } = useAuth();
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const [serverError, setServerError] = useState('');
  const rawRedirect = searchParams.get('redirect') ?? '/dashboard';
  const safeRedirect =
    rawRedirect.startsWith('/') && !rawRedirect.startsWith('//') && rawRedirect !== '/'
      ? rawRedirect
      : '/dashboard';

  const {
    register,
    handleSubmit,
    setValue,
    formState: { errors, isSubmitting },
  } = useForm<LoginForm>({
    resolver: zodResolver(loginSchema),
    defaultValues: { email: '', password: '' },
  });

  const onSubmit = async (values: LoginForm) => {
    setServerError('');
    try {
      const res = await apiClient.login(values);
      setSession(res.token, {
        id: res.user.id ?? res.user.userId ?? '',
        name: res.user.name ?? '',
        email: res.user.email ?? values.email,
        role: (res.user.role as UserRole) ?? 'Warehouse',
        orgId: res.user.orgId ?? '',
        supplierId: res.user.supplierId,
        currency: res.user.currency ?? 'INR',
        blindReceiving: Boolean(res.user.blindReceiving),
        warehouseCanSeePrices: Boolean(res.user.warehouseCanSeePrices),
        requireDriverSignatureOrReason: res.user.requireDriverSignatureOrReason ?? true,
      });
      navigate(safeRedirect, { replace: true });
    } catch (err) {
      setServerError(err instanceof ApiError ? err.message : 'Unable to sign in');
    }
  };

  const fillDemo = (email: string) => {
    setValue('email', email);
    setValue('password', 'DemoPass123!');
  };

  return (
    <div className="flex min-h-screen items-center justify-center bg-slate-50 p-4 dark:bg-slate-950">
      <Card className="w-full max-w-md">
        <CardHeader>
          <div className="mb-3 flex h-11 w-11 items-center justify-center rounded-2xl bg-indigo-600 text-white">
            <ShieldCheck className="h-6 w-6" aria-hidden="true" />
          </div>
          <CardTitle className="text-xl">Sign in to ProofChain</CardTitle>
          <CardDescription>
            Delivery verification, evidence ledger, and vendor dispute management.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <form onSubmit={handleSubmit(onSubmit)} className="space-y-4">
            <div>
              <label
                htmlFor="login-email"
                className="mb-1.5 block text-sm font-medium text-slate-700 dark:text-slate-300"
              >
                Email
              </label>
              <Input
                id="login-email"
                type="email"
                placeholder="warehouse@proofchain.demo"
                {...register('email')}
              />
              {errors.email && <p className="mt-1 text-xs text-rose-700">{errors.email.message}</p>}
            </div>

            <div>
              <label
                htmlFor="login-password"
                className="mb-1.5 block text-sm font-medium text-slate-700 dark:text-slate-300"
              >
                Password
              </label>
              <Input
                id="login-password"
                type="password"
                placeholder="••••••••"
                {...register('password')}
              />
              {errors.password && (
                <p className="mt-1 text-xs text-rose-700">{errors.password.message}</p>
              )}
            </div>

            {serverError && (
              <div className="rounded-xl border border-rose-200 bg-rose-50 p-3 text-sm text-rose-700 dark:border-rose-900 dark:bg-rose-950/50 dark:text-rose-300">
                {serverError}
              </div>
            )}

            <Button type="submit" className="w-full" disabled={isSubmitting}>
              {isSubmitting ? 'Signing in…' : 'Sign in'}
            </Button>
          </form>

          <div className="mt-6 border-t border-slate-200 pt-4 dark:border-slate-800">
            <p className="mb-2 text-xs font-medium text-slate-500">Demo accounts (DemoPass123!)</p>
            <div className="grid grid-cols-3 gap-2">
              <Button variant="outline" size="sm" onClick={() => fillDemo('admin@proofchain.demo')}>
                Admin
              </Button>
              <Button
                variant="outline"
                size="sm"
                onClick={() => fillDemo('manager@proofchain.demo')}
              >
                Manager
              </Button>
              <Button
                variant="outline"
                size="sm"
                onClick={() => fillDemo('warehouse@proofchain.demo')}
              >
                Warehouse
              </Button>
            </div>
          </div>

          <p className="mt-5 text-center text-sm text-slate-500">
            New organization?{' '}
            <Link to="/register" className="font-medium text-indigo-600 hover:underline">
              Create workspace
            </Link>
          </p>
        </CardContent>
      </Card>
    </div>
  );
}
