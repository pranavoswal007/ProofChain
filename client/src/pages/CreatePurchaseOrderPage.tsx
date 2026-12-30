import { zodResolver } from '@hookform/resolvers/zod';
import { ArrowLeft, Plus, Trash2 } from 'lucide-react';
import { useState } from 'react';
import { useFieldArray, useForm, type Resolver } from 'react-hook-form';
import { Link, useNavigate } from 'react-router-dom';
import { z } from 'zod';
import { ApiError } from '@/api/client';
import { useCreatePO, useSuppliers } from '@/api/hooks';
import { Button } from '@/components/ui/Button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/Card';
import { Input } from '@/components/ui/Input';
import { useAuth } from '@/context/AuthContext';
import { formatCurrency } from '@/lib/utils';

const createPoSchema = z.object({
  poNumber: z.string().trim().min(2, 'PO number is required').max(64),
  supplierId: z.string().min(1, 'Select a supplier'),
  expectedDeliveryDate: z.string().min(1, 'Expected delivery date is required'),
  blindReceiving: z.boolean().optional(),
  notes: z.string().max(1000).optional(),
  lineItems: z
    .array(
      z.object({
        sku: z.string().trim().min(1, 'SKU required').max(64),
        name: z.string().trim().min(1, 'Item name required').max(200),
        orderedQty: z.coerce.number().int().positive('Qty must be >= 1'),
        unitPrice: z.coerce.number().min(0, 'Price must be >= 0'),
      }),
    )
    .min(1, 'Add at least one line item'),
});

type CreatePoForm = z.infer<typeof createPoSchema>;

export function CreatePurchaseOrderPage() {
  const navigate = useNavigate();
  const { user } = useAuth();
  const currency = user?.currency ?? 'INR';
  const suppliersQuery = useSuppliers({ limit: 50 });
  const createPo = useCreatePO();
  const [serverError, setServerError] = useState('');

  const defaultDate = new Date(Date.now() + 3 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);

  const {
    register,
    control,
    watch,
    handleSubmit,
    formState: { errors, isSubmitting },
  } = useForm<CreatePoForm>({
    resolver: zodResolver(createPoSchema) as Resolver<CreatePoForm>,
    defaultValues: {
      poNumber: `PO-${new Date().getFullYear()}-${Math.floor(1000 + Math.random() * 9000)}`,
      supplierId: '',
      expectedDeliveryDate: defaultDate,
      blindReceiving: false,
      notes: '',
      lineItems: [
        { sku: 'IND-VLV-500', name: 'Stainless Check Valve', orderedQty: 500, unitPrice: 2400 },
      ],
    },
  });

  const { fields, append, remove } = useFieldArray({ control, name: 'lineItems' });
  const watchedItems = watch('lineItems');
  const liveTotalMinor = (watchedItems ?? []).reduce(
    (sum, item) =>
      sum + (Number(item.orderedQty) || 0) * Math.round((Number(item.unitPrice) || 0) * 100),
    0,
  );

  const onSubmit = async (values: CreatePoForm) => {
    setServerError('');
    try {
      const created = await createPo.mutateAsync({
        poNumber: values.poNumber.toUpperCase(),
        supplierId: values.supplierId,
        expectedDeliveryDate: new Date(
          `${values.expectedDeliveryDate}T12:00:00.000Z`,
        ).toISOString(),
        blindReceiving: Boolean(values.blindReceiving),
        notes: values.notes || undefined,
        lineItems: values.lineItems.map((li) => ({
          sku: li.sku.toUpperCase(),
          name: li.name,
          orderedQty: Number(li.orderedQty),
          unitPrice: Math.round(Number(li.unitPrice) * 100),
        })),
      });
      navigate(`/purchase-orders/${created._id}`);
    } catch (err) {
      setServerError(err instanceof ApiError ? err.message : 'Failed to create purchase order');
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex items-center gap-3">
        <Link
          to="/purchase-orders"
          className="flex h-10 w-10 items-center justify-center rounded-xl border border-slate-200 text-slate-600 hover:bg-slate-100 dark:border-slate-800 dark:text-slate-300 dark:hover:bg-slate-800"
          aria-label="Back to Purchase Orders"
        >
          <ArrowLeft className="h-4 w-4" />
        </Link>
        <div>
          <h1 className="text-2xl font-semibold tracking-tight text-slate-900 dark:text-slate-50">
            Create Purchase Order
          </h1>
          <p className="text-sm text-slate-500">
            Creates an Open purchase order and initializes its HMAC-chained ledger.
          </p>
        </div>
      </div>

      <form onSubmit={handleSubmit(onSubmit)} className="space-y-6">
        <Card>
          <CardHeader>
            <CardTitle>Order Details</CardTitle>
          </CardHeader>
          <CardContent className="grid grid-cols-1 gap-4 sm:grid-cols-3">
            <div>
              <label className="mb-1.5 block text-sm font-medium text-slate-700 dark:text-slate-300">
                PO Number
              </label>
              <Input {...register('poNumber')} placeholder="PO-2026-2001" />
              {errors.poNumber && (
                <p className="mt-1 text-xs text-rose-600">{errors.poNumber.message}</p>
              )}
            </div>

            <div>
              <label className="mb-1.5 block text-sm font-medium text-slate-700 dark:text-slate-300">
                Supplier
              </label>
              <select
                {...register('supplierId')}
                className="min-h-[44px] w-full rounded-xl border border-slate-200 bg-white px-3 text-sm text-slate-900 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100"
              >
                <option value="">Select supplier…</option>
                {(suppliersQuery.data?.items ?? []).map((sup) => (
                  <option key={sup._id} value={sup._id}>
                    {sup.name}
                  </option>
                ))}
              </select>
              {errors.supplierId && (
                <p className="mt-1 text-xs text-rose-600">{errors.supplierId.message}</p>
              )}
            </div>

            <div>
              <label className="mb-1.5 block text-sm font-medium text-slate-700 dark:text-slate-300">
                Expected Delivery Date
              </label>
              <Input type="date" {...register('expectedDeliveryDate')} />
              {errors.expectedDeliveryDate && (
                <p className="mt-1 text-xs text-rose-600">{errors.expectedDeliveryDate.message}</p>
              )}
            </div>

            <label className="flex min-h-[44px] cursor-pointer items-center justify-between rounded-xl border border-slate-200 px-3.5 py-2 sm:col-span-3 dark:border-slate-800">
              <div>
                <span className="block text-sm font-medium text-slate-800 dark:text-slate-200">
                  Blind Receiving Mode
                </span>
                <span className="block text-xs text-slate-500">
                  Hides ordered quantities and discrepancies from Warehouse counters.
                </span>
              </div>
              <input
                type="checkbox"
                {...register('blindReceiving')}
                className="h-5 w-5 rounded border-slate-300 text-indigo-600"
              />
            </label>
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="flex flex-row items-center justify-between">
            <CardTitle>Line Items</CardTitle>
            <Button
              variant="outline"
              size="sm"
              onClick={() => append({ sku: '', name: '', orderedQty: 100, unitPrice: 10 })}
            >
              <Plus className="h-4 w-4" />
              Add Line
            </Button>
          </CardHeader>
          <CardContent className="space-y-4">
            {fields.map((field, index) => {
              const rowQty = Number(watchedItems?.[index]?.orderedQty) || 0;
              const rowPriceMinor = Math.round(
                (Number(watchedItems?.[index]?.unitPrice) || 0) * 100,
              );
              const lineTotalMinor = rowQty * rowPriceMinor;

              return (
                <div
                  key={field.id}
                  className="grid grid-cols-1 gap-3 rounded-xl border border-slate-200/80 p-4 sm:grid-cols-12 sm:items-end dark:border-slate-800"
                >
                  <div className="sm:col-span-3">
                    <label className="mb-1 block text-xs font-medium text-slate-500">SKU</label>
                    <Input {...register(`lineItems.${index}.sku`)} placeholder="SKU-100" />
                    {errors.lineItems?.[index]?.sku && (
                      <p className="mt-1 text-xs text-rose-600">
                        {errors.lineItems[index]?.sku?.message}
                      </p>
                    )}
                  </div>
                  <div className="sm:col-span-4">
                    <label className="mb-1 block text-xs font-medium text-slate-500">
                      Item Description
                    </label>
                    <Input {...register(`lineItems.${index}.name`)} placeholder="Item name" />
                  </div>
                  <div className="sm:col-span-2">
                    <label className="mb-1 block text-xs font-medium text-slate-500">
                      Ordered Qty
                    </label>
                    <Input
                      type="number"
                      min={1}
                      className="tabular-nums"
                      {...register(`lineItems.${index}.orderedQty`)}
                    />
                  </div>
                  <div className="sm:col-span-2">
                    <label className="mb-1 block text-xs font-medium text-slate-500">
                      Unit Price ({currency})
                    </label>
                    <Input
                      type="number"
                      step="0.01"
                      min={0}
                      className="tabular-nums"
                      {...register(`lineItems.${index}.unitPrice`)}
                    />
                  </div>
                  <div className="flex items-center justify-between gap-2 sm:col-span-1 sm:justify-end">
                    <span className="text-xs font-semibold tabular-nums text-slate-700 sm:hidden dark:text-slate-300">
                      {formatCurrency(lineTotalMinor, currency)}
                    </span>
                    <button
                      type="button"
                      onClick={() => remove(index)}
                      disabled={fields.length === 1}
                      aria-label="Remove line item"
                      className="flex h-11 w-11 items-center justify-center rounded-xl text-slate-400 hover:bg-rose-50 hover:text-rose-600 disabled:opacity-30 dark:hover:bg-rose-950/50"
                    >
                      <Trash2 className="h-4 w-4" />
                    </button>
                  </div>
                </div>
              );
            })}

            <div className="flex items-center justify-between border-t border-slate-200 pt-4 dark:border-slate-800">
              <span className="text-sm font-medium text-slate-600 dark:text-slate-400">
                Live Order Total
              </span>
              <span className="text-2xl font-semibold tabular-nums text-slate-900 dark:text-slate-50">
                {formatCurrency(liveTotalMinor, currency)}
              </span>
            </div>
          </CardContent>
        </Card>

        {serverError && (
          <div className="rounded-xl border border-rose-200 bg-rose-50 p-3 text-sm text-rose-700 dark:border-rose-900 dark:bg-rose-950/50 dark:text-rose-300">
            {serverError}
          </div>
        )}

        <div className="flex justify-end gap-3">
          <Link to="/purchase-orders">
            <Button variant="outline">Cancel</Button>
          </Link>
          <Button type="submit" disabled={isSubmitting}>
            {isSubmitting ? 'Creating PO…' : 'Create Purchase Order'}
          </Button>
        </div>
      </form>
    </div>
  );
}
