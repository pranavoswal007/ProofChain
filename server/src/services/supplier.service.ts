import { Supplier } from '../models';
import { conflict, notFound } from '../utils/AppError';
import { buildPagination, formatPaginatedResponse } from '../utils/pagination';

export async function createSupplier(
  orgId: string,
  input: {
    name: string;
    email: string;
    contact: { person: string; phone: string; address?: string };
  },
) {
  const existing = await Supplier.findOne({ orgId, email: input.email.toLowerCase() });
  if (existing) {
    throw conflict('A supplier with this email already exists in your organization');
  }

  return Supplier.create({
    orgId,
    name: input.name,
    email: input.email.toLowerCase(),
    contact: input.contact,
  });
}

export async function listSuppliers(
  orgId: string,
  query: {
    page?: number;
    limit?: number;
    sortBy?: string;
    sortOrder?: 'asc' | 'desc';
    search?: string;
    minScore?: number;
  },
) {
  const pagination = buildPagination(
    query,
    ['name', 'createdAt', 'ratingMetrics.score', 'ratingMetrics.accuracyRate'],
    'createdAt',
  );

  const filter: Record<string, unknown> = { orgId };
  if (query.search) {
    filter.$or = [
      { name: { $regex: query.search, $options: 'i' } },
      { email: { $regex: query.search, $options: 'i' } },
      { 'contact.person': { $regex: query.search, $options: 'i' } },
    ];
  }
  if (query.minScore !== undefined) {
    filter['ratingMetrics.score'] = { $gte: query.minScore };
  }

  const [items, total] = await Promise.all([
    Supplier.find(filter)
      .sort({ [pagination.sortBy]: pagination.sortOrder })
      .skip(pagination.skip)
      .limit(pagination.limit)
      .lean(),
    Supplier.countDocuments(filter),
  ]);

  return formatPaginatedResponse(items, total, pagination);
}

export async function getSupplierById(orgId: string, supplierId: string) {
  const supplier = await Supplier.findOne({ _id: supplierId, orgId }).lean();
  if (!supplier) throw notFound('Supplier');
  return supplier;
}

export async function updateSupplier(
  orgId: string,
  supplierId: string,
  input: Partial<{
    name: string;
    email: string;
    contact: { person?: string; phone?: string; address?: string };
  }>,
) {
  const supplier = await Supplier.findOne({ _id: supplierId, orgId });
  if (!supplier) throw notFound('Supplier');

  if (input.name !== undefined) supplier.name = input.name;
  if (input.email !== undefined) supplier.email = input.email.toLowerCase();
  if (input.contact) {
    supplier.contact = {
      person: input.contact.person ?? supplier.contact.person,
      phone: input.contact.phone ?? supplier.contact.phone,
      address: input.contact.address ?? supplier.contact.address,
    };
  }

  await supplier.save();
  return supplier;
}
