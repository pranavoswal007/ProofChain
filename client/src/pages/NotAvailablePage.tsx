import { ShieldOff } from 'lucide-react';
import { Link } from 'react-router-dom';
import { Button } from '@/components/ui/Button';
import { Card, CardContent } from '@/components/ui/Card';

/**
 * Neutral role boundary view rendered when a role accesses a restricted route by direct URL.
 * Intentionally avoids revealing whether any underlying dispute or blind order details exist.
 */
export function NotAvailablePage() {
  return (
    <Card className="mx-auto max-w-lg">
      <CardContent className="flex flex-col items-center px-6 py-12 text-center">
        <div className="flex h-12 w-12 items-center justify-center rounded-2xl bg-slate-100 text-slate-500 dark:bg-slate-800 dark:text-slate-400">
          <ShieldOff className="h-6 w-6" aria-hidden="true" />
        </div>
        <h1 className="mt-4 text-lg font-semibold text-slate-900 dark:text-slate-50">
          View not available
        </h1>
        <p className="mt-1.5 text-sm text-slate-500 dark:text-slate-400">
          This workspace section is not available for your account role or order visibility mode.
        </p>
        <Link to="/" className="mt-6">
          <Button variant="outline">Back to Dashboard</Button>
        </Link>
      </CardContent>
    </Card>
  );
}
